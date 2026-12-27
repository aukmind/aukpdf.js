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

import {
  AnnotationEditorParamsType,
  AnnotationEditorType,
} from "../../shared/util.js";
import { noContextMenu, stopEvent } from "../dom_utils.js";
import { AnnotationEditor } from "./editor.js";
import { CurrentPointers } from "./tools.js";
import { MathClamp } from "../../shared/proposals.js";

class EraserEditor extends AnnotationEditor {
  static #currentCursorAC = null;

  static #currentEraserAC = null;

  #erasableEditors = [];

  static _defaultThickness = 20;

  static _thickness;

  static _type = "eraser";

  static _editorType = AnnotationEditorType.ERASER;

  #cursor = null;

  #isErasing = false;

  #lastX = null;

  #lastY = null;

  constructor(params) {
    super({ ...params, name: "eraserEditor" });
    this.defaultL10nId = "pdfjs-editor-eraser-editor";
    EraserEditor._thickness =
      params.thickness ||
      EraserEditor._thickness ||
      EraserEditor._defaultThickness;
  }

  /** @inheritdoc */
  static initialize(l10n, uiManager) {
    AnnotationEditor.initialize(l10n, uiManager);
  }

  /** @inheritdoc */
  static updateDefaultParams(type, value) {
    switch (type) {
      case AnnotationEditorParamsType.ERASER_THICKNESS:
        EraserEditor._defaultThickness = value;
        EraserEditor._thickness = value;
        break;
    }
  }

  /** @inheritdoc */
  updateParams(type, value) {
    switch (type) {
      case AnnotationEditorParamsType.ERASER_THICKNESS:
        this.updateThickness(value);
        break;
    }
  }

  static get defaultPropertiesToUpdate() {
    return [
      [
        AnnotationEditorParamsType.ERASER_THICKNESS,
        EraserEditor._defaultThickness,
      ],
    ];
  }

  /** @inheritdoc */
  get propertiesToUpdate() {
    return [
      [
        AnnotationEditorParamsType.ERASER_THICKNESS,
        EraserEditor._thickness || EraserEditor._defaultThickness,
      ],
    ];
  }

  /** @inheritdoc */
  render() {
    if (this.div) {
      return this.div;
    }

    const div = super.render();
    this.fixAndSetPosition();
    this.enableEditing();
    return div;
  }

  /** Ensures EraserEditor spans the entire AnnotationEditorLayer */
  fixAndSetPosition() {
    this.x = 0;
    this.y = 0;
    this.width = 1;
    this.height = 1;

    const [parentWidth, parentHeight] = this.parentDimensions;
    this.setDims(parentWidth, parentHeight);

    return super.fixAndSetPosition(0);
  }

  /** @inheritdoc */
  enableEditing() {
    super.enableEditing();
    this.div?.classList.toggle("disabled", false);

    if (this.#cursor) {
      this.#cursor.remove();
      this.#cursor = null;
    }

    if (this.div) {
      this.div.style.pointerEvents = "auto";
      this.div.style.zIndex = "1000";

      this.#cursor = document.createElement("div");
      this.#cursor.className = "eraserCursor";
      this.#updateCursor();
      this.#cursor.style.display = "none";
      this.#cursor.style.pointerEvents = "none";
      this.div.append(this.#cursor);

      const ac = (EraserEditor.#currentCursorAC = new AbortController());
      const signal = this.parent.combinedSignal(ac);

      this.div.addEventListener("pointermove", this.#moveCursor.bind(this), {
        signal,
      });
      this.div.addEventListener(
        "pointerenter",
        this.#displayCursor.bind(this),
        { signal }
      );
      this.div.addEventListener("pointerleave", this.#hideCursor.bind(this), {
        signal,
      });
      this.div.addEventListener(
        "pointerdown",
        this.#startEraseSession.bind(this),
        { signal }
      );
    }
  }

  /** @inheritdoc */
  disableEditing() {
    super.disableEditing();
    this.div?.classList.toggle("disabled", true);

    this.#abortEraseSession();
    this.#abortCursor();
  }

  /** @inheritdoc */
  remove() {
    super.remove();

    this.#abortEraseSession();
    this.#abortCursor();
  }

  updateThickness(thickness) {
    const setThickness = th => {
      EraserEditor._thickness = th;
      this.#updateCursor();
    };

    const savedThickness = EraserEditor._thickness;

    this.addCommands({
      cmd: setThickness.bind(this, thickness),
      undo: setThickness.bind(this, savedThickness),
      post: this._uiManager.updateUI.bind(this._uiManager, this),
      mustExec: true,
      type: AnnotationEditorParamsType.ERASER_THICKNESS,
      overwriteIfSameType: true,
      keepUndo: true,
    });
  }

  isEmpty() {
    return true;
  }

  #startEraseSession(event) {
    if (event.button && event.button !== 0) {
      return;
    }

    this.#moveCursor(event);

    const { pointerId, pointerType, target } = event;
    if (CurrentPointers.isInitializedAndDifferentPointerType(pointerType)) {
      return;
    }
    CurrentPointers.setPointer(pointerType, pointerId);

    const ac = (EraserEditor.#currentEraserAC = new AbortController());
    const signal = this.parent.combinedSignal(ac);

    window.addEventListener(
      "pointerup",
      e => {
        if (CurrentPointers.isSamePointerIdOrRemove(e.pointerId)) {
          this.#endErase(e);
        }
      },
      { signal }
    );

    window.addEventListener(
      "pointercancel",
      e => {
        if (CurrentPointers.isSamePointerIdOrRemove(e.pointerId)) {
          this.#endErase(e);
        }
      },
      { signal }
    );

    window.addEventListener(
      "pointerdown",
      e => {
        if (!CurrentPointers.isSamePointerType(pointerType)) {
          return;
        }

        // Multi-pointer of same type (e.g., two fingers) -> stop erasing
        CurrentPointers.initializeAndAddPointerId(e.pointerId);
        if (this.#isErasing) {
          this.#endErase(null);
        }
      },
      { capture: true, passive: false, signal }
    );

    window.addEventListener("contextmenu", noContextMenu, { signal });

    target.addEventListener("pointermove", this.#onPointerMove.bind(this), {
      signal,
    });

    // Prevent touch scroll when the move is used for erasing
    target.addEventListener(
      "touchmove",
      e => {
        if (CurrentPointers.isSameTimeStamp(e.timeStamp)) {
          stopEvent(e);
        }
      },
      { signal }
    );

    this.#isErasing = true;
    this.#erasableEditors = this.#getErasableEditors();
    this.#lastX = this.#lastY = null;
    this.#erase(event.clientX, event.clientY);
    stopEvent(event);
  }

  #onPointerMove(event) {
    CurrentPointers.clearTimeStamp();

    if (!this.#isErasing) {
      return;
    }

    const { pointerId } = event;

    if (!CurrentPointers.isSamePointerId(pointerId)) {
      return;
    }
    if (CurrentPointers.isUsingMultiplePointers()) {
      // The user is using multiple fingers and the first one is moving.
      this.#endErase(event);
      return;
    }

    this.#erase(event.clientX, event.clientY);

    // We track the timestamp to know if the touchmove event is used to draw.
    CurrentPointers.setTimeStamp(event.timeStamp);

    stopEvent(event);
  }

  #endErase(event) {
    if (event) {
      this.#erase(event.clientX, event.clientY);
    }
    this.#commit();
    this.#abortEraseSession();
  }

  #commit() {
    const cmds = [],
      undos = [];
    for (const editor of this.#erasableEditors) {
      const { cmd, undo } = editor.endErase();
      if (cmd && undo) {
        cmds.push(cmd);
        undos.push(undo);
      }
    }

    if (cmds.length === 0) {
      return;
    }

    this.parent.addCommands({
      cmd: () => cmds.forEach(f => f()),
      undo: () => undos.forEach(f => f()),
      mustExec: false,
      type: AnnotationEditorParamsType.ERASER_STEP,
    });
  }

  #abortEraseSession() {
    if (EraserEditor.#currentEraserAC) {
      EraserEditor.#currentEraserAC.abort();
      EraserEditor.#currentEraserAC = null;
    }
    CurrentPointers.clearPointerIds();
    CurrentPointers.clearTimeStamp();
    this.#isErasing = false;
  }

  #abortCursor() {
    if (EraserEditor.#currentCursorAC) {
      EraserEditor.#currentCursorAC.abort();
      EraserEditor.#currentCursorAC = null;
    }

    if (this.#cursor) {
      this.#cursor.remove();
      this.#cursor = null;
    }

    if (this.div) {
      this.div.style.pointerEvents = "";
      this.div.style.zIndex = "";
    }
  }

  #updateCursor() {
    if (this.#cursor) {
      this.#cursor.style.width = `${EraserEditor._thickness}px`;
      this.#cursor.style.height = `${EraserEditor._thickness}px`;
    }
  }

  #displayCursor(event) {
    this.#updateCursor();
    this.#moveCursor(event);
  }

  #moveCursor(event) {
    if (!this.#cursor) {
      return;
    }

    if (
      CurrentPointers.isInitializedAndDifferentPointerType(event.pointerType)
    ) {
      this.#hideCursor();
      return;
    }

    const rect = this.parent.div.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    this.#cursor.style.left = `${x - EraserEditor._thickness / 2}px`;
    this.#cursor.style.top = `${y - EraserEditor._thickness / 2}px`;

    this.#showCursor();
  }

  #showCursor() {
    this.#cursor.style.display = "block";
  }

  #hideCursor() {
    this.#cursor.style.display = "none";
  }

  #getErasableEditors() {
    const editors =
      Array.from(this._uiManager.getEditors(this.pageIndex)) || [];
    return editors.filter(ed => ed.erasable && ed?.parent?.div && ed?.div);
  }

  #erase(clientX, clientY) {
    const layerRect = this.parent.div.getBoundingClientRect();
    const x = clientX - layerRect.left;
    const y = clientY - layerRect.top;
    const radius = EraserEditor._thickness / 2;

    // Fill the gaps between the pointer events when the pointer moves quickly.
    const fromX = this.#lastX ?? x;
    const fromY = this.#lastY ?? y;
    const steps = Math.ceil(Math.hypot(x - fromX, y - fromY) / (radius / 2));
    for (let i = 1; i < steps; i++) {
      this.#eraseAt(
        fromX + (i * (x - fromX)) / steps,
        fromY + (i * (y - fromY)) / steps,
        radius
      );
    }
    this.#eraseAt(x, y, radius);
    this.#lastX = x;
    this.#lastY = y;
  }

  #eraseAt(x, y, radius) {
    const layerRect = this.parent.div.getBoundingClientRect();
    for (const editor of this.#erasableEditors) {
      if (!editor?.parent?.div || !editor?.div) {
        continue;
      }

      const editorRect = editor.div.getBoundingClientRect();
      const left = editorRect.left - layerRect.left;
      const top = editorRect.top - layerRect.top;
      const right = left + editorRect.width;
      const bottom = top + editorRect.height;
      if (this.#hitBBox(x, y, radius, [left, top, right, bottom])) {
        editor.erase(x, y, radius);
      }
    }
  }

  #hitBBox(x, y, r, rect) {
    const [left, top, right, bottom] = rect;
    const cx = MathClamp(x, left, right);
    const cy = MathClamp(y, top, bottom);
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= r * r;
  }
}

export { EraserEditor };
