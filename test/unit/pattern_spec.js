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

// Modified in aukpdf.js, a fork of PDF.js: see README.md.

import { Dict, Name } from "../../src/core/primitives.js";
import { getTilingPatternIR, Pattern } from "../../src/core/pattern.js";
import {
  GlobalColorSpaceCache,
  LocalColorSpaceCache,
} from "../../src/core/image_utils.js";
import { PathType, TilingPattern } from "../../src/display/pattern_helper.js";
import { Stream, StringStream } from "../../src/core/stream.js";
import { AsciiHexStream } from "../../src/core/ascii_hex_stream.js";
import { compilePatternInfo } from "../../src/core/obj_bin_transform_core.js";
import { FormatError } from "../../src/shared/util.js";
import { IDENTITY_MATRIX } from "../../src/core/core_utils.js";
import { PatternInfo } from "../../src/display/obj_bin_transform_display.js";

describe("pattern", function () {
  describe("FunctionBasedShading", function () {
    function createFunctionBasedShading({
      colorSpace = "DeviceRGB",
      domain = [0, 1, 0, 1],
      matrix = [2, 0, 0, 3, 10, 20],
      background = null,
      fn = (src, srcOffset, dest, destOffset) => {
        dest[destOffset] = src[srcOffset];
        dest[destOffset + 1] = src[srcOffset + 1];
        dest[destOffset + 2] = 0;
      },
      numInputs = 2,
      numOutputs = 3,
    } = {}) {
      const dict = new Dict();
      dict.set("ShadingType", 1);
      if (Array.isArray(colorSpace)) {
        // `setIfName` only accepts a name, and would silently drop an Array.
        dict.set("ColorSpace", colorSpace);
      } else {
        dict.setIfName("ColorSpace", colorSpace);
      }
      dict.set("Domain", domain);
      dict.set("Matrix", matrix);
      if (background) {
        dict.set("Background", background);
      }
      dict.set("Function", {
        fn: Object.assign(fn, { numInputs, numOutputs }),
      });

      const pdfFunctionFactory = {
        create: fnObj => fnObj.fn,
      };
      const xref = {
        fetchIfRef: obj => obj,
      };

      return Pattern.parseShading(
        dict,
        xref,
        /* res = */ null,
        pdfFunctionFactory,
        new GlobalColorSpaceCache(),
        new LocalColorSpaceCache()
      );
    }

    function getMeshIR(shading) {
      return shading.getIR(shading.getSamplingGrid(IDENTITY_MATRIX));
    }

    it("must convert Type 1 shading into packed mesh IR", async function () {
      const shading = await createFunctionBasedShading();
      const ir = getMeshIR(shading);

      expect(ir[0]).toEqual("Mesh");
      expect(ir[1]).toEqual(1);
      // Vertices are pre-expanded: 3×4 lattice →
      // 6 quads → 12 triangles → 36 vertices
      expect(ir[2]).toBeInstanceOf(Float32Array);
      expect(ir[2].length).toEqual(72); // 36 vertices × 2 coords
      expect(ir[3]).toBeInstanceOf(Uint8Array);
      expect(ir[3].length).toEqual(144); // 36 vertices × 4 bytes
      expect(ir[4]).toEqual(36); // vertexCount
      expect(ir[5]).toEqual([10, 20, 12, 23]);
      expect(ir[6]).toBeNull();
      expect(ir[7]).toBeNull();
    });

    it("must bound the color component buffer while batching", async function () {
      const numComps = 32;
      let batchStarts = 0;
      let componentBufferLength = 0;
      const colorSpace = [
        Name.get("DeviceN"),
        Array.from({ length: numComps }, (_, i) => Name.get(`Colorant${i}`)),
        Name.get("DeviceRGB"),
        {
          fn(src, srcOffset, dest, destOffset) {
            dest[destOffset] = src[srcOffset];
            dest[destOffset + 1] = src[srcOffset + 1];
            dest[destOffset + 2] = src[srcOffset + 2];
          },
        },
      ];
      const shading = await createFunctionBasedShading({
        colorSpace,
        matrix: [64, 0, 0, 64, 0, 0],
        fn(src, srcOffset, dest, destOffset) {
          if (destOffset === 0) {
            batchStarts++;
            componentBufferLength = dest.length;
          }
          dest[destOffset] = src[srcOffset];
          dest[destOffset + 1] = src[srcOffset + 1];
          dest[destOffset + 2] = 0.5;
          dest.fill(0, destOffset + 3, destOffset + numComps);
        },
        numOutputs: numComps,
      });
      const [, , , colors] = getMeshIR(shading);

      const totalVertices = (64 + 1) ** 2;
      expect(batchStarts).toBeGreaterThan(1);
      expect(componentBufferLength).toBeLessThan(totalVertices * numComps);
      expect(Array.from(colors.subarray(0, 4))).toEqual([0, 0, 128, 0]);
    });

    it("must keep mesh colors intact through binary serialization", async function () {
      const shading = await createFunctionBasedShading({
        background: [0.25, 0.5, 0.75],
      });
      const ir = getMeshIR(shading);
      const buffer = compilePatternInfo(ir);
      const reconstructedIR = new PatternInfo(buffer).getIR();

      expect(reconstructedIR[0]).toEqual("Mesh");
      expect(reconstructedIR[1]).toEqual(1);
      expect(Array.from(reconstructedIR[2])).toEqual(Array.from(ir[2]));
      expect(Array.from(reconstructedIR[3])).toEqual(Array.from(ir[3]));
      expect(Array.from(reconstructedIR[7])).toEqual([64, 128, 191]);
    });

    it("must sample the upper and right edges half a step inside", async function () {
      const shading = await createFunctionBasedShading({
        colorSpace: "DeviceGray",
        fn(src, srcOffset, dest, destOffset) {
          dest[destOffset] =
            src[srcOffset] === 1 || src[srcOffset + 1] === 1 ? 1 : 0;
        },
        numOutputs: 1,
      });
      const [, , , colors] = getMeshIR(shading);

      expect(colors.length).toEqual(144);
      expect(Array.from(colors)).toEqual(new Array(144).fill(0));
    });

    it("must keep thin lines of a function that changes along one axis", async function () {
      const shading = await createFunctionBasedShading({
        colorSpace: "DeviceGray",
        domain: [0, 534, 0, 775],
        matrix: [1, 0, 0, 1, 0, 0],
        fn(src, srcOffset, dest, destOffset) {
          const y = src[srcOffset + 1];
          dest[destOffset] = y % 23.5 >= 22.75 ? 1 : 0;
        },
        numOutputs: 1,
      });
      const [, , positions, colors] = getMeshIR(shading);

      const lines = new Set();
      for (let i = 0, ii = colors.length / 4; i < ii; i++) {
        if (colors[i * 4] === 255) {
          lines.add(Math.floor(positions[i * 2 + 1] / 23.5));
        }
      }
      expect(lines.size).toEqual(33);
    });

    it("must not stretch a color that is only on an edge", async function () {
      const shading = await createFunctionBasedShading({
        colorSpace: "DeviceGray",
        matrix: [200, 0, 0, 200, 0, 0],
        fn(src, srcOffset, dest, destOffset) {
          dest[destOffset] = src[srcOffset] === 0 ? 1 : src[srcOffset + 1];
        },
        numOutputs: 1,
      });
      expect(shading.getSamplingGrid(IDENTITY_MATRIX)).toEqual([200, 200]);
    });

    it("must scan the function once per grid", async function () {
      let count = 0;
      const shading = await createFunctionBasedShading({
        colorSpace: "DeviceGray",
        matrix: [20, 0, 0, 20, 0, 0],
        fn(src, srcOffset, dest, destOffset) {
          count++;
          dest[destOffset] = src[srcOffset];
        },
        numOutputs: 1,
      });
      const grid = shading.getSamplingGrid(IDENTITY_MATRIX);
      const scanCount = count;
      expect(grid).toEqual([80, 1]);
      expect(shading.getSamplingGrid(IDENTITY_MATRIX)).toEqual(grid);
      expect(count).toEqual(scanCount);
    });

    it("must ignore a function with the wrong dimensions", async function () {
      await expectAsync(
        createFunctionBasedShading({ numInputs: 1 })
      ).toBeRejectedWithError(FormatError);
      await expectAsync(
        createFunctionBasedShading({ numOutputs: 1 })
      ).toBeRejectedWithError(FormatError);
    });
  });

  describe("MeshShading", function () {
    function createMeshIR(entries, data, fn = null, decoded = false) {
      const dict = new Dict();
      dict.setIfName("ColorSpace", "DeviceRGB");
      dict.set("BitsPerCoordinate", 8);
      dict.set("BitsPerComponent", 8);
      dict.set("BitsPerFlag", 8);
      for (const [key, value] of Object.entries(entries)) {
        dict.set(key, value);
      }
      if (fn) {
        dict.set("Function", {
          fn: Object.assign(fn, { numInputs: 1, numOutputs: 3 }),
        });
      }
      const stream = decoded
        ? new AsciiHexStream(
            new StringStream(
              data.map(byte => byte.toString(16).padStart(2, "0")).join(""),
              dict
            )
          )
        : new Stream(new Uint8Array(data), 0, data.length, dict);
      return Pattern.parseShading(
        stream,
        /* xref = */ { fetchIfRef: obj => obj },
        /* res = */ null,
        /* pdfFunctionFactory = */ { create: fnObj => fnObj.fn },
        new GlobalColorSpaceCache(),
        new LocalColorSpaceCache()
      ).then(shading => shading.getIR());
    }

    it("must apply the function after the interpolation", async function () {
      const ir = await createMeshIR(
        { ShadingType: 4, Decode: [0, 100, 0, 100, 0, 1000] },
        [0, 0, 0, 51, 0, 255, 0, 102, 0, 0, 255, 51],
        (src, srcOffset, dest, destOffset) => {
          dest.fill(0, destOffset, destOffset + 3);
          dest[destOffset + (src[srcOffset] < 300 ? 0 : 2)] = 1;
        }
      );
      for (const [, , , colors, count, , , , table] of [
        ir,
        new PatternInfo(compilePatternInfo(ir)).getIR(),
      ]) {
        const values = new Float32Array(
          colors.buffer,
          colors.byteOffset,
          count
        );
        expect(Array.from(values)).toEqual([0, 1, 0]);
        // From 200 to 400, hence the color changes in the middle.
        const size = table.length / 4;
        const color = i => Array.from(table.subarray(i * 4, i * 4 + 3));
        expect(color(0)).toEqual([255, 0, 0]);
        expect(color(size / 2 - 2)).toEqual([255, 0, 0]);
        expect(color(size / 2 + 1)).toEqual([0, 0, 255]);
        expect(color(size - 1)).toEqual([0, 0, 255]);
      }
    });

    it("must read lattice vertices padded to whole bytes", async function () {
      const [, , positions, , vertexCount] = await createMeshIR(
        {
          ShadingType: 5,
          VerticesPerRow: 2,
          BitsPerComponent: 4,
          Decode: [0, 255, 0, 255, 0, 1, 0, 1, 0, 1],
        },
        // prettier-ignore
        [
          0, 0, 0, 0,
          255, 0, 0, 0,
          0, 255, 0, 0,
          255, 255, 0, 0,
        ]
      );
      expect(vertexCount).toEqual(6);
      expect(Array.from(positions.subarray(0, 8))).toEqual([
        0, 0, 255, 0, 0, 255, 255, 255,
      ]);
    });

    it("must keep the triangles before a cut or bad vertex", async function () {
      const entries = {
        ShadingType: 4,
        Decode: [0, 255, 0, 255, 0, 1, 0, 1, 0, 1],
      };
      // prettier-ignore
      const triangle = [
        4, 0, 0, 255, 0, 0,
        0, 100, 0, 0, 255, 0,
        0, 0, 100, 0, 0, 255,
      ];
      for (const end of [[], [10], [3, 255, 255, 0, 0, 0]]) {
        const [, , , , vertexCount, bounds] = await createMeshIR(entries, [
          ...triangle,
          ...end,
        ]);
        expect(vertexCount).toEqual(3);
        expect(bounds).toEqual([0, 0, 100, 100]);
      }
    });

    it("must read 32-bit coordinates", async function () {
      // A flag of 4 bits, x, y, the color, and 4 bits of padding.
      const hex = [
        "00000000 00000000",
        "ffffffff 00000000",
        "00000000 ffffffff",
      ]
        .map(coord => `0 ${coord} 000000 0`)
        .join("")
        .replaceAll(" ", "");
      const [, , , , vertexCount, bounds] = await createMeshIR(
        {
          ShadingType: 4,
          BitsPerCoordinate: 32,
          BitsPerFlag: 4,
          Decode: [0, 100, 0, 100, 0, 1, 0, 1, 0, 1],
        },
        hex.match(/../g).map(byte => parseInt(byte, 16))
      );
      expect(vertexCount).toEqual(3);
      expect(bounds.map(Math.round)).toEqual([0, 0, 100, 100]);
    });

    it("must ignore the padding after the last patch", async function () {
      const values = [
        [0, 0, 0, 30, 0, 60, 0, 90, 30, 90, 60, 90],
        [90, 90, 90, 60, 90, 30, 90, 0, 60, 0, 30, 0],
        new Array(12).fill(0),
      ].flat();
      const bits = `00${values.map(v => v.toString(2).padStart(8, "0")).join("")}`;
      const bytes = bits
        .match(/.{1,8}/g)
        .map(b => parseInt(b.padEnd(8, "0"), 2));
      // Unlike `Stream`, a decoded stream doesn't know its end.
      const [, , , , vertexCount, bounds] = await createMeshIR(
        {
          ShadingType: 6,
          BitsPerFlag: 2,
          Decode: [0, 255, 0, 255, 0, 1, 0, 1, 0, 1],
        },
        bytes,
        /* fn = */ null,
        /* decoded = */ true
      );
      expect(vertexCount).toEqual(20 * 20 * 6);
      expect(bounds.map(Math.round)).toEqual([0, 0, 90, 90]);
    });

    it("must split a curved patch whose corners are close", async function () {
      // Tensor patch with the corners in the middle, and curves going up.
      // prettier-ignore
      const points = [
        [120, 100], [0, 255], [0, 255], [120, 101],
        [122, 101], [124, 101], [126, 101],
        [255, 255], [255, 255], [126, 100],
        [124, 100], [122, 100],
        [100, 200], [100, 200], [150, 200], [150, 200],
      ];
      const colors = new Array(12).fill(0);
      const [, , , , vertexCount] = await createMeshIR(
        { ShadingType: 7, Decode: [0, 255, 0, 255, 0, 1, 0, 1, 0, 1] },
        [0, ...points.flat(), ...colors]
      );
      expect(vertexCount).toBeGreaterThan(3 * 3 * 6 * 4);
    });
  });

  describe("RadialAxialShading", function () {
    function createShading({
      numInputs = 1,
      numOutputs = 3,
      type = 2,
      coords = [0, 0, 100, 0],
    }) {
      const dict = new Dict();
      dict.set("ShadingType", type);
      dict.setIfName("ColorSpace", "DeviceRGB");
      dict.set("Coords", coords);
      dict.set("Extend", [true, true]);
      dict.set("Function", {
        fn: Object.assign(
          (src, srcOffset, dest, destOffset) => {
            dest.fill(src[srcOffset], destOffset, destOffset + numOutputs);
          },
          { numInputs, numOutputs }
        ),
      });

      return Pattern.parseShading(
        dict,
        /* xref = */ { fetchIfRef: obj => obj },
        /* res = */ null,
        /* pdfFunctionFactory = */ { create: fnObj => fnObj.fn },
        new GlobalColorSpaceCache(),
        new LocalColorSpaceCache()
      );
    }

    it("must accept a 1-in, n-out function", async function () {
      const ir = (await createShading({ numInputs: 1, numOutputs: 3 })).getIR();

      expect(ir[0]).toEqual("RadialAxial");
      expect(ir[3]).toEqual([
        [0, "#000000"],
        [1, "#ffffff"],
      ]);
    });

    it("must ignore negative radii", async function () {
      for (const coords of [
        [0, 0, -1, 0, 0, 10],
        [0, 0, 1, 0, 0, -10],
      ]) {
        await expectAsync(
          createShading({ type: 3, coords })
        ).toBeRejectedWithError(FormatError);
      }
    });

    it("must ignore a function with the wrong dimensions", async function () {
      await expectAsync(
        createShading({ numInputs: 18, numOutputs: 3 })
      ).toBeRejectedWithError(FormatError);
      await expectAsync(
        createShading({ numInputs: 1, numOutputs: 1 })
      ).toBeRejectedWithError(FormatError);
    });
  });

  describe("TilingPattern", function () {
    it("must draw the tile only once for the image masks", function () {
      if (typeof DOMMatrix === "undefined") {
        pending("DOMMatrix is not supported.");
      }
      const pattern = new TilingPattern(
        [
          "TilingPattern",
          /* color = */ null,
          /* operatorList = */ null,
          /* matrix = */ null,
          /* bbox = */ [0, 0, 10, 10],
          /* xstep = */ 10,
          /* ystep = */ 10,
          /* paintType = */ 1,
          /* tilingType = */ 1,
        ],
        /* ctx = */ null,
        /* canvasGraphicsFactory = */ null,
        /* baseTransform = */ IDENTITY_MATRIX
      );
      spyOn(pattern, "createPatternCanvas").and.callFake(() => ({
        canvas: {},
        canvasEntry: {},
        scaleX: 2,
        scaleY: 2,
        offsetX: 0,
        offsetY: 0,
      }));
      const ctx = {
        createPattern: () => ({
          setTransform(matrix) {
            this.matrix = matrix;
          },
        }),
      };
      const owner = {
        canvasFactory: { destroy: jasmine.createSpy("destroy") },
        current: { transferMapsFallback: null },
      };
      const get = (x, isShared) => {
        const inverse = [1, 0, 0, 1, x, 0];
        return pattern.getPattern(ctx, owner, inverse, PathType.FILL, isShared);
      };
      const getOffset = x => get(x, /* isShared = */ true).matrix.e;

      expect(getOffset(5)).toEqual(5);
      expect(getOffset(7)).toEqual(7);
      expect(pattern.createPatternCanvas).toHaveBeenCalledTimes(1);
      expect(owner.canvasFactory.destroy).toHaveBeenCalledTimes(1);

      // The colors of the tile depend on the transfer maps.
      owner.current.transferMapsFallback = {};
      expect(getOffset(9)).toEqual(9);
      expect(pattern.createPatternCanvas).toHaveBeenCalledTimes(2);

      // The other patterns can be used at the same time.
      const first = get(11),
        second = get(13);
      expect(first.matrix.e).toEqual(11);
      expect(second.matrix.e).toEqual(13);
      expect(pattern.createPatternCanvas).toHaveBeenCalledTimes(4);
    });
  });

  describe("getTilingPatternIR", function () {
    it("must replace zero steps with the size of the /BBox", function () {
      const dict = new Dict();
      dict.set("BBox", [10, 20, 40, 60]);
      dict.set("XStep", 0);
      dict.set("YStep", 0);
      dict.set("PaintType", 1);
      dict.set("TilingType", 1);

      const ir = getTilingPatternIR(/* operatorList = */ null, dict, null);
      expect(ir.slice(5, 7)).toEqual([30, 40]);
    });
  });
});
