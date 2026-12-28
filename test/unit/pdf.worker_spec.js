/* Copyright 2023 Mozilla Foundation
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

import { AbortException, RenderingIntentFlag } from "../../src/shared/util.js";
import { getDocument, PDFWorker } from "../../src/display/api.js";
import { buildGetDocumentParams } from "./test_utils.js";
import { LoopbackPort } from "../../src/display/api_utils.js";
import { WorkerMessageHandler } from "../../src/core/worker.js";

const expectedAPI = Object.freeze({
  WorkerMessageHandler,
});

describe("pdfworker_api", function () {
  afterEach(function () {
    // Avoid interfering with other unit-tests, since `globalThis.pdfjsWorker`
    // being defined will impact loading and usage of the worker.
    PDFWorker._resetGlobalState();
  });

  it("checks that the *official* PDF.js-worker API exposes the expected functionality", async function () {
    // eslint-disable-next-line no-unsanitized/method
    const pdfworkerAPI = await import(
      typeof PDFJSDev !== "undefined" && PDFJSDev.test("LIB")
        ? "../../pdf.worker.js"
        : "../../src/pdf.worker.js"
    );

    // The imported Object contains an (automatically) inserted Symbol,
    // hence we copy the data to allow using a simple comparison below.
    expect({ ...pdfworkerAPI }).toEqual(expectedAPI);

    expect(Object.keys(globalThis.pdfjsWorker).sort()).toEqual(
      Object.keys(expectedAPI).sort()
    );
  });
});

describe("WorkerMessageHandler", function () {
  it("doesn't parse a page whose rendering is already cancelled", async function () {
    // Without a real worker, the cancellation always arrives in time.
    const port = new LoopbackPort();
    const worker = new PDFWorker({ port });
    WorkerMessageHandler.initializeFromPort(port);
    const loadingTask = getDocument(
      buildGetDocumentParams("basicapi.pdf", { worker })
    );
    const pdfDocument = await loadingTask.promise;
    const page = await pdfDocument.getPage(1);
    const startRenderPage = spyOn(page, "_startRenderPage").and.callThrough();

    const reader = page._transport.messageHandler
      .sendWithStream("GetOperatorList", {
        pageId: 0,
        pageIndex: 0,
        pageProxyId: page._id,
        intent: RenderingIntentFlag.DISPLAY,
        cacheKey: "cancelled",
        annotationStorage: null,
        modifiedIds: "",
      })
      .getReader();
    await reader.cancel(new AbortException("Cancelled."));

    // The next operator list is handled after the cancelled one.
    const { fnArray } = await page.getOperatorList();
    expect(fnArray.length).toBeGreaterThan(0);
    const cacheKeys = startRenderPage.calls.allArgs().map(args => args[1]);
    expect(cacheKeys.length).toEqual(1);
    expect(cacheKeys).not.toContain("cancelled");

    await loadingTask.destroy();
    worker.destroy();
  });
});
