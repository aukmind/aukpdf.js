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

import { AnnotationEditor } from "../../src/display/editor/editor.js";
import { AnnotationStorage } from "../../src/display/annotation_storage.js";

describe("AnnotationStorage", function () {
  describe("GetOrDefaultValue", function () {
    it("should get and set a new value in the annotation storage", function () {
      const annotationStorage = new AnnotationStorage();
      let value = annotationStorage.getValue("123A", {
        value: "hello world",
      }).value;
      expect(value).toEqual("hello world");

      annotationStorage.setValue("123A", {
        value: "hello world",
      });

      // the second argument is the default value to use
      // if the key isn't in the storage
      value = annotationStorage.getValue("123A", {
        value: "an other string",
      }).value;
      expect(value).toEqual("hello world");
    });

    it("should get set values and default ones in the annotation storage", function () {
      const annotationStorage = new AnnotationStorage();
      annotationStorage.setValue("123A", {
        value: "hello world",
        hello: "world",
      });

      const result = annotationStorage.getValue("123A", {
        value: "an other string",
        world: "hello",
      });
      expect(result).toEqual({
        value: "hello world",
        hello: "world",
        world: "hello",
      });
    });
  });

  describe("UpdateEditor", function () {
    it("should be modified when the comment of a saved editor changes", function () {
      class TestEditor extends AnnotationEditor {
        annotationElementId = "12R";

        constructor() {
          super({
            parent: {
              pageIndex: 0,
              viewport: { rotation: 0, rawDims: {} },
            },
            uiManager: { viewParameters: { rotation: 0, realScale: 1 } },
          });
        }

        updateFromAnnotationLayer({ popup }) {
          this.popup = popup;
        }
      }
      const annotationStorage = new AnnotationStorage();
      const editor = new TestEditor();
      annotationStorage.setValue("editor", editor);
      annotationStorage.resetModified();
      const onSetModified = jasmine.createSpy("onSetModified");
      annotationStorage.onSetModified = onSetModified;

      const popup = { contents: "Hello" };
      expect(annotationStorage.updateEditor("12R", { popup })).toBeTrue();
      expect(editor.popup).toBe(popup);
      expect(onSetModified).toHaveBeenCalledTimes(1);
    });
  });

  describe("SetValue", function () {
    it("should set a new value in the annotation storage", function () {
      const annotationStorage = new AnnotationStorage();
      annotationStorage.setValue("123A", { value: "an other string" });
      const { value } = annotationStorage.getRawValue("123A");
      expect(value).toEqual("an other string");
    });

    it("should call onSetModified() if value is changed", function () {
      const annotationStorage = new AnnotationStorage();
      let called = false;
      const callback = function () {
        called = true;
      };
      annotationStorage.onSetModified = callback;

      annotationStorage.setValue("asdf", { value: "original" });
      expect(called).toBeTrue();

      // changing value
      annotationStorage.setValue("asdf", { value: "modified" });
      expect(called).toBeTrue();

      // not changing value
      called = false;
      annotationStorage.setValue("asdf", { value: "modified" });
      expect(called).toBeFalse();
    });

    it("should drop the old formatted value when a script sets a new value", function () {
      const annotationStorage = new AnnotationStorage();
      annotationStorage.setScriptValue("1R", {
        value: 5,
        formattedValue: "$5.00",
      });
      annotationStorage.setScriptValue("1R", { required: true });
      expect(annotationStorage.getRawValue("1R").formattedValue).toEqual(
        "$5.00"
      );
      annotationStorage.setScriptValue("1R", { value: 7 });
      expect(annotationStorage.getRawValue("1R")).toEqual({
        value: 7,
        formattedValue: null,
        required: true,
      });
    });

    it("should store the current choices when a script changes the options", function () {
      const annotationStorage = new AnnotationStorage();
      const a = { displayValue: "a", exportValue: "A" };
      const b = { displayValue: "b", exportValue: "B" };
      for (const detail of [
        { clear: null, _choices: { items: [], indices: [], value: "" } },
        {
          insert: { index: 0, ...a },
          _choices: { items: [a], indices: [0], value: "A" },
        },
        {
          insert: { index: 0, ...b },
          _choices: { items: [b, a], indices: [1] },
        },
      ]) {
        annotationStorage.setScriptValue("1R", detail);
      }
      expect(annotationStorage.getRawValue("1R")).toEqual({
        formattedValue: null,
        indices: [1],
        items: [b, a],
        value: "A",
      });
    });

    it("should not count the new editors as changed annotations", function () {
      const annotationStorage = new AnnotationStorage();
      const editor = Object.create(AnnotationEditor.prototype, {
        annotationElementId: { value: null },
        serialize: { value: () => ({}) },
      });
      annotationStorage.setValue("editor", editor);
      expect(annotationStorage.modifiedIds).toEqual({
        ids: new Set(),
        hash: "",
      });
      annotationStorage.remove("editor");
      expect(annotationStorage.size).toEqual(0);
    });
  });

  describe("ResetModified", function () {
    it("should call onResetModified() if set", function () {
      const annotationStorage = new AnnotationStorage();
      let called = false;
      const callback = function () {
        called = true;
      };
      annotationStorage.onResetModified = callback;
      annotationStorage.setValue("asdf", { value: "original" });
      annotationStorage.resetModified();
      expect(called).toBeTrue();
      called = false;

      // not changing value
      annotationStorage.setValue("asdf", { value: "original" });
      annotationStorage.resetModified();
      expect(called).toBeFalse();

      // changing value
      annotationStorage.setValue("asdf", { value: "modified" });
      annotationStorage.resetModified();
      expect(called).toBeTrue();
    });
  });
});
