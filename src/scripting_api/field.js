/* Copyright 2020 Mozilla Foundation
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

import { addPublicFunctions, makeArr, serializeError } from "./app_utils.js";
import { createMap, FieldType, getFieldType } from "./common.js";
import { getOptionIndices } from "../shared/scripting_utils.js";
import { isValidColor } from "./color.js";

// Internal helpers for Doc and EventDispatcher, populated by the static block.
const FieldInternals = Object.create(null);

// Shared accessors for the instance properties of non-terminal fields.
let containerDescriptors = null;

// Properties stored in #viewProps and sent to the view by #update.
const VIEW_PROPERTIES = [
  "display",
  "editable",
  "hidden",
  "multipleSelection",
  "print",
  "readonly",
  "required",
  "userName",
];

// Events of the field itself, whichever widget holds their actions.
const FIELD_EVENTS = new Set(["Calculate", "Format", "Keystroke", "Validate"]);

// Match the export value a number comes from, e.g. "01".
function numberToExportValue(value, exportValues) {
  if (typeof value !== "number") {
    return value;
  }
  const text = `${value}`;
  return exportValues.includes(text)
    ? text
    : (exportValues.find(v => v?.trim() && Number(v) === value) ?? text);
}

class Field {
  #appObjects;

  #browseForFileToSubmit;

  #buttonCaption = null;

  #buttonIcon = null;

  #charLimit;

  #children = null;

  #containerProps = null;

  #currentValueIndices;

  #datetimeFormat;

  #fieldPath;

  #fieldType;

  #fillColor;

  #getTerminalChildren;

  #globalEval;

  #hasDateOrTime;

  #hasTextEntry;

  #hasValue;

  #id;

  #isCheckbox = false;

  #isChoice;

  #items;

  #kidIds;

  #originalValue;

  #otherWidgetIds = null;

  #radioIds = null;

  #rotation;

  #send;

  #sendError;

  #strokeColor;

  #textColor;

  #util;

  #value = null;

  #viewProps;

  #widgetActions;

  #widgetIndex = 0;

  #widgetPages;

  constructor(data, otherWidgets = []) {
    this.alignment = data.alignment || "left";
    this.borderStyle = data.borderStyle || "";
    this.buttonAlignX = data.buttonAlignX || 50;
    this.buttonAlignY = data.buttonAlignY || 50;
    this.buttonFitBounds = data.buttonFitBounds;
    this.buttonPosition = data.buttonPosition;
    this.buttonScaleHow = data.buttonScaleHow;
    this.ButtonScaleWhen = data.buttonScaleWhen;
    this.calcOrderIndex = data.calcOrderIndex;
    this.comb = data.comb;
    this.commitOnSelChange = data.commitOnSelChange;
    this.defaultStyle = data.defaultStyle;
    this.defaultValue = data.defaultValue;
    this.doNotScroll = data.doNotScroll;
    this.doNotSpellCheck = data.doNotSpellCheck;
    this.delay = data.delay;
    this.doc = globalThis;
    this.exportValues = data.exportValues;
    this.fileSelect = data.fileSelect;
    this.highlight = data.highlight;
    this.lineWidth = data.lineWidth;
    this.multiline = data.multiline;
    this.name = data.name;
    this.password = data.password;
    this.radiosInUnison = data.radiosInUnison;
    this.rect = data.rect;
    this.richText = data.richText;
    this.richValue = data.richValue;
    this.style = data.style;
    this.submitName = data.submitName;
    this.textFont = data.textFont;
    this.textSize = data.textSize;
    this.type = data.type;

    // Each widget has its own actions and page.
    this.#widgetActions = [data, ...otherWidgets].map(w =>
      createMap(w._actions || w.actions)
    );
    this.#widgetPages = [data, ...otherWidgets].map(w => w.page || 0);
    this.#appObjects = data.appObjects;
    this.#browseForFileToSubmit = data.browseForFileToSubmit || null;
    this.#charLimit = data.charLimit;
    this.#currentValueIndices = data.currentValueIndices || 0;
    this.#datetimeFormat = data.datetimeFormat || null;
    this.#fieldPath = data.fieldPath;
    this.#fieldType = getFieldType(
      this.#widgetActions.find(actions => actions.has("Format")) ??
        this.#widgetActions[0]
    );
    this.#fillColor = data.fillColor || ["T"];
    this.#getTerminalChildren = data.getTerminalChildren;
    this.#globalEval = data.globalEval;
    this.#hasDateOrTime = !!data.hasDatetimeHTML;
    // Changing editable later cannot replace a <select> with a text input.
    this.#hasTextEntry = !!(data._editable ?? data.editable);
    this.#hasValue = Object.hasOwn(data, "value");
    this.#id = data.id;
    this.#isChoice = Array.isArray(data.items);
    this.#items = data.items || [];
    this.#kidIds = data.kidIds || null;
    this.#rotation = data.rotation || 0;
    // Fields without widgets still report action errors.
    this.#send = data.send || (() => {});
    this.#sendError = data.sendError;
    this.#strokeColor = data.strokeColor || ["G", 0];
    this.#textColor = data.textColor || ["G", 0];
    this.#util = data.util;
    this.#viewProps = Object.fromEntries(
      VIEW_PROPERTIES.map(name => [name, data[name]])
    );
    this.#viewProps.editable = data._editable ?? data.editable;
    this.#viewProps.multipleSelection = !!data.multipleSelection;

    if (data.type === "radiobutton" || data.type === "checkbox") {
      // Track each button widget's export value.
      this.#isCheckbox = data.type === "checkbox";
      this.exportValues = [this.exportValues];
      this.#radioIds = [this.#id];
      for (const widget of otherWidgets) {
        this.exportValues.push(widget.exportValues);
        this.#radioIds.push(widget.id);
        if (data.value === widget.exportValues) {
          this.#check(this.#radioIds.length - 1, data.value);
        }
      }
      this.#value = data.value || "";
      if (!this.exportValues.includes(this.#value)) {
        // Each widget can have its own state, see /AS.
        const checked = otherWidgets.find(
          ({ value, exportValues }) => value && value === exportValues
        );
        if (checked) {
          this.#check(this.#radioIds.indexOf(checked.id), checked.value);
        }
      }
    } else {
      if (otherWidgets.length > 0) {
        this.#otherWidgetIds = otherWidgets.map(widget => widget.id);
      }
      if (
        this.#isChoice &&
        data.currentValueIndices !== undefined &&
        data.currentValueIndices !== -1
      ) {
        this.#setChoiceIndices(data.currentValueIndices);
      } else {
        this.#setValue(data.value || "");
      }
    }

    if (this.#kidIds) {
      // Forward assignments to these instance properties to descendants.
      this.#containerProps = { ...this };
      containerDescriptors ??= Field.#getContainerDescriptors(
        Object.keys(this)
      );
      Object.defineProperties(this, containerDescriptors);
    }
  }

  static #getContainerDescriptors(names) {
    const descriptors = Object.create(null);
    for (const name of names) {
      const descriptor = {
        get() {
          return this.#containerProps[name];
        },
        set(value) {
          this.#containerProps[name] = value;
          this.#setOnKids(name, value);
        },
        enumerable: true,
        configurable: true,
      };
      addPublicFunctions(descriptor.get, descriptor.set);
      descriptors[name] = descriptor;
    }
    return descriptors;
  }

  static {
    Object.assign(FieldInternals, {
      getComputedValue: f => f.#originalValue ?? f.#value,
      getHasValue: f => f.#hasValue,
      getInitialValue: f => (f.#hasDateOrTime && f.#originalValue) || null,
      getIsChoice: f => f.#isChoice,
      getKidIds: f => f.#kidIds,
      getPageActions: f => f.#getPageActions(),
      getValue: f => f.#value,
      // Set the value or the choice indices without updating the view.
      setValue: (f, value, keepSelection) => f.#setValue(value, keepSelection),
      setIndices: (f, indices) => f.#setChoiceIndices(indices),
      // Select the button widget targeted by the event.
      prepareEvent(f, id, event) {
        f.#widgetIndex = f.#radioIds
          ? Math.max(0, f.#radioIds.indexOf(id))
          : 1 + (f.#otherWidgetIds?.indexOf(id) ?? -1);
        if (f.#radioIds) {
          event.value =
            f.#isCheckbox && !event.value
              ? "Off"
              : f.exportValues[f.#widgetIndex];
          if (event.name === "Action") {
            f.#check(f.#widgetIndex, event.value);
          }
        }
      },
      runActions: (f, event) => f.#runActions(event),
      send: (f, data) => f.#sendToView(data),
    });

    for (const name of VIEW_PROPERTIES) {
      Object.defineProperty(Field.prototype, name, {
        get() {
          return this.#viewProps[name];
        },
        set(value) {
          this.#viewProps[name] = value;
          this.#update(name, value);
        },
        configurable: true,
      });
    }

    // As in Acrobat, the field methods can't be overwritten.
    for (const [name, { value }] of Object.entries(
      Object.getOwnPropertyDescriptors(Field.prototype)
    )) {
      if (name !== "constructor" && typeof value === "function") {
        Object.defineProperty(Field.prototype, name, { writable: false });
      }
    }
  }

  get #siblings() {
    return (
      this.#radioIds?.filter(id => id !== this.#id) ?? this.#otherWidgetIds
    );
  }

  /**
   * @returns {Array<[number, string, Array<string>]>} Page index, event name,
   *   and scripts for each PageOpen/PageClose chain.
   */
  #getPageActions() {
    // Collect each widget's chain, including inherited actions.
    const actions = this.#widgetActions;
    const pages = this.#widgetPages;
    const pageActions = [];
    for (let i = 0, ii = actions.length; i < ii; i++) {
      for (const eventName of ["PageOpen", "PageClose"]) {
        const scripts = actions[i].get(eventName);
        if (scripts) {
          pageActions.push([pages[i], eventName, scripts]);
        }
      }
    }
    return pageActions;
  }

  #setOnKids(name, value) {
    // Forward built-in property assignments; child setters handle recursion.
    if (this.#kidIds) {
      for (const id of this.#kidIds) {
        const kid = this.#appObjects[id];
        if (kid) {
          kid[name] = value;
        }
      }
    }
  }

  // Update the view of the current widget and of its siblings.
  #sendToView(data) {
    const time = this.#originalValue;
    if (this.#hasDateOrTime && time !== undefined && data.value === time) {
      // The view edits the timestamp, but saves the text.
      data = { ...data, _dateText: this.#value };
    }
    const siblings = this.#siblings;
    this.#send(
      siblings ? { id: this.#id, siblings, ...data } : { id: this.#id, ...data }
    );
  }

  // Without a rendered view, the current choices are stored instead of applying
  // the changes one by one.
  #sendChoices(data, previousValue, items = undefined) {
    const value = this.#value;
    const choices = { indices: this.#selectedIndices };
    if (items) {
      choices.items = items;
    }
    if (`${value}` !== `${previousValue}`) {
      choices.value = value;
    }
    this.#sendToView({ ...data, _choices: choices });
  }

  #update(name, value, sentValue = value) {
    this.#setOnKids(name, value);
    this.#sendToView({ [name]: sentValue });
  }

  get currentValueIndices() {
    return !this.#isChoice ? 0 : this.#currentValueIndices;
  }

  set currentValueIndices(indices) {
    this.#setOnKids("currentValueIndices", indices);
    if (!this.#isChoice) {
      return;
    }
    const previousValue = this.#value;
    indices = this.#setChoiceIndices(indices);
    if (indices) {
      this.#sendChoices({ indices }, previousValue);
    }
  }

  // Return the selected indices, or null when they're invalid.
  #setChoiceIndices(indices) {
    indices = [].concat(indices);
    if (
      !indices.every(i => Number.isInteger(i) && i >= 0 && i < this.numItems)
    ) {
      return null;
    }

    indices.sort((a, b) => a - b);

    if (this.#viewProps.multipleSelection) {
      this.#currentValueIndices = indices;
      this.#value = indices.map(i => this.#items[i].exportValue);
    } else if (indices.length > 0) {
      indices = [indices[0]];
      this.#currentValueIndices = indices[0];
      this.#value = this.#items[indices[0]].exportValue;
    }
    return indices;
  }

  get fillColor() {
    return this.#fillColor;
  }

  set fillColor(color) {
    if (isValidColor(color)) {
      this.#fillColor = color;
      this.#update("fillColor", color);
    }
  }

  get bgColor() {
    return this.fillColor;
  }

  set bgColor(color) {
    this.fillColor = color;
  }

  get charLimit() {
    return this.#charLimit;
  }

  set charLimit(limit) {
    if (typeof limit !== "number") {
      throw new Error("Invalid argument value");
    }
    this.#charLimit = Math.max(0, Math.floor(limit));
    this.#update("charLimit", this.#charLimit);
  }

  get numItems() {
    if (!this.#isChoice) {
      throw new Error("Not a choice widget");
    }
    return this.#items.length;
  }

  set numItems(_) {
    throw new Error("field.numItems is read-only");
  }

  get strokeColor() {
    return this.#strokeColor;
  }

  set strokeColor(color) {
    if (isValidColor(color)) {
      this.#strokeColor = color;
      this.#update("strokeColor", color);
    }
  }

  get borderColor() {
    return this.strokeColor;
  }

  set borderColor(color) {
    this.strokeColor = color;
  }

  get page() {
    const pages = this.#widgetPages;
    return pages.length > 1 ? [...pages] : pages[0];
  }

  set page(_) {
    throw new Error("field.page is read-only");
  }

  get rotation() {
    return this.#rotation;
  }

  set rotation(angle) {
    angle = Math.floor(angle);
    if (angle % 90 !== 0) {
      throw new Error("Invalid rotation: must be a multiple of 90");
    }
    angle %= 360;
    if (angle < 0) {
      angle += 360;
    }
    this.#rotation = angle;
    this.#update("rotation", angle);
  }

  get textColor() {
    return this.#textColor;
  }

  set textColor(color) {
    if (isValidColor(color)) {
      this.#textColor = color;
      this.#update("textColor", color);
    }
  }

  get fgColor() {
    return this.textColor;
  }

  set fgColor(color) {
    this.textColor = color;
  }

  get value() {
    const value = this.#value;
    // As in Acrobat, a numeric export value is a number, unless it would lose
    // some digits.
    return this.#radioIds &&
      value?.length <= 15 &&
      /^\s*[+-]?(?:\d+|\d*\.\d+)\s*$/.test(value)
      ? Number(value)
      : value;
  }

  set value(value) {
    if (this.#setValue(value)) {
      this.#update("value", value, this.#originalValue ?? this.#value);
    }
  }

  // Return false for unsupported radio-button values.
  #setValue(value, keepSelection = true) {
    if (this.#radioIds) {
      return this.#setRadioValue(value);
    }
    if (this.#isChoice) {
      this.#setChoiceValue(value, keepSelection);
      return true;
    }

    if (this.#hasDateOrTime && value) {
      const date = this.#util.scand(this.#datetimeFormat, value);
      if (date) {
        this.#originalValue = date.valueOf();
        this.#value = this.#util.printd(this.#datetimeFormat, date);
        return true;
      }
    }

    if (
      value === "" ||
      typeof value !== "string" ||
      // Preserve strings for date and time fields instead of parsing numbers.
      this.#fieldType >= FieldType.date
    ) {
      this.#originalValue = undefined;
      this.#value = value;
      return true;
    }

    this.#originalValue = value;
    const _value = value.trim().replace(",", ".");
    const number = parseFloat(_value);
    // They differ for an empty text, or for a number like 0x1F.
    this.#value = number === Number(_value) ? number : value;
    return true;
  }

  // The button which got the last event, or which was checked since then.
  get #currentWidgetId() {
    return this.#radioIds?.[this.#widgetIndex] ?? this.#id;
  }

  #getWidgetIndex(nWidget) {
    if (!this.#radioIds) {
      return -1;
    }
    // Accept integer indices and their canonical string forms.
    const index = Number(nWidget);
    return Number.isInteger(index) &&
      index >= 0 &&
      index < this.#radioIds.length &&
      `${index}` === `${nWidget}`
      ? index
      : -1;
  }

  #check(index, value) {
    this.#widgetIndex = index;
    this.#id = this.#radioIds[index];
    this.#value = value;
  }

  #setRadioValue(value) {
    value = numberToExportValue(value, this.exportValues);
    // Non-export values uncheck the checkbox.
    if (
      this.#isCheckbox &&
      (!value || value === "Off" || !this.exportValues.includes(value))
    ) {
      this.#value = "Off";
      return true;
    }
    if (value === null || value === undefined) {
      this.#value = "";
      return true;
    }
    const i = this.exportValues.indexOf(value);
    if (i !== -1) {
      this.#check(i, value);
      return true;
    }
    if (value === "Off") {
      this.#value = value;
      return true;
    }
    return false;
  }

  #setChoiceValue(value, keepSelection) {
    if (!this.#viewProps.multipleSelection && Array.isArray(value)) {
      value = value[0];
    }
    const exportValues = this.#items.map(({ exportValue }) => exportValue);
    value = Array.isArray(value)
      ? value.map(v => numberToExportValue(v, exportValues))
      : numberToExportValue(value, exportValues);
    // Keep the selected options among the duplicated export values.
    let indices = getOptionIndices(
      exportValues,
      value,
      keepSelection ? [].concat(this.#currentValueIndices) : []
    );
    if (
      indices.length === 0 &&
      this.#hasTextEntry &&
      this.#viewProps.editable &&
      !this.#viewProps.multipleSelection
    ) {
      const index = this.#items.findIndex(
        ({ displayValue }) => value === displayValue
      );
      if (index === -1) {
        // The user can enter some text which isn't an option.
        this.#currentValueIndices = -1;
        this.#value = value;
        return;
      }
      indices = [index];
    }
    this.#setChoiceIndices(indices);
  }

  get valueAsString() {
    return (this.#value ?? "").toString();
  }

  set valueAsString(_) {
    // Do nothing.
  }

  browseForFileToSubmit() {
    if (this.#browseForFileToSubmit) {
      // TODO: Implement a file picker.
      this.#browseForFileToSubmit();
    }
  }

  buttonGetCaption(nFace = 0) {
    return this.#buttonCaption ? this.#buttonCaption[nFace] : "";
  }

  buttonGetIcon(nFace = 0) {
    const icon = this.#buttonIcon?.[nFace] ?? null;
    return icon === null && nFace === 0 && this.type === "button"
      ? { type: "Icon", name: this.#fieldPath, id: this.#id }
      : icon;
  }

  buttonImportIcon(cPath = null, nPave = 0) {
    /* Not implemented */
  }

  buttonSetCaption(cCaption, nFace = 0) {
    this.#buttonCaption ??= ["", "", ""];
    this.#buttonCaption[nFace] = cCaption;
    // TODO: Update the button's appearance in the annotation layer.
  }

  buttonSetIcon(oIcon, nFace = 0) {
    this.#buttonIcon ??= [null, null, null];
    this.#buttonIcon[nFace] = oIcon;
    if (nFace === 0 && oIcon?.id) {
      this.#sendToView({ icon: oIcon.id });
    }
  }

  checkThisBox(nWidget, bCheckIt = true) {
    const index = this.#getWidgetIndex(nWidget);
    if (index === -1 || (!bCheckIt && !this.#isCheckbox)) {
      return;
    }
    if (!bCheckIt && this.#value !== this.exportValues[index]) {
      return; // Already unchecked.
    }
    const value = bCheckIt ? this.exportValues[index] : "Off";
    this.#check(index, value);
    this.#send({ id: this.#id, value });
  }

  get #selectedIndices() {
    return [].concat(this.#currentValueIndices).filter(i => i !== -1);
  }

  // Select what the view selects once the items have changed.
  #updateSelection(indices, selectFirst = false) {
    if (indices.length === 0 && this.#hasTextEntry) {
      // The view keeps the text.
      this.#currentValueIndices = this.#items.findIndex(
        ({ exportValue }) => exportValue === this.#value
      );
      return;
    }
    if (indices.length === 0 && selectFirst && this.numItems > 0) {
      indices = [0];
    }
    this.#currentValueIndices = -1;
    this.#value = "";
    this.#setChoiceIndices(indices);
  }

  clearItems() {
    if (!this.#isChoice) {
      throw new Error("Not a choice widget");
    }
    const previousValue = this.#value;
    this.#items = [];
    this.#value = "";
    this.#updateSelection([]);
    this.#sendChoices({ clear: null }, previousValue, this.#items);
  }

  deleteItemAt(nIdx = null) {
    if (!this.#isChoice) {
      throw new Error("Not a choice widget");
    }
    if (!this.numItems) {
      return;
    }

    if (nIdx === null) {
      // Current selected item.
      nIdx = this.#selectedIndices[0];
      if (nIdx === undefined) {
        return;
      }
    }

    if (nIdx < 0 || nIdx >= this.numItems) {
      nIdx = this.numItems - 1;
    }

    const previousValue = this.#value;
    this.#items.splice(nIdx, 1);
    this.#updateSelection(
      this.#selectedIndices.flatMap(i =>
        i === nIdx ? [] : i - (i > nIdx ? 1 : 0)
      ),
      /* selectFirst = */ true
    );

    this.#sendChoices({ remove: nIdx }, previousValue, this.#items);
  }

  getItemAt(nIdx = -1, bExportValue = true) {
    if (!this.#isChoice) {
      throw new Error("Not a choice widget");
    }
    if (nIdx < 0 || nIdx >= this.numItems) {
      nIdx = this.numItems - 1;
    }
    const item = this.#items[nIdx];
    return bExportValue ? item?.exportValue : item?.displayValue;
  }

  getArray() {
    // Return fields with values from this subtree.
    if (this.#kidIds) {
      const array = [];
      const fillArrayWithKids = kidIds => {
        for (const id of kidIds) {
          const obj = this.#appObjects[id];
          if (!obj) {
            continue;
          }
          if (obj.#hasValue) {
            array.push(obj);
          }
          if (obj.#kidIds) {
            fillArrayWithKids(obj.#kidIds);
          }
        }
      };
      fillArrayWithKids(this.#kidIds);
      return array;
    }

    return (this.#children ??= this.#getTerminalChildren(this.#fieldPath));
  }

  getLock() {
    return undefined;
  }

  isBoxChecked(nWidget) {
    const index = this.#getWidgetIndex(nWidget);
    // A current widget ID does not imply that it is checked.
    return (
      index !== -1 &&
      this.#id === this.#radioIds[index] &&
      this.#value === this.exportValues[index]
    );
  }

  isDefaultChecked(nWidget) {
    const index = this.#getWidgetIndex(nWidget);
    return index !== -1 && this.defaultValue === this.exportValues[index];
  }

  insertItemAt(cName, cExport = undefined, nIdx = 0) {
    if (!this.#isChoice) {
      throw new Error("Not a choice widget");
    }
    if (!cName) {
      return;
    }

    if (nIdx < 0 || nIdx > this.numItems) {
      nIdx = this.numItems;
    }

    if (this.#items.some(({ displayValue }) => displayValue === cName)) {
      return;
    }

    if (cExport === undefined) {
      cExport = cName;
    }
    const data = { displayValue: cName, exportValue: cExport };
    const previousValue = this.#value;
    this.#items.splice(nIdx, 0, data);
    this.#updateSelection(
      this.#selectedIndices.map(i => i + (i >= nIdx ? 1 : 0)),
      // The first option of a drop-down list is selected by default.
      /* selectFirst = */ this.type === "combobox" && this.numItems === 1
    );

    this.#sendChoices(
      { insert: { index: nIdx, ...data } },
      previousValue,
      this.#items
    );
  }

  setAction(cTrigger, cScript) {
    if (typeof cTrigger !== "string" || typeof cScript !== "string") {
      return;
    }
    let widgetActions = this.#widgetActions;
    if (!this.#radioIds && FIELD_EVENTS.has(cTrigger)) {
      // The other widgets use the actions of these ones, see #getActions.
      const owners = widgetActions.filter(actions => actions.has(cTrigger));
      widgetActions = owners.length > 0 ? owners : [widgetActions[0]];
    }
    for (const actions of widgetActions) {
      actions.getOrInsertComputed(cTrigger, makeArr).push(cScript);
    }
  }

  setFocus() {
    this.#send({ id: this.#currentWidgetId, focus: true });
  }

  setItems(oArray) {
    if (!this.#isChoice) {
      throw new Error("Not a choice widget");
    }
    const previousValue = this.#value;
    this.#items.length = 0;
    for (const element of oArray) {
      let displayValue, exportValue;
      if (Array.isArray(element)) {
        displayValue = element[0]?.toString() || "";
        exportValue = element[1]?.toString() || "";
      } else {
        displayValue = exportValue = element?.toString() || "";
      }
      this.#items.push({ displayValue, exportValue });
    }
    this.#updateSelection([], /* selectFirst = */ true);

    this.#sendChoices({ items: this.#items }, previousValue, this.#items);
  }

  setLock() {}

  signatureGetModifications() {}

  signatureGetSeedValue() {}

  signatureInfo() {}

  signatureSetSeedValue() {}

  signatureSign() {}

  signatureValidate() {}

  #getActions(eventName) {
    // Use the current widget's actions, even if it is an unchecked button.
    const actions = this.#widgetActions[this.#widgetIndex].get(eventName);
    if (actions || this.#radioIds || !FIELD_EVENTS.has(eventName)) {
      return actions;
    }
    return this.#widgetActions
      .find(widgetActions => widgetActions.has(eventName))
      ?.get(eventName);
  }

  #runActions(event) {
    const eventName = event.name;
    const actions = this.#getActions(eventName);
    if (!actions) {
      return false;
    }

    for (const action of actions) {
      try {
        // Evaluate actions in the global scope.
        this.#globalEval(action);
      } catch (error) {
        this.#sendError(
          serializeError(
            error,
            `Error when executing "${eventName}" for field "${this.#currentWidgetId}"\n`
          )
        );
      }
    }

    return true;
  }
}

export { Field, FieldInternals };
