/* Copyright 2018 Mozilla Foundation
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
  assemblePdf,
  buildGetDocumentParams,
  streamObject,
} from "./test_utils.js";
import {
  FindState,
  getOriginalIndex,
  normalize,
  PDFFindController,
} from "../../web/pdf_find_controller.js";
import { EventBus } from "../../web/event_utils.js";
import { getDocument } from "../../src/display/api.js";
import { isNodeJS } from "../../src/shared/util.js";
import { SimpleLinkService } from "../../web/pdf_link_service.js";

const tracemonkeyFileName = "tracemonkey.pdf";

const CMAP_URL = isNodeJS ? "./external/bcmaps/" : "../../../external/bcmaps/";

class MockLinkService extends SimpleLinkService {
  constructor() {
    super();

    this._page = 1;
    this._pdfDocument = null;
  }

  setDocument(pdfDocument) {
    this._pdfDocument = pdfDocument;
  }

  get pagesCount() {
    return this._pdfDocument.pagesMapper.pagesNumber;
  }

  get page() {
    return this._page;
  }

  set page(value) {
    this._page = value;
  }
}

// Each string is the text of a page.
function buildPagesPdf(texts) {
  const kids = texts.map((_, i) => `${2 * i + 4} 0 R`).join(" ");
  return assemblePdf(
    [
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Kids [${kids}] /Count ${texts.length} ` +
        "/MediaBox [0 0 200 200] /Resources << /Font << /F1 3 0 R >> >> >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica " +
        "/Encoding /WinAnsiEncoding >>",
      ...texts.flatMap((text, i) => [
        `<< /Type /Page /Parent 2 0 R /Contents ${2 * i + 5} 0 R >>`,
        streamObject(`BT /F1 12 Tf 20 100 Td (${text}) Tj ET`),
      ]),
    ].map((object, i) => `${i + 1} 0 obj\n${object}\nendobj\n`)
  );
}

async function initPdfFindController(
  filename,
  updateMatchesCountOnProgress = true,
  matcher = undefined
) {
  const loadingTask = getDocument(
    filename instanceof Uint8Array
      ? { data: filename }
      : buildGetDocumentParams(filename || tracemonkeyFileName, {
          cMapUrl: CMAP_URL,
        })
  );
  const pdfDocument = await loadingTask.promise;

  const eventBus = new EventBus();

  const linkService = new MockLinkService();
  linkService.setDocument(pdfDocument);

  let FindControllerClass = PDFFindController;
  if (matcher !== undefined) {
    FindControllerClass = class extends PDFFindController {};
    FindControllerClass.prototype.match = matcher;
  }

  // Note that in the unit tests we dispatch the `find` event with the complete
  // query ourselves, so we can safely disable the delay option as there is no
  // user interaction involved for typing the query (for which the delay option
  // is intended), which provides a significant reduction in unit test runtime.
  const pdfFindController = new FindControllerClass({
    linkService,
    eventBus,
    updateMatchesCountOnProgress,
    delay: 0,
  });
  pdfFindController.setDocument(pdfDocument); // Enable searching.

  return { eventBus, loadingTask, pdfDocument, pdfFindController };
}

function testSearch({
  eventBus,
  pdfFindController,
  state,
  matchesPerPage,
  selectedMatch,
  pageMatches = null,
  pageMatchesLength = null,
  updateFindMatchesCount = null,
  updateFindControlState = null,
}) {
  return new Promise(function (resolve) {
    const eventState = Object.assign(
      Object.create(null),
      {
        source: this,
        type: "",
        query: null,
        caseSensitive: false,
        entireWord: false,
        findPrevious: false,
        matchDiacritics: false,
      },
      state
    );
    eventBus.dispatch("find", eventState);

    // The `updatefindmatchescount` event is only emitted if the page contains
    // at least one match for the query, so the last non-zero item in the
    // matches per page array corresponds to the page for which the final
    // `updatefindmatchescount` event is emitted. If this happens, we know
    // that any subsequent pages won't trigger the event anymore and we
    // can start comparing the matches per page. This logic is necessary
    // because we call the `pdfFindController.pageMatches` getter directly
    // after receiving the event and the underlying `_pageMatches` array
    // is only extended when a page is processed, so it will only contain
    // entries for the pages processed until the time when the final event
    // was emitted.
    let totalPages = matchesPerPage.length;
    for (let i = totalPages - 1; i >= 0; i--) {
      if (matchesPerPage[i] > 0) {
        totalPages = i + 1;
        break;
      }
    }

    const totalMatches = Math.sumPrecise(matchesPerPage);

    if (updateFindControlState) {
      eventBus.on(
        "updatefindcontrolstate",
        function onUpdateFindControlState(evt) {
          updateFindControlState[0] += 1;
        }
      );
    }

    eventBus.on(
      "updatefindmatchescount",
      function onUpdateFindMatchesCount(evt) {
        if (updateFindMatchesCount) {
          updateFindMatchesCount[0] += 1;
        }
        if (pdfFindController.pageMatches.length !== totalPages) {
          return;
        }
        eventBus.off("updatefindmatchescount", onUpdateFindMatchesCount);

        expect(evt.matchesCount.total).toBe(totalMatches);
        for (let i = 0; i < totalPages; i++) {
          expect(pdfFindController.pageMatches[i].length).toEqual(
            matchesPerPage[i]
          );
        }
        expect(pdfFindController.selected.pageIdx).toEqual(
          selectedMatch.pageIndex
        );
        expect(pdfFindController.selected.matchIdx).toEqual(
          selectedMatch.matchIndex
        );

        if (pageMatches) {
          expect(pdfFindController.pageMatches).toEqual(pageMatches);
          expect(pdfFindController.pageMatchesLength).toEqual(
            pageMatchesLength
          );
        }

        resolve();
      }
    );
  });
}

async function waitForMatches(pdfFindController, pagesCount) {
  const { promise, resolve } = Promise.withResolvers();
  const startTime = performance.now();
  const check = () => {
    const { pageMatches } = pdfFindController;
    if (
      (pageMatches.length === pagesCount && !pageMatches.includes(undefined)) ||
      performance.now() - startTime > 5000
    ) {
      resolve();
    } else {
      setTimeout(check, 5);
    }
  };
  setTimeout(check, 5);
  await promise;
}

function testEmptySearch({ eventBus, pdfFindController, state }) {
  return new Promise(function (resolve) {
    const eventState = Object.assign(
      Object.create(null),
      {
        source: this,
        type: "",
        query: null,
        caseSensitive: false,
        entireWord: false,
        findPrevious: false,
        matchDiacritics: false,
      },
      state
    );
    eventBus.dispatch("find", eventState);

    eventBus.on(
      "updatefindcontrolstate",
      function onUpdatefindcontrolstate(evt) {
        if (evt.state !== FindState.NOT_FOUND) {
          return;
        }
        eventBus.off("updatefindcontrolstate", onUpdatefindcontrolstate);
        expect(evt.matchesCount.total).toBe(0);
        resolve();
      }
    );
  });
}

describe("pdf_find_controller", function () {
  it("performs a normal search", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();
    const updateFindMatchesCount = [0];

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "Dynamic",
      },
      matchesPerPage: [11, 5, 0, 3, 0, 0, 0, 1, 1, 1, 0, 3, 4, 4],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      updateFindMatchesCount,
    });

    expect(updateFindMatchesCount[0]).toBe(9);

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("excludes trailing line breaks from the highlighted text", function () {
    const text = "one\ntwo\n\nthree \nfour";
    const [normalized, diffs] = normalize(text);
    const textLayer = text.replaceAll("\n", "");

    for (const [match, highlight] of [
      ["one ", "one"],
      ["two  ", "two"],
      ["  ", ""],
      ["two  three  ", "twothree "],
    ]) {
      const [start, length] = getOriginalIndex(
        diffs,
        normalized.indexOf(match),
        match.length
      );
      expect(textLayer.slice(start, start + length))
        .withContext(JSON.stringify(match))
        .toEqual(highlight);
    }
  });

  it("performs a normal search but the total counts is only updated one time", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController(null, false);
    const updateFindMatchesCount = [0];
    const updateFindControlState = [0];

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "Dynamic",
      },
      matchesPerPage: [11, 5, 0, 3, 0, 0, 0, 1, 1, 1, 0, 3, 4, 4],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      updateFindMatchesCount,
      updateFindControlState,
    });

    expect(updateFindMatchesCount[0]).toBe(1);
    expect(updateFindControlState[0]).toBe(0);

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a normal search and finds the previous result", async function () {
    // Page 14 (with page index 13) contains five results. By default, the
    // first result (match index 0) is selected, so the previous result
    // should be the fifth result (match index 4).
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "conference",
        findPrevious: true,
      },
      matchesPerPage: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5],
      selectedMatch: {
        pageIndex: 13,
        matchIndex: 4,
      },
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a case sensitive search", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "Dynamic",
        caseSensitive: true,
      },
      matchesPerPage: [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs an entire word search", async function () {
    // Page 13 contains both 'Government' and 'Governmental', so the latter
    // should not be found with entire word search.
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "Government",
        entireWord: true,
      },
      matchesPerPage: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0],
      selectedMatch: {
        pageIndex: 12,
        matchIndex: 0,
      },
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a multiple term (no phrase) search", async function () {
    // Page 9 contains 'alternate' and pages 6 and 9 contain 'solution'.
    // Both should be found for multiple term (no phrase) search.
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: ["alternate", "solution"],
      },
      matchesPerPage: [0, 0, 0, 0, 0, 1, 0, 0, 4, 0, 0, 0, 0, 0],
      selectedMatch: {
        pageIndex: 5,
        matchIndex: 0,
      },
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a multiple term (no phrase) search with a stripped term", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: ["alternate", "\u0301", "solution"],
      },
      matchesPerPage: [0, 0, 0, 0, 0, 1, 0, 0, 4, 0, 0, 0, 0, 0],
      selectedMatch: {
        pageIndex: 5,
        matchIndex: 0,
      },
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a multiple term (phrase) search", async function () {
    // Page 9 contains 'alternate solution' and pages 6 and 9 contain
    // 'solution'. Both should be found for multiple term (phrase) search.
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: ["alternate solution", "solution"],
      },
      matchesPerPage: [0, 0, 0, 0, 0, 1, 0, 0, 3, 0, 0, 0, 0, 0],
      selectedMatch: {
        pageIndex: 5,
        matchIndex: 0,
      },
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a normal search, where the text is normalized", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("fraction-highlight.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "fraction",
      },
      matchesPerPage: [3],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[19, 46, 62]],
      pageMatchesLength: [[8, 8, 8]],
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "1/2",
      },
      matchesPerPage: [2],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[27, 54]],
      pageMatchesLength: [[1, 1]],
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "½",
      },
      matchesPerPage: [2],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[27, 54]],
      pageMatchesLength: [[1, 1]],
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "1",
      },
      matchesPerPage: [3],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[27, 54, 55]],
      pageMatchesLength: [[1, 1, 1]],
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "2",
      },
      matchesPerPage: [2],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[27, 54]],
      pageMatchesLength: [[1, 1]],
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "1/",
      },
      matchesPerPage: [3],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[27, 54, 55]],
      pageMatchesLength: [[1, 1, 1]],
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "1/21",
      },
      matchesPerPage: [1],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[54]],
      pageMatchesLength: [[2]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a normal search, where the text with diacritics is normalized", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("french_diacritics.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "a",
      },
      matchesPerPage: [6],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[0, 2, 4, 6, 8, 10]],
      pageMatchesLength: [[1, 1, 1, 1, 1, 1]],
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "u",
      },
      matchesPerPage: [6],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[44, 46, 48, 50, 52, 54]],
      pageMatchesLength: [[1, 1, 1, 1, 1, 1]],
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "ë",
        matchDiacritics: true,
      },
      matchesPerPage: [2],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[28, 30]],
      pageMatchesLength: [[1, 1]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search where one of the results contains an hyphen", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "optimiz",
      },
      matchesPerPage: [1, 4, 2, 3, 3, 0, 2, 9, 1, 0, 0, 6, 3, 4],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("finds a compound word whose hyphen is at the end of a line (issue 20176)", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: { query: "3d-raytrace" },
      matchesPerPage: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0],
      selectedMatch: { pageIndex: 10, matchIndex: 0 },
    });
    // The matches with and without the hyphen must not overlap.
    await testSearch({
      eventBus,
      pdfFindController,
      state: { query: ["3d-raytrace", "3d"] },
      matchesPerPage: [0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 3, 0, 0],
      selectedMatch: { pageIndex: 10, matchIndex: 0 },
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search where the result is on two pages (issue 10620)", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    for (const [query, start, end] of [
      ["rep-resentations", "rep-", "resentations"],
      [
        "objects\u2019 representations are",
        "objects\u2019 rep-",
        "resentations are",
      ],
    ]) {
      await testSearch({
        eventBus,
        pdfFindController,
        state: { query },
        matchesPerPage: [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        selectedMatch: { pageIndex: 3, matchIndex: 0 },
      });
      expect(pdfFindController.pageMatchesLength[3]).toEqual([start.length]);
      expect(pdfFindController._pageBreakLengths[4]).toEqual(end.length);
    }

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("ignores the diacritics of the second page in a match on two pages", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController(buildPagesPdf(["see le", "r\\351sum\\351"]));

    await testSearch({
      eventBus,
      pdfFindController,
      state: { query: "le resume" },
      matchesPerPage: [1, 0],
      selectedMatch: { pageIndex: 0, matchIndex: 0 },
    });
    expect(pdfFindController._pageBreakLengths[1]).toEqual(
      "r\u00e9sum\u00e9".length
    );

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search where the result is on two lines", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "user experience",
      },
      matchesPerPage: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[2731]],
      pageMatchesLength: [[14]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search where the result is on two lines with a punctuation at eol", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "version.the",
      },
      matchesPerPage: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      selectedMatch: {
        pageIndex: 1,
        matchIndex: 0,
      },
      pageMatches: [[], [1484]],
      pageMatchesLength: [[], [11]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with a minus sign in the query", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "trace-based  just-in-time",
      },
      matchesPerPage: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [
        [0],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [2081],
      ],
      pageMatchesLength: [
        [24],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [24],
      ],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with square brackets in the query", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "[Programming Languages]",
      },
      matchesPerPage: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[1498]],
      pageMatchesLength: [[24]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with parenthesis in the query", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "\t   (checks)",
      },
      matchesPerPage: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      selectedMatch: {
        pageIndex: 1,
        matchIndex: 0,
      },
      pageMatches: [[], [201]],
      pageMatchesLength: [[], [9]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with a final dot in the query", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    // The whitespace after the dot mustn't be matched.
    const query = "complex applications.";

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query,
      },
      matchesPerPage: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[1941]],
      pageMatchesLength: [[21]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with a dot in the query and a missing whitespace", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    // The whitespace after the dot must be matched.
    const query = "complex applications.J";

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query,
      },
      matchesPerPage: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[1941]],
      pageMatchesLength: [[23]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with a dot followed by a whitespace in the query", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();
    const query = "complex applications. j";

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query,
      },
      matchesPerPage: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[1941]],
      pageMatchesLength: [[23]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text containing diacritics before -\\n", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue14562.pdf");
    const matches = [
      302, 340, 418, 481, 628, 764, 945, 951, 977, 1019, 1040, 1105, 1113, 1234,
      1302, 1350, 1358, 1380, 1456, 1480, 1486, 1642, 1732, 1744, 1815, 1837,
      1867, 1904, 2022, 2032, 2119, 2136, 2171, 2185, 2230, 2280, 2316, 2358,
      2369, 2380, 2419, 2488, 2494, 2509, 2518, 2532, 2558, 2569, 2594, 2624,
      2748, 2761, 2792, 2803, 2814, 2851, 2857, 2871, 2895, 2915, 3045, 3192,
      3202, 3292, 3340, 3347, 3421, 3430, 3438, 3455, 3643, 3649, 3664, 3711,
      3742, 3818, 3930, 4005, 4011, 4024,
    ];

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "ä",
        matchDiacritics: true,
      },
      matchesPerPage: [matches.length],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [matches],
      pageMatchesLength: [matches.map(() => 1)],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text containing some Hangul syllables", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("bug1771477.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "안녕하세요 세계",
      },
      matchesPerPage: [1],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[139]],
      pageMatchesLength: [[8]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text containing an ideographic at the end of a line", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue15340.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "検知機構",
      },
      matchesPerPage: [1],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[29]],
      pageMatchesLength: [[4]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text containing fullwidth chars", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue15690.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "o",
      },
      matchesPerPage: [13],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[0, 10, 13, 30, 39, 41, 55, 60, 66, 84, 102, 117, 134]],
      pageMatchesLength: [[1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text with some Katakana at the end of a line", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue15759.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "ソレノイド",
      },
      matchesPerPage: [1],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[6]],
      pageMatchesLength: [[5]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with a single diacritic", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testEmptySearch({
      eventBus,
      pdfFindController,
      state: {
        query: "\u064E",
      },
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text containing combining diacritics", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue12909.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "הספר",
        matchDiacritics: true,
      },
      matchesPerPage: [0, 0, 0, 0, 0, 0, 0, 0, 1],
      selectedMatch: {
        pageIndex: 8,
        matchIndex: 0,
      },
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "הספר",
        matchDiacritics: false,
      },
      matchesPerPage: [0, 1, 0, 0, 0, 0, 0, 0, 1],
      selectedMatch: {
        pageIndex: 8,
        matchIndex: 0,
      },
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text with some Hiragana diacritics at the end of a line", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue16063.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "行うことができる速結端子",
      },
      matchesPerPage: [1],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[63]],
      pageMatchesLength: [[12]],
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "デュプレックス",
      },
      matchesPerPage: [1],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[205]],
      pageMatchesLength: [[7]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text with some UTF-32 chars", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("bug1820909.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "31350",
      },
      matchesPerPage: [1, 2],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[41], [131, 1359]],
      pageMatchesLength: [[5], [5, 5]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text with some UTF-32 chars followed by a dash at the end of a line", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("bug1820909.1.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "abcde",
      },
      matchesPerPage: [2],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[42, 95]],
      pageMatchesLength: [[5, 5]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text with some arabic chars in different unicode ranges but with same normalized form", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("ArabicCIDTrueType.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "\u0629",
      },
      matchesPerPage: [4],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[18, 37, 56, 75]],
      pageMatchesLength: [[1, 1, 1, 1]],
    });

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "\ufe94",
      },
      matchesPerPage: [4],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[18, 37, 56, 75]],
      pageMatchesLength: [[1, 1, 1, 1]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text with some f ligatures", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("copy_paste_ligatures.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "f",
      },
      matchesPerPage: [9],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[5, 6, 6, 7, 8, 9, 9, 10, 10]],
      pageMatchesLength: [[1, 1, 1, 1, 1, 1, 1, 1, 1]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("dispatches updatefindcontrolstate with correct properties", async function () {
    const testOnFind = ({ eventBus }) =>
      new Promise(function (resolve) {
        const eventState = {
          source: this,
          type: "",
          query: "Foo",
          caseSensitive: true,
          entireWord: true,
          findPrevious: false,
          matchDiacritics: false,
        };
        eventBus.dispatch("find", eventState);

        eventBus.on("updatefindcontrolstate", function (evt) {
          expect(evt).toEqual(
            jasmine.objectContaining({
              state: FindState.NOT_FOUND,
              previous: false,
              entireWord: true,
              matchesCount: { current: 0, total: 0 },
              rawQuery: "Foo",
            })
          );
          resolve();
        });
      });

    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();
    await testOnFind({ eventBus });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search in a text with a compound word on two lines", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue18693.pdf");

    const query = "hel-Lo";
    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query,
      },
      matchesPerPage: [2],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[0, 6]],
      pageMatchesLength: [[query.length, query.length]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search after a compound word on two lines", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue19120.pdf");

    const query = "a";
    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query,
      },
      matchesPerPage: [3],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[0, 4, 15]],
      pageMatchesLength: [[query.length, query.length, query.length]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with a dash between two digits", async () => {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "2008-02",
      },
      matchesPerPage: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
      selectedMatch: {
        pageIndex: 13,
        matchIndex: 0,
      },
      pageMatches: [[], [], [], [], [], [], [], [], [], [], [], [], [], [314]],
      pageMatchesLength: [
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [7],
      ],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with a group of punctuation signs", async () => {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue20225.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: "....",
      },
      matchesPerPage: [1],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[8]],
      pageMatchesLength: [[4]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with a group of punctuation signs to escape", async () => {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue20516.pdf");

    await testSearch({
      eventBus,
      pdfFindController,
      state: {
        query: `("client")`,
      },
      matchesPerPage: [1],
      selectedMatch: {
        pageIndex: 0,
        matchIndex: 0,
      },
      pageMatches: [[6]],
      pageMatchesLength: [[10]],
    });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with whitespaces around punctuation signs", async () => {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController();

    await testEmptySearch({
      eventBus,
      pdfFindController,
      state: { query: ". ," },
    });

    expect(pdfFindController.match(". ,", "a.   ,b", 0)).toEqual([
      { index: 1, length: 5 },
    ]);
    expect(pdfFindController.match("a . b", "a.b a  .  b", 0)).toEqual([
      { index: 4, length: 7 },
    ]);
    expect(pdfFindController.match(" \u0301 b", "a  b a b", 0)).toEqual([
      { index: 1, length: 3 },
    ]);
    expect(pdfFindController.match(" y", "a   y y  y", 0)).toEqual([
      { index: 1, length: 4 },
      { index: 5, length: 2 },
      { index: 7, length: 3 },
    ]);
    expect(pdfFindController.match("\u0301, y", "a, y  , y,  y", 0)).toEqual([
      { index: 1, length: 3 },
      { index: 4, length: 5 },
      { index: 9, length: 4 },
    ]);

    const startTime = performance.now();
    for (const [query, pageContent] of [
      [". ,", `.${" ".repeat(3000)}x`],
      ["a .", `a${" ".repeat(3000)}x`],
      [", .", `,${" ".repeat(3000)}x`],
      [" y", `.${" ".repeat(100000)}x`],
      ["\u0301, y", `.${" ".repeat(100000)}x`],
    ]) {
      expect(pdfFindController.match(query, pageContent, 0)).toEqual([]);
    }
    expect(performance.now() - startTime).toBeLessThan(1000);

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("performs a search with whitespaces around a diacritic", async () => {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController("issue12909.pdf");

    await testEmptySearch({
      eventBus,
      pdfFindController,
      state: { query: "\u00b4 ", matchDiacritics: true },
    });

    expect(pdfFindController.match(" \u0301 ", " \u0301  \u0301 ", 1)).toEqual([
      { index: 0, length: 3 },
      { index: 3, length: 3 },
    ]);

    const startTime = performance.now();
    expect(
      pdfFindController.match(" \u0301 ", `.${" ".repeat(100000)}x`, 1)
    ).toEqual([]);
    expect(performance.now() - startTime).toBeLessThan(1000);

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  it("doesn't select a match once the find bar is closed", async function () {
    const { eventBus, loadingTask, pdfFindController } =
      await initPdfFindController(buildPagesPdf(["foo", "foo"]));

    eventBus.dispatch("find", { type: "again", query: "foo" });
    eventBus.dispatch("findbarclose", {});
    await waitForMatches(pdfFindController, 2);

    expect(pdfFindController.selected).toEqual({ pageIdx: -1, matchIdx: -1 });

    pdfFindController.setDocument(null);
    await loadingTask.destroy();
  });

  describe("edited pages", () => {
    const TEXTS = ["foo", "none", "foo foo", "foo foo foo"];

    let eventBus, loadingTask, pdfDocument, pdfFindController;

    beforeEach(async () => {
      ({ eventBus, loadingTask, pdfDocument, pdfFindController } =
        await initPdfFindController(buildPagesPdf(TEXTS)));
    });

    afterEach(async () => {
      pdfFindController.setDocument(null);
      await loadingTask.destroy();
    });

    function removePages(type, pageNumbers) {
      const { pagesMapper } = pdfDocument;
      if (type === "cut") {
        pagesMapper.copyPages(Uint32Array.from(pageNumbers));
        eventBus.dispatch("pagesedited", {
          type: "copy",
          pagesMapper,
          pageNumbers,
        });
      }
      pagesMapper.deletePages(pageNumbers);
      eventBus.dispatch("pagesedited", { type, pagesMapper, pageNumbers });
    }

    function undo() {
      const { pagesMapper } = pdfDocument;
      pagesMapper.cancelDelete();
      eventBus.dispatch("pagesedited", { type: "cancelDelete", pagesMapper });
    }

    async function getCounts() {
      await waitForMatches(
        pdfFindController,
        pdfDocument.pagesMapper.pagesNumber
      );
      return pdfFindController.pageMatches.map(matches => matches.length);
    }

    for (const type of ["delete", "cut"]) {
      it(`finds the matches of all the pages after undoing a ${type}`, async () => {
        eventBus.dispatch("find", { type: "again", query: "foo" });
        expect(await getCounts()).toEqual([1, 0, 2, 3]);

        removePages(type, [1]);
        expect(await getCounts()).toEqual([0, 2, 3]);

        undo();
        expect(await getCounts()).toEqual([1, 0, 2, 3]);
      });
    }

    it("finds the matches of the pasted pages", async () => {
      eventBus.dispatch("find", { type: "again", query: "foo" });
      await getCounts();

      removePages("cut", [1]);
      const { pagesMapper } = pdfDocument;
      pagesMapper.pastePages(3);
      eventBus.dispatch("pagesedited", { type: "paste", pagesMapper });
      expect(await getCounts()).toEqual([0, 2, 3, 1]);
    });

    it("can undo a deletion made before the first search", async () => {
      removePages("delete", [1]);
      eventBus.dispatch("find", { type: "again", query: "foo" });
      expect(await getCounts()).toEqual([0, 2, 3]);

      undo();
      expect(await getCounts()).toEqual([1, 0, 2, 3]);
    });

    it("finds the right text when a page is deleted during the extraction", async () => {
      const { getPage } = pdfDocument;
      let deleted = false;
      spyOn(pdfDocument, "getPage").and.callFake(async pageNumber => {
        const page = await getPage.call(pdfDocument, pageNumber);
        if (pageNumber === 2 && !deleted) {
          deleted = true;
          removePages("delete", [1]);
        }
        return page;
      });
      eventBus.dispatch("find", { type: "again", query: "foo" });
      expect(await getCounts()).toEqual([0, 2, 3]);
      expect(pdfFindController._pageContents).toEqual(TEXTS.slice(1));
    });
  });

  describe("custom matcher", () => {
    it("calls to the matcher with the right arguments", async () => {
      const QUERY = "Foo  bar";

      const spy = jasmine
        .createSpy("custom find matcher")
        .and.callFake(() => [{ index: 0, length: 1 }]);

      const { eventBus, loadingTask, pdfFindController } =
        await initPdfFindController(null, false, spy);

      const PAGES_COUNT = 14;

      await testSearch({
        eventBus,
        pdfFindController,
        state: { query: QUERY },
        selectedMatch: { pageIndex: 0, matchIndex: 0 },
        matchesPerPage: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      });

      expect(spy).toHaveBeenCalledTimes(PAGES_COUNT);

      for (let i = 0; i < PAGES_COUNT; i++) {
        const args = spy.calls.argsFor(i);
        expect(args[0]).withContext(`page ${i}`).toBe(QUERY);
        expect(args[2]).withContext(`page ${i}`).toBe(i);
      }

      expect(spy.calls.argsFor(0)[1]).toMatch(/^Trace-based /);
      expect(spy.calls.argsFor(1)[1]).toMatch(/^Hence, recording and /);
      expect(spy.calls.argsFor(12)[1]).toMatch(/Figure 12. Fraction of time /);
      expect(spy.calls.argsFor(13)[1]).toMatch(/^not be interpreted as /);

      pdfFindController.setDocument(null);
      await loadingTask.destroy();
    });

    it("uses the results returned by the custom matcher", async () => {
      const QUERY = "Foo  bar";

      // prettier-ignore
      const spy = jasmine.createSpy("custom find matcher")
        .and.returnValue(undefined)
        .withArgs(QUERY, jasmine.anything(), 0)
          .and.returnValue([
            { index: 20, length: 3 },
            { index: 50, length: 8 },
          ])
        .withArgs(QUERY, jasmine.anything(), 2)
          .and.returnValue([
            { index: 7, length: 19 }
          ])
        .withArgs(QUERY, jasmine.anything(), 13)
          .and.returnValue([
            { index: 50, length: 2 },
            { index: 54, length: 9 },
            { index: 80, length: 4 },
          ]);

      const { eventBus, loadingTask, pdfFindController } =
        await initPdfFindController(null, false, spy);

      await testSearch({
        eventBus,
        pdfFindController,
        state: { query: QUERY },
        selectedMatch: { pageIndex: 0, matchIndex: 0 },
        matchesPerPage: [2, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3],
      });

      pdfFindController.setDocument(null);
      await loadingTask.destroy();
    });
  });
});
