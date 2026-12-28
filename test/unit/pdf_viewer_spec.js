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

import { PDFPageViewBuffer, PDFViewer } from "../../web/pdf_viewer.js";
import { ScrollMode, SpreadMode } from "../../web/ui_utils.js";
import { EventBus } from "../../web/event_utils.js";
import { isNodeJS } from "../../src/shared/util.js";
import { PDFPageView } from "../../web/pdf_page_view.js";
import { PDFSinglePageViewer } from "../../web/pdf_single_page_viewer.js";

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
