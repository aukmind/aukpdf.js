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

import { EventBus } from "../../web/event_utils.js";
import { Menu } from "../../web/menu.js";
import { PDFAttachmentViewer } from "../../web/pdf_attachment_viewer.js";
import { PDFLayerViewer } from "../../web/pdf_layer_viewer.js";
import { PDFLinkService } from "../../web/pdf_link_service.js";
import { PDFOutlineViewer } from "../../web/pdf_outline_viewer.js";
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
});
