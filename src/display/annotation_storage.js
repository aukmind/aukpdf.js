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

import { makeMap, shadow, unreachable } from "../shared/util.js";
import { AnnotationEditor } from "./editor/editor.js";
import { ColorConverters } from "../shared/scripting_utils.js";
import { MurmurHash3_64 } from "../shared/murmurhash3.js";

const SerializableEmpty = Object.freeze({
  map: null,
  hash: "",
  transfer: undefined,
});

const SCRIPT_COLORS = new Map([
  ["bgColor", "backgroundColor"],
  ["fillColor", "backgroundColor"],
  ["fgColor", "color"],
  ["textColor", "color"],
  ["borderColor", "borderColor"],
  ["strokeColor", "borderColor"],
]);

/**
 * Clones the bitmap of a stored value so that, unlike an `AnnotationEditor`
 * (whose `serialize` method already returns a fresh bitmap clone on every
 * call), the original stays usable across repeated calls, e.g. when saving
 * the document more than once.
 * @param {object} val
 * @returns {object}
 */
function cloneBitmap(val) {
  return val.bitmap ? { ...val, bitmap: structuredClone(val.bitmap) } : val;
}

/**
 * Key/value storage for annotation data in forms.
 */
class AnnotationStorage {
  #modified = false;

  #modifiedIds = null;

  #hasSavedValues = false;

  #editorsMap = null;

  #hiddenIds = null;

  #hiddenIdsCache = null;

  #storage = new Map();

  // Callbacks to signal when the modification state is set or reset.
  // This is used by the viewer to only bind on `beforeunload` if forms
  // are actually edited to prevent doing so unconditionally since that
  // can have undesirable effects.
  onSetModified = null;

  onResetModified = null;

  onAnnotationEditor = null;

  /**
   * Lets a save know if something changed while it was running.
   * @private
   */
  _changeCount = 0;

  constructor() {
    if (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) {
      // For testing purposes.
      Object.defineProperty(this, "_setValues", {
        value: obj => {
          for (const [key, val] of Object.entries(obj)) {
            this.setValue(key, val);
          }
        },
      });
    }
  }

  /**
   * Get the value for a given key if it exists, or return the default value.
   * @param {string} key
   * @param {object} defaultValue
   * @returns {object}
   */
  getValue(key, defaultValue) {
    const value = this.#storage.get(key);
    return value === undefined
      ? defaultValue
      : Object.assign(defaultValue, value);
  }

  /**
   * Get the value for a given key.
   * @param {string} key
   * @returns {object}
   */
  getRawValue(key) {
    return this.#storage.get(key);
  }

  /**
   * Remove a value from the storage.
   * @param {string} key
   */
  remove(key) {
    const storedValue = this.#storage.get(key);
    if (storedValue === undefined) {
      return;
    }
    if (storedValue instanceof AnnotationEditor) {
      this.#editorsMap?.delete(storedValue.annotationElementId);
    }
    this.#storage.delete(key);
    this._changeCount++;

    if (this.#storage.size === 0) {
      if (this.#hasSavedValues) {
        // The value is still in the file which has been saved.
        this.setModified();
      } else {
        this.resetModified();
      }
    }

    if (this.#storage.values().some(v => v instanceof AnnotationEditor)) {
      return;
    }
    this.onAnnotationEditor?.(null);
  }

  /**
   * Set the value for a given key
   * @param {string} key
   * @param {object} value
   */
  setValue(key, value) {
    const obj = this.#storage.get(key);
    let modified = false;
    if (obj !== undefined) {
      for (const [entry, val] of Object.entries(value)) {
        if (obj[entry] !== val) {
          modified = true;
          obj[entry] = val;
        }
      }
    } else {
      // The editors of the existing annotations are added before any change.
      modified =
        !(value instanceof AnnotationEditor) ||
        !value.annotationElementId ||
        value.deleted;
      this.#storage.set(key, value);
    }
    if (modified) {
      this.setModified();
    }

    if (value instanceof AnnotationEditor) {
      if (value.annotationElementId) {
        (this.#editorsMap ||= new Map()).set(value.annotationElementId, value);
      }
      this.onAnnotationEditor?.(value.constructor._type);
    }
  }

  /**
   * Set a value while rendering, which isn't a change of the document.
   * @param {string} key
   * @param {object} value
   * @private
   */
  _setInitialValue(key, value) {
    this.#storage.set(key, Object.assign(this.#storage.get(key) ?? {}, value));
  }

  /**
   * Set the properties given by a script, with the names and the values which
   * are used to render, print and save.
   * @param {string} key
   * @param {object} detail
   */
  setScriptValue(key, detail) {
    if (detail._choices) {
      const { _choices, ...rest } = detail;
      for (const name of ["clear", "insert", "remove"]) {
        delete rest[name];
      }
      detail = { ...rest, ..._choices };
    }
    // A new value makes the old formatted one outdated.
    const value = "value" in detail ? { formattedValue: null } : {};
    for (const [name, val] of Object.entries(detail)) {
      if (name === "display") {
        // 0 = visible, 1 = hidden, 2 = noPrint and 3 = noView.
        value.noView = val % 2 === 1;
        value.noPrint = val === 1 || val === 2;
      } else if (name === "hidden") {
        value.noView = value.noPrint = val;
      } else if (name === "print") {
        value.noPrint = !val;
      } else if (SCRIPT_COLORS.has(name)) {
        const [type, ...components] = val;
        value[SCRIPT_COLORS.get(name)] =
          ColorConverters[`${type}_rgb`](components);
      } else {
        value[name] = val;
      }
    }
    if (detail._dateText) {
      value.value = detail._dateText;
      value._timestamp = detail.value;
    }
    this.setValue(key, value);
  }

  /**
   * Check if the storage contains the given key.
   * @param {string} key
   * @returns {boolean}
   */
  has(key) {
    return this.#storage.has(key);
  }

  get hasSavedValues() {
    return this.#hasSavedValues;
  }

  get size() {
    return this.#storage.size;
  }

  /**
   * Must be called when a stored editor changes, since the storage only has a
   * reference to it.
   */
  setModified() {
    this._changeCount++;
    if (!this.#modified) {
      this.#modified = true;
      this.onSetModified?.();
    }
  }

  resetModified() {
    this.#hasSavedValues = this.#storage.size > 0;
    if (this.#modified) {
      this.#modified = false;
      this.onResetModified?.();
    }
  }

  /**
   * @returns {PrintAnnotationStorage}
   */
  get print() {
    return new PrintAnnotationStorage(this);
  }

  /**
   * PLEASE NOTE: Only intended for usage within the API itself.
   * @ignore
   */
  get serializable() {
    if (this.#storage.size === 0) {
      return SerializableEmpty;
    }
    const map = new Map(),
      hash = new MurmurHash3_64(),
      transfer = [];
    const context = Object.create(null);
    let hasBitmap = false;

    for (const [key, val] of this.#storage) {
      const serialized =
        val instanceof AnnotationEditor
          ? val.serialize(/* isForCopying = */ false, context)
          : cloneBitmap(val);
      if (val.page) {
        val.pageIndex = val.page._pageIndex;
        delete val.page;
      }
      if (serialized) {
        map.set(key, serialized);

        hash.update(`${key}:${JSON.stringify(serialized)}`);
        hasBitmap ||= !!serialized.bitmap;
      }
    }

    if (hasBitmap) {
      // We must transfer the bitmap data separately, since it can be changed
      // during serialization with SVG images.
      for (const value of map.values()) {
        if (value.bitmap) {
          transfer.push(value.bitmap);
        }
      }
    }

    return map.size > 0
      ? { map, hash: hash.hexdigest(), transfer }
      : SerializableEmpty;
  }

  /**
   * The icons given to buttons by scripts: unlike the other properties, the
   * worker has to draw them when the forms are interactive.
   * PLEASE NOTE: Only intended for usage within the API itself.
   * @ignore
   */
  get serializableIcons() {
    const map = new Map();
    for (const [key, { icon }] of this.#storage) {
      if (icon) {
        map.set(key, { icon });
      }
    }
    return map.size > 0
      ? { map, hash: JSON.stringify([...map]), transfer: undefined }
      : SerializableEmpty;
  }

  get editorStats() {
    let stats = null;
    const typeToEditor = new Map();
    let numberOfEditedComments = 0;
    let numberOfDeletedComments = 0;
    for (const value of this.#storage.values()) {
      if (!(value instanceof AnnotationEditor)) {
        if (value.popup) {
          if (value.popup.deleted) {
            numberOfDeletedComments += 1;
          } else {
            numberOfEditedComments += 1;
          }
        }
        continue;
      }
      if (value.isCommentDeleted) {
        numberOfDeletedComments += 1;
      } else if (value.hasEditedComment) {
        numberOfEditedComments += 1;
      }
      const editorStats = value.telemetryFinalData;
      if (!editorStats) {
        continue;
      }
      const { type } = editorStats;
      typeToEditor.getOrInsertComputed(
        type,
        () => Object.getPrototypeOf(value).constructor
      );
      stats ||= Object.create(null);
      const map = (stats[type] ||= new Map());
      for (const [key, val] of Object.entries(editorStats)) {
        if (key === "type") {
          continue;
        }
        const counters = map.getOrInsertComputed(key, makeMap);
        counters.set(val, (counters.get(val) ?? 0) + 1);
      }
    }
    if (numberOfDeletedComments > 0 || numberOfEditedComments > 0) {
      stats ||= Object.create(null);
      stats.comments = {
        deleted: numberOfDeletedComments,
        edited: numberOfEditedComments,
      };
    }
    if (!stats) {
      return null;
    }
    for (const [type, editor] of typeToEditor) {
      stats[type] = editor.computeTelemetryFinalData(stats[type]);
    }
    return stats;
  }

  /**
   * Build the {ids, hash} pair used to tell the renderer which annotations
   * must be skipped, the hash being part of the rendering cache key.
   * @param {Array<string>} ids
   * @returns {{ids: Set<string>, hash: string}}
   */
  static #makeIdsWithHash(ids) {
    let hash = "";
    if (ids.length) {
      const h = new MurmurHash3_64();
      h.update(ids.join(","));
      hash = h.hexdigest();
    }
    return { ids: new Set(ids), hash };
  }

  resetModifiedIds() {
    this.#modifiedIds = null;
  }

  /**
   * @param {Set<string>|null} ids
   */
  setHiddenIds(ids) {
    const previous = this.#hiddenIds;
    if (
      previous?.size === ids?.size &&
      (!ids || ids.values().every(id => previous.has(id)))
    ) {
      return;
    }
    this.#hiddenIds = ids?.size ? ids : null;
    this.#hiddenIdsCache = null;
  }

  /**
   * @returns {{ids: Set<string>, hash: string}}
   */
  get hiddenIds() {
    if (this.#hiddenIdsCache) {
      return this.#hiddenIdsCache;
    }
    return (this.#hiddenIdsCache = AnnotationStorage.#makeIdsWithHash(
      this.#hiddenIds ? Array.from(this.#hiddenIds) : []
    ));
  }

  updateEditor(annotationId, data) {
    const value = this.#editorsMap?.get(annotationId);
    if (value) {
      value.updateFromAnnotationLayer(data);
      this.setModified();
      return true;
    }
    return false;
  }

  getEditor(annotationId) {
    return this.#editorsMap?.get(annotationId) || null;
  }

  /**
   * @returns {{ids: Set<string>, hash: string}}
   */
  get modifiedIds() {
    if (this.#modifiedIds) {
      return this.#modifiedIds;
    }
    const ids = [];
    if (this.#editorsMap) {
      for (const value of this.#editorsMap.values()) {
        if (!value.serialize()) {
          continue;
        }
        ids.push(value.annotationElementId);
      }
    }
    return (this.#modifiedIds = AnnotationStorage.#makeIdsWithHash(ids));
  }

  [Symbol.iterator]() {
    return this.#storage.entries();
  }
}

/**
 * A special `AnnotationStorage` for use during printing, where the serializable
 * data is *frozen* upon initialization, to prevent scripting from modifying its
 * contents. (Necessary since printing is triggered synchronously in browsers.)
 */
class PrintAnnotationStorage extends AnnotationStorage {
  #serializable = SerializableEmpty;

  constructor(parent) {
    super();

    const { serializable } = parent;
    if (serializable === SerializableEmpty) {
      return;
    }
    const { map, hash, transfer } = serializable;
    // Create a *copy* of the data, since Objects are passed by reference in JS.
    const clone = structuredClone(map, transfer ? { transfer } : null);
    // The `PrintAnnotationStorage` instance is re-used for all pages,
    // hence we cannot transfer the data since that breaks printing.
    this.#serializable = { map: clone, hash, transfer: [] };
  }

  /**
   * @type {PrintAnnotationStorage}
   * @throws {Error} Always, since a `PrintAnnotationStorage` cannot be nested.
   */
  // eslint-disable-next-line getter-return
  get print() {
    unreachable("Should not call PrintAnnotationStorage.print");
  }

  /**
   * PLEASE NOTE: Only intended for usage within the API itself.
   * @ignore
   */
  get serializable() {
    return this.#serializable;
  }

  get modifiedIds() {
    return shadow(this, "modifiedIds", {
      ids: new Set(),
      hash: "",
    });
  }

  get hiddenIds() {
    return shadow(this, "hiddenIds", {
      ids: new Set(),
      hash: "",
    });
  }
}

export { AnnotationStorage, PrintAnnotationStorage, SerializableEmpty };
