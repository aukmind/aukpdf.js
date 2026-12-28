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

import {
  AnnotationEditorPrefix,
  AnnotationType,
} from "../../src/shared/util.js";
import { buildSinglePagePdf, streamObject } from "./test_utils.js";
import { AnnotationLayer } from "../../src/display/annotation_layer.js";
import { AnnotationStorage } from "../../src/display/annotation_storage.js";
import { getDocument } from "../../src/display/api.js";

describe("AnnotationLayer", function () {
  it("works with the link service and comment manager of an embedder", async function () {
    const loadingTask = getDocument({
      data: buildSinglePagePdf(
        "/MediaBox [0 0 100 100] /Annots [4 0 R 5 0 R 6 0 R]",
        [
          "<< /Type /Annot /Subtype /Link /Rect [10 10 30 30] " +
            "/A << /S /GoToE /D (dest) /T << /R /P >> >> >>",
          "<< /Type /Annot /Subtype /Text /Rect [50 50 70 70] " +
            "/Contents (Hello) /Popup 6 0 R >>",
          "<< /Type /Annot /Subtype /Popup /Rect [70 70 90 90] " +
            "/Parent 5 0 R /Open true >>",
        ]
      ),
    });
    const pdfDocument = await loadingTask.promise;
    const page = await pdfDocument.getPage(1);

    const div = document.createElement("div");
    const layer = new AnnotationLayer({
      div,
      page,
      viewport: page.getViewport({ scale: 1, dontFlip: true }),
      linkService: { getAnchorUrl: () => "#" },
      commentManager: {
        makeCommentColor: () => null,
        toggleCommentPopup() {},
      },
    });
    await layer.render({
      annotations: await page.getAnnotations(),
      renderForms: false,
    });
    expect(div.querySelector(".textAnnotation")).not.toBeNull();

    const event = new MouseEvent("click", { cancelable: true });
    expect(div.querySelector(".linkAnnotation > a").onclick(event)).toBeFalse();

    await loadingTask.destroy();
  });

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

  describe("with a rendered page", function () {
    let pageDiv, loadingTask;

    beforeEach(function () {
      pageDiv = document.createElement("div");
      document.body.append(pageDiv);
    });

    afterEach(async function () {
      pageDiv.remove();
      await loadingTask.destroy();
    });

    async function openPage(objects, { fields = "" } = {}) {
      const annots = objects
        .flatMap((object, i) =>
          object.includes("/Rect") ? `${i + 4} 0 R` : []
        )
        .join(" ");
      loadingTask = getDocument({
        data: buildSinglePagePdf(
          `/MediaBox [0 0 100 100] /Annots [${annots}]`,
          objects,
          `/AcroForm << /Fields [${fields || annots}] >>`
        ),
      });
      const pdfDocument = await loadingTask.promise;
      const page = await pdfDocument.getPage(1);
      return {
        page,
        annotations: await page.getAnnotations(),
        fieldObjects: await pdfDocument.getFieldObjects(),
      };
    }

    async function renderLayer(
      { page, annotations, fieldObjects = null },
      {
        annotationStorage,
        attached = true,
        div = document.createElement("div"),
        eventBus = { dispatch() {} },
        commentManager,
        ...params
      } = {}
    ) {
      if (attached) {
        pageDiv.append(div);
      }
      const layer = new AnnotationLayer({
        div,
        page,
        viewport: page.getViewport({ scale: 1, dontFlip: true }),
        annotationStorage,
        commentManager,
        linkService: {
          eventBus,
          getAnchorUrl: () => "#",
          addLinkAttributes(link, url) {
            link.href = url;
          },
        },
      });
      await layer.render({
        annotations,
        fieldObjects,
        hasJSActions: !!params.enableScripting,
        ...params,
      });
      // The size comes from the CSS, which isn't loaded here.
      Object.assign(div.style, { width: "100px", height: "100px" });
      return layer;
    }

    const getElement = id => pageDiv.querySelector(`[data-element-id="${id}"]`);

    const updateFromSandbox = (element, detail) =>
      element.dispatchEvent(new CustomEvent("updatefromsandbox", { detail }));

    const getWidget = (entries, y = 10) =>
      `<< /Type /Annot /Subtype /Widget /F 4 /Rect [10 ${y} 90 ${y + 10}] ` +
      `/DA (/Helv 10 Tf) ${entries} >>`;

    const getHighlight = ([x1, y1, x2, y2], entries = "") =>
      "<< /Type /Annot /Subtype /Highlight /F 4 /Contents (Hello) " +
      `/Rect [${x1} ${y1} ${x2} ${y2}] ${entries} ` +
      `/QuadPoints [${x1} ${y2} ${x2} ${y2} ${x1} ${y1} ${x2} ${y1}] >>`;

    const scripting = { enableScripting: true };

    it("shows the typed text when the page is rendered again", async function () {
      const data = await openPage([getWidget("/FT /Tx /T (a) /V (old)")]);
      data.annotations[0].textContent = ["formatted"];
      const annotationStorage = new AnnotationStorage();

      const layer = await renderLayer(data, { annotationStorage });
      const input = getElement("4R");
      expect(input.value).toEqual("formatted");
      input.value = "new";
      input.dispatchEvent(new Event("input"));
      layer.destroy();

      await renderLayer(data, { annotationStorage });
      expect(getElement("4R").value).toEqual("new");
    });

    it("keeps the popups when links are added", async function () {
      const data = await openPage([
        getHighlight([10, 10, 30, 30], "/Popup 5 0 R"),
        "<< /Type /Annot /Subtype /Popup /Rect [70 70 90 90] /Parent 4 0 R >>",
        getHighlight([50, 50, 70, 70]),
      ]);
      const layer = await renderLayer(data);
      await layer.addLinkAnnotations([
        {
          annotationType: AnnotationType.LINK,
          id: "link",
          rect: [80, 10, 90, 20],
          rotation: 0,
          url: "https://example.com/",
        },
      ]);
      expect(pageDiv.querySelectorAll(".popupAnnotation").length).toEqual(2);

      for (const element of pageDiv.querySelectorAll(".highlightAnnotation")) {
        element.dispatchEvent(new Event("pointerenter"));
      }
      expect(pageDiv.querySelectorAll(".popup").length).toEqual(2);
    });

    it("forwards the pointer events to the highlight on top", async function () {
      const objects = [
        getHighlight([10, 10, 90, 30]),
        getHighlight([10, 10, 30, 30]),
      ];
      const data = await openPage(objects);
      const layer = await renderLayer(data);

      const move = () => {
        const { x, y } = layer.div.getBoundingClientRect();
        pageDiv.dispatchEvent(
          new PointerEvent("pointermove", { clientX: x + 20, clientY: y + 80 })
        );
      };
      move();
      const isHovered = id =>
        layer.div
          .querySelector(`[data-annotation-id="${id}"]`)
          .classList.contains("hovered");
      expect(isHovered("4R")).toBeFalse();
      expect(isHovered("5R")).toBeTrue();
      expect(
        layer.div.querySelectorAll(".popupAnnotation:not([hidden])").length
      ).toEqual(1);

      // The listeners of the page must not outlive the elements.
      layer.div.replaceChildren();
      const abort = spyOn(AbortController.prototype, "abort").and.callThrough();
      move();
      move();
      expect(abort).toHaveBeenCalledTimes(1);
    });

    it("only disables the pointer events of a highlight when they are forwarded", async function () {
      const data = await openPage([getHighlight([10, 10, 90, 30])]);
      const getPointerEvents = ({ div }) =>
        div.querySelector(".highlightAnnotation").style.pointerEvents;

      expect(
        getPointerEvents(await renderLayer(data, { attached: false }))
      ).toEqual("");
      expect(getPointerEvents(await renderLayer(data))).toEqual("none");
    });

    it("doesn't cancel the file dialog of an icon button without scripting", async function () {
      const data = await openPage([getWidget("/FT /Btn /Ff 65536 /T (a)")]);
      data.annotations[0].canSetIcon = true;
      const { div } = await renderLayer(data);

      let isPrevented;
      div.addEventListener("click", event => {
        if (event.target.type === "file") {
          isPrevented = event.defaultPrevented;
          event.preventDefault();
        }
      });
      div.querySelector(".pushButton").click();
      expect(isPrevented).toBeFalse();
    });

    it("updates the siblings of a field, and hides the outdated canvases", async function () {
      const data = await openPage(
        [
          "<< /FT /Tx /T (a) /V (123) /DV (1) /Q 1 /MaxLen 10 /Ff 16777216 " +
            "/Kids [5 0 R 6 0 R] >>",
          getWidget("/Parent 4 0 R"),
          getWidget("/Parent 4 0 R", 40),
        ],
        { fields: "4 0 R" }
      );
      for (const annotation of data.annotations) {
        annotation.hasOwnCanvas = true;
        annotation.textContent = ["123"];
      }
      await renderLayer(data);
      const [input, sibling] = [getElement("5R"), getElement("6R")];
      const isModified = ({ parentElement: { classList } }) =>
        classList.contains("sandboxModified");
      const getOffset = ({ style }) => style.getPropertyValue("--comb-offset");
      expect(getOffset(sibling)).toEqual("3");

      input.value = "123456";
      input.dispatchEvent(new Event("input"));
      expect(isModified(sibling)).toBeTrue();
      expect(getOffset(sibling)).toEqual("2");
      sibling.dispatchEvent(new Event("blur"));
      expect(sibling.value).toEqual("123456");

      pageDiv.replaceChildren();
      await renderLayer(data);
      const other = getElement("5R");
      expect(isModified(other)).toBeFalse();
      other.dispatchEvent(new Event("resetform"));
      expect(other.value).toEqual("1");
      expect(isModified(other)).toBeTrue();
    });

    it("keeps the trigger of a huge polyline on the drawing", async function () {
      const data = await openPage([
        "<< /Type /Annot /Subtype /PolyLine /F 4 /Contents (Hello) " +
          "/Rect [0 30 200 50] /Vertices [10 40 190 40] >>",
      ]);
      await renderLayer(data);
      expect(pageDiv.querySelector(".polylineAnnotation").style.width).toEqual(
        "200%"
      );
    });

    it("uses the time zone of the date when focusing a date field", async function () {
      const data = await openPage([getWidget("/FT /Tx /T (a)")]);
      data.annotations[0].datetimeType = "date";
      await renderLayer(data, scripting);
      const input = getElement("4R");

      // In Brussels.
      spyOn(Date.prototype, "getTimezoneOffset").and.callFake(function () {
        return this.getUTCMonth() === 6 ? -120 : -60;
      });
      updateFromSandbox(input, {
        value: Date.UTC(2026, 6, 13, 22),
        formattedValue: "07/14/2026",
      });
      input.dispatchEvent(new Event("focus"));
      expect(input.value).toEqual("2026-07-14");
    });

    it("keeps the date of a field when its page is rendered again", async function () {
      const data = await openPage([getWidget("/FT /Tx /T (a)")]);
      data.annotations[0].datetimeType = "date";
      const time = new Date(2026, 6, 5).valueOf();
      const detail = {
        value: time,
        formattedValue: "05/07/2026",
        _dateText: "05/07/2026",
      };

      for (const isRendered of [true, false]) {
        const annotationStorage = new AnnotationStorage();
        const params = { ...scripting, annotationStorage };
        if (isRendered) {
          const layer = await renderLayer(data, params);
          updateFromSandbox(getElement("4R"), detail);
          layer.destroy();
          pageDiv.replaceChildren();
        } else {
          annotationStorage.setScriptValue("4R", detail);
        }
        expect(annotationStorage.getRawValue("4R").value).toEqual("05/07/2026");

        await renderLayer(data, params);
        const input = getElement("4R");
        expect(input.value).toEqual("05/07/2026");
        input.dispatchEvent(new Event("focus"));
        expect([input.type, input.value]).toEqual(["date", "2026-07-05"]);
        pageDiv.replaceChildren();
      }
    });

    it("edits a text which isn't a date as it is", async function () {
      const data = await openPage([getWidget("/FT /Tx /T (a) /V (soon)")]);
      data.annotations[0].datetimeType = "date";
      await renderLayer(data, scripting);
      const input = getElement("4R");
      input.dispatchEvent(new Event("focus"));
      expect([input.type, input.value]).toEqual(["text", "soon"]);
    });

    it("lets the user type in a field which isn't in the form", async function () {
      const entries = "/FT /Tx /AA << /K << /S /JavaScript /JS (1) >> >>";
      const data = await openPage(
        [
          getWidget(`/T (a) ${entries}`),
          getWidget(`/T (b) ${entries}`, /* y = */ 30),
        ],
        { fields: "4 0 R" }
      );
      await renderLayer(data, scripting);

      for (const [id, handled] of [
        ["4R", true],
        ["5R", false],
      ]) {
        const event = new InputEvent("beforeinput", {
          cancelable: true,
          data: "x",
          inputType: "insertText",
        });
        getElement(id).dispatchEvent(event);
        expect(event.defaultPrevented).withContext(id).toEqual(handled);
      }
    });

    describe("choice fields", function () {
      const getLabels = select =>
        Array.from(select.options)
          .filter(option => !option.hidden)
          .map(option => option.textContent);

      const combo = "/FT /Ch /Ff 131072 /T (a) /Opt [(A) (B) (C)]";

      it("edits the right option of a combo box without a selection", async function () {
        const data = await openPage([getWidget(combo)]);
        const annotationStorage = new AnnotationStorage();
        await renderLayer(data, { ...scripting, annotationStorage });
        const select = getElement("4R");

        updateFromSandbox(select, { remove: 0 });
        expect(getLabels(select)).toEqual(["B", "C"]);
        updateFromSandbox(select, {
          insert: { index: 1, displayValue: "Z", exportValue: "Z" },
        });
        expect(getLabels(select)).toEqual(["B", "Z", "C"]);

        expect(select.selectedOptions[0].hidden).toBeTrue();
        const { items, indices, value } = annotationStorage.getRawValue("4R");
        expect(items.map(({ exportValue }) => exportValue)).toEqual([
          "B",
          "Z",
          "C",
        ]);
        expect(indices).toEqual([]);
        expect(value).toEqual("");
      });

      it("keeps the options set by a script when rendered again", async function () {
        const data = await openPage([getWidget(combo)]);
        const annotationStorage = new AnnotationStorage();
        const params = { ...scripting, annotationStorage };
        const layer = await renderLayer(data, params);
        const items = ["X", "Y"].map(value => ({
          displayValue: value,
          exportValue: value,
        }));
        updateFromSandbox(getElement("4R"), { items });
        updateFromSandbox(getElement("4R"), { value: "Y" });
        layer.destroy();

        await renderLayer(data, params);
        expect(getLabels(getElement("4R"))).toEqual(["X", "Y"]);
        expect(getElement("4R").value).toEqual("Y");
      });

      it("shows the choices set by a script before the first rendering", async function () {
        const data = await openPage([getWidget(`${combo} /V (B)`)]);
        const annotationStorage = new AnnotationStorage();
        const items = ["X", "B"].map(value => ({
          displayValue: value,
          exportValue: value,
        }));
        annotationStorage.setScriptValue("4R", {
          remove: 0,
          _choices: { items, indices: [1] },
        });
        await renderLayer(data, { ...scripting, annotationStorage });
        expect(getLabels(getElement("4R"))).toEqual(["X", "B"]);
        expect(getElement("4R").value).toEqual("B");
      });

      it("shows nothing after resetting a combo box without a default value", async function () {
        const data = await openPage([getWidget(`${combo} /V (B)`)]);
        await renderLayer(data);
        const select = getElement("4R");
        expect(select.value).toEqual("B");
        select.dispatchEvent(new Event("resetform"));
        expect(select.selectedOptions[0].hidden).toBeTrue();
      });
    });

    it("keeps the properties set by a script when rendered again", async function () {
      const data = await openPage([getWidget("/FT /Tx /T (a)")]);
      const annotationStorage = new AnnotationStorage();
      const params = { ...scripting, annotationStorage };
      let layer = await renderLayer(data, params);
      updateFromSandbox(getElement("4R"), {
        readonly: true,
        required: true,
        userName: "Name",
      });

      for (let i = 0; i < 2; i++) {
        layer.destroy();
        layer = await renderLayer(data, params);
        const input = getElement("4R");
        expect(input.disabled).toBeTrue();
        expect(input.required).toBeTrue();
        expect(input.title).toEqual("Name");
      }
    });

    describe("radio buttons", function () {
      const getRadio = (state, y) =>
        "<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 32768 /T (a) /F 4 " +
        `/Rect [10 ${y} 20 ${y + 10}] /AS /${state} ` +
        "/AP << /N << /On 6 0 R /Off 6 0 R >> >> >>";
      const appearance = streamObject(
        "",
        "/Type /XObject /Subtype /Form /BBox [0 0 10 10]"
      );

      it("doesn't mark the storage as modified when only rendering", async function () {
        const data = await openPage([
          getRadio("On", 10),
          getRadio("Off", 30),
          appearance,
        ]);
        const annotationStorage = new AnnotationStorage();
        annotationStorage.onSetModified = jasmine.createSpy("onSetModified");
        await renderLayer(data, { annotationStorage });
        expect(getElement("4R").checked).toBeTrue();
        expect(getElement("5R").checked).toBeFalse();
        expect(annotationStorage.onSetModified).not.toHaveBeenCalled();
      });

      it("only checks the first one of the checked ones", async function () {
        const data = await openPage([
          getRadio("On", 10),
          getRadio("On", 30),
          appearance,
        ]);
        await renderLayer(data);
        expect(getElement("4R").checked).toBeTrue();
        expect(getElement("5R").checked).toBeFalse();
      });
    });

    it("checks the boxes with the same value together without `fieldObjects`", async function () {
      const data = await openPage([
        getWidget("/FT /Btn /T (a)"),
        getWidget("/FT /Btn /T (a)", 40),
      ]);
      data.fieldObjects = null;
      for (const annotation of data.annotations) {
        annotation.exportValue = "Yes";
      }
      await renderLayer(data);
      getElement("4R").click();
      expect(getElement("5R").checked).toBeTrue();
    });

    it("doesn't open a popup whose comment was deleted", async function () {
      const data = await openPage([
        getHighlight([10, 10, 30, 30], "/Popup 5 0 R"),
        "<< /Type /Annot /Subtype /Popup /Rect [70 70 90 90] /Parent 4 0 R " +
          "/Open true >>",
      ]);
      const commentManager = {
        makeCommentColor: () => null,
        openPopup: jasmine.createSpy("openPopup"),
      };
      const params = { commentManager, enableComment: true };
      await renderLayer(data, params);
      expect(commentManager.openPopup).toHaveBeenCalledTimes(1);

      const annotationStorage = new AnnotationStorage();
      annotationStorage.setValue(`${AnnotationEditorPrefix}4R`, {
        popup: { deleted: true },
      });
      await renderLayer(data, { ...params, annotationStorage });
      expect(commentManager.openPopup).toHaveBeenCalledTimes(1);
    });

    it("checks the clicks on the added links", async function () {
      const data = await openPage([getWidget("/FT /Tx /T (a)")]);
      const layer = await renderLayer(data, scripting);
      await layer.addLinkAnnotations([
        {
          annotationType: AnnotationType.LINK,
          id: "link",
          rect: [80, 10, 90, 20],
          rotation: 0,
          url: "https://example.com/",
        },
      ]);
      let isRefused;
      pageDiv.addEventListener("click", event => {
        isRefused = event.defaultPrevented;
        event.preventDefault();
      });
      getElement("link").click();
      expect(isRefused).toBeTrue();
    });

    it("follows the direction of a line", async function () {
      const getLine = (l, y) =>
        "<< /Type /Annot /Subtype /Line /F 4 /Contents (Hello) " +
        `/Rect [10 ${y} 50 ${y + 30}] /L [${l}] >>`;
      const data = await openPage([
        getLine("15 15 40 35", 10),
        getLine("15 85 40 65", 60),
      ]);
      await renderLayer(data);
      expect(
        Array.from(pageDiv.querySelectorAll("line"), line =>
          ["x1", "y1", "x2", "y2"].map(name => +line.getAttribute(name))
        )
      ).toEqual([
        [6, 6, 31, 26],
        [6, 26, 31, 6],
      ]);
    });

    it("accepts a change which shortens a text that is too long", async function () {
      const data = await openPage([
        getWidget(`/FT /Tx /T (a) /Ff 8388608 /V (${"m".repeat(50)})`),
      ]);
      await renderLayer(data);
      const isRefused = (start, end) => {
        const input = getElement("4R");
        input.setSelectionRange(start, end);
        return !input.dispatchEvent(
          new InputEvent("beforeinput", { data: "m", cancelable: true })
        );
      };
      expect(isRefused(0, 5)).toBeFalse();
      expect(isRefused(0, 0)).toBeTrue();

      data.annotations[0].defaultAppearanceData.fontName = "F1";
      pageDiv.replaceChildren();
      await renderLayer(data);
      expect(isRefused(0, 5)).toBeFalse();
    });

    it("falls back to the note icon", async function () {
      const data = await openPage([
        "<< /Type /Annot /Subtype /Text /F 4 /Name /Star /Rect [10 10 30 30] >>",
      ]);
      await renderLayer(data, { imageResourcesPath: "images/" });
      const image = pageDiv.querySelector("img");
      expect(image.getAttribute("src")).toEqual("images/annotation-star.svg");
      image.dispatchEvent(new Event("error"));
      expect(image.getAttribute("src")).toEqual("images/annotation-note.svg");
    });

    it("keeps the font size of an edited popup", async function () {
      const data = await openPage([
        "<< /Type /Annot /Subtype /FreeText /F 4 /Contents (Hello) " +
          "/DA (/Helv 10 Tf) /Rect [10 10 30 30] " +
          '/RC (<body xmlns="http://www.w3.org/1999/xhtml" ' +
          'style="font-size:20pt"><p>Hello</p></body>) >>',
      ]);
      const layer = await renderLayer(data);
      const element = layer.getEditableAnnotation("4R");
      element.container.click();
      for (const text of ["Edited", "Edited again"]) {
        element.updateEdited({
          rect: [10, 10, 40, 40],
          popup: { text, date: "D:20270102030405Z" },
        });
        element.container.click();
        element.container.click();
        const content = pageDiv.querySelector(".popupContent");
        expect(content.textContent).toEqual(text);
        expect(content.outerHTML).toContain(
          "font-size: calc(19.80px * var(--total-scale-factor))"
        );
      }
    });

    it("restores the date of a popup, and keeps it open while hidden", async function () {
      const data = await openPage([
        "<< /Type /Annot /Subtype /FreeText /F 4 /Contents (Hello) " +
          "/DA (/Helv 10 Tf) /Rect [10 10 30 30] /M (D:20260102030405Z) >>",
      ]);
      const layer = await renderLayer(data);
      const element = layer.getEditableAnnotation("4R");
      element.updateEdited({
        rect: [10, 10, 40, 40],
        popup: { text: "Edited", date: "D:20270102030405Z" },
      });
      element.resetEdited();

      element.container.click();
      expect(pageDiv.querySelector("time").dateTime).toEqual(
        "2026-01-02T03:04:05.000Z"
      );

      const popup = pageDiv.querySelector(".popupAnnotation");
      expect(popup.hidden).toBeFalse();
      element.hide();
      element.hide();
      expect(popup.hidden).toBeTrue();
      element.show();
      expect(popup.hidden).toBeFalse();
    });

    it("places the comment button of an empty drawing", async function () {
      const data = await openPage([
        "<< /Type /Annot /Subtype /Ink /F 4 /Contents (Hello) " +
          "/Rect [10 10 30 30] /InkList [[1 2]] >>",
      ]);
      data.annotations[0].inkLists = [[]];
      const layer = await renderLayer(data);
      expect(layer.getEditableAnnotation("4R").commentButtonPosition).toEqual(
        data.annotations[0].rect.slice(2)
      );
    });
  });
});
