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
  AbortException,
  AnnotationEditorType,
  AnnotationMode,
  AnnotationType,
  bytesToString,
  DrawOPS,
  FeatureTest,
  ImageKind,
  InvalidPDFException,
  isNodeJS,
  OPS,
  PasswordException,
  PasswordResponses,
  PermissionFlag,
  ResponseException,
  stringToBytes,
  UnknownErrorException,
} from "../../src/shared/util.js";
import {
  assemblePdf,
  buildGetDocumentParams,
  buildPdfWithFont,
  buildSinglePagePdf,
  buildTextPdf,
  buildToUnicodeTextPdf,
  buildVerticalTextPdf,
  CMAP_URL,
  countInflated,
  countMarker,
  DefaultBinaryDataFactory,
  DefaultFileReaderFactory,
  getCrossOriginHostname,
  ICC_URL,
  STANDARD_FONT_DATA_URL,
  streamObject,
  TEST_PDFS_PATH,
  TestPdfsServer,
  WASM_URL,
} from "./test_utils.js";
import {
  getDocument,
  PDFDataRangeTransport,
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  PDFWorker,
  RenderTask,
} from "../../src/display/api.js";
import {
  getWorkerSrc,
  isSameOrigin,
  StatTimer,
} from "../../src/display/api_utils.js";
import { Lexer, Parser } from "../../src/core/parser.js";
import { AutoPrintRegExp } from "../../web/ui_utils.js";
import { CipherTransformFactory } from "../../src/core/crypto.js";
import { DOMCanvasFactory } from "../../src/display/dom_canvas_factory.js";
import { fetchData as fetchDataDOM } from "../../src/display/dom_utils.js";
import { FontTestData } from "./font_test_utils.js";
import { GlobalImageCache } from "../../src/core/image_utils.js";
import { GlobalWorkerOptions } from "../../src/display/worker_options.js";
import { MessageHandler } from "../../src/shared/message_handler.js";
import { Metadata } from "../../src/display/metadata.js";
import { OperatorBBoxes } from "../../src/display/operator_bboxes.js";
import { PageViewport } from "../../src/display/page_viewport.js";
import { RenderingCancelledException } from "../../src/display/display_utils.js";
import { StringStream } from "../../src/core/stream.js";
import { stringToUTF16HexString } from "../../src/core/string_utils.js";
import { WorkerMessageHandler } from "../../src/core/worker.js";

const RENDERER_SRC = "../../build/generic/build/pdf.renderer.mjs";
const WORKER_SRC = "../../build/generic/build/pdf.worker.mjs";

describe("api", function () {
  const basicApiFileName = "basicapi.pdf";
  const basicApiFileLength = 105779; // bytes
  const basicApiGetDocumentParams = buildGetDocumentParams(basicApiFileName);
  const tracemonkeyFileName = "tracemonkey.pdf";
  const tracemonkeyGetDocumentParams =
    buildGetDocumentParams(tracemonkeyFileName);

  beforeAll(async function () {
    await TestPdfsServer.ensureStarted();
  });

  afterAll(async function () {
    await TestPdfsServer.ensureStopped();
  });

  function waitSome(callback) {
    const WAIT_TIMEOUT = 10;
    setTimeout(function () {
      callback();
    }, WAIT_TIMEOUT);
  }

  function mergeText(items) {
    return items
      .map(chunk => (chunk.str ?? "") + (chunk.hasEOL ? "\n" : ""))
      .join("");
  }

  function buildSharedImageResourcePdf() {
    return buildSinglePagePdf(
      "/MediaBox [0 0 10 10] " +
        "/Resources << /XObject << /Im0 4 0 R /Im1 4 0 R >> >> " +
        "/Contents 5 0 R",
      [
        streamObject(
          "FF0000>",
          "/Type /XObject /Subtype /Image /Width 1 /Height 1 " +
            "/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode"
        ),
        streamObject("q 10 0 0 10 0 0 cm /Im0 Do Q"),
      ]
    );
  }

  function buildGeneratedAppearancePdf(pageContents = null) {
    pageContents ??= [
      [
        "/NonStruct <</MCID 0>> BDC",
        "/Artifact BMC",
        "/Span MP",
        "/Span <</ActualText (source)>> DP",
        "q",
        "1 0 0 -1 0 44 cm",
        "0 4 40 20 re W n",
        "BT /F1 10 Tf 1 0 0 -1 2 22 Tm (Generated appearance) Tj ET",
        "BT /F1 10 Tf [(Array) 0.123456789012345 (operand)] TJ ET",
        "Q",
        "EMC",
        "EMC",
      ].join("\n"),
    ];
    const kids = pageContents.map((_, i) => `${2 * i + 4} 0 R`).join(" ");
    const objects = [
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      `2 0 obj\n<< /Type /Pages /Kids [${kids}] ` +
        `/Count ${pageContents.length} >>\nendobj\n`,
      // Share one font object across all pages.
      "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ];
    for (const [i, content] of pageContents.entries()) {
      objects.push(
        `${2 * i + 4} 0 obj\n<< /Type /Page /Parent 2 0 R ` +
          "/MediaBox [0 0 72 72] /Resources << /Font << /F1 3 0 R >> >> " +
          `/Contents ${2 * i + 5} 0 R >>\nendobj\n`,
        `${2 * i + 5} 0 obj\n<< /Length ${content.length} >>\n` +
          `stream\n${content}\nendstream\nendobj\n`
      );
    }
    return assemblePdf(objects);
  }

  function actualTextEntry(text) {
    return `/ActualText <FEFF${stringToUTF16HexString(text)}>`;
  }

  function showActualText(text, operators) {
    return `/Span << ${actualTextEntry(text)} >> BDC ${operators} EMC`;
  }

  function buildHighlightAnnotation(rect) {
    const [x0, y0, x1, y1] = rect;
    return (
      `<< /Type /Annot /Subtype /Highlight /Rect [${rect.join(" ")}] ` +
      `/QuadPoints [${x0} ${y1} ${x1} ${y1} ${x0} ${y0} ${x1} ${y0}] >>`
    );
  }

  function buildEmptyPagePdf(numPages = 1) {
    // Object 0 is reserved, and objects 1 and 2 are the catalog and page tree.
    const pageRefs = Array.from({ length: numPages }, (_, i) => i + 3);
    const kids = pageRefs.map(ref => `${ref} 0 R`).join(" ");
    return assemblePdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${numPages} >>\nendobj\n`,
      ...pageRefs.map(
        ref =>
          `${ref} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n`
      ),
    ]);
  }

  function getNamedNodeInXML(node, path) {
    for (const component of path.split(".")) {
      if (!node.childNodes) {
        break;
      }
      for (const child of node.childNodes) {
        if (child.nodeName === component) {
          node = child;
          break;
        }
      }
    }
    return node;
  }

  async function getImageBlob(filename) {
    if (isNodeJS) {
      throw new Error("Not implemented.");
    }
    const TEST_IMAGES_PATH = "../images/";
    const url = new URL(TEST_IMAGES_PATH + filename, window.location).href;

    return fetchDataDOM(url, /* type = */ "blob");
  }

  async function getImageBitmap(filename) {
    const blob = await getImageBlob(filename);
    return createImageBitmap(blob);
  }

  describe("getDocument", function () {
    it("creates pdf doc from URL-string", async function () {
      const urlStr = TEST_PDFS_PATH + basicApiFileName;
      const loadingTask = getDocument({ url: urlStr });
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);
      const pdfDocument = await loadingTask.promise;

      expect(typeof urlStr).toEqual("string");
      expect(pdfDocument).toBeInstanceOf(PDFDocumentProxy);
      expect(pdfDocument.numPages).toEqual(3);

      await loadingTask.destroy();
    });

    it("creates pdf doc from URL-object", async function () {
      const urlObj = TestPdfsServer.resolveURL(basicApiFileName);

      const loadingTask = getDocument({ url: urlObj });
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);
      const pdfDocument = await loadingTask.promise;

      expect(urlObj).toBeInstanceOf(URL);
      expect(pdfDocument).toBeInstanceOf(PDFDocumentProxy);
      expect(pdfDocument.numPages).toEqual(3);

      // Ensure that the Fetch API was used to load the PDF document.
      expect(pdfDocument.getNetworkStreamName()).toEqual("PDFFetchStream");

      await loadingTask.destroy();
    });

    it("rejects when the range responses are empty", async function () {
      if (isNodeJS) {
        pending("The Fetch API isn't used in Node.js.");
      }
      spyOn(globalThis, "fetch").and.callFake(async (url, { headers }) =>
        headers.has("Range")
          ? new Response("", { status: 206 })
          : new Response(new Uint8Array(10), {
              headers: { "Accept-Ranges": "bytes", "Content-Length": 1000000 },
            })
      );
      const loadingTask = getDocument({
        url: TestPdfsServer.resolveURL(basicApiFileName),
        disableStream: true,
      });
      await expectAsync(loadingTask.promise).toBeRejectedWithError(
        /^Invalid range response: expected \d+ bytes, but got 0 bytes\.$/
      );
      await loadingTask.destroy();
    });

    it("asks again for the fields which failed to load", async function () {
      if (isNodeJS) {
        pending("The Fetch API isn't used in Node.js.");
      }
      const originalFetch = globalThis.fetch;
      let isOffline = false;
      spyOn(globalThis, "fetch").and.callFake((...args) =>
        isOffline
          ? Promise.reject(new TypeError("Simulated network error"))
          : originalFetch(...args)
      );
      const loadingTask = getDocument({
        url: TestPdfsServer.resolveURL("fields_order.pdf"),
        rangeChunkSize: 256,
        disableStream: true,
        disableAutoFetch: true,
        useWorkerFetch: false,
      });
      const pdfDoc = await loadingTask.promise;

      isOffline = true;
      await expectAsync(pdfDoc.getFieldObjects()).toBeRejected();

      isOffline = false;
      expect((await pdfDoc.getFieldObjects()).size).toEqual(6);

      await loadingTask.destroy();
    });

    it("asks again for what failed to load", async function () {
      if (isNodeJS) {
        pending("The Fetch API isn't used in Node.js.");
      }
      const originalFetch = globalThis.fetch;
      let isOffline = false;
      spyOn(globalThis, "fetch").and.callFake((...args) =>
        isOffline
          ? Promise.reject(new TypeError("Simulated network error"))
          : originalFetch(...args)
      );
      const loadingTask = getDocument({
        url: TestPdfsServer.resolveURL("tracemonkey.pdf"),
        rangeChunkSize: 4096,
        disableStream: true,
        disableAutoFetch: true,
        useWorkerFetch: false,
      });
      const pdfDoc = await loadingTask.promise;

      isOffline = true;
      await expectAsync(pdfDoc.getPage(10)).toBeRejected();

      isOffline = false;
      expect((await pdfDoc.getPage(10)).pageNumber).toEqual(10);

      const { messageHandler } = pdfDoc._transport;
      const sendSpy = spyOn(messageHandler, "sendWithPromise");
      sendSpy.and.rejectWith(new Error("Simulated error"));
      await expectAsync(pdfDoc.getMetadata()).toBeRejected();
      await expectAsync(pdfDoc.hasJSActions()).toBeRejected();

      sendSpy.and.callThrough();
      expect((await pdfDoc.getMetadata()).info.PDFFormatVersion).toEqual("1.4");
      expect(await pdfDoc.hasJSActions()).toBeFalse();

      await loadingTask.destroy();
    });

    it("doesn't keep the incomplete fields and annotations after a network error", async function () {
      if (isNodeJS) {
        pending("The Fetch API isn't used in Node.js.");
      }
      const originalFetch = globalThis.fetch;
      let numAllowed;
      spyOn(globalThis, "fetch").and.callFake((...args) =>
        numAllowed-- > 0
          ? originalFetch(...args)
          : Promise.reject(new TypeError("Simulated network error"))
      );
      const getFields = async pdfDoc => (await pdfDoc.getFieldObjects()).size;
      const getAnnotations = async pdfDoc =>
        (await (await pdfDoc.getPage(1)).getAnnotations()).length;

      for (const [getCount, expected] of [
        [getFields, 9],
        [getAnnotations, 9],
      ]) {
        let numFailures = 0;
        for (let i = 0; ; i++) {
          numAllowed = Infinity;
          const loadingTask = getDocument({
            url: TestPdfsServer.resolveURL("textfields.pdf"),
            rangeChunkSize: 512,
            disableStream: true,
            disableAutoFetch: true,
            useWorkerFetch: false,
          });
          const pdfDoc = await loadingTask.promise;
          await pdfDoc.getPage(1);

          numAllowed = i;
          await getCount(pdfDoc).catch(() => {});
          const hasFailed = numAllowed < 0;
          numAllowed = Infinity;
          expect(await getCount(pdfDoc))
            .withContext(`${getCount.name}, ${i} requests`)
            .toEqual(expected);
          await loadingTask.destroy();
          if (!hasFailed) {
            break;
          }
          numFailures++;
        }
        expect(numFailures).toBeGreaterThan(1);
      }
    });

    it("creates pdf doc from URL", async function () {
      const loadingTask = getDocument(basicApiGetDocumentParams);
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const progressReportedCapability = Promise.withResolvers();
      // Attach the callback that is used to report loading progress;
      // similarly to how viewer.js works.
      loadingTask.onProgress = function (progressData) {
        progressReportedCapability.resolve(progressData);
      };

      const [pdfDoc, progress] = await Promise.all([
        loadingTask.promise,
        progressReportedCapability.promise,
      ]);

      expect(pdfDoc).toBeInstanceOf(PDFDocumentProxy);
      expect(pdfDoc.loadingTask).toBe(loadingTask);

      expect(progress.loaded).toBeGreaterThanOrEqual(0);
      expect(progress.total).toEqual(basicApiFileLength);
      expect(progress.percent).toBeGreaterThanOrEqual(0);
      expect(progress.percent).toBeLessThanOrEqual(100);

      await loadingTask.destroy();
    });

    it("creates pdf doc from filesystem URL-string (in Node.js)", async function () {
      if (!isNodeJS) {
        pending("Testing Node.js functionality.");
      }
      const url = process.getBuiltinModule("url");
      const cwdURL = url.pathToFileURL(process.cwd()) + "/";
      const urlStr = new URL("./test/pdfs/basicapi.pdf", cwdURL).href;

      const loadingTask = getDocument({ url: urlStr });
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);
      const pdfDocument = await loadingTask.promise;

      expect(typeof urlStr).toEqual("string");
      expect(pdfDocument).toBeInstanceOf(PDFDocumentProxy);
      expect(pdfDocument.numPages).toEqual(3);

      // Ensure that Node.js streaming was used to load the PDF document.
      expect(pdfDocument.getNetworkStreamName()).toEqual("PDFNodeStream");

      await loadingTask.destroy();
    });

    it("creates pdf doc from URL and aborts before worker initialized", async function () {
      const loadingTask = getDocument(basicApiGetDocumentParams);
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);
      const destroyed = loadingTask.destroy();

      try {
        await loadingTask.promise;

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch {
        expect(true).toBeTrue();
        await destroyed;
      }
    });

    it("creates pdf doc from URL and aborts loading after worker initialized", async function () {
      const loadingTask = getDocument(basicApiGetDocumentParams);
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);
      // This can be somewhat random -- we cannot guarantee perfect
      // 'Terminate' message to the worker before/after setting up pdfManager.
      await loadingTask._worker.promise.then(() => loadingTask.destroy());
      await loadingTask.promise.catch(() => {});
    });

    it("creates pdf doc from TypedArray", async function () {
      const typedArrayPdf = await DefaultFileReaderFactory.fetch({
        path: TEST_PDFS_PATH + basicApiFileName,
      });

      // Sanity check to make sure that we fetched the entire PDF file.
      expect(typedArrayPdf).toBeInstanceOf(Uint8Array);
      expect(typedArrayPdf.length).toEqual(basicApiFileLength);

      const loadingTask = getDocument({ data: typedArrayPdf });
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const progressReportedCapability = Promise.withResolvers();
      loadingTask.onProgress = function (data) {
        progressReportedCapability.resolve(data);
      };

      const [pdfDoc, progress] = await Promise.all([
        loadingTask.promise,
        progressReportedCapability.promise,
      ]);

      expect(pdfDoc).toBeInstanceOf(PDFDocumentProxy);
      expect(pdfDoc.loadingTask).toBe(loadingTask);

      expect(progress.loaded).toEqual(basicApiFileLength);
      expect(progress.total).toEqual(basicApiFileLength);
      expect(progress.percent).toEqual(100);

      // Check that the TypedArray was transferred.
      expect(typedArrayPdf.length).toEqual(0);

      await loadingTask.destroy();
    });

    it("creates pdf doc from a DataView and from shared memory", async function () {
      const pdf = await DefaultFileReaderFactory.fetch({
        path: TEST_PDFS_PATH + basicApiFileName,
      });
      const padded = new Uint8Array(pdf.length + 20);
      padded.set(pdf, 10);
      const views = [new DataView(padded.buffer, 10, pdf.length)];

      // Only defined in cross-origin isolated pages, and in Node.js.
      if (typeof SharedArrayBuffer !== "undefined") {
        const shared = new Uint8Array(new SharedArrayBuffer(pdf.length));
        shared.set(pdf);
        views.push(shared);
      }

      for (const data of views) {
        const loadingTask = getDocument({ data });
        const pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(3);
        expect(data.byteLength).toEqual(pdf.length);
        await loadingTask.destroy();
      }
    });

    it("creates pdf doc from ArrayBuffer", async function () {
      const { buffer: arrayBufferPdf } = await DefaultFileReaderFactory.fetch({
        path: TEST_PDFS_PATH + basicApiFileName,
      });

      // Sanity check to make sure that we fetched the entire PDF file.
      expect(arrayBufferPdf).toBeInstanceOf(ArrayBuffer);
      expect(arrayBufferPdf.byteLength).toEqual(basicApiFileLength);

      const loadingTask = getDocument({ data: arrayBufferPdf });
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const progressReportedCapability = Promise.withResolvers();
      loadingTask.onProgress = function (data) {
        progressReportedCapability.resolve(data);
      };

      const data = await Promise.all([
        loadingTask.promise,
        progressReportedCapability.promise,
      ]);
      expect(data[0]).toBeInstanceOf(PDFDocumentProxy);
      expect(data[1].loaded / data[1].total).toEqual(1);

      // Check that the ArrayBuffer was transferred.
      expect(arrayBufferPdf.byteLength).toEqual(0);

      await loadingTask.destroy();
    });

    it("creates pdf doc from binary string", async function () {
      // This is identical to the `/examples/learning/helloworld.pdf` file,
      // see also the `/examples/learning/helloworld64.html` example.
      const dataStr = atob(
        "JVBERi0xLjcKCjEgMCBvYmogICUgZW50cnkgcG9pbnQKPDwKICAvVHlwZSAvQ2F0YWxvZwog" +
          "IC9QYWdlcyAyIDAgUgo+PgplbmRvYmoKCjIgMCBvYmoKPDwKICAvVHlwZSAvUGFnZXMKICAv" +
          "TWVkaWFCb3ggWyAwIDAgMjAwIDIwMCBdCiAgL0NvdW50IDEKICAvS2lkcyBbIDMgMCBSIF0K" +
          "Pj4KZW5kb2JqCgozIDAgb2JqCjw8CiAgL1R5cGUgL1BhZ2UKICAvUGFyZW50IDIgMCBSCiAg" +
          "L1Jlc291cmNlcyA8PAogICAgL0ZvbnQgPDwKICAgICAgL0YxIDQgMCBSIAogICAgPj4KICA+" +
          "PgogIC9Db250ZW50cyA1IDAgUgo+PgplbmRvYmoKCjQgMCBvYmoKPDwKICAvVHlwZSAvRm9u" +
          "dAogIC9TdWJ0eXBlIC9UeXBlMQogIC9CYXNlRm9udCAvVGltZXMtUm9tYW4KPj4KZW5kb2Jq" +
          "Cgo1IDAgb2JqICAlIHBhZ2UgY29udGVudAo8PAogIC9MZW5ndGggNDQKPj4Kc3RyZWFtCkJU" +
          "CjcwIDUwIFRECi9GMSAxMiBUZgooSGVsbG8sIHdvcmxkISkgVGoKRVQKZW5kc3RyZWFtCmVu" +
          "ZG9iagoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDEwIDAwMDAwIG4g" +
          "CjAwMDAwMDAwNzkgMDAwMDAgbiAKMDAwMDAwMDE3MyAwMDAwMCBuIAowMDAwMDAwMzAxIDAw" +
          "MDAwIG4gCjAwMDAwMDAzODAgMDAwMDAgbiAKdHJhaWxlcgo8PAogIC9TaXplIDYKICAvUm9v" +
          "dCAxIDAgUgo+PgpzdGFydHhyZWYKNDkyCiUlRU9G"
      );

      const loadingTask = getDocument({ data: dataStr });
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const progressReportedCapability = Promise.withResolvers();
      loadingTask.onProgress = function (data) {
        progressReportedCapability.resolve(data);
      };

      const [pdfDoc, progress] = await Promise.all([
        loadingTask.promise,
        progressReportedCapability.promise,
      ]);

      expect(pdfDoc).toBeInstanceOf(PDFDocumentProxy);
      expect(pdfDoc.loadingTask).toBe(loadingTask);
      expect(pdfDoc.numPages).toEqual(1);

      expect(progress.loaded).toEqual(dataStr.length);
      expect(progress.total).toEqual(dataStr.length);
      expect(progress.percent).toEqual(100);

      await loadingTask.destroy();
    });

    it("creates pdf doc from invalid PDF file", async function () {
      // A severely corrupt PDF file (even Adobe Reader fails to open it).
      const loadingTask = getDocument(buildGetDocumentParams("bug1020226.pdf"));
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      try {
        await loadingTask.promise;

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (reason) {
        expect(reason).toBeInstanceOf(InvalidPDFException);
        expect(reason.message).toEqual("Invalid PDF structure.");
      }

      await loadingTask.destroy();
    });

    it("creates pdf doc from non-existent URL", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("non-existent.pdf")
      );
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      try {
        await loadingTask.promise;

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (reason) {
        expect(reason).toBeInstanceOf(ResponseException);
        expect(reason.status).toEqual(isNodeJS ? 0 : 404);
        expect(reason.missing).toBeTrue();
      }

      await loadingTask.destroy();
    });

    it("creates pdf doc from PDF file protected with user and owner password", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("pr6531_1.pdf"));
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const passwordNeededCapability = {
        ...Promise.withResolvers(),
        settled: false,
      };
      const passwordIncorrectCapability = {
        ...Promise.withResolvers(),
        settled: false,
      };
      // Attach the callback that is used to request a password;
      // similarly to how the default viewer handles passwords.
      loadingTask.onPassword = function (updatePassword, reason) {
        if (
          reason === PasswordResponses.NEED_PASSWORD &&
          !passwordNeededCapability.settled
        ) {
          passwordNeededCapability.settled = true;
          passwordNeededCapability.resolve();

          updatePassword("qwerty"); // Provide an incorrect password.
          return;
        }
        if (
          reason === PasswordResponses.INCORRECT_PASSWORD &&
          !passwordIncorrectCapability.settled
        ) {
          passwordIncorrectCapability.settled = true;
          passwordIncorrectCapability.resolve();

          updatePassword("asdfasdf"); // Provide the correct password.
          return;
        }
        // Shouldn't get here.
        expect(false).toBeTrue();
      };

      const data = await Promise.all([
        passwordNeededCapability.promise,
        passwordIncorrectCapability.promise,
        loadingTask.promise,
      ]);
      expect(data[2]).toBeInstanceOf(PDFDocumentProxy);

      await loadingTask.destroy();
    });

    it("creates pdf doc from PDF file protected with only a user password", async function () {
      const filename = "pr6531_2.pdf";

      const passwordNeededLoadingTask = getDocument(
        buildGetDocumentParams(filename, {
          password: "",
        })
      );
      expect(passwordNeededLoadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const result1 = passwordNeededLoadingTask.promise.then(
        function () {
          // Shouldn't get here.
          expect(false).toBeTrue();
          throw new Error("loadingTask should be rejected");
        },
        function (data) {
          expect(data).toBeInstanceOf(PasswordException);
          expect(data.code).toEqual(PasswordResponses.NEED_PASSWORD);
          return passwordNeededLoadingTask.destroy();
        }
      );

      const passwordIncorrectLoadingTask = getDocument(
        buildGetDocumentParams(filename, {
          password: "qwerty",
        })
      );
      expect(passwordIncorrectLoadingTask).toBeInstanceOf(
        PDFDocumentLoadingTask
      );

      const result2 = passwordIncorrectLoadingTask.promise.then(
        function () {
          // Shouldn't get here.
          expect(false).toBeTrue();
          throw new Error("loadingTask should be rejected");
        },
        function (data) {
          expect(data).toBeInstanceOf(PasswordException);
          expect(data.code).toEqual(PasswordResponses.INCORRECT_PASSWORD);
          return passwordIncorrectLoadingTask.destroy();
        }
      );

      const passwordAcceptedLoadingTask = getDocument(
        buildGetDocumentParams(filename, {
          password: "asdfasdf",
        })
      );
      expect(passwordAcceptedLoadingTask).toBeInstanceOf(
        PDFDocumentLoadingTask
      );

      const result3 = passwordAcceptedLoadingTask.promise.then(function (data) {
        expect(data).toBeInstanceOf(PDFDocumentProxy);
        return passwordAcceptedLoadingTask.destroy();
      });

      await Promise.all([result1, result2, result3]);
    });

    it(
      "creates pdf doc from password protected PDF file and aborts/throws " +
        "in the onPassword callback (issue 7806)",
      async function () {
        const filename = "issue3371.pdf";

        const passwordNeededLoadingTask = getDocument(
          buildGetDocumentParams(filename)
        );
        expect(passwordNeededLoadingTask).toBeInstanceOf(
          PDFDocumentLoadingTask
        );

        const passwordIncorrectLoadingTask = getDocument(
          buildGetDocumentParams(filename, {
            password: "qwerty",
          })
        );
        expect(passwordIncorrectLoadingTask).toBeInstanceOf(
          PDFDocumentLoadingTask
        );

        let passwordNeededDestroyed;
        passwordNeededLoadingTask.onPassword = function (callback, reason) {
          if (reason === PasswordResponses.NEED_PASSWORD) {
            passwordNeededDestroyed = passwordNeededLoadingTask.destroy();
            return;
          }
          // Shouldn't get here.
          expect(false).toBeTrue();
        };
        const result1 = passwordNeededLoadingTask.promise.then(
          function () {
            // Shouldn't get here.
            expect(false).toBeTrue();
            throw new Error("loadingTask should be rejected");
          },
          function (reason) {
            expect(reason).toBeInstanceOf(PasswordException);
            expect(reason.code).toEqual(PasswordResponses.NEED_PASSWORD);
            return passwordNeededDestroyed;
          }
        );

        passwordIncorrectLoadingTask.onPassword = function (callback, reason) {
          if (reason === PasswordResponses.INCORRECT_PASSWORD) {
            throw new Error("Incorrect password");
          }
          // Shouldn't get here.
          expect(false).toBeTrue();
        };
        const result2 = passwordIncorrectLoadingTask.promise.then(
          function () {
            // Shouldn't get here.
            expect(false).toBeTrue();
            throw new Error("loadingTask should be rejected");
          },
          function (reason) {
            expect(reason).toBeInstanceOf(PasswordException);
            expect(reason.code).toEqual(PasswordResponses.INCORRECT_PASSWORD);
            return passwordIncorrectLoadingTask.destroy();
          }
        );

        await Promise.all([result1, result2]);
      }
    );

    it(
      "creates pdf doc from password protected PDF file and passes an Error " +
        "(asynchronously) to the onPassword callback (bug 1754421)",
      async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("issue3371.pdf")
        );
        expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

        // Attach the callback that is used to request a password;
        // similarly to how the default viewer handles passwords.
        loadingTask.onPassword = function (updatePassword, reason) {
          waitSome(() => {
            updatePassword(new Error("Should reject the loadingTask."));
          });
        };

        await loadingTask.promise.then(
          function () {
            // Shouldn't get here.
            expect(false).toBeTrue();
          },
          function (reason) {
            expect(reason).toBeInstanceOf(PasswordException);
            expect(reason.code).toEqual(PasswordResponses.NEED_PASSWORD);
          }
        );

        await loadingTask.destroy();
      }
    );

    it("creates pdf doc from empty TypedArray", async function () {
      const loadingTask = getDocument({ data: new Uint8Array(0) });
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      try {
        await loadingTask.promise;

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (reason) {
        expect(reason).toBeInstanceOf(InvalidPDFException);
        expect(reason.message).toEqual(
          "The PDF file is empty, i.e. its size is zero bytes."
        );
      }

      await loadingTask.destroy();
    });

    it("checks the `startxref` position of a linearized pdf doc (issue 17665)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument = await loadingTask.promise;

      const startXRefPos = await pdfDocument.getStartXRefPos();
      expect(startXRefPos).toEqual(116);

      await loadingTask.destroy();
    });

    it("checks that `docId`s are unique and increasing", async function () {
      const loadingTask1 = getDocument(basicApiGetDocumentParams);
      expect(loadingTask1).toBeInstanceOf(PDFDocumentLoadingTask);
      await loadingTask1.promise;
      const docId1 = loadingTask1.docId;

      const loadingTask2 = getDocument(basicApiGetDocumentParams);
      expect(loadingTask2).toBeInstanceOf(PDFDocumentLoadingTask);
      await loadingTask2.promise;
      const docId2 = loadingTask2.docId;

      expect(docId1).not.toEqual(docId2);

      const docIdRegExp = /^d(\d+)$/,
        docNum1 = docIdRegExp.exec(docId1)?.[1],
        docNum2 = docIdRegExp.exec(docId2)?.[1];

      expect(+docNum1).toBeLessThan(+docNum2);

      await Promise.all([loadingTask1.destroy(), loadingTask2.destroy()]);
    });

    it("creates pdf doc from PDF file with bad XRef entry", async function () {
      // A corrupt PDF file, where the XRef table have (some) bogus entries.
      const loadingTask = getDocument(
        buildGetDocumentParams("PDFBOX-4352-0.pdf", {
          rangeChunkSize: 100,
        })
      );
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(1);

      const page = await pdfDocument.getPage(1);
      expect(page).toBeInstanceOf(PDFPageProxy);

      const opList = await page.getOperatorList();
      expect(opList.fnArray.length).toEqual(0);
      expect(opList.argsArray.length).toEqual(0);
      expect(opList.lastChunk).toBeTrue();
      expect(opList.separateAnnots).toBeNull();

      await loadingTask.destroy();
    });

    it("creates pdf doc from PDF file with bad XRef header", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("GHOSTSCRIPT-698804-1-fuzzed.pdf")
      );
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(1);

      const page = await pdfDocument.getPage(1);
      expect(page).toBeInstanceOf(PDFPageProxy);

      const opList = await page.getOperatorList();
      expect(opList.fnArray.length).toEqual(0);
      expect(opList.argsArray.length).toEqual(0);
      expect(opList.lastChunk).toBeTrue();
      expect(opList.separateAnnots).toBeNull();

      await loadingTask.destroy();
    });

    it("creates pdf doc from PDF file with bad XRef byteWidths", async function () {
      // A corrupt PDF file, where the XRef /W-array have (some) bogus entries.
      const loadingTask = getDocument(
        buildGetDocumentParams("REDHAT-1531897-0.pdf")
      );
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      try {
        await loadingTask.promise;

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (reason) {
        expect(reason).toBeInstanceOf(InvalidPDFException);
        expect(reason.message).toEqual("Invalid Root reference.");
      }

      await loadingTask.destroy();
    });

    it("creates pdf doc from PDF file where an invalid XRef stream precedes a valid one", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue22370.pdf"));
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(1);

      const page = await pdfDocument.getPage(1);
      expect(page).toBeInstanceOf(PDFPageProxy);

      await loadingTask.destroy();
    });

    it("creates pdf doc from PDF file with inaccessible /Pages tree", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("poppler-395-0-fuzzed.pdf")
      );
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      try {
        await loadingTask.promise;

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (reason) {
        expect(reason).toBeInstanceOf(InvalidPDFException);
        expect(reason.message).toEqual("Invalid Root reference.");
      }

      await loadingTask.destroy();
    });

    it("creates pdf doc from PDF files, with bad /Pages tree /Count", async function () {
      const loadingTask1 = getDocument(
        buildGetDocumentParams("poppler-67295-0.pdf")
      );
      const loadingTask2 = getDocument(
        buildGetDocumentParams("poppler-85140-0.pdf")
      );

      expect(loadingTask1).toBeInstanceOf(PDFDocumentLoadingTask);
      expect(loadingTask2).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument1 = await loadingTask1.promise;
      const pdfDocument2 = await loadingTask2.promise;

      expect(pdfDocument1.numPages).toEqual(1);
      expect(pdfDocument2.numPages).toEqual(1);

      const pageA = await pdfDocument1.getPage(1);
      expect(pageA).toBeInstanceOf(PDFPageProxy);

      const opListA = await pageA.getOperatorList();
      expect(opListA.fnArray.length).toBeGreaterThan(5);
      expect(opListA.argsArray.length).toBeGreaterThan(5);
      expect(opListA.lastChunk).toBeTrue();
      expect(opListA.separateAnnots).toBeNull();

      const pageB = await pdfDocument2.getPage(1);
      expect(pageB).toBeInstanceOf(PDFPageProxy);

      const opListB = await pageB.getOperatorList();
      expect(opListB.fnArray.length).toBe(0);
      expect(opListB.argsArray.length).toBe(0);
      expect(opListB.lastChunk).toBeTrue();
      expect(opListB.separateAnnots).toBeNull();

      await Promise.all([loadingTask1.destroy(), loadingTask2.destroy()]);
    });

    it("creates pdf doc from PDF files, with /Pages tree without /Kids array", async function () {
      const loadingTask1 = getDocument(buildGetDocumentParams("issue9540.pdf"));
      const loadingTask2 = getDocument(
        buildGetDocumentParams("issue21436.pdf")
      );

      expect(loadingTask1).toBeInstanceOf(PDFDocumentLoadingTask);
      expect(loadingTask2).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument1 = await loadingTask1.promise;
      const pdfDocument2 = await loadingTask2.promise;

      expect(pdfDocument1.numPages).toEqual(1);
      expect(pdfDocument2.numPages).toEqual(1);

      const pageA = await pdfDocument1.getPage(1);
      expect(pageA).toBeInstanceOf(PDFPageProxy);

      const opListA = await pageA.getOperatorList();
      expect(opListA.fnArray.length).toEqual(19);
      expect(opListA.argsArray.length).toEqual(19);
      expect(opListA.lastChunk).toBeTrue();
      expect(opListA.separateAnnots).toBeNull();

      const pageB = await pdfDocument2.getPage(1);
      expect(pageB).toBeInstanceOf(PDFPageProxy);

      const opListB = await pageB.getOperatorList();
      expect(opListB.fnArray.length).toEqual(1);
      expect(opListB.argsArray.length).toEqual(1);
      expect(opListB.lastChunk).toBeTrue();
      expect(opListB.separateAnnots).toBeNull();

      await Promise.all([loadingTask1.destroy(), loadingTask2.destroy()]);
    });

    it("creates pdf doc from PDF files, with circular references", async function () {
      const loadingTask1 = getDocument(
        buildGetDocumentParams("poppler-91414-0-53.pdf")
      );
      const loadingTask2 = getDocument(
        buildGetDocumentParams("poppler-91414-0-54.pdf")
      );
      expect(loadingTask1).toBeInstanceOf(PDFDocumentLoadingTask);
      expect(loadingTask2).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument1 = await loadingTask1.promise;
      const pdfDocument2 = await loadingTask2.promise;

      expect(pdfDocument1.numPages).toEqual(1);
      expect(pdfDocument2.numPages).toEqual(1);

      const pageA = await pdfDocument1.getPage(1);
      const pageB = await pdfDocument2.getPage(1);

      expect(pageA).toBeInstanceOf(PDFPageProxy);
      expect(pageB).toBeInstanceOf(PDFPageProxy);

      for (const opList of [
        await pageA.getOperatorList(),
        await pageB.getOperatorList(),
      ]) {
        expect(opList.fnArray.length).toBeGreaterThan(5);
        expect(opList.argsArray.length).toBeGreaterThan(5);
        expect(opList.lastChunk).toBeTrue();
        expect(opList.separateAnnots).toBeNull();
      }

      await Promise.all([loadingTask1.destroy(), loadingTask2.destroy()]);
    });

    it("creates pdf doc from PDF files, with bad /Pages tree /Kids entries", async function () {
      const loadingTask1 = getDocument(
        buildGetDocumentParams("poppler-742-0-fuzzed.pdf")
      );
      const loadingTask2 = getDocument(
        buildGetDocumentParams("poppler-937-0-fuzzed.pdf")
      );
      expect(loadingTask1).toBeInstanceOf(PDFDocumentLoadingTask);
      expect(loadingTask2).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument1 = await loadingTask1.promise;
      const pdfDocument2 = await loadingTask2.promise;

      expect(pdfDocument1.numPages).toEqual(1);
      expect(pdfDocument2.numPages).toEqual(1);

      try {
        await pdfDocument1.getPage(1);

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (reason) {
        expect(reason).toBeInstanceOf(UnknownErrorException);
        expect(reason.message).toEqual("Illegal character: 41");
      }
      try {
        await pdfDocument2.getPage(1);

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (reason) {
        expect(reason).toBeInstanceOf(UnknownErrorException);
        expect(reason.message).toEqual("End of file inside array.");
      }

      await Promise.all([loadingTask1.destroy(), loadingTask2.destroy()]);
    });

    it("creates pdf doc from PDF file with bad /Page dictionary", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue22011.pdf"));
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(57);

      await expectAsync(pdfDocument.getPage(40)).toBeRejectedWithError(
        UnknownErrorException,
        "Illegal character: 41"
      );

      const page = await pdfDocument.getPage(41);
      expect(page).toBeInstanceOf(PDFPageProxy);

      const { items } = await page.getTextContent();
      expect(items[0].str).toEqual("Page 41 of 57");

      await loadingTask.destroy();
    });

    describe("Damaged pages", function () {
      // The first and last pages load without reading the ones in between.
      const page = (num, parent) =>
        `${num} 0 obj\n<< /Type /Page /Parent ${parent} 0 R ` +
        `/MediaBox [0 0 ${num}00 100] >>\nendobj\n`;
      const getObjects = () => [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Count 4 /Kids [7 0 R 6 0 R] >>\nendobj\n",
        page(3, 7),
        page(4, 7),
        page(5, 7),
        page(6, 2),
        "7 0 obj\n<< /Type /Pages /Parent 2 0 R /Count 3 " +
          "/Kids [3 0 R 4 0 R 5 0 R] >>\nendobj\n",
      ];

      it("finds an object whose xref offset is wrong", async function () {
        const pdf = bytesToString(assemblePdf(getObjects()));
        const offset = pdf.indexOf("4 0 obj").toString().padStart(10, "0");
        const data = stringToBytes(pdf.replace(offset, "0000000012"));

        const loadingTask = getDocument({ data });
        const pdfDocument = await loadingTask.promise;
        const { view } = await pdfDocument.getPage(2);
        expect(view).toEqual([0, 0, 400, 100]);

        await loadingTask.destroy();
      });

      it("gets the pages that follow a missing one", async function () {
        const objects = getObjects();
        objects[3] = "garbage\n";

        const loadingTask = getDocument({ data: assemblePdf(objects) });
        const pdfDocument = await loadingTask.promise;
        expect(pdfDocument.numPages).toEqual(4);

        await expectAsync(pdfDocument.getPage(2)).toBeRejectedWithError(
          UnknownErrorException,
          "Bad (uncompressed) XRef entry: 4R"
        );
        const { view } = await pdfDocument.getPage(3);
        expect(view).toEqual([0, 0, 500, 100]);
        expect(await pdfDocument.getPageIndex({ num: 5, gen: 0 })).toEqual(2);

        await loadingTask.destroy();
      });

      it("saves the other pages and gets their annotations and fields", async function () {
        const objects = getObjects();
        objects[2] = objects[2].replace(">>", "/Annots [8 0 R 9 0 R] >>");
        objects[3] = "garbage\n";
        objects.push(
          "8 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) " +
            "/Rect [0 0 50 20] >>\nendobj\n",
          "9 0 obj\n<< /Type /Annot /Subtype /Highlight /Rect [0 0 50 20] " +
            "/QuadPoints [0 20 50 20 0 0 50 0] >>\nendobj\n"
        );
        const loadingTask = getDocument({ data: assemblePdf(objects) });
        const pdfDocument = await loadingTask.promise;

        const annotations = await pdfDocument.getAnnotationsByType(
          new Set([AnnotationType.HIGHLIGHT])
        );
        expect(annotations.map(({ id }) => id)).toEqual(["9R"]);
        const fields = await pdfDocument._getPagesFieldObjects();
        expect([...fields.keys()]).toEqual(["field"]);

        pdfDocument.annotationStorage.setValue("8R", { value: "saved" });
        for (const options of [undefined, { flatten: "non-forms" }]) {
          const data = await pdfDocument.saveDocument(options);
          expect(bytesToString(data))
            .withContext(JSON.stringify(options))
            .toContain("/V (saved)");
        }
        await loadingTask.destroy();
      });

      it("doesn't return a wrong page after a broken group of pages", async function () {
        const objects = getObjects();
        // Object 4 was a group of three pages.
        objects[1] = objects[1].replace("/Count 4", "/Count 6");
        objects[3] = "garbage\n";
        objects[6] = objects[6].replace("/Count 3", "/Count 5");

        const loadingTask = getDocument({ data: assemblePdf(objects) });
        const pdfDocument = await loadingTask.promise;
        expect(pdfDocument.numPages).toEqual(6);

        for (const promise of [
          pdfDocument.getPage(3),
          pdfDocument.getPage(5),
          pdfDocument.getPageIndex({ num: 5, gen: 0 }),
        ]) {
          await expectAsync(promise).toBeRejectedWithError(
            UnknownErrorException,
            "Bad (uncompressed) XRef entry: 4R"
          );
        }
        const { view } = await pdfDocument.getPage(6);
        expect(view).toEqual([0, 0, 600, 100]);

        await loadingTask.destroy();
      });
    });

    it("creates pdf doc from PDF file with bad /Resources entry", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue15150.pdf"));
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(1);

      const page = await pdfDocument.getPage(1);
      expect(page).toBeInstanceOf(PDFPageProxy);

      const opList = await page.getOperatorList();
      expect(opList.fnArray).toEqual([
        OPS.setLineWidth,
        OPS.setStrokeRGBColor,
        OPS.constructPath,
      ]);
      expect(opList.argsArray).toEqual([
        [0.5],
        ["#ff0000"],
        [
          OPS.closeStroke,
          [
            new Float32Array([
              DrawOPS.moveTo,
              0,
              9.75,
              DrawOPS.lineTo,
              0.5,
              9.75,
              DrawOPS.closePath,
            ]),
          ],
          new Float32Array([0, 9.75, 0.5, 9.75]),
        ],
      ]);
      expect(opList.lastChunk).toBeTrue();

      await loadingTask.destroy();
    });

    it("creates pdf doc from PDF file, with incomplete trailer", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue15590.pdf"));
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(1);

      const jsActions = await pdfDocument.getJSActions();
      expect(jsActions).toEqual(
        new Map([["OpenAction", ["func=function(){app.alert(1)};func();"]]])
      );

      const page = await pdfDocument.getPage(1);
      expect(page).toBeInstanceOf(PDFPageProxy);

      await loadingTask.destroy();
    });

    it("gets data, on failure, from `PDFDocumentLoadingTask`-instance", async function () {
      const typedArrayPdf = await DefaultFileReaderFactory.fetch({
        path: TEST_PDFS_PATH + "issue6010_1.pdf",
      });

      // Sanity check to make sure that we fetched the entire PDF file.
      expect(typedArrayPdf).toBeInstanceOf(Uint8Array);
      expect(typedArrayPdf.length).toEqual(1116);

      const loadingTask = getDocument({ data: typedArrayPdf.slice() });
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      let passwordData = null;
      // Attach the callback that is used to request a password;
      // similarly to how the default viewer handles passwords.
      loadingTask.onPassword = async (updatePassword, reason) => {
        passwordData = await loadingTask.getData();

        updatePassword(new Error("Should reject the loadingTask."));
      };

      try {
        await loadingTask.promise;

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (ex) {
        expect(ex).toBeInstanceOf(PasswordException);
        expect(ex.code).toEqual(PasswordResponses.NEED_PASSWORD);
      }

      // Ensure that the raw PDF document can be fetched while
      // an `onPassword` callback is delaying initialization...
      expect(passwordData).toEqual(typedArrayPdf);
      // ... and once an exception has stopped initialization.
      const data = await loadingTask.getData();
      expect(data).toEqual(typedArrayPdf);

      await loadingTask.destroy();
    });

    it("Doesn't iterate over all empty slots in the xref entries (bug 1980958)", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }
      const loadingTask = getDocument(buildGetDocumentParams("bug1980958.pdf"));
      const { promise, resolve } = Promise.withResolvers();
      setTimeout(() => resolve(null), 1000);

      const pdfDocument = await Promise.race([loadingTask.promise, promise]);
      expect(pdfDocument?.numPages).toEqual(1);

      await loadingTask.destroy();
    });

    describe("Renderer worker startup", function () {
      const releaseCanvases = [];

      afterEach(function () {
        for (const release of releaseCanvases.splice(0)) {
          release();
        }
      });

      let gateId = 0;

      const importScript = src =>
        `await import("${new URL(src, window.location).href}");`;

      // Run `body` only after `open()`.
      function getDocumentWithGatedRenderer(body, filename = basicApiFileName) {
        const name = `pdfjs-renderer-gate-${gateId++}`;
        const channel = new BroadcastChannel(name);
        const waiting = new Promise(resolve => {
          channel.onmessage = resolve;
        });
        const src = URL.createObjectURL(
          new Blob(
            [
              `const channel = new BroadcastChannel("${name}");
              const opened = new Promise(resolve => {
                channel.onmessage = resolve;
              });
              channel.postMessage("waiting");
              await opened;
              channel.close();
              ${body}`,
            ],
            { type: "text/javascript" }
          )
        );
        const { rendererSrc } = GlobalWorkerOptions;
        GlobalWorkerOptions.rendererSrc = src;
        try {
          const loadingTask = getDocument(buildGetDocumentParams(filename));
          return {
            loadingTask,
            waiting,
            open() {
              channel.postMessage("open");
            },
            async destroy() {
              await loadingTask.destroy();
              channel.close();
              URL.revokeObjectURL(src);
            },
          };
        } finally {
          GlobalWorkerOptions.rendererSrc = rendererSrc;
        }
      }

      async function startRendering(loadingTask, { loadFonts = true } = {}) {
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const viewport = pdfPage.getViewport({ scale: 0.5 });
        const { canvasFactory } = pdfDoc;
        const createCanvas = () => {
          const canvasAndCtx = canvasFactory.create(
            viewport.width,
            viewport.height
          );
          releaseCanvases.push(() => canvasFactory.destroy(canvasAndCtx));
          return canvasAndCtx;
        };

        if (loadFonts) {
          // Load and clear font data before renderer startup.
          const { context } = createCanvas();
          await pdfPage.render({ canvasContext: context, viewport }).promise;
        }
        const { canvas, context } = createCanvas();
        const renderTask = pdfPage.render({ canvas, viewport });
        return { pdfDoc, pdfPage, viewport, canvas, context, renderTask };
      }

      function getPixels(context) {
        const { width, height } = context.canvas;
        return new Uint32Array(
          context.getImageData(0, 0, width, height).data.buffer
        );
      }

      // Compare pixels with a renderer ready before rendering.
      async function countDiffsWithReadyRenderer(context, filename) {
        const loadingTask = getDocument(buildGetDocumentParams(filename));
        await loadingTask._rendererWorker.promise;
        const expected = await startRendering(loadingTask, {
          loadFonts: false,
        });
        await expected.renderTask.promise;
        expect(expected.renderTask.isWorkerRendering).toBeTrue();

        const expectedPixels = getPixels(expected.context);
        const numDiffs = getPixels(context).filter(
          (pixel, i) => pixel !== expectedPixels[i]
        ).length;
        await loadingTask.destroy();
        return numDiffs;
      }

      function hasText(context) {
        const { data } = context.getImageData(
          0,
          0,
          context.canvas.width,
          context.canvas.height
        );
        for (let i = 0, ii = data.length; i < ii; i += 4) {
          if (data[i] < 0x80 && data[i + 3] === 0xff) {
            return true;
          }
        }
        return false;
      }

      it("loads the document before the renderer worker is ready", async function () {
        if (isNodeJS) {
          pending("Worker rendering is not supported in Node.js.");
        }
        const gate = getDocumentWithGatedRenderer(
          importScript(GlobalWorkerOptions.rendererSrc)
        );
        await gate.waiting;

        const { pdfDoc, renderTask, context } = await startRendering(
          gate.loadingTask
        );
        const { rendererWorker } = pdfDoc._transport;
        expect(rendererWorker.messageHandler).toBeNull();
        expect(renderTask.isWorkerRendering).toBeTrue();

        gate.open();
        await renderTask.promise;

        expect(rendererWorker.messageHandler).not.toBeNull();
        expect(renderTask.isWorkerRendering).toBeTrue();
        expect(
          await countDiffsWithReadyRenderer(context, basicApiFileName)
        ).toEqual(0);

        await gate.destroy();
      });

      it("cancels and cleans up before the renderer worker is ready", async function () {
        if (isNodeJS) {
          pending("Worker rendering is not supported in Node.js.");
        }
        const filename = "cmykjpeg.pdf";
        const gate = getDocumentWithGatedRenderer(
          importScript(GlobalWorkerOptions.rendererSrc),
          filename
        );
        await gate.waiting;

        const {
          pdfPage,
          viewport,
          canvas,
          context,
          renderTask: cancelledTask,
        } = await startRendering(gate.loadingTask);
        // Yield before canceling the pending render.
        await new Promise(resolve => {
          setTimeout(resolve, 0);
        });
        cancelledTask.cancel();
        await expectAsync(cancelledTask.promise).toBeRejectedWithError(
          RenderingCancelledException
        );

        // Queue cleanup before requesting the image again.
        expect(pdfPage.cleanup()).toBeTrue();
        await pdfPage.getOperatorList();

        spyOn(MessageHandler.prototype, "sendWithPromise").and.callThrough();
        const renderTask = pdfPage.render({ canvas, viewport });
        gate.open();
        await renderTask.promise;

        expect(renderTask.isWorkerRendering).toBeTrue();
        const initializeCalls = MessageHandler.prototype.sendWithPromise.calls
          .allArgs()
          .filter(([action]) => action === "InitializeGraphics");
        expect(initializeCalls.length).toEqual(1);
        expect(await countDiffsWithReadyRenderer(context, filename)).toEqual(0);

        await gate.destroy();
      });

      it("renders on the main thread if the renderer worker fails after loading", async function () {
        if (isNodeJS) {
          pending("Worker rendering is not supported in Node.js.");
        }
        // Fail the renderer handshake with the core worker.
        const gate = getDocumentWithGatedRenderer(
          importScript(GlobalWorkerOptions.workerSrc)
        );
        await gate.waiting;

        const { pdfDoc, renderTask, context } = await startRendering(
          gate.loadingTask
        );
        const { rendererWorker } = pdfDoc._transport;

        gate.open();
        await expectAsync(rendererWorker.promise).toBeRejected();
        await renderTask.promise;

        expect(rendererWorker.destroyed).toBeTrue();
        expect(renderTask.isWorkerRendering).toBeFalse();
        expect(hasText(context)).toBeTrue();

        await gate.destroy();
      });

      it("destroys the document before the renderer worker is ready", async function () {
        if (isNodeJS) {
          pending("Worker rendering is not supported in Node.js.");
        }
        const gate = getDocumentWithGatedRenderer("");
        await gate.waiting;

        const { pdfDoc, renderTask } = await startRendering(gate.loadingTask);
        const { rendererWorker } = pdfDoc._transport;

        await gate.destroy();

        await expectAsync(rendererWorker.promise).toBeRejectedWithError(
          /Worker was destroyed/
        );
        await expectAsync(renderTask.promise).toBeRejected();
      });
    });
  });

  describe("PDFWorker", function () {
    it("worker created or destroyed", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }

      const worker = new PDFWorker({ name: "test1" });
      await worker.promise;
      expect(worker.name).toEqual("test1");
      expect(!!worker.port).toBeTrue();
      expect(worker.destroyed).toBeFalse();
      expect(!!worker._webWorker).toBeTrue();
      expect(worker.port === worker._webWorker).toBeTrue();

      worker.destroy();
      expect(!!worker.port).toBeFalse();
      expect(worker.destroyed).toBeTrue();
    });

    it("worker created or destroyed by getDocument", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }

      const loadingTask = getDocument(basicApiGetDocumentParams);
      let worker;
      loadingTask.promise.then(function () {
        worker = loadingTask._worker;
        expect(!!worker).toBeTrue();
      });

      const destroyPromise = loadingTask.promise.then(() =>
        loadingTask.destroy()
      );
      await destroyPromise;

      const destroyedWorker = loadingTask._worker;
      expect(!!destroyedWorker).toBeFalse();
      expect(worker.destroyed).toBeTrue();
    });

    it("worker created and can be used in getDocument", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }

      const worker = new PDFWorker({ name: "test1" });
      const loadingTask = getDocument(
        buildGetDocumentParams(basicApiFileName, {
          worker,
        })
      );
      loadingTask.promise.then(function () {
        const docWorker = loadingTask._worker;
        expect(!!docWorker).toBeFalse();
        // checking is the same port is used in the MessageHandler
        const messageHandlerPort =
          loadingTask._transport.messageHandler._comObj;
        expect(messageHandlerPort === worker.port).toBeTrue();
      });

      const destroyPromise = loadingTask.promise.then(() =>
        loadingTask.destroy()
      );
      await destroyPromise;

      expect(worker.destroyed).toBeFalse();
      worker.destroy();
    });

    it("creates more than one worker", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }

      const worker1 = new PDFWorker({ name: "test1" });
      const worker2 = new PDFWorker({ name: "test2" });
      const worker3 = new PDFWorker({ name: "test3" });
      await Promise.all([worker1.promise, worker2.promise, worker3.promise]);

      expect(
        worker1.port !== worker2.port &&
          worker1.port !== worker3.port &&
          worker2.port !== worker3.port
      ).toBeTrue();
      worker1.destroy();
      worker2.destroy();
      worker3.destroy();
    });

    it("gets current workerSrc", function () {
      const { workerSrc } = PDFWorker;
      expect(typeof workerSrc).toEqual("string");
      expect(workerSrc).toEqual(GlobalWorkerOptions.workerSrc);
    });

    it("uses one blob URL for each cross-origin worker", function () {
      if (!isNodeJS) {
        pending("The worker is only wrapped in the generic builds.");
      }
      const src = "https://www.example.com/pdf.worker.mjs";
      globalThis.window = { location: "https://www.mozilla.org/" };
      try {
        const workerSrc = getWorkerSrc(src);

        expect(workerSrc).toMatch(/^blob:/);
        expect(getWorkerSrc(src)).toEqual(workerSrc);
        expect(getWorkerSrc(`${src}?v=2`)).not.toEqual(workerSrc);
      } finally {
        delete globalThis.window;
      }
    });

    describe("isSameOrigin", function () {
      it("handles invalid base URLs", function () {
        // The base URL is not valid.
        expect(isSameOrigin("/foo", "/bar")).toBeFalse();

        // The base URL has no origin.
        expect(isSameOrigin("blob:foo", "/bar")).toBeFalse();
      });

      it("correctly checks if the origin of both URLs matches", function () {
        expect(
          isSameOrigin(
            "https://www.mozilla.org/foo",
            "https://www.mozilla.org/bar"
          )
        ).toBeTrue();
        expect(
          isSameOrigin(
            "https://www.mozilla.org/foo",
            "https://www.example.com/bar"
          )
        ).toBeFalse();
      });
    });
  });

  describe("GlobalWorkerOptions", function () {
    let savedGlobalWorkerPort, savedGlobalRendererPorts;

    beforeAll(function () {
      savedGlobalWorkerPort = GlobalWorkerOptions.workerPort;
      savedGlobalRendererPorts = GlobalWorkerOptions.rendererPorts;
    });

    afterAll(function () {
      GlobalWorkerOptions.workerPort = savedGlobalWorkerPort;
      GlobalWorkerOptions.rendererPorts = savedGlobalRendererPorts;
    });

    async function renderFirstPage(pdfDoc) {
      const page = await pdfDoc.getPage(1);
      const viewport = page.getViewport({ scale: 0.5 });
      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = page.render({ canvas: canvasAndCtx.canvas, viewport });
      await renderTask.promise;
      canvasFactory.destroy(canvasAndCtx);
      return renderTask.isWorkerRendering;
    }

    it("use global `workerPort` with multiple, sequential, documents", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }

      GlobalWorkerOptions.workerPort = new Worker(
        new URL(WORKER_SRC, window.location),
        { type: "module" }
      );

      const loadingTask1 = getDocument(basicApiGetDocumentParams);
      const pdfDoc1 = await loadingTask1.promise;
      expect(pdfDoc1.numPages).toEqual(3);
      await loadingTask1.destroy();

      const loadingTask2 = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc2 = await loadingTask2.promise;
      expect(pdfDoc2.numPages).toEqual(14);
      await loadingTask2.destroy();
    });

    it("use global `workerPort` with multiple, parallel, documents", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }

      GlobalWorkerOptions.workerPort = new Worker(
        new URL(WORKER_SRC, window.location),
        { type: "module" }
      );

      const loadingTask1 = getDocument(basicApiGetDocumentParams);
      const promise1 = loadingTask1.promise.then(pdfDoc => pdfDoc.numPages);

      const loadingTask2 = getDocument(tracemonkeyGetDocumentParams);
      const promise2 = loadingTask2.promise.then(pdfDoc => pdfDoc.numPages);

      const [numPages1, numPages2] = await Promise.all([promise1, promise2]);
      expect(numPages1).toEqual(3);
      expect(numPages2).toEqual(14);

      await Promise.all([loadingTask1.destroy(), loadingTask2.destroy()]);
    });

    it(
      "avoid using the global `workerPort` when destruction has started, " +
        "but not yet finished (issue 16777)",
      async function () {
        if (isNodeJS) {
          pending("Worker is not supported in Node.js.");
        }

        GlobalWorkerOptions.workerPort = new Worker(
          new URL(WORKER_SRC, window.location),
          { type: "module" }
        );

        const loadingTask = getDocument(basicApiGetDocumentParams);
        const pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(3);
        const destroyPromise = loadingTask.destroy();

        expect(function () {
          getDocument(tracemonkeyGetDocumentParams);
        }).toThrowError(
          "PDFWorker.create - the worker is being destroyed.\n" +
            "Please remember to await `PDFDocumentLoadingTask.destroy()`-calls."
        );

        await destroyPromise;
      }
    );

    it("use global `rendererPorts` with multiple, sequential, documents", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }
      const rendererPort = new Worker(new URL(RENDERER_SRC, window.location), {
        type: "module",
      });
      GlobalWorkerOptions.rendererPorts = [rendererPort];

      for (const params of [
        basicApiGetDocumentParams,
        tracemonkeyGetDocumentParams,
      ]) {
        const loadingTask = getDocument(params);
        const pdfDoc = await loadingTask.promise;
        expect(loadingTask._rendererWorker.port).toBe(rendererPort);
        expect(await renderFirstPage(pdfDoc)).toBeTrue();
        await loadingTask.destroy();
      }

      GlobalWorkerOptions.rendererPorts = [];
      rendererPort.terminate();
    });

    it("use global `rendererPorts` with multiple, parallel, documents", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }
      const rendererPorts = Array.from(
        { length: 2 },
        () =>
          new Worker(new URL(RENDERER_SRC, window.location), { type: "module" })
      );
      GlobalWorkerOptions.rendererPorts = rendererPorts;

      const loadingTasks = [
        basicApiGetDocumentParams,
        tracemonkeyGetDocumentParams,
        basicApiGetDocumentParams,
      ].map(params => getDocument(params));
      expect(loadingTasks[0]._rendererWorker.port).toBe(rendererPorts[0]);
      expect(loadingTasks[1]._rendererWorker.port).toBe(rendererPorts[1]);
      // Both supplied workers are busy.
      expect(loadingTasks[2]._rendererWorker.port).toBeNull();

      const pdfDocs = await Promise.all(loadingTasks.map(task => task.promise));
      const workerRendering = await Promise.all(pdfDocs.map(renderFirstPage));
      expect(workerRendering).toEqual([true, true, true]);

      await Promise.all(loadingTasks.map(task => task.destroy()));
      GlobalWorkerOptions.rendererPorts = [];
      for (const rendererPort of rendererPorts) {
        rendererPort.terminate();
      }
    });

    it("use global `rendererPorts` and acknowledge the disconnection", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }
      const rendererPort = new Worker(new URL(RENDERER_SRC, window.location), {
        type: "module",
      });
      GlobalWorkerOptions.rendererPorts = [rendererPort];

      const loadingTask = getDocument(basicApiGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      expect(await renderFirstPage(pdfDoc)).toBeTrue();

      const { promise, resolve } = Promise.withResolvers();
      rendererPort.addEventListener("message", ({ data }) => {
        if (data?.action === "Disconnected") {
          resolve();
        }
      });
      await loadingTask.destroy();
      await promise;

      GlobalWorkerOptions.rendererPorts = [];
      rendererPort.terminate();
    });

    it("avoid using a global `rendererPorts` worker which failed to load", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }
      const brokenSrc = URL.createObjectURL(
        new Blob(["throw new Error('Broken renderer');"], {
          type: "text/javascript",
        })
      );
      const brokenPort = new Worker(brokenSrc, { type: "module" });
      // Suppress the expected startup error.
      brokenPort.addEventListener("error", evt => evt.preventDefault());
      GlobalWorkerOptions.rendererPorts = [brokenPort];

      const loadingTask1 = getDocument(basicApiGetDocumentParams);
      const pdfDoc1 = await loadingTask1.promise;
      const rendererWorker1 = loadingTask1._rendererWorker;
      await expectAsync(rendererWorker1.promise).toBeRejectedWithError(
        /Broken renderer/
      );
      expect(rendererWorker1.destroyed).toBeTrue();
      expect(await renderFirstPage(pdfDoc1)).toBeFalse();
      await loadingTask1.destroy();

      const loadingTask2 = getDocument(basicApiGetDocumentParams);
      const pdfDoc2 = await loadingTask2.promise;
      expect(loadingTask2._rendererWorker.port).toBeNull();
      expect(await renderFirstPage(pdfDoc2)).toBeTrue();
      await loadingTask2.destroy();

      GlobalWorkerOptions.rendererPorts = [];
      brokenPort.terminate();
      URL.revokeObjectURL(brokenSrc);
    });

    it("stop waiting for a global `rendererPorts` worker which failed before being used", async function () {
      if (isNodeJS) {
        pending("Worker is not supported in Node.js.");
      }
      const brokenSrc = URL.createObjectURL(
        new Blob(["throw new Error('Broken renderer');"], {
          type: "text/javascript",
        })
      );
      const brokenPort = new Worker(brokenSrc, { type: "module" });
      await new Promise(resolve => {
        brokenPort.addEventListener("error", evt => {
          evt.preventDefault();
          resolve();
        });
      });
      GlobalWorkerOptions.rendererPorts = [brokenPort];

      jasmine.clock().install();
      const loadingTask1 = getDocument(basicApiGetDocumentParams);
      // Expire the connection timeout.
      jasmine.clock().tick(60000);
      jasmine.clock().uninstall();

      const pdfDoc1 = await loadingTask1.promise;
      const rendererWorker1 = loadingTask1._rendererWorker;
      await expectAsync(rendererWorker1.promise).toBeRejectedWithError(
        /Connection timed out/
      );
      expect(rendererWorker1.destroyed).toBeTrue();
      expect(await renderFirstPage(pdfDoc1)).toBeFalse();
      await loadingTask1.destroy();

      const loadingTask2 = getDocument(basicApiGetDocumentParams);
      await loadingTask2.promise;
      expect(loadingTask2._rendererWorker.port).toBeNull();
      await loadingTask2.destroy();

      GlobalWorkerOptions.rendererPorts = [];
      brokenPort.terminate();
      URL.revokeObjectURL(brokenSrc);
    });
  });

  describe("PDFDocument", function () {
    let pdfLoadingTask, pdfDocument;

    beforeAll(async function () {
      pdfLoadingTask = getDocument(basicApiGetDocumentParams);
      pdfDocument = await pdfLoadingTask.promise;
    });

    afterAll(async function () {
      await pdfLoadingTask.destroy();
      pdfDocument = null;
      pdfLoadingTask = null;
    });

    function findNode(parent, node, index, check) {
      if (check(node)) {
        return [parent.children[index - 1], node];
      }
      for (let i = 0; i < node.children?.length ?? 0; i++) {
        const child = node.children[i];
        const elements = findNode(node, child, i, check);
        if (elements) {
          return elements;
        }
      }
      return null;
    }

    it("gets number of pages", function () {
      expect(pdfDocument.numPages).toEqual(3);
    });

    it("gets fingerprints", function () {
      expect(pdfDocument.fingerprints).toEqual([
        "ea8b35919d6279a369e835bde778611b",
        null,
      ]);
    });

    it("gets fingerprints, from modified document", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("annotation-tx.pdf")
      );
      const pdfDoc = await loadingTask.promise;

      expect(pdfDoc.fingerprints).toEqual([
        "3ebd77c320274649a68f10dbf3b9f882",
        "e7087346aa4b4ae0911c1f1643b57345",
      ]);

      await loadingTask.destroy();
    });

    it("gets loadingParams", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams(basicApiFileName, {
          disableAutoFetch: true,
          enableXfa: true,
        })
      );
      const pdfDoc = await loadingTask.promise;

      expect(pdfDoc.loadingParams).toEqual({
        debugTextLayerFonts: false,
        disableAutoFetch: true,
        enableXfa: true,
      });

      await loadingTask.destroy();
    });

    it("recovers a broken cross-reference to an XFA packet", async function () {
      const xdp = `
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform>
      <pageSet>
        <pageArea>
          <contentArea w="96pt" h="96pt"/>
          <medium short="96pt" long="96pt"/>
        </pageArea>
      </pageSet>
      <draw w="48pt" h="24pt"><value><text>XFA</text></value></draw>
    </subform>
  </template>
</xdp:xdp>`;
      const pdf = assemblePdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /NeedsRendering true " +
          "/AcroForm << /XFA [(xdp:xdp) 4 0 R] >> >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>\nendobj\n",
        `4 0 obj\n<< /Length ${xdp.length} >>\nstream\n${xdp}\nendstream\nendobj\n`,
      ]);
      // Point the last xref entry to the catalog instead of the XFA packet.
      const data = stringToBytes(
        bytesToString(pdf).replace(/\d{10}(?= 00000 n \ntrailer)/, "0000000009")
      );
      const loadingTask = getDocument({ data, enableXfa: true });
      const doc = await loadingTask.promise;
      expect(doc.isPureXfa).toBeTrue();
      expect(doc.numPages).toEqual(1);

      await loadingTask.destroy();
    });

    it("opens an XFA document with a broken image tree", async function () {
      const xdp = `
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform>
      <pageSet>
        <pageArea>
          <contentArea w="96pt" h="96pt"/>
          <medium short="96pt" long="96pt"/>
        </pageArea>
      </pageSet>
      <draw w="48pt" h="24pt"><value><text>XFA</text></value></draw>
    </subform>
  </template>
</xdp:xdp>`;
      // 5 1 R has the wrong generation, so fetching it throws.
      const data = buildSinglePagePdf(
        "/MediaBox [0 0 72 72]",
        [streamObject(xdp), "null"],
        "/NeedsRendering true /AcroForm << /XFA 4 0 R >> " +
          "/Names << /XFAImages 5 1 R >>"
      );
      const loadingTask = getDocument({ data, enableXfa: true });
      const doc = await loadingTask.promise;
      expect(doc.isPureXfa).toBeTrue();

      await loadingTask.destroy();
    });

    it("saves the values of the XFA fields which aren't in the data", async function () {
      const template = `
<template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
  <subform name="root">
    <pageSet>
      <pageArea>
        <contentArea w="96pt" h="96pt"/>
        <medium short="96pt" long="96pt"/>
      </pageArea>
    </pageSet>
    <field name="foo" w="48pt" h="24pt">
      <ui><textEdit/></ui><bind match="none"/>
    </field>
  </subform>
</template>`;
      const packets = [
        '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">',
        template,
        "</xdp:xdp>",
      ];
      const acroForm =
        "<< /XFA [(preamble) 4 0 R (template) 5 0 R (postamble) 6 0 R] >>";

      for (const isIndirect of [true, false]) {
        let data = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /NeedsRendering true " +
            `/AcroForm ${isIndirect ? "7 0 R" : acroForm} >>\nendobj\n`,
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>\nendobj\n",
          ...packets.map(
            (packet, i) =>
              `${i + 4} 0 obj\n<< /Length ${packet.length} >>\nstream\n${packet}\nendstream\nendobj\n`
          ),
          `7 0 obj\n${acroForm}\nendobj\n`,
        ]);
        // The second time the form packet already exists.
        for (const value of ["bar", "é"]) {
          let input;
          const open = async () => {
            const loadingTask = getDocument({ data, enableXfa: true });
            const doc = await loadingTask.promise;
            const page = await doc.getPage(1);
            input = null;
            (function walk(node) {
              if (node.name === "input") {
                input = node.attributes;
              }
              node.children?.forEach(walk);
            })(await page.getXfa());
            return { loadingTask, doc };
          };

          let { loadingTask, doc } = await open();
          doc.annotationStorage.setValue(input.dataId, { value });
          data = await doc.saveDocument();
          await loadingTask.destroy();

          ({ loadingTask, doc } = await open());
          expect(input.value).toEqual(value);
          data = await doc.getData();
          await loadingTask.destroy();
        }
      }
    });

    it("uses the fonts of an XFA document", async function () {
      if (isNodeJS) {
        pending("Requires browser font loading.");
      }
      const loadingTask = getDocument(
        buildGetDocumentParams("xfa_without_dr_fonts.pdf", { enableXfa: true })
      );
      const doc = await loadingTask.promise;
      const page = await doc.getPage(1);

      const families = new Set();
      (function walk({ attributes, children }) {
        const fontFamily = attributes?.style?.fontFamily;
        if (fontFamily) {
          families.add(fontFamily);
        }
        children?.forEach(walk);
      })(await page.getXfa());

      expect(families.size).toBeGreaterThan(0);
      for (const family of families) {
        const fontFaces = await document.fonts.load(`10px ${family}`);
        expect(fontFaces.length).withContext(family).toEqual(1);
      }

      await loadingTask.destroy();
    });

    it("gets page", async function () {
      const data = await pdfDocument.getPage(1);
      expect(data).toBeInstanceOf(PDFPageProxy);
      expect(data.pageNumber).toEqual(1);
    });

    it("gets non-existent page", async function () {
      const pageNumbers = [
        /* outOfRange = */ 100,
        /* nonInteger = */ 2.5,
        /* nonNumber = */ "1",
      ];

      for (const pageNumber of pageNumbers) {
        try {
          await pdfDocument.getPage(pageNumber);

          // Shouldn't get here.
          expect(false).toBeTrue();
        } catch (reason) {
          expect(reason).toBeInstanceOf(Error);
          expect(reason.message).toEqual("Invalid page request.");
        }
      }
    });

    it("gets page, from /Pages tree with circular reference", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("Pages-tree-refs.pdf")
      );

      const page1 = loadingTask.promise.then(pdfDoc =>
        pdfDoc.getPage(1).then(
          function (pdfPage) {
            expect(pdfPage).toBeInstanceOf(PDFPageProxy);
            expect(pdfPage.ref).toEqual({ num: 6, gen: 0 });
          },
          function (reason) {
            throw new Error("shall not fail for valid page");
          }
        )
      );

      const page2 = loadingTask.promise.then(pdfDoc =>
        pdfDoc.getPage(2).then(
          function (pdfPage) {
            throw new Error("shall fail for invalid page");
          },
          function (reason) {
            expect(reason).toBeInstanceOf(UnknownErrorException);
            expect(reason.message).toEqual(
              "Pages tree contains circular reference."
            );
          }
        )
      );

      await Promise.all([page1, page2]);
      await loadingTask.destroy();
    });

    it("gets page multiple time, with working caches", async function () {
      const promiseA = pdfDocument.getPage(1);
      const promiseB = pdfDocument.getPage(1);

      expect(promiseA).toBeInstanceOf(Promise);
      expect(promiseA).toBe(promiseB);

      const pageA = await promiseA;
      const pageB = await promiseB;

      expect(pageA).toBeInstanceOf(PDFPageProxy);
      expect(pageA).toBe(pageB);
    });

    it("gets page index", async function () {
      const ref = { num: 17, gen: 0 }; // Reference to second page.
      const pageIndex = await pdfDocument.getPageIndex(ref);
      expect(pageIndex).toEqual(1);
    });

    it("gets page index, for a non-cached page", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("pdf.pdf", {
          disableAutoFetch: true,
          disableStream: true,
        })
      );
      const pdfDoc = await loadingTask.promise;

      const ref = { num: 1427, gen: 0 }; // Reference to 500th page.
      const pageIndex = await pdfDoc.getPageIndex(ref);
      expect(pageIndex).toEqual(499);

      await loadingTask.destroy();
    });

    it("gets invalid page index", async function () {
      const pageRefs = [
        /* fontRef = */ { num: 3, gen: 0 },
        /* invalidRef = */ { num: -1, gen: 0 },
        /* nonRef = */ "qwerty",
        /* nullRef = */ null,
      ];

      const expectedErrors = [
        {
          exception: UnknownErrorException,
          message: "The reference does not point to a /Page dictionary.",
        },
        { exception: Error, message: "Invalid pageIndex request." },
        { exception: Error, message: "Invalid pageIndex request." },
        { exception: Error, message: "Invalid pageIndex request." },
      ];

      for (let i = 0, ii = pageRefs.length; i < ii; i++) {
        try {
          await pdfDocument.getPageIndex(pageRefs[i]);

          // Shouldn't get here.
          expect(false).toBeTrue();
        } catch (reason) {
          const { exception, message } = expectedErrors[i];

          expect(reason).toBeInstanceOf(exception);
          expect(reason.message).toEqual(message);
        }
      }
    });

    it("gets destinations, from /Dests dictionary", async function () {
      const destinations = await pdfDocument.getDestinations();
      expect(destinations).toEqual(
        new Map([
          ["chapter1", [{ gen: 0, num: 17 }, { name: "XYZ" }, 0, 841.89, null]],
        ])
      );
    });

    it("gets a destination, from /Dests dictionary", async function () {
      const destination = await pdfDocument.getDestination("chapter1");
      expect(destination).toEqual([
        { gen: 0, num: 17 },
        { name: "XYZ" },
        0,
        841.89,
        null,
      ]);
    });

    it("gets a non-existent destination, from /Dests dictionary", async function () {
      const destination = await pdfDocument.getDestination(
        "non-existent-named-destination"
      );
      expect(destination).toBeNull();
    });

    it("gets destinations, from /Names (NameTree) dictionary", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue6204.pdf"));
      const pdfDoc = await loadingTask.promise;
      const destinations = await pdfDoc.getDestinations();
      expect(destinations).toEqual(
        new Map([
          ["Page.1", [{ num: 1, gen: 0 }, { name: "XYZ" }, 0, 375, null]],
          ["Page.2", [{ num: 6, gen: 0 }, { name: "XYZ" }, 0, 375, null]],
        ])
      );

      await loadingTask.destroy();
    });

    it("gets destinations, from /Names (NameTree) respectively /Dests dictionary", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue19474.pdf"));
      const pdfDoc = await loadingTask.promise;
      const destinations = await pdfDoc.getDestinations();
      expect(destinations).toEqual(
        new Map([
          ["A", [{ num: 1, gen: 0 }, { name: "Fit" }]],
          ["B", [{ num: 4, gen: 0 }, { name: "Fit" }]],
          ["C", [{ num: 5, gen: 0 }, { name: "Fit" }]],
        ])
      );

      await loadingTask.destroy();
    });

    it("gets a destination, from /Names (NameTree) dictionary", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue6204.pdf"));
      const pdfDoc = await loadingTask.promise;
      const destination = await pdfDoc.getDestination("Page.1");
      expect(destination).toEqual([
        { num: 1, gen: 0 },
        { name: "XYZ" },
        0,
        375,
        null,
      ]);

      await loadingTask.destroy();
    });

    it("gets a non-existent destination, from /Names (NameTree) dictionary", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue6204.pdf"));
      const pdfDoc = await loadingTask.promise;
      const destination = await pdfDoc.getDestination(
        "non-existent-named-destination"
      );
      expect(destination).toBeNull();

      await loadingTask.destroy();
    });

    it("gets a destination, from out-of-order /Names (NameTree) dictionary (issue 10272)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue10272.pdf"));
      const pdfDoc = await loadingTask.promise;
      const destination = await pdfDoc.getDestination("link_1");
      expect(destination).toEqual([
        { num: 17, gen: 0 },
        { name: "XYZ" },
        69,
        125,
        0,
      ]);

      await loadingTask.destroy();
    });

    it("gets a destination, from /Names (NameTree) dictionary with keys using PDFDocEncoding (issue 14847)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue14847.pdf"));
      const pdfDoc = await loadingTask.promise;
      const destination = await pdfDoc.getDestination("index");
      expect(destination).toEqual([
        { num: 10, gen: 0 },
        { name: "XYZ" },
        85.039,
        728.504,
        null,
      ]);

      await loadingTask.destroy();
    });

    it("gets a destination, from /Names (NameTree) respectively /Dests dictionary", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue19474.pdf"));
      const pdfDoc = await loadingTask.promise;

      const destA = await pdfDoc.getDestination("A");
      expect(destA).toEqual([{ num: 1, gen: 0 }, { name: "Fit" }]);

      const destB = await pdfDoc.getDestination("B");
      expect(destB).toEqual([{ num: 4, gen: 0 }, { name: "Fit" }]);

      const destC = await pdfDoc.getDestination("C");
      expect(destC).toEqual([{ num: 5, gen: 0 }, { name: "Fit" }]);

      await loadingTask.destroy();
    });

    it("gets a destination, from /Dests dictionary with keys using PDFDocEncoding", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue19835.pdf"));
      const pdfDoc = await loadingTask.promise;

      const page3 = await pdfDoc.getPage(3);
      const annots = await page3.getAnnotations();

      const annot = annots.find(x => x.id === "22R");
      // Sanity check to make sure that we found the "correct" annotation.
      expect(annot.dest).toEqual(
        "\u00f2\u00ab\u00d9\u0025\u006f\u2030\u0062\u2122\u0030\u00ab\u00f4\u0047\u0016\u0142\u00e8\u00bd\u2014\u0063\u00a1\u00db"
      );

      const dest = await pdfDoc.getDestination(annot.dest);
      expect(dest).toEqual([2, { name: "XYZ" }, 34.0799999, 315.439999, 0]);

      await loadingTask.destroy();
    });

    it("gets a destination containing Unicode escape sequence (\x1b), from /Dests dictionary with keys using PDFDocEncoding", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue19835.pdf"));
      const pdfDoc = await loadingTask.promise;

      const page3 = await pdfDoc.getPage(3);
      const annots = await page3.getAnnotations();

      const annot = annots.find(x => x.id === "55R");
      // Sanity check to make sure that we found the "correct" annotation.
      expect(annot.dest).toEqual(
        "\u02d9\u0064\u002a\u0010\u000e\u0061\u00d6\u0002\u005b\u00b7\u201a\u0022\u00c5\u00da\u017e\u00bb\u00d5\u0062\u02dd\u00d1"
      );

      const dest = await pdfDoc.getDestination(annot.dest);
      expect(dest).toEqual([28, { name: "XYZ" }, 34.0799999, 73.5199999, 0]);

      await loadingTask.destroy();
    });

    it("gets a destination, from /Dests dictionary with an invalid /Names", async function () {
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100]",
          [],
          "/Names [] /Dests << /a [3 0 R /Fit] >>"
        ),
      });
      const pdfDoc = await loadingTask.promise;
      expect(await pdfDoc.getDestination("a")).toEqual([
        { num: 3, gen: 0 },
        { name: "Fit" },
      ]);
      await loadingTask.destroy();
    });

    it("gets non-string destination", async function () {
      let numberPromise = pdfDocument.getDestination(4.3);
      let booleanPromise = pdfDocument.getDestination(true);
      let arrayPromise = pdfDocument.getDestination([
        { num: 17, gen: 0 },
        { name: "XYZ" },
        0,
        841.89,
        null,
      ]);

      numberPromise = numberPromise.then(
        function () {
          throw new Error("shall fail for non-string destination.");
        },
        function (reason) {
          expect(reason).toBeInstanceOf(Error);
        }
      );
      booleanPromise = booleanPromise.then(
        function () {
          throw new Error("shall fail for non-string destination.");
        },
        function (reason) {
          expect(reason).toBeInstanceOf(Error);
        }
      );
      arrayPromise = arrayPromise.then(
        function () {
          throw new Error("shall fail for non-string destination.");
        },
        function (reason) {
          expect(reason).toBeInstanceOf(Error);
        }
      );

      await Promise.all([numberPromise, booleanPromise, arrayPromise]);
    });

    it("gets non-existent page labels", async function () {
      const pageLabels = await pdfDocument.getPageLabels();
      expect(pageLabels).toBeNull();
    });

    it("gets page labels", async function () {
      // PageLabels with Roman/Arabic numerals.
      const loadingTask0 = getDocument(buildGetDocumentParams("bug793632.pdf"));
      const promise0 = loadingTask0.promise.then(pdfDoc =>
        pdfDoc.getPageLabels()
      );

      // PageLabels with only a label prefix.
      const loadingTask1 = getDocument(buildGetDocumentParams("issue1453.pdf"));
      const promise1 = loadingTask1.promise.then(pdfDoc =>
        pdfDoc.getPageLabels()
      );

      // PageLabels identical to standard page numbering.
      const loadingTask2 = getDocument(buildGetDocumentParams("rotation.pdf"));
      const promise2 = loadingTask2.promise.then(pdfDoc =>
        pdfDoc.getPageLabels()
      );

      // PageLabels with bad "Prefix" entries.
      const loadingTask3 = getDocument(
        buildGetDocumentParams("bad-PageLabels.pdf")
      );
      const promise3 = loadingTask3.promise.then(pdfDoc =>
        pdfDoc.getPageLabels()
      );

      const pageLabels = await Promise.all([
        promise0,
        promise1,
        promise2,
        promise3,
      ]);
      expect(pageLabels[0]).toEqual(["i", "ii", "iii", "1"]);
      expect(pageLabels[1]).toEqual(["Front Page1"]);
      expect(pageLabels[2]).toEqual(["1", "2"]);
      expect(pageLabels[3]).toEqual(["X3"]);

      await Promise.all([
        loadingTask0.destroy(),
        loadingTask1.destroy(),
        loadingTask2.destroy(),
        loadingTask3.destroy(),
      ]);
    });

    it("ignores page labels that would be too long", async function () {
      for (const style of ["A", "r"]) {
        const loadingTask = getDocument({
          data: buildSinglePagePdf(
            "/MediaBox [0 0 100 100]",
            [],
            `/PageLabels << /Nums [0 << /S /${style} /St 26000000 >>] >>`
          ),
        });
        const pdfDoc = await loadingTask.promise;
        expect(await pdfDoc.getPageLabels()).toBeNull();
        await loadingTask.destroy();
      }
    });

    it("gets default page layout", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const pageLayout = await pdfDoc.getPageLayout();
      expect(pageLayout).toEqual("");

      await loadingTask.destroy();
    });

    it("gets non-default page layout", async function () {
      const pageLayout = await pdfDocument.getPageLayout();
      expect(pageLayout).toEqual("SinglePage");
    });

    it("gets default page mode", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const pageMode = await pdfDoc.getPageMode();
      expect(pageMode).toEqual("UseNone");

      await loadingTask.destroy();
    });

    it("gets the page mode of a portfolio (issue 4282)", async function () {
      // Our viewer shows the attachments.
      for (const [entries, expected, viewerExpected] of [
        ["/Collection << /View /D >>", "UseNone", "UseAttachments"],
        ["/Collection << /View /H >>", "UseNone", "UseNone"],
        [
          "/Collection << /View /D >> /PageMode /UseThumbs",
          "UseThumbs",
          "UseThumbs",
        ],
      ]) {
        const loadingTask = getDocument({
          data: buildSinglePagePdf(undefined, [], entries),
        });
        const pdfDoc = await loadingTask.promise;
        expect(await pdfDoc.getPageMode())
          .withContext(entries)
          .toEqual(expected);
        expect(await pdfDoc._getViewerPageMode())
          .withContext(entries)
          .toEqual(viewerExpected);
        await loadingTask.destroy();
      }
    });

    it("gets non-default page mode", async function () {
      const pageMode = await pdfDocument.getPageMode();
      expect(pageMode).toEqual("UseOutlines");
    });

    it("gets default viewer preferences", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const prefs = await pdfDoc.getViewerPreferences();
      expect(prefs).toBeNull();

      await loadingTask.destroy();
    });

    it("gets non-default viewer preferences", async function () {
      const loadingTask0 = getDocument(
        buildGetDocumentParams("bug1826783.pdf")
      );
      const promise0 = loadingTask0.promise.then(pdfDoc =>
        pdfDoc.getViewerPreferences()
      );

      const loadingTask1 = getDocument(buildGetDocumentParams("bug951051.pdf"));
      const promise1 = loadingTask1.promise.then(pdfDoc =>
        pdfDoc.getViewerPreferences()
      );

      const viewerPrefs = await Promise.all([promise0, promise1]);
      expect(viewerPrefs[0]).toEqual(
        new Map([
          ["Direction", "L2R"],
          ["CenterWindow", true],
          ["DisplayDocTitle", true],
          ["PrintScaling", "None"],
          ["Duplex", "Simplex"],
          ["NumCopies", 1],
        ])
      );
      expect(viewerPrefs[1]).toEqual(
        new Map([
          ["CenterWindow", true],
          ["Direction", "L2R"],
          ["DisplayDocTitle", false],
          ["FitWindow", false],
          ["HideMenubar", false],
          ["HideToolbar", false],
          ["HideWindowUI", false],
          ["NonFullScreenPageMode", "UseNone"],
          ["PrintArea", "CropBox"],
          ["PrintClip", "CropBox"],
          ["PrintScaling", "AppDefault"],
          ["ViewArea", "CropBox"],
          ["ViewClip", "CropBox"],
        ])
      );

      await Promise.all([loadingTask0.destroy(), loadingTask1.destroy()]);
    });

    it("gets default open action", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const openAction = await pdfDoc.getOpenAction();
      expect(openAction).toBeNull();

      await loadingTask.destroy();
    });

    it("gets non-default open action (with destination)", async function () {
      const openAction = await pdfDocument.getOpenAction();
      expect(openAction).toEqual(
        new Map([["dest", [{ num: 15, gen: 0 }, { name: "FitH" }, null]]])
      );
      expect(openAction.action).toBeUndefined();
    });

    it("gets non-default open action (with a named destination)", async function () {
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100]",
          [],
          "/OpenAction << /S /GoTo /D (a) >> /Names << /Dests << /Names [(a) [3 0 R /Fit]] >> >>"
        ),
      });
      const pdfDoc = await loadingTask.promise;
      expect(await pdfDoc.getOpenAction()).toEqual(
        new Map([["dest", [{ num: 3, gen: 0 }, { name: "Fit" }]]])
      );
      await loadingTask.destroy();
    });

    it("gets non-default open action (with Print action)", async function () {
      // PDF document with "Print" Named action in the OpenAction dictionary.
      const loadingTask1 = getDocument(
        buildGetDocumentParams("bug1001080.pdf")
      );
      // PDF document with "Print" Named action in the OpenAction dictionary,
      // but the OpenAction dictionary is missing the `Type` entry.
      const loadingTask2 = getDocument(
        buildGetDocumentParams("issue11442_reduced.pdf")
      );

      const promise1 = loadingTask1.promise
        .then(pdfDoc => pdfDoc.getOpenAction())
        .then(function (openAction) {
          expect(openAction).toEqual(new Map([["action", "Print"]]));

          return loadingTask1.destroy();
        });
      const promise2 = loadingTask2.promise
        .then(pdfDoc => pdfDoc.getOpenAction())
        .then(function (openAction) {
          expect(openAction).toEqual(new Map([["action", "Print"]]));

          return loadingTask2.destroy();
        });

      await Promise.all([promise1, promise2]);
    });

    it("gets non-existent attachments", async function () {
      const attachments = await pdfDocument.getAttachments();
      expect(attachments).toBeNull();
    });

    it("gets attachments", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("attachment.pdf"));
      const pdfDoc = await loadingTask.promise;
      const attachments = await pdfDoc.getAttachments();

      expect(attachments.get("foo.txt")).toEqual({
        rawFilename: "foo.txt",
        filename: "foo.txt",
        description: "",
      });

      const content = await pdfDoc.getAttachmentContent(["foo.txt"]);
      expect(content).toEqual(
        new Uint8Array([98, 97, 114, 32, 98, 97, 122, 32, 10])
      );

      await loadingTask.destroy();
    });

    it("gets attachments, with /Desc", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue18030.pdf"));
      const pdfDoc = await loadingTask.promise;
      const attachments = await pdfDoc.getAttachments();

      const { rawFilename, filename, description } =
        attachments.get("empty.pdf");
      expect(rawFilename).toEqual("Empty page.pdf");
      expect(filename).toEqual("Empty page.pdf");
      expect(description).toEqual(
        "SHA512: 06bec56808f93846f1d41ff0be4e54079c1291b860378c801c0f35f1d127a8680923ff6de59bd5a9692f01f0d97ca4f26da178ed03635fa4813d86c58a6c981a"
      );

      const content = await pdfDoc.getAttachmentContent(["empty.pdf"]);
      expect(content).toBeInstanceOf(Uint8Array);
      expect(content.length).toEqual(2357);

      await loadingTask.destroy();
    });

    it("gets attachments, with an empty /UF", async function () {
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100]",
          [],
          "/Names << /EmbeddedFiles << /Names [(a) << /UF () /F (real.txt) >>] >> >>"
        ),
      });
      const pdfDoc = await loadingTask.promise;
      const attachments = await pdfDoc.getAttachments();
      expect(attachments.get("a").filename).toEqual("real.txt");
      await loadingTask.destroy();
    });

    it("gets encrypted attachments when password is requested on demand", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("auth-event-ef-open.pdf")
      );
      const pdfDoc = await loadingTask.promise;

      let passwordRequests = 0;
      loadingTask.onPassword = (updatePassword, reason) => {
        passwordRequests++;
        expect(reason).toEqual(PasswordResponses.NEED_PASSWORD);
        updatePassword("000000");
      };

      const attachments = await pdfDoc.getAttachments();
      const { description, filename, rawFilename } =
        attachments.get("attachment.pdf");
      expect(rawFilename).toEqual("attachment.pdf");
      expect(filename).toEqual("attachment.pdf");
      expect(description).toEqual("");
      expect(attachments.get("attachment.pdf").content).toBeUndefined();

      const content = await pdfDoc.getAttachmentContent(["attachment.pdf"]);
      expect(passwordRequests).toEqual(1);
      expect(content).toBeInstanceOf(Uint8Array);

      await loadingTask.destroy();
    });

    it("re-prompts for encrypted attachments after incorrect passwords", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("auth-event-ef-open.pdf")
      );
      const pdfDoc = await loadingTask.promise;

      /** @type {Array<unknown>} */
      const reasons = [];
      loadingTask.onPassword = (updatePassword, reason) => {
        reasons.push(reason);
        if (reason === PasswordResponses.NEED_PASSWORD) {
          updatePassword("incorrect-password");
          return;
        }
        expect(reason).toEqual(PasswordResponses.INCORRECT_PASSWORD);
        updatePassword("000000");
      };

      const attachments = await pdfDoc.getAttachments();
      const { description, filename, rawFilename } =
        attachments.get("attachment.pdf");
      expect(rawFilename).toEqual("attachment.pdf");
      expect(filename).toEqual("attachment.pdf");
      expect(description).toEqual("");
      expect(attachments.get("attachment.pdf").content).toBeUndefined();

      const content = await pdfDoc.getAttachmentContent(["attachment.pdf"]);
      expect(reasons).toEqual([
        PasswordResponses.NEED_PASSWORD,
        PasswordResponses.INCORRECT_PASSWORD,
      ]);
      expect(content).toBeInstanceOf(Uint8Array);

      await loadingTask.destroy();
    });

    it("gets encrypted attachments in password-protected documents", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("encrypted-attachment.pdf", {
          password: "000000",
        })
      );
      let embeddedLoadingTask = null;

      const pdfDoc = await loadingTask.promise;
      const attachments = await pdfDoc.getAttachments();
      const attachment = attachments.get("attachment.pdf");

      expect(attachment).toBeDefined();
      expect(attachment.filename).toEqual("attachment.pdf");

      const content = await pdfDoc.getAttachmentContent(["attachment.pdf"]);
      expect(content).toBeInstanceOf(Uint8Array);

      embeddedLoadingTask = getDocument({ data: content });
      const embeddedPdfDoc = await embeddedLoadingTask.promise;
      expect(embeddedPdfDoc.numPages).toBe(1);

      await Promise.all([embeddedLoadingTask.destroy(), loadingTask.destroy()]);
    });

    it("gets javascript with printing instructions (JS action)", async function () {
      // PDF document with "JavaScript" action in the OpenAction dictionary.
      const loadingTask = getDocument(buildGetDocumentParams("issue6106.pdf"));
      const pdfDoc = await loadingTask.promise;
      const jsActions = await pdfDoc.getJSActions();

      expect(jsActions).toEqual(
        new Map([
          [
            "OpenAction",
            ["this.print({bUI:true,bSilent:false,bShrinkToFit:true});"],
          ],
        ])
      );
      expect(jsActions.get("OpenAction")[0]).toMatch(AutoPrintRegExp);

      await loadingTask.destroy();
    });

    it("gets hasJSActions, in document without javaScript", async function () {
      const hasJSActions = await pdfDocument.hasJSActions();

      expect(hasJSActions).toBeFalse();
    });

    it("gets hasJSActions, in document with javaScript", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("doc_actions.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const hasJSActions = await pdfDoc.hasJSActions();

      expect(hasJSActions).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets non-existent JSActions", async function () {
      const jsActions = await pdfDocument.getJSActions();
      expect(jsActions).toBeNull();
    });

    it("gets JSActions", async function () {
      // PDF document with "JavaScript" action in the OpenAction dictionary.
      const loadingTask = getDocument(
        buildGetDocumentParams("doc_actions.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const docActions = await pdfDoc.getJSActions();
      const page1 = await pdfDoc.getPage(1);
      const page1Actions = await page1.getJSActions();
      const page3 = await pdfDoc.getPage(3);
      const page3Actions = await page3.getJSActions();

      expect(docActions).toEqual(
        new Map([
          ["DidPrint", [`this.getField("Text2").value = "DidPrint";`]],
          ["DidSave", [`this.getField("Text2").value = "DidSave";`]],
          ["WillClose", [`this.getField("Text1").value = "WillClose";`]],
          ["WillPrint", [`this.getField("Text1").value = "WillPrint";`]],
          ["WillSave", [`this.getField("Text1").value = "WillSave";`]],
        ])
      );
      expect(page1Actions).toEqual(
        new Map([
          ["PageOpen", [`this.getField("Text1").value = "PageOpen 1";`]],
          ["PageClose", [`this.getField("Text2").value = "PageClose 1";`]],
        ])
      );
      expect(page3Actions).toEqual(
        new Map([
          ["PageOpen", [`this.getField("Text5").value = "PageOpen 3";`]],
          ["PageClose", [`this.getField("Text6").value = "PageClose 3";`]],
        ])
      );

      await loadingTask.destroy();
    });

    it("keeps the /Hide actions out of the public actions", async function () {
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100] /Annots [4 0 R 5 0 R] " +
            "/AA << /O << /S /Hide /T (text) >> >>",
          [
            "<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 65536 /T (button) " +
              "/Rect [10 10 40 30] /A << /S /Hide /T [(text) 5 0 R 9 0 R null] >> >>",
            "<< /Type /Annot /Subtype /Widget /FT /Tx /T (text) " +
              "/Rect [50 10 80 30] >>",
          ],
          "/AcroForm << /Fields [4 0 R 5 0 R] >> " +
            "/AA << /WP << /S /Hide /H false /T (text) >> >>"
        ),
      });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      expect(await pdfDoc.hasJSActions()).toBeFalse();
      expect(await pdfDoc.getJSActions()).toBeNull();
      expect(await pdfPage.getJSActions()).toBeNull();
      const [button] = await pdfPage.getAnnotations();
      const [field] = (await pdfDoc.getFieldObjects()).get("button");
      expect(button.actions).toBeNull();
      expect(field.actions).toBeNull();

      const hideAction = { hidden: true, ids: ["5R"], names: ["text"] };
      const actions = new Map([["Action", [hideAction]]]);
      expect(button._actions).toEqual(actions);
      expect(field._actions).toEqual(actions);
      expect(await pdfPage._getScripts()).toEqual(
        new Map([["PageOpen", [{ ...hideAction, ids: [] }]]])
      );
      expect(await pdfDoc._getScripts()).toEqual(
        new Map([["WillPrint", [{ hidden: false, ids: [], names: ["text"] }]]])
      );

      await loadingTask.destroy();
    });

    it("keeps a button whose /Hide action has a broken target", async function () {
      // The entry of object 5 points into another object.
      const data = bytesToString(
        buildSinglePagePdf("/MediaBox [0 0 100 100] /Annots [4 0 R]", [
          "<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 65536 /T (button) " +
            "/Rect [10 10 40 30] /A << /S /Hide /T 5 0 R >> >>",
          "(text)",
        ])
      ).replace("5 0 obj", "6 0 obj");
      const loadingTask = getDocument({ data: stringToBytes(data) });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      expect((await pdfPage.getAnnotations()).map(({ id }) => id)).toEqual([
        "4R",
      ]);
      await loadingTask.destroy();
    });

    it("gets non-existent fieldObjects", async function () {
      const fieldObjects = await pdfDocument.getFieldObjects();
      expect(fieldObjects).toBeNull();
    });

    it("gets fieldObjects", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("js-authors.pdf"));
      const pdfDoc = await loadingTask.promise;
      const fieldObjects = await pdfDoc.getFieldObjects();

      expect(fieldObjects).toEqual(
        new Map([
          [
            "Text1",
            [
              {
                id: "25R",
                value: "",
                defaultValue: "",
                multiline: false,
                password: false,
                charLimit: 0,
                comb: false,
                editable: true,
                hidden: false,
                name: "Text1",
                rect: [24.1789, 719.66, 432.22, 741.66],
                actions: null,
                page: 0,
                strokeColor: null,
                fillColor: null,
                rotation: 0,
                datetimeFormat: undefined,
                hasDatetimeHTML: false,
                type: "text",
              },
            ],
          ],
          [
            "Button1",
            [
              {
                id: "26R",
                value: "Off",
                defaultValue: null,
                exportValues: undefined,
                editable: true,
                name: "Button1",
                rect: [455.436, 719.678, 527.436, 739.678],
                hidden: false,
                actions: new Map([
                  [
                    "Action",
                    [
                      `this.getField("Text1").value = this.info.authors.join("::");`,
                    ],
                  ],
                ]),
                page: 0,
                strokeColor: null,
                fillColor: new Uint8ClampedArray([192, 192, 192]),
                rotation: 0,
                type: "button",
              },
            ],
          ],
        ])
      );

      await loadingTask.destroy();
    });

    it("gets fieldObjects with missing /P-entries", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("bug1847733.pdf"));
      const pdfDoc = await loadingTask.promise;
      const fieldObjects = await pdfDoc.getFieldObjects();

      for (const [name, objs] of fieldObjects) {
        const pageIndexes = objs.map(o => o.page);
        let expected;

        switch (name) {
          case "formID":
          case "pdf_submission_new":
          case "simple_spc":
          case "adobeWarning":
          case "typeA13[0]":
          case "typeA13[1]":
          case "typeA13[2]":
          case "typeA13[3]":
            expected = [0];
            break;
          case "typeA15[0]":
          case "typeA15[1]":
          case "typeA15[2]":
          case "typeA15[3]":
            expected = [-1, 0, 0, 0, 0];
            break;
        }
        expect(pageIndexes).toEqual(expected);
      }

      await loadingTask.destroy();
    });

    it("gets fieldObjects and skipping LinkAnnotations", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue19281.pdf"));
      const pdfDoc = await loadingTask.promise;
      const fieldObjects = await pdfDoc.getFieldObjects();

      expect(fieldObjects).toBeNull();

      await loadingTask.destroy();
    });

    it("gets non-existent signatures and signatureData", async function () {
      const signatures = await pdfDocument.getSignatures();
      expect(signatures).toBeNull();

      const signatureData = await pdfDocument.getSignatureData("qwerty");
      expect(signatureData).toBeNull();
    });

    it("gets signatures and signatureData", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue20433.pdf"));
      const pdfDoc = await loadingTask.promise;
      const signatures = await pdfDoc.getSignatures();

      expect(signatures).toEqual([
        {
          id: "70R:0-435961-437515-34098",
          fieldName: "Sig2",
          signerName: null,
          reason: null,
          location: null,
          contactInfo: null,
          signingTime: "D:20251101152937Z",
          filter: "Adobe.PPKLite",
          subFilter: "ETSI.CAdES.detached",
          signatureType: null,
          byteRange: [0, 435961, 437515, 34098],
          revisionIndex: 0,
          parentId: null,
          coversWholeDocument: true,
          modificationsAfterSignature: 0,
        },
        {
          id: "49R:0-60285-74083-357914",
          fieldName: "Sig1",
          signerName: "Richard III",
          reason: "Royal Seal of Approval",
          location: null,
          contactInfo: null,
          signingTime: "D:20251101162754+01'00'",
          filter: "Adobe.PPKLite",
          subFilter: "ETSI.CAdES.detached",
          signatureType: null,
          byteRange: [0, 60285, 74083, 357914],
          revisionIndex: 1,
          parentId: "70R:0-435961-437515-34098",
          coversWholeDocument: false,
          modificationsAfterSignature: 1,
        },
      ]);

      const sigIds = signatures.map(s => s.id);
      const sigData = await Promise.all(
        sigIds.map(id => pdfDoc.getSignatureData(id))
      );
      expect(sigData.length).toEqual(2);

      const expectedLengths = [
        {
          data0Len: 435961,
          data1Len: 34098,
          pkcs7Len: 776,
        },
        {
          data0Len: 60285,
          data1Len: 357914,
          pkcs7Len: 6898,
        },
      ];

      for (const [i, s] of sigData.entries()) {
        const { data, pkcs7 } = s;
        const { data0Len, data1Len, pkcs7Len } = expectedLengths[i];

        expect(data.length).toEqual(2);
        expect(data[0]).toBeInstanceOf(Uint8Array);
        expect(data[0].length).toEqual(data0Len);
        expect(data[1]).toBeInstanceOf(Uint8Array);
        expect(data[1].length).toEqual(data1Len);

        expect(pkcs7).toBeInstanceOf(Uint8Array);
        expect(pkcs7.length).toEqual(pkcs7Len);
      }

      await loadingTask.destroy();
    });

    it("gets signature metadata without fetching later revisions", async function () {
      const baseData = await DefaultFileReaderFactory.fetch({
        path: TEST_PDFS_PATH + "signed_verified.pdf",
      });
      const payload = new Uint8Array(2 * 65536).fill(0x41);
      const objectHeader = stringToBytes(
        `\n9 0 obj\n<< /Length ${payload.length} >>\nstream\n`
      );
      const objectFooter = stringToBytes("\nendstream\nendobj\n");
      const objectOffset = baseData.length + 1;
      const xrefOffset =
        baseData.length +
        objectHeader.length +
        payload.length +
        objectFooter.length;
      const xref = stringToBytes(
        "xref\n" +
          "9 1\n" +
          `${objectOffset.toString().padStart(10, "0")} 00000 n \n` +
          "trailer\n" +
          "<< /Size 10 /Root 1 0 R /Prev 10007 >>\n" +
          "startxref\n" +
          `${xrefOffset}\n` +
          "%%EOF\n"
      );
      const data = new Uint8Array(
        baseData.length +
          objectHeader.length +
          payload.length +
          objectFooter.length +
          xref.length
      );
      let position = 0;
      for (const part of [
        baseData,
        objectHeader,
        payload,
        objectFooter,
        xref,
      ]) {
        data.set(part, position);
        position += part.length;
      }

      const initialData = new Uint8Array(data.subarray(0, 65536));
      const transport = new PDFDataRangeTransport(data.length, initialData);
      let fetches = 0;
      transport.requestDataRange = (begin, end) => {
        fetches++;
        waitSome(() => {
          transport.onDataRange(
            begin,
            new Uint8Array(data.subarray(begin, end))
          );
        });
      };

      const loadingTask = getDocument({
        range: transport,
        rangeChunkSize: 65536,
        disableAutoFetch: true,
        disableStream: true,
      });
      const pdfDoc = await loadingTask.promise;
      const fetchesAfterLoading = fetches;
      const signatures = await pdfDoc.getSignatures();

      expect(signatures.length).toEqual(1);
      expect(signatures[0].coversWholeDocument).toBeFalse();
      expect(signatures[0].modificationsAfterSignature).toEqual(1);
      expect(fetches).toEqual(fetchesAfterLoading);

      await loadingTask.destroy();
    });

    it("gets non-existent calculationOrder", async function () {
      const calculationOrder = await pdfDocument.getCalculationOrderIds();
      expect(calculationOrder).toBeNull();
    });

    it("gets calculationOrder", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue13132.pdf"));
      const pdfDoc = await loadingTask.promise;
      const calculationOrder = await pdfDoc.getCalculationOrderIds();

      expect(calculationOrder).toEqual([
        "319R",
        "320R",
        "321R",
        "322R",
        "323R",
        "324R",
        "325R",
        "326R",
        "327R",
        "328R",
        "329R",
        "330R",
        "331R",
        "332R",
        "333R",
        "334R",
        "335R",
      ]);

      await loadingTask.destroy();
    });

    it("keeps the outline and the annotations when the attachments are broken", async function () {
      const link =
        "/Type /Annot /Subtype /Link /Rect [0 0 9 9] /Dest [3 0 R /Fit]";
      for (const files of ["6 0 R", "<< /Names [(a) << /F 6 0 R >>] >>"]) {
        const loadingTask = getDocument({
          data: buildSinglePagePdf(
            `/MediaBox [0 0 100 100] /Annots [<< ${link} >>]`,
            ["<< /First 5 0 R >>", "<< /Title (One) >>", ")"],
            `/Outlines 4 0 R /Names << /EmbeddedFiles ${files} >>`
          ),
        });
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);

        expect(await pdfDoc.getAttachments()).toBeNull();
        expect((await pdfDoc.getOutline()).length).toEqual(1);
        expect((await pdfPage.getAnnotations()).length).toEqual(1);

        await loadingTask.destroy();
      }
    });

    it("gets non-existent outline", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();
      expect(outline).toBeNull();

      await loadingTask.destroy();
    });

    it("gets outline", async function () {
      const outline = await pdfDocument.getOutline();

      // Two top level entries.
      expect(Array.isArray(outline)).toBeTrue();
      expect(outline.length).toEqual(2);

      // Make sure some basic attributes are set.
      const outlineItem = outline[1];
      expect(outlineItem.title).toEqual("Chapter 1");
      expect(Array.isArray(outlineItem.dest)).toBeTrue();
      expect(outlineItem.url).toBeNull();
      expect(outlineItem.unsafeUrl).toBeUndefined();
      expect(outlineItem.newWindow).toBeUndefined();

      expect(outlineItem.bold).toBeTrue();
      expect(outlineItem.italic).toBeFalse();
      expect(outlineItem.color).toEqual(new Uint8ClampedArray([0, 64, 128]));

      expect(outlineItem.items.length).toEqual(1);
      expect(outlineItem.items[0].title).toEqual("Paragraph 1.1");
    });

    it("gets outline containing a URL", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue3214.pdf"));
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();
      expect(Array.isArray(outline)).toBeTrue();
      expect(outline.length).toEqual(5);

      const outlineItemTwo = outline[2];
      expect(typeof outlineItemTwo.title).toEqual("string");
      expect(outlineItemTwo.dest).toBeNull();
      expect(outlineItemTwo.url).toEqual("http://google.com/");
      expect(outlineItemTwo.unsafeUrl).toEqual("http://google.com");
      expect(outlineItemTwo.newWindow).toBeUndefined();

      const outlineItemOne = outline[1];
      expect(outlineItemOne.bold).toBeFalse();
      expect(outlineItemOne.italic).toBeTrue();
      expect(outlineItemOne.color).toEqual(new Uint8ClampedArray([0, 0, 0]));

      await loadingTask.destroy();
    });

    it("gets outline, with missing title (issue 17856)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue17856.pdf"));
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();

      expect(Array.isArray(outline)).toBeTrue();
      expect(outline.length).toEqual(9);

      expect(outline[0]).toEqual({
        action: null,
        attachmentIds: undefined,
        attachment: undefined,
        attachmentDest: undefined,
        dest: "section.1",
        url: null,
        unsafeUrl: undefined,
        newWindow: undefined,
        setOCGState: undefined,
        title: "",
        color: new Uint8ClampedArray([0, 0, 0]),
        count: undefined,
        bold: false,
        italic: false,
        items: [],
      });

      await loadingTask.destroy();
    });

    it("gets outline, with dest-strings using PDFDocEncoding (issue 14864)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue14864.pdf"));
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();

      expect(Array.isArray(outline)).toBeTrue();
      expect(outline.length).toEqual(6);

      expect(outline[4]).toEqual({
        action: null,
        attachmentIds: undefined,
        attachment: undefined,
        attachmentDest: undefined,
        dest: "Händel -- Halle🎆lujah",
        url: null,
        unsafeUrl: undefined,
        newWindow: undefined,
        setOCGState: undefined,
        title: "Händel -- Halle🎆lujah",
        color: new Uint8ClampedArray([0, 0, 0]),
        count: undefined,
        bold: false,
        italic: false,
        items: [],
      });

      await loadingTask.destroy();
    });

    it("gets outline, with named-actions (issue 15367)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue15367.pdf"));
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();

      expect(Array.isArray(outline)).toBeTrue();
      expect(outline.length).toEqual(4);

      expect(outline[1]).toEqual({
        action: "PrevPage",
        attachmentIds: undefined,
        attachment: undefined,
        attachmentDest: undefined,
        dest: null,
        url: null,
        unsafeUrl: undefined,
        newWindow: undefined,
        setOCGState: undefined,
        title: "Previous Page",
        color: new Uint8ClampedArray([0, 0, 0]),
        count: undefined,
        bold: false,
        italic: false,
        items: [],
      });

      await loadingTask.destroy();
    });

    it("gets outline, with SetOCGState-actions (issue 15372)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue15372.pdf"));
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();

      expect(Array.isArray(outline)).toBeTrue();
      expect(outline.length).toEqual(1);

      expect(outline[0]).toEqual({
        action: null,
        attachmentIds: undefined,
        attachment: undefined,
        attachmentDest: undefined,
        dest: null,
        url: null,
        unsafeUrl: undefined,
        newWindow: undefined,
        setOCGState: { state: ["OFF", "ON", "50R"], preserveRB: false },
        title: "Display Layer",
        color: new Uint8ClampedArray([0, 0, 0]),
        count: undefined,
        bold: false,
        italic: false,
        items: [],
      });

      await loadingTask.destroy();
    });

    it("gets outline with non-displayable chars", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue14267.pdf"));
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();
      expect(Array.isArray(outline)).toBeTrue();
      expect(outline.length).toEqual(1);

      const outlineItem = outline[0];
      expect(outlineItem.title).toEqual("hello\x11world");

      await loadingTask.destroy();
    });

    it("gets outline, with /XYZ destinations that lack zoom parameter (issue 18408)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18408_reduced.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();

      expect(outline).toEqual([
        {
          action: null,
          attachmentIds: undefined,
          attachment: undefined,
          attachmentDest: undefined,
          dest: [{ num: 14, gen: 0 }, { name: "XYZ" }, 65, 705],
          url: null,
          unsafeUrl: undefined,
          newWindow: undefined,
          setOCGState: undefined,
          title: "Page 1",
          color: new Uint8ClampedArray([0, 0, 0]),
          count: undefined,
          bold: false,
          italic: false,
          items: [],
        },
        {
          action: null,
          attachmentIds: undefined,
          attachment: undefined,
          attachmentDest: undefined,
          dest: [{ num: 13, gen: 0 }, { name: "XYZ" }, 60, 710],
          url: null,
          unsafeUrl: undefined,
          newWindow: undefined,
          setOCGState: undefined,
          title: "Page 2",
          color: new Uint8ClampedArray([0, 0, 0]),
          count: undefined,
          bold: false,
          italic: false,
          items: [],
        },
      ]);

      await loadingTask.destroy();
    });

    it("gets outline, with /FitH destinations that lack coordinate parameter (bug 1907000)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("bug1907000_reduced.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();

      expect(outline).toEqual([
        {
          action: null,
          attachmentIds: undefined,
          attachment: undefined,
          attachmentDest: undefined,
          dest: [{ num: 14, gen: 0 }, { name: "FitH" }],
          url: null,
          unsafeUrl: undefined,
          newWindow: undefined,
          setOCGState: undefined,
          title: "Page 1",
          color: new Uint8ClampedArray([0, 0, 0]),
          count: undefined,
          bold: false,
          italic: false,
          items: [],
        },
        {
          action: null,
          attachmentIds: undefined,
          attachment: undefined,
          attachmentDest: undefined,
          dest: [{ num: 13, gen: 0 }, { name: "FitH" }],
          url: null,
          unsafeUrl: undefined,
          newWindow: undefined,
          setOCGState: undefined,
          title: "Page 2",
          color: new Uint8ClampedArray([0, 0, 0]),
          count: undefined,
          bold: false,
          italic: false,
          items: [],
        },
      ]);

      await loadingTask.destroy();
    });

    it("gets outline, with SE (Structure Element) entries", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("outlines_se.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();

      expect(outline).toEqual([
        {
          action: null,
          attachmentIds: undefined,
          attachment: undefined,
          attachmentDest: undefined,
          dest: null,
          url: null,
          unsafeUrl: undefined,
          newWindow: undefined,
          setOCGState: undefined,
          title: "P tags",
          color: new Uint8ClampedArray([0, 0, 0]),
          count: 2,
          bold: false,
          italic: false,
          items: [
            {
              action: null,
              attachmentIds: undefined,
              attachment: undefined,
              attachmentDest: undefined,
              dest: [{ num: 37, gen: 0 }, { name: "XYZ" }, null, null, null],
              url: null,
              unsafeUrl: undefined,
              newWindow: undefined,
              setOCGState: undefined,
              title: "Hello ",
              color: new Uint8ClampedArray([0, 0, 0]),
              count: undefined,
              bold: false,
              italic: false,
              items: [],
            },
            {
              action: null,
              attachmentIds: undefined,
              attachment: undefined,
              attachmentDest: undefined,
              dest: [{ num: 36, gen: 0 }, { name: "XYZ" }, null, null, null],
              url: null,
              unsafeUrl: undefined,
              newWindow: undefined,
              setOCGState: undefined,
              title: "World ",
              color: new Uint8ClampedArray([0, 0, 0]),
              count: undefined,
              bold: false,
              italic: false,
              items: [],
            },
          ],
        },
      ]);

      await loadingTask.destroy();
    });

    it("gets outline, with a broken /Parent or action", async function () {
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100]",
          [
            "<< /First 5 0 R >>",
            "<< /Title (One) /Dest [3 0 R /Fit] /Parent 7 0 R /Next 6 0 R >>",
            "<< /Title (Two) /A 7 0 R >>",
            ")",
          ],
          "/Outlines 4 0 R"
        ),
      });
      const pdfDoc = await loadingTask.promise;
      const outline = await pdfDoc.getOutline();
      expect(outline.map(({ title, dest }) => [title, dest])).toEqual([
        ["One", [{ num: 3, gen: 0 }, { name: "Fit" }]],
        ["Two", null],
      ]);
      await loadingTask.destroy();
    });

    it("keeps layers hidden when another part of the configuration is broken", async function () {
      // Object 5 can't be read, and object 6 doesn't exist.
      for (const [groups, entries] of [
        ["4 0 R 5 0 R 6 0 R", ""],
        ["4 0 R", "/AS [5 0 R]"],
        ["4 0 R", "/RBGroups [5 0 R]"],
        ["4 0 R", "/Order [5 0 R]"],
      ]) {
        const loadingTask = getDocument({
          data: buildSinglePagePdf(
            "/MediaBox [0 0 100 100]",
            ["<< /Type /OCG /Name (Hidden) >>", ")"],
            `/OCProperties << /OCGs [${groups}] /D << /OFF [4 0 R] ${entries} >> >>`
          ),
        });
        const pdfDoc = await loadingTask.promise;
        const config = await pdfDoc.getOptionalContentConfig();
        expect(Array.from(config, ([id, { visible }]) => [id, visible]))
          .withContext(groups + entries)
          .toEqual([["4R", false]]);

        await loadingTask.destroy();
      }
    });

    it("snapshots layer visibility for printing (bug 2099520)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("bug2099520.pdf"));
      const pdfDoc = await loadingTask.promise;
      const config = await pdfDoc.getOptionalContentConfig();
      const [id] = config.getOrder();
      config.setVisibility(id, false);
      const printConfig = config.getPrintConfig();

      config.setVisibility(id, true);
      expect(printConfig.getGroup(id).visible).toBeFalse();

      await loadingTask.destroy();
    });

    it("applies the usage of the layers to the screen and to the print (issue 20201)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue20201.pdf"));
      const pdfDoc = await loadingTask.promise;

      for (const [intent, expected] of [
        ["display", { print: false, view: true }],
        ["print", { print: true, view: false }],
      ]) {
        const config = await pdfDoc.getOptionalContentConfig({ intent });
        const visibility = Object.fromEntries(
          Array.from(config, ([, { name, visible }]) => [name, visible])
        );
        expect(visibility).withContext(intent).toEqual(expected);
      }
      const config = await pdfDoc.getOptionalContentConfig();
      const printVisibility = Array.from(
        config.getPrintConfig(),
        ([, { visible }]) => visible
      );
      expect(printVisibility).toEqual([true, false]);

      await loadingTask.destroy();
    });

    it("keeps a hidden layer hidden without automatic states", async function () {
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          undefined,
          [
            "<< /Type /OCG /Name (Layer) " +
              "/Usage << /View << /ViewState /ON >> >> >>",
          ],
          "/OCProperties << /OCGs [4 0 R] /D << /OFF [4 0 R] >> >>"
        ),
      });
      const pdfDoc = await loadingTask.promise;
      const config = await pdfDoc.getOptionalContentConfig();
      expect(config.getGroup("4R").visible).toBeFalse();

      await loadingTask.destroy();
    });

    it("gets non-existent permissions", async function () {
      const permissions = await pdfDocument.getPermissions();
      expect(permissions).toBeNull();
    });

    it("gets permissions", async function () {
      // Editing not allowed.
      const loadingTask0 = getDocument(
        buildGetDocumentParams("issue9972-1.pdf")
      );
      const promise0 = loadingTask0.promise.then(pdfDoc =>
        pdfDoc.getPermissions()
      );

      // Printing not allowed.
      const loadingTask1 = getDocument(
        buildGetDocumentParams("issue9972-2.pdf")
      );
      const promise1 = loadingTask1.promise.then(pdfDoc =>
        pdfDoc.getPermissions()
      );

      // Copying not allowed.
      const loadingTask2 = getDocument(
        buildGetDocumentParams("issue9972-3.pdf")
      );
      const promise2 = loadingTask2.promise.then(pdfDoc =>
        pdfDoc.getPermissions()
      );

      const totalPermissionCount = Object.keys(PermissionFlag).length;
      const permissions = await Promise.all([promise0, promise1, promise2]);

      expect(permissions[0].size).toEqual(totalPermissionCount - 1);
      expect(permissions[0].has(PermissionFlag.MODIFY_CONTENTS)).toBeFalse();

      expect(permissions[1].size).toEqual(totalPermissionCount - 2);
      expect(permissions[1].has(PermissionFlag.PRINT)).toBeFalse();
      expect(permissions[1].has(PermissionFlag.PRINT_HIGH_QUALITY)).toBeFalse();

      expect(permissions[2].size).toEqual(totalPermissionCount - 1);
      expect(permissions[2].has(PermissionFlag.COPY)).toBeFalse();

      await Promise.all([
        loadingTask0.destroy(),
        loadingTask1.destroy(),
        loadingTask2.destroy(),
      ]);
    });

    it("gets metadata", async function () {
      const { info, metadata, contentDispositionFilename, contentLength } =
        await pdfDocument.getMetadata();

      expect(info.Title).toEqual("Basic API Test");
      // Custom, non-standard, information dictionary entries.
      expect(info.Custom).toBeUndefined();
      // The following are PDF.js specific, non-standard, properties.
      expect(info.PDFFormatVersion).toEqual("1.7");
      expect(info.Language).toEqual("en");
      expect(info.EncryptFilterName).toBeNull();
      expect(info.IsLinearized).toBeFalse();
      expect(info.IsAcroFormPresent).toBeFalse();
      expect(info.IsXFAPresent).toBeFalse();
      expect(info.IsCollectionPresent).toBeFalse();
      expect(info.IsSignaturesPresent).toBeFalse();

      expect(metadata).toBeInstanceOf(Metadata);
      expect(metadata.get("dc:title")).toEqual("Basic API Test");

      expect(contentDispositionFilename).toBeNull();
      expect(contentLength).toEqual(basicApiFileLength);
    });

    it("gets metadata, with custom info dict entries", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const { info, metadata, contentDispositionFilename, contentLength } =
        await pdfDoc.getMetadata();

      expect(info.Creator).toEqual("TeX");
      expect(info.Producer).toEqual("pdfeTeX-1.21a");
      expect(info.CreationDate).toEqual("D:20090401163925-07'00'");
      // Custom, non-standard, information dictionary entries.
      expect(info.Custom).toEqual(
        new Map([
          [
            "PTEX.Fullbanner",
            "This is pdfeTeX, Version 3.141592-1.21a-2.2 (Web2C 7.5.4) kpathsea version 3.5.6",
          ],
        ])
      );
      // The following are PDF.js specific, non-standard, properties.
      expect(info.PDFFormatVersion).toEqual("1.4");
      expect(info.Language).toBeNull();
      expect(info.EncryptFilterName).toBeNull();
      expect(info.IsLinearized).toBeFalse();
      expect(info.IsAcroFormPresent).toBeFalse();
      expect(info.IsXFAPresent).toBeFalse();
      expect(info.IsCollectionPresent).toBeFalse();
      expect(info.IsSignaturesPresent).toBeFalse();

      expect(metadata).toBeNull();
      expect(contentDispositionFilename).toBeNull();
      expect(contentLength).toEqual(1016315);

      await loadingTask.destroy();
    });

    it("gets metadata, with missing PDF header (bug 1606566)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("bug1606566.pdf"));
      const pdfDoc = await loadingTask.promise;
      const { info, metadata, contentDispositionFilename, contentLength } =
        await pdfDoc.getMetadata();

      // Custom, non-standard, information dictionary entries.
      expect(info.Custom).toBeUndefined();
      // The following are PDF.js specific, non-standard, properties.
      expect(info.PDFFormatVersion).toBeNull();
      expect(info.Language).toBeNull();
      expect(info.EncryptFilterName).toBeNull();
      expect(info.IsLinearized).toBeFalse();
      expect(info.IsAcroFormPresent).toBeFalse();
      expect(info.IsXFAPresent).toBeFalse();
      expect(info.IsCollectionPresent).toBeFalse();
      expect(info.IsSignaturesPresent).toBeFalse();

      expect(metadata).toBeNull();
      expect(contentDispositionFilename).toBeNull();
      expect(contentLength).toEqual(624);

      await loadingTask.destroy();
    });

    it("gets metadata, with corrupt /Metadata XRef entry", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("PDFBOX-3148-2-fuzzed.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const { info, metadata, contentDispositionFilename, contentLength } =
        await pdfDoc.getMetadata();

      // Custom, non-standard, information dictionary entries.
      expect(info.Custom).toBeUndefined();
      // The following are PDF.js specific, non-standard, properties.
      expect(info.PDFFormatVersion).toEqual("1.6");
      expect(info.Language).toBeNull();
      expect(info.EncryptFilterName).toBeNull();
      expect(info.IsLinearized).toBeFalse();
      expect(info.IsAcroFormPresent).toBeTrue();
      expect(info.IsXFAPresent).toBeFalse();
      expect(info.IsCollectionPresent).toBeFalse();
      expect(info.IsSignaturesPresent).toBeFalse();

      expect(metadata).toBeNull();
      expect(contentDispositionFilename).toBeNull();
      expect(contentLength).toEqual(244351);

      await loadingTask.destroy();
    });

    it("gets non-existent markInfo", async function () {
      const markInfo = await pdfDocument.getMarkInfo();
      expect(markInfo).toBeNull();
    });

    it("gets markInfo", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("annotation-line.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const markInfo = await pdfDoc.getMarkInfo();

      expect(markInfo).toEqual(
        new Map([
          ["Marked", true],
          ["UserProperties", false],
          ["Suspects", false],
        ])
      );

      await loadingTask.destroy();
    });

    it("gets data", async function () {
      const data = await pdfDocument.getData();
      expect(data).toBeInstanceOf(Uint8Array);
      expect(data.length).toEqual(basicApiFileLength);
    });

    it("gets data from PDF document with JPEG image containing EXIF-data (bug 1942064)", async function () {
      const typedArrayPdf = await DefaultFileReaderFactory.fetch({
        path: TEST_PDFS_PATH + "bug1942064.pdf",
      });

      // Sanity check to make sure that we fetched the entire PDF file.
      expect(typedArrayPdf).toBeInstanceOf(Uint8Array);
      expect(typedArrayPdf.length).toEqual(10719);

      const loadingTask = getDocument({ data: typedArrayPdf.slice() });
      const pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      // Trigger parsing of the JPEG image.
      await page.getOperatorList();

      const data = await pdfDoc.getData();
      expect(data).toBeInstanceOf(Uint8Array);
      // Ensure that the EXIF-block wasn't modified.
      expect(typedArrayPdf).toEqual(data);

      await loadingTask.destroy();
    });

    it("gets download info", async function () {
      const downloadInfo = await pdfDocument.getDownloadInfo();
      expect(downloadInfo).toEqual({ length: basicApiFileLength });
    });

    it("cleans up document resources", async function () {
      await pdfDocument.cleanup();

      expect(true).toBeTrue();
    });

    it("checks that fingerprints are unique", async function () {
      const loadingTask1 = getDocument(
        buildGetDocumentParams("issue4436r.pdf")
      );
      const loadingTask2 = getDocument(buildGetDocumentParams("issue4575.pdf"));

      const data = await Promise.all([
        loadingTask1.promise,
        loadingTask2.promise,
      ]);
      const fingerprints1 = data[0].fingerprints;
      const fingerprints2 = data[1].fingerprints;

      expect(fingerprints1).not.toEqual(fingerprints2);

      expect(fingerprints1).toEqual(["657428c0628e329f9a281fb6d2d092d4", null]);
      expect(fingerprints2).toEqual(["04c7126b34a46b6d4d6e7a1eff7edcb6", null]);

      await Promise.all([loadingTask1.destroy(), loadingTask2.destroy()]);
    });

    it("saving should ignore Annotations with null `fieldValue` (issue 21582)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue21582.pdf"));
      const pdfDoc = await loadingTask.promise;

      const data = await pdfDoc.saveDocument();
      expect(data).toBeInstanceOf(Uint8Array);

      await loadingTask.destroy();
    });

    it("stays modified when something changes while saving", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue13132.pdf"));
      const pdfDoc = await loadingTask.promise;
      const { annotationStorage } = pdfDoc;
      let isModified = false;
      annotationStorage.onSetModified = () => {
        isModified = true;
      };
      annotationStorage.onResetModified = () => {
        isModified = false;
      };

      annotationStorage.setValue("319R", { value: "first" });
      let promise = pdfDoc.saveDocument();
      annotationStorage.setValue("320R", { value: "second" });
      await promise;
      expect(isModified).toBeTrue();

      promise = pdfDoc.saveDocument();
      annotationStorage.remove("319R");
      annotationStorage.remove("320R");
      await promise;
      expect(isModified).toBeTrue();

      annotationStorage.setValue("319R", { value: "third" });
      await pdfDoc.saveDocument();
      expect(isModified).toBeFalse();

      await loadingTask.destroy();
    });

    it("saves twice, and extracts the pages, at the same time", async function () {
      if (isNodeJS) {
        pending("Cannot create a bitmap from Node.js.");
      }
      const bitmap = await getImageBitmap("firefox_logo.png");
      const loadingTask = getDocument({ data: buildSinglePagePdf() });
      const pdfDoc = await loadingTask.promise;

      const save = async () => {
        const options = {
          rect: [10, 10, 90, 30],
          rotation: 0,
          pageIndex: 0,
        };
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          ...options,
          annotationType: AnnotationEditorType.FREETEXT,
          fontSize: 10,
          color: [0, 0, 0],
          value: "Hello",
        });
        // The image is encoded after creating the references of the text.
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_1", {
          ...options,
          annotationType: AnnotationEditorType.STAMP,
          bitmap: structuredClone(bitmap),
          bitmapId: "im1",
        });
        const data = await pdfDoc.saveDocument();
        return bytesToString(data).match(/\n\d+ 0 obj/g);
      };
      const expected = await save();
      const [extracted, ...saved] = await Promise.all([
        pdfDoc.extractPages([{ document: null }]),
        save(),
        save(),
      ]);
      expect(extracted).not.toBeNull();
      expect(saved).toEqual([expected, expected]);

      await loadingTask.destroy();
    });

    it("ignores the broken entries of /Info", async function () {
      const data = assemblePdf(
        [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) " +
            "/Rect [0 0 50 20] >>\nendobj\n",
          "5 0 obj\nnull\nendobj\n",
        ],
        // 5 1 R has the wrong generation, so fetching it throws.
        "/Info << /Author 5 1 R /Title (title) >> "
      );
      const loadingTask = getDocument({ data });
      const pdfDoc = await loadingTask.promise;
      const { info } = await pdfDoc.getMetadata();
      expect(info.Title).toEqual("title");
      expect(info.Author).toBeUndefined();

      pdfDoc.annotationStorage.setValue("4R", { value: "saved" });
      const saved = await pdfDoc.saveDocument();
      expect(bytesToString(saved)).toContain("/V (saved)");

      await loadingTask.destroy();
    });

    it("adds annotations to pages placed directly in /Kids", async function () {
      const page = text =>
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
        `/Contents ${text} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
      const content = streamObject(
        "/P << /MCID 0 >> BDC BT /F1 10 Tf 10 50 Td (Text) Tj ET EMC"
      );
      let data = assemblePdf(
        [
          "<< /Type /Catalog /Pages 2 0 R >>",
          `<< /Type /Pages /Kids [${page(4)} ${page(5)}] /Count 2 >>`,
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
          content,
          content,
        ].map((object, i) => `${i + 1} 0 obj\n${object}\nendobj\n`)
      );
      let loadingTask = getDocument({ data });
      let pdfDoc = await loadingTask.promise;
      const ids = [];
      for (let pageIndex = 0; pageIndex < 2; pageIndex++) {
        const pdfPage = await pdfDoc.getPage(pageIndex + 1);
        const { items } = await pdfPage.getTextContent({
          includeMarkedContent: true,
        });
        expect(mergeText(items.filter(item => item.str))).toEqual("Text");
        ids.push(items.find(({ id }) => id).id);

        pdfDoc.annotationStorage.setValue(
          `pdfjs_internal_editor_${pageIndex}`,
          {
            annotationType: AnnotationEditorType.FREETEXT,
            rect: [10, 10, 90, 30],
            rotation: 0,
            fontSize: 10,
            color: [0, 0, 0],
            value: `Note ${pageIndex}`,
            pageIndex,
          }
        );
      }
      expect(new Set(ids).size).toEqual(2);
      data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      expect(pdfDoc.numPages).toEqual(2);
      for (let pageIndex = 0; pageIndex < 2; pageIndex++) {
        const pdfPage = await pdfDoc.getPage(pageIndex + 1);
        const annotations = await pdfPage.getAnnotations();
        expect(annotations.map(({ contentsObj }) => contentsObj.str)).toEqual([
          `Note ${pageIndex}`,
        ]);
      }
      await loadingTask.destroy();
    });

    it("write a value in an annotation, save the pdf and load it", async function () {
      let loadingTask = getDocument(buildGetDocumentParams("evaljs.pdf"));
      let pdfDoc = await loadingTask.promise;
      const value = "Hello World";

      pdfDoc.annotationStorage.setValue("55R", { value });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const annotations = await pdfPage.getAnnotations();

      const field = annotations.find(annotation => annotation.id === "55R");
      expect(!!field).toBeTrue();
      expect(field.fieldValue).toEqual(value);

      await loadingTask.destroy();
    });

    it("write a value in an annotation, save the pdf and check that no font is sent to the main thread", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("evaljs.pdf"));
      const pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("55R", { value: "Hello World" });

      const data = await pdfDoc.saveDocument();
      expect(data).not.toBeNull();

      const page = await pdfDoc.getPage(1);
      expect([...page.commonObjs]).toEqual([]);

      await loadingTask.destroy();
    });

    it("embeds an externally generated FreeText appearance", async function () {
      let loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
      let pdfDoc = await loadingTask.promise;
      const rect = [12, 34, 56, 78];
      const value = "Hello from Firefox";
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
        annotationType: AnnotationEditorType.FREETEXT,
        rect,
        rotation: 0,
        fontSize: 10,
        color: [0, 0, 0],
        value,
        pageIndex: 0,
      });

      let generatedEntries;
      const data = await pdfDoc.saveDocument({
        printToPDF: entries => {
          generatedEntries = entries;
          return buildGeneratedAppearancePdf();
        },
      });
      expect(generatedEntries).toEqual([
        {
          data: {
            width: 44,
            height: 44,
            text: value,
            color: "#000000",
            fontSize: 10,
            verticalAlign: "top",
          },
        },
      ]);
      const savedString = bytesToString(data);
      // Preserve drawing operators, but drop marked-content operators.
      expect(savedString).not.toContain(`(${value}) Tj`);
      expect(savedString).toContain("/BBox [0 0 44 44]");
      expect(savedString).toContain("1 0 0 -1 0 44 cm");
      expect(savedString).toContain("0 4 40 20 re");
      expect(savedString).toContain("1 0 0 -1 2 22 Tm");
      expect(savedString).toContain("[(Array) 0.123456789012345 (operand)] TJ");
      expect(savedString).not.toContain("/NonStruct");
      expect(savedString).not.toContain("/Artifact");
      expect(savedString).not.toContain("/ActualText");
      expect(savedString).not.toContain("/MCID");
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const annotations = await page.getAnnotations();
      expect(annotations[0].contentsObj.str).toEqual(value);

      const operatorList = await page.getOperatorList({
        annotationMode: AnnotationMode.ENABLE,
      });
      expect(operatorList.fnArray).toContain(OPS.showText);

      await loadingTask.destroy();
    });

    it("copies an appearance image stream having an indirect filter", async function () {
      const hexData = "0123456789abcdef".repeat(18) + ">";
      const content = "q 44 0 0 44 0 0 cm /Im0 Do Q";
      const generated = assemblePdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] " +
          "/Resources << /XObject << /Im0 4 0 R >> >> /Contents 6 0 R >>\nendobj\n",
        "4 0 obj\n<< /Type /XObject /Subtype /Image /Width 12 /Height 12 " +
          "/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter 5 0 R " +
          `/Length ${hexData.length} >>\nstream\n${hexData}\nendstream\nendobj\n`,
        "5 0 obj\n/ASCIIHexDecode\nendobj\n",
        `6 0 obj\n<< /Length ${content.length} >>\n` +
          `stream\n${content}\nendstream\nendobj\n`,
      ]);

      let loadingTask = getDocument({ data: buildSinglePagePdf() });
      let pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
        annotationType: AnnotationEditorType.FREETEXT,
        rect: [12, 34, 56, 78],
        rotation: 0,
        fontSize: 10,
        color: [0, 0, 0],
        value: "Hello",
        pageIndex: 0,
      });

      const data = await pdfDoc.saveDocument({ printToPDF: () => generated });
      const savedString = bytesToString(data);
      expect(savedString).toContain("/Filter [/FlateDecode /ASCIIHexDecode]");
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const operatorList = await page.getOperatorList({
        annotationMode: AnnotationMode.ENABLE,
      });
      expect(operatorList.fnArray).toContain(OPS.paintImageXObject);
      await loadingTask.destroy();
    });

    it("embeds externally generated FreeText appearances sharing their font", async function () {
      let loadingTask = getDocument({ data: buildSinglePagePdf() });
      let pdfDoc = await loadingTask.promise;
      for (let i = 0; i < 2; i++) {
        pdfDoc.annotationStorage.setValue(`pdfjs_internal_editor_${i}`, {
          annotationType: AnnotationEditorType.FREETEXT,
          rect: [12 + 50 * i, 34, 56 + 50 * i, 78],
          rotation: 0,
          fontSize: 10,
          color: [0, 0, 0],
          value: `Hello n°${i}`,
          pageIndex: 0,
        });
      }

      let generatedEntries;
      const data = await pdfDoc.saveDocument({
        printToPDF: entries => {
          generatedEntries = entries;
          return buildGeneratedAppearancePdf([
            "BT /F1 10 Tf (App0) Tj ET",
            "BT /F1 10 Tf (App1) Tj ET",
          ]);
        },
      });
      expect(generatedEntries.map(entry => entry.data.text)).toEqual([
        "Hello n°0",
        "Hello n°1",
      ]);
      const savedString = bytesToString(data);
      expect(savedString).toContain("(App0) Tj");
      expect(savedString).toContain("(App1) Tj");
      expect(savedString.match(/\/Subtype \/Form/g).length).toEqual(2);
      expect(savedString.match(/\/BaseFont \/Helvetica/g).length).toEqual(1);
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const annotations = await page.getAnnotations();
      expect(annotations.map(annotation => annotation.contentsObj.str)).toEqual(
        ["Hello n°0", "Hello n°1"]
      );
      await loadingTask.destroy();
    });

    it("write a value in an annotation, save the pdf and check the value in xfa datasets (1)", async function () {
      let loadingTask = getDocument(buildGetDocumentParams("issue16081.pdf"));
      let pdfDoc = await loadingTask.promise;
      const value = "Hello World";

      pdfDoc.annotationStorage.setValue("2055R", { value });
      pdfDoc.annotationStorage.setValue("2090R", { value });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const datasets = await pdfDoc.getXFADatasets();

      const surName = getNamedNodeInXML(
        datasets.node,
        "xfa:data.PPTC_153.Page1.PersonalInformation.TitleAndNameInformation.PersonalInfo.Surname.#text"
      );
      expect(surName.nodeValue).toEqual(value);

      // The path for the date is:
      // PPTC_153[0].Page1[0].DeclerationAndSignatures[0]
      //            .#subform[2].currentDate[0]
      // and it contains a class (i.e. #subform[2]) which is irrelevant in the
      // context of datasets (it's more a template concept).
      const date = getNamedNodeInXML(
        datasets.node,
        "xfa:data.PPTC_153.Page1.DeclerationAndSignatures.currentDate.#text"
      );
      expect(date.nodeValue).toEqual(value);

      await loadingTask.destroy();
    });

    it("write a value in an annotation, save the pdf and check the value in xfa datasets (2)", async function () {
      // In this file the path to the fields are wrong but the last path element
      // is unique so we can guess what the node is.
      let loadingTask = getDocument(buildGetDocumentParams("f1040_2022.pdf"));
      let pdfDoc = await loadingTask.promise;

      pdfDoc.annotationStorage.setValue("1573R", { value: "hello" });
      pdfDoc.annotationStorage.setValue("1577R", { value: "world" });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const datasets = await pdfDoc.getXFADatasets();

      const firstName = getNamedNodeInXML(
        datasets.node,
        "xfa:data.topmostSubform.f1_02.#text"
      );
      expect(firstName.nodeValue).toEqual("hello");

      const lastName = getNamedNodeInXML(
        datasets.node,
        "xfa:data.topmostSubform.f1_06.#text"
      );
      expect(lastName.nodeValue).toEqual("world");

      await loadingTask.destroy();
    });

    it("write a new annotation, save the pdf and check that the prev entry in xref stream is correct", async function () {
      let loadingTask = getDocument(buildGetDocumentParams("bug1823296.pdf"));
      let pdfDoc = await loadingTask.promise;
      let page = await pdfDoc.getPage(1);
      const originalStructTree = await page.getStructTree();
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
        annotationType: AnnotationEditorType.FREETEXT,
        rect: [12, 34, 56, 78],
        rotation: 0,
        fontSize: 10,
        color: [0, 0, 0],
        value: "Hello PDF.js World!",
        pageIndex: 0,
      });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      page = await pdfDoc.getPage(1);
      const newStructTree = await page.getStructTree();
      expect(newStructTree).toEqual(originalStructTree);

      await loadingTask.destroy();
    });

    it("edit and write an existing annotation, save the pdf and check that the Annot array doesn't contain dup entries", async function () {
      let loadingTask = getDocument(buildGetDocumentParams("issue14438.pdf"));
      let pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
        annotationType: AnnotationEditorType.FREETEXT,
        rect: [12, 34, 56, 78],
        rotation: 0,
        fontSize: 10,
        color: [0, 0, 0],
        value: "Hello PDF.js World!",
        pageIndex: 0,
        id: "10R",
      });
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_1", {
        annotationType: AnnotationEditorType.FREETEXT,
        rect: [12, 34, 56, 78],
        rotation: 0,
        fontSize: 10,
        color: [0, 0, 0],
        value: "Hello PDF.js World!",
        pageIndex: 0,
      });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const annotations = await pdfDoc.getAnnotArray(0);

      expect(annotations).toEqual([
        "4R",
        "10R",
        "17R",
        "20R",
        "21R",
        "22R",
        "25R",
        "28R",
        "29R",
        "30R",
        "33R",
        "36R",
        "37R",
        "42R",
        "43R",
        "44R",
        "47R",
        "50R",
        "51R",
        "54R",
        "55R",
        "58R",
        "59R",
        "62R",
        "63R",
        "66R",
        "69R",
        "72R",
        "75R",
        "78R",
        "139R",
      ]);

      await loadingTask.destroy();
    });

    it("write a new annotation, save the pdf and check that the text content is correct", async function () {
      // This test helps to check that the text stream is correctly compressed
      // when saving.
      const manifesto = `
      The Mozilla Manifesto Addendum
      Pledge for a Healthy Internet

      The open, global internet is the most powerful communication and collaboration resource we have ever seen.
      It embodies some of our deepest hopes for human progress.
      It enables new opportunities for learning, building a sense of shared humanity, and solving the pressing problems
      facing people everywhere.

      Over the last decade we have seen this promise fulfilled in many ways.
      We have also seen the power of the internet used to magnify divisiveness,
      incite violence, promote hatred, and intentionally manipulate fact and reality.
      We have learned that we should more explicitly set out our aspirations for the human experience of the internet.
      We do so now.
      `.repeat(100);
      expect(manifesto.length).toEqual(79300);

      let loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
      let pdfDoc = await loadingTask.promise;
      // The initial document size (indirectly) affects the length check below.
      let typedArray = await pdfDoc.getData();
      expect(typedArray.length).toBeLessThan(5000);

      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
        annotationType: AnnotationEditorType.FREETEXT,
        rect: [10, 10, 500, 500],
        rotation: 0,
        fontSize: 1,
        color: [0, 0, 0],
        value: manifesto,
        pageIndex: 0,
      });
      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      // Ensure that the Annotation text-content was actually compressed.
      typedArray = await pdfDoc.getData();
      expect(typedArray.length).toBeLessThan(90000);

      const page = await pdfDoc.getPage(1);
      const annotations = await page.getAnnotations();

      expect(annotations[0].contentsObj.str).toEqual(manifesto);

      await loadingTask.destroy();
    });

    it("write a new stamp annotation, save the pdf and check that the same image has the same ref", async function () {
      if (isNodeJS) {
        pending("Cannot create a bitmap from Node.js.");
      }
      const bitmap = await getImageBitmap("firefox_logo.png");

      let loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
      let pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
        annotationType: AnnotationEditorType.STAMP,
        rect: [12, 34, 56, 78],
        rotation: 0,
        bitmap,
        bitmapId: "im1",
        pageIndex: 0,
      });
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_1", {
        annotationType: AnnotationEditorType.STAMP,
        rect: [112, 134, 156, 178],
        rotation: 0,
        bitmapId: "im1",
        pageIndex: 0,
      });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const opList = await page.getOperatorList();

      // The pdf contains two stamp annotations with the same image.
      // The image should be stored only once in the pdf and referenced twice.
      // So we can verify that the image is referenced twice in the opList.

      for (let i = 0; i < opList.fnArray.length; i++) {
        if (opList.fnArray[i] === OPS.paintImageXObject) {
          expect(opList.argsArray[i][0]).toEqual("img_p0_1");
        }
      }

      await loadingTask.destroy();
    });

    it("write a new stamp annotation in a tagged pdf, save and check the structure tree", async function () {
      if (isNodeJS) {
        pending("Cannot create a bitmap from Node.js.");
      }
      const bitmap = await getImageBitmap("firefox_logo.png");

      let loadingTask = getDocument(buildGetDocumentParams("bug1823296.pdf"));
      let pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
        annotationType: AnnotationEditorType.STAMP,
        rect: [128, 400, 148, 420],
        rotation: 0,
        bitmap,
        bitmapId: "im1",
        pageIndex: 0,
        structTreeParentId: "p3R_mc12",
        accessibilityData: {
          type: "Figure",
          alt: "Hello World",
        },
      });
      // Test if an alt-text using utf-16 is correctly handled.
      // The Mahjong tile code is 0x1F000.
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_1", {
        annotationType: AnnotationEditorType.STAMP,
        rect: [128, 400, 148, 420],
        rotation: 0,
        bitmap: structuredClone(bitmap),
        bitmapId: "im2",
        pageIndex: 0,
        structTreeParentId: "p3R_mc14",
        accessibilityData: {
          type: "Figure",
          alt: "Γειά σου with a Mahjong tile 🀀",
        },
      });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const tree = await page.getStructTree();
      let [predecessor, leaf] = findNode(
        null,
        tree,
        0,
        node => node.role === "Figure"
      );

      expect(predecessor).toEqual({
        role: "Span",
        children: [
          {
            type: "content",
            id: "p3R_mc12",
          },
        ],
      });

      expect(leaf).toEqual({
        role: "Figure",
        children: [
          {
            type: "annotation",
            id: "pdfjs_internal_id_477R",
          },
        ],
        alt: "Hello World",
      });

      let count = 0;
      [predecessor, leaf] = findNode(null, tree, 0, node => {
        if (node.role === "Figure") {
          count += 1;
          return count === 2;
        }
        return false;
      });

      expect(predecessor).toEqual({
        role: "Span",
        children: [
          {
            type: "content",
            id: "p3R_mc14",
          },
        ],
      });

      expect(leaf).toEqual({
        role: "Figure",
        children: [
          {
            type: "annotation",
            id: "pdfjs_internal_id_481R",
          },
        ],
        alt: "Γειά σου with a Mahjong tile 🀀",
      });

      await loadingTask.destroy();
    });

    it("write a new stamp annotation in a tagged pdf (with some MCIDs), save and check the structure tree", async function () {
      if (isNodeJS) {
        pending("Cannot create a bitmap from Node.js.");
      }
      const bitmap = await getImageBitmap("firefox_logo.png");

      let loadingTask = getDocument(
        buildGetDocumentParams("pdfjs_wikipedia.pdf")
      );
      let pdfDoc = await loadingTask.promise;
      for (let i = 0; i < 2; i++) {
        pdfDoc.annotationStorage.setValue(`pdfjs_internal_editor_${i}`, {
          annotationType: AnnotationEditorType.STAMP,
          bitmapId: `im${i}`,
          pageIndex: 0,
          rect: [257 + i, 572 + i, 286 + i, 603 + i],
          rotation: 0,
          isSvg: false,
          structTreeParentId: "p2R_mc155",
          accessibilityData: {
            type: "Figure",
            alt: `Firefox logo ${i}`,
          },
          bitmap: structuredClone(bitmap),
        });
      }

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const tree = await page.getStructTree();

      let [predecessor, figure] = findNode(
        null,
        tree,
        0,
        node => node.role === "Figure" && node.alt === "Firefox logo 1"
      );
      expect(predecessor).toEqual({
        role: "NonStruct",
        children: [
          {
            type: "content",
            id: "p2R_mc155",
          },
        ],
      });
      expect(figure).toEqual({
        role: "Figure",
        children: [
          {
            type: "annotation",
            id: "pdfjs_internal_id_420R",
          },
        ],
        alt: "Firefox logo 1",
      });

      [predecessor, figure] = findNode(
        null,
        tree,
        0,
        node => node.role === "Figure" && node.alt === "Firefox logo 0"
      );
      expect(predecessor).toEqual({
        role: "Figure",
        children: [
          {
            type: "annotation",
            id: "pdfjs_internal_id_420R",
          },
        ],
        alt: "Firefox logo 1",
      });
      expect(figure).toEqual({
        role: "Figure",
        children: [
          {
            type: "annotation",
            id: "pdfjs_internal_id_416R",
          },
        ],
        alt: "Firefox logo 0",
      });

      await loadingTask.destroy();
    });

    it("write a new stamp annotation in a tagged pdf, save, repeat and check the structure tree", async function () {
      if (isNodeJS) {
        pending("Cannot create a bitmap from Node.js.");
      }
      const blob = await getImageBlob("firefox_logo.png");

      let loadingTask, pdfDoc;
      let docParams = buildGetDocumentParams("empty.pdf");

      for (let i = 1; i <= 2; i++) {
        const bitmap = await createImageBitmap(blob);
        loadingTask = getDocument(docParams);
        pdfDoc = await loadingTask.promise;
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          annotationType: AnnotationEditorType.STAMP,
          rect: [10 * i, 10 * i, 20 * i, 20 * i],
          rotation: 0,
          bitmap,
          bitmapId: "im1",
          pageIndex: 0,
          structTreeParentId: null,
          accessibilityData: {
            type: "Figure",
            alt: `Hello World ${i}`,
          },
        });

        docParams = { data: await pdfDoc.saveDocument() };
        await loadingTask.destroy();
      }

      loadingTask = getDocument(docParams);
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const tree = await page.getStructTree();

      expect(tree).toEqual({
        children: [
          {
            role: "Figure",
            children: [
              {
                type: "annotation",
                id: "pdfjs_internal_id_18R",
              },
            ],
            alt: "Hello World 1",
          },
          {
            role: "Figure",
            children: [
              {
                type: "annotation",
                id: "pdfjs_internal_id_26R",
              },
            ],
            alt: "Hello World 2",
          },
        ],
        role: "Root",
      });

      await loadingTask.destroy();
    });

    it("write a new stamp annotation in a non-tagged pdf, save and check the structure tree", async function () {
      if (isNodeJS) {
        pending("Cannot create a bitmap from Node.js.");
      }
      const bitmap = await getImageBitmap("firefox_logo.png");

      let loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
      let pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
        annotationType: AnnotationEditorType.STAMP,
        rect: [128, 400, 148, 420],
        rotation: 0,
        bitmap,
        bitmapId: "im1",
        pageIndex: 0,
        structTreeParentId: null,
        accessibilityData: {
          type: "Figure",
          alt: "Hello World",
        },
      });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const tree = await page.getStructTree();

      expect(tree).toEqual({
        children: [
          {
            role: "Figure",
            children: [
              {
                type: "annotation",
                id: "pdfjs_internal_id_18R",
              },
            ],
            alt: "Hello World",
          },
        ],
        role: "Root",
      });

      await loadingTask.destroy();
    });

    it("write a text and a stamp annotation but no alt text (bug 1855157)", async function () {
      if (isNodeJS) {
        pending("Cannot create a bitmap from Node.js.");
      }
      const bitmap = await getImageBitmap("firefox_logo.png");

      let loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
      let pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
        annotationType: AnnotationEditorType.STAMP,
        rect: [128, 400, 148, 420],
        rotation: 0,
        bitmap,
        bitmapId: "im1",
        pageIndex: 0,
        structTreeParentId: null,
        accessibilityData: {
          type: "Figure",
          alt: "Hello World",
        },
      });
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_1", {
        annotationType: AnnotationEditorType.FREETEXT,
        color: [0, 0, 0],
        fontSize: 10,
        value: "Hello World",
        pageIndex: 0,
        rect: [
          133.2444863336475, 653.5583423367227, 191.03166882427766,
          673.363146394756,
        ],
        rotation: 0,
        structTreeParentId: null,
        id: null,
      });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const tree = await page.getStructTree();

      expect(tree).toEqual({
        children: [
          {
            role: "Figure",
            children: [
              {
                type: "annotation",
                id: "pdfjs_internal_id_18R",
              },
            ],
            alt: "Hello World",
          },
        ],
        role: "Root",
      });

      await loadingTask.destroy();
    });

    it("write an highlight annotation and delete its popup", async function () {
      let loadingTask = getDocument(
        buildGetDocumentParams("highlight_popup.pdf")
      );
      let pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
        deleted: true,
        id: "24R",
        pageIndex: 0,
        popupRef: "25R",
      });
      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const annotations = await page.getAnnotations();

      expect(annotations).toEqual([]);
      await loadingTask.destroy();
    });

    it("reuses an existing highlight popup across saves", async function () {
      let data = await DefaultFileReaderFactory.fetch({
        path: TEST_PDFS_PATH + "highlight_popup.pdf",
      });
      for (let i = 1; i <= 2; i++) {
        const loadingTask = getDocument({ data });
        const pdfDoc = await loadingTask.promise;
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          annotationType: AnnotationEditorType.HIGHLIGHT,
          id: "24R",
          pageIndex: 0,
          popup: { deleted: false, contents: `Hello ${i}` },
          popupRef: "25R",
        });
        data = await pdfDoc.saveDocument();
        await loadingTask.destroy();
      }

      const loadingTask = getDocument({ data });
      const pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const annotations = await page.getAnnotations();

      expect(annotations.length).toEqual(2);
      const [highlight, popup] = annotations;
      expect(highlight.id).toEqual("24R");
      expect(highlight.popupRef).toEqual("25R");
      expect(highlight.contentsObj.str).toEqual("Hello 2");
      expect(popup.id).toEqual("25R");
      expect(popup.annotationType).toEqual(AnnotationType.POPUP);
      expect(popup.rect.some(x => x !== 0)).toEqual(true);
      await loadingTask.destroy();
    });

    it("reuses a newly added popup across saves", async function () {
      let data = await DefaultFileReaderFactory.fetch({
        path: TEST_PDFS_PATH + "issue22124.pdf",
      });
      const rect = [613, 622, 793, 722];
      let popupRef = "";
      for (let i = 1; i <= 2; i++) {
        const loadingTask = getDocument({ data });
        const pdfDoc = await loadingTask.promise;
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          annotationType: AnnotationEditorType.HIGHLIGHT,
          id: "6R",
          pageIndex: 0,
          popup: { deleted: false, contents: `Hello ${i}`, rect },
          popupRef,
        });
        data = await pdfDoc.saveDocument();
        await loadingTask.destroy();

        if (i === 1) {
          const task = getDocument({ data: data.slice() });
          const page = await (await task.promise).getPage(1);
          ({ popupRef } = (await page.getAnnotations())[0]);
          await task.destroy();
          expect(popupRef).not.toBeNull();
        }
      }

      const loadingTask = getDocument({ data });
      const pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const annotations = await page.getAnnotations();

      expect(annotations.length).toEqual(2);
      const [highlight, popup] = annotations;
      expect(highlight.id).toEqual("6R");
      expect(highlight.popupRef).toEqual(popupRef);
      expect(highlight.contentsObj.str).toEqual("Hello 2");
      expect(popup.id).toEqual(popupRef);
      expect(popup.annotationType).toEqual(AnnotationType.POPUP);
      expect(popup.rect).toEqual(rect);
      await loadingTask.destroy();
    });

    it("write an updated stamp annotation in a tagged pdf, save and check the structure tree", async function () {
      let loadingTask = getDocument(buildGetDocumentParams("stamps.pdf"));
      let pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_1", {
        annotationType: AnnotationEditorType.STAMP,
        pageIndex: 0,
        rect: [72.5, 134.17, 246.49, 318.7],
        rotation: 0,
        isSvg: false,
        structTreeParentId: null,
        accessibilityData: {
          type: "Figure",
          alt: "The Firefox logo",
          structParent: -1,
        },
        id: "34R",
      });
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_4", {
        annotationType: AnnotationEditorType.STAMP,
        pageIndex: 0,
        rect: [335.1, 394.83, 487.17, 521.47],
        rotation: 0,
        isSvg: false,
        structTreeParentId: null,
        accessibilityData: {
          type: "Figure",
          alt: "An elephant with a red hat",
          structParent: 0,
        },
        id: "58R",
      });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const tree = await page.getStructTree();

      expect(tree.children[0].alt).toEqual("An elephant with a red hat");
      expect(tree.children[1].alt).toEqual("The Firefox logo");

      await loadingTask.destroy();
    });

    it("write an updated stamp annotation without alt text in a tagged pdf, save and check the structure tree", async function () {
      let loadingTask = getDocument(buildGetDocumentParams("stamps.pdf"));
      let pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_4", {
        annotationType: AnnotationEditorType.STAMP,
        pageIndex: 0,
        rect: [335.1, 394.83, 487.17, 521.47],
        rotation: 0,
        isSvg: false,
        structTreeParentId: null,
        accessibilityData: {
          type: "Figure",
          alt: "",
          structParent: 0,
        },
        id: "58R",
      });

      const data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const tree = await page.getStructTree();

      expect(tree.children).toEqual([
        {
          role: "Figure",
          children: [
            {
              type: "annotation",
              id: "pdfjs_internal_id_58R",
            },
          ],
        },
      ]);

      await loadingTask.destroy();
    });

    it("write an updated stamp annotation without alt text in a tagged pdf, with an ActualText, save and check the structure tree", async function () {
      const stampData = {
        annotationType: AnnotationEditorType.STAMP,
        pageIndex: 0,
        rect: [335.1, 394.83, 487.17, 521.47],
        rotation: 0,
        isSvg: false,
        structTreeParentId: null,
        id: "58R",
      };
      let loadingTask = getDocument(buildGetDocumentParams("stamps.pdf"));
      let pdfDoc = await loadingTask.promise;
      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_4", {
        ...stampData,
        accessibilityData: {
          type: "Figure",
          alt: "",
          actualText: "An elephant with a red hat",
          structParent: 0,
        },
      });

      let data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      let page = await pdfDoc.getPage(1);
      let tree = await page.getStructTree();

      // ActualText supplies the label when Alt is missing.
      expect(tree.children[0].alt).toEqual("An elephant with a red hat");

      pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_4", {
        ...stampData,
        accessibilityData: {
          type: "Figure",
          alt: "",
          structParent: 0,
        },
      });

      data = await pdfDoc.saveDocument();
      await loadingTask.destroy();

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      page = await pdfDoc.getPage(1);
      tree = await page.getStructTree();

      expect(tree.children).toEqual([
        {
          role: "Figure",
          children: [
            {
              type: "annotation",
              id: "pdfjs_internal_id_58R",
            },
          ],
        },
      ]);

      await loadingTask.destroy();
    });

    it("read content from multiline textfield containing an empty line", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue17492.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const annotations = await pdfPage.getAnnotations();

      const field = annotations.find(annotation => annotation.id === "144R");
      expect(!!field).toBeTrue();
      expect(field.fieldValue).toEqual("Several\n\nOther\nJobs");
      expect(field.textContent).toEqual(["Several", "", "Other", "Jobs"]);

      await loadingTask.destroy();
    });

    describe("Cross-origin", function () {
      let loadingTask;
      function _checkCanLoad(expectSuccess, filename, options) {
        if (isNodeJS) {
          // We can simulate cross-origin requests, but since Node.js does not
          // enforce the Same Origin Policy, requests are expected to be allowed
          // independently of withCredentials.
          pending("Cannot simulate cross-origin requests in Node.js");
        }
        const params = buildGetDocumentParams(filename, options);
        const url = new URL(params.url);
        url.hostname = getCrossOriginHostname(url.hostname);
        params.url = url.href;
        loadingTask = getDocument(params);
        return loadingTask.promise
          .then(() => loadingTask.destroy())
          .then(
            function () {
              expect(expectSuccess).toBeTrue();
            },
            function (error) {
              if (expectSuccess) {
                // For ease of debugging.
                expect(error).toEqual("There should not be any error");
              }
              expect(expectSuccess).toBeFalse();
            }
          );
      }
      function testCanLoad(filename, options) {
        return _checkCanLoad(true, filename, options);
      }
      function testCannotLoad(filename, options) {
        return _checkCanLoad(false, filename, options);
      }

      afterEach(async function () {
        if (loadingTask && !loadingTask.destroyed) {
          await loadingTask.destroy();
        }
      });

      it("server disallows cors", async function () {
        await testCannotLoad("basicapi.pdf");
      });

      it("server allows cors without credentials, default withCredentials", async function () {
        await testCanLoad("basicapi.pdf?cors=withoutCredentials");
      });

      it("server allows cors without credentials, and withCredentials=false", async function () {
        await testCanLoad("basicapi.pdf?cors=withoutCredentials", {
          withCredentials: false,
        });
      });

      it("server allows cors without credentials, but withCredentials=true", async function () {
        await testCannotLoad("basicapi.pdf?cors=withoutCredentials", {
          withCredentials: true,
        });
      });

      it("server allows cors with credentials, and withCredentials=true", async function () {
        await testCanLoad("basicapi.pdf?cors=withCredentials", {
          withCredentials: true,
        });
      });

      it("server allows cors with credentials, and withCredentials=false", async function () {
        // The server supports even more than we need, so if the previous tests
        // pass, then this should pass for sure.
        // The only case where this test fails is when the server does not reply
        // with the Access-Control-Allow-Origin header.
        await testCanLoad("basicapi.pdf?cors=withCredentials", {
          withCredentials: false,
        });
      });
    });

    describe("Get annotations by their types in the document", function () {
      it("gets editable annotations", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("tracemonkey_with_editable_annotations.pdf")
        );
        const pdfDoc = await loadingTask.promise;

        // Get all the editable annotations in the document.
        let editableAnnotations = (
          await pdfDoc.getAnnotationsByType(
            new Set([
              AnnotationType.FREETEXT,
              AnnotationType.STAMP,
              AnnotationType.INK,
              AnnotationType.HIGHLIGHT,
            ]),
            null
          )
        ).map(annotation => ({
          id: annotation.id,
          subtype: annotation.subtype,
          pageIndex: annotation.pageIndex,
        }));
        editableAnnotations.sort((a, b) => a.id.localeCompare(b.id));
        expect(editableAnnotations).toEqual([
          { id: "1000R", subtype: "FreeText", pageIndex: 12 },
          { id: "1001R", subtype: "Stamp", pageIndex: 12 },
          { id: "1011R", subtype: "Stamp", pageIndex: 13 },
          { id: "997R", subtype: "Ink", pageIndex: 13 },
          { id: "998R", subtype: "Highlight", pageIndex: 13 },
        ]);

        // Get all the editable annotations but the ones on page 12.
        editableAnnotations = (
          await pdfDoc.getAnnotationsByType(
            new Set([AnnotationType.STAMP, AnnotationType.HIGHLIGHT]),
            new Set([12])
          )
        ).map(annotation => ({
          id: annotation.id,
          subtype: annotation.subtype,
          pageIndex: annotation.pageIndex,
        }));
        editableAnnotations.sort((a, b) => a.id.localeCompare(b.id));
        expect(editableAnnotations).toEqual([
          { id: "1011R", subtype: "Stamp", pageIndex: 13 },
          { id: "998R", subtype: "Highlight", pageIndex: 13 },
        ]);
        await loadingTask.destroy();
      });

      it("gets the text of the annotations of a rendered page", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("freetexts.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const getTexts = async () =>
          (
            await pdfDoc.getAnnotationsByType(
              new Set([AnnotationType.FREETEXT])
            )
          ).map(({ textContent }) => textContent);
        const expected = await getTexts();
        expect(expected[0].join("")).not.toEqual("");
        await loadingTask.destroy();

        const loadingTask2 = getDocument(
          buildGetDocumentParams("freetexts.pdf")
        );
        const pdfDoc2 = await loadingTask2.promise;
        await (await pdfDoc2.getPage(1)).getOperatorList();
        const annotations = await pdfDoc2.getAnnotationsByType(
          new Set([AnnotationType.FREETEXT])
        );
        expect(annotations.map(({ textContent }) => textContent)).toEqual(
          expected
        );
        await loadingTask2.destroy();
      });

      it("gets editable annotations after getting annotations on page 13", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("tracemonkey_with_editable_annotations.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(13);
        await pdfPage.getAnnotations();

        // Get all the editable annotations in the document.
        const editableAnnotations = (
          await pdfDoc.getAnnotationsByType(
            new Set([
              AnnotationType.FREETEXT,
              AnnotationType.STAMP,
              AnnotationType.INK,
              AnnotationType.HIGHLIGHT,
            ]),
            null
          )
        ).map(annotation => ({
          id: annotation.id,
          subtype: annotation.subtype,
          pageIndex: annotation.pageIndex,
        }));
        editableAnnotations.sort((a, b) => a.id.localeCompare(b.id));
        expect(editableAnnotations).toEqual([
          { id: "1000R", subtype: "FreeText", pageIndex: 12 },
          { id: "1001R", subtype: "Stamp", pageIndex: 12 },
          { id: "1011R", subtype: "Stamp", pageIndex: 13 },
          { id: "997R", subtype: "Ink", pageIndex: 13 },
          { id: "998R", subtype: "Highlight", pageIndex: 13 },
        ]);

        await loadingTask.destroy();
      });
    });
  });

  describe("CMYK profiles", function () {
    const CMYK_PROFILE = "CGATS001Compat-v2-micro.icc";
    const loadingTasks = [];
    let worker;

    beforeEach(function () {
      worker = new PDFWorker({ name: "CMYKProfiles" });
    });

    afterEach(async function () {
      await Promise.all(loadingTasks.splice(0).map(task => task.destroy()));
      worker.destroy();
    });

    async function loadPage(params) {
      const task = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 10 10] /Contents 4 0 R /Annots [5 0 R]",
          [
            streamObject("1 0 0 0 k 0 0 10 10 re f 0 1 0 0 K 0 0 10 10 re S"),
            "<< /Type /Annot /Subtype /Widget /FT /Tx /T (Field) " +
              "/Rect [0 0 10 10] /C [1 0 0 0] /DA (/Helv 8 Tf 0 1 0 0 k) >>",
          ]
        ),
        iccUrl: ICC_URL,
        wasmUrl: WASM_URL,
        useWorkerFetch: false,
        worker,
        ...params,
      });
      loadingTasks.push(task);
      return (await task.promise).getPage(1);
    }

    it("loads the CMYK profile once on demand through the binary data factory", async function () {
      const fetch = spyOn(
        DefaultBinaryDataFactory.prototype,
        "fetch"
      ).and.callThrough();
      const getProfileRequests = () =>
        fetch.calls
          .allArgs()
          .flat()
          .filter(({ kind }) => kind === "iccUrl");
      const page = await loadPage();
      expect(getProfileRequests()).toEqual([]);

      const [{ fnArray, argsArray }, [annotation]] = await Promise.all([
        page.getOperatorList(),
        page.getAnnotations(),
      ]);
      expect(getProfileRequests()).toEqual([
        { kind: "iccUrl", filename: CMYK_PROFILE },
      ]);
      expect(fnArray.slice(0, 4)).toEqual([
        OPS.setFillRGBColor,
        OPS.constructPath,
        OPS.setStrokeRGBColor,
        OPS.constructPath,
      ]);
      expect(argsArray[0]).toEqual(["#00adef"]);
      expect(argsArray[2]).toEqual(["#ea028c"]);
      expect(annotation.color).toEqual(new Uint8ClampedArray([0, 173, 239]));
      expect(annotation.defaultAppearanceData.fontColor).toEqual(
        new Uint8ClampedArray([234, 2, 140])
      );
    });

    it("keeps the CMYK fallback when another document in the worker loads a profile", async function () {
      const withoutProfile = await loadPage({ iccUrl: null });
      const [annotation] = await withoutProfile.getAnnotations();
      expect(annotation.color).toEqual(new Uint8ClampedArray([0, 185, 242]));

      const withProfile = await loadPage();
      const profileOps = await withProfile.getOperatorList();
      expect(profileOps.argsArray[0]).toEqual(["#00adef"]);

      const fallbackOps = await withoutProfile.getOperatorList();
      expect(fallbackOps.argsArray[0]).toEqual(["#00b9f2"]);

      const laterPage = await loadPage({ iccUrl: null });
      const laterOps = await laterPage.getOperatorList();
      expect(laterOps.argsArray[0]).toEqual(["#00b9f2"]);
    });

    it("uses the binary data factory by default when iccUrl is missing", async function () {
      if (isNodeJS) {
        pending("Worker fetching is disabled by default in Node.js.");
      }
      const fetch = spyOn(
        DefaultBinaryDataFactory.prototype,
        "fetch"
      ).and.callThrough();
      const page = await loadPage({
        cMapUrl: CMAP_URL,
        standardFontDataUrl: STANDARD_FONT_DATA_URL,
        iccUrl: null,
        useWorkerFetch: undefined,
      });
      const { argsArray } = await page.getOperatorList();
      expect(argsArray[0]).toEqual(["#00b9f2"]);
      expect(fetch).toHaveBeenCalledWith({
        kind: "iccUrl",
        filename: CMYK_PROFILE,
      });
    });

    it("keeps the ICCBased fallback when another document in the worker loads qcms", async function () {
      const profile = await new DefaultBinaryDataFactory({
        iccUrl: ICC_URL,
      }).fetch({ kind: "iccUrl", filename: CMYK_PROFILE });
      const withoutQcms = await loadPage({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 10 10] /Contents 4 0 R " +
            "/Resources << /ColorSpace << /CS0 [/ICCBased 5 0 R] >> >>",
          [
            streamObject("/CS0 cs 1 0 0 0 sc 0 0 10 10 re f"),
            streamObject(bytesToString(profile), "/N 4"),
          ]
        ),
        useWorkerFetch: true,
        wasmUrl: null,
      });
      // The intents differ, hence the color space is parsed twice.
      const getColor = async annotationMode =>
        (await withoutQcms.getOperatorList({ annotationMode })).argsArray[0];
      expect(await getColor(AnnotationMode.DISABLE)).toEqual(["#00b9f2"]);

      const withQcms = await loadPage();
      const profileOps = await withQcms.getOperatorList();
      expect(profileOps.argsArray[0]).toEqual(["#00adef"]);

      expect(await getColor(AnnotationMode.ENABLE_FORMS)).toEqual(["#00b9f2"]);
    });
  });

  describe("Page", function () {
    const textLayerOptions = { includeTextLayerFonts: true };
    const unnormalizedTextLayerOptions = {
      ...textLayerOptions,
      enableNormalization: false,
    };
    let pdfLoadingTask, pdfDocument, page;

    beforeAll(async function () {
      pdfLoadingTask = getDocument(basicApiGetDocumentParams);
      pdfDocument = await pdfLoadingTask.promise;
      page = await pdfDocument.getPage(1);
    });

    afterAll(async function () {
      await pdfLoadingTask.destroy();
      page = null;
      pdfDocument = null;
      pdfLoadingTask = null;
    });

    it("gets page number", function () {
      expect(page.pageNumber).toEqual(1);
    });

    it("gets rotate", function () {
      expect(page.rotate).toEqual(0);
    });

    it("gets ref", function () {
      expect(page.ref).toEqual({ num: 15, gen: 0 });
    });

    it("gets default userUnit", function () {
      expect(page.userUnit).toEqual(1.0);
    });

    it("gets non-default userUnit", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue19176.pdf"));

      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      expect(pdfPage.userUnit).toEqual(72);

      await loadingTask.destroy();
    });

    it("gets view", function () {
      expect(page.view).toEqual([0, 0, 595.28, 841.89]);
    });

    it("gets view, with empty/invalid bounding boxes", async function () {
      const viewLoadingTask = getDocument(
        buildGetDocumentParams("boundingBox_invalid.pdf")
      );

      const pdfDoc = await viewLoadingTask.promise;
      const numPages = pdfDoc.numPages;
      expect(numPages).toEqual(3);

      const viewPromises = [];
      for (let i = 0; i < numPages; i++) {
        viewPromises[i] = pdfDoc.getPage(i + 1).then(pdfPage => pdfPage.view);
      }

      const [page1, page2, page3] = await Promise.all(viewPromises);
      expect(page1).toEqual([0, 0, 612, 792]);
      expect(page2).toEqual([0, 0, 800, 600]);
      expect(page3).toEqual([0, 0, 600, 800]);

      await viewLoadingTask.destroy();
    });

    it("gets viewport", function () {
      const viewport = page.getViewport({ scale: 1.5, rotation: 90 });
      expect(viewport).toBeInstanceOf(PageViewport);

      expect(viewport.viewBox).toEqual(page.view);
      expect(viewport.userUnit).toEqual(page.userUnit);
      expect(viewport.scale).toEqual(1.5);
      expect(viewport.rotation).toEqual(90);
      expect(viewport.transform).toEqual([0, 1.5, 1.5, 0, 0, 0]);
      expect(viewport.width).toEqual(1262.835);
      expect(viewport.height).toEqual(892.92);
    });

    it("gets viewport with non-default userUnit", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue19176.pdf"));

      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const viewport = pdfPage.getViewport({ scale: 1 });
      expect(viewport).toBeInstanceOf(PageViewport);

      expect(viewport.viewBox).toEqual(pdfPage.view);
      expect(viewport.userUnit).toEqual(pdfPage.userUnit);
      expect(viewport.scale).toEqual(1);
      expect(viewport.rotation).toEqual(0);
      expect(viewport.transform).toEqual([72, 0, 0, -72, 0, 792]);
      expect(viewport.width).toEqual(612);
      expect(viewport.height).toEqual(792);

      await loadingTask.destroy();
    });

    it('gets viewport with "offsetX/offsetY" arguments', function () {
      const viewport = page.getViewport({
        scale: 1,
        rotation: 0,
        offsetX: 100,
        offsetY: -100,
      });
      expect(viewport).toBeInstanceOf(PageViewport);

      expect(viewport.transform).toEqual([1, 0, 0, -1, 100, 741.89]);
    });

    it('gets viewport respecting "dontFlip" argument', function () {
      const scale = 1,
        rotation = 0;
      const viewport = page.getViewport({ scale, rotation });
      expect(viewport).toBeInstanceOf(PageViewport);

      const dontFlipViewport = page.getViewport({
        scale,
        rotation,
        dontFlip: true,
      });
      expect(dontFlipViewport).toBeInstanceOf(PageViewport);

      expect(dontFlipViewport).not.toEqual(viewport);
      expect(dontFlipViewport).toEqual(viewport.clone({ dontFlip: true }));

      expect(viewport.transform).toEqual([1, 0, 0, -1, 0, 841.89]);
      expect(dontFlipViewport.transform).toEqual([1, 0, -0, 1, 0, 0]);
    });

    it("gets viewport with invalid rotation", function () {
      expect(function () {
        page.getViewport({ scale: 1, rotation: 45 });
      }).toThrowError(
        "PageViewport: Invalid rotation, must be a multiple of 90 degrees."
      );
    });

    it("gets annotations", async function () {
      const defaultPromise = page.getAnnotations().then(function (data) {
        expect(data.length).toEqual(4);
      });

      const anyPromise = page
        .getAnnotations({ intent: "any" })
        .then(function (data) {
          expect(data.length).toEqual(4);
        });

      const displayPromise = page
        .getAnnotations({ intent: "display" })
        .then(function (data) {
          expect(data.length).toEqual(4);
        });

      const printPromise = page
        .getAnnotations({ intent: "print" })
        .then(function (data) {
          expect(data.length).toEqual(4);
        });

      await Promise.all([
        defaultPromise,
        anyPromise,
        displayPromise,
        printPromise,
      ]);
    });

    it("ignores the broken fields and /Annots", async function () {
      // 7 1 R has the wrong generation, so fetching it throws.
      for (const [annots, ids] of [
        ["[6 0 R]", ["6R"]],
        ["7 1 R", []],
      ]) {
        const data = buildTextPdf("BT /F1 10 Tf 10 100 Td (Page) Tj ET", {
          pageEntries: `/Annots ${annots}`,
          objects: [
            "<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) " +
              "/Rect [0 0 50 20] >>",
            "null",
          ],
          catalogEntries: "/AcroForm << /Fields [7 1 R 6 0 R] >>",
        });
        const loadingTask = getDocument({ data });
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);

        expect((await pdfPage.getAnnotations()).map(({ id }) => id))
          .withContext(annots)
          .toEqual(ids);
        const { fnArray } = await pdfPage.getOperatorList();
        expect(fnArray).withContext(annots).toContain(OPS.showText);
        const { items } = await pdfPage.getTextContent({
          _includeFreeTexts: true,
        });
        expect(mergeText(items)).withContext(annots).toEqual("Page");
        const fields = await pdfDoc.getFieldObjects();
        expect([...fields.keys()]).toEqual(["field"]);

        await loadingTask.destroy();
      }
    });

    it("must drop the rich text of a changed field (issue 16854)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue16854_reduced.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const { length } = await pdfDoc.getData();
      const pdfPage = await pdfDoc.getPage(1);
      const [{ hasOwnCanvas, id }] = await pdfPage.getAnnotations();
      expect(hasOwnCanvas).toBeTrue();

      pdfDoc.annotationStorage.setValue(id, { value: "foo" });
      const saved = bytesToString((await pdfDoc.saveDocument()).slice(length));
      expect(saved).toContain("/V (foo)");
      expect(saved).not.toContain("/RV");

      await loadingTask.destroy();
    });

    it("must not use a canvas for a huge annotation (issue 16197)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue16197_reduced.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const annotations = await pdfPage.getAnnotations();
      expect(annotations.map(data => data.hasOwnCanvas)).toEqual([true, false]);

      const { argsArray, fnArray } = await pdfPage.getOperatorList();
      const ownCanvas = argsArray
        .filter((_, i) => fnArray[i] === OPS.beginAnnotation)
        .map(args => args[4]);
      expect(ownCanvas).toEqual([true, false]);

      await loadingTask.destroy();
    });

    it("gets annotations containing relative URLs (bug 766086)", async function () {
      const filename = "bug766086.pdf";

      const defaultLoadingTask = getDocument(buildGetDocumentParams(filename));
      const defaultPromise = defaultLoadingTask.promise.then(async pdfDoc => {
        const pdfPage = await pdfDoc.getPage(1);
        return pdfPage.getAnnotations();
      });

      const docBaseUrlLoadingTask = getDocument(
        buildGetDocumentParams(filename, {
          docBaseUrl: "http://www.example.com/test/pdfs/qwerty.pdf",
        })
      );
      const docBaseUrlPromise = docBaseUrlLoadingTask.promise.then(
        async pdfDoc => {
          const pdfPage = await pdfDoc.getPage(1);
          return pdfPage.getAnnotations();
        }
      );

      const invalidDocBaseUrlLoadingTask = getDocument(
        buildGetDocumentParams(filename, {
          docBaseUrl: "qwerty.pdf",
        })
      );
      const invalidDocBaseUrlPromise =
        invalidDocBaseUrlLoadingTask.promise.then(async pdfDoc => {
          const pdfPage = await pdfDoc.getPage(1);
          return pdfPage.getAnnotations();
        });

      const [
        defaultAnnotations,
        docBaseUrlAnnotations,
        invalidDocBaseUrlAnnotations,
      ] = await Promise.all([
        defaultPromise,
        docBaseUrlPromise,
        invalidDocBaseUrlPromise,
      ]);

      expect(defaultAnnotations[0].url).toBeUndefined();
      expect(defaultAnnotations[0].unsafeUrl).toEqual(
        "../../0021/002156/215675E.pdf#15"
      );

      expect(docBaseUrlAnnotations[0].url).toEqual(
        "http://www.example.com/0021/002156/215675E.pdf#15"
      );
      expect(docBaseUrlAnnotations[0].unsafeUrl).toEqual(
        "../../0021/002156/215675E.pdf#15"
      );

      expect(invalidDocBaseUrlAnnotations[0].url).toBeUndefined();
      expect(invalidDocBaseUrlAnnotations[0].unsafeUrl).toEqual(
        "../../0021/002156/215675E.pdf#15"
      );

      await Promise.all([
        defaultLoadingTask.destroy(),
        docBaseUrlLoadingTask.destroy(),
        invalidDocBaseUrlLoadingTask.destroy(),
      ]);
    });

    it("gets annotations containing GoToE action (issue 8844)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue8844.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const annotations = await pdfPage.getAnnotations();

      expect(annotations.length).toEqual(1);
      expect(annotations[0].annotationType).toEqual(AnnotationType.LINK);

      const { attachmentDest, attachmentIds, attachment } = annotations[0];
      expect(attachment).toEqual({
        description: "",
        filename: "man.pdf",
        rawFilename: "man.pdf",
      });

      expect(attachmentIds).toEqual(["man.pdf"]);
      const content = await pdfDoc.getAttachmentContent(attachmentIds);
      expect(content).toBeInstanceOf(Uint8Array);
      expect(content.length).toEqual(4508);

      expect(attachmentDest).toEqual('[-1,{"name":"Fit"}]');

      await loadingTask.destroy();
    });

    it("gets annotations containing GoToE action with destination (issue 17056)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue17056.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const annotations = await pdfPage.getAnnotations();
      expect(annotations.length).toEqual(30);

      const { annotationType, attachmentDest, attachmentIds, attachment } =
        annotations[0];
      expect(annotationType).toEqual(AnnotationType.LINK);

      expect(attachment).toEqual({
        description: "",
        filename: "destination-doc.pdf",
        rawFilename: "destination-doc.pdf",
      });

      expect(attachmentIds).toEqual(["destination-doc.pdf"]);
      const content = await pdfDoc.getAttachmentContent(attachmentIds);
      expect(content).toBeInstanceOf(Uint8Array);
      expect(content.length).toEqual(10305);

      expect(attachmentDest).toEqual('[0,{"name":"Fit"}]');

      // Check that the attachments, which are identical, aren't duplicated.
      for (let i = 1, ii = annotations.length; i < ii; i++) {
        expect(annotations[i].attachment).toBe(attachment);
      }

      await loadingTask.destroy();
    });

    it("gets annotations containing nested GoToE actions (issue 21959)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue21959.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const annotations = await pdfPage.getAnnotations();
      expect(annotations.length).toEqual(3);

      for (let i = 0, ii = annotations.length; i < ii; i++) {
        const { annotationType, attachmentDest, attachmentIds, attachment } =
          annotations[i];
        expect(annotationType).toEqual(AnnotationType.LINK);

        expect(attachment).toEqual({
          description: "",
          filename: "green.pdf",
          rawFilename: "green.pdf",
        });
        expect(attachmentDest).toEqual('[0,{"name":"Fit"}]');

        const isLastAnnot = i + 1 === ii;
        expect(attachmentIds).toEqual(
          isLastAnnot ? ["green.pdf", "blue.pdf"] : ["green.pdf"]
        );

        const content = await pdfDoc.getAttachmentContent(attachmentIds);
        expect(content).toBeInstanceOf(Uint8Array);
        expect(content.length).toEqual(isLastAnnot ? 3117 : 5376);
      }

      await loadingTask.destroy();
    });

    it("gets annotations with a GoToE action to the parent document (issue 20672)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue20672.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const annotations = await pdfPage.getAnnotations();

      expect(annotations.map(a => a.parentDest)).toEqual(["page.1", "page.2"]);
      await loadingTask.destroy();
    });

    it("gets FileAttachment annotation content that stays readable after cleanup", async function () {
      // The embedded files are reachable only via the annotations (no catalog
      // `/Names` tree), so their content must survive `cleanup` by being
      // re-derivable from the xref.
      const loadingTask = getDocument(buildGetDocumentParams("bug1230933.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const annotations = await pdfPage.getAnnotations();

      const fileAnnotation = annotations.find(
        a => a.annotationType === AnnotationType.FILEATTACHMENT
      );
      const { fileIds } = fileAnnotation;
      expect(
        fileIds.length === 1 && fileIds[0].startsWith("attachmentRef:")
      ).toBeTrue();

      const before = await pdfDoc.getAttachmentContent(fileIds);
      expect(before).toBeInstanceOf(Uint8Array);
      expect(before.length).toEqual(234414);

      await pdfDoc.cleanup();

      const after = await pdfDoc.getAttachmentContent(fileIds);
      expect(after).toBeInstanceOf(Uint8Array);
      expect(after.length).toEqual(234414);

      await loadingTask.destroy();
    });

    it("gets annotations containing /Launch action with /FileSpec dictionary (issue 17846)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue17846.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const annotations = await pdfPage.getAnnotations();
      expect(annotations.length).toEqual(1);

      const { annotationType, url, unsafeUrl, newWindow } = annotations[0];
      expect(annotationType).toEqual(AnnotationType.LINK);

      expect(url).toBeUndefined();
      expect(unsafeUrl).toEqual(
        "对不起/没关系/1_1_模块1行政文件和药品信息目录.pdf"
      );
      expect(newWindow).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets text content", async function () {
      const { items, styles, lang } = await page.getTextContent();

      expect(items.length).toEqual(8);
      expect(Object.keys(styles).length).toEqual(5);
      expect(lang).toEqual("en");

      const text = mergeText(items);
      expect(text).toEqual(`Table Of Content
Chapter 1 .......................................................... 2
Paragraph 1.1 ...................................................... 3
page 1 / 3`);
    });

    it("gets text content, with correct properties (issue 8276)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue8276_reduced.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items, styles, lang } = await pdfPage.getTextContent(
        unnormalizedTextLayerOptions
      );
      expect(items.length).toEqual(1);
      // Font name will be a random object id.
      const fontName = items[0].fontName;
      expect(Object.keys(styles)).toEqual([fontName]);
      expect(lang).toBeNull();

      expect(items[0]).toEqual({
        dir: "ltr",
        fontName,
        height: 18,
        str: "Issue 8276",
        transform: new Float32Array([18, 0, 0, 18, 441.81, 708.45]),
        width: jasmine.any(Number),
        hasEOL: false,
        letterSpacing: 0,
        wordSpacing: 0,
      });
      expect(items[0].width).toBeCloseTo(77.49, 4);
      expect(styles[fontName]).toEqual({
        fontFamily: "serif",
        ascent: 0.683,
        descent: -0.217,
        vertical: false,
        textLayerFont: jasmine.objectContaining({
          name: jasmine.stringMatching(/^g_d\d+_tf\d+$/),
          data: jasmine.any(Uint8Array),
        }),
      });

      // Render the page to make sure that the font data is loaded so we can
      // check that the font name in `commonObjs` matches.
      const { canvasFactory } = pdfDoc;
      const viewport = pdfPage.getViewport({ scale: 1 });

      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });

      await renderTask.promise;
      // The canvas is no longer necessary, since we only care about the
      // `commonObjs` property being populated below.
      canvasFactory.destroy(canvasAndCtx);

      expect(pdfPage.commonObjs.has(fontName)).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets text content, with the descriptor metrics of a font with wrong ones (issue 16839)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue16839.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items, styles } = await pdfPage.getTextContent(textLayerOptions);

      // The descent in the hhea table is positive and larger than ten ems.
      const item = items.find(({ str }) => str.startsWith("Hybrid"));
      const { ascent, descent } = styles[item.fontName];
      expect(ascent).toBeCloseTo(0.765, 6);
      expect(descent).toBeCloseTo(-0.207, 6);

      // Hence the text layer font has the ascent of the descriptor.
      expect(styles[item.fontName].textLayerFont.ascent).toBeCloseTo(
        0.765 / 0.972,
        6
      );

      await loadingTask.destroy();
    });

    it("gets text content, with suffixed glyphNames (issue 22410)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue22410.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent(textLayerOptions);

      expect(mergeText(items)).toEqual("nicht The café");

      await loadingTask.destroy();
    });

    it("gets text content, with the text of the FreeText annotations (issue 15193)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("freetexts.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      expect((await pdfPage.getTextContent()).items).toEqual([]);
      const { items } = await pdfPage.getTextContent({
        _includeFreeTexts: true,
      });
      expect(mergeText(items)).toContain(
        "Hello World from Acrobat\nHello World From Firefox\n"
      );
      // The position is the one in the page.
      expect(
        Array.from(items.find(item => item.str).transform, Math.round)
      ).toEqual([14, 0, 0, 14, 47, 627]);

      await loadingTask.destroy();
    });

    it("gets the text of a FreeText annotation while the page is rendered", async function () {
      const font = name =>
        `<< /Type /Font /Subtype /Type1 /BaseFont /${name} ` +
        "/Encoding /WinAnsiEncoding >>";
      const data = buildTextPdf("BT /F1 10 Tf 10 100 Td (Page) Tj ET", {
        pageEntries: "/Annots [6 0 R]",
        objects: [
          "<< /Type /Annot /Subtype /FreeText /Rect [10 10 90 30] " +
            "/DA (/F1 10 Tf) /AP << /N 7 0 R >> >>",
          streamObject(
            "BT 0 5 Td /F2 10 Tf (Free) Tj /F3 10 Tf ( te) Tj " +
              "/F4 10 Tf (xt) Tj ET",
            "/Type /XObject /Subtype /Form /BBox [0 0 80 20] " +
              "/Resources << /Font << /F2 8 0 R /F3 9 0 R /F4 10 0 R >> >>"
          ),
          font("Times-Roman"),
          font("Courier"),
          font("Helvetica-Bold"),
        ],
      });
      // The parsing pauses while the standard fonts are fetched.
      const loadingTask = getDocument({
        data,
        useSystemFonts: false,
        standardFontDataUrl: STANDARD_FONT_DATA_URL,
      });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const options = { _includeFreeTexts: true };
      const [{ fnArray }, ...texts] = await Promise.all([
        pdfPage.getOperatorList(),
        pdfPage.getTextContent(options),
        pdfPage.getTextContent(options),
      ]);
      expect(fnArray.filter(fn => fn === OPS.showText).length).toEqual(4);
      for (const { items } of texts) {
        expect(mergeText(items)).toEqual("Page\nFree text");
      }
      await loadingTask.destroy();
    });

    it("gets text content, with a style for each font", async function () {
      const form = content =>
        streamObject(
          content,
          "/Type /XObject /Subtype /Form /BBox [0 0 80 20] " +
            "/Resources << /Font << /F1 5 0 R /F2 10 0 R >> >>"
        );
      const freeText =
        "<< /Type /Annot /Subtype /FreeText /Rect [10 10 90 30] " +
        "/DA (/F2 10 Tf) /AP << /N 8 0 R >> >>";
      const emptyText = "BT /F1 0 Tf 10 100 Td (A) Tj ET ";
      for (const [content, expected] of [
        [emptyText, "Free\nFree"],
        [emptyText + "/X1 Do", "Form\nFree\nFree"],
      ]) {
        const loadingTask = getDocument({
          data: buildTextPdf(content, {
            resources: "/XObject << /X1 9 0 R >>",
            pageEntries: "/Annots [6 0 R 7 0 R]",
            objects: [
              freeText,
              freeText,
              form("BT /F2 10 Tf 0 5 Td (Free) Tj ET"),
              form("BT /F1 10 Tf 0 5 Td (Form) Tj ET"),
              "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>",
            ],
          }),
        });
        const pdfPage = await (await loadingTask.promise).getPage(1);
        const { items, styles } = await pdfPage.getTextContent({
          _includeFreeTexts: true,
        });
        expect(mergeText(items)).toEqual(expected);
        for (const { fontName } of items) {
          if (fontName) {
            expect(styles[fontName]).withContext(content).toBeDefined();
          }
        }
        await loadingTask.destroy();
      }
    });

    it("gets text content, without the fonts of the text layer by default", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const textLayerFields = [
        "letterSpacing",
        "wordSpacing",
        "textLayerAdvance",
        "textLayerLigature",
        "textLayerStr",
      ];

      for (const enableNormalization of [true, false]) {
        const options = { enableNormalization };
        const text = await pdfPage.getTextContent(options);
        const chunks = await Array.fromAsync(
          pdfPage.streamTextContent(options)
        );
        expect(chunks).toEqual([text]);

        const fitted = await pdfPage.getTextContent({
          ...textLayerOptions,
          ...options,
        });
        expect(mergeText(text.items)).toEqual(mergeText(fitted.items));
        for (const style of Object.values(text.styles)) {
          expect(style.textLayerFont).toBeUndefined();
        }
        for (const item of text.items) {
          for (const field of textLayerFields) {
            expect(item[field]).toBeUndefined();
          }
        }
      }

      await loadingTask.destroy();
    });

    it("gets text content, with the fonts of the text layer", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const { items, styles } = await pdfPage.getTextContent(
        unnormalizedTextLayerOptions
      );
      const item = items.find(({ str }) => str.startsWith("identi\ufb01es "));
      const { textLayerFont } = styles[item.fontName];
      expect(textLayerFont.name).toMatch(/^g_d\d+_tf\d+$/);
      expect(textLayerFont.ascent).toBeGreaterThan(0.5);
      expect(textLayerFont.ascent).toBeLessThan(0.95);

      const font = new FontTestData(textLayerFont.data);
      let width = 0;
      for (const char of item.textLayerStr ?? item.str) {
        width +=
          (font.getAdvance(char.codePointAt(0)) * textLayerFont.advanceScale) /
          1000;
        if (char === " ") {
          width += item.wordSpacing;
        }
      }
      const fontSize = Math.hypot(item.transform[2], item.transform[3]);
      expect(width * fontSize).toBeCloseTo(item.width, 0);

      await loadingTask.destroy();
    });

    describe("text layer extraction", function () {
      let loadingTask;
      async function loadPage(params, pageNumber = 1) {
        loadingTask = getDocument(params);
        return (await loadingTask.promise).getPage(pageNumber);
      }

      afterEach(async function () {
        await loadingTask?.destroy();
        loadingTask = null;
      });

      function loadTextPage(content, options) {
        return loadPage({ data: buildTextPdf(content, options) });
      }

      function loadToUnicodeTextPage(content, mappings, encoding) {
        return loadPage({
          data: buildToUnicodeTextPdf(content, mappings, encoding),
        });
      }

      async function checkTextItems(pdfPage, check, options) {
        for (const includeTextLayerFonts of [false, true]) {
          const { items } = await pdfPage.getTextContent({
            ...options,
            includeTextLayerFonts,
          });
          check(items);
        }
      }

      function checkText(pdfPage, expected, options) {
        return checkTextItems(
          pdfPage,
          items => {
            const actual =
              typeof expected === "string"
                ? mergeText(items)
                : items.map(({ type, str }) => type ?? str);
            expect(actual).toEqual(expected);
          },
          options
        );
      }

      async function expectText(content, expected, font) {
        await checkText(await loadTextPage(content, font), expected);
      }

      it("gets text content for TeX fonts without ToUnicode data", async function () {
        const pdfPage = await loadPage(
          buildGetDocumentParams("tex_glyph_names.pdf")
        );
        await checkText(
          pdfPage,
          `MSAM10
0x ⊡ ⊞ ⊠ □ ■ · ♢ ♦ ⟳ ⟲ ⇌ ⇋ ⊟ ⊩ ⊪ ⊨
1x ↠ ↞ ⇔ ⇒ ⇈ ⇊ ↾ ⇂ ↿ ⇃ ↣ ↢ ⇆ ⇄ ↰ ↱
2x ⇝ ↭ ↫ ↬ ⊜ ≿ ≳ ⪆ ⊸ ∴ ∵ ≑ ≜ ≾ ≲ ⪅
3x ⪕ ⪖ ⋞ ⋟ ≼ ≦ ⩽ ≶ ‵ − ≓ ≒ ≽ ≧ ⩾ ≷
4x ⊏ ⊐ ▷ ◁ ⊵ ⊴ ⋆ ≬ ▼ ▶ ◀ → ← △ ▲ ▽
5x ≖ ⋚ ⋛ ⪋ ⪌ ¥ ⇛ ⇚ ✓ ⊻ ⊼ ⩞ ∠ ∡ ∢ ∝
6x ⌣ ⌢ ⋐ ⋑ ⋓ ⋒ ⋏ ⋎ ⋋ ⋌ ⫅ ⫆ ≏ ≎ ≪≫
7x ⌜ ⌝ ® Ⓢ ⋔ ∔ ∽ ⋍ ⌞ ⌟ ✠ ∁ ⊺ ⊚ ⊛ ⊖
MSBM10
0x ≨ ≩ ≰ ≱ ≮ ≯ ⊀ ⊁ ≨ ≩ ⩽̸ ⩾̸ ⪇ ⪈ ⪯̸ ⪰̸
1x ⋨ ⋩ ⋦ ⋧ ≦̸ ≧̸ ⪵ ⪶ ⪹ ⪺ ⪉ ⪊ ≁ ≇ ⧸ ⧹
2x ⊊ ⊋ ⫅̸ ⫆̸ ⫋ ⫌ ⫋ ⫌ ⊊ ⊋ ⊈ ⊉ ∦ ∤ ∤ ∦
3x ⊬ ⊮ ⊭ ⊯ ⋭ ⋬ ⋪ ⋫ ↚ ↛ ⇍ ⇏ ⇎ ↮ ⋇ ∅
4x ∄ A B C D E F G H I J K L M N O
5x P Q R S T U V W X Y Ẑ̂˜˜
6x Ⅎ ⅁ ℧ ð ≂ ℶ ℷ ℸ ⋖ ⋗ ⋉ ⋊
7x ∣ ∥ ∖ ∼ ≈ ≊ ≿ ≾ ↶ ↷ ϝ ϰ k ℏ ℏ ϶
Computer Modern and Latin Modern
CMSY10: ♣ ♢ ♡ ♠
LMMathSymbols10: ♣ ♢ ♡ ♠
CMMI10: 0123456789
LMRoman10: STRASSE`
        );
      });

      it("gets text content for the ZapfDingbats glyph names", async function () {
        const pdfPage = await loadTextPage(
          "BT /F2 20 Tf 10 150 Td (3H\x80) Tj ET",
          {
            objects: [
              "<< /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >>",
            ],
            fonts: "/F2 6 0 R",
          }
        );
        await checkText(pdfPage, "✓★❨");
      });

      it("extracts distinct characters for glyphs whose codes are controls", async function () {
        const pdfPage = await loadPage(buildGetDocumentParams("issue2799.pdf"));
        await checkTextItems(pdfPage, items => {
          expect(mergeText(items)).toContain(
            "\u{100008} \u{100009} \u{10000a}"
          );
        });
      });

      it("preserves mapped whitespace and moves other mapped controls to private use", async function () {
        const pdfPage = await loadToUnicodeTextPage(
          "BT /F1 20 Tf 10 150 Td (aXbYcZ) Tj ET",
          [
            ["X", "\t"],
            ["Y", "\x01"],
            ["Z", "\u009f"],
          ]
        );
        await checkText(pdfPage, "a b\u{100001}c\u{10009f}");
      });

      it("ignores the glyphs mapped to U+0000 around kashida strokes", async function () {
        // As in ar.pdf, blank glyphs surround the kashida stroke and TJ moves
        // the cursor back over them. Code 1 is unassigned in WinAnsiEncoding.
        // The letters are drawn from left to right: meem, seen, beh.
        const pdfPage = await loadToUnicodeTextPage(
          "BT /F1 20 Tf 10 150 Td [(a\\001) 556 (\\001b\\001)] TJ ET " +
            "1 w 32.24 150 m 33.24 150 l S " +
            "BT /F1 20 Tf 27.68 150 Td (\\001c) Tj ET",
          [
            ["\x01", "\0"],
            ["a", "م"],
            ["b", "س"],
            ["c", "ب"],
          ]
        );
        await checkTextItems(pdfPage, items => {
          expect(items.map(({ str, dir }) => [str, dir])).toEqual([
            ["بسم", "rtl"],
          ]);
        });
      });

      it("takes the characters of the glyphs mapped to U+0000 from the font", async function () {
        // The ToUnicode map gives U+0000 for the mathematical italic letters,
        // which are in the Unicode cmap of the embedded Cambria Math font.
        const pdfPage = await loadPage(
          buildGetDocumentParams("issue13193.pdf")
        );
        await checkText(pdfPage, "∘∠⊥𝐴𝐵𝐶𝐷𝐸𝐹𝐺𝐻𝑀𝑂𝑅𝑆𝑎𝑏𝑐𝑚−△");
      });

      it("recovers U+0000 mappings from the encoding and respects .notdef", async function () {
        const pdfPage = await loadToUnicodeTextPage(
          "BT /F1 20 Tf 10 150 Td (ABCXYZ) Tj ET",
          [
            ["B", "\0"],
            ["Y", "\0"],
          ],
          "<< /BaseEncoding /WinAnsiEncoding /Differences [89 /.notdef] >>"
        );
        await checkText(pdfPage, "ABCX Z");
      });

      it("mirrors the characters of the glyphs mapped to U+0000 as drawn", async function () {
        // The parenthesis is drawn on the left of the RTL letters.
        const pdfPage = await loadToUnicodeTextPage(
          "BT /F1 20 Tf 10 150 Td (\\)ba) Tj ET",
          [
            [")", "\0"],
            ["a", "א"],
            ["b", "ב"],
          ]
        );
        await checkText(pdfPage, "אב(");
      });

      it("takes the characters of the glyphs mapped to U+0000 from their names", async function () {
        // The ToUnicode map of the embedded CMSY8 font gives U+0000 for its
        // circlecopyrt glyph.
        const pdfPage = await loadPage(buildGetDocumentParams("issue7014.pdf"));
        await checkTextItems(pdfPage, items => {
          expect(mergeText(items)).toContain("Copyright c© 2009 ACM");
        });
      });

      it("keeps a character for the char code 0 without a ToUnicode map", async function () {
        const pdfPage = await loadPage(buildGetDocumentParams("issue5377.pdf"));
        await checkTextItems(pdfPage, items => {
          expect(mergeText(items)).toContain("\u{100000} \u{100001} ￾");
        });
      });

      async function expectTextWithAndWithoutMarkedContent(
        pdfPage,
        expectedText,
        expectedWithMarkers = expectedText
      ) {
        await checkText(pdfPage, expectedText, { enableMarkedContent: false });
        await checkText(pdfPage, expectedWithMarkers);
      }

      it("streams page and form text together in order", async function () {
        const pdfPage = await loadPage({
          data: buildSinglePagePdf(
            "/MediaBox [0 0 100 100] /Contents 6 0 R " +
              "/Resources << /Font << /F1 4 0 R >> /XObject << /X1 5 0 R >> >>",
            [
              "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
              streamObject(
                "BT /F1 10 Tf 10 50 Td (Form) Tj ET",
                "/Type /XObject /Subtype /Form /BBox [0 0 100 100] " +
                  "/Resources << /Font << /F1 4 0 R >> >>"
              ),
              streamObject(
                "BT /F1 10 Tf 10 80 Td (Before) Tj ET /X1 Do " +
                  "BT /F1 10 Tf 10 20 Td (After) Tj ET"
              ),
            ]
          ),
          standardFontDataUrl: STANDARD_FONT_DATA_URL,
          wasmUrl: WASM_URL,
        });

        for (const includeTextLayerFonts of [false, true]) {
          const chunks = await Array.fromAsync(
            pdfPage.streamTextContent({ includeTextLayerFonts })
          );
          expect(
            chunks.map(({ items }) => mergeText(items).replaceAll(/\s/g, ""))
          ).toEqual(["BeforeFormAfter"]);
        }
      });

      it("ends the line of a run collected before the text drawn below it", async function () {
        // Reloading the font after Q collects A before C shows that B, which
        // could be a subscript, starts a new line.
        await expectText(
          "q BT /F1 20 Tf 10 150 Td /P <</MCID 0>> BDC (A) Tj EMC ET Q " +
            "BT /F1 8 Tf 25 135 Td (B) Tj 0 -30 Td (C) Tj ET",
          "A\nB\nC"
        );
      });

      it("preserves letter-spaced words with a ToUnicode space (issue 22626)", async function () {
        const pdfPage = await loadPage(
          buildGetDocumentParams("issue22626.pdf")
        );
        const { items } = await pdfPage.getTextContent();
        expect(mergeText(items)).toEqual("TRACK TACK");
      });

      it("omits spaces where TJ cancels negative character spacing (issue 11306)", async function () {
        const pdfPage = await loadPage(
          buildGetDocumentParams("issue11306.pdf"),
          4
        );
        const { items } = await pdfPage.getTextContent();
        expect(mergeText(items)).toContain("Young Lady, You're Scaring Me");
      });

      it("extracts whitespace hidden by TJ or around the words of a line", async function () {
        const spaces = [
          ["U+0020 SPACE"],
          ["U+00A0 NO-BREAK SPACE"],
          ["U+0009 TAB"],
          ["U+2002 EN SPACE"],
          ["U+2003 EM SPACE"],
          ["U+2007 FIGURE SPACE"],
          ["U+2009 THIN SPACE"],
          ["U+200A HAIR SPACE"],
          ["U+202F NARROW NO-BREAK SPACE"],
          ["U+205F MEDIUM MATH SPACE"],
          ["U+3000 IDEOGRAPHIC SPACE"],
          // Dropped when hidden, inferred from the visible gap otherwise.
          ["U+200B ZERO WIDTH SPACE", ""],
        ];
        const hiddenText = spaces
          .map(([label, space = " "]) => `${label} Hello${space}World`)
          .join("\n");
        const pdfPage = await loadPage(
          buildGetDocumentParams("hidden_whitespace.pdf")
        );
        await checkText(pdfPage, hiddenText);

        const doc = await loadingTask.promise;
        await checkText(
          await doc.getPage(2),
          [
            "4 leading, 3 inner, 2 trailing whitespace chars",
            ...spaces.flatMap(([label, space]) => [
              label,
              space
                ? "    Hello   World  ".replaceAll(" ", space)
                : "Hello World",
            ]),
          ].join("\n")
        );

        // "World" is moved back over the end of the "o", after its origin.
        await checkText(
          await doc.getPage(3),
          `TJ moves World back by 500 units\n${hiddenText}`
        );
      });

      it("doesn't add a space in tracked text at marked content without structure", async function () {
        await expectText(
          `BT /F1 20 Tf 10 150 Td
             [(H) -200 (e) -200 (l) -200 (l) -200 (o) -600] TJ
             /Span << /Lang (en) >> BDC [(W) -200 (o) -200] TJ EMC
             [(r) -200 (l) -200 (d)] TJ
           ET`,
          "Hello World"
        );
      });

      it("keeps a word gap with negative character spacing", async function () {
        await expectText(
          "BT /F1 12 Tf -1.2 Tc 10 150 Td [(AB) -250 (CD)] TJ ET",
          "AB CD"
        );
      });

      function fontOptions(glyphs, asciiWidth) {
        const firstDifference = 128;
        const firstChar = asciiWidth === undefined ? firstDifference : 32;
        const widths = Array(firstDifference - firstChar)
          .fill(asciiWidth)
          .concat(glyphs.map(([, width]) => width));
        const differences = glyphs.map(([name]) => `/${name}`).join(" ");
        const encoding = differences
          ? `<< /BaseEncoding /WinAnsiEncoding /Differences [${firstDifference} ${differences}] >>`
          : "/WinAnsiEncoding";
        return {
          fontEntries:
            `/FirstChar ${firstChar} /LastChar ${firstChar + widths.length - 1} ` +
            `/Widths [${widths.join(" ")}] /Encoding ${encoding}`,
        };
      }
      const hebrewGlyphs = ["uni05D0", "uni05D1", "uni05D2", "uni05D3"].map(
        name => [name, 500]
      );
      const hebrewFont = fontOptions(hebrewGlyphs, 500);
      const acuteFont = fontOptions([["acute", 500]], 500);
      const fixedWidthFont = fontOptions([], 500);
      const combiningAcuteFont = fontOptions([["acutecomb", 0]], 500);

      it("reads the words drawn in the gaps of justified lines (issue 18297)", async function () {
        // The bold and italic words are drawn separately from the rest.
        const pdfPage = await loadPage(
          buildGetDocumentParams("issue18297.pdf")
        );
        await checkText(
          pdfPage,
          `Ainda, tendo em vista o disposto no § 1º ao art. 840 da CLT, o
qual estabelece a necessidade de "pedido certo, determinado e com a indicação de seu
valor", bem como a previsão contida no art. 492 do CPC ("é vedado ao juiz proferir
decisão de natureza diversa da pedida, bem como condenar a parte em quantidade
superior ou em objeto diverso do que lhe foi demandado)", deverão ser observados
para efeito de limitação de eventual condenação os valores referentes aos pedidos
indicados pela parte autora na exordial, com exceção dos juros e da correção
monetária.`
        );
      });

      it("orders LTR runs across font changes before inferring spaces", async function () {
        // Each glyph is 10 pt wide. Only B and C have a gap in reading order.
        const pdfPage = await loadTwoFontsPage(
          `1 0 0 1 35 150 Tm (C) Tj
           /F2 20 Tf 1 0 0 1 55 150 Tm (2) Tj
           /F1 20 Tf 1 0 0 1 20 150 Tm (B) Tj
           /F2 20 Tf 1 0 0 1 45 150 Tm (1) Tj
           /F1 20 Tf 1 0 0 1 10 150 Tm (A) Tj
           0 -30 Td (End) Tj`,
          fixedWidthFont
        );
        await checkText(pdfPage, "AB C12\nEnd");
      });

      it("interleaves TJ arrays on horizontal and rotated baselines", async function () {
        const odd = "[(A) -500 (C) -500 (E)] TJ";
        const even = "[(B) -500 (D) -500 (F)] TJ";
        await expectText(
          `BT /F1 20 Tf
            10 150 Td ${odd} 10 0 Td ${even}
            0 1 -1 0 100 10 Tm ${even} -10 0 Td ${odd}
          ET`,
          "ABCDEF\nABCDEF",
          fixedWidthFont
        );
      });

      it("keeps explicit spaces at their position on a reordered LTR line", async function () {
        // The space follows C before a jump to the left. On the other
        // lines it precedes C, whether Tm or TJ moves the cursor past C.
        await expectText(
          `BT /F1 20 Tf
            30 150 Td (C ) Tj -20 0 Td (AB) Tj 30 0 Td (D) Tj
            1 0 0 1 30 120 Tm (C) Tj -20 0 Td (AB ) Tj 1 0 0.2 1 40 120 Tm (D) Tj
            1 0 0 1 30 90 Tm (C) Tj -20 0 Td [(AB ) -50 (D)] TJ
          ET`,
          "ABC D\nAB CD\nAB CD",
          fixedWidthFont
        );
      });

      it("gets the text under highlights on reordered LTR lines", async function () {
        // The font in G1 flushes AB before the accent is drawn, but the line
        // stays buffered since no boundary or line break ends it. A highlight
        // covering only B should still include the accent.
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf
            30 150 Td (C ) Tj -20 0 Td (AB) Tj /G1 gs <80> Tj 30 0 Td (D) Tj
            -30 -30 Td [(A) -500 (C) -500 (E)] TJ 10 0 Td [(B) -500 (D) -500 (F)] TJ
          ET`,
          {
            ...combiningAcuteFont,
            resources: "/ExtGState << /G1 << /Font [5 0 R 20] >> >>",
            pageEntries: "/Annots [6 0 R 7 0 R 8 0 R]",
            objects: [
              buildHighlightAnnotation([5, 145, 55, 170]),
              buildHighlightAnnotation([5, 115, 75, 140]),
              buildHighlightAnnotation([20, 145, 29, 170]),
            ],
          }
        );
        const annotations = await pdfPage.getAnnotations();
        expect(annotations.map(({ overlaidText }) => overlaidText)).toEqual([
          "AB\u0301C D",
          "ABCDEF",
          "B\u0301",
        ]);
      });

      it("keeps the drawing order for overlapping or distant LTR runs", async function () {
        await expectText(
          `BT /F1 20 Tf
            25 150 Td (CD) Tj -15 0 Td (AB) Tj
            80 -30 Td (CD) Tj -80 0 Td (AB) Tj
            /F1 1 Tf 1 -30 Td (CD) Tj -1 0 Td (ABX) Tj
          ET`,
          "CDAB\nCDAB\nCDABX",
          fixedWidthFont
        );
      });

      // Loading a new graphics state makes the evaluator yield after EMC.
      const graphicsStates = "/ExtGState << /G1 << >> /G2 << >> >>";
      const drawABC = "30 150 Td (C) Tj -20 0 Td (AB) Tj";

      it("attaches a late mark to the last drawn glyph of a reordered line", async function () {
        // The base is B on the first line and a split-off D on the second.
        await expectText(
          `BT /F1 20 Tf
            /P <</MCID 0>> BDC ${drawABC} EMC
            /G1 gs <80> Tj
            /P <</MCID 1>> BDC 0 -30 Td [(A) -500 (C)] TJ 10 0 Td [(B) -500 (D)] TJ EMC
            /G2 gs <80> Tj
          ET`,
          "AB\u0301C\nABCD\u0301",
          { ...combiningAcuteFont, resources: graphicsStates }
        );
      });

      it("settles a pending break at the end of a reordered line", async function () {
        // The page settles the break after AB. The line ends at C, or at D
        // when a Form XObject adds text before the evaluator yields.
        const line = (id, form = "") =>
          `/P <</MCID ${id}>> BDC
             BT /F1 20 Tf ${drawABC} ET ${form}
           EMC /G${id} gs
           BT /F1 5 Tf 50 140 Td (x) Tj /F1 20 Tf -40 -40 Td (End) Tj ET`;
        await expectText(
          `${line(1)} 1 0 0 1 0 -80 cm ${line(2, "/X1 Do")}`,
          "ABC\nx\nEnd\nABCD\nx\nEnd",
          {
            ...fixedWidthFont,
            resources: `/XObject << /X1 6 0 R >> ${graphicsStates}`,
            objects: [
              streamObject(
                "BT /F1 20 Tf 40 150 Td (D) Tj ET",
                "/Type /XObject /Subtype /Form /BBox [0 0 200 200] " +
                  "/Resources << /Font << /F1 5 0 R >> >>"
              ),
            ],
          }
        );
      });

      it("composes spacing accents overprinted by TeX", async function () {
        const pdfPage = await loadPage(tracemonkeyGetDocumentParams, 2);
        await checkTextItems(pdfPage, items => {
          expect(mergeText(items)).toContain("a naïve implementation");
        });
      });

      it("composes an overprinted accent at its letter's place", async function () {
        // Draw the accent first on upright text, then last on reflected,
        // sheared text with the accent raised and shifted to the left.
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf 7.5 154 Td <80> Tj 2.5 -4 Td (e) Tj ET
           q -1 0 0.6 1 60 0 cm
           BT /F1 10 Tf 10 70 Td (l) Tj -2.5 3 Td <80> Tj ET Q`,
          fontOptions([["acute", 500]], 250)
        );
        await checkTextItems(pdfPage, items => {
          expect(
            items.map(({ str, transform, width }) => [
              str,
              transform[4],
              transform[5],
              width,
            ])
          ).toEqual([
            ["é", 10, 150, 5],
            ["ĺ", 89.5, 70, 2.5],
          ]);
        });
      });

      it("composes the spacing accents of other scripts", async function () {
        // Greek dialytika tonos contributes two marks. Arabic fatha stays
        // combining after normalization.
        await expectText(
          `BT /F1 20 Tf 10 154 Td <80> Tj 0 -4 Td <81> Tj
             0 -40 Td <82> Tj 0 4 Td <83> Tj
           ET`,
          "ΐ\nاَ",
          fontOptions(
            ["dieresistonos", "iota", "uni0627", "uniFE76"].map(name => [
              name,
              500,
            ])
          )
        );
      });

      it("keeps a spacing accent which isn't painted over a letter", async function () {
        // Beside, kerned off-center, on the left, and raised by a text rise.
        await expectText(
          `BT /F1 20 Tf 10 150 Td (e) Tj <80> Tj
             0 -20 Td [(e) 350 <80>] TJ
             -3 -20 Td <80> Tj 3 0 Td (e) Tj
             0 -20 Td (e) Tj 30 Ts 0 0 Td <80> Tj
           ET`,
          "e´\ne´\n´e\ne´",
          acuteFont
        );
      });

      it("uses the base encoding when a uniXXXX name repeats the character code", async function () {
        await expectText(
          "BT /F1 20 Tf 10 150 Td <8081> Tj ET",
          "€A",
          fontOptions([
            ["uni0080", 500],
            ["uni0041", 500],
          ])
        );
      });

      it("extracts standard Unicode for legacy private-use glyph names", async function () {
        await expectText(
          `BT /F1 20 Tf 10 150 Td <808182> Tj
             0 -36 Td <83> Tj 0 -4 Td <81> Tj ET`,
          "©ȷ\uF6BE\nĵ",
          fontOptions(
            ["copyrightserif", "dotlessj.alt", "uniF6BE", "circumflex"].map(
              name => [name, 500]
            )
          )
        );
      });

      it("keeps a spacing accent overprinted on an ActualText", async function () {
        const replacement = "/Span << /ActualText (X) >> BDC (e) Tj EMC";
        await expectText(
          `BT /F1 20 Tf 10 150 Td ${replacement} 0 0 Td <80> Tj
             0 -40 Td <80> Tj 0 0 Td ${replacement}
           ET`,
          "X´\n´X",
          acuteFont
        );
      });

      it("keeps the letter spacing across an overprinted accent", async function () {
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf 10 150 Td
             [(a) -200 (b) -200 (e)] TJ 28 0 Td [<80> -200 (d)] TJ
             -28 -40 Td [(a) -200 (b) -200 <80>] TJ 28 0 Td [(e) -200 (d)] TJ
           ET`,
          acuteFont
        );
        const { items } = await pdfPage.getTextContent(textLayerOptions);
        expect(items.map(({ str }) => str)).toEqual(["abéd", "abéd"]);
        for (const { letterSpacing } of items) {
          expect(letterSpacing).toBeCloseTo(0.2);
        }
      });

      it("drops the copies of the different kinds of fake bold text", async function () {
        // Each line or column describes how it's drawn: the whole string or
        // each glyph drawn again with a small shift. The Hebrew lines are drawn
        // in visual order, or from right to left. Switching to vertical text
        // doesn't end the line.
        const pdfPage = await loadPage(
          buildGetDocumentParams("poor_man_bold.pdf", {
            cMapUrl: CMAP_URL,
            useWorkerFetch: false,
          })
        );
        await checkText(
          pdfPage,
          `String drawn again with a shift
Shadow drawn first, then the text
String drawn three times like TeX pmb
Copy in another text object
Filled, then stroked again
Each glyph drawn twice in a TJ
Each glyph drawn three times
Each glyph by its own Tj
Each glyph shifted up and right
מחרוזת כפולה
מימין לשמאל
כל אות פעמיים
אות אחר אות縦の文字列を横にずらす
縦の文字列を下にずらす
各文字を二回描く
各文字を別々に描く`
        );
      });

      it("drops the glyphs drawn again to look bold", async function () {
        // Draw the first "l" three times before advancing to the second "l".
        await expectText(
          `BT /F1 20 Tf 10 150 Td
             [(a) 475 (a) 25
              (l) 475 (l) 525 (l)
              (l) 475 (l) 25
              (y)] TJ
           ET`,
          "ally",
          fixedWidthFont
        );
      });

      it("drops the glyphs and spaces drawn again by their own operators", async function () {
        const copies = ["a", " ", "b"]
          .map(char => `(${char}) Tj 0.5 0 Td (${char}) Tj`)
          .join(" 9.5 0 Td ");
        await expectText(
          `BT /F1 20 Tf 10 150 Td ${copies} ET`,
          "a b",
          fixedWidthFont
        );
      });

      it("drops a string drawn again over itself", async function () {
        // Reverse the shift on the second line and put the copy in an artifact.
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf 11 149 Td (Hello World) Tj -1 1 Td (Hello World) Tj
             -1 -41 Td /P <</MCID 0>> BDC (Hello) Tj EMC
             1 -1 Td /Artifact BMC (Hello) Tj EMC ( World) Tj
           ET`
        );
        await expectTextWithAndWithoutMarkedContent(
          pdfPage,
          "Hello World\nHello World"
        );
      });

      it("drops a copied mark and keeps a mark from ActualText", async function () {
        await expectText(
          `BT /F1 20 Tf 10 150 Td (e) Tj <80> Tj 0.5 0 Td (e) Tj <80> Tj
             -0.5 -40 Td ${showActualText("\u0301", "<80> Tj")}
           ET`,
          "e\u0301\n\u0301",
          combiningAcuteFont
        );
      });

      it("drops an RTL copy that crosses a marked-content boundary", async function () {
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf 100 150 Td [<80> 1000 <81> 1000 <82> 1000 <83>] TJ
             0.5 0 Td <80> Tj
             /Artifact BMC -10 0 Td [<81> 1000 <82> 1000 <83>] TJ EMC
           ET`,
          hebrewFont
        );
        await expectTextWithAndWithoutMarkedContent(pdfPage, "אבגד");
      });

      it("drops a copy starting after a marked-content boundary", async function () {
        // The copies, shifted forward, don't move back from the last glyph.
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf 10 150 Td /P <</MCID 0>> BDC (A) Tj EMC
             0.5 0 Td /Artifact BMC (A) Tj EMC
           ET
           BT /F1 20 Tf 100 110 Td /P <</MCID 1>> BDC [<80> 1000 <81>] TJ EMC
             -0.5 0 Td /Artifact BMC [<80> 1000 <81>] TJ EMC
           ET`,
          hebrewFont
        );
        await expectTextWithAndWithoutMarkedContent(pdfPage, "A\nאב");
      });

      it("keeps the tagged text drawn over an artifact shadow", async function () {
        // Assistive technology needs the tagged copy.
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf 11 149 Td /Artifact BMC (Hello) Tj EMC
             -1 1 Td /P <</MCID 0>> BDC (Hello) Tj EMC
           ET`
        );
        await expectTextWithAndWithoutMarkedContent(pdfPage, "Hello", [
          "beginMarkedContent",
          "Hello",
          "endMarkedContent",
          "beginMarkedContentProps",
          "Hello",
          "endMarkedContent",
        ]);
      });

      it("keeps a glyph drawn again far from the first one", async function () {
        // Shifted by half its width, or a line below.
        await expectText(
          "BT /F1 20 Tf 10 150 Td [(a) 250 (a)] TJ 0 -3 Td (a) Tj ET",
          "aaa",
          fixedWidthFont
        );
      });

      function expectSpaceWidths(item, styles, widths) {
        const { data, advanceScale } = styles[item.fontName].textLayerFont;
        const font = new FontTestData(data);
        const rendered = item.textLayerStr ?? item.str;
        expect(rendered.replaceAll(/\s/gu, " ")).toBe(item.str);
        const spaces = rendered.match(/\s/gu) ?? [];
        expect(spaces.length).toBe(widths.length);
        for (let i = 0; i < spaces.length; i++) {
          const char = spaces[i];
          const advance = font.getAdvance(char.codePointAt(0)) * advanceScale;
          const spacing = char === " " ? item.wordSpacing * 1000 : 0;
          expect(Math.abs(advance + spacing - widths[i])).toBeLessThan(3);
        }
      }

      it("gets text content when an ExtGState re-sets the current font", async function () {
        const content =
          "/GS0 gs BT 10 150 Td (A) Tj ET /GS0 gs BT 10 120 Td (B) Tj ET";
        const pdfPage = await loadPage({
          data: buildSinglePagePdf(
            "/MediaBox [0 0 200 200] /Contents 4 0 R " +
              "/Resources << /ExtGState << /GS0 << /Font [5 0 R 12] >> >> >>",
            [
              streamObject(content),
              "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            ]
          ),
        });

        const { items } = await pdfPage.getTextContent();
        expect(items.map(item => item.str)).toEqual(["A", "", "B"]);
      });

      it("fits alternate glyph widths for the same Unicode character", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td <808180818081> Tj 0 -30 Td <8283> Tj ET",
          fontOptions([
            ["A", 500],
            ["B", 550],
            ["A", 600],
            ["B", 450],
          ])
        );

        const { items } = await pdfPage.getTextContent(textLayerOptions);
        expect(items.map(item => item.str)).toEqual(["ABABAB", "A", "B"]);
        const a = items[1],
          b = items[2];
        expect(a.width).toBeCloseTo(12);
        expect(b.width).toBeCloseTo(9);
        expect(a.textLayerAdvance).toBeCloseTo(0.5, 3);
        expect(b.textLayerAdvance).toBeCloseTo(0.55, 3);
      });

      async function getLigatureTextContent(operators) {
        const pdfPage = await loadToUnicodeTextPage(
          `BT /F1 20 Tf 10 150 Td ${operators} ET`,
          [["X", "fi"]]
        );
        return pdfPage.getTextContent(textLayerOptions);
      }

      it("keeps a mapped ligature in the same span as its line", async function () {
        const { items } = await getLigatureTextContent("(PDF Xles) Tj");
        expect(items.map(item => item.str)).toEqual(["PDF files"]);
        expect(items[0].textLayerLigature).toBeDefined();
        expect(items[0].letterSpacing).toBe(0);
      });

      it("isolates a mapped ligature when the same letters occur separately", async function () {
        const { items } = await getLigatureTextContent("(A X Bfi) Tj");
        expect(mergeText(items)).toBe("A fi Bfi");
        const ligature = items.find(item => item.textLayerLigature);
        expect(ligature.str).toBe("fi");
        expect(ligature.transform[4]).toBeCloseTo(28.9, 2);
        expect(ligature.textLayerAdvance * 20).toBeCloseTo(ligature.width, 2);
      });

      it("isolates a mapped ligature when the line needs letter spacing", async function () {
        const { items } = await getLigatureTextContent("1 Tc (ABCX) Tj");
        expect(items.map(item => item.str)).toEqual(["ABC", "fi"]);
        expect(items[1].textLayerLigature).toBeDefined();
      });

      it("keeps gaps beside a mapped ligature out of kerning pairs", async function () {
        // Different adjustments keep the gaps from being inferred as tracking.
        const { items, styles } = await getLigatureTextContent(
          "[(B) 100 (X) 150 (A)] TJ"
        );
        const font = new FontTestData(
          styles[items[0].fontName].textLayerFont.data
        );
        font.expectKerningPairs([]);
      });

      it("infers line breaks from layout when a glyph mapping contains them", async function () {
        const pdfPage = await loadPage({
          data: buildToUnicodeTextPdf(
            "BT /F1 20 Tf 10 150 Td (AX) Tj 0 -30 Td (B) Tj ET",
            [["X", "\u2028a\r\nb\n"]]
          ),
        });
        const { items } = await pdfPage.getTextContent();
        expect(mergeText(items)).toBe("Aa b\nB");
      });

      it("doesn't map a glyph drawing a digit", async function () {
        const pdfPage = await loadPage({
          data: buildToUnicodeTextPdf("BT /F1 20 Tf 10 150 Td (X) Tj ET", [
            ["X", "a1"],
          ]),
        });
        const { items } = await pdfPage.getTextContent();
        const item = items.find(({ str }) => str);
        expect(item.str).toBe("a1");
        expect(item.textLayerLigature).toBeUndefined();
        expect(item.textLayerAdvance).toBeUndefined();
      });

      it("replaces the glyphs of an ActualText sequence", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td (foo ) Tj " +
            "/Span << /MCID 0 /ActualText (CDE) >> BDC [(A) -200 (B)] TJ EMC " +
            "( bar) Tj ET"
        );

        const { items } = await pdfPage.getTextContent({
          enableMarkedContent: false,
        });
        expect(mergeText(items)).toEqual("foo CDE bar");

        const { items: markedItems } = await pdfPage.getTextContent();
        const start = markedItems.findIndex(
          ({ type }) => type === "beginMarkedContentProps"
        );
        const end = markedItems.findIndex(
          ({ type }, index) => index > start && type === "endMarkedContent"
        );
        expect(markedItems[start]?.id).toMatch(/_mc0$/);
        expect(end).toBeGreaterThan(start);
        expect(mergeText(markedItems.slice(start + 1, end)).trim()).toBe("CDE");
        expect(mergeText(markedItems)).toBe("foo CDE bar");
      });

      async function getActualTextContent(operators, glyphs) {
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf 10 150 Td ${operators} ET`,
          glyphs && fontOptions(glyphs)
        );
        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);
        const textItems = items.filter(({ str }) => str);
        const { textLayerFont } = styles[textItems[0].fontName];
        return { items: textItems, textLayerFont };
      }

      function getActualTextFont({ data, advanceScale }) {
        const font = new FontTestData(data);
        const getAdvances = str =>
          Array.from(
            str,
            char => font.getAdvance(char.codePointAt(0)) * advanceScale
          );
        return { font, getAdvances };
      }

      it("fits single and multi-character replacements in a font used only by ActualText", async function () {
        const { items, textLayerFont } = await getActualTextContent(
          `${showActualText("CDE", "[(A) -200 (B)] TJ")} 0 -30 Td ` +
            showActualText("C", "(A) Tj")
        );
        expect(items.map(({ str }) => str)).toEqual(["CDE", "C"]);
        expect(items[0].width).toBeCloseTo(30.68, 2);
        expect(items[1].width).toBeCloseTo(13.34, 2);
        const { getAdvances } = getActualTextFont(textLayerFont);
        for (const { str, width, height } of items) {
          expect((Math.sumPrecise(getAdvances(str)) * height) / 1000)
            .withContext(str)
            .toBeCloseTo(width, 2);
        }
        // D and E share what remains, so no ligature is needed.
        expect(items[0].textLayerLigature).toBeUndefined();
      });

      it("gets the advances and kerning of the glyphs drawn for an ActualText", async function () {
        const {
          items: [item],
          textLayerFont,
        } = await getActualTextContent(
          showActualText("AV", "1 Tc [<80> 100 <81>] TJ"),
          [
            ["A", 667],
            ["V", 600],
          ]
        );
        expect(item.str).toBe("AV");
        expect(item.width).toBeCloseTo(24.34, 2);
        const { font, getAdvances } = getActualTextFont(textLayerFont);
        expect(getAdvances(item.str).map(Math.round)).toEqual([667, 600]);
        font.expectKerningPairs([["A", "V", -100]]);
        expect(item.textLayerLigature).toBeUndefined();
        expect(item.letterSpacing).toBeCloseTo(0.05, 3);
      });

      it("gets the advances of the letters drawn by presentation forms for an ActualText", async function () {
        // The final teh marbuta is drawn to the left of the initial kaf.
        const {
          items: [item],
          textLayerFont,
        } = await getActualTextContent(showActualText("كة", "<8180> Tj"), [
          ["uniFEDB", 332],
          ["uniFE94", 476],
        ]);
        expect(item.str).toBe("كة");
        const { getAdvances } = getActualTextFont(textLayerFont);
        expect(getAdvances(item.str).map(Math.round)).toEqual([332, 476]);
      });

      it("keeps the text layer font when a glyph has a negative advance", async function () {
        const { items, textLayerFont } = await getActualTextContent(
          `${showActualText("AB", "<8081> Tj")} 0 -30 Td <8081> Tj`,
          [
            ["A", -100],
            ["B", 500],
          ]
        );
        expect(items.map(({ str }) => str).join("")).toBe("ABAB");
        expect(new Set(items.map(({ fontName }) => fontName)).size).toBe(1);
        expect(textLayerFont).toBeDefined();
      });

      it("places ActualText on the first non-whitespace glyph when available", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td " +
            `${showActualText("Visible", "( ) Tj 0 -30 Td ( A) Tj")} 0 -30 Td ` +
            `${showActualText("Blank", "(  ) Tj")} ET`
        );

        const { items } = await pdfPage.getTextContent(textLayerOptions);
        const [visible, blank] = items.filter(({ str }) => str);
        expect(visible.str).toBe("Visible");
        expect(visible.transform[4]).toBeCloseTo(15.56, 2);
        expect(visible.transform[5]).toBe(120);
        expect(visible.width).toBeCloseTo(13.34, 2);
        expect(blank.str).toBe("Blank");
        expect(blank.transform[5]).toBe(90);
        expect(blank.width).toBeCloseTo(11.12, 2);
      });

      it("keeps the space between single-glyph ActualText replacements", async function () {
        // X draws " ." like a leader dot, which gives a " ." kerning pair.
        const dot = showActualText(".", "(B) Tj");
        const pdfPage = await loadPage({
          data: buildToUnicodeTextPdf(
            `BT /F1 20 Tf 10 150 Td (X X) Tj 0 -30 Td ${dot} ( ) Tj ${dot} ET`,
            [["X", " ."]]
          ),
        });

        const { items } = await pdfPage.getTextContent(textLayerOptions);
        const leaders = items.filter(item => item.transform?.[5] === 120);
        expect(leaders.map(({ str }) => str)).toEqual([". ."]);
        expect(leaders[0].width).toBeCloseTo(32.24, 2);
        expect(leaders[0].letterSpacing).toBe(0);
        expect(leaders[0].wordSpacing).toBe(0);
      });

      // F1 is Helvetica and F2 is Times-Roman.
      function loadTwoFontsPage(content, { fontEntries } = {}) {
        return loadTextPage(`BT /F1 20 Tf ${content} ET`, {
          fontEntries,
          fonts: "/F2 6 0 R",
          objects: [
            "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman " +
              "/Encoding /WinAnsiEncoding >>",
          ],
        });
      }

      async function getTwoFontsTextContent(content, options) {
        const pdfPage = await loadTwoFontsPage(content, options);
        return pdfPage.getTextContent(textLayerOptions);
      }

      async function expectTwoFontSpans(content, expected, options) {
        const { items } = await getTwoFontsTextContent(content, options);
        expect(items.map(({ str }) => str)).toEqual(expected);
      }

      it("fits adjacent glyphs from compatible fonts in one span", async function () {
        const {
          items: [item, ...others],
          styles,
        } = await getTwoFontsTextContent(
          "3 Tc 10 150 Td (ab) Tj /F2 20 Tf (i) Tj /F1 20 Tf (cd) Tj"
        );
        expect(others).toEqual([]);
        expect(item.str).toEqual("abicd");
        expect(item.letterSpacing).toBeCloseTo(0.15, 3);
        // Helvetica draws no i, which keeps its Times-Roman advance.
        const { data, advanceScale } = styles[item.fontName].textLayerFont;
        expect(
          new FontTestData(data).getAdvance(0x69) * advanceScale
        ).toBeCloseTo(278, 0);
      });

      it("fits the braces from a symbol font in the span of the text they enclose", async function () {
        // The braces are from CMSY10, whose ascent is 0.75 instead of 0.611.
        const pdfPage = await loadPage(tracemonkeyGetDocumentParams);
        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);
        const addresses = items.filter(({ str }) => str?.includes("@"));
        expect(addresses.length).toBe(4);
        for (const { str, fontName } of addresses) {
          expect(str).toMatch(/^\{[^}]+\}@[\w.]+$/);
          expect(styles[fontName].fontFamily).toEqual("monospace");
        }
      });

      it("keeps the merged glyphs close to the ascent of the span font", async function () {
        const fonts = [
          ["a", 900],
          ["b", 800],
          ["c", 700],
        ].map(([glyph, ascent]) => {
          const code = glyph.charCodeAt(0);
          return (
            `<< /Type /Font /Subtype /Type3 /FontBBox [0 ${ascent - 1000} 1000 ${ascent}] ` +
            "/FontMatrix [0.001 0 0 0.001 0 0] " +
            `/CharProcs << /${glyph} 8 0 R >> /Encoding << /Differences [${code} /${glyph}] >> ` +
            `/FirstChar ${code} /LastChar ${code} /Widths [500] >>`
          );
        });
        const pdfPage = await loadPage({
          data: buildPdfWithFont(
            "BT /F1 20 Tf 10 150 Td (a) Tj /F2 20 Tf (bb) Tj /F3 20 Tf (cccc) Tj ET",
            [...fonts, streamObject("500 0 d0")],
            { fonts: "/F2 6 0 R /F3 7 0 R" }
          ),
        });
        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);
        expect(items.map(({ str }) => str)).toEqual(["abbcccc"]);
        // Only the middle font's box overlaps enough with both other boxes.
        expect(styles[items[0].fontName].textLayerFont.ascent).toBeCloseTo(
          0.8,
          6
        );
      });

      it("keeps apart the runs whose fonts draw a character differently", async function () {
        await expectTwoFontSpans("10 150 Td (AB) Tj /F2 20 Tf (A) Tj", [
          "AB",
          "A",
        ]);
      });

      function expectSpansWithDifferentAdvances(advance, expected) {
        // Times-Roman gives A an advance of 722.
        return expectTwoFontSpans(
          "10 150 Td <80> Tj /F2 20 Tf (A) Tj",
          expected,
          fontOptions([["A", advance]])
        );
      }

      it("fits glyphs whose widths are rounded differently in one span", async function () {
        await expectSpansWithDifferentAdvances(721, ["AA"]);
      });

      it("keeps apart the runs whose widths differ by two thousandths of an em", async function () {
        await expectSpansWithDifferentAdvances(720, ["A", "A"]);
      });

      const kernedAV = "[(A) 80 (VA) 80 (V)] TJ";

      it("keeps apart the runs whose fonts kern a pair differently", async function () {
        // The extra a conflicts with the first font's advance for it.
        await expectTwoFontSpans(
          `/F1 40 Tf 10 150 Td (a) Tj /F2 40 Tf ${kernedAV} 0 -50 Td (a) Tj`,
          ["a", "AVAV", "a"]
        );
      });

      const kernedRY = "[(r) 80 (y)] TJ";

      it("keeps apart the runs when either font would kern the join", async function () {
        await expectTwoFontSpans(
          `/F1 40 Tf 10 150 Td ${kernedRY} /F2 40 Tf 0 -50 Td ${kernedRY}
           /F1 40 Tf 0 -50 Td (r) Tj /F2 40 Tf (yXZ) Tj`,
          ["ry", "ry", "r", "yXZ"]
        );
      });

      it("merges runs when the gap matches the font's kerning", async function () {
        await expectTwoFontSpans(
          `/F2 40 Tf 10 150 Td [(r) 120 (y)] TJ
           /F1 40 Tf 0 -50 Td [(r) 120] TJ /F2 40 Tf (yXZ) Tj`,
          ["ry", "ryXZ"]
        );
      });

      function expectSpansWithScaledFont(advance, expected) {
        // The wide B forces the generated font to scale all advances.
        return expectTwoFontSpans(
          "10 150 Td <80> Tj /F2 20 Tf (A) Tj /F1 20 Tf 0 -30 Td <81> Tj",
          expected,
          fontOptions([
            ["A", advance],
            ["B", 40000],
          ])
        );
      }

      it("fits compatible glyph widths when a font scales its advances", async function () {
        await expectSpansWithScaledFont(722, ["AA", "B"]);
      });

      it("keeps apart different glyph widths when a font scales its advances", async function () {
        await expectSpansWithScaledFont(724, ["A", "A", "B"]);
      });

      it("draws two runs with the font of the second one when the first cannot", async function () {
        // Helvetica already draws an A, wider in Times-Roman.
        const { items } = await getTwoFontsTextContent(
          "10 150 Td (A) Tj 0 -30 Td (b) Tj /F2 20 Tf (A) Tj"
        );
        expect(items.map(({ str }) => str)).toEqual(["A", "bA"]);
        expect(items[0].fontName).not.toEqual(items[1].fontName);
        expect(items[1].letterSpacing).toBe(0);
      });

      it("keeps the kerning of a run that the font of the next one cannot draw", async function () {
        // Helvetica also draws a narrower exclamation mark.
        await expectTwoFontSpans(
          `/F1 40 Tf 10 150 Td ${kernedAV} /F2 40 Tf (!) Tj 0 -50 Td /F1 40 Tf (!) Tj`,
          ["AVAV", "!", "!"]
        );
      });

      it("keeps apart the runs that the font of the second one would kern at the join", async function () {
        // X has different advances in the two fonts.
        await expectTwoFontSpans(
          `/F2 40 Tf 10 150 Td ${kernedRY} /F1 40 Tf 0 -50 Td (r) Tj
           /F2 40 Tf (yXZ) Tj /F1 40 Tf 0 -50 Td (X) Tj`,
          ["ry", "r", "yXZ", "X"]
        );
      });

      it("merges the first run of an RTL line drawn from the left", async function () {
        const { items } = await getTwoFontsTextContent(
          "10 150 Td <8081> Tj /F2 20 Tf (,) Tj /F1 20 Tf <8283> Tj 0 -30 Td <80> Tj",
          hebrewFont
        );
        expect(items.map(({ str, hasEOL }) => [str, hasEOL])).toEqual([
          ["דג,בא", true],
          ["א", false],
        ]);
      });

      it("keeps apart the runs drawn backwards", async function () {
        const { items } = await getTwoFontsTextContent(
          "-30 Tc 100 150 Td (A) Tj /F2 20 Tf (i) Tj"
        );
        expect(items.map(({ str }) => str)).toEqual(["A", "i"]);
        expect(items[1].transform[4]).toBeLessThan(items[0].transform[4]);
      });

      it("doesn't break the words between consecutive ActualText sequences", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td " +
            `${showActualText("ab", "[(XY) -500] TJ")} ` +
            `${showActualText("cd", "(ZW) Tj")} ( ) Tj ` +
            `${showActualText("e", "(V) Tj")} ET`
        );

        const { items } = await pdfPage.getTextContent();
        expect(items.map(({ str }) => str)).toEqual(["ab", "cd", " ", "e"]);
      });

      it("projects the source glyphs onto the ActualText baseline", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td /Span << /ActualText (XY) >> BDC " +
            "(A) Tj 0.6 0.8 -0.8 0.6 24 150 Tm (B) Tj EMC ET"
        );

        const { items } = await pdfPage.getTextContent();
        const item = items.find(({ str }) => str === "XY");
        expect(item.width).toBeCloseTo(22.004, 3);
      });

      it("keeps a hyphen replaced by a soft hyphen at a line end", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td (Mitarbei) Tj " +
            `${showActualText("\u00ad", "(-) Tj")} 0 -30 Td (terinnen) Tj ET`
        );

        await expectTextWithAndWithoutMarkedContent(
          pdfPage,
          "Mitarbei-\nterinnen",
          ["Mitarbei-", "terinnen"]
        );
      });

      it("reads the replacement and MCID from named marked-content properties", async function () {
        const text = "אב12";
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td /Span /P0 BDC (AB) Tj EMC ET",
          {
            resources: `/Properties << /P0 << /MCID 0 ${actualTextEntry(text)} >> >>`,
          }
        );

        const {
          items: [begin, item, end],
        } = await pdfPage.getTextContent();
        expect(begin.id).toMatch(/_mc0$/);
        expect(item.str).toBe(text);
        expect(item.dir).toBe("rtl");
        expect(end.type).toBe("endMarkedContent");
      });

      it("preserves structure and artifact markers around ActualText", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td " +
            `${showActualText("A", "/P << /MCID 0 >> BDC (X) Tj EMC")} ` +
            `/Span << /MCID 1 ${actualTextEntry("B")} >> BDC (X) Tj EMC ` +
            `/Artifact << ${actualTextEntry("C")} >> BDC (X) Tj EMC ET`
        );

        await expectTextWithAndWithoutMarkedContent(pdfPage, "ABC", [
          "beginMarkedContentProps",
          "endMarkedContent",
          "A",
          "beginMarkedContentProps",
          "B",
          "endMarkedContent",
          "beginMarkedContentProps",
          "C",
          "endMarkedContent",
        ]);
      });

      it("keeps the spaces and line breaks around an empty ActualText", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td (foo ) Tj " +
            `${showActualText("", "(hidden) Tj")} ( bar) Tj 0 -30 Td ` +
            `${showActualText("", "(line) Tj")} 0 -30 Td (two) Tj ET`
        );

        const { items } = await pdfPage.getTextContent({
          enableMarkedContent: false,
        });
        expect(mergeText(items)).toEqual("foo bar\ntwo");
      });

      it("replaces the line breaks of an ActualText with spaces", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td " +
            `${showActualText("a\r\nb\u2028c\u0085d\u2029e", "(ab) Tj")} ET`
        );

        const { items } = await pdfPage.getTextContent({
          enableMarkedContent: false,
        });
        expect(mergeText(items)).toBe("a b c d e");
      });

      it("replaces the tabs and removes the other control characters of an ActualText", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td (foo) Tj " +
            `${showActualText("\x07", "(X) Tj")} 0 -30 Td ` +
            `${showActualText("b\x07", "(Y) Tj")} 0 -30 Td ` +
            `${showActualText("\x07c\td", "(Z) Tj")} ET`
        );

        const { items } = await pdfPage.getTextContent({
          enableMarkedContent: false,
        });
        expect(mergeText(items)).toEqual("foo\nb\nc d");
      });

      it("uses a whitespace ActualText as a space", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td (Yes) Tj " +
            `${showActualText("\t", "( ) Tj")} (No) Tj 0 -30 Td (Yes) Tj ` +
            `${showActualText("\u2002", "(X) Tj")} (No) Tj ET`
        );

        const { items } = await pdfPage.getTextContent({
          enableMarkedContent: false,
        });
        expect(mergeText(items)).toEqual("Yes No\nYes No");
      });

      const formEntries = "/Subtype /Form /BBox [0 0 200 200]";

      it("keeps the text of a form XObject drawn in an ActualText", async function () {
        const form = "BT /F1 20 Tf 10 150 Td (FORM) Tj ET";
        const pdfPage = await loadTextPage(
          showActualText("REPLACED", "/Fm Do"),
          {
            resources: "/XObject << /Fm 6 0 R >>",
            objects: [streamObject(form, formEntries)],
          }
        );

        const { items } = await pdfPage.getTextContent();
        expect(mergeText(items)).toEqual("FORM");
      });

      it("shares the outermost structure ActualText across page and form content", async function () {
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf 10 150 Td
             /Span << /MCID 0 /ActualText (inline) >> BDC (A) Tj EMC
             /Span << /MCID 1 >> BDC (B) Tj EMC
           ET /Tagged Do /Untagged Do`,
          {
            catalogEntries: "/StructTreeRoot 6 0 R",
            pageEntries: "/StructParents 0",
            resources: "/XObject << /Tagged 9 0 R /Untagged 11 0 R >>",
            objects: [
              "<< /Type /StructTreeRoot /K [7 0 R 10 0 R 12 0 R] " +
                "/ParentTree << /Nums [0 [8 0 R 7 0 R 12 0 R] " +
                "1 [10 0 R 7 0 R]] >> >>",
              "<< /S /P /P 6 0 R /Pg 3 0 R /ActualText (outer) " +
                "/K [8 0 R 1 << /Type /MCR /Stm 9 0 R /MCID 1 >>] >>",
              "<< /S /Span /P 7 0 R /Pg 3 0 R /ActualText (inner) /K 0 >>",
              streamObject(
                `BT /F1 20 Tf 10 120 Td
                   /Span << /MCID 0 >> BDC (C) Tj EMC
                   /Span << /MCID 1 >> BDC (D) Tj EMC
                 ET`,
                `${formEntries} /StructParents 1`
              ),
              "<< /S /Span /P 6 0 R /Pg 3 0 R /ActualText (tagged) " +
                "/K << /Type /MCR /Stm 9 0 R /MCID 0 >> >>",
              // Without /StructParents, the MCIDs belong to the page.
              streamObject(
                "BT /F1 20 Tf 10 90 Td " +
                  "/Span << /MCID 2 /ActualText (props) >> BDC (E) Tj EMC ET",
                formEntries
              ),
              "<< /S /Span /P 6 0 R /Pg 3 0 R /ActualText (untagged) /K 2 >>",
            ],
          }
        );

        const { items } = await pdfPage.getTextContent({
          enableMarkedContent: false,
        });
        expect(mergeText(items)).toBe("outertaggeduntagged");
      });

      it("replaces a form XObject referenced as a structure content item", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td (A) Tj ET /Item Do /Item Do",
          {
            catalogEntries: "/StructTreeRoot 6 0 R",
            resources: "/XObject << /Item 8 0 R >>",
            objects: [
              "<< /Type /StructTreeRoot /K 7 0 R " +
                "/ParentTree << /Nums [0 7 0 R] >> >>",
              "<< /S /Figure /P 6 0 R /Pg 3 0 R /ActualText (item) " +
                "/K << /Type /OBJR /Obj 8 0 R >> >>",
              streamObject(
                "BT /F1 20 Tf 10 120 Td " +
                  "/Span << /ActualText (props) >> BDC (B) Tj EMC (C) Tj ET",
                `${formEntries} /StructParent 0`
              ),
            ],
          }
        );

        const { items } = await pdfPage.getTextContent({
          enableMarkedContent: false,
        });
        expect(mergeText(items)).toBe("Aitem");
      });

      it("doesn't break words at whitespace replaced by a soft hyphen", async function () {
        // The TJ leaves a 50-unit gap, too narrow to infer a word space.
        const softHyphen = "\u00ad";
        const text = y =>
          `BT /F1 20 Tf 10 ${y} Td [(Hello ) 228 (World)] TJ ET`;
        const pdfPage = await loadTextPage(
          `${showActualText(softHyphen, text(150))} /Item Do ${text(90)}`,
          {
            catalogEntries: "/StructTreeRoot 6 0 R",
            resources: "/XObject << /Item 8 0 R >>",
            objects: [
              "<< /Type /StructTreeRoot /K 7 0 R " +
                "/ParentTree << /Nums [0 7 0 R] >> >>",
              `<< /S /Span /P 6 0 R /Pg 3 0 R ${actualTextEntry(softHyphen)} ` +
                "/K << /Type /OBJR /Obj 8 0 R >> >>",
              streamObject(text(120), `${formEntries} /StructParent 0`),
            ],
          }
        );

        await checkText(pdfPage, "HelloWorldHelloWorld\nHello World");
      });

      it("replaces the LaTeX logo with the ActualText of its structure element", async function () {
        const pdfPage = await loadPage(buildGetDocumentParams("actual.pdf"));
        const { items } = await pdfPage.getTextContent(textLayerOptions);
        expect(items.map(({ str }) => str)).toContain("LaTeX");
      });

      it("kerns across a combining mark in the text layer", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td [(\\200\\201) 100 (\\202)] TJ ET",
          fontOptions([
            ["A", 667],
            ["acutecomb", 0],
            ["V", 667],
          ])
        );

        const { items, styles } = await pdfPage.getTextContent(
          unnormalizedTextLayerOptions
        );

        expect(items.length).toBe(1);
        const [item] = items;
        expect(item.str).toEqual("A\u0301V");
        expect(item.width).toBeCloseTo(24.68, 2);
        expect(item.letterSpacing).toBe(0);
        const font = new FontTestData(styles[item.fontName].textLayerFont.data);
        font.expectKerningPairs([["A", "V", -100]]);
      });

      async function expectArabicAdvances(data, expected) {
        if (isNodeJS) {
          pending("Requires browser font shaping.");
        }
        const pdfPage = await loadPage({ data });
        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);
        const textItems = items.filter(({ str }) => str);
        const textLayerFont = styles[textItems[0].fontName].textLayerFont;
        const font = await new FontFace(
          "ArabicTextLayerTest",
          textLayerFont.data
        ).load();
        document.fonts.add(font);
        try {
          const ctx = document.createElement("canvas").getContext("2d");
          ctx.font = `100px ${font.family}`;
          ctx.direction = "rtl";
          for (const [i, [str, advance]] of expected.entries()) {
            expect(textItems[i].str).toBe(str);
            expect(ctx.measureText(str).width)
              .withContext(str)
              .toBeCloseTo(advance / 10, 1);
          }
        } finally {
          document.fonts.delete(font);
        }
      }

      function buildArabicWordsPdf(extraLine = "") {
        // The isolated widths are sampled most often, setting nominal advances.
        return buildTextPdf(
          "BT /F1 20 Tf 50 150 Td [<808182> -400 <808182>] TJ " +
            extraLine +
            "1 0 0 1 10 120 Tm " +
            "<83> Tj 22 0 Td <84> Tj 20 0 Td <85> Tj 22 0 Td ".repeat(3) +
            "ET",
          fontOptions([
            ["uni062A", 500],
            ["uni064A", 250],
            ["uni0628", 375],
            ["afii57418", 600],
            ["afii57450", 500],
            ["afii57416", 600],
          ])
        );
      }

      it("shapes Arabic letters with their contextual PDF advances", async function () {
        await expectArabicAdvances(buildArabicWordsPdf(), [["بيت بيت", 2750]]);
      });

      it("fits an Arabic span with its contextual forms and no letter spacing", async function () {
        const pdfPage = await loadPage({ data: buildArabicWordsPdf() });
        const { items } = await pdfPage.getTextContent(textLayerOptions);
        expect(items[0]).toEqual(
          jasmine.objectContaining({
            str: "بيت بيت",
            dir: "rtl",
            letterSpacing: 0,
            wordSpacing: -0.1,
          })
        );
      });

      it("scales an Arabic word whose contextual advances miss the PDF width", async function () {
        const pdfPage = await loadPage({
          data: buildArabicWordsPdf("0 -25 Td [<808182> -500 <808185>] TJ "),
        });
        const { items } = await pdfPage.getTextContent(textLayerOptions);
        const [, widerWord, fittedWord] = items;
        expect([widerWord.str, fittedWord.str]).toEqual(["بيت", " بيت"]);
        expect(widerWord.letterSpacing).toBeUndefined();
        expect(fittedWord.letterSpacing).toBe(0);
      });

      it("shapes isolated and joined lam-alef ligatures with distinct PDF advances", async function () {
        await expectArabicAdvances(
          buildToUnicodeTextPdf(
            "BT /F1 20 Tf 10 150 Td (W) Tj 0 -30 Td (iA) Tj ET",
            [
              ["W", "لا"],
              ["i", "لا"],
              ["A", "س"],
            ]
          ),
          [
            ["لا", 944],
            ["سلا", 889],
          ]
        );
      });

      it("extracts the same Arabic text drawn in reading and visual order", async function () {
        // The second line draws the glyphs of the first one from left to right.
        const pdfPage = await loadPage(
          buildGetDocumentParams("arabic_rtl_logical_order.pdf")
        );
        const { items } = await pdfPage.getTextContent();
        const line =
          "ﺗﺴﺘﺨﺪﻡ ﻛﻠﻤﺔ ﺁﻟﻮ ﺃﻭ ﻫﻠﻮ ﻓﻲ ﻣﺨﺘﻠﻒ ﺍﻟﻠﻐﺎﺕ ﻛﺮﺩ ﻋﻠﻰ ﺍﻟﻬﺎﺗﻒ ﺃﻭ ﻛﻜﻠﻤﺔ ﺗﺮﺣﻴﺐ.";
        expect(mergeText(items)).toBe(`${line}\n${line}`);
      });

      it("groups Arabic glyphs drawn from right to left in reading order", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 100 150 Td [<80> 800 <81> 950 <8283>] TJ ET",
          fontOptions([
            ["uniFEB3", 500],
            ["uniFEF4", 300],
            ["uniFC0E", 400],
            ["uni064E", 0],
          ])
        );

        for (const enableNormalization of [true, false]) {
          const { items } = await pdfPage.getTextContent({
            ...textLayerOptions,
            enableNormalization,
          });
          expect(items.length).toBe(1);
          const [item] = items;
          expect(item.dir).toBe("rtl");
          // Normalized, U+FC0E is the ligature "تم".
          expect(item.str).toBe(
            enableNormalization
              ? "\ufeb3\ufef4 تمَ"
              : "\ufeb3\ufef4 \ufc0e\u064e"
          );
          // The three glyphs start at x = 100, 94 and 81. The last one
          // carries a mark and is separated from its neighbor by 5 pt.
          expect(item.transform[4]).toBeCloseTo(81, 6);
          expect(item.transform[4] + item.width).toBeCloseTo(110, 6);
          // No letter spacing, which would break the joining.
          expect(item.letterSpacing).toBe(0);
        }
      });

      it("groups supplementary RTL characters and keeps their marks with their bases", async function () {
        await expectText(
          "BT /F1 20 Tf 100 150 Td [<80> 1000 <81>] TJ " +
            "1 0 0 1 10 120 Tm <80> Tj 11 0 Td <82> Tj -0.5 0 Td <81> Tj ET",
          "\u{1e922}\u{1e923}\n\u{1e923}\u{1e944}\u{1e922}",
          fontOptions([
            ["u1E922", 500],
            ["u1E923", 500],
            ["u1E944", 0],
          ])
        );
      });

      it("keeps the zero-advance Arabic letters drawn ahead of the cursor in drawing order", async function () {
        // Both zero-advance letters are drawn on the right of yeh, the second
        // one below the baseline, and the cursor moves back for yeh.
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td <80> Tj 12 11 Td <83> Tj " +
            "2 -12 Td <81> Tj -6 1 Td <82> Tj ET",
          {
            ...fontOptions([
              ["uni0647", 500],
              ["uni0631", 0],
              ["uni064A", 500],
              ["uni0646", 0],
            ]),
            pageEntries: "/Annots [6 0 R 7 0 R]",
            objects: [
              buildHighlightAnnotation([21, 160, 23, 164]),
              buildHighlightAnnotation([17.5, 149, 18.5, 151]),
            ],
          }
        );

        await checkTextItems(pdfPage, items => {
          expect(items.map(({ str, dir }) => [str, dir])).toEqual([
            ["يرنه", "rtl"],
          ]);
          expect(items[0].transform[4]).toBeCloseTo(10, 6);
          expect(items[0].width).toBeCloseTo(18, 6);
        });
        const annotations = await pdfPage.getAnnotations();
        // The first highlight covers the raised noon. The second covers the
        // synthetic position used to group the letters for text extraction.
        expect(annotations.map(({ overlaidText }) => overlaidText)).toEqual([
          "ن",
          "",
        ]);
      });

      it("keeps a zero-advance Arabic letter starting a text object with the glyph drawn on it", async function () {
        await expectText(
          "BT /F1 20 Tf 10 150 Td <80> Tj ET " +
            "BT /F1 20 Tf 1 0 0 1 14 119 Tm <81> Tj -4 1 Td <82> Tj ET",
          "ه\nير",
          fontOptions([
            ["uni0647", 500],
            ["uni0631", 0],
            ["uni064A", 500],
          ])
        );
      });

      it("keeps an Arabic mark with its base in either drawing direction", async function () {
        // The shadda is drawn past the end of heh, then the cursor moves back
        // for lam.
        await expectText(
          "BT /F1 20 Tf 10 150 Td <80> Tj 11 0 Td <81> Tj " +
            "-0.5 0 Td <8283> Tj " +
            "1 0 0 1 100 120 Tm <8281> Tj -10 0 Td <80> Tj ET",
          "الّه\nلّه",
          fontOptions([
            ["uni0647", 500],
            ["uni0651", 0],
            ["uni0644", 500],
            ["uni0627", 500],
          ])
        );
      });

      it("keeps a mark drawn before its Arabic base after a word space", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td <8020> Tj 18 -2 Td <81> Tj " +
            "-3 2 Td <82> Tj ET",
          fontOptions(
            [
              ["uni0647", 500],
              ["uni0650", 0],
              ["uni0645", 500],
            ],
            250
          )
        );

        await checkTextItems(pdfPage, items => {
          expect(items.map(({ str, dir }) => [str, dir])).toEqual([
            ["مِ ه", "rtl"],
          ]);
        });
      });

      it("keeps a Thai mark drawn past the end of its base with that base", async function () {
        await expectText(
          "BT /F1 20 Tf 10 150 Td <80> Tj 11 0 Td <81> Tj " +
            "-0.5 0 Td <82> Tj ET",
          "จัด",
          fontOptions([
            ["uni0E08", 500],
            ["uni0E31", 0],
            ["uni0E14", 500],
          ])
        );
      });

      it("keeps a mark drawn after a Latin letter with that letter", async function () {
        // The accent is drawn where the next Hebrew letter starts.
        const line = "abcde\u0301\u05d1";
        await expectText(
          "BT /F1 20 Tf 10 150 Td (abcde\\200\\201) Tj " +
            "0 -30 Td (abcde) Tj /Span <</MCID 0>> BDC <8081> Tj EMC " +
            "0 -30 Td 2 Tc (abcde) Tj /Span <</MCID 1>> BDC /G gs <8081> Tj EMC ET",
          [line, line, line].join("\n"),
          {
            ...fontOptions(
              [
                ["uni0301", 0],
                ["uni05D1", 500],
              ],
              500
            ),
            // Loading graphics state yields after the Latin run is collected.
            resources: "/ExtGState << /G << >> >>",
          }
        );
      });

      it("keeps a mark drawn after a digit with that digit", async function () {
        await expectText(
          "BT /F1 20 Tf 10 150 Td <808182> Tj ET",
          "א1\u0301",
          fontOptions([
            ["one", 500],
            ["uni0301", 0],
            ["uni05D0", 500],
          ])
        );
      });

      it("reorders nested marked content and keeps the RTL line ending", async function () {
        // A raised footnote call between a period and a Hebrew word, all drawn
        // from left to right.
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td (.) Tj " +
            "/Span <</MCID 0>> BDC /Lbl BMC /F1 12 Tf 10 7 Td (1) Tj EMC EMC " +
            "/F1 20 Tf 6 -7 Td <8180> Tj 0 -30 Td <82> Tj ET",
          hebrewFont
        );

        await checkTextItems(pdfPage, items => {
          expect(items.map(item => item.type ?? item.str)).toEqual([
            "אב",
            "beginMarkedContentProps",
            "1",
            "endMarkedContent",
            ".",
            "ג",
          ]);
          expect(items.at(-2).hasEOL).toBeTrue();
        });
      });

      it("reorders nested ReversedChars sequences and ends the override at EMC", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td /ReversedChars BMC " +
            "/ReversedChars <<>> BDC (1!) Tj EMC (2?) Tj EMC " +
            "0 -30 Td (abc) Tj ET"
        );

        await expectTextWithAndWithoutMarkedContent(pdfPage, "?2!1\nabc");
      });

      it("keeps an ActualText replacement inside ReversedChars in logical order", async function () {
        await expectText(
          "BT /F1 20 Tf 10 150 Td /ReversedChars BMC " +
            `${showActualText("אב!", "<8180> Tj")} EMC ET`,
          "אב!",
          hebrewFont
        );
      });

      it("keeps percentages after Arabic text together across font boundaries", async function () {
        await expectText(
          "BT /F1 20 Tf 10 150 Td <8180> Tj /F1 18 Tf 1 0 0 1 40 150 Tm (12.50) Tj " +
            "/F1 16 Tf 1 0 0 1 85 150 Tm (%) Tj " +
            "/F1 20 Tf 1 0 0 1 10 120 Tm <8180313225> Tj " +
            "0 -30 Td <8180> Tj /F1 10 Tf 200 Tz (12%) Tj ET",
          "12.50% اب\n12%اب\n12%اب",
          fontOptions(
            [
              ["uni0627", 500],
              ["uni0628", 500],
            ],
            500
          )
        );
      });

      it("keeps a percent sign with its number across a marked-content boundary", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td <8180> Tj /F1 18 Tf (12) Tj " +
            "/Artifact BMC /F1 20 Tf (%) Tj /F1 18 Tf <8382> Tj EMC ET",
          hebrewFont
        );

        await expectTextWithAndWithoutMarkedContent(pdfPage, "גד12%אב", [
          "beginMarkedContent",
          "גד",
          "endMarkedContent",
          "12",
          "beginMarkedContent",
          "%",
          "endMarkedContent",
          "אב",
        ]);
      });

      it("reorders RTL text across an empty ActualText replacement", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td <81> Tj " +
            `${showActualText("", "(X) Tj")} 1 0 0 1 20 150 Tm <80> Tj ET`,
          hebrewFont
        );

        await expectTextWithAndWithoutMarkedContent(pdfPage, "אב");
      });

      it("keeps digits and Latin text together across font changes next to Hebrew", async function () {
        await expectText(
          "BT /F1 20 Tf 10 180 Td (1234\\201\\200) Tj " +
            "0 -30 Td /F1 10 Tf 200 Tz (12) Tj " +
            "/F1 20 Tf 100 Tz (34\\201\\200) Tj " +
            "0 -30 Td (ABCD\\201\\200) Tj " +
            "0 -30 Td /F1 10 Tf 200 Tz (AB) Tj " +
            "/F1 20 Tf 100 Tz (CD\\201\\200) Tj " +
            "0 -30 Td <848541428180> Tj " +
            "0 -30 Td <84854142> Tj /F1 10 Tf 200 Tz <8180> Tj ET",
          "אב1234\nאב1234\nABCDאב\nABCDאב\n١٢ABאב\n١٢ABאב",
          fontOptions(
            [...hebrewGlyphs, ["uni0661", 500], ["uni0662", 500]],
            500
          )
        );
      });

      it("resolves numeric separators independently of font and marked-content boundaries", async function () {
        // Keep the glyph origins fixed while moving the font boundary.
        const numbers = [
          "(12..34) Tj",
          "(12.) Tj /F1 10 Tf 200 Tz (.) Tj /F1 20 Tf 100 Tz (34) Tj",
          "(12) Tj /F1 10 Tf 200 Tz (..) Tj /F1 20 Tf 100 Tz (34) Tj",
          "/Artifact BMC (12.) Tj EMC (.) Tj /Artifact BMC (34) Tj EMC",
          "/Artifact BMC (1) Tj EMC /Artifact BMC (2..34) Tj EMC",
          "(12) Tj /F1 10 Tf 200 Tz (.) Tj /F1 20 Tf 100 Tz (34) Tj",
        ];
        const content = numbers
          .map((operators, i) => {
            const y = 180 - i * 30;
            return `BT /F1 20 Tf 10 ${y} Td ${operators} /F1 16 Tf 1 0 0 1 80 ${y} Tm <8180> Tj ET`;
          })
          .join(" ");
        const pdfPage = await loadTextPage(content, hebrewFont);
        await checkTextItems(pdfPage, items => {
          expect(mergeText(items)).toBe("אב 34..12\n".repeat(5) + "אב 12.34");
          // The first line splits one font run without moving its glyphs.
          const fragments = items.filter(
            item => item.transform?.[5] === 180 && /^[0-9.]+$/.test(item.str)
          );
          expect(
            fragments.map(({ str, transform, width }) => [
              str,
              transform[4],
              width,
            ])
          ).toEqual([
            ["34", 50, 20],
            ["..", 30, 20],
            ["12", 10, 20],
          ]);
        });
      });

      it("reverses neutral glyphs at an odd line level across run boundaries", async function () {
        await expectText(
          "BT /F1 20 Tf 10 150 Td (!?\\201\\200) Tj " +
            "0 -32 Td (!?) Tj /F1 16 Tf <8180> Tj " +
            "0 -32 Td /F1 20 Tf /Artifact BMC (!?) Tj EMC <8180> Tj " +
            "0 -32 Td (....\\200\\201) Tj " +
            "0 -32 Td (....\\200) Tj /F1 10 Tf 200 Tz <81> Tj ET",
          "אב?!\nאב?!\nאב?!\nבא....\nבא....",
          hebrewFont
        );
      });

      it("orders Hebrew dotted leaders independently of font changes", async function () {
        await expectText(
          "BT /F1 20 Tf 10 150 Td (....\\200....\\201) Tj " +
            "0 -30 Td (....\\200) Tj /F1 10 Tf 200 Tz (....\\201) Tj ET",
          "ב....א....\nב....א....",
          hebrewFont
        );
      });

      it("orders punctuation beside Latin and Hebrew independently of font changes", async function () {
        // Keep each glyph at the same position while moving the font boundary.
        await expectText(
          "BT /F1 20 Tf 10 180 Td <81412183> Tj " +
            "0 -30 Td <81> Tj /F1 10 Tf 200 Tz (A!) Tj /F1 20 Tf 100 Tz <83> Tj " +
            "0 -30 Td <41218183> Tj " +
            "0 -30 Td (A) Tj /F1 10 Tf 200 Tz <218183> Tj /F1 20 Tf 100 Tz " +
            "0 -30 Td <81412883> Tj " +
            "0 -30 Td <81> Tj /F1 10 Tf 200 Tz <4128> Tj /F1 20 Tf 100 Tz <83> Tj ET",
          "ד!Aב\nד!Aב\nA!דב\nA!דב\nד)Aב\nד)Aב",
          hebrewFont
        );
      });

      it("mirrors the parentheses drawn in marked content within an RTL line", async function () {
        const pdfPage = await loadTextPage(
          "BT /P <</MCID 0>> BDC /F1 18 Tf 10 150 Td (\\() Tj EMC " +
            "/F1 20 Tf 1 0 0 1 19 150 Tm <8180> Tj " +
            "/P <</MCID 1>> BDC /F1 18 Tf 1 0 0 1 39 150 Tm (\\)) Tj EMC ET",
          hebrewFont
        );

        await checkTextItems(pdfPage, items => {
          expect(items.map(({ type, str, dir }) => type ?? [str, dir])).toEqual(
            [
              "beginMarkedContentProps",
              ["(", "rtl"],
              "endMarkedContent",
              ["אב", "rtl"],
              "beginMarkedContentProps",
              [")", "rtl"],
              "endMarkedContent",
            ]
          );
        });
      });

      it("mirrors the parentheses of an RTL line painted from right to left", async function () {
        await expectText(
          "BT /F1 18 Tf 39 150 Td (\\)) Tj " +
            "/F1 20 Tf 1 0 0 1 19 150 Tm <8180> Tj " +
            "/F1 18 Tf 1 0 0 1 10 150 Tm (\\() Tj ET",
          "(אב)",
          hebrewFont
        );
      });

      it("orders the marked content of an RTL line with its own strong runs", async function () {
        // The group starts and ends with Latin text, so it stays left to right
        // even though the line reads it as RTL.
        const pdfPage = await loadTextPage(
          "BT /P <</MCID 0>> BDC /F1 20 Tf 10 150 Td (A) Tj " +
            "/F1 18 Tf 1 0 0 1 20 150 Tm <8180> Tj " +
            "/F1 20 Tf 1 0 0 1 38 150 Tm (B) Tj EMC " +
            "/F1 18 Tf 1 0 0 1 48 150 Tm (C) Tj ET",
          hebrewFont
        );

        await checkTextItems(pdfPage, items => {
          expect(items.map(({ type, str }) => type ?? str)).toEqual([
            "beginMarkedContentProps",
            "A",
            "אב",
            "B",
            "endMarkedContent",
            "C",
          ]);
        });
      });

      it("reorders marked groups with multiple runs painted right to left", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 10 Tf /P <</MCID 0>> BDC 15 150 Td <82> Tj " +
            "/F1 5 Tf 200 Tz 1 0 0 1 10 150 Tm <83> Tj EMC " +
            "/P <</MCID 1>> BDC /F1 10 Tf 100 Tz 1 0 0 1 25 150 Tm <80> Tj " +
            "/F1 5 Tf 200 Tz 1 0 0 1 20 150 Tm <81> Tj EMC ET",
          hebrewFont
        );

        await checkTextItems(pdfPage, items => {
          expect(items.map(({ type, str }) => type ?? str)).toEqual([
            "beginMarkedContentProps",
            "א",
            "ב",
            "endMarkedContent",
            "beginMarkedContentProps",
            "ג",
            "ד",
            "endMarkedContent",
          ]);
        });
      });

      it("reorders marked RTL groups with a word gap inside a group", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 10 Tf /P <</MCID 0>> BDC 18 150 Td <82> Tj " +
            "/F1 5 Tf 200 Tz 1 0 0 1 10 150 Tm <83> Tj EMC " +
            "/P <</MCID 1>> BDC /F1 10 Tf 100 Tz 1 0 0 1 28 150 Tm <80> Tj " +
            "/F1 5 Tf 200 Tz 1 0 0 1 23 150 Tm <81> Tj EMC ET",
          hebrewFont
        );

        await checkTextItems(pdfPage, items => {
          expect(mergeText(items)).toBe("אבג ד");
          expect(items.filter(({ id }) => id).map(({ id }) => id)).toEqual([
            jasmine.stringMatching(/_mc1$/),
            jasmine.stringMatching(/_mc0$/),
          ]);
        });
      });

      it("orders marked punctuation painted right to left in its line context", async function () {
        function punctuation(y) {
          return (
            `/Artifact BMC /F1 10 Tf 200 Tz 1 0 0 1 20 ${y} Tm (?) Tj ` +
            `/F1 20 Tf 100 Tz 1 0 0 1 10 ${y} Tm (!) Tj EMC `
          );
        }
        await expectText(
          `BT /F1 20 Tf 30 150 Td <8180> Tj ${punctuation(150)}` +
            `1 0 0 1 30 120 Tm (A) Tj ${punctuation(120)}ET`,
          "אב?!\nA?!",
          hebrewFont
        );
      });

      it("orders mixed-direction marked groups in either painting direction", async function () {
        const left =
          "/Artifact BMC /F1 20 Tf 50 Tz (A) Tj /F1 10 Tf 100 Tz <8180> Tj " +
          "/F1 20 Tf 50 Tz (B) Tj EMC";
        const right =
          "/Artifact BMC /F1 20 Tf 50 Tz (C) Tj /F1 10 Tf 100 Tz <8382> Tj " +
          "/F1 20 Tf 50 Tz (D) Tj EMC";
        const pdfPage = await loadTextPage(
          `BT 10 150 Td ${left} ${right} ` +
            `1 0 0 1 30 120 Tm ${right} 1 0 0 1 10 120 Tm ${left} ET`,
          hebrewFont
        );

        await expectTextWithAndWithoutMarkedContent(
          pdfPage,
          "AאבBCגדD\nAאבBCגדD"
        );
      });

      it("resolves punctuation next to a marked group with mixed directions", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td /Artifact BMC (A) Tj " +
            "/F1 18 Tf <8180> Tj EMC /F1 20 Tf (!?) Tj /F1 18 Tf <8382> Tj ET",
          hebrewFont
        );

        await expectTextWithAndWithoutMarkedContent(pdfPage, "Aגד?!אב", [
          "beginMarkedContent",
          "A",
          "endMarkedContent",
          "גד",
          "?!",
          "beginMarkedContent",
          "אב",
          "endMarkedContent",
        ]);
      });

      it("doesn't split the runs at marked content without structure", async function () {
        // Each word is drawn in visual order.
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td /ReversedChars BMC <8382> Tj EMC ( ) Tj " +
            "/ReversedChars BMC <8180> Tj EMC ET",
          hebrewFont
        );

        await expectTextWithAndWithoutMarkedContent(pdfPage, "אב גד", [
          "אב גד",
        ]);
      });

      it("adds the mirrored parenthesis of another run to the generated font", async function () {
        // The first line is fitted with the same font before the second one.
        // Only an opening parenthesis is drawn, on the left of the Hebrew word.
        const pdfPage = await loadTextPage(
          "BT /F1 18 Tf 10 180 Td (A) Tj 1 0 0 1 10 150 Tm (\\() Tj " +
            "/F1 20 Tf 1 0 0 1 19 150 Tm <8180> Tj ET",
          hebrewFont
        );

        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);
        expect(items.map(({ str, dir }) => [str, dir])).toEqual([
          ["A", "ltr"],
          ["אב", "rtl"],
          [")", "rtl"],
        ]);
        const font = new FontTestData(
          styles[items[2].fontName].textLayerFont.data
        );
        expect(font.getAdvance(0x29)).toBeCloseTo(500, 0);
      });

      it("uses resolved bidi levels for weak runs on an RTL line", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td (12) Tj /F1 16 Tf (.) Tj " +
            "/F1 20 Tf /ReversedChars BMC <8180> Tj EMC ET",
          hebrewFont
        );

        await checkTextItems(pdfPage, items => {
          expect(items.map(({ str, dir }) => [str, dir])).toEqual([
            ["אב", "rtl"],
            [".", "rtl"],
            ["12", "ltr"],
          ]);
        });
      });

      it("orders overlapping Arabic glyphs with and without a font size change", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td <80> Tj 5 0 Td <81> Tj " +
            "1 0 0 1 10 120 Tm <80> Tj /F1 10 Tf 200 Tz 5 0 Td <81> Tj ET",
          fontOptions([
            ["uni0643", 500],
            ["uni0631", 500],
          ])
        );

        await checkTextItems(pdfPage, items => {
          expect(mergeText(items)).toBe("رك\nرك");
          // Both pairs overlap by 250 units. The first pair shares a run.
          expect(items[0].str).toBe("رك");
          expect(items[0].dir).toBe("rtl");
        });
      });

      it("separates a number from the RTL words drawn on its right and left", async function () {
        await expectText(
          "BT /F1 20 Tf 100 150 Td [<80> 1000 <81>] TJ -40 0 Td (12) Tj " +
            "-40 0 Td [<82> 1000 <83>] TJ ET",
          "אב 12 גד",
          hebrewFont
        );
      });

      it("maps the ligatures named after their characters (issue 919)", async function () {
        const pdfPage = await loadPage(
          buildGetDocumentParams("issue919.pdf"),
          5
        );
        // The font names its lam-alef ligatures but omits them from ToUnicode.
        await checkTextItems(pdfPage, items => {
          const text = mergeText(items);
          expect(text).toContain("على الأخص باستلام");
          expect(text).toContain("بالإشارة ھنا أن شركة");
        });
      });

      async function expectRtlLines(expected, ...lines) {
        const content = lines
          .map((line, i) => `1 0 0 1 160 ${150 - 30 * i} Tm ${line}`)
          .join(" ");
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf ${content} ET`,
          hebrewFont
        );
        await expectTextWithAndWithoutMarkedContent(
          pdfPage,
          Array(lines.length).fill(expected).join("\n")
        );
      }

      it("keeps a split RTL word and parentheses in reading order across runs", async function () {
        // Keep the glyph origins fixed while splitting "Tools)" between runs.
        const line = tools =>
          `<8180> Tj -30 0 Td <208382> Tj ${tools} -10 0 Td <28> Tj`;
        const whole = line("-70 0 Td [(Tools) <29>] TJ");
        const split = line(
          "-40 0 Td [(ls) <29>] TJ -10 0 Td (o) Tj -20 0 Td (To) Tj"
        );
        await expectRtlLines(
          "אבגד (Tools)",
          `/P <</MCID 0>> BDC ${whole} EMC`,
          `/Artifact BMC ${split} EMC`,
          line("-20 0 Td <29> Tj -30 0 Td (ols) Tj -20 0 Td (To) Tj")
        );
      });

      // The Latin letters at both ends would otherwise suggest an LTR base.
      const mixedRtl = "(B) Tj -20 0 Td <8180> Tj -10 0 Td (A) Tj";

      it("uses the order of directional sequences on a rotated baseline", async function () {
        // Drawing both Latin letters first gives no consistent direction.
        await expectText(
          `BT /F1 20 Tf 0 1 -1 0 100 100 Tm ${mixedRtl} ` +
            "0 1 -1 0 130 100 Tm (B) Tj -30 0 Td (A) Tj /F1 10 Tf 200 Tz <8180> Tj ET",
          "BאבA\nAאבB",
          hebrewFont
        );
      });

      it("uses the order of directional sequences inside marked content", async function () {
        // The line and the span must each get their own RTL base.
        await expectRtlLines(
          "גד BאבA",
          `<8382> Tj /Span <</MCID 0>> BDC -30 0 Td ${mixedRtl} EMC`
        );
      });

      it("keeps an explicit space on the left of a split RTL word", async function () {
        // The two halves of אבגד touch. Vary only the space to their left.
        const line = (before, adjustment, after = 20) =>
          `<8180> Tj -${before} 0 Td [( ) ${adjustment} <8382>] TJ -${after} 0 Td <8180> Tj`;
        await expectRtlLines(
          "אבגד אב",
          line(21, 450), // 1 pt gap
          line(20, 500), // cancelled advance
          line(41, -550), // wider than one em
          line(10, 1000, 30) // space at the midpoint of the run
        );
      });

      it("measures the gap of an RTL word drawn on the left of the previous one from both runs", async function () {
        // Each word is drawn from left to right, the second one on the left.
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 1 0 0 1 100 150 Tm <8081> Tj " +
            "1 0 0 1 70 150 Tm <8283> Tj ET",
          hebrewFont
        );

        const { items } = await pdfPage.getTextContent();
        expect(items.map(({ str }) => str)).toEqual(["בא", " ", "דג"]);
        const [, space] = items;
        expect(space.transform[4]).toBeCloseTo(90, 6);
        expect(space.width).toBeCloseTo(10, 6);
      });

      it("measures the gap on the left of an RTL line from the nearest run", async function () {
        // The number is drawn after the whole line, on the left of its first
        // run, which isn't the last one.
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 1 0 0 1 100 150 Tm <8081> Tj " +
            "/F1 18 Tf 1 0 0 1 125 150 Tm <8283> Tj " +
            "/F1 20 Tf 1 0 0 1 70 150 Tm (12) Tj ET",
          hebrewFont
        );

        const { items } = await pdfPage.getTextContent();
        expect(mergeText(items)).toBe("דג בא 12");
        const space = items.at(-2);
        expect(space.str).toBe(" ");
        expect(space.transform[4]).toBeCloseTo(90, 6);
        expect(space.width).toBeCloseTo(10, 6);
      });

      it("doesn't take the tracking of a larger number on the left of an RTL word for a space", async function () {
        // The 4 pt character spacing of the 20 pt number fills the gap.
        await expectText(
          "BT /F1 10 Tf 100 150 Td <8180> Tj " +
            "/F1 20 Tf 4 Tc 1 0 0 1 86 150 Tm (1) Tj " +
            "/F1 10 Tf 0 Tc 1 0 0 1 100 120 Tm <8180> Tj " +
            "/F1 20 Tf 1 0 0 1 86 120 Tm (1) Tj ET",
          "אב1\nאב 1",
          hebrewFont
        );
      });

      it("doesn't add a space between the end of an RTL line and its start drawn after it", async function () {
        await expectText(
          "BT /F1 20 Tf 1 0 0 1 130 150 Tm <80> Tj " +
            "1 0 0 1 10 150 Tm <81> Tj 1 0 0 1 120 150 Tm <82> Tj ET",
          "אג ב",
          hebrewFont
        );
      });

      it("adds a space before the text on the left of an RTL word only for a gap or a space glyph", async function () {
        // The 1 pt gaps are too narrow for a space. The Latin runs follow
        // their drawing order.
        await expectText(
          "BT /F1 20 Tf 100 150 Td [<80> 1000 <81> ( )] TJ " +
            "1 0 0 1 69 150 Tm (12) Tj " +
            "1 0 0 1 100 120 Tm [<80> 1000 <81>] TJ 1 0 0 1 69 120 Tm (12) Tj " +
            "1 0 0 1 100 90 Tm (AB) Tj 1 0 0 1 60 90 Tm (CD) Tj ET",
          "אב 12\nאב12\nABCD",
          hebrewFont
        );
      });

      it("kerns RTL glyphs in visual order and exposes text in logical order", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td [(\\200) 100 (\\201\\200)] TJ " +
            "0 -40 Td [(\\200) 100 (\\201)] TJ ET",
          hebrewFont
        );

        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);

        expect(
          items.map(({ str, dir, letterSpacing }) => [str, dir, letterSpacing])
        ).toEqual([
          ["\u05d0\u05d1\u05d0", "rtl", 0],
          ["\u05d1\u05d0", "rtl", 0],
        ]);
        const font = new FontTestData(
          styles[items[0].fontName].textLayerFont.data
        );
        font.expectKerningPairs([["\u05d0", "\u05d1", -100]]);
      });

      it("breaks the line before lower text at the end of the stream", async function () {
        await expectText(
          "BT /F1 24 Tf 10 150 Td (A B) Tj " +
            "/F1 12 Tf 1 0 0 1 150 127 Tm (C) Tj ET",
          "A B\nC"
        );
      });

      it("breaks the line between overlapping RTL glyphs on different baselines", async function () {
        await expectText(
          "BT /F1 20 Tf 10 150 Td <80> Tj 0 -15 Td <8182> Tj ET",
          "א\nגב",
          fontOptions([
            ["uni05D0", 500],
            ["uni05D1", 500],
            ["uni05D2", 500],
          ])
        );
      });

      it("breaks the line before lower text followed by another line", async function () {
        await expectText(
          "BT /F1 24 Tf 10 150 Td (A B) Tj " +
            "/F1 12 Tf 1 0 0 1 150 127 Tm (C D) Tj " +
            "1 0 0 1 150 100 Tm (E) Tj ET",
          "A B\nC D\nE"
        );
      });

      it("breaks the line before lower text when the baseline is reflected", async function () {
        await expectText(
          "BT -100 Tz /F1 24 Tf 180 150 Td (A) Tj " +
            "/F1 12 Tf 1 0 0 1 40 127 Tm (B) Tj ET",
          "A\nB"
        );
      });

      it("keeps lower text inline when the text returns to the baseline", async function () {
        await expectText(
          "BT /F1 24 Tf 10 150 Td (A) Tj " +
            "/F1 8 Tf 1 0 0 1 30 140 Tm (i) Tj " +
            "/F1 24 Tf 1 0 0 1 40 150 Tm (B) Tj ET",
          "A i B"
        );
      });

      it("keeps lower text inline when a form follows it", async function () {
        const form = "/Type /XObject /Subtype /Form /BBox [0 0 200 200]";
        for (const [content, expected] of [
          ["0 0 9 9 re f", "Big sub tail"],
          ["/X2 Do", "Big sub tail"],
          ["BT /F1 6 Tf 50 100 Td (form) Tj ET", "Big\nsubform\ntail"],
        ]) {
          const pdfPage = await loadTextPage(
            `BT /F1 20 Tf 50 150 Td (Big) Tj /F1 6 Tf 35 -8 Td (sub) Tj ET
              /X1 Do BT /F1 20 Tf 97 150 Td (tail) Tj ET`,
            {
              resources: "/XObject << /X1 6 0 R /X2 7 0 R >>",
              objects: [
                streamObject(content, form),
                streamObject("0 0 9 9 re f", form),
              ],
            }
          );
          await checkText(pdfPage, expected);
        }
      });

      it("keeps lower text in another font inline", async function () {
        const pdfPage = await loadTextPage(
          `BT /F1 20 Tf 50 150 Td (Big) Tj /F2 6 Tf 35 -8 Td (sub) Tj
            /F1 20 Tf 12 8 Td (tail) Tj /F2 6 Tf 35 -8 Td (end) Tj ET`,
          {
            fonts: "/F2 6 0 R",
            pageEntries: "/Annots [7 0 R]",
            objects: [
              "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>",
              buildHighlightAnnotation([40, 130, 190, 170]),
            ],
          }
        );
        const expected = "Big sub tail\nend";
        await checkText(pdfPage, expected);
        const [{ overlaidText }] = await pdfPage.getAnnotations();
        expect(overlaidText).toEqual(expected);
      });

      it("keeps lower marked text inline", async function () {
        await expectText(
          "BT /F1 24 Tf 10 150 Td (A) Tj " +
            "/F1 8 Tf 1 0 0 1 30 140 Tm " +
            "/Artifact BMC (i) Tj EMC ".repeat(4) +
            "/F1 24 Tf 1 0 0 1 45 150 Tm (B) Tj ET",
          "A iiii B"
        );
      });

      it("keeps a superscript ending a line", async function () {
        await expectText(
          "BT /F1 12 Tf 10 150 Td (mc) Tj " +
            "/F1 8 Tf 1 0 0 1 26 157 Tm (2) Tj " +
            "/F1 12 Tf 1 0 0 1 10 136 Tm (D) Tj ET",
          "mc2\nD"
        );
      });

      it("keeps larger, lower text on the line", async function () {
        await expectText(
          "BT /F1 12 Tf 10 150 Td (A) Tj " +
            "/F1 18 Tf 1 0 0 1 33 140 Tm (B) Tj ET",
          "A B"
        );
      });

      it("preserves a wide space between text on the same baseline", async function () {
        await expectText(
          "BT /F1 24 Tf 10 150 Td (A B) Tj " +
            "/F1 12 Tf 1 0 0 1 150 150 Tm (C) Tj ET",
          "A B C"
        );
      });

      it("attaches spaces in RTL reading order and keeps mixed-direction gaps separate", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td [<8081> -900 <8081>] TJ " +
            "1 0 0 1 90 150 Tm /F1 18 Tf (-) Tj <8081> Tj " +
            "1 0 0 1 135 150 Tm /F1 20 Tf (AB) Tj ET",
          hebrewFont
        );

        const { items } = await pdfPage.getTextContent(textLayerOptions);
        // Both the gap within the split run and the gap at the font change
        // start at the right edge of a Hebrew span.
        expect(
          items
            .filter(({ str }) => str.startsWith(" "))
            .map(({ str, dir }) => [str, dir])
        ).toEqual([
          [" בא", "rtl"],
          [" בא", "rtl"],
          [" ", "ltr"],
        ]);
      });

      async function expectMarkedRtlSpace(rightGlyphs, rightText) {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td /P << /MCID 0 >> BDC <8081> Tj EMC " +
            `/P << /MCID 1 >> BDC [-250 <${rightGlyphs}>] TJ EMC ET`,
          fontOptions([...hebrewGlyphs, ["one", 500]])
        );
        const { items } = await pdfPage.getTextContent(textLayerOptions);

        // The marked content on the right is read first.
        expect(items.map(item => item.str ?? item.type)).toEqual([
          "beginMarkedContentProps",
          rightText,
          "endMarkedContent",
          "beginMarkedContentProps",
          " בא",
          "endMarkedContent",
        ]);
        expect(items[1].transform[4]).toBeCloseTo(35, 6);
        // The 5 pt gap at x = 30 extends the span on the left to the right.
        const span = items[4];
        expect(span.dir).toBe("rtl");
        expect(span.transform[4]).toBeCloseTo(10, 6);
        expect(span.width).toBeCloseTo(25, 6);
      }

      it("merges a space into the RTL span read after it across marked content", async function () {
        await expectMarkedRtlSpace("8081", "בא");
      });

      it("merges a space into a span of the same direction across marked content", async function () {
        await expectMarkedRtlSpace("84", "1");
      });

      it("prepends the gap at the right edge of an RTL table cell", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td [<8081> -250 <8081>] TJ " +
            "/F1 18 Tf 1 0 0 1 130 150 Tm <80> Tj ET",
          hebrewFont
        );

        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);
        expect(items.map(item => item.str)).toEqual([" בא בא", "א"]);
        const [cell, next] = items;
        expectSpaceWidths(cell, styles, [3750, 250]);
        expect(cell.transform[4]).toBe(10);
        expect(cell.transform[4] + cell.width).toBeCloseTo(
          next.transform[4],
          6
        );
      });

      it("reads a number and a space before the RTL heading on their left", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 1 Tc 10 150 Td <8081> Tj " +
            "/F1 14 Tf 0 Tc 1 0 0 1 100 150 Tm (12) Tj ET",
          fontOptions([
            ["uniFB4B", 500],
            ["uniFB2A", 500],
          ])
        );

        const { items } = await pdfPage.getTextContent(
          unnormalizedTextLayerOptions
        );
        expect(items.map(({ str, dir }) => [str, dir])).toEqual([
          ["12", "ltr"],
          [" \ufb2a\ufb4b", "rtl"],
        ]);
        const [, heading] = items;
        expect(heading.letterSpacing).toBeCloseTo(0.05, 5);
        expect(heading.transform[4] + heading.width).toBeCloseTo(100, 5);
      });

      it("orders RTL lines independently of font changes inside numbers and Latin text", async function () {
        await expectText(
          "BT /F1 12 Tf 10 150 Td <8081> Tj " +
            "/F1 10 Tf [-250 (12)] TJ /F1 11 Tf (.) Tj /F1 10 Tf (50%) Tj " +
            "0 -30 Td (12.50%) Tj /F1 12 Tf [-250 <8081>] TJ " +
            "0 -30 Td <8081> Tj /F1 10 Tf [-250 (AB)] TJ " +
            "/F1 11 Tf [-250 (CD)] TJ /F1 12 Tf [-250 <8283>] TJ ET",
          "12.50% בא\nבא 12.50%\nדג AB CD בא",
          hebrewFont
        );
      });

      it("fits a trailing space without changing existing word gaps", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td [(A) -900 (B)] TJ " +
            "0 -30 Td [(A) -250 (B) -900 (C)] TJ ET"
        );

        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);
        expect(items.map(item => item.str)).toEqual(["A ", "B", "A B ", "C"]);
        function expectGapAt(i, widths) {
          const { transform, width } = items[i];
          expectSpaceWidths(items[i], styles, widths);
          expect(transform[4] + width).toBeCloseTo(
            items[i + 1].transform[4],
            6
          );
        }
        expectGapAt(0, [900]);
        expectGapAt(2, [250, 900]);
      });

      it("keeps RTL runs in reading order across font size changes", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 10 Tf 10 150 Td [<80> -900 <81>] TJ " +
            "/F1 14 Tf 1 0 0 1 35 151 Tm <8081> Tj " +
            "/F1 12 Tf 1 0 0 1 55 150 Tm <8283> Tj " +
            "1 0 0 1 55 120 Tm <8283> Tj " +
            "/F1 14 Tf 1 0 0 1 41 120 Tm <8081> Tj ET",
          hebrewFont
        );

        const { items } = await pdfPage.getTextContent();
        // The first line was painted left to right. Fitting splits its
        // leftmost run at the gap. The second line was painted right to left.
        const end = items.findIndex(item => item.hasEOL);
        const firstLine = items.slice(0, end + 1);
        expect(firstLine.map(item => item.str).join("")).toBe("דג בא ב א");
        expect(firstLine[0].transform[4]).toBe(55);
        expect(firstLine.at(-1).transform[4]).toBe(10);
        expect(items.slice(end + 1).map(item => item.str)).toEqual([
          "דג",
          "בא",
        ]);
      });

      it("gets text content, with the gaps as spaces in the fonts of the text layer", async function () {
        const content =
          "BT /F1 20 Tf 10 150 Td [(A) -300 (B) -300 (A) -400 (B)] TJ ET";
        const pdfPage = await loadTextPage(content);

        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);

        expect(items.map(({ str }) => str).join("")).toEqual("A B A B");
        // No space is drawn: the spaces get the median gap.
        const font = new FontTestData(
          styles[items[0].fontName].textLayerFont.data
        );
        expect(font.getAdvance(0x20)).toBeCloseTo(300, 0);
        expect(font.getAdvance(0x41)).toBeCloseTo(667, 0);
      });

      it("fits exceptional word gaps with fixed-width spaces in the text layer", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 10 Tf 10 150 Td [(A ) -75 (B C D E F G H)] TJ ET"
        );

        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);

        expect(items.map(item => item.str)).toEqual(["A B C D E F G H"]);
        // Helvetica's 278-unit space has 75 extra units before B.
        expectSpaceWidths(
          items[0],
          styles,
          [353, 278, 278, 278, 278, 278, 278]
        );
      });

      it("fits word gaps around symbols and fractions", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 10 Tf 10 150 Td [(20) -150 (\\260C) -250 (or) -150 (\\275)] TJ ET"
        );

        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);

        expect(items.map(({ str }) => str)).toEqual(["20 °C or ½"]);
        expectSpaceWidths(items[0], styles, [150, 250, 150]);
      });

      it("fits letter spacing around modifier and mathematical letters", async function () {
        const pdfPage = await loadPage({
          data: buildToUnicodeTextPdf(
            "BT /F1 10 Tf 1 Tc 10 150 Td (kaQ X = H) Tj ET",
            [
              ["Q", "ː"],
              ["X", "𝑥"],
              ["H", "ℎ"],
            ]
          ),
        });

        const { items } = await pdfPage.getTextContent(textLayerOptions);

        expect(items.map(({ str }) => str)).toEqual(["kaː 𝑥 = ℎ"]);
        expect(items[0].letterSpacing).toBeCloseTo(0.1, 3);
      });

      it("splits a span with two letter spacings at a word boundary", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 8 Tf 10 150 Td (Lorem ipsum dolor sit ) Tj " +
            "0.8 Tc (amet consectetur) Tj ET"
        );

        const { items } = await pdfPage.getTextContent(textLayerOptions);

        expect(
          items.map(({ str, letterSpacing }) => [str, letterSpacing])
        ).toEqual([
          ["Lorem ipsum dolor sit ", 0],
          ["amet consectetur", jasmine.any(Number)],
        ]);
        expect(items[1].letterSpacing).toBeCloseTo(0.1, 3);
      });

      it("splits at wide gaps a span whose glyphs cannot be measured", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 10 Tf 10 150 Td [(Cell \\200x) -3000 (Other cell)] TJ ET",
          {
            fontEntries:
              "/Encoding << /BaseEncoding /WinAnsiEncoding " +
              "/Differences [128 /acutecomb] >>",
          }
        );

        const { items } = await pdfPage.getTextContent(textLayerOptions);

        expect(items.map(item => item.str)).toEqual([
          "Cell ́x",
          " ",
          "Other cell",
        ]);
      });

      it("measures a split RTL span which cannot be fitted in visual order", async function () {
        const widths = [250, ...new Array(95).fill(0), 500, 500, 0];
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf 10 150 Td [(\\200) 100 (\\201) -3000 (\\200 \\202\\201)] TJ ET",
          {
            fontEntries:
              `/FirstChar 32 /LastChar 130 /Widths [${widths.join(" ")}] ` +
              "/Encoding << /BaseEncoding /WinAnsiEncoding " +
              "/Differences [128 /afii57664 /afii57665 /afii57799] >>",
          }
        );

        const { items } = await pdfPage.getTextContent(textLayerOptions);

        const item = items.find(({ str }) => str === "בא");
        expect(item.letterSpacing).toBeUndefined();
        // The kerned pair is 900 units wide.
        expect(item.width).toBeCloseTo(18, 2);
        expect(item.textLayerAdvance * 20).toBeCloseTo(18, 2);
      });

      it("gets text content, with the fonts of the text layer for a vertical text", async function () {
        const pdfPage = await loadPage(
          buildGetDocumentParams("vertical.pdf", {
            cMapUrl: CMAP_URL,
            useWorkerFetch: false,
          })
        );

        const { items, styles } = await pdfPage.getTextContent(
          unnormalizedTextLayerOptions
        );

        const item = items.find(
          ({ str }) => str === "\u3042\u3044\u3046\u3048\u304a"
        );
        const { vertical, textLayerFont } = styles[item.fontName];
        expect(vertical).toBeTrue();
        // Centered on the column, with the vertical advances.
        expect(textLayerFont.ascent).toEqual(0.5);
        expect(
          new FontTestData(textLayerFont.data).getAdvance(0x3042)
        ).toBeCloseTo(1000, 0);
        expect(item.dir).toBe("ttb");
        expect(item.letterSpacing).toBe(0);
        expect(item.height).toBeCloseTo(
          5 * Math.hypot(...item.transform.slice(2, 4)),
          1
        );
      });

      it("fits vertical character spacing and TJ gaps along the column", async function () {
        const content =
          "BT /F1 20 Tf 50 Tz -2 Tc 90 180 Td " +
          "[<30423044> 350 <3046>] TJ " +
          "0 1 -1 0 20 80 Tm [100 <3048304a> 800 <3042>] TJ ET";
        const data = buildVerticalTextPdf(content);
        const pdfPage = await loadPage({
          data,
          cMapUrl: CMAP_URL,
          useWorkerFetch: false,
        });

        const { items } = await pdfPage.getTextContent(textLayerOptions);
        expect(items.map(item => item.str)).toEqual([
          "あい う",
          "えお",
          " ",
          "あ",
        ]);
        const [first, rotated, space, last] = items;
        expect(first.dir).toBe("ttb");
        expect(first.hasEOL).toBeTrue();
        expect(first.transform).toEqual(
          new Float32Array([10, 0, 0, 20, 90, 180])
        );
        expect(first.width).toBe(10);
        expect(first.height).toBeCloseTo(65, 6);
        expect(first.letterSpacing).toBeCloseTo(0.1, 3);
        expect(first.wordSpacing).toBeCloseTo(-0.55, 3);
        expect(rotated.transform).toEqual(
          new Float32Array([0, 10, -20, 0, 22, 80])
        );
        // The large TJ gap splits the rotated column at x = 60.
        expect(rotated.height).toBeCloseTo(38, 6);
        expect(space.dir).toBe("ttb");
        expect(space.transform).toEqual(
          new Float32Array([0, 10, -20, 0, 60, 80])
        );
        expect(space.height).toBeCloseTo(18, 6);
        expect(last.transform).toEqual(
          new Float32Array([0, 10, -20, 0, 78, 80])
        );
      });

      it("provides the generated font advance for mirrored text", async function () {
        const pdfPage = await loadTextPage(
          "BT /F1 20 Tf -1 0 0 1 150 150 Tm [(AB) 100 (C)] TJ ET"
        );

        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);

        expect(items.length).toBe(1);
        const [item] = items;
        expect(item.str).toBe("CBA");
        expect(item.textLayerAdvance * 20).toBeCloseTo(item.width, 1);
        const font = new FontTestData(styles[item.fontName].textLayerFont.data);
        font.expectKerningPairs([["C", "B", -100]]);
      });
    });

    it("gets text content, with no extra spaces (issue 13226)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue13226.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text).toEqual(
        "Mitarbeiterinnen und Mitarbeiter arbeiten in über 100 Ländern engagiert im Dienste"
      );
      const { items: textLayerItems } =
        await pdfPage.getTextContent(textLayerOptions);
      expect(mergeText(textLayerItems)).toEqual(text);

      await loadingTask.destroy();
    });

    it("gets text content, with ToUnicode entries for unencoded glyphs in a non-embedded Type1 font", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("nonembedded_type1_tounicode.pdf", {
          useSystemFonts: true,
        })
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text).toEqual("óº€íºXABéê");

      await loadingTask.destroy();
    });

    describe("Type1 font with an incomplete ToUnicode map", function () {
      async function getText(codes, bfChars = []) {
        // A symbolic Type1C font whose built-in encoding maps 0-4 to
        // parenleftbig, parenrightbig, unknownGlyph, bracketleftbig and
        // bracketrightbig, and 0xA9, 0xAD and 0xAB to parenleftbig.1,
        // parenleftexA and parenleftbtA.
        const fontData = bytesToString(
          Uint8Array.fromHex(
            "010004010001010109546573744d617468000101011e1d000000b30f1d000000a9101d" +
              "000000c4111d000000001d0000000012000801010d1a263443515d69706172656e6c65" +
              "6674626967706172656e7269676874626967756e6b6e6f776e476c797068627261636b" +
              "65746c656674626967627261636b65747269676874626967706172656e6c6566746269" +
              "672e31706172656e6c656674627441706172656e6c6566746578410000000800010203" +
              "04a9abad00018701880189018a018b018c018d018e00090101020910171e252c333a0e" +
              "8b8b15a98b050e8b8b15a98b050e8b8b15a98b050e8b8b15a98b050e8b8b15a98b050e" +
              "8b8b15a98b050e8b8b15a98b050e8b8b15a98b050e00"
          )
        );
        const data = buildSinglePagePdf(
          "/MediaBox [0 0 200 200] /Contents 4 0 R " +
            "/Resources << /Font << /F1 5 0 R >> >>",
          [
            streamObject(`BT /F1 20 Tf 10 100 Td <${codes}> Tj ET`),
            "<< /Type /Font /Subtype /Type1 /BaseFont /TestMath " +
              `/FirstChar 0 /LastChar 173 /Widths [${"500 ".repeat(174)}] ` +
              "/Encoding << /Differences [5 /plus] >> " +
              `/FontDescriptor 6 0 R ${bfChars.length ? "/ToUnicode 7 0 R" : ""} >>`,
            "<< /Type /FontDescriptor /FontName /TestMath /Flags 4 " +
              "/FontBBox [0 0 500 700] /Ascent 700 /Descent 0 " +
              "/FontFile3 8 0 R >>",
            streamObject(
              "1 begincodespacerange <00> <FF> endcodespacerange " +
                `${bfChars.length} beginbfchar ${bfChars.join(" ")} endbfchar`
            ),
            streamObject(fontData, "/Subtype /Type1C"),
          ]
        );
        const loadingTask = getDocument({ data });
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const { items } = await pdfPage.getTextContent();
        await loadingTask.destroy();
        return mergeText(items);
      }

      it("fills the gaps with the glyph names", async function () {
        expect(await getText("0001030405A9ADAB", ["<04> <0058>"])).toEqual(
          "()[X+(\u239c\u239d"
        );
      });

      it("ignores the glyph name suffixes without ToUnicode map", async function () {
        expect(await getText("0001A9ADAB")).toEqual("()(\u239c\u239d");
      });

      it("mirrors the glyphs of the filled gaps in RTL text", async function () {
        expect(await getText("06A907", ["<06> <05D0>", "<07> <05D1>"])).toEqual(
          "\u05d1)\u05d0"
        );
      });
    });

    it("advances the glyphs of a font with a rotated matrix", async function () {
      // A Type1C font with the FontMatrix [0 0.001 -0.001 0 0 0], whose char
      // code 0 is a 500 x 700 rectangle.
      const fontData = bytesToString(
        Uint8Array.fromHex(
          "010004010001010109546573744d617468000101012d8b1e0a001f1ee0a001ff8b" +
            "8b8b0c071d000000c20f1d000000b8101d000000d3111d000000001d0000000012" +
            "000801010d1a263443515d69706172656e6c656674626967706172656e72696768" +
            "74626967756e6b6e6f776e476c797068627261636b65746c656674626967627261" +
            "636b65747269676874626967706172656e6c6566746269672e31706172656e6c65" +
            "6674627441706172656e6c656674657841000000080001020304a9abad00000001" +
            "8701880189018a018b018c018d0009010102121920272e353c430e8b8b151c01f4" +
            "061c02bc071cfe0c060e8b8b15a98b050e8b8b15a98b050e8b8b15a98b050e8b8b" +
            "15a98b050e8b8b15a98b050e8b8b15a98b050e8b8b15a98b050e00"
        )
      );
      const data = buildSinglePagePdf(
        "/MediaBox [0 0 100 100] /Contents 4 0 R " +
          "/Resources << /Font << /F1 5 0 R >> >>",
        [
          streamObject("BT /F1 20 Tf 30 50 Td <0000> Tj ET"),
          "<< /Type /Font /Subtype /Type1 /BaseFont /TestMath " +
            "/FirstChar 0 /LastChar 0 /Widths [1000] /FontDescriptor 6 0 R >>",
          "<< /Type /FontDescriptor /FontName /TestMath /Flags 4 " +
            "/FontBBox [0 0 500 700] /Ascent 700 /Descent 0 " +
            "/FontFile3 7 0 R >>",
          streamObject(fontData, "/Subtype /Type1C"),
        ]
      );
      const loadingTask = getDocument({ data });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const { items } = await pdfPage.getTextContent();
      expect(items.map(({ width }) => width)).toEqual([40]);

      const { canvasFactory } = pdfDoc;
      const viewport = pdfPage.getViewport({ scale: 1 });
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      await pdfPage.render({ canvas: canvasAndCtx.canvas, viewport }).promise;
      // The rectangles are 14 units wide, to the left of the text position.
      expect(
        [23, 33, 43].map(
          x => canvasAndCtx.context.getImageData(x, 45, 1, 1).data[0]
        )
      ).toEqual([0, 255, 0]);

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("gets text content, with no extra spaces (issue 16119)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue16119.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(
        text.includes(
          "Engang var der i Samvirke en opskrift på en fiskelagkage, som jeg med"
        )
      ).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets text content, with no extra spaces (issue 21890)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("bug1108301.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text).toEqual("কিপরাইটঃ- এেসা দব্ীন িশিখ পর্কাশনী");

      await loadingTask.destroy();
    });

    it("gets text content, with the advance of a glyph containing a combining mark (issue 21890)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue21890.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent(
        unnormalizedTextLayerOptions
      );

      expect(items.map(({ str }) => str).join("")).toBe("सप्रणाम");
      const ligature = items.find(({ str }) => str === "प्र");
      expect(ligature.textLayerLigature).toBeDefined();
      expect(ligature.width).toBeCloseTo(20.96, 4);
      expect(items.reduce((sum, item) => sum + item.width, 0)).toBeCloseTo(
        109.12,
        4
      );

      await loadingTask.destroy();
    });

    it("gets text content, with merged spaces (issue 13201)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue13201.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(
        text.includes(
          "Abstract. A purely peer-to-peer version of electronic cash would allow online"
        )
      ).toBeTrue();
      expect(
        text.includes(
          "avoid mediating disputes. The cost of mediation increases transaction costs, limiting the"
        )
      ).toBeTrue();
      expect(
        text.includes(
          "system is secure as long as honest nodes collectively control more CPU power than any"
        )
      ).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets text content, with no spaces between letters of words (issue 11913)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue11913.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(
        text.includes(
          "1. The first of these cases arises from the tragic handicap which has blighted the life of the Plaintiff, and from the response of the"
        )
      ).toBeTrue();
      expect(
        text.includes(
          "argued in this Court the appeal raises narrower, but important, issues which may be summarised as follows:-"
        )
      ).toBeTrue();
      await loadingTask.destroy();
    });

    it("gets text content, with no spaces between letters of words (issue 18768)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18768_1.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text.includes("Robert Thorogood")).toEqual(true);

      await loadingTask.destroy();
    });

    it("gets text content, with no spaces between letters of words (issue 18768, second example)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18768_2.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text.includes("THamesjoen murhat")).toEqual(true);

      await loadingTask.destroy();
    });

    it("gets text content, without spurious spaces in letter-spaced text (issue 16752)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue16752_reduced.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text).toEqual("REASONS AND");

      await loadingTask.destroy();
    });

    it("gets text content, without spurious spaces after an initial narrow gap", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18768_initial_narrow_gap.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });

      expect(mergeText(items)).toEqual("ABCD");

      await loadingTask.destroy();
    });

    it("gets text content, without leaking letter spacing across text state changes", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18768_stateful_spacing.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });

      expect(mergeText(items)).toEqual(`FOTBOLL.
ABCD E`);

      await loadingTask.destroy();
    });

    it("gets text content, without leaking letter spacing across text matrix changes", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18768_text_matrix_spacing.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });

      expect(mergeText(items)).toEqual("ABCD E");

      await loadingTask.destroy();
    });

    it("gets text content, without spurious spaces in a Type3 font (issue 18768)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18768_type3.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text).toEqual("AB CD");

      const { items: fitted, styles } =
        await pdfPage.getTextContent(textLayerOptions);
      const { data, advanceScale, ascent } =
        styles[fitted[0].fontName].textLayerFont;
      // The rectangles extend from the baseline to the top of the font box.
      expect(ascent).toBe(1);
      expect(new FontTestData(data).getAdvance(0x41) * advanceScale).toBe(
        80000
      );

      await loadingTask.destroy();
    });

    it("gets text content, with a Type3 inferred space in glyph advance units", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("type3_space_gap.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      for (const [pageNumber, context, text, space] of [
        [1, "tall glyph bounding box", "A B", 300],
        [2, "page scale canceled by the text matrix", "A B", 500],
        [3, "scale change before the preceding glyph", "AB A", 600],
        [4, "scale change immediately before the gap", "A BA", 250],
        [5, "scale change immediately after the gap", "A B\nA B", 300],
        [6, "absolute positioning after a discarded move", "A B", 300],
        [7, "spacing moves at different scales", "A B\nA B", 250],
        [8, "next line", "A B", 250],
        [9, "next line and show text", "A B", 250],
        [10, "set spacing, move to next line and show text", "A B", 250],
      ]) {
        const pdfPage = await pdfDoc.getPage(pageNumber);
        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);
        const font = new FontTestData(
          styles[items[0].fontName].textLayerFont.data
        );
        expect(mergeText(items)).withContext(context).toEqual(text);
        expect(font.getAdvance(0x41)).withContext(context).toBeCloseTo(800, 0);
        expect(font.getAdvance(0x20))
          .withContext(context)
          .toBeCloseTo(space, 0);
      }

      await loadingTask.destroy();
    });

    it("gets text content, without dropping Type3 word spaces before wide glyphs", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18768_type3_wide_glyph.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });

      expect(mergeText(items)).toEqual("A B C");

      await loadingTask.destroy();
    });

    it("preserves Type3 word gaps encoded with character spacing (bug 1874852)", async function () {
      // Tc sets word gaps except on the last line, where it sets tracking.
      // On line four, 57 0 Td makes A overlap B to force a single-glyph run.
      const font =
        "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 20 20] " +
        "/FontMatrix [1 0 0 1 0 0] /CharProcs << /A 6 0 R /B 6 0 R >> " +
        "/Encoding << /Differences [65 /A /B] >> /FirstChar 65 /LastChar 66 " +
        "/Widths [20 20] >>";
      const content =
        "BT /F1 1 Tf 10 150 Td " +
        "19 Tc [(AB) 19000 (ABA)] TJ /F2 1 Tf (B) Tj /F1 1 Tf " +
        "0 -30 Td 0 Tc [(A) -1000 (B) -18000 (A)] TJ " +
        "78 0 Td 18 Tc (BA) Tj " +
        "-78 -30 Td 0 Tc [(A) -18000 (B)] TJ 18 Tc (A) Tj /F2 1 Tf (B) Tj " +
        "0 -30 Td /F1 1 Tf 0 Tc [(A) -18000 (B)] TJ " +
        "57 0 Td 18 Tc (A) Tj /F2 1 Tf (B) Tj " +
        "-57 -30 Td /F1 1 Tf (ABA) Tj ET";
      const loadingTask = getDocument({
        data: buildPdfWithFont(
          content,
          [font, streamObject("20 0 0 0 20 20 d1 0 0 20 20 re f"), font],
          { fonts: "/F2 7 0 R" }
        ),
      });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent();

      expect(mergeText(items)).toEqual(
        "A BA B A B\nAB AB A\nA BA B\nA BA B\nABA"
      );

      await loadingTask.destroy();
    });

    it("gets text content, with the spaces and line breaks around a Type3 font", async function () {
      const content =
        "BT /F1 20 Tf 10 100 Td (A ) Tj /F2 20 Tf <01> Tj " +
        "/F1 20 Tf ( B) Tj 0 -24 Td /F2 20 Tf <01> Tj ET";
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 200 200] " +
            "/Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R",
          [
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 700] " +
              "/FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /x 7 0 R >> " +
              "/Encoding << /Differences [1 /x] >> /FirstChar 1 /LastChar 1 " +
              "/Widths [600] >>",
            streamObject(content),
            streamObject("600 0 0 0 600 700 d1 0 0 600 700 re f"),
          ]
        ),
      });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent();

      expect(mergeText(items)).toEqual("A x B\nx");

      await loadingTask.destroy();
    });

    it("gets text content, preserving various word spaces", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18768_word_spaces.pdf")
      );
      const pdfDoc = await loadingTask.promise;

      for (const [pageNumber, context, expected] of [
        [1, "explicit spaces with horizontal scaling", "A B C"],
        [2, "explicit spaces with negative word spacing", "A B C"],
        [3, "an inferred space following an explicit space", "A B C"],
        [4, "an inferred space preceding an explicit space", "A B C"],
        [5, "a Type3 word space before a wide glyph", "A B C"],
        [6, "a Type3 word space after a wide glyph", "C B A"],
        [7, "Type3 tracking at a negative font size", "ABC"],
      ]) {
        const pdfPage = await pdfDoc.getPage(pageNumber);
        const { items } = await pdfPage.getTextContent({
          enableNormalization: false,
        });

        expect(mergeText(items)).withContext(context).toEqual(expected);

        const [annotation] = await pdfPage.getAnnotations();
        expect(annotation.overlaidText).withContext(context).toEqual(expected);
      }

      await loadingTask.destroy();
    });

    it("gets text content, without splitting a word in a narrow-space font (issue 18768)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18768_narrow_space_font.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });

      expect(mergeText(items)).toEqual("UTR 50");

      await loadingTask.destroy();
    });

    it("gets text content, without dropping word spaces in a Type3 font (issue 19954)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue19954_reduced.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });

      expect(mergeText(items)).toEqual("AB C DE");

      await loadingTask.destroy();
    });

    it("gets text content, without dropping word spaces in uniformly spaced text (issue 1936)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue1936_reduced.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });

      expect(mergeText(items)).toEqual("AAA BBB CCC");

      await loadingTask.destroy();
    });

    it("gets text content, without splitting a line into extra chunks at its word spaces (issue 18768)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("chrome-text-selection-markedContent.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent();
      const strings = items.map(item => item.str);

      expect(strings).toContain(
        "strengthen in the coming quarters as the railway projects under"
      );
      expect(strings).toContain(
        "development enter the construction phase (estimated at around"
      );

      await loadingTask.destroy();
    });

    it("gets text content, with merged spaces (issue 10900)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue10900.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(
        text.includes(`3 3 3 3
851.5 854.9 839.3 837.5
633.6 727.8 789.9 796.2
1,485.1 1,582.7 1,629.2 1,633.7
114.2 121.7 125.3 130.7
13.0x 13.0x 13.0x 12.5x`)
      ).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets text content, with spaces (issue 10640)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue10640.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      let { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      let text = mergeText(items);
      let expected = `Open Sans is a humanist sans serif typeface designed by Steve Matteson.
Open Sans was designed with an upright stress, open forms and a neu-
tral, yet friendly appearance. It was optimized for print, web, and mobile
interfaces, and has excellent legibility characteristics in its letterforms (see
ﬁgure 1 on the following page). This font is available from the Google Font
Directory [1] as TrueType ﬁles licensed under the Apache License version 2.0.
This package provides support for this font in LATEX. It includes Type 1
versions of the fonts, converted for this package using FontForge from its
sources, for full support with Dvips.`;
      expect(text.includes(expected)).toBeTrue();

      ({ items } = await pdfPage.getTextContent());
      text = mergeText(items);
      expected = `Open Sans is a humanist sans serif typeface designed by Steve Matteson.
Open Sans was designed with an upright stress, open forms and a neu-
tral, yet friendly appearance. It was optimized for print, web, and mobile
interfaces, and has excellent legibility characteristics in its letterforms (see
figure 1 on the following page). This font is available from the Google Font
Directory [1] as TrueType files licensed under the Apache License version 2.0.
This package provides support for this font in LATEX. It includes Type 1
versions of the fonts, converted for this package using FontForge from its
sources, for full support with Dvips.`;
      expect(text.includes(expected)).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets text content, with negative spaces (bug 931481)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("bug931481.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(
        text.includes(`Kathrin Nachbaur
Die promovierte Juristin ist 1979 in Graz geboren und aufgewachsen. Nach
erfolgreichem Studienabschluss mit Fokus auf Europarecht absolvierte sie ein
Praktikum bei Magna International in Kanada in der Human Resources Abteilung.
Anschliessend wurde sie geschult in Human Resources, Arbeitsrecht und
Kommunikation, währenddessen sie auch an ihrem Doktorat im Wirtschaftsrecht
arbeitete. Seither arbeitete sie bei Magna International als Projekt Manager in der
Innovationsabteilung. Seit 2009 ist sie Frank Stronachs Büroleiterin in Österreich und
Kanada. Zusätzlich ist sie seit 2012 Vice President, Business Development der
Stronach Group und Vizepräsidentin und Institutsleiterin des Stronach Institut für
sozialökonomische Gerechtigkeit.`)
      ).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets text content, with invisible text marks (issue 9186)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue9186.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(
        text.includes(`This Agreement (“Agreement”) is made as of this 25th day of January, 2017, by and
between EDWARD G. ATSINGER III, not individually but as sole Trustee of the ATSINGER
FAMILY TRUST /u/a dated October 31, 1980 as amended, and STUART W. EPPERSON, not
individually but solely as Trustee of the STUART W. EPPERSON REVOCABLE LIVING
TRUST /u/a dated January 14th 1993 as amended, collectively referred to herein as “Lessor”, and
Caron Broadcasting, Inc., an Ohio corporation (“Lessee”).`)
      ).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets text content, with beginbfrange operator handled correctly (bug 1627427)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("bug1627427_reduced.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text).toEqual(
        "침하게 흐린 품이 눈이 올 듯하더니 눈은 아니 오고 얼다가 만 비가 추"
      );

      await loadingTask.destroy();
    });

    it("gets text content, correctly handling documents with toUnicode cmaps that omit leading zeros on hex-encoded UTF-16", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18099_reduced.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);
      expect(text).toEqual("Hello world!");

      await loadingTask.destroy();
    });

    it("gets text content, and check that out-of-page text is not present (bug 1755201)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("bug1755201.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(6);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(/win aisle/.test(text)).toBeFalse();

      await loadingTask.destroy();
    });

    it("gets text content with or without enableMarkedContent, and compare (issue 15094)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("pdf.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(568);
      let { items } = await pdfPage.getTextContent({
        enableMarkedContent: false,
        enableNormalization: false,
      });
      const textWithoutMC = mergeText(items);
      ({ items } = await pdfPage.getTextContent({
        enableMarkedContent: true,
        enableNormalization: false,
      }));
      const textWithMC = mergeText(items);

      expect(textWithoutMC).toEqual(textWithMC);

      await loadingTask.destroy();
    });

    it("auto-closes marked content opened in a text object (bug 1898053)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("bug1898053_minimal.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent();

      expect(items.map(item => item.id ?? item.type ?? item.str)).toEqual([
        "Hello, world!",
        "p3R_mc1",
        "endMarkedContent",
        "p3R_mc2",
        "endMarkedContent",
        "p3R_mc3",
        "endMarkedContent",
        "p3R_mc4",
        "endMarkedContent",
        "p3R_mc5",
        "endMarkedContent",
        "p3R_mc6",
        "endMarkedContent",
      ]);

      await loadingTask.destroy();
    });

    it("preserves marked content spanning text objects (bug 1823296)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("bug1823296.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });

      const start = items.findIndex(item => item.id === "p3R_mc8");
      const end = items.findIndex(
        (item, index) => index > start && item.type === "endMarkedContent"
      );

      expect(mergeText(items.slice(start + 1, end)).trim()).toEqual(
        "PDF/UA is not a separate file-format but simply a way to use the " +
          "familiar PDF format invented by Adobe\n" +
          "Systems and now standardized as ISO 32000.[5]"
      );

      await loadingTask.destroy();
    });

    it("gets text content with multi-byte entries, using predefined CMaps (issue 16176)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue16176.pdf", {
          cMapUrl: CMAP_URL,
          useWorkerFetch: false,
        })
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text).toEqual("𠮷");

      await loadingTask.destroy();
    });

    it("gets text content from a Type0 composite font with no FontDescriptor, using a predefined CMap", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("90ms_rksj_h_sample.pdf", {
          cMapUrl: CMAP_URL,
          useWorkerFetch: false,
        })
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text).toEqual("Hello ASCII\n日本語テスト");

      await loadingTask.destroy();
    });

    it("gets text content with a rised text", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue16221.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent(
        unnormalizedTextLayerOptions
      );

      expect(items.map(i => i.str)).toEqual(["Hello ", "World"]);

      await loadingTask.destroy();
    });

    it("gets text content without spurious EOL after a superscript (text_rise_eol_bug.pdf)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("text_rise_eol_bug.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });

      // No item should carry a hasEOL flag between the superscript and the
      // text that follows it.
      expect(items.every(i => !i.hasEOL)).toBeTrue();

      // Full sentence must be reconstructable without a newline.
      const text = mergeText(items);
      expect(text).toEqual("E = mc2 is the mass-energy equivalence.");

      await loadingTask.destroy();
    });

    it("gets text content with a specific view box", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue16316.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text).toEqual("Experimentation,");

      await loadingTask.destroy();
    });

    it("check that a chunk is pushed when font is restored", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue14755.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      expect(items.map(({ str }) => str)).toEqual(["ABC", "DEF", "GHI"]);
      expect(items.map(({ transform }) => transform[4])).toEqual([
        100, 120, 140,
      ]);
      expect(items.every(({ hasEOL }) => !hasEOL)).toBeTrue();
      expect(items[0].fontName).toBe(items[2].fontName);
      expect(items[0].fontName).not.toBe(items[1].fontName);
      await loadingTask.destroy();
    });

    it("gets text content with word spacing (issue 20319)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue20319_1.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);

      expect(text).toEqual("A A");

      await loadingTask.destroy();
    });

    it("gets text content with word spacing and a fake space (issue 20319)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue20319_2.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);
      expect(text).toEqual("AA A");

      await loadingTask.destroy();
    });

    it("gets text content with some fake font changes (bug 2013793)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("bug2013793.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      const text = mergeText(items);
      expect(text)
        .toEqual(`This is a great deal of nothing. The purpose is to help in identifying a bug when the PDF
is read by Firefox. I want to know whether any of the two words in this paragraph run
together. If they do, I will file a bug report. The problem seems to occur somewhere
between the 240th and 260th character in the paragraph. I should have written that much
by now. So, here’s to squashing bugs.
This is a great deal of nothing. The purpose is to help in identifying a bug when the
PDF is read by Firefox. I want to know whether any of the two words in this
paragraph run together. If they do, I will file a bug report. The problem seems to
occur somewhere between the 240th and 260th character in the paragraph. I should
have written that much by now. So, here’s to squashing bugs.`);

      await loadingTask.destroy();
    });

    it("gets text content with zero initial font size (issue 22381)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue22381.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent({
        enableNormalization: false,
      });
      // The text drawn with a zero font size is invisible.
      const text = mergeText(items);
      expect(text).toEqual("Visible text");

      await loadingTask.destroy();
    });

    it("gets text content with RTL ligatures (issue 16880)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue16880.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      for (const enableNormalization of [true, false]) {
        const { items } = await pdfPage.getTextContent({
          enableNormalization,
        });
        expect(mergeText(items)).toEqual("سلام کلاس لاله");
      }

      await loadingTask.destroy();
    });

    it("gets text content with mirrored RTL text (issue 16754)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue16754.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { items } = await pdfPage.getTextContent();
      // The same Hebrew character sequence uses normal and mirrored text
      // matrices. The trailing LRM (U+200E) is outside the visible run.
      expect(items.map(({ str, dir }) => ({ str, dir }))).toEqual([
        { str: "רחאב", dir: "rtl" },
        { str: "באחר", dir: "rtl" },
      ]);
      const { transform, width } = items[1];
      expect(transform).toBeInstanceOf(Float32Array);
      [20, 0, 0, 20, 156.64, 100].forEach((value, i) => {
        expect(transform[i]).toBeCloseTo(value, 2);
      });
      expect(width).toBeCloseTo(43.36, 2);

      await loadingTask.destroy();
    });

    it("preserves text and inferred space positions across line moves", async function () {
      const x = 10.125;
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100] /Resources << /Font << /F1 4 0 R >> >> " +
            "/Contents 5 0 R",
          [
            "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
            streamObject(
              `BT /F1 10 Tf 1 0 0 1 ${x} 50 Tm (A) Tj 25 0 Td (B) Tj 25 0 Td (C) Tj ET`
            ),
          ]
        ),
        standardFontDataUrl: STANDARD_FONT_DATA_URL,
        wasmUrl: WASM_URL,
      });

      const pdfPage = await (await loadingTask.promise).getPage(1);
      const { items } = await pdfPage.getTextContent(textLayerOptions);
      // The inferred spaces extend the spans up to the next glyph.
      expect(
        items.map(({ str, transform, width }) => [str, transform, width])
      ).toEqual([
        ["A ", new Float32Array([10, 0, 0, 10, x, 50]), 25],
        ["B ", new Float32Array([10, 0, 0, 10, x + 25, 50]), 25],
        ["C", new Float32Array([10, 0, 0, 10, x + 25 + 25, 50]), 6],
      ]);

      await loadingTask.destroy();
    });

    function getMirroringTestDocument(encoding, bfchars) {
      const toUnicode =
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n" +
        "/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n" +
        "1 begincodespacerange\n<00> <FF>\nendcodespacerange\n" +
        `${bfchars.length} beginbfchar\n${bfchars.join("\n")}\nendbfchar\n` +
        "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend";
      return getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100] /Resources << /Font << /F1 4 0 R >> >> " +
            "/Contents 5 0 R",
          [
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica " +
              `${encoding} /ToUnicode 6 0 R >>`,
            streamObject("BT /F1 12 Tf 10 50 Td <2941425D> Tj ET"),
            streamObject(toUnicode),
          ]
        ),
        standardFontDataUrl: STANDARD_FONT_DATA_URL,
        wasmUrl: WASM_URL,
      });
    }

    it("preserves mirrored ToUnicode mappings and mirrors the other glyphs", async function () {
      // The ToUnicode map gives the mirror of ')', and ']' as is.
      const loadingTask = getMirroringTestDocument(
        "/Encoding << /BaseEncoding /WinAnsiEncoding " +
          "/Differences [65 /afii57665 /afii57664] >>",
        ["<29> <0028>", "<5D> <005D>"]
      );
      try {
        const pdfPage = await (await loadingTask.promise).getPage(1);
        const { items, styles } =
          await pdfPage.getTextContent(textLayerOptions);
        expect(items.map(({ str, dir }) => ({ str, dir }))).toEqual([
          { str: "[אב(", dir: "rtl" },
        ]);
        const [{ fontName, str, transform, width }] = items;
        const font = new FontTestData(styles[fontName].textLayerFont.data);
        const advance = Math.sumPrecise(
          Array.from(str, char => font.getAdvance(char.codePointAt(0)))
        );
        expect((advance * transform[3]) / 1000).toBeCloseTo(width, 1);
      } finally {
        await loadingTask.destroy();
      }
    });

    it("preserves mirrored ToUnicode mappings of a standard font without encoding", async function () {
      // The glyph shapes come from the StandardEncoding of Helvetica.
      const loadingTask = getMirroringTestDocument("", [
        "<29> <0028>",
        "<41> <05D1>",
        "<42> <05D0>",
        "<5D> <005D>",
      ]);
      try {
        const pdfPage = await (await loadingTask.promise).getPage(1);
        const { items } = await pdfPage.getTextContent();
        expect(items.map(({ str, dir }) => ({ str, dir }))).toEqual([
          { str: "[אב(", dir: "rtl" },
        ]);
      } finally {
        await loadingTask.destroy();
      }
    });

    it("gets empty structure tree", async function () {
      const tree = await page.getStructTree();

      expect(tree).toBeNull();
    });

    it("gets simple structure tree", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("structure_simple.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const tree = await pdfPage.getStructTree();

      expect(tree).toEqual({
        role: "Root",
        children: [
          {
            role: "Document",
            lang: "en-US",
            children: [
              {
                role: "H1",
                children: [
                  {
                    role: "NonStruct",
                    children: [{ type: "content", id: "p2R_mc0" }],
                  },
                ],
              },
              {
                role: "P",
                children: [
                  {
                    role: "NonStruct",
                    children: [{ type: "content", id: "p2R_mc1" }],
                  },
                ],
              },
              {
                role: "H2",
                children: [
                  {
                    role: "NonStruct",
                    children: [{ type: "content", id: "p2R_mc2" }],
                  },
                ],
              },
              {
                role: "P",
                children: [
                  {
                    role: "NonStruct",
                    children: [{ type: "content", id: "p2R_mc3" }],
                  },
                ],
              },
            ],
          },
        ],
      });

      await loadingTask.destroy();
    });

    it("gets table structure attributes (issue 18090)", async function () {
      const objects = [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
          "/StructTreeRoot 4 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /StructParents 0 " +
          "/MediaBox [0 0 100 100] >>\nendobj\n",
        "4 0 obj\n<< /Type /StructTreeRoot /K 5 0 R " +
          "/ParentTree 10 0 R /ClassMap 11 0 R >>\nendobj\n",
        "5 0 obj\n<< /Type /StructElem /S /Table /P 4 0 R /K 6 0 R " +
          "/A [<< /O /Table /Summary (Purpose and structure) >> 0] " +
          ">>\nendobj\n",
        "6 0 obj\n<< /Type /StructElem /S /TR /P 5 0 R " +
          "/K [7 0 R 8 0 R 9 0 R] >>\nendobj\n",
        "7 0 obj\n<< /Type /StructElem /S /TH /P 6 0 R /Pg 3 0 R " +
          "/ID (column) /C /spanning /K 0 " +
          "/A [<< /O /Table /Scope /Column >> 1] >>\nendobj\n",
        "8 0 obj\n<< /Type /StructElem /S /TH /P 6 0 R /Pg 3 0 R " +
          "/ID (row) /C /overridden /K 1 " +
          "/A << /O /Table /Scope /Row /Short (Row) " +
          "/RowSpan 1 /ColSpan 1 >> " +
          ">>\nendobj\n",
        "9 0 obj\n<< /Type /StructElem /S /TD /P 6 0 R /Pg 3 0 R /K 2 " +
          "/A [<< /O /Table /Headers 12 0 R >> 0] >>\nendobj\n",
        "10 0 obj\n<< /Nums [0 [7 0 R 8 0 R 9 0 R]] >>\nendobj\n",
        "11 0 obj\n<< " +
          "/spanning << /O /Table /RowSpan 2 /ColSpan 3 " +
          "/Short (Column) >> " +
          "/overridden << /O /Table /RowSpan 4 /ColSpan 5 /Scope /Both " +
          "/Short (Long row header) >> " +
          ">>\nendobj\n",
        "12 0 obj\n[(column) 13 0 R]\nendobj\n",
        "13 0 obj\n(row)\nendobj\n",
      ];
      const loadingTask = getDocument({ data: assemblePdf(objects) });
      const pdfDoc = await loadingTask.promise;
      const tree = await (await pdfDoc.getPage(1)).getStructTree();

      expect(tree).toEqual({
        role: "Root",
        children: [
          {
            role: "Table",
            summary: "Purpose and structure",
            children: [
              {
                role: "TR",
                children: [
                  {
                    role: "TH",
                    structId: "column",
                    rowSpan: 2,
                    colSpan: 3,
                    scope: "Column",
                    short: "Column",
                    children: [{ type: "content", id: "p3R_mc0" }],
                  },
                  {
                    role: "TH",
                    structId: "row",
                    scope: "Row",
                    short: "Row",
                    children: [{ type: "content", id: "p3R_mc1" }],
                  },
                  {
                    role: "TD",
                    headers: ["column", "row"],
                    children: [{ type: "content", id: "p3R_mc2" }],
                  },
                ],
              },
            ],
          },
        ],
      });

      await loadingTask.destroy();
    });

    it("gets corrupt structure tree with non-dictionary nodes (issue 18503)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue18503.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const tree = await pdfPage.getStructTree();

      expect(tree).toEqual({
        role: "Root",
        children: [
          {
            role: "Document",
            lang: "en-US",
            children: [
              {
                role: "Sect",
                children: [
                  {
                    role: "P",
                    children: [{ type: "content", id: "p406R_mc2" }],
                  },
                  {
                    role: "Figure",
                    children: [{ type: "content", id: "p406R_mc11" }],
                    alt: "d h c s logo",
                    bbox: [57.75, 676, 133.35, 752],
                  },
                  {
                    role: "Figure",
                    children: [{ type: "content", id: "p406R_mc1" }],
                    alt: "Great Seal of the State of California",
                    bbox: [481.5, 678, 544.5, 741],
                  },
                  {
                    role: "P",
                    children: [
                      { type: "content", id: "p406R_mc3" },
                      { type: "content", id: "p406R_mc5" },
                      { type: "content", id: "p406R_mc7" },
                    ],
                  },
                  {
                    role: "P",
                    children: [
                      { type: "content", id: "p406R_mc4" },
                      { type: "content", id: "p406R_mc6" },
                    ],
                  },
                  {
                    role: "P",
                    children: [{ type: "content", id: "p406R_mc12" }],
                  },
                  {
                    role: "P",
                    children: [{ type: "content", id: "p406R_mc13" }],
                  },
                  {
                    role: "P",
                    children: [
                      {
                        role: "Span",
                        children: [
                          { type: "content", id: "p406R_mc15" },
                          {
                            role: "Note",
                            children: [{ type: "content", id: "p406R_mc32" }],
                          },
                        ],
                      },
                      { type: "content", id: "p406R_mc14" },
                      { type: "content", id: "p406R_mc16" },
                    ],
                  },
                  {
                    role: "H1",
                    children: [{ type: "content", id: "p406R_mc17" }],
                  },
                ],
              },
              {
                role: "Sect",
                children: [
                  {
                    role: "H2",
                    children: [{ type: "content", id: "p406R_mc18" }],
                  },
                  {
                    role: "P",
                    children: [{ type: "content", id: "p406R_mc19" }],
                  },
                ],
              },
              {
                role: "Sect",
                children: [
                  {
                    role: "H2",
                    children: [{ type: "content", id: "p406R_mc20" }],
                  },
                  {
                    role: "P",
                    children: [
                      { type: "content", id: "p406R_mc21" },
                      {
                        role: "Span",
                        children: [
                          { type: "content", id: "p406R_mc23" },
                          {
                            role: "Note",
                            children: [
                              { type: "content", id: "p406R_mc33" },
                              {
                                role: "Link",
                                children: [
                                  {
                                    type: "annotation",
                                    id: "pdfjs_internal_id_432R",
                                  },
                                  { type: "content", id: "p406R_mc34" },
                                ],
                              },
                            ],
                          },
                        ],
                      },
                      { type: "content", id: "p406R_mc22" },
                      { type: "content", id: "p406R_mc24" },
                      { type: "content", id: "p406R_mc25" },
                      { type: "content", id: "p406R_mc26" },
                      {
                        role: "Span",
                        children: [
                          { type: "content", id: "p406R_mc28" },
                          {
                            role: "Note",
                            children: [
                              { type: "content", id: "p406R_mc35" },
                              {
                                role: "Link",
                                children: [
                                  {
                                    type: "annotation",
                                    id: "pdfjs_internal_id_433R",
                                  },
                                  { type: "content", id: "p406R_mc36" },
                                ],
                              },
                              { type: "content", id: "p406R_mc37" },
                            ],
                          },
                        ],
                      },
                      { type: "content", id: "p406R_mc29" },
                      { type: "content", id: "p406R_mc27" },
                      { type: "content", id: "p406R_mc30" },
                    ],
                  },
                  {
                    role: "P",
                    children: [{ type: "content", id: "p406R_mc31" }],
                  },
                  {
                    role: "P",
                    children: [
                      { type: "content", id: "p406R_mc8" },
                      { type: "content", id: "p406R_mc9" },
                      {
                        role: "Link",
                        children: [
                          { type: "annotation", id: "pdfjs_internal_id_434R" },
                          { type: "content", id: "p406R_mc10" },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      });

      await loadingTask.destroy();
    });

    it("gets operator list", async function () {
      const operatorList = await page.getOperatorList();

      expect(operatorList.fnArray.length).toBeGreaterThan(100);
      expect(operatorList.argsArray.length).toBeGreaterThan(100);
      expect(operatorList.lastChunk).toBeTrue();
      expect(operatorList.separateAnnots).toEqual({
        form: false,
        canvas: false,
      });
      expect(operatorList.bboxes).toBeUndefined();
    });

    it("gets operatorList with JPEG image (issue 4888)", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("cmykjpeg.pdf", {
          isOffscreenCanvasSupported: false,
        })
      );

      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const operatorList = await pdfPage.getOperatorList();

      const imgIndex = operatorList.fnArray.indexOf(OPS.paintImageXObject);
      const [objId] = operatorList.argsArray[imgIndex];
      const { data } = await new Promise((resolve, reject) => {
        pdfPage.objs.get(objId, resolve, reject);
      });

      expect(data).toBeInstanceOf(Uint8ClampedArray);
      expect(data.length).toEqual(90000);

      await loadingTask.destroy();
    });

    it("gets operatorList, from corrupt PDF file (issue 8702)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue8702.pdf"));

      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const opList = await pdfPage.getOperatorList();

      expect(opList.fnArray.length).toBeGreaterThan(100);
      expect(opList.argsArray.length).toBeGreaterThan(100);
      expect(opList.lastChunk).toBeTrue();
      expect(opList.separateAnnots).toBeNull();

      await loadingTask.destroy();
    });

    it("gets operator list, from a PDF with a Form -> Form -> Pattern -> Form cycle", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("operator_list_cycle.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const operatorList = await pdfPage.getOperatorList();
      expect(operatorList.lastChunk).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets operator list, containing Annotation-operatorLists", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("annotation-line.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const operatorList = await pdfPage.getOperatorList();

      expect(operatorList.fnArray.length).toBeGreaterThan(20);
      expect(operatorList.argsArray.length).toBeGreaterThan(20);
      expect(operatorList.lastChunk).toBeTrue();
      expect(operatorList.separateAnnots).toEqual({
        form: false,
        canvas: false,
      });

      // The `getOperatorList` method, similar to the `render` method,
      // is supposed to include any existing Annotation-operatorLists.
      expect(operatorList.fnArray.includes(OPS.beginAnnotation)).toBeTrue();
      expect(operatorList.fnArray.includes(OPS.endAnnotation)).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets operator list, with `annotationMode`-option", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("evaljs.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(2);

      pdfDoc.annotationStorage.setValue("30R", { value: "test" });
      pdfDoc.annotationStorage.setValue("31R", { value: true });

      const opListAnnotDisable = await pdfPage.getOperatorList({
        annotationMode: AnnotationMode.DISABLE,
      });
      expect(opListAnnotDisable.fnArray.length).toEqual(0);
      expect(opListAnnotDisable.argsArray.length).toEqual(0);
      expect(opListAnnotDisable.lastChunk).toBeTrue();
      expect(opListAnnotDisable.separateAnnots).toBeNull();

      const opListAnnotEnable = await pdfPage.getOperatorList({
        annotationMode: AnnotationMode.ENABLE,
      });
      expect(opListAnnotEnable.fnArray.length).toBeGreaterThan(130);
      expect(opListAnnotEnable.argsArray.length).toBeGreaterThan(130);
      expect(opListAnnotEnable.lastChunk).toBeTrue();
      expect(opListAnnotEnable.separateAnnots).toEqual({
        form: false,
        canvas: true,
      });

      let firstAnnotIndex = opListAnnotEnable.fnArray.indexOf(
        OPS.beginAnnotation
      );
      let isUsingOwnCanvas = opListAnnotEnable.argsArray[firstAnnotIndex][4];
      expect(isUsingOwnCanvas).toBeFalse();

      const opListAnnotEnableForms = await pdfPage.getOperatorList({
        annotationMode: AnnotationMode.ENABLE_FORMS,
      });
      expect(opListAnnotEnableForms.fnArray.length).toBeGreaterThan(30);
      expect(opListAnnotEnableForms.argsArray.length).toBeGreaterThan(30);
      expect(opListAnnotEnableForms.lastChunk).toBeTrue();
      expect(opListAnnotEnableForms.separateAnnots).toEqual({
        form: true,
        canvas: true,
      });

      firstAnnotIndex = opListAnnotEnableForms.fnArray.indexOf(
        OPS.beginAnnotation
      );
      isUsingOwnCanvas = opListAnnotEnableForms.argsArray[firstAnnotIndex][4];
      expect(isUsingOwnCanvas).toBeTrue();

      const opListAnnotEnableStorage = await pdfPage.getOperatorList({
        annotationMode: AnnotationMode.ENABLE_STORAGE,
      });
      expect(opListAnnotEnableStorage.fnArray.length).toBeGreaterThan(150);
      expect(opListAnnotEnableStorage.argsArray.length).toBeGreaterThan(150);
      expect(opListAnnotEnableStorage.lastChunk).toBeTrue();
      expect(opListAnnotEnableStorage.separateAnnots).toEqual({
        form: false,
        canvas: true,
      });

      firstAnnotIndex = opListAnnotEnableStorage.fnArray.indexOf(
        OPS.beginAnnotation
      );
      isUsingOwnCanvas = opListAnnotEnableStorage.argsArray[firstAnnotIndex][4];
      expect(isUsingOwnCanvas).toBeFalse();

      // Sanity check to ensure that the `annotationMode` is correctly applied.
      expect(opListAnnotDisable.fnArray.length).toBeLessThan(
        opListAnnotEnableForms.fnArray.length
      );
      expect(opListAnnotEnableForms.fnArray.length).toBeLessThan(
        opListAnnotEnable.fnArray.length
      );
      expect(opListAnnotEnable.fnArray.length).toBeLessThan(
        opListAnnotEnableStorage.fnArray.length
      );

      await loadingTask.destroy();
    });

    it("gets operatorList, with page resources containing corrupt /CCITTFaxDecode data", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("poppler-90-0-fuzzed.pdf")
      );
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDoc = await loadingTask.promise;
      expect(pdfDoc.numPages).toEqual(16);

      const pdfPage = await pdfDoc.getPage(6);
      expect(pdfPage).toBeInstanceOf(PDFPageProxy);

      const opList = await pdfPage.getOperatorList();
      expect(opList.fnArray.length).toBeGreaterThan(25);
      expect(opList.argsArray.length).toBeGreaterThan(25);
      expect(opList.lastChunk).toBeTrue();

      await loadingTask.destroy();
    });

    it("gets operatorList, from PDF with /BrotliDecode", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("Brotli-Prototype-FileA.pdf")
      );
      expect(loadingTask).toBeInstanceOf(PDFDocumentLoadingTask);

      const pdfDoc = await loadingTask.promise;
      expect(pdfDoc.numPages).toEqual(25);

      const pdfPage = await pdfDoc.getPage(1);
      expect(pdfPage).toBeInstanceOf(PDFPageProxy);

      const opList = await pdfPage.getOperatorList();
      expect(opList.fnArray.length).toBeGreaterThan(9800);
      expect(opList.argsArray.length).toBeGreaterThan(9800);
      expect(opList.lastChunk).toBeTrue();
      expect(opList.separateAnnots).toBeNull();

      await loadingTask.destroy();
    });

    it("gets page stats after parsing page, without `pdfBug` set", async function () {
      await page.getOperatorList();
      expect(page.stats).toBeNull();
    });

    it("gets page stats after parsing page, with `pdfBug` set", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams(basicApiFileName, { pdfBug: true })
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      await pdfPage.getOperatorList();

      const { stats } = pdfPage;
      expect(stats).toBeInstanceOf(StatTimer);
      expect(stats.times.length).toEqual(1);

      const [statEntry] = stats.times;

      expect(statEntry.name).toEqual("Page Request");
      const duration = statEntry.end - statEntry.start;
      expect(duration).toBeGreaterThanOrEqual(0);

      expect(stats.toString()).toEqual(`Page Request ${duration}ms\n`);

      await loadingTask.destroy();
    });

    it("gets page stats after rendering page, with `pdfBug` set", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams(basicApiFileName, { pdfBug: true })
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      expect(viewport).toBeInstanceOf(PageViewport);

      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      expect(renderTask).toBeInstanceOf(RenderTask);

      await renderTask.promise;
      expect(renderTask.separateAnnots).toBeFalse();
      const { bboxes, fnArray } = renderTask.getOperatorList();
      expect(bboxes).toBeInstanceOf(OperatorBBoxes);
      expect(bboxes.length).toEqual(fnArray.length);

      const { stats } = pdfPage;
      expect(stats).toBeInstanceOf(StatTimer);
      expect(stats.times.length).toEqual(3);

      const [statEntryOne, statEntryTwo, statEntryThree] = stats.times;

      expect(statEntryOne.name).toEqual("Page Request");
      const durationOne = statEntryOne.end - statEntryOne.start;
      expect(durationOne).toBeGreaterThanOrEqual(0);

      expect(statEntryTwo.name).toEqual("Rendering");
      const durationTwo = statEntryTwo.end - statEntryTwo.start;
      expect(durationTwo).toBeGreaterThan(0);

      expect(statEntryThree.name).toEqual("Overall");
      const durationThree = statEntryThree.end - statEntryThree.start;
      expect(durationThree).toBeGreaterThan(0);

      const expectedString = [
        `Page Request ${durationOne}ms\n`,
        `Rendering    ${durationTwo}ms\n`,
        `Overall      ${durationThree}ms\n`,
      ].join("");
      expect(stats.toString()).toEqual(expectedString);

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("only computes the operation bounds when requested", async function () {
      const loadingTask = getDocument(buildGetDocumentParams(basicApiFileName));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });

      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      await renderTask.promise;
      expect(renderTask.getOperatorList().bboxes).toBeNull();
      expect(pdfPage._getOperatorBBoxes()).toBeNull();

      const recordingTask = pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
        recordOperations: true,
      });
      await recordingTask.promise;
      const { bboxes } = recordingTask.getOperatorList();
      expect(bboxes).toBeInstanceOf(OperatorBBoxes);
      expect(pdfPage._getOperatorBBoxes()).toBe(bboxes);

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("gives the debugger bounds relative to the page", async function () {
      const { StepperManager } = globalThis;
      const boxes = [];
      globalThis.StepperManager = {
        enabled: true,
        create: () => ({
          init() {},
          getNextBreakPoint: () => null,
          updateOperatorList() {},
          shouldSkip: () => false,
          setOperatorBBoxes(bboxes) {
            const i = Array.from({ length: bboxes.length }, (_, n) => n).find(
              n => !bboxes.isEmpty(n)
            );
            boxes.push([bboxes.minX(i), bboxes.minY(i), bboxes.maxY(i)]);
          },
        }),
      };
      const loadingTask = getDocument(
        buildGetDocumentParams(basicApiFileName, { pdfBug: true })
      );
      try {
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const viewport = pdfPage.getViewport({ scale: 1 });
        const { width, height } = viewport;
        const { canvasFactory } = pdfDoc;

        // The whole page, then only its top half as in a detail canvas.
        for (const [canvasHeight, transform] of [
          [height, null],
          [height / 2, [2, 0, 0, 2, -50, -20]],
        ]) {
          const canvasAndCtx = canvasFactory.create(width, canvasHeight);
          await pdfPage.render({
            canvas: canvasAndCtx.canvas,
            viewport,
            transform,
          }).promise;
          canvasFactory.destroy(canvasAndCtx);
        }
        expect(boxes.length).toEqual(2);
        for (let i = 0; i < 3; i++) {
          expect(boxes[1][i]).toBeCloseTo(boxes[0][i], 1);
        }
      } finally {
        globalThis.StepperManager = StepperManager;
        await loadingTask.destroy();
      }
    });

    it("keeps the operation bounds after cleaning up the page", async function () {
      const loadingTask = getDocument(buildGetDocumentParams(basicApiFileName));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });

      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      expect(pdfPage._getOperatorBBoxes()).toBeNull();

      const renderTask = pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
        recordOperations: true,
      });
      await renderTask.promise;
      const { bboxes } = renderTask.getOperatorList();
      expect(pdfPage._getOperatorBBoxes()).toBe(bboxes);

      expect(pdfPage.cleanup()).toBeTrue();
      expect(pdfPage._getOperatorBBoxes()).toBe(bboxes);
      expect(pdfPage._getOperatorBBoxes({ intent: "print" })).toBeNull();

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("records canvas-normalized bounds on request for a print render", async function () {
      const loadingTask = getDocument({
        data: buildSinglePagePdf("/MediaBox [0 0 100 100] /Contents 4 0 R", [
          streamObject("10 70 20 20 re f\n40 40 10 10 re f"),
        ]),
      });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(100, 100);
      const { canvas } = canvasAndCtx;

      await pdfPage.render({ canvas, viewport, intent: "print" }).promise;
      expect(pdfPage.recordedBBoxes).toBeNull();

      const renderTask = pdfPage.render({
        canvas,
        viewport,
        intent: "print",
        transform: [1, 0, 0, 1, 15, 20],
        recordOperations: true,
      });
      await renderTask.promise;

      const bounds = pdfPage.recordedBBoxes;
      expect(bounds.length).toEqual(2);
      expect(bounds.buffer.byteLength).toEqual(8);
      expect(bounds.isEmpty(0)).toBeFalse();
      // The translated rectangle [25, 30, 45, 50] is rounded outwards.
      expect([
        bounds.minX(0),
        bounds.minY(0),
        bounds.maxX(0),
        bounds.maxY(0),
      ]).toEqual([64 / 256, 76 / 256, 117 / 256, 129 / 256]);
      expect(bounds.minX(1)).toEqual(140 / 256);
      expect(pdfPage.cleanup()).toBeTrue();
      expect(pdfPage.recordedBBoxes).toBe(bounds);

      // The next render can record them again.
      pdfPage.recordedBBoxes = null;
      expect(pdfPage.recordedBBoxes).toBeNull();
      await pdfPage.render({ canvas, viewport, recordOperations: true })
        .promise;
      expect(pdfPage.recordedBBoxes.minX(0)).toEqual(25 / 256);

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("cancels rendering of page", async function () {
      const viewport = page.getViewport({ scale: 1 });
      expect(viewport).toBeInstanceOf(PageViewport);

      const { canvasFactory } = pdfDocument;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = page.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      expect(renderTask).toBeInstanceOf(RenderTask);

      renderTask.cancel();

      try {
        await renderTask.promise;

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (reason) {
        expect(reason).toBeInstanceOf(RenderingCancelledException);
        expect(reason.message).toEqual("Rendering cancelled, page 1");
        expect(reason.extraDelay).toEqual(0);
      }

      canvasFactory.destroy(canvasAndCtx);
    });

    it("re-render page, using the same canvas, after cancelling rendering", async function () {
      const viewport = page.getViewport({ scale: 1 });
      expect(viewport).toBeInstanceOf(PageViewport);

      const { canvasFactory } = pdfDocument;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = page.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      expect(renderTask).toBeInstanceOf(RenderTask);

      renderTask.cancel();

      try {
        await renderTask.promise;

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (reason) {
        expect(reason).toBeInstanceOf(RenderingCancelledException);
      }

      const reRenderTask = page.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      expect(reRenderTask).toBeInstanceOf(RenderTask);

      await reRenderTask.promise;
      expect(reRenderTask.separateAnnots).toBeFalse();

      canvasFactory.destroy(canvasAndCtx);
    });

    it("multiple render() on the same canvas", async function () {
      const optionalContentConfigPromise =
        pdfDocument.getOptionalContentConfig();

      const viewport = page.getViewport({ scale: 1 });
      expect(viewport).toBeInstanceOf(PageViewport);

      const { canvasFactory } = pdfDocument;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask1 = page.render({
        canvas: canvasAndCtx.canvas,
        viewport,
        optionalContentConfigPromise,
      });
      expect(renderTask1).toBeInstanceOf(RenderTask);

      const renderTask2 = page.render({
        canvas: canvasAndCtx.canvas,
        viewport,
        optionalContentConfigPromise,
      });
      expect(renderTask2).toBeInstanceOf(RenderTask);

      await Promise.all([
        renderTask1.promise,
        renderTask2.promise.then(
          () => {
            // Shouldn't get here.
            expect(false).toBeTrue();
          },
          reason => {
            // It fails because we are already using this canvas.
            expect(/multiple render\(\)/.test(reason.message)).toBeTrue();
          }
        ),
      ]);

      canvasFactory.destroy(canvasAndCtx);
    });

    it("rejects without a viewport, and can still be cleaned up", async function () {
      const loadingTask = getDocument(basicApiGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(10, 10);

      const renderTask = pdfPage.render({ canvas: canvasAndCtx.canvas });
      await expectAsync(renderTask.promise).toBeRejected();
      expect(() => pdfPage.cleanup()).not.toThrow();

      canvasFactory.destroy(canvasAndCtx);
      await expectAsync(loadingTask.destroy()).toBeResolved();
    });

    it("can use the canvas again after a failed initialization", async function () {
      const viewport = page.getViewport({ scale: 1 });
      const { canvasFactory } = pdfDocument;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const { canvas } = canvasAndCtx;

      const failedTask = page.render({ canvas, viewport, transform: 5 });
      await expectAsync(failedTask.promise).toBeRejected();
      await expectAsync(
        page.render({ canvas, viewport }).promise
      ).toBeResolved();

      canvasFactory.destroy(canvasAndCtx);
    });

    it("draws without waiting for a frame when there's time left", async function () {
      if (isNodeJS) {
        pending("requestAnimationFrame is not supported in Node.js.");
      }
      if (document.visibilityState !== "visible") {
        pending("Rendering is paused in the background.");
      }
      const loadingTask = getDocument(basicApiGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const requestSpy = spyOn(window, "requestAnimationFrame").and.returnValue(
        1
      );
      // The time is never exceeded.
      spyOn(Date, "now").and.returnValue(Date.now());

      await pdfPage.render({ canvas: canvasAndCtx.canvas, viewport }).promise;
      expect(requestSpy).not.toHaveBeenCalled();

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("releases the canvas when cancelled inside a group", async function () {
      if (isNodeJS) {
        pending("Uses the canvas of the browser.");
      }
      const content = "1 0 0 rg 20 20 40 40 re f\n".repeat(100);
      const form =
        "<</Type/XObject/Subtype/Form/BBox[0 0 100 100]" +
        `/Group<</S/Transparency/I true>>/Length ${content.length}>>`;
      const data = stringToBytes(`%PDF-1.7
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]/Contents 4 0 R
/Resources<</ExtGState<</G <</ca 0.5>>>>/XObject<</F 5 0 R>>>>>>endobj
4 0 obj<</Length 37>>stream
1 0 0 1 10 10 cm /G gs /F Do         
endstream endobj
5 0 obj${form}stream
${content}
endstream endobj
trailer<</Root 1 0 R>>`);
      const loadingTask = getDocument({ data, disableWorkerRendering: true });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 100;

      await pdfPage.render({ canvas, viewport }).promise;
      const expected = canvas.toDataURL();

      // The time is always exceeded.
      let time = Date.now();
      const nowSpy = spyOn(Date, "now").and.callFake(() => (time += 1000));
      const renderTask = pdfPage.render({ canvas, viewport });
      let numContinue = 0;
      renderTask.onContinue = cont => {
        if (++numContinue === 4) {
          renderTask.cancel();
        } else {
          cont();
        }
      };
      await expectAsync(renderTask.promise).toBeRejected();
      nowSpy.and.callThrough();
      expect(numContinue).toEqual(4);
      const ctx = canvas.getContext("2d");
      expect(Object.hasOwn(ctx, "setTransform")).toBeFalse();

      canvas.width = canvas.height = 100;
      await pdfPage.render({ canvas, viewport }).promise;
      expect(canvas.toDataURL() === expected).toBeTrue();

      await loadingTask.destroy();
    });

    it("ignores the cancelling of a finished task", async function () {
      const viewport = page.getViewport({ scale: 1 });
      const { canvasFactory } = pdfDocument;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const { canvas } = canvasAndCtx;

      const finishedTask = page.render({ canvas, viewport });
      finishedTask.onError = jasmine.createSpy("onError");
      await finishedTask.promise;

      const pausedTask = page.render({ canvas, viewport });
      const { promise, resolve } = Promise.withResolvers();
      pausedTask.onContinue = resolve;
      const resume = await promise;

      finishedTask.cancel();
      expect(finishedTask.onError).not.toHaveBeenCalled();

      // The canvas is still in use, also after the refused task is cancelled.
      for (let i = 0; i < 2; i++) {
        const refusedTask = page.render({ canvas, viewport });
        await expectAsync(refusedTask.promise).toBeRejectedWithError(
          /multiple render\(\)/
        );
        refusedTask.cancel();
      }

      pausedTask.onContinue = null;
      resume();
      await expectAsync(pausedTask.promise).toBeResolved();

      canvasFactory.destroy(canvasAndCtx);
    });

    it("rejects the operator list when the worker fails", async function () {
      const loadingTask = getDocument(basicApiGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      spyOn(pdfDoc._transport.messageHandler, "sendWithStream").and.returnValue(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("Simulated error"));
          },
        })
      );
      await expectAsync(pdfPage.getOperatorList()).toBeRejectedWithError(
        "Simulated error"
      );
      await loadingTask.destroy();
    });

    it("rejects when a Type3 glyph throws while recording", async function () {
      if (isNodeJS) {
        pending("CanvasRenderingContext2D is not supported in Node.js.");
      }
      // The glyph is a radial shading.
      spyOn(
        CanvasRenderingContext2D.prototype,
        "createRadialGradient"
      ).and.throwError(new DOMException("Simulated error", "IndexSizeError"));

      const loadingTask = getDocument(
        buildGetDocumentParams("type3_glyph_error.pdf", {
          disableWorkerRendering: true,
        })
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });

      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      for (const recordOptions of [
        { recordImages: true },
        { recordOperations: true },
      ]) {
        for (let i = 0; i < 2; i++) {
          const renderTask = pdfPage.render({
            canvas: canvasAndCtx.canvas,
            viewport,
            ...recordOptions,
          });
          await expectAsync(renderTask.promise).toBeRejectedWith(
            jasmine.objectContaining({ name: "IndexSizeError" })
          );
          expect(() => renderTask.cancel()).not.toThrow();
        }
      }

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("clips the recorded image areas with a form bounding box", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("bbox_image_form_bbox_clip.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });

      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      await pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
        recordImages: true,
      }).promise;

      // Only [50, 100]² of the image, which covers [50, 150]², is visible.
      expect(
        Array.from(pdfPage.imageCoordinates, x => Math.round(x * 200))
      ).toEqual([50, 100, 50, 150, 100, 100]);

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("keeps the orientation of the recorded images", async function () {
      const image = "/W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 80> EI Q";
      for (const [content, expected] of [
        // A clip with the same box as the image.
        [
          `q 10.1 20.3 30.7 40.9 re W n 30.7 0 0 40.9 10.1 20.3 cm BI ${image}`,
          [61.2, 10.1, 20.3, 10.1, 61.2, 40.8],
        ],
        // An image larger than the page.
        [
          `q 101 0 0 101 -0.5 -0.5 cm BI ${image}`,
          [100.5, -0.5, -0.5, -0.5, 100.5, 100.5],
        ],
      ]) {
        const loadingTask = getDocument({
          data: buildSinglePagePdf(
            "/MediaBox [0 0 100 100] /Rotate 90 /Contents 4 0 R",
            [streamObject(content)]
          ),
        });
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const { canvasFactory } = pdfDoc;
        const canvasAndCtx = canvasFactory.create(100, 100);
        await pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport: pdfPage.getViewport({ scale: 1 }),
          recordImages: true,
        }).promise;
        expect(
          Array.from(pdfPage.imageCoordinates, x => Math.round(x * 1000) / 10)
        ).toEqual(expected);

        canvasFactory.destroy(canvasAndCtx);
        await loadingTask.destroy();
      }
    });

    it("records the images of a group at their place on the page", async function () {
      const group = "/Type /XObject /Subtype /Form /Group << /S /Transparency";
      const image = "cm BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 80> EI";
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100] /Contents 4 0 R /Resources << " +
            "/XObject << /F 5 0 R >> /ExtGState << /G << /ca 0.5 >> " +
            "/SM << /SMask << /S /Luminosity /G 6 0 R >> >> >> >>",
          [
            streamObject("/SM gs /G gs /F Do"),
            streamObject(
              `20 0 0 20 35 45 ${image}`,
              `${group} >> /BBox [30 40 60 70]`
            ),
            streamObject(
              `90 0 0 90 5 5 ${image}`,
              `${group} /CS /DeviceGray >> /BBox [5 5 95 95]`
            ),
          ]
        ),
      });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(100, 100);
      await pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport: pdfPage.getViewport({ scale: 1 }),
        recordImages: true,
      }).promise;
      expect(
        Array.from(pdfPage.imageCoordinates, x => Math.round(x * 100))
      ).toEqual([35, 35, 35, 55, 55, 35]);

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("renders a page renumbered while its operator list was pending", async function () {
      const loadingTask = getDocument(buildGetDocumentParams(basicApiFileName));
      const pdfDoc = await loadingTask.promise;
      const [firstPage, secondPage] = await Promise.all([
        pdfDoc.getPage(1),
        pdfDoc.getPage(2),
      ]);

      const viewport = firstPage.getViewport({ scale: 1 });
      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = firstPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      expect(renderTask).toBeInstanceOf(RenderTask);

      // Move page 2 before page 1 during rendering (issue 21954).
      pdfDoc.pagesMapper.movePages(new Set([2]), [2], 0);
      firstPage.pageNumber = 2;
      secondPage.pageNumber = 1;

      await renderTask.promise;
      expect(firstPage.pageNumber).toEqual(2);

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("creates the annotation canvases when rendering into an OffscreenCanvas", async function () {
      if (isNodeJS) {
        pending("OffscreenCanvas is not supported in Node.js.");
      }
      const loadingTask = getDocument(buildGetDocumentParams("bug1844576.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const viewport = pdfPage.getViewport({ scale: 1 });
      const canvas = new OffscreenCanvas(viewport.width, viewport.height);
      const annotationCanvasMap = new Map();

      const renderTask = pdfPage.render({
        canvas,
        viewport,
        annotationMode: AnnotationMode.ENABLE_FORMS,
        annotationCanvasMap,
      });
      expect(renderTask.isWorkerRendering).toBeTrue();
      await renderTask.promise;

      expect([...annotationCanvasMap.keys()].sort()).toEqual(["12R", "9R"]);
      for (const annotationCanvas of annotationCanvasMap.values()) {
        expect(annotationCanvas).toBeInstanceOf(HTMLCanvasElement);
      }

      await loadingTask.destroy();
    });

    it("renders a tiling pattern in the worker after a main-thread render", async function () {
      if (isNodeJS) {
        pending("Worker rendering is not supported in Node.js.");
      }
      const loadingTask = getDocument(
        buildGetDocumentParams("tiling-pattern-large-steps.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 0.25 });
      const { canvasFactory } = pdfDoc;

      for (const useCanvasContext of [true, false]) {
        const canvasAndCtx = canvasFactory.create(
          viewport.width,
          viewport.height
        );
        const renderTask = pdfPage.render(
          useCanvasContext
            ? { canvasContext: canvasAndCtx.context, viewport }
            : { canvas: canvasAndCtx.canvas, viewport }
        );
        expect(renderTask.isWorkerRendering).toEqual(!useCanvasContext);
        await renderTask.promise;

        const { data } = canvasAndCtx.context.getImageData(
          viewport.width / 2,
          viewport.height / 2,
          1,
          1
        );
        expect(Array.from(data)).toEqual([255, 0, 0, 255]);
        canvasFactory.destroy(canvasAndCtx);
      }

      await loadingTask.destroy();
    });

    it("does not apply a clipped even-odd fill rule to the next path", async function () {
      const data = buildSinglePagePdf(
        "/MediaBox [0 0 100 100] /Contents 4 0 R",
        [streamObject("0 0 10 10 re f*\n40 20 40 60 re 50 30 20 40 re f\n")]
      );
      const loadingTask = getDocument({ data, disableWorkerRendering: true });
      try {
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const viewport = pdfPage.getViewport({ scale: 1 });
        const { canvasFactory } = pdfDoc;
        const canvasAndCtx = canvasFactory.create(80, 100);
        try {
          await pdfPage.render({
            canvas: canvasAndCtx.canvas,
            viewport,
            // Exclude the first path, but keep the second path in view.
            transform: [1, 0, 0, 1, -20, 0],
          }).promise;

          const { context } = canvasAndCtx;
          // The same-winding rectangles must have a solid center.
          expect(Array.from(context.getImageData(40, 50, 1, 1).data)).toEqual([
            0, 0, 0, 255,
          ]);
        } finally {
          canvasFactory.destroy(canvasAndCtx);
        }
      } finally {
        await loadingTask.destroy();
      }
    });

    it("renders into a zero-width canvas", async function () {
      if (isNodeJS) {
        pending("Worker rendering is not supported in Node.js.");
      }
      const loadingTask = getDocument(buildGetDocumentParams("bug1844576.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const viewport = pdfPage.getViewport({ scale: 1 });
      const canvas = document.createElement("canvas");
      canvas.width = 0;
      canvas.height = viewport.height;
      const annotationCanvasMap = new Map();

      const renderTask = pdfPage.render({
        canvas,
        viewport,
        annotationMode: AnnotationMode.ENABLE_FORMS,
        annotationCanvasMap,
      });
      expect(renderTask.isWorkerRendering).toBeTrue();
      await renderTask.promise;

      expect([...annotationCanvasMap.keys()].sort()).toEqual(["12R", "9R"]);

      await loadingTask.destroy();
    });

    it("renders the annotation canvases with a rotated transform", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("bug1844576.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const { width, height } = viewport;
      const sizes = [];
      for (const transform of [null, [0, 1, -1, 0, height, 0]]) {
        const canvasAndCtx = pdfDoc.canvasFactory.create(
          transform ? height : width,
          transform ? width : height
        );
        const annotationCanvasMap = new Map();
        await pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport,
          transform,
          annotationMode: AnnotationMode.ENABLE_FORMS,
          annotationCanvasMap,
        }).promise;
        sizes.push(
          Array.from(annotationCanvasMap, ([id, canvas]) => [
            id,
            canvas.width,
            canvas.height,
          ])
        );
        pdfDoc.canvasFactory.destroy(canvasAndCtx);
      }
      expect(sizes[0].length).toEqual(2);
      expect(sizes[1]).toEqual(sizes[0]);

      await loadingTask.destroy();
    });

    it("falls back to the main thread when the renderer worker fails", async function () {
      if (isNodeJS) {
        pending("Worker rendering is not supported in Node.js.");
      }
      const loadingTask = getDocument(buildGetDocumentParams(basicApiFileName));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const { canvasFactory } = pdfDoc;
      const { rendererWorker } = pdfDoc._transport;
      const canvases = [1, 2].map(() =>
        canvasFactory.create(viewport.width, viewport.height)
      );
      const render = ({ canvas }) => pdfPage.render({ canvas, viewport });

      const inFlightTask = render(canvases[0]);
      expect(inFlightTask.isWorkerRendering).toBeTrue();

      // Unknown actions throw before sending a reply.
      await expectAsync(
        rendererWorker.sendWithPromise("UnknownAction", null)
      ).toBeRejectedWithError("Renderer worker was destroyed.");
      expect(rendererWorker.messageHandler).toBeNull();

      // Rendering may fail if worker graphics were already initialized.
      await inFlightTask.promise.catch(() => {});

      const renderTask = render(canvases[1]);
      expect(renderTask.isWorkerRendering).toBeFalse();
      await renderTask.promise;

      for (const canvasAndCtx of canvases) {
        canvasFactory.destroy(canvasAndCtx);
      }
      await loadingTask.destroy();
    });

    it("loads the document when the renderer worker fails during loading", async function () {
      if (isNodeJS) {
        pending("Worker rendering is not supported in Node.js.");
      }
      const loadingTask = getDocument(buildGetDocumentParams(basicApiFileName));
      const rendererWorker = loadingTask._rendererWorker;
      await rendererWorker.promise;
      // Fail after the handshake, before transport creation.
      rendererWorker._webWorker.dispatchEvent(
        new ErrorEvent("error", { message: "Test failure." })
      );
      expect(rendererWorker.messageHandler).toBeNull();

      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const canvasAndCtx = pdfDoc.canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      expect(renderTask.isWorkerRendering).toBeFalse();
      await renderTask.promise;

      pdfDoc.canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("cleans up document resources after rendering of page", async function () {
      const loadingTask = getDocument(buildGetDocumentParams(basicApiFileName));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const viewport = pdfPage.getViewport({ scale: 1 });
      expect(viewport).toBeInstanceOf(PageViewport);

      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      expect(renderTask).toBeInstanceOf(RenderTask);

      await renderTask.promise;
      expect(renderTask.separateAnnots).toBeFalse();

      await pdfDoc.cleanup();
      expect(true).toBeTrue();

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("hides what's drawn outside of a small soft mask (issue 22470)", async function () {
      for (const entries of [
        "/S /Luminosity",
        "/S /Luminosity /BC [0]",
        "/S /Alpha",
      ]) {
        const loadingTask = getDocument({
          data: buildSinglePagePdf(
            "/MediaBox [0 0 400 400] /Contents 4 0 R /Resources << " +
              `/ExtGState << /GS0 << /SMask << ${entries} /G 5 0 R >> >> >> >>`,
            [
              streamObject(
                "/GS0 gs 1 0 0 rg 200 200 100 100 re f 100 0 50 50 re f " +
                  "50 50 100 20 re f"
              ),
              streamObject(
                "1 g 0 0 100 100 re f",
                "/Type /XObject /Subtype /Form /BBox [0 0 100 100] " +
                  "/Group << /S /Transparency /CS /DeviceGray >>"
              ),
            ]
          ),
          disableWorkerRendering: true,
        });
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const viewport = pdfPage.getViewport({ scale: 1 });
        const canvasAndCtx = pdfDoc.canvasFactory.create(400, 400);
        await pdfPage.render({ canvas: canvasAndCtx.canvas, viewport }).promise;

        const getPixel = (x, y) =>
          Array.from(canvasAndCtx.context.getImageData(x, y, 1, 1).data);
        const RED = [255, 0, 0, 255],
          WHITE = [255, 255, 255, 255];
        expect(getPixel(250, 150))
          .withContext(`${entries}, away`)
          .toEqual(WHITE);
        expect(getPixel(110, 380))
          .withContext(`${entries}, next`)
          .toEqual(WHITE);
        expect(getPixel(120, 340))
          .withContext(`${entries}, partly`)
          .toEqual(WHITE);
        expect(getPixel(75, 340))
          .withContext(`${entries}, inside`)
          .toEqual(RED);

        pdfDoc.canvasFactory.destroy(canvasAndCtx);
        await loadingTask.destroy();
      }
    });

    it("ignores the field appearances with unknown glyphs (issue 17958)", async function () {
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100] /Annots [4 0 R 5 0 R]",
          [
            "<< /Type /Annot /Subtype /Widget /FT /Tx /T (known) /V (1234) " +
              "/Rect [0 0 50 20] /DA (/Helv 12 Tf) /AP << /N 6 0 R >> >>",
            "<< /Type /Annot /Subtype /Widget /FT /Tx /T (unknown) /V (1234) " +
              "/Rect [0 50 50 70] /DA (/Helv 12 Tf) /AP << /N 7 0 R >> >>",
            streamObject(
              "/Tx BMC BT /Helv 12 Tf (1,234) Tj ET EMC",
              "/Type /XObject /Subtype /Form /BBox [0 0 50 20] /Resources " +
                "<< /Font << /Helv 8 0 R /F0 9 0 R >> >>"
            ),
            streamObject(
              "/Tx BMC BT /F0 12 Tf <01FE01FF0200> Tj ET EMC",
              "/Type /XObject /Subtype /Form /BBox [0 0 50 20] /Resources " +
                "<< /Font << /Helv 8 0 R /F0 9 0 R >> >>"
            ),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            "<< /Type /Font /Subtype /Type0 /BaseFont /ArialMT " +
              "/Encoding /Identity-H /DescendantFonts [10 0 R] >>",
            "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ArialMT " +
              "/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) " +
              "/Supplement 0 >> /FontDescriptor 11 0 R >>",
            "<< /Type /FontDescriptor /FontName /ArialMT /Flags 32 " +
              "/FontBBox [0 -211 1000 905] /ItalicAngle 0 /Ascent 905 " +
              "/Descent -211 /CapHeight 716 /StemV 80 >>",
          ]
        ),
      });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const [known, unknown] = await pdfPage.getAnnotations();

      expect(known.textContent).toEqual(["1,234"]);
      expect(unknown.textContent).toBeUndefined();
      expect(unknown.hasAppearance).toBeTrue();

      await loadingTask.destroy();
    });

    it("clips with the text of fonts that aren't embedded (issue 16302)", async function () {
      const loadingTask = getDocument({
        data: buildPdfWithFont(
          "q BT /F1 100 Tf 7 Tr 20 110 Td (I) Tj ET 1 0 0 rg 0 0 200 200 re f " +
            "Q 7 Tr BT /F2 100 Tf 20 20 Td (I) Tj ET 0 0 1 rg 0 0 200 200 re f",
          [
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold " +
              "/Encoding /WinAnsiEncoding >>",
            "<< /Type /Font /Subtype /TrueType /BaseFont /UnknownSans-Bold " +
              "/FirstChar 73 /LastChar 73 /Widths [278] /FontDescriptor 7 0 R " +
              "/Encoding /WinAnsiEncoding >>",
            "<< /Type /FontDescriptor /FontName /UnknownSans-Bold /Flags 32 " +
              "/FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 " +
              "/Descent -200 /CapHeight 700 /StemV 140 >>",
          ],
          { fonts: "/F2 6 0 R" }
        ),
        useSystemFonts: true,
        standardFontDataUrl: STANDARD_FONT_DATA_URL,
        wasmUrl: WASM_URL,
        disableWorkerRendering: true,
      });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const canvasAndCtx = pdfDoc.canvasFactory.create(200, 200);
      await pdfPage.render({ canvas: canvasAndCtx.canvas, viewport }).promise;

      const getPixel = (x, y) =>
        Array.from(canvasAndCtx.context.getImageData(x, y, 1, 1).data);
      expect(getPixel(34, 60)).toEqual([255, 0, 0, 255]);
      expect(getPixel(34, 150)).toEqual([0, 0, 255, 255]);
      expect(getPixel(100, 60)).toEqual([255, 255, 255, 255]);
      expect(getPixel(100, 150)).toEqual([255, 255, 255, 255]);

      pdfDoc.canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    describe("paths under a soft mask", function () {
      const CLIP = "50 50 100 100 re W n ";
      const BLUE_SQUARE = " 0 0 1 rg 90 90 20 20 re f";
      const WHITE = [255, 255, 255];
      const RED = [255, 127, 127];
      const BLUE = [127, 127, 255];
      const OVERLAP = [127, 63, 191];

      async function renderWithSoftMask(content) {
        const loadingTask = getDocument({
          data: buildSinglePagePdf(
            "/MediaBox [0 0 200 200] /Contents 4 0 R /Resources << " +
              "/ExtGState << /GS0 << /SMask << /S /Luminosity /G 5 0 R >> >> " +
              ">> >>",
            [
              streamObject(`/GS0 gs 1 0 0 RG 1 0 0 rg ${content}`),
              streamObject(
                "0.5 g 0 0 200 200 re f",
                "/Type /XObject /Subtype /Form /BBox [0 0 200 200] " +
                  "/Group << /S /Transparency /CS /DeviceGray >>"
              ),
            ]
          ),
          disableWorkerRendering: true,
        });
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const viewport = pdfPage.getViewport({ scale: 1 });
        const canvasAndCtx = pdfDoc.canvasFactory.create(200, 200);
        const { context } = canvasAndCtx;
        let drawImageCount = 0;
        const { drawImage } = context;
        context.drawImage = (...args) => {
          drawImageCount++;
          drawImage.apply(context, args);
        };
        await pdfPage.render({ canvas: null, canvasContext: context, viewport })
          .promise;
        const { data } = context.getImageData(0, 0, 200, 200);
        pdfDoc.canvasFactory.destroy(canvasAndCtx);
        await loadingTask.destroy();
        return {
          drawImageCount,
          getPixel(x, y) {
            const offset = ((200 - y) * 200 + x) * 4;
            return Array.from(data.subarray(offset, offset + 3));
          },
        };
      }

      it("doesn't composite strokes outside of the clip", async function () {
        const hidden = `2 w ${"10 0 m 10 200 l S ".repeat(5)}`;
        const { drawImageCount } = await renderWithSoftMask(CLIP + BLUE_SQUARE);
        const result = await renderWithSoftMask(CLIP + hidden + BLUE_SQUARE);
        expect(drawImageCount).toBeGreaterThan(0);
        expect(result.drawImageCount).toEqual(drawImageCount);
        expect(result.getPixel(100, 100)).toEqual(BLUE);
      });

      for (const [title, stroke, x, y] of [
        ["a thick line", "40 w 35 0 m 35 200 l S", 52, 80],
        ["a miter join", "20 w 10 M 0 90 m 40 100 l 0 110 l S", 60, 100],
      ]) {
        it(`draws the visible part of ${title} outside of the clip`, async function () {
          const { getPixel } = await renderWithSoftMask(
            CLIP + stroke + BLUE_SQUARE
          );
          expect(getPixel(x, y)).toEqual(RED);
          expect(getPixel(45, y)).toEqual(WHITE);
          expect(getPixel(100, 100)).toEqual(BLUE);
        });
      }

      for (const [title, op, inside, edge, center] of [
        ["filled", "f", RED, WHITE, OVERLAP],
        ["stroked", "S", WHITE, RED, BLUE],
        ["filled and stroked", "B", RED, RED, OVERLAP],
        ["filled with the even-odd rule", "f*", RED, WHITE, OVERLAP],
      ]) {
        it(`draws a path that's ${title} and used for clipping`, async function () {
          const { getPixel } = await renderWithSoftMask(
            `10 w 50 50 100 100 re W ${op}${BLUE_SQUARE} 1 0 0 rg 0 0 200 48 re f`
          );
          expect(getPixel(70, 70)).toEqual(inside);
          expect(getPixel(47, 100)).toEqual(edge);
          expect(getPixel(100, 100)).toEqual(center);
          expect(getPixel(100, 20)).toEqual(WHITE);
        });
      }

      it("clips to the path of a stroke outside of the clip", async function () {
        const { getPixel } = await renderWithSoftMask(
          `q ${CLIP} 2 w 0 0 30 30 re W S 60 60 60 60 re f Q ${BLUE_SQUARE}`
        );
        expect(getPixel(70, 70)).toEqual(WHITE);
        expect(getPixel(100, 100)).toEqual(BLUE);
      });
    });

    async function renderContent(
      content,
      resources,
      objects,
      { catalog, pageEntries = "", scale = 1, onDocument, ...params } = {}
    ) {
      const loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100] /Contents 4 0 R " +
            `/Resources << ${resources} >> ${pageEntries}`,
          [streamObject(content), ...objects],
          catalog
        ),
        ...params,
      });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale });
      const size = 100 * scale;
      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(size, size);
      onDocument?.(pdfDoc);
      await pdfPage.render({ canvas: canvasAndCtx.canvas, viewport }).promise;
      const { data } = canvasAndCtx.context.getImageData(0, 0, size, size);
      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
      return (x, y) =>
        Array.from(data.subarray((y * size + x) * 4, (y * size + x) * 4 + 3));
    }

    const imageMask = (width, height, byte = "\0") =>
      streamObject(
        byte.repeat(Math.ceil(width / 8) * height),
        `/Type /XObject /Subtype /Image /ImageMask true /Width ${width} ` +
          `/Height ${height} /BitsPerComponent 1`
      );

    // Red on the left half of the page and blue on the right half.
    const RED_THEN_BLUE =
      "/ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] " +
      "/Function << /FunctionType 3 /Domain [0 1] /Bounds [0.5] " +
      "/Encode [0 1 0 1] /Functions [" +
      "<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [1 0 0] /C1 [1 0 0] >> " +
      "<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [0 0 1] /C1 [0 0 1] >>] >>";

    const WHITE_GROUP = streamObject(
      "1 g 0 0 100 100 re f",
      "/Type /XObject /Subtype /Form /BBox [0 0 100 100] " +
        "/Group << /S /Transparency /CS /DeviceGray >>"
    );

    it("strokes single points as dots, with round line caps only", async function () {
      const getPixel = await renderContent(
        "10 w 1 J 20 50 m 20 50 l S 40 50 m h S " +
          "0 J 60 50 m 60 50 l S 2 J 80 50 m 80 50 l S",
        "",
        []
      );
      expect(getPixel(20, 50)).withContext("line").toEqual([0, 0, 0]);
      expect(getPixel(15, 45)).withContext("corner").toEqual([255, 255, 255]);
      expect(getPixel(40, 50)).withContext("closed").toEqual([0, 0, 0]);
      expect(getPixel(60, 50)).withContext("butt").toEqual([255, 255, 255]);
      expect(getPixel(80, 50)).withContext("square").toEqual([255, 255, 255]);
    });

    it("fills paths without area as lines of one pixel (issue 17877)", async function () {
      const getPixel = await renderContent(
        "9 w 1 0 0 rg 10 90.5 m 30 90.5 l 10 90.5 l f 10 80 20 0 re f* " +
          "10 60 m 20 70 l h f " +
          "0 1 0 rg 70 60 m f 10 50 m 10 50 l h f " +
          "0 0 1 rg q 10 40 20 1 re W n 10 40.5 m 30 40.5 l f Q",
        "",
        []
      );
      const red = [255, 0, 0],
        white = [255, 255, 255];
      expect(getPixel(20, 9)).toEqual(red);
      expect(getPixel(20, 8)).toEqual(white);
      expect(getPixel(20, 10)).toEqual(white);
      expect(getPixel(20, 19)).withContext("rectangle").not.toEqual(white);
      expect(getPixel(15, 34)).withContext("diagonal").not.toEqual(white);
      expect(getPixel(70, 40)).withContext("point").toEqual(white);
      expect(getPixel(10, 50)).withContext("empty line").toEqual(white);
      expect(getPixel(20, 59)).withContext("clipped").toEqual([0, 0, 255]);
    });

    it("doesn't stretch the outline of stretched text (issue 22668)", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("issue22668.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const { canvasFactory } = pdfDoc;
      const viewport = pdfPage.getViewport({ scale: 4 });
      const canvasAndCtx = canvasFactory.create(800, 800);
      await pdfPage.render({ canvas: canvasAndCtx.canvas, viewport }).promise;

      // A column through the first "O" of the tall text, with four lines of
      // 0.6 units.
      const { data } = canvasAndCtx.context.getImageData(137, 310, 1, 150);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        count += data[i] < 128 ? 1 : 0;
      }
      expect(count).toBeGreaterThanOrEqual(8);
      expect(count).toBeLessThanOrEqual(12);

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("paints the last row and column of an image mask", async function () {
      const getPixel = await renderContent(
        "12.66 0 0 12.66 10 10 cm /Mask Do",
        "/XObject << /Mask 5 0 R >>",
        [
          streamObject(
            "\0".repeat(8),
            "/Type /XObject /Subtype /Image /ImageMask true /Width 8 " +
              "/Height 8 /BitsPerComponent 1"
          ),
        ]
      );
      const row = Array.from({ length: 30 }, (_, i) => getPixel(i, 85)[0]);
      const column = Array.from(
        { length: 30 },
        (_, i) => getPixel(15, 70 + i)[0]
      );
      for (const values of [row, column]) {
        expect(values.filter(value => value === 0).length).toEqual(13);
        expect(values.filter(value => value === 255).length).toEqual(17);
      }
    });

    it("aligns filled rectangles to the pixels", async function () {
      const image = streamObject(
        "\0",
        "/Type /XObject /Subtype /Image /Width 1 /Height 1 " +
          "/BitsPerComponent 8 /ColorSpace /DeviceGray"
      );
      const strips = Array.from({ length: 20 }, (_, i) => {
        const y = 80 + i * 0.78;
        return `q 60 ${y} 20 0.78 re W n 20 0 0 0.78 60 ${y} cm /I Do Q`;
      }).join("\n");
      const getPixel = await renderContent(
        "0 60.4 50 0.2 re f " + // Thin line.
          "0 40.3 50 5.24 re 0 45.54 50 5 re f " + // Touching rectangles.
          "60 40 20 20 re 65 45 10 10 re f* " +
          "60 10 20 20 re 65 15 m 65 25 l 75 25 l 75 15 l h f " + // Opposite.
          "0 20 0.4 0.4 re f " + // Dot.
          strips,
        "/XObject << /I 5 0 R >>",
        [image]
      );
      const column = (x, start, end) =>
        Array.from(
          { length: end - start },
          (_, i) => getPixel(x, start + i)[0]
        );

      expect(column(20, 36, 43)).toEqual([255, 255, 255, 0, 255, 255, 255]);
      expect(column(20, 50, 59)).toEqual(new Array(9).fill(0));
      for (const y of [50, 80]) {
        expect(getPixel(62, y)).withContext(y).toEqual([0, 0, 0]);
        expect(getPixel(70, y)).withContext(y).toEqual([255, 255, 255]);
      }
      expect(getPixel(0, 79)[0]).withContext("dot").toBeGreaterThan(150);
      expect(column(70, 6, 19)).toEqual(new Array(13).fill(0));
    });

    it("fills aligned rectangles up to their edges", async function () {
      const content = Array.from(
        { length: 48 },
        (_, i) => `${1 + i * 0.37} ${1 + i * 2.03} ${60 + i * 0.43} 1.1 re f`
      ).join("\n");
      for (const scale of [1.25, 2.75, 3.75]) {
        const getPixel = await renderContent(content, "", [], { scale });
        const values = new Set();
        for (let y = 0; y < 100 * scale; y++) {
          for (let x = 0; x < 100 * scale; x++) {
            values.add(getPixel(x, y)[0]);
          }
        }
        expect([...values])
          .withContext(scale)
          .toEqual([255, 0]);
      }
    });

    it("fills the corners between thin lines", async function () {
      const getPixel = await renderContent(
        // Black squares of 0.48 between lines, as in the tables of Word.
        "10.2 80.2 0.48 0.48 re f 10.68 80.2 29.52 0.48 re f " +
          "40.2 80.2 0.48 0.48 re f 10.2 50.2 0.48 30 re f " +
          "40.2 50.2 0.48 30 re f",
        "",
        []
      );
      for (let x = 10; x <= 40; x++) {
        expect(getPixel(x, 19)).withContext(x).toEqual([0, 0, 0]);
      }
      for (let y = 19; y < 49; y++) {
        expect(getPixel(10, y)).withContext(y).toEqual([0, 0, 0]);
        expect(getPixel(40, y)).withContext(y).toEqual([0, 0, 0]);
      }
    });

    it("keeps the edges of thin frames made of two rectangles", async function () {
      const getPixel = await renderContent(
        "10 10 30 80 re 10.4 10.4 29.2 79.2 re f* " +
          "60 10 30 80 re 60.4 10.4 m 60.4 89.6 l 89.6 89.6 l 89.6 10.4 l h f",
        "",
        []
      );
      for (const x of [10, 60]) {
        for (const [i, j] of [
          [x, 50],
          [x + 29, 50],
          [x + 15, 10],
          [x + 15, 89],
        ]) {
          expect(getPixel(i, j)[0]).withContext(`${i},${j}`).toBeLessThan(200);
        }
        expect(getPixel(x + 15, 50)).toEqual([255, 255, 255]);
      }
    });

    it("doesn't darken translucent shapes made of thin strips", async function () {
      const strips = Array.from(
        { length: 90 },
        (_, i) => `${10 + i / 3} 10 ${1 / 3} 80 re f`
      ).join("\n");
      for (const [entries, color] of [
        ["/ca 0.5", "0 g"],
        ["/BM /Multiply", "0.5 g"],
      ]) {
        const getPixel = await renderContent(
          `/G gs ${color} ${strips}`,
          `/ExtGState << /G << ${entries} >> >>`,
          []
        );
        expect(getPixel(20, 50)[0]).withContext(entries).toBeGreaterThan(120);
      }
    });

    it("aligns thin image masks and thin form boxes to the pixels", async function () {
      const getPixel = await renderContent(
        "q 80 0 0 0.4 10 80.4 cm /M1 Do Q q 80 0 0 0.1 10 60.6 cm /M8 Do Q " +
          "/F Do",
        "/XObject << /M1 5 0 R /M8 6 0 R /F 7 0 R >>",
        [
          imageMask(1, 1),
          imageMask(8, 8),
          streamObject(
            "10 40.4 80 0.4 re f",
            "/Type /XObject /Subtype /Form /BBox [10 40.4 90 40.8]"
          ),
        ]
      );
      for (const y of [19, 39, 59]) {
        expect(getPixel(50, y - 1))
          .withContext(y)
          .toEqual([255, 255, 255]);
        expect(getPixel(50, y)).withContext(y).toEqual([0, 0, 0]);
        expect(getPixel(50, y + 1))
          .withContext(y)
          .toEqual([255, 255, 255]);
      }
    });

    it("places a rotated image mask that's used again", async function () {
      const cos = 20 * Math.cos(Math.PI / 6);
      const image = `${cos} 10 -10 ${cos}`;
      const getPixel = await renderContent(
        `q ${image} 30 10 cm /M Do Q q ${image} 70 60 cm /M Do Q`,
        "/XObject << /M 5 0 R >>",
        [imageMask(8, 8)]
      );
      for (const [x, y] of [
        [30, 10],
        [70, 60],
      ]) {
        // The bottom, the center and the top of the square.
        expect(getPixel(x, 97 - y))
          .withContext(x)
          .toEqual([0, 0, 0]);
        expect(getPixel(x + 3, 86 - y))
          .withContext(x)
          .toEqual([0, 0, 0]);
        expect(getPixel(x + 7, 75 - y))
          .withContext(x)
          .toEqual([0, 0, 0]);
        expect(getPixel(x + 7, 101 - y)[0] ?? 255).toEqual(255);
      }
    });

    it("fills a group of image masks with a pattern", async function () {
      // Only the first and last columns are different.
      const masks = Array.from({ length: 10 }, (_, i) =>
        imageMask(8, 8, String.fromCharCode(((i & 3) << 6) | (i >> 2)))
      );
      const getPixel = await renderContent(
        "/Pattern cs /P scn " +
          masks
            .map((_, i) => `q 9 0 0 9 ${10 * i} 10 cm /M${i} Do Q`)
            .join(" "),
        `/Pattern << /P 15 0 R >> /XObject << ${masks
          .map((_, i) => `/M${i} ${5 + i} 0 R`)
          .join(" ")} >>`,
        [...masks, `<< /PatternType 2 /Shading << ${RED_THEN_BLUE} >> >>`]
      );
      for (let i = 0; i < 10; i++) {
        expect(getPixel(10 * i + 4, 83))
          .withContext(i)
          .toEqual(i < 5 ? [255, 0, 0] : [0, 0, 255]);
      }
    });

    it("destroys the canvases of the image masks used several times", async function () {
      const canvases = [];
      const image = "q 40 0 0 40 10 10 cm /M Do Q ";
      await renderContent(
        `${image.repeat(3)} /Pattern cs /P scn ${image.repeat(3)}`,
        "/XObject << /M 5 0 R >> /Pattern << /P 6 0 R >>",
        [
          imageMask(8, 8),
          `<< /PatternType 2 /Shading << ${RED_THEN_BLUE} >> >>`,
        ],
        {
          disableWorkerRendering: true,
          onDocument({ canvasFactory }) {
            const { create } = canvasFactory;
            spyOn(canvasFactory, "create").and.callFake((...args) => {
              const entry = create.apply(canvasFactory, args);
              canvases.push(entry.canvas);
              return entry;
            });
          },
        }
      );
      expect(canvases.length).toBeGreaterThan(1);
      expect(canvases.filter(({ width }) => width > 0)).toEqual([]);
    });

    it("keeps the opacity of the last pixels of downscaled images", async function () {
      const getPixel = await renderContent(
        "40 0 0 40 0 60 cm /I Do",
        "/XObject << /I 5 0 R >>",
        [
          streamObject(
            "\0".repeat(101 * 101),
            "/Type /XObject /Subtype /Image /Width 101 /Height 101 " +
              "/BitsPerComponent 8 /ColorSpace /DeviceGray /SMask 6 0 R"
          ),
          streamObject(
            "\x80".repeat(101 * 101),
            "/Type /XObject /Subtype /Image /Width 101 /Height 101 " +
              "/BitsPerComponent 8 /ColorSpace /DeviceGray"
          ),
        ]
      );
      for (const [x, y] of [
        [20, 20],
        [39, 20],
        [20, 39],
        [39, 39],
      ]) {
        expect(Math.abs(getPixel(x, y)[0] - 127))
          .withContext(`${x},${y}`)
          .toBeLessThan(4);
      }
    });

    it("applies the transfer functions once", async function () {
      const image = streamObject(
        "\xff\0\0",
        "/Type /XObject /Subtype /Image /Width 1 /Height 1 " +
          "/BitsPerComponent 8 /ColorSpace /DeviceRGB /SMask 8 0 R"
      );
      const inline = "cm BI /W 1 /H 1 /BPC 8 /CS /RGB /F /AHx ID FF0000> EI Q ";
      const content =
        "/TR gs " +
        Array.from(
          { length: 12 },
          (_, i) => `q 5 0 0 5 ${5 * i} 10 ${inline}`
        ).join("") +
        "q 20 0 0 20 0 50 cm /I Do Q /SM gs 1 0 0 rg 40 50 20 20 re f";
      for (const params of [
        { disableWorkerRendering: true },
        { disableWorkerRendering: true, isOffscreenCanvasSupported: false },
      ]) {
        const getPixel = await renderContent(
          content,
          "/ExtGState << /TR << /TR 5 0 R >> " +
            "/SM << /SMask << /S /Luminosity /G 6 0 R >> >> >> " +
            "/XObject << /I 7 0 R >>",
          [
            "<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [1] /C1 [0] >>",
            WHITE_GROUP,
            image,
            streamObject(
              "\x80",
              "/Type /XObject /Subtype /Image /Width 1 /Height 1 " +
                "/BitsPerComponent 8 /ColorSpace /DeviceGray"
            ),
          ],
          params
        );
        expect(getPixel(32, 87)).withContext("inline").toEqual([0, 255, 255]);
        const [r, g, b] = getPixel(10, 40);
        expect(Math.abs(r - 127))
          .withContext("translucent")
          .toBeLessThan(3);
        expect([g, b]).withContext("translucent").toEqual([255, 255]);
        expect(getPixel(50, 40)).withContext("mask").toEqual([0, 255, 255]);
      }
    });

    it("draws Type3 image masks under a soft mask", async function () {
      const getPixel = await renderContent(
        "/SM gs q BT /F1 1 Tf 20 20 Td (A) Tj ET Q 60 60 20 20 re f",
        "/ExtGState << /SM << /SMask << /S /Luminosity /G 5 0 R >> >> >> " +
          "/Font << /F1 6 0 R >>",
        [
          WHITE_GROUP,
          "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 20 20] " +
            "/FontMatrix [1 0 0 1 0 0] /CharProcs << /A 7 0 R >> " +
            "/Encoding << /Type /Encoding /Differences [65 /A] >> " +
            "/FirstChar 65 /LastChar 65 /Widths [20] /Resources << >> >>",
          streamObject(
            "20 0 0 0 20 20 d1 q 20 0 0 20 0 0 cm BI /W 8 /H 8 /IM true " +
              "/BPC 1 /F /AHx ID 0000000000000000> EI Q"
          ),
        ]
      );
      expect(getPixel(30, 70)).toEqual([0, 0, 0]);
      expect(getPixel(70, 30)).toEqual([0, 0, 0]);
    });

    it("draws filled lines with a width of one pixel in all directions", async function () {
      const getPixel = await renderContent(
        "q 20 0 0 1 10.5 0 cm 0 10 m 0 50 l f Q " +
          "2 J 40 60.5 m 60 60.5 l f 0 J " +
          "/Pattern cs /P scn q 1 0 0 20 0 0 cm 40 1.525 m 60 1.525 l f Q",
        "/Pattern << /P 5 0 R >>",
        [`<< /PatternType 2 /Shading << ${RED_THEN_BLUE} >> >>`]
      );
      const white = [255, 255, 255];
      expect(getPixel(10, 70)).toEqual([0, 0, 0]);
      expect(getPixel(9, 70)).toEqual(white);
      expect(getPixel(11, 70)).toEqual(white);
      expect(getPixel(50, 39)).toEqual([0, 0, 0]);
      expect(getPixel(39, 39)).withContext("cap").toEqual(white);
      expect(getPixel(60, 39)).withContext("cap").toEqual(white);
      expect(getPixel(45, 69)).withContext("pattern").toEqual([255, 0, 0]);
      expect(getPixel(55, 69)).withContext("pattern").toEqual([0, 0, 255]);
      expect(getPixel(45, 67)).withContext("pattern").toEqual(white);
    });

    it("doesn't stretch the gradient of a thin line", async function () {
      const getPixel = await renderContent(
        "/Pattern CS /P SCN 0.1 w 1 0 0 20 0 0 cm 0 2.5 m 100 2.5 l S",
        "/Pattern << /P 5 0 R >>",
        [`<< /PatternType 2 /Shading << ${RED_THEN_BLUE} >> >>`]
      );
      expect(getPixel(20, 50)).toEqual([255, 0, 0]);
      expect(getPixel(80, 50)).toEqual([0, 0, 255]);
    });

    it("keeps the size of the dashes on outlined text", async function () {
      for (const useSystemFonts of [false, true]) {
        const getPixel = await renderContent(
          "[5 5] 0 d 2 w 1 Tr BT /F1 1 Tf 100 0 0 100 10 10 Tm (I) Tj ET",
          "/Font << /F1 5 0 R >>",
          ["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
          {
            standardFontDataUrl: STANDARD_FONT_DATA_URL,
            wasmUrl: WASM_URL,
            useSystemFonts,
          }
        );
        // The left edge of the letter.
        const edge = Array.from({ length: 60 }, (_, y) =>
          [16, 17, 18, 19, 20, 21].some(x => getPixel(x, 25 + y)[0] < 128)
        );
        const changes = edge.filter((isDark, i) => i && isDark !== edge[i - 1]);
        expect(changes.length)
          .withContext(`${useSystemFonts}`)
          .toBeGreaterThan(8);
      }
    });

    it("uses the matrix of each pattern with the same shading", async function () {
      const getPixel = await renderContent(
        "/Pattern cs /Pattern CS /P1 scn /P2 SCN 10 w 10 20 80 60 re B",
        "/Pattern << /P1 << /PatternType 2 /Shading 5 0 R >> " +
          "/P2 << /PatternType 2 /Shading 5 0 R /Matrix [1 0 0 1 40 0] >> >>",
        [`<< ${RED_THEN_BLUE} >>`]
      );
      expect(getPixel(70, 50)).withContext("fill").toEqual([0, 0, 255]);
      expect(getPixel(70, 20)).withContext("stroke").toEqual([255, 0, 0]);
    });

    describe("mesh shadings", function () {
      const mesh = (vertices, entries = "") =>
        streamObject(
          vertices.map(([x, y]) => String.fromCharCode(0, x, y, 0)).join(""),
          "/ShadingType 4 /ColorSpace /DeviceGray /BitsPerCoordinate 8 " +
            "/BitsPerComponent 8 /BitsPerFlag 8 /Decode [0 255 0 255 0 1] " +
            entries
        );
      const square = (min, max) => [
        [min, min],
        [max, min],
        [min, max],
        [max, min],
        [min, max],
        [max, max],
      ];
      const PATTERN =
        "/Pattern << /P << /PatternType 2 /Shading 5 0 R >> " +
        "/P2 << /PatternType 2 /Shading 5 0 R /Matrix [1 0 0 1 20 20] >> >> " +
        "/Shading << /S 5 0 R >>";

      it("strokes with the width of the line", async function () {
        const getPixel = await renderContent(
          "/Pattern CS /P SCN 10 w 30 0 m 30 100 l S 0 G 70 0 m 70 100 l S",
          PATTERN,
          [mesh(square(0, 100))],
          { scale: 4 }
        );
        for (const x of [120, 280]) {
          let count = 0;
          for (let i = -40; i < 40; i++) {
            count += getPixel(x + i, 200)[0] === 0 ? 1 : 0;
          }
          expect(count).withContext(x).toEqual(40);
        }
      });

      it("fills the shape with the background", async function () {
        const getPixel = await renderContent(
          "/Pattern cs /P scn 10 10 80 80 re f",
          PATTERN,
          [mesh(square(40, 60), "/Background [0.4]")]
        );
        expect(getPixel(50, 50)).toEqual([0, 0, 0]);
        for (const [x, y] of [
          [10, 10],
          [30, 50],
          [89, 89],
        ]) {
          expect(getPixel(x, y)).withContext(x).toEqual([102, 102, 102]);
        }
        expect(getPixel(95, 50)).toEqual([255, 255, 255]);
      });

      it("clips to the bounding box, in the space of the pattern", async function () {
        const getPixel = await renderContent(
          "/Pattern cs /P2 scn 0 0 100 100 re f",
          PATTERN,
          [mesh(square(0, 60), "/BBox [10 10 40 40]")]
        );
        expect(getPixel(45, 55)).toEqual([0, 0, 0]);
        expect(getPixel(57, 43)).toEqual([0, 0, 0]);
        expect(getPixel(25, 75)).toEqual([255, 255, 255]);
        expect(getPixel(65, 50)).toEqual([255, 255, 255]);
      });

      it("renders the page when there isn't any vertex", async function () {
        const getPixel = await renderContent(
          "/S sh /Pattern cs /P scn 10 10 20 20 re f 0 g 50 50 20 20 re f",
          PATTERN,
          [
            // A single row of vertices.
            streamObject(
              "\0\0\0\x64\0\0",
              "/ShadingType 5 /VerticesPerRow 2 /ColorSpace /DeviceGray " +
                "/BitsPerCoordinate 8 /BitsPerComponent 8 " +
                "/Decode [0 255 0 255 0 1] /Background [0.4]"
            ),
          ]
        );
        expect(getPixel(5, 5)).toEqual([255, 255, 255]);
        expect(getPixel(20, 80)).toEqual([102, 102, 102]);
        expect(getPixel(60, 40)).toEqual([0, 0, 0]);
      });
    });

    describe("tiling patterns", function () {
      const tiling = (content, entries) =>
        streamObject(
          content,
          "/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] " +
            `/Resources << >> ${entries}`
        );

      it("draws a single tile with negative steps", async function () {
        const getPixel = await renderContent(
          "/Pattern cs /P scn 22 12 6 6 re f",
          "/Pattern << /P 5 0 R >>",
          [tiling("0 0 10 10 re f", "/XStep -10 /YStep -10")]
        );
        expect(getPixel(25, 85)).toEqual([0, 0, 0]);
      });

      it("stays sharp when the matrix isn't uniform", async function () {
        const getPixel = await renderContent(
          "/Pattern cs /P scn 0 0 100 100 re f",
          "/Pattern << /P 5 0 R >>",
          [tiling("0 0 10 5 re f", "/XStep 10 /YStep 10 /Matrix [1 0 0 4 0 0]")]
        );
        expect(getPixel(50, 79)).toEqual([255, 255, 255]);
        expect(getPixel(50, 80)).toEqual([0, 0, 0]);
      });
    });

    describe("hidden layers", function () {
      const LAYER = "<< /Type /OCG /Name (Off) >>";
      const options = {
        catalog: "/OCProperties << /OCGs [5 0 R] /D << /OFF [5 0 R] >> >>",
      };

      it("doesn't show a single tile of a pattern", async function () {
        const getPixel = await renderContent(
          "/OC /Off BDC /G gs /Pattern cs /P scn 12 12 6 6 re f EMC " +
            "/DeviceGray cs 0 sc 50 50 20 20 re f",
          "/Properties << /Off 5 0 R >> /Pattern << /P 6 0 R >> " +
            "/ExtGState << /G << /ca 0.5 >> >>",
          [
            LAYER,
            streamObject(
              "0 0 10 10 re f",
              "/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] " +
                "/XStep 10 /YStep 10 /Resources << >>"
            ),
          ],
          options
        );
        expect(getPixel(15, 85)).toEqual([255, 255, 255]);
        expect(getPixel(60, 40)[0]).toBeLessThan(130);
      });

      it("doesn't show the generated appearance of an annotation", async function () {
        if (isNodeJS) {
          pending("OffscreenCanvas is not supported in Node.js.");
        }
        for (const [entries, isVisible] of [
          ["", true],
          ["/OC 5 0 R", false],
        ]) {
          const getPixel = await renderContent(
            "",
            "",
            [
              LAYER,
              "<< /Type /Annot /Subtype /FreeText /Rect [10 10 90 90] " +
                "/Contents <FEFF25A025A025A0> /DA (0 g /Helv 30 Tf) " +
                `${entries} >>`,
            ],
            { ...options, pageEntries: "/Annots [6 0 R]" }
          );
          let hasText = false;
          for (let i = 0; i < 10000; i++) {
            hasText ||= getPixel(i % 100, Math.floor(i / 100))[0] < 128;
          }
          expect(hasText).withContext(entries).toEqual(isVisible);
        }
      });
    });

    const renderShading = (...objects) =>
      renderContent("/S sh", "/Shading << /S 5 0 R >>", objects);

    it("downscales an image made of fine dots to a uniform color", async function () {
      const size = 583;
      const lines = [0x55, 0xaa].map(byte =>
        String.fromCharCode(byte).repeat(Math.ceil(size / 8))
      );
      const image = data =>
        streamObject(
          data,
          `/Type /XObject /Subtype /Image /Width ${size} /Height ${size} ` +
            "/BitsPerComponent 1 " +
            (data === black ? "/ColorSpace /DeviceGray" : "/ImageMask true")
        );
      const black = "\0".repeat(Math.ceil(size / 8) * size);
      const dots = Array.from({ length: size }, (_, i) => lines[i % 2]).join(
        ""
      );

      const getPixel = await renderContent(
        "q 40 0 0 40 0 0 cm /Dots Do Q q 40 0 0 40 60 60 cm /Black Do Q",
        "/XObject << /Dots 5 0 R /Black 6 0 R >>",
        [image(dots), image(black)]
      );
      for (let i = 1; i < 39; i++) {
        const [value] = getPixel(i, 60 + i);
        expect(Math.abs(value - 127))
          .withContext(i)
          .toBeLessThan(8);
      }
      // The last row and column must not become transparent.
      expect(getPixel(99, 39)).toEqual([0, 0, 0]);
      expect(getPixel(60, 0)).toEqual([0, 0, 0]);
    });

    it("interpolates before applying the function of a mesh shading", async function () {
      // Two triangles from 0 at the left to 1 at the right.
      const vertices = [
        [0, 0, 0],
        [255, 0, 255],
        [0, 255, 0],
        [255, 0, 255],
        [0, 255, 0],
        [255, 255, 255],
      ];
      const data = vertices
        .map(vertex => String.fromCharCode(0, ...vertex))
        .join("");
      const getPixel = await renderShading(
        streamObject(
          data,
          "/ShadingType 4 /ColorSpace /DeviceRGB /BitsPerCoordinate 8 " +
            "/BitsPerComponent 8 /BitsPerFlag 8 /Decode [0 100 0 100 0 1] " +
            "/Function << /FunctionType 3 /Domain [0 1] /Bounds [0.4 0.6] " +
            "/Encode [0 1 0 1 0 1] /Functions [" +
            ["1 0 0", "0 1 0", "0 0 1"]
              .map(
                color =>
                  "<< /FunctionType 2 /Domain [0 1] /N 1 " +
                  `/C0 [${color}] /C1 [${color}] >>`
              )
              .join(" ") +
            "] >>"
        )
      );
      expect(getPixel(20, 50)).toEqual([255, 0, 0]);
      expect(getPixel(50, 50)).toEqual([0, 255, 0]);
      expect(getPixel(80, 50)).toEqual([0, 0, 255]);
    });

    it("paints the background of a gradient only as a pattern", async function () {
      const getPixel = await renderContent(
        "q 0 50 100 50 re W n /S sh Q /Pattern cs /P scn 0 0 100 50 re f",
        "/Shading << /S 5 0 R >> " +
          "/Pattern << /P << /PatternType 2 /Shading 5 0 R >> >>",
        [
          "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [40 0 60 0] " +
            "/Background [0 1 0] /Function << /FunctionType 2 /Domain [0 1] " +
            "/N 1 /C0 [1 0 0] /C1 [1 0 0] >> >>",
        ]
      );
      for (const x of [10, 90]) {
        expect(getPixel(x, 20)).toEqual([255, 255, 255]);
        expect(getPixel(x, 80)).toEqual([0, 255, 0]);
      }
      expect(getPixel(50, 20)).toEqual([255, 0, 0]);
      expect(getPixel(50, 80)).toEqual([255, 0, 0]);
    });

    it("paints nothing with an invalid shading", async function () {
      const getPixel = await renderContent(
        "1 0 0 rg 1 0 0 RG 20 w q 0 50 100 50 re W n /S sh Q " +
          "/Pattern cs /P scn 0 0 40 50 re f " +
          "/Pattern CS /P SCN 70 0 m 70 40 l S 0 g 90 0 10 10 re f",
        "/Shading << /S 5 0 R >> " +
          "/Pattern << /P << /PatternType 2 /Shading 5 0 R >> >>",
        [
          "<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [0 0 -1 0 0 10] " +
            "/Function << /FunctionType 2 /Domain [0 1] /N 1 " +
            "/C0 [1 0 0] /C1 [1 0 0] >> >>",
        ]
      );
      for (const [x, y] of [
        [50, 20],
        [20, 80],
        [70, 80],
      ]) {
        expect(getPixel(x, y)).toEqual([255, 255, 255]);
      }
      expect(getPixel(95, 95)).toEqual([0, 0, 0]);
    });

    it("shows every thin line of a function-based shading", async function () {
      // A line of 0.75 units every 5 units, on a domain of 1000 units.
      const getPixel = await renderShading(
        "<< /ShadingType 1 /ColorSpace /DeviceGray /Domain [0 1 0 1000] " +
          "/Matrix [100 0 0 1 0 0] /Function 6 0 R >>",
        streamObject(
          "{ exch pop 5 div dup floor sub 0.15 lt { 0 } { 1 } ifelse }",
          "/FunctionType 4 /Domain [0 1 0 1000] /Range [0 1]"
        )
      );
      let lineCount = 0;
      for (let y = 0; y < 100; y += 5) {
        const values = Array.from({ length: 5 }, (_, i) => getPixel(50, y + i));
        if (values.some(([value]) => value < 200)) {
          lineCount++;
        }
      }
      expect(lineCount).toEqual(20);
    });

    async function checkTransferFunction(disableWorkerRendering) {
      // Browser main-thread rendering uses SVG transfer filters when supported.
      // Node.js and renderer workers use the JavaScript fallback.
      const loadingTask = getDocument(
        buildGetDocumentParams("transfer_maps.pdf", { disableWorkerRendering })
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });

      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      await renderTask.promise;

      const getPixel = (x, y) =>
        Array.from(canvasAndCtx.context.getImageData(x, y, 1, 1).data);
      const CYAN = [0, 255, 255, 255],
        YELLOW = [255, 255, 0, 255];
      expect(getPixel(30, 30)).withContext("fill").toEqual(CYAN);
      expect(getPixel(80, 30)).withContext("inline image").toEqual(CYAN);
      // Two of the four mask pixels are painted.
      expect(getPixel(120, 20)).withContext("image mask").toEqual(CYAN);
      expect(getPixel(140, 40)).withContext("image mask").toEqual(CYAN);
      expect(getPixel(140, 20))
        .withContext("image mask")
        .toEqual([255, 255, 255, 255]);
      expect(getPixel(175, 30)).withContext("shading").toEqual(CYAN);
      expect(getPixel(30, 80))
        .withContext("transparency group")
        .toEqual(YELLOW);
      expect(getPixel(80, 80))
        .withContext("colored tiling pattern")
        .toEqual(YELLOW);
      expect(getPixel(130, 80))
        .withContext("uncolored tiling pattern")
        .toEqual(CYAN);
      // The transfer function was reset to /Identity before this fill.
      expect(getPixel(175, 80))
        .withContext("identity")
        .toEqual([255, 0, 0, 255]);
      expect(getPixel(30, 130)).withContext("stroke").toEqual(YELLOW);
      expect(getPixel(30, 175)).withContext("shading pattern").toEqual(CYAN);
      // P3 transfers the cell's initial black to white.
      expect(getPixel(80, 175))
        .withContext("colored tiling pattern with a group")
        .toEqual([255, 255, 255, 255]);
      // /Identity is set after selecting P4, so its black stays black.
      expect(getPixel(130, 175))
        .withContext("colored tiling pattern after a TR change")
        .toEqual([0, 0, 0, 255]);
      // Only the green component has an (inverting) transfer function.
      expect(getPixel(180, 130))
        .withContext("partial identity array")
        .toEqual(YELLOW);
      // A nonlinear map must be applied after gradient interpolation.
      for (const [x, expected] of [
        [85, 16],
        [110, 65],
        [135, 145],
      ]) {
        const [r, g, b, a] = getPixel(x, 130);
        expect([g, b, a])
          .withContext(`gradient at x=${x}`)
          .toEqual([r, r, 255]);
        expect(Math.abs(r - expected))
          .withContext(`gradient at x=${x}`)
          .toBeLessThanOrEqual(3);
      }
      expect(getPixel(5, 5))
        .withContext("background")
        .toEqual([255, 255, 255, 255]);

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    }

    it("applies the transfer function of the graphics state", async function () {
      await checkTransferFunction(/* disableWorkerRendering = */ false);
    });

    it("applies the transfer function of the graphics state on the main-thread", async function () {
      await checkTransferFunction(/* disableWorkerRendering = */ true);
    });

    async function checkImageSmoothingPixelRatio(disableWorkerRendering) {
      // At scale 2, this checkerboard is smoothed at DPR 2 but not DPR 1.
      const image = "00FF00FFFF00FF0000FF00FFFF00FF00>";
      const contents = "q 4 0 0 4 0 0 cm /Im0 Do Q";
      const data = assemblePdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 4 4] " +
          "/Resources << /XObject << /Im0 4 0 R >> >> " +
          "/Contents 5 0 R >>\nendobj\n",
        "4 0 obj\n<< /Type /XObject /Subtype /Image /Width 4 /Height 4 " +
          "/ColorSpace /DeviceGray /BitsPerComponent 8 " +
          `/Filter /ASCIIHexDecode /Length ${image.length} >>\n` +
          `stream\n${image}\nendstream\nendobj\n`,
        `5 0 obj\n<< /Length ${contents.length} >>\n` +
          `stream\n${contents}\nendstream\nendobj\n`,
      ]);
      const loadingTask = getDocument({ data, disableWorkerRendering });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 2 });
      const { canvasFactory } = pdfDoc;
      const descriptor = Object.getOwnPropertyDescriptor(
        globalThis,
        "devicePixelRatio"
      );

      try {
        for (const pixelRatio of [1, 2]) {
          Object.defineProperty(globalThis, "devicePixelRatio", {
            value: pixelRatio,
            configurable: true,
          });
          const canvasAndCtx = canvasFactory.create(
            viewport.width,
            viewport.height
          );
          const renderTask = pdfPage.render({
            canvas: canvasAndCtx.canvas,
            viewport,
          });
          await renderTask.promise;
          expect(renderTask.isWorkerRendering).toEqual(
            !disableWorkerRendering && !isNodeJS
          );

          const { data: pixels } = canvasAndCtx.context.getImageData(
            0,
            0,
            viewport.width,
            viewport.height
          );
          let smoothed = false;
          for (let i = 0, ii = pixels.length; i < ii; i += 4) {
            if (pixels[i] !== 0 && pixels[i] !== 255) {
              smoothed = true;
              break;
            }
          }
          expect(smoothed)
            .withContext(`devicePixelRatio = ${pixelRatio}`)
            .toEqual(pixelRatio === 2);
          canvasFactory.destroy(canvasAndCtx);
        }
      } finally {
        if (descriptor) {
          Object.defineProperty(globalThis, "devicePixelRatio", descriptor);
        } else {
          delete globalThis.devicePixelRatio;
        }
        await loadingTask.destroy();
      }
    }

    it("uses the device pixel ratio for image smoothing", async function () {
      await checkImageSmoothingPixelRatio(/* disableWorkerRendering = */ false);
    });

    it("uses the device pixel ratio for image smoothing on the main-thread", async function () {
      await checkImageSmoothingPixelRatio(/* disableWorkerRendering = */ true);
    });

    it("creates the canvas context with the same options on both paths", async function () {
      if (isNodeJS) {
        pending("Worker rendering is not supported in Node.js.");
      }
      for (const disableWorkerRendering of [false, true]) {
        const loadingTask = getDocument(
          buildGetDocumentParams(basicApiFileName, { disableWorkerRendering })
        );
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const viewport = pdfPage.getViewport({ scale: 0.5 });

        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const renderTask = pdfPage.render({ canvas, viewport });
        expect(renderTask.isWorkerRendering).toEqual(!disableWorkerRendering);
        await renderTask.promise;

        // Reuse the context created during rendering.
        const attributes = canvas.getContext("2d").getContextAttributes();
        expect(attributes.alpha).toBeFalse();
        expect(attributes.willReadFrequently).toBeFalse();

        await loadingTask.destroy();
      }
    });

    it("cleans up document resources during rendering of page", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);

      const viewport = pdfPage.getViewport({ scale: 1 });
      expect(viewport).toBeInstanceOf(PageViewport);

      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
        background: "#FF0000", // See comment below.
      });
      expect(renderTask).toBeInstanceOf(RenderTask);

      // Ensure that clean-up runs during rendering.
      renderTask.onContinue = function (cont) {
        waitSome(cont);
      };

      try {
        await pdfDoc.cleanup();

        // Shouldn't get here.
        expect(false).toBeTrue();
      } catch (reason) {
        expect(reason).toBeInstanceOf(Error);
        expect(reason.message).toEqual(
          "startCleanup: Page 1 is currently rendering."
        );
      }
      await renderTask.promise;
      expect(renderTask.separateAnnots).toBeFalse();

      // Use the red background-color to, more easily, tell that the page was
      // actually rendered successfully.
      const { data } = canvasAndCtx.context.getImageData(0, 0, 1, 1);
      expect(data).toEqual(new Uint8ClampedArray([255, 0, 0, 255]));

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("caches image resources at the document/page level as expected (issue 11878)", async function () {
      const { NUM_PAGES_THRESHOLD } = GlobalImageCache,
        EXPECTED_WIDTH = 1,
        EXPECTED_HEIGHT = 1;

      const loadingTask = getDocument(
        buildGetDocumentParams("issue11878_reduced.pdf", {
          isOffscreenCanvasSupported: false,
        })
      );
      const pdfDoc = await loadingTask.promise;
      const { canvasFactory } = pdfDoc;
      let checkedReusedDecodedImage = false,
        firstImgData = null;

      for (let i = 1; i <= pdfDoc.numPages; i++) {
        const pdfPage = await pdfDoc.getPage(i);
        const viewport = pdfPage.getViewport({ scale: 1 });

        const canvasAndCtx = canvasFactory.create(
          viewport.width,
          viewport.height
        );
        const renderTask = pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport,
        });

        await renderTask.promise;
        const opList = renderTask.getOperatorList();
        // The canvas is no longer necessary, since we only care about
        // the image-data below.
        canvasFactory.destroy(canvasAndCtx);

        const { commonObjs, objs } = pdfPage;
        const imgIndex = opList.fnArray.indexOf(OPS.paintImageXObject);
        const [objId, width, height] = opList.argsArray[imgIndex];

        if (i < NUM_PAGES_THRESHOLD) {
          expect(objId).toEqual(`img_p${i - 1}_1`);

          expect(objs.has(objId)).toBeTrue();
          expect(commonObjs.has(objId)).toBeFalse();
        } else {
          expect(objId).toEqual(
            `g_${loadingTask.docId}_img_p${NUM_PAGES_THRESHOLD - 1}_1`
          );

          expect(objs.has(objId)).toBeFalse();
          expect(commonObjs.has(objId)).toBeTrue();
        }
        expect(width).toEqual(EXPECTED_WIDTH);
        expect(height).toEqual(EXPECTED_HEIGHT);

        // Ensure that the actual image data is identical for all pages.
        if (i === 1) {
          firstImgData = objs.get(objId);

          expect(firstImgData.width).toEqual(EXPECTED_WIDTH);
          expect(firstImgData.height).toEqual(EXPECTED_HEIGHT);

          expect(firstImgData.kind).toEqual(ImageKind.RGB_24BPP);
          expect(firstImgData.data).toEqual(new Uint8Array([255, 0, 0]));
        } else {
          const objsPool = i >= NUM_PAGES_THRESHOLD ? commonObjs : objs;
          const currentImgData = objsPool.get(objId);

          expect(currentImgData).not.toBe(firstImgData);

          expect(currentImgData.width).toEqual(firstImgData.width);
          expect(currentImgData.height).toEqual(firstImgData.height);

          expect(currentImgData.kind).toEqual(firstImgData.kind);
          expect(currentImgData.data).toEqual(firstImgData.data);

          if (i === NUM_PAGES_THRESHOLD) {
            // This small, unmasked pixel buffer bypasses both reuse paths.
            checkedReusedDecodedImage = currentImgData.reusedDecodedImage;
          }
        }
      }
      expect(checkedReusedDecodedImage).toBeUndefined();

      firstImgData = null;
      await loadingTask.destroy();
    });

    it("caches image resources at the document/page level, with re-use of decoded complex images (issue 11518)", async function () {
      const { NUM_PAGES_THRESHOLD } = GlobalImageCache;

      const loadingTask = getDocument(buildGetDocumentParams("issue11518.pdf"));
      const pdfDoc = await loadingTask.promise;
      const { canvasFactory } = pdfDoc;
      let checkedReusedDecodedImage = false;

      for (let i = 1; i <= pdfDoc.numPages; i++) {
        const pdfPage = await pdfDoc.getPage(i);
        const viewport = pdfPage.getViewport({ scale: 1 });

        const canvasAndCtx = canvasFactory.create(
          viewport.width,
          viewport.height
        );
        const renderTask = pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport,
        });

        await renderTask.promise;
        const opList = renderTask.getOperatorList();
        // The canvas is no longer necessary, since we only care about
        // the operator list below.
        canvasFactory.destroy(canvasAndCtx);

        const { commonObjs, objs } = pdfPage;
        const imgIndex = opList.fnArray.indexOf(OPS.paintImageXObject);
        const [objId] = opList.argsArray[imgIndex];

        if (i < NUM_PAGES_THRESHOLD) {
          // Image decoded in the worker-thread; stored as a page-level object.
          expect(objs.has(objId)).toBeTrue();
          expect(commonObjs.has(objId)).toBeFalse();
        } else if (i === NUM_PAGES_THRESHOLD) {
          expect(objs.has(objId)).toBeFalse();
          expect(commonObjs.has(objId)).toBeTrue();

          const imgData = commonObjs.get(objId);
          checkedReusedDecodedImage = imgData.reusedDecodedImage;
          if (!isNodeJS) {
            expect(imgData.bitmap).toBeInstanceOf(
              FeatureTest.platform.isFirefox ? VideoFrame : ImageBitmap
            );
          }
        } else {
          break;
        }
      }
      expect(checkedReusedDecodedImage).toBeTrue();

      await loadingTask.destroy();
    });

    it("re-uses decoded images during main-thread rendering (issue 11518)", async function () {
      if (isNodeJS) {
        pending("Node.js doesn't decode images into bitmaps.");
      }
      // Test disabled worker rendering and the canvasContext fallback.
      for (const useCanvasContext of [false, true]) {
        const loadingTask = getDocument(
          buildGetDocumentParams("issue11518.pdf", {
            disableWorkerRendering: !useCanvasContext,
          })
        );
        const pdfDoc = await loadingTask.promise;
        const { canvasFactory } = pdfDoc;
        let imgData;

        for (let i = 1; i <= 2; i++) {
          const pdfPage = await pdfDoc.getPage(i);
          const viewport = pdfPage.getViewport({ scale: 1 });
          const canvasAndCtx = canvasFactory.create(
            viewport.width,
            viewport.height
          );
          const renderTask = pdfPage.render(
            useCanvasContext
              ? { canvasContext: canvasAndCtx.context, viewport }
              : { canvas: canvasAndCtx.canvas, viewport }
          );
          expect(renderTask.isWorkerRendering).toBeFalse();
          await renderTask.promise;
          canvasFactory.destroy(canvasAndCtx);

          const opList = renderTask.getOperatorList();
          const imgIndex = opList.fnArray.indexOf(OPS.paintImageXObject);
          const [objId] = opList.argsArray[imgIndex];
          imgData = pdfPage.commonObjs.has(objId)
            ? pdfPage.commonObjs.get(objId)
            : null;
        }
        expect(imgData.reusedDecodedImage)
          .withContext(`useCanvasContext: ${useCanvasContext}`)
          .toBeTrue();
        expect(imgData.bitmap)
          .withContext(`useCanvasContext: ${useCanvasContext}`)
          .toBeInstanceOf(
            FeatureTest.platform.isFirefox ? VideoFrame : ImageBitmap
          );

        await loadingTask.destroy();
      }
    });

    it("keeps a paused page's images usable after another page re-uses them", async function () {
      if (isNodeJS) {
        pending("This test checks browser bitmap ownership.");
      }
      const contents =
        "q 10 0 0 10 0 0 cm /Im0 Do Q\nq 10 0 0 10 10 0 cm /Im0 Do Q\n";
      const data = assemblePdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
        ...[3, 4].map(
          num =>
            `${num} 0 obj\n<< /Type /Page /Parent 2 0 R ` +
            "/MediaBox [0 0 20 10] /Resources << /XObject << /Im0 5 0 R >> >> " +
            "/Contents 6 0 R >>\nendobj\n"
        ),
        "5 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 " +
          "/ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 7 0 R " +
          "/Filter /ASCIIHexDecode /Length 7 >>\nstream\nFF0000>\nendstream\nendobj\n",
        `6 0 obj\n<< /Length ${contents.length} >>\nstream\n${contents}endstream\nendobj\n`,
        "7 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 " +
          "/ColorSpace /DeviceGray /BitsPerComponent 8 " +
          "/Filter /ASCIIHexDecode /Length 3 >>\nstream\nFF>\nendstream\nendobj\n",
      ]);
      const loadingTask = getDocument({ data, disableWorkerRendering: true });
      const pdfDoc = await loadingTask.promise;
      const { canvasFactory } = pdfDoc;
      const firstCanvas = canvasFactory.create(20, 10);
      const secondCanvas = canvasFactory.create(20, 10);
      try {
        const firstPage = await pdfDoc.getPage(1);
        const firstRenderParams = {
          canvas: firstCanvas.canvas,
          viewport: firstPage.getViewport({ scale: 1 }),
        };
        // Decode the image and cache the operator list, so that the next
        // rendering pauses before painting anything.
        await firstPage.render(firstRenderParams).promise;

        // Pause before repainting both occurrences of the decoded image.
        const paused = Promise.withResolvers();
        const firstTask = firstPage.render(firstRenderParams);
        firstTask.onContinue = cont => {
          paused.resolve(cont);
        };
        const resume = await Promise.race([
          paused.promise,
          firstTask.promise.then(() => {
            throw new Error("The first page completed without pausing.");
          }),
        ]);

        const secondPage = await pdfDoc.getPage(2);
        const secondTask = secondPage.render({
          canvas: secondCanvas.canvas,
          viewport: secondPage.getViewport({ scale: 1 }),
        });
        await secondTask.promise;
        const { fnArray, argsArray } = secondTask.getOperatorList();
        const [objId] = argsArray[fnArray.indexOf(OPS.paintImageXObject)];
        expect(secondPage.commonObjs.get(objId).reusedDecodedImage).toBeTrue();

        firstTask.onContinue = null;
        resume();
        await firstTask.promise;
        for (const canvas of [firstCanvas, secondCanvas]) {
          for (const x of [5, 15]) {
            expect(canvas.context.getImageData(x, 5, 1, 1).data).toEqual(
              new Uint8ClampedArray([255, 0, 0, 255])
            );
          }
        }
      } finally {
        await loadingTask.destroy();
        canvasFactory.destroy(firstCanvas);
        canvasFactory.destroy(secondCanvas);
      }
    });

    it("doesn't re-use the decoded images of a cleaned-up page (issue 11518)", async function () {
      if (isNodeJS) {
        pending("Node.js doesn't decode images into bitmaps.");
      }
      const loadingTask = getDocument(buildGetDocumentParams("issue11518.pdf"));
      const pdfDoc = await loadingTask.promise;
      const { canvasFactory } = pdfDoc;

      const renderPage = async pdfPage => {
        const viewport = pdfPage.getViewport({ scale: 1 });
        const canvasAndCtx = canvasFactory.create(
          viewport.width,
          viewport.height
        );
        const renderTask = pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport,
        });
        await renderTask.promise;
        canvasFactory.destroy(canvasAndCtx);

        const opList = renderTask.getOperatorList();
        const imgIndex = opList.fnArray.indexOf(OPS.paintImageXObject);
        return opList.argsArray[imgIndex][0];
      };

      const firstPage = await pdfDoc.getPage(1);
      await renderPage(firstPage);
      expect(firstPage.cleanup()).toBeTrue();

      const secondPage = await pdfDoc.getPage(2);
      const objId = await renderPage(secondPage);
      const imgData = secondPage.commonObjs.get(objId);
      expect(imgData.bitmap).toBeInstanceOf(ImageBitmap);
      expect(imgData.reusedDecodedImage).toBeUndefined();

      await loadingTask.destroy();
    });

    it("re-uses the downscaled copies of small repeated images (bug 1445735)", async function () {
      if (isNodeJS) {
        pending("Node.js doesn't decode images into bitmaps.");
      }
      // Enough different images to exceed the limit of the cache.
      const NUM_IMAGES = 300;
      const paint = (i, x, y, size) =>
        `q ${size} 0 0 ${size} ${x} ${y} cm /Im${i} Do Q 0 0 0 0 re f\n`;
      const pixels = Array.from({ length: 64 }, (_, i) =>
        (i * 4).toString(16).padStart(2, "0")
      )
        .join("")
        .repeat(64);

      const renderPage = async (contents, numImages) => {
        const imgIds = Array.from({ length: numImages }, (_, i) => 5 + i);
        const data = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            `/Resources << /XObject << ${imgIds.map((id, i) => `/Im${i} ${id} 0 R`).join(" ")} >> >> ` +
            "/Contents 4 0 R >>\nendobj\n",
          `4 0 obj\n<< /Length ${contents.length} >>\nstream\n${contents}endstream\nendobj\n`,
          ...imgIds.map(
            id =>
              `${id} 0 obj\n<< /Type /XObject /Subtype /Image /Width 64 ` +
              "/Height 64 /ColorSpace /DeviceGray /BitsPerComponent 8 " +
              `/Filter /ASCIIHexDecode /Length ${pixels.length + 1} >>\n` +
              `stream\n${pixels}>\nendstream\nendobj\n`
          ),
        ]);
        let created = 0,
          destroyed = 0;

        class CountingCanvasFactory extends DOMCanvasFactory {
          create(width, height) {
            created++;
            return super.create(width, height);
          }

          destroy(canvasAndContext) {
            destroyed++;
            super.destroy(canvasAndContext);
          }
        }
        const loadingTask = getDocument({
          data,
          CanvasFactory: CountingCanvasFactory,
          disableWorkerRendering: true,
        });
        const pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 100;
        await pdfPage.render({
          canvas,
          viewport: pdfPage.getViewport({ scale: 1 }),
        }).promise;

        const ctx = canvas.getContext("2d");
        const getPixels = (x, y, size) =>
          ctx.getImageData(x, 100 - y - size, size, size).data;
        await loadingTask.destroy();
        return { created, destroyed, getPixels };
      };
      const empty = await renderPage("0 0 0 0 re f\n", 1);
      const numCanvases = async (contents, numImages = 1) => {
        const result = await renderPage(contents, numImages);
        expect(result.destroyed - empty.destroyed)
          .withContext("Every canvas is released.")
          .toEqual(result.created - empty.created);
        return { ...result, count: result.created - empty.created };
      };

      const once = await numCanvases(paint(0, 0, 0, 10));
      expect(once.count).toBeGreaterThan(0);

      // Paint the same image alone, i.e. without re-use, and compare.
      const checkPixels = async (result, x, size) => {
        const alone = await renderPage(paint(0, x, 0, size), 1);
        expect(result.getPixels(x, 0, size))
          .withContext(`x: ${x}, size: ${size}`)
          .toEqual(alone.getPixels(x, 0, size));
      };

      const repeated = await numCanvases(
        [0, 20, 40, 60].map(x => paint(0, x, 0, 10)).join("")
      );
      expect(repeated.count).toEqual(once.count);
      for (const x of [0, 20, 40, 60]) {
        await checkPixels(repeated, x, 10);
      }

      // Another size isn't painted from the same copy.
      const mixed = await numCanvases(
        paint(0, 0, 0, 10) + paint(0, 20, 0, 30) + paint(0, 60, 0, 10)
      );
      await checkPixels(mixed, 20, 30);
      await checkPixels(mixed, 60, 10);

      // The first image is used all the time, hence it's kept, whereas the
      // second one is dropped once the limit is reached.
      let paintAll = "";
      for (let i = 0; i < NUM_IMAGES; i++) {
        paintAll += paint(i, 0, 0, 10) + paint(0, 20, 0, 10);
      }
      const all = await numCanvases(paintAll, NUM_IMAGES);
      expect(all.count).toEqual(NUM_IMAGES * once.count);
      const again = await numCanvases(
        paintAll + paint(0, 40, 0, 10) + paint(1, 60, 0, 10),
        NUM_IMAGES
      );
      expect(again.count).toEqual((NUM_IMAGES + 1) * once.count);
      await checkPixels(again, 40, 10);
      await checkPixels(again, 60, 10);
    });

    describe("imageOutputScale", function () {
      let loadingTask, pdfDoc;

      beforeEach(async function () {
        loadingTask = getDocument(
          buildGetDocumentParams("jpx_image_scale.pdf", {
            disableWorkerRendering: true,
          })
        );
        pdfDoc = await loadingTask.promise;
      });

      afterEach(async function () {
        await loadingTask.destroy();
      });

      async function renderPage(pageNumber, scale, params) {
        const pdfPage = await pdfDoc.getPage(pageNumber);
        const viewport = pdfPage.getViewport({ scale });
        const { width, height } = viewport;
        const { canvasFactory } = pdfDoc;
        const canvasAndCtx = canvasFactory.create(width, height);
        const renderTask = pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport,
          ...params,
        });
        await renderTask.promise;

        const { data } = canvasAndCtx.context.getImageData(0, 0, width, height);
        canvasFactory.destroy(canvasAndCtx);

        const { commonObjs, objs } = pdfPage;
        const { fnArray, argsArray } = renderTask.getOperatorList();
        const images = argsArray
          .filter((_, i) => fnArray[i] === OPS.paintImageXObject)
          .map(([id]) => (id.startsWith("g_") ? commonObjs : objs).get(id));
        return { data, widths: images.map(img => img.width) };
      }

      it("decodes JPX images at the resolution they're drawn at", async function () {
        // The image is 64 pixels wide, and painted 8 points wide.
        for (const [scale, params, width] of [
          [1, {}, 64],
          [1, { _imageOutputScale: 0 }, 64],
          [1, { _imageOutputScale: 1 }, 8],
          [1, { _imageOutputScale: 2 }, 16],
          [1.5, { _imageOutputScale: 1 }, 16],
          [8, { _imageOutputScale: 1 }, 64],
        ]) {
          const { widths } = await renderPage(1, scale, params);
          expect(widths)
            .withContext(`scale: ${scale}, ${JSON.stringify(params)}`)
            .toEqual([width]);

          const pdfPage = await pdfDoc.getPage(1);
          pdfPage.cleanup();
        }
      });

      it("always prints images at full size", async function () {
        const pdfPage = await pdfDoc.getPage(1);
        const spy = spyOn(
          pdfPage._transport.messageHandler,
          "sendWithStream"
        ).and.callThrough();

        const viewport = pdfPage.getViewport({ scale: 1 });
        for (const [intent, imageScale] of [
          ["display", 1],
          ["print", 0],
        ]) {
          const canvasAndCtx = pdfDoc.canvasFactory.create(
            viewport.width,
            viewport.height
          );
          await pdfPage.render({
            canvas: canvasAndCtx.canvas,
            viewport,
            intent,
            _imageOutputScale: 1,
          }).promise;
          pdfDoc.canvasFactory.destroy(canvasAndCtx);
          expect(spy.calls.mostRecent().args[1].imageScale)
            .withContext(intent)
            .toEqual(imageScale);
        }
      });

      it("only decodes the reduced images again when zooming in", async function () {
        const params = { _imageOutputScale: 1 };
        const pdfPage = await pdfDoc.getPage(1);
        const { messageHandler } = pdfPage._transport;
        const parseSpy = spyOn(
          messageHandler,
          "sendWithStream"
        ).and.callThrough();
        const decodeSpy = spyOn(
          messageHandler,
          "sendWithPromise"
        ).and.callThrough();

        for (const [scale, width, numDecodes] of [
          [1, 8, 0],
          [2, 64, 1],
          [8, 64, 1],
          [1, 64, 1],
        ]) {
          const { widths } = await renderPage(1, scale, params);
          expect(widths).withContext(`scale: ${scale}`).toEqual([width]);
          expect(
            decodeSpy.calls
              .allArgs()
              .filter(([name]) => name === "GetFullImage").length
          )
            .withContext(`scale: ${scale}`)
            .toEqual(numDecodes);
        }
        expect(parseSpy).toHaveBeenCalledTimes(1);

        const zoomedIn = await renderPage(1, 8, params);
        pdfPage.cleanup();
        const full = await renderPage(1, 8);
        expect(zoomedIn.data).toEqual(full.data);
      });

      it("zooms in while the first rendering is running, or after cancelling", async function () {
        const pdfPage = await pdfDoc.getPage(1);
        const full = await renderPage(1, 8);

        for (const cancel of ["none", "first", "second"]) {
          expect(pdfPage.cleanup()).withContext(cancel).toBeTrue();

          const canvases = [];
          const renderTasks = [1, 8].map(scale => {
            const viewport = pdfPage.getViewport({ scale });
            const canvasAndCtx = pdfDoc.canvasFactory.create(
              viewport.width,
              viewport.height
            );
            canvases.push(canvasAndCtx);
            return pdfPage.render({
              canvas: canvasAndCtx.canvas,
              viewport,
              _imageOutputScale: 1,
            });
          });
          for (const [i, name] of ["first", "second"].entries()) {
            if (cancel === name) {
              renderTasks[i].cancel();
            }
          }
          const results = await Promise.allSettled(
            renderTasks.map(renderTask => renderTask.promise)
          );
          for (const canvasAndCtx of canvases) {
            pdfDoc.canvasFactory.destroy(canvasAndCtx);
          }
          expect(results.map(({ status }) => status))
            .withContext(cancel)
            .toEqual([
              cancel === "first" ? "rejected" : "fulfilled",
              cancel === "second" ? "rejected" : "fulfilled",
            ]);

          const zoomedIn = await renderPage(1, 8, { _imageOutputScale: 1 });
          expect(zoomedIn.widths).withContext(cancel).toEqual([64]);
          expect(zoomedIn.data).withContext(cancel).toEqual(full.data);
        }
      });

      it("can clean-up the page while an image is decoded again", async function () {
        const pdfPage = await pdfDoc.getPage(1);
        await renderPage(1, 1, { _imageOutputScale: 1 });
        const decodeSpy = spyOn(
          pdfPage._transport.messageHandler,
          "sendWithPromise"
        ).and.callThrough();

        const viewport = pdfPage.getViewport({ scale: 8 });
        const canvasAndCtx = pdfDoc.canvasFactory.create(
          viewport.width,
          viewport.height
        );
        const renderTask = pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport,
          _imageOutputScale: 1,
        });
        renderTask.cancel();
        await expectAsync(renderTask.promise).toBeRejectedWithError(
          RenderingCancelledException
        );
        pdfDoc.canvasFactory.destroy(canvasAndCtx);
        expect(pdfPage.cleanup()).toBeFalse();
        expect(decodeSpy.calls.allArgs().map(([name]) => name)).toEqual([
          "GetFullImage",
        ]);
        await decodeSpy.calls.first().returnValue;
        // The clean-up runs in the next microtasks.
        await new Promise(resolve => {
          setTimeout(resolve, 0);
        });
        expect(Array.from(pdfPage.objs)).toEqual([]);
      });

      it("handles images painted at several sizes, and shared by pages", async function () {
        // The second page paints the image 8 and then 64 points wide.
        const params = { _imageOutputScale: 1 };
        expect((await renderPage(2, 1, params)).widths).toEqual([8, 64]);
        // The images shared by several pages are always decoded at full size.
        expect((await renderPage(1, 1, params)).widths).toEqual([64]);

        const zoomedIn = await renderPage(2, 8, params);
        expect(zoomedIn.widths).toEqual([64, 64]);
        const pdfPage = await pdfDoc.getPage(2);
        pdfPage.cleanup();
        const full = await renderPage(2, 8);
        expect(zoomedIn.data).toEqual(full.data);
      });

      it("replaces the images in the renderer worker", async function () {
        if (isNodeJS) {
          pending("Worker rendering is not supported in Node.js.");
        }
        const workerLoadingTask = getDocument(
          buildGetDocumentParams("jpx_image_scale.pdf")
        );
        const workerPdfDoc = await workerLoadingTask.promise;
        const pdfPage = await workerPdfDoc.getPage(1);
        const canvas = document.createElement("canvas");

        for (const scale of [1, 8]) {
          const viewport = pdfPage.getViewport({ scale });
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          const renderTask = pdfPage.render({
            canvas,
            viewport,
            _imageOutputScale: 1,
          });
          expect(renderTask.isWorkerRendering).toBeTrue();
          await renderTask.promise;

          const { fnArray, argsArray } = renderTask.getOperatorList();
          const [id] = argsArray[fnArray.indexOf(OPS.paintImageXObject)];
          expect(pdfPage.objs.get(id).width).toEqual(scale === 1 ? 8 : 64);
        }
        const { data } = canvas
          .getContext("2d")
          .getImageData(0, 0, canvas.width, canvas.height);
        const full = await renderPage(1, 8);
        expect(data).toEqual(full.data);

        await workerLoadingTask.destroy();
      });

      it("falls back to the full size when the reduced decoding fails", async function () {
        // The main header claims three decomposition levels, the tile has none.
        const reduced = await renderPage(3, 1, { _imageOutputScale: 1 });
        expect(reduced.widths).toEqual([64]);
        // The right half of the image is gray, and the page is white.
        expect(Array.from(reduced.data.subarray(60 * 72 * 4).slice(24, 28)))
          .withContext("The image must be painted.")
          .toEqual([100, 100, 100, 255]);

        const full = await renderPage(3, 1);
        expect(reduced.data).toEqual(full.data);
      });

      it("doesn't average palette indices or color keys", async function () {
        for (const [pageNumber, type] of [
          [4, "Indexed /ColorSpace"],
          [5, "palette in the JPX image"],
          [6, "color key /Mask"],
        ]) {
          const reduced = await renderPage(pageNumber, 1, {
            _imageOutputScale: 1,
          });
          expect(reduced.widths).withContext(type).toEqual([64]);

          const full = await renderPage(pageNumber, 1);
          expect(reduced.data).withContext(type).toEqual(full.data);
        }
      });
    });

    async function getFirstImage(filename, pageNumber, params) {
      const loadingTask = getDocument(buildGetDocumentParams(filename, params));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(pageNumber);
      const { fnArray, argsArray } = await pdfPage.getOperatorList();
      const [id] = argsArray[fnArray.indexOf(OPS.paintImageXObject)];
      const img = await new Promise(resolve => {
        pdfPage.objs.get(id, resolve);
      });
      await loadingTask.destroy();
      return img;
    }

    it("only reduces JPX images when it's needed and possible (issue 22853)", async function () {
      const filename = "issue22853.pdf";
      expect((await getFirstImage(filename, 1)).width).toEqual(4096);

      const canvasMaxAreaInBytes = 4 * 2 ** 20;
      expect(
        (await getFirstImage(filename, 1, { canvasMaxAreaInBytes })).width
      ).toEqual(1024);
      // This image has a single resolution level.
      expect(
        await getFirstImage(filename, 2, { canvasMaxAreaInBytes })
      ).not.toBeNull();
    });

    it("averages large JPEG images without a BMP copy (issue 22845)", async function () {
      if (isNodeJS) {
        pending("OffscreenCanvas is not supported in Node.js.");
      }
      const { bitmap, width, height } = await getFirstImage("cmykjpeg.pdf", 1, {
        canvasMaxAreaInBytes: 4 * 20000,
      });
      expect(bitmap).toBeInstanceOf(ImageBitmap);
      expect([width, height]).toEqual([100, 75]);
    });

    it("caches image resources at the document/page level, with corrupt images (issue 18042)", async function () {
      const { NUM_PAGES_THRESHOLD } = GlobalImageCache;

      const loadingTask = getDocument(buildGetDocumentParams("issue18042.pdf"));
      const pdfDoc = await loadingTask.promise;
      const { canvasFactory } = pdfDoc;
      let checkedGlobalDecodeFailed = false;

      for (let i = 1; i <= pdfDoc.numPages; i++) {
        const pdfPage = await pdfDoc.getPage(i);
        const viewport = pdfPage.getViewport({ scale: 1 });

        const canvasAndCtx = canvasFactory.create(
          viewport.width,
          viewport.height
        );
        const renderTask = pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport,
        });

        await renderTask.promise;
        const opList = renderTask.getOperatorList();
        // The canvas is no longer necessary, since we only care about
        // the image-data below.
        canvasFactory.destroy(canvasAndCtx);

        const { commonObjs, objs } = pdfPage;
        const imgIndex = opList.fnArray.indexOf(OPS.paintImageXObject);
        const [objId] = opList.argsArray[imgIndex];

        if (i < NUM_PAGES_THRESHOLD) {
          expect(objId).toEqual(`img_p${i - 1}_1`);

          expect(objs.has(objId)).toBeTrue();
          expect(commonObjs.has(objId)).toBeFalse();
        } else {
          expect(objId).toEqual(
            `g_${loadingTask.docId}_img_p${NUM_PAGES_THRESHOLD - 1}_1`
          );

          expect(objs.has(objId)).toBeFalse();
          expect(commonObjs.has(objId)).toBeTrue();
        }

        // Ensure that the actual image data is identical for all pages.
        const objsPool = i >= NUM_PAGES_THRESHOLD ? commonObjs : objs;
        const imgData = objsPool.get(objId);

        expect(imgData).toBeNull();

        if (i === NUM_PAGES_THRESHOLD) {
          checkedGlobalDecodeFailed = true;
        }
      }
      expect(checkedGlobalDecodeFailed).toBeTrue();

      await loadingTask.destroy();
    });

    it("render for printing, with `printAnnotationStorage` set", async function () {
      async function getPrintData(printAnnotationStorage = null) {
        const canvasAndCtx = canvasFactory.create(
          viewport.width,
          viewport.height
        );
        const renderTask = pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport,
          intent: "print",
          annotationMode: AnnotationMode.ENABLE_STORAGE,
          printAnnotationStorage,
        });

        await renderTask.promise;
        expect(renderTask.separateAnnots).toBeFalse();
        expect(renderTask.getOperatorList().bboxes).toBeNull();

        const printData = canvasAndCtx.canvas.toDataURL();
        canvasFactory.destroy(canvasAndCtx);

        return printData;
      }

      const loadingTask = getDocument(
        buildGetDocumentParams("annotation-tx.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const { canvasFactory } = pdfDoc;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });

      // Update the contents of the form-field.
      const { annotationStorage } = pdfDoc;
      annotationStorage.setValue("22R", { value: "Hello World" });

      // Render for printing, with default parameters.
      const printOriginalData = await getPrintData();

      // Get the *frozen* print-storage for use during printing.
      const printAnnotationStorage = annotationStorage.print;
      // Update the contents of the form-field again.
      annotationStorage.setValue("22R", { value: "Printing again..." });

      const { hash: annotationHash } = annotationStorage.serializable;
      const { hash: printAnnotationHash } = printAnnotationStorage.serializable;
      // Sanity check to ensure that the print-storage didn't change,
      // after the form-field was updated.
      expect(printAnnotationHash).not.toEqual(annotationHash);

      // Render for printing again, after updating the form-field,
      // with default parameters.
      const printAgainData = await getPrintData();

      // Render for printing again, after updating the form-field,
      // with `printAnnotationStorage` set.
      const printStorageData = await getPrintData(printAnnotationStorage);

      // Ensure that printing again, with default parameters,
      // actually uses the "new" form-field data.
      expect(printAgainData).not.toEqual(printOriginalData);
      // Finally ensure that printing, with `printAnnotationStorage` set,
      // still uses the "previous" form-field data.
      expect(printStorageData).toEqual(printOriginalData);

      await loadingTask.destroy();
    });

    it("should work with the legacy canvasContext parameter", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });

      const { canvasFactory } = pdfDoc;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = pdfPage.render({
        canvasContext: canvasAndCtx.context,
        viewport,
      });
      expect(renderTask).toBeInstanceOf(RenderTask);

      await renderTask.promise;
      expect(
        canvasAndCtx.context
          .getImageData(0, 0, viewport.width, viewport.height)
          .data.some(channel => channel !== 0)
      ).toBeTrue();

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("should render with operationsFilter", async function () {
      const BLACK = FeatureTest.isLittleEndian ? 0xff000000 : 0x000000ff,
        WHITE = 0xffffffff;

      const loadingTask = getDocument(buildGetDocumentParams("clippath.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });

      const { canvasFactory } = pdfDoc;

      // Normal rendering.
      const canvasAndCtx1 = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask1 = pdfPage.render({
        canvasContext: canvasAndCtx1.context,
        viewport,
      });
      expect(renderTask1).toBeInstanceOf(RenderTask);

      await renderTask1.promise;
      const uint32Img1 = new Uint32Array(
        canvasAndCtx1.context.getImageData(
          0,
          0,
          viewport.width,
          viewport.height
        ).data.buffer
      );
      // The page should render with a black rectangle on a white background.
      const numPixels = { black: 0, white: 0, other: 0 };
      uint32Img1.forEach(p => {
        switch (p) {
          case BLACK:
            numPixels.black++;
            break;
          case WHITE:
            numPixels.white++;
            break;
          default:
            numPixels.other++;
        }
      });
      expect(numPixels).toEqual({ black: 7200, white: 12800, other: 0 });
      canvasFactory.destroy(canvasAndCtx1);

      // operationsFilter rendering, skipping all path-rendering operators.
      const canvasAndCtx2 = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask2 = pdfPage.render({
        canvasContext: canvasAndCtx2.context,
        viewport,
        operationsFilter: (i, operatorList) =>
          operatorList.fnArray[i] !== OPS.constructPath,
      });
      expect(renderTask2).toBeInstanceOf(RenderTask);

      await renderTask2.promise;
      const uint32Img2 = new Uint32Array(
        canvasAndCtx2.context.getImageData(
          0,
          0,
          viewport.width,
          viewport.height
        ).data.buffer
      );
      // The page should render completely white.
      expect(uint32Img2.every(p => p === WHITE)).toBeTrue();
      canvasFactory.destroy(canvasAndCtx2);

      await loadingTask.destroy();
    });

    async function expectFilteredCropMatches(data, rect) {
      const [x, y, right, bottom] = rect;
      const loadingTask = getDocument({ data });
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const { canvasFactory } = pdfDoc;
      const width = right - x;
      const height = bottom - y;
      const canvasAndCtx = canvasFactory.create(width, height);
      const { canvas, context } = canvasAndCtx;
      const params = {
        canvas,
        viewport,
        transform: [1, 0, 0, 1, -x, -y],
        recordOperations: true,
      };
      try {
        await pdfPage.render(params).promise;
        const pixels = context.getImageData(0, 0, width, height).data;
        expect(pixels.some(channel => channel !== 255)).toBeTrue();

        const operationsFilter = pdfPage
          ._getOperatorBBoxes()
          .getFilter(viewport, rect);
        await pdfPage.render({ ...params, operationsFilter }).promise;
        expect(context.getImageData(0, 0, width, height).data).toEqual(pixels);
      } finally {
        canvasFactory.destroy(canvasAndCtx);
        await loadingTask.destroy();
      }
    }

    it("keeps skewed hairline caps in filtered renders", async function () {
      const data = buildSinglePagePdf(
        "/MediaBox [0 0 200 200] /Contents 4 0 R",
        [streamObject("q 1 0 1 0.01 100 100 cm 0 w 2 J 0 0 m 40 0 l S Q")]
      );
      await expectFilteredCropMatches(data, [55, 90, 90, 110]);
    });

    it("keeps browser-shaped fallback text in filtered renders", async function () {
      const name = "InvalidPDFjsFont_sans-serif_1";
      const data = buildPdfWithFont(
        `BT /F1 20 Tf 20 110 Td <${"0041".repeat(20)}> Tj ET`,
        [
          `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H ` +
            "/ToUnicode /Identity-H /DescendantFonts [6 0 R] >>",
          `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /${name} ` +
            "/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> " +
            "/FontDescriptor 7 0 R /DW 1000 /W [65 [50]] >>",
          `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [0 0 0 0] ` +
            "/ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>",
        ]
      );
      await expectFilteredCropMatches(data, [90, 65, 150, 105]);
    });

    it("re-uses the operator list in the renderer worker", async function () {
      if (isNodeJS) {
        pending("Worker rendering is not supported in Node.js.");
      }
      const BLACK = FeatureTest.isLittleEndian ? 0xff000000 : 0x000000ff,
        WHITE = 0xffffffff;

      const loadingTask = getDocument(buildGetDocumentParams("clippath.pdf"));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const { canvasFactory } = pdfDoc;

      const { rendererWorker } = pdfDoc._transport;
      await rendererWorker.promise;
      const { messageHandler } = rendererWorker;
      spyOn(messageHandler, "send").and.callThrough();
      const countSentOperators = () =>
        messageHandler.send.calls
          .allArgs()
          .filter(([action]) => action === "AppendOperatorList")
          .reduce((count, [, { fnArray }]) => count + fnArray.length, 0);

      const render = async operationsFilter => {
        const canvasAndCtx = canvasFactory.create(
          viewport.width,
          viewport.height
        );
        const renderTask = pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport,
          operationsFilter,
        });
        expect(renderTask.isWorkerRendering).toBeTrue();
        await renderTask.promise;

        const numPixels = { black: 0, white: 0, other: 0 };
        for (const p of new Uint32Array(
          canvasAndCtx.context.getImageData(
            0,
            0,
            viewport.width,
            viewport.height
          ).data.buffer
        )) {
          if (p === BLACK) {
            numPixels.black++;
          } else if (p === WHITE) {
            numPixels.white++;
          } else {
            numPixels.other++;
          }
        }
        canvasFactory.destroy(canvasAndCtx);
        return { numPixels, operatorList: renderTask.getOperatorList() };
      };
      const NORMAL = { black: 7200, white: 12800, other: 0 },
        FILTERED = { black: 0, white: 20000, other: 0 };
      const skipPaths = (i, operatorList) =>
        operatorList.fnArray[i] !== OPS.constructPath;

      const first = await render();
      expect(first.numPixels).toEqual(NORMAL);
      const { length } = first.operatorList.fnArray;
      expect(countSentOperators()).toEqual(length);

      // Concurrent filtered and unfiltered renders reuse the cached operators.
      const [filtered, normal] = await Promise.all([
        render(skipPaths),
        render(),
      ]);
      expect(filtered.numPixels).toEqual(FILTERED);
      expect(normal.numPixels).toEqual(NORMAL);
      expect(countSentOperators()).toEqual(length);

      // Page cleanup clears the worker's operator cache.
      expect(pdfPage.cleanup()).toBeTrue();
      expect((await render()).numPixels).toEqual(NORMAL);
      expect(countSentOperators()).toEqual(2 * length);

      await loadingTask.destroy();
    });

    it("should Wasm-decode images if multiple PDFs are parsed in parallel in one worker (issue 22131)", async function () {
      const BLACK = FeatureTest.isLittleEndian ? 0xff000000 : 0x000000ff,
        WHITE = 0xffffffff;

      async function renderPage(pdfDoc, noOtherPixels = false) {
        const pdfPage = await pdfDoc.getPage(1);
        const viewport = pdfPage.getViewport({ scale: 1 });

        const { canvasFactory } = pdfDoc;

        const canvasAndCtx = canvasFactory.create(
          viewport.width,
          viewport.height
        );
        const renderTask = pdfPage.render({
          canvas: canvasAndCtx.canvas,
          viewport,
        });
        expect(renderTask).toBeInstanceOf(RenderTask);

        await renderTask.promise;

        const numPixels = { black: 0, white: 0, other: 0 };
        for (const p of new Uint32Array(
          canvasAndCtx.context.getImageData(
            0,
            0,
            viewport.width,
            viewport.height
          ).data.buffer
        )) {
          if (p === BLACK) {
            numPixels.black++;
          } else if (p === WHITE) {
            numPixels.white++;
          } else {
            numPixels.other++;
          }
        }
        expect(numPixels.black).toBeGreaterThan(1000);
        expect(numPixels.white).toBeGreaterThan(5000);
        if (noOtherPixels) {
          expect(numPixels.other).toEqual(0);
        } else {
          expect(numPixels.other).toBeGreaterThan(1000);
        }

        canvasFactory.destroy(canvasAndCtx);
      }

      // We need to re-use a single worker for both documents,
      // and set `useWorkerFetch = false`, to trigger the bug.
      const worker = isNodeJS ? null : new PDFWorker();

      // PDF document with a JPEG 2000 image, triggering Wasm-decoding.
      const loadingTask1 = getDocument(
        buildGetDocumentParams("issue19326.pdf", {
          useWorkerFetch: false,
          worker,
        })
      );
      const pdfDoc1 = await loadingTask1.promise;
      await pdfDoc1.getDownloadInfo();

      // PDF document without any images, but with path-rendering.
      const loadingTask2 = getDocument(
        buildGetDocumentParams("clippath.pdf", {
          useWasm: false,
          useWorkerFetch: false,
          wasmUrl: null,
          worker,
        })
      );
      const pdfDoc2 = await loadingTask2.promise;
      await pdfDoc2.getDownloadInfo();

      await renderPage(pdfDoc2, /* noOtherPixels = */ true);
      await loadingTask2.destroy();

      await renderPage(pdfDoc1, /* noOtherPixels = */ false);
      await loadingTask1.destroy();
    });

    it("should Wasm-decode images after extracting pages from PDF data, if multiple PDFs are parsed in one worker (PR 22186)", async function () {
      if (isNodeJS) {
        // Fake workers can reuse Wasm bytes cached by earlier tests.
        pending("Worker is not supported in Node.js.");
      }
      // Share a worker and fetch Wasm through document message handlers.
      const worker = new PDFWorker();

      // This PDF contains a JPEG 2000 image.
      const loadingTask1 = getDocument(
        buildGetDocumentParams("issue19326.pdf", {
          useWorkerFetch: false,
          worker,
        })
      );
      const pdfDoc1 = await loadingTask1.promise;

      const loadingTask2 = getDocument(
        buildGetDocumentParams("clippath.pdf", {
          useWorkerFetch: false,
          worker,
        })
      );
      const pdfDoc2 = await loadingTask2.promise;

      // Temporary extraction managers share their parent document's handler.
      // Terminating them must preserve the parent's handler.
      const pdfData = await DefaultFileReaderFactory.fetch({
        path: TEST_PDFS_PATH + "doc_1_3_pages.pdf",
      });
      for (const pdfDoc of [pdfDoc1, pdfDoc2]) {
        const data = await pdfDoc.extractPages([{ document: pdfData }]);
        expect(data.length).toBeGreaterThan(0);
      }
      await loadingTask2.destroy();

      // Check the Wasm request reaches pdfDoc1; JS fallback can hide failures.
      const fetchSpy = spyOn(
        pdfDoc1._transport.binaryDataFactory,
        "fetch"
      ).and.callThrough();

      const pdfPage = await pdfDoc1.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const { canvasFactory } = pdfDoc1;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = pdfPage.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      await renderTask.promise;

      expect(fetchSpy).toHaveBeenCalledWith({
        kind: "wasmUrl",
        filename: "openjpeg.wasm",
      });

      // The decoded image contributes pixels other than black and white.
      const BLACK = FeatureTest.isLittleEndian ? 0xff000000 : 0x000000ff,
        WHITE = 0xffffffff;
      let numOtherPixels = 0;
      for (const p of new Uint32Array(
        canvasAndCtx.context.getImageData(0, 0, viewport.width, viewport.height)
          .data.buffer
      )) {
        if (p !== BLACK && p !== WHITE) {
          numOtherPixels++;
        }
      }
      expect(numOtherPixels).toBeGreaterThan(1000);

      canvasFactory.destroy(canvasAndCtx);
      await loadingTask1.destroy();
      worker.destroy();
    });
  });

  describe("pageColors", function () {
    const pageColors = { background: "#1e1e1e", foreground: "#e6e6e6" };

    async function renderPage(filename, colors) {
      const loadingTask = getDocument(buildGetDocumentParams(filename));
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const canvasAndCtx = pdfDoc.canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const { canvas, context } = canvasAndCtx;
      await pdfPage.render({ canvas, viewport, pageColors: colors }).promise;
      const { data, width } = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height
      );
      pdfDoc.canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
      return {
        data,
        getColor(x, y) {
          const i = 4 * (y * width + x);
          return Array.from(data.subarray(i, i + 3));
        },
      };
    }

    beforeEach(function () {
      if (isNodeJS || !FeatureTest.isCanvasFilterSupported) {
        pending("The canvas filters aren't supported.");
      }
    });

    it("keeps the colors of the pictures with `_keepImages` (issue 17826)", async function () {
      const normal = await renderPage("issue17826.pdf", null);
      const all = await renderPage("issue17826.pdf", pageColors);
      const kept = await renderPage("issue17826.pdf", {
        ...pageColors,
        _keepImages: true,
      });

      // A picture, one with a clip, and one in a transparency group.
      for (const [x, y] of [
        [100, 100],
        [225, 135],
        [230, 250],
      ]) {
        const color = normal.getColor(x, y);
        expect(new Set(color).size).toBeGreaterThan(1);
        expect(kept.getColor(x, y)).toEqual(color);
        expect(new Set(all.getColor(x, y)).size).toEqual(1);
      }
      // The background, and the hidden parts of the clipped pictures.
      for (const [x, y] of [
        [390, 10],
        [190, 170],
        [275, 210],
      ]) {
        expect(normal.getColor(x, y)).toEqual([255, 255, 255]);
        expect(kept.getColor(x, y)).toEqual([0x1e, 0x1e, 0x1e]);
      }
      // An image mask is painted with the color of the text.
      expect(normal.getColor(80, 210)).toEqual([0, 0, 0]);
      expect(kept.getColor(80, 210)).toEqual([0xe6, 0xe6, 0xe6]);
    });

    it("applies the colors once when a finished rendering is cancelled", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("empty.pdf", { disableWorkerRendering: true })
      );
      const pdfDoc = await loadingTask.promise;
      const pdfPage = await pdfDoc.getPage(1);
      const canvasAndCtx = pdfDoc.canvasFactory.create(100, 100);
      const { canvas, context } = canvasAndCtx;
      const renderTask = pdfPage.render({
        canvas,
        viewport: pdfPage.getViewport({ scale: 1 }),
        pageColors: { background: "#000000", foreground: "#ffffff" },
      });
      await renderTask.promise;
      renderTask.cancel();
      expect(Array.from(context.getImageData(50, 50, 1, 1).data)).toEqual([
        0, 0, 0, 255,
      ]);
      pdfDoc.canvasFactory.destroy(canvasAndCtx);
      await loadingTask.destroy();
    });

    it("only keeps the filters of the colors in a clean-up", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
      const { filterFactory } = await loadingTask.promise;
      const map = Uint8Array.from({ length: 256 }, (_, i) => 255 - i);
      const getFilter = url =>
        document.getElementById(url.slice(url.indexOf("#") + 1, -1));

      const color = filterFactory.addHCMFilter("#ffffff", "#000000");
      const transfer = filterFactory.addFilter([map]);
      expect(getFilter(transfer)).not.toBeNull();
      filterFactory.destroy(/* keepHCM = */ true);
      expect(getFilter(color)).not.toBeNull();
      expect(getFilter(transfer)).toBeNull();
      expect(getFilter(filterFactory.addFilter([map]))).not.toBeNull();

      await loadingTask.destroy();
      expect(getFilter(color)).toBeNull();
    });

    it("changes the colors of a scan with `_keepImages`", async function () {
      const all = await renderPage("perf_images_scan_gray.pdf", pageColors);
      const kept = await renderPage("perf_images_scan_gray.pdf", {
        ...pageColors,
        _keepImages: true,
      });
      expect(all.getColor(5, 5)).toEqual([0x1e, 0x1e, 0x1e]);
      expect(kept.data).toEqual(all.data);
    });
  });

  describe("Multiple `getDocument` instances", function () {
    // Regression test for https://github.com/mozilla/pdf.js/issues/6205
    // A PDF using the Helvetica font.
    const pdf1 = tracemonkeyGetDocumentParams;
    // A PDF using the Times font.
    const pdf2 = buildGetDocumentParams("TAMReview.pdf");
    // A PDF using the Arial font.
    const pdf3 = buildGetDocumentParams("issue6068.pdf");
    const loadingTasks = [];

    // Render the first page of the given PDF file.
    // Fulfills the promise with the base64-encoded version of the PDF.
    async function renderPDF(filename) {
      const loadingTask = getDocument(filename);
      loadingTasks.push(loadingTask);
      const pdf = await loadingTask.promise;
      const page = await pdf.getPage(1);
      const viewport = page.getViewport({ scale: 1.2 });
      expect(viewport).toBeInstanceOf(PageViewport);

      const { canvasFactory } = pdf;
      const canvasAndCtx = canvasFactory.create(
        viewport.width,
        viewport.height
      );
      const renderTask = page.render({
        canvas: canvasAndCtx.canvas,
        viewport,
      });
      await renderTask.promise;
      expect(renderTask.separateAnnots).toBeFalse();

      const data = canvasAndCtx.canvas.toDataURL();
      canvasFactory.destroy(canvasAndCtx);
      return data;
    }

    afterEach(async function () {
      // Issue 6205 reported an issue with font rendering, so clear the loaded
      // fonts so that we can see whether loading PDFs in parallel does not
      // cause any issues with the rendered fonts.
      const destroyPromises = loadingTasks.map(loadingTask =>
        loadingTask.destroy()
      );
      await Promise.all(destroyPromises);
    });

    it("should correctly render PDFs in parallel", async function () {
      let baseline1, baseline2, baseline3;
      const promiseDone = renderPDF(pdf1)
        .then(function (data1) {
          baseline1 = data1;
          return renderPDF(pdf2);
        })
        .then(function (data2) {
          baseline2 = data2;
          return renderPDF(pdf3);
        })
        .then(function (data3) {
          baseline3 = data3;
          return Promise.all([
            renderPDF(pdf1),
            renderPDF(pdf2),
            renderPDF(pdf3),
          ]);
        })
        .then(function (dataUrls) {
          expect(dataUrls[0]).toEqual(baseline1);
          expect(dataUrls[1]).toEqual(baseline2);
          expect(dataUrls[2]).toEqual(baseline3);
          return true;
        });

      await promiseDone;
    });
  });

  describe("PDFDataRangeTransport", function () {
    async function streamDelay() {
      return new Promise(resolve => {
        setTimeout(resolve, 100);
      });
    }
    let dataPromise;

    beforeAll(function () {
      dataPromise = DefaultFileReaderFactory.fetch({
        path: TEST_PDFS_PATH + tracemonkeyFileName,
      });
    });

    afterAll(function () {
      dataPromise = null;
    });

    it("should fetch document info and page using only ranges", async function () {
      const initialDataLength = 80000; // Larger than `rangeChunkSize`, since otherwise it's pretty pointless.
      const subArrays = [];
      let initialProgress = null;
      let fetches = 0;

      const data = await dataPromise;
      const dataLength = data.length;
      const initialData = new Uint8Array(data.subarray(0, initialDataLength));
      subArrays.push(initialData);

      const transport = new PDFDataRangeTransport(
        dataLength,
        initialData,
        /* progressiveDone = */ undefined,
        /* contentDispositionFilename = */ "aaa.pdf"
      );
      transport.requestDataRange = (begin, end) => {
        fetches++;
        waitSome(() => {
          const chunk = new Uint8Array(data.subarray(begin, end));
          subArrays.push(chunk);

          transport.onDataRange(begin, chunk);
        });
      };

      const loadingTask = getDocument({
        range: transport,
        rangeChunkSize: 65536,
      });
      loadingTask.onProgress = evt => {
        initialProgress = evt;
        loadingTask.onProgress = null;
      };

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(14);

      const pdfPage = await pdfDocument.getPage(10);
      expect(pdfPage.rotate).toEqual(0);

      const { contentDispositionFilename, contentLength } =
        await pdfDocument.getMetadata();
      expect(contentDispositionFilename).toEqual("aaa.pdf");
      expect(contentLength).toEqual(dataLength);

      expect(fetches).toEqual(5);

      expect(initialProgress).toEqual({
        loaded: initialDataLength,
        total: dataLength,
        percent: 8,
      });

      // Check that the TypedArrays were transferred.
      for (const array of subArrays) {
        expect(array.length).toEqual(0);
      }

      await loadingTask.destroy();
    });

    it("should fetch document info and page using only streaming", async function () {
      const initialDataLength = 80000; // Larger than `rangeChunkSize`, since otherwise it's pretty pointless.
      const subArrays = [];
      let initialProgress = null;
      let fetches = 0;

      const data = await dataPromise;
      const dataLength = data.length;
      const initialData = new Uint8Array(data.subarray(0, initialDataLength));
      subArrays.push(initialData);

      const transport = new PDFDataRangeTransport(
        dataLength,
        initialData,
        /* progressiveDone = */ undefined,
        /* contentDispositionFilename = */ "BBB.PDF"
      );
      transport.requestDataRange = (begin, end) => {
        fetches++; // There should be no range requests, since `disableRange` is used.
      };
      async function streamAllData() {
        const streamChunkSize = 131072;
        let pos = initialDataLength;

        while (pos < dataLength) {
          const begin = pos,
            end = Math.min(pos + streamChunkSize, dataLength);
          pos = end;

          const chunk = new Uint8Array(data.subarray(begin, end));
          subArrays.push(chunk);

          transport.onDataProgressiveRead(chunk);
          await streamDelay();
        }
        transport.onDataProgressiveDone();
      }
      streamAllData();

      const loadingTask = getDocument({
        range: transport,
        rangeChunkSize: 65536,
        disableRange: true,
      });
      loadingTask.onProgress = evt => {
        initialProgress = evt;
        loadingTask.onProgress = null;
      };

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(14);

      const pdfPage = await pdfDocument.getPage(10);
      expect(pdfPage.rotate).toEqual(0);

      const { contentDispositionFilename, contentLength } =
        await pdfDocument.getMetadata();
      expect(contentDispositionFilename).toEqual("BBB.PDF");
      expect(contentLength).toEqual(dataLength);

      expect(fetches).toEqual(0);

      expect(initialProgress.loaded).toBeGreaterThan(initialDataLength);
      expect(initialProgress.total).toEqual(dataLength);
      expect(initialProgress.percent).toBeGreaterThan(8);

      // Check that the TypedArrays were transferred.
      for (const array of subArrays) {
        expect(array.length).toEqual(0);
      }

      await loadingTask.destroy();
    });

    it("should fetch document info and page using ranges and streaming", async function () {
      const initialDataLength = 80000; // Larger than `rangeChunkSize`, since otherwise it's pretty pointless.
      const subArrays = [];
      let initialProgress = null;
      let fetches = 0;

      const data = await dataPromise;
      const dataLength = data.length;
      const initialData = new Uint8Array(data.subarray(0, initialDataLength));
      subArrays.push(initialData);

      const transport = new PDFDataRangeTransport(
        dataLength,
        initialData,
        /* progressiveDone = */ undefined,
        /* contentDispositionFilename = */ ""
      );
      transport.requestDataRange = (begin, end) => {
        fetches++;
        waitSome(() => {
          const chunk = new Uint8Array(data.subarray(begin, end));
          subArrays.push(chunk);

          transport.onDataRange(begin, chunk);
        });
      };
      async function streamPartialData() {
        const MAX_CHUNKS = 2;
        let numChunks = 0;
        const streamChunkSize = 131072;
        let pos = initialDataLength;

        while (pos < dataLength) {
          const begin = pos,
            end = Math.min(pos + streamChunkSize, dataLength);
          pos = end;

          const chunk = new Uint8Array(data.subarray(begin, end));
          subArrays.push(chunk);

          transport.onDataProgressiveRead(chunk);
          if (++numChunks >= MAX_CHUNKS) {
            break;
          }
          await streamDelay();
        }
      }
      streamPartialData();

      const loadingTask = getDocument({
        range: transport,
        rangeChunkSize: 65536,
      });
      loadingTask.onProgress = evt => {
        initialProgress = evt;
        loadingTask.onProgress = null;
      };

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(14);

      const pdfPage = await pdfDocument.getPage(10);
      expect(pdfPage.rotate).toEqual(0);

      const { contentDispositionFilename, contentLength } =
        await pdfDocument.getMetadata();
      expect(contentDispositionFilename).toBeNull();
      expect(contentLength).toEqual(dataLength);

      expect(fetches).toEqual(3);

      expect(initialProgress.loaded).toBeGreaterThan(initialDataLength);
      expect(initialProgress.total).toEqual(dataLength);
      expect(initialProgress.percent).toBeGreaterThan(8);

      // Check that the TypedArrays were transferred.
      for (const array of subArrays) {
        expect(array.length).toEqual(0);
      }

      await loadingTask.destroy();
    });

    it("should fetch document info and page, without ranges, using complete initialData", async function () {
      const subArrays = [];
      let initialProgress = null;
      let fetches = 0;

      const data = await dataPromise;
      const dataLength = data.length;
      const initialData = new Uint8Array(data);
      subArrays.push(initialData);

      const transport = new PDFDataRangeTransport(
        dataLength,
        initialData,
        /* progressiveDone = */ true,
        /* contentDispositionFilename = */ "pdf.txt"
      );
      transport.requestDataRange = (begin, end) => {
        fetches++; // There should be no range requests, since `initialData` is complete.
      };

      const loadingTask = getDocument({
        range: transport,
        rangeChunkSize: 65536,
      });
      loadingTask.onProgress = evt => {
        initialProgress = evt;
        loadingTask.onProgress = null;
      };

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(14);

      const pdfPage = await pdfDocument.getPage(10);
      expect(pdfPage.rotate).toEqual(0);

      const { contentDispositionFilename, contentLength } =
        await pdfDocument.getMetadata();
      expect(contentDispositionFilename).toBeNull();
      expect(contentLength).toEqual(dataLength);

      expect(fetches).toEqual(0);

      expect(initialProgress).toEqual({
        loaded: dataLength,
        total: dataLength,
        percent: 100,
      });

      // Check that the TypedArrays were transferred.
      for (const array of subArrays) {
        expect(array.length).toEqual(0);
      }

      await loadingTask.destroy();
    });

    it("should destroy document during a hanging range request (issue 22051)", async function () {
      const initialDataLength = 80000; // Larger than `rangeChunkSize`, since otherwise it's pretty pointless.
      const subArrays = [];
      let fetches = 0;

      const data = await dataPromise;
      const dataLength = data.length;
      const initialData = new Uint8Array(data.subarray(0, initialDataLength));
      subArrays.push(initialData);

      const transport = new PDFDataRangeTransport(
        dataLength,
        initialData,
        /* progressiveDone = */ undefined,
        /* contentDispositionFilename = */ "aaa.pdf"
      );
      transport.requestDataRange = async (begin, end) => {
        fetches++;
        if (fetches > 3) {
          await loadingTask.destroy();
          return;
        }
        waitSome(() => {
          const chunk = new Uint8Array(data.subarray(begin, end));
          subArrays.push(chunk);

          transport.onDataRange(begin, chunk);
        });
      };

      const loadingTask = getDocument({
        range: transport,
        rangeChunkSize: 65536,
      });

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(14);

      await expectAsync(pdfDocument.getPage(10)).toBeRejectedWithError(
        AbortException,
        "Worker was terminated."
      );

      expect(fetches).toEqual(4);
    });

    it("destroys a document which is loading without an unhandled rejection", async function () {
      if (isNodeJS) {
        pending("Uses the events of a browser.");
      }
      const reasons = [];
      const onRejection = event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        reasons.push(event.reason);
      };
      window.addEventListener("unhandledrejection", onRejection, true);

      // Run the worker here, to get its rejections.
      const { port1, port2 } = new MessageChannel();
      WorkerMessageHandler.setup(
        new MessageHandler("worker", "main", port2),
        port2
      );
      port1.start();
      port2.start();
      const worker = new PDFWorker({ port: port1 });

      const data = await dataPromise;
      const transport = new PDFDataRangeTransport(
        data.length,
        new Uint8Array(data.subarray(0, 1024))
      );
      const { promise, resolve: rangeRequested } = Promise.withResolvers();
      transport.requestDataRange = rangeRequested;
      const loadingTask = getDocument({ range: transport, worker });
      await promise;
      await loadingTask.destroy();
      worker.destroy();
      port1.close();
      port2.close();

      await new Promise(resolve => {
        setTimeout(resolve, 20);
      });
      window.removeEventListener("unhandledrejection", onRejection, true);
      expect(reasons).toEqual([]);
    });

    it("reads a DataView and shared memory", async function () {
      const data = await dataPromise;
      const { buffer: shared } = new WebAssembly.Memory({
        initial: 2,
        maximum: 2,
        shared: true,
      });
      const toView = bytes => {
        const copy = new Uint8Array(bytes.length + 10);
        copy.set(bytes, 5);
        return new DataView(copy.buffer, 5, bytes.length);
      };
      const toShared = bytes => {
        const copy = new Uint8Array(shared, 0, bytes.length);
        copy.set(bytes);
        return copy;
      };

      for (const convert of [toView, toShared]) {
        const transport = new PDFDataRangeTransport(
          data.length,
          convert(data.subarray(0, 80000))
        );
        transport.requestDataRange = (begin, end) => {
          waitSome(() => {
            transport.onDataRange(begin, convert(data.subarray(begin, end)));
          });
        };
        const loadingTask = getDocument({
          range: transport,
          rangeChunkSize: 65536,
          disableAutoFetch: true,
          disableStream: true,
        });
        const pdfDocument = await loadingTask.promise;
        const page = await pdfDocument.getPage(10);
        expect(page.rotate).withContext(convert.name).toEqual(0);
        await loadingTask.destroy();
      }
    });

    it("ignores the data which arrives after the document is destroyed", async function () {
      const data = await dataPromise;
      const transport = new PDFDataRangeTransport(
        data.length,
        new Uint8Array(data.subarray(0, 80000))
      );
      const { promise, resolve } = Promise.withResolvers();
      let loaded = false;
      transport.requestDataRange = (begin, end) => {
        if (loaded) {
          resolve(begin);
          return;
        }
        waitSome(() => {
          transport.onDataRange(
            begin,
            new Uint8Array(data.subarray(begin, end))
          );
        });
      };

      const loadingTask = getDocument({
        range: transport,
        rangeChunkSize: 65536,
        disableAutoFetch: true,
        disableStream: true,
      });
      const pdfDoc = await loadingTask.promise;
      loaded = true;
      pdfDoc.getPage(10).catch(() => {});
      const begin = await promise;
      await loadingTask.destroy();

      expect(() =>
        transport.onDataRange(begin, new Uint8Array(65536))
      ).not.toThrow();
    });

    it("should destroy document during a pending range request, with auto-fetching enabled", async function () {
      const initialDataLength = 80000; // Larger than `rangeChunkSize`, since otherwise it's pretty pointless.
      const subArrays = [];
      let fetches = 0;
      const abortCapability = Promise.withResolvers();
      let loaded = false;

      const data = await dataPromise;
      const dataLength = data.length;
      const initialData = new Uint8Array(data.subarray(0, initialDataLength));
      subArrays.push(initialData);

      const transport = new PDFDataRangeTransport(
        dataLength,
        initialData,
        /* progressiveDone = */ undefined,
        /* contentDispositionFilename = */ "aaa.pdf"
      );
      transport.requestDataRange = async (begin, end) => {
        fetches++;
        if (loaded) {
          abortCapability.resolve();
          return;
        }
        waitSome(() => {
          const chunk = new Uint8Array(data.subarray(begin, end));
          subArrays.push(chunk);

          transport.onDataRange(begin, chunk);
        });
      };

      const loadingTask = getDocument({
        range: transport,
        rangeChunkSize: 65536,
        disableStream: true,
      });

      const pdfDocument = await loadingTask.promise;
      expect(pdfDocument.numPages).toEqual(14);

      loaded = true;
      await abortCapability.promise;
      await loadingTask.destroy();

      expect(fetches).toEqual(6);
    });
  });

  describe("Generated fonts", function () {
    const loadingTasks = new Set();
    let worker = null;

    afterEach(async function () {
      await Promise.all(Array.from(loadingTasks, task => task.destroy()));
      loadingTasks.clear();
      worker?.destroy();
      worker = null;
    });

    function loadDocument(params) {
      const loadingTask = getDocument({
        standardFontDataUrl: STANDARD_FONT_DATA_URL,
        wasmUrl: WASM_URL,
        useSystemFonts: false,
        fontExtraProperties: true,
        ...params,
      });
      loadingTasks.add(loadingTask);
      return loadingTask;
    }

    async function loadPage(params) {
      const doc = await loadDocument(params).promise;
      return doc.getPage(1);
    }

    function buildFontPdf(fonts, content = "BT /F1 60 Tf 10 50 Td (A) Tj ET") {
      return buildPdfWithFont(content, fonts);
    }

    async function getFonts(pdfPage, opList) {
      const { fnArray, argsArray } =
        opList ?? (await pdfPage.getOperatorList());
      const fonts = new Map();
      for (const [i, fn] of fnArray.entries()) {
        if (fn !== OPS.setFont) {
          continue;
        }
        const [id] = argsArray[i];
        if (!fonts.has(id)) {
          const font = await new Promise((resolve, reject) => {
            pdfPage.commonObjs.get(id, resolve, reject);
          });
          fonts.set(id, font);
        }
      }
      return fonts;
    }

    async function getGeneratedFonts(pdfPage, opList) {
      const fonts = await getFonts(pdfPage, opList);
      return fonts
        .values()
        .filter(font => font?.generatedFontName)
        .toArray();
    }

    async function checkGBKFallback(withDescriptor) {
      const fontName = "/#B7#C2#CB#CE_GB2312";
      const descriptor = withDescriptor
        ? ` /FontDescriptor << /Type /FontDescriptor /FontName ${fontName}` +
          " /Flags 32 /FontBBox [0 -200 1000 800] >>"
        : "";
      const fontDict =
        `<< /Type /Font /Subtype /TrueType /BaseFont ${fontName}` +
        " /Encoding /WinAnsiEncoding /FirstChar 65 /LastChar 66" +
        ` /Widths [500 600]${descriptor} >>`;
      const pdfPage = await loadPage({
        cMapUrl: CMAP_URL,
        data: buildFontPdf(
          [fontDict],
          "BT /F1 20 Tf 10 50 Td <41D6D042> Tj ET"
        ),
      });
      const opList = await pdfPage.getOperatorList();
      const { fnArray, argsArray } = opList;
      const [glyphs] = argsArray[fnArray.indexOf(OPS.showText)];
      expect(glyphs.map(({ unicode, width }) => [unicode, width])).toEqual([
        ["A", 500],
        ["\u4e2d", 1000],
        ["B", 600],
      ]);
      const [font] = (await getFonts(pdfPage, opList)).values();
      expect(font.isMonospace).toBeTrue();
    }

    it("preserves simple font widths with the GBK fallback (issue 22694)", async function () {
      await checkGBKFallback(true);
    });

    it("uses the GBK fallback for normalized font names without a descriptor", async function () {
      await checkGBKFallback(false);
    });

    it("draws the char code fallbacks of a generated standard font (issue 11915)", async function () {
      const pdfPage = await loadPage(buildGetDocumentParams("issue11915.pdf"));
      const opList = await pdfPage.getOperatorList();
      const { fnArray, argsArray } = opList;
      const fonts = await getFonts(pdfPage, opList);

      const texts = new Map();
      let font = null;
      for (let i = 0, ii = fnArray.length; i < ii; i++) {
        if (fnArray[i] === OPS.setFont) {
          font = fonts.get(argsArray[i][0]);
        } else if (fnArray[i] === OPS.showText && font.generatedFontName) {
          expect(font.missingFile).toBeFalse();
          expect(font.remeasure).toBeFalse();
          const glyphs = argsArray[i][0].filter(g => g?.unicode);
          expect(glyphs.every(g => g.isInFont))
            .withContext(font.generatedFontName)
            .toBeTrue();
          texts.set(
            font.generatedFontName,
            glyphs.map(g => g.unicode).join("")
          );
        }
      }
      expect([...texts.values()]).toEqual(
        jasmine.arrayContaining([
          "Arial",
          "Courier New",
          "Times New Roman",
          "Calibri",
          "Arial Italic",
        ])
      );
    });

    it("synthesizes the weight of a non-embedded black font", async function () {
      const pdfPage = await loadPage({
        data: buildFontPdf(
          [
            "<< /Type /Font /Subtype /TrueType /BaseFont /ArialBlack /Encoding /WinAnsiEncoding >>",
          ],
          "BT /F1 24 Tf 20 100 Td (lHI) Tj ET"
        ),
      });
      const [font] = await getGeneratedFonts(pdfPage);
      const { view, tables } = new FontTestData(font.data);
      expect(view.getUint16(tables.get("OS/2").offset + 4)).toEqual(900);
    });

    const buildWidthsPdf = () =>
      buildFontPdf([
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica " +
          "/FirstChar 64 /LastChar 65 /Widths [100 500] /Encoding << /Differences [64 /A] >> >>",
      ]);

    it("generates a glyph for each width of a character", async function () {
      const pdfPage = await loadPage({
        data: buildWidthsPdf(),
      });
      const opList = await pdfPage.getOperatorList();
      const { fnArray, argsArray } = opList;

      const [glyph] = argsArray[fnArray.indexOf(OPS.showText)][0];
      expect(glyph.unicode).toEqual("A");
      expect(glyph.width).toEqual(500);
      expect(glyph.isInFont).toBeTrue();
      const [font] = await getGeneratedFonts(pdfPage, opList);
      expect(
        new FontTestData(font.data).getAdvance(glyph.fontChar.codePointAt(0))
      ).toBeCloseTo(glyph.width, 0);
    });

    it("generates the natural width of a character with several widths, after the system fonts", async function () {
      const pdfPage = await loadPage({
        data: buildWidthsPdf(),
        // Exercise generation independently of installed fonts.
        isOffscreenCanvasSupported: false,
        useSystemFonts: true,
        disableFontFace: false,
      });
      const [font] = await getGeneratedFonts(pdfPage);
      expect(font.missingFile).toBeTrue();
      expect(font.systemFontInfo.css).toContain(
        `,"${font.generatedFontName}",sans-serif`
      );
      expect(new FontTestData(font.data).getAdvance(0x41)).toBeCloseTo(667, 0);
    });

    it("loads an optional font fallback on the first render after text extraction", async function () {
      if (isNodeJS) {
        pending("Requires browser font loading.");
      }
      const page = await loadPage({
        // The zero-width space has no measurable fallback advance.
        data: buildFontPdf([
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica " +
            "/Encoding << /Differences [66 /uni200B] >> >>",
        ]),
        useSystemFonts: true,
        fontExtraProperties: false,
      });
      const add = spyOn(document.fonts, "add").and.callThrough();
      await page.getTextContent();
      expect(add).not.toHaveBeenCalled();

      const viewport = page.getViewport({ scale: 1 });
      const canvas = new OffscreenCanvas(viewport.width, viewport.height);
      await page.render({ canvas, viewport }).promise;
      const fonts = await getGeneratedFonts(page);
      expect(fonts.length).toEqual(1);
    });

    it("generates and loads a system font fallback without the Font Loading API", async function () {
      if (isNodeJS) {
        pending("Requires browser CSS font loading.");
      }
      // Providing a style element forces PDF.js to use its CSS loading path.
      const styleElement = document.createElement("style");
      document.head.append(styleElement);
      try {
        const add = spyOn(document.fonts, "add").and.callThrough();
        const page = await loadPage({
          data: buildWidthsPdf(),
          styleElement,
          useSystemFonts: true,
          isOffscreenCanvasSupported: true,
          fontExtraProperties: false,
        });
        const viewport = page.getViewport({ scale: 1 });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvas, viewport }).promise;

        const [font] = await getGeneratedFonts(page);
        expect(font.systemFontInfo).toBeTruthy();
        expect(add).not.toHaveBeenCalled();
        expect(
          await document.fonts.load(`16px "${font.generatedFontName}"`)
        ).toHaveSize(1);
      } finally {
        styleElement.remove();
      }
    });

    it("generates a glyph for each width of the fallbacks of an Identity font", async function () {
      const pdfPage = await loadPage({
        data: buildFontPdf(
          [
            "<< /Type /Font /Subtype /Type0 /BaseFont /Arial /Encoding /Identity-H /DescendantFonts [6 0 R] >>",
            "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Arial " +
              "/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) " +
              "/Supplement 0 >> /DW 1000 /W [200 [600]] >>",
          ],
          "BT /F1 60 Tf 10 50 Td <00C800C1> Tj ET"
        ),
      });
      const opList = await pdfPage.getOperatorList();
      const { fnArray, argsArray } = opList;

      const [glyph200, glyph193] = argsArray[fnArray.indexOf(OPS.showText)][0];
      expect([glyph200.width, glyph193.width]).toEqual([600, 1000]);
      // The font's char code keeps U+00C1, the encoding fallback doesn't.
      expect(glyph200.fontChar).toEqual("Á");
      expect(glyph193.fontChar).not.toEqual(glyph200.fontChar);
      expect(glyph193.isInFont).toBeTrue();
      const [font] = await getGeneratedFonts(pdfPage, opList);
      const fontData = new FontTestData(font.data);
      for (const glyph of [glyph200, glyph193]) {
        expect(fontData.getAdvance(glyph.fontChar.codePointAt(0))).toBeCloseTo(
          glyph.width,
          0
        );
      }
    });

    it("generates the fonts with the resources of their document", async function () {
      if (isNodeJS) {
        pending("Fake workers share the Hellbox state of earlier documents.");
      }
      worker = new PDFWorker({ name: "GeneratedFonts" });
      const loadingTask1 = loadDocument(
        buildGetDocumentParams("tracemonkey.pdf", {
          worker,
          useWorkerFetch: false,
          standardFontDataUrl: null,
          wasmUrl: null,
        })
      );
      await loadingTask1.promise;
      const pdfPage = await loadPage(
        buildGetDocumentParams("issue11915.pdf", {
          worker,
          useWorkerFetch: false,
        })
      );
      const fonts = await getGeneratedFonts(pdfPage);
      expect(fonts.length).toEqual(5);
    });

    it("generates the fonts despite the failures of other documents", async function () {
      if (isNodeJS) {
        pending("Fake workers share the Hellbox state of earlier documents.");
      }
      worker = new PDFWorker({ name: "GeneratedFontsFailures" });
      const tasks = [
        { wasmUrl: "./nonexistent/" },
        { standardFontDataUrl: "./nonexistent/" },
        {},
      ].map(urls =>
        loadDocument(
          buildGetDocumentParams("issue11915.pdf", {
            worker,
            useWorkerFetch: false,
            ...urls,
          })
        )
      );
      const pdfPages = await Promise.all(
        tasks.map(async task => (await task.promise).getPage(1))
      );
      const opLists = await Promise.all(
        pdfPages.map(pdfPage => pdfPage.getOperatorList())
      );

      const fonts = await getGeneratedFonts(pdfPages[2], opLists[2]);
      expect(fonts.length).toEqual(5);
    });

    it("generates the fonts despite the pending fetches of a closed document", async function () {
      if (isNodeJS) {
        pending("Fake workers share the Hellbox state of earlier documents.");
      }
      class PendingFactory extends DefaultBinaryDataFactory {
        async fetch({ kind, filename }) {
          if (kind !== "standardFontDataUrl") {
            return super.fetch({ kind, filename });
          }
          if (filename === "unicode.bin") {
            return new Promise(() => {});
          }
          throw new Error(`Cannot fetch ${filename}.`);
        }
      }
      worker = new PDFWorker({ name: "GeneratedFontsPending" });
      const params = { worker, useWorkerFetch: false };

      const closedTask = loadDocument(
        buildGetDocumentParams("issue11915.pdf", {
          ...params,
          BinaryDataFactory: PendingFactory,
        })
      );
      const closedPage = await (await closedTask.promise).getPage(1);
      await closedPage.getOperatorList();
      await closedTask.destroy();
      loadingTasks.delete(closedTask);

      const pdfPage = await loadPage(
        buildGetDocumentParams("issue11915.pdf", params)
      );
      const fonts = await getGeneratedFonts(pdfPage);
      expect(fonts.length).toEqual(5);
    });

    it("generates the fonts with the resources of a custom factory", async function () {
      class ResourceFactory extends DefaultBinaryDataFactory {
        constructor() {
          super({
            standardFontDataUrl: STANDARD_FONT_DATA_URL,
            wasmUrl: WASM_URL,
          });
        }
      }
      const pdfPage = await loadPage(
        buildGetDocumentParams("issue11915.pdf", {
          BinaryDataFactory: ResourceFactory,
          standardFontDataUrl: null,
          wasmUrl: null,
          useWorkerFetch: false,
        })
      );
      const fonts = await getGeneratedFonts(pdfPage);
      expect(fonts.length).toEqual(5);
    });

    it("restores the family name of a subsetted tricky font (issue 22550)", async function () {
      function getMacFamilyName(data) {
        const { view, tables } = new FontTestData(data);
        const start = tables.get("name").offset;
        const stringsStart = start + view.getUint16(start + 4);
        for (let i = 0, ii = view.getUint16(start + 2); i < ii; i++) {
          const record = start + 6 + 12 * i;
          if (
            view.getUint16(record) === 1 &&
            view.getUint16(record + 6) === 1
          ) {
            const offset = stringsStart + view.getUint16(record + 10);
            return bytesToString(
              data.subarray(offset, offset + view.getUint16(record + 8))
            );
          }
        }
        return null;
      }

      const pdfPage = await loadPage(buildGetDocumentParams("issue22550.pdf"));
      const fonts = await getFonts(pdfPage);
      const familyNames = Object.fromEntries(
        fonts.values().map(({ name, data }) => [name, getMacFamilyName(data)])
      );
      expect(familyNames).toEqual({
        "AAAAAB+___": "AAAAAB+___",
        "AAAAAD+___": "DFKai-SB",
        "AAAAAF+____": "AAAAAF+____",
      });
    });
  });

  describe("Annotations", function () {
    it("should extract the text under some annotations", async function () {
      const loadingTask = getDocument(buildGetDocumentParams("bug1885505.pdf"));
      const pdfDoc = await loadingTask.promise;

      const page1 = await pdfDoc.getPage(1);
      const annots = await page1.getAnnotations();
      let annot = annots.find(x => x.id === "56R");
      expect(annot.overlaidText).toEqual("Languages");

      annot = annots.find(x => x.id === "52R");
      expect(annot.overlaidText)
        .toEqual(`Dynamic languages such as JavaScript are more difﬁcult to com-
pile than statically typed ones. Since no concrete type information
is available, traditional compilers`);

      annot = annots.find(x => x.id === "54R");
      expect(annot.overlaidText)
        .toEqual(`typed ones. Since no concrete type information
is available, traditional compilers need to emit generic code that can
handle all possible type combinations at runtime. We present an al-
ternative compilation technique for dynamically-`);

      annot = annots.find(x => x.id === "58R");
      expect(annot.overlaidText).toEqual("machine");

      annot = annots.find(x => x.id === "60R");
      expect(annot.overlaidText)
        .toEqual(`paths through nested loops. We have implemented
a dynamic compiler for JavaScript based on our`);

      annot = annots.find(x => x.id === "65R");
      expect(annot.overlaidText).toEqual("Experimentation,");

      annot = annots.find(x => x.id === "63R");
      expect(annot.overlaidText)
        .toEqual(`languages such as JavaScript, Python, and Ruby, are pop-
ular since they are expressive, accessible to non-experts, and make
deployment as easy as distributing a source ﬁle. They are used for
small scripts as well as for`);

      await loadingTask.destroy();
    });

    it("should not collect the spaces of the text outside of a highlight", async function () {
      const loadingTask = getDocument({
        data: buildTextPdf(
          `BT /F1 10 Tf 50 150 Td (in the box) Tj
            80 0 Td (one two three four) Tj -80 -20 Td (next line) Tj ET`,
          {
            pageEntries: "/Annots [6 0 R 7 0 R]",
            objects: [
              buildHighlightAnnotation([45, 120, 115, 165]),
              // Whether another one covers the text outside doesn't matter.
              buildHighlightAnnotation([45, 120, 125, 165]),
              buildHighlightAnnotation([125, 140, 220, 165]),
            ],
          }
        ),
      });
      const page = await (await loadingTask.promise).getPage(1);
      for (const { overlaidText } of await page.getAnnotations()) {
        expect(overlaidText).toEqual("in the box\nnext line");
      }
      await loadingTask.destroy();
    });

    async function expectHighlightedActualText(
      text,
      operators,
      rect,
      expected
    ) {
      const loadingTask = getDocument({
        data: buildTextPdf(
          `BT /F1 20 Tf 10 150 Td ${showActualText(text, operators)} ET`,
          {
            pageEntries: "/Annots [6 0 R]",
            objects: [buildHighlightAnnotation(rect)],
          }
        ),
      });
      const page = await (await loadingTask.promise).getPage(1);
      const [annot] = await page.getAnnotations();
      expect(annot.overlaidText).toBe(expected);

      await loadingTask.destroy();
    }

    it("should extract a narrow glyph of an ActualText under a highlight", async function () {
      await expectHighlightedActualText(
        "IW",
        "(IW) Tj",
        [9, 145, 15, 170],
        "I"
      );
    });

    it("should fit a highlighted ActualText when the glyph count differs", async function () {
      await expectHighlightedActualText(
        "XY",
        "(ABCD) Tj",
        [20, 145, 30, 170],
        "X"
      );
    });

    it("should extract a raised glyph of an ActualText under a highlight", async function () {
      await expectHighlightedActualText(
        "AB",
        "(A) Tj 10 Ts (B) Tj",
        [22, 158, 38, 185],
        "B"
      );
    });

    it("should extract a glyph of an ActualText on another line under a highlight", async function () {
      await expectHighlightedActualText(
        "AB",
        "(A) Tj 0 -30 Td (B) Tj",
        [9, 115, 25, 140],
        "B"
      );
    });

    it("should extract a digit of a mixed-direction ActualText under a highlight", async function () {
      // The glyphs are drawn in visual order.
      await expectHighlightedActualText(
        "אב12",
        "(12BA) Tj",
        [9, 145, 20, 170],
        "1"
      );
    });

    it("should extract a glyph of an ActualText starting with a left-to-right letter under a highlight", async function () {
      await expectHighlightedActualText(
        "Aאב",
        "(ABA) Tj",
        [9, 145, 20, 170],
        "A"
      );
    });

    it("should avoid spurious spaces in overlaid text", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("issue18768_stateful_spacing.pdf")
      );
      const pdfDoc = await loadingTask.promise;
      const page = await pdfDoc.getPage(1);
      const [annot] = await page.getAnnotations();

      expect(annot.overlaidText).toEqual("FOTBOLL.");

      await loadingTask.destroy();
    });
  });

  describe("Multiple documents and pages mapper", function () {
    it("should load multiple documents in parallel", async function () {
      const loadingTask1 = getDocument(buildGetDocumentParams("pdkids.pdf"));
      const loadingTask2 = getDocument(
        buildGetDocumentParams("page_with_number.pdf")
      );
      const loadingTask3 = getDocument(buildGetDocumentParams("empty.pdf"));

      const [pdfDoc1, pdfDoc2, pdfDoc3] = await Promise.all([
        loadingTask1.promise,
        loadingTask2.promise,
        loadingTask3.promise,
      ]);
      // Each document has its own pages mapper, so the number of pages
      // should be correct for each document.
      expect(pdfDoc1.numPages).toEqual(55);
      expect(pdfDoc1.pagesMapper.pagesNumber).toEqual(55);
      expect(pdfDoc2.numPages).toEqual(17);
      expect(pdfDoc2.pagesMapper.pagesNumber).toEqual(17);
      expect(pdfDoc3.numPages).toEqual(1);
      expect(pdfDoc3.pagesMapper.pagesNumber).toEqual(1);

      await Promise.all([
        loadingTask1.destroy(),
        loadingTask2.destroy(),
        loadingTask3.destroy(),
      ]);
    });
  });

  describe("PDF page editing", function () {
    const buildPdf = bodies =>
      assemblePdf(bodies.map((body, i) => `${i + 1} 0 obj\n${body}\nendobj\n`));

    async function extract(
      data,
      pageInfos = [{ document: null }],
      storageEntries = []
    ) {
      const loadingTask = getDocument({ data: data.slice() });
      const pdfDoc = await loadingTask.promise;
      for (const [key, value] of storageEntries) {
        pdfDoc.annotationStorage.setValue(key, value);
      }
      const extracted = await pdfDoc.extractPages(pageInfos);
      await loadingTask.destroy();
      expect(extracted).not.toBeNull();
      return extracted;
    }

    async function inspect(data, callback) {
      const loadingTask = getDocument({ data: data.slice() });
      try {
        return await callback(await loadingTask.promise);
      } finally {
        await loadingTask.destroy();
      }
    }

    const getAnnotationsOf = (data, pageNumber = 1) =>
      inspect(data, async pdfDoc =>
        (await pdfDoc.getPage(pageNumber)).getAnnotations()
      );

    const getPageRefs = async pdfDoc => {
      const refs = [];
      for (let i = 1; i <= pdfDoc.numPages; i++) {
        const page = await pdfDoc.getPage(i);
        refs.push(page.ref);
      }
      return refs;
    };

    it("resets the modified state of the annotation storage", async function () {
      const loadingTask = getDocument(
        buildGetDocumentParams("page_with_number.pdf")
      );
      const { annotationStorage } = await loadingTask.promise;
      const pdfDoc = await loadingTask.promise;
      const onResetModified = jasmine.createSpy("onResetModified");
      annotationStorage.onResetModified = onResetModified;
      annotationStorage.setValue("1R", { value: "changed" });

      await expectAsync(
        pdfDoc.extractPages([{ document: null, includePages: () => null.x }])
      ).toBeRejected();
      expect(await pdfDoc.extractPages(null)).toBeNull();
      expect(onResetModified).not.toHaveBeenCalled();

      await pdfDoc.extractPages([{ document: null, includePages: [0] }]);
      expect(onResetModified).toHaveBeenCalledTimes(1);
      await loadingTask.destroy();
    });

    it("closes a document while its pages are extracted", async function () {
      const loadingTask = getDocument(tracemonkeyGetDocumentParams);
      const pdfDoc = await loadingTask.promise;
      pdfDoc.extractPages([{ document: null }]).catch(() => {});
      await loadingTask.destroy();

      expect(loadingTask.destroyed).toBeTrue();
    });

    it("ignores the broken destinations and page labels", async function () {
      // 5 1 R has the wrong generation, so fetching it throws.
      const data = await extract(
        buildSinglePagePdf(
          "/MediaBox [0 0 100 100] /Annots [4 0 R]",
          [
            "<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] /Dest /a >>",
            "null",
          ],
          "/PageLabels 5 1 R /Dests << /a [3 0 R /Fit] >> " +
            "/Names << /Dests << /Kids [5 1 R] >> >>"
        )
      );
      const [numPages, destinations] = await inspect(data, async pdfDoc => [
        pdfDoc.numPages,
        await pdfDoc.getDestinations(),
      ]);
      expect(numPages).toEqual(1);
      expect([...destinations.keys()]).toEqual(["a"]);
    });

    async function checkPageNumberOrder(pageInfos, expected) {
      let loadingTask = getDocument(
        buildGetDocumentParams("page_with_number.pdf")
      );
      let pdfDoc = await loadingTask.promise;
      const data = await pdfDoc.extractPages(pageInfos);
      await loadingTask.destroy();

      expect(data).not.toBeNull();
      if (!data) {
        return;
      }

      loadingTask = getDocument({ data });
      pdfDoc = await loadingTask.promise;
      expect(pdfDoc.numPages).toEqual(expected.length);

      for (let i = 0, ii = expected.length; i < ii; i++) {
        const pageNum = i + 1;
        const pdfPage = await pdfDoc.getPage(pageNum);
        const { items } = await pdfPage.getTextContent();
        expect(mergeText(items))
          .withContext(`Page ${pageNum}`)
          .toEqual(expected[i]);
      }

      await loadingTask.destroy();
    }

    describe("Signatures", function () {
      it("should drop the signatures (issue 21696)", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("issue21696_reduced.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0] },
        ]);
        await loadingTask.destroy();

        expect(await countInflated(data, "/ByteRange")).toEqual(0);
        expect(await countInflated(data, "/SigFlags 1")).toEqual(1);

        // The fields and their appearances are kept.
        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const annotations = await pdfPage.getAnnotations();
        expect(
          annotations.map(({ fieldName, hasAppearance }) => [
            fieldName,
            hasAppearance,
          ])
        ).toEqual([
          ["Signature1", true],
          ["Signature2", true],
        ]);
        await loadingTask.destroy();
      });
    });

    describe("Optional content", function () {
      it("extracts pages when /OCProperties is broken", async function () {
        const loadingTask = getDocument({
          data: buildSinglePagePdf(
            "/MediaBox [0 0 100 100]",
            [")"],
            "/OCProperties 4 0 R"
          ),
        });
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        expect(data).toBeInstanceOf(Uint8Array);

        await loadingTask.destroy();
      });

      const getVisibility = async data => {
        const loadingTask = getDocument({ data });
        const pdfDoc = await loadingTask.promise;
        const config = await pdfDoc.getOptionalContentConfig();
        const result = Array.from(config, ([, { name, visible }]) => [
          name,
          visible,
        ]);
        // The layers used by the pages are the ones of the config.
        for (let i = 1; i <= pdfDoc.numPages; i++) {
          const { fnArray, argsArray } = await (
            await pdfDoc.getPage(i)
          ).getOperatorList();
          for (let j = 0; j < fnArray.length; j++) {
            if (fnArray[j] === OPS.beginMarkedContentProps) {
              expect(config.getGroup(argsArray[j][1].id)).not.toBeNull();
            }
          }
        }
        await loadingTask.destroy();
        return result;
      };

      it("should share the layers between the entries of a PDF", async function () {
        const loadingTask = getDocument(buildGetDocumentParams("layers.pdf"));
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0] },
          { document: null, includePages: [1] },
          { document: null, includePages: [0] },
        ]);
        expect(await getVisibility(data)).toEqual([
          ["Shown", true],
          ["Hidden", false],
        ]);
        await loadingTask.destroy();
      });

      it("should keep the hidden layers hidden", async function () {
        const loadingTask = getDocument(buildGetDocumentParams("layers.pdf"));
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [1] },
        ]);
        expect(await getVisibility(data)).toEqual([
          ["Shown", true],
          ["Hidden", false],
        ]);
        await loadingTask.destroy();
      });

      it("should merge the layers of several PDFs", async function () {
        const loadingTask = getDocument(buildGetDocumentParams("layers.pdf"));
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null },
          {
            document: await DefaultFileReaderFactory.fetch({
              path: TEST_PDFS_PATH + "layers_base_state_off.pdf",
            }),
          },
        ]);
        expect(await getVisibility(data)).toEqual([
          ["Shown", true],
          ["Hidden", false],
          ["Shown 2", true],
          ["Hidden 2", false],
        ]);
        await loadingTask.destroy();
      });
    });

    describe("Merge pdfs", function () {
      it("should merge three PDFs", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("doc_1_3_pages.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const pdfData2 = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "doc_2_3_pages.pdf",
        });
        const pdfData3 = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "doc_3_3_pages.pdf",
        });

        let data = await pdfDoc.extractPages([
          { document: null },
          { document: pdfData2 },
          { document: pdfData3 },
        ]);
        let newLoadingTask = getDocument({ data });
        let newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(9);

        for (let i = 1; i <= 9; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          expect(mergeText(textItems)).toEqual(
            `Document ${Math.ceil(i / 3)}:Page ${((i - 1) % 3) + 1}`
          );
        }
        await newLoadingTask.destroy();

        data = await pdfDoc.extractPages([
          { document: pdfData3 },
          { document: pdfData2 },
          { document: null },
        ]);
        newLoadingTask = getDocument({ data });
        newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(9);
        for (let i = 1; i <= 9; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          expect(mergeText(textItems)).toEqual(
            `Document ${Math.ceil((10 - i) / 3)}:Page ${((i - 1) % 3) + 1}`
          );
        }
        await newLoadingTask.destroy();

        data = await pdfDoc.extractPages([
          { document: null, includePages: [0] },
          { document: pdfData2, includePages: [0] },
          { document: pdfData3, includePages: [0] },
        ]);
        newLoadingTask = getDocument({ data });
        newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(3);
        for (let i = 1; i <= 3; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          expect(mergeText(textItems)).toEqual(`Document ${i}:Page 1`);
        }
        await newLoadingTask.destroy();

        data = await pdfDoc.extractPages([
          { document: null, excludePages: [0] },
          { document: pdfData2, excludePages: [0] },
          { document: pdfData3, excludePages: [0] },
        ]);
        newLoadingTask = getDocument({ data });
        newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(6);
        for (let i = 1; i <= 6; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          expect(mergeText(textItems)).toEqual(
            `Document ${Math.ceil(i / 2)}:Page ${((i - 1) % 2) + 2}`
          );
        }
        await newLoadingTask.destroy();

        await loadingTask.destroy();
      });

      it("deduplicates resource streams shared across merged copies", async function () {
        const MARKER = "/CIDFontType0C";

        const loadingTask = getDocument(
          buildGetDocumentParams("doc_1_3_pages.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        // The same buffer loaded several times yields distinct worker-side
        // documents, so this is a true cross-document merge of identical data.
        const pdfData = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "doc_2_3_pages.pdf",
        });

        // Baseline: the font programs in one duplicate-free copy.
        const dataSingle = await pdfDoc.extractPages([{ document: pdfData }]);
        const fontsSingle = countMarker(dataSingle, MARKER);
        expect(fontsSingle).toBeGreaterThan(0);

        // Four identical copies must share them (a naive merge would write 4x).
        const COPIES = 4;
        const dataMany = await pdfDoc.extractPages(
          new Array(COPIES).fill(0).map(() => ({ document: pdfData }))
        );
        expect(countMarker(dataMany, MARKER)).toEqual(fontsSingle);

        // The merged document must still be valid and render every page.
        const newLoadingTask = getDocument({ data: dataMany });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(3 * COPIES);
        for (let i = 1; i <= 3 * COPIES; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          expect(mergeText(textItems)).toEqual(
            `Document 2:Page ${((i - 1) % 3) + 1}`
          );
        }
        await newLoadingTask.destroy();

        await loadingTask.destroy();
      });

      it("deduplicates resource streams reached concurrently", async function () {
        const pdfData = buildSharedImageResourcePdf();
        const loadingTask = getDocument({ data: pdfData.slice() });
        const pdfDoc = await loadingTask.promise;

        // The source page has two XObject names pointing at the same image
        // stream. Those references are cloned concurrently from the resource
        // dictionary, and must not be mistaken for a reference cycle.
        const data = await pdfDoc.extractPages([
          { document: pdfData.slice() },
          { document: pdfData.slice() },
        ]);
        expect(countMarker(data, "/Subtype /Image")).toEqual(1);

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(2);
        await newPdfDoc.getPage(1);
        await newPdfDoc.getPage(2);
        await newLoadingTask.destroy();

        await loadingTask.destroy();
      });

      it("extracts pages from a document using several crypt filters", async function () {
        // Streams use /StdCF (AESV2), strings /RC4CF (V2) and embedded files
        // /Identity. Some streams have an explicit /Crypt filter.
        const loadingTask = getDocument(
          buildGetDocumentParams("crypt_filters.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const extractedData = await pdfDoc.extractPages([{ document: null }]);
        const mergedData = await pdfDoc.extractPages([
          { document: null },
          {
            document: assemblePdf([
              "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
              "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
              "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
                "/MediaBox [0 0 100 100] >>\nendobj\n",
            ]),
          },
        ]);
        await loadingTask.destroy();

        // The encryption is only kept when there is a single source document.
        for (const [context, data, isEncrypted] of [
          ["extract", extractedData, true],
          ["merge", mergedData, false],
        ]) {
          expect(countMarker(data, "/Encrypt"))
            .withContext(context)
            .toEqual(isEncrypted ? 1 : 0);
          // The explicit /Crypt filters are removed with the encryption.
          expect(
            countMarker(data, "/Filter /Crypt") + countMarker(data, "[/Crypt")
          )
            .withContext(context)
            .toEqual(isEncrypted ? 5 : 0);

          const newLoadingTask = getDocument({ data });
          const newPdfDoc = await newLoadingTask.promise;
          const page = await newPdfDoc.getPage(1);
          const { items } = await page.getTextContent();
          expect(items.map(({ str }) => str).filter(Boolean))
            .withContext(context)
            .toEqual([
              "Content stream: /StmF /StdCF, AESV2",
              "Form XObject: /Crypt /RC4CF, V2",
              "Form XObject: /Crypt then /FlateDecode, /Identity",
              "Form XObject: /Crypt, default /Identity",
              "Images: /StmF /StdCF and /Crypt /RC4CF",
            ]);
          const fieldObjects = await newPdfDoc.getFieldObjects();
          expect(fieldObjects.get("field")[0].value)
            .withContext(context)
            .toEqual("Field value: /StrF /RC4CF, V2");
          for (const [id, content] of [
            ["a.txt", "Embedded file: /EFF /Identity"],
            ["b.txt", "Embedded file: /Crypt /StdCF"],
          ]) {
            expect(bytesToString(await newPdfDoc.getAttachmentContent([id])))
              .withContext(`${context}: ${id}`)
              .toEqual(content);
          }
          await newLoadingTask.destroy();
        }
      });

      it("clones shared indirect objects reached concurrently only once", async function () {
        const pdfData = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
            "/MediaBox [0 0 100 100] /Resources << /ExtGState " +
            "<< /GS1 4 0 R /GS2 4 0 R >> >> >>\nendobj\n",
          "4 0 obj\n<< /Type /ExtGState /CA 0.5 >>\nendobj\n",
        ]);

        const loadingTask = getDocument({ data: pdfData });
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        expect(countMarker(data, "/Type /ExtGState")).toEqual(1);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(1);
        await newPdfDoc.getPage(1);
        await newLoadingTask.destroy();
      });

      it("serializes indirect strings outside of object streams", async function () {
        const alt = "Hello (world)\\ with a newline\n";
        const password = "123456";
        // R=3 parameters from crypto_spec.js (dict1, fileId1).
        const fileId = "\xf6\xc6\xaf\x17\xf3rR\x8dRM\x9a\x80\xd1\xef\xdf\x18";
        const fileIdHex = stringToBytes(fileId).toHex();
        const encryptDict =
          "<< /Filter /Standard /V 2 /Length 128 /R 3 /P -1028 " +
          "/O <80c30496916f20736c3ae61b135491f20d5612e3ff5ebbe9564fd86b9aca7c5d> " +
          "/U <6a0c8d3e591900bc6a647d91bdaa001800000000000000000000000000000000> >>";

        for (const encrypted of [false, true]) {
          const ctx = encrypted ? "encrypted" : "unencrypted";
          let value = alt;
          let trailerEntries = "";
          if (encrypted) {
            const parser = new Parser({
              lexer: new Lexer(new StringStream(encryptDict)),
            });
            const encrypt = new CipherTransformFactory(
              parser.getObj(),
              fileId,
              password
            );
            value = encrypt.createCipherTransform(6, 0).encryptString(alt);
            trailerEntries = `/Encrypt 8 0 R /ID [<${fileIdHex}> <${fileIdHex}>] `;
          }
          const objects = [
            "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
              "/StructTreeRoot 4 0 R >>\nendobj\n",
            "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
            "3 0 obj\n<< /Type /Page /Parent 2 0 R /StructParents 0 " +
              "/MediaBox [0 0 100 100] >>\nendobj\n",
            "4 0 obj\n<< /Type /StructTreeRoot /K [5 0 R] " +
              "/ParentTree 7 0 R /ParentTreeNextKey 1 >>\nendobj\n",
            // This /Alt string is copied after page object streams are built.
            "5 0 obj\n<< /Type /StructElem /S /Figure /P 4 0 R /Pg 3 0 R " +
              "/Alt 6 0 R /K 0 >>\nendobj\n",
            `6 0 obj\n<${stringToBytes(value).toHex()}>\nendobj\n`,
            "7 0 obj\n<< /Nums [0 [5 0 R]] >>\nendobj\n",
          ];
          if (encrypted) {
            objects.push(`8 0 obj\n${encryptDict}\nendobj\n`);
          }
          const loadingTask = getDocument({
            data: assemblePdf(objects, trailerEntries),
            password,
          });
          const pdfDoc = await loadingTask.promise;
          const page = await pdfDoc.getPage(1);
          expect((await page.getStructTree()).children[0].alt)
            .withContext(ctx)
            .toEqual(alt);
          const data = await pdfDoc.extractPages([{ document: null }]);
          expect(countMarker(data, "/Encrypt"))
            .withContext(ctx)
            .toEqual(encrypted ? 1 : 0);
          expect(countMarker(data, "Hello"))
            .withContext(ctx)
            .toEqual(encrypted ? 0 : 1);
          await loadingTask.destroy();

          const newLoadingTask = getDocument({ data, password });
          const newPdfDoc = await newLoadingTask.promise;
          expect(newPdfDoc.numPages).withContext(ctx).toEqual(1);
          const newPage = await newPdfDoc.getPage(1);
          const tree = await newPage.getStructTree();
          expect(tree.children.length).withContext(ctx).toEqual(1);
          expect(tree.children[0].role).withContext(ctx).toEqual("Figure");
          expect(tree.children[0].alt).withContext(ctx).toEqual(alt);
          await newLoadingTask.destroy();
        }
      });

      it("drops the conformance declarations from the document info", async function () {
        const loadingTask = getDocument({
          data: assemblePdf(
            [
              "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
              "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
              "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
                "/MediaBox [0 0 100 100] >>\nendobj\n",
              "4 0 obj\n<< /Title (Test) /GTS_PDFXVersion (PDF/X-4) " +
                "/GTS_PDFXConformance (PDF/X-1a:2001) " +
                "/ISO_PDFEVersion (PDF/E-1) /Custom (Value) >>\nendobj\n",
            ],
            "/Info 4 0 R "
          ),
        });
        const pdfDoc = await loadingTask.promise;
        const { info } = await pdfDoc.getMetadata();
        expect(info.Custom).toEqual(
          new Map([
            ["GTS_PDFXVersion", "PDF/X-4"],
            ["GTS_PDFXConformance", "PDF/X-1a:2001"],
            ["ISO_PDFEVersion", "PDF/E-1"],
            ["Custom", "Value"],
          ])
        );

        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        const { info: newInfo } = await newPdfDoc.getMetadata();
        expect(newInfo.Title).toEqual("Test");
        expect(newInfo.Custom).toEqual(new Map([["Custom", "Value"]]));
        await newLoadingTask.destroy();
      });

      it("keeps the entries of the catalog (issue 22125)", async function () {
        const xmp =
          '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF ' +
          'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
          '<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" ' +
          'pdfaid:part="2"><pdfaid:conformance>B</pdfaid:conformance>' +
          "<pdfx:GTS_PDFXVersion>PDF/X-3:2002</pdfx:GTS_PDFXVersion>" +
          "<pdfx:Company>Acme</pdfx:Company>" +
          "<dc:format>Caf\xc3\xa9</dc:format></rdf:Description></rdf:RDF>" +
          "</x:xmpmeta>";
        const loadingTask = getDocument({
          data: buildSinglePagePdf(
            "/MediaBox [0 0 100 100]",
            [
              streamObject(xmp, "/Type /Metadata /Subtype /XML"),
              "<< /Type /StructElem /S /Document /K [] >>",
            ],
            "/Lang (fr) /MarkInfo << /Marked true >> /PageMode /UseOC " +
              "/PageLayout /TwoColumnLeft /Metadata 4 0 R " +
              "/StructTreeRoot << /Type /StructTreeRoot /K [5 0 R] >> " +
              "/ViewerPreferences << /HideToolbar true " +
              "/PrintPageRange [1 1] >>"
          ),
        });
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        const { info, metadata } = await newPdfDoc.getMetadata();
        expect(info.Language).toEqual("fr");
        expect(metadata.get("dc:format")).toEqual("Caf\u00e9");
        expect(metadata.getRaw()).not.toMatch(/pdfaid:(part|conformance)/);
        expect(metadata.getRaw()).not.toContain("GTS_PDFXVersion");
        expect(metadata.getRaw()).toContain("Acme");
        expect((await newPdfDoc.getMarkInfo()).get("Marked")).toBeTrue();
        expect(await newPdfDoc.getPageMode()).toEqual("UseOC");
        expect(await newPdfDoc.getPageLayout()).toEqual("TwoColumnLeft");
        expect(await newPdfDoc.getViewerPreferences()).toEqual(
          new Map([["HideToolbar", true]])
        );
        await newLoadingTask.destroy();
      });

      it("isn't marked as tagged without a structure tree", async function () {
        const data = await extract(
          buildSinglePagePdf(
            undefined,
            undefined,
            "/MarkInfo << /Marked true >>"
          )
        );
        expect(await inspect(data, doc => doc.getMarkInfo())).toBeNull();
      });

      it("should merge two PDFs with page included ranges", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("tracemonkey.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const pdfData1 = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "doc_1_3_pages.pdf",
        });

        const data = await pdfDoc.extractPages([
          { document: pdfData1, includePages: [[0, 0], 2] },
          { document: null, includePages: [[2, 4], 7] },
        ]);
        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(6);

        for (let i = 1; i <= 2; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          expect(mergeText(textItems)).toEqual(`Document 1:Page ${2 * i - 1}`);
        }

        const expectedPagesText = [
          "v0 := ld s",
          "i=4. On th",
          "resentatio",
          "5.1 Optimi",
        ];
        for (let i = 3; i <= 6; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          const text = mergeText(textItems);
          expect(text.substring(0, 10)).toEqual(expectedPagesText[i - 3]);
        }

        await newLoadingTask.destroy();
        await loadingTask.destroy();
      });

      it("should merge two PDFs with page excluded ranges", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("tracemonkey.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const pdfData1 = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "doc_1_3_pages.pdf",
        });

        const data = await pdfDoc.extractPages([
          { document: pdfData1, excludePages: [[1, 1]] },
          {
            document: null,
            excludePages: [
              [0, 1],
              [5, 6],
              [8, 13],
            ],
          },
        ]);
        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(6);

        for (let i = 1; i <= 2; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          expect(mergeText(textItems)).toEqual(`Document 1:Page ${2 * i - 1}`);
        }

        const expectedPagesText = [
          "v0 := ld s",
          "i=4. On th",
          "resentatio",
          "5.1 Optimi",
        ];
        for (let i = 3; i <= 6; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          const text = mergeText(textItems);
          expect(text.substring(0, 10)).toEqual(expectedPagesText[i - 3]);
        }

        await newLoadingTask.destroy();
        await loadingTask.destroy();
      });

      it("should merge two PDFs with one with a password", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("doc_1_3_pages.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const pdfData1 = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "pr6531_2.pdf",
        });

        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0] },
          { document: pdfData1, password: "asdfasdf" },
        ]);
        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(2);

        const expectedPagesText = ["Document 1:Page 1", ""];
        for (let i = 1; i <= 2; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          expect(mergeText(textItems)).toEqual(expectedPagesText[i - 1]);
        }

        const page2 = await newPdfDoc.getPage(2);
        const annots = await page2.getAnnotations();
        expect(annots.length).toEqual(1);
        expect(annots[0].contentsObj.str).toEqual(
          "Bluebeam should be encrypting this."
        );

        await newLoadingTask.destroy();
        await loadingTask.destroy();
      });

      it("should skip invalid documents when merging PDFs", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("doc_1_3_pages.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const pdfData2 = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "doc_2_3_pages.pdf",
        });

        const data = await pdfDoc.extractPages([
          { document: null },
          { document: stringToBytes("This is not a PDF file.") },
          { document: pdfData2 },
        ]);
        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(6);

        for (let i = 1; i <= 6; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          expect(mergeText(textItems)).toEqual(
            `Document ${Math.ceil(i / 3)}:Page ${((i - 1) % 3) + 1}`
          );
        }

        await newLoadingTask.destroy();
        await loadingTask.destroy();
      });

      it("should skip pure XFA documents when merging PDFs", async function () {
        const xfaData = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "xfa_issue14315.pdf",
        });

        for (const enableXfa of [false, true]) {
          const loadingTask = getDocument(
            buildGetDocumentParams("doc_1_3_pages.pdf", { enableXfa })
          );
          const pdfDoc = await loadingTask.promise;

          const data = await pdfDoc.extractPages([
            { document: null },
            { document: xfaData },
          ]);
          const newLoadingTask = getDocument({ data });
          const newPdfDoc = await newLoadingTask.promise;
          expect(newPdfDoc.numPages)
            .withContext(`enableXfa: ${enableXfa}`)
            .toEqual(3);

          for (let i = 1; i <= 3; i++) {
            const pdfPage = await newPdfDoc.getPage(i);
            const { items: textItems } = await pdfPage.getTextContent();
            expect(mergeText(textItems))
              .withContext(`enableXfa: ${enableXfa}, page ${i}`)
              .toEqual(`Document 1:Page ${i}`);
          }

          await newLoadingTask.destroy();
          await loadingTask.destroy();
        }
      });

      it("merges a dynamic XFA document without NeedsRendering", async function () {
        const xfa =
          '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><config>' +
          "<dynamicRender>required</dynamicRender></config></xdp:xdp>";
        const xfaData = buildSinglePagePdf(
          "/MediaBox [0 0 100 100]",
          [streamObject(xfa)],
          "/AcroForm << /XFA 4 0 R >>"
        );
        const data = await extract(buildSinglePagePdf(), [
          { document: null },
          { document: xfaData },
        ]);
        expect(await inspect(data, doc => doc.numPages)).toEqual(2);
      });
    });

    describe("Page labels", function () {
      it("keeps the numbers of a range after a removed page", async function () {
        const page = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>";
        for (const start of ["", "/St 1"]) {
          const pdfData = buildPdf([
            "<< /Type /Catalog /Pages 2 0 R " +
              `/PageLabels << /Nums [0 << /S /D ${start} >>] >> >>`,
            "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R] /Count 4 >>",
            page,
            page,
            page,
            page,
          ]);
          for (const [includePages, expected] of [
            [
              [2, 3],
              ["3", "4"],
            ],
            [
              [1, 3],
              ["2", "4"],
            ],
          ]) {
            const data = await extract(pdfData, [
              { document: null, includePages },
            ]);
            expect(await inspect(data, doc => doc.getPageLabels()))
              .withContext(`Pages ${includePages}, "${start}"`)
              .toEqual(expected);
          }
        }
      });

      it("extract page and check labels", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("labelled_pages.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        let labels = await pdfDoc.getPageLabels();
        expect(labels).toEqual([
          "i" /* Page 0 */,
          "ii" /* Page 1 */,
          "iii" /* Page 2 */,
          "iv" /* Page 3 */,
          "1" /* Page 4 */,
          "2" /* Page 5 */,
          "3" /* Page 6 */,
          "a" /* Page 7 */,
          "b" /* Page 8 */,
          "4" /* Page 9 */,
          "5" /* Page 10 */,
        ]);

        const data = await pdfDoc.extractPages({
          document: null,
          includePages: [0, 1, 5, 7, 10],
        });
        await loadingTask.destroy();
        loadingTask = getDocument({ data });
        const newPdfDoc = await loadingTask.promise;
        labels = await newPdfDoc.getPageLabels();
        expect(labels).toEqual(["i", "ii", "2", "a", "5"]);
        await loadingTask.destroy();
      });

      it("extract pages with an inserted image and check labels", async function () {
        if (isNodeJS) {
          pending("Cannot create a bitmap from Node.js.");
        }
        let loadingTask = getDocument(
          buildGetDocumentParams("labelled_pages.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const bitmap = await getImageBitmap("firefox_logo.png");

        const data = await pdfDoc.extractPages([
          {
            document: null,
            includePages: [0, 1],
            pageIndices: [0, 1],
          },
          {
            image: bitmap,
            pageIndices: [2],
          },
          {
            document: null,
            includePages: [5],
            pageIndices: [3],
          },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        const newPdfDoc = await loadingTask.promise;
        const labels = await newPdfDoc.getPageLabels();
        expect(labels).toEqual(["i", "ii", "3", "2"]);
        await loadingTask.destroy();
      });
    });

    describe("Named destinations", function () {
      it("renames the destinations of links and buttons", async function () {
        const pdfData = buildSinglePagePdf(
          "/MediaBox [0 0 100 100] /Annots [4 0 R 5 0 R 6 0 R 7 0 R]",
          [
            "<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] " +
              "/Dest <FEFF4E2D> >>",
            "<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] /Dest /c1 >>",
            "<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] " +
              "/A << /S /GoToR /F (other.pdf) /D (c1) >> >>",
            "<< /Type /Annot /Subtype /Widget /Rect [0 0 10 10] /FT /Btn " +
              "/Ff 65536 /T (button) /A << /S /GoTo /D (c2) " +
              "/Next [<< /S /GoTo /D (c3) >>] >> >>",
          ],
          "/Names << /Dests << /Names [(c1) [3 0 R /Fit] (c2) [3 0 R /Fit] " +
            "(c3) [3 0 R /Fit] <FEFF4E2D> [3 0 R /Fit]] >> >>"
        );
        const data = await extract(pdfData, [
          { document: null },
          { document: null },
        ]);
        expect(await countInflated(data, "/Dest /c1")).toEqual(0);
        expect(await countInflated(data, "/D (c3_p2)")).toEqual(1);

        for (const [pageNumber, suffix] of [
          [1, ""],
          [2, "_p2"],
        ]) {
          const annotations = await getAnnotationsOf(data, pageNumber);
          expect(annotations.map(({ dest, unsafeUrl }) => dest ?? unsafeUrl))
            .withContext(`Page ${pageNumber}`)
            .toEqual([
              `\u4e2d${suffix}`,
              `c1${suffix}`,
              "other.pdf#c1",
              `c2${suffix}`,
            ]);
        }
        const destinations = await inspect(data, doc => doc.getDestinations());
        expect([...destinations.keys()].sort()).toEqual([
          "c1",
          "c1_p2",
          "c2",
          "c2_p2",
          "c3",
          "c3_p2",
          "\u4e2d",
          "\u4e2d_p2",
        ]);
      });

      it("renames the destination of an inline annotation", async function () {
        const data = await extract(
          buildSinglePagePdf(
            "/MediaBox [0 0 100 100] /Annots [<< /Type /Annot " +
              "/Subtype /Link /Rect [0 0 20 10] /Dest (c1) >>]",
            [],
            "/Names << /Dests << /Names [(c1) [3 0 R /Fit]] >> >>"
          ),
          [{ document: null }, { document: null }]
        );
        expect((await getAnnotationsOf(data, 1))[0].dest).toEqual("c1");
        expect((await getAnnotationsOf(data, 2))[0].dest).toEqual("c1_p2");
      });

      it("preserves name destinations and remote actions", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/Dests << /foo [3 0 R /Fit] >> >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
            "/MediaBox [0 0 100 100] /Annots [4 0 R 5 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] " +
            "/Dest /foo >>\nendobj\n",
          "5 0 obj\n<< /Type /Annot /Subtype /Link /Rect [10 0 20 10] " +
            "/A << /S /GoToR /F (other.pdf) /D (target) >> >>\nendobj\n",
        ];
        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        const annotations = await (await pdfDoc.getPage(1)).getAnnotations();
        expect(annotations.length).toEqual(2);
        expect(annotations[0].dest).toEqual("foo");
        expect(annotations[1].unsafeUrl).toEqual("other.pdf#target");

        const destinations = await pdfDoc.getDestinations();
        expect([...destinations.keys()]).toEqual(["foo"]);

        await loadingTask.destroy();
      });

      it("preserves Unicode destination names", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/Names << /Dests 4 0 R >> >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
            "/MediaBox [0 0 100 100] /Annots [5 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Names [<FEFF540D> [3 0 R /Fit]] >>\nendobj\n",
          "5 0 obj\n<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] " +
            "/Dest <FEFF540D> >>\nendobj\n",
        ];
        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        let destinations = await pdfDoc.getDestinations();
        expect([...destinations.keys()])
          .withContext("before extraction")
          .toEqual(["名"]);
        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        destinations = await pdfDoc.getDestinations();
        expect([...destinations.keys()])
          .withContext("after extraction")
          .toEqual(["名"]);
        await loadingTask.destroy();
      });

      it("keeps colliding deduplicated destination names unique", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("named_dest_collision_for_editor.pdf")
        );
        let pdfDoc = await loadingTask.promise;

        let destinations = await pdfDoc.getDestinations();
        expect([...destinations.keys()].sort()).toEqual(["foo", "foo_p2"]);

        const data = await pdfDoc.extractPages([
          { document: null },
          { document: null },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        destinations = await pdfDoc.getDestinations();
        expect([...destinations.keys()].sort()).toEqual([
          "foo",
          "foo_p2",
          "foo_p2_1",
          "foo_p2_p2",
        ]);

        const secondPage = await pdfDoc.getPage(2);
        const annots = await secondPage.getAnnotations();
        expect(annots.length).toEqual(2);
        expect(annots[0].dest).toEqual("foo_p2_1");
        expect(annots[1].dest).toEqual("foo_p2_p2");

        await loadingTask.destroy();
      });

      it("extract page and check destinations", async function () {
        let loadingTask = getDocument(buildGetDocumentParams("issue6204.pdf"));
        let pdfDoc = await loadingTask.promise;
        let pagesRef = await getPageRefs(pdfDoc);
        let destinations = await pdfDoc.getDestinations();
        expect(destinations).toEqual(
          new Map([
            ["Page.1", [pagesRef[0], { name: "XYZ" }, 0, 375, null]],
            ["Page.2", [pagesRef[1], { name: "XYZ" }, 0, 375, null]],
          ])
        );

        let data = await pdfDoc.extractPages([
          { document: null },
          { document: null },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(4);

        pagesRef = await getPageRefs(pdfDoc);
        destinations = await pdfDoc.getDestinations();
        expect(destinations).toEqual(
          new Map([
            ["Page.1", [pagesRef[0], { name: "XYZ" }, 0, 375, null]],
            ["Page.2", [pagesRef[1], { name: "XYZ" }, 0, 375, null]],
            ["Page.1_p3", [pagesRef[2], { name: "XYZ" }, 0, 375, null]],
            ["Page.2_p4", [pagesRef[3], { name: "XYZ" }, 0, 375, null]],
          ])
        );
        const expectedDests = ["Page.2", "Page.1", "Page.2_p4", "Page.1_p3"];
        for (let i = 1; i <= 4; i++) {
          const pdfPage = await pdfDoc.getPage(i);
          const annots = await pdfPage.getAnnotations();
          expect(annots.length).toEqual(1);
          expect(annots[0].dest).toEqual(expectedDests[i - 1]);
        }

        data = await pdfDoc.extractPages([
          { document: null },
          { document: null },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(8);

        pagesRef = await getPageRefs(pdfDoc);
        destinations = await pdfDoc.getDestinations();
        expect(destinations).toEqual(
          new Map([
            ["Page.1", [pagesRef[0], { name: "XYZ" }, 0, 375, null]],
            ["Page.2", [pagesRef[1], { name: "XYZ" }, 0, 375, null]],
            ["Page.1_p3", [pagesRef[2], { name: "XYZ" }, 0, 375, null]],
            ["Page.2_p4", [pagesRef[3], { name: "XYZ" }, 0, 375, null]],
            ["Page.1_p5", [pagesRef[4], { name: "XYZ" }, 0, 375, null]],
            ["Page.2_p6", [pagesRef[5], { name: "XYZ" }, 0, 375, null]],
            ["Page.1_p3_p7", [pagesRef[6], { name: "XYZ" }, 0, 375, null]],
            ["Page.2_p4_p8", [pagesRef[7], { name: "XYZ" }, 0, 375, null]],
          ])
        );
        expectedDests.push(
          "Page.2_p6",
          "Page.1_p5",
          "Page.2_p4_p8",
          "Page.1_p3_p7"
        );
        for (let i = 1; i <= 8; i++) {
          const pdfPage = await pdfDoc.getPage(i);
          const annots = await pdfPage.getAnnotations();
          expect(annots.length).toEqual(1);
          expect(annots[0].dest).toEqual(expectedDests[i - 1]);
        }
        await loadingTask.destroy();
      });

      it("extract pages and check deleted destinations", async function () {
        let loadingTask = getDocument(buildGetDocumentParams("issue6204.pdf"));
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null },
          { document: null, excludePages: [0] },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(3);

        const pagesRef = await getPageRefs(pdfDoc);
        const destinations = await pdfDoc.getDestinations();
        expect(destinations).toEqual(
          new Map([
            ["Page.1", [pagesRef[0], { name: "XYZ" }, 0, 375, null]],
            ["Page.2", [pagesRef[1], { name: "XYZ" }, 0, 375, null]],
          ])
        );
        const pdfPage = await pdfDoc.getPage(3);
        const annots = await pdfPage.getAnnotations();
        expect(annots.length).toEqual(0);

        await loadingTask.destroy();
      });
    });

    describe("Destinations with a page reference", function () {
      it("extract page and check destinations", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("extract_link.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        let pagesRef = await getPageRefs(pdfDoc);
        let pdfPage = await pdfDoc.getPage(1);
        let annotations = await pdfPage.getAnnotations();
        expect(annotations.length).toEqual(1);
        expect(annotations[0].dest[0]).toEqual(pagesRef[1]);

        const data = await pdfDoc.extractPages([
          { document: null },
          { document: null },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(4);

        pagesRef = await getPageRefs(pdfDoc);
        for (let i = 1; i <= 4; i += 2) {
          pdfPage = await pdfDoc.getPage(i);
          annotations = await pdfPage.getAnnotations();
          expect(annotations.length).toEqual(1);
          expect(annotations[0].dest[0]).toEqual(pagesRef[i]);
        }

        await loadingTask.destroy();
      });
    });

    describe("Struct trees", function () {
      it("renames the conflicting roles and IDs everywhere", async function () {
        const buildTaggedPdf = roleMap =>
          buildSinglePagePdf(
            "/MediaBox [0 0 100 100] /StructParents 0",
            [
              "<< /Type /StructTreeRoot /K 5 0 R /Namespaces [8 0 R] " +
                `/RoleMap << ${roleMap} >> /IDTree << /Names [<FEFF4E2D> 6 0 R] >> ` +
                "/ParentTree << /Nums [0 [6 0 R 7 0 R]] >> >>",
              "<< /Type /StructElem /S /TR /P 4 0 R /K [6 0 R 7 0 R] >>",
              "<< /Type /StructElem /S /TH /P 5 0 R /Pg 3 0 R /K 0 " +
                "/ID <FEFF4E2D> /NS 8 0 R >>",
              "<< /Type /StructElem /S /TD /P 5 0 R /Pg 3 0 R /K 1 " +
                "/A << /O /Table /Headers [<FEFF4E2D>] >> >>",
              "<< /Type /Namespace /NS <FEFF4E2D> >>",
            ],
            "/StructTreeRoot 4 0 R"
          );
        const pdfData = buildTaggedPdf("/Title /P");

        let data = await extract(pdfData);
        expect(await countInflated(data, "/Type /Namespace")).toEqual(1);

        data = await extract(pdfData, [
          { document: null },
          { document: buildTaggedPdf("/Chapter /Title /Title /H1") },
        ]);
        expect(await countInflated(data, "/Title_1 /H1")).toEqual(1);
        expect(await countInflated(data, "/Chapter /Title_1")).toEqual(1);
        // In the ID tree, the element and the headers of the cell.
        expect(await countInflated(data, "\xfe\xff\x4e\x2d\x00_\x001")).toEqual(
          3
        );
      });

      it("keeps the empty cells of a table", async function () {
        const pdfData = buildPdf([
          "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 5 0 R >>",
          "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/StructParents 0 >>",
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/StructParents 1 >>",
          "<< /Type /StructTreeRoot /K 6 0 R " +
            "/ParentTree << /Nums [0 [7 0 R] 1 [11 0 R]] >> >>",
          "<< /Type /StructElem /S /Document /P 5 0 R /K [7 0 R 8 0 R] >>",
          "<< /Type /StructElem /S /P /P 6 0 R /Pg 3 0 R /K 0 >>",
          "<< /Type /StructElem /S /Table /P 6 0 R /K [9 0 R 12 0 R] >>",
          "<< /Type /StructElem /S /TR /P 8 0 R /K [10 0 R 11 0 R] >>",
          "<< /Type /StructElem /S /TD /P 9 0 R >>",
          "<< /Type /StructElem /S /TD /P 9 0 R /Pg 4 0 R /K 0 >>",
          "<< /Type /StructElem /S /TR /P 8 0 R /K 13 0 R >>",
          "<< /Type /StructElem /S /TD /P 12 0 R /K [] >>",
        ]);
        let data = await extract(pdfData);
        expect(await countInflated(data, "/S /TR")).toEqual(2);
        expect(await countInflated(data, "/S /TD")).toEqual(3);
        const getRoles = ({ role, children }) =>
          children ? [role, ...children.map(getRoles)] : "content";
        const getPageRoles = async doc =>
          getRoles(await (await doc.getPage(2)).getStructTree());
        expect(await inspect(data, getPageRoles)).toEqual(
          await inspect(pdfData, getPageRoles)
        );

        // The table is only on the second page.
        data = await extract(pdfData, [{ document: null, includePages: [0] }]);
        expect(await countInflated(data, "/S /P")).toEqual(1);
        expect(await countInflated(data, "/S /T")).toEqual(0);
      });

      it("extracts a tagged page with a very long article thread", async function () {
        const BEADS = 20000;
        const beads = Array.from(
          { length: BEADS },
          (_, i) =>
            `<< /Type /Bead /P 3 0 R /R [0 0 9 9] ` +
            `/N ${4 + ((i + 1) % BEADS)} 0 R >>`
        );
        const data = await extract(
          buildSinglePagePdf(
            "/MediaBox [0 0 100 100] /B [4 0 R]",
            beads,
            "/StructTreeRoot << /Type /StructTreeRoot " +
              "/ParentTree << /Nums [] >> >>"
          )
        );
        expect(await countInflated(data, "/Bead")).toEqual(0);
      });

      it("preserves an indirect StructTreeRoot kid", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/StructTreeRoot 4 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /StructParents 0 " +
            "/MediaBox [0 0 100 100] >>\nendobj\n",
          "4 0 obj\n<< /Type /StructTreeRoot /K 5 0 R " +
            "/ParentTree 6 0 R /ParentTreeNextKey 1 >>\nendobj\n",
          "5 0 obj\n<< /Type /StructElem /S /P /P 4 0 R /Pg 3 0 R " +
            "/K 0 >>\nendobj\n",
          "6 0 obj\n<< /Nums [0 [5 0 R]] >>\nendobj\n",
        ];

        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        let page = await pdfDoc.getPage(1);
        expect((await page.getStructTree()).children[0].role).toEqual("P");
        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        page = await pdfDoc.getPage(1);
        const tree = await page.getStructTree();
        expect(tree.children.length).toEqual(1);
        expect(tree.children[0].role).toEqual("P");
        expect(tree.children[0].children[0].type).toEqual("content");
        await loadingTask.destroy();
      });

      it("extracts pages when the StructTreeRoot /K is dangling", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/StructTreeRoot 4 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
            "/MediaBox [0 0 100 100] >>\nendobj\n",
          "4 0 obj\n<< /Type /StructTreeRoot /K 99 0 R >>\nendobj\n",
        ];

        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        expect(data).not.toBeNull();
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(1);
        const page = await pdfDoc.getPage(1);
        expect((await page.getStructTree())?.children.length ?? 0).toEqual(0);
        await loadingTask.destroy();
      });

      it("preserves a root Link when its annotation is removed", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/StructTreeRoot 6 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] " +
            "/Count 2 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /StructParents 0 " +
            "/Annots [5 0 R] /MediaBox [0 0 100 100] >>\nendobj\n",
          "4 0 obj\n<< /Type /Page /Parent 2 0 R " +
            "/MediaBox [0 0 100 100] >>\nendobj\n",
          "5 0 obj\n<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] " +
            "/StructParent 1 /Dest [4 0 R /Fit] >>\nendobj\n",
          "6 0 obj\n<< /Type /StructTreeRoot /K 7 0 R " +
            "/ParentTree 8 0 R /ParentTreeNextKey 2 >>\nendobj\n",
          "7 0 obj\n<< /Type /StructElem /S /Link /P 6 0 R /Pg 3 0 R " +
            "/K 0 >>\nendobj\n",
          "8 0 obj\n<< /Nums [0 [7 0 R] 1 7 0 R] >>\nendobj\n",
        ];

        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        let page = await pdfDoc.getPage(1);
        expect((await page.getStructTree()).children[0].role).toEqual("Link");

        const data = await pdfDoc.extractPages([
          { document: null, excludePages: [1] },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(1);
        page = await pdfDoc.getPage(1);
        expect((await page.getAnnotations()).length).toEqual(0);
        const tree = await page.getStructTree();
        expect(tree.children.length).toEqual(1);
        expect(tree.children[0].role).toEqual("Span");
        expect(tree.children[0].children[0].type).toEqual("content");
        await loadingTask.destroy();
      });

      it("preserves OBJR structure children", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/StructTreeRoot 4 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /StructParents 0 " +
            "/MediaBox [0 0 100 100] /Annots [8 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /StructTreeRoot /K [5 0 R] " +
            "/ParentTree 7 0 R /ParentTreeNextKey 2 >>\nendobj\n",
          "5 0 obj\n<< /Type /StructElem /S /Document /P 4 0 R " +
            "/K 6 0 R >>\nendobj\n",
          "6 0 obj\n<< /Type /StructElem /S /Link /P 5 0 R /Pg 3 0 R " +
            "/K 9 0 R >>\nendobj\n",
          "7 0 obj\n<< /Nums [0 [6 0 R] 1 6 0 R] >>\nendobj\n",
          "8 0 obj\n<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] " +
            "/StructParent 1 >>\nendobj\n",
          "9 0 obj\n<< /Type /OBJR /Obj 8 0 R /Pg 3 0 R >>\nendobj\n",
        ];

        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        let page = await pdfDoc.getPage(1);
        let tree = await page.getStructTree();
        expect(tree.children[0].children[0].children[0].type).toEqual(
          "annotation"
        );
        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        page = await pdfDoc.getPage(1);
        tree = await page.getStructTree();
        expect(tree.children.length).toEqual(1);
        expect(tree.children[0].role).toEqual("Document");
        expect(tree.children[0].children[0].role).toEqual("Link");
        expect(tree.children[0].children[0].children[0].type).toEqual(
          "annotation"
        );
        await loadingTask.destroy();
      });

      it("doesn't resurrect removed pages referenced through an OBJR", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/StructTreeRoot 4 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R 10 0 R] " +
            "/Count 2 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /StructParents 0 " +
            "/MediaBox [0 0 100 100] /Annots [8 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /StructTreeRoot /K [5 0 R] " +
            "/ParentTree 7 0 R /ParentTreeNextKey 2 >>\nendobj\n",
          "5 0 obj\n<< /Type /StructElem /S /Document /P 4 0 R " +
            "/K 6 0 R >>\nendobj\n",
          "6 0 obj\n<< /Type /StructElem /S /Link /P 5 0 R /Pg 3 0 R " +
            "/K 9 0 R >>\nendobj\n",
          "7 0 obj\n<< /Nums [0 [6 0 R] 1 6 0 R] >>\nendobj\n",
          "8 0 obj\n<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] " +
            "/StructParent 1 /A << /S /GoTo /D [10 0 R /Fit] >> >>\nendobj\n",
          "9 0 obj\n<< /Type /OBJR /Obj 8 0 R /Pg 3 0 R >>\nendobj\n",
          "10 0 obj\n<< /Type /Page /Parent 2 0 R " +
            "/MediaBox [0 0 100 100] >>\nendobj\n",
        ];

        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0] },
        ]);
        await loadingTask.destroy();

        expect(data).toBeInstanceOf(Uint8Array);
        const output = bytesToString(data);
        const pageObjects = output.match(/\/Type\s*\/Page(?![A-Za-z])/g) || [];
        expect(pageObjects.length).toEqual(1);

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(1);
        await loadingTask.destroy();
      });

      it("preserves revisioned structure attributes", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/StructTreeRoot 4 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /StructParents 0 " +
            "/MediaBox [0 0 100 100] >>\nendobj\n",
          "4 0 obj\n<< /Type /StructTreeRoot /K [5 0 R] " +
            "/ParentTree 7 0 R /ParentTreeNextKey 1 >>\nendobj\n",
          "5 0 obj\n<< /Type /StructElem /S /Document /P 4 0 R " +
            "/K 6 0 R >>\nendobj\n",
          "6 0 obj\n<< /Type /StructElem /S /P /P 5 0 R /Pg 3 0 R /K 0 " +
            "/A [<< /O /Layout /Placement /Block >> 0] >>\nendobj\n",
          "7 0 obj\n<< /Nums [0 [6 0 R]] >>\nendobj\n",
        ];
        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        const pdfString = bytesToString(data);
        expect(pdfString).toContain("/O /Layout");
        expect(pdfString).toContain("/Placement");
        expect(pdfString).toMatch(
          /\/A\s+\[<<\s+\/O\s+\/Layout\s+\/Placement\s+\/Block>>\s+0\]/
        );

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        const tree = await (await pdfDoc.getPage(1)).getStructTree();
        expect(tree.children[0].role).toEqual("Document");
        expect(tree.children[0].children[0].role).toEqual("P");
        await loadingTask.destroy();
      });

      it("remaps indirect table header ids when deduplicating struct trees", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/StructTreeRoot 4 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /StructParents 0 " +
            "/MediaBox [0 0 100 100] >>\nendobj\n",
          "4 0 obj\n<< /Type /StructTreeRoot /K [5 0 R] " +
            "/ParentTree 9 0 R /ParentTreeNextKey 1 /IDTree 10 0 R >>\nendobj\n",
          "5 0 obj\n<< /Type /StructElem /S /Table /P 4 0 R /Pg 3 0 R " +
            "/K [6 0 R 7 0 R] >>\nendobj\n",
          "6 0 obj\n<< /Type /StructElem /S /TH /P 5 0 R /Pg 3 0 R " +
            "/ID (h1) /K 0 >>\nendobj\n",
          "7 0 obj\n<< /Type /StructElem /S /TD /P 5 0 R /Pg 3 0 R /K 1 " +
            "/A << /O /Table /Headers [8 0 R] >> >>\nendobj\n",
          "8 0 obj\n(h1)\nendobj\n",
          "9 0 obj\n<< /Nums [0 [6 0 R 7 0 R]] >>\nendobj\n",
          "10 0 obj\n<< /Names [(h1) 6 0 R] >>\nendobj\n",
        ];

        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null },
          { document: null },
        ]);
        await loadingTask.destroy();

        const pdfString = bytesToString(data);
        expect(pdfString).toContain("/ID (h1_1)");
        expect(pdfString).toContain("/Headers [(h1_1)]");

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(2);
        await loadingTask.destroy();
      });

      it("uses the next available ParentTree key", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/StructTreeRoot 4 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /StructParents 0 " +
            "/MediaBox [0 0 100 100] /Annots [8 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /StructTreeRoot /K [5 0 R] " +
            "/ParentTree 7 0 R /ParentTreeNextKey 9 >>\nendobj\n",
          "5 0 obj\n<< /Type /StructElem /S /Document /P 4 0 R " +
            "/K 6 0 R >>\nendobj\n",
          "6 0 obj\n<< /Type /StructElem /S /P /P 5 0 R /Pg 3 0 R " +
            "/K 0 >>\nendobj\n",
          "7 0 obj\n<< /Nums [0 9 0 R 1 6 0 R] >>\nendobj\n",
          "8 0 obj\n<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] " +
            "/StructParent 1 >>\nendobj\n",
          "9 0 obj\n<< /Type /StructElem /S /Span /Pg 3 0 R " +
            "/K 0 >>\nendobj\n",
        ];

        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        expect(countMarker(data, "/ParentTreeNextKey 2")).toEqual(1);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(1);
        await loadingTask.destroy();
      });

      it("extract pages and merge struct trees", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("two_paragraphs.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        let pdfPage = await pdfDoc.getPage(1);
        const structTree = await pdfPage.getStructTree();
        expect(structTree).toEqual({
          children: [
            {
              role: "Document",
              children: [
                {
                  role: "Sect",
                  children: [
                    {
                      role: "P",
                      children: [{ type: "content", id: "p19R_mc0" }],
                      lang: "EN-US",
                    },
                    {
                      role: "P",
                      children: [{ type: "content", id: "p19R_mc1" }],
                      lang: "EN-US",
                    },
                  ],
                },
              ],
            },
          ],
          role: "Root",
        });
        const filterItems = item =>
          item.type === "beginMarkedContentProps"
            ? item.id
            : (item.str ?? null);
        let { items } = await pdfPage.getTextContent({
          enableNormalization: false,
        });
        expect(items.map(filterItems)).toEqual([
          "p19R_mc0",
          "The ﬁrst paragraph.",
          null,
          "p19R_mc1",
          "",
          "The second paragraph.",
          null,
        ]);

        const data = await pdfDoc.extractPages([
          { document: null },
          { document: null },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(2);
        pdfPage = await pdfDoc.getPage(1);
        const structTree1 = await pdfPage.getStructTree();
        expect(structTree1).toEqual({
          children: [
            {
              role: "Document",
              children: [
                {
                  role: "Sect",
                  children: [
                    {
                      role: "P",
                      children: [{ type: "content", id: "p4R_mc0" }],
                      lang: "EN-US",
                    },
                    {
                      role: "P",
                      children: [{ type: "content", id: "p4R_mc1" }],
                      lang: "EN-US",
                    },
                  ],
                },
              ],
            },
          ],
          role: "Root",
        });

        ({ items } = await pdfPage.getTextContent({
          enableNormalization: false,
        }));
        expect(items.map(filterItems)).toEqual([
          "p4R_mc0",
          "The ﬁrst paragraph.",
          null,
          "p4R_mc1",
          "",
          "The second paragraph.",
          null,
        ]);

        pdfPage = await pdfDoc.getPage(2);
        const structTree2 = await pdfPage.getStructTree();
        expect(structTree2).toEqual({
          children: [
            {
              role: "Document",
              children: [
                {
                  role: "Sect",
                  children: [
                    {
                      role: "P",
                      children: [{ type: "content", id: "p19R_mc0" }],
                      lang: "EN-US",
                    },
                    {
                      role: "P",
                      children: [{ type: "content", id: "p19R_mc1" }],
                      lang: "EN-US",
                    },
                  ],
                },
              ],
            },
          ],
          role: "Root",
        });

        ({ items } = await pdfPage.getTextContent({
          enableNormalization: false,
        }));
        expect(items.map(filterItems)).toEqual([
          "p19R_mc0",
          "The ﬁrst paragraph.",
          null,
          "p19R_mc1",
          "",
          "The second paragraph.",
          null,
        ]);

        await loadingTask.destroy();
      });

      it("extract pages with a removed link", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("paragraph_and_link.pdf")
        );
        let pdfDoc = await loadingTask.promise;

        const data = await pdfDoc.extractPages([
          { document: null, excludePages: [1] },
          { document: null },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(3);
        let pdfPage = await pdfDoc.getPage(1);
        let structTree = await pdfPage.getStructTree();
        expect(structTree).toEqual({
          children: [
            {
              role: "Document",
              children: [
                {
                  role: "Sect",
                  children: [
                    {
                      role: "P",
                      children: [{ type: "content", id: "p4R_mc0" }],
                      lang: "EN-US",
                    },
                    {
                      role: "P",
                      children: [{ type: "content", id: "p4R_mc3" }],
                      lang: "EN-US",
                    },
                    {
                      role: "P",
                      children: [{ type: "content", id: "p4R_mc6" }],
                      lang: "EN-US",
                    },
                  ],
                },
              ],
            },
          ],
          role: "Root",
        });

        pdfPage = await pdfDoc.getPage(2);
        structTree = await pdfPage.getStructTree();

        expect(structTree).toEqual({
          children: [
            {
              role: "Document",
              children: [
                {
                  role: "Sect",
                  children: [
                    {
                      role: "P",
                      children: [{ type: "content", id: "p23R_mc0" }],
                      lang: "EN-US",
                    },
                    {
                      role: "P",
                      children: [
                        {
                          role: "Reference",
                          children: [{ type: "content", id: "p23R_mc2" }],
                          lang: "EN-US",
                        },
                        { type: "content", id: "p23R_mc3" },
                      ],
                      lang: "EN-US",
                    },
                    {
                      role: "P",
                      children: [{ type: "content", id: "p23R_mc6" }],
                      lang: "EN-US",
                    },
                  ],
                },
              ],
            },
          ],
          role: "Root",
        });
        await loadingTask.destroy();
      });
    });

    describe("Extract pages and reorganize them", function () {
      it("inserts an image between unusual pages", async function () {
        if (isNodeJS) {
          pending("Cannot create a bitmap from Node.js.");
        }
        for (const [entries, view] of [
          ["/MediaBox [0 0 1000 150]", [0, 0, 1000, 150]],
          ["/MediaBox [0 0 100 100] /UserUnit 10", [0, 0, 1000, 1000]],
        ]) {
          const data = await extract(buildSinglePagePdf(entries), [
            { document: null },
            { image: await getImageBitmap("firefox_logo.png") },
          ]);
          await inspect(data, async doc => {
            const pdfPage = await doc.getPage(2);
            expect(pdfPage.view).withContext(entries).toEqual(view);
            const { fnArray, argsArray } = await pdfPage.getOperatorList();
            const matrix = argsArray[fnArray.indexOf(OPS.transform)];
            expect(matrix[3])
              .withContext(entries)
              .toBeGreaterThanOrEqual(view[3] / 2);
          });
        }
      });

      it("ignores the invalid entries of Annots", async function () {
        const data = await extract(
          buildSinglePagePdf(
            "/MediaBox [0 0 100 100] /Annots [99 0 R null 4 0 R]",
            ["<< /Type /Annot /Subtype /Text /Rect [0 0 20 10] >>"]
          )
        );
        expect((await getAnnotationsOf(data)).length).toEqual(1);
      });

      it("doesn't keep anything from the removed pages", async function () {
        const widget = "/Type /Annot /Subtype /Widget /Rect [0 0 20 10]";
        const pdfData = buildPdf([
          "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 14 0 R " +
            "/AcroForm << /Fields [8 0 R 9 0 R 10 0 R 11 0 R] >> >>",
          "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>",
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/StructParents 0 /Annots [8 0 R 9 0 R 12 0 R] >>",
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/StructParents 1 /Contents 6 0 R /Annots [10 0 R 13 0 R] >>",
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Contents 7 0 R >>",
          streamObject("% Secret page 2"),
          streamObject("% Secret page 3"),
          `<< ${widget} /FT /Btn /Ff 65536 /T (go) ` +
            "/A << /S /GoTo /D [4 0 R /Fit] >> >>",
          `<< ${widget} /FT /Btn /Ff 65536 /T (reset) ` +
            "/A << /S /ResetForm /Fields [8 0 R 10 0 R 11 0 R] >> >>",
          `<< ${widget} /FT /Tx /T (other) /V (Secret value) >>`,
          "<< /FT /Tx /T (shared) /Kids [12 0 R 13 0 R] >>",
          `<< ${widget} /Parent 11 0 R >>`,
          `<< ${widget} /Parent 11 0 R /TU (Secret tooltip) >>`,
          "<< /Type /StructTreeRoot /K 15 0 R " +
            "/ParentTree << /Nums [0 [16 0 R] 1 [17 0 R]] >> >>",
          "<< /Type /StructElem /S /Document /P 14 0 R /K [16 0 R 17 0 R] >>",
          "<< /Type /StructElem /S /P /P 15 0 R /Pg 3 0 R /K 0 " +
            "/Ref [17 0 R] >>",
          "<< /Type /StructElem /S /P /P 15 0 R /Pg 4 0 R /K 0 " +
            "/ActualText (Secret text) >>",
        ]);
        let data = await extract(pdfData, [
          { document: null, includePages: [0] },
        ]);
        expect(await countInflated(data, "Secret")).toEqual(0);
        const annotations = await getAnnotationsOf(data);
        expect(annotations.map(({ fieldName }) => fieldName)).toEqual([
          "go",
          "reset",
          "shared",
        ]);
        // The kept button and the field with a widget on the kept page.
        expect(annotations[1].resetForm.refs.length).toEqual(2);

        data = await extract(pdfData);
        expect(await countInflated(data, "Secret")).toEqual(5);
        expect(await countInflated(data, "/Ref [")).toEqual(1);
      });

      it("extract page and check destinations", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("tracemonkey.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [1, 3, 5], pageIndices: [1, 2, 0] },
        ]);
        await loadingTask.destroy();
        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(3);

        // Page 6 in the original document.
        const firstPage = await pdfDoc.getPage(1);
        let { items: textItems } = await firstPage.getTextContent();
        expect(
          mergeText(textItems).includes("4. Nested Trace Tree Formation")
        ).toBeTrue();

        // Page 2 in the original document.
        const secondPage = await pdfDoc.getPage(2);
        ({ items: textItems } = await secondPage.getTextContent());
        expect(
          mergeText(textItems).includes("2. Overview: Example Tracing Run")
        ).toBeTrue();

        // Page 4 in the original document.
        const thirdPage = await pdfDoc.getPage(3);
        ({ items: textItems } = await thirdPage.getTextContent());
        expect(mergeText(textItems).includes("3. Trace Trees")).toBeTrue();

        await loadingTask.destroy();
      });

      describe("FreeText appearances during extraction (bug 2094622)", function () {
        const koreanText = "한글";
        let loadingTask;

        afterEach(async () => {
          await loadingTask?.destroy();
          loadingTask = undefined;
        });

        async function extractAnnotation(printToPDF) {
          // With three pages, output font refs can collide with source pages.
          loadingTask = getDocument({ data: buildEmptyPagePdf(3) });
          const source = await loadingTask.promise;
          for (const [pageIndex, value] of [koreanText, "Excluded"].entries()) {
            source.annotationStorage.setValue(
              `pdfjs_internal_editor_${pageIndex}`,
              {
                annotationType: AnnotationEditorType.FREETEXT,
                rect: [12, 34, 56, 78],
                rotation: 0,
                fontSize: 10,
                color: [0, 0, 0],
                value,
                pageIndex,
              }
            );
          }
          const data = await source.extractPages(
            [{ document: null, includePages: [0] }],
            null,
            { printToPDF }
          );
          await loadingTask.destroy();

          loadingTask = getDocument({ data });
          const extracted = await loadingTask.promise;
          expect(extracted.numPages).toBe(1);
          const page = await extracted.getPage(1);
          const annotations = await page.getAnnotations();
          expect(annotations.length).toBe(1);
          const [annotation] = annotations;
          expect(annotation.contentsObj.str).toBe(koreanText);
          return annotation;
        }

        it("embeds the platform appearance for the selected page", async function () {
          const printToPDF = jasmine
            .createSpy("printToPDF")
            .and.returnValue(
              buildGeneratedAppearancePdf([
                "BT /F1 10 Tf 1 0 0 1 2 22 Tm (Generated appearance) Tj ET",
              ])
            );
          const annotation = await extractAnnotation(printToPDF);
          expect(printToPDF).toHaveBeenCalledOnceWith([
            { data: jasmine.objectContaining({ text: koreanText }) },
          ]);
          expect(annotation.hasAppearance).toBeTrue();
          expect(annotation.textContent).toEqual(["Generated appearance"]);
        });

        it("preserves unsupported text when no platform appearance is available", async function () {
          const annotation = await extractAnnotation();
          expect(annotation.hasAppearance).toBeFalse();
        });
      });

      it("save an ink annotation on a cloned page", async function () {
        let loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
        let pdfDoc = await loadingTask.promise;

        // Mirror the viewer: copy page 1 and paste the copy right after it.
        pdfDoc.pagesMapper.copyPages(new Uint32Array([1]));
        pdfDoc.pagesMapper.pastePages(1);
        expect(pdfDoc.pagesMapper.pagesNumber).toEqual(2);

        // Model the annotationStorage entries after clonePage(): the original
        // stays at viewer page index 0 and the copy gets an entry at index 1.
        // Both viewer pages map to source page 0.
        const inkAnnotation = {
          annotationType: AnnotationEditorType.INK,
          rect: [50, 50, 200, 200],
          rotation: 0,
          structTreeParentId: null,
          popupRef: "",
          color: [0, 0, 255],
          opacity: 1,
          thickness: 2,
          paths: {
            lines: [
              new Float32Array([
                0,
                0,
                0,
                0,
                50,
                200,
                NaN,
                NaN,
                NaN,
                NaN,
                200,
                50,
              ]),
            ],
            points: [[50, 200, 100, 100, 200, 50]],
          },
          isCopy: true,
        };

        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          ...inkAnnotation,
          pageIndex: 0,
        });
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_1", {
          ...inkAnnotation,
          color: [255, 0, 0],
          pageIndex: 1,
          isClone: true,
        });

        const { pageInfos, copyLevels } = pdfDoc.pagesMapper.extractPages(
          new Set([1, 2])
        );
        const data = await pdfDoc.extractPages(pageInfos, copyLevels);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(2);

        // Each page must have the expected color and a distinct annotation ID.
        const annotationIds = [];
        for (let i = 1; i <= 2; i++) {
          const pdfPage = await pdfDoc.getPage(i);
          const annotations = await pdfPage.getAnnotations();
          expect(annotations.length).withContext(`Page ${i}`).toEqual(1);
          expect(annotations[0].annotationType)
            .withContext(`Page ${i}`)
            .toEqual(AnnotationType.INK);
          expect(Array.from(annotations[0].color))
            .withContext(`Page ${i}`)
            .toEqual(i === 1 ? [0, 0, 255] : [255, 0, 0]);
          annotationIds.push(annotations[0].id);
        }
        expect(new Set(annotationIds).size).toEqual(2);

        await loadingTask.destroy();
      });

      it("keeps distinct annotations when a clone moves before its original", async function () {
        let loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
        let pdfDoc = await loadingTask.promise;

        pdfDoc.pagesMapper.copyPages(new Uint32Array([1]));
        pdfDoc.pagesMapper.pastePages(1);

        const freeText = {
          annotationType: AnnotationEditorType.FREETEXT,
          rect: [12, 34, 56, 78],
          rotation: 0,
          fontSize: 10,
          color: [0, 0, 0],
        };
        const original = {
          ...freeText,
          value: "on the original",
          pageIndex: 0,
        };
        const clone = {
          ...freeText,
          value: "on the clone",
          pageIndex: 1,
          isClone: true,
        };
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", original);
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_1", clone);

        // Move the clone before the original and update both editor page
        // indices to match.
        pdfDoc.pagesMapper.movePages(new Set([2]), [2], 0);
        expect(pdfDoc.pagesMapper.getPrevPageNumber(1)).toEqual(2);
        expect(pdfDoc.pagesMapper.getPrevPageNumber(2)).toEqual(1);
        clone.pageIndex = 0;
        original.pageIndex = 1;

        const { pageInfos, copyLevels } =
          pdfDoc.pagesMapper.getPageMappingForSaving();
        const data = await pdfDoc.extractPages(pageInfos, copyLevels);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(2);

        for (let i = 1; i <= 2; i++) {
          const pdfPage = await pdfDoc.getPage(i);
          const annotations = await pdfPage.getAnnotations();
          expect(annotations.map(a => a.contentsObj?.str)).toEqual([
            i === 1 ? "on the clone" : "on the original",
          ]);
        }

        await loadingTask.destroy();
      });

      it("only keeps the annotations of the extracted copy of a page", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("three_pages_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;

        // Copy page 1 and paste it at the end: source page 0 is now at the
        // viewer positions 1 and 4.
        pdfDoc.pagesMapper.copyPages(new Uint32Array([1]));
        pdfDoc.pagesMapper.pastePages(3);
        expect(pdfDoc.pagesMapper.pagesNumber).toEqual(4);

        const freeText = {
          annotationType: AnnotationEditorType.FREETEXT,
          rect: [12, 34, 56, 78],
          rotation: 0,
          fontSize: 10,
          color: [0, 0, 0],
        };
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          ...freeText,
          value: "on the original",
          pageIndex: 0,
        });
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_1", {
          ...freeText,
          value: "on the clone",
          pageIndex: 3,
          isClone: true,
        });

        // Extract the clone only: the annotation of the original must not be
        // written on it.
        const { pageInfos, copyLevels } = pdfDoc.pagesMapper.extractPages(
          new Set([4])
        );
        const data = await pdfDoc.extractPages(pageInfos, copyLevels);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(1);

        const pdfPage = await pdfDoc.getPage(1);
        const annotations = await pdfPage.getAnnotations();
        expect(annotations.map(a => a.contentsObj?.str)).toEqual([
          "on the clone",
        ]);

        await loadingTask.destroy();
      });

      it("keeps a shared stamp image when extracting only a copied page", async function () {
        if (isNodeJS) {
          pending("Cannot create a bitmap from Node.js.");
        }
        const bitmap = await getImageBitmap("firefox_logo.png");

        let loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
        let pdfDoc = await loadingTask.promise;

        pdfDoc.pagesMapper.copyPages(new Uint32Array([1]));
        pdfDoc.pagesMapper.pastePages(1);

        const stamp = {
          annotationType: AnnotationEditorType.STAMP,
          rect: [12, 34, 56, 78],
          rotation: 0,
          bitmapId: "im1",
        };
        // Model stamp serialization: both entries share a bitmapId, but only
        // one carries the bitmap data.
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          ...stamp,
          bitmap,
          pageIndex: 0,
        });
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_1", {
          ...stamp,
          pageIndex: 1,
          isClone: true,
          isCopy: true,
        });

        const { pageInfos, copyLevels } = pdfDoc.pagesMapper.extractPages(
          new Set([2])
        );
        const data = await pdfDoc.extractPages(pageInfos, copyLevels);
        expect(data).not.toBeNull();
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(1);

        const pdfPage = await pdfDoc.getPage(1);
        const annotations = await pdfPage.getAnnotations();
        expect(annotations.length).toEqual(1);
        expect(annotations[0].annotationType).toEqual(AnnotationType.STAMP);

        const opList = await pdfPage.getOperatorList();
        expect(opList.fnArray).toContain(OPS.paintImageXObject);

        await loadingTask.destroy();
      });

      for (const deleteHighlight of [false, true]) {
        it(`preserves ${deleteHighlight ? "highlight" : "popup-only"} deletion when extracting pages`, async function () {
          let loadingTask = getDocument(
            buildGetDocumentParams("highlight_popup.pdf")
          );
          let pdfDoc = await loadingTask.promise;
          pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
            annotationType: AnnotationEditorType.HIGHLIGHT,
            id: "24R",
            pageIndex: 0,
            deleted: deleteHighlight,
            popup: { deleted: true },
            popupRef: "25R",
          });

          const data = await pdfDoc.extractPages([{ document: null }]);
          await loadingTask.destroy();

          loadingTask = getDocument({ data });
          pdfDoc = await loadingTask.promise;
          const annotations = await (await pdfDoc.getPage(1)).getAnnotations();
          if (deleteHighlight) {
            expect(annotations).toEqual([]);
          } else {
            expect(annotations.length).toEqual(1);
            expect(annotations[0].annotationType).toEqual(
              AnnotationType.HIGHLIGHT
            );
            expect(annotations[0].popupRef).toBeNull();
            expect(annotations[0].contentsObj.str).toEqual("");
          }
          await loadingTask.destroy();
        });
      }

      it("places new annotations on the correct page after reordering (bug 2027682)", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("doc_1_3_pages.pdf")
        );
        let pdfDoc = await loadingTask.promise;

        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          annotationType: AnnotationEditorType.FREETEXT,
          rect: [12, 34, 56, 78],
          rotation: 0,
          fontSize: 10,
          color: [0, 0, 0],
          value: "on source page 2",
          pageIndex: 1,
        });

        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0, 1, 2], pageIndices: [2, 0, 1] },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(3);

        for (let i = 1; i <= 3; i++) {
          const pdfPage = await pdfDoc.getPage(i);
          const annotations = await pdfPage.getAnnotations();
          const hasNew = annotations.some(
            a => a.contentsObj?.str === "on source page 2"
          );
          if (i === 1) {
            expect(hasNew).withContext(`Page ${i}`).toBeTrue();
          } else {
            expect(hasNew).withContext(`Page ${i}`).toBeFalse();
          }
        }

        await loadingTask.destroy();
      });

      it("does not bleed new annotations across documents when merging (bug 2027682)", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("doc_1_3_pages.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const pdfData2 = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "doc_2_3_pages.pdf",
        });

        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          annotationType: AnnotationEditorType.FREETEXT,
          rect: [12, 34, 56, 78],
          rotation: 0,
          fontSize: 10,
          color: [0, 0, 0],
          value: "primary page 1",
          pageIndex: 0,
        });

        const data = await pdfDoc.extractPages([
          { document: pdfData2 },
          { document: null },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(6);

        for (let i = 1; i <= 6; i++) {
          const pdfPage = await pdfDoc.getPage(i);
          const annotations = await pdfPage.getAnnotations();
          const hasNew = annotations.some(
            a => a.contentsObj?.str === "primary page 1"
          );
          if (i === 4) {
            expect(hasNew).withContext(`Page ${i}`).toBeTrue();
          } else {
            expect(hasNew).withContext(`Page ${i}`).toBeFalse();
          }
        }

        await loadingTask.destroy();
      });

      it("places annotations correctly after the user reorganizes pages in the viewer (bug 2027682)", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("page_with_number.pdf")
        );
        const pdfDoc = await loadingTask.promise;

        // Simulate the user moving source page 1 (1-based) to UI position 5,
        // mirroring what the viewer's pagesMapper records on a drag-drop. The
        // annotation editor is then rebound to that new UI position, so its
        // pageIndex (=4 in 0-based) reflects where the editor *currently* is,
        // not where its source page is.
        pdfDoc.pagesMapper.movePages(new Set([1]), [1], 5);

        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          annotationType: AnnotationEditorType.FREETEXT,
          rect: [12, 34, 56, 78],
          rotation: 0,
          fontSize: 10,
          color: [0, 0, 0],
          value: "moved annotation",
          pageIndex: 4,
        });

        // Export-all reflecting the post-reorganize layout: source 0 ends at
        // output 4, the others shift down by one.
        const data = await pdfDoc.extractPages([
          {
            document: null,
            includePages: [0, 1, 2, 3, 4],
            pageIndices: [4, 0, 1, 2, 3],
          },
        ]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(5);

        for (let i = 1; i <= 5; i++) {
          const pdfPage = await newPdfDoc.getPage(i);
          const annotations = await pdfPage.getAnnotations();
          const hasNew = annotations.some(
            a => a.contentsObj?.str === "moved annotation"
          );
          if (i === 5) {
            expect(hasNew).withContext(`Page ${i}`).toBeTrue();
          } else {
            expect(hasNew).withContext(`Page ${i}`).toBeFalse();
          }
        }

        await newLoadingTask.destroy();
      });

      it("fills missing pageIndices with the first free slots", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("tracemonkey.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [1, 3, 5], pageIndices: [1] },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(3);

        // Page 4 in the original document should occupy the first free slot.
        let pdfPage = await pdfDoc.getPage(1);
        let { items: textItems } = await pdfPage.getTextContent();
        expect(mergeText(textItems).includes("3. Trace Trees")).toBeTrue();

        // Page 2 in the original document keeps its explicit destination slot.
        pdfPage = await pdfDoc.getPage(2);
        ({ items: textItems } = await pdfPage.getTextContent());
        expect(
          mergeText(textItems).includes("2. Overview: Example Tracing Run")
        ).toBeTrue();

        // Page 6 in the original document should occupy the remaining free
        // slot.
        pdfPage = await pdfDoc.getPage(3);
        ({ items: textItems } = await pdfPage.getTextContent());
        expect(
          mergeText(textItems).includes("4. Nested Trace Tree Formation")
        ).toBeTrue();

        await loadingTask.destroy();
      });

      it("fills pages around an explicitly placed image", async function () {
        if (isNodeJS) {
          pending("Cannot create a bitmap from Node.js.");
        }

        let loadingTask = getDocument(
          buildGetDocumentParams("three_pages_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const bitmap = await getImageBitmap("firefox_logo.png");
        const data = await pdfDoc.extractPages([
          { image: bitmap, pageIndices: [1] },
          { document: null, includePages: [0, 1] },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(3);

        let pdfPage = await pdfDoc.getPage(1);
        let { items: textItems } = await pdfPage.getTextContent();
        expect(mergeText(textItems)).toEqual("1");

        pdfPage = await pdfDoc.getPage(2);
        ({ items: textItems } = await pdfPage.getTextContent());
        expect(mergeText(textItems)).toEqual("");

        pdfPage = await pdfDoc.getPage(3);
        ({ items: textItems } = await pdfPage.getTextContent());
        expect(mergeText(textItems)).toEqual("2");

        await loadingTask.destroy();
      });

      it("extracts only an image when all source pages are excluded", async function () {
        if (isNodeJS) {
          pending("Cannot create a bitmap from Node.js.");
        }
        let loadingTask = getDocument(buildGetDocumentParams("empty.pdf"));
        let pdfDoc = await loadingTask.promise;
        const bitmap = await getImageBitmap("firefox_logo.png");

        const data = await pdfDoc.extractPages([
          { document: null, excludePages: [0] },
          { image: bitmap },
        ]);
        expect(data).not.toBeNull();
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(1);

        const pdfPage = await pdfDoc.getPage(1);
        const { fnArray } = await pdfPage.getOperatorList();
        expect(fnArray).toContain(OPS.paintImageXObject);

        await loadingTask.destroy();
      });

      it("returns null when every source page is excluded", async function () {
        const loadingTask = getDocument(buildGetDocumentParams("basicapi.pdf"));
        const pdfDoc = await loadingTask.promise;

        const data = await pdfDoc.extractPages([
          { document: null, excludePages: [[0, 2]] },
        ]);
        expect(data).toBeNull();

        await loadingTask.destroy();
      });

      it("preserves EmbeddedFiles (attachments) when extracting pages", async function () {
        let loadingTask = getDocument(buildGetDocumentParams("attachment.pdf"));
        let pdfDoc = await loadingTask.promise;

        // Verify the original document has the expected attachment.
        const originalAttachments = await pdfDoc.getAttachments();
        expect(originalAttachments.get("foo.txt")).toBeDefined();

        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0] },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        const attachments = await pdfDoc.getAttachments();
        expect(attachments).not.toBeNull();
        expect(attachments.get("foo.txt")).toEqual({
          rawFilename: "foo.txt",
          filename: "foo.txt",
          description: "",
        });

        const content = await pdfDoc.getAttachmentContent(["foo.txt"]);
        expect(content).toEqual(
          new Uint8Array([98, 97, 114, 32, 98, 97, 122, 32, 10])
        );

        await loadingTask.destroy();
      });

      it("preserves EmbeddedFiles (attachments) when merging two PDFs", async function () {
        let loadingTask = getDocument(buildGetDocumentParams("attachment.pdf"));
        let pdfDoc = await loadingTask.promise;

        // Merge attachment.pdf with itself: both copies carry "foo.txt", so
        // the second one should be deduplicated to "foo.txt_1".
        const data = await pdfDoc.extractPages([
          { document: null },
          { document: null },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        const attachments = await pdfDoc.getAttachments();
        expect(attachments).not.toBeNull();

        const expectedContent = new Uint8Array([
          98, 97, 114, 32, 98, 97, 122, 32, 10,
        ]);
        expect(attachments.get("foo.txt")).toEqual({
          rawFilename: "foo.txt",
          filename: "foo.txt",
          description: "",
        });
        expect(attachments.get("foo.txt_1")).toEqual({
          rawFilename: "foo.txt",
          filename: "foo.txt",
          description: "",
        });

        const content = await pdfDoc.getAttachmentContent(["foo.txt"]);
        expect(content).toEqual(expectedContent);
        const dedupedContent = await pdfDoc.getAttachmentContent(["foo.txt_1"]);
        expect(dedupedContent).toEqual(expectedContent);

        await loadingTask.destroy();
      });

      it("preserves Unicode EmbeddedFiles (attachments) names when deduplicating", async function () {
        const objects = [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/Names << /EmbeddedFiles 4 0 R >> >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
            "/MediaBox [0 0 100 100] >>\nendobj\n",
          "4 0 obj\n<< /Names [<FEFF540D> 5 0 R] >>\nendobj\n",
          "5 0 obj\n<< /Type /Filespec /F (file) /UF <FEFF540D> >>\nendobj\n",
        ];
        let loadingTask = getDocument({ data: assemblePdf(objects) });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null },
          { document: null },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        const attachments = await pdfDoc.getAttachments();
        expect(Array.from(attachments.keys()).sort()).toEqual(["名", "名_1"]);
        await loadingTask.destroy();
      });

      it("keeps the deleted trailing pages out after restoring the page order (issue 21971)", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("three_pages_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const { pagesMapper } = pdfDoc;

        // Delete page 3, then swap the remaining pages twice to restore [1, 2].
        pagesMapper.deletePages([3]);
        pagesMapper.cleanSavedData();
        pagesMapper.movePages(new Set([2]), [2], 0);
        pagesMapper.movePages(new Set([2]), [2], 0);
        expect(pagesMapper.getMapping()).toEqual(new Uint32Array([1, 2]));
        expect(pagesMapper.hasBeenAltered()).toBeTrue();

        const { pageInfos, copyLevels } = pagesMapper.getPageMappingForSaving();
        const data = await pdfDoc.extractPages(pageInfos, copyLevels);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(2);

        for (let i = 1; i <= 2; i++) {
          const pdfPage = await pdfDoc.getPage(i);
          const { items: textItems } = await pdfPage.getTextContent();
          expect(mergeText(textItems)).withContext(`Page ${i}`).toEqual(`${i}`);
        }

        await loadingTask.destroy();
      });

      it("drops the mapping when moving pages back to the original order", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("three_pages_with_number.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const { pagesMapper } = pdfDoc;

        pagesMapper.movePages(new Set([3]), [3], 0);
        expect(pagesMapper.hasBeenAltered()).toBeTrue();
        pagesMapper.movePages(new Set([1]), [1], 3);
        expect(pagesMapper.hasBeenAltered()).toBeFalse();

        await loadingTask.destroy();
      });

      it("isn't altered after undoing a copy, a cut or a deletion", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("three_pages_with_number.pdf")
        );
        const { pagesMapper } = await loadingTask.promise;

        // The listeners get the mapping, even when it's the original order.
        const original = new Uint32Array([1, 2, 3]);
        expect(pagesMapper.getMapping()).toBeUndefined();
        pagesMapper.copyPages(new Uint32Array([2]));
        expect(pagesMapper.getMapping()).toEqual(original);
        pagesMapper.cancelCopy();
        expect(pagesMapper.getMapping()).toEqual(original);
        expect(pagesMapper.hasBeenAltered()).toBeFalse();

        pagesMapper.deletePages([1]);
        expect(pagesMapper.hasBeenAltered()).toBeTrue();
        pagesMapper.cancelDelete();
        expect(pagesMapper.hasBeenAltered()).toBeFalse();
        expect(pagesMapper.pagesNumber).toEqual(3);

        pagesMapper.copyPages(new Uint32Array([1]));
        pagesMapper.deletePages([1]);
        pagesMapper.cancelCopy();
        pagesMapper.cancelDelete();
        expect(pagesMapper.hasBeenAltered()).toBeFalse();

        // Undo only the last change.
        pagesMapper.movePages(new Set([3]), [3], 0);
        pagesMapper.deletePages([1]);
        pagesMapper.cancelDelete();
        expect(pagesMapper.getMapping()).toEqual(new Uint32Array([3, 1, 2]));

        await loadingTask.destroy();
      });

      it("removes a deleted annotation and its popup when extracting pages", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("highlight_popup.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          deleted: true,
          id: "24R",
          pageIndex: 0,
          popupRef: "25R",
        });

        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        expect(await pdfPage.getAnnotations({ intent: "any" })).toEqual([]);

        await loadingTask.destroy();
      });

      it("removes a deleted annotation which has a reply", async function () {
        const data = await extract(
          buildSinglePagePdf("/MediaBox [0 0 100 100] /Annots [5 0 R 4 0 R]", [
            "<< /Type /Annot /Subtype /FreeText /Rect [0 0 20 10] " +
              "/Contents (Secret) >>",
            "<< /Type /Annot /Subtype /Text /Rect [0 0 20 10] " +
              "/Contents (Reply) /IRT 4 0 R >>",
          ]),
          undefined,
          [
            [
              "pdfjs_internal_editor_0",
              { deleted: true, id: "4R", pageIndex: 0 },
            ],
          ]
        );
        expect(await countInflated(data, "Secret")).toEqual(0);
        expect(await countInflated(data, "Reply")).toEqual(1);
      });

      it("applies annotation edits when extracting pages, as when saving", async function () {
        const getAnnotations = async method => {
          let loadingTask = getDocument(
            buildGetDocumentParams("issue14438.pdf")
          );
          let pdfDoc = await loadingTask.promise;
          pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
            annotationType: AnnotationEditorType.FREETEXT,
            rect: [12, 34, 56, 78],
            rotation: 0,
            fontSize: 10,
            color: [0, 0, 0],
            value: "Hello PDF.js World!",
            pageIndex: 0,
            id: "10R",
          });
          const data =
            method === "saveDocument"
              ? await pdfDoc.saveDocument()
              : await pdfDoc.extractPages([{ document: null }]);
          await loadingTask.destroy();

          loadingTask = getDocument({ data });
          pdfDoc = await loadingTask.promise;
          const pdfPage = await pdfDoc.getPage(1);
          const annotations = await pdfPage.getAnnotations({ intent: "any" });
          await loadingTask.destroy();
          return annotations.map(({ subtype, textContent }) => ({
            subtype,
            textContent,
          }));
        };

        const annotations = await getAnnotations("extractPages");
        expect(
          annotations.filter(({ textContent }) => textContent?.length)
        ).toEqual([
          { subtype: "FreeText", textContent: ["Hello PDF.js World!"] },
        ]);
        expect(annotations).toEqual(await getAnnotations("saveDocument"));
      });

      it("reuses an edited annotation's popup when extracting pages", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("highlight_popup.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const originalPage = await pdfDoc.getPage(1);
        const originalPopup = (await originalPage.getAnnotations()).find(
          ({ annotationType }) => annotationType === AnnotationType.POPUP
        );
        pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", {
          annotationType: AnnotationEditorType.HIGHLIGHT,
          id: "24R",
          pageIndex: 0,
          popup: { deleted: false, contents: "Hello" },
          popupRef: "25R",
        });

        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        const pdfPage = await pdfDoc.getPage(1);
        const annotations = await pdfPage.getAnnotations();

        expect(annotations.length).toEqual(2);
        const [highlight, popup] = annotations;
        expect(highlight.annotationType).toEqual(AnnotationType.HIGHLIGHT);
        expect(highlight.contentsObj.str).toEqual("Hello");
        expect(highlight.popupRef).toEqual(popup.id);
        expect(popup.annotationType).toEqual(AnnotationType.POPUP);
        expect(popup.rect).toEqual(originalPopup.rect);

        await loadingTask.destroy();
      });
    });

    describe("AcroForm", function () {
      it("keeps the scripts and the open action of the document", async function () {
        const pdfData = buildPdf([
          "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R] >> " +
            "/OpenAction << /S /GoTo /D (c1) >> " +
            "/AA << /WS << /S /JavaScript /JS (g\\(\\)) >> >> " +
            "/Names << /Dests << /Names [(c1) [4 0 R /Fit]] >> " +
            "/JavaScript << /Names [(init) << /S /JavaScript " +
            "/JS (function g\\(\\) {}) >>] >> >> >>",
          "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>",
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Annots [5 0 R] >>",
          "<< /Type /Annot /Subtype /Widget /Rect [0 0 20 10] /FT /Tx " +
            "/T (field) >>",
        ]);
        let data = await extract(pdfData, [
          { document: null, includePages: [1] },
        ]);
        await inspect(data, async doc => {
          expect(await doc.getJSActions()).toEqual(
            new Map([
              ["WillSave", ["g()"]],
              ["init", ["function g() {}"]],
            ])
          );
          const { ref } = await doc.getPage(1);
          expect((await doc.getOpenAction()).get("dest")).toEqual([
            ref,
            { name: "Fit" },
          ]);
        });

        // Neither the field nor the destination.
        data = await extract(pdfData, [{ document: null, includePages: [0] }]);
        await inspect(data, async doc => {
          expect(await doc.getJSActions()).toBeNull();
          expect(await doc.getOpenAction()).toBeNull();
        });
      });

      it("keeps the defaults of each merged form", async function () {
        const buildForm = (formEntries, font) =>
          buildSinglePagePdf(
            "/MediaBox [0 0 100 100] /Annots [4 0 R 5 0 R]",
            [
              "<< /Type /Annot /Subtype /Widget /Rect [0 0 20 10] /FT /Tx " +
                `/T (text${font}) >>`,
              "<< /Type /Annot /Subtype /Widget /Rect [0 0 20 10] /FT /Ch " +
                `/Ff 131072 /Opt [(a)] /T (choice${font}) >>`,
              `<< /Type /Font /Subtype /Type1 /BaseFont /${font} >>`,
            ],
            `/AcroForm << /Fields [4 0 R 5 0 R] ${formEntries} >>`
          );
        const data = await extract(
          buildForm(
            "/Q 1 /DA (/F1 9 Tf) /DR << /Font << /F1 6 0 R >> >>",
            "Helvetica"
          ),
          [
            { document: null },
            {
              document: buildForm(
                "/DA (/F2 7 Tf) /DR << /Font << /F2 6 0 R >> >>",
                "Courier"
              ),
            },
          ]
        );
        expect(await countInflated(data, "/Q 1")).toEqual(2);
        expect(await countInflated(data, "/DA (/F1 9 Tf)")).toEqual(2);
        expect(await countInflated(data, "/DA (/F2 7 Tf)")).toEqual(2);
        expect(bytesToString(data)).toMatch(
          /\/DR\s*<<\s*\/Font\s*<<\s*\/F1 \d+ 0 R\s*\/F2 \d+ 0 R/
        );
        expect((await getAnnotationsOf(data, 1))[0].textAlignment).toEqual(1);
        expect((await getAnnotationsOf(data, 2))[0].textAlignment).not.toEqual(
          1
        );
      });

      it("keeps the fields which aren't listed in the AcroForm", async function () {
        const widget = "/Type /Annot /Subtype /Widget /Rect [0 0 20 10]";
        for (const fields of ["", "6 0 R"]) {
          const data = await extract(
            buildSinglePagePdf(
              "/MediaBox [0 0 100 100] /Annots [4 0 R 6 0 R]",
              [
                `<< ${widget} /Parent 5 0 R >>`,
                "<< /FT /Tx /T (root) /V (hello) /Kids [4 0 R] >>",
                `<< ${widget} /FT /Tx /T (other) >>`,
              ],
              `/AcroForm << /Fields [${fields}] >>`
            )
          );
          const [{ fieldName, fieldType, fieldValue }] =
            await getAnnotationsOf(data);
          expect([fieldName, fieldType, fieldValue])
            .withContext(`Fields: [${fields}]`)
            .toEqual(["root", "Tx", "hello"]);
          const fieldObjects = await inspect(data, doc =>
            doc.getFieldObjects()
          );
          expect([...fieldObjects.keys()].sort())
            .withContext(`Fields: [${fields}]`)
            .toEqual(["other", "root"]);
        }
      });

      it("saves a field when a page that isn't extracted is broken", async function () {
        const data = await extract(
          buildPdf([
            "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] >> >>",
            "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
              "/Annots [6 0 R] >>",
            "42",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>",
            "<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) " +
              "/Rect [0 0 20 10] /V (old) >>",
          ]),
          [{ document: null, includePages: [0] }],
          [["6R", { value: "new" }]]
        );
        expect((await getAnnotationsOf(data))[0].fieldValue).toEqual("new");
      });

      it("keeps the full name and the type of nested fields", async function () {
        const data = await extract(
          buildPdf([
            "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
              "/Annots [7 0 R 8 0 R] >>",
            "<< /FT /Tx /T (root) /Kids [5 0 R 6 0 R] >>",
            "<< /T (a) /Parent 4 0 R /Kids [7 0 R] >>",
            "<< /T (b) /Parent 4 0 R /Kids [8 0 R] >>",
            "<< /Type /Annot /Subtype /Widget /T (x) /Parent 5 0 R " +
              "/Rect [0 0 20 10] >>",
            "<< /Type /Annot /Subtype /Widget /T (y) /Parent 6 0 R " +
              "/Rect [0 20 20 30] >>",
          ])
        );
        const annotations = await getAnnotationsOf(data);
        expect(
          annotations.map(({ fieldName, fieldType }) => [fieldName, fieldType])
        ).toEqual([
          ["root.a.x", "Tx"],
          ["root.b.y", "Tx"],
        ]);
      });

      const buildTextFieldPdf = (
        fieldName,
        fontKey = "Helv",
        baseFont = "Helvetica"
      ) => {
        const appearance = `BT /${fontKey} 10 Tf (x) Tj ET`;
        return assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 6 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Resources << >> /Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx " +
            `/T (${fieldName}) /Rect [0 0 20 10] /AP << /N 5 0 R >> >>\nendobj\n`,
          `5 0 obj\n<< /Subtype /Form /BBox [0 0 20 10] /Resources 7 0 R ` +
            `/Length ${appearance.length} >>\n` +
            `stream\n${appearance}\nendstream\nendobj\n`,
          `6 0 obj\n<< /Fields [4 0 R] /DR << /Font << ` +
            `/${fontKey} 8 0 R >> >> /DA (/${fontKey} 10 Tf) >>\nendobj\n`,
          "7 0 obj\n<< >>\nendobj\n",
          `8 0 obj\n<< /Type /Font /Subtype /Type1 ` +
            `/BaseFont /${baseFont} >>\nendobj\n`,
        ]);
      };

      const getAppearanceFontName = async (pdfDoc, pageNumber) => {
        const page = await pdfDoc.getPage(pageNumber);
        const operatorList = await page.getOperatorList({
          annotationMode: AnnotationMode.ENABLE,
        });
        const fontIndex = operatorList.fnArray.indexOf(OPS.setFont);
        return fontIndex < 0 ? null : operatorList.argsArray[fontIndex][0];
      };

      it("preserves an edited text field when removing a page (issue 22132)", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("prefilled_f1040.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const annotations = await (await pdfDoc.getPage(1)).getAnnotations();
        const field = annotations.find(({ fieldType }) => fieldType === "Tx");
        const value = "Edited before extracting pages";
        pdfDoc.annotationStorage.setValue(field.id, { value });

        const data = await pdfDoc.extractPages([
          { document: null, excludePages: [1] },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(1);
        const extractedAnnotations = await (
          await pdfDoc.getPage(1)
        ).getAnnotations();
        const extractedField = extractedAnnotations.find(
          ({ fieldName }) => fieldName === field.fieldName
        );
        expect(extractedField.fieldValue).toEqual(value);
        await loadingTask.destroy();
      });

      it("preserves edited fields on reordered pages without changing the source (issue 22132)", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("form_two_pages.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const sourceData = await pdfDoc.getData();
        const fields = [];
        for (const pageNumber of [1, 2]) {
          const annotations = await (
            await pdfDoc.getPage(pageNumber)
          ).getAnnotations();
          const field = annotations.find(({ fieldType }) => fieldType === "Tx");
          fields.push(field);
          pdfDoc.annotationStorage.setValue(field.id, {
            value: `Edited on source page ${pageNumber}`,
          });
        }

        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0, 1], pageIndices: [1, 0] },
        ]);
        expect(await pdfDoc.getData()).toEqual(sourceData);
        expect(pdfDoc.numPages).toEqual(2);
        for (const [index, field] of fields.entries()) {
          const annotations = await (
            await pdfDoc.getPage(index + 1)
          ).getAnnotations();
          expect(annotations.find(({ id }) => id === field.id).fieldValue)
            .withContext(`Source page ${index + 1}`)
            .toEqual(field.fieldValue);
          expect(pdfDoc.annotationStorage.getValue(field.id, {})).toEqual({
            value: `Edited on source page ${index + 1}`,
          });
        }
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(2);
        for (const pageNumber of [1, 2]) {
          const sourcePageNumber = 3 - pageNumber;
          const annotations = await (
            await pdfDoc.getPage(pageNumber)
          ).getAnnotations();
          const field = annotations.find(
            ({ fieldName }) =>
              fieldName === fields[sourcePageNumber - 1].fieldName
          );
          expect(field.fieldValue)
            .withContext(`Extracted page ${pageNumber}`)
            .toEqual(`Edited on source page ${sourcePageNumber}`);
        }
        await loadingTask.destroy();
      });

      it("preserves edited inherited checkbox and radio values (issue 22132)", async function () {
        const pdfData = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 9 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Annots [4 0 R 6 0 R 7 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /Rect [0 0 20 20] " +
            "/Parent 5 0 R /AS /Off " +
            "/AP << /N << /Yes 11 0 R /Off 10 0 R >> >> >>\nendobj\n",
          "5 0 obj\n<< /FT /Btn /T (check) /V /Off /Kids [4 0 R] >>\nendobj\n",
          "6 0 obj\n<< /Type /Annot /Subtype /Widget /Rect [20 0 40 20] " +
            "/Parent 8 0 R /AS /First " +
            "/AP << /N << /First 11 0 R /Off 10 0 R >> >> >>\nendobj\n",
          "7 0 obj\n<< /Type /Annot /Subtype /Widget /Rect [40 0 60 20] " +
            "/Parent 8 0 R /AS /Off " +
            "/AP << /N << /Second 11 0 R /Off 10 0 R >> >> >>\nendobj\n",
          "8 0 obj\n<< /FT /Btn /Ff 32768 /T (radio) /V /First " +
            "/Kids [6 0 R 7 0 R] >>\nendobj\n",
          "9 0 obj\n<< /Fields [5 0 R 8 0 R] >>\nendobj\n",
          "10 0 obj\n<< /Subtype /Form /BBox [0 0 20 20] /Length 1 >>\n" +
            "stream\n \nendstream\nendobj\n",
          "11 0 obj\n<< /Subtype /Form /BBox [0 0 20 20] /Length 3 >>\n" +
            "stream\nq Q\nendstream\nendobj\n",
        ]);
        let loadingTask = getDocument({ data: pdfData });
        let pdfDoc = await loadingTask.promise;
        pdfDoc.annotationStorage.setValue("4R", { value: true });
        pdfDoc.annotationStorage.setValue("6R", { value: false });
        pdfDoc.annotationStorage.setValue("7R", { value: true });

        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        const annotations = await (await pdfDoc.getPage(1)).getAnnotations();
        const checkbox = annotations.find(({ checkBox }) => checkBox);
        const radios = annotations.filter(({ radioButton }) => radioButton);
        expect(checkbox.fieldValue).toEqual("Yes");
        expect(radios.length).toEqual(2);
        expect(radios.map(({ fieldValue }) => fieldValue)).toEqual([
          "Second",
          "Second",
        ]);
        expect(radios.map(({ buttonValue }) => buttonValue)).toEqual([
          "First",
          "Second",
        ]);
        const fieldObjects = await pdfDoc.getFieldObjects();
        expect([...fieldObjects.keys()].sort()).toEqual(["check", "radio"]);
        await loadingTask.destroy();
      });

      it("isolates edits from imported copies across repeated extraction and saving (issue 22132)", async function () {
        const loadingTask = getDocument({ data: buildTextFieldPdf("field") });
        const pdfDoc = await loadingTask.promise;
        const sourceData = await pdfDoc.getData();
        const [field] = await (await pdfDoc.getPage(1)).getAnnotations();
        const value = "Edited only in the primary document";
        pdfDoc.annotationStorage.setValue(field.id, { value });

        for (let i = 0; i < 2; i++) {
          // Both inputs use identical object numbers, but only the primary
          // document has unsaved changes in its annotation storage.
          const data = await pdfDoc.extractPages([
            { document: null },
            { document: sourceData.slice() },
          ]);
          const extractedTask = getDocument({ data });
          const extractedDoc = await extractedTask.promise;
          expect(extractedDoc.numPages).toEqual(2);
          const [editedField] = await (
            await extractedDoc.getPage(1)
          ).getAnnotations();
          const [importedField] = await (
            await extractedDoc.getPage(2)
          ).getAnnotations();
          expect(editedField.fieldValue).toEqual(value);
          expect(importedField.fieldValue).toEqual(field.fieldValue);
          await extractedTask.destroy();
        }

        const savedTask = getDocument({ data: await pdfDoc.saveDocument() });
        const savedDoc = await savedTask.promise;
        expect(savedDoc.numPages).toEqual(1);
        const [savedField] = await (await savedDoc.getPage(1)).getAnnotations();
        expect(savedField.fieldValue).toEqual(value);
        expect(await pdfDoc.getData()).toEqual(sourceData);
        await savedTask.destroy();
        await loadingTask.destroy();
      });

      it("preserves a shared field edited through an excluded page (issue 22132)", async function () {
        const pdfData = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 6 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /Parent 5 0 R " +
            "/Rect [0 0 80 20] >>\nendobj\n",
          "5 0 obj\n<< /FT /Tx /T (shared) /V (original) " +
            "/Kids [4 0 R 7 0 R] >>\nendobj\n",
          "6 0 obj\n<< /Fields [5 0 R] /DA (/Helv 10 Tf) " +
            "/DR << /Font << /Helv 9 0 R >> >> >>\nendobj\n",
          "7 0 obj\n<< /Type /Annot /Subtype /Widget /Parent 5 0 R " +
            "/Rect [0 0 80 20] >>\nendobj\n",
          "8 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Annots [7 0 R] >>\nendobj\n",
          "9 0 obj\n<< /Type /Font /Subtype /Type1 " +
            "/BaseFont /Helvetica >>\nendobj\n",
        ]);
        let loadingTask = getDocument({ data: pdfData });
        let pdfDoc = await loadingTask.promise;
        const value = "Updated shared value";
        pdfDoc.annotationStorage.setValue("4R", { value });

        const data = await pdfDoc.extractPages([
          { document: null, excludePages: [0] },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(1);
        const annotations = await (await pdfDoc.getPage(1)).getAnnotations();
        expect(annotations.length).toEqual(1);
        expect(annotations[0].fieldName).toEqual("shared");
        expect(annotations[0].fieldValue).toEqual(value);
        await loadingTask.destroy();
      });

      it("updates the rendered text appearance of an edited field (issue 22132)", async function () {
        let loadingTask = getDocument({ data: buildTextFieldPdf("field") });
        let pdfDoc = await loadingTask.promise;
        const [field] = await (await pdfDoc.getPage(1)).getAnnotations();
        const value = "Hi";
        pdfDoc.annotationStorage.setValue(field.id, { value });

        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        const page = await pdfDoc.getPage(1);
        const operatorList = await page.getOperatorList({
          annotationMode: AnnotationMode.ENABLE,
        });
        const renderedText = [];
        for (const [index, op] of operatorList.fnArray.entries()) {
          if (op === OPS.showText) {
            renderedText.push(
              ...operatorList.argsArray[index][0].map(
                glyph => glyph?.unicode || ""
              )
            );
          }
        }
        expect(renderedText.join("")).toEqual(value);
        await loadingTask.destroy();
      });

      it("does not mutate source widget parents", async function () {
        const pdfData = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/AcroForm 6 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
            "/MediaBox [0 0 100 100] /Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /Rect [0 0 20 10] " +
            "/Parent 5 0 R >>\nendobj\n",
          "5 0 obj\n<< /FT /Tx /T (group) /Kids [4 0 R] >>\nendobj\n",
          "6 0 obj\n<< /Fields [] /DA (/Helv 10 Tf) >>\nendobj\n",
        ]);

        let loadingTask = getDocument({ data: pdfData });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);

        const sourceAnnotations = await (
          await pdfDoc.getPage(1)
        ).getAnnotations();
        expect(sourceAnnotations[0].fieldName).toEqual("group");
        expect(sourceAnnotations[0].fieldType).toEqual("Tx");
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(1);
        await loadingTask.destroy();
      });

      it("rebuilds a missing AcroForm Fields array", async function () {
        const data = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 6 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /Rect [0 0 20 10] " +
            "/Parent 5 0 R >>\nendobj\n",
          "5 0 obj\n<< /FT /Tx /T (group) /Kids [4 0 R] >>\nendobj\n",
          "6 0 obj\n<< /DA (/Helv 10 Tf) >>\nendobj\n",
        ]);

        let loadingTask = getDocument({ data });
        let pdfDoc = await loadingTask.promise;
        const extracted = await pdfDoc.extractPages([{ document: null }]);
        expect(extracted).not.toBeNull();
        await loadingTask.destroy();

        loadingTask = getDocument({ data: extracted });
        pdfDoc = await loadingTask.promise;

        const fieldObjects = await pdfDoc.getFieldObjects();
        expect([...fieldObjects.keys()]).toEqual(["group"]);
        const annotations = await (await pdfDoc.getPage(1)).getAnnotations();
        expect(annotations[0].fieldName).toEqual("group");

        await loadingTask.destroy();
      });

      it("rebuilds a missing AcroForm Fields array with a Parent cycle", async function () {
        const data = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 6 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /Rect [0 0 20 10] " +
            "/Parent 5 0 R >>\nendobj\n",
          // The Parent chain 5 -> 7 -> 5 is cyclic.
          "5 0 obj\n<< /FT /Tx /T (group) /Kids [4 0 R] /Parent 7 0 R >>\n" +
            "endobj\n",
          "6 0 obj\n<< /DA (/Helv 10 Tf) >>\nendobj\n",
          "7 0 obj\n<< /T (cycle) /Kids [5 0 R] /Parent 5 0 R >>\nendobj\n",
        ]);

        let loadingTask = getDocument({ data });
        let pdfDoc = await loadingTask.promise;
        const extracted = await pdfDoc.extractPages([{ document: null }]);
        expect(extracted).not.toBeNull();
        await loadingTask.destroy();

        loadingTask = getDocument({ data: extracted });
        pdfDoc = await loadingTask.promise;

        const fieldObjects = await pdfDoc.getFieldObjects();
        expect([...fieldObjects.keys()]).toEqual(["group"]);
        const annotations = await (await pdfDoc.getPage(1)).getAnnotations();
        expect(annotations[0].fieldName).toEqual("group");

        await loadingTask.destroy();
      });

      it("rebuilds a missing AcroForm Fields array with a bogus Parent", async function () {
        const data = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 6 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /Rect [0 0 20 10] " +
            "/FT /Tx /T (widget) /Parent 5 0 R >>\nendobj\n",
          // The Parent isn't a dictionary.
          "5 0 obj\n[1 2 3]\nendobj\n",
          "6 0 obj\n<< /DA (/Helv 10 Tf) >>\nendobj\n",
        ]);

        let loadingTask = getDocument({ data });
        let pdfDoc = await loadingTask.promise;
        const extracted = await pdfDoc.extractPages([{ document: null }]);
        expect(extracted).not.toBeNull();
        await loadingTask.destroy();

        loadingTask = getDocument({ data: extracted });
        pdfDoc = await loadingTask.promise;

        const annotations = await (await pdfDoc.getPage(1)).getAnnotations();
        expect(annotations.length).toEqual(1);
        expect(annotations[0].fieldName).toEqual("widget");

        await loadingTask.destroy();
      });

      it("preserves indirect AcroForm default resources", async function () {
        const pdfData = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/AcroForm 6 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
            "/MediaBox [0 0 100 100] /Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) " +
            "/Rect [0 0 20 10] >>\nendobj\n",
          "5 0 obj\n<< /Font << /Helv 7 0 R >> >>\nendobj\n",
          "6 0 obj\n<< /Fields [4 0 R] /DR 5 0 R " +
            "/DA (/Helv 10 Tf) >>\nendobj\n",
          "7 0 obj\n<< /Type /Font /Subtype /Type1 " +
            "/BaseFont /Helvetica >>\nendobj\n",
        ]);

        let loadingTask = getDocument({ data: pdfData });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        expect(countMarker(data, "/DR ")).toEqual(1);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        const fieldObjects = await pdfDoc.getFieldObjects();
        expect([...fieldObjects.keys()]).toEqual(["field"]);

        await loadingTask.destroy();
      });

      it("preserves conflicting DAs for inherited text fields", async function () {
        const makePdf = (fontName, fieldName) =>
          assemblePdf([
            "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
              "/AcroForm 6 0 R >>\nendobj\n",
            "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
            "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
              "/MediaBox [0 0 100 100] /Annots [4 0 R] >>\nendobj\n",
            "4 0 obj\n<< /Type /Annot /Subtype /Widget /Rect [0 0 20 10] " +
              "/Parent 5 0 R >>\nendobj\n",
            `5 0 obj\n<< /FT /Tx /T (${fieldName}) ` +
              "/Kids [4 0 R] >>\nendobj\n",
            `6 0 obj\n<< /Fields [5 0 R] ` +
              `/DA (/${fontName} 10 Tf) >>\nendobj\n`,
          ]);

        let loadingTask = getDocument({ data: makePdf("F1", "first") });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null },
          { document: makePdf("F2", "second") },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        const first = await (await pdfDoc.getPage(1)).getAnnotations();
        const second = await (await pdfDoc.getPage(2)).getAnnotations();
        expect(first[0].defaultAppearanceData.fontName).toEqual("F1");
        expect(second[0].defaultAppearanceData.fontName).toEqual("F2");
        await loadingTask.destroy();
      });

      it("preserves flags for inherited signature fields", async function () {
        const pdfData = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R " +
            "/AcroForm 6 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R " +
            "/MediaBox [0 0 100 100] /Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /Rect [0 0 20 10] " +
            "/Parent 5 0 R >>\nendobj\n",
          "5 0 obj\n<< /FT /Sig /T (signature) /Kids [4 0 R] >>\nendobj\n",
          "6 0 obj\n<< /Fields [5 0 R] /SigFlags 3 >>\nendobj\n",
        ]);

        let loadingTask = getDocument({ data: pdfData });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        expect(countMarker(data, "/SigFlags ")).toEqual(1);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        const fieldObjects = await pdfDoc.getFieldObjects();
        expect([...fieldObjects.keys()]).toEqual(["signature"]);

        await loadingTask.destroy();
      });

      it("extract page 2 and check AcroForm Fields T entries", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("form_two_pages.pdf")
        );
        let pdfDoc = await loadingTask.promise;

        // Collect the fieldNames (derived from T entries) of annotations on
        // page 2 of the original document.
        const origPage2 = await pdfDoc.getPage(2);
        const origAnnotations = await origPage2.getAnnotations();
        const origFieldNames = origAnnotations
          .filter(a => a.fieldName)
          .map(a => a.fieldName)
          .sort();

        // Extract only page 2 (0-based index = 1).
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [1] },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(1);

        // The AcroForm Fields in the new PDF should correspond exactly to the
        // annotations that were on page 2 of the original document, with the
        // same T entries (encoded in fieldName).
        const page = await pdfDoc.getPage(1);
        const annotations = await page.getAnnotations();
        const fieldNames = annotations
          .filter(a => a.fieldName)
          .map(a => a.fieldName)
          .sort();

        expect(fieldNames).toEqual(origFieldNames);

        // Also verify the AcroForm Fields via getFieldObjects, which directly
        // reflects the T entries of the fields in the AcroForm dictionary.
        const fieldObjects = await pdfDoc.getFieldObjects();
        expect(fieldObjects).not.toBeNull();
        expect([...fieldObjects.keys()].sort()).toEqual(origFieldNames);

        await loadingTask.destroy();
      });

      it("merge pages 2 and 1 and check AcroForm Fields T entries", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("form_two_pages.pdf")
        );
        let pdfDoc = await loadingTask.promise;

        // Collect fieldNames from each page of the original document.
        const origPage1 = await pdfDoc.getPage(1);
        const origPage1FieldNames = (await origPage1.getAnnotations())
          .filter(a => a.fieldName)
          .map(a => a.fieldName)
          .sort();

        const origPage2 = await pdfDoc.getPage(2);
        const origPage2FieldNames = (await origPage2.getAnnotations())
          .filter(a => a.fieldName)
          .map(a => a.fieldName)
          .sort();

        // Extract page 2 first, then page 1.
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [1] },
          { document: null, includePages: [0] },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        expect(pdfDoc.numPages).toEqual(2);

        // Page 1 of the new PDF should have the fields from original page 2.
        const page1 = await pdfDoc.getPage(1);
        const page1FieldNames = (await page1.getAnnotations())
          .filter(a => a.fieldName)
          .map(a => a.fieldName)
          .sort();
        expect(page1FieldNames).toEqual(origPage2FieldNames);

        // Page 2 of the new PDF should have the fields from original page 1.
        const page2 = await pdfDoc.getPage(2);
        const page2FieldNames = (await page2.getAnnotations())
          .filter(a => a.fieldName)
          .map(a => a.fieldName)
          .sort();
        expect(page2FieldNames).toEqual(origPage1FieldNames);

        // The AcroForm Fields should contain all fields from both pages.
        const fieldObjects = await pdfDoc.getFieldObjects();
        expect(fieldObjects).not.toBeNull();
        const allOrigFieldNames = [
          ...new Set([...origPage1FieldNames, ...origPage2FieldNames]),
        ].sort();
        expect([...fieldObjects.keys()].sort()).toEqual(allOrigFieldNames);

        await loadingTask.destroy();
      });

      it("preserves calculation order when it points to parent fields", async function () {
        let loadingTask = getDocument(
          buildGetDocumentParams("acroform_calculation_order.pdf")
        );
        let pdfDoc = await loadingTask.promise;

        expect(await pdfDoc.getCalculationOrderIds()).toEqual(["6R"]);
        const fieldObjects1 = await pdfDoc.getFieldObjects();
        expect([...fieldObjects1.keys()]).toEqual(["group"]);

        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;

        const calculationOrder = await pdfDoc.getCalculationOrderIds();
        expect(Array.isArray(calculationOrder)).toBeTrue();
        expect(calculationOrder.length).toEqual(1);
        expect(calculationOrder[0]).not.toEqual("6R");
        const fieldObjects2 = await pdfDoc.getFieldObjects();
        expect([...fieldObjects2.keys()]).toEqual(["group"]);

        await loadingTask.destroy();
      });

      it("merges PDFs with conflicting AcroForm /DR (bug 2035197)", async function () {
        // Two PDFs with different `AcroForm.DR`.
        const loadingTask = getDocument(
          buildGetDocumentParams("bug2035197_1.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const pdfData2 = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "bug2035197_2.pdf",
        });

        const data = await pdfDoc.extractPages([
          { document: null },
          { document: pdfData2 },
        ]);
        expect(data).not.toBeNull();
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(2);
        await newLoadingTask.destroy();
      });

      it("merges appearance resources from conflicting AcroForms", async function () {
        let loadingTask = getDocument({
          data: buildTextFieldPdf("first", "F1", "Helvetica"),
        });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null },
          { document: buildTextFieldPdf("second", "F2", "Courier") },
        ]);
        expect(data).not.toBeNull();
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(2);
        const fieldObjects = await pdfDoc.getFieldObjects();
        expect([...fieldObjects.keys()].sort()).toEqual(["first", "second"]);

        for (const pageNumber of [1, 2]) {
          const fontName = await getAppearanceFontName(pdfDoc, pageNumber);
          expect(fontName).not.toBeNull();
          expect(fontName).not.toEqual("g_font_error");
        }
        await loadingTask.destroy();
      });

      it("replaces invalid appearance resources with default resources", async function () {
        const appearance = "BT /Cour 10 Tf (x) Tj ET";
        const broken = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 6 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Resources << >> /Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (broken) " +
            "/Rect [0 0 20 10] /AP << /N 5 0 R >> >>\nendobj\n",
          "5 0 obj\n<< /Subtype /Form /BBox [0 0 20 10] " +
            `/Resources /Nope /Length ${appearance.length} >>\n` +
            `stream\n${appearance}\nendstream\nendobj\n`,
          "6 0 obj\n<< /Fields [4 0 R] /DR << /Font << /Cour 7 0 R >> >> " +
            "/DA (/Cour 10 Tf) >>\nendobj\n",
          "7 0 obj\n<< /Type /Font /Subtype /Type1 " +
            "/BaseFont /Courier >>\nendobj\n",
        ]);

        let loadingTask = getDocument({ data: buildTextFieldPdf("main") });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null },
          { document: broken },
        ]);
        expect(data).not.toBeNull();
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(2);
        const fieldObjects = await pdfDoc.getFieldObjects();
        expect([...fieldObjects.keys()].sort()).toEqual(["broken", "main"]);

        const fontName = await getAppearanceFontName(pdfDoc, 2);
        expect(fontName).not.toBeNull();
        expect(fontName).not.toEqual("g_font_error");
        await loadingTask.destroy();
      });

      it("merges default resources into checkbox appearance streams", async function () {
        const on = "/Tx BMC q BT /ZaDb 12 Tf (4) Tj ET Q EMC";
        const withCheckbox = assemblePdf([
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 7 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] " +
            "/Resources << >> /Annots [4 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Btn /T (check) " +
            "/Rect [0 0 20 20] /AS /On " +
            "/AP << /N << /On 5 0 R /Off 6 0 R >> >> >>\nendobj\n",
          `5 0 obj\n<< /Subtype /Form /BBox [0 0 20 20] /Resources 8 0 R ` +
            `/Length ${on.length} >>\nstream\n${on}\nendstream\nendobj\n`,
          "6 0 obj\n<< /Subtype /Form /BBox [0 0 20 20] /Resources 8 0 R " +
            "/Length 1 >>\nstream\n \nendstream\nendobj\n",
          "7 0 obj\n<< /Fields [4 0 R] /DR << " +
            "/Font << /ZaDb 9 0 R >> " +
            "/ColorSpace << /CsDefault /DeviceRGB >> >> " +
            "/DA (/ZaDb 0 Tf) >>\nendobj\n",
          "8 0 obj\n<< >>\nendobj\n",
          "9 0 obj\n<< /Type /Font /Subtype /Type1 " +
            "/BaseFont /ZapfDingbats >>\nendobj\n",
        ]);

        let loadingTask = getDocument({ data: buildTextFieldPdf("main") });
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null },
          { document: withCheckbox },
        ]);
        expect(data).not.toBeNull();
        expect(countMarker(data, "/CsDefault")).toEqual(1);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(2);
        const fieldObjects = await pdfDoc.getFieldObjects();
        expect([...fieldObjects.keys()].sort()).toEqual(["check", "main"]);

        const fontName = await getAppearanceFontName(pdfDoc, 2);
        expect(fontName).not.toBeNull();
        expect(fontName).not.toEqual("g_font_error");
        await loadingTask.destroy();
      });
    });

    describe("Outlines", function () {
      // outlines_for_editor.pdf has 5 pages and the following outline tree:
      //
      //  [0] "Page 1 - explicit dest"  dest=[page1 /XYZ 0 0 0]
      //  [1] "Page 2 - named dest"     dest=(page2dest)
      //  [2] "External URL"            /A /URI https://mozilla.org
      //  [3] "Next Page action"        /A /Named /NextPage
      //  [4] "Remote PDF link"         /A /GoToR other.pdf
      //  [5] "Chapter"                 dest=(page1dest)
      //       [5.0] "Section 1"        dest=[page2 /FitH 100]
      //       [5.1] "Section 2"        dest=(page3dest)  bold+italic, red
      //       [5.2] "Subsection"       dest=(page5dest)
      //              [5.2.0] "Deep item"  dest=(page4dest)
      //  [6] "No dest parent"          (no dest / action)
      //       [6.0] "Child with dest"  dest=(page5dest)

      it("should not repeat the external links for each entry of a PDF", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("outlines_for_editor.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0] },
          { document: null, includePages: [1] },
        ]);
        await loadingTask.destroy();

        const outline = await inspect(data, doc => doc.getOutline());
        const titles = outline.map(({ title }) => title);
        for (const title of [
          "External URL",
          "Next Page action",
          "Remote PDF link",
        ]) {
          expect(titles.filter(other => other === title)).toEqual([title]);
        }
      });

      it("should preserve the full outline when all pages are kept", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("outlines_for_editor.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const originalOutline = await pdfDoc.getOutline();
        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        const outline = await newPdfDoc.getOutline();

        expect(Array.isArray(outline)).toBeTrue();
        expect(outline.length).toEqual(7);

        // Item [0]: explicit array dest
        expect(outline[0].title).toEqual("Page 1 - explicit dest");
        expect(Array.isArray(outline[0].dest)).toBeTrue();
        expect(outline[0].dest[1].name).toEqual("XYZ");

        // Item [1]: named string dest
        expect(outline[1].title).toEqual("Page 2 - named dest");
        expect(typeof outline[1].dest).toEqual("string");

        // Item [2]: URI action
        expect(outline[2].title).toEqual("External URL");
        expect(outline[2].dest).toBeNull();
        expect(outline[2].url).toEqual("https://mozilla.org/");

        // Item [3]: built-in named action
        expect(outline[3].title).toEqual("Next Page action");
        expect(outline[3].dest).toBeNull();
        expect(outline[3].action).toEqual("NextPage");

        // Item [4]: GoToR (remote PDF) – relative path, so url is null but
        // unsafeUrl holds the raw file path (with dest hash appended).
        expect(outline[4].title).toEqual("Remote PDF link");
        expect(outline[4].dest).toBeNull();
        expect(outline[4].unsafeUrl).toContain("other.pdf");

        // Item [5]: "Chapter" – parent with named dest and 3 children
        const chapter = outline[5];
        expect(chapter.title).toEqual("Chapter");
        expect(typeof chapter.dest).toEqual("string");
        expect(chapter.items.length).toEqual(3);
        expect(chapter.count).toEqual(originalOutline[5].count);

        // Section 1: explicit FitH dest
        expect(chapter.items[0].title).toEqual("Section 1");
        expect(Array.isArray(chapter.items[0].dest)).toBeTrue();
        expect(chapter.items[0].dest[1].name).toEqual("FitH");

        // Section 2: named dest + bold + italic + red color
        const section2 = chapter.items[1];
        expect(section2.title).toEqual("Section 2");
        expect(typeof section2.dest).toEqual("string");
        expect(section2.bold).toBeTrue();
        expect(section2.italic).toBeTrue();
        expect(section2.color).toEqual(new Uint8ClampedArray([255, 0, 0]));

        // Subsection: parent with own dest + one child
        const subsection = chapter.items[2];
        expect(subsection.title).toEqual("Subsection");
        expect(subsection.items.length).toEqual(1);
        expect(subsection.items[0].title).toEqual("Deep item");

        // Item [6]: "No dest parent" – no dest, but has a child
        const noDestParent = outline[6];
        expect(noDestParent.title).toEqual("No dest parent");
        expect(noDestParent.dest).toBeNull();
        expect(noDestParent.items.length).toEqual(1);
        expect(noDestParent.count).toEqual(originalOutline[6].count);
        expect(noDestParent.items[0].title).toEqual("Child with dest");

        await newLoadingTask.destroy();
      });

      it("should filter outline items pointing to deleted pages", async function () {
        // Keep only pages 0 and 1 (page 1 and page 2).
        const loadingTask = getDocument(
          buildGetDocumentParams("outlines_for_editor.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0, 1] },
        ]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        const outline = await newPdfDoc.getOutline();

        expect(Array.isArray(outline)).toBeTrue();
        // 6 items: all except "No dest parent" (its child dest was on page 5).
        expect(outline.length).toEqual(6);

        const titles = outline.map(i => i.title);
        expect(titles).not.toContain("No dest parent");

        // "Chapter" is kept (own dest=page1dest points to kept page 1);
        // it should have only "Section 1" – "Section 2" (page3) and
        // "Subsection" (page5 / page4) are gone.
        const chapter = outline.find(i => i.title === "Chapter");
        expect(chapter).not.toBeUndefined();
        expect(chapter.items.length).toEqual(1);
        expect(chapter.items[0].title).toEqual("Section 1");

        // External links are always preserved.
        expect(titles).toContain("External URL");
        expect(titles).toContain("Next Page action");
        expect(titles).toContain("Remote PDF link");

        await newLoadingTask.destroy();
      });

      it("should keep parent items that have no dest but still have valid children", async function () {
        // Keep only pages 2-4 (page 3, 4, 5).
        const loadingTask = getDocument(
          buildGetDocumentParams("outlines_for_editor.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [2, 3, 4] },
        ]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        const outline = await newPdfDoc.getOutline();

        expect(Array.isArray(outline)).toBeTrue();
        // 5 items: explicit dest (page1) and named dest (page2dest) are gone;
        // the 3 external-link items + "Chapter" + "No dest parent" remain.
        expect(outline.length).toEqual(5);

        const titles = outline.map(i => i.title);
        expect(titles).not.toContain("Page 1 - explicit dest");
        expect(titles).not.toContain("Page 2 - named dest");

        // "Chapter" has no valid own dest (page1dest deleted) but has
        // surviving children, so it must be kept.
        const chapter = outline.find(i => i.title === "Chapter");
        expect(chapter).not.toBeUndefined();
        expect(chapter.dest).toBeNull();
        expect(chapter.items.length).toEqual(2);

        const childTitles = chapter.items.map(i => i.title);
        expect(childTitles).toContain("Section 2");
        expect(childTitles).toContain("Subsection");
        expect(childTitles).not.toContain("Section 1");

        const subsection = chapter.items.find(i => i.title === "Subsection");
        expect(subsection.items.length).toEqual(1);
        expect(subsection.items[0].title).toEqual("Deep item");

        // "No dest parent" has a surviving child (page5dest on kept page 5).
        const noDestParent = outline.find(i => i.title === "No dest parent");
        expect(noDestParent).not.toBeUndefined();
        expect(noDestParent.items.length).toEqual(1);

        await newLoadingTask.destroy();
      });

      it("should merge outlines from two copies, cross-linking surviving dests", async function () {
        // Merge: page 1 (index 0) from copy A, page 3 (index 2) from copy B.
        // Named dests in the output: "page1dest" → merged page 1 (copy A p1),
        //                            "page3dest" → merged page 2 (copy B p3).
        //
        // Copy A contributes (page 1 kept):
        //   "Page 1 - explicit dest"  – explicit dest to kept page
        //   "External URL" / "Next Page action" / "Remote PDF link" – external
        //   "Chapter" (dest=page1dest) with only child "Section 2"
        //     Section 2 (dest=page3dest) survives because page3dest is valid
        //     (points to copy B's page 3 in the merged doc).
        //
        // Copy B contributes (page 3 kept):
        //   "External URL" / "Next Page action" / "Remote PDF link" – external
        //   "Chapter" (dest=page1dest) with only child "Section 2"
        //     Copy B's "Chapter" has dest=page1dest which happens to be valid
        //     in the merged doc (copy A's page 1), so it cross-links there.
        const loadingTask = getDocument(
          buildGetDocumentParams("outlines_for_editor.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const pdfDataB = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "outlines_for_editor.pdf",
        });

        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0] },
          { document: pdfDataB, includePages: [2] },
        ]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(2);

        const outline = await newPdfDoc.getOutline();
        expect(Array.isArray(outline)).toBeTrue();
        // 5 items from copy A + 4 items from copy B = 9 total.
        expect(outline.length).toEqual(9);

        // ---- Copy A items ----
        expect(outline[0].title).toEqual("Page 1 - explicit dest");
        expect(Array.isArray(outline[0].dest)).toBeTrue();
        expect(outline[1].title).toEqual("External URL");
        expect(outline[2].title).toEqual("Next Page action");
        expect(outline[3].title).toEqual("Remote PDF link");

        // "Chapter" from copy A: own dest (page1dest) is valid; the only
        // surviving child is "Section 2" whose dest (page3dest) cross-links
        // to copy B's page (merged page 2).
        const chapterA = outline[4];
        expect(chapterA.title).toEqual("Chapter");
        expect(typeof chapterA.dest).toEqual("string"); // page1dest
        expect(chapterA.items.length).toEqual(1);
        expect(chapterA.items[0].title).toEqual("Section 2");
        expect(typeof chapterA.items[0].dest).toEqual("string"); // page3dest

        // ---- Copy B items ----
        expect(outline[5].title).toEqual("External URL");
        expect(outline[6].title).toEqual("Next Page action");
        expect(outline[7].title).toEqual("Remote PDF link");

        // "Chapter" from copy B: its original dest (page1dest) resolves to
        // copy A's page 1 after merging, so it is kept (cross-document link).
        const chapterB = outline[8];
        expect(chapterB.title).toEqual("Chapter");
        expect(typeof chapterB.dest).toEqual("string"); // page1dest → copy A p1
        expect(chapterB.items.length).toEqual(1);
        expect(chapterB.items[0].title).toEqual("Section 2");
        expect(typeof chapterB.items[0].dest).toEqual("string"); // page3dest

        // "Page 1 - explicit dest" from copy B should be absent (copy B's
        // page 1 was not kept).
        const titles = outline.map(i => i.title);
        expect(titles.indexOf("Page 1 - explicit dest")).toEqual(0);
        expect(titles.lastIndexOf("Page 1 - explicit dest")).toEqual(0);

        // Neither copy contributes "Page 2 - named dest" or "No dest parent".
        expect(titles).not.toContain("Page 2 - named dest");
        expect(titles).not.toContain("No dest parent");

        await newLoadingTask.destroy();
      });

      it("should produce no outline when the source PDF has none", async function () {
        // tracemonkey.pdf has no outline at all.
        const loadingTask = getDocument(tracemonkeyGetDocumentParams);
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        const outline = await newPdfDoc.getOutline();

        expect(outline).toBeNull();

        await newLoadingTask.destroy();
      });

      it("should rename conflicting named dests when both copies keep the page", async function () {
        // Merge page 1 (index 0) from copy A with page 1 (index 0) from copy B
        // (same PDF). Both copies have "page1dest" pointing to their page 1,
        // and both pages are kept. The deduplication logic must rename the
        // second occurrence so both named dests survive in the output.
        const loadingTask = getDocument(
          buildGetDocumentParams("outlines_for_editor.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const pdfDataB = await DefaultFileReaderFactory.fetch({
          path: TEST_PDFS_PATH + "outlines_for_editor.pdf",
        });

        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0] },
          { document: pdfDataB, includePages: [0] },
        ]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(2);

        const outline = await newPdfDoc.getOutline();
        expect(Array.isArray(outline)).toBeTrue();
        // Copy A: "Page 1 - explicit dest", "External URL", "Next Page
        //   action", "Remote PDF link", "Chapter" (dest=page1dest)
        // Copy B: same 5 items but "Chapter" dest is renamed.
        expect(outline.length).toEqual(10);

        // The "Chapter" items from the two copies must have different dest
        // strings: one with the original "page1dest" and one with the renamed
        // version (contains a suffix to avoid collisions).
        const chapterItems = outline.filter(i => i.title === "Chapter");
        expect(chapterItems.length).toEqual(2);
        const chapterDests = chapterItems.map(i => i.dest);
        expect(chapterDests[0]).not.toEqual(chapterDests[1]);
        // One of them is the original name.
        expect(chapterDests.includes("page1dest")).toBeTrue();
        // The other is a renamed version that still exists in the doc.
        const renamedDest = chapterDests.find(d => d !== "page1dest");
        expect(typeof renamedDest).toEqual("string");

        // Verify the "Page 1 - explicit dest" items: copy A uses an array dest
        // pointing to its page, copy B uses its renamed page ref.
        const page1Items = outline.filter(
          i => i.title === "Page 1 - explicit dest"
        );
        expect(page1Items.length).toEqual(2);
        expect(Array.isArray(page1Items[0].dest)).toBeTrue();
        expect(Array.isArray(page1Items[1].dest)).toBeTrue();

        await newLoadingTask.destroy();
      });

      it("should handle parent items whose dest was cleared but rawDict still holds a GoTo action (bug 2033603)", async function () {
        // outline_goto_action.pdf has 2 pages and this outline:
        //   "Parent"  /A << /S /GoTo /D [page1Ref /FitH 842] >>
        //     "Child"  /Dest [page2Ref /FitH 0]
        const loadingTask = getDocument(
          buildGetDocumentParams("outline_goto_action.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [1] },
        ]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(1);

        const outline = await newPdfDoc.getOutline();
        expect(Array.isArray(outline)).toBeTrue();
        expect(outline.length).toEqual(1);

        // "Parent" is kept as a plain container (dest cleared, no action).
        const parent = outline[0];
        expect(parent.title).toEqual("Parent");
        expect(parent.dest).toBeNull();
        expect(parent.items.length).toEqual(1);

        // "Child" keeps its explicit dest pointing to the (only) kept page.
        const child = parent.items[0];
        expect(child.title).toEqual("Child");
        expect(Array.isArray(child.dest)).toBeTrue();

        await newLoadingTask.destroy();
      });
    });

    describe("extract pages with null values in arrays", function () {
      it("should not crash when a page resource contains an array with null entries", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("extractPages_null_in_array.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([{ document: null }]);
        await loadingTask.destroy();

        const newLoadingTask = getDocument({ data });
        const newPdfDoc = await newLoadingTask.promise;
        expect(newPdfDoc.numPages).toEqual(1);
        await newLoadingTask.destroy();
      });
    });

    describe("extract pages from password-protected PDF (bug 2028369)", function () {
      it("should preserve password protection when merging the same pdf", async function () {
        const loadingTask = getDocument(
          buildGetDocumentParams("pr6531_2.pdf", { password: "asdfasdf" })
        );
        const pdfDoc = await loadingTask.promise;

        const data = await pdfDoc.extractPages([
          { document: null },
          { document: null },
        ]);
        await loadingTask.destroy();

        // Opening the result without a password must fail.
        // Use a copy so the underlying ArrayBuffer is not detached before the
        // second getDocument call below.
        const passwordNeededLoadingTask = getDocument({ data: data.slice() });
        await passwordNeededLoadingTask.promise.then(
          function () {
            // Shouldn't get here.
            expect(false).toBeTrue();
          },
          function (err) {
            expect(err).toBeInstanceOf(PasswordException);
            expect(err.code).toEqual(PasswordResponses.NEED_PASSWORD);
          }
        );
        await passwordNeededLoadingTask.destroy();

        // Opening the result with the correct password must succeed.
        const passwordAcceptedLoadingTask = getDocument({
          data,
          password: "asdfasdf",
        });
        const newPdfDoc = await passwordAcceptedLoadingTask.promise;
        expect(newPdfDoc).toBeInstanceOf(PDFDocumentProxy);
        expect(newPdfDoc.numPages).toEqual(2);
        await passwordAcceptedLoadingTask.destroy();
      });

      it("insertAfter places pages at the given position", async function () {
        // page_with_number.pdf has 17 pages; text on page N (1-based) is "N".
        // Sequential pageInfo contributes pages 1 and 3 (0-based) at base
        // positions 0 and 1.  The insertAfter pageInfo inserts page 2 after
        // base position 0, so the final order should be: "1" · "2" · "3".
        let loadingTask = getDocument(
          buildGetDocumentParams("page_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0, 2] },
          { document: null, includePages: [1], insertAfter: 0 },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(3);

        for (const [pageNum, expected] of [
          [1, "1"],
          [2, "2"],
          [3, "3"],
        ]) {
          const pdfPage = await pdfDoc.getPage(pageNum);
          const { items } = await pdfPage.getTextContent();
          expect(mergeText(items))
            .withContext(`Page ${pageNum}`)
            .toEqual(expected);
        }

        await loadingTask.destroy();
      });

      it("insertAfter shifts sequential pageInfos across multiple entries", async function () {
        // Two separate sequential pageInfos (pages 1 and 3, 0-based) form
        // the base sequence at positions 0 and 1.  Page 2 is inserted after
        // base position 0, so both sequential entries should be shifted and
        // the final order should be: "1" · "2" · "3".
        let loadingTask = getDocument(
          buildGetDocumentParams("page_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0] },
          { document: null, includePages: [2] },
          { document: null, includePages: [1], insertAfter: 0 },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(3);

        for (const [pageNum, expected] of [
          [1, "1"],
          [2, "2"],
          [3, "3"],
        ]) {
          const pdfPage = await pdfDoc.getPage(pageNum);
          const { items } = await pdfPage.getTextContent();
          expect(mergeText(items))
            .withContext(`Page ${pageNum}`)
            .toEqual(expected);
        }

        await loadingTask.destroy();
      });

      it("insertAfter without includePages inserts all pages", async function () {
        // Sequential pageInfo uses pages 0–5 ("1"–"6", base positions 0–5).
        // The insertAfter pageInfo has no includePages so all 17 pages are
        // inserted after base position 4, landing between "5" and "6".
        // Final order: "1"·"2"·"3"·"4"·"5" · "1"…"17" · "6" = 23 pages.
        let loadingTask = getDocument(
          buildGetDocumentParams("page_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0, 1, 2, 3, 4, 5] },
          { document: null, insertAfter: 4 },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(23);

        // Last page of the first sequential chunk.
        let pdfPage = await pdfDoc.getPage(5);
        let { items } = await pdfPage.getTextContent();
        expect(mergeText(items)).withContext("Page 5").toEqual("5");

        // First and last of the 17 inserted pages.
        pdfPage = await pdfDoc.getPage(6);
        ({ items } = await pdfPage.getTextContent());
        expect(mergeText(items)).withContext("Page 6").toEqual("1");

        pdfPage = await pdfDoc.getPage(22);
        ({ items } = await pdfPage.getTextContent());
        expect(mergeText(items)).withContext("Page 22").toEqual("17");

        // Sequential page "6" shifted to the end.
        pdfPage = await pdfDoc.getPage(23);
        ({ items } = await pdfPage.getTextContent());
        expect(mergeText(items)).withContext("Page 23").toEqual("6");

        await loadingTask.destroy();
      });

      it("insertAfter works when all base pages have explicit pageIndices", async function () {
        // Mirrors a post-deletion merge: explicit pages 0 and 2 at pos 0/1,
        // insert page 1 after pos 0 → "1"·"2"·"3".
        let loadingTask = getDocument(
          buildGetDocumentParams("page_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0, 2], pageIndices: [0, 1] },
          { document: null, includePages: [1], insertAfter: 0 },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(3);

        for (const [pageNum, expected] of [
          [1, "1"],
          [2, "2"],
          [3, "3"],
        ]) {
          const pdfPage = await pdfDoc.getPage(pageNum);
          const { items } = await pdfPage.getTextContent();
          expect(mergeText(items))
            .withContext(`Page ${pageNum}`)
            .toEqual(expected);
        }

        await loadingTask.destroy();
      });

      it("two insertAfter entries at the same position with explicit pageIndices", async function () {
        // Two insertAfter: 0 entries must land consecutively in entry order,
        // yielding "1"·"2"·"3"·"4" (explicit pages 0 and 3 around them).
        let loadingTask = getDocument(
          buildGetDocumentParams("page_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0, 3], pageIndices: [0, 1] },
          { document: null, includePages: [1], insertAfter: 0 },
          { document: null, includePages: [2], insertAfter: 0 },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(4);

        for (const [pageNum, expected] of [
          [1, "1"],
          [2, "2"],
          [3, "3"],
          [4, "4"],
        ]) {
          const pdfPage = await pdfDoc.getPage(pageNum);
          const { items } = await pdfPage.getTextContent();
          expect(mergeText(items))
            .withContext(`Page ${pageNum}`)
            .toEqual(expected);
        }

        await loadingTask.destroy();
      });

      it("insertAfter: -1 prepends pages when all base pages have explicit pageIndices", async function () {
        // insertAfter: -1 prepends pages 0 and 1 before the explicit page 2
        // → "1"·"2"·"3".
        let loadingTask = getDocument(
          buildGetDocumentParams("page_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [2], pageIndices: [0] },
          { document: null, includePages: [0, 1], insertAfter: -1 },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(3);

        for (const [pageNum, expected] of [
          [1, "1"],
          [2, "2"],
          [3, "3"],
        ]) {
          const pdfPage = await pdfDoc.getPage(pageNum);
          const { items } = await pdfPage.getTextContent();
          expect(mergeText(items))
            .withContext(`Page ${pageNum}`)
            .toEqual(expected);
        }

        await loadingTask.destroy();
      });

      it("insertAfter beyond the explicit layout appends pages at the end", async function () {
        // Out-of-range insertAfter (5) must clamp to end rather than leave a
        // gap → "1"·"2"·"3".
        let loadingTask = getDocument(
          buildGetDocumentParams("page_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0, 1], pageIndices: [0, 1] },
          { document: null, includePages: [2], insertAfter: 5 },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(3);

        for (const [pageNum, expected] of [
          [1, "1"],
          [2, "2"],
          [3, "3"],
        ]) {
          const pdfPage = await pdfDoc.getPage(pageNum);
          const { items } = await pdfPage.getTextContent();
          expect(mergeText(items))
            .withContext(`Page ${pageNum}`)
            .toEqual(expected);
        }

        await loadingTask.destroy();
      });

      it("insertAfter preserves non-monotonic explicit pageIndices", async function () {
        // Explicit pageIndices place page 2 before page 1. The inserted page 3
        // lands after position 0, so the final order is "2", "3", "1".
        await checkPageNumberOrder(
          [
            { document: null, includePages: [0, 1], pageIndices: [1, 0] },
            { document: null, includePages: [2], insertAfter: 0 },
          ],
          ["2", "3", "1"]
        );
      });

      it("insertAfter shifts only the values past the threshold in non-monotonic pageIndices", async function () {
        // pageIndices [2, 0, 1] place pages 1·2·3 as "2", "3", "1". Inserting
        // page 4 after position 1 shifts only values > 1, so [2, 0, 1] becomes
        // [3, 0, 1] and the final order is "2", "3", "4", "1".
        await checkPageNumberOrder(
          [
            { document: null, includePages: [0, 1, 2], pageIndices: [2, 0, 1] },
            { document: null, includePages: [3], insertAfter: 1 },
          ],
          ["2", "3", "4", "1"]
        );
      });

      it("insertAfter preserves mixed sequential and explicit layouts", async function () {
        // Sequential pages 1 and 2 form the base sequence; page 3 is inserted
        // after base position 0. The explicit page 4 already accounts for the
        // shifted tail at position 3.
        await checkPageNumberOrder(
          [
            { document: null, includePages: [0, 1] },
            { document: null, includePages: [3], pageIndices: [3] },
            { document: null, includePages: [2], insertAfter: 0 },
          ],
          ["1", "3", "2", "4"]
        );
      });

      it("rejects partial pageIndices combined with insertAfter", async function () {
        // Partial pageIndices + insertAfter could race over the same slots;
        // the resolver throws and the worker surfaces it as a null result.
        const loadingTask = getDocument(
          buildGetDocumentParams("page_with_number.pdf")
        );
        const pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0, 2], pageIndices: [0] },
          { document: null, includePages: [1], insertAfter: 0 },
        ]);
        expect(data).toBeNull();

        await loadingTask.destroy();
      });

      it("insertAfter alone (no base sequential or explicit layout) places pages from position 0", async function () {
        // With no base layout, insertAfter must still land pages from pos 0
        // (splice clamps on the empty sequence) → "1"·"2".
        let loadingTask = getDocument(
          buildGetDocumentParams("page_with_number.pdf")
        );
        let pdfDoc = await loadingTask.promise;
        const data = await pdfDoc.extractPages([
          { document: null, includePages: [0], insertAfter: 0 },
          { document: null, includePages: [1], insertAfter: 0 },
        ]);
        await loadingTask.destroy();

        loadingTask = getDocument({ data });
        pdfDoc = await loadingTask.promise;
        expect(pdfDoc.numPages).toEqual(2);

        for (const [pageNum, expected] of [
          [1, "1"],
          [2, "2"],
        ]) {
          const pdfPage = await pdfDoc.getPage(pageNum);
          const { items } = await pdfPage.getTextContent();
          expect(mergeText(items))
            .withContext(`Page ${pageNum}`)
            .toEqual(expected);
        }

        await loadingTask.destroy();
      });
    });
  });
});
