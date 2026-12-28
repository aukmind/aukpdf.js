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

import { AnnotationLayerBuilder } from "../../web/annotation_layer_builder.js";
import { buildSinglePagePdf } from "./test_utils.js";
import { EventBus } from "../../web/event_utils.js";
import { getDocument } from "../../src/display/api.js";
import { PDFLinkService } from "../../web/pdf_link_service.js";
import { PDFScriptingManager } from "../../web/pdf_scripting_manager.js";
import { PdfTextExtractor } from "../../web/pdf_text_extractor.js";
import { TextAccessibilityManager } from "../../web/text_accessibility.js";
import { TextHighlighter } from "../../web/text_highlighter.js";

describe("Parts of the viewer", function () {
  let container;

  beforeEach(function () {
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(function () {
    container.remove();
  });

  function addSpans(texts, parent = container) {
    return texts.map(text => {
      const span = document.createElement("span");
      span.textContent = text;
      parent.append(span);
      return span;
    });
  }

  describe("TextHighlighter", function () {
    function createHighlighter(nodes, params) {
      const highlighter = new TextHighlighter({
        findController: {
          highlightMatches: true,
          state: { highlightAll: true },
          scrollMatchIntoView() {},
          ...params,
        },
        eventBus: new EventBus(),
        pageIndex: 1,
      });
      highlighter.setTextMapping(
        nodes,
        nodes.map(node => node.textContent)
      );
      highlighter.enable();
      return highlighter;
    }

    it("selects the right match after the end of a match of the previous page", function () {
      const highlighter = createHighlighter(addSpans(["end of it", "word"]), {
        selected: { pageIdx: 1, matchIdx: 0 },
        pageMatches: [[5], [9]],
        pageMatchesLength: [[5], [4]],
        _pageBreakLengths: [0, 3],
      });
      highlighter.findController.highlightMatches = false;
      highlighter._updateMatches();

      expect(document.getSelection().toString()).toEqual("word");
      document.getSelection().empty();
    });

    it("highlights the bare text nodes in the middle of a match", function () {
      container.append("Please ", "sign", " here");
      createHighlighter([...container.childNodes], {
        selected: { pageIdx: 1, matchIdx: 0 },
        pageMatches: [[], [0]],
        pageMatchesLength: [[], [16]],
      });

      const middle = container.querySelector(".highlight.middle.selected");
      expect(middle?.textContent).toEqual("sign");
      expect(container.textContent).toEqual("Please sign here");
    });
  });

  describe("TextAccessibilityManager", function () {
    let textLayer, manager;

    beforeEach(function () {
      textLayer = document.createElement("div");
      textLayer.className = "textLayer";
      container.append(textLayer);
      manager = new TextAccessibilityManager();
    });

    function addField(id) {
      const field = document.createElement("div");
      field.id = id;
      field.textContent = id;
      container.append(field);
      manager.addPointerInTextLayer(field, /* isRemovable = */ false);
    }

    it("restores the links while the viewer is hidden by a modal", function () {
      manager.setTextMapping(addSpans(["one", "two"], textLayer));
      manager.enable();
      addField("field_1");
      manager.disable();

      container.setAttribute("aria-hidden", "true");
      textLayer.replaceChildren();
      const spans = addSpans(["one", "two"], textLayer);
      manager.setTextMapping(spans);
      manager.enable();
      expect(spans[1].getAttribute("aria-owns")).toEqual("field_1");
    });

    it("ignores the links to a text which no longer exists", function () {
      manager.setTextMapping(addSpans(["one", "two"], textLayer));
      manager.enable();
      addField("field_1");
      manager.disable();

      manager.setTextMapping([]);
      expect(() => manager.enable()).not.toThrow();
    });

    it("adds an id which is the start of an other one", function () {
      const [span] = addSpans(["one"], textLayer);
      manager.setTextMapping([span]);
      manager.enable();
      addField("editor_10");
      addField("editor_1");
      expect(span.getAttribute("aria-owns")).toEqual("editor_10 editor_1");
    });
  });

  describe("AnnotationLayerBuilder", function () {
    const FIELD =
      "<< /Type /Annot /Subtype /Widget /FT /Tx /F 4 /Rect [10 10 90 30] ";
    let loadingTask;

    afterEach(async function () {
      await loadingTask.destroy();
    });

    async function createBuilder() {
      loadingTask = getDocument({
        data: buildSinglePagePdf(
          "/MediaBox [0 0 100 100] /Annots [5 0 R]",
          [
            `${FIELD} /T (listed) >>`,
            `${FIELD} /T (other) /AA << /K << /S /JavaScript /JS (1;) >> >> >>`,
          ],
          "/AcroForm << /Fields [4 0 R] >>"
        ),
      });
      const pdfDocument = await loadingTask.promise;
      const pdfPage = await pdfDocument.getPage(1);
      const layers = [];
      const builder = new AnnotationLayerBuilder({
        pdfPage,
        linkService: new PDFLinkService({ eventBus: new EventBus() }),
        annotationStorage: pdfDocument.annotationStorage,
        enableScripting: true,
        hasJSActionsPromise: pdfDocument.hasJSActions(),
        fieldObjectsPromise: pdfDocument.getFieldObjects(),
        onAppend(div) {
          layers.push(div);
          container.append(div);
        },
      });
      return { builder, layers, pdfPage };
    }

    it("lets the user type in a field which the sandbox doesn't know", async function () {
      const { builder, pdfPage } = await createBuilder();
      await builder.render({ viewport: pdfPage.getViewport({ scale: 1 }) });

      const input = container.querySelector("input");
      input.focus();
      const event = new InputEvent("beforeinput", {
        cancelable: true,
        data: "a",
        inputType: "insertText",
      });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBeFalse();
    });

    it("creates one layer when it's zoomed during the first rendering", async function () {
      const { builder, layers, pdfPage } = await createBuilder();
      await Promise.all(
        [1, 2].map(scale =>
          builder.render({ viewport: pdfPage.getViewport({ scale }) })
        )
      );
      expect(layers.length).toEqual(1);
      expect(builder.annotationLayer.viewport.scale).toEqual(2);
    });
  });

  it("extracts the text again after a failure", async function () {
    const eventBus = new EventBus();
    const reportText = jasmine.createSpy("reportText");
    let count = 0;
    const extractor = new PdfTextExtractor(
      { reportText },
      {
        async getAllText() {
          if (count++ === 0) {
            throw new Error("Broken page.");
          }
          return "text";
        },
      },
      eventBus
    );
    eventBus.dispatch("pagesinit", {});
    spyOn(console, "error");

    await extractor.extractTextContent(1);
    expect(reportText).not.toHaveBeenCalled();
    await extractor.extractTextContent(2);
    expect(reportText.calls.allArgs()).toEqual([
      [{ text: "text", requestId: 2 }],
    ]);
  });

  it("only changes the icons of known buttons, once", async function () {
    const eventBus = new EventBus();
    const manager = new PDFScriptingManager({
      eventBus,
      externalServices: {
        createScripting: () => ({
          async createSandbox() {},
          async dispatchEventInSandbox() {},
          async destroySandbox() {},
        }),
      },
      docProperties: async () => ({}),
    });
    const refresh = jasmine.createSpy("refresh");
    manager.setViewer({
      currentPageNumber: 1,
      isInPresentationMode: false,
      getPageView: () => null,
      refresh,
    });

    const loadingTask = getDocument({
      data: buildSinglePagePdf(
        "/MediaBox [0 0 100 100] /Annots [4 0 R 5 0 R]",
        ["a", "b"].map(
          name =>
            "<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 65536 /F 4 " +
            `/Rect [10 10 90 30] /T (${name}) >>`
        ),
        "/AcroForm << /Fields [4 0 R 5 0 R] >>"
      ),
    });
    const pdfDocument = await loadingTask.promise;
    await manager.setDocument(pdfDocument);
    const setIcon = id =>
      eventBus.dispatch("updatefromsandbox", {
        source: window,
        detail: { id, icon: "5R" },
      });
    const { annotationStorage } = pdfDocument;

    setIcon("pdfjs_internal_editor_0");
    expect(annotationStorage.size).toEqual(0);
    expect(refresh).not.toHaveBeenCalled();

    setIcon("4R");
    setIcon("4R");
    expect(annotationStorage.getRawValue("4R")).toEqual({ icon: "5R" });
    expect(refresh).toHaveBeenCalledTimes(1);

    await manager.setDocument(null);
    await loadingTask.destroy();
  });
});
