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

import { PDFPrintServiceFactory } from "../../web/firefox_print_service.js";

describe("FirefoxPrintService", function () {
  it("aborts the print when a page can't be loaded", async function () {
    const printContainer = document.createElement("div");
    const service = PDFPrintServiceFactory.createPrintService({
      pdfDocument: {
        getPage: () => Promise.reject(new Error("Missing page")),
      },
      pagesOverview: [{ pageNumber: 1, width: 10, height: 10, rotation: 0 }],
      printContainer,
      optionalContentConfigPromise: Promise.resolve(null),
    });
    service.layout();

    try {
      const canvas = printContainer.querySelector("canvas");
      const result = await new Promise(resolve => {
        canvas.mozPrintCallback({
          context: canvas.getContext("2d"),
          abort: () => resolve("abort"),
          done: () => resolve("done"),
        });
        setTimeout(resolve, 1000, "timeout");
      });
      expect(result).toEqual("abort");
    } finally {
      service.destroy();
    }
  });
});
