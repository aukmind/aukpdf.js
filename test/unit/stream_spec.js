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

import { isNodeJS, stringToBytes } from "../../src/shared/util.js";
import { Stream, StringStream } from "../../src/core/stream.js";
import { Ascii85Stream } from "../../src/core/ascii_85_stream.js";
import { AsciiHexStream } from "../../src/core/ascii_hex_stream.js";
import { BrotliStream } from "../../src/core/brotli_stream.js";
import { ChunkedStreamManager } from "../../src/core/chunked_stream.js";
import { createImage } from "../../src/core/editor/pdf_images.js";
import { Dict } from "../../src/core/primitives.js";
import { FlateStream } from "../../src/core/flate_stream.js";
import { LZWStream } from "../../src/core/lzw_stream.js";
import { PredictorStream } from "../../src/core/predictor_stream.js";
import { RunLengthStream } from "../../src/core/run_length_stream.js";
import { StreamsSequenceStream } from "../../src/core/decode_stream.js";

describe("stream", function () {
  describe("ChunkedStreamManager", function () {
    let responses, pdfStream, manager;

    beforeEach(function () {
      responses = [];
      pdfStream = {
        getRangeReader() {
          const values = [responses.shift().buffer];
          return {
            read: async () => ({ value: values[0], done: !values.shift() }),
          };
        },
      };
      manager = new ChunkedStreamManager(pdfStream, {
        length: 20,
        rangeChunkSize: 10,
        disableAutoFetch: true,
        msgHandler: { send() {} },
      });
    });

    it("rejects all requests waiting for an invalid range response, and allows new ones (issue 4233)", async function () {
      responses.push(new Uint8Array(3), new Uint8Array(10).fill(7));
      const message =
        "Invalid range response: expected 10 bytes, but got 3 bytes.";

      const promises = [manager.requestRange(0, 5), manager.requestRange(2, 8)];
      await expectAsync(promises[0]).toBeRejectedWithError(message);
      await expectAsync(promises[1]).toBeRejectedWithError(message);

      await manager.requestRange(0, 5);
      expect(manager.getStream().getByte()).toEqual(7);
    });

    it("waits for the streamed data when a range is invalid", async function () {
      pdfStream._fullReader = { isStreamingSupported: true };
      responses.push(new Uint8Array(3));

      const promise = manager.requestAllChunks();
      await expectAsync(manager.requestRange(0, 5)).toBePending();
      manager.onReceiveData({ chunk: new Uint8Array(20).buffer });
      expect((await promise).isDataLoaded).toBeTrue();
    });

    it("keeps a short range response while streaming", async function () {
      pdfStream._fullReader = { isStreamingSupported: true };
      responses.push(new Uint8Array(10).fill(7));

      const promise = manager.requestRange(0, 20);
      await expectAsync(manager.requestRange(0, 5)).toBeResolved();
      manager.onReceiveData({ chunk: new Uint8Array(20).buffer });
      await expectAsync(promise).toBeResolved();
    });

    it("rejects an empty range response", async function () {
      responses.push(new Uint8Array(0));
      await expectAsync(manager.requestRange(0, 5)).toBeRejectedWithError(
        "Invalid range response: expected 10 bytes, but got 0 bytes."
      );
    });

    it("doesn't ask for data after the end of the file", async function () {
      responses.push(new Uint8Array(20));
      await manager.requestRange(0, 20);
      // In the first chunk after the last one.
      const stream = manager.getStream().makeSubStream(25);
      expect(stream.getByte()).toEqual(-1);
    });

    it("rejects the request for the whole file when a range is invalid", async function () {
      responses.push(new Uint8Array(3), new Uint8Array(20).fill(7));

      await expectAsync(manager.requestAllChunks()).toBeRejected();
      const stream = await manager.requestAllChunks();
      expect(stream.isDataLoaded).toBeTrue();
    });
  });

  describe("Stream", function () {
    it("should read nothing for a length of 0", function () {
      const stream = new StringStream("ABCDEF");
      expect(stream.getString(0)).toEqual("");
      stream.skip(0);
      expect(stream.getString(2)).toEqual("AB");
      stream.skip();
      expect(stream.getString()).toEqual("DEF");
    });

    it("should clone the bytes of a subarray", function () {
      const bytes = new Uint8Array([1, 2, 3, 4, 5, 6]).subarray(3);
      const stream = new Stream(bytes);
      expect(stream.clone().getBytes()).toEqual(bytes);
      expect(stream.makeSubStream(1, 2).getBytes()).toEqual(
        new Uint8Array([5, 6])
      );
    });

    it("should be empty with a length of 0", function () {
      const stream = new Stream(new Uint8Array(512), 0, 0);
      expect(stream.isEmpty).toBeTrue();
      expect(stream.clone().getBytes().length).toEqual(0);
    });
  });

  describe("Ascii85Stream", function () {
    it("should skip all PDF white space", function () {
      const stream = new Ascii85Stream(
        new StringStream('\x0087cUR\x00D]\x0ci,"~>')
      );
      expect(stream.getString()).toEqual("Hello Wo");
    });
  });

  describe("AsciiHexStream", function () {
    it("should keep the last digit without an end marker", function () {
      for (const end of ["", ">"]) {
        const stream = new AsciiHexStream(new StringStream("4142434" + end));
        expect(stream.getString()).toEqual("ABC@");
      }
      // The pending digit doesn't fit in the filled buffer.
      const stream = new AsciiHexStream(new StringStream("4".repeat(1025)));
      expect(stream.getString()).toEqual("D".repeat(512) + "@");
    });
  });

  describe("RunLengthStream", function () {
    it("should not pad a truncated copy", function () {
      const stream = new RunLengthStream(new StringStream("\x09AB"));
      expect(stream.getString()).toEqual("AB");
    });

    it("should tell if all of the bytes have the same value", function () {
      const check = (data, length) =>
        new RunLengthStream(new StringStream(data)).isUniform(0xff, length);

      // A run of 128 bytes, a copy of 2 bytes and the end of the data.
      const data = "\x81\xff\x01\xff\xff\x80";
      expect(check(data, 130)).toEqual(true);
      expect(check(data, 131)).toEqual(false);
      expect(check("\x81\xff\x01\xff\xfe\x80", 130)).toEqual(false);
      expect(check("\x81\xff\x81\x00\x80", 256)).toEqual(false);
      expect(check("\x81\xff\x05\xff", 130)).toEqual(false);

      // The data can still be decoded.
      const stream = new RunLengthStream(new StringStream(data));
      stream.isUniform(0xff, 130);
      expect(stream.getBytes()).toEqual(new Uint8Array(130).fill(0xff));
    });
  });

  describe("LZWStream", function () {
    it("should not pad data without an end-of-data code", function () {
      // The 9-bit codes 256, 65, 66.
      const bytes = new Uint8Array([0x80, 0x10, 0x48, 0x40]);
      const stream = new LZWStream(new Stream(bytes), 0, 1);
      expect(stream.getString()).toEqual("AB");
    });
  });

  describe("BrotliStream", function () {
    const input = [
      27, 26, 0, 248, 141, 212, 78, 249, 195, 140, 170, 145, 208, 216, 222, 52,
      72, 8, 75, 153, 82, 100, 159, 72, 32, 184, 14, 9,
    ];
    const expected = "Hello, hello, hello, hello!";

    it("should accept extra bytes after the end of the data", function () {
      const bytes = new Uint8Array([...input, 0x0d, 0x0a]);
      const stream = new BrotliStream(new Stream(bytes));
      expect(stream.getString()).toEqual(expected);
    });

    it("should be readable again after an async read", async function () {
      // Not all browsers support "brotli" here.
      const bytes = stringToBytes(expected);
      spyOn(globalThis, "DecompressionStream").and.returnValue(
        new TransformStream({
          transform() {},
          flush(controller) {
            controller.enqueue(bytes);
          },
        })
      );
      const stream = new BrotliStream(new Stream(new Uint8Array(input)));
      expect(await stream.asyncGetBytes()).toEqual(bytes);
      stream.reset();
      expect(stream.getString()).toEqual(expected);
    });
  });

  describe("FlateStream", function () {
    // Stored, fixed Huffman, and dynamic Huffman blocks.
    const input = new Uint8Array([
      120, 156, 0, 17, 0, 238, 255, 113, 32, 49, 32, 48, 32, 48, 32, 49, 32, 48,
      32, 48, 32, 99, 109, 10, 114, 10, 81, 208, 119, 51, 84, 48, 52, 82, 8, 73,
      83, 48, 52, 0, 161, 144, 20, 5, 141, 180, 204, 138, 212, 20, 77, 133, 144,
      44, 5, 215, 16, 46, 39, 34, 212, 0, 0, 0, 0, 255, 255, 93, 204, 49, 10,
      128, 48, 12, 5, 208, 221, 83, 252, 81, 39, 147, 182, 36, 117, 45, 232, 46,
      228, 8, 42, 40, 226, 253, 71, 171, 34, 133, 238, 143, 151, 12, 253, 196,
      136, 176, 13, 76, 80, 34, 216, 130, 246, 220, 175, 21, 212, 193, 14, 140,
      214, 164, 15, 13, 47, 82, 72, 212, 130, 184, 66, 57, 201, 202, 5, 136,
      134, 162, 92, 173, 248, 81, 158, 33, 194, 69, 249, 95, 205, 205, 13, 90,
      211, 56, 58,
    ]);
    const expected =
      "q 1 0 0 1 0 0 cm\n" +
      "BT /F1 12 Tf 10 10 Td (fixed) Tj ET\n".repeat(2) +
      "BT /F1 8 Tf 10 700 Td (line 0) Tj ET\n" +
      "BT /F1 9 Tf 17 687 Td (line 1) Tj ET\n" +
      "BT /F1 10 Tf 24 674 Td (line 2) Tj ET\n" +
      "BT /F1 11 Tf 31 661 Td (line 3) Tj ET\n" +
      "Q\n";

    it("should decode a truncated stream up to the cut", function () {
      for (const [length, decodedLength] of [
        [13, 6],
        [45, 40],
        [80, 89],
        [140, 193],
        [input.length, expected.length],
      ]) {
        const flate = new FlateStream(new Stream(input.subarray(0, length)));
        expect(flate.getString()).toEqual(expected.substring(0, decodedLength));
      }
    });

    it("should stop at a reference before the start of the data", function () {
      // "ab", 3 bytes copied from 4 bytes back, "cd".
      const flate = new FlateStream(
        new Stream(new Uint8Array([120, 156, 75, 76, 2, 226, 228, 20, 0]))
      );
      expect(flate.getString()).toEqual("ab");
    });

    it("should stop at an invalid distance code", function () {
      // "ab", 3 bytes copied with the distance code 30, "cd".
      const flate = new FlateStream(
        new Stream(
          new Uint8Array([
            120, 1, 13, 254, 129, 0, 0, 0, 0, 131, 48, 176, 246, 223, 159, 225,
            141, 100, 196, 221, 1,
          ])
        )
      );
      expect(flate.getString()).toEqual("ab");
    });

    it("should stop at an invalid length code", function () {
      // "ab", the length code 286 with the distance code 0, "cd".
      const flate = new FlateStream(
        new Stream(new Uint8Array([120, 156, 75, 76, 26, 3, 201, 41, 0]))
      );
      expect(flate.getString()).toEqual("ab");
    });

    it("should decode a stored block after a short end-of-block code", function () {
      // The end-of-block code has 2 bits, the longest code 14.
      const flate = new FlateStream(
        new Stream(
          new Uint8Array([
            120, 1, 4, 224, 129, 129, 36, 73, 146, 36, 73, 192, 70, 162, 230,
            145, 213, 179, 7, 193, 63, 254, 120, 48, 129, 2, 11, 0, 244, 255,
            72, 69, 76, 76, 79, 32, 87, 79, 82, 76, 68, 36, 86, 4, 98,
          ])
        )
      );
      expect(flate.getString()).toEqual("AAAAAHELLO WORLD");
    });

    it("should decode a truncated stream after native decompression fails", async function () {
      const flate = new FlateStream(new Stream(input.subarray(0, 110)));
      const decoded = stringToBytes(expected.substring(0, 107));
      expect(await flate.getImageData(1000)).toEqual(decoded);
      flate.reset();
      expect(await flate.getImageData(1000)).toEqual(decoded);
    });

    it("should decode a truncated stream in a filter chain", async function () {
      // Two stored blocks, no Adler-32 checksum.
      const block = (data, final) => [
        final ? 1 : 0,
        data.length,
        0,
        ~data.length & 0xff,
        0xff,
        ...data,
      ];
      const stored = new Uint8Array([
        120,
        1,
        ...block(input.subarray(0, 55), false),
        ...block(input.subarray(55, 110), true),
      ]);
      const flate = new FlateStream(new FlateStream(new Stream(stored)));
      expect(await flate.asyncGetBytes()).toBeNull();
      expect(flate.getString()).toEqual(expected.substring(0, 107));
    });

    describe("with DecompressionStream", function () {
      async function deflate(data) {
        const { readable, writable } = new CompressionStream("deflate");
        const writer = writable.getWriter();
        writer.write(data);
        writer.close();
        return new Response(readable).bytes();
      }

      const data = new Uint8Array(100000);
      for (let i = 0; i < data.length; i++) {
        data[i] = (i * 7) ^ (i >> 9);
      }
      let compressed;

      beforeAll(async function () {
        compressed = await deflate(data);
      });

      it("should decode a large stream", async function () {
        const flate = new FlateStream(new Stream(compressed));
        expect(await flate.asyncGetBytes()).toEqual(data);
      });

      it("should be readable again after native decompression", async function () {
        for (const bytes of [compressed, await deflate(compressed)]) {
          let flate = new FlateStream(new Stream(bytes));
          if (bytes !== compressed) {
            flate = new FlateStream(flate);
          }
          expect(await flate.asyncGetBytes()).toEqual(data);
          expect(flate.getBytes()).toEqual(data);
          flate.reset();
          expect(await flate.asyncGetBytes()).toEqual(data);
        }
      });

      it("should keep the original stream when native decompression fails", async function () {
        const bytes = compressed.subarray(0, -100);
        const flate = new FlateStream(new Stream(bytes));
        expect(await flate.asyncGetBytes()).toBeNull();

        const original = flate.getOriginalStream();
        original.reset();
        expect(original.getBytes()).toEqual(bytes);
      });

      it("should decode an image stream, whatever its expected length", async function () {
        for (const length of [data.length, 1000, 2 * data.length]) {
          const flate = new FlateStream(new Stream(compressed));
          expect(await flate.getImageData(length)).toEqual(
            data.subarray(0, length)
          );
        }
      });

      it("should decode an empty stream", async function () {
        // Empty stored blocks, to get above the async length threshold.
        const emptyBlock = final => [final ? 1 : 0, 0, 0, 0xff, 0xff];
        const adler32 = [0, 0, 0, 1];
        const empty = new Uint8Array([
          120,
          1,
          ...Array(256).fill(emptyBlock(false)).flat(),
          ...emptyBlock(true),
          ...adler32,
        ]);
        const flate = new FlateStream(new Stream(empty));
        expect(await flate.asyncGetBytes()).toEqual(new Uint8Array(0));
        expect(flate.isAsync).toEqual(true);
      });

      it("should decode a small stream in JS and return its bytes", async function () {
        const small = data.subarray(0, 300);
        const flate = new FlateStream(new Stream(await deflate(small)));
        const spy = spyOn(
          flate,
          "asyncGetBytesFromDecompressionStream"
        ).and.callThrough();

        expect(flate.isAsync).toEqual(true);
        expect(await flate.asyncGetBytes()).toEqual(small);
        expect(await flate.asyncGetBytes()).toEqual(small);
        expect(spy).not.toHaveBeenCalled();
      });

      it("should choose a decoder for a small image stream and reuse it", async function () {
        const zeros = new Uint8Array(100000);
        const compressedZeros = await deflate(zeros);
        expect(compressedZeros.length).toBeLessThan(1024);

        for (const lengths of [
          [zeros.length, 1000],
          [1000, zeros.length],
        ]) {
          const flate = new FlateStream(new Stream(compressedZeros));
          const spy = spyOn(
            flate,
            "asyncGetBytesFromDecompressionStream"
          ).and.callThrough();
          for (const length of lengths) {
            flate.reset();
            expect(await flate.getImageData(length)).toEqual(
              zeros.subarray(0, length)
            );
          }
          expect(spy).toHaveBeenCalledTimes(
            lengths[0] === zeros.length ? lengths.length : 0
          );
        }
      });
    });
  });

  describe("StreamsSequenceStream", function () {
    it("should separate the streams with a new line", function () {
      const stream = new StreamsSequenceStream(
        ["(Hello) T", "BT % comment", "ET"].map(s => new StringStream(s))
      );
      expect(stream.getString()).toEqual("(Hello) T\nBT % comment\nET\n");
    });
  });

  describe("PredictorStream", function () {
    it("should decode simple predictor data", function () {
      const dict = new Dict();
      dict.set("Predictor", 12);
      dict.set("Colors", 1);
      dict.set("BitsPerComponent", 8);
      dict.set("Columns", 2);

      const input = new Stream(
        new Uint8Array([2, 100, 3, 2, 1, 255, 2, 1, 255]),
        0,
        9,
        dict
      );
      const predictor = new PredictorStream(input, /* length = */ 9, dict);
      const result = predictor.getBytes(6);

      expect(result).toEqual(new Uint8Array([100, 3, 101, 2, 102, 1]));
    });

    it("should not pad truncated rows", function () {
      for (const [predictor, bytes, expected] of [
        [2, [1, 2, 3], [1, 2, 3]],
        [12, [2, 1, 2, 3], [1, 2, 3]],
      ]) {
        const dict = new Dict();
        dict.set("Predictor", predictor);
        dict.set("Colors", 2 ** 25);
        dict.set("BitsPerComponent", 8);
        dict.set("Columns", 1);

        const input = new Stream(new Uint8Array(bytes), 0, bytes.length, dict);
        const stream = new PredictorStream(input, bytes.length, dict);
        expect(stream.getBytes()).toEqual(new Uint8Array(expected));
      }
    });

    it("should keep a row with an unknown tag", function () {
      const dict = new Dict();
      dict.set("Predictor", 12);
      dict.set("Columns", 2);

      const input = new Stream(new Uint8Array([0, 1, 2, 9, 3, 4, 2, 1, 1]));
      const stream = new PredictorStream(input, /* length = */ 9, dict);
      expect(stream.getBytes()).toEqual(new Uint8Array([1, 2, 3, 4, 4, 5]));
    });

    it("should not allocate the size of a row before reading it", function () {
      const dict = new Dict();
      dict.set("Predictor", 12);
      dict.set("Columns", 2 ** 28 - 1);

      const input = new RunLengthStream(new StringStream("\x03\x00ABC\x80"));
      const stream = new PredictorStream(input, /* length = */ 6, dict);
      expect(stream.getString()).toEqual("ABC");
      expect(input.buffer.length).toBeLessThan(1024);
    });

    it("should decode the FlateDecode stream produced by createImage", async function () {
      if (isNodeJS) {
        pending("OffscreenCanvas is not supported in Node.js.");
      }
      const width = 2;
      const height = 2;
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      const source = new Uint8ClampedArray([
        255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255,
      ]);
      ctx.putImageData(new ImageData(source, width, height), 0, 0);
      const bitmap = canvas.transferToImageBitmap();
      const { imageStream } = await createImage(bitmap, /* xref = */ null, {
        closeBitmap: true,
      });

      expect(imageStream.dict.get("Filter").name).toEqual("FlateDecode");
      const flate = new FlateStream(imageStream, imageStream.length);
      const predictor = new PredictorStream(
        flate,
        imageStream.length,
        imageStream.dict.get("DecodeParms")
      );
      const decoded = predictor.getBytes(width * height * 3);
      const expected = new Uint8Array(width * height * 3);
      for (let i = 0, j = 0; i < source.length; i += 4, j += 3) {
        expected[j] = source[i];
        expected[j + 1] = source[i + 1];
        expected[j + 2] = source[i + 2];
      }
      expect(decoded).toEqual(expected);
    });
  });
});
