/* Copyright 2025 Mozilla Foundation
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

// eslint-disable-next-line max-len
/** @typedef {import("./annotation_editor_layer.js").AnnotationEditorLayer} AnnotationEditorLayer */

import {
  ERASER_MODE,
  InternalParamsType,
} from "../../shared/internal_params.js";
import { noContextMenu, stopEvent } from "../dom_utils.js";
import { AnnotationEditor } from "./editor.js";
import { CurrentPointers } from "./tools.js";
import { MathClamp } from "../../shared/proposals.js";

/**
 * Tool to erase some parts of the drawings. It has no instance: as for the
 * drawings, a layer starts a session on pointerdown and ends it.
 */
class EraserEditor extends AnnotationEditor {
  static #currentAC = null;

  static #currentLayer = null;

  static #editors = null;

  // The last position of the eraser, in page coordinates.
  static #lastPoint = null;

  static #pointsCount = 0;

  static #thickness = 20;

  static _type = "eraser";

  static _editorType = ERASER_MODE;

  /** @inheritdoc */
  static get isDrawer() {
    return true;
  }

  static get supportMultipleDrawings() {
    return true;
  }

  /** @inheritdoc */
  static canCreateNewEmptyEditor() {
    return false;
  }

  /** @inheritdoc */
  static updateDefaultParams(type, value) {
    if (type === InternalParamsType.ERASER_THICKNESS) {
      this.#thickness = value;
    }
  }

  /** @inheritdoc */
  static get defaultPropertiesToUpdate() {
    return [[InternalParamsType.ERASER_THICKNESS, this.#thickness]];
  }

  static onScaleChangingWhenDrawing() {}

  /**
   * Show a circle around the pointer when it's over the layer.
   * @param {AnnotationEditorLayer} layer
   * @param {AbortSignal} signal - Removes the circle.
   */
  static addCursor({ div }, signal) {
    const cursor = document.createElement("div");
    cursor.className = "eraserCursor";
    cursor.hidden = true;
    div.append(cursor);
    signal.addEventListener("abort", () => cursor.remove(), { once: true });

    const move = ({ pointerType, offsetX, offsetY }) => {
      cursor.hidden =
        CurrentPointers.isInitializedAndDifferentPointerType(pointerType);
      const { style } = cursor;
      style.width = style.height = `${this.#thickness}px`;
      style.left = `${offsetX - this.#thickness / 2}px`;
      style.top = `${offsetY - this.#thickness / 2}px`;
    };
    div.addEventListener("pointerenter", move, { signal });
    div.addEventListener("pointermove", move, { signal });
    div.addEventListener("pointerleave", () => (cursor.hidden = true), {
      signal,
    });
  }

  static startDrawing(layer, uiManager, _isLTR, event) {
    const { pointerId, pointerType } = event;
    if (CurrentPointers.isInitializedAndDifferentPointerType(pointerType)) {
      return;
    }
    CurrentPointers.setPointer(pointerType, pointerId);

    this.#currentLayer = layer;
    this.#editors = Array.from(uiManager.getEditors(layer.pageIndex)).filter(
      editor => editor.erasable && editor.parent
    );
    this.#lastPoint = null;
    this.#pointsCount = 0;
    uiManager._editorUndoBar?.hide();

    const ac = (this.#currentAC = new AbortController());
    const signal = layer.combinedSignal(ac);
    window.addEventListener(
      "pointerup",
      e => {
        if (CurrentPointers.isSamePointerIdOrRemove(e.pointerId)) {
          this.#erase(e);
          layer.endDrawingSession();
        }
      },
      { signal }
    );
    window.addEventListener(
      "pointercancel",
      e => {
        // The coordinates of this event can be wrong.
        if (CurrentPointers.isSamePointerIdOrRemove(e.pointerId)) {
          layer.endDrawingSession();
        }
      },
      { signal }
    );
    window.addEventListener(
      "pointerdown",
      e => {
        if (CurrentPointers.isSamePointerType(e.pointerType)) {
          // A second finger just after the first one starts a pinch, see
          // InkDrawOutliner.isCancellable.
          layer.endDrawingSession(/* isAborted = */ this.#pointsCount <= 5);
        }
      },
      { capture: true, signal }
    );
    window.addEventListener("contextmenu", noContextMenu, { signal });
    layer.div.addEventListener(
      "pointermove",
      e => {
        if (!CurrentPointers.isSamePointerId(e.pointerId)) {
          return;
        }
        this.#erase(e);
        // We track the timestamp to know if the touchmove event is used to
        // erase.
        CurrentPointers.setTimeStamp(e.timeStamp);
        stopEvent(e);
      },
      { signal }
    );
    layer.div.addEventListener(
      "touchmove",
      e => {
        if (CurrentPointers.isSameTimeStamp(e.timeStamp)) {
          stopEvent(e);
        }
      },
      { signal }
    );

    this.#erase(event);
  }

  static endDrawing(isAborted) {
    const layer = this.#currentLayer;
    if (!layer) {
      return null;
    }
    this.#currentAC.abort();
    CurrentPointers.clearPointerIds();
    CurrentPointers.clearTimeStamp();

    const commands = this.#editors
      .map(editor => editor.endErase(isAborted))
      .filter(command => !!command);
    this.#currentAC = this.#currentLayer = this.#editors = null;

    if (commands.length > 0) {
      layer.addCommands({
        cmd: () => commands.forEach(({ cmd }) => cmd()),
        undo: () => commands.forEach(({ undo }) => undo()),
        mustExec: false,
      });
    }
    return null;
  }

  static #erase({ clientX, clientY }) {
    const { boundingClientRect: rect } = this.#currentLayer;
    // The viewport of the layer isn't flipped.
    const viewport = this.#currentLayer.viewport.clone();
    const ratio = viewport.width / rect.width;
    const [x, y] = viewport.convertToPdfPoint(
      (clientX - rect.x) * ratio,
      (clientY - rect.y) * ratio
    );
    const radius =
      ((this.#thickness / 2) * ratio) / (viewport.scale * viewport.userUnit);

    // Fill the gaps between the pointer events when the pointer moves quickly.
    const [fromX, fromY] = this.#lastPoint || [x, y];
    const steps =
      Math.ceil(Math.hypot(x - fromX, y - fromY) / (radius / 2)) || 1;
    for (let i = 1; i <= steps; i++) {
      this.#eraseAt(
        fromX + (i * (x - fromX)) / steps,
        fromY + (i * (y - fromY)) / steps,
        radius
      );
    }
    this.#lastPoint = [x, y];
    this.#pointsCount++;
  }

  static #eraseAt(x, y, radius) {
    for (const editor of this.#editors) {
      const [x1, y1, x2, y2] = editor.getPDFRect();
      const dx = x - MathClamp(x, x1, x2);
      const dy = y - MathClamp(y, y1, y2);
      if (Math.hypot(dx, dy) <= radius) {
        editor.erase(x, y, radius);
      }
    }
  }
}

export { EraserEditor };
