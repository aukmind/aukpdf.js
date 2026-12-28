/* Copyright 2017 Mozilla Foundation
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
  applyOpacity,
  findContrastColor,
  getCurrentTransform,
  getRGB,
  getRGBA,
  relativeLuminance,
  trackTransform,
  untrackTransform,
} from "../../src/display/display_utils.js";
import { isNodeJS } from "../../src/shared/util.js";

describe("display_utils", function () {
  describe("trackTransform", function () {
    // Like a canvas context, whose methods are the ones of the prototype.
    class ContextMock {
      m = [1, 0, 0, 1, 0, 0];

      stack = [];

      numCalls = 0;

      save() {
        this.stack.push(this.m);
      }

      restore() {
        this.m = this.stack.pop() || this.m;
      }

      setTransform(...args) {
        this.m = args;
      }

      getTransform() {
        this.numCalls++;
        const [a, b, c, d, e, f] = this.m;
        return { a, b, c, d, e, f };
      }
    }

    it("should follow all the changes of the transform", function () {
      const ctx = new ContextMock();
      ctx.save();
      ctx.setTransform(2, 0, 0, 2, 10, 20);

      trackTransform(ctx);
      expect(ctx.numCalls).toEqual(1);
      expect(getCurrentTransform(ctx)).toEqual([2, 0, 0, 2, 10, 20]);

      ctx.save();
      ctx.translate(5, 6);
      expect(getCurrentTransform(ctx)).toEqual([2, 0, 0, 2, 20, 32]);
      ctx.scale(3, -4);
      expect(getCurrentTransform(ctx)).toEqual([6, 0, 0, -8, 20, 32]);
      ctx.transform(0, 1, -1, 0, 1, 2);
      expect(getCurrentTransform(ctx)).toEqual([0, -8, -6, 0, 26, 16]);
      // The whole transform is always set.
      expect(ctx.m).toEqual([0, -8, -6, 0, 26, 16]);
      ctx.setTransform({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 });
      expect(getCurrentTransform(ctx)).toEqual([1, 2, 3, 4, 5, 6]);
      ctx.resetTransform();
      expect(getCurrentTransform(ctx)).toEqual([1, 0, 0, 1, 0, 0]);

      ctx.restore();
      expect(getCurrentTransform(ctx)).toEqual([2, 0, 0, 2, 10, 20]);
      expect(ctx.numCalls).toEqual(1);

      // Saved before the tracking.
      ctx.restore();
      expect(getCurrentTransform(ctx)).toEqual([1, 0, 0, 1, 0, 0]);
    });

    it("should leave the context as it was", function () {
      const ctx = new ContextMock();
      const save = (ctx.save = () => {});
      trackTransform(ctx);
      expect(ctx.save).not.toBe(save);
      untrackTransform(ctx);

      expect(ctx.save).toBe(save);
      expect(ctx.restore).toBe(ContextMock.prototype.restore);
      expect(Object.hasOwn(ctx, "scale")).toBeFalse();
      ctx.setTransform(1, 2, 3, 4, 5, 6);
      expect(getCurrentTransform(ctx)).toEqual([1, 2, 3, 4, 5, 6]);
    });
  });

  describe("getRGBA", function () {
    it("parses a 6-digit hex color as fully opaque", function () {
      expect(getRGBA("#ff0000")).toEqual([255, 0, 0, 1]);
      expect(getRGBA("#00ff00")).toEqual([0, 255, 0, 1]);
      expect(getRGBA("#1a2b3c")).toEqual([26, 43, 60, 1]);
    });

    it("parses an 8-digit hex color with alpha", function () {
      expect(getRGBA("#ff000080")).toEqual([255, 0, 0, 128 / 255]);
      expect(getRGBA("#00ff00ff")).toEqual([0, 255, 0, 1]);
      expect(getRGBA("#00000000")).toEqual([0, 0, 0, 0]);
    });

    it("parses an rgb() color as fully opaque", function () {
      expect(getRGBA("rgb(255, 0, 0)")).toEqual([255, 0, 0, 1]);
      expect(getRGBA("rgb(0, 128, 64)")).toEqual([0, 128, 64, 1]);
    });

    it("parses an rgba() color with alpha", function () {
      expect(getRGBA("rgba(255, 0, 0, 0.5)")).toEqual([255, 0, 0, 0.5]);
      expect(getRGBA("rgba(0, 0, 0, 0)")).toEqual([0, 0, 0, 0]);
      expect(getRGBA("rgba(1, 2, 3, 1)")).toEqual([1, 2, 3, 1]);
    });

    it("parses a color(srgb) value as fully opaque when no alpha", function () {
      expect(getRGBA("color(srgb 1 0 0)")).toEqual([255, 0, 0, 1]);
      expect(getRGBA("color(srgb 0 0.5 0.25)")).toEqual([0, 128, 64, 1]);
    });

    it("parses a color(srgb) value with alpha", function () {
      expect(getRGBA("color(srgb 1 0 0 / 0.5)")).toEqual([255, 0, 0, 0.5]);
      expect(getRGBA("color(srgb 0 0 0 / 0)")).toEqual([0, 0, 0, 0]);
    });

    it("treats 'none' alpha in color(srgb) as fully opaque", function () {
      expect(getRGBA("color(srgb 1 0 0 / none)")).toEqual([255, 0, 0, 1]);
    });
  });

  describe("getRGB", function () {
    it("returns only the RGB components, dropping alpha", function () {
      expect(getRGB("#ff000080")).toEqual([255, 0, 0]);
      expect(getRGB("rgba(0, 128, 64, 0.5)")).toEqual([0, 128, 64]);
      expect(getRGB("color(srgb 0 0.5 0.25 / 0.8)")).toEqual([0, 128, 64]);
    });
  });

  describe("relativeLuminance", function () {
    it("linearizes sRGB channels before weighting them", function () {
      expect(relativeLuminance([128, 64, 192])).toBeCloseTo(0.12062, 5);
    });
  });

  describe("findContrastColor", function () {
    it("reaches the highest supported contrast target after rounding", function () {
      const baseColors = [
        "#000000",
        "#ffffff",
        "#777777",
        "#ff0000",
        "#00ff00",
        "#0000ff",
        "#ffff98",
        "#d0ecef",
      ];

      for (const [fixed, minContrast] of [
        ["#15141a", 12], // Light-theme comment text.
        ["#fbfbfe", 12], // Dark-theme comment text.
        ["#0000ff", 7],
        ["#aaaaaa", 7],
        ["#777777", 4.5],
        ["#c57159", 4.5],
      ]) {
        const fixedRGB = getRGB(fixed);
        const foreground = relativeLuminance(fixedRGB) + 0.05;
        for (const base of baseColors) {
          const color = findContrastColor(getRGB(base), fixedRGB);
          const background = relativeLuminance(getRGB(color)) + 0.05;
          const contrast =
            Math.max(foreground, background) / Math.min(foreground, background);
          expect(contrast)
            .withContext(`${base} becomes ${color} against ${fixed}`)
            .toBeGreaterThanOrEqual(minContrast);
        }
      }
    });

    it("preserves the base hue", function () {
      for (const fixed of [
        "#15141a",
        "#fbfbfe",
        "#0000ff",
        "#aaaaaa",
        "#c57159",
      ]) {
        const [r, g, b] = getRGB(findContrastColor([255, 0, 0], getRGB(fixed)));
        expect(r).withContext(fixed).toBeGreaterThan(g);
        expect(g).withContext(fixed).toEqual(b);
      }
    });
  });

  describe("applyOpacity", function () {
    it("Check that the opacity is applied correctly", function () {
      if (isNodeJS) {
        pending("OffscreenCanvas is not supported in Node.js.");
      }
      const canvas = new OffscreenCanvas(1, 1);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = "rgb(123, 45, 67)";
      ctx.globalAlpha = 0.8;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      expect(applyOpacity([123, 45, 67], ctx.globalAlpha)).toEqual([r, g, b]);
    });
  });
});
