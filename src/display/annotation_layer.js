/* Copyright 2014 Mozilla Foundation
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

/** @typedef {import("./api").PDFPageProxy} PDFPageProxy */
/** @typedef {import("./page_viewport").PageViewport} PageViewport */
// eslint-disable-next-line max-len
/** @typedef {import("./optional_content_config").OptionalContentConfig} OptionalContentConfig */
// eslint-disable-next-line max-len
/** @typedef {import("../../web/text_accessibility.js").TextAccessibilityManager} TextAccessibilityManager */
// eslint-disable-next-line max-len
/** @typedef {import("./editor/tools.js").AnnotationEditorUIManager} AnnotationEditorUIManager */
// eslint-disable-next-line max-len
/** @typedef {import("../../web/struct_tree_layer_builder.js").StructTreeLayerBuilder} StructTreeLayerBuilder */
// eslint-disable-next-line max-len
/** @typedef {import("../../web/comment_manager.js").CommentManager} CommentManager */
// eslint-disable-next-line max-len
/** @typedef {import("../../web/pdf_link_service.js").PDFLinkService} PDFLinkService */
// eslint-disable-next-line max-len
/** @typedef {import("../../web/base_download_manager.js").BaseDownloadManager} BaseDownloadManager */

/**
 * @import {
 *   CatalogAttachment,
 *   CatalogAttachmentContent
 * } from "../core/catalog.js";
 */

import {
  AnnotationBorderStyleType,
  AnnotationEditorPrefix,
  AnnotationEditorType,
  AnnotationPrefix,
  AnnotationReplyType,
  AnnotationType,
  FeatureTest,
  LINE_FACTOR,
  makeArr,
  noopFn,
  shadow,
  SVG_NS,
  unreachable,
  Util,
  warn,
} from "../shared/util.js";
import {
  clientRectToLayerLeftBottom,
  getUnrotatedSize,
  layerFractionToClientPoint,
  PDFDateString,
  renderRichText,
  setLayerDimensions,
} from "./dom_utils.js";
import {
  ColorConverters,
  getOptionIndices,
} from "../shared/scripting_utils.js";
import { AnnotationStorage } from "./annotation_storage.js";
import { DOMSVGFactory } from "./svg_factory.js";
import { MathClamp } from "../shared/proposals.js";

const DEFAULT_FONT_SIZE = 9;
const GetElementsByNameSet = new WeakSet();

// Properties which can't change what is under the pointer: applying any other
// one is reported as a possible layout change.
const STATIC_SANDBOX_PROPERTIES = new Set([
  "bgColor",
  "borderColor",
  "charLimit",
  "clear",
  "editable",
  "fgColor",
  "fillColor",
  "formattedValue",
  "indices",
  "insert",
  "items",
  "multipleSelection",
  "print",
  "readonly",
  "remove",
  "required",
  "selRange",
  "selection",
  "strokeColor",
  "textColor",
  "userName",
  "value",
]);

// Named actions which neither print nor save, hence don't need a user gesture.
const SAFE_NAMED_ACTIONS = new Set([
  "FirstPage",
  "Find",
  "GoBack",
  "GoForward",
  "GoToPage",
  "LastPage",
  "NextPage",
  "PrevPage",
]);

const TEXT_MARKUP_TYPES = new Set([
  AnnotationType.HIGHLIGHT,
  AnnotationType.UNDERLINE,
  AnnotationType.SQUIGGLY,
  AnnotationType.STRIKEOUT,
]);

const SHAPE_TYPES = new Set([
  AnnotationType.LINE,
  AnnotationType.SQUARE,
  AnnotationType.CIRCLE,
  AnnotationType.POLYLINE,
  AnnotationType.POLYGON,
  AnnotationType.INK,
]);

// Fonts to measure with, by the start of the name in the default appearance.
const MEASURED_FONTS = new Map([
  ["Ar", "Arial"],
  ["Co", "Courier"],
  ["He", "Helvetica"],
  ["Ti", "Times"],
]);

// True during a focus() call requested by the sandbox.
let isScriptFocusing = false;

// Element marked as script-focused; cleared by its blur listener.
let scriptFocusedElement = null;

/**
 * Collect what the viewer needs to tell whether a DOM event is from the user.
 * @param {Event} event
 * @returns {object}
 */
function getUserEventInfo(event) {
  return {
    originalEvent: event,
    // The event fired during a script-requested focus() call.
    scripted: isScriptFocusing,
    // The target is still marked as script-focused.
    scriptFocused: event.target === scriptFocusedElement,
  };
}

let textMeasurementCtx = null;

/**
 * @param {string} text
 * @param {string} fontFamily
 * @returns {number} The width of the text for a font size of 1.
 */
function getTextWidth(text, fontFamily) {
  textMeasurementCtx ||= document.createElement("canvas").getContext("2d");
  textMeasurementCtx.font = `100px ${fontFamily}`;
  return textMeasurementCtx.measureText(text).width / 100;
}

/**
 * @typedef {object} AnnotationElementParameters
 * @property {object} data
 * @property {HTMLDivElement} layer
 * @property {PDFLinkService} linkService
 * @property {BaseDownloadManager} [downloadManager]
 * @property {AnnotationStorage} [annotationStorage]
 * @property {string} [imageResourcesPath] - Path for image resources, mainly
 *   for annotation icons. Include trailing slash.
 * @property {boolean} renderForms
 * @property {boolean} [enableScripting]
 * @property {boolean} [hasJSActions]
 * @property {Map} [fieldObjects]
 */

class AnnotationElementFactory {
  /**
   * @param {AnnotationElementParameters} parameters
   * @returns {AnnotationElement}
   */
  static create(parameters) {
    const subtype = parameters.data.annotationType;

    switch (subtype) {
      case AnnotationType.LINK:
        return new LinkAnnotationElement(parameters);

      case AnnotationType.TEXT:
        return new TextAnnotationElement(parameters);

      case AnnotationType.WIDGET:
        const fieldType = parameters.data.fieldType;

        switch (fieldType) {
          case "Tx":
            return new TextWidgetAnnotationElement(parameters);
          case "Btn":
            if (parameters.data.radioButton) {
              return new RadioButtonWidgetAnnotationElement(parameters);
            } else if (parameters.data.checkBox) {
              return new CheckboxWidgetAnnotationElement(parameters);
            }
            return new PushButtonWidgetAnnotationElement(parameters);
          case "Ch":
            if (
              parameters.renderForms &&
              parameters.data.combo &&
              parameters.data.edit
            ) {
              return new EditableComboWidgetAnnotationElement(parameters);
            }
            return new ChoiceWidgetAnnotationElement(parameters);
          case "Sig":
            return new SignatureWidgetAnnotationElement(parameters);
        }
        return new WidgetAnnotationElement(parameters);

      case AnnotationType.POPUP:
        return new PopupAnnotationElement(parameters);

      case AnnotationType.FREETEXT:
        return new FreeTextAnnotationElement(parameters);

      case AnnotationType.LINE:
        return new LineAnnotationElement(parameters);

      case AnnotationType.SQUARE:
        return new SquareAnnotationElement(parameters);

      case AnnotationType.CIRCLE:
        return new CircleAnnotationElement(parameters);

      case AnnotationType.POLYLINE:
        return new PolylineAnnotationElement(parameters);

      case AnnotationType.CARET:
        return new CaretAnnotationElement(parameters);

      case AnnotationType.INK:
        return new InkAnnotationElement(parameters);

      case AnnotationType.POLYGON:
        return new PolygonAnnotationElement(parameters);

      case AnnotationType.HIGHLIGHT:
        return new HighlightAnnotationElement(parameters);

      case AnnotationType.UNDERLINE:
        return new UnderlineAnnotationElement(parameters);

      case AnnotationType.SQUIGGLY:
        return new SquigglyAnnotationElement(parameters);

      case AnnotationType.STRIKEOUT:
        return new StrikeOutAnnotationElement(parameters);

      case AnnotationType.STAMP:
        return new StampAnnotationElement(parameters);

      case AnnotationType.FILEATTACHMENT:
        return new FileAttachmentAnnotationElement(parameters);

      // RichMedia, Screen (rendition action) and Sound annotations all expose a
      // single embedded audio/video clip and play it the same way (see
      // `MediaAnnotation` in the core layer).
      case AnnotationType.RICHMEDIA:
      case AnnotationType.SCREEN:
      case AnnotationType.SOUND:
        return new MediaAnnotationElement(parameters);

      default:
        return new AnnotationElement(parameters);
    }
  }
}

class AnnotationElement {
  #updates = null;

  #hasBorder = false;

  #popupElement = null;

  constructor(
    parameters,
    {
      isRenderable = false,
      ignoreBorder = false,
      createQuadrilaterals = false,
    } = {}
  ) {
    this.isRenderable = isRenderable;
    this.data = parameters.data;
    this.layer = parameters.layer;
    this.linkService = parameters.linkService;
    this.downloadManager = parameters.downloadManager;
    this.imageResourcesPath = parameters.imageResourcesPath;
    this.renderForms = parameters.renderForms;
    this.annotationStorage = parameters.annotationStorage;
    this.enableComment = parameters.enableComment;
    this.enableAnnotationEditing = parameters.enableAnnotationEditing !== false;
    this.enableScripting = parameters.enableScripting;
    this.hasJSActions = parameters.hasJSActions;
    this._fieldObjects = parameters.fieldObjects;
    this.parent = parameters.parent;
    this.hasOwnCommentButton = false;

    if (isRenderable) {
      this.contentElement = this.container =
        this._createContainer(ignoreBorder);
    }
    if (createQuadrilaterals) {
      this._createQuadrilaterals();
    }
  }

  static _hasPopupData({ contentsObj, richText }) {
    return !!(contentsObj?.str || richText?.str);
  }

  static get _svgFactory() {
    return shadow(this, "_svgFactory", new DOMSVGFactory());
  }

  get _isEditable() {
    return this.enableAnnotationEditing && this.data.isEditable;
  }

  get hasPopupData() {
    return (
      AnnotationElement._hasPopupData(this.data) ||
      (this.enableComment && !!this.commentText)
    );
  }

  get commentData() {
    const { data } = this;
    const editor = this.annotationStorage?.getEditor(data.id);
    return editor ? editor.getData() : data;
  }

  get hasCommentButton() {
    return (
      this.enableComment &&
      this.hasPopupElement &&
      !this.annotationStorage.getRawValue(
        `${AnnotationEditorPrefix}${this.data.id}`
      )?.popup?.deleted
    );
  }

  get commentButtonPosition() {
    const editor = this.annotationStorage?.getEditor(this.data.id);
    if (editor) {
      return editor.commentButtonPositionInPage;
    }
    const { quadPoints, inkLists, rect } = this.data;
    let maxX = -Infinity;
    let maxY = -Infinity;
    if (quadPoints?.length >= 8) {
      for (let i = 0; i < quadPoints.length; i += 8) {
        if (quadPoints[i + 1] > maxY) {
          maxY = quadPoints[i + 1];
          maxX = quadPoints[i + 2];
        } else if (quadPoints[i + 1] === maxY) {
          maxX = Math.max(maxX, quadPoints[i + 2]);
        }
      }
      return [maxX, maxY];
    }
    if (inkLists?.length >= 1) {
      for (const inkList of inkLists) {
        for (let i = 0, ii = inkList.length; i < ii; i += 2) {
          if (inkList[i + 1] > maxY) {
            maxY = inkList[i + 1];
            maxX = inkList[i];
          } else if (inkList[i + 1] === maxY) {
            maxX = Math.max(maxX, inkList[i]);
          }
        }
      }
      if (maxX !== -Infinity) {
        return [maxX, maxY];
      }
    }
    return rect ? [rect[2], rect[3]] : null;
  }

  _normalizePoint(point) {
    const {
      page: { view },
      viewport: {
        rawDims: { pageWidth, pageHeight, pageX, pageY },
      },
    } = this.parent;
    point[1] = view[3] - point[1] + view[1];
    point[0] = (100 * (point[0] - pageX)) / pageWidth;
    point[1] = (100 * (point[1] - pageY)) / pageHeight;
    return point;
  }

  get commentText() {
    const { data } = this;
    return (
      this.annotationStorage.getRawValue(`${AnnotationEditorPrefix}${data.id}`)
        ?.popup?.contents ||
      data.contentsObj?.str ||
      ""
    );
  }

  set commentText(text) {
    const { data } = this;
    const popup = { deleted: !text, contents: text || "" };
    if (!this.annotationStorage.updateEditor(data.id, { popup })) {
      this.annotationStorage.setValue(`${AnnotationEditorPrefix}${data.id}`, {
        id: data.id,
        annotationType: data.annotationType,
        page: this.parent.page,
        popup,
        popupRef: data.popupRef,
        modificationDate: new Date(),
      });
    }
    if (!text) {
      this.removePopup();
    }
  }

  removePopup() {
    (this.#popupElement?.popup || this.popup)?.remove();
    this.#popupElement = this.popup = null;
  }

  updateEdited(params) {
    if (!this.container) {
      return;
    }

    if (params.rect) {
      this.#updates ||= {
        rect: this.data.rect.slice(0),
      };
    }

    const { rect, popup: newPopup } = params;

    if (rect) {
      this.#setRectEdited(rect);
    }

    let popup = this.#popupElement?.popup || this.popup;
    if (!popup && newPopup?.text) {
      this._createPopup(newPopup);
      popup = this.#popupElement.popup;
    }
    if (!popup) {
      return;
    }
    popup.updateEdited(params);
    if (newPopup?.deleted) {
      popup.remove();
      this.#popupElement = null;
      this.popup = null;
    }
  }

  resetEdited() {
    if (!this.#updates) {
      return;
    }
    this.#setRectEdited(this.#updates.rect);
    this.#popupElement?.popup.resetEdited();
    this.#updates = null;
  }

  #setRectEdited(rect) {
    const {
      container: { style },
      data: { rect: currentRect, rotation },
      parent: {
        viewport: {
          rawDims: { pageWidth, pageHeight, pageX, pageY },
        },
      },
    } = this;
    currentRect?.splice(0, 4, ...rect);
    style.left = `${(100 * (rect[0] - pageX)) / pageWidth}%`;
    style.top = `${(100 * (pageHeight - rect[3] + pageY)) / pageHeight}%`;
    if (rotation === 0) {
      style.width = `${(100 * /* width = */ (rect[2] - rect[0])) / pageWidth}%`;
      style.height = `${(100 * /* height = */ (rect[3] - rect[1])) / pageHeight}%`;
    } else {
      this.setRotation(rotation);
    }
  }

  /**
   * Create an empty container for the annotation's HTML element.
   * @private
   * @param {boolean} ignoreBorder
   * @memberof AnnotationElement
   * @returns {HTMLElement} A section element.
   */
  _createContainer(ignoreBorder) {
    const {
      data,
      parent: { page, viewport },
    } = this;

    const container = document.createElement("section");
    container.setAttribute("data-annotation-id", data.id);
    if (
      !(this instanceof WidgetAnnotationElement) &&
      !(this instanceof LinkAnnotationElement) &&
      !(this instanceof MediaAnnotationElement)
    ) {
      container.tabIndex = 0;
    }
    const { style } = container;

    // The accessibility manager will move the annotation in the DOM in
    // order to match the visual ordering.
    // But if an annotation is above an other one, then we must draw it
    // after the other one whatever the order is in the DOM, hence the
    // use of the z-index.
    style.zIndex = this.parent.zIndex;
    // Keep zIndex + 1 for stuff we want to add on top of this annotation.
    this.parent.zIndex += 2;

    if (data.alternativeText) {
      container.title = data.alternativeText;
    }

    if (data.noRotate) {
      container.classList.add("norotate");
    }

    if (!data.rect || this instanceof PopupAnnotationElement) {
      const { rotation } = data;
      if (!data.hasOwnCanvas && rotation !== 0) {
        this.setRotation(rotation, container);
      }
      return container;
    }
    let { width, height } = this;

    if (!ignoreBorder && data.borderStyle.width > 0) {
      style.borderWidth = `calc(${data.borderStyle.width}px * var(--total-scale-factor))`;

      const horizontalRadius = data.borderStyle.horizontalCornerRadius;
      const verticalRadius = data.borderStyle.verticalCornerRadius;
      if (horizontalRadius > 0 || verticalRadius > 0) {
        const radius = `calc(${horizontalRadius}px * var(--total-scale-factor)) / calc(${verticalRadius}px * var(--total-scale-factor))`;
        style.borderRadius = radius;
      }

      switch (data.borderStyle.style) {
        case AnnotationBorderStyleType.SOLID:
          style.borderStyle = "solid";
          break;

        case AnnotationBorderStyleType.DASHED:
          style.borderStyle = "dashed";
          break;

        case AnnotationBorderStyleType.BEVELED:
          warn("Unimplemented border style: beveled");
          break;

        case AnnotationBorderStyleType.INSET:
          warn("Unimplemented border style: inset");
          break;

        case AnnotationBorderStyleType.UNDERLINE:
          style.borderBottomStyle = "solid";
          break;

        default:
          break;
      }

      const borderColor = data.borderColor || null;
      if (borderColor) {
        this.#hasBorder = true;
        style.borderColor = Util.makeHexColor(...borderColor);
      } else {
        // Transparent (invisible) border, so do not draw it at all.
        style.borderWidth = 0;
      }
    }

    // Do *not* modify `data.rect`, since that will corrupt the annotation
    // position on subsequent calls to `_createContainer` (see issue 6804).
    const rect = Util.normalizeRect([
      data.rect[0],
      page.view[3] - data.rect[1] + page.view[1],
      data.rect[2],
      page.view[3] - data.rect[3] + page.view[1],
    ]);
    const { pageWidth, pageHeight, pageX, pageY } = viewport.rawDims;

    style.left = `${(100 * (rect[0] - pageX)) / pageWidth}%`;
    style.top = `${(100 * (rect[1] - pageY)) / pageHeight}%`;

    const { rotation } = data;
    if (data.hasOwnCanvas || rotation === 0) {
      if (
        !data.hasOwnCanvas &&
        !data.quadPoints &&
        !SHAPE_TYPES.has(data.annotationType) &&
        (width > pageWidth || height > pageHeight)
      ) {
        // Don't make the scroll area larger than the pages.
        width = MathClamp(pageX + pageWidth - rect[0], 0, width);
        height = MathClamp(pageY + pageHeight - rect[1], 0, height);
      }
      style.width = `${(100 * width) / pageWidth}%`;
      style.height = `${(100 * height) / pageHeight}%`;
    } else {
      this.setRotation(rotation, container);
    }

    return container;
  }

  setRotation(angle, container = this.container) {
    if (!this.data.rect) {
      return;
    }
    const { pageWidth, pageHeight } = this.parent.viewport.rawDims;
    let { width, height } = this;

    if (angle % 180 !== 0) {
      [width, height] = [height, width];
    }
    container.style.width = `${(100 * width) / pageWidth}%`;
    container.style.height = `${(100 * height) / pageHeight}%`;

    container.setAttribute("data-main-rotation", (360 - angle) % 360);
  }

  get _commonActions() {
    const setColor = (jsName, styleName, event) => {
      const color = event.detail[jsName];
      const colorType = color[0];
      const colorArray = color.slice(1);
      event.target.style[styleName] =
        ColorConverters[`${colorType}_HTML`](colorArray);
      this.annotationStorage.setScriptValue(this.data.id, { [jsName]: color });
    };

    return shadow(this, "_commonActions", {
      display: event => {
        const { display } = event.detail;
        // See scripting/constants.js for the values of `Display`.
        // 0 = visible, 1 = hidden, 2 = noPrint and 3 = noView.
        const hidden = display % 2 === 1;
        this.container.style.visibility = hidden ? "hidden" : "visible";
        this.annotationStorage.setScriptValue(this.data.id, { display });
      },
      print: event => {
        const { print } = event.detail;
        this.annotationStorage.setScriptValue(this.data.id, { print });
      },
      hidden: event => {
        const { hidden } = event.detail;
        this.container.style.visibility = hidden ? "hidden" : "visible";
        this.annotationStorage.setScriptValue(this.data.id, { hidden });
      },
      focus: event => {
        setTimeout(() => {
          const { target } = event;
          isScriptFocusing = true;
          try {
            target.focus({ preventScroll: false });
          } finally {
            isScriptFocusing = false;
          }
          // The focus, and any scrolling it causes, only happen now.
          this._notifyLayoutChange();
          if (
            target.ownerDocument.activeElement === target &&
            scriptFocusedElement !== target
          ) {
            scriptFocusedElement = target;
            target.addEventListener(
              "blur",
              () => {
                if (scriptFocusedElement === target) {
                  scriptFocusedElement = null;
                }
              },
              { once: true }
            );
          }
        }, 0);
      },
      userName: event => {
        // tooltip
        const { userName } = event.detail;
        event.target.title = userName;
        this.annotationStorage.setScriptValue(this.data.id, { userName });
      },
      readonly: event => {
        const { readonly } = event.detail;
        event.target.disabled = readonly;
        this.annotationStorage.setScriptValue(this.data.id, { readonly });
      },
      required: event => {
        const { required } = event.detail;
        this._setRequired(event.target, required);
        this.annotationStorage.setScriptValue(this.data.id, { required });
      },
      bgColor: event => {
        setColor("bgColor", "backgroundColor", event);
      },
      fillColor: event => {
        setColor("fillColor", "backgroundColor", event);
      },
      fgColor: event => {
        setColor("fgColor", "color", event);
      },
      textColor: event => {
        setColor("textColor", "color", event);
      },
      borderColor: event => {
        setColor("borderColor", "borderColor", event);
      },
      strokeColor: event => {
        setColor("strokeColor", "borderColor", event);
      },
      rotation: event => {
        const angle = event.detail.rotation;
        this.setRotation(angle);
        this.annotationStorage.setValue(this.data.id, {
          rotation: angle,
        });
      },
    });
  }

  // The scripts and the /Hide actions.
  get _actions() {
    return this.data._actions || this.data.actions;
  }

  /**
   * Dispatch in the sandbox an event triggered by a DOM event.
   * @param {object} detail
   * @param {Event} event
   */
  _dispatchDOMEventInSandbox(detail, event) {
    this.linkService.eventBus?.dispatch("dispatcheventinsandbox", {
      source: this,
      detail,
      ...getUserEventInfo(event),
    });
  }

  /**
   * Whether a DOM event can trigger an action with an effect outside of the
   * document: printing, saving, downloading or navigating.
   * @param {Event} event
   * @returns {boolean}
   */
  _isUserActivation(event) {
    const { eventBus } = this.linkService;
    if (!this.enableScripting || !eventBus) {
      // Without a scripting manager, which requires an event bus, no script can
      // have changed what the user interacts with.
      return true;
    }
    const request = {
      source: this,
      ...getUserEventInfo(event),
      allowed: false,
    };
    eventBus.dispatch("useractivationrequest", request);
    return request.allowed;
  }

  /**
   * Notify the viewer of a possible layout change from a sandbox update.
   */
  _notifyLayoutChange() {
    this.linkService.eventBus?.dispatch("sandboxlayoutchange", {
      source: this,
    });
  }

  /**
   * Apply the properties set by a script, reporting a possible layout change
   * for the ones not in STATIC_SANDBOX_PROPERTIES.
   * @param {object} actions - The actions specific to the element.
   * @param {object} jsEvent - The event, with the properties in its detail.
   */
  _dispatchEventFromSandbox(actions, jsEvent) {
    const commonActions = this._commonActions;
    for (const name of Object.keys(jsEvent.detail)) {
      const action = actions[name] || commonActions[name];
      if (action) {
        action(jsEvent);
        if (!STATIC_SANDBOX_PROPERTIES.has(name)) {
          this._notifyLayoutChange();
        }
      }
    }
  }

  _setDefaultPropertiesFromJS(element) {
    if (!this.enableScripting) {
      return;
    }

    // Some properties may have been updated thanks to JS.
    const storedData = this.annotationStorage.getRawValue(this.data.id);
    if (!storedData) {
      return;
    }

    for (const name of ["backgroundColor", "borderColor", "color"]) {
      const color = storedData[name];
      if (color) {
        element.style[name] =
          color[0] === null ? "transparent" : `rgb(${color.join(" ")})`;
      }
    }
    const { noView, rotation } = storedData;
    if (rotation !== undefined) {
      this.setRotation(rotation);
    }
    if (rotation !== undefined || noView !== undefined) {
      this._notifyLayoutChange();
    }

    for (const name of ["focus", "readonly", "required", "userName"]) {
      if (name in storedData) {
        this._dispatchEventFromSandbox(this._commonActions, {
          detail: { [name]: storedData[name] },
          target: element,
        });
      }
    }
    // The focus must only be set once.
    delete storedData.focus;
  }

  /**
   * Create quadrilaterals from the annotation's quadpoints.
   * @private
   * @memberof AnnotationElement
   */
  _createQuadrilaterals() {
    if (!this.container) {
      return;
    }
    const { quadPoints } = this.data;
    if (!quadPoints) {
      return;
    }

    const [rectBlX, rectBlY, rectTrX, rectTrY] = this.data.rect.map(
      Math.fround
    );

    if (quadPoints.length === 8) {
      const [trX, trY, blX, blY] = quadPoints.subarray(2, 6);
      if (
        rectTrX === trX &&
        rectTrY === trY &&
        rectBlX === blX &&
        rectBlY === blY
      ) {
        // The quadpoints cover the whole annotation rectangle, so no need to
        // create a quadrilateral.
        return;
      }
    }

    const { style } = this.container;
    let svgBuffer;
    if (this.#hasBorder) {
      const { borderColor } = style;
      style.borderWidth = 0;
      svgBuffer = [
        "url('data:image/svg+xml;utf8,",
        `<svg xmlns="${SVG_NS}" preserveAspectRatio="none" viewBox="0 0 1 1">`,
        `<g fill="transparent" stroke="${borderColor}" stroke-width="${this.data.borderStyle.width}px">`,
      ];
      this.container.classList.add("hasBorder");
    }

    if (typeof PDFJSDev !== "undefined" && PDFJSDev.test("TESTING")) {
      this.container.classList.add("hasClipPath");
    }

    const width = rectTrX - rectBlX;
    const height = rectTrY - rectBlY;

    const svgFactory = AnnotationElement._svgFactory;
    const svg = svgFactory.createElement("svg");
    svg.classList.add("quadrilateralsContainer");
    svg.setAttribute("width", 0);
    svg.setAttribute("height", 0);
    svg.role = "none";
    const defs = svgFactory.createElement("defs");
    svg.append(defs);
    const clipPath = svgFactory.createElement("clipPath");
    const id = `clippath_${this.data.id}`;
    clipPath.setAttribute("id", id);
    clipPath.setAttribute("clipPathUnits", "objectBoundingBox");
    defs.append(clipPath);

    for (let i = 2, ii = quadPoints.length; i < ii; i += 8) {
      const trX = quadPoints[i];
      const trY = quadPoints[i + 1];
      const blX = quadPoints[i + 2];
      const blY = quadPoints[i + 3];
      const rect = svgFactory.createElement("rect");
      const x = (blX - rectBlX) / width;
      const y = (rectTrY - trY) / height;
      const rectWidth = (trX - blX) / width;
      const rectHeight = (trY - blY) / height;
      rect.setAttribute("x", x);
      rect.setAttribute("y", y);
      rect.setAttribute("width", rectWidth);
      rect.setAttribute("height", rectHeight);
      clipPath.append(rect);
      svgBuffer?.push(
        `<rect vector-effect="non-scaling-stroke" x="${x}" y="${y}" width="${rectWidth}" height="${rectHeight}"/>`
      );
    }

    if (this.#hasBorder) {
      svgBuffer.push(`</g></svg>')`);
      style.backgroundImage = svgBuffer.join("");
    }

    this.container.append(svg);
    this.container.style.clipPath = `url(#${id})`;
  }

  /**
   * Create a popup for the annotation's HTML element. This is used for
   * annotations that do not have a Popup entry in the dictionary, but
   * are of a type that works with popups (such as Highlight annotations).
   * @param {object} [popupData] - The data for the popup, if any.
   * @private
   * @memberof AnnotationElement
   */
  _createPopup(popupData = null) {
    const { data } = this;

    let contentsObj, modificationDate;
    if (popupData) {
      contentsObj = {
        str: popupData.text,
      };
      modificationDate = popupData.date;
    } else {
      contentsObj = data.contentsObj;
      modificationDate = data.modificationDate;
    }
    this.#popupElement = new PopupAnnotationElement({
      data: {
        color: data.color,
        titleObj: data.titleObj,
        modificationDate,
        contentsObj,
        richText: data.richText,
        parentRect: data.rect,
        borderStyle: 0,
        id: `popup_${data.id}`,
        rotation: data.rotation,
        noRotate: true,
      },
      linkService: this.linkService,
      parent: this.parent,
      elements: [this],
    });
  }

  get hasPopupElement() {
    return !!(this.#popupElement || this.popup || this.data.popupRef);
  }

  get extraPopupElement() {
    return this.#popupElement;
  }

  /**
   * Render the annotation's HTML element(s).
   * @public
   * @memberof AnnotationElement
   */
  render() {
    unreachable("Abstract method `AnnotationElement.render` called");
  }

  /**
   * @private
   * @returns {Array}
   */
  _getElementsByName(name, skipId = null) {
    const fields = [];

    if (this._fieldObjects) {
      const fieldObj = this._fieldObjects.get(name) || [];

      for (const { page, id, exportValues } of fieldObj) {
        if (page === -1 || id === skipId) {
          continue;
        }
        const exportValue =
          typeof exportValues === "string" ? exportValues : null;

        const domElement = document.querySelector(`[data-element-id="${id}"]`);
        if (domElement && !GetElementsByNameSet.has(domElement)) {
          warn(`_getElementsByName - element not allowed: ${id}`);
          continue;
        }
        fields.push({ id, exportValue, domElement });
      }
      return fields;
    }
    // Fallback to a regular DOM lookup, to ensure that the standalone
    // viewer components won't break.
    for (const domElement of document.getElementsByName(name)) {
      const exportValue = domElement.getAttribute("exportValue");
      const id = domElement.getAttribute("data-element-id");
      if (id === skipId || !GetElementsByNameSet.has(domElement)) {
        continue;
      }
      fields.push({ id, exportValue, domElement });
    }
    return fields;
  }

  show() {
    if (this.container) {
      this.container.hidden = false;
    }
    this.popup?.maybeShow();
  }

  hide() {
    if (this.container) {
      this.container.hidden = true;
    }
    this.popup?.forceHide();
  }

  /**
   * Get the HTML element(s) which can trigger a popup when clicked or hovered.
   * @public
   * @memberof AnnotationElement
   * @returns {Array<HTMLElement>|HTMLElement} An array of elements or an
   *          element.
   */
  getElementsToTriggerPopup() {
    return this.container;
  }

  addHighlightArea() {
    const triggers = this.getElementsToTriggerPopup();
    if (Array.isArray(triggers)) {
      for (const element of triggers) {
        element.classList.add("highlightArea");
      }
    } else {
      triggers.classList.add("highlightArea");
    }
  }

  _editOnDoubleClick() {
    if (!this._isEditable) {
      return;
    }
    const {
      annotationEditorType: mode,
      data: { id: editId },
    } = this;
    this.container.addEventListener("dblclick", () => {
      this.linkService.eventBus?.dispatch("switchannotationeditormode", {
        source: this,
        mode,
        editId,
        mustEnterInEditMode: true,
      });
    });
  }

  updateOC(optionalContentConfig) {
    if (!this.data.oc || !optionalContentConfig) {
      return;
    }
    const isVisible = optionalContentConfig.isVisible(this.data.oc);
    if (isVisible) {
      this.show();
    } else {
      this.hide();
    }
  }

  get width() {
    return this.data.rect[2] - this.data.rect[0];
  }

  get height() {
    return this.data.rect[3] - this.data.rect[1];
  }

  _setBackgroundColor(element) {
    const color = this.data.backgroundColor || null;
    element.style.backgroundColor =
      color === null ? "transparent" : Util.makeHexColor(...color);
  }
}

class EditorAnnotationElement extends AnnotationElement {
  constructor(parameters) {
    super(parameters, { isRenderable: true, ignoreBorder: true });
    this.editor = parameters.editor;
  }

  render() {
    this.container.className = "editorAnnotation";
    return this.container;
  }

  createOrUpdatePopup() {
    const { editor } = this;
    if (!editor.hasComment) {
      return;
    }
    this._createPopup(editor.comment);
  }

  get hasCommentButton() {
    return this.enableComment && this.editor.hasComment;
  }

  get commentButtonPosition() {
    return this.editor.commentButtonPositionInPage;
  }

  get commentText() {
    return this.editor.comment.text;
  }

  set commentText(text) {
    this.editor.comment = text;
    if (!text) {
      this.removePopup();
    }
  }

  get commentData() {
    return this.editor.getData();
  }

  remove() {
    this.parent.removeAnnotation(this.data.id);
    this.container.remove();
    this.container = null;
    this.removePopup();
  }
}

// The events which can trigger the scripts of a link or of a push button.
const JS_EVENTS = new Map([
  ["Action", "onclick"],
  ["Mouse Enter", "onmouseenter"],
  ["Mouse Exit", "onmouseleave"],
  ["Mouse Up", "onmouseup"],
  ["Mouse Down", "onmousedown"],
  ["Focus", "onfocus"],
  ["Blur", "onblur"],
]);

class LinkAnnotationElement extends AnnotationElement {
  constructor(parameters, options = null) {
    super(parameters, {
      isRenderable: true,
      ignoreBorder: !!options?.ignoreBorder,
      createQuadrilaterals: true,
    });
    this.isTooltipOnly = parameters.data.isTooltipOnly;
  }

  get #isLink() {
    return this.data.annotationType === AnnotationType.LINK;
  }

  render() {
    const { data, linkService } = this;
    const link = document.createElement("a");
    link.setAttribute("data-element-id", data.id);
    let isBound = false;

    if (data.url) {
      linkService.addLinkAttributes(link, data.url, data.newWindow);
      // Guard both primary and auxiliary clicks (e.g. middle-clicking a link).
      for (const type of ["click", "auxclick"]) {
        link.addEventListener(type, event => {
          if (!this._isUserActivation(event)) {
            event.preventDefault();
          }
        });
      }
      isBound = true;
    } else if (data.action) {
      this._bindNamedAction(link, data.action, data.overlaidText);
      isBound = true;
    } else if (data.attachment) {
      this.#bindAttachment(
        link,
        data.attachmentIds,
        data.attachment,
        data.overlaidText,
        data.attachmentDest
      );
      isBound = true;
    } else if (data.parentDest !== undefined) {
      this.#bindParent(link, data.parentDest, data.overlaidText);
      isBound = true;
    } else if (data.setOCGState) {
      this.#bindSetOCGState(link, data.setOCGState, data.overlaidText);
      isBound = true;
    } else if (data.dest) {
      this._bindLink(link, data.dest, data.overlaidText);
      isBound = true;
    }

    const hasJSAction =
      this.enableScripting &&
      (this.hasJSActions || this.#isLink) &&
      JS_EVENTS.keys().some(name => this._actions?.has(name));
    if (isBound) {
      if (hasJSAction) {
        this.#bindJSEvents(link, data, /* skipClick = */ true);
      }
    } else {
      if (hasJSAction) {
        this._bindJSAction(link, data);
        isBound = true;
      }

      if (data.resetForm) {
        this._bindResetFormAction(link, data.resetForm);
        isBound = true;
      } else if (this.isTooltipOnly && !isBound) {
        this._bindLink(link, "");
        isBound = true;
      }
    }

    this.container.classList.add("linkAnnotation");
    if (isBound) {
      this.contentElement = link;
      this.container.append(link);
    }

    return this.container;
  }

  #setInternalLink() {
    this.container.setAttribute("data-internal-link", "");
  }

  /**
   * Bind internal links to the link element.
   * @private
   * @param {object} link
   * @param {object} destination
   * @param {string} [overlaidText]
   * @memberof LinkAnnotationElement
   */
  _bindLink(link, destination, overlaidText = "") {
    link.href = this.linkService.getDestinationHash(destination);
    link.onclick = () => {
      if (destination) {
        this.linkService.goToDestination(destination);
      }
      return false;
    };
    if (destination || destination === /* isTooltipOnly = */ "") {
      this.#setInternalLink();
    }
    if (overlaidText) {
      link.title = overlaidText;
    }
  }

  /**
   * Bind named actions to the link element.
   * @private
   * @param {object} link
   * @param {object} action
   * @param {string} [overlaidText]
   * @memberof LinkAnnotationElement
   */
  _bindNamedAction(link, action, overlaidText = "") {
    link.href = this.linkService.getAnchorUrl("");
    link.onclick = event => {
      if (SAFE_NAMED_ACTIONS.has(action) || this._isUserActivation(event)) {
        this.linkService.executeNamedAction(action);
      }
      return false;
    };
    if (overlaidText) {
      link.title = overlaidText;
    }
    this.#setInternalLink();
  }

  /**
   * Bind attachments to the link element.
   * @param {object} link
   * @param {Array<string>} attachmentIds
   * @param {CatalogAttachment} attachment
   * @param {string} [overlaidText]
   * @param {string} [dest]
   */
  #bindAttachment(
    link,
    attachmentIds,
    attachment,
    overlaidText = "",
    dest = null
  ) {
    link.href = this.linkService.getAnchorUrl("");
    if (attachment.description) {
      link.title = attachment.description;
    } else if (overlaidText) {
      link.title = overlaidText;
    }

    const openAttachment = async () => {
      /** @type {CatalogAttachmentContent} */
      const content =
        await this.linkService.getAttachmentContent(attachmentIds);

      if (content) {
        this.downloadManager?.openOrDownloadData(
          content,
          attachment.filename,
          dest
        );
      }
    };

    link.onclick = event => {
      if (this._isUserActivation(event)) {
        openAttachment();
      }
      return false;
    };
    this.#setInternalLink();
  }

  /**
   * Bind links to the document that this one is attached to.
   */
  #bindParent(link, dest, overlaidText = "") {
    link.href = this.linkService.getAnchorUrl("");
    if (overlaidText) {
      link.title = overlaidText;
    }
    link.onclick = event => {
      if (this._isUserActivation(event)) {
        this.linkService._goToParentDocument?.(dest);
      }
      return false;
    };
    this.#setInternalLink();
  }

  /**
   * Bind SetOCGState actions to the link element.
   * @param {object} link
   * @param {object} action
   * @param {string} [overlaidText]
   */
  #bindSetOCGState(link, action, overlaidText = "") {
    link.href = this.linkService.getAnchorUrl("");
    link.onclick = () => {
      this.linkService.executeSetOCGState(action);
      return false;
    };
    if (overlaidText) {
      link.title = overlaidText;
    }
    this.#setInternalLink();
  }

  #bindJSEvents(link, { id }, skipClick = false) {
    const actions = this._actions;
    for (const name of actions.keys()) {
      const jsName = JS_EVENTS.get(name);
      if (!jsName || (skipClick && name === "Action")) {
        continue;
      }
      // The sandbox only knows the fields, hence a link sends its scripts.
      const detail = this.#isLink
        ? { id: "link", name, actions: actions.get(name) }
        : { id, name };
      link[jsName] = event => {
        this._dispatchDOMEventInSandbox(detail, event);
        return false;
      };
    }
  }

  /**
   * Bind JS actions to the link element.
   * @private
   * @param {object} link
   * @param {object} data
   * @param {string} data.id
   * @param {string} [data.overlaidText]
   * @memberof LinkAnnotationElement
   */
  _bindJSAction(link, { id, overlaidText }) {
    link.href = this.linkService.getAnchorUrl("");
    this.#bindJSEvents(link, { id });
    if (overlaidText) {
      link.title = overlaidText;
    }
    link.onclick ||= () => false;

    this.#setInternalLink();
  }

  _bindResetFormAction(link, resetForm) {
    const otherClickAction = link.onclick;
    if (!otherClickAction) {
      link.href = this.linkService.getAnchorUrl("");
    }
    this.#setInternalLink();

    if (!this._fieldObjects) {
      warn(
        `_bindResetFormAction - "resetForm" action not supported, ` +
          "ensure that the `fieldObjects` parameter is provided."
      );
      if (!otherClickAction) {
        link.onclick = () => false;
      }
      return;
    }

    link.onclick = event => {
      otherClickAction?.(event);

      const {
        fields: resetFormFields,
        refs: resetFormRefs,
        include,
      } = resetForm;

      const allFields = [];
      if (resetFormFields.length !== 0 || resetFormRefs.length !== 0) {
        const fieldIds = new Set(resetFormRefs);
        for (const fieldName of resetFormFields) {
          const fields = this._fieldObjects.get(fieldName) || [];
          for (const { id } of fields) {
            fieldIds.add(id);
          }
        }
        // A non-terminal field stands for all its descendants, hence add
        // the kids (the Set iterator also visits the newly added ids).
        const kidIdsById = new Map();
        for (const fields of this._fieldObjects.values()) {
          for (const { id, kidIds } of fields) {
            if (kidIds) {
              kidIdsById.set(id, kidIds);
            }
          }
        }
        for (const id of fieldIds) {
          for (const kidId of kidIdsById.get(id) || []) {
            fieldIds.add(kidId);
          }
        }
        for (const fields of this._fieldObjects.values()) {
          for (const field of fields) {
            if (fieldIds.has(field.id) === include) {
              allFields.push(field);
            }
          }
        }
      } else {
        for (const fields of this._fieldObjects.values()) {
          allFields.push(...fields);
        }
      }

      const storage = this.annotationStorage;
      const allIds = [];
      for (const field of allFields) {
        const { id } = field;
        allIds.push(id);
        switch (field.type) {
          case "text": {
            const value = field.defaultValue || "";
            // Clear formatting when resetting the value.
            storage.setValue(id, { value, formattedValue: null });
            break;
          }
          case "checkbox":
          case "radiobutton": {
            const value = field.defaultValue === field.exportValues;
            storage.setValue(id, { value });
            break;
          }
          case "combobox":
          case "listbox": {
            const value = field.defaultValue || "";
            // Drop the indices to select the first options matching the value.
            storage.setValue(id, {
              value,
              indices: undefined,
              formattedValue: null,
            });
            break;
          }
          default:
            continue;
        }

        const domElement = document.querySelector(`[data-element-id="${id}"]`);
        if (!domElement) {
          continue;
        } else if (!GetElementsByNameSet.has(domElement)) {
          warn(`_bindResetFormAction - element not allowed: ${id}`);
          continue;
        }
        domElement.dispatchEvent(new Event("resetform"));
      }

      if (this.enableScripting) {
        // Update the values in the sandbox.
        this.linkService.eventBus?.dispatch("dispatcheventinsandbox", {
          source: this,
          detail: {
            id: "app",
            ids: allIds,
            name: "ResetForm",
          },
        });
      }

      return false;
    };
  }
}

class TextAnnotationElement extends AnnotationElement {
  constructor(parameters) {
    super(parameters, { isRenderable: true });
  }

  render() {
    this.container.classList.add("textAnnotation");

    const image = document.createElement("img");
    image.src =
      this.imageResourcesPath +
      "annotation-" +
      this.data.name.toLowerCase() +
      ".svg";
    // There are only images for some of the names.
    image.addEventListener(
      "error",
      () => {
        image.src = `${this.imageResourcesPath}annotation-note.svg`;
      },
      { once: true }
    );
    image.setAttribute("data-l10n-id", "pdfjs-text-annotation-type");
    image.setAttribute(
      "data-l10n-args",
      JSON.stringify({ type: this.data.name })
    );
    const { color } = this.data;
    if (color) {
      // The icons are yellow, black and white: only replace the yellow.
      const matrix = Array.from(color, c => `${c / 255} 0 ${1 - c / 255} 0 0`);
      image.style.filter = `url("data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="${SVG_NS}"><filter id="f" color-interpolation-filters="sRGB"><feColorMatrix values="${matrix.join(" ")} 0 0 0 1 0"/></filter></svg>`
      )}#f")`;
    }

    if (!this.data.popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    }

    this.container.append(image);
    return this.container;
  }
}

class WidgetAnnotationElement extends AnnotationElement {
  render() {
    // Show only the container for unsupported field types.
    return this.container;
  }

  _getKeyModifier(event) {
    return FeatureTest.platform.isMac ? event.metaKey : event.ctrlKey;
  }

  _setEventListener(element, elementData, baseName, eventName, valueGetter) {
    if (baseName.includes("mouse")) {
      // Mouse events
      element.addEventListener(baseName, event => {
        this._dispatchDOMEventInSandbox(
          {
            id: this.data.id,
            name: eventName,
            value: valueGetter(event),
            shift: event.shiftKey,
            modifier: this._getKeyModifier(event),
          },
          event
        );
      });
    } else {
      // Non-mouse events
      element.addEventListener(baseName, event => {
        if (baseName === "blur") {
          if (!elementData.focused || !event.relatedTarget) {
            return;
          }
          elementData.focused = false;
        } else if (baseName === "focus") {
          if (elementData.focused) {
            return;
          }
          elementData.focused = true;
        }

        if (!valueGetter) {
          return;
        }

        this._dispatchDOMEventInSandbox(
          {
            id: this.data.id,
            name: eventName,
            value: valueGetter(event),
          },
          event
        );
      });
    }
  }

  _setEventListeners(element, elementData, names, getter) {
    const actions = this._actions;

    for (const [baseName, eventName] of names) {
      if (eventName === "Action" || actions?.has(eventName)) {
        if (eventName === "Focus" || eventName === "Blur") {
          elementData ||= { focused: false };
        }
        this._setEventListener(
          element,
          elementData,
          baseName,
          eventName,
          getter
        );
        if (eventName === "Focus" && !actions?.has("Blur")) {
          // Ensure that elementData will have the correct value.
          this._setEventListener(element, elementData, "blur", "Blur", null);
        } else if (eventName === "Blur" && !actions?.has("Focus")) {
          this._setEventListener(element, elementData, "focus", "Focus", null);
        }
      }
    }
  }

  /**
   * Apply text styles to the text in the element.
   * @private
   * @param {HTMLDivElement} element
   * @memberof TextWidgetAnnotationElement
   */
  _setTextStyle(element) {
    const TEXT_ALIGNMENT = ["left", "center", "right"];
    const { fontColor } = this.data.defaultAppearanceData;
    const fontSize =
      this.data.defaultAppearanceData.fontSize || DEFAULT_FONT_SIZE;

    const style = element.style;

    // TODO: If the font-size is zero, calculate it based on the height and
    //       width of the element.
    // Not setting `style.fontSize` will use the default font-size for now.

    // We don't use the font, as specified in the PDF document, for the <input>
    // element. Hence using the original `fontSize` could look bad, which is why
    // it's instead based on the field height.
    // If the height is "big" then it could lead to a too big font size
    // so in this case use the one we've in the pdf (hence the min).
    let computedFontSize;
    const BORDER_SIZE = 2;
    const roundToOneDecimal = x => Math.round(10 * x) / 10;
    if (this.data.multiLine) {
      const height = Math.abs(
        this.data.rect[3] - this.data.rect[1] - BORDER_SIZE
      );
      const numberOfLines = Math.round(height / (LINE_FACTOR * fontSize)) || 1;
      const lineHeight = height / numberOfLines;
      computedFontSize = Math.min(
        fontSize,
        roundToOneDecimal(lineHeight / LINE_FACTOR)
      );
    } else {
      const height = Math.abs(
        this.data.rect[3] - this.data.rect[1] - BORDER_SIZE
      );
      computedFontSize = Math.min(
        fontSize,
        roundToOneDecimal(height / LINE_FACTOR)
      );
    }
    this._fontSize = computedFontSize;
    style.fontSize = `calc(${computedFontSize}px * var(--total-scale-factor))`;

    style.color = Util.makeHexColor(...fontColor);
    if (this.data.fontFamily) {
      style.fontFamily = `${this.data.fontFamily}, sans-serif`;
    }

    if (!this.data.comb) {
      style.textAlign = TEXT_ALIGNMENT[this.data.textAlignment ?? 0];
    }
  }

  _setRequired(element, isRequired) {
    if (isRequired) {
      element.setAttribute("required", true);
    } else {
      element.removeAttribute("required");
    }
    element.setAttribute("aria-required", isRequired);
  }
}

class TextWidgetAnnotationElement extends WidgetAnnotationElement {
  constructor(parameters) {
    const isRenderable =
      parameters.renderForms ||
      parameters.data.hasOwnCanvas ||
      (!parameters.data.hasAppearance && !!parameters.data.fieldValue);
    super(parameters, { isRenderable });
  }

  _toDisplayValue(value) {
    return value ?? "";
  }

  _toStorageValue(value) {
    return value;
  }

  _getSandboxActions(actions) {
    return actions;
  }

  get #fieldWidth() {
    return this.data.rotation % 180 === 0 ? this.width : this.height;
  }

  /**
   * Shrink an auto-sized text to the width of the field.
   */
  #fitText(element) {
    const MIN_FONT_SIZE = 4;
    const PADDING = 6;
    const fontSize = Math.max(
      MIN_FONT_SIZE,
      (this.#fieldWidth - PADDING) /
        getTextWidth(element.value, element.style.fontFamily || "sans-serif")
    );
    element.style.fontSize = `calc(${Math.min(fontSize, this._fontSize)}px * var(--total-scale-factor))`;
  }

  /**
   * Whether typed text would run out of a field which isn't scrollable.
   * The width is the one in print, hence it's measured with a similar font.
   */
  #isOverflowing({ value, selectionStart, selectionEnd }, change) {
    const { defaultAppearanceData, doNotScroll, multiLine, comb, password } =
      this.data;
    const { fontName, fontSize } = defaultAppearanceData;
    if (!change || !doNotScroll || !fontSize || multiLine || comb || password) {
      return false;
    }
    const font = MEASURED_FONTS.get(fontName.slice(0, 2));
    if (!font) {
      return false;
    }
    const text =
      value.slice(0, selectionStart) + change + value.slice(selectionEnd);
    const width = getTextWidth(text, font);
    return (
      width * fontSize > this.#fieldWidth && width > getTextWidth(value, font)
    );
  }

  render() {
    const storage = this.annotationStorage;
    const id = this.data.id;

    this.container.classList.add("textWidgetAnnotation");

    let element = null;
    if (this.renderForms) {
      // NOTE: We cannot set the values using `element.value` below, since it
      //       prevents the AnnotationLayer rasterizer in `test/driver.js`
      //       from parsing the elements correctly for the reference tests.
      const storedData = storage.getValue(id, {
        value: this.data.fieldValue,
      });
      let textContent = this._toDisplayValue(storedData.value);
      const maxLen = storage.getValue(id, {
        charLimit: this.data.maxLen,
      }).charLimit;
      if (maxLen && textContent.length > maxLen) {
        textContent = textContent.slice(0, maxLen);
      }

      // The text of the appearance is outdated once there is a stored value.
      let fieldFormattedValues =
        storedData.formattedValue ||
        (storage.getRawValue(id)?.value === undefined &&
          this.data.textContent?.join("\n")) ||
        null;
      if (fieldFormattedValues && this.data.comb) {
        fieldFormattedValues = fieldFormattedValues.replaceAll(/\s+/g, "");
      }

      const { datetimeFormat, datetimeType, timeStep } = this.data;
      const hasDateOrTime = !!datetimeType && this.enableScripting;
      const { _dateText, _timestamp } = storedData;

      const elementData = {
        // The timestamp of a date, or the text when it isn't known.
        userValue:
          hasDateOrTime && _dateText && _dateText === storedData.value
            ? _timestamp
            : textContent,
        formattedValue: fieldFormattedValues,
        lastCommittedValue: null,
        commitKey: 1,
        focused: false,
      };

      if (this.data.multiLine) {
        element = document.createElement("textarea");
        element.textContent = fieldFormattedValues ?? textContent;
        if (this.data.doNotScroll) {
          element.style.overflowY = "hidden";
        }
      } else {
        element = document.createElement("input");
        element.type = this.data.password ? "password" : "text";
        element.setAttribute("value", fieldFormattedValues ?? textContent);
        if (this.data.doNotScroll) {
          element.style.overflowX = "hidden";
        }
      }
      if (this.data.hasOwnCanvas) {
        // The rendered appearance (a canvas) is shown instead of this element.
        this.container.classList.add("hasOwnCanvas");
        if (storage.has(id)) {
          // Once the field is modified, the `sandboxModified` class hides the
          // (now outdated) canvas and shows this element instead.
          // The field can already have been modified.
          this.container.classList.add("sandboxModified");
        }
      }
      GetElementsByNameSet.add(element);
      this.contentElement = element;
      element.setAttribute("data-element-id", id);

      // The direction of the text comes from its first letter.
      element.dir = "auto";
      element.disabled = this.data.readOnly;
      element.name = this.data.fieldName;
      element.tabIndex = 0;
      if (datetimeFormat) {
        element.title = datetimeFormat;
      }

      this._setRequired(element, this.data.required);

      if (maxLen) {
        element.maxLength = maxLen;
      }

      element.addEventListener("input", event => {
        const displayValue = event.target.value;
        const value = this._toStorageValue(displayValue);
        storage.setValue(id, { value });
        this.container.classList.add("sandboxModified");
        for (const sibling of this._getElementsByName(element.name, id)) {
          if (sibling.domElement) {
            sibling.domElement.value = displayValue;
            sibling.domElement.dispatchEvent(new Event("updatefromsibling"));
          }
          storage.setValue(sibling.id, { value });
        }
        elementData.formattedValue = null;
      });

      element.addEventListener("updatefromsibling", () => {
        this.container.classList.add("sandboxModified");
        elementData.formattedValue = null;
      });

      element.addEventListener("beforeinput", event => {
        if (this.#isOverflowing(element, event.data)) {
          event.preventDefault();
        }
      });

      element.addEventListener("resetform", event => {
        const defaultValue = this._toDisplayValue(this.data.defaultFieldValue);
        this.container.classList.add("sandboxModified");
        element.value = elementData.userValue = defaultValue;
        elementData.formattedValue = null;
      });

      let blurListener = event => {
        const { formattedValue } = elementData;
        if (formattedValue !== null && formattedValue !== undefined) {
          event.target.value = formattedValue;
        }
        // Reset the cursor position to the start of the field (issue 12359).
        event.target.scrollLeft = 0;
      };

      if (this.enableScripting && this.hasJSActions) {
        element.addEventListener("focus", event => {
          if (elementData.focused) {
            return;
          }
          const { target } = event;
          // A text which isn't known as a date is edited as it is.
          const isDateOrTime =
            hasDateOrTime &&
            (!elementData.userValue ||
              typeof elementData.userValue === "number");
          if (isDateOrTime) {
            target.type = datetimeType;
            if (timeStep) {
              target.step = timeStep;
            }
          }

          if (elementData.userValue) {
            const value = elementData.userValue;
            if (isDateOrTime) {
              const date = new Date(value);
              if (datetimeType === "time") {
                const parts = [
                  date.getHours(),
                  date.getMinutes(),
                  date.getSeconds(),
                ];
                target.value = parts
                  .map(v => v.toString().padStart(2, "0"))
                  .join(":");
              } else {
                const offset = date.getTimezoneOffset() * 60 * 1000;
                target.value = new Date(value - offset)
                  .toISOString()
                  .split(datetimeType === "date" ? "T" : ".", 1)[0];
              }
            } else {
              target.value = value;
            }
          }
          // Equal labels can have different export values.
          elementData.lastCommittedValue = this._toStorageValue(target.value);
          elementData.commitKey = 1;
          if (!this._actions?.has("Focus")) {
            elementData.focused = true;
          }
        });

        const sandboxActions = this._getSandboxActions({
          value: event => {
            const { detail } = event;
            const value = detail.value ?? "";
            // Keep typed labels unchanged so selRange offsets stay valid.
            const isTyped = !!detail.selRange;
            elementData.userValue = isTyped
              ? value
              : this._toDisplayValue(value);
            // Preserve formatting for edit replies and explicit format updates.
            const isFormatOutdated =
              !isTyped && !detail.selection && !("formattedValue" in detail);
            if (isFormatOutdated) {
              elementData.formattedValue = null;
            }
            const { _dateText: dateText } = detail;
            if (hasDateOrTime && dateText) {
              storage.setValue(id, {
                value: dateText,
                _dateText: dateText,
                _timestamp: value,
              });
            } else if (!hasDateOrTime) {
              const storedValue = isTyped ? this._toStorageValue(value) : value;
              const data = {
                value: storedValue.toString(),
              };
              if (isFormatOutdated) {
                data.formattedValue = null;
              }
              storage.setValue(id, data);
            }
            event.target.value = dateText || elementData.userValue;
          },
          formattedValue(event) {
            const { formattedValue } = event.detail;
            elementData.formattedValue = formattedValue;
            if (
              formattedValue !== null &&
              formattedValue !== undefined &&
              event.target !== document.activeElement
            ) {
              event.target.value = formattedValue;
            }
            const data = {
              formattedValue,
            };
            if (hasDateOrTime) {
              // Date/time fields store formatted text for Keystroke actions.
              data.value = formattedValue;
              if (typeof elementData.userValue === "number") {
                data._dateText = formattedValue;
              }
            }
            storage.setValue(id, data);
          },
          selRange(event) {
            event.target.setSelectionRange(...event.detail.selRange);
          },
          charLimit: event => {
            const { charLimit } = event.detail;
            const { target } = event;
            if (charLimit === 0) {
              target.removeAttribute("maxLength");
              return;
            }

            target.setAttribute("maxLength", charLimit);
            let value = elementData.userValue;
            if (!value || value.length <= charLimit) {
              return;
            }
            value = value.slice(0, charLimit);
            target.value = elementData.userValue = value;
            storage.setValue(id, { value });

            this.linkService.eventBus?.dispatch("dispatcheventinsandbox", {
              source: this,
              detail: {
                id,
                name: "Keystroke",
                value,
                willCommit: true,
                commitKey: 1,
                selStart: target.selectionStart,
                selEnd: target.selectionEnd,
              },
            });
          },
        });
        element.addEventListener("updatefromsandbox", jsEvent => {
          this.container.classList.add("sandboxModified");
          this._dispatchEventFromSandbox(sandboxActions, jsEvent);
        });

        // Even if the field hasn't any actions
        // leaving it can still trigger some actions with Calculate
        element.addEventListener("keydown", event => {
          elementData.commitKey = 1;
          // If the key is one of Escape, Enter then the data are committed.
          // If we've a Tab then data will be committed on blur.
          let commitKey = -1;
          if (event.key === "Escape") {
            commitKey = 0;
          } else if (event.key === "Enter" && !this.data.multiLine) {
            // When we've a multiline field, "Enter" key is a key as the other
            // hence we don't commit the data (Acrobat behaves the same way)
            // (see issue #15627).
            commitKey = 2;
          } else if (event.key === "Tab") {
            elementData.commitKey = 3;
          }
          if (commitKey === -1) {
            return;
          }
          const { value } = event.target;
          const committedValue = this._toStorageValue(value);
          if (elementData.lastCommittedValue === committedValue) {
            return;
          }
          elementData.lastCommittedValue = committedValue;
          // Save the entered value
          elementData.userValue = value;
          this._dispatchDOMEventInSandbox(
            {
              id,
              name: "Keystroke",
              value: committedValue,
              willCommit: true,
              commitKey,
              selStart: event.target.selectionStart,
              selEnd: event.target.selectionEnd,
            },
            event
          );
        });
        const _blurListener = blurListener;
        blurListener = null;
        element.addEventListener("blur", event => {
          if (!elementData.focused || !event.relatedTarget) {
            return;
          }
          if (!this._actions?.has("Blur")) {
            elementData.focused = false;
          }
          const { target } = event;
          let { value } = target;
          if (hasDateOrTime && target.type !== "text") {
            if (value && datetimeType === "time") {
              const parts = value.split(":").map(v => parseInt(v, 10));
              value = new Date(
                2000,
                0,
                1,
                parts[0],
                parts[1],
                parts[2] || 0
              ).valueOf();
              target.step = "";
            } else {
              // Unfortunately, when the date is "2025-09-23", the parser
              // converts it to UTC time which may lead to the date being off by
              // one day depending on the timezone. To workaround this, we
              // append "T00:00" to the date so that it's parsed as local
              // time (bug 1989874).
              if (!value.includes("T")) {
                value = `${value}T00:00`;
              }
              value = new Date(value).valueOf();
            }
            target.type = "text";
          }
          elementData.userValue = value;
          const committedValue = this._toStorageValue(value);
          if (elementData.lastCommittedValue !== committedValue) {
            this._dispatchDOMEventInSandbox(
              {
                id,
                name: "Keystroke",
                value: committedValue,
                willCommit: true,
                commitKey: elementData.commitKey,
                selStart: event.target.selectionStart,
                selEnd: event.target.selectionEnd,
              },
              event
            );
          }
          _blurListener(event);
        });

        // The sandbox only knows, and answers for, the fields of the form.
        const isInSandbox =
          !this._fieldObjects ||
          this._fieldObjects
            .get(this.data.fieldName)
            ?.some(field => field.id === id);
        if (isInSandbox && this._actions?.has("Keystroke")) {
          element.addEventListener("beforeinput", event => {
            elementData.lastCommittedValue = null;
            const { data, target } = event;
            const { value, selectionStart, selectionEnd } = target;

            let selStart = selectionStart,
              selEnd = selectionEnd;

            switch (event.inputType) {
              // https://rawgit.com/w3c/input-events/v1/index.html#interface-InputEvent-Attributes
              case "deleteWordBackward": {
                // The previous unanchored regex could take quadratic time, so
                // scan backwards over the trailing non-word characters and
                // then the word.
                const wordCharPattern = /\w/;
                while (
                  selStart > 0 &&
                  !wordCharPattern.test(value[selStart - 1])
                ) {
                  selStart--;
                }
                while (
                  selStart > 0 &&
                  wordCharPattern.test(value[selStart - 1])
                ) {
                  selStart--;
                }
                break;
              }
              case "deleteWordForward": {
                const match = value.substring(selectionStart).match(/^\W*\w*/);
                if (match) {
                  selEnd += match[0].length;
                }
                break;
              }
              case "deleteContentBackward":
                if (selectionStart === selectionEnd) {
                  selStart -= 1;
                }
                break;
              case "deleteContentForward":
                if (selectionStart === selectionEnd) {
                  selEnd += 1;
                }
                break;
            }

            const { maxLength } = target;
            const room =
              maxLength < 0
                ? Infinity
                : Math.max(maxLength - value.length + selEnd - selStart, 0);
            let change = data?.slice(0, room) || "";
            if (this.#isOverflowing(target, change)) {
              change = "";
            }
            const fieldFull = !!data && change !== data;
            if (fieldFull && !change) {
              // Keep the selected text.
              selStart = selEnd;
            }

            // We handle the event ourselves.
            event.preventDefault();
            this._dispatchDOMEventInSandbox(
              {
                id,
                name: "Keystroke",
                value,
                change,
                fieldFull,
                willCommit: false,
                selStart,
                selEnd,
              },
              event
            );
          });
        }

        this._setEventListeners(
          element,
          elementData,
          [
            ["focus", "Focus"],
            ["blur", "Blur"],
            ["mousedown", "Mouse Down"],
            ["mouseenter", "Mouse Enter"],
            ["mouseleave", "Mouse Exit"],
            ["mouseup", "Mouse Up"],
          ],
          event => this._toStorageValue(event.target.value)
        );
      }

      if (blurListener) {
        element.addEventListener("blur", blurListener);
      }

      const onValueChange = callback => {
        callback();
        for (const evt of [
          "input",
          "focus",
          "blur",
          "resetform",
          "updatefromsandbox",
          "updatefromsibling",
        ]) {
          element.addEventListener(evt, callback);
        }
      };

      if (this.data.comb) {
        const combWidth = this.#fieldWidth / maxLen;

        element.classList.add("comb");
        element.style.setProperty(
          "--comb-width",
          `calc(${combWidth}px * var(--total-scale-factor))`
        );
        const { borderColor, borderTopStyle } = this.container.style;
        if (borderColor && borderTopStyle) {
          element.style.setProperty("--comb-border-color", borderColor);
        }

        const alignment = this.data.textAlignment;
        if (alignment === 1 || alignment === 2) {
          const setCombOffset = () => {
            const free = maxLen - element.value.length;
            element.style.setProperty(
              "--comb-offset",
              `${alignment === 1 ? free >> 1 : free}`
            );
          };
          onValueChange(setCombOffset);
        }
      }

      this._setTextStyle(element);
      const { defaultAppearanceData, multiLine, comb, combo, password } =
        this.data;
      if (
        !defaultAppearanceData.fontSize &&
        !(multiLine || comb || combo || password)
      ) {
        onValueChange(() => this.#fitText(element));
      }
    } else {
      element = document.createElement("div");
      const { fieldValue, password } = this.data;
      element.textContent = password
        ? "*".repeat(fieldValue.length)
        : fieldValue;
      element.style.verticalAlign = "middle";
      element.style.display = "table-cell";

      if (this.data.hasOwnCanvas) {
        element.hidden = true;
      }
      this._setTextStyle(element);
    }

    this._setBackgroundColor(element);
    this._setDefaultPropertiesFromJS(element);

    this.container.append(element);
    return this.container;
  }
}

class EditableComboWidgetAnnotationElement extends TextWidgetAnnotationElement {
  #items;

  #copyStyle;

  #rebuild;

  #pendingCommit = null;

  constructor(parameters) {
    super(parameters);
    this.#items = this.annotationStorage.getValue(this.data.id, {
      items: this.data.options,
    }).items;
  }

  _toDisplayValue(value) {
    if (Array.isArray(value)) {
      value = value[0];
    }
    return this.#getOption(value)?.displayValue ?? value ?? "";
  }

  // Export values may be duplicated, so prefer the stored index.
  #getOption(value) {
    const { indices = this.data.selectedIndices } =
      this.annotationStorage.getRawValue(this.data.id) ?? {};
    const item = this.#items[indices?.[0]];
    return item?.exportValue === value
      ? item
      : this.#items.find(({ exportValue }) => exportValue === value);
  }

  // Prefer the current field value when labels are shared.
  #getItem(label) {
    const item = this.#getOption(this.#value);
    return item?.displayValue === label
      ? item
      : this.#items.find(({ displayValue }) => displayValue === label);
  }

  _toStorageValue(value) {
    return this.#getItem(value)?.exportValue ?? value;
  }

  get #value() {
    const { value } = this.annotationStorage.getValue(this.data.id, {
      value: this.data.fieldValue,
    });
    return Array.isArray(value) ? value[0] : value;
  }

  #dispatchEvent(detail, event) {
    this._dispatchDOMEventInSandbox(
      { id: this.data.id, name: "Keystroke", ...detail },
      event
    );
  }

  _getSandboxActions(actions) {
    const target = this.contentElement;
    // Update the text widget's cached editing value too.
    const setValue = value => actions.value({ detail: { value }, target });
    const setItems = items => {
      const previous = this.#getOption(this.#value);
      this.#items = items;
      this.annotationStorage.setValue(this.data.id, { items });
      this.#rebuild();
      // Refresh the label without discarding existing formatting.
      const current = this.#getOption(this.#value);
      if (
        previous &&
        current &&
        previous.displayValue !== current.displayValue
      ) {
        const { formattedValue = null } = this.annotationStorage.getRawValue(
          this.data.id
        );
        const detail = { value: current.exportValue, formattedValue };
        actions.value({ detail, target });
        actions.formattedValue({ detail, target });
      }
    };
    // Apply script color changes to the arrow and list too.
    const setColor = name => event => {
      this._commonActions[name](event);
      this.#copyStyle();
    };
    return {
      ...actions,
      bgColor: setColor("bgColor"),
      fgColor: setColor("fgColor"),
      fillColor: setColor("fillColor"),
      textColor: setColor("textColor"),
      selection: () => {
        const pending = this.#pendingCommit;
        this.#pendingCommit = null;
        if (!pending || pending.value !== this.#value) {
          return;
        }
        const { value, domEvent } = pending;
        // Commit after Action, even when the selection reply is synchronous.
        queueMicrotask(() =>
          this.#dispatchEvent(
            { value, willCommit: true, commitKey: 1 },
            domEvent
          )
        );
      },
      editable: event => {
        const { editable } = event.detail;
        event.target.readOnly = !editable;
        this.annotationStorage.setValue(this.data.id, { editable });
      },
      items: event => setItems(event.detail.items),
      insert: event => {
        const { index, displayValue, exportValue } = event.detail.insert;
        setItems(
          this.#items.toSpliced(index, 0, { displayValue, exportValue })
        );
      },
      remove: event => setItems(this.#items.toSpliced(event.detail.remove, 1)),
      clear: () => {
        setItems([]);
        setValue("");
      },
      indices: event => {
        const { indices, selection } = event.detail;
        this.annotationStorage.setValue(this.data.id, { indices });
        const value = this.#items[indices[0]]?.exportValue ?? "";
        actions.value({
          detail: selection ? { value, selection } : { value },
          target,
        });
      },
    };
  }

  render() {
    const container = super.render();
    container.classList.add("comboBox");
    const input = this.contentElement;
    const list = document.createElement("div");
    list.id = `${AnnotationPrefix}${this.data.id}_listbox`;
    list.className = "comboList";
    list.role = "listbox";
    list.popover = "auto";
    list.setAttribute(
      "aria-label",
      this.data.alternativeText || this.data.fieldName
    );
    const anchor = `--pdfjs-combo-${this.data.id}`;
    input.style.setProperty("anchor-name", anchor);
    list.style.setProperty("position-anchor", anchor);
    input.role = "combobox";
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-controls", list.id);
    // Restore the scripted editable state.
    if (this.annotationStorage.getRawValue(this.data.id)?.editable === false) {
      input.readOnly = true;
    }

    const button = document.createElement("button");
    button.className = "comboButton";
    button.type = "button";
    button.tabIndex = -1;
    button.dataset.l10nId = "pdfjs-annotation-combo-box-button";
    button.popoverTargetElement = list;
    this.#copyStyle = () => {
      const { backgroundColor, color, fontSize } = input.style;
      Object.assign(button.style, { color, fontSize });
      Object.assign(list.style, {
        color,
        fontSize,
        backgroundImage:
          backgroundColor === "transparent"
            ? ""
            : `linear-gradient(${backgroundColor}, ${backgroundColor})`,
      });
    };
    this.#copyStyle();
    button.addEventListener("mousedown", event => {
      event.preventDefault();
      // Blur other form fields before picking an option.
      const { activeElement } = document;
      if (activeElement !== input && GetElementsByNameSet.has(activeElement)) {
        input.focus({ preventScroll: true });
      }
    });
    if (this.enableScripting && this.hasJSActions) {
      this._setEventListeners(
        button,
        null,
        [
          ["mousedown", "Mouse Down"],
          ["mouseup", "Mouse Up"],
        ],
        () => this._toStorageValue(input.value)
      );
    }
    list.addEventListener("mousedown", event => event.preventDefault());

    let active = -1;
    const isOpen = () => list.matches(":popover-open");
    const currentIndex = () => this.#items.indexOf(this.#getItem(input.value));
    const scrollToOption = option => {
      // Scroll the list without scrolling the page.
      const top = option.offsetTop;
      const bottom = top + option.offsetHeight;
      if (top < list.scrollTop) {
        list.scrollTop = top;
      } else if (bottom > list.scrollTop + list.clientHeight) {
        list.scrollTop = bottom - list.clientHeight;
      }
    };
    const activate = (index, scroll = true) => {
      list.children[active]?.setAttribute("aria-selected", "false");
      active = index;
      const option = list.children[index];
      if (!option) {
        input.removeAttribute("aria-activedescendant");
        return;
      }
      option.setAttribute("aria-selected", "true");
      input.setAttribute("aria-activedescendant", option.id);
      if (scroll) {
        scrollToOption(option);
      }
    };
    const show = () => {
      list.showPopover();
      activate(currentIndex());
      input.select();
    };
    const close = () => {
      list.hidePopover();
      activate(-1);
    };
    const pick = (index, domEvent, keepOpen = false) => {
      const { displayValue, exportValue } = this.#items[index];
      const oldValue = input.value;
      // Store the export value before resolving a shared label.
      const changeIndices = [index];
      this.annotationStorage.setValue(this.data.id, {
        value: exportValue,
        indices: changeIndices,
      });
      input.value = displayValue;
      input.dispatchEvent(new Event("input"));
      if (this.enableScripting && this.hasJSActions) {
        // Unfocused picks commit after the sandbox accepts the selection.
        this.#pendingCommit =
          document.activeElement === input
            ? null
            : { value: exportValue, domEvent };
        this.#dispatchEvent(
          {
            value: oldValue,
            change: displayValue,
            changeEx: exportValue,
            changeIndices,
            willCommit: false,
          },
          domEvent
        );
        this.#dispatchEvent({ name: "Action", value: exportValue }, domEvent);
      }
      if (keepOpen) {
        activate(index);
      } else {
        close();
      }
    };
    const createOptions = () => {
      const fragment = new DocumentFragment();
      for (const [index, { displayValue }] of this.#items.entries()) {
        const option = document.createElement("div");
        option.role = "option";
        option.id = `${list.id}_${index}`;
        option.textContent = displayValue;
        option.setAttribute("aria-selected", "false");
        fragment.append(option);
      }
      list.replaceChildren(fragment);
    };
    this.#rebuild = () => {
      activate(-1);
      list.replaceChildren();
      button.hidden = this.#items.length === 0;
      if (isOpen()) {
        if (button.hidden) {
          close();
        } else {
          createOptions();
        }
      }
    };
    this.#rebuild();
    // Populate options before keyboard navigation activates one.
    list.addEventListener("beforetoggle", event => {
      if (event.newState === "open" && !list.hasChildNodes()) {
        createOptions();
      }
    });
    const getIndex = target =>
      Array.prototype.indexOf.call(list.children, target);
    list.addEventListener("click", event => {
      const index = getIndex(event.target);
      if (index !== -1) {
        pick(index, event);
      }
    });
    list.addEventListener("mousemove", event => {
      if (event.movementX || event.movementY) {
        const index = getIndex(event.target);
        if (index !== -1) {
          activate(index, /* scroll = */ false);
        }
      }
    });
    list.addEventListener("toggle", () => {
      const open = isOpen();
      input.setAttribute("aria-expanded", open);
      if (!open) {
        activate(-1);
      } else if (active === -1) {
        list.scrollTop = 0;
        activate(currentIndex());
      }
    });
    input.addEventListener("blur", close);
    input.addEventListener("beforeinput", () => activate(-1));
    container.addEventListener(
      "keydown",
      event => {
        // Without items, the keys are the text field ones.
        if (event.isComposing || !this.#items.length) {
          return;
        }
        const open = isOpen();
        switch (event.key) {
          case "ArrowDown":
          case "ArrowUp": {
            const down = event.key === "ArrowDown";
            // Alt+Down opens the list and Alt+Up closes it.
            if (event.altKey) {
              if (down && !open) {
                show();
              } else if (!down && open) {
                close();
              } else if (!open) {
                return;
              }
              break;
            }
            // Select adjacent options without wrapping.
            const index = active === -1 ? currentIndex() : active;
            const last = this.#items.length - 1;
            let next = down ? 0 : last;
            if (index !== -1) {
              next = MathClamp(index + (down ? 1 : -1), 0, last);
            }
            if (next !== index) {
              pick(next, event, /* keepOpen = */ open);
            }
            input.select();
            break;
          }
          case "Enter":
            // Enter toggles the list; commit on blur.
            if (!open) {
              show();
            } else if (active === -1 || active === currentIndex()) {
              close();
            } else {
              pick(active, event);
            }
            break;
          case "Escape":
            if (!open) {
              return;
            }
            close();
            break;
          default:
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true
    );
    container.append(button, list);
    return container;
  }
}

class SignatureWidgetAnnotationElement extends WidgetAnnotationElement {
  constructor(parameters) {
    super(parameters, { isRenderable: !!parameters.data.hasOwnCanvas });
  }
}

class CheckboxWidgetAnnotationElement extends WidgetAnnotationElement {
  constructor(parameters) {
    super(parameters, { isRenderable: parameters.renderForms });
  }

  render() {
    const storage = this.annotationStorage;
    const data = this.data;
    const id = data.id;
    let value = storage.getValue(id, {
      value: data.exportValue === data.fieldValue,
    }).value;
    if (typeof value === "string") {
      // The value has been changed through js and set in annotationStorage.
      value = value === data.exportValue;
      storage.setValue(id, { value });
    }

    this.container.classList.add("buttonWidgetAnnotation", "checkBox");

    const element = document.createElement("input");
    GetElementsByNameSet.add(element);
    element.setAttribute("data-element-id", id);

    element.disabled = data.readOnly;
    this._setRequired(element, this.data.required);
    element.type = "checkbox";
    element.name = data.fieldName;
    if (value) {
      element.setAttribute("checked", true);
    }
    element.setAttribute("exportValue", data.exportValue);
    element.tabIndex = 0;

    element.addEventListener("change", event => {
      const { name, checked } = event.target;
      for (const checkbox of this._getElementsByName(name, /* skipId = */ id)) {
        const curChecked = checked && checkbox.exportValue === data.exportValue;
        if (checkbox.domElement) {
          checkbox.domElement.checked = curChecked;
        }
        storage.setValue(checkbox.id, { value: curChecked });
      }
      storage.setValue(id, { value: checked });
    });

    element.addEventListener("resetform", event => {
      const defaultValue = data.defaultFieldValue || "Off";
      event.target.checked = defaultValue === data.exportValue;
    });

    if (this.enableScripting && this.hasJSActions) {
      element.addEventListener("updatefromsandbox", jsEvent => {
        const actions = {
          value(event) {
            event.target.checked = event.detail.value === data.exportValue;
            storage.setValue(id, { value: event.target.checked });
          },
        };
        this._dispatchEventFromSandbox(actions, jsEvent);
      });

      this._setEventListeners(
        element,
        null,
        [
          ["change", "Validate"],
          ["change", "Action"],
          ["focus", "Focus"],
          ["blur", "Blur"],
          ["mousedown", "Mouse Down"],
          ["mouseenter", "Mouse Enter"],
          ["mouseleave", "Mouse Exit"],
          ["mouseup", "Mouse Up"],
        ],
        event => event.target.checked
      );
    }

    this._setDefaultPropertiesFromJS(element);

    this.container.append(element);
    return this.container;
  }
}

class RadioButtonWidgetAnnotationElement extends WidgetAnnotationElement {
  constructor(parameters) {
    super(parameters, { isRenderable: parameters.renderForms });
  }

  #isInUnison({ exportValue }) {
    const { buttonValue, radiosInUnison } = this.data;
    return (
      radiosInUnison && buttonValue !== null && exportValue === buttonValue
    );
  }

  /**
   * The browser only allows one checked radio button per name, hence the
   * buttons selected in unison need different ones.
   */
  get #groupName() {
    const { fieldName, id } = this.data;
    const index = this._getElementsByName(fieldName)
      .filter(radio => this.#isInUnison(radio))
      .findIndex(radio => radio.id === id);
    return index > 0 ? `${fieldName}#${index}` : fieldName;
  }

  #setChecked(checked) {
    const { fieldName, id } = this.data;
    const storage = this.annotationStorage;
    for (const radio of this._getElementsByName(fieldName, /* skipId = */ id)) {
      const curChecked = checked && this.#isInUnison(radio);
      if (radio.domElement) {
        radio.domElement.checked = curChecked;
      }
      storage.setValue(radio.id, { value: curChecked });
    }
    storage.setValue(id, { value: checked });
  }

  render() {
    this.container.classList.add("buttonWidgetAnnotation", "radioButton");
    const storage = this.annotationStorage;
    const data = this.data;
    const id = data.id;
    let value = storage.getValue(id, {
      // A radio without an on-state (`buttonValue === null`, e.g. no /AP) must
      // not be checked by default, otherwise `null === null` would select it.
      value: data.buttonValue !== null && data.fieldValue === data.buttonValue,
    }).value;
    if (typeof value === "string") {
      // The value has been changed through js and set in annotationStorage.
      value = value === data.buttonValue;
      storage.setValue(id, { value });
    }

    if (value) {
      // It's possible that multiple radio buttons are checked.
      // So if this one is checked we just reset the other ones.
      // (see bug 1864136). Then when the other ones will be rendered they will
      // unchecked (because of their value in the storage).
      // Consequently, the first checked radio button will be the only checked
      // one.
      for (const radio of this._getElementsByName(
        data.fieldName,
        /* skipId = */ id
      )) {
        if (!this.#isInUnison(radio)) {
          storage._setInitialValue(radio.id, { value: false });
        }
      }
    }

    const element = document.createElement("input");
    GetElementsByNameSet.add(element);
    element.setAttribute("data-element-id", id);

    element.disabled = data.readOnly;
    this._setRequired(element, this.data.required);
    element.type = "radio";
    element.name = this.#groupName;
    if (value) {
      element.setAttribute("checked", true);
    }
    element.tabIndex = 0;

    element.addEventListener("change", event => {
      this.#setChecked(event.target.checked);
    });

    element.addEventListener("resetform", event => {
      const defaultValue = data.defaultFieldValue;
      event.target.checked =
        defaultValue !== null &&
        defaultValue !== undefined &&
        defaultValue === data.buttonValue;
    });

    if (this.enableScripting && this.hasJSActions) {
      const pdfButtonValue = data.buttonValue;
      element.addEventListener("updatefromsandbox", jsEvent => {
        const actions = {
          value: event => {
            if (pdfButtonValue !== event.detail.value) {
              // The checked sibling, if any, gets its own event.
              event.target.checked = false;
              storage.setValue(id, { value: false });
              return;
            }
            event.target.checked = true;
            this.#setChecked(true);
          },
        };
        this._dispatchEventFromSandbox(actions, jsEvent);
      });

      this._setEventListeners(
        element,
        null,
        [
          ["change", "Validate"],
          ["change", "Action"],
          ["focus", "Focus"],
          ["blur", "Blur"],
          ["mousedown", "Mouse Down"],
          ["mouseenter", "Mouse Enter"],
          ["mouseleave", "Mouse Exit"],
          ["mouseup", "Mouse Up"],
        ],
        event => event.target.checked
      );
    }

    this._setDefaultPropertiesFromJS(element);

    this.container.append(element);
    return this.container;
  }
}

class PushButtonWidgetAnnotationElement extends LinkAnnotationElement {
  constructor(parameters) {
    super(parameters, { ignoreBorder: parameters.data.hasAppearance });
  }

  render() {
    // The rendering and functionality of a push button widget annotation is
    // equal to that of a link annotation, but may have more functionality, such
    // as performing actions on form fields (resetting, submitting, et cetera).
    const container = super.render();
    container.classList.add("buttonWidgetAnnotation", "pushButton");

    const linkElement = container.lastChild;
    if (this.enableScripting && this.hasJSActions) {
      // A button without any action can still be updated by a script.
      const element = linkElement ?? container;
      element.setAttribute("data-element-id", this.data.id);
      this._setDefaultPropertiesFromJS(element);

      element.addEventListener("updatefromsandbox", jsEvent => {
        this._dispatchEventFromSandbox({}, jsEvent);
      });
    }

    // Acrobat's "Select Icon" field-properties feature binds a push
    // button's action to a `buttonImportIcon()` JavaScript call that isn't
    // implemented anywhere (it's otherwise a dead action); such buttons are
    // typically used as an icon placeholder, e.g. a character portrait in a
    // fillable character sheet, so let the user click it to pick a
    // replacement image.
    if (
      this.renderForms &&
      this.data.canSetIcon &&
      !this.data.readOnly &&
      typeof createImageBitmap === "function"
    ) {
      this.#setupIconPicker(container, linkElement);
    }

    return container;
  }

  #setupIconPicker(container, linkElement) {
    const storage = this.annotationStorage;
    const id = this.data.id;

    container.classList.add("iconPicker");

    const preview = document.createElement("img");
    preview.className = "pushButtonIconPreview";
    preview.setAttribute("aria-hidden", "true");
    preview.hidden = true;
    const { iconUrl } = storage.getValue(id, {});
    if (iconUrl) {
      preview.src = iconUrl;
      preview.hidden = false;
    }
    container.append(preview);

    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.className = "pushButtonIconInput";
    input.tabIndex = -1;
    container.append(input);

    const pickIcon = event => {
      if (event.target === input) {
        return;
      }
      event.preventDefault();
      input.value = "";
      input.click();
    };
    (linkElement || container).addEventListener("click", pickIcon);
    if (linkElement && !linkElement.title && !this.data.alternativeText) {
      linkElement.dataset.l10nId = "pdfjs-annotation-icon-picker-button";
    }

    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) {
        return;
      }
      let bitmap;
      try {
        bitmap = await createImageBitmap(file);
      } catch (ex) {
        warn(`PushButtonWidgetAnnotationElement: ${ex}`);
        return;
      }
      const { bitmap: previousBitmap, iconUrl: previousUrl } = storage.getValue(
        id,
        {}
      );
      const url = URL.createObjectURL(file);
      preview.src = url;
      preview.hidden = false;
      storage.setValue(id, { bitmap, iconUrl: url });
      if (previousUrl) {
        previousBitmap.close();
        URL.revokeObjectURL(previousUrl);
      }
    });
  }
}

class ChoiceWidgetAnnotationElement extends WidgetAnnotationElement {
  constructor(parameters) {
    super(parameters, { isRenderable: parameters.renderForms });
  }

  render() {
    this.container.classList.add("choiceWidgetAnnotation");
    const storage = this.annotationStorage;
    const id = this.data.id;

    const selectElement = document.createElement("select");
    GetElementsByNameSet.add(selectElement);
    selectElement.setAttribute("data-element-id", id);

    selectElement.disabled = this.data.readOnly;
    this._setRequired(selectElement, this.data.required);
    selectElement.name = this.data.fieldName;
    selectElement.tabIndex = 0;

    const stored = storage.getRawValue(id);
    const initialItems = stored?.items ?? this.data.options;

    if (!this.data.combo) {
      // List boxes have a size and (optionally) multiple selection.
      selectElement.size = initialItems.length;
      if (this.data.multiSelect) {
        selectElement.multiple = true;
      }
    }

    // The options without the hidden placeholder.
    const getOptions = () =>
      Array.prototype.filter.call(selectElement.options, o => !o.hidden);
    const getIndices = () =>
      getOptions().flatMap((option, i) => (option.selected ? i : []));
    let noneOptionElement = null;
    const removeEmptyEntry = () => noneOptionElement?.remove();
    const selectIndices = indices => {
      removeEmptyEntry();
      const options = getOptions();
      const set = new Set(indices);
      for (const [i, option] of options.entries()) {
        option.selected = set.has(i);
      }
      if (this.data.combo && options.length > 0 && !set.size) {
        // Without this one the browser would select the first option.
        if (!noneOptionElement) {
          noneOptionElement = document.createElement("option");
          noneOptionElement.value = " ";
          noneOptionElement.setAttribute("hidden", true);
          noneOptionElement.setAttribute("selected", true);
        }
        selectElement.prepend(noneOptionElement);
        noneOptionElement.selected = true;
      }
      return indices;
    };
    // Keep the selected options among the duplicated export values.
    const selectValues = (values, preferred = getIndices()) => {
      const exportValues = getOptions().map(o => o.value);
      return selectIndices(getOptionIndices(exportValues, values, preferred));
    };

    selectElement.addEventListener("resetform", () => {
      selectValues(this.data.defaultFieldValue, /* preferred = */ []);
    });

    const fixDisplayValue = (option, value) => {
      const newValue = value.replaceAll(" ", "\u00A0");
      option.textContent = newValue;
      if (newValue !== value) {
        option.setAttribute("display-value", value);
      }
    };

    // Insert the options into the choice field.
    for (const option of initialItems) {
      const optionElement = document.createElement("option");
      fixDisplayValue(optionElement, option.displayValue);
      optionElement.value = option.exportValue;
      selectElement.append(optionElement);
    }
    if (stored?.value !== undefined) {
      selectValues(stored.value, stored.indices ?? []);
    } else {
      // A script which replaces the options selects the first one.
      selectIndices(
        stored?.indices ?? (stored?.items ? [0] : this.data.selectedIndices)
      );
    }
    selectElement.addEventListener("input", removeEmptyEntry);

    const getValue = isExport => {
      const name = isExport ? "value" : "textContent";
      const { options, multiple } = selectElement;
      if (!multiple) {
        const option = options[options.selectedIndex];
        return option === noneOptionElement ? "" : (option?.[name] ?? null);
      }
      return Array.prototype.filter
        .call(options, option => option.selected)
        .map(option => option[name]);
    };

    let selectedValues = getValue(/* isExport */ false);

    const storeSelection = (data = null) => {
      const entry = {
        value: getValue(/* isExport */ true),
        indices: getIndices(),
        ...data,
      };
      storage.setValue(id, entry);
      selectedValues = getValue(/* isExport */ false);
      return entry;
    };

    const getItems = () =>
      getOptions().map(option => ({
        displayValue:
          option.getAttribute("display-value") || option.textContent,
        exportValue: option.value,
      }));

    if (this.enableScripting && this.hasJSActions) {
      selectElement.addEventListener("updatefromsandbox", jsEvent => {
        const actions = {
          value(event) {
            selectValues(event.detail.value);
            storeSelection();
          },
          multipleSelection(event) {
            selectElement.multiple = true;
          },
          remove(event) {
            const options = selectElement.options;
            const option = getOptions()[event.detail.remove];
            option.selected = false;
            option.remove();
            if (options.length > 0) {
              const i = Array.prototype.findIndex.call(
                options,
                ({ selected }) => selected
              );
              if (i === -1) {
                options[0].selected = true;
              }
            }
            storeSelection({ items: getItems() });
          },
          clear(event) {
            while (selectElement.length !== 0) {
              selectElement.remove(0);
            }
            storeSelection({ value: null, items: [] });
          },
          insert(event) {
            const { index, displayValue, exportValue } = event.detail.insert;
            const selectChild = getOptions()[index];
            const optionElement = document.createElement("option");
            fixDisplayValue(optionElement, displayValue);
            optionElement.value = exportValue;

            if (selectChild) {
              selectChild.before(optionElement);
            } else {
              selectElement.append(optionElement);
            }
            storeSelection({ items: getItems() });
          },
          items(event) {
            const { items } = event.detail;
            while (selectElement.length !== 0) {
              selectElement.remove(0);
            }
            for (const item of items) {
              const { displayValue, exportValue } = item;
              const optionElement = document.createElement("option");
              fixDisplayValue(optionElement, displayValue);
              optionElement.value = exportValue;
              selectElement.append(optionElement);
            }
            if (selectElement.options.length > 0) {
              selectElement.options[0].selected = true;
            }
            storeSelection({ items: getItems() });
          },
          indices(event) {
            selectIndices(event.detail.indices);
            storeSelection();
          },
        };
        this._dispatchEventFromSandbox(actions, jsEvent);
      });

      selectElement.addEventListener("input", event => {
        const value = selectedValues;
        const { value: changeEx, indices: changeIndices } = storeSelection();

        event.preventDefault();

        this._dispatchDOMEventInSandbox(
          {
            id,
            name: "Keystroke",
            value,
            change: selectedValues,
            changeEx,
            changeIndices,
            willCommit: false,
            commitKey: 1,
            keyDown: false,
          },
          event
        );
      });

      this._setEventListeners(
        selectElement,
        null,
        [
          ["focus", "Focus"],
          ["blur", "Blur"],
          ["mousedown", "Mouse Down"],
          ["mouseenter", "Mouse Enter"],
          ["mouseleave", "Mouse Exit"],
          ["mouseup", "Mouse Up"],
          ["input", "Action"],
          ["input", "Validate"],
        ],
        event => event.target.value
      );
    } else {
      selectElement.addEventListener("input", () => storeSelection());
    }

    if (this.data.combo) {
      this._setTextStyle(selectElement);
    } else {
      // Just use the default font size...
      // it's a bit hard to guess what is a good size.
    }
    this._setBackgroundColor(selectElement);
    this._setDefaultPropertiesFromJS(selectElement);

    this.container.append(selectElement);
    return this.container;
  }
}

class PopupAnnotationElement extends AnnotationElement {
  constructor(parameters) {
    const { data, elements, parent } = parameters;
    const hasCommentManager = !!parent._commentManager;
    super(parameters, {
      isRenderable: !hasCommentManager && AnnotationElement._hasPopupData(data),
    });
    this.elements = elements;
    if (hasCommentManager && AnnotationElement._hasPopupData(data)) {
      const popup = (this.popup = this.#createPopup());
      for (const element of elements) {
        element.popup = popup;
      }
    } else {
      this.popup = null;
    }
  }

  #createPopup() {
    return new PopupElement({
      container: this.container,
      color: this.data.color,
      titleObj: this.data.titleObj,
      modificationDate: this.data.modificationDate || this.data.creationDate,
      contentsObj: this.data.contentsObj,
      richText: this.data.richText,
      rect: this.data.rect,
      parentRect: this.data.parentRect || null,
      parent: this.parent,
      elements: this.elements,
      open: this.data.open,
      commentManager: this.parent._commentManager,
    });
  }

  render() {
    const { container } = this;
    container.classList.add("popupAnnotation");
    container.role = "comment";

    const popup = (this.popup = this.#createPopup());

    const elementIds = [];
    for (const element of this.elements) {
      element.popup = popup;
      element.container.ariaHasPopup = "dialog";
      elementIds.push(element.data.id);
      element.addHighlightArea();
    }

    this.container.setAttribute(
      "aria-controls",
      elementIds.map(id => `${AnnotationPrefix}${id}`).join(",")
    );

    return this.container;
  }
}

class PopupElement {
  #commentManager = null;

  #boundKeyDown = this.#keyDown.bind(this);

  #boundHide = this.#hide.bind(this);

  #boundShow = this.#show.bind(this);

  #boundToggle = this.#toggle.bind(this);

  #color = null;

  #container = null;

  #contentsObj = null;

  #dateObj = null;

  #elements = null;

  #parent = null;

  #parentRect = null;

  #pinned = false;

  #popup = null;

  #popupAbortController = null;

  #commentButton = null;

  #commentButtonPosition = null;

  #popupPosition = null;

  #rect = null;

  #richText = null;

  #titleObj = null;

  #updates = null;

  #wasVisible = false;

  #firstElement = null;

  #commentText = null;

  constructor({
    container,
    color,
    elements,
    titleObj,
    modificationDate,
    contentsObj,
    richText,
    parent,
    rect,
    parentRect,
    open,
    commentManager = null,
  }) {
    this.#container = container;
    this.#titleObj = titleObj;
    this.#contentsObj = contentsObj;
    this.#richText = richText;
    this.#parent = parent;
    this.#color = color;
    this.#rect = rect;
    this.#parentRect = parentRect;
    this.#elements = elements;
    this.#commentManager = commentManager;
    this.open = open;
    // The members of a group take their comment from the primary annotation.
    this.#firstElement =
      elements.find(e => e.data.replyType !== AnnotationReplyType.GROUP) ||
      elements[0];

    // The modification date is shown in the popup instead of the creation
    // date if it is available and can be parsed correctly, which is
    // consistent with other viewers such as Adobe Acrobat.
    this.#dateObj = PDFDateString.toDateObject(modificationDate);

    // The elements that will trigger the popup.
    this.trigger = elements.flatMap(e => e.getElementsToTriggerPopup());

    if (!commentManager) {
      this.#addEventListeners();

      this.#container.hidden = true;
      if (open) {
        this.#toggle();
      }

      if (typeof PDFJSDev !== "undefined" && PDFJSDev.test("TESTING")) {
        // Since the popup is lazily created, we need to ensure that it'll be
        // created and displayed during reference tests.
        this.#parent.popupShow.push(async () => {
          if (this.#container.hidden) {
            this.#show();
          }
        });
      }
    }
  }

  #addEventListeners() {
    if (this.#popupAbortController) {
      return;
    }
    this.#popupAbortController = new AbortController();
    const { signal } = this.#popupAbortController;

    // Attach the event listeners to the trigger element.
    for (const element of this.trigger) {
      element.addEventListener("click", this.#boundToggle, { signal });
      element.addEventListener("pointerenter", this.#boundShow, { signal });
      element.addEventListener("pointerleave", this.#boundHide, { signal });
      element.classList.add("popupTriggerArea");
    }

    // Attach the event listener to toggle the popup with the keyboard.
    for (const element of this.#elements) {
      element.container?.addEventListener("keydown", this.#boundKeyDown, {
        signal,
      });
    }
  }

  #setCommentButtonPosition() {
    const element = this.#elements.find(e => e.hasCommentButton);
    if (!element) {
      return;
    }
    this.#commentButtonPosition = element._normalizePoint(
      element.commentButtonPosition
    );
  }

  renderCommentButton() {
    if (this.#commentButton) {
      if (!this.#commentButton.parentNode) {
        this.#firstElement.container.after(this.#commentButton);
      }
      return;
    }

    if (!this.#commentButtonPosition) {
      this.#setCommentButtonPosition();
    }

    if (!this.#commentButtonPosition) {
      return;
    }

    const { signal } = (this.#popupAbortController = new AbortController());
    const hasOwnButton = this.#firstElement.hasOwnCommentButton;
    const togglePopup = () => {
      this.#commentManager.toggleCommentPopup(
        this,
        /* isSelected = */ true,
        /* visibility = */ undefined,
        /* isEditable = */ !hasOwnButton
      );
    };
    const showPopup = () => {
      this.#commentManager.toggleCommentPopup(
        this,
        /* isSelected = */ false,
        /* visibility = */ true,
        /* isEditable = */ !hasOwnButton
      );
    };
    const hidePopup = () => {
      this.#commentManager.toggleCommentPopup(
        this,
        /* isSelected = */ false,
        /* visibility = */ false
      );
    };

    if (!hasOwnButton) {
      const button = (this.#commentButton = document.createElement("button"));
      button.className = "annotationCommentButton";
      const parentContainer = this.#firstElement.container;
      button.style.zIndex = parseInt(parentContainer.style.zIndex, 10) + 1;
      button.tabIndex = 0;
      button.ariaHasPopup = "dialog";
      button.ariaControls = "commentPopup";
      button.setAttribute("data-l10n-id", "pdfjs-show-comment-button");
      this.#updateColor();
      this.#updateCommentButtonPosition();
      button.addEventListener("keydown", this.#boundKeyDown, { signal });
      button.addEventListener("click", togglePopup, { signal });
      button.addEventListener("pointerenter", showPopup, { signal });
      button.addEventListener("pointerleave", hidePopup, { signal });
      parentContainer.after(button);
    } else {
      this.#commentButton = this.#firstElement.container;
      for (const element of this.trigger) {
        element.ariaHasPopup = "dialog";
        element.ariaControls = "commentPopup";
        element.addEventListener("keydown", this.#boundKeyDown, { signal });
        element.addEventListener("click", togglePopup, { signal });
        element.addEventListener("pointerenter", showPopup, { signal });
        element.addEventListener("pointerleave", hidePopup, { signal });
        element.classList.add("popupTriggerArea");
      }
    }
  }

  #updateCommentButtonPosition() {
    if (this.#firstElement.extraPopupElement && !this.#firstElement.editor) {
      // If there's no editor associated with the annotation then the comment
      // button position can't be changed.
      return;
    }
    if (!this.#commentButton) {
      this.renderCommentButton();
    }
    const [x, y] = this.#commentButtonPosition;
    const { style } = this.#commentButton;
    style.left = `calc(${x}%)`;
    style.top = `calc(${y}% - var(--comment-button-dim))`;
  }

  #updateColor() {
    if (this.#firstElement.extraPopupElement && !this.#firstElement.editor) {
      return;
    }
    if (!this.#commentButton) {
      this.renderCommentButton();
    }
    this.#commentButton.style.backgroundColor = this.commentButtonColor || "";
  }

  get commentButtonColor() {
    const { color, opacity } = this.#firstElement.commentData;
    return !color
      ? null
      : this.#parent._commentManager.makeCommentColor(color, opacity);
  }

  focusCommentButton() {
    setTimeout(() => {
      this.#commentButton?.focus();
    }, 0);
  }

  get uid() {
    return this.#firstElement.data.id;
  }

  showComment() {
    this.#commentManager?.toggleCommentPopup(
      this,
      /* isSelected = */ true,
      /* visibility = */ true,
      /* isEditable = */ !this.#firstElement.hasOwnCommentButton
    );
  }

  get #titleWithSubject() {
    const title = this.#titleObj;
    const subject = this.#firstElement.data.subjectObj;
    if (!subject?.str || !title?.str || subject.str === title.str) {
      return title?.str ? title : subject;
    }
    return { str: `${subject.str} - ${title.str}`, dir: subject.dir };
  }

  getData() {
    const { richText, color, opacity, creationDate, modificationDate } =
      this.#firstElement.commentData;
    return {
      titleObj: this.#titleWithSubject,
      contentsObj: { str: this.comment },
      richText,
      color,
      opacity,
      creationDate,
      modificationDate,
    };
  }

  get elementBeforePopup() {
    return this.#commentButton;
  }

  get comment() {
    this.#commentText ||= this.#firstElement.commentText;
    return this.#commentText;
  }

  set comment(text) {
    if (text === this.comment) {
      return;
    }
    this.#firstElement.commentText = this.#commentText = text;
    if (text) {
      const { data, parent } = this.#firstElement;
      this.#commentManager.updateComment({
        ...data,
        pageIndex: parent.page._pageIndex,
        popupRef: true,
        contentsObj: { str: text },
        richText: null,
        modificationDate: new Date(),
      });
    } else {
      this.#commentManager.removeComments([this.uid]);
    }
  }

  focus() {
    this.#firstElement.container?.focus();
  }

  get parentBoundingClientRect() {
    return this.#firstElement.layer.getBoundingClientRect();
  }

  get parentRotation() {
    return parseInt(this.#firstElement.layer.dataset.mainRotation || 0, 10);
  }

  setCommentButtonStates({ selected, hasPopup }) {
    if (!this.#commentButton) {
      return;
    }
    this.#commentButton.classList.toggle("selected", selected);
    this.#commentButton.ariaExpanded = hasPopup;
  }

  setSelectedCommentButton(selected) {
    this.#commentButton.classList.toggle("selected", selected);
  }

  get commentPopupPosition() {
    if (this.#popupPosition) {
      return this.#popupPosition;
    }
    // The position is relative to the layer, which can be rotated.
    return clientRectToLayerLeftBottom(
      this.#commentButton.getBoundingClientRect(),
      this.parentBoundingClientRect,
      this.parentRotation
    );
  }

  set commentPopupPosition(pos) {
    this.#popupPosition = pos;
  }

  hasDefaultPopupPosition() {
    return this.#popupPosition === null;
  }

  get commentButtonPosition() {
    return this.#commentButtonPosition;
  }

  get commentButtonWidth() {
    const rotation = this.parentRotation;
    const [buttonWidth] = getUnrotatedSize(
      this.#commentButton.getBoundingClientRect(),
      rotation
    );
    const [parentWidth] = getUnrotatedSize(
      this.parentBoundingClientRect,
      rotation
    );
    return buttonWidth / parentWidth;
  }

  editComment(options) {
    const parentDimensions = this.parentBoundingClientRect;
    let posX, posY;
    if (this.#popupPosition) {
      [posX, posY] = layerFractionToClientPoint(
        ...this.#popupPosition,
        parentDimensions,
        this.parentRotation
      );
    } else {
      // The dialog isn't rotated, hence it's anchored to the bottom-left corner
      // of the button as it's displayed.
      const { x, y, height } = this.#commentButton.getBoundingClientRect();
      posX = x;
      posY = y + height;
    }
    this.#commentManager.showDialog(null, this, posX, posY, {
      ...options,
      parentDimensions,
    });
  }

  render() {
    if (this.#popup) {
      return;
    }

    const popup = (this.#popup = document.createElement("div"));
    popup.className = "popup";

    if (this.#color) {
      const baseColor = (popup.style.outlineColor = Util.makeHexColor(
        ...this.#color
      ));
      popup.style.backgroundColor = `color-mix(in srgb, ${baseColor} 30%, white)`;
    }

    const header = document.createElement("span");
    header.className = "header";
    const titleObj = this.#titleWithSubject;
    if (titleObj?.str) {
      const title = document.createElement("span");
      title.className = "title";
      header.append(title);
      ({ dir: title.dir, str: title.textContent } = titleObj);
    }
    popup.append(header);

    if (this.#dateObj) {
      const modificationDate = document.createElement("time");
      modificationDate.className = "popupDate";
      modificationDate.setAttribute(
        "data-l10n-id",
        "pdfjs-annotation-date-time-string"
      );
      modificationDate.setAttribute(
        "data-l10n-args",
        JSON.stringify({ dateObj: this.#dateObj.valueOf() })
      );
      modificationDate.dateTime = this.#dateObj.toISOString();
      header.append(modificationDate);
    }

    renderRichText(
      {
        html: this.#html || this.#contentsObj.str,
        dir: this.#contentsObj?.dir,
        className: "popupContent",
      },
      popup
    );

    this.#container.append(popup);
  }

  get #html() {
    const richText = this.#richText;
    const contentsObj = this.#contentsObj;
    if (
      richText?.str &&
      (!contentsObj?.str || contentsObj.str === richText.str)
    ) {
      return this.#richText.html || null;
    }
    return null;
  }

  get #fontSize() {
    return this.#html?.attributes?.style?.fontSize || "";
  }

  get #fontColor() {
    return this.#html?.attributes?.style?.color || null;
  }

  #makePopupContent(text) {
    return {
      str: text,
      html: {
        name: "div",
        attributes: {
          dir: "auto",
          // Used again by the next edit.
          style: {
            color: this.#fontColor,
            fontSize: this.#fontSize,
          },
        },
        children: [
          {
            name: "p",
            // The line breaks are kept thanks to the CSS.
            children: [{ name: "span", value: text }],
          },
        ],
      },
    };
  }

  #keyDown(event) {
    if (event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) {
      return;
    }

    if (event.key === "Enter" || (event.key === "Escape" && this.#pinned)) {
      this.#toggle();
    }
  }

  updateEdited({ rect, popup, deleted }) {
    if (this.#commentManager) {
      if (deleted) {
        this.remove();
        this.#commentText = null;
      } else if (popup) {
        if (popup.deleted) {
          this.remove();
        } else {
          this.#updateColor();
          this.#commentText = popup.text;
        }
      }
      if (rect) {
        this.#commentButtonPosition = null;
        this.#setCommentButtonPosition();
        this.#updateCommentButtonPosition();
      }
      return;
    }
    if (deleted || popup?.deleted) {
      this.remove();
      return;
    }
    this.#addEventListeners();
    this.#updates ||= {
      contentsObj: this.#contentsObj,
      dateObj: this.#dateObj,
      richText: this.#richText,
    };
    if (popup && popup.text) {
      this.#richText = this.#makePopupContent(popup.text);
      this.#dateObj = PDFDateString.toDateObject(popup.date);
      this.#contentsObj = null;
    }
    this.#popup?.remove();
    this.#popup = null;
  }

  resetEdited() {
    if (!this.#updates) {
      return;
    }
    ({
      contentsObj: this.#contentsObj,
      dateObj: this.#dateObj,
      richText: this.#richText,
    } = this.#updates);
    this.#updates = null;
    this.#popup?.remove();
    this.#popup = null;
  }

  remove() {
    this.#popupAbortController?.abort();
    this.#popupAbortController = null;
    this.#popup?.remove();
    this.#popup = null;
    this.#wasVisible = false;
    this.#pinned = false;
    this.#commentButton?.remove();
    this.#commentButton = null;
    if (this.trigger) {
      for (const element of this.trigger) {
        element.classList.remove("popupTriggerArea");
      }
    }
  }

  #setPosition() {
    const {
      page: { view },
      viewport: {
        rawDims: { pageWidth, pageHeight, pageX, pageY },
      },
    } = this.#parent;

    let useParentRect = !!this.#parentRect;
    let rect = useParentRect ? this.#parentRect : this.#rect;
    for (const element of this.#elements) {
      if (!rect || Util.intersect(element.data.rect, rect) !== null) {
        rect = element.data.rect;
        useParentRect = true;
        break;
      }
    }

    const normalizedRect = Util.normalizeRect([
      rect[0],
      view[3] - rect[1] + view[1],
      rect[2],
      view[3] - rect[3] + view[1],
    ]);

    const HORIZONTAL_SPACE_AFTER_ANNOTATION = 5;
    // See `.popupAnnotation` in annotation_layer_builder.css.
    const MAX_WIDTH = 45;
    const space = useParentRect
      ? (100 * HORIZONTAL_SPACE_AFTER_ANNOTATION) / pageWidth
      : 0;
    const left = (100 * (normalizedRect[0] - pageX)) / pageWidth;
    const right = useParentRect
      ? (100 * (normalizedRect[2] - pageX)) / pageWidth
      : left;
    const top = (100 * (normalizedRect[1] - pageY)) / pageHeight;
    const bottom = (100 * (normalizedRect[3] - pageY)) / pageHeight;

    const { style } = this.#container;
    style.left = style.right = "auto";
    style.top = `${top}%`;
    if (right + space + MAX_WIDTH <= 100 || this.parentRotation % 180 !== 0) {
      style.left = `${right + space}%`;
    } else if (!useParentRect) {
      style.right = 0;
    } else if (left - space >= MAX_WIDTH) {
      style.right = `${100 - left + space}%`;
    } else {
      style.right = `${Math.max(100 - right, 0)}%`;
      style.top = `${bottom}%`;
    }
  }

  /**
   * Toggle the visibility of the popup.
   */
  #toggle() {
    if (this.#commentManager) {
      this.#commentManager.toggleCommentPopup(this, /* isSelected = */ false);
      return;
    }

    this.#pinned = !this.#pinned;
    if (this.#pinned) {
      this.#show();
      this.#container.addEventListener("click", this.#boundToggle);
      this.#container.addEventListener("keydown", this.#boundKeyDown);
    } else {
      this.#hide();
      this.#container.removeEventListener("click", this.#boundToggle);
      this.#container.removeEventListener("keydown", this.#boundKeyDown);
    }
  }

  /**
   * Show the popup.
   */
  #show() {
    if (!this.#popup) {
      this.render();
    }
    if (!this.isVisible) {
      this.#setPosition();
      this.#container.hidden = false;
      this.#container.style.zIndex =
        parseInt(this.#container.style.zIndex, 10) + 1000;
    } else if (this.#pinned) {
      this.#container.classList.add("focused");
    }
  }

  /**
   * Hide the popup.
   */
  #hide() {
    this.#container.classList.remove("focused");
    if (this.#pinned || !this.isVisible) {
      return;
    }
    this.#container.hidden = true;
    this.#container.style.zIndex =
      parseInt(this.#container.style.zIndex, 10) - 1000;
  }

  forceHide() {
    if (!this.isVisible) {
      return;
    }
    this.#wasVisible = true;
    this.#container.hidden = true;
  }

  maybeShow() {
    if (this.#commentManager) {
      return;
    }
    this.#addEventListeners();
    if (!this.#wasVisible) {
      return;
    }
    if (!this.#popup) {
      this.#show();
    }
    this.#wasVisible = false;
    this.#container.hidden = false;
  }

  get isVisible() {
    return !this.#commentManager && this.#container.hidden === false;
  }
}

class FreeTextAnnotationElement extends AnnotationElement {
  constructor(parameters) {
    super(parameters, { isRenderable: true, ignoreBorder: true });
    this.textContent = parameters.data.textContent;
    this.textPosition = parameters.data.textPosition;
    this.annotationEditorType = AnnotationEditorType.FREETEXT;
  }

  render() {
    this.container.classList.add("freeTextAnnotation");

    if (this.textContent) {
      const content = (this.contentElement = document.createElement("div"));
      content.classList.add("annotationTextContent");
      content.setAttribute("role", "comment");
      for (const line of this.textContent) {
        const lineSpan = document.createElement("span");
        lineSpan.textContent = line;
        content.append(lineSpan);
      }
      this.container.append(content);
    }

    if (!this.data.popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    }

    this._editOnDoubleClick();

    return this.container;
  }
}

class LineAnnotationElement extends AnnotationElement {
  #line = null;

  constructor(parameters) {
    super(parameters, { isRenderable: true, ignoreBorder: true });
  }

  render() {
    this.container.classList.add("lineAnnotation");

    // Create an invisible line with the same starting and ending coordinates
    // that acts as the trigger for the popup. Only the line itself should
    // trigger the popup, not the entire container.
    const { data, width, height } = this;
    const svgFactory = AnnotationElement._svgFactory;
    const svg = svgFactory.create(width, height, /* skipDimensions = */ true);

    // PDF coordinates are calculated from a bottom left origin, so transform
    // the line coordinates to a top left origin for the SVG element.
    const line = (this.#line = svgFactory.createElement("svg:line"));
    const [left, bottom, right, top] = data.lineCoordinates;
    const [y1, y2] = data._isRising ? [bottom, top] : [top, bottom];
    line.setAttribute("x1", left - data.rect[0]);
    line.setAttribute("y1", data.rect[3] - y1);
    line.setAttribute("x2", right - data.rect[0]);
    line.setAttribute("y2", data.rect[3] - y2);
    // Ensure that the 'stroke-width' is always non-zero, since otherwise it
    // won't be possible to open/close the popup (note e.g. issue 11122).
    line.setAttribute("stroke-width", data.borderStyle.width || 1);
    line.setAttribute("stroke", "transparent");
    line.setAttribute("fill", "transparent");

    svg.append(line);
    this.container.append(svg);

    // Create the popup ourselves so that we can bind it to the line instead
    // of to the entire container (which is the default).
    if (!data.popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    }

    return this.container;
  }

  getElementsToTriggerPopup() {
    return this.#line;
  }

  addHighlightArea() {
    this.container.classList.add("highlightArea");
  }
}

class SquareAnnotationElement extends AnnotationElement {
  #square = null;

  constructor(parameters) {
    super(parameters, { isRenderable: true, ignoreBorder: true });
  }

  render() {
    this.container.classList.add("squareAnnotation");

    // Create an invisible square with the same rectangle that acts as the
    // trigger for the popup. Only the square itself should trigger the
    // popup, not the entire container.
    const { data, width, height } = this;
    const svgFactory = AnnotationElement._svgFactory;
    const svg = svgFactory.create(width, height, /* skipDimensions = */ true);

    // The browser draws half of the borders inside the square and half of
    // the borders outside the square by default. This behavior cannot be
    // changed programmatically, so correct for that here.
    const borderWidth = data.borderStyle.width;
    const square = (this.#square = svgFactory.createElement("svg:rect"));
    square.setAttribute("x", borderWidth / 2);
    square.setAttribute("y", borderWidth / 2);
    square.setAttribute("width", width - borderWidth);
    square.setAttribute("height", height - borderWidth);
    // Ensure that the 'stroke-width' is always non-zero, since otherwise it
    // won't be possible to open/close the popup (note e.g. issue 11122).
    square.setAttribute("stroke-width", borderWidth || 1);
    square.setAttribute("stroke", "transparent");
    square.setAttribute("fill", "transparent");

    svg.append(square);
    this.container.append(svg);

    // Create the popup ourselves so that we can bind it to the square instead
    // of to the entire container (which is the default).
    if (!data.popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    }

    return this.container;
  }

  getElementsToTriggerPopup() {
    return this.#square;
  }

  addHighlightArea() {
    this.container.classList.add("highlightArea");
  }
}

class CircleAnnotationElement extends AnnotationElement {
  #circle = null;

  constructor(parameters) {
    super(parameters, { isRenderable: true, ignoreBorder: true });
  }

  render() {
    this.container.classList.add("circleAnnotation");

    // Create an invisible circle with the same ellipse that acts as the
    // trigger for the popup. Only the circle itself should trigger the
    // popup, not the entire container.
    const { data, width, height } = this;
    const svgFactory = AnnotationElement._svgFactory;
    const svg = svgFactory.create(width, height, /* skipDimensions = */ true);

    // The browser draws half of the borders inside the circle and half of
    // the borders outside the circle by default. This behavior cannot be
    // changed programmatically, so correct for that here.
    const borderWidth = data.borderStyle.width;
    const circle = (this.#circle = svgFactory.createElement("svg:ellipse"));
    circle.setAttribute("cx", width / 2);
    circle.setAttribute("cy", height / 2);
    circle.setAttribute("rx", width / 2 - borderWidth / 2);
    circle.setAttribute("ry", height / 2 - borderWidth / 2);
    // Ensure that the 'stroke-width' is always non-zero, since otherwise it
    // won't be possible to open/close the popup (note e.g. issue 11122).
    circle.setAttribute("stroke-width", borderWidth || 1);
    circle.setAttribute("stroke", "transparent");
    circle.setAttribute("fill", "transparent");

    svg.append(circle);
    this.container.append(svg);

    // Create the popup ourselves so that we can bind it to the circle instead
    // of to the entire container (which is the default).
    if (!data.popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    }

    return this.container;
  }

  getElementsToTriggerPopup() {
    return this.#circle;
  }

  addHighlightArea() {
    this.container.classList.add("highlightArea");
  }
}

class PolylineAnnotationElement extends AnnotationElement {
  #polyline = null;

  constructor(parameters) {
    super(parameters, { isRenderable: true, ignoreBorder: true });

    this.containerClassName = "polylineAnnotation";
    this.svgElementName = "svg:polyline";
  }

  render() {
    this.container.classList.add(this.containerClassName);

    // Create an invisible polyline with the same points that acts as the
    // trigger for the popup. Only the polyline itself should trigger the
    // popup, not the entire container.
    const {
      data: { rect, vertices, borderStyle, popupRef },
      width,
      height,
    } = this;
    if (!vertices) {
      return this.container;
    }
    const svgFactory = AnnotationElement._svgFactory;
    const svg = svgFactory.create(width, height, /* skipDimensions = */ true);

    // Convert the vertices array to a single points string that the SVG
    // polyline element expects ("x1,y1 x2,y2 ..."). PDF coordinates are
    // calculated from a bottom left origin, so transform the polyline
    // coordinates to a top left origin for the SVG element.
    let points = [];
    for (let i = 0, ii = vertices.length; i < ii; i += 2) {
      const x = vertices[i] - rect[0];
      const y = rect[3] - vertices[i + 1];
      points.push(`${x},${y}`);
    }
    points = points.join(" ");

    const polyline = (this.#polyline = svgFactory.createElement(
      this.svgElementName
    ));
    polyline.setAttribute("points", points);
    // Ensure that the 'stroke-width' is always non-zero, since otherwise it
    // won't be possible to open/close the popup (note e.g. issue 11122).
    polyline.setAttribute("stroke-width", borderStyle.width || 1);
    polyline.setAttribute("stroke", "transparent");
    polyline.setAttribute("fill", "transparent");

    svg.append(polyline);
    this.container.append(svg);

    // Create the popup ourselves so that we can bind it to the polyline
    // instead of to the entire container (which is the default).
    if (!popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    }

    return this.container;
  }

  getElementsToTriggerPopup() {
    return this.#polyline;
  }

  addHighlightArea() {
    this.container.classList.add("highlightArea");
  }
}

class PolygonAnnotationElement extends PolylineAnnotationElement {
  constructor(parameters) {
    // Polygons are specific forms of polylines, so reuse their logic.
    super(parameters);

    this.containerClassName = "polygonAnnotation";
    this.svgElementName = "svg:polygon";
  }
}

class CaretAnnotationElement extends AnnotationElement {
  constructor(parameters) {
    super(parameters, { isRenderable: true, ignoreBorder: true });
  }

  render() {
    this.container.classList.add("caretAnnotation");

    if (!this.data.popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    }
    return this.container;
  }
}

class InkAnnotationElement extends AnnotationElement {
  #polylinesGroupElement = null;

  constructor(parameters) {
    super(parameters, { isRenderable: true, ignoreBorder: true });

    this.containerClassName = "inkAnnotation";

    // Use the polyline SVG element since it allows us to use coordinates
    // directly and to draw both straight lines and curves.
    this.svgElementName = "svg:polyline";

    this.annotationEditorType =
      this.data.it === "InkHighlight"
        ? AnnotationEditorType.HIGHLIGHT
        : AnnotationEditorType.INK;
  }

  #getTransform(rotation, rect) {
    // PDF coordinates are calculated from a bottom left origin, so
    // transform the polyline coordinates to a top left origin for the
    // SVG element.
    switch (rotation) {
      case 90:
        return {
          transform: `rotate(90) translate(${-rect[0]},${rect[1]}) scale(1,-1)`,
          width: rect[3] - rect[1],
          height: rect[2] - rect[0],
        };
      case 180:
        return {
          transform: `rotate(180) translate(${-rect[2]},${rect[1]}) scale(1,-1)`,
          width: rect[2] - rect[0],
          height: rect[3] - rect[1],
        };
      case 270:
        return {
          transform: `rotate(270) translate(${-rect[2]},${rect[3]}) scale(1,-1)`,
          width: rect[3] - rect[1],
          height: rect[2] - rect[0],
        };
      default:
        return {
          transform: `translate(${-rect[0]},${rect[3]}) scale(1,-1)`,
          width: rect[2] - rect[0],
          height: rect[3] - rect[1],
        };
    }
  }

  render() {
    this.container.classList.add(this.containerClassName);

    // Create an invisible polyline with the same points that acts as the
    // trigger for the popup.
    const {
      data: { rect, rotation, inkLists, borderStyle, popupRef },
    } = this;
    const { transform, width, height } = this.#getTransform(rotation, rect);

    const svgFactory = AnnotationElement._svgFactory;
    const svg = svgFactory.create(width, height, /* skipDimensions = */ true);
    const g = (this.#polylinesGroupElement = svgFactory.createElement("svg:g"));
    svg.append(g);
    // Ensure that the 'stroke-width' is always non-zero, since otherwise it
    // won't be possible to open/close the popup (note e.g. issue 11122).
    g.setAttribute("stroke-width", borderStyle.width || 1);
    g.setAttribute("stroke-linecap", "round");
    g.setAttribute("stroke-linejoin", "round");
    g.setAttribute("stroke-miterlimit", 10);
    g.setAttribute("stroke", "transparent");
    g.setAttribute("fill", "transparent");
    g.setAttribute("transform", transform);

    this.#setPolylines(inkLists);

    if (!popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    }

    this.container.append(svg);
    this._editOnDoubleClick();

    return this.container;
  }

  updateEdited(params) {
    super.updateEdited(params);
    const { thickness, points, rect } = params;
    const g = this.#polylinesGroupElement;
    if (thickness >= 0) {
      g.setAttribute("stroke-width", thickness || 1);
    }
    if (points) {
      this.#setPolylines(points);
    }
    if (rect) {
      const { transform, width, height } = this.#getTransform(
        this.data.rotation,
        rect
      );
      const root = g.parentElement;
      root.setAttribute("viewBox", `0 0 ${width} ${height}`);
      g.setAttribute("transform", transform);
    }
  }

  #setPolylines(inkLists) {
    this.#polylinesGroupElement.replaceChildren(
      ...inkLists.map(inkList => {
        const polyline = AnnotationElement._svgFactory.createElement(
          this.svgElementName
        );
        polyline.setAttribute("points", inkList.join(","));
        return polyline;
      })
    );
  }

  /** @returns {HTMLElement} */
  getElementsToTriggerPopup() {
    // The polylines can be replaced.
    return this.#polylinesGroupElement;
  }

  addHighlightArea() {
    this.container.classList.add("highlightArea");
  }
}

class HighlightAnnotationElement extends AnnotationElement {
  constructor(parameters) {
    super(parameters, {
      isRenderable: true,
      ignoreBorder: true,
      createQuadrilaterals: true,
    });
    this.annotationEditorType = AnnotationEditorType.HIGHLIGHT;
  }

  render(className = "highlightAnnotation", tagName = "mark") {
    const {
      data: { overlaidText, popupRef },
    } = this;
    if (!popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    }

    this.container.classList.add(className);
    this._editOnDoubleClick();

    if (overlaidText) {
      const mark = document.createElement(tagName);
      mark.classList.add("overlaidText");
      mark.textContent = overlaidText;
      this.container.append(mark);
    }

    return this.container;
  }
}

class UnderlineAnnotationElement extends HighlightAnnotationElement {
  render() {
    return super.render("underlineAnnotation", "u");
  }
}

class SquigglyAnnotationElement extends HighlightAnnotationElement {
  render() {
    return super.render("squigglyAnnotation", "u");
  }
}

class StrikeOutAnnotationElement extends HighlightAnnotationElement {
  render() {
    return super.render("strikeoutAnnotation", "s");
  }
}

class StampAnnotationElement extends AnnotationElement {
  constructor(parameters) {
    super(parameters, { isRenderable: true, ignoreBorder: true });
    this.annotationEditorType = AnnotationEditorType.STAMP;
  }

  render() {
    this.container.classList.add("stampAnnotation");
    this.container.setAttribute("role", "img");

    if (!this.data.popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    }
    this._editOnDoubleClick();

    return this.container;
  }
}

class FileAttachmentAnnotationElement extends AnnotationElement {
  #trigger = null;

  constructor(parameters) {
    super(parameters, { isRenderable: true });

    const { fileIds, file } = this.data;
    this.filename = file.filename;
    this.content = file.content;
    this.fileIds = fileIds;

    this.linkService.eventBus?.dispatch("fileattachmentannotation", {
      source: this,
      attachmentIds: fileIds,
      ...file,
    });
  }

  render() {
    this.container.classList.add("fileAttachmentAnnotation");

    const { container, data } = this;
    let trigger;
    if (data.hasAppearance || data.fillAlpha === 0) {
      trigger = document.createElement("div");
    } else {
      // Unfortunately it seems that it's not clearly specified exactly what
      // names are actually valid, since Table 184 contains:
      //   Conforming readers shall provide predefined icon appearances for at
      //   least the following standard names: GraphPushPin, PaperclipTag.
      //   Additional names may be supported as well. Default value: PushPin.
      trigger = document.createElement("img");
      trigger.src = `${this.imageResourcesPath}annotation-${
        /paperclip/i.test(data.name) ? "paperclip" : "pushpin"
      }.svg`;

      if (data.fillAlpha && data.fillAlpha < 1) {
        trigger.style = `filter: opacity(${Math.round(
          data.fillAlpha * 100
        )}%);`;

        if (typeof PDFJSDev !== "undefined" && PDFJSDev.test("TESTING")) {
          this.container.classList.add("hasFillAlpha");
        }
      }
    }
    trigger.addEventListener("dblclick", this.#download.bind(this));
    this.#trigger = trigger;

    const { isMac } = FeatureTest.platform;
    container.addEventListener("keydown", evt => {
      if (evt.key === "Enter" && (isMac ? evt.metaKey : evt.ctrlKey)) {
        this.#download(evt);
      }
    });

    if (!data.popupRef && this.hasPopupData) {
      this.hasOwnCommentButton = true;
      this._createPopup();
    } else {
      trigger.classList.add("popupTriggerArea");
    }

    container.append(trigger);
    return container;
  }

  getElementsToTriggerPopup() {
    return this.#trigger;
  }

  addHighlightArea() {
    this.container.classList.add("highlightArea");
  }

  /**
   * Download the file attachment associated with this annotation.
   * @param {Event} event - The DOM event which triggered the download.
   */
  async #download(event) {
    if (!this._isUserActivation(event)) {
      return;
    }
    const { fileIds, filename, content: fallbackContent } = this;
    /** @type {CatalogAttachmentContent} */
    const content =
      (await this.linkService.getAttachmentContent(fileIds)) || fallbackContent;

    if (content) {
      this.downloadManager?.openOrDownloadData(content, filename);
    }
  }
}

class MediaAnnotationElement extends AnnotationElement {
  #abortController = new AbortController();

  #contentUrl = null;

  #media = null;

  constructor(parameters) {
    super(parameters, { isRenderable: !!parameters.data.richMedia });
  }

  render() {
    this.container.classList.add("mediaAnnotation");

    const { filename } = this.data.richMedia;

    // The annotation's appearance (a poster image) is painted on the canvas;
    // overlay a play button that loads the embedded media on demand.
    const button = document.createElement("button");
    button.className = "mediaPlayButton";
    button.type = "button";
    button.title = button.ariaLabel = filename;
    button.addEventListener("click", () => this.#load(button), {
      signal: this.#abortController.signal,
    });

    this.container.append(button);
    return this.container;
  }

  async #load(button) {
    const { fileIds, filename, contentType } = this.data.richMedia;
    button.disabled = true;

    let content;
    try {
      content = await this.linkService.getAttachmentContent(fileIds);
    } catch {
      // Leave the play button in place so the load can be retried.
      return;
    } finally {
      button.disabled = false;
    }
    if (!content || !button.isConnected) {
      return;
    }

    const { signal } = this.#abortController;
    const blob = new Blob([content], { type: contentType });
    // Blob clears types containing characters outside U+0020-U+007E.
    if (!/^(?:video|audio)\//.test(blob.type)) {
      return;
    }
    const url = URL.createObjectURL(blob);
    this.#contentUrl = url;
    const isAudio = blob.type.startsWith("audio/");
    const media = document.createElement(isAudio ? "audio" : "video");
    this.#media = media;
    media.className = "mediaContent";
    this._setBackgroundColor(media);
    media.src = url;
    media.title = filename;
    media.controls = true;
    media.autoplay = true;
    media.tabIndex = 0;
    if (isAudio) {
      // An `<audio>` element's controls would otherwise always be visible;
      // only show them while the section is hovered or focused.
      let hovered = false;
      let focused = false;
      const updateControls = () => {
        media.controls = hovered || focused;
      };
      this.container.addEventListener(
        "pointerenter",
        () => {
          hovered = true;
          updateControls();
        },
        { signal }
      );
      this.container.addEventListener(
        "pointerleave",
        () => {
          hovered = false;
          updateControls();
        },
        { signal }
      );
      this.container.addEventListener(
        "focusin",
        () => {
          focused = true;
          updateControls();
        },
        { signal }
      );
      this.container.addEventListener(
        "focusout",
        () => {
          focused = false;
          updateControls();
        },
        { signal }
      );
    }
    // Release the object URL once the browser no longer needs the source.
    media.addEventListener("emptied", () => this.#revokeContentUrl(url), {
      once: true,
      signal,
    });

    button.replaceWith(media);
    media.play().catch(noopFn);
  }

  #revokeContentUrl(url = this.#contentUrl) {
    if (url && url === this.#contentUrl) {
      URL.revokeObjectURL(url);
      this.#contentUrl = null;
    }
  }

  destroy() {
    // Aborting also removes the `emptied` listener below, so revoke the object
    // URL explicitly rather than relying on the teardown triggering it.
    this.#abortController.abort();
    if (this.#media) {
      this.#media.pause();
      this.#media.removeAttribute("src");
      this.#media.load();
      this.#media = null;
    }
    this.#revokeContentUrl();
  }
}

/**
 * @typedef {object} AnnotationLayerParameters
 * @property {PageViewport} viewport
 * @property {HTMLDivElement} div
 * @property {Array} annotations
 * @property {PDFPageProxy} page
 * @property {PDFLinkService} linkService
 * @property {BaseDownloadManager} [downloadManager]
 * @property {AnnotationStorage} [annotationStorage]
 * @property {string} [imageResourcesPath] - Path for image resources, mainly
 *   for annotation icons. Include trailing slash.
 * @property {boolean} renderForms
 * @property {boolean} [enableAnnotationEditing] - Allow editing existing
 *   annotations. The default value is `true`.
 * @property {boolean} [enableScripting] - Enable embedded script execution.
 * @property {boolean} [hasJSActions] - Some fields have JS actions.
 *   The default value is `false`.
 * @property {Map<string, Array<object>> | null} [fieldObjects]
 * @property {Map<string, HTMLCanvasElement>} [annotationCanvasMap]
 * @property {TextAccessibilityManager} [accessibilityManager]
 * @property {AnnotationEditorUIManager} [annotationEditorUIManager]
 * @property {StructTreeLayerBuilder} [structTreeLayer]
 * @property {OptionalContentConfig} [optionalContentConfig]
 */

/**
 * Manage the layer containing all the annotations.
 */
class AnnotationLayer {
  #accessibilityManager = null;

  #annotationCanvasMap = null;

  #annotationStorage = null;

  #abortController = new AbortController();

  #editableAnnotations = new Map();

  #structTreeLayer = null;

  #linkService = null;

  #elements = [];

  #popups = [];

  #enableScripting = false;

  #hasAriaAttributesFromStructTree = false;

  zIndex = 0;

  constructor({
    div,
    accessibilityManager,
    annotationCanvasMap,
    annotationEditorUIManager,
    page,
    viewport,
    structTreeLayer,
    commentManager,
    linkService,
    annotationStorage,
  }) {
    this.div = div;
    this.#accessibilityManager = accessibilityManager;
    this.#annotationCanvasMap = annotationCanvasMap;
    this.#structTreeLayer = structTreeLayer || null;
    this.#linkService = linkService || null;
    this.#annotationStorage = annotationStorage || new AnnotationStorage();
    this.page = page;
    this.viewport = viewport;
    this._annotationEditorUIManager = annotationEditorUIManager;
    this._commentManager = commentManager || null;

    if (typeof PDFJSDev !== "undefined" && PDFJSDev.test("TESTING")) {
      // For testing purposes.
      Object.defineProperty(this, "showPopups", {
        value: async () => {
          for (const show of this.popupShow) {
            await show();
          }
        },
      });
      this.popupShow = [];
    }
  }

  hasEditableAnnotations() {
    return this.#editableAnnotations.size > 0;
  }

  /**
   * Render a new annotation layer with all annotation elements.
   * @param {AnnotationLayerParameters} params
   * @memberof AnnotationLayer
   */
  async render(params) {
    const { annotations, optionalContentConfig } = params;
    const layer = this.div;
    setLayerDimensions(layer, this.viewport);

    this.#enableScripting = params.enableScripting === true;
    const popupToElements = new Map();
    const popupAnnotations = [];
    const elementParams = {
      data: null,
      layer,
      linkService: this.#linkService,
      downloadManager: params.downloadManager,
      imageResourcesPath: params.imageResourcesPath || "",
      renderForms: params.renderForms !== false,
      annotationStorage: this.#annotationStorage,
      enableComment: params.enableComment === true,
      enableAnnotationEditing: params.enableAnnotationEditing !== false,
      enableScripting: this.#enableScripting,
      hasJSActions: params.hasJSActions,
      fieldObjects: params.fieldObjects,
      parent: this,
      elements: null,
    };

    for (const data of annotations) {
      if (data.noHTML) {
        continue;
      }
      const isPopupAnnotation = data.annotationType === AnnotationType.POPUP;
      if (!isPopupAnnotation) {
        if (data.rect[2] === data.rect[0] || data.rect[3] === data.rect[1]) {
          continue; // Ignore empty annotations.
        }
      } else {
        const elements = popupToElements.get(data.id);
        if (!elements) {
          // Ignore popup annotations without a corresponding annotation.
          continue;
        }
        if (!this._commentManager) {
          popupAnnotations.push(data);
          continue;
        }
        elementParams.elements = elements;
      }
      elementParams.data = data;
      const element = AnnotationElementFactory.create(elementParams);

      if (!element.isRenderable) {
        continue;
      }

      if (!isPopupAnnotation) {
        this.#elements.push(element);

        if (data.popupRef) {
          popupToElements
            .getOrInsertComputed(data.popupRef, makeArr)
            .push(element);
        }
      }

      const rendered = element.render();
      const stored = element.annotationStorage.getRawValue(data.id);
      if (stored?.noView ?? data.hidden) {
        rendered.style.visibility = "hidden";
      }
      element.updateOC(optionalContentConfig);

      if (element._isEditable) {
        this.#editableAnnotations.set(element.data.id, element);
        this._annotationEditorUIManager?.renderAnnotationElement(element);
      }
    }

    for (const data of popupAnnotations) {
      elementParams.elements = popupToElements.get(data.id);
      elementParams.data = data;
      const element = AnnotationElementFactory.create(elementParams);
      if (!element.isRenderable) {
        continue;
      }
      const rendered = element.render();
      element.contentElement.id = `${AnnotationPrefix}${data.id}`;
      if (data.hidden) {
        rendered.style.visibility = "hidden";
      }
      this.#popups.push(element);
    }

    await this.#addElementsToDOM();

    this.#setAnnotationCanvasMap();
    this.#forwardPointerEvents();
  }

  /**
   * The text under a highlight, an underline, etc. has to be selectable, hence
   * these annotations let the pointer events through, and get them from here.
   */
  #forwardPointerEvents() {
    const pageDiv = this.div.parentElement;
    const elements = this.#elements
      .filter(({ data }) => TEXT_MARKUP_TYPES.has(data.annotationType))
      .sort((a, b) => a.container.style.zIndex - b.container.style.zIndex);
    if (!pageDiv || elements.length === 0) {
      return;
    }
    for (const { container } of elements) {
      container.style.pointerEvents = "none";
    }
    const findElement = ({ target, clientX, clientY }) => {
      if (!pageDiv.contains(elements[0].container)) {
        // The layer has been removed without calling `destroy`.
        this.#abortController.abort();
        return undefined;
      }
      if (
        this.div.hidden ||
        this.div.classList.contains("disabled") ||
        target.closest(".annotationLayer, .annotationEditorLayer")
      ) {
        return undefined; // Disabled, or something is above the text.
      }
      const { x, y, width, height } = this.div.getBoundingClientRect();
      const viewport = this.viewport.clone({ dontFlip: false });
      const [pdfX, pdfY] = viewport.convertToPdfPoint(
        ((clientX - x) / width) * viewport.width,
        ((clientY - y) / height) * viewport.height
      );
      return elements.findLast(({ container: { hidden, style }, data }) => {
        if (hidden || style.visibility === "hidden") {
          return false;
        }
        const { quadPoints, rect } = data;
        const quads = quadPoints ?? [0, 0, rect[2], rect[3], rect[0], rect[1]];
        for (let i = 2, ii = quads.length; i < ii; i += 8) {
          const [right, top, left, bottom] = quads.slice(i, i + 4);
          if (pdfX >= left && pdfX <= right && pdfY >= bottom && pdfY <= top) {
            return true;
          }
        }
        return false;
      });
    };

    const { signal } = this.#abortController;
    let hovered;
    const hover = element => {
      if (element !== hovered) {
        hovered?.container.dispatchEvent(new Event("pointerleave"));
        hovered?.container.classList.remove("hovered");
        element?.container.dispatchEvent(new Event("pointerenter"));
        element?.container.classList.add("hovered");
        hovered = element;
      }
    };
    pageDiv.addEventListener(
      "pointermove",
      event => {
        if (event.buttons === 0) {
          hover(findElement(event));
        }
      },
      { signal }
    );
    pageDiv.addEventListener("pointerleave", () => hover(), { signal });
    for (const type of ["click", "dblclick"]) {
      pageDiv.addEventListener(
        type,
        event => {
          // Selecting some text isn't a click on the annotation.
          if (type === "dblclick" || document.getSelection().isCollapsed) {
            findElement(event)?.container.dispatchEvent(new Event(type));
          }
        },
        { signal }
      );
    }
  }

  async #addElementsToDOM() {
    if (this.#elements.length === 0) {
      return;
    }
    // Clear the existing annotations in order to make sure comment buttons
    // don't have a parent any longer.
    this.div.replaceChildren();

    const promises = [];
    if (!this.#hasAriaAttributesFromStructTree) {
      this.#hasAriaAttributesFromStructTree = true;
      for (const {
        contentElement,
        data: { hidden, id, oc },
      } of this.#elements) {
        const annotationId = (contentElement.id = `${AnnotationPrefix}${id}`);
        // An unbound link has no <a>, hidden links aren't exposed, and
        // optional-content visibility can change after this one-time setup.
        // Keep the structure-tree Link fallback in all three cases; a visible
        // optional-content link can therefore remain duplicated, matching the
        // pre-existing behavior.
        const enableLinkOwnership =
          contentElement.localName === "a" && !hidden && !oc;
        promises.push(
          this.#structTreeLayer
            ?.getAriaAttributes(annotationId, { enableLinkOwnership })
            .then(ariaAttributes => {
              if (ariaAttributes) {
                for (const [key, value] of ariaAttributes) {
                  contentElement.setAttribute(key, value);
                }
              }
            })
        );
      }
    }
    this.#elements.sort(
      (
        {
          data: {
            rect: [a0, a1, a2, a3],
          },
        },
        {
          data: {
            rect: [b0, b1, b2, b3],
          },
        }
      ) => {
        // We are in page coordinates, which has the origin at the
        // bottom left.
        if (a0 === a2 && a1 === a3) {
          return +1;
        }

        if (b0 === b2 && b1 === b3) {
          return -1;
        }

        const top1 = a3;
        const bot1 = a1;
        const mid1 = (a1 + a3) / 2;

        const top2 = b3;
        const bot2 = b1;
        const mid2 = (b1 + b3) / 2;

        if (mid1 >= top2 && mid2 <= bot1) {
          return -1;
        }

        if (mid2 >= top1 && mid1 <= bot2) {
          return +1;
        }

        const centerX1 = (a0 + a2) / 2;
        const centerX2 = (b0 + b2) / 2;

        return centerX1 - centerX2;
      }
    );

    const fragment = document.createDocumentFragment();
    for (const element of this.#elements) {
      fragment.append(element.container);
      if (this._commentManager) {
        (
          element.extraPopupElement?.popup || element.popup
        )?.renderCommentButton();
      } else if (element.extraPopupElement) {
        const { extraPopupElement } = element;
        fragment.append(
          extraPopupElement.popup
            ? extraPopupElement.container
            : extraPopupElement.render()
        );
      }
    }
    for (const { container, elements } of this.#popups) {
      elements.at(-1).container.after(container);
    }
    this.div.append(fragment);
    if (this._commentManager) {
      const element = this.#elements.find(
        e => e.popup?.open && e.hasCommentButton
      );
      if (element) {
        this._commentManager.openPopup?.(element.popup);
      }
    }
    await Promise.all(promises);
    if (this.#accessibilityManager) {
      const annotationIds = await this.#structTreeLayer?.getAnnotationIds();
      for (const { contentElement } of this.#elements) {
        if (annotationIds?.has(contentElement.id)) {
          // The structure tree already positions this annotation.
          continue;
        }
        this.#accessibilityManager.addPointerInTextLayer(
          contentElement,
          /* isRemovable = */ false
        );
      }
    }
  }

  /**
   * Add link annotations to the annotation layer.
   * @param {Array<object>} annotations
   */
  async addLinkAnnotations(annotations) {
    const elementParams = {
      data: null,
      layer: this.div,
      linkService: this.#linkService,
      enableScripting: this.#enableScripting,
      parent: this,
    };
    for (const data of annotations) {
      data.borderStyle ||= AnnotationLayer._defaultBorderStyle;

      elementParams.data = data;
      const element = AnnotationElementFactory.create(elementParams);

      if (!element.isRenderable) {
        continue;
      }
      element.render();
      element.contentElement.id = `${AnnotationPrefix}${data.id}`;
      this.#elements.push(element);
    }
    await this.#addElementsToDOM();
  }

  /**
   * Update the annotation elements on existing annotation layer.
   * @param {AnnotationLayerParameters} viewport
   * @memberof AnnotationLayer
   */
  update({ viewport, optionalContentConfig }) {
    const layer = this.div;
    this.viewport = viewport;
    setLayerDimensions(layer, { rotation: viewport.rotation });

    for (const element of this.#elements) {
      element.updateOC(optionalContentConfig);
    }
    this.#setAnnotationCanvasMap();
    layer.hidden = false;
  }

  destroy() {
    this.#abortController.abort();
    for (const element of this.#elements) {
      element.destroy?.();
      this.#accessibilityManager?.removePointerInTextLayer(
        element.contentElement
      );
    }
    this.#elements.length = 0;
    this.#popups.length = 0;
    this.#editableAnnotations.clear();
    this.div.replaceChildren();
  }

  #setAnnotationCanvasMap() {
    if (!this.#annotationCanvasMap) {
      return;
    }
    const layer = this.div;
    for (const [id, canvas] of this.#annotationCanvasMap) {
      const element = layer.querySelector(`[data-annotation-id="${id}"]`);
      if (!element) {
        continue;
      }
      if (Array.isArray(canvas)) {
        for (const cvs of canvas) {
          cvs.className = "annotationContent";
          cvs.ariaHidden = true;
        }
      } else {
        canvas.className = "annotationContent";
        canvas.ariaHidden = true;
      }
      const toRemove = [];
      for (const child of element.children) {
        if (child.nodeName === "CANVAS") {
          toRemove.push(child);
        }
      }
      for (const child of toRemove) {
        child.remove();
      }
      const firstCanvas = Array.isArray(canvas) ? canvas[0] : canvas;
      const { firstChild } = element;
      if (!firstChild) {
        element.append(firstCanvas);
      } else if (!firstChild.classList.contains("annotationContent")) {
        firstChild.before(firstCanvas);
      } else {
        firstChild.after(firstCanvas);
      }
      if (Array.isArray(canvas)) {
        let lastCanvas = firstCanvas;
        for (let i = 1, ii = canvas.length; i < ii; i++) {
          lastCanvas.after(canvas[i]);
          lastCanvas = canvas[i];
        }
      }
      // Drop only the entries we inserted; keep ones whose element isn't in the
      // DOM yet so a later refresh can still pick them up instead of losing
      // them.
      this.#annotationCanvasMap.delete(id);

      const editableAnnotation = this.#editableAnnotations.get(id);
      if (!editableAnnotation) {
        continue;
      }
      if (editableAnnotation._hasNoCanvas) {
        // The canvas wasn't available when the annotation was created.
        this._annotationEditorUIManager?.setMissingCanvas(
          id,
          element.id,
          canvas
        );
        editableAnnotation._hasNoCanvas = false;
      } else {
        editableAnnotation.canvas = canvas;
      }
    }
  }

  // Move any pending annotation canvases (e.g. higher-resolution ones rendered
  // by the detail view) into their elements.
  refreshCanvases() {
    this.#setAnnotationCanvasMap();
  }

  getEditableAnnotations() {
    return this.#editableAnnotations.values();
  }

  getEditableAnnotation(id) {
    return this.#editableAnnotations.get(id);
  }

  /**
   * Show the comment popup of the annotation with the given id.
   * @param {string} id
   * @private
   */
  _showComment(id) {
    const element = this.#elements.find(el => el.data.id === id);
    (element?.extraPopupElement?.popup || element?.popup)?.showComment();
  }

  addFakeAnnotation(editor) {
    const { div } = this;
    const { id, rotation } = editor;
    const element = new EditorAnnotationElement({
      data: {
        id,
        rect: editor.getPDFRect(),
        rotation,
      },
      editor,
      layer: div,
      parent: this,
      enableComment: !!this._commentManager,
      linkService: this.#linkService,
      annotationStorage: this.#annotationStorage,
    });
    element.render();
    element.contentElement.id = `${AnnotationPrefix}${id}`;
    element.createOrUpdatePopup();
    this.#elements.push(element);
    return element;
  }

  removeAnnotation(id) {
    const index = this.#elements.findIndex(el => el.data.id === id);
    if (index < 0) {
      return;
    }
    const [element] = this.#elements.splice(index, 1);
    this.#accessibilityManager?.removePointerInTextLayer(
      element.contentElement
    );
  }

  updateFakeAnnotations(editors) {
    if (editors.length === 0) {
      return;
    }
    for (const editor of editors) {
      editor.updateFakeAnnotationElement(this);
    }
    this.#addElementsToDOM();
  }

  togglePointerEvents(enabled = false) {
    this.div.classList.toggle("disabled", !enabled);
  }

  /**
   * @private
   */
  static get _defaultBorderStyle() {
    return shadow(
      this,
      "_defaultBorderStyle",
      Object.freeze({
        width: 1,
        rawWidth: 1,
        style: AnnotationBorderStyleType.SOLID,
        dashArray: [3],
        horizontalCornerRadius: 0,
        verticalCornerRadius: 0,
      })
    );
  }
}

export {
  AnnotationLayer,
  FreeTextAnnotationElement,
  HighlightAnnotationElement,
  InkAnnotationElement,
  StampAnnotationElement,
};
