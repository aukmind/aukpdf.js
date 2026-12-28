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

import { internalOpt } from "./internal_evt.js";

/** @typedef {import("./event_utils").EventBus} EventBus */
// eslint-disable-next-line max-len
/** @typedef {import("./pdf_find_controller").PDFFindController} PDFFindController */

/**
 * @typedef {object} TextHighlighterOptions
 * @property {PDFFindController} findController
 * @property {EventBus} eventBus - The application event bus.
 * @property {number} pageIndex - The page index.
 */

/**
 * TextHighlighter handles highlighting matches from the FindController in
 * either the text layer or XFA layer depending on the type of document.
 */
class TextHighlighter {
  #eventAC = null;

  #selectedMatchIdx = -1;

  /**
   * @param {TextHighlighterOptions} options
   */
  constructor({ findController, eventBus, pageIndex }) {
    this.findController = findController;
    this.matches = [];
    this.eventBus = eventBus;
    this.pageIdx = pageIndex;
    this.textDivs = null;
    this.textContentItemsStr = null;
    this.enabled = false;
  }

  /**
   * Map DOM nodes to the strings used to calculate search offsets.
   * The arrays should be of equal length and the array element at each index
   * should correspond to the other. e.g.
   * `items[0] = "<span>Item 0</span>" and texts[0] = "Item 0";
   * @param {Array<Node>} divs
   * @param {Array<string>} texts
   */
  setTextMapping(divs, texts) {
    this.textDivs = divs;
    this.textContentItemsStr = texts;
  }

  /**
   * Start listening for events to update the highlighter and check if there are
   * any current matches that need be highlighted.
   */
  enable() {
    if (!this.textDivs || !this.textContentItemsStr) {
      throw new Error("Text divs and strings have not been set.");
    }
    if (this.enabled) {
      throw new Error("TextHighlighter is already enabled.");
    }
    this.enabled = true;

    if (!this.#eventAC) {
      this.#eventAC = new AbortController();

      this.eventBus.on(
        "updatetextlayermatches",
        evt => {
          if (evt.pageIndex === this.pageIdx || evt.pageIndex === -1) {
            this._updateMatches();
          }
        },
        { signal: this.#eventAC.signal, ...internalOpt }
      );
    }
    this._updateMatches();
  }

  disable() {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;

    this.#eventAC?.abort();
    this.#eventAC = null;

    this._updateMatches(/* reset = */ true);
  }

  _convertMatches(matches, matchesLength) {
    // Early exit if there is nothing to convert.
    if (!matches) {
      return [];
    }
    const { textContentItemsStr } = this;

    let i = 0,
      iIndex = 0;
    const end = textContentItemsStr.length - 1;
    const result = [];

    for (let m = 0, mm = matches.length; m < mm; m++) {
      // Calculate the start position.
      let matchIdx = matches[m];

      // Loop over the divIdxs.
      while (i !== end && matchIdx >= iIndex + textContentItemsStr[i].length) {
        iIndex += textContentItemsStr[i].length;
        i++;
      }

      if (i === textContentItemsStr.length) {
        console.error("Could not find a matching mapping");
      }

      const match = {
        begin: {
          divIdx: i,
          offset: matchIdx - iIndex,
        },
      };

      // Calculate the end position.
      matchIdx += matchesLength[m];

      // Somewhat the same array as above, but use > instead of >= to get
      // the end position right.
      while (i !== end && matchIdx > iIndex + textContentItemsStr[i].length) {
        iIndex += textContentItemsStr[i].length;
        i++;
      }

      match.end = {
        divIdx: i,
        offset: matchIdx - iIndex,
      };
      result.push(match);
    }
    return result;
  }

  _renderMatches(matches, pageBreakLength) {
    this.#selectedMatchIdx = -1;
    // Early exit if there is nothing to render.
    if (matches.length === 0) {
      return;
    }
    const { findController, pageIdx, textDivs } = this;

    const { selected, pageMatches } = findController;
    let selectedMatchIdx = -1;
    if (pageIdx === selected.pageIdx) {
      selectedMatchIdx = selected.matchIdx + (pageBreakLength ? 1 : 0);
    } else if (
      pageBreakLength &&
      pageIdx - 1 === selected.pageIdx &&
      pageMatches[selected.pageIdx].length - 1 === selected.matchIdx
    ) {
      // The selected match starts on the previous page.
      selectedMatchIdx = 0;
    }
    this.#selectedMatchIdx = selectedMatchIdx;
    const highlightAll = findController.state.highlightAll;
    let div, text;
    function getDiv(divIdx) {
      const node = textDivs[divIdx];
      if (node.nodeType !== Node.TEXT_NODE) {
        return node;
      }
      // XFA text can be a bare text node.
      const span = node.ownerDocument.createElement("span");
      node.replaceWith(span);
      span.append(node);
      return (textDivs[divIdx] = span);
    }

    function beginText({ divIdx, offset }, className) {
      div = getDiv(divIdx);
      // The DOM text also includes any trailing line breaks.
      text = div.textContent;
      div.textContent = "";
      appendText(0, offset, className);
    }

    function appendText(fromOffset, toOffset, className) {
      const content = text.substring(fromOffset, toOffset);
      if (className) {
        const span = div.ownerDocument.createElement("span");
        span.className = `${className} appended`;
        span.textContent = content;
        div.append(span);
        return span;
      }
      if (content) {
        div.append(content);
      }
      return null;
    }

    let i0 = selectedMatchIdx,
      i1 = i0 + 1;
    if (highlightAll) {
      i0 = 0;
      i1 = matches.length;
    } else if (selectedMatchIdx === -1) {
      // Not highlighting all and nothing is selected here, so do nothing.
      return;
    }

    let prevEnd = null;
    let lastDivIdx = -1;
    let lastOffset = -1;
    for (let i = i0; i < i1; i++) {
      const match = matches[i];
      const begin = match.begin;
      if (begin.divIdx === lastDivIdx && begin.offset === lastOffset) {
        // It's possible to be in this situation if we searched for a 'f' and we
        // have a ligature 'ff' in the text. The 'ff' has to be highlighted two
        // times.
        continue;
      }
      lastDivIdx = begin.divIdx;
      lastOffset = begin.offset;

      const end = match.end;
      const isSelected = i === selectedMatchIdx;
      const highlightSuffix = isSelected ? " selected" : "";
      let selectedSpan = null;

      if (prevEnd?.divIdx === begin.divIdx) {
        appendText(prevEnd.offset, begin.offset);
      } else {
        if (prevEnd) {
          appendText(prevEnd.offset);
        }
        beginText(begin);
      }

      if (begin.divIdx === end.divIdx) {
        selectedSpan = appendText(
          begin.offset,
          end.offset,
          "highlight" + highlightSuffix
        );
      } else {
        selectedSpan = appendText(
          begin.offset,
          text.length,
          "highlight begin" + highlightSuffix
        );
        for (let n0 = begin.divIdx + 1, n1 = end.divIdx; n0 < n1; n0++) {
          getDiv(n0).className = "highlight middle" + highlightSuffix;
        }
        beginText(end, "highlight end" + highlightSuffix);
      }
      prevEnd = end;

      if (isSelected) {
        // Attempt to scroll the selected match into view.
        findController.scrollMatchIntoView({
          element: selectedSpan,
          pageIndex: pageIdx,
          matchIndex: selected.matchIdx,
        });
      }
    }

    if (prevEnd) {
      appendText(prevEnd.offset);
    }
  }

  /**
   * Select the last match once the search is over, as the browsers do.
   */
  #selectMatch(match) {
    const { textDivs } = this;
    const selection = document.getSelection();
    if (
      !match ||
      !selection.isCollapsed ||
      // Selecting some text highlights it in this mode.
      textDivs[0].parentElement.closest(".highlighting")
    ) {
      return;
    }
    const getPosition = ({ divIdx, offset }) => {
      const div = textDivs[divIdx];
      return [div.firstChild || div, offset];
    };
    selection.setBaseAndExtent(
      ...getPosition(match.begin),
      ...getPosition(match.end)
    );
  }

  _updateMatches(reset = false) {
    if (!this.enabled && !reset) {
      return;
    }
    const { findController, matches, pageIdx, textDivs } = this;
    let clearedUntilDivIdx = -1;

    // Clear all current matches.
    for (const match of matches) {
      const begin = Math.max(clearedUntilDivIdx, match.begin.divIdx);
      for (let n = begin, end = match.end.divIdx; n <= end; n++) {
        const div = textDivs[n];
        if (div.nodeType !== Node.TEXT_NODE) {
          div.replaceChildren(div.textContent);
          div.className = "";
        }
      }
      clearedUntilDivIdx = match.end.divIdx + 1;
    }

    if (!findController?.highlightMatches || reset) {
      if (!reset && findController?.selected.pageIdx === pageIdx) {
        this.#selectMatch(matches[this.#selectedMatchIdx]);
      }
      this.matches = [];
      return;
    }
    // Convert the matches on the `findController` into the match format
    // used for the textLayer.
    let pageMatches = findController.pageMatches[pageIdx] || null;
    let pageMatchesLength = findController.pageMatchesLength[pageIdx] || null;

    // The end of a match which starts on the previous page.
    const pageBreakLength = Math.min(
      findController._pageBreakLengths?.[pageIdx] ?? 0,
      pageMatches?.[0] ?? Infinity
    );
    if (pageBreakLength) {
      pageMatches = [0, ...(pageMatches ?? [])];
      pageMatchesLength = [pageBreakLength, ...(pageMatchesLength ?? [])];
    }

    this.matches = this._convertMatches(pageMatches, pageMatchesLength);
    this._renderMatches(this.matches, pageBreakLength);
  }
}

export { TextHighlighter };
