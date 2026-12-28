/* Copyright 2021 Mozilla Foundation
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

// Modified in aukpdf.js, a fork of PDF.js: see README.md.

import {
  getRect,
  setCaretAt,
  waitForSelectionChange,
  withPages,
} from "./test_utils.mjs";

async function extendSelection(page, key, expected, count = 1) {
  await page.keyboard.down("Shift");
  for (let i = 0; i < count; i++) {
    await page.keyboard.press(key);
  }
  await page.keyboard.up("Shift");
  await waitForSelectionChange(page, expected);
}

describe("Caret browsing", () => {
  it("extends and shrinks the selection across lines", async () => {
    await withPages(
      "tracemonkey.pdf",
      ".textLayer .endOfContent",
      async (name, page) => {
        const rect = await getRect(
          page,
          '.page[data-page-number="1"] > .textLayer > span'
        );
        await page.mouse.click(rect.x + 1, rect.y + rect.height / 2, {
          count: 2,
        });
        const firstLine =
          "Trace-based Just-in-Time Type Specialization for Dynamic\n";
        await extendSelection(page, "ArrowRight", "Trace-based", 6);
        await extendSelection(page, "ArrowDown", firstLine);
        await extendSelection(
          page,
          "ArrowDown",
          firstLine + "Languages\nAndreas Gal∗+, Brendan Eich∗, "
        );
        await extendSelection(page, "ArrowUp", firstLine);
        await extendSelection(page, "ArrowUp", "Trace-based Just-in-Tim");
      }
    );
  });

  it("extends the selection to the next page", async () => {
    await withPages(
      "basicapi.pdf",
      '.page[data-page-number="2"] .endOfContent',
      async (name, page) => {
        await setCaretAt(page, 1, "page 1 / 3", 0);
        await page.keyboard.down("Shift");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.up("Shift");
        const focusPage = await page.evaluate(
          () =>
            document.getSelection().focusNode.parentElement.closest(".page")
              .dataset.pageNumber
        );
        expect(focusPage).withContext(`In ${name}`).toEqual("2");
        expect(await page.evaluate(() => document.getSelection().toString()))
          .withContext(`In ${name}`)
          .toContain("page 1 / 3");
      }
    );
  });

  it("moves the caret when its column is out of view", async () => {
    await withPages(
      "tracemonkey.pdf",
      ".textLayer .endOfContent",
      async (name, page) => {
        await setCaretAt(
          page,
          1,
          "Dynamic languages such as JavaScript are more difﬁcult to com-",
          30
        );
        const [text, offset] = await page.evaluate(() => {
          const container = document.getElementById("viewerContainer");
          const { focusNode } = document.getSelection();
          focusNode.parentElement.scrollIntoView();
          container.scrollLeft = container.scrollWidth;
          window.PDFViewerApplication.moveCaret(
            /* isUp = */ false,
            /* select = */ false
          );
          const selection = document.getSelection();
          return [selection.focusNode.textContent, selection.focusOffset];
        });
        expect(text)
          .withContext(`In ${name}`)
          .toMatch(/^pile than statically/);
        expect(Math.abs(offset - 30))
          .withContext(`In ${name}`)
          .toBeLessThan(6);
      },
      { zoom: 500 }
    );
  });
});
