/* Copyright 2017 Mozilla Foundation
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
  AnnotationType,
  BaseException,
  bytesToString,
  createValidAbsoluteUrl,
  getUuid,
  normalizeUnicode,
  stringToBytes,
  Util,
} from "../../src/shared/util.js";
import { EraserEditor } from "../../src/display/editor/eraser.js";

describe("util", function () {
  describe("BaseException", function () {
    it("can initialize exception classes derived from BaseException", function () {
      class DerivedException extends BaseException {
        constructor(message) {
          super(message, "DerivedException");
          this.foo = "bar";
        }
      }

      const exception = new DerivedException("Something went wrong");
      expect(exception).toBeInstanceOf(DerivedException);
      expect(exception).toBeInstanceOf(BaseException);
      expect(exception.message).toEqual("Something went wrong");
      expect(exception.name).toEqual("DerivedException");
      expect(exception.foo).toEqual("bar");
    });
  });

  describe("bytesToString", function () {
    it("handles non-array arguments", function () {
      expect(function () {
        bytesToString(null);
      }).toThrowError("Invalid argument for bytesToString");
    });

    it("handles array arguments with a length not exceeding the maximum", function () {
      expect(bytesToString(new Uint8Array([]))).toEqual("");
      expect(bytesToString(new Uint8Array([102, 111, 111]))).toEqual("foo");
    });

    it("handles array arguments with a length exceeding the maximum", function () {
      const length = 10000; // Larger than MAX_ARGUMENT_COUNT = 8192.

      // Create an array with `length` 'a' character codes.
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i++) {
        bytes[i] = "a".charCodeAt(0);
      }

      // Create a string with `length` 'a' characters.
      const string = "a".repeat(length);

      expect(bytesToString(bytes)).toEqual(string);
    });
  });

  describe("stringToBytes", function () {
    it("handles non-string arguments", function () {
      expect(function () {
        stringToBytes(null);
      }).toThrowError("Invalid argument for stringToBytes");
    });

    it("handles string arguments", function () {
      expect(stringToBytes("")).toEqual(new Uint8Array([]));
      expect(stringToBytes("foo")).toEqual(new Uint8Array([102, 111, 111]));
    });
  });

  describe("createValidAbsoluteUrl", function () {
    it("handles invalid URLs", function () {
      expect(createValidAbsoluteUrl(undefined, undefined)).toBeNull();
      expect(createValidAbsoluteUrl(null, null)).toBeNull();
      expect(createValidAbsoluteUrl("/foo", "/bar")).toBeNull();
    });

    it("handles URLs that do not use an allowed protocol", function () {
      expect(createValidAbsoluteUrl("magnet:?foo", null)).toBeNull();
    });

    it("correctly creates a valid URL for allowed protocols", function () {
      // `http` protocol
      expect(
        createValidAbsoluteUrl("http://www.mozilla.org/foo", null)
      ).toEqual(new URL("http://www.mozilla.org/foo"));
      expect(createValidAbsoluteUrl("/foo", "http://www.mozilla.org")).toEqual(
        new URL("http://www.mozilla.org/foo")
      );

      // `https` protocol
      expect(
        createValidAbsoluteUrl("https://www.mozilla.org/foo", null)
      ).toEqual(new URL("https://www.mozilla.org/foo"));
      expect(createValidAbsoluteUrl("/foo", "https://www.mozilla.org")).toEqual(
        new URL("https://www.mozilla.org/foo")
      );

      // `ftp` protocol
      expect(createValidAbsoluteUrl("ftp://www.mozilla.org/foo", null)).toEqual(
        new URL("ftp://www.mozilla.org/foo")
      );
      expect(createValidAbsoluteUrl("/foo", "ftp://www.mozilla.org")).toEqual(
        new URL("ftp://www.mozilla.org/foo")
      );

      // `mailto` protocol (base URLs have no meaning and should yield `null`)
      expect(createValidAbsoluteUrl("mailto:foo@bar.baz", null)).toEqual(
        new URL("mailto:foo@bar.baz")
      );
      expect(createValidAbsoluteUrl("/foo", "mailto:foo@bar.baz")).toEqual(
        null
      );

      // `tel` protocol (base URLs have no meaning and should yield `null`)
      expect(createValidAbsoluteUrl("tel:+0123456789", null)).toEqual(
        new URL("tel:+0123456789")
      );
      expect(createValidAbsoluteUrl("/foo", "tel:0123456789")).toBeNull();
    });
  });

  describe("getUuid", function () {
    it("should get uuid string", function () {
      const uuid = getUuid();
      expect(typeof uuid).toEqual("string");
      expect(uuid.length).toBeGreaterThanOrEqual(32);
    });

    it("should be usable in a list of ids in insecure contexts", function () {
      Object.defineProperty(crypto, "randomUUID", {
        value: undefined,
        configurable: true,
      });
      try {
        expect(getUuid()).toMatch(/^[\da-f]{32}$/);
      } finally {
        delete crypto.randomUUID;
      }
      expect(getUuid()).toContain("-");
    });
  });

  describe("normalizeUnicode", function () {
    it("should normalize consecutive ligatures", function () {
      expect(normalizeUnicode("\ufb01\ufb05\ufb05\ufb01")).toEqual(
        "fi\u017ft\u017ftfi"
      );
    });
  });

  describe("editor enums", function () {
    it("have the same keys as in PDF.js", function () {
      expect(Object.keys(AnnotationEditorType)).toEqual([
        "DISABLE",
        "NONE",
        "FREETEXT",
        "HIGHLIGHT",
        "STAMP",
        "INK",
        "POPUP",
        "SIGNATURE",
        "COMMENT",
      ]);
      expect(Object.keys(AnnotationEditorParamsType)).toEqual([
        "RESIZE",
        "CREATE",
        "FREETEXT_SIZE",
        "FREETEXT_COLOR",
        "FREETEXT_OPACITY",
        "INK_COLOR",
        "INK_THICKNESS",
        "INK_OPACITY",
        "INK_COLOR_AND_OPACITY",
        "HIGHLIGHT_COLOR",
        "HIGHLIGHT_THICKNESS",
        "HIGHLIGHT_FREE",
        "HIGHLIGHT_SHOW_ALL",
        "DRAW_STEP",
      ]);
    });

    it("don't give the number of an annotation type to the eraser", function () {
      expect(Object.values(AnnotationType)).not.toContain(
        EraserEditor._editorType
      );
    });
  });

  describe("Util", function () {
    it("keeps the geometry helpers that are only used by API consumers", function () {
      const bbox = [Infinity, Infinity, -Infinity, -Infinity];
      Util.axialAlignedBoundingBox([1, 2, 3, 4], [0, 1, -1, 0, 10, 0], bbox);
      expect(bbox).toEqual([6, 1, 8, 3]);

      expect(
        Util.multiplyByDOMMatrix([2, 0, 0, 2, 1, 1], {
          a: 1,
          b: 0,
          c: 0,
          d: 1,
          e: 5,
          f: 6,
        })
      ).toEqual([2, 0, 0, 2, 11, 13]);
    });
  });
});
