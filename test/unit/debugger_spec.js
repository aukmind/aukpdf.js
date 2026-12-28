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
  });
});
