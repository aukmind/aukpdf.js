/* Copyright 2025 Mozilla Foundation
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
  awaitPromise,
  closePages,
  copy,
  decodePNG,
  FSI,
  getEditorSelector,
  getRect,
  getSerialized,
  kbRedo,
  kbUndo,
  loadAndWait,
  paste,
  PDI,
  selectEditor,
  switchToEditor,
  unselectEditor,
  waitForNoElement,
  waitForPointerUp,
  waitForSelectedEditor,
  waitForSerialized,
  waitForTextToBe,
  waitForTimeout,
  withPages,
} from "./test_utils.mjs";
import fs from "fs";
import path from "path";

const __dirname = import.meta.dirname;

const switchToSignature = switchToEditor.bind(null, "Signature");

describe("Signature Editor", () => {
  const descriptionInputSelector = "#addSignatureDescription > input";
  const addButtonSelector = "#addSignatureAddButton";

  const openDialog = async page => {
    await page.click("#editorSignatureAddSignature");
    await page.waitForSelector("#addSignatureDialog", { visible: true });
  };

  const waitForClosedDialog = page =>
    page.waitForSelector("#addSignatureDialog", { hidden: true });

  describe("Basic operations", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the editor has been removed when the dialog is cancelled", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");

          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });

          // An invisible editor is created but invisible.
          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(editorSelector);
          await page.waitForSelector(editorSelector, { hidden: true });

          await page.click("#addSignatureCancelButton");

          // The editor should have been removed.
          await waitForNoElement(page, editorSelector);
        })
      );
    });

    it("must check that the basic and common elements are working as expected", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");

          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });

          await page.waitForSelector(
            "#addSignatureTypeButton[aria-selected=true]"
          );
          await page.click("#addSignatureTypeInput");
          await page.waitForSelector(
            "#addSignatureSaveContainer > input:disabled"
          );
          let description = await page.$eval(
            descriptionInputSelector,
            el => el.value
          );
          expect(description).withContext(browserName).toEqual("");
          await page.waitForSelector(`${addButtonSelector}:disabled`);
          await page.waitForSelector("#addSignatureDescInput:disabled");

          await page.type("#addSignatureTypeInput", "PDF.js");
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.waitForSelector("#addSignatureDescInput:not(:disabled)");

          // The save button should be enabled now.
          await page.waitForSelector(
            "#addSignatureSaveContainer > input:not(:disabled)"
          );
          await page.waitForSelector("#addSignatureSaveCheckbox:checked");

          // The description has been filled in automatically.
          await page.waitForFunction(
            `document.querySelector("${descriptionInputSelector}").value !== ""`
          );
          description = await page.$eval(
            descriptionInputSelector,
            el => el.value
          );
          expect(description).withContext(browserName).toEqual("PDF.js");

          // Clear the description.
          await page.click("#addSignatureDescription > button");
          await page.waitForFunction(
            `document.querySelector("${descriptionInputSelector}").value === ""`
          );

          // Clear the text for the signature.
          await page.click("#clearSignatureButton");
          await page.waitForFunction(
            `document.querySelector("#addSignatureTypeInput").value === ""`
          );
          // The save button should be disabled now.
          await page.waitForSelector(
            "#addSignatureSaveContainer > input:disabled"
          );
          await page.waitForSelector(`${addButtonSelector}:disabled`);

          await page.type("#addSignatureTypeInput", "PDF.js");
          await page.waitForFunction(
            `document.querySelector("${descriptionInputSelector}").value !== ""`
          );

          // Clearing the signature type should clear the description.
          await page.click("#clearSignatureButton");
          await page.waitForFunction(
            `document.querySelector("#addSignatureTypeInput").value === ""`
          );
          await page.waitForFunction(
            `document.querySelector("${descriptionInputSelector}").value === ""`
          );

          // Add a signature and change the description.
          await page.type("#addSignatureTypeInput", "PDF.js");
          await page.waitForFunction(
            `document.querySelector("${descriptionInputSelector}").value !== ""`
          );
          await page.click("#addSignatureDescription > button");
          await page.waitForFunction(
            `document.querySelector("${descriptionInputSelector}").value === ""`
          );
          await page.type(descriptionInputSelector, "Hello World");
          await page.type("#addSignatureTypeInput", "Hello");

          // The description mustn't be changed.
          // eslint-disable-next-line no-restricted-syntax
          await waitForTimeout(100);
          description = await page.$eval(
            descriptionInputSelector,
            el => el.value
          );
          expect(description).withContext(browserName).toEqual("Hello World");

          await page.click("#addSignatureAddButton");
          await page.waitForSelector("#addSignatureDialog", {
            hidden: true,
          });

          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(editorSelector, { visible: true });
          await page.waitForSelector(
            `.canvasWrapper > svg use[href="#path_0"]`,
            { visible: true }
          );
          await waitForTextToBe(page, "#viewer-alert", "Signature added");

          // Check the tooltip.
          await page.waitForSelector(
            `.altText.editDescription[title="Hello World"]`
          );

          // Check the aria description.
          await page.waitForSelector(
            `${editorSelector}[aria-description="Signature editor: ${FSI}Hello World${PDI}"]`
          );

          // Edit the description.
          await page.click(`.altText.editDescription`);

          await page.waitForSelector("#editSignatureDescriptionDialog", {
            visible: true,
          });
          await page.waitForSelector("#editSignatureUpdateButton:disabled");
          await page.waitForSelector(
            `#editSignatureDescriptionDialog svg[aria-label="Hello World"]`
          );
          const editDescriptionInput = "#editSignatureDescription > input";
          description = await page.$eval(editDescriptionInput, el => el.value);
          expect(description).withContext(browserName).toEqual("Hello World");
          await page.click("#editSignatureDescription > button");
          await page.waitForFunction(
            `document.querySelector("${editDescriptionInput}").value === ""`
          );
          await page.waitForSelector(
            "#editSignatureUpdateButton:not(:disabled)"
          );
          await page.type(editDescriptionInput, "Hello PDF.js World");
          await page.waitForSelector(
            "#editSignatureUpdateButton:not(:disabled)"
          );

          await page.click("#editSignatureUpdateButton");

          // Check the tooltip.
          await page.waitForSelector(
            `.altText.editDescription[title="Hello PDF.js World"]`
          );
        })
      );
    });

    it("must keep the application role for an unselected signature", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");
          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });
          await page.type("#addSignatureTypeInput", "PDF.js");
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.click(addButtonSelector);
          await page.waitForSelector("#addSignatureDialog", {
            hidden: true,
          });

          const editorSelector = getEditorSelector(0);
          await waitForSelectedEditor(page, editorSelector);
          await page.waitForSelector(`${editorSelector}[role="application"]`);

          await unselectEditor(page, editorSelector);
          await page.waitForSelector(`${editorSelector}[role="application"]`);

          await selectEditor(page, editorSelector);
          await page.waitForSelector(`${editorSelector}[role="application"]`);
        })
      );
    });

    it("must check drawing with the mouse", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");

          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });

          await page.click("#addSignatureDrawButton");
          const drawSelector = "#addSignatureDraw";
          await page.waitForSelector(drawSelector, { visible: true });

          let description = await page.$eval(
            descriptionInputSelector,
            el => el.value
          );
          expect(description).withContext(browserName).toEqual("");
          await page.waitForSelector(`${addButtonSelector}:disabled`);

          const { x, y, width, height } = await getRect(page, drawSelector);
          const clickHandle = await waitForPointerUp(page);
          await page.mouse.move(x + 0.1 * width, y + 0.1 * height);
          await page.mouse.down();
          await page.mouse.move(x + 0.3 * width, y + 0.3 * height);
          await page.mouse.up();
          await awaitPromise(clickHandle);
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);

          // The save button should be enabled now.
          await page.waitForSelector(
            "#addSignatureSaveContainer > input:not(:disabled)"
          );
          await page.waitForSelector("#addSignatureSaveCheckbox:checked");

          // The description has been filled in automatically.
          await page.waitForFunction(
            `document.querySelector("${descriptionInputSelector}").value !== ""`
          );
          description = await page.$eval(
            descriptionInputSelector,
            el => el.value
          );
          expect(description).withContext(browserName).toEqual("Signature");

          await page.click("#addSignatureAddButton");
          await page.waitForSelector("#addSignatureDialog", {
            hidden: true,
          });

          await page.waitForSelector(
            ".canvasWrapper > svg use[href='#path_0']"
          );
        })
      );
    });

    it("must check adding an image", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");

          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });

          await page.click("#addSignatureImageButton");
          await page.waitForSelector("#addSignatureImagePlaceholder", {
            visible: true,
          });

          let description = await page.$eval(
            descriptionInputSelector,
            el => el.value
          );
          expect(description).withContext(browserName).toEqual("");
          await page.waitForSelector(`${addButtonSelector}:disabled`);

          const input = await page.$("#addSignatureFilePicker");
          await input.uploadFile(
            `${path.join(__dirname, "../images/firefox_logo.png")}`
          );
          await page.waitForSelector(`#addSignatureImage > path:not([d=""])`);

          // The save button should be enabled now.
          await page.waitForSelector(
            "#addSignatureSaveContainer > input:not(:disabled)"
          );
          await page.waitForSelector("#addSignatureSaveCheckbox:checked");

          // The description has been filled in automatically.
          await page.waitForFunction(
            `document.querySelector("${descriptionInputSelector}").value !== ""`
          );
          description = await page.$eval(
            descriptionInputSelector,
            el => el.value
          );
          expect(description)
            .withContext(browserName)
            .toEqual("firefox_logo.png");

          await page.click("#addSignatureAddButton");
          await page.waitForSelector("#addSignatureDialog", {
            hidden: true,
          });

          await page.waitForSelector(
            ".canvasWrapper > svg use[href='#path_0']"
          );
        })
      );
    });

    it("must draw by touch, even after a cancelled pointer", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await openDialog(page);
          await page.click("#addSignatureDrawButton");
          const drawSelector = "#addSignatureDraw";
          await page.waitForSelector(drawSelector, { visible: true });
          await page.evaluate(sel => {
            window.cancelled = 0;
            const svg = document.querySelector(sel);
            svg.addEventListener("pointercancel", () => window.cancelled++);
          }, drawSelector);

          const { x, y, width, height } = await getRect(page, drawSelector);
          const swipe = async ratio => {
            const touchY = y + ratio * height;
            const finger = await page.touchscreen.touchStart(
              x + 0.2 * width,
              touchY
            );
            for (let i = 3; i <= 8; i++) {
              await finger.move(x + (i / 10) * width, touchY + i);
            }
            await finger.end();
          };
          const getLines = () =>
            page.$eval(`${drawSelector} > path`, el =>
              el
                .getAttribute("d")
                .split("M")
                .slice(1)
                .map(line => line.split(/[CL]/).length)
            );

          await swipe(0.2);
          expect(await page.evaluate(() => window.cancelled))
            .withContext(`In ${browserName}`)
            .toEqual(0);
          expect(await getLines())
            .withContext(`In ${browserName}`)
            .toEqual([7]);

          // The browser can still cancel a pointer, e.g. for a system gesture.
          await page.evaluate(sel => {
            const svg = document.querySelector(sel);
            svg.addEventListener(
              "pointermove",
              ({ pointerId }) => {
                svg.dispatchEvent(
                  new PointerEvent("pointercancel", { pointerId })
                );
                // There is no pointerup after a pointercancel.
                window.addEventListener(
                  "pointerup",
                  e => e.stopImmediatePropagation(),
                  { capture: true, once: true }
                );
              },
              { once: true }
            );
          }, drawSelector);
          await swipe(0.4);
          await swipe(0.6);
          const lines = await getLines();
          expect(lines.length).withContext(`In ${browserName}`).toEqual(3);
          expect(lines[2]).withContext(`In ${browserName}`).toEqual(7);
        })
      );
    });

    it("must not add a signature made of spaces", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          await switchToSignature(page);
          await openDialog(page);
          await page.type("#addSignatureTypeInput", "a");
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.keyboard.press("Backspace");
          await page.type("#addSignatureTypeInput", "  ");
          await page.waitForSelector(`${addButtonSelector}:disabled`);
        })
      );
    });

    it("must add the signature when it cannot be saved", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await page.evaluate(() => {
            const { setItem } = Storage.prototype;
            Storage.prototype.setItem = function (key, value) {
              if (key === "pdfjs.signature") {
                throw new DOMException("Full", "QuotaExceededError");
              }
              setItem.call(this, key, value);
            };
          });
          await openDialog(page);
          await page.type("#addSignatureTypeInput", "PDF.js");
          await page.click(`${addButtonSelector}:not(:disabled)`);
          await waitForClosedDialog(page);
          await waitForSerialized(page, 1);
          expect(await page.$(".toolbarAddSignatureButton"))
            .withContext(`In ${browserName}`)
            .toBeNull();
        })
      );
    });

    it("must save the signature once with a double click", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await openDialog(page);
          await page.type("#addSignatureTypeInput", "PDF.js");
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.$eval(addButtonSelector, button => {
            button.click();
            button.click();
          });
          await waitForClosedDialog(page);
          await waitForSerialized(page, 1);
          expect(
            await page.$$eval(".toolbarAddSignatureButton", els => els.length)
          )
            .withContext(`In ${browserName}`)
            .toEqual(1);
        })
      );
    });

    it("must show the saved signatures once after two changes", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await openDialog(page);
          await page.type("#addSignatureTypeInput", "PDF.js");
          await page.click(`${addButtonSelector}:not(:disabled)`);
          await waitForClosedDialog(page);

          await page.evaluate(() => {
            for (let i = 0; i < 2; i++) {
              window.dispatchEvent(
                new StorageEvent("storage", { key: "pdfjs.signature" })
              );
            }
          });
          await page.waitForSelector(".toolbarAddSignatureButton");
          // Let the other load finish.
          // eslint-disable-next-line no-restricted-syntax
          await waitForTimeout(100);
          expect(
            await page.$$eval(".toolbarAddSignatureButton", els => els.length)
          )
            .withContext(`In ${browserName}`)
            .toEqual(1);
        })
      );
    });

    it("must update the label of the preview when the description is cleared", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          await switchToSignature(page);
          await openDialog(page);
          await page.type("#addSignatureTypeInput", "PDF.js");
          await page.click(`${addButtonSelector}:not(:disabled)`);
          await waitForClosedDialog(page);

          await page.click(`${getEditorSelector(0)} .altText.editDescription`);
          await page.waitForSelector("#editSignatureView[aria-label='PDF.js']");
          await page.click("#editSignatureDescription > button");
          await page.waitForSelector("#editSignatureView[aria-label='']");
          await page.waitForSelector(
            "#editSignatureUpdateButton:not(:disabled)"
          );
        })
      );
    });

    it("must ignore an image which is loaded after the dialog is closed", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await openDialog(page);
          await page.click("#addSignatureImageButton");
          await page.evaluate(() => {
            window.errors = [];
            window.addEventListener("unhandledrejection", ({ reason }) =>
              window.errors.push(reason.message)
            );
            const { createImageBitmap } = window;
            window.createImageBitmap = async blob => {
              await new Promise(resolve => {
                window.loadImage = resolve;
              });
              return createImageBitmap(blob);
            };
            // It's what the click on the picker does.
            document
              .getElementById("addSignatureFilePicker")
              .dispatchEvent(new Event("click"));
          });
          await page.waitForSelector("#addSignatureDialog.waiting");
          const input = await page.$("#addSignatureFilePicker");
          await input.uploadFile(
            path.join(__dirname, "../images/firefox_logo.png")
          );
          await page.waitForFunction(() => !!window.loadImage);
          await page.keyboard.press("Escape");
          await waitForClosedDialog(page);

          await openDialog(page);
          await page.waitForSelector("#addSignatureDialog:not(.waiting)");
          await page.evaluate(() => window.loadImage());
          // eslint-disable-next-line no-restricted-syntax
          await waitForTimeout(100);
          expect(await page.evaluate(() => window.errors))
            .withContext(`In ${browserName}`)
            .toEqual([]);
          expect(await page.$("#addSignatureImage > path"))
            .withContext(`In ${browserName}`)
            .toBeNull();
        })
      );
    });

    it("must reset the file and the thickness with the clear button", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await openDialog(page);
          await page.click("#addSignatureImageButton");
          const input = await page.$("#addSignatureFilePicker");
          await input.uploadFile(
            path.join(__dirname, "../images/firefox_logo.png")
          );
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.click("#clearSignatureButton");
          // Else picking the same file again doesn't trigger a change event.
          expect(await input.evaluate(el => el.value))
            .withContext(`In ${browserName}`)
            .toEqual("");

          await page.click("#addSignatureDrawButton");
          const { x, y } = await getRect(page, "#addSignatureDraw");
          await page.mouse.move(x + 20, y + 20);
          await page.mouse.down();
          await page.mouse.move(x + 50, y + 50);
          await page.mouse.up();
          const thicknessSelector = "#addSignatureDrawThickness";
          await page.$eval(thicknessSelector, el => {
            el.value = 5;
            el.dispatchEvent(new Event("input"));
          });
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.click("#clearSignatureButton");
          expect(
            await page.$eval(thicknessSelector, el => [
              el.value,
              JSON.parse(el.getAttribute("data-l10n-args")),
            ])
          )
            .withContext(`In ${browserName}`)
            .toEqual(["1", { thickness: 1 }]);
        })
      );
    });

    it("must check copy and paste", async () => {
      // Run sequentially to avoid clipboard issues.
      for (const [browserName, page] of pages) {
        await switchToSignature(page);
        await page.click("#editorSignatureAddSignature");

        await page.waitForSelector("#addSignatureDialog", {
          visible: true,
        });
        await page.type("#addSignatureTypeInput", "Hello");
        await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
        await page.click("#addSignatureAddButton");

        const editorSelector = getEditorSelector(0);
        await page.waitForSelector(editorSelector, { visible: true });
        const originalRect = await getRect(page, editorSelector);
        const originalDescription = await page.$eval(
          `${editorSelector} .altText.editDescription`,
          el => el.title
        );
        const originalL10nParameter = await page.$eval(editorSelector, el =>
          el.getAttribute("data-l10n-args")
        );

        await copy(page);
        await paste(page);

        const pastedEditorSelector = getEditorSelector(1);
        await page.waitForSelector(pastedEditorSelector, { visible: true });
        const pastedRect = await getRect(page, pastedEditorSelector);
        const pastedDescription = await page.$eval(
          `${pastedEditorSelector} .altText.editDescription`,
          el => el.title
        );
        const pastedL10nParameter = await page.$eval(pastedEditorSelector, el =>
          el.getAttribute("data-l10n-args")
        );

        expect(pastedRect)
          .withContext(`In ${browserName}`)
          .not.toEqual(originalRect);
        expect(pastedDescription)
          .withContext(`In ${browserName}`)
          .toEqual(originalDescription);
        expect(pastedL10nParameter)
          .withContext(`In ${browserName}`)
          .toEqual(originalL10nParameter);
      }
    });
  });

  describe("Description of a pasted signature", () => {
    it("must be editable", async () => {
      await withPages(
        "empty.pdf",
        ".annotationEditorLayer",
        async (browserName, page) => {
          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");
          await page.waitForSelector("#addSignatureDialog", { visible: true });
          await page.type("#addSignatureTypeInput", "Hello");
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.click("#addSignatureAddButton");
          await page.waitForSelector(getEditorSelector(0), { visible: true });

          const dialog = "#editSignatureDescriptionDialog";
          const getPreview = async id => {
            await page.click(
              `${getEditorSelector(id)} .altText.editDescription`
            );
            await page.waitForSelector(dialog, { visible: true });
            const preview = await page.$eval(`${dialog} svg`, svg => [
              svg.getAttribute("viewBox"),
              svg.innerHTML,
            ]);
            await page.keyboard.press("Escape");
            await page.waitForSelector(dialog, { hidden: true });
            return preview;
          };
          const expected = await getPreview(0);

          // The copy of a copy must also work.
          for (const id of [1, 2]) {
            await waitForSelectedEditor(page, getEditorSelector(id - 1));
            await copy(page);
            await paste(page);
            await page.waitForSelector(getEditorSelector(id), {
              visible: true,
            });
            await waitForSelectedEditor(page, getEditorSelector(id));
            expect(await getPreview(id))
              .withContext(`In ${browserName}, ${id}`)
              .toEqual(expected);
          }
        },
        { sequential: true }
      );
    });
  });

  describe("Color of the ink (issue 22679)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    const addImage = async (page, color) => {
      await page.click("#editorSignatureAddSignature");
      await page.waitForSelector("#addSignatureDialog", { visible: true });
      await page.click("#addSignatureImageButton");
      await page.evaluate(async strokeStyle => {
        const canvas = new OffscreenCanvas(400, 200);
        const ctx = canvas.getContext("2d");
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.moveTo(40, 150);
        ctx.bezierCurveTo(100, -80, 200, 300, 360, 40);
        ctx.stroke();
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(
          new File([await canvas.convertToBlob()], "ink.png", {
            type: "image/png",
          })
        );
        const input = document.querySelector("#addSignatureFilePicker");
        input.files = dataTransfer.files;
        input.dispatchEvent(new Event("change"));
      }, color);
      await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
      await page.click(addButtonSelector);
      await page.waitForSelector("#addSignatureDialog", { hidden: true });
    };
    const getColors = page => getSerialized(page, ({ color }) => color);
    const expectBlue = (browserName, [r, g, b]) => {
      expect(Math.abs(r - 0x10))
        .withContext(`In ${browserName}`)
        .toBeLessThan(10);
      expect(Math.abs(g - 0x20))
        .withContext(`In ${browserName}`)
        .toBeLessThan(10);
      expect(Math.abs(b - 0xc0))
        .withContext(`In ${browserName}`)
        .toBeLessThan(10);
    };

    it("must be kept when added, pasted and saved for later", async () => {
      // Run sequentially to avoid clipboard issues.
      for (const [browserName, page] of pages) {
        await switchToSignature(page);
        await addImage(page, "#1020c0");
        await waitForSerialized(page, 1);
        const [color] = await getColors(page);
        expectBlue(browserName, color);

        await copy(page);
        await paste(page);
        await waitForSerialized(page, 2);
        await page.click(".toolbarAddSignatureButton");
        await waitForSerialized(page, 3);
        expect(await getColors(page))
          .withContext(`In ${browserName}`)
          .toEqual([color, color, color]);

        const fill = await page.$eval(".canvasWrapper > svg.draw", el =>
          el.getAttribute("fill")
        );
        expectBlue(
          browserName,
          [1, 3, 5].map(i => parseInt(fill.slice(i, i + 2), 16))
        );
      }
    });

    it("must stay black for a gray ink", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await addImage(page, "#3c3a35");
          await waitForSerialized(page, 1);
          expect(await getColors(page))
            .withContext(`In ${browserName}`)
            .toEqual([[0, 0, 0]]);
        })
      );
    });
  });

  describe("Drawing after reopening a document (issue 22272)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer", 100);
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must use the current document's scale for drawn signatures", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.evaluate(async () => {
            const app = window.PDFViewerApplication;
            const loaded = new Promise(resolve => {
              app.eventBus.on("pagesloaded", resolve, { once: true });
            });
            await app.open({ url: "/test/pdfs/empty.pdf" });
            await loaded;
            app.pdfViewer.currentScale = 2;
          });
          await page.waitForSelector(".annotationEditorLayer");
          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");
          await page.waitForSelector("#addSignatureDialog", { visible: true });
          await page.click("#addSignatureDrawButton");
          const { x, y, width, height } = await getRect(
            page,
            "#addSignatureDraw"
          );
          const clickHandle = await waitForPointerUp(page);
          await page.mouse.move(x + 0.1 * width, y + 0.1 * height);
          await page.mouse.down();
          await page.mouse.move(x + 0.3 * width, y + 0.3 * height);
          await page.mouse.up();
          await awaitPromise(clickHandle);
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.click(addButtonSelector);
          await waitForSerialized(page, 1);

          const [{ thickness }] = await getSerialized(page);
          const strokeWidth = await page.$eval(
            ".canvasWrapper > svg[stroke-width]",
            el => parseFloat(el.getAttribute("stroke-width"))
          );
          expect(strokeWidth)
            .withContext(browserName)
            .toBeCloseTo((thickness * 2 * 96) / 72, 6);
        })
      );
    });
  });

  describe("Bug 1948741", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the editor isn't too large", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");

          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });
          await page.type(
            "#addSignatureTypeInput",
            "[18:50:03] asset pdf.scripting.mjs 105 KiB [emitted] [javascript module] (name: main)"
          );
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.click("#addSignatureAddButton");

          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(editorSelector, { visible: true });
          await page.waitForSelector(
            `.canvasWrapper > svg use[href="#path_0"]`,
            { visible: true }
          );

          const { width } = await getRect(page, editorSelector);
          const { width: pageWidth } = await getRect(page, ".page");
          expect(width).toBeLessThanOrEqual(pageWidth);
        })
      );
    });
  });

  describe("Bug 1949201", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the error panel is correctly removed", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");

          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });
          await page.click("#addSignatureImageButton");
          await page.waitForSelector("#addSignatureImagePlaceholder", {
            visible: true,
          });
          const input = await page.$("#addSignatureFilePicker");
          await input.uploadFile(
            `${path.join(__dirname, "./signature_editor_spec.mjs")}`
          );
          await page.waitForSelector("#addSignatureError", { visible: true });
          await page.click("#addSignatureErrorCloseButton");
          await page.waitForSelector("#addSignatureError", { hidden: true });

          await input.uploadFile(
            `${path.join(__dirname, "./stamp_editor_spec.mjs")}`
          );
          await page.waitForSelector("#addSignatureError", { visible: true });

          await page.click("#addSignatureTypeButton");
          await page.waitForSelector(
            "#addSignatureTypeButton[aria-selected=true]"
          );
          await page.waitForSelector("#addSignatureError", { hidden: true });
          await page.click("#addSignatureCancelButton");
        })
      );
    });
  });

  describe("viewerCssTheme (light)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "empty.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { viewerCssTheme: "1" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the signature has the correct color with the light theme", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          const colorThemes = await page.evaluate(() =>
            ["html", ".pdfViewer"].map(
              selector =>
                getComputedStyle(document.querySelector(selector)).colorScheme
            )
          );
          expect(colorThemes).toEqual(["light", "light"]);

          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");

          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });
          await page.type("#addSignatureTypeInput", "Should be black.");
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.click("#addSignatureAddButton");

          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(editorSelector, { visible: true });
          await page.waitForSelector(
            `.canvasWrapper > svg use[href="#path_0"]`,
            { visible: true }
          );

          const color = await page.evaluate(() => {
            const use = document.querySelector(
              `.canvasWrapper > svg use[href="#path_0"]`
            );
            return use.parentNode.getAttribute("fill");
          });
          expect(color).toEqual("#000000");
        })
      );
    });
  });

  describe("viewerCssTheme (dark)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "empty.pdf",
        ".annotationEditorLayer",
        null,
        null,
        { viewerCssTheme: "2" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the signature has the correct color with the dark theme", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          const colorThemes = await page.evaluate(() =>
            ["html", ".pdfViewer"].map(
              selector =>
                getComputedStyle(document.querySelector(selector)).colorScheme
            )
          );
          expect(colorThemes).toEqual(["dark", "dark"]);

          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");

          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });
          await page.type("#addSignatureTypeInput", "Should be black.");
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.click("#addSignatureAddButton");

          const editorSelector = getEditorSelector(0);
          await page.waitForSelector(editorSelector, { visible: true });
          await page.waitForSelector(
            `.canvasWrapper > svg use[href="#path_0"]`,
            { visible: true }
          );

          const color = await page.evaluate(() => {
            const use = document.querySelector(
              `.canvasWrapper > svg use[href="#path_0"]`
            );
            return use.parentNode.getAttribute("fill");
          });
          expect(color).toEqual("#000000");
        })
      );
    });
  });

  describe("Check the aspect ratio (bug 1962819)", () => {
    let pages, contentWidth, contentHeight;

    function getContentAspectRatio(png) {
      const { width, height } = png;
      const buffer = new Uint32Array(png.data.buffer);
      let x0 = width;
      let y0 = height;
      let x1 = 0;
      let y1 = 0;
      for (let i = 0; i < height; i++) {
        for (let j = 0; j < width; j++) {
          if (buffer[width * i + j] !== 0) {
            x0 = Math.min(x0, j);
            y0 = Math.min(y0, i);
            x1 = Math.max(x1, j);
            y1 = Math.max(y1, i);
          }
        }
      }

      contentWidth = x1 - x0;
      contentHeight = y1 - y0;
    }

    beforeAll(async () => {
      const data = fs.readFileSync(
        path.join(__dirname, "../images/samplesignature.png")
      );
      const png = await decodePNG(data);
      getContentAspectRatio(png);
    });

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the signature has the correct aspect ratio", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");

          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });

          await page.click("#addSignatureImageButton");
          await page.waitForSelector("#addSignatureImagePlaceholder", {
            visible: true,
          });
          await page.waitForSelector(`${addButtonSelector}:disabled`);

          const input = await page.$("#addSignatureFilePicker");
          await input.uploadFile(
            `${path.join(__dirname, "../images/samplesignature.png")}`
          );
          await page.waitForSelector(`#addSignatureImage > path:not([d=""])`);

          // The save button should be enabled now.
          await page.waitForSelector(
            "#addSignatureSaveContainer > input:not(:disabled)"
          );
          await page.click("#addSignatureAddButton");
          await page.waitForSelector("#addSignatureDialog", {
            hidden: true,
          });
          const { width, height } = await getRect(
            page,
            ".canvasWrapper > svg use[href='#path_0']"
          );

          expect(Math.abs(contentWidth / width - contentHeight / height))
            .withContext(
              `In ${browserName} (${contentWidth}x${contentHeight} vs ${width}x${height})`
            )
            .toBeLessThan(0.25);
        })
      );
    });
  });

  describe("Bug 1974257", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the signature save checkbox is disabled if storage is full", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          await switchToSignature(page);

          for (let i = 0; i < 6; i++) {
            await page.click("#editorSignatureAddSignature");
            await page.waitForSelector("#addSignatureDialog", {
              visible: true,
            });
            await page.click("#addSignatureTypeInput");
            await page.type("#addSignatureTypeInput", `PDF.js ${i}`);
            if (i === 5) {
              await page.waitForSelector(
                "#addSignatureSaveCheckbox:not(:checked)"
              );
              await page.waitForSelector("#addSignatureSaveCheckbox:disabled");
            } else {
              await page.waitForSelector("#addSignatureSaveCheckbox:checked");
              await page.waitForSelector(
                "#addSignatureSaveCheckbox:not(:disabled)"
              );
            }
            await page.click("#addSignatureAddButton");
            await page.waitForSelector("#addSignatureDialog", {
              hidden: true,
            });
          }
        })
      );
    });

    it("must check that nothing can be saved when too many signatures are stored", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          await switchToSignature(page);
          await openDialog(page);
          await page.type("#addSignatureTypeInput", "PDF.js");
          await page.click(`${addButtonSelector}:not(:disabled)`);
          await waitForClosedDialog(page);
          await page.evaluate(() => {
            const key = "pdfjs.signature";
            const [data] = Object.values(JSON.parse(localStorage.getItem(key)));
            localStorage.setItem(key, JSON.stringify(Array(6).fill(data)));
            window.dispatchEvent(new StorageEvent("storage", { key }));
          });
          await openDialog(page);
          await page.waitForSelector("#addSignatureSaveContainer.fullStorage");
        })
      );
    });
  });

  describe("Bug 1975719", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that an error is displayed with a monochrome image", async () => {
      await Promise.all(
        pages.map(async ([_, page]) => {
          await switchToSignature(page);

          await page.click("#editorSignatureAddSignature");

          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });
          await page.click("#addSignatureImageButton");
          await page.waitForSelector("#addSignatureImagePlaceholder", {
            visible: true,
          });
          const input = await page.$("#addSignatureFilePicker");
          await input.uploadFile(
            `${path.join(__dirname, "../images/red.png")}`
          );
          await page.waitForSelector("#addSignatureError", { visible: true });
          await page.waitForSelector(
            "#addSignatureErrorTitle[data-l10n-id='pdfjs-editor-add-signature-image-no-data-error-title']"
          );
          await page.waitForSelector(
            "#addSignatureErrorDescription[data-l10n-id='pdfjs-editor-add-signature-image-no-data-error-description']"
          );
          await page.click("#addSignatureErrorCloseButton");
          await page.waitForSelector("#addSignatureError", { hidden: true });
        })
      );
    });
  });

  describe("Issue 22130", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".annotationEditorLayer", null, {
        eventBusSetup: eventBus => {
          window.editorStates = {};
          eventBus.on("editingstateschanged", ({ details }) => {
            Object.assign(window.editorStates, details);
          });
        },
      });
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that cancelling the dialog doesn't add anything to the undo stack", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const getStates = () =>
            page.evaluate(() => {
              const { hasSomethingToUndo, hasSomethingToRedo } =
                window.editorStates;
              return { hasSomethingToUndo, hasSomethingToRedo };
            });

          await switchToSignature(page);
          await page.click("#editorSignatureAddSignature");
          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });
          await page.click("#addSignatureCancelButton");
          await page.waitForSelector("#addSignatureDialog", {
            hidden: true,
          });
          await page.waitForFunction(
            sel => !document.querySelector(sel),
            {},
            getEditorSelector(0)
          );

          expect(await getStates())
            .withContext(`In ${browserName}`)
            .toEqual({ hasSomethingToUndo: false, hasSomethingToRedo: false });

          await page.click("#editorSignatureAddSignature");
          await page.waitForSelector("#addSignatureDialog", {
            visible: true,
          });
          await page.type("#addSignatureTypeInput", "PDF.js");
          await page.waitForSelector(`${addButtonSelector}:not(:disabled)`);
          await page.click(addButtonSelector);

          const editorSelector = getEditorSelector(1);
          await page.waitForSelector(editorSelector, { visible: true });

          expect(await getStates())
            .withContext(`In ${browserName}`)
            .toEqual({ hasSomethingToUndo: true, hasSomethingToRedo: false });

          await kbUndo(page);
          await page.waitForSelector(editorSelector, { hidden: true });

          expect(await getStates())
            .withContext(`In ${browserName}`)
            .toEqual({ hasSomethingToUndo: false, hasSomethingToRedo: true });

          await kbRedo(page);
          await page.waitForSelector(editorSelector, { visible: true });

          expect(await getStates())
            .withContext(`In ${browserName}`)
            .toEqual({ hasSomethingToUndo: true, hasSomethingToRedo: false });
        })
      );
    });
  });
});
