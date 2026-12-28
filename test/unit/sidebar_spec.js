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

import { assemblePdf } from "./test_utils.js";
import { EventBus } from "../../web/event_utils.js";
import { getDocument } from "../../src/display/api.js";
import { Menu } from "../../web/menu.js";
import { PDFAttachmentViewer } from "../../web/pdf_attachment_viewer.js";
import { PDFLayerViewer } from "../../web/pdf_layer_viewer.js";
import { PDFLinkService } from "../../web/pdf_link_service.js";
import { PDFOutlineViewer } from "../../web/pdf_outline_viewer.js";
import { PDFThumbnailViewer } from "../../web/pdf_thumbnail_viewer.js";
import { Sidebar } from "../../web/sidebar.js";
import { SidebarView } from "../../web/ui_utils.js";

describe("Sidebar", function () {
  const l10n = {
    pause() {},
    resume() {},
    translateOnce() {},
    get: async (id, args) => `${id} ${args?.count ?? ""}`.trim(),
  };
  let root, eventBus, linkService;

  beforeEach(function () {
    root = document.createElement("div");
    document.body.append(root);
    eventBus = new EventBus();
    linkService = new PDFLinkService({ eventBus });
    linkService.goToPage = () => {};
  });

  afterEach(function () {
    root.remove();
  });

  function add(tagName, parent = root) {
    const element = document.createElement(tagName);
    parent.append(element);
    return element;
  }

  function press(target, key, options = {}) {
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...options,
    });
    target.dispatchEvent(event);
    return event;
  }

  const tick = (delay = 0) =>
    new Promise(resolve => {
      setTimeout(resolve, delay);
    });

  describe("Trees", function () {
    const outlineItem = (title, dest, items = []) => ({ title, dest, items });

    function createOutlineViewer() {
      return new PDFOutlineViewer({
        container: root,
        eventBus,
        linkService,
        l10n,
      });
    }

    function showOutline(pdfDocument, outline) {
      const viewer = createOutlineViewer();
      eventBus.dispatch("sidebarviewchanged", { view: SidebarView.OUTLINE });
      eventBus.dispatch("pagesloaded", { pagesCount: 3 });
      viewer.render({ outline, pdfDocument });
    }

    it("toggles an item once after several documents", function () {
      const viewer = createOutlineViewer();
      const outline = [outlineItem("A", [0], [outlineItem("B", [1])])];
      viewer.render({ outline });
      viewer.render({ outline });

      const toggler = root.querySelector(".treeItemToggler");
      toggler.click();
      expect(toggler.classList.contains("treeItemsHidden")).toBeTrue();
    });

    it("highlights the current item of an outline which loads last, despite a broken destination", async function () {
      const pdfDocument = {
        loadingParams: {},
        getDestination: async () => {
          throw new Error("Broken name tree");
        },
      };
      showOutline(pdfDocument, [
        outlineItem("Broken", "broken"),
        outlineItem("First", [0]),
      ]);
      await tick();

      expect(root.querySelector(".selected")?.textContent).toEqual("First");
    });

    function renderLayers() {
      const createConfig = () => {
        const groups = new Map(
          ["1R", "2R"].map(id => [id, { name: id, visible: true }])
        );
        return {
          groups,
          getOrder: () => ["1R", { name: null, order: ["2R"] }],
          getGroup: id => groups.get(id),
          setVisibility(id, visible) {
            groups.get(id).visible = visible;
          },
        };
      };
      const viewer = new PDFLayerViewer({ container: root, eventBus, l10n });
      viewer.render({ optionalContentConfig: createConfig() });
      return createConfig;
    }

    it("changes the layers of the last configuration", async function () {
      const createConfig = renderLayers();
      const config = createConfig();
      eventBus.dispatch("optionalcontentconfigchanged", {
        promise: Promise.resolve(config),
      });
      await tick();

      let promise;
      eventBus.on("optionalcontentconfig", evt => {
        promise = evt.promise;
      });
      root.querySelector("input").click();
      expect(await promise).toBe(config);
      expect(config.getGroup("1R").visible).toBeFalse();
    });

    it("opens a group of layers with the keyboard", function () {
      renderLayers();
      const [first, second] = root.querySelectorAll("input");
      const group = root.querySelector(".treeItemToggler + a");
      const stylesheet = add("style");
      stylesheet.textContent =
        ".treeItemsHidden ~ .treeItems { display: none; }";

      first.focus();
      press(first, "ArrowDown");
      expect(document.activeElement).toBe(group);
      press(group, "ArrowRight");
      press(group, "ArrowRight");
      expect(document.activeElement).toBe(second);
      press(second, "ArrowLeft");
      expect(document.activeElement).toBe(group);
    });

    it("lists the attachments with the same name, with links", async function () {
      const viewer = new PDFAttachmentViewer({
        container: root,
        eventBus,
        linkService,
        l10n,
      });
      viewer.render({
        attachments: new Map([["a.txt", { filename: "a.txt" }]]),
      });
      for (const [filename, id] of [
        ["notes.txt", "1R"],
        ["notes.txt", "2R"],
        ["notes.txt", "1R"],
        ["a.txt", "3R"],
      ]) {
        eventBus.dispatch("fileattachmentannotation", {
          filename,
          attachmentIds: [id],
        });
      }
      await tick();

      const links = [...root.querySelectorAll("a")];
      expect(links.map(link => link.textContent)).toEqual([
        "a.txt",
        "notes.txt",
        "notes.txt",
      ]);
      expect(links.every(link => link.hasAttribute("href"))).toBeTrue();
    });
  });

  describe("Menu", function () {
    let button, items, menu;

    beforeEach(function () {
      button = add("button");
      const container = add("menu");
      items = ["One", "Two", "Three", "Four"].map(text => {
        const item = add("button", container);
        item.textContent = text;
        return item;
      });
      menu = new Menu(container, button, items);
    });

    it("moves from the focused item", function () {
      press(button, "Enter");
      items[2].focus();
      press(items[2], "ArrowDown");
      expect(document.activeElement).toBe(items[3]);
      press(items[3], "ArrowDown");
      expect(document.activeElement).toBe(items[0]);
      press(items[0], "ArrowUp");
      expect(document.activeElement).toBe(items[3]);
    });

    it("leaves the shortcuts and the unused Escape alone", function () {
      expect(press(button, "Escape").defaultPrevented).toBeFalse();
      press(button, "Enter");
      expect(
        press(items[0], "t", { ctrlKey: true }).defaultPrevented
      ).toBeFalse();
      expect(document.activeElement).toBe(items[0]);
      expect(press(items[0], "t").defaultPrevented).toBeTrue();
      expect(document.activeElement).toBe(items[1]);
      expect(press(button, "Escape").defaultPrevented).toBeTrue();
    });

    it("doesn't open after it was destroyed", function () {
      menu.destroy();
      const onError = jasmine.createSpy("onError").and.returnValue(true);
      const { onerror } = window;
      window.onerror = onError;
      button.click();
      window.onerror = onerror;
      expect(onError).not.toHaveBeenCalled();
    });
  });

  describe("Resizer", function () {
    let resizer, sidebar, component;

    beforeEach(function () {
      const element = add("div");
      element.style.cssText =
        "--sidebar-width:200px;width:200px;max-width:50vw";
      resizer = add("div", element);
      sidebar = element;
      component = new Sidebar(
        { sidebar, resizer, toggleButton: add("button") },
        /* ltr = */ true,
        /* isResizerOnTheLeft = */ false
      );
    });

    afterEach(function () {
      component.destroy();
    });

    const frames = () =>
      new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });

    it("has values in pixels, also when the sidebar is hidden", async function () {
      sidebar.hidden = false;
      await frames();
      sidebar.hidden = true;
      await frames();

      expect(component.width).toEqual(200);
      expect(Number(resizer.ariaValueNow)).toEqual(200);
      expect(Number(resizer.ariaValueMax)).toBeCloseTo(
        document.documentElement.clientWidth / 2,
        -2
      );
    });

    it("stops when the browser takes over the gesture", function () {
      sidebar.hidden = false;
      resizer.dispatchEvent(new PointerEvent("pointerdown", { clientX: 1 }));
      expect(sidebar.classList.contains("resizing")).toBeTrue();
      window.dispatchEvent(new PointerEvent("pointercancel"));
      expect(sidebar.classList.contains("resizing")).toBeFalse();
    });
  });

  describe("Thumbnails", function () {
    const LABEL = "pdfjs-views-manager-pages-status-action-label";
    const NO_LABEL = "pdfjs-views-manager-pages-status-none-action-label";
    let elements, loadingTasks, viewer;

    beforeEach(function () {
      loadingTasks = [];
    });

    afterEach(async function () {
      viewer?.setDocument(null);
      viewer = null;
      await Promise.all(loadingTasks.map(task => task.destroy()));
    });

    function createViewer() {
      const container = add("div", add("div"));
      elements = { container };
      for (const name of [
        "button",
        "copy",
        "cut",
        "delete",
        "exportSelected",
        "deselect",
        "undo",
        "undoClose",
        "waitingClose",
        "addFile",
      ]) {
        elements[name] = add("button");
      }
      add("span", elements.undo);
      for (const name of ["statusBar", "undoBar", "waitingBar", "menu"]) {
        elements[name] = add("div");
      }
      for (const name of ["label", "undoLabel", "waitingLabel"]) {
        elements[name] = add("span");
      }
      elements.picker = add("input");
      elements.picker.type = "file";
      elements.picker.multiple = true;

      viewer = new PDFThumbnailViewer({
        container,
        eventBus,
        linkService,
        l10n,
        renderingQueue: {
          renderHighestPriority() {},
          getHighestPriority: () => null,
          isHighestPriority: () => true,
        },
        enableSplitMerge: true,
        statusBar: {
          viewsManagerStatusAction: elements.statusBar,
          viewsManagerStatusActionLabel: elements.label,
          viewsManagerStatusActionDeselectButton: elements.deselect,
        },
        undoBar: {
          viewsManagerStatusUndo: elements.undoBar,
          viewsManagerStatusUndoLabel: elements.undoLabel,
          viewsManagerStatusUndoButton: elements.undo,
          viewsManagerStatusUndoCloseButton: elements.undoClose,
        },
        waitingBar: {
          container: elements.waitingBar,
          closeButton: elements.waitingClose,
          label: elements.waitingLabel,
        },
        manageMenu: elements,
        addFileComponent: { picker: elements.picker, button: elements.addFile },
      });
    }

    async function openDocument(pagesCount, size = "200 400") {
      const kids = Array.from({ length: pagesCount }, (_, i) => `${i + 3} 0 R`);
      const loadingTask = getDocument({
        data: assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
          `2 0 obj\n<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pagesCount} >>\nendobj\n`,
          ...kids.map(
            (_, i) =>
              `${i + 3} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size}] >>\nendobj\n`
          ),
        ]),
      });
      loadingTasks.push(loadingTask);
      const pdfDocument = await loadingTask.promise;
      const { promise, resolve } = Promise.withResolvers();
      eventBus.on("thumbnailsloaded", resolve, { once: true });
      linkService.setDocument(pdfDocument);
      viewer.setDocument(pdfDocument);
      await promise;
      return pdfDocument;
    }

    async function draw(index) {
      const thumbnail = viewer.getThumbnail(index);
      if (!thumbnail.pdfPage) {
        thumbnail.setPdfPage(await viewer.pdfDocument.getPage(index + 1));
      }
      await thumbnail.draw();
      return thumbnail;
    }

    const select = index => viewer.getThumbnail(index).checkbox.click();

    const shownImage = ({ div }) => div.querySelector("img");

    const isMissing = ({ imageContainer }) =>
      imageContainer.classList.contains("missingThumbnailImage");

    const isHidden = name => elements[name].classList.contains("hidden");

    function addFiles(...files) {
      const transfer = new DataTransfer();
      for (const file of files) {
        transfer.items.add(file);
      }
      elements.picker.files = transfer.files;
      elements.picker.dispatchEvent(new Event("change"));
    }

    const createFile = () =>
      new File(["%PDF-1.7"], "a.pdf", { type: "application/pdf" });

    function waitForMerge() {
      const { promise, resolve } = Promise.withResolvers();
      eventBus.on("saveandload", resolve, { once: true });
      return promise;
    }

    it("can be created without the optional elements", function () {
      expect(
        () =>
          new PDFThumbnailViewer({
            container: add("div", add("div")),
            eventBus,
            linkService,
            renderingQueue: {},
          })
      ).not.toThrow();
    });

    it("has no thumbnail id in the context menu between the thumbnails", function () {
      createViewer();
      let details;
      eventBus.on("editingstateschanged", evt => {
        details = evt.details;
      });
      elements.container.dispatchEvent(new MouseEvent("contextmenu"));
      expect(details.thumbnailId).toEqual(-1);
    });

    it("ends a cancelled file drag with the next pointer move", async function () {
      createViewer();
      await openDocument(2);
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(createFile());
      const { container } = elements;
      container.dispatchEvent(new DragEvent("dragenter", { dataTransfer }));
      expect(container.classList.contains("isDraggingFile")).toBeTrue();
      window.dispatchEvent(new PointerEvent("pointermove"));
      expect(container.classList.contains("isDraggingFile")).toBeFalse();
    });

    it("draws very flat pages", async function () {
      createViewer();
      await openDocument(1, "1300 10");
      const thumbnail = await draw(0);
      expect(thumbnail.canvasHeight).toEqual(1);
      expect(isMissing(thumbnail)).toBeFalse();
    });

    it("keeps the title of a thumbnail after a reset", async function () {
      createViewer();
      await openDocument(1);
      const thumbnail = await draw(0);
      viewer.pagesRotation = 90;
      expect(thumbnail.imageContainer.getAttribute("data-l10n-id")).toEqual(
        "pdfjs-thumb-page-title1"
      );
      expect(thumbnail.image.hasAttribute("data-l10n-id")).toBeFalse();
    });

    it("ignores the image of a thumbnail which was reset", async function () {
      createViewer();
      await openDocument(1);
      const thumbnail = viewer.getThumbnail(0);
      const { toBlob } = HTMLCanvasElement.prototype;
      spyOn(HTMLCanvasElement.prototype, "toBlob").and.callFake(
        function (callback) {
          thumbnail.reset();
          toBlob.call(this, callback);
        }
      );
      await thumbnail.draw();
      expect(isMissing(thumbnail)).toBeTrue();
    });

    it("updates a pasted page like the others", async function () {
      createViewer();
      await openDocument(2);
      viewer.setPageLabels(["i", "ii"]);
      viewer.pagesRotation = 90;
      const source = await draw(0);
      select(0);
      elements.copy.click();
      viewer.getThumbnail(1).pasteButton.click();

      const pasted = viewer.getThumbnail(2);
      const { src } = shownImage(pasted);
      expect(src).toMatch(/^blob:/);
      expect(src).not.toEqual(shownImage(source).src);
      expect(pasted.pageLabel).toEqual("i");
      expect(pasted.canvasHeight).toEqual(source.canvasHeight);

      viewer.pagesRotation = 180;
      expect(isMissing(pasted)).toBeTrue();
      await draw(2);
      expect(shownImage(pasted).src).toMatch(/^blob:/);
      expect(shownImage(pasted).src).not.toEqual(src);
      expect(pasted.canvasHeight).toEqual(source.canvasHeight);
    });

    it("rotates the deleted pages too", async function () {
      createViewer();
      await openDocument(2);
      select(0);
      elements.delete.click();
      viewer.pagesRotation = 90;
      elements.undo.click();
      expect(viewer.getThumbnail(0).canvasHeight).toEqual(63);
      expect(viewer.getThumbnail(1).canvasHeight).toEqual(63);
    });

    it("can paste before the first page after it was cut", async function () {
      createViewer();
      await openDocument(3);
      select(0);
      elements.cut.click();
      const { div } = viewer.getThumbnail(0);
      expect(div.querySelectorAll(".thumbnailPasteButton").length).toEqual(2);
    });

    it("forgets the edits when another document is opened", async function () {
      createViewer();
      await openDocument(3);
      select(1);
      elements.cut.click();
      await openDocument(5);
      await tick();

      expect(elements.container.classList.contains("pasteMode")).toBeFalse();
      expect(isHidden("undoBar")).toBeTrue();
      elements.undo.click();
      expect(elements.container.childElementCount).toEqual(5);
      expect(viewer.getThumbnail(4)).toBeDefined();

      select(4);
      await openDocument(3);
      await tick();
      expect(elements.label.textContent).toEqual(NO_LABEL);
      expect(elements.delete.disabled).toBeTrue();
    });

    it("keeps the selection when no file can be added", async function () {
      createViewer();
      await openDocument(3);
      select(1);
      addFiles(new File(["text"], "a.txt", { type: "text/plain" }));
      expect(isHidden("waitingBar")).toBeFalse();
      expect(elements.picker.value).toEqual("");
      await tick(50);

      expect(isHidden("waitingBar")).toBeTrue();
      expect(elements.label.textContent).toEqual(`${LABEL} 1`);
      expect(isHidden("deselect")).toBeFalse();
      expect(elements.delete.disabled).toBeFalse();
    });

    it("blocks the edits during a merge, until it is cancelled", async function () {
      createViewer();
      await openDocument(3);
      select(1);
      const merge = waitForMerge();
      addFiles(createFile());
      const { mergeAC } = await merge;
      expect(elements.container.inert).toBeTrue();
      expect(elements.delete.disabled).toBeTrue();

      elements.waitingClose.click();
      await tick();
      expect(mergeAC.signal.aborted).toBeTrue();
      expect(elements.container.inert).toBeFalse();
      expect(elements.delete.disabled).toBeFalse();
      expect(isHidden("waitingBar")).toBeTrue();

      // Nothing is selected in the next document.
      await openDocument(5);
      eventBus.dispatch("pagesloaded", { pagesCount: 5 });
      await tick();
      expect(elements.label.textContent).toEqual(NO_LABEL);
    });

    it("selects the merged pages", async function () {
      createViewer();
      await openDocument(3);
      const merge = waitForMerge();
      addFiles(createFile());
      await merge;
      await openDocument(5);
      expect(elements.container.inert).toBeFalse();
      eventBus.dispatch("pagesloaded", { pagesCount: 5 });
      await tick();
      expect(elements.label.textContent).toEqual(`${LABEL} 2`);
    });
  });
});
