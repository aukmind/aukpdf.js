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

import { buildSinglePagePdf, streamObject } from "./test_utils.js";
import { getDocument } from "../../src/display/api.js";
import { OperatorBBoxes } from "../../src/display/operator_bboxes.js";
import { OPS } from "../../src/shared/util.js";
import { PageViewport } from "../../src/display/page_viewport.js";

describe("operator_bboxes", function () {
  describe("OperatorBBoxes", function () {
    const view = [100, 200, 356, 456];
    const bboxes = new OperatorBBoxes(
      new Float32Array([
        110,
        220,
        131,
        241,
        Infinity,
        Infinity,
        -Infinity,
        -Infinity,
      ])
    );

    function getViewport(rotation = 0, viewBox = view, scale = 1) {
      return new PageViewport({ viewBox, userUnit: 1, scale, rotation });
    }

    it("converts the bounding boxes to viewport coordinates", function () {
      const viewport = getViewport();
      expect(bboxes.length).toEqual(2);
      expect(bboxes.getViewportBBox(0, viewport)).toEqual([10, 215, 31, 236]);
      expect(bboxes.getViewportBBox(1, viewport)).toBeNull();
      expect(bboxes.getViewportBBox(2, viewport)).toBeNull();

      const rotatedViewport = getViewport(90);
      expect(bboxes.getViewportBBox(0, rotatedViewport)).toEqual([
        20, 10, 41, 31,
      ]);
    });

    it("filters the operations intersecting a viewport area", function () {
      const viewport = getViewport();
      const filter = bboxes.getFilter(viewport, [0, 0, 20, 220]);
      expect(filter(0)).toBeTrue();
      expect(filter(1)).toBeFalse();
      expect(filter(2)).toBeFalse();
      // The area is padded by two units.
      expect(bboxes.getFilter(viewport, [33, 238, 50, 250])(0)).toBeTrue();
      expect(bboxes.getFilter(viewport, [34, 0, 50, 250])(0)).toBeFalse();

      const rotatedViewport = getViewport(90);
      expect(bboxes.getFilter(rotatedViewport, [0, 0, 18, 10])(0)).toBeTrue();
      expect(bboxes.getFilter(rotatedViewport, [0, 0, 17, 10])(0)).toBeFalse();
    });

    it("keeps an operation touching the area despite rounding errors", function () {
      const scale = 0.5274;
      const viewport = getViewport(0, [0, 0, 256, 256], scale);
      // The area touches the operation once padded by two units.
      const filter = new OperatorBBoxes(
        new Float32Array([0, 0, 11, 64])
      ).getFilter(viewport, [0, 0, 10 * scale, 192 * scale - 2]);
      expect(filter(0)).toBeTrue();
    });
  });

  describe("recordedBBoxes", function () {
    async function getOperationBBoxes(content, resources, objects = []) {
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          `/MediaBox [0 0 100 100] /Contents 4 0 R /Resources << ${resources} >>`,
          [streamObject(content), ...objects]
        ),
        disableWorkerRendering: true,
      });
      const pdfDocument = await loadingTask.promise;
      const page = await pdfDocument.getPage(1);
      const { canvasFactory } = pdfDocument;
      const canvasAndCtx = canvasFactory.create(100, 100);
      await page.render({
        canvas: canvasAndCtx.canvas,
        viewport: page.getViewport({ scale: 1 }),
        recordOperations: true,
      }).promise;
      canvasFactory.destroy(canvasAndCtx);

      const { fnArray } = await page.getOperatorList();
      const bboxes = page.recordedBBoxes;
      await loadingTask.destroy();
      return { fnArray, bboxes };
    }

    it("records the area painted by a path that's also used for clipping", async () => {
      const { fnArray, bboxes } = await getOperationBBoxes(
        "50 50 25 25 re W f 0 0 10 10 re W n",
        ""
      );
      const painted = fnArray.indexOf(OPS.constructPath);
      expect(bboxes.isEmpty(painted)).toBeFalse();
      expect(bboxes.minX(painted)).toBeCloseTo(0.5, 1);
      expect(bboxes.maxX(painted)).toBeCloseTo(0.75, 1);
      expect(bboxes.isEmpty(fnArray.lastIndexOf(OPS.constructPath))).toBeTrue();
    });

    it("doesn't make later operations depend on a text filled with a pattern", async () => {
      const { fnArray, bboxes } = await getOperationBBoxes(
        "/Pattern cs /P1 scn BT /F1 10 Tf 5 5 Td (A) Tj ET 0 g 80 80 10 10 re f",
        "/Pattern << /P1 5 0 R >> /Font << /F1 << /Type /Font " +
          "/Subtype /Type1 /BaseFont /Helvetica >> >>",
        [
          streamObject(
            "1 0 0 rg 0 0 5 5 re f",
            "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 " +
              "/BBox [0 0 5 5] /XStep 5 /YStep 5 /Resources << >>"
          ),
        ]
      );
      expect(bboxes.maxX(fnArray.indexOf(OPS.showText))).toBeLessThan(0.5);
    });
  });
});
