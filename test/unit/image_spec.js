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

import { DefaultBinaryDataFactory, WASM_URL, XRefMock } from "./test_utils.js";
import { Dict, Name } from "../../src/core/primitives.js";
import {
  GlobalColorSpaceCache,
  LocalColorSpaceCache,
} from "../../src/core/image_utils.js";
import { ImageResizer } from "../../src/core/image_resizer.js";
import { isNodeJS } from "../../src/shared/util.js";
import { JpegStream } from "../../src/core/jpeg_stream.js";
import { JpxImage } from "../../src/core/jpx.js";
import { JpxStream } from "../../src/core/jpx_stream.js";
import { PDFFunctionFactory } from "../../src/core/function.js";
import { PDFImage } from "../../src/core/image.js";
import { Stream } from "../../src/core/stream.js";

describe("image", function () {
  describe("PDFImage.decodeBuffer", function () {
    it("should decode and clamp each component", function () {
      for (const [bpc, max, TypedArray] of [
        [4, 15, Uint8Array],
        [8, 255, Uint8ClampedArray],
        [16, 65535, Uint16Array],
      ]) {
        const buffer = new TypedArray([0, 0, 5, 5, max, max]);
        PDFImage.prototype.decodeBuffer.call(
          {
            bpc,
            numComps: 2,
            width: 3,
            height: 1,
            decodeAddends: [max, -1],
            decodeCoefficients: [-1, 2],
          },
          buffer
        );
        expect(buffer).toEqual(new TypedArray([max, 0, max - 5, 9, 0, max]));
      }
    });
  });

  function createStream(data, entries) {
    const dict = new Dict();
    for (const [key, value] of Object.entries(entries)) {
      dict.set(key, value);
    }
    return new Stream(data, 0, data.length, dict);
  }

  function createImage({
    width,
    height,
    data,
    colorSpace = Name.get("DeviceRGB"),
    bpc = 8,
    decode = null,
    smask = null,
    mask = null,
  }) {
    const entries = {
      Width: width,
      Height: height,
      BitsPerComponent: bpc,
      ColorSpace: colorSpace,
    };
    if (decode) {
      entries.Decode = decode;
    }
    if (smask) {
      entries.SMask = smask;
    }
    if (mask) {
      entries.Mask = mask;
    }
    return buildImage(new XRefMock(), createStream(data, entries));
  }

  function buildImage(xref, image, options) {
    return PDFImage.buildImage({
      xref,
      res: new Dict(),
      image,
      pdfFunctionFactory: new PDFFunctionFactory({ xref }),
      globalColorSpaceCache: new GlobalColorSpaceCache(),
      localColorSpaceCache: new LocalColorSpaceCache(),
      ...options,
    });
  }

  function createSMask({ width, height, bpc = 8, data, matte = null }) {
    const entries = {
      Width: width,
      Height: height,
      BitsPerComponent: bpc,
      ColorSpace: Name.get("DeviceGray"),
    };
    if (matte) {
      entries.Matte = matte;
    }
    return createStream(data, entries);
  }

  describe("PDFImage.createImageData", function () {
    beforeEach(function () {
      if (isNodeJS) {
        pending("OffscreenCanvas is not supported in Node.js.");
      }
    });

    async function getGrayPixels(samples, options) {
      const image = await createImage({
        width: samples.length,
        height: 1,
        colorSpace: Name.get("DeviceGray"),
        data: new Uint8Array(samples),
        ...options,
      });
      const { bitmap, width, height } = await image.createImageData(
        /* forceRGBA = */ false,
        /* isOffscreenCanvasSupported = */ true
      );
      const ctx = new OffscreenCanvas(width, height).getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      return ctx.getImageData(0, 0, width, height).data;
    }

    it("should convert all 8 bpc DeviceGray values with and without inversion", async function () {
      const samples = Array.from({ length: 256 }, (_, i) => i);
      const expected = new Uint8ClampedArray(
        samples.flatMap(gray => [gray, gray, gray, 255])
      );
      expect(await getGrayPixels(samples)).toEqual(expected);
      expect(
        await getGrayPixels(samples.toReversed(), { decode: [1, 0] })
      ).toEqual(expected);
    });

    it("should fill partial and missing DeviceGray rows with opaque black", async function () {
      const pixels = await getGrayPixels([42, 43, 44], { width: 2, height: 3 });
      // prettier-ignore
      expect(pixels).toEqual(new Uint8ClampedArray([
        42, 42, 42, 255, 43, 43, 43, 255,
         0,  0,  0, 255,  0,  0,  0, 255,
         0,  0,  0, 255,  0,  0,  0, 255,
      ]));
    });

    it("should not modify the bytes of an uncompressed image", async function () {
      const data = new Uint8Array([10, 20, 30, 40]);
      const smaskData = new Uint8Array([0, 0, 255, 255]);
      const smask = createSMask({ width: 4, height: 1, data: smaskData });
      smask.dict.set("Decode", [1, 0]);

      const pixels = await getGrayPixels(data, { data, decode: [1, 0], smask });
      expect(pixels).toEqual(
        // prettier-ignore
        new Uint8ClampedArray([
          245, 245, 245, 255, 235, 235, 235, 255, 0, 0, 0, 0, 0, 0, 0, 0,
        ])
      );
      expect(data).toEqual(new Uint8Array([10, 20, 30, 40]));
      expect(smaskData).toEqual(new Uint8Array([0, 0, 255, 255]));
    });

    it("should honour the /Decode array of 1 bpc images", async function () {
      const indexed = [
        Name.get("Indexed"),
        Name.get("DeviceGray"),
        1,
        "\x0a\xc8",
      ];
      const gray = Name.get("DeviceGray");
      for (const [colorSpace, decode, expected] of [
        [indexed, [0, 255], [10, 200]],
        [indexed, [1, 0], [200, 10]],
        [gray, [0, 255], [0, 255]],
        [gray, [1, 0], [255, 0]],
        [gray, [0.8, 0.2], [255, 0]],
        [gray, [1, 1], [255, 255]],
      ]) {
        const pixels = await getGrayPixels([0x40], {
          width: 2,
          bpc: 1,
          colorSpace,
          decode,
        });
        expect([pixels[0], pixels[4]])
          .withContext(`${colorSpace[0]?.name ?? colorSpace.name}, ${decode}`)
          .toEqual(expected);
      }

      // Only the first component is inverted.
      const rgb = await getGrayPixels([0b01000000], {
        width: 1,
        bpc: 1,
        colorSpace: Name.get("DeviceRGB"),
        decode: [1, 0, 0, 1, 0, 1],
      });
      expect(rgb).toEqual(new Uint8ClampedArray([255, 255, 0, 255]));
    });

    it("should downscale a JPEG image that doesn't match its /ColorSpace", async function () {
      const canvas = new OffscreenCanvas(64, 64);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "rgb(200 40 90)";
      ctx.fillRect(0, 0, 64, 64);
      const blob = await canvas.convertToBlob({ type: "image/jpeg" });
      const data = new Uint8Array(await blob.arrayBuffer());

      const xref = new XRefMock();
      xref.pdfManager.imageResizer = new ImageResizer({
        canvasMaxAreaInBytes: 32 * 32 * 4,
      });
      const stream = createStream(data, {
        Width: 64,
        Height: 64,
        BitsPerComponent: 8,
        ColorSpace: Name.get("DeviceGray"),
        Filter: Name.get("DCTDecode"),
      });
      const image = await buildImage(
        xref,
        new JpegStream(stream, data.length, null, xref.pdfManager)
      );
      const { bitmap, width, height } = await image.createImageData(
        /* forceRGBA = */ false,
        /* isOffscreenCanvasSupported = */ true
      );
      expect([width, height]).toEqual([32, 32]);

      const outputCtx = new OffscreenCanvas(32, 32).getContext("2d");
      outputCtx.drawImage(bitmap, 0, 0);
      bitmap.close();
      for (const pos of [0, 31]) {
        const pixel = outputCtx.getImageData(pos, pos, 1, 1).data;
        for (const [i, value] of [200, 40, 90, 255].entries()) {
          expect(Math.abs(pixel[i] - value)).toBeLessThan(5);
        }
      }
    });

    it("should apply a color key mask to 8 bpc DeviceGray images", async function () {
      const pixels = await getGrayPixels([42, 43], { mask: [42, 42] });
      expect(pixels).toEqual(
        new Uint8ClampedArray([0, 0, 0, 0, 43, 43, 43, 255])
      );
    });
  });

  describe("JPX images", function () {
    // 5x4 gray, with the image offset (1, 0) and one decomposition level: the
    // last column is 200, the others are 0.
    const OFFSET_JPX =
      "/0//UQApAAAAAAAGAAAABAAAAAEAAAAAAAAAEAAAABAAAAAAAAAAAAABBwEB/1IADAAA" +
      "AAEAAQQEAAH/XAAHQEBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24g" +
      "Mi41LjT/kAAKAAAAAAAdAAH/k9+AKAj4Ah8Fz8AQET0on//Z";
    // 8x4 gray, with one decomposition level.
    const GRAY_JPX =
      "/0//UQApAAAAAAAIAAAABAAAAAAAAAAAAAAACAAAAAQAAAAAAAAAAAABBwEB/1IADAAA" +
      "AAEAAQQEAAH/XAAHQEBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24g" +
      "Mi41LjT/kAAKAAAAAAAaAAH/k8+0DAiP78A6GAHYf//Z";

    let xref;

    beforeEach(function () {
      xref = new XRefMock();
      const factory = new DefaultBinaryDataFactory({ wasmUrl: WASM_URL });
      xref.pdfManager.binaryDataContext = {
        handler: { sendWithPromise: (_name, params) => factory.fetch(params) },
        options: { useWasm: true, useWorkerFetch: false },
      };
    });

    function createJpx(base64, entries) {
      const data = Uint8Array.fromBase64(base64);
      const stream = createStream(data, {
        Filter: Name.get("JPXDecode"),
        ...entries,
      });
      return new JpxStream(stream, data.length, xref.pdfManager);
    }

    it("should use the reduced size of an image with an offset", async function () {
      const image = await buildImage(
        xref,
        createJpx(OFFSET_JPX, { ColorSpace: Name.get("DeviceGray") }),
        { targetSize: { width: 2, height: 2 } }
      );
      expect([image.width, image.height]).toEqual([2, 2]);
      const { length } = await image.getImageBytes(4, {});
      expect(length).toEqual(4);
    });

    it("should decode an image again at another size", async function () {
      const stream = createJpx(GRAY_JPX, {
        ColorSpace: Name.get("DeviceGray"),
      });
      for (const [targetSize, width, height] of [
        [{ width: 4, height: 2 }, 4, 2],
        [null, 8, 4],
      ]) {
        const image = await buildImage(xref, stream, { targetSize });
        expect([image.width, image.height]).toEqual([width, height]);
        const { length } = await image.getImageBytes(width * height, {});
        expect(length).toEqual(width * height);
        stream.stream.reset();
      }
    });

    it("should ignore a size marker before the codestream", function () {
      const data = new Uint8Array([
        ...new Uint8Array(20),
        0xff,
        0x51,
        0xff,
        0x99,
        ...new Uint8Array(50),
        ...Uint8Array.fromBase64(GRAY_JPX),
      ]);
      expect(JpxImage.parseImageProperties(new Stream(data))).toEqual(
        jasmine.objectContaining({
          width: 8,
          height: 4,
          componentsCount: 1,
          decompositionLevels: 1,
        })
      );
    });

    it("should not average palette indices or non-premultiplied colors", async function () {
      const indexed = [
        Name.get("Indexed"),
        Name.get("DeviceGray"),
        2,
        new Stream(new Uint8Array([0, 100, 200])),
      ];
      const gray = Name.get("DeviceGray");
      // The image has to be reduced to fit the canvas limit.
      const smallCanvas = new ImageResizer({ canvasMaxAreaInBytes: 8 * 4 });

      for (const [entries, width] of [
        [{ ColorSpace: gray }, 4],
        [{ ColorSpace: indexed }, 8],
        [{ SMaskInData: 1 }, 8],
        [{ SMaskInData: 2 }, 4],
      ]) {
        const targetSize = { width: 4, height: 2 };
        const image = await buildImage(xref, createJpx(GRAY_JPX, entries), {
          targetSize,
        });
        expect(image.width).withContext(Object.keys(entries)).toEqual(width);
        expect(image.reducedRatio).toEqual(width === 8 ? 0 : 1);

        const { imageResizer } = xref.pdfManager;
        xref.pdfManager.imageResizer = smallCanvas;
        const large = await buildImage(xref, createJpx(GRAY_JPX, entries));
        xref.pdfManager.imageResizer = imageResizer;
        expect(large.width).withContext(Object.keys(entries)).toEqual(width);
      }
    });
  });

  describe("PDFImage._fillDownscaledRgba", function () {
    it("should ignore the colors of the transparent pixels", async function () {
      // Transparent red (or matte white) alternates with opaque blue.
      for (const [transparent, matte] of [
        [[255, 0, 0], null],
        [
          [255, 255, 255],
          [1, 1, 1],
        ],
      ]) {
        // prettier-ignore
        const data = new Uint8Array([
          ...transparent, 0, 0, 255,
          ...transparent, 0, 0, 255,
        ]);
        const image = await createImage({
          width: 4,
          height: 1,
          data,
          smask: createSMask({
            width: 4,
            height: 1,
            data: new Uint8Array([0, 255, 0, 255]),
            matte,
          }),
        });
        const dest = new Uint8ClampedArray(2 * 4);
        await image._fillDownscaledRgba(dest, 2, 1);

        expect(dest)
          .withContext(`Matte: ${matte}`)
          .toEqual(new Uint8ClampedArray([0, 0, 255, 128, 0, 0, 255, 128]));
      }
    });

    it("should undo the /Matte pre-blending of partially transparent pixels", async function () {
      // Blue (alpha 51) and green (alpha 204), preblended with magenta.
      // prettier-ignore
      const data = new Uint8Array([
        204, 0, 255,
        51, 204, 51,
      ]);
      const image = await createImage({
        width: 2,
        height: 1,
        data,
        smask: createSMask({
          width: 2,
          height: 1,
          data: new Uint8Array([51, 204]),
          matte: [1, 0, 1],
        }),
      });
      const dest = new Uint8ClampedArray(4);
      await image._fillDownscaledRgba(dest, 1, 1);

      // Weighted RGB: (0, 255 * 204, 255 * 51) / (51 + 204).
      expect(dest).toEqual(new Uint8ClampedArray([0, 204, 51, 128]));
    });

    it("should average a 1 bpc /SMask larger than the image", async function () {
      // Mask rows 1100 and 1000: the left 2x2 block is 3/4 opaque, the right 0.
      const image = await createImage({
        width: 1,
        height: 1,
        data: new Uint8Array([0, 255, 0]),
        smask: createSMask({
          width: 4,
          height: 2,
          bpc: 1,
          data: new Uint8Array([0xc0, 0x80]),
        }),
      });
      const dest = new Uint8ClampedArray(2 * 4);
      await image._fillDownscaledRgba(dest, 2, 1);

      expect(dest).toEqual(new Uint8ClampedArray([0, 255, 0, 191, 0, 0, 0, 0]));
    });

    it("should use the inverted /Mask samples as opacity", async function () {
      // With the default /Decode, a /Mask sample of 1 is transparent.
      const image = await createImage({
        width: 1,
        height: 1,
        data: new Uint8Array([255, 0, 0]),
        mask: createStream(new Uint8Array([0x40]), {
          Width: 2,
          Height: 1,
          ImageMask: true,
        }),
      });
      const dest = new Uint8ClampedArray(4);
      await image._fillDownscaledRgba(dest, 1, 1);

      expect(dest).toEqual(new Uint8ClampedArray([255, 0, 0, 128]));
    });

    it("should average the pixels of an opaque image", async function () {
      // prettier-ignore
      const data = new Uint8Array([
        0, 0, 0, 100, 50, 30, 200, 100, 60,
        0, 0, 0, 100, 50, 30, 200, 100, 60,
      ]);
      const image = await createImage({ width: 3, height: 2, data });
      const dest = new Uint8ClampedArray(2 * 4);
      await image._fillDownscaledRgba(dest, 2, 1);

      // Rounded-down block boundaries group columns as [0] and [1, 2].
      expect(dest).toEqual(
        new Uint8ClampedArray([0, 0, 0, 255, 150, 75, 45, 255])
      );
    });

    it("should average palette colors with non-integer scaling ratios", async function () {
      const image = await createImage({
        width: 5,
        height: 3,
        // prettier-ignore
        data: new Uint8Array([
          0, 1, 2, 0, 1,
          2, 2, 0, 1, 2,
          1, 0, 2, 2, 1,
        ]),
        colorSpace: [
          Name.get("Indexed"),
          Name.get("DeviceRGB"),
          2,
          new Stream(new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255])),
        ],
      });
      const dest = new Uint8ClampedArray(2 * 2 * 4);
      await image._fillDownscaledRgba(dest, 2, 2);

      // Average RGB colors over blocks of sizes 2x1, 3x1, 2x2 and 3x2.
      // prettier-ignore
      expect(dest).toEqual(new Uint8ClampedArray([
        128, 128, 0, 255, 85, 85, 85, 255,
        64, 64, 128, 255, 42, 85, 128, 255,
      ]));
    });

    it("should decode packed grayscale samples before averaging", async function () {
      const image = await createImage({
        width: 4,
        height: 2,
        data: new Uint8Array([0xc0, 0x80]),
        colorSpace: Name.get("DeviceGray"),
        bpc: 1,
        decode: [1, 0],
      });
      const dest = new Uint8ClampedArray(2 * 4);
      await image._fillDownscaledRgba(dest, 2, 1);

      // The decoded rows are 0011 and 0111.
      expect(dest).toEqual(
        new Uint8ClampedArray([64, 64, 64, 255, 255, 255, 255, 255])
      );
    });
  });
});
