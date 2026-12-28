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
});
