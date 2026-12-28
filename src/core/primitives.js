/* Copyright 2012 Mozilla Foundation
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

import { assert, shadow, unreachable } from "../shared/util.js";

const CIRCULAR_REF = Symbol("CIRCULAR_REF");
const EOF = Symbol("EOF");

const CmdCache = new Map();
const NameCache = new Map();
const RefCache = new Map();

// The most recent names read from bytes, indexed by their hash.
const NAME_TABLE_SIZE = 1024; // Must be a power of two.
const nameTable = new Array(NAME_TABLE_SIZE).fill(null);

function clearPrimitiveCaches() {
  CmdCache.clear();
  NameCache.clear();
  nameTable.fill(null);
  RefCache.clear();
}

class Name {
  constructor(name) {
    if (
      (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) &&
      typeof name !== "string"
    ) {
      unreachable('Name: The "name" must be a string.');
    }
    this.name = name;
  }

  /**
   * NOTE: This method is invoked a lot, hence `getOrInsertComputed` is
   *       purposely *not* used to avoid creating unneeded callback functions.
   */
  static get(name) {
    let n = NameCache.get(name);
    if (!n) {
      // eslint-disable-next-line no-restricted-syntax
      n = new Name(name);
      NameCache.set(name, n);
    }
    return n;
  }

  /**
   * Same as `Name.get`, without creating a string for the names already seen.
   * @param {Uint8Array} bytes
   * @param {number} start
   * @param {number} end
   * @param {number} hash - An integer computed from the bytes of the name.
   */
  static fromBytes(bytes, start, end, hash) {
    const index = hash & (NAME_TABLE_SIZE - 1);
    const length = end - start;
    const cached = nameTable[index];
    if (cached !== null && cached.name.length === length) {
      const { name } = cached;
      let i = 0;
      while (i < length && name.charCodeAt(i) === bytes[start + i]) {
        i++;
      }
      if (i === length) {
        return cached;
      }
    }
    let str = "";
    for (let i = start; i < end; i++) {
      str += String.fromCharCode(bytes[i]);
    }
    return (nameTable[index] = Name.get(str));
  }
}

class Cmd {
  constructor(cmd) {
    if (
      (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) &&
      typeof cmd !== "string"
    ) {
      unreachable('Cmd: The "cmd" must be a string.');
    }
    this.cmd = cmd;
  }

  /**
   * NOTE: This method is invoked a lot, hence `getOrInsertComputed` is
   *       purposely *not* used to avoid creating unneeded callback functions.
   */
  static get(cmd) {
    let c = CmdCache.get(cmd);
    if (!c) {
      // eslint-disable-next-line no-restricted-syntax
      c = new Cmd(cmd);
      CmdCache.set(cmd, c);
    }
    return c;
  }
}

const nonSerializable = () => nonSerializable; // Creating closure on some variable.

class Dict {
  __nonSerializable__ = nonSerializable; // Disable cloning of the Dict.

  #map = new Map();

  objId = null;

  suppressEncryption = false;

  xref;

  constructor(xref = null) {
    this.xref = xref;
  }

  assignXref(newXref) {
    this.xref = newXref;
  }

  get size() {
    return this.#map.size;
  }

  #getValue(isAsync, key1, key2) {
    let value = this.#map.get(key1);
    if (value === undefined && key2 !== undefined) {
      if (
        (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) &&
        key2.length < key1.length
      ) {
        unreachable("Dict.#getValue: Expected keys to be ordered by length.");
      }
      value = this.#map.get(key2);
    }
    if (value instanceof Ref && this.xref) {
      return isAsync
        ? this.xref.fetchAsync(value, this.suppressEncryption)
        : this.xref.fetch(value, this.suppressEncryption);
    }
    return value;
  }

  // Automatically dereferences Ref objects.
  get(key1, key2) {
    return this.#getValue(/* isAsync = */ false, key1, key2);
  }

  // Same as get(), but returns a promise and uses fetchIfRefAsync().
  async getAsync(key1, key2) {
    return this.#getValue(/* isAsync = */ true, key1, key2);
  }

  // Same as get(), but dereferences all elements if the result is an Array.
  getArray(key1, key2) {
    let value = this.#getValue(/* isAsync = */ false, key1, key2);

    if (Array.isArray(value)) {
      value = value.slice(); // Ensure that we don't modify the Dict data.
      for (let i = 0, ii = value.length; i < ii; i++) {
        if (value[i] instanceof Ref && this.xref) {
          value[i] = this.xref.fetch(value[i], this.suppressEncryption);
        }
      }
    }
    return value;
  }

  // No dereferencing.
  getRaw(key) {
    return this.#map.get(key);
  }

  getKeys() {
    return this.#map.keys();
  }

  // No dereferencing.
  getRawValues() {
    return this.#map.values();
  }

  getRawEntries() {
    return this.#map.entries();
  }

  set(key, value) {
    if (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) {
      if (typeof key !== "string") {
        unreachable('Dict.set: The "key" must be a string.');
      } else if (value === undefined) {
        unreachable('Dict.set: The "value" cannot be undefined.');
      }
    }
    this.#map.set(key, value);
  }

  setIfNotExists(key, value) {
    if (!this.has(key)) {
      this.set(key, value);
    }
  }

  setIfNumber(key, value) {
    if (typeof value === "number") {
      this.set(key, value);
    }
  }

  setIfArray(key, value) {
    if (Array.isArray(value) || ArrayBuffer.isView(value)) {
      this.set(key, value);
    }
  }

  setIfDefined(key, value) {
    if (value !== undefined && value !== null) {
      this.set(key, value);
    }
  }

  setIfName(key, value) {
    if (typeof value === "string") {
      this.set(key, Name.get(value));
    } else if (value instanceof Name) {
      this.set(key, value);
    }
  }

  setIfDict(key, value) {
    if (value instanceof Dict) {
      this.set(key, value);
    }
  }

  has(key) {
    return this.#map.has(key);
  }

  *[Symbol.iterator]() {
    for (const [key, value] of this.#map) {
      yield [
        key,
        value instanceof Ref && this.xref
          ? this.xref.fetch(value, this.suppressEncryption)
          : value,
      ];
    }
  }

  static get empty() {
    const emptyDict = new Dict(null);

    emptyDict.set = (key, value) => {
      unreachable("Should not call `set` on the empty dictionary.");
    };
    return shadow(this, "empty", emptyDict);
  }

  static merge({ xref, dictArray, mergeSubDicts = false }) {
    const mergedDict = new Dict(xref);

    for (const dict of dictArray) {
      if (!(dict instanceof Dict)) {
        continue;
      }
      for (const [key, value] of dict.getRawEntries()) {
        if (!mergedDict.has(key)) {
          mergedDict.set(key, value);
          continue;
        }
        if (!mergeSubDicts) {
          continue;
        }
        const first = mergedDict.get(key),
          other = dict.get(key);
        // Only dictionaries can be merged, otherwise the first value is used.
        if (first instanceof Dict && other instanceof Dict) {
          const subDict = first.clone();
          for (const [subKey, subValue] of other.getRawEntries()) {
            subDict.setIfNotExists(subKey, subValue);
          }
          mergedDict.set(key, subDict);
        }
      }
    }

    return mergedDict.size > 0 ? mergedDict : Dict.empty;
  }

  clone() {
    const dict = new Dict(this.xref);
    for (const [key, value] of this.#map) {
      dict.set(key, value);
    }
    return dict;
  }

  delete(key) {
    this.#map.delete(key);
  }
}

class Ref {
  #str;

  constructor(str, num, gen) {
    this.#str = str;
    this.num = num;
    this.gen = gen;
  }

  toString() {
    // This function is hot, so we make the string as compact as possible.
    // |this.gen| is almost always zero, so we treat that case specially.
    return this.#str;
  }

  static fromString(str) {
    let ref = RefCache.get(str);
    if (ref) {
      return ref;
    }
    const m = /^([1-9]\d*)R([1-9]\d*)?$/.exec(str);
    if (!m) {
      return null;
    }
    // eslint-disable-next-line no-restricted-syntax
    ref = new Ref(
      str,
      /* num = */ parseInt(m[1], 10),
      /* gen = */ !m[2] ? 0 : parseInt(m[2], 10)
    );
    RefCache.set(str, ref);
    return ref;
  }

  /**
   * NOTE: This method is invoked a lot, hence `getOrInsertComputed` is
   *       purposely *not* used to avoid creating unneeded callback functions.
   */
  static get(num, gen) {
    const str = gen === 0 ? `${num}R` : `${num}R${gen}`;
    let ref = RefCache.get(str);
    if (!ref) {
      // eslint-disable-next-line no-restricted-syntax
      ref = new Ref(str, num, gen);
      RefCache.set(str, ref);
    }
    return ref;
  }
}

// The reference is identified by number and generation.
// This structure stores only one instance of the reference.
class RefSet {
  #set = new Set();

  constructor(parent = null) {
    if (parent) {
      if (
        (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) &&
        !(parent instanceof RefSet)
      ) {
        unreachable('RefSet: Invalid "parent" value.');
      }
      for (const refStr of parent) {
        this.#set.add(refStr);
      }
    }
  }

  has(ref) {
    if (
      (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) &&
      !(ref instanceof Ref) &&
      typeof ref !== "string"
    ) {
      unreachable('RefSet: Invalid "ref" value in has.');
    }
    return this.#set.has(ref.toString());
  }

  put(ref) {
    if (
      (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) &&
      !(ref instanceof Ref) &&
      typeof ref !== "string"
    ) {
      unreachable('RefSet: Invalid "ref" value in put.');
    }
    this.#set.add(ref.toString());
  }

  remove(ref) {
    this.#set.delete(ref.toString());
  }

  [Symbol.iterator]() {
    return this.#set.keys();
  }

  clear() {
    this.#set.clear();
  }
}

class RefMap {
  #map = new Map();

  get size() {
    return this.#map.size;
  }

  get(ref) {
    return this.#map.get(ref.toString());
  }

  has(ref) {
    return this.#map.has(ref.toString());
  }

  put(ref, obj) {
    this.#map.set(ref.toString(), obj);
  }

  putAlias(ref, aliasRef) {
    this.#map.set(ref.toString(), this.get(aliasRef));
  }

  remove(ref) {
    this.#map.delete(ref.toString());
  }

  getOrPutComputed(ref, callback) {
    const map = this.#map,
      refStr = ref.toString();

    if (!map.has(refStr)) {
      map.set(refStr, callback(ref));
    }
    return map.get(refStr);
  }

  [Symbol.iterator]() {
    return this.#map.values();
  }

  clear() {
    this.#map.clear();
  }

  *values() {
    yield* this.#map.values();
  }

  *items() {
    for (const [ref, value] of this.#map) {
      yield [Ref.fromString(ref), value];
    }
  }

  *keys() {
    for (const ref of this.#map.keys()) {
      yield Ref.fromString(ref);
    }
  }
}

function isName(v, name) {
  return v instanceof Name && (name === undefined || v.name === name);
}

function isCmd(v, cmd) {
  return v instanceof Cmd && (cmd === undefined || v.cmd === cmd);
}

function isDict(v, type) {
  return (
    v instanceof Dict && (type === undefined || isName(v.get("Type"), type))
  );
}

function isRefsEqual(v1, v2) {
  if (typeof PDFJSDev === "undefined" || PDFJSDev.test("TESTING")) {
    assert(
      v1 instanceof Ref && v2 instanceof Ref,
      "isRefsEqual: Both parameters should be `Ref`s."
    );
  }
  return v1.num === v2.num && v1.gen === v2.gen;
}

export {
  CIRCULAR_REF,
  clearPrimitiveCaches,
  Cmd,
  Dict,
  EOF,
  isCmd,
  isDict,
  isName,
  isRefsEqual,
  Name,
  Ref,
  RefMap,
  RefSet,
};
