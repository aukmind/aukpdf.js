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

import { AbortException, isNodeJS } from "../../src/shared/util.js";
import { PDFNodeStream } from "../../src/display/node_stream.js";

// Ensure that these tests only run in Node.js environments.
if (!isNodeJS) {
  throw new Error(
    'The "node_stream" unit-tests can only be run in Node.js environments.'
  );
}

describe("node_stream", function () {
  const url = process.getBuiltinModule("url");
  const cwdURL = url.pathToFileURL(process.cwd()) + "/";
  const pdf = new URL("./test/pdfs/tracemonkey.pdf", cwdURL);
  const pdfLength = 1016315;

  it("read filesystem pdf files", async function () {
    const stream = new PDFNodeStream({
      url: pdf,
      rangeChunkSize: 65536,
      disableStream: true,
      disableRange: true,
    });

    const fullReader = stream.getFullReader();

    let isStreamingSupported, isRangeSupported;
    const promise = fullReader.headersReady.then(() => {
      isStreamingSupported = fullReader.isStreamingSupported;
      isRangeSupported = fullReader.isRangeSupported;
    });

    let len = 0;
    const read = function () {
      return fullReader.read().then(function (result) {
        if (result.done) {
          return undefined;
        }
        len += result.value.byteLength;
        return read();
      });
    };

    await Promise.all([read(), promise]);

    expect(isStreamingSupported).toBeFalse();
    expect(isRangeSupported).toBeFalse();
    expect(len).toEqual(pdfLength);
  });

  it("read custom ranges for filesystem urls", async function () {
    const rangeSize = 32768;
    const stream = new PDFNodeStream({
      url: pdf,
      length: pdfLength,
      rangeChunkSize: rangeSize,
      disableStream: true,
      disableRange: false,
    });

    const fullReader = stream.getFullReader();

    let isStreamingSupported, isRangeSupported, fullReaderCancelled;
    const promise = fullReader.headersReady.then(function () {
      isStreamingSupported = fullReader.isStreamingSupported;
      isRangeSupported = fullReader.isRangeSupported;
      // we shall be able to close the full reader without issues
      fullReader.cancel(new AbortException("Don't need fullReader."));
      fullReaderCancelled = true;
    });

    // Skipping fullReader results, requesting something from the PDF end.
    const tailSize = pdfLength % rangeSize || rangeSize;

    const range1Reader = stream.getRangeReader(
      pdfLength - tailSize - rangeSize,
      pdfLength - tailSize
    );
    const range2Reader = stream.getRangeReader(pdfLength - tailSize, pdfLength);

    const result1 = { value: 0 },
      result2 = { value: 0 };
    const read = (reader, lenResult) =>
      reader.read().then(function (result) {
        if (result.done) {
          return undefined;
        }
        lenResult.value += result.value.byteLength;
        return read(reader, lenResult);
      });

    await Promise.all([
      read(range1Reader, result1),
      read(range2Reader, result2),
      promise,
    ]);

    expect(result1.value).toEqual(rangeSize);
    expect(result2.value).toEqual(tailSize);
    expect(stream._rangeReaders.size).toEqual(0);
    expect(isStreamingSupported).toBeFalse();
    expect(isRangeSupported).toBeTrue();
    expect(fullReaderCancelled).toBeTrue();
  });

  it("read filesystem pdf files (smaller than two range requests)", async function () {
    const smallPdf = new URL("./test/pdfs/empty.pdf", cwdURL);
    const smallLength = 4920;

    const stream = new PDFNodeStream({
      url: smallPdf,
      rangeChunkSize: 65536,
      disableStream: true,
      disableRange: false,
    });

    const fullReader = stream.getFullReader();

    let isStreamingSupported, isRangeSupported;
    const promise = fullReader.headersReady.then(() => {
      isStreamingSupported = fullReader.isStreamingSupported;
      isRangeSupported = fullReader.isRangeSupported;
    });

    let len = 0;
    const read = function () {
      return fullReader.read().then(function (result) {
        if (result.done) {
          return undefined;
        }
        len += result.value.byteLength;
        return read();
      });
    };

    await Promise.all([read(), promise]);

    expect(isStreamingSupported).toBeFalse();
    expect(isRangeSupported).toBeFalse();
    expect(len).toEqual(smallLength);
  });

  it("gets the size of the file behind a symbolic link", async function () {
    const fs = process.getBuiltinModule("fs");
    const link = new URL("./build/tracemonkey_link.pdf", cwdURL);
    fs.rmSync(link, { force: true });
    fs.symlinkSync(url.fileURLToPath(pdf), link);

    try {
      const stream = new PDFNodeStream({
        url: link,
        rangeChunkSize: 65536,
        disableStream: true,
        disableRange: false,
      });
      const fullReader = stream.getFullReader();
      await fullReader.headersReady;

      expect(fullReader.contentLength).toEqual(pdfLength);
      expect(fullReader.isRangeSupported).toBeTrue();
    } finally {
      fs.rmSync(link);
    }
  });

  it("cancel after a failed read doesn't cause an unhandled rejection", async function () {
    // We point the stream at a directory instead of at a PDF file on purpose.
    // Opening a directory succeeds, but reading from it fails (with EISDIR),
    // so both the full reader and the range reader end up with an errored
    // stream.
    const stream = new PDFNodeStream({
      url: new URL("./test/pdfs/", cwdURL),
      rangeChunkSize: 65536,
      disableStream: false,
      disableRange: false,
    });

    const fullReader = stream.getFullReader();
    const rangeReader = stream.getRangeReader(0, 65536);
    await expectAsync(fullReader.read()).toBeRejected();
    await expectAsync(rangeReader.read()).toBeRejected();

    fullReader.cancel(new AbortException("Don't need fullReader."));
    rangeReader.cancel(new AbortException("Don't need rangeReader."));
    // Allow any unhandled rejections to be reported.
    await new Promise(resolve => {
      setTimeout(resolve, 0);
    });
  });
});
