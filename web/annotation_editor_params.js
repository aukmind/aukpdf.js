/* Copyright 2022 Mozilla Foundation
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

/** @typedef {import("./event_utils.js").EventBus} EventBus */

import {
  AnnotationEditorParamsType,
  FeatureTest,
  getRGBA,
  Util,
} from "pdfjs-lib";
import { internalOpt } from "./internal_evt.js";
import { InternalParamsType } from "./internal_params.js";

/**
 * @typedef {object} AnnotationEditorParamsOptions
 * @property {HTMLInputElement} editorFreeTextFontSize
 * @property {HTMLInputElement} editorFreeTextColor
 * @property {HTMLSelectElement} [editorInkShape]
 * @property {HTMLInputElement} editorInkColor
 * @property {HTMLInputElement} editorInkThickness
 * @property {HTMLInputElement} editorInkOpacity
 * @property {HTMLInputElement} [editorEraserThickness]
 * @property {HTMLButtonElement} editorStampAddImage
 * @property {HTMLInputElement} editorFreeHighlightThickness
 * @property {HTMLSelectElement} [editorHighlightStyle]
 * @property {HTMLButtonElement} editorHighlightShowAll
 * @property {HTMLButtonElement} editorSignatureAddSignature
 */

class AnnotationEditorParams {
  /**
   * @param {AnnotationEditorParamsOptions} options
   * @param {EventBus} eventBus
   */
  constructor(options, eventBus) {
    this.eventBus = eventBus;
    this.#bindListeners(options);

    if (typeof PDFJSDev === "undefined" || !PDFJSDev.test("MOZCENTRAL")) {
      this.#rememberDefaults();
    }
  }

  /**
   * Keep the settings of the tools between the sessions.
   */
  #rememberDefaults() {
    const KEY = "pdfjs.editorParams";
    const { eventBus } = this;
    let defaults = {};
    try {
      defaults = JSON.parse(localStorage.getItem(KEY)) || {};
    } catch {}

    // The tools are initialized with the first layer.
    eventBus.on(
      "annotationeditorlayerrendered",
      () => {
        const {
          INK_COLOR,
          INK_OPACITY,
          INK_COLOR_AND_OPACITY: INK_BOTH,
        } = AnnotationEditorParamsType;
        for (const [key, value] of Object.entries(defaults)) {
          const type = parseInt(key, 10) || key;
          eventBus.dispatch("switchannotationeditorparams", {
            source: this,
            type,
            value,
          });
          // Show them in the toolbar.
          const details =
            type === INK_BOTH
              ? [
                  [INK_COLOR, value.color],
                  [INK_OPACITY, value.opacity],
                ]
              : [[type, value]];
          const isInternal = typeof type === "string";
          eventBus.dispatch("annotationeditorparamschanged", {
            source: this,
            details: isInternal ? [] : details,
            _details: isInternal ? details : [],
          });
        }
      },
      { once: true, ...internalOpt }
    );

    let uiManager = null;
    eventBus.on(
      "annotationeditoruimanager",
      evt => (uiManager = evt.uiManager),
      internalOpt
    );
    eventBus.on(
      "switchannotationeditorparams",
      ({ type, value }) => {
        if (
          !uiManager ||
          type === AnnotationEditorParamsType.CREATE ||
          type === AnnotationEditorParamsType.HIGHLIGHT_SHOW_ALL ||
          // Only the selected editors are changed, except for the ink shape.
          (uiManager.hasSelection && type !== InternalParamsType.INK_SHAPE)
        ) {
          return;
        }
        defaults[type] = value;
        try {
          localStorage.setItem(KEY, JSON.stringify(defaults));
        } catch {}
      },
      internalOpt
    );
  }

  /**
   * @param {AnnotationEditorParamsOptions} options
   */
  #bindListeners({
    editorFreeTextFontSize,
    editorFreeTextColor,
    editorInkShape,
    editorInkColor,
    editorInkThickness,
    editorInkOpacity,
    editorEraserThickness,
    editorStampAddImage,
    editorFreeHighlightThickness,
    editorHighlightStyle,
    editorHighlightShowAll,
    editorSignatureAddSignature,
  }) {
    const { eventBus } = this;

    const dispatchEvent = (typeStr, value) => {
      eventBus.dispatch("switchannotationeditorparams", {
        source: this,
        type:
          AnnotationEditorParamsType[typeStr] ?? InternalParamsType[typeStr],
        value,
      });
    };
    editorFreeTextFontSize.addEventListener("input", function () {
      dispatchEvent("FREETEXT_SIZE", this.valueAsNumber);
    });
    editorFreeTextColor.addEventListener("input", function () {
      dispatchEvent("FREETEXT_COLOR", this.value);
    });

    // Handlers for INK_COLOR and INK_OPACITY sync-back, set up differently
    // depending on whether alpha is supported.
    let updateInkColor, updateInkOpacity;

    if (FeatureTest.isAlphaColorInputSupported) {
      // Enable alpha on the color input and remove the now-redundant opacity
      // slider from the DOM.
      editorInkColor.setAttribute("alpha", "");
      editorInkOpacity.closest(".editorParamsSetter").remove();

      // Track last-known color/opacity so that sync-back events for either
      // property can reconstruct the full #RRGGBBAA without re-parsing the
      // input's current (format-varying) value.
      let currentInkColor = "#000000";
      let currentInkOpacity = 1;

      editorInkColor.addEventListener("input", function () {
        // The returned value format varies by browser; normalize it.
        const rgba = getRGBA(this.value);
        if (!rgba) {
          return;
        }
        const [r, g, b, opacity] = rgba;
        const hex = Util.makeHexColor(r, g, b);
        currentInkColor = hex;
        currentInkOpacity = opacity;
        dispatchEvent("INK_COLOR_AND_OPACITY", { color: hex, opacity });
      });

      updateInkColor = value => {
        currentInkColor = value;
        const alphaHex = Util.hexNums[Math.round(currentInkOpacity * 255)];
        editorInkColor.value = currentInkColor + alphaHex;
      };
      updateInkOpacity = value => {
        currentInkOpacity = value;
        const alphaHex = Util.hexNums[Math.round(currentInkOpacity * 255)];
        editorInkColor.value = currentInkColor + alphaHex;
      };
    } else {
      editorInkColor.addEventListener("input", function () {
        dispatchEvent("INK_COLOR", this.value);
      });
      editorInkOpacity.addEventListener("input", function () {
        dispatchEvent("INK_OPACITY", this.valueAsNumber);
      });

      updateInkColor = value => {
        editorInkColor.value = value;
      };
      updateInkOpacity = value => {
        editorInkOpacity.value = value;
      };
    }

    editorInkShape?.addEventListener("change", function () {
      dispatchEvent("INK_SHAPE", this.value);
    });
    editorInkThickness.addEventListener("input", function () {
      dispatchEvent("INK_THICKNESS", this.valueAsNumber);
    });
    editorEraserThickness?.addEventListener("input", function () {
      dispatchEvent("ERASER_THICKNESS", this.valueAsNumber);
    });
    editorStampAddImage.addEventListener("click", () => {
      eventBus.dispatch("reporttelemetry", {
        source: this,
        details: {
          type: "editing",
          data: { action: "pdfjs.image.add_image_click" },
        },
      });
      dispatchEvent("CREATE");
    });
    editorFreeHighlightThickness.addEventListener("input", function () {
      dispatchEvent("HIGHLIGHT_THICKNESS", this.valueAsNumber);
    });
    editorHighlightStyle?.addEventListener("change", function () {
      dispatchEvent("HIGHLIGHT_STYLE", this.value);
    });
    editorHighlightShowAll.addEventListener("click", function () {
      const checked = this.getAttribute("aria-pressed") === "true";
      this.setAttribute("aria-pressed", !checked);
      dispatchEvent("HIGHLIGHT_SHOW_ALL", !checked);
    });
    editorSignatureAddSignature.addEventListener("click", () => {
      dispatchEvent("CREATE");
    });

    eventBus.on(
      "annotationeditorparamschanged",
      ({ details, _details = [] }) => {
        for (const [type, value] of [...details, ..._details]) {
          switch (type) {
            case AnnotationEditorParamsType.FREETEXT_SIZE:
              editorFreeTextFontSize.value = value;
              break;
            case AnnotationEditorParamsType.FREETEXT_COLOR:
              editorFreeTextColor.value = value;
              break;
            case AnnotationEditorParamsType.INK_COLOR:
              updateInkColor(value);
              break;
            case InternalParamsType.INK_SHAPE:
              if (editorInkShape) {
                editorInkShape.value = value;
              }
              break;
            case AnnotationEditorParamsType.INK_THICKNESS:
              editorInkThickness.value = value;
              break;
            case AnnotationEditorParamsType.INK_OPACITY:
              updateInkOpacity(value);
              break;
            case InternalParamsType.ERASER_THICKNESS:
              if (editorEraserThickness) {
                editorEraserThickness.value = value;
              }
              break;
            case AnnotationEditorParamsType.HIGHLIGHT_COLOR:
              eventBus.dispatch("mainhighlightcolorpickerupdatecolor", {
                source: this,
                value,
              });
              break;
            case AnnotationEditorParamsType.HIGHLIGHT_THICKNESS:
              editorFreeHighlightThickness.value = value;
              break;
            case AnnotationEditorParamsType.HIGHLIGHT_FREE:
              editorFreeHighlightThickness.disabled = !value;
              break;
            case InternalParamsType.HIGHLIGHT_STYLE:
              if (editorHighlightStyle) {
                editorHighlightStyle.value = value;
              }
              break;
            case AnnotationEditorParamsType.HIGHLIGHT_SHOW_ALL:
              editorHighlightShowAll.setAttribute("aria-pressed", value);
              break;
          }
        }
      },
      internalOpt
    );
  }
}

export { AnnotationEditorParams };
