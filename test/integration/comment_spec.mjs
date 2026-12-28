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
  clearInput,
  closePages,
  createPromise,
  dragAndDrop,
  getEditorSelector,
  getRect,
  getSpanRectFromText,
  highlightSpan,
  kbModifierDown,
  kbModifierUp,
  kbRedo,
  kbUndo,
  loadAndWait,
  scrollIntoView,
  selectEditor,
  switchToEditor,
  waitAndClick,
  waitForAnnotationModeChanged,
  waitForBrowserTrip,
  waitForSerialized,
  waitForTextToBe,
  waitForTimeout,
  waitForTooltipToBe,
  withPages,
} from "./test_utils.mjs";

const switchToHighlight = switchToEditor.bind(null, "Highlight");
const switchToStamp = switchToEditor.bind(null, "Stamp");
const switchToComment = switchToEditor.bind(null, "Comment");
const switchToFreeText = switchToEditor.bind(null, "FreeText");

const editComment = async (page, editorSelector, comment) => {
  const commentButtonSelector = `${editorSelector} button.comment`;
  await waitAndClick(page, commentButtonSelector);

  const textInputSelector = "#commentManagerTextInput";
  await page.waitForSelector(textInputSelector, {
    visible: true,
  });
  await page.type(textInputSelector, comment);
  await waitAndClick(page, "#commentManagerSaveButton");
  await page.waitForSelector("#commentManagerDialog", {
    hidden: true,
  });
};

// Open a PDF where each item of `pages` is the list of annotations of a page.
const openAnnotations = async (page, pages) => {
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", ""];
  const add = obj => `${objs.push(obj)} 0 R`;
  const kids = pages.map(annotations => {
    const refs = annotations.flatMap(
      ({ text, y, type = "Squiggly", second = "00", open = false }) => {
        const id = objs.length + 1;
        return [
          add(
            `<</Type/Annot/Subtype/${type}/Rect[50 ${y} 150 ${y + 20}]` +
              `/QuadPoints[50 ${y + 20} 150 ${y + 20} 50 ${y} 150 ${y}]` +
              `/C[1 0 0]/F 4/Contents(${text})/M(D:202601011200${second}Z)` +
              `/Popup ${id + 1} 0 R>>`
          ),
          add(
            `<</Type/Annot/Subtype/Popup/Rect[200 200 350 300]/F 28` +
              `/Open ${open}/Parent ${id} 0 R>>`
          ),
        ];
      }
    );
    return add(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 400]/Annots[${refs.join(" ")}]>>`
    );
  });
  objs[1] = `<</Type/Pages/Kids[${kids.join(" ")}]/Count ${kids.length}>>`;
  const body = objs.map((obj, i) => `${i + 1} 0 obj\n${obj}\nendobj\n`);
  const pdf = `%PDF-1.7\n${body.join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\n%%EOF`;

  const handle = await createPromise(page, resolve => {
    window.PDFViewerApplication.eventBus.on(
      "annotationlayerrendered",
      resolve,
      { once: true }
    );
  });
  await page.evaluate(async str => {
    await window.PDFViewerApplication.open({
      data: new TextEncoder().encode(str),
    });
  }, pdf);
  await awaitPromise(handle);
};

const catchErrors = page =>
  page.evaluate(() => {
    window.caughtErrors = [];
    window.addEventListener("error", ({ message }) => {
      window.caughtErrors.push(message);
    });
  });

describe("Comment", () => {
  describe("Comment edit dialog must be visible in ltr", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "bug1989304.pdf",
        ".annotationEditorLayer",
        "page-width",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must set the comment dialog in the viewport (LTR)", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await scrollIntoView(page, ".textLayer span:last-of-type");
          await highlightSpan(page, 1, "...");
          const commentButtonSelector = `${getEditorSelector(0)} button.comment`;
          await waitAndClick(page, commentButtonSelector);

          await page.waitForSelector("#commentManagerDialog", {
            visible: true,
          });
          const dialogRect = await getRect(page, "#commentManagerDialog");
          const viewport = await page.evaluate(() => ({
            width: document.documentElement.clientWidth,
            height: document.documentElement.clientHeight,
          }));
          expect(dialogRect.x + dialogRect.width)
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(viewport.width + 1);
          expect(dialogRect.y + dialogRect.height)
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(viewport.height + 1);
        })
      );
    });
  });

  describe("Comment edit dialog must be visible in rtl", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "bug1989304.pdf",
        ".annotationEditorLayer",
        "page-width",
        null,
        { enableComment: true, locale: "ar" }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must set the comment dialog in the viewport (RTL)", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await scrollIntoView(page, ".textLayer span:nth-of-type(4)");
          await highlightSpan(page, 1, "World");
          const commentButtonSelector = `${getEditorSelector(0)} button.comment`;
          await waitAndClick(page, commentButtonSelector);

          await page.waitForSelector("#commentManagerDialog", {
            visible: true,
          });
          const dialogRect = await getRect(page, "#commentManagerDialog");
          const viewport = await page.evaluate(() => ({
            height: window.innerHeight,
          }));
          expect(dialogRect.x)
            .withContext(`In ${browserName}`)
            .toBeGreaterThanOrEqual(-1);
          expect(dialogRect.y + dialogRect.height)
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(viewport.height + 1);
        })
      );
    });
  });

  describe("Update comment position and color in reading mode", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "comments.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        {
          enableComment: true,
          highlightEditorColors:
            "yellow=#FFFF00,green=#00FF00,blue=#0000FF,pink=#FF00FF,red=#FF0000",
        }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must set the comment button at the right place", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToStamp(page);

          const stampSelector = getEditorSelector(8);
          await selectEditor(page, stampSelector);
          await dragAndDrop(page, stampSelector, [[100, 100]]);
          await waitForSerialized(page, 1);
          const rectCommentButton = await getRect(
            page,
            `${stampSelector} .annotationCommentButton`
          );

          await switchToStamp(page, /* disable = */ true);
          const rectCommentButtonAfter = await getRect(
            page,
            `#pdfjs_internal_id_713R + .annotationCommentButton`
          );

          expect(Math.abs(rectCommentButtonAfter.x - rectCommentButton.x))
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(1);
          expect(Math.abs(rectCommentButtonAfter.y - rectCommentButton.y))
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(1);
          expect(
            Math.abs(rectCommentButtonAfter.width - rectCommentButton.width)
          )
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(1);
          expect(
            Math.abs(rectCommentButtonAfter.height - rectCommentButton.height)
          )
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(1);
        })
      );
    });

    it("must set the right color to the comment button", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          const highlightSelector = getEditorSelector(0);
          await selectEditor(page, highlightSelector);
          const colorButtonSelector = `${highlightSelector} .editToolbar button`;
          await page.waitForSelector(`${colorButtonSelector}.colorPicker`);
          await page.click(`${colorButtonSelector}.colorPicker`);
          await page.waitForSelector(`${colorButtonSelector}[title = "Red"]`);
          await page.click(`${colorButtonSelector}[title = "Red"]`);
          await page.waitForSelector(
            `.page[data-page-number = "1"] svg.highlight[fill = "#FF0000"]`
          );

          const commentButtonColor = await page.evaluate(selector => {
            const button = document.querySelector(
              `${selector} .annotationCommentButton`
            );
            return window.getComputedStyle(button).backgroundColor;
          }, highlightSelector);

          await switchToHighlight(page, /* disable = */ true);

          const commentButtonColorAfter = await page.evaluate(() => {
            const button = document.querySelector(
              "section[data-annotation-id='612R'] + .annotationCommentButton"
            );
            return window.getComputedStyle(button).backgroundColor;
          });

          expect(commentButtonColorAfter)
            .withContext(`In ${browserName}`)
            .toEqual(commentButtonColor);
        })
      );
    });
  });

  describe("Comment buttons", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the comment button has a title", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Languages");

          let commentButtonSelector = `${getEditorSelector(0)} button.comment`;
          await page.waitForSelector(commentButtonSelector, { visible: true });
          await waitForTooltipToBe(page, commentButtonSelector, "Add comment");
          await page.click(commentButtonSelector);

          const textInputSelector = "#commentManagerTextInput";
          await page.waitForSelector(textInputSelector, {
            visible: true,
          });
          await page.type(textInputSelector, "Hello world!");

          await page.click("#commentManagerSaveButton");

          commentButtonSelector = `${getEditorSelector(0)} button.annotationCommentButton`;
          await page.waitForSelector(commentButtonSelector, {
            visible: true,
          });
          await waitForTooltipToBe(page, commentButtonSelector, "Show comment");
        })
      );
    });

    it("must check that the comment button is added in the annotation layer", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");

          const comment = "Hello world!";
          await editComment(page, getEditorSelector(0), comment);
          await page.hover("#editorHighlightButton");
          let buttonSelector =
            ".annotationEditorLayer .annotationCommentButton";
          await page.waitForSelector(buttonSelector, { visible: true });
          await page.hover(buttonSelector);
          const popupSelector = "#commentPopup";
          await page.waitForSelector(popupSelector, {
            visible: true,
          });
          await waitForTextToBe(
            page,
            `${popupSelector} .commentPopupText`,
            comment
          );

          await page.hover("#editorHighlightButton");
          await switchToHighlight(page, /* disable = */ true);

          buttonSelector = ".annotationLayer .annotationCommentButton";
          await page.waitForSelector(buttonSelector, {
            visible: true,
          });
          await page.hover(buttonSelector);

          await page.waitForSelector(popupSelector, {
            visible: true,
          });
          await waitForTextToBe(
            page,
            `${popupSelector} .commentPopupText`,
            comment
          );
        })
      );
    });

    it("must check that the button is removed in the annotation layer", async () => {
      await Promise.all(
        pages.map(async ([, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await editComment(page, editorSelector, "Hello world!");

          await switchToHighlight(page, /* disable = */ true);
          const buttonSelector = ".annotationLayer .annotationCommentButton";
          await page.waitForSelector(buttonSelector, {
            visible: true,
          });

          await switchToHighlight(page);
          await selectEditor(page, editorSelector);
          await waitAndClick(page, `${editorSelector} button.deleteButton`);
          await waitForSerialized(page, 0);

          await switchToHighlight(page, /* disable = */ true);
          await page.waitForFunction(
            sel => !document.querySelector(sel),
            {},
            buttonSelector
          );
        })
      );
    });
  });

  describe("Focused element after editing", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        "page-width",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the focus is moved on the comment button", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Languages");

          const commentButtonSelector = `${getEditorSelector(0)} button.comment`;
          await waitAndClick(page, commentButtonSelector);

          await page.waitForSelector("#commentManagerCancelButton", {
            visible: true,
          });
          const handle = await createPromise(page, resolve => {
            document
              .querySelector("button.comment")
              .addEventListener("focus", resolve, { once: true });
          });
          await page.click("#commentManagerCancelButton");
          await awaitPromise(handle);

          await waitAndClick(page, commentButtonSelector);

          const textInputSelector = "#commentManagerTextInput";
          await page.waitForSelector(textInputSelector, {
            visible: true,
          });
          await page.type(textInputSelector, "Hello world!");

          await page.click("#commentManagerSaveButton");
          await page.waitForSelector("button.annotationCommentButton", {
            visible: true,
          });

          await page.waitForFunction(
            sel => document.activeElement === document.querySelector(sel),
            {},
            "button.annotationCommentButton"
          );
        })
      );
    });
  });

  describe("Focused element after editing in reading mode", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "comments.pdf",
        ".annotationLayer",
        "page-width",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the focus is moved on the comment button", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const commentButtonSelector = `[data-annotation-id="612R"] + button.annotationCommentButton`;
          await waitAndClick(page, commentButtonSelector);
          const commentPopupSelector = "#commentPopup";
          const editButtonSelector = `${commentPopupSelector} button.commentPopupEdit`;
          await waitAndClick(page, editButtonSelector);

          await page.waitForSelector("#commentManagerCancelButton", {
            visible: true,
          });
          let handle = await createPromise(page, resolve => {
            document
              .querySelector(
                `[data-annotation-id="612R"] + button.annotationCommentButton`
              )
              .addEventListener("focus", resolve, { once: true });
          });
          await page.click("#commentManagerCancelButton");
          await awaitPromise(handle);

          await waitAndClick(page, commentButtonSelector);
          await waitAndClick(page, editButtonSelector);

          const textInputSelector = "#commentManagerTextInput";
          await page.waitForSelector(textInputSelector, {
            visible: true,
          });
          await page.type(textInputSelector, "Hello world!");

          handle = await createPromise(page, resolve => {
            document
              .querySelector(
                `[data-annotation-id="612R"] + button.annotationCommentButton`
              )
              .addEventListener("focus", resolve, { once: true });
          });
          await page.click("#commentManagerSaveButton");
          await awaitPromise(handle);
        })
      );
    });
  });

  describe("Comment sidebar", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "comments.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the comment sidebar is resizable", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToComment(page);

          const sidebarSelector = "#editorCommentParamsToolbar";
          for (const extraWidth of [100, -100]) {
            const rect = await getRect(page, sidebarSelector);
            const resizerRect = await getRect(
              page,
              "#editorCommentsSidebarResizer"
            );
            const startX = resizerRect.x + resizerRect.width / 2;
            const startY = resizerRect.y + 2;
            await page.mouse.move(startX, startY);
            await page.mouse.down();

            const steps = 20;
            for (let i = 1; i <= steps; i++) {
              const x = Math.round(startX - (extraWidth * i) / steps);
              await page.mouse.move(x, startY);
              await waitForBrowserTrip(page);
            }
            await page.mouse.up();

            const rectAfter = await getRect(page, sidebarSelector);
            expect(Math.abs(rectAfter.width - (rect.width + extraWidth)))
              .withContext(`In ${browserName}`)
              .toBeLessThanOrEqual(1);
            expect(Math.abs(rectAfter.x - (rect.x - extraWidth)))
              .withContext(`In ${browserName}`)
              .toBeLessThanOrEqual(1);
          }
        })
      );
    });

    it("must check that the comment sidebar is resizable with the keyboard", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToComment(page);

          const sidebarSelector = "#editorCommentParamsToolbar";
          const handle = await createPromise(page, resolve => {
            document
              .getElementById("editorCommentsSidebarResizer")
              .addEventListener("focus", () => resolve(), { once: true });
          });
          await page.focus(`${sidebarSelector} #editorCommentsSidebarResizer`);
          await awaitPromise(handle);

          // Use Ctrl+ArrowLeft/Right to resize the sidebar.
          for (const extraWidth of [10, -10]) {
            const rect = await getRect(page, sidebarSelector);
            const arrowKey = extraWidth > 0 ? "ArrowLeft" : "ArrowRight";
            for (let i = 0; i < Math.abs(extraWidth); i++) {
              await kbModifierDown(page);
              await page.keyboard.press(arrowKey);
              await kbModifierUp(page);
              await waitForBrowserTrip(page);
            }

            const rectAfter = await getRect(page, sidebarSelector);
            expect(Math.abs(rectAfter.width - (rect.width + 10 * extraWidth)))
              .withContext(`In ${browserName}`)
              .toBeLessThanOrEqual(1);
            expect(Math.abs(rectAfter.x - (rect.x - 10 * extraWidth)))
              .withContext(`In ${browserName}`)
              .toBeLessThanOrEqual(1);
          }

          // Use ArrowLeft/Right to resize the sidebar.
          for (const extraWidth of [10, -10]) {
            const rect = await getRect(page, sidebarSelector);
            const arrowKey = extraWidth > 0 ? "ArrowLeft" : "ArrowRight";
            for (let i = 0; i < Math.abs(extraWidth); i++) {
              await page.keyboard.press(arrowKey);
              await waitForBrowserTrip(page);
            }

            const rectAfter = await getRect(page, sidebarSelector);
            expect(Math.abs(rectAfter.width - (rect.width + extraWidth)))
              .withContext(`In ${browserName}`)
              .toBeLessThanOrEqual(1);
            expect(Math.abs(rectAfter.x - (rect.x - extraWidth)))
              .withContext(`In ${browserName}`)
              .toBeLessThanOrEqual(1);
          }
        })
      );
    });

    it("must check that comments are in chronological order", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToComment(page);

          const checkDates = async () => {
            const dates = await page.evaluate(() =>
              Array.from(
                document.querySelectorAll(
                  `#editorCommentParamsToolbar ul > li > time`
                ),
                time => new Date(time.getAttribute("datetime"))
              )
            );
            for (let i = 0; i < dates.length - 1; i++) {
              expect(dates[i])
                .withContext(`In ${browserName}`)
                .toBeGreaterThanOrEqual(dates[i + 1]);
            }
          };
          await checkDates();

          // Add an highlight with a comment and check the order again.
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Languages");
          const editorSelector = getEditorSelector(9);
          const commentButtonSelector = `${editorSelector} button.comment`;
          await waitAndClick(page, commentButtonSelector);

          const textInputSelector = "#commentManagerTextInput";
          await page.waitForSelector(textInputSelector, {
            visible: true,
          });
          await page.type(textInputSelector, "Hello world!");
          await page.click("#commentManagerSaveButton");
          await waitForSerialized(page, 1);

          await switchToComment(page);
          await checkDates();
        })
      );
    });

    it("must check that comments can be selected/unselected", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToComment(page);

          const firstElementSelector =
            "#editorCommentsSidebarList li:first-child";
          await waitAndClick(page, firstElementSelector);
          const popupSelector = "#commentPopup";
          await page.waitForSelector(popupSelector, { visible: true });
          await waitForTextToBe(
            page,
            `${popupSelector} .commentPopupText`,
            "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
          );

          // Click again to unselect the comment.
          await waitAndClick(page, firstElementSelector);
          await page.waitForSelector(popupSelector, { hidden: true });
        })
      );
    });
  });

  describe("Comments list", () => {
    const listSelector = "#editorCommentsSidebarList";
    const popupSelector = "#commentPopup";
    const inputSelector = "#commentManagerTextInput";

    const item = n => `${listSelector} li:nth-child(${n})`;

    const waitForList = (page, texts) =>
      page.waitForFunction(
        (sel, expected) =>
          Array.from(document.querySelectorAll(sel), el => el.textContent).join(
            "|"
          ) === expected,
        {},
        `${listSelector} .sidebarCommentText`,
        texts.join("|")
      );

    const openDialog = async (page, n) => {
      await waitAndClick(page, item(n));
      await waitAndClick(page, `${popupSelector} button.commentPopupEdit`);
      await page.waitForSelector(inputSelector, { visible: true });
    };

    const edit = async (page, n, text) => {
      await openDialog(page, n);
      await clearInput(page, inputSelector);
      await page.type(inputSelector, text);
      await page.click("#commentManagerSaveButton");
      await page.waitForSelector("#commentManagerDialog", { hidden: true });
    };

    const remove = async (page, n) => {
      await waitAndClick(page, item(n));
      await waitAndClick(page, `${popupSelector} button.commentPopupDelete`);
    };

    const withComments = (annotations, callback) =>
      withPages(
        "empty.pdf",
        ".annotationEditorLayer",
        async (browserName, page) => {
          await openAnnotations(page, annotations);
          await callback(browserName, page);
        },
        { zoom: "page-fit", options: { enableComment: true } }
      );

    it("must stay open when the comment of a highlight is deleted", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        async (browserName, page) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");
          await editComment(page, getEditorSelector(0), "Hello world!");
          await switchToComment(page);
          await waitForList(page, ["Hello world!"]);
          await remove(page, 1);
          await page.waitForSelector(`${listSelector} .noComments`);
          await waitForBrowserTrip(page);
          expect(
            await page.evaluate(() => [
              window.PDFViewerApplication.pdfViewer.annotationEditorMode ===
                window.pdfjsLib.AnnotationEditorType.POPUP,
              document
                .getElementById("editorCommentParamsToolbar")
                .checkVisibility(),
            ])
          )
            .withContext(`In ${browserName}`)
            .toEqual([true, true]);
        },
        { zoom: "page-fit", options: { enableComment: true } }
      );
    });

    it("must follow several changes of the same comments", async () => {
      await withComments(
        [
          [
            { text: "A", y: 300, second: "02" },
            { text: "B", y: 200, second: "01" },
          ],
        ],
        async (browserName, page) => {
          await switchToComment(page);
          await waitForList(page, ["A", "B"]);
          await edit(page, 2, "B1");
          await waitForList(page, ["B1", "A"]);
          await edit(page, 1, "B2");
          await waitForList(page, ["B2", "A"]);
          await remove(page, 1);
          await waitForList(page, ["A"]);
        }
      );
    });

    it("must sort the comments with the same date by position", async () => {
      await withComments(
        [
          [
            { text: "bottom", y: 100 },
            { text: "top", y: 300 },
            { text: "middle", y: 200 },
          ],
        ],
        async (browserName, page) => {
          await switchToComment(page);
          await waitForList(page, ["top", "middle", "bottom"]);
          await remove(page, 2);
          await waitForList(page, ["top", "bottom"]);
          await edit(page, 2, "new");
          await waitForList(page, ["new", "top"]);
        }
      );
    });

    it("must put back a comment when its deletion is undone", async () => {
      await withComments(
        [
          [
            { type: "Highlight", text: "A", y: 300, second: "02" },
            { type: "Highlight", text: "B", y: 200, second: "01" },
          ],
        ],
        async (browserName, page) => {
          await switchToComment(page);
          await waitForList(page, ["A", "B"]);
          await remove(page, 1);
          await waitForList(page, ["B"]);
          await kbUndo(page);
          await waitForList(page, ["A", "B"]);
          await waitForTextToBe(page, "#editorCommentsSidebarCount", "2");
        }
      );
    });

    it("must let the browser handle the clipboard in the dialog", async () => {
      await withComments(
        [[{ text: "A", y: 300 }]],
        async (browserName, page) => {
          const isCopyPrevented = () =>
            page.evaluate(() => {
              const event = new ClipboardEvent("copy", {
                bubbles: true,
                cancelable: true,
              });
              document.activeElement.dispatchEvent(event);
              return event.defaultPrevented;
            });

          await switchToComment(page);
          await openDialog(page, 1);
          expect(await isCopyPrevented())
            .withContext(`In ${browserName}`)
            .toBeFalse();
          await page.click("#commentManagerCancelButton");
          await page.waitForSelector("#commentManagerDialog", { hidden: true });
          expect(await isCopyPrevented())
            .withContext(`In ${browserName}`)
            .toBeTrue();
        }
      );
    });

    it("must close the dialog with its document", async () => {
      await withComments(
        [[{ text: "A", y: 300 }]],
        async (browserName, page) => {
          await switchToComment(page);
          await openDialog(page, 1);
          await openAnnotations(page, [[{ text: "B", y: 300 }]]);
          await page.waitForSelector("#commentManagerDialog", { hidden: true });
        }
      );
    });

    it("must draw the popup above the next page", async () => {
      await withComments(
        [[{ text: "A", y: 5 }], [{ type: "Square", text: "B", y: 370 }]],
        async (browserName, page) => {
          await page.waitForSelector(
            `.page[data-page-number="2"] .squareAnnotation`
          );
          await switchToComment(page);
          await waitForList(page, ["A", "B"]);
          await waitAndClick(page, item(1));
          await page.waitForSelector(popupSelector, { visible: true });
          // Cover the next page.
          const isAbove = await page.evaluate(sel => {
            const section = document.querySelector(
              `.page[data-page-number="2"] .squareAnnotation`
            );
            section.style.cssText =
              "inset: 0; width: 100%; height: 100%; pointer-events: auto";
            const popup = document.querySelector(sel);
            const { x, width, bottom } = popup.getBoundingClientRect();
            const { top } = section.getBoundingClientRect();
            return (
              top < bottom - 5 &&
              popup.contains(
                document.elementFromPoint(x + width / 2, bottom - 5)
              )
            );
          }, popupSelector);
          expect(isAbove).withContext(`In ${browserName}`).toBeTrue();
        }
      );
    });

    it("must not throw when the sidebar is closed or the dragged popup hidden", async () => {
      await withComments(
        [[{ text: "A", y: 300 }]],
        async (browserName, page) => {
          await catchErrors(page);
          await page.focus("#editorCommentButton");
          for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "F6"]) {
            await page.keyboard.press(key);
          }

          await switchToComment(page);
          await waitAndClick(page, item(1));
          await page.waitForSelector(popupSelector, { visible: true });
          const { x, y } = await getRect(page, ".commentPopupTime");
          await page.mouse.move(x + 5, y + 5);
          await page.mouse.down();
          await page.waitForSelector(`${popupSelector}.dragging`);
          await page.focus(popupSelector);
          await page.keyboard.press("Escape");
          await page.waitForSelector(popupSelector, { hidden: true });
          await page.mouse.move(x + 20, y + 20, { steps: 3 });
          await page.mouse.up();

          expect(await page.evaluate(() => window.caughtErrors))
            .withContext(`In ${browserName}`)
            .toEqual([]);
        }
      );
    });

    it("must go to the close button with Shift+Tab", async () => {
      await withComments(
        [[{ text: "A", y: 300 }]],
        async (browserName, page) => {
          await switchToComment(page);
          await page.waitForSelector(item(1), { visible: true });
          await page.focus(item(1));
          await page.keyboard.down("Shift");
          await page.keyboard.press("Tab");
          await page.keyboard.up("Shift");
          expect(await page.evaluate(() => document.activeElement.id))
            .withContext(`In ${browserName}`)
            .toEqual("editorCommentsSidebarCloseButton");
        }
      );
    });
  });

  describe("Comment sidebar with non-editable annotations", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "annotation-underline.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that a comment on an underline is listed and can be selected", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToComment(page);

          const itemSelector = "#editorCommentsSidebarList li";
          await page.waitForSelector(itemSelector, { visible: true });
          const items = await page.$$eval(itemSelector, els =>
            els.map(el => el.textContent)
          );
          expect(items.length).withContext(`In ${browserName}`).toEqual(1);
          expect(items[0])
            .withContext(`In ${browserName}`)
            .toContain("Underline content");

          await waitAndClick(page, `${itemSelector}:first-child`);
          const popupSelector = "#commentPopup";
          await page.waitForSelector(popupSelector, { visible: true });
          await waitForTextToBe(
            page,
            `${popupSelector} .commentPopupText`,
            "Underline content"
          );
          await page.waitForSelector(`${itemSelector}.selected`, {
            visible: true,
          });
        })
      );
    });
  });

  describe("Comment which is open in the document (issue 22802)", () => {
    it("must check that the popup is shown once with its title", async () => {
      await withPages(
        "issue22802.pdf",
        ".annotationEditorLayer",
        async (browserName, page) => {
          const popupSelector = "#commentPopup:not(.hidden)";
          await page.waitForSelector(popupSelector, { visible: true });
          await waitForTextToBe(page, ".commentPopupTitle", "Disclaimer");
          await waitForTextToBe(page, ".commentPopupText", "Open comment");

          // Hide it and render the page again.
          await page.hover(".underlineAnnotation + .annotationCommentButton");
          await page.mouse.move(1, 1);
          await page.waitForSelector(popupSelector, { hidden: true });
          const handle = await createPromise(page, resolve => {
            window.PDFViewerApplication.eventBus.on(
              "annotationlayerrendered",
              resolve,
              { once: true }
            );
          });
          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.getPageView(0).reset();
            window.PDFViewerApplication.forceRendering();
          });
          await awaitPromise(handle);
          await page.waitForSelector(".annotationCommentButton");
          expect(await page.$(popupSelector))
            .withContext(`In ${browserName}`)
            .toBeNull();
        },
        { zoom: "page-fit", options: { enableComment: true } }
      );
    });

    it("must show the popup of each document when editing is disabled", async () => {
      await withPages(
        "issue22802.pdf",
        ".annotationLayer",
        async (browserName, page) => {
          await waitForTextToBe(page, ".commentPopupText", "Open comment");
          // The annotation has the same id in both documents.
          await openAnnotations(page, [
            [{ text: "first", y: 300, open: true }],
            [{ text: "second", y: 300, open: true }],
          ]);
          await waitForTextToBe(page, ".commentPopupText", "first");

          // Drop the pages, hence the visible popup too.
          await page.evaluate(() => {
            const { pdfViewer } = window.PDFViewerApplication;
            pdfViewer.getPageView(0).reset();
            pdfViewer.getPageView(1).reset();
            window.PDFViewerApplication.page = 2;
            window.PDFViewerApplication.forceRendering();
          });
          await waitForTextToBe(page, ".commentPopupText", "second");
        },
        {
          zoom: "page-fit",
          options: { enableComment: true, annotationEditorMode: -1 },
        }
      );
    });

    it("must not show the popup while drawing", async () => {
      await withPages(
        "issue22802.pdf",
        ".annotationEditorLayer.inkEditing",
        async (browserName, page) => {
          await page.waitForSelector(".underlineAnnotation");
          expect(await page.$("#commentPopup:not(.hidden)"))
            .withContext(`In ${browserName}`)
            .toBeNull();
        },
        {
          zoom: "page-fit",
          options: { enableComment: true, annotationEditorMode: 15 },
        }
      );
    });
  });

  describe("Comments and pages", () => {
    const itemSelector = "#editorCommentsSidebarList li";

    // A highlight without any popup on the first page, a drawing with a comment
    // on the second one and a highlight with a comment on the last one.
    const openPdf = page =>
      page.evaluate(async () => {
        const quad = "/Rect [100 700 200 720] /C [1 1 0] /F 4";
        const quadPoints = "/QuadPoints [100 720 200 720 100 700 200 700]";
        const objects = [
          "<< /Type /Catalog /Pages 2 0 R >>",
          "<< /Type /Pages /Count 6 /MediaBox [0 0 600 800] " +
            "/Kids [3 0 R 4 0 R 5 0 R 6 0 R 7 0 R 8 0 R] >>",
          "<< /Type /Page /Parent 2 0 R /Annots [9 0 R] >>",
          "<< /Type /Page /Parent 2 0 R /Annots [10 0 R 11 0 R] >>",
          "<< /Type /Page /Parent 2 0 R >>",
          "<< /Type /Page /Parent 2 0 R >>",
          "<< /Type /Page /Parent 2 0 R >>",
          "<< /Type /Page /Parent 2 0 R /Annots [12 0 R 13 0 R] >>",
          `<< /Type /Annot /Subtype /Highlight ${quad} ${quadPoints} ` +
            "/Contents (No popup) >>",
          `<< /Type /Annot /Subtype /Ink ${quad} /Popup 11 0 R ` +
            "/InkList [[110 705 190 715]] /Contents (Drawing) >>",
          "<< /Type /Annot /Subtype /Popup /Parent 10 0 R " +
            "/Rect [200 700 300 800] >>",
          `<< /Type /Annot /Subtype /Highlight ${quad} ${quadPoints} ` +
            "/Contents (Last page) /Popup 13 0 R >>",
          "<< /Type /Annot /Subtype /Popup /Parent 12 0 R " +
            "/Rect [200 700 300 800] >>",
        ];
        const pdf =
          "%PDF-1.7\n" +
          objects.map((obj, i) => `${i + 1} 0 obj\n${obj}\nendobj\n`).join("") +
          `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n%%EOF\n`;
        const app = window.PDFViewerApplication;
        const { promise, resolve } = Promise.withResolvers();
        app.eventBus.on("annotationeditorlayerrendered", resolve, {
          once: true,
        });
        await app.open({ data: new TextEncoder().encode(pdf) });
        await promise;
      });

    const withComments = callback =>
      withPages(
        "empty.pdf",
        ".annotationEditorLayer",
        async (browserName, page) => {
          await openPdf(page);
          await callback(browserName, page);
        },
        { zoom: "page-fit", options: { enableComment: true } }
      );

    const getItems = async page => {
      await page.waitForSelector(itemSelector, { visible: true });
      return page.$$eval(`${itemSelector} .sidebarCommentText`, els =>
        els.map(el => el.textContent).sort()
      );
    };

    it("must list the comments of the annotations without a popup", async () => {
      await withComments(async (browserName, page) => {
        await switchToComment(page);
        expect(await getItems(page))
          .withContext(`In ${browserName}`)
          .toEqual(["Drawing", "Last page", "No popup"]);
      });
    });

    it("must open the right page after a page has been deleted", async () => {
      await withComments(async (browserName, page) => {
        await page.evaluate(() => {
          const { eventBus, pdfDocument } = window.PDFViewerApplication;
          const { pagesMapper } = pdfDocument;
          pagesMapper.deletePages([1]);
          eventBus.dispatch("pagesedited", {
            source: null,
            pagesMapper,
            pageNumbers: [1],
            type: "delete",
          });
        });
        await switchToComment(page);
        expect(await getItems(page))
          .withContext(`In ${browserName}`)
          .toEqual(["Drawing", "Last page"]);
        await waitAndClick(page, `${itemSelector}:last-child`);
        await page.waitForSelector("#commentPopup", { visible: true });
        await waitForTextToBe(
          page,
          "#commentPopup .commentPopupText",
          "Last page"
        );
        expect(await page.evaluate(() => window.PDFViewerApplication.page))
          .withContext(`In ${browserName}`)
          .toEqual(5);
      });
    });

    it("must keep the comment of a drawing moved to another page", async () => {
      await withComments(async (browserName, page) => {
        await page.evaluate(() => {
          window.PDFViewerApplication.page = 2;
        });
        await switchToEditor("Ink", page);
        await page.waitForSelector(".inkEditor");
        await page.evaluate(() => {
          window.PDFViewerApplication.page = 3;
        });
        await page.waitForSelector(
          `.page[data-page-number="3"] .annotationEditorLayer`
        );
        const popups = await page.evaluate(() => {
          const { pdfDocument, pdfViewer } = window.PDFViewerApplication;
          const uiManager =
            pdfViewer._layerProperties.annotationEditorUIManager;
          const [editor] = uiManager.getEditors(1);
          editor._setParentAndPosition(uiManager.getLayer(2), {
            ...editor.dragState,
            pageIndex: 2,
          });
          return Array.from(
            pdfDocument.annotationStorage.serializable.map.values()
          )
            .filter(({ pageIndex }) => pageIndex === 2)
            .map(({ popup }) => popup?.contents);
        });
        expect(popups).withContext(`In ${browserName}`).toEqual(["Drawing"]);
      });
    });

    it("must be possible to use the other tools after an error", async () => {
      await withComments(async (browserName, page) => {
        const modes = await page.evaluate(async () => {
          const { pdfDocument, pdfViewer } = window.PDFViewerApplication;
          const uiManager =
            pdfViewer._layerProperties.annotationEditorUIManager;
          pdfDocument.getAnnotationsByType = async () => {
            throw new Error("Failed");
          };
          const results = [];
          await uiManager.updateMode(16).catch(() => results.push("failed"));
          await Promise.race([
            uiManager.updateMode(15).then(() => results.push("done")),
            new Promise(resolve => {
              setTimeout(resolve, 1000);
            }),
          ]);
          return [...results, uiManager.getMode()];
        });
        expect(modes)
          .withContext(`In ${browserName}`)
          .toEqual(["failed", "done", 15]);
      });
    });
  });

  describe("Edit a comment of a non-editable annotation (issue 22208)", () => {
    const itemSelector = "#editorCommentsSidebarList li:first-child";
    const popupSelector = "#commentPopup";

    const closeSidebar = async page => {
      const modeChangedHandle = await waitForAnnotationModeChanged(page);
      await page.click("#editorCommentsSidebarCloseButton");
      await awaitPromise(modeChangedHandle);
    };

    // Save the document and get the comment in the new file.
    const getSavedComment = page =>
      page.evaluate(async () => {
        const data =
          await window.PDFViewerApplication.pdfDocument.saveDocument();
        const loadingTask = window.pdfjsLib.getDocument({ data });
        const pdf = await loadingTask.promise;
        const annotations = await (await pdf.getPage(1)).getAnnotations();
        await loadingTask.destroy();
        return annotations.map(({ subtype, contentsObj }) => [
          subtype,
          contentsObj.str,
        ]);
      });

    it("must check that the changes are saved and in the sidebar", async () => {
      await withPages(
        "annotation-squiggly.pdf",
        ".annotationEditorLayer",
        async (browserName, page) => {
          await switchToComment(page);
          await waitAndClick(page, itemSelector);
          await waitAndClick(page, `${popupSelector} button.commentPopupEdit`);
          const inputSelector = "#commentManagerTextInput";
          await page.waitForSelector(inputSelector, { visible: true });
          await clearInput(page, inputSelector);
          await page.type(inputSelector, "Edited comment");
          await page.click("#commentManagerSaveButton");
          const edited = "Edited comment";
          await waitForTextToBe(
            page,
            `${itemSelector} .sidebarCommentText`,
            edited
          );
          expect(await getSavedComment(page))
            .withContext(`In ${browserName}`)
            .toEqual([
              ["Squiggly", edited],
              ["Popup", edited],
            ]);

          // Close and open the sidebar.
          await closeSidebar(page);
          await switchToComment(page);
          await waitForTextToBe(
            page,
            `${itemSelector} .sidebarCommentText`,
            edited
          );

          await waitAndClick(page, itemSelector);
          await waitAndClick(
            page,
            `${popupSelector} button.commentPopupDelete`
          );
          await page.waitForSelector("#editorCommentsSidebarList .noComments");
          expect(await getSavedComment(page))
            .withContext(`In ${browserName}`)
            .toEqual([["Squiggly", ""]]);

          // The page must be rendered again without the comment button.
          await closeSidebar(page);
          const handle = await createPromise(page, resolve => {
            window.PDFViewerApplication.eventBus.on(
              "annotationlayerrendered",
              resolve,
              { once: true }
            );
          });
          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.getPageView(0).reset();
            window.PDFViewerApplication.forceRendering();
          });
          await awaitPromise(handle);
          await page.waitForSelector(".squigglyAnnotation");
          expect(await page.$(".annotationCommentButton"))
            .withContext(`In ${browserName}`)
            .toBeNull();
        },
        { zoom: "page-fit", options: { enableComment: true } }
      );
    });
  });

  describe("Comment popup", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the popup is deleted when the editor is", async () => {
      await Promise.all(
        pages.map(async ([, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await editComment(page, editorSelector, "Hello world!");

          await waitAndClick(
            page,
            `${editorSelector} button.annotationCommentButton`
          );

          const popupSelector = "#commentPopup";
          await page.waitForSelector(popupSelector, { visible: true });
          await waitAndClick(page, `${editorSelector} button.deleteButton`);

          // Check that the popup is removed from the DOM.
          await page.waitForFunction(
            sel => !document.querySelector(sel),
            {},
            popupSelector
          );
        })
      );
    });

    it("must check that the focus is moved on the editor once the popup is deleted", async () => {
      await Promise.all(
        pages.map(async ([, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await editComment(page, editorSelector, "Hello world!");

          await waitAndClick(
            page,
            `${editorSelector} button.annotationCommentButton`
          );

          const popupSelector = "#commentPopup";
          await page.waitForSelector(popupSelector, { visible: true });
          const handle = await page.evaluateHandle(
            sel => [
              new Promise(resolve => {
                document
                  .querySelector(sel)
                  .addEventListener("focusin", resolve, {
                    once: true,
                  });
              }),
            ],
            editorSelector
          );
          await waitAndClick(
            page,
            `${popupSelector} button.commentPopupDelete`
          );
          await awaitPromise(handle);
        })
      );
    });
  });

  describe("Comment popup position after a rotation", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must display the popup next to its button when the pages are rotated", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await editComment(page, editorSelector, "Hello world!");

          const buttonSelector = `${editorSelector} button.annotationCommentButton`;
          const popupSelector = "#commentPopup";

          for (const rotation of [90, 180, 270, 0]) {
            await page.evaluate(() => {
              window.PDFViewerApplication.rotatePages(90);
            });
            await page.waitForSelector(
              `.annotationEditorLayer[data-main-rotation='${rotation}']`
            );
            await waitForBrowserTrip(page);

            await waitAndClick(page, buttonSelector);
            await page.waitForSelector(popupSelector, { visible: true });

            const button = await getRect(page, buttonSelector);
            const popup = await getRect(page, popupSelector);
            // The rectangles of the button and of the popup must touch each
            // other whatever the rotation is.
            const gapX = Math.max(
              popup.x - (button.x + button.width),
              button.x - (popup.x + popup.width),
              0
            );
            const gapY = Math.max(
              popup.y - (button.y + button.height),
              button.y - (popup.y + popup.height),
              0
            );
            expect(gapX)
              .withContext(`In ${browserName}, with a rotation of ${rotation}`)
              .toBeLessThan(5);
            expect(gapY)
              .withContext(`In ${browserName}, with a rotation of ${rotation}`)
              .toBeLessThan(5);

            // Hide the popup.
            await waitAndClick(page, buttonSelector);
            await page.waitForSelector(popupSelector, { hidden: true });
          }
        })
      );
    });

    it("must keep the popup where it has been dragged when the pages are rotated", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await editComment(page, editorSelector, "Hello world!");

          const buttonSelector = `${editorSelector} button.annotationCommentButton`;
          const popupSelector = "#commentPopup";
          // The keyboard is used because the popup, which may be dropped on
          // the button, would be hidden when the pointer leaves the button.
          const showPopup = async () => {
            await page.focus(buttonSelector);
            await page.keyboard.press("Enter");
            await page.waitForSelector(popupSelector, { visible: true });
          };
          // The top-left corner of the popup in the unrotated frame of the
          // layer, as fractions of its width and of its height. It's the point
          // which is kept in the layer: the size of the popup doesn't change
          // with the zoom.
          const getCornerInLayer = async rotation => {
            const layer = await getRect(page, ".annotationEditorLayer");
            const popup = await getRect(page, popupSelector);
            // The corner is on the right and/or the bottom once rotated.
            const left =
              popup.x + (rotation === 90 || rotation === 180 ? popup.width : 0);
            const top =
              popup.y +
              (rotation === 180 || rotation === 270 ? popup.height : 0);
            const x = (left - layer.x) / layer.width;
            const y = (top - layer.y) / layer.height;
            switch (rotation) {
              case 90:
                return [y, 1 - x];
              case 180:
                return [1 - x, 1 - y];
              case 270:
                return [1 - y, x];
              default:
                return [x, y];
            }
          };

          for (const rotation of [0, 90, 180, 270]) {
            const context = `In ${browserName}, dragged with a rotation of ${rotation}`;
            await showPopup();

            // The popup is dragged towards the center of the window in order
            // to stay in it.
            const before = await getRect(page, popupSelector);
            const windowSize = await page.evaluate(() => ({
              width: window.innerWidth,
              height: window.innerHeight,
            }));
            const deltaX =
              before.x + before.width / 2 < windowSize.width / 2 ? 30 : -30;
            const deltaY =
              before.y + before.height / 2 < windowSize.height / 2 ? 40 : -40;
            const grip = await getRect(
              page,
              `${popupSelector} .commentPopupTime`
            );
            const startX = grip.x + grip.width / 2;
            const startY = grip.y + grip.height / 2;
            await page.mouse.move(startX, startY);
            await page.mouse.down();
            await page.mouse.move(startX + deltaX, startY + deltaY, {
              steps: 5,
            });
            await page.mouse.up();

            // Whatever the rotation is, the popup must follow the pointer.
            const dragged = await getRect(page, popupSelector);
            expect(Math.abs(dragged.x - before.x - deltaX))
              .withContext(context)
              .toBeLessThan(2);
            expect(Math.abs(dragged.y - before.y - deltaY))
              .withContext(context)
              .toBeLessThan(2);

            const [cornerX, cornerY] = await getCornerInLayer(rotation);
            const nextRotation = (rotation + 90) % 360;
            await page.evaluate(() => {
              window.PDFViewerApplication.rotatePages(90);
            });
            await page.waitForSelector(
              `.annotationEditorLayer[data-main-rotation='${nextRotation}']`
            );
            await waitForBrowserTrip(page);

            // The popup belongs to the page: it must stay at the same place on
            // it once the page is rotated.
            const isHidden = await page.$eval(popupSelector, el =>
              el.classList.contains("hidden")
            );
            if (isHidden) {
              await showPopup();
            }
            const [newCornerX, newCornerY] =
              await getCornerInLayer(nextRotation);
            expect(Math.abs(newCornerX - cornerX))
              .withContext(`${context}, to ${nextRotation}`)
              .toBeLessThan(0.01);
            expect(Math.abs(newCornerY - cornerY))
              .withContext(`${context}, to ${nextRotation}`)
              .toBeLessThan(0.01);

            await page.focus(popupSelector);
            await page.keyboard.press("Escape");
            await page.waitForSelector(popupSelector, { hidden: true });
          }
        })
      );
    });
  });

  describe("Annotations order in reading mode", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "comments.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the annotations are in the right order", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(
            page,
            1,
            "method provides cheap inter-procedural type specialization, and an"
          );
          await editComment(page, getEditorSelector(9), "Hello world!");

          await highlightSpan(page, 1, "Andreas Gal");
          await editComment(page, getEditorSelector(10), "Hello world!");

          await switchToHighlight(page, /* disable = */ true);
          await page.waitForSelector(
            ".annotationLayer section:nth-child(4).editorAnnotation"
          );

          const sectionIds = await page.evaluate(() =>
            [
              ...document.querySelectorAll(
                ".page[data-page-number='1'] .annotationLayer > section:not(.popupAnnotation)"
              ),
            ].map(el => el.id.split("_").pop())
          );
          expect(sectionIds).withContext(`In ${browserName}`).toEqual([
            "612R",
            "693R",
            "10", // shortcut for pdfjs_internal_id_pdfjs_internal_editor_10
            "687R",
            "690R",
            "713R",
            "9", // shortcut for pdfjs_internal_id_pdfjs_internal_editor_9
            "673R",
            "613R",
            "680R",
            "661R",
          ]);
        })
      );
    });
  });

  describe("Focus annotation after comment has been deleted (bug 1994738)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the annotation is focused", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await editComment(page, editorSelector, "Hello world!");

          await switchToHighlight(page, /* disable = */ true);
          await waitAndClick(page, ".annotationLayer .annotationCommentButton");

          const handle = await createPromise(page, resolve => {
            document
              .querySelector(".annotationLayer section.editorAnnotation")
              .addEventListener("focus", resolve, { once: true });
          });
          await waitAndClick(page, "button.commentPopupDelete");
          await awaitPromise(handle);
        })
      );
    });
  });

  describe("FreeText annotation doesn't have a popup (bug 1995028)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "empty.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that comment button isn't in the annotation toolbar", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToFreeText(page);

          const rect = await getRect(page, ".annotationEditorLayer");
          const editorSelector = getEditorSelector(0);
          const data = "Hello PDF.js World !!";
          await page.mouse.click(rect.x + 100, rect.y + 100);
          await page.waitForSelector(editorSelector, { visible: true });
          await page.type(`${editorSelector} .internal`, data);
          await page.keyboard.press("Escape");

          await page.waitForSelector(`${editorSelector} .editToolbar`, {
            visible: true,
          });

          // We want to be sure that the comment button isn't rendered.
          // eslint-disable-next-line no-restricted-syntax
          await waitForTimeout(100);

          const hasCommentButton = await page.evaluate(
            selector =>
              !!document.querySelector(
                `${selector} .editToolbar button.comment`
              ),
            editorSelector
          );
          expect(hasCommentButton).withContext(`In ${browserName}`).toBeFalse();
        })
      );
    });
  });

  describe("Save a comment in using CTRL+Enter", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "comments.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the comment is saved", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const commentButtonSelector = `[data-annotation-id="612R"] + button.annotationCommentButton`;
          await waitAndClick(page, commentButtonSelector);
          const commentPopupSelector = "#commentPopup";
          const editButtonSelector = `${commentPopupSelector} button.commentPopupEdit`;
          await waitAndClick(page, editButtonSelector);

          const textInputSelector = "#commentManagerTextInput";
          await page.waitForSelector(textInputSelector, {
            visible: true,
          });
          await clearInput(page, textInputSelector, true);
          const comment = "Comment saved using CTRL+Enter";
          await page.type(textInputSelector, comment);
          await page.focus(textInputSelector);

          await page.keyboard.down("Control");
          await page.keyboard.press("Enter");
          await page.keyboard.up("Control");

          await page.waitForSelector("#commentManagerDialog", {
            hidden: true,
          });

          await page.hover(commentButtonSelector);
          await page.waitForSelector(commentPopupSelector, {
            visible: true,
          });
          await waitForTextToBe(
            page,
            `${commentPopupSelector} .commentPopupText`,
            comment
          );
        })
      );
    });
  });

  describe("Undo deletion popup for comments (bug 1999154)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that deleting a comment can be undone using the undo button", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          const comment = "Test comment for undo";
          await editComment(page, editorSelector, comment);

          // Stay in highlight mode - don't disable it
          await waitAndClick(
            page,
            `${editorSelector} .annotationCommentButton`
          );

          await page.waitForSelector("#commentPopup", { visible: true });

          // Wait for Fluent to translate the popup.
          await waitForBrowserTrip(page);
          // Capture the date before deletion
          const dateBefore = await page.evaluate(
            () =>
              document.querySelector("#commentPopup .commentPopupTime")
                ?.textContent
          );

          await waitAndClick(page, "button.commentPopupDelete");

          await page.waitForSelector("#editorUndoBar", { visible: true });
          await page.waitForSelector("#editorUndoBarUndoButton", {
            visible: true,
          });
          await page.click("#editorUndoBarUndoButton");

          // Check that the comment is restored by hovering to show the popup
          await page.hover(`${editorSelector} .annotationCommentButton`);
          await page.waitForSelector("#commentPopup", { visible: true });
          await waitForTextToBe(
            page,
            "#commentPopup .commentPopupText",
            comment
          );

          // Wait for Fluent to translate the popup.
          await waitForBrowserTrip(page);
          // Check that the date is preserved
          const dateAfter = await page.evaluate(
            () =>
              document.querySelector("#commentPopup .commentPopupTime")
                ?.textContent
          );
          expect(dateAfter)
            .withContext(`In ${browserName}`)
            .toEqual(dateBefore);
        })
      );
    });

    it("must check that the undo deletion popup displays 'Comment removed' message", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await editComment(page, editorSelector, "Test comment");

          // Stay in highlight mode - don't disable it
          await waitAndClick(
            page,
            `${editorSelector} .annotationCommentButton`
          );

          await page.waitForSelector("#commentPopup", { visible: true });
          await waitAndClick(page, "button.commentPopupDelete");
          await waitForTextToBe(
            page,
            "#editorUndoBarMessage",
            "Comment removed"
          );
        })
      );
    });

    it("must check that the undo bar closes when clicking the close button", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          await editComment(page, editorSelector, "Test comment");

          // Stay in highlight mode - don't disable it
          await waitAndClick(
            page,
            `${editorSelector} .annotationCommentButton`
          );

          await page.waitForSelector("#commentPopup", { visible: true });
          await waitAndClick(page, "button.commentPopupDelete");

          await page.waitForSelector("#editorUndoBar", { visible: true });
          await waitAndClick(page, "#editorUndoBarCloseButton");
          await page.waitForSelector("#editorUndoBar", { hidden: true });
        })
      );
    });

    it("must check that deleting a comment can be undone using Ctrl+Z", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          const comment = "Test comment for Ctrl+Z undo";
          await editComment(page, editorSelector, comment);

          // Stay in highlight mode - don't disable it
          await waitAndClick(
            page,
            `${editorSelector} .annotationCommentButton`
          );

          await page.waitForSelector("#commentPopup", { visible: true });
          await waitAndClick(page, "button.commentPopupDelete");

          await page.waitForSelector("#editorUndoBar", { visible: true });

          // Use Ctrl+Z to undo
          await kbUndo(page);

          // The undo bar should be hidden after undo
          await page.waitForSelector("#editorUndoBar", { hidden: true });

          // Check that the comment is restored by hovering to show the popup
          await page.hover(`${editorSelector} .annotationCommentButton`);
          await page.waitForSelector("#commentPopup", { visible: true });
          await waitForTextToBe(
            page,
            "#commentPopup .commentPopupText",
            comment
          );
        })
      );
    });

    it("must check that the comment popup is hidden after redo", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");
          const editorSelector = getEditorSelector(0);
          const comment = "Test comment for redo";
          await editComment(page, editorSelector, comment);

          // Show the popup by clicking the comment button
          await waitAndClick(
            page,
            `${editorSelector} .annotationCommentButton`
          );
          await page.waitForSelector("#commentPopup", { visible: true });

          // Delete the comment
          await waitAndClick(page, "button.commentPopupDelete");
          await page.waitForSelector("#editorUndoBar", { visible: true });

          // Undo the deletion
          await kbUndo(page);
          await page.waitForSelector("#editorUndoBar", { hidden: true });

          // Show the popup again by clicking the comment button
          await waitAndClick(
            page,
            `${editorSelector} .annotationCommentButton`
          );
          await page.waitForSelector("#commentPopup", { visible: true });

          // Redo the deletion - popup should be hidden
          await kbRedo(page);
          await page.waitForSelector("#commentPopup", { hidden: true });
        })
      );
    });
  });

  describe("Must close comment popups (bug 1989406)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        "page-fit",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must close a comment popup on escape", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");
          await editComment(page, getEditorSelector(0), "hi");
          const rect = await getSpanRectFromText(page, 1, "Introduction");

          // Unfocus.
          await page.mouse.click(rect.x, rect.y);

          await waitAndClick(page, ".annotationCommentButton");

          await page.waitForSelector("#commentPopup", { visible: true });

          await page.keyboard.press("Escape");

          await page.waitForSelector("#commentPopup", { hidden: true });
        })
      );
    });

    it("must close a comment popup on click outside", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);
          await highlightSpan(page, 1, "Abstract");
          await editComment(page, getEditorSelector(0), "hi");
          const rect = await getSpanRectFromText(page, 1, "Introduction");

          // Unfocus.
          await page.mouse.click(rect.x, rect.y);

          await waitAndClick(page, ".annotationCommentButton");

          await page.waitForSelector("#commentPopup", { visible: true });

          // Click outside the popup.
          await page.mouse.click(rect.x, rect.y);

          await page.waitForSelector("#commentPopup", { hidden: true });
        })
      );
    });

    it("must close a comment popup on click on other highlight", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Abstract");
          await editComment(page, getEditorSelector(0), "hello");

          await highlightSpan(page, 1, "Introduction");
          await editComment(page, getEditorSelector(1), "world");

          // Open "Abstract" comment popup.
          await waitAndClick(page, ".annotationCommentButton");

          await page.waitForSelector("#commentPopup", { visible: true });

          // Click on "Introduction" highlight.
          await waitAndClick(page, getEditorSelector(1));

          await page.waitForSelector("#commentPopup", { hidden: true });
        })
      );
    });
  });

  describe("Comment button color of a new highlight in the annotation layer", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".annotationEditorLayer",
        "page-width",
        null,
        { enableComment: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must keep the highlight color when leaving the editing mode", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await switchToHighlight(page);

          await highlightSpan(page, 1, "Languages");
          const editorSelector = getEditorSelector(0);
          await editComment(page, editorSelector, "Hello world!");

          const toolbarSelector = `${editorSelector} .editToolbar`;
          await waitAndClick(page, `${toolbarSelector} button.colorPicker`);
          await waitAndClick(page, `${toolbarSelector} button[title = "Red"]`);

          const editorButtonColor = await page.$eval(
            `${editorSelector} button.annotationCommentButton`,
            el => el.style.backgroundColor
          );
          expect(editorButtonColor)
            .withContext(`In ${browserName}`)
            .not.toBe("");

          // Leave the editing mode: the comment button is now rendered by the
          // annotation layer.
          await switchToHighlight(page, /* disable = */ true);

          const buttonSelector =
            ".annotationLayer button.annotationCommentButton";
          await page.waitForSelector(buttonSelector, { visible: true });
          const color = await page.$eval(
            buttonSelector,
            el => el.style.backgroundColor
          );
          expect(color)
            .withContext(`In ${browserName}`)
            .toBe(editorButtonColor);
        })
      );
    });
  });

  describe("Author of an existing comment (issue 22211)", () => {
    it("must be shown in the popup while editing", async () => {
      await withPages(
        "annotation-highlight.pdf",
        ".annotationEditorLayer",
        async (browserName, page) => {
          await switchToHighlight(page);
          const author = await page.evaluate(() => {
            const { annotationEditorUIManager: uiManager } =
              window.PDFViewerApplication.pdfViewer._layerProperties;
            const [editor] = uiManager.getEditors(0);
            return editor.getData().titleObj?.str;
          });
          expect(author)
            .withContext(`In ${browserName}`)
            .toEqual("Tim van der Meij");
        },
        { options: { enableComment: true } }
      );
    });
  });
});
