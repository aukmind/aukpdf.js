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
  awaitPromise,
  closePages,
  dragAndDrop,
  getEditorSelector,
  getRect,
  getSerialized,
  kbUndo,
  loadAndWait,
  selectEditor,
  switchToEditor,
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
