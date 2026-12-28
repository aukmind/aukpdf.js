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
import { TextAccessibilityManager } from "../../web/text_accessibility.js";
import { TextHighlighter } from "../../web/text_highlighter.js";

describe("Parts of the viewer", function () {
  let container;

  beforeEach(function () {
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(function () {
    container.remove();
  });

  function addSpans(texts, parent = container) {
    return texts.map(text => {
      const span = document.createElement("span");
      span.textContent = text;
      parent.append(span);
      return span;
    });
  }

  describe("TextHighlighter", function () {
    function createHighlighter(nodes, params) {
      const highlighter = new TextHighlighter({
        findController: {
          highlightMatches: true,
          state: { highlightAll: true },
          scrollMatchIntoView() {},
          ...params,
        },
        eventBus: new EventBus(),
        pageIndex: 1,
      });
      highlighter.setTextMapping(
        nodes,
        nodes.map(node => node.textContent)
      );
      highlighter.enable();
      return highlighter;
    }

    it("selects the right match after the end of a match of the previous page", function () {
      const highlighter = createHighlighter(addSpans(["end of it", "word"]), {
        selected: { pageIdx: 1, matchIdx: 0 },
        pageMatches: [[5], [9]],
        pageMatchesLength: [[5], [4]],
        _pageBreakLengths: [0, 3],
      });
      highlighter.findController.highlightMatches = false;
      highlighter._updateMatches();

      expect(document.getSelection().toString()).toEqual("word");
      document.getSelection().empty();
    });

    it("highlights the bare text nodes in the middle of a match", function () {
      container.append("Please ", "sign", " here");
      createHighlighter([...container.childNodes], {
        selected: { pageIdx: 1, matchIdx: 0 },
        pageMatches: [[], [0]],
        pageMatchesLength: [[], [16]],
      });

      const middle = container.querySelector(".highlight.middle.selected");
      expect(middle?.textContent).toEqual("sign");
      expect(container.textContent).toEqual("Please sign here");
    });
  });

  describe("TextAccessibilityManager", function () {
    let textLayer, manager;

    beforeEach(function () {
      textLayer = document.createElement("div");
      textLayer.className = "textLayer";
      container.append(textLayer);
      manager = new TextAccessibilityManager();
    });

    function addField(id) {
      const field = document.createElement("div");
      field.id = id;
      field.textContent = id;
      container.append(field);
      manager.addPointerInTextLayer(field, /* isRemovable = */ false);
    }

    it("restores the links while the viewer is hidden by a modal", function () {
      manager.setTextMapping(addSpans(["one", "two"], textLayer));
      manager.enable();
      addField("field_1");
      manager.disable();

      container.setAttribute("aria-hidden", "true");
      textLayer.replaceChildren();
      const spans = addSpans(["one", "two"], textLayer);
      manager.setTextMapping(spans);
      manager.enable();
      expect(spans[1].getAttribute("aria-owns")).toEqual("field_1");
    });

    it("ignores the links to a text which no longer exists", function () {
      manager.setTextMapping(addSpans(["one", "two"], textLayer));
      manager.enable();
      addField("field_1");
      manager.disable();

      manager.setTextMapping([]);
      expect(() => manager.enable()).not.toThrow();
    });

    it("adds an id which is the start of an other one", function () {
      const [span] = addSpans(["one"], textLayer);
      manager.setTextMapping([span]);
      manager.enable();
      addField("editor_10");
      addField("editor_1");
      expect(span.getAttribute("aria-owns")).toEqual("editor_10 editor_1");
    });
  });
});
