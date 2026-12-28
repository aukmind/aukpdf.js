/* Copyright 2026 Mozilla Foundation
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
  AnnotationEditorParamsType,
  AnnotationEditorType,
} from "../../src/shared/util.js";
import {
  awaitPromise,
  closePages,
  dragAndDrop,
  getEditorSelector,
  getRect,
  getSerialized,
  kbDelete,
  kbRedo,
  kbSelectAll,
  kbUndo,
  loadAndWait,
  scrollIntoView,
  selectEditor,
  switchToEditor,
  waitForAnnotationModeChanged,
  waitForNoElement,
  waitForPageRendered,
  waitForPointerUp,
  waitForSerialized,
} from "./test_utils.mjs";

const switchToInk = switchToEditor.bind(null, "Ink");

const switchToEraser = switchToEditor.bind(null, "Eraser");

const inkSelector = getEditorSelector(0);

async function drag(page, x0, y0, x1, y1) {
  const clickHandle = await waitForPointerUp(page);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 10 });
  await page.mouse.up();
  await awaitPromise(clickHandle);
}

async function drawLine(page) {
  await switchToInk(page);
  const { x, y } = await getRect(page, ".annotationEditorLayer");
  await drag(page, x + 100, y + 100, x + 300, y + 100);
  await page.keyboard.press("Escape");
  await page.waitForSelector(".inkEditor.selectedEditor.draggable.disabled");
  await waitForSerialized(page, 1);
}

// Cross a horizontal or a vertical drawing in the middle.
async function cutInTheMiddle(page, selector) {
  const { x, y, width, height } = await getRect(page, selector);
  const cx = x + width / 2;
  const cy = y + height / 2;
  await (width > height
    ? drag(page, cx, cy - 40, cx, cy + 40)
    : drag(page, cx - 40, cy, cx + 40, cy));
}

async function countLines(page) {
  const [{ paths }] = await getSerialized(page);
  return paths.points.length;
}

// Send some pointer events to what is under the point, relative to the page.
function dispatchPointer(page, pointerType, pointerId, events) {
  return page.evaluate(
    (type, id, list) => {
      const rect = document
        .querySelector(".annotationEditorLayer")
        .getBoundingClientRect();
      for (const [name, x, y] of list) {
        const clientX = rect.x + x;
        const clientY = rect.y + y;
        document.elementFromPoint(clientX, clientY).dispatchEvent(
          new PointerEvent(name, {
            pointerType: type,
            pointerId: id,
            isPrimary: id % 10 === 0,
            clientX,
            clientY,
            bubbles: true,
            cancelable: true,
          })
        );
      }
    },
    pointerType,
    pointerId,
    events
  );
}

async function rotate(page, angle) {
  const rendered = await waitForPageRendered(page, 1);
  await page.evaluate(rotation => {
    window.PDFViewerApplication.pdfViewer.pagesRotation = rotation;
  }, angle);
  await awaitPromise(rendered);
}

// Go to another page and wait until the layer of the given one is destroyed.
async function evictPage(page, pageNumber, otherPageNumber) {
  await scrollIntoView(page, `.page[data-page-number="${otherPageNumber}"]`);
  // The pages in the cache must be replaced.
  await page.evaluate(async number => {
    const { pdfViewer } = window.PDFViewerApplication;
    pdfViewer.getPageView(number - 1).reset();
  }, pageNumber);
  await waitForNoElement(
    page,
    `.page[data-page-number="${pageNumber}"] .annotationEditorLayer`
  );
}

describe("Eraser", () => {
  describe("New drawings", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must cut a line, and restore it on undo even after a zoom", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          const before = await getSerialized(page, ({ rect }) => rect);
          await switchToEraser(page);
          await cutInTheMiddle(page, inkSelector);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(2);

          const rendered = await waitForPageRendered(page, 1);
          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.currentScale *= 1.5;
          });
          await awaitPromise(rendered);
          await kbUndo(page);
          await page.waitForFunction(
            () =>
              window.PDFViewerApplication.pdfDocument.annotationStorage.serializable.map
                .values()
                .next().value.paths.points.length === 1
          );

          const editorRect = await getRect(page, inkSelector);
          const svgRect = await getRect(page, ".canvasWrapper svg.draw");
          for (const key of ["x", "y", "width", "height"]) {
            expect(Math.abs(editorRect[key] - svgRect[key]))
              .withContext(`In ${browserName}, ${key}`)
              .toBeLessThanOrEqual(1);
          }
          const after = await getSerialized(page, ({ rect }) => rect);
          for (let i = 0; i < 4; i++) {
            expect(Math.abs(after[0][i] - before[0][i]))
              .withContext(`In ${browserName}, rect[${i}]`)
              .toBeLessThan(2);
          }
        })
      );
    });

    it("must restore a drawing which has been entirely erased", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          await switchToEraser(page);
          const { x, y, width, height } = await getRect(page, inkSelector);
          const eraseAll = () =>
            drag(page, x - 10, y + height / 2, x + width + 10, y + height / 2);
          await eraseAll();
          await waitForNoElement(page, inkSelector);
          await waitForSerialized(page, 0);

          await kbUndo(page);
          await page.waitForSelector(inkSelector);
          await waitForSerialized(page, 1);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(1);

          await eraseAll();
          await waitForNoElement(page, inkSelector);
          await waitForSerialized(page, 0);
        })
      );
    });

    it("must cut a drawing which has been moved after a missed attempt", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          await switchToEraser(page);
          const { x, y } = await getRect(page, inkSelector);
          await drag(page, x - 9, y - 9, x - 8, y - 9);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(1);

          await switchToInk(page);
          await selectEditor(page, inkSelector);
          await dragAndDrop(page, inkSelector, [[30, 150]]);

          await switchToEraser(page);
          await cutInTheMiddle(page, inkSelector);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(2);
        })
      );
    });

    it("must cut a drawing after a rotation", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          for (const [i, rotation] of [90, 180, 270].entries()) {
            const rendered = await waitForPageRendered(page, 1);
            await page.evaluate(angle => {
              window.PDFViewerApplication.pdfViewer.pagesRotation = angle;
            }, rotation);
            await awaitPromise(rendered);
            await switchToEraser(page);
            const { x, y, width, height } = await getRect(page, inkSelector);
            // Each time at another place.
            const t = (i + 1) / 4;
            await (width > height
              ? drag(page, x + t * width, y - 40, x + t * width, y + 40)
              : drag(page, x - 40, y + t * height, x + 40, y + t * height));
            expect(await countLines(page))
              .withContext(`In ${browserName}, rotation ${rotation}`)
              .toBeGreaterThan(1);
            await kbUndo(page);
            await page.waitForFunction(
              () =>
                window.PDFViewerApplication.pdfDocument.annotationStorage.serializable.map
                  .values()
                  .next().value.paths.points.length === 1
            );
            await switchToEraser(page, /* disable = */ true);
          }
        })
      );
    });

    it("must show the circle and what remains at the right place on a rotated page", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          await rotate(page, 90);
          await switchToEraser(page);

          const layer = await getRect(page, ".annotationEditorLayer");
          expect(layer.width)
            .withContext(`In ${browserName}`)
            .toBeGreaterThan(layer.height);
          const x = layer.x + layer.width - 50;
          const y = layer.y + 200;
          await page.mouse.move(x, y);
          await page.waitForSelector(".eraserCursor", { visible: true });
          const circle = await getRect(page, ".eraserCursor");
          expect(Math.abs(circle.x + circle.width / 2 - x))
            .withContext(`In ${browserName}`)
            .toBeLessThan(2);
          expect(Math.abs(circle.y + circle.height / 2 - y))
            .withContext(`In ${browserName}`)
            .toBeLessThan(2);

          await cutInTheMiddle(page, inkSelector);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(2);
          // The line is vertical now.
          const path = await page.$eval(".canvasWrapper svg.draw use", el => {
            const { width, height } = el.getBoundingClientRect();
            return { width, height };
          });
          expect(path.height)
            .withContext(`In ${browserName}`)
            .toBeGreaterThan(10 * path.width);
        })
      );
    });

    it("must not show the toolbar of a selected drawing", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          const toolbarSelector = `${inkSelector} .editToolbar:not(.hidden)`;
          await page.waitForSelector(toolbarSelector, { visible: true });
          await switchToEraser(page);
          await kbSelectAll(page);
          await page.waitForSelector(`${inkSelector}.selectedEditor`);
          await page.waitForSelector(toolbarSelector);
          expect(
            await page.$eval(
              toolbarSelector,
              el => getComputedStyle(el).display
            )
          )
            .withContext(`In ${browserName}`)
            .toEqual("none");
        })
      );
    });

    it("must erase with the first stroke after a zoom", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          await switchToEraser(page);
          const rendered = await waitForPageRendered(page, 1);
          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.currentScale *= 1.2;
          });
          await awaitPromise(rendered);
          await cutInTheMiddle(page, inkSelector);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(2);
        })
      );
    });

    it("must erase again after a stroke which ended outside the page", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          await switchToEraser(page);
          const { x, y } = await getRect(page, ".annotationEditorLayer");
          await drag(page, x + 20, y + 200, x - 20, y + 200);
          await cutInTheMiddle(page, inkSelector);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(2);
        })
      );
    });

    it("must not select or announce anything", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          await switchToEraser(page);
          await page.evaluate(() => {
            document
              .getElementById("viewer-alert")
              .removeAttribute("data-l10n-id");
          });
          await cutInTheMiddle(page, inkSelector);
          expect(await page.$(".selectedEditor"))
            .withContext(`In ${browserName}`)
            .toBeNull();
          await kbDelete(page);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(2);
          await kbUndo(page);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(1);
          expect(
            await page.$eval("#viewer-alert", el =>
              el.getAttribute("data-l10n-id")
            )
          )
            .withContext(`In ${browserName}`)
            .toBeNull();
        })
      );
    });

    it("must keep what is erased when the tool changes during a stroke", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          await switchToEraser(page);
          const { x, y } = await getRect(page, ".annotationEditorLayer");
          await page.mouse.move(x + 200, y + 60);
          await page.mouse.down();
          await page.mouse.move(x + 200, y + 140, { steps: 10 });
          const modeChanged = await waitForAnnotationModeChanged(page);
          await page.evaluate(mode => {
            window.PDFViewerApplication.eventBus.dispatch(
              "switchannotationeditormode",
              { source: null, mode }
            );
          }, AnnotationEditorType.INK);
          await awaitPromise(modeChanged);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(2);
          await page.mouse.up();
        })
      );
    });

    it("must not erase up to the position of a pointercancel", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          await switchToEraser(page);
          await dispatchPointer(page, "touch", 10, [
            ["pointerdown", 200, 150],
            ["pointermove", 200, 140],
            ["pointercancel", 200, 60],
          ]);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(1);
        })
      );
    });

    it("must continue to erase with a pen when the palm touches the screen", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          await switchToEraser(page);
          await dispatchPointer(page, "pen", 10, [["pointerdown", 200, 150]]);
          await dispatchPointer(page, "touch", 20, [["pointerdown", 400, 400]]);
          await dispatchPointer(page, "pen", 10, [
            ["pointermove", 200, 60],
            ["pointerup", 200, 60],
          ]);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(2);
        })
      );
    });

    it("must not erase when a pinch starts on a drawing", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await drawLine(page);
          await switchToEraser(page);
          const getPath = () =>
            page.$eval(".canvasWrapper svg.draw path", el =>
              el.getAttribute("d")
            );
          const before = await getPath();
          await dispatchPointer(page, "touch", 10, [["pointerdown", 200, 100]]);
          expect(await getPath())
            .withContext(`In ${browserName}`)
            .not.toEqual(before);
          await dispatchPointer(page, "touch", 11, [["pointerdown", 300, 300]]);
          expect(await getPath())
            .withContext(`In ${browserName}`)
            .toEqual(before);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(1);
        })
      );
    });

    it("must erase from the edge of a thick line", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.evaluate(type => {
            window.PDFViewerApplication.eventBus.dispatch(
              "switchannotationeditorparams",
              { source: null, type, value: 20 }
            );
          }, AnnotationEditorParamsType.INK_THICKNESS);
          await drawLine(page);
          await switchToEraser(page);
          const { x, y } = await getRect(page, ".annotationEditorLayer");
          // The radius of the eraser is 10px.
          await drag(page, x + 200, y + 116, x + 201, y + 116);
          expect(await countLines(page))
            .withContext(`In ${browserName}`)
            .toEqual(2);
        })
      );
    });
  });

  describe("Pages which are rendered again", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("comments.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    const page5 = '.page[data-page-number="5"]';

    // Follow the strokes of the only drawing of the page 5.
    async function eraseStrokes(page, strokes) {
      const paths = await page.evaluate(async () => {
        const { pdfDocument, pdfViewer } = window.PDFViewerApplication;
        const { viewport, div } = pdfViewer.getPageView(4);
        const { x, y } = div
          .querySelector(".annotationEditorLayer")
          .getBoundingClientRect();
        const annotations = await (
          await pdfDocument.getPage(5)
        ).getAnnotations();
        return annotations
          .find(a => a.inkLists)
          .inkLists.map(points => {
            const path = [];
            for (let i = 0; i < points.length; i += 2) {
              const [px, py] = viewport.convertToViewportPoint(
                points[i],
                points[i + 1]
              );
              path.push([x + px, y + py]);
            }
            return path;
          });
      });
      for (const path of paths.slice(0, strokes)) {
        await page.mouse.move(...path[0]);
        await page.mouse.down();
        for (const point of path) {
          await page.mouse.move(...point);
        }
        const clickHandle = await waitForPointerUp(page);
        await page.mouse.up();
        await awaitPromise(clickHandle);
      }
    }

    async function showPage5(page) {
      await scrollIntoView(page, page5);
      await page.waitForSelector(`${page5} .inkEditor`);
    }

    it("must undo a cut on an evicted page, then create the editors of the page", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToEraser(page);
          await showPage5(page);
          await cutInTheMiddle(page, `${page5} .inkEditor`);
          await waitForSerialized(page, 1);

          await evictPage(page, 5, 12);
          await kbUndo(page);
          await waitForSerialized(page, 0);

          const rendered = await page.evaluateHandle(() => [
            new Promise(resolve => {
              window.PDFViewerApplication.eventBus.on(
                "editorsrendered",
                function handler({ pageNumber, source }) {
                  if (pageNumber === 5) {
                    resolve();
                  }
                }
              );
            }),
          ]);
          await showPage5(page);
          await awaitPromise(rendered);

          await kbRedo(page);
          await waitForSerialized(page, 1);
        })
      );
    });

    it("must restore and erase again a whole annotation on an evicted page", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToEraser(page);
          await showPage5(page);
          await eraseStrokes(page, 2);
          await waitForNoElement(page, `${page5} .inkEditor`);
          const isDeleted = async () =>
            (await getSerialized(page)).some(({ deleted }) => deleted);
          expect(await isDeleted())
            .withContext(`In ${browserName}`)
            .toBeTrue();

          await evictPage(page, 5, 12);
          await kbUndo(page);
          expect(await isDeleted())
            .withContext(`In ${browserName}`)
            .toBeFalse();
          await kbRedo(page);
          expect(await isDeleted())
            .withContext(`In ${browserName}`)
            .toBeTrue();
        })
      );
    });

    it("must leave the tool after having erased one of the strokes", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToEraser(page);
          await showPage5(page);
          await eraseStrokes(page, 1);
          await waitForSerialized(page, 1);
          const lines = await countLines(page);

          await switchToEraser(page, /* disable = */ true);
          const polylines = await page.$$(`${page5} .inkAnnotation polyline`);
          expect(polylines.length)
            .withContext(`In ${browserName}`)
            .toEqual(lines);
          await switchToInk(page);
        })
      );
    });
  });

  describe("Page without the elements of the eraser", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer", null, {
        onPageCreated: page =>
          page.evaluateOnNewDocument(() => {
            // The viewer starts right after this event.
            document.addEventListener(
              "readystatechange",
              () => document.getElementById("editorEraser").remove(),
              { once: true }
            );
          }),
      });
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must open the document and draw", async () => {
      await Promise.all(pages.map(([_, page]) => drawLine(page)));
    });
  });

  describe("Drawings from the PDF", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("inks.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must save what has been erased", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToEraser(page);
          await page.waitForSelector(inkSelector);
          await cutInTheMiddle(page, inkSelector);
          await waitForSerialized(page, 1);
          const [{ id }] = await getSerialized(page);

          const getLines = mustSave =>
            page.evaluate(
              async (annotationId, save) => {
                const { pdfDocument } = window.PDFViewerApplication;
                let pdf = pdfDocument;
                if (save) {
                  pdf = await window.pdfjsLib.getDocument({
                    data: await pdfDocument.saveDocument(),
                  }).promise;
                }
                const annotations = await (
                  await pdf.getPage(1)
                ).getAnnotations();
                return annotations.find(a => a.id === annotationId).inkLists
                  .length;
              },
              id,
              mustSave
            );
          expect(await getLines(/* mustSave = */ true))
            .withContext(`In ${browserName}`)
            .toBeGreaterThan(await getLines(/* mustSave = */ false));
        })
      );
    });
  });
});
