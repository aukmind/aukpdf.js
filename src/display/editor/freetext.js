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

// eslint-disable-next-line max-len
/** @typedef {import("./annotation_editor_layer.js").AnnotationEditorLayer} AnnotationEditorLayer */

import {
  AnnotationEditorParamsType,
  AnnotationEditorType,
  assert,
  LINE_FACTOR,
  shadow,
  Util,
} from "../../shared/util.js";
import { AnnotationEditorUIManager, KeyboardManager } from "./tools.js";
import { AnnotationEditor } from "./editor.js";
import { BasicColorPicker } from "./color_picker.js";
import { FreeTextAnnotationElement } from "../annotation_layer.js";

const EOL_PATTERN = /\r\n?|\n/g;

/**
 * Basic text editor in order to create a FreeTex annotation.
 */
class FreeTextEditor extends AnnotationEditor {
  #backgroundColor = null;

  #content = "";

  #editorDivId = `${this.id}-editor`;

  #editModeAC = null;

  #fontSize;

  // The text as it was typed, for the content it has been wrapped to.
  #unwrapped = null;

  _colorPicker = null;

  static _freeTextDefaultContent = "";

  static _internalPadding = 0;

  static _defaultColor = null;

  static _defaultFontSize = 10;

  static get _keyboardManager() {
    const proto = FreeTextEditor.prototype;

    const arrowChecker = self => self.isEmpty();

    const small = AnnotationEditorUIManager.TRANSLATE_SMALL;
    const big = AnnotationEditorUIManager.TRANSLATE_BIG;

    return shadow(
      this,
      "_keyboardManager",
      new KeyboardManager([
        [
          // Commit the text in case the user use ctrl+s to save the document.
          // The event must bubble in order to be caught by the viewer.
          // See bug 1831574.
          ["ctrl+s", "mac+meta+s", "ctrl+p", "mac+meta+p"],
          proto.commitOrRemove,
          { bubbles: true },
        ],
        [["ctrl+Enter", "mac+meta+Enter"], proto.commitOrRemove],
        [["Escape"], proto.commitOrRemove],
        [
          ["ArrowLeft"],
          proto._translateEmpty,
          { args: [-small, 0], checker: arrowChecker },
        ],
        [
          ["ctrl+ArrowLeft", "mac+shift+ArrowLeft"],
          proto._translateEmpty,
          { args: [-big, 0], checker: arrowChecker },
        ],
        [
          ["ArrowRight"],
          proto._translateEmpty,
          { args: [small, 0], checker: arrowChecker },
        ],
        [
          ["ctrl+ArrowRight", "mac+shift+ArrowRight"],
          proto._translateEmpty,
          { args: [big, 0], checker: arrowChecker },
        ],
        [
          ["ArrowUp"],
          proto._translateEmpty,
          { args: [0, -small], checker: arrowChecker },
        ],
        [
          ["ctrl+ArrowUp", "mac+shift+ArrowUp"],
          proto._translateEmpty,
          { args: [0, -big], checker: arrowChecker },
        ],
        [
          ["ArrowDown"],
          proto._translateEmpty,
          { args: [0, small], checker: arrowChecker },
        ],
        [
          ["ctrl+ArrowDown", "mac+shift+ArrowDown"],
          proto._translateEmpty,
          { args: [0, big], checker: arrowChecker },
        ],
      ])
    );
  }

  static _type = "freetext";

  static _editorType = AnnotationEditorType.FREETEXT;

  constructor(params) {
    super({ ...params, name: "freeTextEditor" });
    this.color =
      params.color ||
      FreeTextEditor._defaultColor ||
      AnnotationEditor._defaultLineColor;
    this.#fontSize = params.fontSize || FreeTextEditor._defaultFontSize;
    if (!this.annotationElementId) {
      this._uiManager.a11yAlert(AnnotationEditor._l10nAlert.freetext);
    }
    this.canAddComment = false;
  }

  /** @inheritdoc */
  static initialize(l10n, uiManager) {
    AnnotationEditor.initialize(l10n, uiManager);
    const style = getComputedStyle(document.documentElement);

    if (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) {
      const lineHeight = parseFloat(
        style.getPropertyValue("--freetext-line-height")
      );
      assert(
        lineHeight === LINE_FACTOR,
        "Update the CSS variable to agree with the constant."
      );
    }

    this._internalPadding = parseFloat(
      style.getPropertyValue("--freetext-padding")
    );
  }

  /** @inheritdoc */
  static updateDefaultParams(type, value) {
    switch (type) {
      case AnnotationEditorParamsType.FREETEXT_SIZE:
        FreeTextEditor._defaultFontSize = value;
        break;
      case AnnotationEditorParamsType.FREETEXT_COLOR:
        FreeTextEditor._defaultColor = value;
        break;
    }
  }

  /** @inheritdoc */
  updateParams(type, value) {
    switch (type) {
      case AnnotationEditorParamsType.FREETEXT_SIZE:
        this.#updateFontSize(value);
        break;
      case AnnotationEditorParamsType.FREETEXT_COLOR:
        this.#updateColor(value);
        break;
    }
  }

  /** @inheritdoc */
  static get defaultPropertiesToUpdate() {
    return [
      [
        AnnotationEditorParamsType.FREETEXT_SIZE,
        FreeTextEditor._defaultFontSize,
      ],
      [
        AnnotationEditorParamsType.FREETEXT_COLOR,
        FreeTextEditor._defaultColor || AnnotationEditor._defaultLineColor,
      ],
    ];
  }

  /** @inheritdoc */
  get propertiesToUpdate() {
    return [
      [AnnotationEditorParamsType.FREETEXT_SIZE, this.#fontSize],
      [AnnotationEditorParamsType.FREETEXT_COLOR, this.color],
    ];
  }

  /** @inheritdoc */
  get toolbarButtons() {
    this._colorPicker ||= new BasicColorPicker(this);
    return [["colorPicker", this._colorPicker]];
  }

  get colorType() {
    return AnnotationEditorParamsType.FREETEXT_COLOR;
  }

  /**
   * Update the font size and make this action as undoable.
   * @param {number} fontSize
   */
  #updateFontSize(fontSize) {
    let newContent;
    const setFontsize = (size, content) => {
      this.editorDiv.style.fontSize = `calc(${size}px * var(--total-scale-factor))`;
      this.translate(0, -(size - this.#fontSize) * this.parentScale);
      this.#fontSize = size;
      if (this.isInEditMode()) {
        this.#enableWrapping();
      } else {
        content ??= newContent ??= this.#wrapContent();
        if (content !== this.#content) {
          this.#content = content;
          this.#setContent();
        }
      }
      this.#setEditorDimensions();
    };
    const savedFontsize = this.#fontSize;
    const savedContent = this.#content;
    this.addCommands({
      cmd: setFontsize.bind(this, fontSize),
      undo: setFontsize.bind(this, savedFontsize, savedContent),
      post: this._uiManager.updateUI.bind(this._uiManager, this),
      mustExec: true,
      type: AnnotationEditorParamsType.FREETEXT_SIZE,
      overwriteIfSameType: true,
      keepUndo: true,
    });
  }

  /** @inheritdoc */
  onUpdatedColor() {
    this.editorDiv.style.color = this.color;
    this._colorPicker?.update(this.color);
    super.onUpdatedColor();
  }

  /**
   * Update the color and make this action undoable.
   * @param {string} color
   */
  #updateColor(color) {
    const setColor = col => {
      this.color = col;
      this.onUpdatedColor();
    };
    const savedColor = this.color;
    this.addCommands({
      cmd: setColor.bind(this, color),
      undo: setColor.bind(this, savedColor),
      post: this._uiManager.updateUI.bind(this._uiManager, this),
      mustExec: true,
      type: AnnotationEditorParamsType.FREETEXT_COLOR,
      overwriteIfSameType: true,
      keepUndo: true,
    });
  }

  /**
   * Helper to translate the editor with the keyboard when it's empty.
   * @param {number} x in page units.
   * @param {number} y in page units.
   */
  _translateEmpty(x, y) {
    this._uiManager.translateSelectedEditors(x, y, /* noCommit = */ true);
  }

  /** @inheritdoc */
  getInitialTranslation() {
    // The start of the base line is where the user clicked.
    const scale = this.parentScale;
    const padding = FreeTextEditor._internalPadding * scale;
    let fontSize = this.#fontSize;
    if (this.isClone) {
      // The serialized rect already includes this baseline shift. Applying it
      // again moves the clone up by its font size. The padding must stay so
      // that `getPDFRect()` round-trips (issue 22271).
      fontSize = 0;
    }
    return [-padding, -(padding + fontSize * scale)];
  }

  /** @inheritdoc */
  rebuild() {
    if (!this.parent) {
      return;
    }
    super.rebuild();
    if (this.div === null) {
      return;
    }

    if (!this.isAttachedToDOM) {
      // At some point this editor was removed and we're rebuilting it,
      // hence we must add it to its parent.
      this.parent.add(this);
    }
  }

  /** @inheritdoc */
  enableEditMode() {
    if (!super.enableEditMode()) {
      return false;
    }

    this.overlayDiv.classList.remove("enabled");
    this.#enableWrapping();
    this.editorDiv.contentEditable = true;
    this._isDraggable = false;
    this.div.removeAttribute("aria-activedescendant");

    if (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) {
      assert(
        !this.#editModeAC,
        "No `this.#editModeAC` AbortController should exist."
      );
    }
    this.#editModeAC = new AbortController();
    const signal = this._uiManager.combinedSignal(this.#editModeAC);

    this.editorDiv.addEventListener(
      "keydown",
      this.editorDivKeydown.bind(this),
      { signal }
    );
    this.editorDiv.addEventListener("focus", this.editorDivFocus.bind(this), {
      signal,
    });
    this.editorDiv.addEventListener("blur", this.editorDivBlur.bind(this), {
      signal,
    });
    this.editorDiv.addEventListener("input", this.editorDivInput.bind(this), {
      signal,
    });
    this.editorDiv.addEventListener("paste", this.editorDivPaste.bind(this), {
      signal,
    });

    return true;
  }

  /** @inheritdoc */
  disableEditMode() {
    if (!super.disableEditMode()) {
      return false;
    }

    this.overlayDiv.classList.add("enabled");
    this.editorDiv.contentEditable = false;
    this.div.setAttribute("aria-activedescendant", this.#editorDivId);
    this._isDraggable = true;

    this.#editModeAC?.abort();
    this.#editModeAC = null;

    // On Chrome, the focus is given to <body> when contentEditable is set to
    // false, hence we focus the div.
    this.div.focus({
      preventScroll: true /* See issue #15744 */,
    });

    // In case the blur callback hasn't been called.
    this.isEditing = false;
    this.parent.div.classList.add("freetextEditing");

    return true;
  }

  /** @inheritdoc */
  focusin(event) {
    if (!this._focusEventsAllowed) {
      return;
    }
    super.focusin(event);
    if (event.target !== this.editorDiv) {
      this.editorDiv.focus();
    }
  }

  /** @inheritdoc */
  onceAdded(focus) {
    if (this.width) {
      // The editor was created in using ctrl+c.
      return;
    }
    this.enableEditMode();
    if (focus) {
      this.editorDiv.focus();
    }
    if (this._initialOptions?.isCentered) {
      this.center();
    }
    this._initialOptions = null;
  }

  /** @inheritdoc */
  isEmpty() {
    return !this.editorDiv || this.editorDiv.innerText.trim() === "";
  }

  /** @inheritdoc */
  remove() {
    this.isEditing = false;
    if (this.parent) {
      this.parent.setEditingState(true);
      this.parent.div.classList.add("freetextEditing");
    }
    super.remove();
  }

  /**
   * Extract the text from this editor, with the lines wrapped by the browser.
   * @returns {string}
   */
  #extractText() {
    // We don't use innerText because there are some bugs with line breaks.
    const buffer = [];
    const unwrapped = [];
    this.editorDiv.normalize();
    for (const child of this.#getLines()) {
      buffer.push(...this.#getVisualLines(child));
      unwrapped.push(FreeTextEditor.#getNodeContent(child));
    }
    const content = buffer.join("\n").trimEnd();
    this.#unwrapped = { content, text: unwrapped.join("\n").trimEnd() };
    return content;
  }

  /**
   * Wrap the current content again, from the text as it was typed.
   * @returns {string}
   */
  #wrapContent() {
    if (!this.#content || !this.isAttachedToDOM) {
      return this.#content;
    }
    const savedContent = this.#content;
    const savedUnwrapped = this.#unwrapped;
    if (savedUnwrapped?.content === savedContent) {
      this.#content = savedUnwrapped.text;
    }
    this.#setContent();
    this.#enableWrapping(/* keepWidth = */ false);
    const content = this.#extractText();
    this.#disableWrapping();
    this.#content = savedContent;
    this.#setContent();
    return content;
  }

  /**
   * Wrap the text at the edge of the page while it's being edited.
   */
  #enableWrapping(keepWidth = true) {
    const { style, offsetWidth } = this.editorDiv;
    // Nothing must change when an existing text is edited, even when it's
    // already too wide.
    const current = keepWidth && this.width ? offsetWidth + 1 : 0;
    const [parentWidth, parentHeight] = this.parentDimensions;
    let available;
    switch (this.rotation) {
      case 90:
        available = this.y * parentHeight;
        break;
      case 180:
        available = this.x * parentWidth;
        break;
      case 270:
        available = (1 - this.y) * parentHeight;
        break;
      default:
        available = (1 - this.x) * parentWidth;
    }
    const maxWidth =
      Math.max(available - this.#fontSize * this.parentScale, current) /
      this.parentScale;
    style.maxWidth = `max(5em, ${maxWidth}px * var(--total-scale-factor))`;
    this.editorDiv.classList.add("wrapping");
  }

  #disableWrapping() {
    this.editorDiv.style.maxWidth = "";
    this.editorDiv.classList.remove("wrapping");
  }

  /**
   * Get the content of a node, split where the browser wrapped it.
   * @param {Node} node
   * @returns {Array<string>}
   */
  #getVisualLines(node) {
    const content = FreeTextEditor.#getNodeContent(node);
    const textNode = node.nodeType === Node.TEXT_NODE ? node : node.firstChild;
    if (
      textNode?.nodeType !== Node.TEXT_NODE ||
      (textNode !== node && node.childNodes.length > 1)
    ) {
      return [content];
    }
    const { data } = textNode;
    const range = document.createRange();
    const prop =
      (this.rotation - this.parentRotation) % 180 === 0 ? "top" : "left";
    const halfLine = (LINE_FACTOR * this.#fontSize * this.parentScale) / 2;
    const isOnOneLine = (start, end) => {
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      const rects = range.getClientRects();
      const first = rects[0]?.[prop];
      // Some fallback fonts or bidi text can lead to have several rectangles
      // for one line.
      return Array.prototype.every.call(
        rects,
        rect => Math.abs(rect[prop] - first) < halfLine
      );
    };

    const lines = [];
    let start = 0;
    while (!isOnOneLine(start, data.length)) {
      let low = start + 1;
      let high = data.length;
      while (high - low > 1) {
        const middle = (low + high) >> 1;
        if (isOnOneLine(start, middle)) {
          low = middle;
        } else {
          high = middle;
        }
      }
      lines.push(data.slice(start, low).trimEnd());
      start = low;
    }
    lines.push(data.slice(start));
    return lines.map(line => line.replaceAll(EOL_PATTERN, ""));
  }

  #setEditorDimensions() {
    const [parentWidth, parentHeight] = this.parentDimensions;

    let rect;
    if (this.isAttachedToDOM) {
      rect = this.div.getBoundingClientRect();
    } else {
      // This editor isn't on screen but we need to get its dimensions, so
      // we just insert it in the DOM, get its bounding box and then remove it.
      const { currentLayer, div } = this;
      const savedDisplay = div.style.display;
      const savedVisibility = div.classList.contains("hidden");
      div.classList.remove("hidden");
      div.style.display = "hidden";
      currentLayer.div.append(this.div);
      rect = div.getBoundingClientRect();
      div.remove();
      div.style.display = savedDisplay;
      div.classList.toggle("hidden", savedVisibility);
    }

    // The dimensions are relative to the rotation of the page, hence we need to
    // take that into account (see issue #16636).
    if (this.rotation % 180 === this.parentRotation % 180) {
      this.width = rect.width / parentWidth;
      this.height = rect.height / parentHeight;
    } else {
      this.width = rect.height / parentWidth;
      this.height = rect.width / parentHeight;
    }
    this.fixAndSetPosition();
  }

  /**
   * Commit the content we have in this editor.
   * @returns {undefined}
   */
  commit() {
    if (!this.isInEditMode()) {
      return;
    }

    super.commit();
    this.disableEditMode();
    const savedText = this.#content;
    const newText = (this.#content = this.#extractText());
    this.#disableWrapping();
    if (savedText === newText) {
      return;
    }
    if (newText.split("\n").length !== this.editorDiv.childNodes.length) {
      // Some lines have been wrapped.
      this.#setContent();
    }

    const setText = text => {
      this.#content = text;
      if (!text) {
        this.remove();
        return;
      }
      this.#setContent();
      this._uiManager.rebuild(this);
      this.#setEditorDimensions();
    };
    this.addCommands({
      cmd: () => {
        setText(newText);
      },
      undo: () => {
        setText(savedText);
      },
      mustExec: false,
    });
    this.#setEditorDimensions();
  }

  /** @inheritdoc */
  get canBeScaledWhileEditing() {
    // Everything is relative to the scale until the text is committed. A commit
    // would close the keyboard of a phone, which itself can resize the page.
    return this.isInEditMode();
  }

  /** @inheritdoc */
  shouldGetKeyboardEvents() {
    return this.isInEditMode();
  }

  /** @inheritdoc */
  enterInEditMode() {
    this.enableEditMode();
    this.editorDiv.focus();
  }

  /** @inheritdoc */
  keydown(event) {
    if (event.target === this.div && event.key === "Enter") {
      this.enterInEditMode();
      // Avoid to add an unwanted new line.
      event.preventDefault();
    }
  }

  editorDivKeydown(event) {
    FreeTextEditor._keyboardManager.exec(this, event);
  }

  editorDivFocus(event) {
    this.isEditing = true;
  }

  editorDivBlur(event) {
    this.isEditing = false;
  }

  editorDivInput(event) {
    this.parent.div.classList.toggle("freetextEditing", this.isEmpty());
  }

  /** @inheritdoc */
  disableEditing() {
    this.editorDiv.setAttribute("role", "comment");
    this.editorDiv.removeAttribute("aria-multiline");
  }

  /** @inheritdoc */
  enableEditing() {
    this.editorDiv.setAttribute("role", "textbox");
    this.editorDiv.setAttribute("aria-multiline", true);
  }

  /** @inheritdoc */
  get canChangeContent() {
    return true;
  }

  /** @inheritdoc */
  render() {
    if (this.div) {
      return this.div;
    }

    let baseX, baseY;
    if (this._isCopy || this.annotationElementId) {
      baseX = this.x;
      baseY = this.y;
    }

    super.render();
    this.editorDiv = document.createElement("div");
    this.editorDiv.className = "internal";

    this.editorDiv.setAttribute("id", this.#editorDivId);
    this.editorDiv.setAttribute("data-l10n-id", "pdfjs-free-text2");
    this.editorDiv.setAttribute("data-l10n-attrs", "default-content");
    this.editorDiv.dir = "auto";
    this.enableEditing();

    this.editorDiv.contentEditable = true;

    const { style } = this.editorDiv;
    style.fontSize = `calc(${this.#fontSize}px * var(--total-scale-factor))`;
    style.color = this.color;
    this.#setBackground(this.editorDiv);

    this.div.append(this.editorDiv);

    this.overlayDiv = document.createElement("div");
    this.overlayDiv.classList.add("overlay", "enabled");
    this.div.append(this.overlayDiv);

    if (this._isCopy || this.annotationElementId) {
      // This editor was created in using copy (ctrl+c).
      const [parentWidth, parentHeight] = this.parentDimensions;
      if (this.annotationElementId) {
        // This stuff is hard to test: if something is changed here, please
        // test with the following PDF file:
        //  - freetexts.pdf
        //  - rotated_freetexts.pdf
        // Only small variations between the original annotation and its editor
        // are allowed.

        // position is the position of the first glyph in the annotation
        // and it's relative to its container.
        const { position } = this._initialData;
        let [tx, ty] = this.getInitialTranslation();
        [tx, ty] = this.pageTranslationToScreen(tx, ty);
        const [pageWidth, pageHeight] = this.pageDimensions;
        const [pageX, pageY] = this.pageTranslation;
        let posX, posY;
        switch (this.rotation) {
          case 0:
            posX = baseX + (position[0] - pageX) / pageWidth;
            posY = baseY + this.height - (position[1] - pageY) / pageHeight;
            break;
          case 90:
            posX = baseX + (position[0] - pageX) / pageWidth;
            posY = baseY - (position[1] - pageY) / pageHeight;
            [tx, ty] = [ty, -tx];
            break;
          case 180:
            posX = baseX - this.width + (position[0] - pageX) / pageWidth;
            posY = baseY - (position[1] - pageY) / pageHeight;
            [tx, ty] = [-tx, -ty];
            break;
          case 270:
            posX =
              baseX +
              (position[0] - pageX - this.height * pageHeight) / pageWidth;
            posY =
              baseY +
              (position[1] - pageY - this.width * pageWidth) / pageHeight;
            [tx, ty] = [-ty, tx];
            break;
        }
        this.setAt(posX * parentWidth, posY * parentHeight, tx, ty);
      } else {
        this._moveAfterPaste(baseX, baseY);
      }

      this.#setContent();
      this._isDraggable = true;
      this.editorDiv.contentEditable = false;
    } else {
      this._isDraggable = false;
      this.editorDiv.contentEditable = true;
    }

    if (typeof PDFJSDev !== "undefined" && PDFJSDev.test("TESTING")) {
      this.div.setAttribute("annotation-id", this.annotationElementId);
    }

    return this.div;
  }

  static #getNodeContent(node) {
    // Shift+enter can add a new line in the text itself, and the last one isn't
    // displayed.
    return (node.nodeType === Node.TEXT_NODE ? node.nodeValue : node.innerText)
      .replaceAll(EOL_PATTERN, "\n")
      .replace(/\n$/, "");
  }

  editorDivPaste(event) {
    const clipboardData = event.clipboardData || window.clipboardData;
    const { types } = clipboardData;
    if (types.length === 1 && types[0] === "text/plain") {
      return;
    }

    event.preventDefault();
    const paste = FreeTextEditor.#deserializeContent(
      clipboardData.getData("text") || ""
    ).replaceAll(EOL_PATTERN, "\n");
    if (!paste) {
      return;
    }
    const selection = window.getSelection();
    if (!selection.rangeCount) {
      return;
    }
    this.editorDiv.normalize();
    selection.deleteFromDocument();
    const range = selection.getRangeAt(0);
    if (!paste.includes("\n")) {
      range.insertNode(document.createTextNode(paste));
      this.editorDiv.normalize();
      // The range now contains the pasted text: put the caret after it.
      selection.collapseToEnd();
      return;
    }

    // Collect the text before and after the caret.
    const line = this.#moveCaretInLine(range);
    const { startContainer, startOffset } = range;
    const bufferBefore = [];
    const bufferAfter = [];
    let buffer = bufferBefore;
    for (const child of this.#getLines(line)) {
      if (child !== line) {
        buffer.push(FreeTextEditor.#getNodeContent(child));
        continue;
      }
      const part = document.createRange();
      part.selectNodeContents(line);
      part.setEnd(startContainer, startOffset);
      bufferBefore.push(part.toString().replaceAll(EOL_PATTERN, "\n"));
      part.selectNodeContents(line);
      part.setStart(startContainer, startOffset);
      bufferAfter.push(
        part.toString().replaceAll(EOL_PATTERN, "\n").replace(/\n$/, "")
      );
      buffer = bufferAfter;
    }
    this.#content = `${bufferBefore.join("\n")}${paste}${bufferAfter.join("\n")}`;
    this.#setContent();

    // Set the caret right after the pasted text.
    const linesBefore = `${bufferBefore.join("\n")}${paste}`.split("\n");
    const caretLine = this.editorDiv.childNodes[linesBefore.length - 1];
    const newRange = new Range();
    // Each child is a div with either a text node or a br element.
    if (caretLine.firstChild.nodeType === Node.TEXT_NODE) {
      const offset = linesBefore.at(-1).length;
      newRange.setStart(caretLine.firstChild, offset);
      newRange.setEnd(caretLine.firstChild, offset);
    } else {
      newRange.setStart(caretLine, 0);
      newRange.setEnd(caretLine, 0);
    }
    selection.removeAllRanges();
    selection.addRange(newRange);
  }

  /**
   * Get the nodes containing the lines of text.
   * @param {Node|null} [mustKeep]
   * @returns {Array<Node>}
   */
  #getLines(mustKeep = null) {
    const lines = [];
    let prevChild = null;
    for (const child of this.editorDiv.childNodes) {
      // It can happen if the user uses shift+enter to add a new line.
      // If we don't skip it, we'll end up with an extra line (one for the
      // text and one for the br element).
      if (
        child === mustKeep ||
        prevChild?.nodeType !== Node.TEXT_NODE ||
        child.nodeName !== "BR"
      ) {
        lines.push(child);
      }
      prevChild = child;
    }
    return lines;
  }

  /**
   * Make sure that the caret is in a line and not between two of them.
   * @param {Range} range
   * @returns {Node|null} The line, if any.
   */
  #moveCaretInLine(range) {
    const { editorDiv } = this;
    const { startContainer, startOffset } = range;
    if (startContainer !== editorDiv) {
      let line = startContainer;
      while (line.parentNode !== editorDiv) {
        line = line.parentNode;
      }
      return line;
    }
    const prev = editorDiv.childNodes[startOffset - 1];
    const next = editorDiv.childNodes[startOffset];
    const isAtEnd = !next || prev?.nodeType === Node.TEXT_NODE;
    const line = isAtEnd ? prev : next;
    if (!line) {
      return null;
    }
    range.selectNodeContents(line);
    range.collapse(/* toStart = */ !isAtEnd);
    return line;
  }

  #setContent() {
    this.editorDiv.replaceChildren();
    if (!this.#content) {
      return;
    }
    for (const line of this.#content.split("\n")) {
      const div = document.createElement("div");
      div.append(
        line ? document.createTextNode(line) : document.createElement("br")
      );
      this.editorDiv.append(div);
    }
  }

  static #serializeContent(content) {
    return content.replaceAll("\xa0", " ");
  }

  static #deserializeContent(content) {
    return content.replaceAll(" ", "\xa0");
  }

  /** @inheritdoc */
  get contentDiv() {
    return this.editorDiv;
  }

  /** @inheritdoc */
  getPDFRect() {
    const padding = FreeTextEditor._internalPadding * this.parentScale;
    return this.getRect(padding, padding);
  }

  /** @inheritdoc */
  static async deserialize(data, parent, uiManager) {
    let initialData = null;
    if (data instanceof FreeTextAnnotationElement) {
      const {
        data: {
          defaultAppearanceData: { fontSize, fontColor },
          backgroundColor,
          rect,
          rotation,
          id,
          popupRef,
          richText,
          titleObj,
          contentsObj,
          creationDate,
          modificationDate,
        },
        textContent,
        textPosition,
        parent: {
          page: { pageNumber },
        },
      } = data;
      // textContent is supposed to be an array of strings containing each line
      // of text. However, it can be null or empty.
      if (!textContent?.length) {
        // Empty annotation.
        return null;
      }
      initialData = data = {
        annotationType: AnnotationEditorType.FREETEXT,
        color: Array.from(fontColor),
        backgroundColor: backgroundColor && Array.from(backgroundColor),
        fontSize,
        value: FreeTextEditor.#serializeContent(textContent.join("\n")),
        position: textPosition,
        pageIndex: pageNumber - 1,
        rect: rect.slice(0),
        rotation,
        annotationElementId: id,
        id,
        deleted: false,
        popupRef,
        titleObj,
        comment: contentsObj?.str || null,
        richText,
        creationDate,
        modificationDate,
      };
    }
    /** @type {FreeTextEditor} */
    const editor = await super.deserialize(data, parent, uiManager);
    editor.#fontSize = data.fontSize;
    editor.color = Util.makeHexColor(...data.color);
    editor.#backgroundColor = data.backgroundColor;
    editor.#content = FreeTextEditor.#deserializeContent(data.value);
    editor._initialData = initialData;
    if (data.comment) {
      editor.setCommentData(data);
    }

    return editor;
  }

  /** @inheritdoc */
  serialize(isForCopying = false) {
    if (this.isEmpty()) {
      return null;
    }

    if (this.deleted) {
      return this.serializeDeleted();
    }

    const style = this.isAttachedToDOM
      ? getComputedStyle(this.editorDiv)
      : null;
    const color = AnnotationEditor._colorManager.convert(
      style?.color ?? this.color
    );
    const serialized = Object.assign(super.serialize(isForCopying), {
      color,
      backgroundColor: this.#backgroundColor,
      fontSize: this.#fontSize,
      value: FreeTextEditor.#serializeContent(this.#content),
    });
    // The print canvas doesn't inherit the direction of the editor layer.
    if ((style?.direction ?? this._uiManager.direction) === "rtl") {
      serialized.isRTL = true;
    }
    if (!isForCopying && this.annotationElementId) {
      const {
        value,
        fontSize,
        color: initialColor,
        pageIndex,
        rect,
      } = this._initialData;
      serialized.appearanceChanged =
        serialized.value !== value ||
        serialized.fontSize !== fontSize ||
        color.some((c, i) => c !== initialColor[i]);
      if (!serialized.appearanceChanged) {
        if (
          !this.hasEditedComment &&
          !this._hasBeenMoved &&
          serialized.pageIndex === pageIndex
        ) {
          return null;
        }
        // Keep the original appearance at its original size.
        serialized.rect = this._getTranslatedRect(rect);
      }
    }

    this.addComment(serialized);
    if (isForCopying) {
      // Don't link the pasted editor to the existing annotation.
      serialized.isCopy = true;
    } else {
      serialized.id = this.annotationElementId;
    }

    return serialized;
  }

  #setBackground({ style }) {
    if (this.#backgroundColor) {
      style.backgroundColor = Util.makeHexColor(...this.#backgroundColor);
    }
  }

  /** @inheritdoc */
  renderAnnotationElement(annotation) {
    const content = super.renderAnnotationElement(annotation);
    if (!content) {
      return null;
    }
    const { style } = content;
    style.fontSize = `calc(${this.#fontSize}px * var(--total-scale-factor))`;
    style.color = this.color;

    this.#setBackground(content);
    content.dir = "auto";
    content.replaceChildren();
    for (const line of this.#content.split("\n")) {
      const div = document.createElement("div");
      div.append(
        line ? document.createTextNode(line) : document.createElement("br")
      );
      content.append(div);
    }

    annotation.updateEdited({
      rect: this.getPDFRect(),
      popup:
        this._uiManager.hasCommentManager() || this.hasEditedComment
          ? this.comment
          : { text: this.#content },
    });

    return content;
  }

  resetAnnotationElement(annotation) {
    super.resetAnnotationElement(annotation);
    annotation.resetEdited();
  }
}

export { FreeTextEditor };
