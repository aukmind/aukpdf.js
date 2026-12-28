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

import { isNodeJS, OPS } from "../../src/shared/util.js";

describe("Debugging tools", function () {
  let container;

  beforeEach(function () {
    if (isNodeJS) {
      pending("Document is not supported in Node.js.");
    }
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(function () {
    container?.remove();
    container = null;
  });

  async function waitFor(callback) {
    let value;
    while (!(value = callback())) {
      await new Promise(resolve => {
        setTimeout(resolve, 10);
      });
    }
    return value;
  }

  describe("StepperManager", function () {
    let manager, pageDiv;

    beforeEach(async function () {
      await import("../../web/debugger.mjs");
      manager = globalThis.StepperManager;

      const viewer = document.createElement("div");
      viewer.id = "viewer";
      pageDiv = document.createElement("div");
      pageDiv.setAttribute("data-page-number", 1);
      viewer.append(pageDiv);
      manager.panel = document.createElement("div");
      container.append(viewer, manager.panel);
      manager.init();
      spyOn(Element.prototype, "scrollIntoView");
    });

    afterEach(function () {
      manager?.cleanup();
      for (const name of ["FontInspector", "StepperManager", "Stats"]) {
        globalThis[name] &&= { enabled: false };
      }
      globalThis.StepperManager = manager;
    });

    function render(operatorList) {
      const stepper = manager.create(0);
      stepper.init(operatorList);
      const { length } = operatorList.fnArray;
      stepper.setOperatorBBoxes(
        {
          length,
          isEmpty: i => i !== 0 && i !== length - 1,
          minX: () => 0,
          minY: () => 0,
          maxX: () => 1,
          maxY: () => 1,
        },
        new Map()
      );
      return stepper;
    }

    function clickBox(idx) {
      pageDiv
        .querySelector(`.pdfBugGroupsLayer [data-idx="${idx}"]`)
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return Element.prototype.scrollIntoView.calls
        .all()
        .map(({ object }) => object.dataset.idx);
    }

    it("replaces the panel of a page which is rendered again", function () {
      const operatorList = { fnArray: [OPS.save], argsArray: [null] };
      render(operatorList);
      const showBoxes = manager.panel.querySelector("label input");
      showBoxes.click();
      const { panel } = render(operatorList);

      expect(manager.panel.querySelectorAll(".stepper")).toHaveSize(1);
      expect(manager.panel.querySelectorAll("option")).toHaveSize(1);
      expect(panel.isConnected).toBeTrue();
      expect(panel.hidden).toBeFalse();
      expect(panel.querySelector("label input").checked).toBeTrue();
      expect(clickBox(0)).toEqual(["0"]);
    });

    it("stops waiting for a key when the page is rendered again", function () {
      const operatorList = { fnArray: [OPS.save], argsArray: [null] };
      manager.manager = { selectPanel() {} };
      const callback = jasmine.createSpy("callback");
      render(operatorList).breakIt(0, callback);
      render(operatorList);
      document.dispatchEvent(new KeyboardEvent("keydown", { keyCode: 67 }));
      expect(callback).not.toHaveBeenCalled();
    });

    it("limits the number of rows", function () {
      const length = 15001;
      const { table } = render({
        fnArray: new Array(length).fill(OPS.save),
        argsArray: new Array(length).fill(null),
      });

      expect(table.lastChild.nodeName).toEqual("TR");
      expect(table.lastChild.firstChild.colSpan).toEqual(4);
      expect(clickBox(length - 1)).toEqual([]);
    });

    it("shows a character code and a spacing of zero", function () {
      const glyph = { originalCharCode: 0, fontChar: "a", unicode: "a" };
      const { table } = render({
        fnArray: [OPS.showText],
        argsArray: [[[glyph, 0]]],
      });

      expect(
        Array.from(
          table.querySelectorAll(".showText tr:first-child td"),
          td => td.textContent
        )
      ).toEqual(["0", "0"]);
    });
  });

  describe("TreeView", function () {
    let treeView;

    beforeEach(async function () {
      const { TreeView } = await import("../../web/internal/tree_view.js");
      treeView = new TreeView(container, { onMarkLoading() {} });
    });

    it("leaves the keys to the input fields", function () {
      const input = document.createElement("input");
      container.append(input);
      for (const key of ["ArrowLeft", "ArrowUp", "Home", "End"]) {
        const event = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        });
        input.dispatchEvent(event);
        expect(event.defaultPrevented).withContext(key).toBeFalse();
      }
    });

    it("shows the last requested object", async function () {
      const slow = Promise.withResolvers();
      const failing = Promise.withResolvers();
      const doc = {
        getRawData: ({ page }) =>
          [slow.promise, failing.promise, "last"][page - 1],
      };
      const loads = [1, 2, 3].map(page => treeView.load({ page }, null, doc));
      await loads[2];
      slow.resolve("slow");
      failing.reject(new Error("failing"));
      await Promise.all(loads);

      expect(container.textContent).toEqual('"last"');
      expect(container.classList.contains("loading")).toBeFalse();
    });

    it("fetches a reference again after an error", async function () {
      let calls = 0;
      const doc = {
        async getRawData({ ref }) {
          if (!ref) {
            return ["10 0 R"];
          }
          if (++calls === 1) {
            throw new Error("network");
          }
          return "found";
        },
      };
      for (const expected of ["Error: network", '"found"']) {
        await treeView.load({ page: 1 }, null, doc);
        container.querySelector(".ref").click();
        await waitFor(() => !container.querySelector("[role='status']"));
        expect(container.textContent).toContain(expected);
      }
    });
  });

  describe("SplitView", function () {
    it("ends a drag which is interrupted", async function () {
      const { SplitView } = await import("../../web/internal/split_view.js");
      const onResize = jasmine.createSpy("onResize");
      const { element } = new SplitView(
        document.createElement("div"),
        document.createElement("div"),
        { direction: "row", onResize }
      );
      container.append(element);
      const resizer = element.children[1];

      for (const type of ["pointercancel", "blur"]) {
        onResize.calls.reset();
        resizer.dispatchEvent(new PointerEvent("pointerdown"));
        expect(resizer.classList.contains("dragging")).toBeTrue();
        window.dispatchEvent(new Event(type));
        expect(resizer.classList.contains("dragging")).toBeFalse();
        expect(onResize).toHaveBeenCalledTimes(1);
      }
    });
  });

  describe("DrawOpsView", function () {
    let details;

    async function load(fn, args, renderedPage = null) {
      const { DrawOpsView } =
        await import("../../web/internal/draw_ops_view.js");
      const list = document.createElement("div");
      details = document.createElement("div");
      container.append(list, details);
      const view = new DrawOpsView(list, details, {
        onHighlight() {},
        onClearHighlight() {},
        prefersDark: { matches: false },
      });
      view.load({ fnArray: [fn], argsArray: [args] }, renderedPage);
      const line = await waitFor(() => container.querySelector(".op-line"));
      line.click();
      return line;
    }

    it("keeps both swatches of a color in sync", async function () {
      const line = await load(OPS.setFillRGBColor, ["#ff0000"]);
      const pick = (swatch, color) => {
        swatch.click();
        const input = document.querySelector(".color-picker-input");
        const old = input.value;
        input.value = color;
        input.dispatchEvent(new Event("input"));
        return old;
      };

      const listSwatch = line.querySelector(".color-swatch");
      expect(pick(listSwatch, "#00ff00")).toEqual("#ff0000");
      expect(details.textContent).toContain("#00ff00");
      expect(pick(details.querySelector(".color-swatch"), "#0000ff")).toEqual(
        "#00ff00"
      );
      expect(line.textContent).toContain("#0000ff");
      expect(pick(listSwatch, "#ffffff")).toEqual("#0000ff");
    });

    it("previews a global image decoded as a VideoFrame", async function () {
      if (typeof VideoFrame === "undefined") {
        pending("VideoFrame is not supported.");
      }
      const canvas = new OffscreenCanvas(16, 16);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "red";
      ctx.fillRect(0, 0, 16, 16);
      const bitmap = new VideoFrame(canvas, { timestamp: 0 });
      const name = "g_d0_img_p0_1";
      await load(OPS.paintImageXObject, [name, 16, 16], {
        objs: new Map(),
        commonObjs: new Map([
          [name, { width: 16, height: 16, bitmap, data: null }],
        ]),
      });
      bitmap.close();

      const preview = details.querySelector(".image-preview");
      expect(preview).not.toBeNull();
      const [r, g, b, a] = preview
        .getContext("2d")
        .getImageData(8, 8, 1, 1).data;
      expect(r).toBeGreaterThan(200);
      expect(g).toBeLessThan(50);
      expect(b).toBeLessThan(50);
      expect(a).toEqual(255);
    });
  });

  describe("Internal viewer", function () {
    let frame;

    async function open(file, hash = "") {
      frame = document.createElement("iframe");
      frame.style.cssText = "width: 1200px; height: 800px;";
      frame.src = `../../web/internal/debugger.html?file=../../test/pdfs/${file}${hash}`;
      container.append(frame);
      await new Promise(resolve => {
        frame.addEventListener("load", resolve, { once: true });
      });
      return frame.contentDocument;
    }

    // Hovers a line, and returns the horizontal bounds of the highlight.
    function getHighlight(line) {
      line.dispatchEvent(new PointerEvent("pointerenter"));
      const canvas = frame.contentDocument.getElementById("highlight-canvas");
      const { width, height } = canvas;
      const { data } = canvas
        .getContext("2d")
        .getImageData(0, 0, width, height);
      let min = Infinity,
        max = -Infinity;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i]) {
          const x = ((i - 3) / 4) % width;
          min = Math.min(min, x);
          max = Math.max(max, x);
        }
      }
      return [min, max];
    }

    const getTextLine = doc =>
      waitFor(() => doc.querySelector('.op-line[data-op-name="showText"]'));

    it("highlights an operation after an interrupted first render", async function () {
      const doc = await open("tracemonkey.pdf", "#page=1");
      const debugButton = doc.getElementById("debug-button");
      await waitFor(() => !debugButton.disabled);
      debugButton.click();
      await waitFor(() => doc.getElementById("zoom-level").textContent);
      doc.getElementById("zoom-in-button").click();

      const [min, max] = getHighlight(await getTextLine(doc));
      expect(max - min).toBeGreaterThan(100);
    });

    it("keeps the highlight at its place when the width changes", async function () {
      const doc = await open("tracemonkey.pdf", "#page=1");
      const debugButton = doc.getElementById("debug-button");
      await waitFor(() => !debugButton.disabled);
      debugButton.click();

      const line = await getTextLine(doc);
      const before = getHighlight(line);
      expect(before[1] - before[0]).toBeGreaterThan(100);
      const scroller = doc.getElementById("canvas-scroll");
      const { clientWidth } = scroller;
      frame.style.width = "900px";
      await waitFor(() => scroller.clientWidth < clientWidth);
      expect(getHighlight(line)).toEqual(before);
    });

    it("gives each temporary canvas its own label", async function () {
      const doc = await open("empty.pdf");
      await waitFor(() => !doc.getElementById("goto-input").disabled);
      const { PageView } = await frame.contentWindow.eval(
        `import("${new URL("page_view.js", frame.src)}")`
      );
      const { DebugCanvasFactory } = new PageView({ onMarkLoading() {} });
      frame.contentWindow.StepperManager._active = {};
      const factory = new DebugCanvasFactory();
      const first = factory.create(1, 1);
      const second = factory.create(1, 1);
      factory.destroy(first);
      const third = factory.create(1, 1);

      expect(
        Array.from(
          doc.querySelectorAll(".temp-canvas-label"),
          el => el.textContent
        )
      ).toEqual(["Temp 2 — 1×1", "Temp 3 — 1×1"]);
      factory.destroy(third);
      expect(() => second.context.save()).not.toThrow();
    });

    it("closes the password dialog with Escape", async function () {
      const doc = await open("pr6531_1.pdf");
      const dialog = doc.getElementById("password-dialog");
      await waitFor(() => dialog.open);
      // What the browser does for Escape.
      dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
      dialog.close();

      const status = doc.getElementById("status");
      await waitFor(() => dialog.open || status.textContent.includes("Error"));
      expect(dialog.open).toBeFalse();
      expect(status.textContent).toContain("Error");
    });

    it("shows the error of an object which cannot be read", async function () {
      const doc = await open("tracemonkey.pdf");
      const input = doc.getElementById("goto-input");
      await waitFor(() => !input.disabled);
      const { MessageHandler } = await frame.contentWindow.eval(
        'import("pdfjs/shared/message_handler.js")'
      );
      spyOn(MessageHandler.prototype, "sendWithPromise").and.rejectWith(
        new Error("broken")
      );
      input.value = "1";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      const status = doc.getElementById("status");
      await waitFor(() => status.textContent);
      expect(status.textContent).toEqual("Error: broken");
    });
  });
});
