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

import { AnnotationEditorType, isNodeJS } from "../../src/shared/util.js";
import { PDFPageViewBuffer, PDFViewer } from "../../web/pdf_viewer.js";
import { ScrollMode, SpreadMode } from "../../web/ui_utils.js";
import { assemblePdf } from "./test_utils.js";
import { EventBus } from "../../web/event_utils.js";
import { getDocument } from "../../src/display/api.js";
import { PDFLinkService } from "../../web/pdf_link_service.js";
import { PDFPageView } from "../../web/pdf_page_view.js";
import { PDFSinglePageViewer } from "../../web/pdf_single_page_viewer.js";
import { PixelsPerInch } from "../../src/display/display_utils.js";

describe("PDFViewer", function () {
  describe("Default values", function () {
    function createViewer(Viewer) {
      const container = document.createElement("div");
      container.append(document.createElement("div"));
      return new Viewer({
        container,
        eventBus: new EventBus(),
        l10n: { translate() {} },
      });
    }

    beforeEach(function () {
      if (isNodeJS) {
        pending("The DOM is not supported in Node.js.");
      }
    });

    it("doesn't enable the optimized partial rendering", function () {
      const viewer = createViewer(PDFViewer);
      expect(viewer.enableOptimizedPartialRendering).toBeFalse();
    });

    it("has a scroll mode and a spread mode in a single page viewer", function () {
      const viewer = createViewer(PDFSinglePageViewer);
      viewer.scrollMode = ScrollMode.WRAPPED;
      viewer.spreadMode = SpreadMode.ODD;
      expect(viewer.scrollMode).toEqual(ScrollMode.PAGE);
      expect(viewer.spreadMode).toEqual(SpreadMode.NONE);
    });

    it("has the recorded bounding boxes of the page in a page view", function () {
      const pageView = new PDFPageView({
        eventBus: new EventBus(),
        id: 1,
        defaultViewport: { width: 100, height: 100, rotation: 0, scale: 1 },
      });
      expect(pageView.enableOptimizedPartialRendering).toBeFalse();
      expect(pageView.recordedBBoxes).toBeNull();

      const recordedBBoxes = {};
      pageView.pdfPage = { recordedBBoxes };
      expect(pageView.recordedBBoxes).toBe(recordedBBoxes);
    });
  });

  describe("With a document", function () {
    const { PDF_TO_CSS_UNITS } = PixelsPerInch;
    const DARK = { background: "#101010", foreground: "#e0e0e0" };
    let loadingTask, card, stylesheet, viewer;

    beforeAll(async function () {
      if (isNodeJS) {
        return;
      }
      stylesheet = document.createElement("link");
      stylesheet.rel = "stylesheet";
      stylesheet.href = new URL("../../web/pdf_viewer.css", import.meta.url);
      const { promise, resolve } = Promise.withResolvers();
      stylesheet.onload = resolve;
      document.head.append(stylesheet);
      await promise;
    });

    afterAll(function () {
      stylesheet?.remove();
    });

    beforeEach(function () {
      if (isNodeJS) {
        pending("The DOM is not supported in Node.js.");
      }
    });

    afterEach(async function () {
      viewer?.setDocument(null);
      card?.remove();
      await loadingTask?.destroy();
      viewer = card = loadingTask = null;
    });

    // The width of the page n is 100 + n, unless there are entries for it.
    async function openViewer({
      pages = Array(5).fill(""),
      catalog = "",
      options = {},
      params = {},
      scale = 1,
      wait = true,
      onPagesInit = null,
    } = {}) {
      card = document.createElement("div");
      card.style.cssText = "position:absolute;left:300px;top:50px;z-index:-1";
      const container = document.createElement("div");
      container.style.cssText =
        "position:absolute;width:440px;height:405px;overflow:auto";
      const viewerDiv = document.createElement("div");
      viewerDiv.className = "pdfViewer";
      container.append(viewerDiv);
      card.append(container);
      document.body.append(card);

      const eventBus = new EventBus();
      const linkService = new PDFLinkService({ eventBus });
      viewer = new PDFViewer({
        container,
        eventBus,
        linkService,
        l10n: { pause() {}, resume() {}, translateOnce() {} },
        ...options,
      });
      linkService.setViewer(viewer);

      const kids = pages.map((_, i) => `${i + 3} 0 R`).join(" ");
      loadingTask = getDocument({
        data: assemblePdf([
          `1 0 obj\n<< /Type /Catalog /Pages 2 0 R ${catalog} >>\nendobj\n`,
          `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>\nendobj\n`,
          ...pages.map(
            (entries, i) =>
              `${i + 3} 0 obj\n<< /Type /Page /Parent 2 0 R ` +
              `${entries || `/MediaBox [0 0 ${101 + i} 200]`} >>\nendobj\n`
          ),
        ]),
        ...params,
      });
      const pdfDocument = await loadingTask.promise;
      const pagesInit = new Promise(resolve => {
        eventBus.on("pagesinit", () => {
          viewer.currentScale = scale;
          onPagesInit?.();
          resolve();
        });
      });
      viewer.setDocument(pdfDocument);
      linkService.setDocument(pdfDocument);
      await pagesInit;
      if (wait) {
        await viewer.pagesPromise;
      }
      return { eventBus, linkService, pdfDocument };
    }

    function edit(type, pageNumbers) {
      const { pagesMapper } = viewer.pdfDocument;
      if (type === "copy" || type === "cut") {
        pageNumbers = Uint32Array.from(pageNumbers);
        pagesMapper.copyPages(pageNumbers);
        viewer.onPagesEdited({ pagesMapper, type: "copy", pageNumbers });
      }
      if (type === "delete" || type === "cut") {
        pagesMapper.deletePages(pageNumbers);
        viewer.onPagesEdited({ pagesMapper, type, pageNumbers });
        viewer.currentPageNumber = 1;
      }
    }

    function paste(index, hasBeenCut = false) {
      const { pagesMapper } = viewer.pdfDocument;
      pagesMapper.pastePages(index);
      viewer.onPagesEdited({ pagesMapper, type: "paste", hasBeenCut });
      viewer.currentPageNumber = 1;
    }

    function undo() {
      const { pagesMapper } = viewer.pdfDocument;
      pagesMapper.cancelDelete();
      viewer.onPagesEdited({ pagesMapper, type: "cancelDelete" });
    }

    const pageIds = () => viewer._pages.map(({ id }) => id);

    it("renumbers the pages when a deletion is undone, with page scrolling", async function () {
      const { pdfDocument } = await openViewer();
      viewer.scrollMode = ScrollMode.PAGE;

      edit("delete", [2]);
      viewer.currentPageNumber = 3;
      const pageView = viewer.getPageView(2);
      undo();

      expect(pageIds()).toEqual([1, 2, 3, 4, 5]);
      expect(viewer.currentPageNumber).toEqual(4);
      expect([...viewer.viewer.children]).toEqual([pageView.div]);
      expect((await pdfDocument.getPage(2)).view[2]).toEqual(102);
    });

    it("applies the changes of the view to the restored pages", async function () {
      await openViewer();
      const pageView = viewer.getPageView(1);

      edit("delete", [2]);
      viewer.currentScale = 2;
      viewer.pagesRotation = 90;
      viewer.pageColors = DARK;
      undo();

      expect(viewer.getPageView(1)).toBe(pageView);
      expect(pageView.scale).toEqual(2);
      expect(pageView.viewport.rotation).toEqual(90);
      expect(pageView.pageColors).toEqual(DARK);

      edit("cut", [2]);
      viewer.currentScale = 1;
      viewer.pagesRotation = 0;
      paste(0, /* hasBeenCut = */ true);

      expect(viewer.getPageView(0)).toBe(pageView);
      expect(pageView.scale).toEqual(1);
      expect(pageView.viewport.rotation).toEqual(0);
    });

    it("doesn't delete the cut pages after they were pasted", async function () {
      await openViewer();
      const pageView = viewer.getPageView(1);
      spyOn(pageView, "deleteMe");
      edit("cut", [2]);
      paste(0, /* hasBeenCut = */ true);
      viewer.onPagesEdited({ type: "cleanSavedData" });
      expect(pageView.deleteMe).not.toHaveBeenCalled();
    });

    it("keeps the spreads when the pages are edited", async function () {
      await openViewer();
      viewer.spreadMode = SpreadMode.ODD;
      const getSpreads = () =>
        Array.from(viewer.viewer.children, ({ className, children }) => [
          className,
          ...Array.from(children, ({ dataset }) => +dataset.pageNumber),
        ]);

      edit("delete", [2]);
      expect(getSpreads()).toEqual([
        ["spread", 1, 2],
        ["spread", 3, 4],
      ]);
      undo();
      expect(getSpreads()).toEqual([
        ["spread", 1, 2],
        ["spread", 3, 4],
        ["spread", 5],
      ]);
    });

    it("pastes a page which was never loaded", async function () {
      const { pdfDocument } = await openViewer({
        pages: Array(20).fill(""),
        params: { disableAutoFetch: true, disableStream: true },
      });
      expect(viewer.getPageView(19).pdfPage).toBeNull();

      edit("copy", [20]);
      paste(0);
      expect(viewer.pagesCount).toEqual(21);
      expect((await pdfDocument.getPage(1)).view[2]).toEqual(120);

      viewer.update();
      const pageView = viewer.getPageView(0);
      while (!pageView.pdfPage) {
        await new Promise(resolve => {
          setTimeout(resolve, 10);
        });
      }
      expect(pageView.pdfPage.view[2]).toEqual(120);
    });

    it("pastes a page with the state of the original", async function () {
      await openViewer({
        options: {
          enableSelectionRendering: false,
          imagesRightClickMinSize: 16,
        },
      });
      viewer.pagesRotation = 90;
      edit("copy", [1]);
      paste(1);

      const pageView = viewer.getPageView(1);
      expect(pageView.viewport.rotation).toEqual(90);
      expect(pageView.enableSelectionRendering).toBeFalse();
      expect(pageView.imagesRightClickMinSize).toEqual(16);
    });

    it("keeps the labels of the pages when they're edited", async function () {
      await openViewer({ pages: Array(4).fill("") });
      viewer.setPageLabels(["i", "ii", "1", "2"]);

      edit("delete", [1]);
      expect(viewer.currentPageLabel).toEqual("ii");
      expect(viewer.pageLabelToPageNumber("1")).toEqual(2);
      expect(JSON.parse(viewer.getPageView(1).div.dataset.l10nArgs)).toEqual({
        page: "1",
      });
      undo();
      expect(viewer.pageLabelToPageNumber("1")).toEqual(3);

      edit("copy", [2]);
      paste(4);
      expect(viewer.getPageView(4).pageLabel).toEqual("ii");
      expect(viewer.pageLabelToPageNumber("2")).toEqual(4);
    });

    it("forgets the page edits when the document is closed", async function () {
      const { pdfDocument } = await openViewer();
      edit("delete", [2]);
      viewer.setDocument(null);
      viewer.onPagesEdited({
        pagesMapper: pdfDocument.pagesMapper,
        type: "cancelDelete",
      });
      expect(viewer.pagesCount).toEqual(0);
    });

    it("redraws a page with a limited canvas when its colors change", async function () {
      const { eventBus } = await openViewer({
        options: { maxCanvasPixels: 10000 },
        scale: 4,
      });
      await viewer.onePageRendered;
      const pageView = viewer.getPageView(0);

      const rendered = [];
      const waitForPage = () =>
        new Promise(resolve => {
          const listener = evt => {
            if (evt.source === pageView) {
              eventBus.off("pagerendered", listener);
              rendered.push(evt.cssTransform);
              resolve();
            }
          };
          eventBus.on("pagerendered", listener);
        });

      let promise = waitForPage();
      viewer.currentScale = 5;
      await promise;

      promise = waitForPage();
      viewer.pageColors = DARK;
      await promise;

      promise = waitForPage();
      viewer.optionalContentConfigPromise =
        viewer.pdfDocument.getOptionalContentConfig();
      await promise;
      expect(rendered).toEqual([true, false, false]);
    });

    it("renumbers the detail view of a page", async function () {
      await openViewer({ options: { maxCanvasPixels: 10000 }, scale: 4 });
      const pageView = viewer.getPageView(2);
      pageView.updateVisibleArea({ minX: 0, minY: 0, maxX: 50, maxY: 50 });
      const { detailView } = pageView;
      edit("delete", [1]);
      expect(detailView.id).toEqual(2);
      expect(detailView.renderingId).toEqual("detail2");
    });

    it("doesn't redraw a cancelled detail view while scrolling", async function () {
      await openViewer();
      viewer.refresh(); // Clears the timeout of a previous scroll.
      const spy = spyOn(viewer.renderingQueue, "getHighestPriority");
      viewer.getPageView(0).detailView = {
        renderingCancelled: true,
        reset() {},
      };
      viewer.forceRendering();
      expect(spy.calls.mostRecent().args[4]).toBeFalse();
      spyOn(viewer, "update");
      viewer._scrollUpdate();
      viewer.forceRendering();
      expect(spy.calls.mostRecent().args[4]).toBeTrue();
    });

    it("fits an area of a page with its own rotation or user unit", async function () {
      const box = "/MediaBox [0 0 400 400]";
      await openViewer({
        pages: [box, `${box} /Rotate 90`, `${box} /UserUnit 2`],
      });
      const destArray = [null, { name: "FitR" }, 0, 0, 100, 200];
      // The container without the padding is 400 by 400.
      const scales = [2, 2, 1];
      for (let i = 0; i < 3; i++) {
        viewer.scrollPageIntoView({ pageNumber: i + 1, destArray });
        expect(viewer.currentScale).toBeCloseTo(
          scales[i] / PDF_TO_CSS_UNITS,
          5
        );
      }

      destArray[4] = 200;
      destArray[5] = 100;
      viewer.scrollPageIntoView({ pageNumber: 2, destArray });
      expect(viewer.currentScale).toBeCloseTo(2 / PDF_TO_CSS_UNITS, 5);
      destArray[4] = 400;
      viewer.scrollPageIntoView({ pageNumber: 2, destArray });
      expect(viewer.currentScale).toBeCloseTo(1 / PDF_TO_CSS_UNITS, 5);
      destArray[4] = 100;
      destArray[5] = 400;
      viewer.scrollPageIntoView({ pageNumber: 2, destArray });
      expect(viewer.currentScale).toBeCloseTo(1 / PDF_TO_CSS_UNITS, 5);
    });

    it("highlights an area where the page is scrolled to, with a user unit", async function () {
      const { linkService } = await openViewer({
        pages: ["/MediaBox [0 0 200 800] /UserUnit 2"],
      });
      linkService.setHash("page=1&highlight=10,50,500,520");
      const { clipPath } = getComputedStyle(
        viewer.getPageView(0).div,
        "::before"
      );
      const top = parseFloat(clipPath.split(" ")[1]);
      expect(top).toBeCloseTo(500 * PDF_TO_CSS_UNITS, 0);
      expect(Math.abs(viewer.container.scrollTop - top)).toBeLessThan(80);
    });

    it("gives the position of the container in the window", async function () {
      await openViewer();
      const { top, left } = viewer.container.getBoundingClientRect();
      expect(left).toBeGreaterThan(200);
      expect(viewer.containerTopLeft).toEqual([top, left]);
    });

    it("updates the color properties with the page colors", async function () {
      await openViewer({ options: { pageColors: DARK } });
      const { style } = viewer.viewer;
      const filter = "--hcm-highlight-filter";
      const background = "--page-bg-color";
      await viewer.onePageRendered;
      expect(style.getPropertyValue(background)).toEqual(DARK.background);

      viewer.pageColors = { background: "Canvas", foreground: "CanvasText" };
      expect(style.getPropertyValue(filter)).toContain("url");
      viewer.pageColors = null;
      expect(style.getPropertyValue(filter)).toEqual("");

      viewer.pageColors = DARK;
      viewer.setDocument(null);
      viewer.pageColors = null;
      expect(style.getPropertyValue(background)).toEqual("");
    });

    it("keeps the current page of a right-to-left document", async function () {
      await openViewer({
        catalog: "/ViewerPreferences << /Direction /R2L >>",
        scale: 3,
        onPagesInit() {
          viewer.scrollMode = ScrollMode.HORIZONTAL;
          viewer.currentPageNumber = 4;
        },
      });
      while (!viewer.viewer.classList.contains("rightToLeft")) {
        await new Promise(resolve => {
          setTimeout(resolve, 10);
        });
      }
      viewer.update();
      expect(viewer.currentPageNumber).toEqual(4);

      // The next page is on the left.
      const spy = spyOn(viewer.renderingQueue, "getHighestPriority");
      const scrollAhead = [true, false].map(right => {
        viewer.scroll.right = right;
        viewer.forceRendering();
        return spy.calls.mostRecent().args[2];
      });
      expect(scrollAhead).toEqual([false, true]);
    });

    it("switches the editing tool when the page is scrolled away", async function () {
      const { eventBus } = await openViewer({ scale: 3 });
      await viewer.onePageRendered;
      const pageView = viewer.getPageView(0);
      spyOn(pageView, "hasEditableAnnotations").and.returnValue(true);
      spyOn(pageView, "draw").and.returnValue(new Promise(() => {}));

      const modes = [];
      eventBus.on("annotationeditormodechanged", ({ mode }) => {
        modes.push(mode);
      });
      const mode = AnnotationEditorType.HIGHLIGHT;
      viewer.annotationEditorMode = { mode };
      viewer.update();
      await new Promise(resolve => {
        setTimeout(resolve, 50);
      });
      expect(modes).not.toContain(mode);

      viewer.currentPageNumber = 5;
      await new Promise(resolve => {
        setTimeout(resolve, 500);
      });
      expect(modes).toContain(mode);
    });
  });

  describe("PDFPageViewBuffer", function () {
    function createViewsMap(startId, endId) {
      const map = new Map();

      for (let id = startId; id <= endId; id++) {
        map.set(id, {
          id,
          destroy: () => {},
        });
      }
      return map;
    }

    it("handles `push` correctly", function () {
      const buffer = new PDFPageViewBuffer(3);

      const viewsMap = createViewsMap(1, 5),
        iterator = viewsMap.values();

      for (let i = 0; i < 3; i++) {
        const view = iterator.next().value;
        buffer.push(view);
      }
      // Ensure that the correct views are inserted.
      expect([...buffer]).toEqual([
        viewsMap.get(1),
        viewsMap.get(2),
        viewsMap.get(3),
      ]);

      for (let i = 3; i < 5; i++) {
        const view = iterator.next().value;
        buffer.push(view);
      }
      // Ensure that the correct views are evicted.
      expect([...buffer]).toEqual([
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
      ]);
    });

    it("keeps the pages with the selection (issue 18221)", function () {
      const buffer = new PDFPageViewBuffer(3);
      const viewsMap = createViewsMap(1, 6);
      viewsMap.get(1)._hasSelection = viewsMap.get(3)._hasSelection = true;

      for (const view of viewsMap.values()) {
        buffer.push(view);
      }
      expect([...buffer].map(view => view.id)).toEqual([1, 3, 6]);

      buffer.resize(1);
      expect([...buffer].map(view => view.id)).toEqual([3]);
    });

    it("handles `resize` correctly", function () {
      const buffer = new PDFPageViewBuffer(5);

      const viewsMap = createViewsMap(1, 5),
        iterator = viewsMap.values();

      for (let i = 0; i < 5; i++) {
        const view = iterator.next().value;
        buffer.push(view);
      }
      // Ensure that keeping the size constant won't evict any views.
      buffer.resize(5);

      expect([...buffer]).toEqual([
        viewsMap.get(1),
        viewsMap.get(2),
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
      ]);

      // Ensure that increasing the size won't evict any views.
      buffer.resize(10);

      expect([...buffer]).toEqual([
        viewsMap.get(1),
        viewsMap.get(2),
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
      ]);

      // Ensure that decreasing the size will evict the correct views.
      buffer.resize(3);

      expect([...buffer]).toEqual([
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
      ]);
    });

    it("handles `resize` correctly, with `idsToKeep` provided", function () {
      const buffer = new PDFPageViewBuffer(5);

      const viewsMap = createViewsMap(1, 5),
        iterator = viewsMap.values();

      for (let i = 0; i < 5; i++) {
        const view = iterator.next().value;
        buffer.push(view);
      }
      // Ensure that keeping the size constant won't evict any views,
      // while re-ordering them correctly.
      buffer.resize(5, new Set([1, 2]));

      expect([...buffer]).toEqual([
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
        viewsMap.get(1),
        viewsMap.get(2),
      ]);

      // Ensure that increasing the size won't evict any views,
      // while re-ordering them correctly.
      buffer.resize(10, new Set([3, 4, 5]));

      expect([...buffer]).toEqual([
        viewsMap.get(1),
        viewsMap.get(2),
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
      ]);

      // Ensure that decreasing the size will evict the correct views,
      // while re-ordering the remaining ones correctly.
      buffer.resize(3, new Set([1, 2, 5]));

      expect([...buffer]).toEqual([
        viewsMap.get(1),
        viewsMap.get(2),
        viewsMap.get(5),
      ]);
    });

    it("handles `has` correctly", function () {
      const buffer = new PDFPageViewBuffer(3);

      const viewsMap = createViewsMap(1, 2),
        iterator = viewsMap.values();

      for (let i = 0; i < 1; i++) {
        const view = iterator.next().value;
        buffer.push(view);
      }
      expect(buffer.has(viewsMap.get(1))).toBeTrue();
      expect(buffer.has(viewsMap.get(2))).toBeFalse();
    });
  });
});
