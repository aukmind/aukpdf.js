/* Copyright 2024 Mozilla Foundation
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
  closePages,
  getSelector,
  loadAndWait,
  waitForSandboxTrip,
  waitForScripting,
} from "./test_utils.mjs";

describe("Text field", () => {
  describe("Empty text field", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("file_pdfjs_form.pdf", getSelector("7R"));
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the field is empty although its appearance contains a white space", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const text = await page.$eval(getSelector("7R"), el => el.value);
          expect(text).withContext(`In ${browserName}`).toEqual("");
        })
      );
    });
  });

  describe("Text wider than its field (issues 15605, 15005 and 14812)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("issue15605.pdf", getSelector("10R"));
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must shrink an auto-sized text while typing", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const selector = getSelector("10R");
          const getFontSize = () =>
            page.$eval(selector, el =>
              parseFloat(getComputedStyle(el).fontSize)
            );

          const fontSize = await getFontSize();
          await page.type(selector, "abcd");
          expect(await getFontSize())
            .withContext(`In ${browserName}`)
            .toEqual(fontSize);

          await page.type(selector, "efghijklmno");
          expect(await getFontSize())
            .withContext(`In ${browserName}`)
            .toBeLessThan(fontSize);
          const isFitting = await page.$eval(
            selector,
            el => el.scrollWidth <= el.clientWidth
          );
          expect(isFitting).withContext(`In ${browserName}`).toBeTrue();
        })
      );
    });

    it("must refuse the text which doesn't fit", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const selector = getSelector("11R");
          await page.type(selector, "abcdefghijklmmm");
          expect(await page.$eval(selector, el => el.value))
            .withContext(`In ${browserName}`)
            .toEqual("abcdefghijkl");
        })
      );
    });

    it("must tell the scripts that the field is full", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await waitForScripting(page);
          for (const [id, value] of [
            ["12R", "abcdefghijkl"],
            ["13R", "abc"],
          ]) {
            const selector = getSelector(id);
            await page.click(selector);
            for (const char of `${value}m`) {
              await page.keyboard.type(char);
              await waitForSandboxTrip(page);
            }
            // The script moves the focus.
            await page.waitForSelector(`${getSelector("14R")}:focus`);
            expect(await page.$eval(selector, el => el.value))
              .withContext(`In ${browserName}`)
              .toEqual(value);
          }
        })
      );
    });
  });

  describe("XFA field validated by a picture (issue 14316)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("xfa_issue14316.pdf", ".xfaLayer input");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must show the message of the form when the format is wrong", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const selector = ".xfaLayer input[pattern]";
          const type = async text => {
            await page.click(selector, { count: 3 });
            await page.keyboard.type(text);
            await page.keyboard.press("Tab");
            return page.$eval(selector, el => el.validationMessage);
          };
          expect(await type("123"))
            .withContext(`In ${browserName}`)
            .toMatch(/^Please enter the number using numerical characters/);
          expect(await type("123456789"))
            .withContext(`In ${browserName}`)
            .toEqual("");
        })
      );
    });
  });

  describe("Right-to-left text (issue 15546)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("file_pdfjs_form.pdf", getSelector("7R"));
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must follow the direction of the text", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const selector = getSelector("7R");
          const isRTL = () =>
            page.$eval(selector, el => el.matches(":dir(rtl)"));
          await page.type(selector, "שלום!");
          expect(await isRTL())
            .withContext(`In ${browserName}`)
            .toBeTrue();
          expect(
            await page.$eval(selector, el => getComputedStyle(el).textAlign)
          )
            .withContext(`In ${browserName}`)
            .toEqual("left");

          await page.click(selector, { count: 3 });
          await page.keyboard.type("abc");
          expect(await isRTL())
            .withContext(`In ${browserName}`)
            .toBeFalse();
        })
      );
    });
  });

  describe("Rich text (issue 16854)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("issue16854_reduced.pdf", getSelector("4R"));
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must show the formatting until the text is changed", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const selector = getSelector("4R");
          await page.waitForSelector(".textWidgetAnnotation canvas");
          const isFormatted = () =>
            page.$eval(selector, el => {
              const canvas = el
                .closest(".textWidgetAnnotation")
                .querySelector("canvas");
              const isCanvasVisible = canvas.checkVisibility();
              const isInputVisible = getComputedStyle(el).opacity !== "0";
              return isCanvasVisible !== isInputVisible
                ? isCanvasVisible
                : null;
            });
          const expectFormatted = async expected =>
            expect(await isFormatted())
              .withContext(`In ${browserName}`)
              .toBe(expected);

          await expectFormatted(true);
          await page.click(selector);
          await expectFormatted(false);
          await page.keyboard.press("Tab");
          await expectFormatted(true);

          await page.click(selector);
          await page.keyboard.type("!");
          await page.keyboard.press("Tab");
          await expectFormatted(false);
        })
      );
    });
  });
});
