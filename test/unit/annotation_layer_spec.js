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

import { AnnotationLayer } from "../../src/display/annotation_layer.js";
import { buildSinglePagePdf } from "./test_utils.js";
import { getDocument } from "../../src/display/api.js";

describe("AnnotationLayer", function () {
  it("masks the value of a password field when forms are disabled", async function () {
    const loadingTask = getDocument({
      data: buildSinglePagePdf(
        "/MediaBox [0 0 100 100] /Annots [4 0 R]",
        [
          "<< /Type /Annot /Subtype /Widget /FT /Tx /Ff 8192 /T (pw) /F 4 " +
            "/V (secret) /Rect [10 10 90 30] >>",
        ],
        "/AcroForm << /Fields [4 0 R] >>"
      ),
    });
    const pdfDocument = await loadingTask.promise;
    const page = await pdfDocument.getPage(1);

    const div = document.createElement("div");
    const layer = new AnnotationLayer({
      div,
      page,
      viewport: page.getViewport({ scale: 1, dontFlip: true }),
    });
    await layer.render({
      annotations: await page.getAnnotations(),
      renderForms: false,
    });
    expect(div.textContent).toEqual("******");

    await loadingTask.destroy();
  });
});
