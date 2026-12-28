/* Copyright 2022 Mozilla Foundation
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  awaitPromise,
  closePages,
  createFreeTextEditor,
  createPromise,
  FSI,
  getAnnotationSelector,
  getEditorSelector,
  getFirstSerialized,
  getRect,
  getSerialized,
  getSpanRectFromText,
  getXY,
  highlightSpan,
  kbBigMoveLeft,
  kbBigMoveUp,
  kbFocusNext,
  kbFocusPrevious,
  kbSave,
  kbSelectAll,
  kbUndo,
  loadAndWait,
  PDI,
  scrollIntoView,
  selectEditor,
  selectEditors,
  setCaretAt,
  switchToEditor,
  unselectEditor,
  waitAndClick,
  waitForAnnotationModeChanged,
  waitForPageRendered,
  waitForPointerUp,
  waitForSelectedEditor,
  waitForSerialized,
  waitForTextToBe,
  waitForTimeout,
  waitForUnselectedEditor,
  withPages,
} from "./test_utils.mjs";
import fs from "fs";
import path from "path";

const __dirname = import.meta.dirname;

const selectAll = selectEditors.bind(null, "highlight");

const switchToHighlight = switchToEditor.bind(null, "Highlight");

function withHighlight(file, callback, options) {
  return withPages(
    file,
    ".annotationEditorLayer",
    async (browserName, page) => {
      await switchToHighlight(page);
      await callback(browserName, page);
    },
    { options }
  );
}

const switchToFreeText = switchToEditor.bind(null, "FreeText");

// The canvas of the editing mode is kept until the page is rendered again.
async function leaveHighlight(page, pageNumber) {
  const rendered = await waitForPageRendered(page, pageNumber);
  await switchToHighlight(page, /* disable = */ true);
  await awaitPromise(rendered);
}

// The highlights which haven't been modified are painted in the page canvas,
// so counting the saturated pixels is the only way to know if they're visible
// once the editing mode has been left.
async function countHighlightPixels(page, pageNumber) {
  await page.waitForSelector(
    `.page[data-page-number = "${pageNumber}"] .canvasWrapper canvas`
  );
  return page.evaluate(pageN => {
    const canvas = document.querySelector(
      `.page[data-page-number = "${pageN}"] .canvasWrapper canvas`
    );
    const { data } = canvas
      .getContext("2d", { willReadFrequently: true })
      .getImageData(0, 0, canvas.width, canvas.height);
    // A highlight is a saturated and bright color: the difference between
    // the channels rules out the paper and the (grey) text, and the maximum
    // rules out the dark colors which the text could be drawn with.
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2];
      const max = Math.max(r, g, b);
      if (max - Math.min(r, g, b) > 60 && max > 120) {
        count += 1;
      }
    }
    return count;
  }, pageNumber);
}

// The text under a highlight gets the pointer events, hence puppeteer refuses
// to click on the annotation itself.
async function doubleClickAnnotation(page, id) {
  const selector = getAnnotationSelector(id);
  await page.waitForSelector(selector, { visible: true });
  await page.$eval(selector, el => el.scrollIntoView({ block: "center" }));
  const { x, y, width, height } = await getRect(page, selector);
  await page.mouse.click(x + width / 2, y + height / 2, { count: 2 });
}

describe("Highlight Editor", () => {
  describe("Editor must be removed without exception", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must scroll and check that the draw layer is there", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForTextToBe(page, "#viewer-alert", "Highlight added");

          const oneToOne = Array.from(new Array(13).keys(), n => n + 2).concat(
            Array.from(new Array(13).keys(), n => 13 - n)
          );
          for (const pageNumber of oneToOne) {
            await scrollIntoView(
              page,
              `.page[data-page-number = "${pageNumber}"]`
            );
          }

          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight`,
            { visible: true }
          );
        })
      );
    });
  });

  describe("Editor must keep selected", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must stack the outline with its highlight", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const outline = `.page[data-page-number = "1"] svg.highlightOutline.selected`;
          await page.waitForSelector(outline);

          const [zIndex, outlineZIndex, isAfter] = await page.evaluate(sel => {
            const outlineSVG = document.querySelector(sel);
            const highlight = document.querySelector("svg.highlight");
            return [
              getComputedStyle(highlight).zIndex,
              getComputedStyle(outlineSVG).zIndex,
              !!(
                highlight.compareDocumentPosition(outlineSVG) &
                Node.DOCUMENT_POSITION_FOLLOWING
              ),
            ];
          }, outline);
          expect(outlineZIndex).withContext(browserName).toEqual(zIndex);
          expect(isAfter).withContext(browserName).toBeTrue();
        })
      );
    });

    it("must scroll and check that the highlight is selected", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );

          const oneToOne = Array.from(new Array(13).keys(), n => n + 2).concat(
            Array.from(new Array(13).keys(), n => 13 - n)
          );
          for (const pageNumber of oneToOne) {
            await scrollIntoView(
              page,
              `.page[data-page-number = "${pageNumber}"]`
            );
          }

          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );
        })
      );
    });
  });

  describe("The default color must have the correct value", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "red=#AB0000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must highlight with red color", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );

          const usedColor = await page.evaluate(() => {
            const highlight = document.querySelector(
              `.page[data-page-number = "1"] .canvasWrapper > svg.highlight`
            );
            return highlight.getAttribute("fill");
          });

          expect(usedColor).withContext(`In ${browserName}`).toEqual("#AB0000");
        })
      );
    });
  });

  describe("Invisible editor must change its color", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "yellow=#FFFF98,green=#53FFBC" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must scroll and change the color without exceptions", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );

          for (const pageNumber of Array.from(
            new Array(13).keys(),
            n => n + 2
          )) {
            await scrollIntoView(
              page,
              `.page[data-page-number = "${pageNumber}"]`
            );
          }
          await page.waitForSelector(
            `.page[data-page-number = "14"] .textLayer .endOfContent`
          );

          await highlightSpan(page, 14, "References");
          const editorSelector = getEditorSelector(1);
          await page.waitForSelector(
            `.page[data-page-number = "14"] svg.highlightOutline.selected`
          );
          await selectAll(page);
          await page.waitForSelector(
            `${editorSelector} .editToolbar button.colorPicker`
          );
          await page.click(`${editorSelector} .editToolbar button.colorPicker`);
          await page.waitForSelector(
            `${editorSelector} .editToolbar button[title = "Green"]`
          );
          await page.click(
            `${editorSelector} .editToolbar button[title = "Green"]`
          );
          await page.waitForSelector(
            `.page[data-page-number = "14"] svg.highlight[fill = "#53FFBC"]`
          );

          for (const pageNumber of Array.from(
            new Array(13).keys(),
            n => 13 - n
          )) {
            await scrollIntoView(
              page,
              `.page[data-page-number = "${pageNumber}"]`
            );
          }

          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#53FFBC"]`
          );
        })
      );
    });
  });

  describe("Highlight data serialization", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "red=#AB0000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must be correctly serialized", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );

          await waitForSerialized(page, 1);
          const serialized = (await getSerialized(page))[0];
          expect(serialized.annotationType)
            .withContext(`In ${browserName}`)
            .toEqual(9);
          expect(serialized.color)
            .withContext(`In ${browserName}`)
            .toEqual([0xab, 0, 0]);

          // We don't check the quadPoints and outlines values because they're
          // dependent on the font used in the text layer.
          expect(serialized.quadPoints.length)
            .withContext(`In ${browserName}`)
            .toEqual(8);
          expect(serialized.outlines.length)
            .withContext(`In ${browserName}`)
            .toEqual(1);
          expect(serialized.outlines[0].length)
            .withContext(`In ${browserName}`)
            .toEqual(8);
        })
      );
    });
  });

  describe("Color picker and keyboard", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        {
          highlightEditorColors:
            "yellow=#FFFF00,green=#00FF00,blue=#0000FF,pink=#FF00FF,red=#FF0000",
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that we can use the keyboard to select a color", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          const sel = getEditorSelector(0);

          await highlightSpan(page, 1, "Abstract");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );

          await page.waitForSelector(`${sel} .editToolbar button.colorPicker`);
          await page.click(`${sel} .editToolbar button.colorPicker`);
          await page.waitForSelector(
            `${sel} .editToolbar button[title = "Red"]`
          );
          await page.click(`${sel} .editToolbar button[title = "Red"]`);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FF0000"]`
          );

          await page.keyboard.press("ArrowUp");
          await page.waitForSelector(
            `${sel} .editToolbar button[title = "Pink"]:focus`
          );
          await page.keyboard.press("Enter");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FF00FF"]`
          );

          await page.keyboard.press("ArrowUp");
          await page.waitForSelector(
            `${sel} .editToolbar button[title = "Blue"]:focus`
          );
          await page.keyboard.press(" ");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#0000FF"]`
          );

          await page.keyboard.press("ArrowLeft");
          await page.waitForSelector(
            `${sel} .editToolbar button[title = "Green"]:focus`
          );
          await page.keyboard.press("Enter");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#00FF00"]`
          );

          await page.keyboard.press("ArrowRight");
          await page.waitForSelector(
            `${sel} .editToolbar button[title = "Blue"]:focus`
          );
          await page.keyboard.press("Enter");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#0000FF"]`
          );

          await page.keyboard.press("ArrowDown");
          await page.waitForSelector(
            `${sel} .editToolbar button[title = "Pink"]:focus`
          );
          await page.keyboard.press(" ");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FF00FF"]`
          );

          for (let i = 0; i < 4; i++) {
            await page.keyboard.press("ArrowUp");
          }
          await page.waitForSelector(
            `${sel} .editToolbar button.colorPicker .dropdown.hidden`
          );
          await page.keyboard.press("ArrowDown");
          await page.waitForSelector(
            `${sel} .editToolbar button.colorPicker .dropdown:not(.hidden)`
          );
          await page.keyboard.press("ArrowUp");
          await page.waitForSelector(
            `${sel} .editToolbar button.colorPicker .dropdown.hidden`
          );
          await page.keyboard.press(" ");
          await page.waitForSelector(
            `${sel} .editToolbar button.colorPicker .dropdown:not(.hidden)`
          );
        })
      );
    });
  });

  describe("Text highlights aren't draggable", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "red=#AB0000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that a text highlight don't move when arrows are pressed", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );
          await page.focus(editorSelector);

          const xy = await getXY(page, editorSelector);
          for (let i = 0; i < 5; i++) {
            await kbBigMoveLeft(page);
          }
          expect(await getXY(page, editorSelector))
            .withContext(`In ${browserName}`)
            .toEqual(xy);

          for (let i = 0; i < 5; i++) {
            await kbBigMoveUp(page);
          }
          expect(await getXY(page, editorSelector))
            .withContext(`In ${browserName}`)
            .toEqual(xy);
        })
      );
    });
  });

  describe("Color picker and click outside", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the dropdown is hidden", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          const sel = getEditorSelector(0);

          await highlightSpan(page, 1, "Abstract");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );

          await page.waitForSelector(`${sel} .editToolbar button.colorPicker`);
          await page.click(`${sel} .editToolbar button.colorPicker`);
          await page.waitForSelector(
            `${sel} .editToolbar button[title = "Red"]`
          );
          const rect = await getSpanRectFromText(page, 1, "Abstract");
          await page.mouse.click(rect.x, rect.y - rect.height);
          await page.waitForSelector(
            `${sel} .editToolbar button.colorPicker .dropdown.hidden`
          );
        })
      );
    });
  });

  describe("Color picker can annoy the user when selecting some text", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that editor is unselected when the mouse is down on the text layer", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          const sel = getEditorSelector(0);

          await highlightSpan(page, 1, "Abstract");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );

          await page.waitForSelector(`${sel} .editToolbar button.colorPicker`);

          const rect = await getSpanRectFromText(page, 1, "Abstract");
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          await page.mouse.click(x, y - rect.height);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline:not(.selected)`
          );
        })
      );
    });
  });

  describe("Free highlight thickness can be changed", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "empty.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "yellow=#000000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the thickness is correctly updated", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const rect = await getRect(page, ".annotationEditorLayer");

          for (let i = 0; i < 3; i++) {
            const x = rect.x + 120 + i * 120;
            const y = rect.y + 120 + i * 120;
            const clickHandle = await waitForPointerUp(page);
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x + 100, y + 100);
            await page.mouse.up();
            await awaitPromise(clickHandle);

            await page.waitForSelector(getEditorSelector(i));
          }

          let value = 12;
          await waitForSerialized(page, 3);
          let serialized = await getSerialized(page);
          expect(serialized.map(x => x.thickness))
            .withContext(`In ${browserName}`)
            .toEqual([value, value, value]);

          await selectAll(page);

          const editorSelector = getEditorSelector(0);
          const { width: prevWidth } = await getRect(page, editorSelector);

          value = 24;
          await page.evaluate(val => {
            window.PDFViewerApplication.eventBus.dispatch(
              "switchannotationeditorparams",
              {
                source: null,
                type: window.pdfjsLib.AnnotationEditorParamsType
                  .HIGHLIGHT_THICKNESS,
                value: val,
              }
            );
          }, value);

          await page.waitForFunction(
            (w, sel) =>
              document.querySelector(sel).getBoundingClientRect().width !== w,
            {},
            prevWidth,
            editorSelector
          );

          await waitForSerialized(page, 3);
          serialized = await getSerialized(page);
          expect(serialized.map(x => x.thickness))
            .withContext(`In ${browserName}`)
            .toEqual([value, value, value]);
        })
      );
    });
  });

  describe("Free highlight drawing state", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must be cleared when the pointer is released outside the text layer", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const rect = await getRect(page, ".textLayer");
          const x = rect.x + 40;
          const y = rect.y + 40;
          const clickHandle = await waitForPointerUp(page);

          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.waitForSelector(".textLayer.highlighting.free");
          await page.mouse.move(x + 40, y + 40);
          await page.mouse.move(rect.x - 10, y);
          await page.mouse.up();
          await awaitPromise(clickHandle);

          await page.waitForSelector(".textLayer.highlighting:not(.free)", {
            visible: true,
          });
          const isFree = await page.$eval(".textLayer", element =>
            element.classList.contains("free")
          );
          expect(isFree).withContext(`In ${browserName}`).toEqual(false);
        })
      );
    });
  });

  describe("Highlight with the keyboard", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that some text has been highlighted", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          const sel = getEditorSelector(0);

          const spanRect = await getRect(
            page,
            `.page[data-page-number="1"] > .textLayer > span`
          );
          await page.keyboard.down("Shift");
          await page.mouse.click(
            spanRect.x + 1,
            spanRect.y + spanRect.height / 2,
            { count: 2 }
          );
          for (let i = 0; i < 6; i++) {
            await page.keyboard.press("ArrowRight");
          }
          await page.keyboard.press("ArrowDown");
          // Here and elsewhere, we add a small delay between press and release
          // to make sure that a keyup event for Shift is triggered after
          // selectionchange (it's why adding the delay on the last before
          // releasing shift is enough).
          // It works with a value of 10ms, but we use 100ms to be sure.
          await page.keyboard.press("ArrowDown", { delay: 100 });
          await page.keyboard.up("Shift");

          await page.waitForSelector(sel);

          const [w, h] = await page.evaluate(s => {
            const {
              style: { width, height },
            } = document.querySelector(s);
            return [parseFloat(width), parseFloat(height)];
          }, sel);

          // w & h are the width and height of the highlight in percent.
          // We expect the highlight to be around 73% wide and 9% high.
          // We allow a 2% margin of error because of the font used in the text
          // layer we can't be sure of the dimensions.
          expect(Math.abs(w - 73) <= 2)
            .withContext(`In ${browserName}`)
            .toBeTrue();
          expect(Math.abs(h - 9) <= 2)
            .withContext(`In ${browserName}`)
            .toBeTrue();
        })
      );
    });
  });

  describe("Free highlight is drawn at the right place after having been rotated (bug 1879108)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "empty.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "yellow=#000000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that highlight is at the correct position", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const rect = await getRect(page, ".annotationEditorLayer");

          const clickHandle = await waitForPointerUp(page);
          await page.mouse.move(rect.x + 120, rect.y + 120);
          await page.mouse.down();
          await page.mouse.move(rect.x + 220, rect.y + 220);
          await page.mouse.up();
          await awaitPromise(clickHandle);

          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(editorSelector);

          await page.evaluate(() => {
            window.PDFViewerApplication.rotatePages(90);
          });
          await page.waitForSelector(
            ".annotationEditorLayer[data-main-rotation='90']"
          );
          await selectAll(page);

          const { width: prevWidth } = await getRect(page, editorSelector);

          await page.evaluate(val => {
            window.PDFViewerApplication.eventBus.dispatch(
              "switchannotationeditorparams",
              {
                source: null,
                type: window.pdfjsLib.AnnotationEditorParamsType
                  .HIGHLIGHT_THICKNESS,
                value: val,
              }
            );
          }, 24);

          await page.waitForFunction(
            (w, sel) =>
              document.querySelector(sel).getBoundingClientRect().width !== w,
            {},
            prevWidth,
            editorSelector
          );

          const rectDiv = await getRect(page, editorSelector);
          const rectSVG = await getRect(page, "svg.highlight.free");

          expect(Math.abs(rectDiv.x - rectSVG.x) <= 2)
            .withContext(`In ${browserName}`)
            .toBeTrue();
          expect(Math.abs(rectDiv.y - rectSVG.y) <= 2)
            .withContext(`In ${browserName}`)
            .toBeTrue();
          expect(Math.abs(rectDiv.height - rectSVG.height) <= 2)
            .withContext(`In ${browserName}`)
            .toBeTrue();
          expect(Math.abs(rectDiv.width - rectSVG.width) <= 2)
            .withContext(`In ${browserName}`)
            .toBeTrue();
        })
      );
    });
  });

  describe("Highlight links", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "bug1868759.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "red=#AB0000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that it's possible to highlight a part of a link", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Questions courantes", 0.75, 0.5);
          const usedColor = await page.evaluate(() => {
            const highlight = document.querySelector(
              `.page[data-page-number = "1"] .canvasWrapper > svg.highlight`
            );
            return highlight.getAttribute("fill");
          });

          expect(usedColor).withContext(`In ${browserName}`).toEqual("#AB0000");
        })
      );
    });
  });

  describe("Highlight forms", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "issue12233.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "red=#AB0000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that it's possible to highlight a part of a form", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const rect1 = await getRect(page, "#pdfjs_internal_id_5R");
          const rect2 = await getRect(page, "#pdfjs_internal_id_16R");

          const x1 = rect1.x + rect1.width / 2;
          const y1 = rect1.y + rect1.height / 2;
          const x2 = rect2.x + rect2.width / 2;
          const y2 = rect2.y + rect2.height / 2;
          const clickHandle = await waitForPointerUp(page);
          await page.mouse.move(x1, y1);
          await page.mouse.down();
          await page.mouse.move(x2, y2);
          await page.mouse.up();
          await awaitPromise(clickHandle);

          await page.waitForSelector(getEditorSelector(0));
          const usedColor = await page.evaluate(() => {
            const highlight = document.querySelector(
              `.page[data-page-number = "1"] .canvasWrapper > svg.highlight`
            );
            return highlight.getAttribute("fill");
          });

          expect(usedColor).withContext(`In ${browserName}`).toEqual("#AB0000");
        })
      );
    });
  });

  describe("Send a message when some text is selected", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        `.page[data-page-number = "1"] .endOfContent`,
        null,
        {
          eventBusSetup: eventBus => {
            window.editingEvents = [];
            eventBus.on("editingstateschanged", ({ details }) => {
              window.editingEvents.push(details);
            });
          },
        },
        { highlightEditorColors: "red=#AB0000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that a message is sent on selection", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const rect = await getSpanRectFromText(page, 1, "Abstract");
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          await page.mouse.click(x, y, { count: 2, delay: 100 });
          await page.waitForFunction(() => window.editingEvents.length > 0);

          let editingEvent = await page.evaluate(() => {
            const e = window.editingEvents[0];
            window.editingEvents.length = 0;
            return e;
          });
          expect(editingEvent.isEditing)
            .withContext(`In ${browserName}`)
            .toBeFalse();
          expect(editingEvent.hasSelectedText)
            .withContext(`In ${browserName}`)
            .toBeTrue();

          // Click somewhere to unselect the current selection.
          await page.mouse.click(rect.x + rect.width + 10, y, { count: 1 });
          await page.waitForFunction(() => window.editingEvents.length > 0);
          editingEvent = await page.evaluate(() => {
            const e = window.editingEvents[0];
            window.editingEvents.length = 0;
            return e;
          });
          expect(editingEvent.hasSelectedText)
            .withContext(`In ${browserName}`)
            .toBeFalse();

          await page.mouse.click(x, y, { count: 2, delay: 100 });
          await page.waitForFunction(() => window.editingEvents.length > 0);

          await page.evaluate(() => {
            window.PDFViewerApplication.eventBus.dispatch("editingaction", {
              name: "highlightSelection",
            });
          });

          await page.waitForSelector(getEditorSelector(0));
          const usedColor = await page.evaluate(() => {
            const highlight = document.querySelector(
              `.page[data-page-number = "1"] .canvasWrapper > svg.highlight`
            );
            return highlight.getAttribute("fill");
          });

          expect(usedColor).withContext(`In ${browserName}`).toEqual("#AB0000");
        })
      );
    });
  });

  describe("Highlight and caret browsing", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        {
          eventBusSetup: eventBus => {
            eventBus.on("annotationeditoruimanager", ({ uiManager }) => {
              window.uiManager = uiManager;
            });
          },
        },
        {
          highlightEditorColors: "red=#AB0000",
          supportsCaretBrowsingMode: true,
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the caret can move a highlighted text", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await unselectEditor(page, editorSelector);

          await setCaretAt(
            page,
            1,
            "Dynamic languages such as JavaScript are more difﬁcult to com-",
            1
          );
          await page.keyboard.press("ArrowUp");
          const caret = await page.evaluate(() => {
            const selection = window.getSelection();
            return [selection.anchorNode.textContent, selection.anchorOffset];
          });

          expect(caret)
            .withContext(`In ${browserName}`)
            .toEqual(["Abstract\n", 1]);
        })
      );
    });

    it("must check that selection is correctly highlighted on arrow down key pressed", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await setCaretAt(
            page,
            1,
            "Dynamic languages such as JavaScript are more difﬁcult to com-",
            15
          );
          await page.keyboard.down("Shift");
          await page.keyboard.press("ArrowDown", { delay: 100 });
          await page.keyboard.up("Shift");

          await page.waitForSelector(getEditorSelector(0));
          const usedColor = await page.evaluate(() => {
            const highlight = document.querySelector(
              `.page[data-page-number = "1"] .canvasWrapper > svg.highlight`
            );
            return highlight.getAttribute("fill");
          });

          expect(usedColor).withContext(`In ${browserName}`).toEqual("#AB0000");
        })
      );
    });

    it("must check that an highlight can be left with the keyboard", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          if (browserName === "chrome") {
            // Caret browsing mode cannot be used in Chrome.
            return;
          }

          await switchToHighlight(page);

          let rect = await getSpanRectFromText(
            page,
            1,
            "Dynamic languages such as JavaScript are more difﬁcult to com-"
          );
          await page.mouse.click(rect.x + 5, rect.y + rect.height / 2);
          await page.keyboard.down("Shift");
          for (let i = 0; i < 10; i++) {
            await page.keyboard.press("ArrowRight");
          }
          const focusOffset = await page.evaluate(
            () => window.getSelection().focusOffset
          );
          await page.keyboard.up("Shift");

          await page.waitForSelector(getEditorSelector(0));

          for (let i = 0; i < 5; i++) {
            await page.keyboard.press("ArrowRight");
          }

          let offset = await page.evaluate(
            () => window.getSelection().anchorOffset
          );

          expect(offset)
            .withContext(`In ${browserName}`)
            .toEqual(focusOffset + 4);

          rect = await getSpanRectFromText(
            page,
            1,
            "experience and enable a new generation of applications, virtual ma-"
          );
          await page.mouse.click(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2
          );
          await page.keyboard.down("Shift");
          for (let i = 0; i < 10; i++) {
            await page.keyboard.press("ArrowRight");
          }
          const anchorOffset = await page.evaluate(
            () => window.getSelection().anchorOffset
          );
          await page.keyboard.up("Shift");

          await page.waitForSelector(getEditorSelector(1));

          for (let i = 0; i < 5; i++) {
            await page.keyboard.press("ArrowLeft");
          }

          offset = await page.evaluate(
            () => window.getSelection().anchorOffset
          );

          expect(offset)
            .withContext(`In ${browserName}`)
            .toEqual(anchorOffset - 4);
        })
      );
    });
  });

  describe("Editor must be removed in using the space key on the delete button", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the highlight has been deleted", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await waitForSerialized(page, 1);
          await page.waitForSelector(`${editorSelector} button.deleteButton`);

          await page.focus(`${editorSelector} button.deleteButton`);
          await page.keyboard.press(" ");

          await waitForSerialized(page, 0);
        })
      );
    });
  });

  describe("Thickness must be enabled when there's no selected highlights", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check the thickness input state", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);

          const rect = await getRect(page, ".annotationEditorLayer");

          const clickHandle = await waitForPointerUp(page);
          await page.mouse.move(rect.x + 5, rect.y + 5);
          await page.mouse.down();
          await page.mouse.move(rect.x + 100, rect.y + 100);
          await page.mouse.up();
          await awaitPromise(clickHandle);

          await page.waitForSelector(getEditorSelector(1));
          await page.waitForSelector(
            "#editorFreeHighlightThickness:not([disabled])"
          );

          await page.click(editorSelector);
          await page.waitForSelector(editorSelector);
          await page.waitForSelector("#editorFreeHighlightThickness[disabled]");

          await switchToHighlight(page, /* disable */ true);
          await switchToHighlight(page);

          await page.waitForSelector(
            "#editorFreeHighlightThickness:not([disabled])"
          );
        })
      );
    });
  });

  describe("Highlight quad points", () => {
    async function checkQuadPoints(file, text, expected, xRatio) {
      await withHighlight(file, async (browserName, page) => {
        await highlightSpan(page, 1, text, xRatio);
        await waitForSerialized(page, 1);
        const points = await getFirstSerialized(page, e => e.quadPoints);
        expect(points.length).withContext(browserName).toEqual(expected.length);
        expect(points.every((x, i) => Math.abs(x - expected[i]) <= 5))
          .withContext(`In ${browserName} (got ${points})`)
          .toBeTrue();
      });
    }

    it("positions the highlight over the selected word", async () => {
      await checkQuadPoints(
        "tracemonkey.pdf",
        "Languages",
        [263, 696, 346, 696, 263, 674, 346, 674]
      );
    });

    it("accounts for a translated page", async () => {
      await checkQuadPoints(
        "issue18360.pdf",
        "Hello World",
        [148, 637, 176, 637, 148, 624, 176, 624],
        0.25
      );
    });
  });

  describe("Editor must be unselected when the color picker is Escaped", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the highlight editor is unselected", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await page.focus(`${editorSelector} button.colorPicker`);

          await page.keyboard.press("Escape");
          await waitForUnselectedEditor(page, editorSelector);
        })
      );
    });
  });

  describe("Highlight editor mustn't be moved when close to the page limits", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check the editor coordinates", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const rect = await getRect(page, ".annotationEditorLayer");

          const clickHandle = await waitForPointerUp(page);
          await page.mouse.move(rect.x + 1, rect.y + 50);
          await page.mouse.down();
          await page.mouse.move(rect.x + 1, rect.y + 100);
          await page.mouse.up();
          await awaitPromise(clickHandle);

          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(editorSelector);

          const { x: editorX } = await getRect(page, editorSelector);

          expect(editorX < rect.x)
            .withContext(`In ${browserName}`)
            .toBeTrue();
        })
      );
    });
  });

  describe("Show/hide all the highlights", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the highlights are correctly hidden/shown", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const rect = await getRect(page, ".annotationEditorLayer");
          const clickHandle = await waitForPointerUp(page);
          await page.mouse.move(rect.x + 20, rect.y + 20);
          await page.mouse.down();
          await page.mouse.move(rect.x + 20, rect.y + 120);
          await page.mouse.up();
          await awaitPromise(clickHandle);

          const firstEditorSelector = getEditorSelector(0);
          await page.waitForSelector(firstEditorSelector);

          await highlightSpan(page, 1, "Languages");
          const secondEditorSelector = getEditorSelector(1);

          await page.click("#editorHighlightShowAll");
          await page.waitForSelector(`${firstEditorSelector}.hidden`);
          await page.waitForSelector(`${secondEditorSelector}.hidden`);

          await page.click("#editorHighlightShowAll");
          await page.waitForSelector(`${firstEditorSelector}:not(.hidden)`);
          await page.waitForSelector(`${secondEditorSelector}:not(.hidden)`);

          await page.click("#editorHighlightShowAll");
          await page.waitForSelector(`${firstEditorSelector}.hidden`);
          await page.waitForSelector(`${secondEditorSelector}.hidden`);

          const oneToOne = Array.from(new Array(13).keys(), n => n + 2).concat(
            Array.from(new Array(13).keys(), n => 13 - n)
          );
          for (const pageNumber of oneToOne) {
            await scrollIntoView(
              page,
              `.page[data-page-number = "${pageNumber}"]`
            );
            if (pageNumber === 14) {
              await page.click("#editorHighlightShowAll");
            }
          }

          await page.waitForSelector(`${firstEditorSelector}:not(.hidden)`);
          await page.waitForSelector(`${secondEditorSelector}:not(.hidden)`);
        })
      );
    });
  });

  describe("Highlight from floating highlight button", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "red=#AB0000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that clicking on the highlight floating button triggers an highlight", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          async function floatingHighlight(text, editorId) {
            const rect = await getSpanRectFromText(page, 1, text);
            const x = rect.x + rect.width / 2;
            const y = rect.y + rect.height / 2;
            await page.mouse.click(x, y, { count: 2, delay: 100 });

            await page.waitForSelector(".highlightButton");
            await page.click(".highlightButton");

            await page.waitForSelector(getEditorSelector(editorId));
            const usedColor = await page.evaluate(() => {
              const highlight = document.querySelector(
                `.page[data-page-number = "1"] .canvasWrapper > svg.highlight`
              );
              return highlight.getAttribute("fill");
            });

            expect(usedColor)
              .withContext(`In ${browserName}`)
              .toEqual("#AB0000");
          }

          await floatingHighlight("Abstract", 0);

          // Disable editing mode, and highlight another string (issue 19369).
          await switchToHighlight(page, /* disable */ true);
          await floatingHighlight("Introduction", 1);
        })
      );
    });
  });

  describe("Floating highlight button in a RTL locale", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        60,
        null,
        { locale: "ar" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the floating toolbar is next to the selected text", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const { x, y, width, height } = await getSpanRectFromText(
            page,
            1,
            "Abstract"
          );
          await page.mouse.click(x + width / 2, y + height / 2, {
            count: 2,
            delay: 100,
          });

          const toolbar = await page.waitForSelector(".editToolbar", {
            visible: true,
          });
          const {
            left,
            height: actualHeight,
            offsetHeight,
          } = await toolbar.evaluate(el => {
            const rect = el.getBoundingClientRect();
            return {
              left: rect.left,
              height: rect.height,
              offsetHeight: el.offsetHeight,
            };
          });
          expect(actualHeight)
            .withContext(`Toolbar height in ${browserName}`)
            .toBeCloseTo(offsetHeight, 0);

          // In RTL, the left edge of the toolbar is aligned on the left edge
          // of the selection (bug 2060032).
          expect(left).withContext(`In ${browserName}`).toBeCloseTo(x, 0);
        })
      );
    });
  });

  describe("Floating highlight button after the page has been rotated", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the floating toolbar follows the page rotation", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // Wait for the re-render, otherwise the text layer is still being
          // rebuilt when we read the span position below and we'd get a stale
          // (zero) rectangle.
          const handle = await waitForPageRendered(page, 1);
          await page.evaluate(() => {
            window.PDFViewerApplication.rotatePages(90);
          });
          await page.waitForSelector(
            ".annotationEditorLayer[data-main-rotation='90']"
          );
          await awaitPromise(handle);

          const { x, y, width, height } = await getSpanRectFromText(
            page,
            1,
            "Abstract"
          );
          await page.mouse.click(x + width / 2, y + height / 2, {
            count: 2,
            delay: 100,
          });

          const toolbar = await page.waitForSelector(".editToolbar", {
            visible: true,
          });

          const { transform, transformOrigin, parentIsPage } =
            await toolbar.evaluate(el => ({
              transform: el.style.transform,
              transformOrigin: el.style.transformOrigin,
              parentIsPage: el.parentElement.classList.contains("page"),
            }));

          expect(parentIsPage).withContext(`In ${browserName}`).toBeTrue();
          expect(transform)
            .withContext(`In ${browserName}`)
            .toContain("rotate(90deg)");
          expect(transform)
            .withContext(`In ${browserName}`)
            .toContain("translateY(var(--editor-toolbar-vert-offset))");
          // In LTR the toolbar is anchored on its top-right corner (the
          // browser normalizes the "100% 0" we set to e.g. "100% 0px").
          expect(transformOrigin.startsWith("100%"))
            .withContext(`In ${browserName}: ${transformOrigin}`)
            .toBeTrue();

          // The toolbar must stay next to the selected text.
          const toolbarRect = await toolbar.evaluate(el => {
            const { left, top, right, bottom } = el.getBoundingClientRect();
            return { left, top, right, bottom };
          });
          const closeToSelection =
            toolbarRect.right >= x - 60 &&
            toolbarRect.left <= x + width + 60 &&
            toolbarRect.bottom >= y - 60 &&
            toolbarRect.top <= y + height + 60;
          expect(closeToSelection)
            .withContext(
              `In ${browserName}: toolbar ${JSON.stringify(
                toolbarRect
              )} vs selection ${JSON.stringify({ x, y, width, height })}`
            )
            .toBeTrue();
        })
      );
    });
  });

  describe("Floating highlight button when the page is redrawn", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the floating toolbar isn't removed when the page is redrawn", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // Show the floating toolbar by selecting some text.
          const { x, y, width, height } = await getSpanRectFromText(
            page,
            1,
            "Abstract"
          );
          await page.mouse.click(x + width / 2, y + height / 2, {
            count: 2,
            delay: 100,
          });
          await page.waitForSelector(".editToolbar", { visible: true });

          // Redraw the page the same way as when the window is moved to a
          // screen with a different pixel ratio.
          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.getPageView(0).reset({
              keepAnnotationLayer: true,
              keepAnnotationEditorLayer: true,
              keepXfaLayer: true,
              keepTextLayer: true,
              keepCanvasWrapper: true,
            });
          });

          // The toolbar must still be present and visible.
          const toolbar = await page.waitForSelector(".editToolbar", {
            visible: true,
          });
          const onPage = await toolbar.evaluate(el =>
            el.parentElement.classList.contains("page")
          );
          expect(onPage).withContext(`In ${browserName}`).toBeTrue();
        })
      );
    });
  });

  describe("Text layer must have the focus before highlights", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check the focus order", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await highlightSpan(page, 1, "Languages");

          const editorSelector = getEditorSelector(1);
          await page.focus(editorSelector);

          await kbFocusPrevious(page);
          await page.waitForSelector(
            `.page[data-page-number="1"] > .textLayer:focus`
          );

          await kbFocusNext(page);
          await page.waitForSelector(`${editorSelector}:focus`);
        })
      );
    });
  });

  describe("Undo a highlight", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that a highlight can be undone", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);

          await kbUndo(page);
          await waitForSerialized(page, 1);
          await page.waitForSelector(editorSelector);
        })
      );
    });
  });

  describe("Delete a highlight and undo it an other page", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        {
          highlightEditorColors:
            "yellow=#FFFF00,green=#00FF00,blue=#0000FF,pink=#FF00FF,red=#FF0000",
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that a highlight can be undone", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);

          const twoToFourteen = Array.from(new Array(13).keys(), n => n + 2);
          for (const pageNumber of twoToFourteen) {
            const pageSelector = `.page[data-page-number = "${pageNumber}"]`;
            await scrollIntoView(page, pageSelector);
          }

          await kbUndo(page);
          await waitForSerialized(page, 1);

          const thirteenToOne = Array.from(new Array(13).keys(), n => 13 - n);
          for (const pageNumber of thirteenToOne) {
            const pageSelector = `.page[data-page-number = "${pageNumber}"]`;
            await scrollIntoView(page, pageSelector);
          }

          await page.waitForSelector(editorSelector);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FFFF00"]`
          );
        })
      );
    });
  });

  describe("Delete a highlight, scroll and undo it", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        {
          highlightEditorColors:
            "yellow=#FFFF00,green=#00FF00,blue=#0000FF,pink=#FF00FF,red=#FF0000",
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that a highlight can be undone", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);

          const twoToOne = Array.from(new Array(13).keys(), n => n + 2).concat(
            Array.from(new Array(13).keys(), n => 13 - n)
          );
          for (const pageNumber of twoToOne) {
            const pageSelector = `.page[data-page-number = "${pageNumber}"]`;
            await scrollIntoView(page, pageSelector);
          }

          await kbUndo(page);
          await waitForSerialized(page, 1);
          await page.waitForSelector(editorSelector);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FFFF00"]`
          );
        })
      );
    });
  });

  describe("Undo the last highlight after a page has been rendered again", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that undo removes the last highlight", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          const twoToFourteen = Array.from(new Array(13).keys(), n => n + 2);
          for (const pageNumber of twoToFourteen) {
            const pageSelector = `.page[data-page-number = "${pageNumber}"]`;
            await scrollIntoView(page, pageSelector);
          }
          await page.waitForSelector(
            `.page[data-page-number = "14"] .textLayer .endOfContent`
          );

          await highlightSpan(page, 14, "References");
          await waitForSerialized(page, 2);

          // Going back to the first page renders its editor layer again.
          const thirteenToOne = Array.from(new Array(13).keys(), n => 13 - n);
          for (const pageNumber of thirteenToOne) {
            const pageSelector = `.page[data-page-number = "${pageNumber}"]`;
            await scrollIntoView(page, pageSelector);
          }
          await page.waitForSelector(getEditorSelector(0));

          await kbUndo(page);
          await waitForSerialized(page, 1);

          const serialized = await getSerialized(page);
          expect(serialized[0].pageIndex)
            .withContext(`In ${browserName}`)
            .toEqual(0);
          await page.waitForSelector(getEditorSelector(0));
        })
      );
    });
  });

  describe("Use a toolbar overlapping an other highlight", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        {
          highlightEditorColors:
            "yellow=#FFFF00,green=#00FF00,blue=#0000FF,pink=#FF00FF,red=#FF0000",
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the toolbar is usable", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await setCaretAt(
            page,
            1,
            "Dynamic languages such as JavaScript are more difﬁcult to com-",
            0
          );
          await page.keyboard.down("Shift");
          for (let i = 0; i < 3; i++) {
            await page.keyboard.press("ArrowDown", { delay: 100 });
          }
          await page.keyboard.up("Shift");

          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(editorSelector);

          await setCaretAt(
            page,
            1,
            "handle all possible type combinations at runtime. We present an al-",
            0
          );
          await page.keyboard.down("Shift");
          for (let i = 0; i < 3; i++) {
            await page.keyboard.press("ArrowDown", { delay: 100 });
          }
          await page.keyboard.up("Shift");
          await page.waitForSelector(getEditorSelector(1));

          const rect = await getRect(page, editorSelector);
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          await page.mouse.click(x, y);

          await page.waitForSelector(
            `${editorSelector} .editToolbar button.colorPicker`
          );

          await page.click(`${editorSelector} .editToolbar button.colorPicker`);
          await page.waitForSelector(
            `${editorSelector} .editToolbar button[title = "Green"]`
          );
          await page.click(
            `${editorSelector} .editToolbar button[title = "Green"]`
          );
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#00FF00"]`
          );
        })
      );
    });
  });

  describe("Draw a free highlight with the pointer hovering an existing highlight", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that an existing highlight is ignored on hovering", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await waitForSerialized(page, 1);
          await unselectEditor(page, editorSelector);

          const clickHandle = await waitForPointerUp(page);
          const rect = await getSpanRectFromText(page, 1, "Abstract");
          const x = rect.x + rect.width / 2;
          let y = rect.y - rect.height;
          await page.mouse.move(x, y);

          const counterHandle = await page.evaluateHandle(sel => {
            const el = document.querySelector(sel);
            const counter = { count: 0 };
            el.addEventListener(
              "pointerover",
              () => {
                counter.count += 1;
              },
              { capture: true }
            );
            return counter;
          }, editorSelector);

          await page.mouse.down();
          await page.waitForSelector(
            `.page[data-page-number = "1"] .annotationEditorLayer.drawing`
          );
          for (
            const endY = rect.y + 2 * rect.height;
            y <= endY;
            y += rect.height / 10
          ) {
            await page.mouse.move(x, Math.round(y));
          }
          await page.mouse.up();
          await awaitPromise(clickHandle);
          await page.waitForSelector(
            `.page[data-page-number = "1"] .annotationEditorLayer:not(.drawing)`
          );

          const { count } = await counterHandle.jsonValue();
          expect(count).withContext(`In ${browserName}`).toEqual(0);
        })
      );
    });
  });

  describe("Select text with the pointer hovering an existing highlight", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that an existing highlight is ignored on hovering", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const text =
            "ternative compilation technique for dynamically-typed languages";
          // A triple-click can create highlights on both its second and third
          // clicks.
          await highlightSpan(page, 1, text);
          const editorSelector = getEditorSelector(0);
          await waitForSerialized(page, 1);
          await unselectEditor(page, editorSelector);

          const clickHandle = await waitForPointerUp(page);
          const rect = await getSpanRectFromText(page, 1, text);
          const x = Math.round(rect.x + rect.width / 2);
          let y = rect.y - 3 * rect.height;
          await page.mouse.move(x, y);

          const counterHandle = await page.evaluateHandle(sel => {
            const el = document.querySelector(sel);
            const counter = { count: 0 };
            el.addEventListener(
              "pointerover",
              () => {
                counter.count += 1;
              },
              { capture: true }
            );
            return counter;
          }, editorSelector);

          await page.mouse.down();
          await page.waitForSelector(
            `.page[data-page-number = "1"] .textLayer.selecting`
          );
          for (
            const endY = rect.y + 3 * rect.height;
            y <= endY;
            y += rect.height / 10
          ) {
            await page.mouse.move(x, Math.round(y));
          }
          await page.mouse.up();
          await awaitPromise(clickHandle);
          await page.waitForSelector(
            `.page[data-page-number = "1"] .textLayer:not(.selecting)`
          );

          const { count } = await counterHandle.jsonValue();
          expect(count).withContext(`In ${browserName}`).toEqual(0);
        })
      );
    });
  });

  describe("Highlight with the floating button in a pdf containing a FreeText", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "file_pdfjs_test.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "red=#AB0000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the highlight is created", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const rect = await getSpanRectFromText(page, 1, "In production");
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          await page.mouse.click(x, y, { count: 3, delay: 100 });

          await page.waitForSelector(".highlightButton");
          await page.click(".highlightButton");

          await page.waitForSelector(getEditorSelector(0));
          const usedColor = await page.evaluate(() => {
            const highlight = document.querySelector(
              `.page[data-page-number = "1"] .canvasWrapper > svg.highlight`
            );
            return highlight.getAttribute("fill");
          });

          expect(usedColor).withContext(`In ${browserName}`).toEqual("#AB0000");
        })
      );
    });
  });

  describe("Highlight (edit existing in double clicking on it)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "highlights.pdf",
        ".annotationEditorLayer",
        null,
        null,
        {
          highlightEditorColors:
            "yellow=#FFFF00,green=#00FF00,blue=#0000FF,pink=#FF00FF,red=#FF0102",
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must change the color of an highlight", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const modeChangedHandle = await waitForAnnotationModeChanged(page);
          await doubleClickAnnotation(page, "687R");
          await awaitPromise(modeChangedHandle);
          await page.waitForSelector("#highlightParamsToolbarContainer");

          const editorSelector = getEditorSelector(5);
          await page.waitForSelector(editorSelector);

          await waitAndClick(
            page,
            `${editorSelector} .editToolbar button.colorPicker`
          );
          await waitAndClick(
            page,
            `${editorSelector} .editToolbar button[title = "Red"]`
          );
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FF0102"]`
          );
        })
      );
    });
  });

  describe("Highlight (delete an existing annotation)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "highlight_popup.pdf",
        ".annotationEditorLayer"
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must delete an existing annotation and its popup", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const modeChangedHandle = await waitForAnnotationModeChanged(page);
          await doubleClickAnnotation(page, "24R");
          await awaitPromise(modeChangedHandle);
          await page.waitForSelector("#highlightParamsToolbarContainer");

          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(editorSelector);
          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 1);

          const serialized = await getSerialized(page);
          expect(serialized)
            .withContext(`In ${browserName}`)
            .toEqual([
              {
                pageIndex: 0,
                id: "24R",
                deleted: true,
                popupRef: "25R",
              },
            ]);
        })
      );
    });
  });

  describe("Free Highlight (edit existing in double clicking on it)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "highlights.pdf",
        ".annotationEditorLayer",
        null,
        null,
        {
          highlightEditorColors:
            "yellow=#FFFF00,green=#00FF00,blue=#0000FF,pink=#FF00FF,red=#FF0102",
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must change the color of a free highlight", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const modeChangedHandle = await waitForAnnotationModeChanged(page);
          await doubleClickAnnotation(page, "693R");
          await awaitPromise(modeChangedHandle);
          await page.waitForSelector("#highlightParamsToolbarContainer");

          const editorSelector = getEditorSelector(6);
          await page.waitForSelector(editorSelector);
          await page.focus(editorSelector);
          await waitForSelectedEditor(page, editorSelector);

          await waitAndClick(
            page,
            `${editorSelector} .editToolbar button.colorPicker`
          );
          await waitAndClick(
            page,
            `${editorSelector} .editToolbar button[title = "Red"]`
          );
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FF0102"]`
          );
        })
      );
    });
  });

  describe("Highlight editor mustn't throw when disabled", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "annotation-highlight.pdf",
        ".annotationEditorLayer"
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must enable & disable highlight mode successfully", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const modeChangedHandle = await waitForAnnotationModeChanged(page);
          await switchToHighlight(page);
          await awaitPromise(modeChangedHandle);

          await page.waitForSelector("#highlightParamsToolbarContainer", {
            visible: true,
          });
          await switchToHighlight(page, /* disable */ true);
          await page.waitForSelector("#highlightParamsToolbarContainer", {
            hidden: true,
          });
        })
      );
    });
  });

  it("draws a free highlight on an image in the struct tree", async () => {
    await withHighlight(
      "bug1708040.pdf",
      async (browserName, page) => {
        const rect = await getRect(page, `.textLayer span[role="img"]`);

        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        const clickHandle = await waitForPointerUp(page);
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(rect.x - 1, rect.y - 1);
        await page.mouse.up();
        await awaitPromise(clickHandle);

        await page.waitForSelector(getEditorSelector(0));
        const usedColor = await page.$eval(
          '.page[data-page-number="1"] .canvasWrapper > svg.highlight',
          highlight => highlight.getAttribute("fill")
        );
        expect(usedColor).withContext(browserName).toEqual("#AB0000");
      },
      { highlightEditorColors: "red=#AB0000" }
    );
  });

  describe("Undo deletion popup has the expected behaviour", () => {
    let pages;
    const editorSelector = getEditorSelector(0);

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        {
          highlightEditorColors:
            "yellow=#FFFF00,green=#00FF00,blue=#0000FF,pink=#FF00FF,red=#FF0000",
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that deleting a highlight can be undone using the undo button", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await page.waitForSelector("#editorUndoBarUndoButton", {
            visible: true,
          });
          await page.click("#editorUndoBarUndoButton");
          await waitForSerialized(page, 1);
          await page.waitForSelector(editorSelector);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FFFF00"]`
          );
        })
      );
    });

    it("must check that the popup disappears when the undo button is clicked", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await page.waitForSelector("#editorUndoBarUndoButton", {
            visible: true,
          });
          await page.click("#editorUndoBarUndoButton");
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });

    it("must check that the popup disappears when the close button is clicked", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await page.waitForSelector("#editorUndoBarCloseButton", {
            visible: true,
          });
          await page.click("#editorUndoBarCloseButton");
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });

    it("must check that the popup disappears when a new annotation is created", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          // TODO: remove the timeout and try to figure out a way to ensure that
          // the previous operations are fully processed before creating a new
          // highlight.
          // eslint-disable-next-line no-restricted-syntax
          await waitForTimeout(100);

          await highlightSpan(page, 1, "Introduction");
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });

    it("must check that the popup disappears when the print dialog is opened", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await page.evaluate(() => window.print());
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });

    it("must check that the popup disappears when the user clicks on the print button", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await page.click("#printButton");
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });

    it("must check that the popup disappears when the save dialog is opened", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await kbSave(page);
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });

    it("must check that the popup disappears when an option from the secondaryToolbar is used", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await page.click("#secondaryToolbarToggleButton");
          await page.click("#lastPage");
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });

    it("must check that the popup disappears when highlight mode is disabled", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await switchToHighlight(page, /* disable */ true);
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });

    it("must check that the popup disappears when a PDF is drag-and-dropped", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });
          const pdfPath = path.join(__dirname, "../pdfs/basicapi.pdf");
          const pdfData = fs.readFileSync(pdfPath).toString("base64");
          const dataTransfer = await page.evaluateHandle(data => {
            const transfer = new DataTransfer();
            const view = Uint8Array.fromBase64(data);
            const file = new File([view], "basicapi.pdf", {
              type: "application/pdf",
            });
            transfer.items.add(file);
            return transfer;
          }, pdfData);

          const dropSelector = "#viewer";
          await page.evaluate(
            (transfer, selector) => {
              const dropTarget = document.querySelector(selector);
              const event = new DragEvent("dragstart", {
                dataTransfer: transfer,
              });
              dropTarget.dispatchEvent(event);
            },
            dataTransfer,
            dropSelector
          );

          await page.evaluate(
            (transfer, selector) => {
              const dropTarget = document.querySelector(selector);
              const event = new DragEvent("drop", {
                dataTransfer: transfer,
                bubbles: true,
              });
              dropTarget.dispatchEvent(event);
            },
            dataTransfer,
            dropSelector
          );
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });

    it("must check that the undo deletion popup displays the correct message", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await waitForTextToBe(
            page,
            "#editorUndoBarMessage",
            "Highlight removed"
          );
        })
      );
    });

    it("must display correct message for multiple highlights", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await highlightSpan(page, 1, "Languages");

          await selectAll(page);
          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await waitForTextToBe(
            page,
            "#editorUndoBarMessage",
            `${FSI}2${PDI} annotations removed`
          );
        })
      );
    });

    it("must work properly when selecting undo by keyboard", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await page.waitForSelector("#editorUndoBarUndoButton", {
            visible: true,
          });
          await page.focus("#editorUndoBarUndoButton"); // we have to simulate focus like this to avoid the wait
          await page.keyboard.press("Enter");
          await waitForSerialized(page, 1);
          await page.waitForSelector(editorSelector);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FFFF00"]`
          );

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await page.waitForSelector("#editorUndoBarUndoButton", {
            visible: true,
          });
          await page.focus("#editorUndoBarUndoButton"); // we have to simulate focus like this to avoid the wait
          await page.keyboard.press(" ");
          await waitForSerialized(page, 1);
          await page.waitForSelector(editorSelector);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FFFF00"]`
          );
        })
      );
    });

    it("must dismiss itself when user presses space/enter key and undo key isn't focused", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);

          await page.waitForSelector(`${editorSelector} button.deleteButton`);
          await page.click(`${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);
          await page.waitForSelector("#editorUndoBar", { visible: true });

          await page.focus("#editorUndoBar");
          await page.keyboard.press("Enter");
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });
  });

  describe("Highlight mustn't trigger a scroll when edited", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("issue18911.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that there is no scroll because of focus", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const page4Selector = ".page[data-page-number = '4']";
          const page5Selector = ".page[data-page-number = '5']";
          await scrollIntoView(page, page4Selector);
          await page.waitForSelector(`${page5Selector} .annotationEditorLayer`);

          // When moving to page 4, the highlight editor mustn't be focused (it
          // was causing a scroll to page 5).
          // So here we're waiting a bit and checking that the page is still 4.
          // eslint-disable-next-line no-restricted-syntax
          await waitForTimeout(100);

          // Get the length of the intersection between two ranges.
          const inter = ([a, b], [c, d]) =>
            d < a || b < c ? 0 : Math.min(b, d) - Math.max(a, c);

          const page4Rect = await getRect(page, page4Selector);
          const page5Rect = await getRect(page, page5Selector);
          const viewportRect = await getRect(page, "#viewerContainer");
          const viewportRange = [
            viewportRect.y,
            viewportRect.y + viewportRect.height,
          ];

          const interPage4 = inter(
            [page4Rect.y, page4Rect.y + page4Rect.height],
            viewportRange
          );
          const interPage5 = inter(
            [page5Rect.y, page5Rect.y + page5Rect.height],
            viewportRange
          );
          expect(interPage4)
            .withContext(`In ${browserName}`)
            .toBeGreaterThan(0.5 * interPage5);
        })
      );
    });
  });

  describe("Highlight must be rotated when existing in the pdf", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("issue19424.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that there is no scroll because of focus", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.evaluate(() => {
            window.PDFViewerApplication.rotatePages(90);
          });
          await page.waitForSelector(
            ".annotationEditorLayer[data-main-rotation='90']"
          );
          await switchToHighlight(page);

          await page.waitForSelector(
            ".canvasWrapper svg[data-main-rotation='90']"
          );
        })
      );
    });
  });

  describe("Existing free highlight on a rotated page (issue 20153)", () => {
    it("must check that the highlight stays at the same place", async () => {
      await withPages(
        "issue20153.pdf",
        ".inkAnnotation",
        async (browserName, page) => {
          const expected = await getRect(page, ".inkAnnotation");
          await switchToHighlight(page);
          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(editorSelector);

          for (const selector of [
            editorSelector,
            ".canvasWrapper svg.highlight",
          ]) {
            const rect = await getRect(page, selector);
            for (const name of ["x", "y", "width", "height"]) {
              expect(Math.abs(rect[name] - expected[name]))
                .withContext(`${selector}, ${name} in ${browserName}`)
                .toBeLessThan(3);
            }
          }

          // The path must also be the same once the color has been changed.
          await selectEditor(page, editorSelector);
          await page.click("#editorHighlightColorPicker button[title='Green']");
          const { rect } = await getFirstSerialized(page);
          const expectedRect = [93.25, 575.02, 217.31, 600.61];
          for (let i = 0; i < 4; i++) {
            expect(Math.abs(rect[i] - expectedRect[i]))
              .withContext(`In ${browserName}`)
              .toBeLessThan(3);
          }
        },
        // The panel of the tool mustn't cover the highlight.
        { zoom: 50 }
      );
    });
  });

  describe("Existing free highlight with an opacity", () => {
    it("must keep it", async () => {
      await withPages(
        "issue20153.pdf",
        ".inkAnnotation",
        async (browserName, page) => {
          await page.evaluate(() => {
            const { annotationLayer } =
              window.PDFViewerApplication.pdfViewer.getPageView(0);
            const [annotation] =
              annotationLayer.annotationLayer.getEditableAnnotations();
            annotation.data.opacity = 0.5;
          });
          await switchToHighlight(page);
          await page.waitForSelector(getEditorSelector(0));
          const opacity = await page.$eval(
            ".canvasWrapper svg.highlight",
            el => getComputedStyle(el).fillOpacity
          );
          expect(opacity).withContext(`In ${browserName}`).toEqual("0.5");
        }
      );
    });
  });

  describe("Highlight must change their color when selected", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "red=#AB0000,blue=#0000AB" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the color is correctly updated", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const highlightSelector = `.page[data-page-number = "1"] .canvasWrapper > svg.highlight`;
          await page.waitForSelector(`${highlightSelector}[fill = "#AB0000"]`);

          await page.click(
            "#editorHighlightColorPicker button[title = 'Blue']"
          );

          await page.waitForSelector(`${highlightSelector}[fill = "#0000AB"]`);
        })
      );
    });
  });

  describe("Highlight color in HCM", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        {
          highlightEditorColors: "red=#AB0000,red_HCM=#00AB00",
          forcePageColors: true,
          pageColorsForeground: "#74ffd0",
          pageColorsBackground: "#392a4f",
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must highlight with red color", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );

          await page.waitForSelector(
            `.page[data-page-number = "1"] .canvasWrapper > svg.highlight[fill = "#00AB00"]`
          );
          await waitForSerialized(page, 1);
          const serialized = await getSerialized(page);
          expect(serialized[0].color)
            .withContext(`In ${browserName}`)
            .toEqual([0xab, 0x00, 0x00]);
        })
      );
    });
  });

  describe("Highlight the selection but without a mouse or a keyboard", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "red=#AB0000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must highlight with red color", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await page.evaluate(() => {
            // Take the first span which contains "Trace-based Just-in-Time..."
            const root = document.querySelector(
              ".page[data-page-number='1'] > .textLayer"
            );
            const iter = document.createNodeIterator(
              root,
              NodeFilter.SHOW_TEXT
            );
            const textnode = iter.nextNode();
            const selection = document.getSelection();
            const range = document.createRange();
            range.selectNodeContents(textnode);
            selection.removeAllRanges();
            selection.addRange(range);
          });

          await page.waitForSelector(`${getEditorSelector(0)}`);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );

          const usedColor = await page.evaluate(() => {
            const highlight = document.querySelector(
              `.page[data-page-number = "1"] .canvasWrapper > svg.highlight`
            );
            return highlight.getAttribute("fill");
          });

          expect(usedColor).withContext(`In ${browserName}`).toEqual("#AB0000");
        })
      );
    });
  });

  describe("Highlight (edit existing and scroll)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "highlights.pdf",
        ".annotationEditorLayer",
        null,
        null,
        {
          highlightEditorColors:
            "yellow=#FFFF00,green=#00FF00,blue=#0000FF,pink=#FF00FF,red=#FF0102",
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that no extra annotations are added while in editing mode", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const editorSelector = getEditorSelector(7);
          await page.waitForSelector(editorSelector);

          const oneToOne = Array.from(new Array(13).keys(), n => n + 2).concat(
            Array.from(new Array(13).keys(), n => 13 - n)
          );
          for (const pageNumber of oneToOne) {
            await scrollIntoView(
              page,
              `.page[data-page-number = "${pageNumber}"]`
            );
          }

          await page.waitForSelector(editorSelector);

          const count = await page.evaluate(
            () =>
              document.querySelectorAll(
                `.page[data-page-number = "1"] .annotationEditorLayer .highlightEditor`
              ).length
          );
          expect(count).withContext(`In ${browserName}`).toEqual(8);
        })
      );
    });

    it("must check that no extra annotations are added while in reading mode", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const editorSelector = getEditorSelector(7);
          await page.waitForSelector(editorSelector);

          const oneToThirteen = Array.from(new Array(13).keys(), n => n + 2);
          const thirteenToOne = Array.from(new Array(13).keys(), n => 13 - n);
          for (const pageNumber of oneToThirteen) {
            await scrollIntoView(
              page,
              `.page[data-page-number = "${pageNumber}"]`
            );
          }

          await switchToHighlight(page, /* disable */ true);

          for (const pageNumber of thirteenToOne) {
            await scrollIntoView(
              page,
              `.page[data-page-number = "${pageNumber}"]`
            );
          }

          await page.waitForSelector(
            `.page[data-page-number = "1"] .annotationEditorLayer.disabled`
          );

          await page.waitForFunction(
            () =>
              document.querySelectorAll(
                `.page[data-page-number = "1"] .annotationEditorLayer .highlightEditor`
              ).length === 0
          );
        })
      );
    });
  });

  describe("An ink between two highlights and focus", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { highlightEditorColors: "red=#AB0000" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that focus move from an editor to an other", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Languages");
          const editorSelector0 = getEditorSelector(0);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector1 = getEditorSelector(1);

          await switchToEditor("Ink", page);

          const rect = await getSpanRectFromText(
            page,
            1,
            "University of California, Irvine"
          );

          const clickHandle = await waitForPointerUp(page);
          await page.mouse.move(rect.x, rect.y);
          await page.mouse.down();
          await page.mouse.move(rect.x + 50, rect.y + 50);
          await page.mouse.up();
          await awaitPromise(clickHandle);

          await page.keyboard.press("Escape");
          await page.waitForSelector(
            ".inkEditor.selectedEditor.draggable.disabled"
          );

          await selectEditor(page, editorSelector0);
          for (let i = 0; i < 6; i++) {
            await page.keyboard.press("Tab", { delay: 100 });
          }
          await waitForSelectedEditor(page, editorSelector1);
        })
      );
    });
  });

  describe("All editors must be focusable", () => {
    describe("bug1992868.pdf", () => {
      let pages;

      beforeEach(async () => {
        pages = await loadAndWait(
          "bug1992868.pdf",
          getAnnotationSelector("999R"),
          "page-fit"
        );
      });

      afterEach(async () => {
        await closePages(pages);
      });

      it("must check that the freetext annotation can be reached", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const modeChangedHandle = await waitForAnnotationModeChanged(page);
            await doubleClickAnnotation(page, "997R");
            await awaitPromise(modeChangedHandle);
            await page.waitForSelector("#highlightParamsToolbarContainer");

            const editorSelector = getEditorSelector(0);
            await page.waitForSelector(editorSelector);
            await page.focus(editorSelector);
            await waitForSelectedEditor(page, editorSelector);

            for (let i = 0; i < 4; i++) {
              await page.keyboard.press("Tab", { delay: 100 });
            }
            await waitForSelectedEditor(page, getEditorSelector(1));
          })
        );
      });
    });
  });

  describe("editToolbar is rendering over annotations", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "toolbar-overlap-with-annotations.pdf",
        ".annotationEditorLayer",
        120
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the edit toolbar is rendered above link annotations", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.waitForSelector(
            `.page[data-page-number = "1"] .textLayer .endOfContent`
          );

          const linkSelector = `a[href="https://github.com/mozilla/pdf.js"]`;
          const linkRect = await getRect(page, linkSelector);

          const topElementId = await page.evaluate(
            (px, py) => document.elementFromPoint(px, py)?.id || null,
            linkRect.x,
            linkRect.y
          );
          expect(topElementId)
            .withContext(`In ${browserName}`)
            .toEqual("pdfjs_internal_id_14R");

          // Double click on "A:" to show the edit toolbar.
          const firstRect = await getSpanRectFromText(page, 1, "A:");
          await page.mouse.click(firstRect.x, firstRect.y, {
            count: 2,
            delay: 100,
          });

          const highlightButtonSelector = `.page[data-page-number = "1"] .editToolbar button.highlightButton`;
          await page.waitForSelector(highlightButtonSelector, {
            visible: true,
          });

          const topElementClass = await page.evaluate(
            (px, py) => document.elementFromPoint(px, py)?.className || null,
            linkRect.x,
            linkRect.y
          );
          expect(topElementClass)
            .withContext(`In ${browserName}`)
            .toContain("highlightButton");
        })
      );
    });

    it("must check that the edit toolbar is rendered above text annotations", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToFreeText(page);

          const myText = await getSpanRectFromText(page, 1, "My text");
          // "CHECK" is roughly 50px wide at the default font size and
          // is roughly aligned with the end of "My text".
          const editorSelector = await createFreeTextEditor({
            page,
            x: myText.x + myText.width / 2,
            y: myText.y + myText.height + 20,
            data: "CHECK",
          });

          const freeTextRect = await getRect(page, editorSelector);
          const freeTextTopElement = await page.evaluate(
            (px, py) =>
              document.elementFromPoint(px, py)?.getAttribute("data-l10n-id") ||
              null,
            freeTextRect.x + freeTextRect.width / 2,
            freeTextRect.y + freeTextRect.height / 2
          );
          expect(freeTextTopElement)
            .withContext(`In ${browserName}`)
            .toEqual("pdfjs-free-text2");

          // Close the text editor.
          await switchToFreeText(page, /* disable */ true);

          // Double click on "myText" to show the edit toolbar.
          await page.mouse.click(
            myText.x + myText.width / 2,
            myText.y + myText.height / 2,
            { count: 2, delay: 100 }
          );

          const toolbarSelector = `.page[data-page-number = "1"] .editToolbar:has(button.highlightButton)`;
          const highlightButtonSelector = `${toolbarSelector} button.highlightButton`;
          await page.waitForSelector(highlightButtonSelector, {
            visible: true,
          });

          let topElement = await page.evaluate(
            (px, py) => document.elementFromPoint(px, py)?.className || null,
            freeTextRect.x + freeTextRect.width / 2,
            freeTextRect.y + freeTextRect.height / 2
          );
          expect(topElement)
            .withContext(`In ${browserName}`)
            .toContain("highlightButton");

          // Re-open the text editor without dismissing the edit toolbar,
          // so both are present on the page at the same time.
          await switchToFreeText(page);

          topElement = await page.evaluate(
            (px, py) => document.elementFromPoint(px, py)?.className || null,
            freeTextRect.x + freeTextRect.width / 2,
            freeTextRect.y + freeTextRect.height / 2
          );
          expect(topElement)
            .withContext(`In ${browserName}`)
            .toContain("highlightButton");
        })
      );
    });
  });

  describe("Highlight visibility must be persistent", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    describe("Show all button state must be persistent", () => {
      it("must preserve the status when closing and opening any editor", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            await switchToHighlight(page);
            await page.waitForSelector(
              ".annotationEditorLayer.highlightEditing"
            );

            await highlightSpan(page, 1, "Abstract");
            const editorSelector0 = getEditorSelector(0);
            await page.waitForSelector(editorSelector0);

            const showAllButton = "#editorHighlightShowAll";
            await page.click(showAllButton);
            await page.waitForSelector(`${editorSelector0}.hidden`);

            const modeChangedHandle1 = await waitForAnnotationModeChanged(page);
            await page.click("#editorHighlightButton");
            await awaitPromise(modeChangedHandle1);

            const modeChangedHandle2 = await waitForAnnotationModeChanged(page);
            await page.click("#editorInkButton");
            await awaitPromise(modeChangedHandle2);
            await page.waitForSelector(".annotationEditorLayer.inkEditing");

            const modeChangedHandle3 = await waitForAnnotationModeChanged(page);
            await page.click("#editorHighlightButton");
            await awaitPromise(modeChangedHandle3);
            await page.waitForSelector(
              ".annotationEditorLayer.highlightEditing"
            );

            // Waiting for the expected state gives a meaningful failure when
            // it never comes, instead of reading it too early.
            await page.waitForSelector(
              `#editorHighlightShowAll[aria-pressed = "false"]`
            );
            await page.waitForSelector(`${editorSelector0}.hidden`);

            const isShowAllDisabled = await page.$eval(
              "#editorHighlightShowAll",
              btn => btn.getAttribute("aria-pressed") === "false"
            );
            expect(isShowAllDisabled)
              .withContext(
                `In ${browserName}: Show all button should still be disabled`
              )
              .toBe(true);

            const hasHiddenClass = await page.$eval(
              editorSelector0,
              highlight => highlight.classList.contains("hidden")
            );
            expect(hasHiddenClass)
              .withContext(
                `In ${browserName}: Highlight should have hidden CSS class`
              )
              .toBe(true);
          })
        );
      });

      it("must preserve the status when highlighting from edit toolbar and re-opening the editor", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            await switchToHighlight(page);
            await page.waitForSelector(
              ".annotationEditorLayer.highlightEditing"
            );

            await highlightSpan(page, 1, "Abstract");
            const editorSelector0 = getEditorSelector(0);
            await page.waitForSelector(editorSelector0);

            const showAllButton = "#editorHighlightShowAll";
            await page.click(showAllButton);
            await page.waitForSelector(`${editorSelector0}.hidden`);

            const modeChangedHandle = await waitForAnnotationModeChanged(page);
            await page.click("#editorHighlightButton");
            await awaitPromise(modeChangedHandle);

            const textSpan = await page.$(
              `.page[data-page-number = "1"] .textLayer span`
            );
            const spanRect = await page.evaluate(el => {
              const rect = el.getBoundingClientRect();
              return {
                x: rect.x + rect.width / 2,
                y: rect.y + rect.height / 2,
              };
            }, textSpan);

            await page.mouse.click(spanRect.x, spanRect.y, {
              count: 2,
              delay: 100,
            });

            // The button must be waited for: querying it right away can miss
            // it, and the test would then silently skip what it's about.
            await page.waitForSelector(".editToolbar .highlightButton");
            await page.click(".editToolbar .highlightButton");
            await page.waitForSelector(getEditorSelector(1));

            // Highlighting a text shows the highlights back, hence the toggle
            // is enabled again: that's the state which must be preserved.
            await page.waitForSelector(
              `#editorHighlightShowAll[aria-pressed = "true"]`
            );

            const modeChangedHandle2 = await waitForAnnotationModeChanged(page);
            await page.click("#editorHighlightButton");
            await awaitPromise(modeChangedHandle2);

            const modeChangedHandle3 = await waitForAnnotationModeChanged(page);
            await page.click("#editorHighlightButton");
            await awaitPromise(modeChangedHandle3);

            await page.waitForSelector(
              `#editorHighlightShowAll[aria-pressed = "true"]`
            );
            const isShowAllEnabled = await page.$eval(
              "#editorHighlightShowAll",
              btn => btn.getAttribute("aria-pressed") === "true"
            );
            expect(isShowAllEnabled)
              .withContext(
                `In ${browserName}: Show all button should still be enabled`
              )
              .toBe(true);

            // The editors are recreated when the mode is entered again, hence
            // their ids changed and the highlights must be looked for by
            // their class.
            await page.waitForSelector(
              `.page[data-page-number = "1"] svg.highlight:not(.hidden)`
            );
            const hiddenHighlights = await page.$$eval(
              `.page[data-page-number = "1"] svg.highlight`,
              svgs =>
                svgs.filter(svg => svg.classList.contains("hidden")).length
            );
            expect(hiddenHighlights)
              .withContext(`In ${browserName}: no highlight must stay hidden`)
              .toBe(0);
          })
        );
      });
    });

    it("must preserve the hidden state after scrolling away and re-entering highlight mode", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlightOutline.selected`
          );

          await scrollIntoView(page, `.page[data-page-number = "14"]`);

          await highlightSpan(page, 14, "References");
          await page.waitForSelector(
            `.page[data-page-number = "14"] svg.highlightOutline.selected`
          );

          const showAllButton = "#editorHighlightShowAll";
          await page.click(showAllButton);
          await page.waitForSelector(
            `#editorHighlightShowAll[aria-pressed = "false"]`
          );
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight.hidden`
          );
          await page.waitForSelector(
            `.page[data-page-number = "14"] svg.highlight.hidden`
          );

          await switchToHighlight(page, true);
          await switchToHighlight(page);

          await scrollIntoView(page, `.page[data-page-number = "1"]`);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight.hidden`
          );

          const highlightIsHidden = await page.evaluate(() => {
            const highlight = document.querySelector(
              `.page[data-page-number = "1"] svg.highlight`
            );
            return highlight?.classList.contains("hidden") ?? false;
          });
          expect(highlightIsHidden).withContext(`In ${browserName}`).toBe(true);
        })
      );
    });
  });

  describe("Highlight visibility must be persistent on unrendered pages", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("comments.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must keep the highlights hidden when the editor is closed", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await page.click("#editorHighlightShowAll");
          await page.waitForSelector(
            `#editorHighlightShowAll[aria-pressed = "false"]`
          );

          await page.waitForFunction(() =>
            Array.from(
              document.querySelectorAll(
                `.page[data-page-number = "1"] svg.highlight`
              )
            ).every(svg => svg.classList.contains("hidden"))
          );

          await leaveHighlight(page, 1);
          const hiddenPage1 = await countHighlightPixels(page, 1);

          // The fourth page hasn't been rendered yet,
          // and it's a free highlight (not on a text)
          let rendered = await waitForPageRendered(page, 4);
          await scrollIntoView(page, `.page[data-page-number = "4"]`);
          await awaitPromise(rendered);
          const hiddenPage4 = await countHighlightPixels(page, 4);

          // The sixth page hasn't been rendered yet,
          // and it's a highlight on a text
          rendered = await waitForPageRendered(page, 6);
          await scrollIntoView(page, `.page[data-page-number = "6"]`);
          await awaitPromise(rendered);
          const hiddenPage6 = await countHighlightPixels(page, 6);

          await switchToHighlight(page);
          await page.click("#editorHighlightShowAll");
          await page.waitForSelector(
            `#editorHighlightShowAll[aria-pressed = "true"]`
          );
          await leaveHighlight(page, 6);

          const shownPage6 = await countHighlightPixels(page, 6);
          rendered = await waitForPageRendered(page, 4);
          await scrollIntoView(page, `.page[data-page-number = "4"]`);
          await awaitPromise(rendered);
          const shownPage4 = await countHighlightPixels(page, 4);
          rendered = await waitForPageRendered(page, 1);
          await scrollIntoView(page, `.page[data-page-number = "1"]`);
          await awaitPromise(rendered);
          const shownPage1 = await countHighlightPixels(page, 1);

          expect(hiddenPage6)
            .withContext(`In ${browserName}, sixth page`)
            .toBeLessThan(shownPage6);
          expect(hiddenPage4)
            .withContext(`In ${browserName}, fourth page (free highlight)`)
            .toBeLessThan(shownPage4);
          expect(hiddenPage1)
            .withContext(`In ${browserName}, first page`)
            .toBeLessThan(shownPage1);
        })
      );
    });

    it("must show the highlights back when a text is highlighted", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const shownAtStart = await countHighlightPixels(page, 1);

          await switchToHighlight(page);
          await page.click("#editorHighlightShowAll");
          await page.waitForSelector(
            `#editorHighlightShowAll[aria-pressed = "false"]`
          );
          await leaveHighlight(page, 1);

          const hidden = await countHighlightPixels(page, 1);
          expect(hidden)
            .withContext(`In ${browserName}, once hidden`)
            .toBeLessThan(shownAtStart);

          const textSpan = await page.$(
            `.page[data-page-number = "1"] .textLayer span`
          );
          const spanRect = await page.evaluate(el => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return { x: x + width / 2, y: y + height / 2 };
          }, textSpan);
          await page.mouse.click(spanRect.x, spanRect.y, {
            count: 2,
            delay: 100,
          });

          await page.waitForSelector(".editToolbar .highlightButton");
          await page.click(".editToolbar .highlightButton");
          await page.waitForSelector(
            `#editorHighlightShowAll[aria-pressed = "true"]`
          );

          await leaveHighlight(page, 1);
          const shownAgain = await countHighlightPixels(page, 1);

          // The new highlight can land on an already highlighted text, hence it
          // doesn't necessarily add any ink: the restored ones are what
          // matters here.
          expect(shownAgain)
            .withContext(`In ${browserName}, once shown back`)
            .toBeGreaterThanOrEqual(shownAtStart);
        })
      );
    });
  });

  describe("Printing while the highlights are hidden", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "comments.pdf",
        ".annotationEditorLayer",
        null,
        {
          earlySetup: () => {
            window.print = () => {
              const image = document.querySelector("#printContainer img");
              const canvas = new OffscreenCanvas(image.width, image.height);
              const ctx = canvas.getContext("2d");
              ctx.drawImage(image, 0, 0);
              const { data } = ctx.getImageData(
                0,
                0,
                image.width,
                image.height
              );
              window.printedPixels = data.join(",");
            };
          },
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must print them", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const print = async () => {
            const printed = await createPromise(page, resolve => {
              window.addEventListener("afterprint", resolve, { once: true });
            });
            await waitAndClick(page, "#printButton");
            await awaitPromise(printed);
          };
          await print();
          await page.evaluate(() => {
            window.expectedPixels = window.printedPixels;
          });

          const shown = await countHighlightPixels(page, 1);
          await switchToHighlight(page);
          await waitAndClick(page, "#editorHighlightShowAll");
          await page.waitForSelector(
            `#editorHighlightShowAll[aria-pressed = "false"]`
          );
          await leaveHighlight(page, 1);
          expect(await countHighlightPixels(page, 1))
            .withContext(`In ${browserName}`)
            .toBeLessThan(shown);

          await print();
          expect(
            await page.evaluate(
              () => window.printedPixels === window.expectedPixels
            )
          )
            .withContext(`In ${browserName}`)
            .toBeTrue();
        })
      );
    });
  });

  describe("Highlight with a finger", () => {
    it("must draw a free highlight when swiping over some text (issue 18931)", async () => {
      await withHighlight("tracemonkey.pdf", async (browserName, page) => {
        const rect = await getSpanRectFromText(page, 1, "Abstract");
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;

        // A tap does nothing.
        await page.touchscreen.tap(x, y);

        const finger = await page.touchscreen.touchStart(x, y);
        for (let i = 1; i <= 5; i++) {
          await finger.move(x, y + 20 * i);
        }
        await finger.end();

        await page.waitForSelector(".highlightEditor.free", { timeout: 10000 });
        expect(await page.$$eval(".highlightEditor", els => els.length))
          .withContext(`In ${browserName}`)
          .toEqual(1);
      });
    });
  });

  describe("Delete the highlights of pages which aren't displayed anymore", () => {
    it("must delete all of them, and restore them with undo (issue 18915)", async () => {
      await withHighlight("comments.pdf", async (browserName, page) => {
        await page.waitForSelector(".highlightEditor");
        // Free the first page as when many other pages have been displayed.
        await page.evaluate(() => {
          const { pdfViewer } = window.PDFViewerApplication;
          pdfViewer.currentPageNumber = 10;
        });
        await page.waitForSelector(
          `.page[data-page-number = "10"] .annotationEditorLayer`
        );
        await page.evaluate(() => {
          window.PDFViewerApplication.pdfViewer.getPageView(0).reset();
        });
        await page.waitForSelector(
          `.page[data-page-number = "1"]:not(:has(.annotationEditorLayer))`
        );

        const countSaved = () =>
          page.evaluate(async () => {
            const { pdfDocument } = window.PDFViewerApplication;
            const loadingTask = window.pdfjsLib.getDocument({
              data: await pdfDocument.saveDocument(),
            });
            const pdfPage = await (await loadingTask.promise).getPage(1);
            const annotations = await pdfPage.getAnnotations();
            await loadingTask.destroy();
            return annotations.filter(({ subtype }) => subtype === "Highlight")
              .length;
          });
        const initial = await countSaved();
        expect(initial).withContext(`In ${browserName}`).toBeGreaterThan(0);

        await page.focus("#viewerContainer");
        await kbSelectAll(page);
        await page.keyboard.press("Delete");
        expect(await countSaved())
          .withContext(`In ${browserName}`)
          .toEqual(0);

        await page.focus("#viewerContainer");
        await kbUndo(page);
        expect(await countSaved())
          .withContext(`In ${browserName}`)
          .toEqual(initial);
      });
    });
  });

  describe("Selection over several pages (issue 18887)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        50
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must highlight the text on each page", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await page.waitForSelector(
            `.page[data-page-number = "2"] .textLayer .endOfContent`
          );
          const start = await getSpanRectFromText(page, 1, "type-stable");
          const end = await getSpanRectFromText(page, 2, "that the path and");
          const drag = async (from, to) => {
            await page.mouse.move(from.x + 1, from.y + from.height / 2);
            await page.mouse.down();
            await page.mouse.move(to.x + 1, to.y + to.height / 2, {
              steps: 20,
            });
            await page.mouse.up();
          };
          const linesAt = y => Math.round(y / start.height);

          // From the top to the bottom, and the other way around.
          for (const [from, to] of [
            [start, end],
            [end, start],
          ]) {
            await drag(from, to);
            await waitForSerialized(page, 2);
            const [first, second] = await page.evaluate(() =>
              Array.from(document.querySelectorAll(".highlightEditor"), el => {
                const { height } = el.getBoundingClientRect();
                return {
                  page: el.closest(".page").dataset.pageNumber,
                  height,
                };
              })
            );
            expect([first.page, second.page])
              .withContext(`In ${browserName}`)
              .toEqual(["1", "2"]);
            // Only the lines which are selected.
            expect(linesAt(first.height))
              .withContext(`In ${browserName}`)
              .toBeLessThan(14);
            expect(linesAt(second.height))
              .withContext(`In ${browserName}`)
              .toBeLessThan(4);

            await kbUndo(page);
            await kbUndo(page);
            await waitForSerialized(page, 0);
          }
        })
      );
    });
  });

  describe("Highlight colors", () => {
    it("must work in a viewer without any colors", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const errors = [];
          page.on("pageerror", ex => errors.push(ex.message));
          // Our viewer, and its color picker, always have some colors.
          await page.evaluate(() => {
            const uiManager =
              window.PDFViewerApplication.pdfViewer._layerProperties
                .annotationEditorUIManager;
            for (const name of ["_highlightColors", "highlightColorNames"]) {
              Object.defineProperty(uiManager, name, { value: null });
            }
          });
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");
          await waitForSerialized(page, 1);
          await waitForSelectedEditor(page, getEditorSelector(0));
          expect(errors).withContext(`In ${browserName}`).toEqual([]);
        }
      );
    });

    it("must not have an unknown l10n id with a custom color name", async () => {
      await withHighlight(
        "tracemonkey.pdf",
        async (browserName, page) => {
          const buttons = await page.$$eval(
            "#editorHighlightColorPicker button",
            els => els.map(el => [el.title, el.getAttribute("data-l10n-id")])
          );
          expect(buttons)
            .withContext(`In ${browserName}`)
            .toEqual([
              ["orange", null],
              ["Red", "pdfjs-editor-colorpicker-red"],
            ]);
        },
        { highlightEditorColors: "orange=#FFA500,red=#FFCBE6" }
      );
    });
  });

  describe("New highlights while they are hidden", () => {
    it("must stay hidden when the page is rendered again", async () => {
      await withHighlight("tracemonkey.pdf", async (browserName, page) => {
        await highlightSpan(page, 1, "Abstract");
        await waitForSerialized(page, 1);
        await page.click("#editorHighlightShowAll");
        await page.waitForSelector(`${getEditorSelector(0)}.hidden`);
        const handle = await waitForPageRendered(page, 1);
        await page.evaluate(() => {
          const { pdfViewer } = window.PDFViewerApplication;
          pdfViewer.getPageView(0).destroy();
          pdfViewer.update();
        });
        await awaitPromise(handle);
        await page.waitForSelector(`${getEditorSelector(0)}.hidden`);
      });
    });

    it("must get the saved highlights again after an error", async () => {
      await withHighlight("tracemonkey.pdf", async (browserName, page) => {
        const calls = await page.evaluate(async () => {
          const { pdfDocument, pdfViewer } = window.PDFViewerApplication;
          const uiManager =
            pdfViewer._layerProperties.annotationEditorUIManager;
          let n = 0;
          pdfDocument.getAnnotationsByType = async () => {
            n++;
            throw new Error("Failed");
          };
          for (let i = 0; i < 2; i++) {
            uiManager.showAllEditors("highlight", false);
            await new Promise(resolve => {
              setTimeout(resolve, 10);
            });
          }
          return n;
        });
        expect(calls).withContext(`In ${browserName}`).toEqual(2);
      });
    });
  });

  describe("Underline and strikeout (issue 18683)", () => {
    const styleSelector = "#editorHighlightStyle";
    const getStyles = page => getSerialized(page, ({ style }) => style);
    const getBlendMode = page =>
      page.evaluate(
        () =>
          getComputedStyle(document.querySelector(".canvasWrapper .highlight"))
            .mixBlendMode
      );
    // The lines drawn on the page, relative to the box of the editor.
    const getLineBox = (page, id) =>
      page.evaluate(sel => {
        const div = document.querySelector(sel);
        const clip = getComputedStyle(div.querySelector(".internal")).clipPath;
        const root = document
          .querySelector(clip.match(/#[^"')]+/)[0])
          .closest("svg");
        const line = root
          .querySelector("use:not(.clip)")
          .getBoundingClientRect();
        const box = div.getBoundingClientRect();
        return {
          x: (line.x + line.width / 2 - box.x) / box.width,
          y: (line.y + line.height / 2 - box.y) / box.height,
          width: line.width / box.width,
          height: line.height / box.height,
        };
      }, getEditorSelector(id));
    const reopenSaved = async page => {
      await page.evaluate(async () => {
        const app = window.PDFViewerApplication;
        const data = await app.pdfDocument.saveDocument();
        const { promise, resolve } = Promise.withResolvers();
        app.eventBus.on("annotationeditorlayerrendered", resolve, {
          once: true,
        });
        await app.open({ data });
        await promise;
      });
      await page.waitForSelector(".textLayer .endOfContent");
    };
    const getSubtypes = page =>
      page.evaluate(async () => {
        const doc = window.PDFViewerApplication.pdfDocument;
        const annotations = await (await doc.getPage(1)).getAnnotations();
        return annotations.map(({ subtype }) => subtype);
      });

    it("must draw, change, undo, save and edit them again", async () => {
      await withHighlight("tracemonkey.pdf", async (browserName, page) => {
        await page.select(styleSelector, "underline");
        await highlightSpan(page, 1, "Abstract");
        await waitForSerialized(page, 1);
        expect(await getStyles(page))
          .withContext(`In ${browserName}`)
          .toEqual(["underline"]);
        expect(await getBlendMode(page))
          .withContext(`In ${browserName}`)
          .toEqual("normal");
        let line = await getLineBox(page, 0);
        expect(line.height).withContext(`In ${browserName}`).toBeLessThan(0.15);
        expect(line.width)
          .withContext(`In ${browserName}`)
          .toBeGreaterThan(0.9);
        expect(line.y).withContext(`In ${browserName}`).toBeGreaterThan(0.8);

        // Clicking in the middle of the text selects it.
        await unselectEditor(page, getEditorSelector(0));
        const { x, y, width, height } = await getRect(
          page,
          getEditorSelector(0)
        );
        await page.mouse.click(x + width / 2, y + height / 2);
        await waitForSelectedEditor(page, getEditorSelector(0));

        await page.select(styleSelector, "strikeout");
        line = await getLineBox(page, 0);
        expect(Math.abs(line.y - 0.5))
          .withContext(`In ${browserName}`)
          .toBeLessThan(0.1);
        await page.focus(getEditorSelector(0));
        await kbUndo(page);
        await page.waitForFunction(
          sel => document.querySelector(sel).value === "underline",
          {},
          styleSelector
        );
        expect((await getLineBox(page, 0)).y)
          .withContext(`In ${browserName}`)
          .toBeGreaterThan(0.8);
        await page.select(styleSelector, "strikeout");

        await reopenSaved(page);
        expect(await getSubtypes(page))
          .withContext(`In ${browserName}`)
          .toContain("StrikeOut");
        await switchToHighlight(page);
        const editorSelector = ".highlightEditor";
        await page.waitForSelector(editorSelector);
        // Nothing has been changed yet.
        await waitForSerialized(page, 0);
        await selectEditor(page, editorSelector);
        await page.waitForFunction(
          sel => document.querySelector(sel).value === "strikeout",
          {},
          styleSelector
        );
        await page.select(styleSelector, "highlight");
        await waitForSerialized(page, 1);
        expect(await getStyles(page))
          .withContext(`In ${browserName}`)
          .toEqual([undefined]);
        await reopenSaved(page);
        const subtypes = await getSubtypes(page);
        expect(subtypes)
          .withContext(`In ${browserName}`)
          .toContain("Highlight");
        expect(subtypes)
          .withContext(`In ${browserName}`)
          .not.toContain("StrikeOut");
      });
    });

    it("must be under the text whatever the rotation is", async () => {
      await withHighlight("tracemonkey.pdf", async (browserName, page) => {
        await page.select(styleSelector, "underline");
        // It can cover the text.
        await page.$eval("#editorHighlightParamsToolbar", el =>
          el.classList.add("hidden")
        );
        const isAt = {
          0: ({ y }) => y > 0.8,
          90: ({ x }) => x < 0.2,
          180: ({ y }) => y < 0.2,
          270: ({ x }) => x > 0.8,
        };
        for (const [i, rotation] of [0, 90, 180, 270].entries()) {
          if (i > 0) {
            const handle = await waitForPageRendered(page, 1);
            await page.evaluate(() => {
              window.PDFViewerApplication.rotatePages(90);
            });
            await awaitPromise(handle);
            await page.waitForSelector(
              `.textLayer[data-main-rotation='${rotation}'] .endOfContent`
            );
          }
          const text = ["Abstract", "Keywords", "Introduction", "Categories"][
            i
          ];
          await page.evaluate(str => {
            Array.from(document.querySelectorAll(".textLayer span"))
              .find(el => el.textContent.includes(str))
              .scrollIntoView({ block: "center", inline: "center" });
          }, text);
          await highlightSpan(page, 1, text);
          await waitForSerialized(page, i + 1);
          for (let id = 0; id <= i; id++) {
            const line = await getLineBox(page, id);
            expect(isAt[rotation](line))
              .withContext(
                `In ${browserName}, ${rotation}, ${id}: ${JSON.stringify(line)}`
              )
              .toBeTrue();
          }
        }
      });
    });

    it("must be under the text of all the pages of a selection", async () => {
      await withHighlight("tracemonkey.pdf", async (browserName, page) => {
        await page.select(styleSelector, "underline");
        await page.evaluate(() => {
          const app = window.PDFViewerApplication;
          app.pdfViewer.currentScaleValue = "25";
          app.rotatePages(90);
        });
        for (const i of [1, 2]) {
          await page.waitForSelector(
            `.page[data-page-number="${i}"] .textLayer[data-main-rotation='90'] .endOfContent`
          );
        }
        await page.evaluate(() => {
          const [first, second] = [1, 2].map(i =>
            Array.from(
              document.querySelectorAll(
                `.page[data-page-number="${i}"] .textLayer span[role="presentation"]`
              )
            )
          );
          document
            .getSelection()
            .setBaseAndExtent(
              first.at(-1).firstChild,
              0,
              second[1].firstChild,
              second[1].textContent.length
            );
        });
        await waitForSerialized(page, 2);
        const rotations = await getSerialized(page, ({ rotation }) => rotation);
        expect(rotations).withContext(`In ${browserName}`).toEqual([0, 0]);
      });
    });

    it("must be under the rotated text of other programs", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        async (browserName, page) => {
          // An upright underline on a page rotated by 90 degrees.
          await page.evaluate(async () => {
            const objects = [
              "<</Type/Catalog/Pages 2 0 R>>",
              "<</Type/Pages/Kids[3 0 R]/Count 1>>",
              "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]/Rotate 90/Annots[4 0 R]>>",
              "<</Type/Annot/Subtype/Underline/F 4/C[1 0 0]/Rect[100 100 120 300]/QuadPoints[100 100 100 300 120 100 120 300]>>",
            ];
            let data = "%PDF-1.7\n";
            for (const [i, object] of objects.entries()) {
              data += `${i + 1} 0 obj\n${object}\nendobj\n`;
            }
            data += "trailer\n<</Root 1 0 R/Size 5>>\n%%EOF";
            const app = window.PDFViewerApplication;
            const { promise, resolve } = Promise.withResolvers();
            app.eventBus.on("annotationeditorlayerrendered", resolve, {
              once: true,
            });
            await app.open({ data: new TextEncoder().encode(data) });
            await promise;
          });
          for (const isSaved of [false, true]) {
            await switchToHighlight(page);
            const editorSelector = ".highlightEditor";
            await page.waitForSelector(editorSelector);
            const id = await page.$eval(editorSelector, el =>
              parseInt(el.id.split("_").at(-1), 10)
            );
            const { y, width, height } = await getLineBox(page, id);
            const context = `In ${browserName}, saved: ${isSaved}`;
            expect(y).withContext(context).toBeGreaterThan(0.8);
            expect(width).withContext(context).toBeGreaterThan(0.9);
            expect(height).withContext(context).toBeLessThan(0.15);
            if (!isSaved) {
              await selectEditor(page, editorSelector);
              await page.click(
                "#editorHighlightColorPicker button[title='Green']"
              );
              await waitForSerialized(page, 1);
              await reopenSaved(page);
            }
          }
        }
      );
    });

    it("must not change the free highlights", async () => {
      await withHighlight("empty.pdf", async (browserName, page) => {
        await page.select(styleSelector, "underline");
        const { x, y } = await getRect(page, ".annotationEditorLayer");
        await page.mouse.move(x + 100, y + 100);
        await page.mouse.down();
        await page.mouse.move(x + 200, y + 150, { steps: 5 });
        await page.mouse.up();
        await waitForSerialized(page, 1);
        expect(await getStyles(page))
          .withContext(`In ${browserName}`)
          .toEqual([undefined]);
      });
    });

    it("must remember the style after a reload", async () => {
      await withHighlight("tracemonkey.pdf", async (browserName, page) => {
        await page.select(styleSelector, "strikeout");
        await page.reload();
        await page.waitForSelector(".annotationEditorLayer");
        await switchToHighlight(page);
        await page.waitForFunction(
          sel => document.querySelector(sel).value === "strikeout",
          {},
          styleSelector
        );
        await page.waitForSelector(".textLayer .endOfContent");
        await highlightSpan(page, 1, "Abstract");
        await waitForSerialized(page, 1);
        expect(await getStyles(page))
          .withContext(`In ${browserName}`)
          .toEqual(["strikeout"]);
      });
    });
  });
});
