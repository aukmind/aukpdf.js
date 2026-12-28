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

import {
  AnnotationEditorParamsType,
  AnnotationEditorType,
  shadow,
  Util,
} from "../../shared/util.js";
import { DrawingEditor, DrawingOptions } from "./draw.js";
import { InkDrawOutline, InkDrawOutliner } from "./drawers/inkdraw.js";
import { AnnotationEditor } from "./editor.js";
import { BasicColorPicker } from "./color_picker.js";
import { InkAnnotationElement } from "../annotation_layer.js";
import { InternalParamsType } from "../../shared/internal_params.js";

class InkDrawingOptions extends DrawingOptions {
  constructor(viewerParameters) {
    super();
    this._viewParameters = viewerParameters;

    super.updateProperties({
      fill: "none",
      stroke: AnnotationEditor._defaultLineColor,
      "stroke-opacity": 1,
      "stroke-width": 1,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "stroke-miterlimit": 10,
      shape: "freehand",
    });
  }

  updateSVGProperty(name, value) {
    if (name === "shape") {
      return;
    }
    if (name === "stroke-width") {
      value ??= this["stroke-width"];
      value *= this._viewParameters.realScale;
    }
    super.updateSVGProperty(name, value);
  }

  clone(viewParameters = this._viewParameters) {
    const clone = new InkDrawingOptions(viewParameters);
    clone.updateAll(this);
    return clone;
  }
}

/**
 * Basic draw editor in order to generate an Ink annotation.
 */
class InkEditor extends DrawingEditor {
  #points = null;

  #erased = false;

  #hasBeenErased = false;

  static _type = "ink";

  static _editorType = AnnotationEditorType.INK;

  static _defaultDrawingOptions = null;

  constructor(params) {
    super({ ...params, name: "inkEditor" });
    this._willKeepAspectRatio = true;
    this.defaultL10nId = "pdfjs-editor-ink-editor";
  }

  /** @inheritdoc */
  static initialize(l10n, uiManager) {
    AnnotationEditor.initialize(l10n, uiManager);
    this._defaultDrawingOptions = new InkDrawingOptions(
      uiManager.viewParameters
    );
  }

  /** @inheritdoc */
  static getDefaultDrawingOptions(options, uiManager) {
    const clone = this._defaultDrawingOptions.clone(uiManager.viewParameters);
    clone.updateProperties(options);
    return clone;
  }

  /** @inheritdoc */
  get erasable() {
    return true;
  }

  /** @inheritdoc */
  static get supportMultipleDrawings() {
    return true;
  }

  /** @inheritdoc */
  static get typesMap() {
    return shadow(
      this,
      "typesMap",
      new Map([
        [AnnotationEditorParamsType.INK_THICKNESS, "stroke-width"],
        [AnnotationEditorParamsType.INK_COLOR, "stroke"],
        [AnnotationEditorParamsType.INK_OPACITY, "stroke-opacity"],
        [InternalParamsType.INK_SHAPE, "shape"],
      ])
    );
  }

  /** @inheritdoc */
  static createDrawerInstance({
    x,
    y,
    box: [, , width, height],
    rotation,
    parent,
    timeStamp,
  }) {
    return new InkDrawOutliner(
      x,
      y,
      width,
      height,
      rotation,
      this._defaultDrawingOptions["stroke-width"],
      timeStamp,
      this._shape,
      parent.scale
    );
  }

  /** @inheritdoc */
  static get _shape() {
    return this._defaultDrawingOptions.shape;
  }

  /** @inheritdoc */
  get propertiesToUpdate() {
    // The shape is only for the next drawings.
    return super.propertiesToUpdate.filter(
      ([type]) => type !== InternalParamsType.INK_SHAPE
    );
  }

  /** @inheritdoc */
  static deserializeDraw(
    pageX,
    pageY,
    pageWidth,
    pageHeight,
    innerMargin,
    data
  ) {
    return InkDrawOutline.deserialize(
      pageX,
      pageY,
      pageWidth,
      pageHeight,
      innerMargin,
      data
    );
  }

  /** @inheritdoc */
  static async deserialize(data, parent, uiManager) {
    let initialData = null;
    if (data instanceof InkAnnotationElement) {
      const {
        data: {
          inkLists,
          rect,
          rotation,
          id,
          color,
          opacity,
          borderStyle: { rawWidth: thickness },
          popupRef,
          richText,
          titleObj,
          contentsObj,
          creationDate,
          modificationDate,
        },
        parent: {
          page: { pageNumber },
        },
      } = data;
      initialData = data = {
        annotationType: AnnotationEditorType.INK,
        color: Array.from(color),
        thickness,
        opacity,
        paths: { points: inkLists },
        boxes: null,
        pageIndex: pageNumber - 1,
        rect: rect.slice(0),
        rotation,
        annotationElementId: id,
        id,
        deleted: false,
        popupRef,
        richText,
        titleObj,
        comment: contentsObj?.str || null,
        creationDate,
        modificationDate,
      };
    }

    const editor = await super.deserialize(data, parent, uiManager);
    editor._initialData = initialData;
    if (data.comment) {
      editor.setCommentData(data);
    }

    return editor;
  }

  /** @inheritdoc */
  get toolbarButtons() {
    this._colorPicker ||= new BasicColorPicker(this);
    return [["colorPicker", this._colorPicker]];
  }

  get colorType() {
    return AnnotationEditorParamsType.INK_COLOR;
  }

  get colorAndOpacityType() {
    return AnnotationEditorParamsType.INK_COLOR_AND_OPACITY;
  }

  get opacityType() {
    return AnnotationEditorParamsType.INK_OPACITY;
  }

  /** @inheritdoc */
  updateParams(type, value) {
    if (type === AnnotationEditorParamsType.INK_COLOR_AND_OPACITY) {
      this._updateColorAndOpacity(value.color, value.opacity);
      return;
    }
    super.updateParams(type, value);
  }

  /** @inheritdoc */
  static updateDefaultParams(type, value) {
    if (type === AnnotationEditorParamsType.INK_COLOR_AND_OPACITY) {
      super.updateDefaultParams(
        AnnotationEditorParamsType.INK_COLOR,
        value.color
      );
      super.updateDefaultParams(
        AnnotationEditorParamsType.INK_OPACITY,
        value.opacity
      );
      return;
    }
    super.updateDefaultParams(type, value);
  }

  get color() {
    return this._drawingOptions.stroke;
  }

  get opacity() {
    return this._drawingOptions["stroke-opacity"];
  }

  /** @inheritdoc */
  onScaleChanging() {
    if (!this.parent) {
      return;
    }
    super.onScaleChanging();
    const { _drawId, _drawingOptions, parent } = this;
    _drawingOptions.updateSVGProperty("stroke-width");
    parent.drawLayer.updateProperties(
      _drawId,
      _drawingOptions.toSVGProperties()
    );
  }

  static onScaleChangingWhenDrawing() {
    const parent = this._currentParent;
    if (!parent) {
      return;
    }
    super.onScaleChangingWhenDrawing();
    this._updateDrawingOptions({
      "stroke-width": this._defaultDrawingOptions["stroke-width"],
    });
  }

  /** @inheritdoc */
  createDrawingOptions({ color, thickness, opacity }) {
    this._drawingOptions = InkEditor.getDefaultDrawingOptions(
      {
        stroke: Util.makeHexColor(...color),
        "stroke-width": thickness,
        "stroke-opacity": opacity,
      },
      this._uiManager
    );
  }

  /** @inheritdoc */
  serialize(isForCopying = false) {
    if (this.isEmpty()) {
      return null;
    }

    if (this.deleted) {
      return this.serializeDeleted();
    }

    const { lines, points } = this.serializeDraw(isForCopying);
    const {
      _drawingOptions: {
        stroke,
        "stroke-opacity": opacity,
        "stroke-width": thickness,
      },
    } = this;
    const serialized = Object.assign(super.serialize(isForCopying), {
      color: AnnotationEditor._colorManager.convert(stroke),
      opacity,
      thickness,
      paths: {
        lines,
        points,
      },
    });
    this.addComment(serialized);

    if (isForCopying) {
      serialized.isCopy = true;
      return serialized;
    }

    if (this.annotationElementId && !this.#hasElementChanged(serialized)) {
      return null;
    }

    serialized.id = this.annotationElementId;
    return serialized;
  }

  #hasElementChanged(serialized) {
    const { color, thickness, opacity, pageIndex } = this._initialData;
    return (
      this.hasEditedComment ||
      this._hasBeenMoved ||
      this._hasBeenResized ||
      this.#hasBeenErased ||
      serialized.color.some((c, i) => c !== color[i]) ||
      serialized.thickness !== thickness ||
      serialized.opacity !== opacity ||
      serialized.pageIndex !== pageIndex
    );
  }

  /** @inheritdoc */
  renderAnnotationElement(annotation) {
    if (this.deleted) {
      annotation.hide();
      return null;
    }
    const { points, rect } = this.serializeDraw(/* isForCopying = */ false);
    annotation.updateEdited({
      rect,
      thickness: this._drawingOptions["stroke-width"],
      points,
      popup: this.comment,
    });

    return null;
  }

  /** @inheritdoc */
  erase(x, y, radius) {
    this.#points ||= this.serializeDraw(/* isForCopying = */ false).points;
    radius += this._drawingOptions["stroke-width"] / 2;

    const newPaths = [];
    let modified = false;

    for (const path of this.#points) {
      const isOutside = Math.hypot(path[0] - x, path[1] - y) >= radius;
      if (path.length === 2) {
        if (isOutside) {
          newPaths.push(path);
        } else {
          modified = true;
        }
        continue;
      }

      let newPath = isOutside ? [path[0], path[1]] : [];
      const flush = () => {
        if (newPath.length > 0) {
          newPaths.push(new Float32Array(newPath));
        }
        newPath = [];
      };
      for (let i = 2; i < path.length; i += 2) {
        const px = path[i - 2];
        const py = path[i - 1];
        const dx = path[i] - px;
        const dy = path[i + 1] - py;
        // The points can be far from each other, hence the segments must be cut
        // where they cross the eraser.
        const [t0, t1] = InkEditor.#intersect(px - x, py - y, dx, dy, radius);
        if (t0 >= t1) {
          newPath.push(path[i], path[i + 1]);
          continue;
        }
        modified = true;
        if (t0 > 0) {
          newPath.push(px + t0 * dx, py + t0 * dy);
        }
        flush();
        if (t1 < 1) {
          newPath.push(px + t1 * dx, py + t1 * dy, path[i], path[i + 1]);
        }
      }
      flush();
    }

    if (modified) {
      this.#points = newPaths;
      this.#erased = true;
      this.#updatePath(newPaths.length ? this.#deserializePoints() : null);
    }
  }

  #updatePath(drawOutlines) {
    this.parent?.drawLayer.updateProperties(this._drawId, {
      path: { d: drawOutlines?.toSVGPath() || "" },
    });
  }

  /**
   * Get the part of the segment P + t * D, 0 <= t <= 1, which is in the disc
   * centered on the origin.
   */
  static #intersect(px, py, dx, dy, radius) {
    const a = dx * dx + dy * dy;
    const c = px * px + py * py - radius * radius;
    if (a === 0) {
      return c < 0 ? [0, 1] : [0, 0];
    }
    const b = px * dx + py * dy;
    const delta = b * b - a * c;
    if (delta <= 0) {
      return [0, 0];
    }
    const root = Math.sqrt(delta);
    return [Math.max(0, (-b - root) / a), Math.min(1, (-b + root) / a)];
  }

  /** @inheritdoc */
  endErase(isAborted) {
    const points = this.#points;
    const isErased = this.#erased;
    this.#points = null;
    this.#erased = false;
    if (!isErased) {
      return null;
    }
    if (isAborted) {
      this.#updatePath(this._drawOutlines);
      return null;
    }

    const { _uiManager: uiManager } = this;
    if (points.length === 0) {
      const cmd = () => {
        if (!this.parent && this.annotationElementId) {
          // Without a layer, nothing else remembers the deletion.
          uiManager.addDeletedAnnotationElement(this);
        }
        this.remove();
      };
      const undo = () => {
        if (uiManager.isDeletedAnnotationElement(this.annotationElementId)) {
          uiManager.removeDeletedAnnotationElement(this);
        }
        uiManager.rebuild(this);
      };
      cmd();
      return { cmd, undo };
    }

    const oldOutlines = this._drawOutlines;
    const newOutlines = this.#deserializePoints(points);
    const wasErased = this.#hasBeenErased;
    const cmd = () => {
      this.#hasBeenErased = true;
      this._replaceOutlines(newOutlines);
    };
    const undo = () => {
      this.#hasBeenErased = wasErased;
      this._replaceOutlines(oldOutlines);
    };
    cmd();
    return { cmd, undo };
  }

  #deserializePoints(points = this.#points) {
    return InkEditor.deserializeDraw(
      ...this.pageTranslation,
      ...this.pageDimensions,
      InkEditor._INNER_MARGIN,
      {
        paths: { points },
        rotation: this.rotation,
        thickness: this._drawingOptions["stroke-width"],
      }
    );
  }
}

export { InkDrawingOptions, InkEditor };
