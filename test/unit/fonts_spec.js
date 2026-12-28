/* Copyright 2026 Mozilla Foundation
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

import { CFFCompiler, CFFParser } from "../../src/core/cff_parser.js";
import { CMap, CMapFactory, IdentityCMap } from "../../src/core/cmap.js";
import {
  CMAP_URL,
  DefaultBinaryDataFactory,
  fetchBuiltInCMapHelper,
} from "./test_utils.js";
import { ErrorFont, Font } from "../../src/core/fonts.js";
import {
  getTrickyFontName,
  getTrickyFontNameFromTables,
} from "../../src/core/tricky_fonts.js";
import {
  IdentityToUnicodeMap,
  ToUnicodeMap,
} from "../../src/core/to_unicode_map.js";
import { CharCodeMap } from "../../src/core/char_code_map.js";
import { FontTestData } from "./font_test_utils.js";
import { Hellbox } from "../../src/core/hellbox.js";
import { Name } from "../../src/core/primitives.js";
import { SEAC_ANALYSIS_ENABLED } from "../../src/core/fonts_utils.js";
import { Stream } from "../../src/core/stream.js";

describe("Font", () => {
  describe("Hellbox", () => {
    const options = {
      isOffscreenCanvasSupported: true,
      useWorkerFetch: true,
      standardFontDataUrl: "./fonts/",
      wasmUrl: "./wasm/",
    };

    it("skips fallback preparation when either worker resource URL is missing", async () => {
      for (const url of ["standardFontDataUrl", "wasmUrl"]) {
        const prepare = await Hellbox.prepare(
          { options: { ...options, [url]: null } },
          { standardFontName: "Helvetica", systemFontInfo: {} }
        );
        expect(prepare).withContext(url).toBeNull();
      }
    });

    it("defers the coverage check and skips generation for a covered font", async () => {
      const handler = {
        sendWithPromise: jasmine.createSpy().and.resolveTo(true),
      };
      const font = {
        standardFontName: "Helvetica",
        systemFontInfo: {},
        getMissingFileGlyphs: jasmine
          .createSpy()
          .and.returnValue([{ codePoint: 65 }]),
      };
      const prepare = await Hellbox.prepare({ handler, options }, font);
      expect(font.getMissingFileGlyphs).not.toHaveBeenCalled();

      await prepare();
      expect(handler.sendWithPromise).toHaveBeenCalledOnceWith(
        "LoadSystemFont",
        {
          systemFontInfo: font.systemFontInfo,
          codePoints: Uint32Array.of(65),
        },
        [jasmine.any(ArrayBuffer)]
      );
    });

    it("prepares the text clip of a font only once", async () => {
      const context = {
        handler: { sendWithPromise: () => Promise.reject(new Error("test")) },
        options: { ...options, useWorkerFetch: false },
      };
      const font = {
        missingFile: true,
        systemFontInfo: {},
        getMissingFileGlyphs: jasmine.createSpy().and.returnValue([]),
      };
      await Promise.all([
        Hellbox.prepareTextClip(context, font),
        Hellbox.prepareTextClip(context, font),
      ]);
      await Hellbox.prepareTextClip(context, font);
      expect(font.getMissingFileGlyphs).toHaveBeenCalledTimes(1);
    });
  });

  describe("spaceWidth", () => {
    function createFont(space, widths, cMap = null) {
      const toUnicode = new CharCodeMap();
      toUnicode.set(6, space);
      return new Font(
        "Helvetica",
        null,
        {
          type: cMap ? "CIDFontType2" : "Type1",
          composite: !!cMap,
          cMap,
          toUnicode: new ToUnicodeMap(toUnicode),
          differences: new Map(),
          defaultEncoding: [],
          widths,
          defaultWidth: 1000,
        },
        {}
      );
    }

    it("uses a numeric space entry in ToUnicode", () => {
      expect(createFont(0x20, { 6: 278 }).spaceWidth).toBe(278);
    });

    it("uses the CID of a space found in ToUnicode", () => {
      const cMap = new CMap();
      cMap.mapOne(6, 106);
      const font = createFont(" ", { 6: 100, 106: 278 }, cMap);
      expect(font.spaceWidth).toBe(278);
    });

    it("does not use the width of another character", () => {
      // The conventional code of "one" (49) isn't that character here.
      const toUnicode = new CharCodeMap();
      toUnicode.set(49, "N");
      toUnicode.set(20, "1");
      const font = new Font(
        "TestFont",
        null,
        {
          type: "CIDFontType2",
          composite: true,
          cMap: new IdentityCMap(false, 2),
          toUnicode: new ToUnicodeMap(toUnicode),
          differences: new Map(),
          defaultEncoding: [],
          widths: { 20: 556, 49: 722 },
          defaultWidth: 1000,
        },
        {}
      );
      expect(font.spaceWidth).toBe(556);
    });

    it("uses the width of another character when there's nothing else", () => {
      // As in issue10004.pdf: "space" has no width, and the code of "one" is
      // used by a fullwidth letter.
      const toUnicode = new CharCodeMap();
      toUnicode.set(32, " ");
      toUnicode.set(49, "\uff5a");
      const font = new Font(
        "TestFont",
        null,
        {
          type: "Type1",
          toUnicode: new ToUnicodeMap(toUnicode),
          differences: new Map(),
          defaultEncoding: [],
          widths: { 49: 445 },
          defaultWidth: 0,
        },
        {}
      );
      expect(font.spaceWidth).toBe(445);
    });
  });

  describe("charsToGlyphs", () => {
    // Match the sparse metric arrays from PartialEvaluator.extractWidths.
    function createFont(vertical) {
      return new Font(
        "TestFont",
        null,
        {
          type: "CIDFontType2",
          composite: true,
          vertical,
          cMap: new IdentityCMap(vertical, 2),
          cidEncoding: vertical ? "Identity-V" : "Identity-H",
          toUnicode: new IdentityToUnicodeMap(65, 68),
          differences: new Map(),
          defaultEncoding: [],
          widths: Object.assign([], { 65: 600, 66: 0, 68: 800 }),
          defaultWidth: 1000,
          vmetrics: vertical ? Object.assign([], { 68: [-800, 175, 700] }) : [],
          defaultVMetrics: vertical ? [-1200, 500, 900] : undefined,
        },
        {}
      );
    }

    it("should use half the glyph width for the default vertical origin", () => {
      const font = createFont(/* vertical = */ true);
      const glyphs = font.charsToGlyphs("\x00A\x00B\x00C\x00D");

      // Cover per-glyph widths, zero width, DW fallback, and explicit W2.
      expect(glyphs.map(glyph => glyph.vmetric)).toEqual([
        [-1200, 300, 900],
        [-1200, 0, 900],
        [-1200, 500, 900],
        [-800, 175, 700],
      ]);
      expect(font.defaultVMetrics).toEqual([-1200, 500, 900]);
    });

    it("should not set a vertical metric for horizontal fonts", () => {
      const font = createFont(/* vertical = */ false);
      const glyphs = font.charsToGlyphs("\x00A\x00B\x00C\x00D");

      for (const glyph of glyphs) {
        expect(glyph.vmetric).toBeUndefined();
      }
    });
  });

  describe("vertical glyphs in non-embedded fonts", () => {
    const binaryDataFactory = new DefaultBinaryDataFactory({
      cMapUrl: CMAP_URL,
    });
    const fetchBuiltInCMap = name =>
      fetchBuiltInCMapHelper(binaryDataFactory, /* cMapPacked = */ true, name);

    async function getGlyphs(
      cMapName,
      charCodes,
      unicodes = charCodes,
      ordering = null
    ) {
      const cMap = await CMapFactory.create({
        encoding: Name.get(cMapName),
        fetchBuiltInCMap,
        useCMap: null,
      });
      const toUnicode = new CharCodeMap();
      for (let i = 0; i < charCodes.length; i++) {
        toUnicode.set(charCodes[i], String.fromCharCode(unicodes[i]));
      }
      const font = new Font(
        "TestFont",
        null,
        {
          type: "CIDFontType0",
          composite: true,
          vertical: cMap.vertical,
          cMap,
          cidEncoding: cMapName,
          cidSystemInfo: ordering && { registry: "Adobe", ordering },
          toUnicode: new ToUnicodeMap(toUnicode),
          differences: new Map(),
          defaultEncoding: [],
          widths: [],
          defaultWidth: 1000,
          vmetrics: [],
          defaultVMetrics: [-1000, 500, 880],
        },
        {}
      );
      expect(font.missingFile).toBeTrue();

      const chars = charCodes.map(c => String.fromCharCode(c >> 8, c & 0xff));
      return font
        .charsToGlyphs(chars.join(""))
        .map(({ fontChar, isRotated }) => ({ fontChar, isRotated }));
    }

    it("should only use the vertical variants defined by the CMap", async () => {
      const glyphs = await getGlyphs(
        "UniJIS-UTF16-V",
        [0x3001, 0xff01, 0x301c, 0x3042]
      );

      expect(glyphs).toEqual([
        { fontChar: "︑", isRotated: false },
        // U+FF01 maps to CID 642 in both UniJIS-UTF16-H and UniJIS-UTF16-V.
        { fontChar: "！", isRotated: false },
        { fontChar: "〜", isRotated: true },
        { fontChar: "あ", isRotated: false },
      ]);
    });

    it("should handle a half-width vertical CMap", async () => {
      // UniJIS-UCS2-HW-V directly inherits UniJIS-UCS2-H.
      const glyphs = await getGlyphs("UniJIS-UCS2-HW-V", [0x301c, 0xff01]);

      expect(glyphs).toEqual([
        { fontChar: "〜", isRotated: true },
        { fontChar: "！", isRotated: false },
      ]);
    });

    it("should use all the vertical variants with an Identity-V CMap", async () => {
      // Identity-V has no base CMap to compare with.
      const glyphs = await getGlyphs(
        "Identity-V",
        [7887, 642, 7894],
        [0x3001, 0xff01, 0x301c]
      );

      expect(glyphs).toEqual([
        { fontChar: "︑", isRotated: false },
        { fontChar: "︕", isRotated: false },
        { fontChar: "〜", isRotated: true },
      ]);
    });

    it("should not use any vertical variant in a horizontal font", async () => {
      const glyphs = await getGlyphs("UniJIS-UTF16-H", [0x3001, 0x301c]);

      expect(glyphs).toEqual([
        { fontChar: "、", isRotated: false },
        { fontChar: "〜", isRotated: false },
      ]);
    });

    it("should use the vertical CIDs in a horizontal font (issue 12350)", async () => {
      // 633 is the CID of U+3001 for horizontal writing.
      const glyphs = await getGlyphs(
        "Identity-H",
        [7887, 7891, 633],
        [0x3001, 0x30fc, 0x3001],
        "Japan1"
      );

      expect(glyphs).toEqual([
        { fontChar: "︑", isRotated: false },
        { fontChar: "ー", isRotated: true },
        { fontChar: "、", isRotated: false },
      ]);
    });

    it("should use all the vertical CIDs of an ordering", async () => {
      // 100 is the CID of U+3001 for horizontal writing in GB1.
      expect(
        await getGlyphs(
          "Identity-H",
          [575, 592, 100],
          [0x3001, 0x3016, 0x3001],
          "GB1"
        )
      ).toEqual([
        { fontChar: "︑", isRotated: false },
        { fontChar: "︗", isRotated: false },
        { fontChar: "、", isRotated: false },
      ]);
      expect(
        await getGlyphs(
          "Identity-H",
          [8268, 12139, 16331],
          [0xff0c, 0x3018, 0x30a0],
          "Japan1"
        )
      ).toEqual([
        { fontChar: "︐", isRotated: false },
        { fontChar: "〘", isRotated: true },
        { fontChar: "゠", isRotated: true },
      ]);
    });

    it("should not rotate the fullwidth macron", async () => {
      const glyphs = await getGlyphs("Identity-V", [1, 2], [0x30fc, 0xffe3]);

      expect(glyphs).toEqual([
        { fontChar: "ー", isRotated: true },
        { fontChar: "￣", isRotated: false },
      ]);
    });
  });

  it("uses the style flags of non-embedded fonts (issue 3109)", () => {
    const getStyle = (name, flags) => {
      const { bold, italic } = new Font(
        name,
        null,
        {
          type: "MMType1",
          flags,
          differences: new Map(),
          defaultEncoding: [],
          toUnicode: new ToUnicodeMap(new CharCodeMap()),
          widths: [],
        },
        {}
      );
      return { bold, italic };
    };

    expect(getStyle("MyriadMM_400_600_", 32)).toEqual({
      bold: false,
      italic: false,
    });
    expect(getStyle("MyriadMM_565_600_", 262176)).toEqual({
      bold: true,
      italic: false,
    });
    expect(getStyle("LetterGothic-Slanted", 97)).toEqual({
      bold: false,
      italic: true,
    });
  });

  describe("non-embedded fonts", () => {
    function loadFont(name, { type = "TrueType", ...properties } = {}) {
      return new Font(
        name,
        null,
        {
          type,
          differences: new Map(),
          defaultEncoding: [],
          toUnicode: new IdentityToUnicodeMap(0, 0xffff),
          widths: [],
          ...properties,
        },
        {}
      );
    }

    function loadCIDFont(name, entries) {
      let toUnicode;
      if (entries) {
        const map = new CharCodeMap();
        for (const [charCode, str] of entries) {
          map.set(charCode, str);
        }
        toUnicode = new ToUnicodeMap(map);
      } else {
        toUnicode = new IdentityToUnicodeMap(0, 0xffff);
      }
      return loadFont(name, {
        type: "CIDFontType2",
        composite: true,
        cMap: new IdentityCMap(false, 2),
        cidEncoding: "Identity-H",
        toUnicode,
      });
    }

    it("uses the style flags to pick the standard font", () => {
      for (const [name, flags, standardFontName] of [
        ["Arial", 32, "Helvetica"],
        ["Arial", 262176, "Helvetica-Bold"],
        ["Arial-Bold", 96, "Helvetica-BoldOblique"],
        ["TimesNewRoman", 98, "Times-Italic"],
        ["CourierNew", 262241, "Courier-BoldOblique"],
        ["Symbol", 262148, "Symbol"],
        ["ZapfDingbats", 262148, "ZapfDingbats"],
      ]) {
        expect(loadFont(name, { flags }).standardFontName)
          .withContext(`${name} ${flags}`)
          .toEqual(standardFontName);
      }
    });

    it("ignores the prefix of a font subset", () => {
      const font = loadCIDFont("ABCDEF+ArialMT");
      expect(font.standardFontName).toEqual("Helvetica");
      expect(font.charsToGlyphs("\x00\x24")[0].fontChar).toEqual("A");
    });

    it("removes the characters that would break the canvas font string", () => {
      expect(loadFont('Foo"Bar\\').loadedName).toEqual("FooBar");
    });

    it("finds the serif fonts with a space in their name", () => {
      for (const name of ["Book Antiqua", "CenturySchoolbook-Bold"]) {
        expect(loadFont(name).fallbackName).withContext(name).toEqual("serif");
      }
    });

    it("keeps the ToUnicode entries of standard CID fonts", () => {
      const font = loadCIDFont("ArialMT", [
        [1, "ffi"],
        [2, "\u{1d465}"],
      ]);
      expect(
        font.charsToGlyphs("\x00\x01\x00\x02\x00\x24").map(g => g.unicode)
      ).toEqual(["ffi", "\u{1d465}", "A"]);
      expect(font.encodeString("A")).toEqual(["\x00\x24"]);
    });

    it("uses the vertical glyphs of the CIDs stored as strings", () => {
      const cMap = new CMap();
      cMap.mapOne(0x41, "\x1e\xcf");
      const toUnicode = new CharCodeMap();
      toUnicode.set(0x41, "\u3001");
      const font = loadFont("TestFont", {
        type: "CIDFontType0",
        composite: true,
        cMap,
        cidSystemInfo: { registry: "Adobe", ordering: "Japan1" },
        toUnicode: new ToUnicodeMap(toUnicode),
      });
      expect(font._charToGlyph(0x41).fontChar).toEqual("︑");
    });
  });

  it("gives one position per character for a font with an error", () => {
    expect(new ErrorFont("error").getCharPositions("abc")).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
    ]);
  });

  describe("encodeString", () => {
    // `encodeString` only reads `this.toUnicode` and `this.cMap`, so a
    // full `Font` (which needs a complete properties/font-file setup) isn't
    // necessary to exercise it in isolation.
    function encodeString(str, { cMap = null } = {}) {
      const fakeFont = {
        toUnicode: new IdentityToUnicodeMap(0, 0x10ffff),
        cMap,
      };
      return Font.prototype.encodeString.call(fakeFont, str);
    }

    it("should keep the character after U+FFFE or U+FFFF", () => {
      expect(encodeString("￿A")).toEqual(["\xffA"]);
      expect(encodeString("￾B")).toEqual(["\xfeB"]);
    });

    it("should still treat a real surrogate pair as one code point", () => {
      // U+1F602 ("😂") is genuinely represented by a surrogate pair; the
      // character after it must still be kept, and the pair itself must
      // not be split into its two unpaired halves.
      expect(encodeString("😂C")).toEqual(["\x02C"]);
    });
  });

  describe("TrueType fonts", () => {
    function concat(arrays) {
      let length = 0;
      for (const array of arrays) {
        length += array.length;
      }
      const out = new Uint8Array(length);
      let offset = 0;
      for (const array of arrays) {
        out.set(array, offset);
        offset += array.length;
      }
      return out;
    }
    function u16(value) {
      return new Uint8Array([(value >> 8) & 0xff, value & 0xff]);
    }
    function u32(value) {
      return new Uint8Array([
        (value >>> 24) & 0xff,
        (value >>> 16) & 0xff,
        (value >>> 8) & 0xff,
        value & 0xff,
      ]);
    }
    function pad4(array) {
      const remainder = array.length % 4;
      return remainder ? concat([array, new Uint8Array(4 - remainder)]) : array;
    }
    // Groups are [startCharCode, endCharCode, startGlyphId] triples.
    function format12(groups, { length, nGroups } = {}) {
      const parts = [
        u16(12),
        u16(0),
        u32(length ?? 16 + 12 * groups.length),
        u32(0),
        u32(nGroups ?? groups.length),
      ];
      for (const [start, end, glyphId] of groups) {
        parts.push(u32(start), u32(end), u32(glyphId));
      }
      return concat(parts);
    }
    // Format 6: consecutive codes.
    function format6(firstCode, glyphIds) {
      return concat([
        u16(6),
        u16(10 + 2 * glyphIds.length),
        u16(0),
        u16(firstCode),
        u16(glyphIds.length),
        ...glyphIds.map(u16),
      ]);
    }
    // Segments are [startCode, endCode, idDelta, idRangeOffset].
    function format4(segments, glyphIds = []) {
      const column = i => segments.map(segment => u16(segment[i]));
      return concat([
        u16(4),
        u16(16 + 8 * segments.length + 2 * glyphIds.length),
        u16(0),
        u16(2 * segments.length),
        new Uint8Array(6),
        ...column(1),
        u16(0),
        ...column(0),
        ...column(2),
        ...column(3),
        ...glyphIds.map(u16),
      ]);
    }
    // Subtables are [platformId, encodingId, data].
    function createCmap(subtables) {
      const parts = [u16(0), u16(subtables.length)];
      let offset = 4 + 8 * subtables.length;
      for (const [platformId, encodingId, data] of subtables) {
        parts.push(u16(platformId), u16(encodingId), u32(offset));
        offset += data.length;
      }
      return concat([...parts, ...subtables.map(([, , data]) => data)]);
    }
    // The glyph ids of the new font, by the original char codes.
    function getGlyphIds(font) {
      const data = new FontTestData(font.data);
      return Object.fromEntries(
        [...font.toFontChar].map(([charCode, fontCharCode]) => [
          charCode,
          data.getGlyphId(fontCharCode),
        ])
      );
    }

    // `patchTables` can change or remove tables, and `extraLengths` is added to
    // the lengths in the table directory.
    function loadFont(
      numGlyphs,
      cmapSubtable,
      glyphs = null,
      { cmapTable, patchTables, extraLengths, ...properties } = {}
    ) {
      const head = concat([
        u32(0x00010000),
        u32(0x00010000),
        u32(0),
        u32(0x5f0f3cf5),
        u16(0),
        u16(1000),
        u32(0),
        u32(0),
        u32(0),
        u32(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(8),
        u16(0),
        u16(0),
        u16(0),
      ]);
      const maxp = concat([
        u32(0x00010000),
        u16(numGlyphs),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
      ]);
      const hhea = concat([
        u32(0x00010000),
        u16(800),
        u16(0),
        u16(0),
        u16(500),
        u16(0),
        u16(0),
        u16(500),
        u16(1),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u16(1),
      ]);
      const hmtx = concat([u16(500), u16(0)]);
      // Without glyphs, repair rebuilds loca/glyf with a fallback glyph.
      let loca = new Uint8Array(6);
      let glyf = new Uint8Array(4);
      if (glyphs) {
        let glyphOffset = 0;
        loca = concat([
          u16(0),
          ...glyphs.map(glyph => {
            glyphOffset += glyph.length;
            return u16(glyphOffset / 2);
          }),
        ]);
        glyf = concat(glyphs);
      }
      const post = concat([
        u32(0x00030000),
        u32(0),
        u16(0),
        u16(0),
        u32(0),
        u32(0),
        u32(0),
        u32(0),
        u32(0),
      ]);
      // Use (3, 1): readCmapTable does not select (3, 10) subtables.
      const cmap =
        cmapTable ??
        concat([u16(0), u16(1), u16(3), u16(1), u32(12), cmapSubtable]);

      const tableData = { cmap, glyf, head, hhea, hmtx, loca, maxp, post };
      patchTables?.(tableData);
      const tables = Object.entries(tableData).sort((a, b) =>
        a[0] < b[0] ? -1 : 1
      );
      let searchRange = 1,
        entrySelector = 0;
      while (searchRange * 2 <= tables.length) {
        searchRange *= 2;
        entrySelector++;
      }
      searchRange *= 16;
      const sfntHeader = concat([
        u32(0x00010000),
        u16(tables.length),
        u16(searchRange),
        u16(entrySelector),
        u16(tables.length * 16 - searchRange),
      ]);
      let offset = sfntHeader.length + tables.length * 16;
      const directory = [],
        bodies = [];
      for (const [tableTag, data] of tables) {
        directory.push(
          concat([
            Uint8Array.from(tableTag, c => c.charCodeAt(0)),
            u32(0),
            u32(offset),
            u32(data.length + (extraLengths?.[tableTag] ?? 0)),
          ])
        );
        const padded = pad4(data);
        bodies.push(padded);
        offset += padded.length;
      }
      const file = new Stream(concat([sfntHeader, ...directory, ...bodies]));

      return new Font(
        "TestFont",
        file,
        {
          type: "TrueType",
          composite: false,
          loadedName: "font",
          differences: new Map(),
          defaultEncoding: [],
          hasEncoding: false,
          glyphNames: null,
          italicAngle: 0,
          firstChar: 0,
          lastChar: 0xffff,
          xHeight: 0,
          capHeight: 800,
          ascent: 800,
          descent: 0,
          toUnicode: new IdentityToUnicodeMap(0, 0xffff),
          widths: [],
          defaultWidth: 0,
          ...properties,
        },
        { fontExtraProperties: false }
      );
    }

    it("preserves valid supplementary mappings and the last glyph", () => {
      // One contour, one point at (1, 1), no instructions.
      const glyph = new Uint8Array([
        0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0x37, 1, 1, 0,
      ]);
      const font = loadFont(
        4,
        format12([
          [0x41, 0x41, 1],
          [0x10000, 0x10001, 2],
          [0x10ffff, 0x10ffff, 3],
        ]),
        [new Uint8Array(0), glyph, glyph, glyph]
      );

      expect([...font.toFontChar.keys()]).toEqual([
        0x41, 0x10000, 0x10001, 0x10ffff,
      ]);
      // Check glyph IDs after remapping char codes to the private-use area.
      for (const [charCode, glyphId] of [
        [0x41, 1],
        [0x10000, 2],
        [0x10001, 3],
        [0x10ffff, 3],
      ]) {
        const fontChar = font.toFontChar.get(charCode);
        const { start, idDelta, ids } = font.renderer.cmap.find(
          range => range.start <= fontChar && fontChar <= range.end
        );
        const mappedGlyphId = ids ? ids[fontChar - start] : fontChar;
        expect((mappedGlyphId + idDelta) & 0xffff).toBe(glyphId);
      }
    });

    it("uses the Unicode cmap for what's not in the Mac one (issue 10702)", () => {
      const glyph = new Uint8Array([
        0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0x37, 1, 1, 0,
      ]);
      // Format 6: "A" is glyph 1, and 0xd2 glyph 2.
      const subtable = concat([
        u16(6),
        u16(10 + 2 * 146),
        u16(0),
        u16(0x41),
        u16(146),
        u16(1),
        new Uint8Array(2 * 144),
        u16(2),
      ]);
      const cmapTable = concat([
        u16(0),
        u16(2),
        u16(0),
        u16(3),
        u32(20),
        u16(1),
        u16(0),
        u32(20),
        subtable,
      ]);
      const font = loadFont(3, null, [new Uint8Array(0), glyph, glyph], {
        cmapTable,
        flags: 32,
        hasEncoding: true,
        baseEncodingName: "WinAnsiEncoding",
      });

      // The Mac code 0xd2 is quotedblleft, 0x93 in WinAnsiEncoding. Ograve is
      // 0xd2 in WinAnsiEncoding and in Unicode, but 0xf1 in
      // MacRomanEncoding.
      expect([...font.toFontChar.keys()]).toEqual([0x41, 0x93, 0xd2]);
    });

    const emptyGlyph = new Uint8Array(0);
    const pointGlyph = new Uint8Array([
      0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0x37, 1, 1, 0,
    ]);
    const winAnsi = {
      flags: 32,
      hasEncoding: true,
      baseEncodingName: "WinAnsiEncoding",
    };

    it("uses the Unicode cmap when the Mac one fills a gap with glyph 0", () => {
      // The endash is 0x96 in WinAnsiEncoding and 0xd0 in MacRomanEncoding.
      const cmapTable = createCmap([
        [0, 3, format6(0x2013, [2])],
        [1, 0, format6(0x41, [1, ...new Array(0x90).fill(0)])],
      ]);
      const font = loadFont(3, null, [emptyGlyph, pointGlyph, pointGlyph], {
        cmapTable,
        ...winAnsi,
      });
      expect(getGlyphIds(font)).toEqual({ 0x41: 1, 0x96: 2 });
    });

    it("uses a full Unicode cmap when there's no other one", () => {
      const subtable = format12([
        [0x41, 0x41, 1],
        [0x2013, 0x2013, 2],
      ]);
      for (const [platformId, encodingId] of [
        [3, 10],
        [0, 4],
      ]) {
        const font = loadFont(3, null, [emptyGlyph, pointGlyph, pointGlyph], {
          cmapTable: createCmap([[platformId, encodingId, subtable]]),
          ...winAnsi,
        });
        expect(getGlyphIds(font))
          .withContext(`(${platformId}, ${encodingId})`)
          .toEqual({ 0x41: 1, 0x96: 2 });
      }
    });

    it("uses ToUnicode for an unknown glyph name with a Mac cmap", () => {
      const toUnicode = new CharCodeMap();
      toUnicode.set(0x41, "é");
      const font = loadFont(2, null, [emptyGlyph, pointGlyph], {
        // The Mac code of eacute is 0x8e.
        cmapTable: createCmap([[1, 0, format6(0x8e, [1])]]),
        ...winAnsi,
        differences: new Map([[0x41, "g12"]]),
        toUnicode: new ToUnicodeMap(toUnicode),
        hasIncludedToUnicodeMap: true,
      });
      expect(getGlyphIds(font)).toEqual({ 0x41: 1, 0xe9: 1 });
    });

    it("keeps glyph 0 for the empty entries of a format 4 cmap", () => {
      const font = loadFont(
        3,
        format4(
          [
            [0x41, 0x42, 1, 4],
            [0xffff, 0xffff, 1, 0],
          ],
          [0, 1]
        ),
        [emptyGlyph, pointGlyph, pointGlyph]
      );
      expect(getGlyphIds(font)).toEqual({ 0x42: 2 });
    });

    it("bounds the total mappings of overlapping format 4 segments", () => {
      const segments = Array.from({ length: 40 }, () => [0, 0xf000, 0, 0]);
      segments.push([0xf100, 0xf100, 0x0f01, 0]);
      const font = loadFont(2, format4(segments), [emptyGlyph, pointGlyph]);
      expect(font.toFontChar.has(0xf000)).toBeTrue();
      expect(font.toFontChar.has(0xf100)).toBeFalse();
    });

    it("bounds the number of fonts of a TrueType Collection", () => {
      const getInt32 = spyOn(Stream.prototype, "getInt32").and.callThrough();
      const file = new Stream(
        concat([
          Uint8Array.from("ttcf", c => c.charCodeAt(0)),
          u32(0x00010000),
          u32(100000),
        ])
      );
      const font = new Font(
        "TestFont",
        file,
        {
          type: "TrueType",
          differences: new Map(),
          defaultEncoding: [],
          toUnicode: new IdentityToUnicodeMap(0, 255),
          widths: [],
        },
        {}
      );
      expect(font.missingFile).toBeTrue();
      expect(getInt32.calls.count()).toBeLessThan(10);
    });

    describe("post table", () => {
      // The font has no cmap, so the code can only use the last glyph name.
      function loadNamedFont(names, extraLength = 0) {
        const post = concat([
          u32(0x00020000),
          new Uint8Array(28),
          u16(names.length + 1),
          u16(0),
          ...names.map((_, i) => u16(258 + i)),
          ...names.map(name =>
            Uint8Array.from(
              [name.length, ...name].map(c => c.charCodeAt?.(0) ?? c)
            )
          ),
        ]);
        return loadFont(
          names.length + 1,
          emptyGlyph,
          [emptyGlyph, ...names.map(() => pointGlyph)],
          {
            differences: new Map([[0x41, names.at(-1)]]),
            extraLengths: { post: extraLength },
            patchTables(tables) {
              delete tables.cmap;
              tables.post = post;
            },
          }
        );
      }

      it("keeps the glyph names after an empty one", () => {
        const font = loadNamedFont(["foo", "", "bar"]);
        expect(getGlyphIds(font)).toEqual({ 0x41: 3 });
      });

      it("stops at the end of the file", () => {
        const font = loadNamedFont(["foo", "bar"], 40);
        expect(getGlyphIds(font)).toEqual({ 0x41: 2 });
      });
    });

    it("repairs an invalid indexToLocFormat", () => {
      const font = loadFont(
        2,
        format12([[0x41, 0x41, 1]]),
        [emptyGlyph, pointGlyph],
        {
          patchTables({ head }) {
            head[50] = 1;
          },
        }
      );
      expect(getGlyphIds(font)).toEqual({ 0x41: 1 });
    });

    it("repairs the length of a loca table before another one", () => {
      const glyphs = [emptyGlyph, ...new Array(4).fill(pointGlyph)];
      const font = loadFont(5, format12([[0x41, 0x44, 1]]), glyphs, {
        extraLengths: { loca: -4 },
      });
      expect(getGlyphIds(font)).toEqual({ 0x41: 1, 0x42: 2, 0x43: 3, 0x44: 4 });
    });

    it("loads a font without an hmtx table", () => {
      const font = loadFont(
        2,
        format12([[0x41, 0x41, 1]]),
        [emptyGlyph, pointGlyph],
        {
          patchTables(tables) {
            delete tables.hmtx;
          },
        }
      );
      expect(font.missingFile).toBeFalse();
      expect(new FontTestData(font.data).tables.get("hmtx").length).toEqual(8);
    });

    it("creates the missing tables of an XFA font", () => {
      const glyphs = [emptyGlyph, pointGlyph, pointGlyph, pointGlyph];
      // U+AA60 is outside of all the OS/2 ranges.
      const subtable = format12([
        [0, 0, 1],
        [0x20, 0x20, 2],
        [0xaa60, 0xaa60, 3],
      ]);
      const font = loadFont(4, subtable, glyphs, { cssFontInfo: {} });
      expect(font.missingFile).toBeFalse();
      const { tables, view } = new FontTestData(font.data);
      const { offset } = tables.get("OS/2");
      expect(view.getUint32(offset + 42)).toEqual(1); // ulUnicodeRange1
      expect(view.getUint16(offset + 64)).toEqual(0); // usFirstCharIndex

      const withoutCmap = loadFont(4, emptyGlyph, glyphs, {
        cssFontInfo: {},
        patchTables(t) {
          delete t.cmap;
        },
      });
      expect(withoutCmap.missingFile).toBeFalse();
      expect(new FontTestData(withoutCmap.data).tables.has("cmap")).toBeTrue();
    });

    function getGlyphBBox(font, charCode = 0x41) {
      return font.renderer.getGlyphBBox(
        String.fromCodePoint(font.toFontChar.get(charCode))
      );
    }

    // One contour of on-curve points, with an empty header box.
    function simpleGlyph(points) {
      const deltas = axis =>
        points.map((point, i) => u16(point[axis] - (i && points[i - 1][axis])));
      return concat([
        u16(1),
        new Uint8Array(8),
        u16(points.length - 1),
        u16(0),
        new Uint8Array(points.length).fill(1),
        ...deltas(0),
        ...deltas(1),
        // Keep an even length for the short loca format.
        new Uint8Array(points.length % 2),
      ]);
    }

    // Components are [flags, glyphIndex, argument1, argument2], with words.
    function compositeGlyph(components) {
      const ARG_1_AND_2_ARE_WORDS = 0x01,
        MORE_COMPONENTS = 0x20;
      return concat([
        u16(0xffff),
        new Uint8Array(8),
        ...components.flatMap(([flags, ...args], i) =>
          [
            flags |
              ARG_1_AND_2_ARE_WORDS |
              (i < components.length - 1 ? MORE_COMPONENTS : 0),
            ...args,
          ].map(u16)
        ),
      ]);
    }

    const ARGS_ARE_XY_VALUES = 0x02;
    const triangle = simpleGlyph([
      [0, 0],
      [1000, 0],
      [1000, 1000],
    ]);

    it("should bound a glyph by its outline points", () => {
      const glyph = simpleGlyph([
        [100, -50],
        [600, 700],
        [300, 0],
      ]);
      const font = loadFont(2, format12([[0x41, 0x41, 1]]), [
        new Uint8Array(0),
        glyph,
      ]);

      const bbox = getGlyphBBox(font);
      expect(bbox.map(v => Math.round(v * 1000))).toEqual([100, -50, 600, 700]);
      // The browser draws a glyph missing from the font with a fallback font.
      expect(font.renderer.getGlyphBBox("中")).toBeFalse();
    });

    it("should remove a repeat flag with a count of zero", () => {
      // The three flags, after the 14 bytes of the header, are 9 (0), 1 and 1.
      const glyph = concat([
        triangle.subarray(0, 14),
        new Uint8Array([9, 0, 1, 1]),
        triangle.subarray(17, 29),
      ]);
      const font = loadFont(2, format12([[0x41, 0x41, 1]]), [
        emptyGlyph,
        glyph,
      ]);
      const { tables } = new FontTestData(font.data);
      const { offset } = tables.get("glyf");
      expect(font.data.subarray(offset, offset + 29)).toEqual(
        triangle.subarray(0, 29)
      );
    });

    it("should position composite glyph components with points", () => {
      // The triangle, then the triangle with its point 0 on the point 2 of the
      // first one, or on a missing point.
      const composite = point =>
        compositeGlyph([
          [ARGS_ARE_XY_VALUES, 1, 0, 0],
          [0, 1, point, 0],
        ]);
      const font = loadFont(
        4,
        format12([
          [0x41, 0x41, 2],
          [0x42, 0x42, 3],
        ]),
        [new Uint8Array(0), triangle, composite(2), composite(9)]
      );
      expect(getGlyphBBox(font)).toEqual([0, 0, 2, 2]);
      expect(getGlyphBBox(font, 0x42)).toBeFalse();
    });

    it("should resolve each nested composite glyph once", () => {
      // Each glyph is the previous one, and the triangle positioned on it.
      const depth = 30;
      const glyphs = [triangle];
      for (let i = 1; i <= depth; i++) {
        glyphs.push(
          compositeGlyph([
            [ARGS_ARE_XY_VALUES, i - 1, 0, 0],
            [0, 0, 2, 0],
          ])
        );
      }
      const font = loadFont(depth + 1, format12([[0x41, 0x41, depth]]), glyphs);

      expect(getGlyphBBox(font)).toEqual([0, 0, 2, 2]);
    });

    it("should reject the composite glyphs with too many points", () => {
      // Each glyph is the previous one twice.
      const depth = 18;
      const glyphs = [triangle];
      for (let i = 1; i <= depth; i++) {
        glyphs.push(
          compositeGlyph([
            [ARGS_ARE_XY_VALUES, i - 1, 0, 0],
            [ARGS_ARE_XY_VALUES, i - 1, 0, 0],
          ])
        );
      }
      // The last one needs the points of the others.
      glyphs.push(
        compositeGlyph([
          [ARGS_ARE_XY_VALUES, depth, 0, 0],
          [0, 0, 2, 0],
        ])
      );
      const font = loadFont(
        glyphs.length,
        format12([[0x41, 0x43, depth - 1]]),
        glyphs
      );
      const { renderer } = font;
      const getGlyph = spyOn(renderer.glyfTable, "getGlyph").and.callThrough();

      expect(getGlyphBBox(font, 0x42)).toBeFalse();
      expect(getGlyphBBox(font, 0x43)).toBeFalse();
      expect(getGlyph.calls.count()).toBeLessThan(0x10000);
    });

    it("should skip the empty contours of a glyph", () => {
      // The end points of the three contours are 2, 2 and 1.
      const glyph = concat([
        u16(3),
        triangle.subarray(2, 12),
        u16(2),
        u16(2),
        triangle.subarray(12),
      ]);
      const font = loadFont(2, format12([[0x41, 0x41, 1]]), [
        emptyGlyph,
        triangle,
      ]);
      font.renderer.glyphs[1] = glyph;
      expect(getGlyphBBox(font)).toEqual([0, 0, 1, 1]);
    });

    it("should not take a number of contours for an endchar", () => {
      const count = 14 << 8;
      const glyph = concat([
        u16(count),
        new Uint8Array(8),
        ...Array.from({ length: count }, (_, i) => u16(i)),
        u16(0),
        // On-curve points, all at (0, 0).
        new Uint8Array(count).fill(0x31),
      ]);
      const font = loadFont(2, format12([[0x41, 0x41, 1]]), [
        emptyGlyph,
        triangle,
      ]);
      const { renderer } = font;
      renderer.glyphs[1] = glyph;
      expect(getGlyphBBox(font)).toEqual([0, 0, 0, 0]);
      expect(renderer.compileGlyph(glyph, 1).length).toBeGreaterThan(0);
    });

    it("does not expand a group spanning the whole 32-bit range", () => {
      const font = loadFont(4, format12([[0, 0xffffffff, 0]]));
      // The original parser would expand this group to 2^32 mappings.
      expect(font.data.length).toBeLessThan(0x10000);
    });

    it("does not trust an inflated length or group count", () => {
      const font = loadFont(
        4,
        format12([[0, 0xffffffff, 0]], {
          length: 0xffffffff,
          nGroups: 0xffffffff,
        })
      );
      expect(font.data.length).toBeLessThan(0x10000);
    });

    it("bounds the total mappings across many groups", () => {
      // Without the aggregate bound: 1024 * 65535 mappings.
      const groups = Array.from({ length: 1024 }, () => [0, 65534, 0]);
      const font = loadFont(65535, format12(groups));
      expect(font.data.length).toBeLessThan(0x400000);
    });
  });

  describe("CFF fonts", () => {
    // Example font from Appendix D of the CFF spec:
    // https://adobe-type-tools.github.io/font-tech-notes/pdfs/5176.CFF.pdf
    const exampleFont = Uint8Array.fromHex(
      "0100040100010101134142434445462b" +
        "54696d65732d526f6d616e000101011f" +
        "f81b00f81c02f81d03f819041c6f000d" +
        "fb3cfb6efa7cfa1605e911b8f1120003" +
        "01010813183030312e30303754696d65" +
        "7320526f6d616e54696d657300000002" +
        "010102030e0e7d99f92a99fb7695f773" +
        "8b06f79a93fc7c8c077d99f85695f75e" +
        "9908fb6e8cf87393f7108b09a70adf0b" +
        "f78e14"
    );

    function createFont(fontBBox, fontMatrix = null, properties = null) {
      const cff = new CFFParser(
        new Stream(exampleFont),
        {},
        SEAC_ANALYSIS_ENABLED
      ).parse();
      cff.topDict.setByName("FontBBox", fontBBox);
      if (fontMatrix) {
        cff.topDict.setByName("FontMatrix", fontMatrix);
      }

      return loadFont(new CFFCompiler(cff).compile(), properties);
    }

    function loadFont(data, properties = null) {
      return new Font(
        "TestFont",
        new Stream(data),
        {
          type: "Type1",
          subtype: "Type1C",
          composite: false,
          loadedName: "font",
          differences: new Map(),
          defaultEncoding: [],
          toUnicode: new IdentityToUnicodeMap(0, 255),
          widths: [],
          defaultWidth: 0,
          italicAngle: 0,
          xHeight: 0,
          capHeight: 0,
          ...properties,
        },
        {}
      );
    }

    it("should keep the widths of a font with a rotated matrix", () => {
      const font = createFont([0, 0, 1000, 1000], [0, 0.001, -0.001, 0, 0, 0], {
        widths: { 65: 600 },
        defaultWidth: 500,
      });
      expect(font.missingFile).toBeFalse();
      expect(font.fontMatrix[0]).toEqual(0);
      expect(font.widths).toEqual({ 65: 600 });
      expect(font.defaultWidth).toEqual(500);
    });

    it("should scale the vertical metrics with the font matrix", () => {
      const metrics = [-1000, 250, 800];
      const font = createFont(
        [0, 0, 1000, 1000],
        [0.0005, 0, 0, 0.0005, 0, 0],
        {
          widths: { 65: 600 },
          defaultWidth: 500,
          vertical: true,
          defaultVMetrics: [-900, 250, 880],
          vmetrics: { 65: metrics, 66: metrics },
        }
      );
      expect(font.widths).toEqual({ 65: 1200 });
      expect(font.defaultVMetrics).toEqual([-1800, 500, 1760]);
      expect(font.vmetrics).toEqual({
        65: [-2000, 500, 1600],
        66: [-2000, 500, 1600],
      });
    });

    it("should keep the number of glyphs of an OpenType font when its CFF data can't be compiled", () => {
      const { data } = createFont([0, 0, 1000, 1000]);
      // Not "OTTO", to not only use the CFF data.
      data.set([0, 1, 0, 0]);
      const getNumGlyphs = fontData => {
        const { tables, view } = new FontTestData(fontData);
        return view.getUint16(tables.get("maxp").offset + 4);
      };
      const numGlyphs = getNumGlyphs(data);
      const properties = { type: "TrueType", subtype: null };

      expect(getNumGlyphs(loadFont(data.slice(), properties).data)).toEqual(
        numGlyphs + 1
      );
      spyOn(CFFCompiler.prototype, "compile").and.throwError("Failed");
      expect(getNumGlyphs(loadFont(data.slice(), properties).data)).toEqual(
        numGlyphs
      );
    });

    function getHorizontalExtents(data) {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const numTables = view.getUint16(4);
      for (let i = 0; i < numTables; i++) {
        const record = 12 + i * 16;
        const tag = String.fromCharCode(...data.subarray(record, record + 4));
        if (tag === "head") {
          const offset = view.getUint32(record + 8);
          return [view.getInt16(offset + 36), view.getInt16(offset + 40)];
        }
      }
      return null;
    }

    it("should skip charstring validation when rendering compiled CFF data", () => {
      const font = createFont([-168, -218, 1000, 898]);
      const validate = spyOn(
        CFFParser.prototype,
        "parseCharStrings"
      ).and.callThrough();

      expect(font.renderer.glyphs.length).toBeGreaterThan(0);
      expect(validate).not.toHaveBeenCalled();
    });

    it("should validate original CFF data after compilation fails", () => {
      const cff = new CFFParser(
        new Stream(exampleFont),
        {},
        SEAC_ANALYSIS_ENABLED
      ).parse();
      // A global subroutine that calls itself. Validation replaces the glyph,
      // but that replacement isn't written back to the original font bytes.
      cff.globalSubrIndex.add(new Uint8Array([32, 29, 11]));
      cff.charStrings.set(1, new Uint8Array([32, 29, 14]));
      const data = new CFFCompiler(cff).compile();
      const compile = spyOn(CFFCompiler.prototype, "compile").and.throwError(
        "CFF compilation failed"
      );

      const font = loadFont(data);
      expect(compile).toHaveBeenCalledTimes(1);
      expect(font.missingFile).toBeFalse();
      const renderer = font.renderer;
      expect(renderer.glyphs[1]).toEqual(new Uint8Array([14]));
      expect(renderer.compileGlyph(renderer.glyphs[1], 1).length).toEqual(0);
      // The original data doesn't have the copy of glyph 0.
      const { tables, view } = new FontTestData(font.data);
      expect(view.getUint16(tables.get("maxp").offset + 4)).toEqual(
        renderer.glyphs.length
      );
    });

    describe("outlines", () => {
      // The operands are integers in [-107, 107], the operators are strings.
      const OPERATORS = {
        rlineto: [5],
        vlineto: [7],
        endchar: [14],
        rmoveto: [21],
        and: [12, 3],
        or: [12, 4],
        not: [12, 5],
        abs: [12, 9],
        add: [12, 10],
        sub: [12, 11],
        div: [12, 12],
        neg: [12, 14],
        eq: [12, 15],
        drop: [12, 18],
        ifelse: [12, 22],
        mul: [12, 24],
        sqrt: [12, 26],
        dup: [12, 27],
        exch: [12, 28],
        index: [12, 29],
        roll: [12, 30],
        flex1: [12, 37],
      };

      function getBBox(charString) {
        const { renderer } = createFont([-168, -218, 1000, 898]);
        renderer.glyphs[1] = Uint8Array.from(
          charString
            .split(" ")
            .flatMap(op => OPERATORS[op] || (isNaN(op) ? [] : [+op + 139]))
        );
        renderer.cmap = [{ start: 0x41, end: 0x41, idDelta: 1 - 0x41 }];
        const bbox = renderer.getGlyphBBox("A");
        return bbox && bbox.map(v => Math.round(v * 1000));
      }

      it("should put flex1 back on its first coordinate", () => {
        expect(
          getBBox(
            "0 0 rmoveto 10 0 10 -1 10 -2 10 0 10 0 10 flex1 50 vlineto endchar"
          )
        ).toEqual([0, -3, 60, 50]);
        expect(
          getBBox(
            "0 0 rmoveto 0 10 -1 10 -2 10 0 10 0 10 10 flex1 50 0 rlineto endchar"
          )
        ).toEqual([-3, 0, 50, 60]);
      });

      it("should compute the arithmetic operators", () => {
        for (const [operations, result] of [
          ["2 3 and", 1],
          ["0 2 or", 1],
          ["0 not", 1],
          ["-5 abs", 5],
          ["3 4 add", 7],
          ["9 4 sub", 5],
          ["10 2 div", 5],
          ["-5 neg", 5],
          ["3 3 eq", 1],
          ["7 8 drop", 7],
          ["5 6 1 2 ifelse", 5],
          ["5 6 2 1 ifelse", 6],
          ["3 4 mul", 12],
          ["16 sqrt", 4],
          ["3 dup add", 6],
          ["3 10 exch sub", 7],
          ["5 6 7 2 index add add add", 23],
          ["1 2 3 3 1 roll sub sub", 4],
          ["10 2 3 3 -1 roll sub sub", 9],
        ]) {
          expect(getBBox(`0 0 rmoveto ${operations} 0 rlineto endchar`))
            .withContext(operations)
            .toEqual([0, 0, result, 0]);
        }
      });

      it("should not know the bounds of an invalid glyph", () => {
        expect(getBBox("0 0 rmoveto 10 20 30 rlineto endchar")).toBeFalse();
      });
    });

    it("should extend the horizontal extents with the font bbox", () => {
      // FontDescriptor bbox from bug 1888084.
      let font = createFont([-1044, -3060, 4087.9998, 3560]);

      expect(font.missingFile).withContext("bug 1888084").toBeFalse();
      expect(getHorizontalExtents(font.data))
        .withContext("bug 1888084")
        .toEqual([-1044, 0x0fff]);

      font = createFont([-100.5, -218, 5000.5, 898]);

      expect(font.missingFile).withContext("wide bbox").toBeFalse();
      expect(getHorizontalExtents(font.data))
        .withContext("wide bbox")
        .toEqual([-101, 5001]);
    });

    it("should not shrink the default horizontal extents", () => {
      const font = createFont([100, -218, 1000, 898]);

      expect(font.missingFile).toBeFalse();
      expect(getHorizontalExtents(font.data)).toEqual([0, 0x0fff]);
    });
  });
});

describe("Tricky fonts", () => {
  function createTable(length, firstWord) {
    const view = new DataView(new ArrayBuffer(length));
    view.setUint32(0, firstWord);
    return { length, view };
  }

  it("matches the lengths and checksums of the hint tables", () => {
    const tables = {
      "cvt ": createTable(0x350, 0x11e5ead4),
      fpgm: createTable(0x9063, 0x5a30c93b),
      prep: createTable(0x7e, 0x13a42602),
    };
    // The last fpgm byte adds 0x100 to the DFKai-SB checksum.
    tables.fpgm.view.setUint8(0x9062, 1);
    expect(getTrickyFontNameFromTables(tables)).toBe("DFKai-SB");

    expect(getTrickyFontNameFromTables({ ...tables, prep: null })).toBeNull();
    tables.fpgm.view.setUint8(0x9062, 2);
    expect(getTrickyFontNameFromTables(tables)).toBeNull();
  });

  it("identifies a tricky font from its name", () => {
    expect(getTrickyFontName("ABCDEF+DFKaiShu-SB-Estd-BF")).toBe(
      "DFKaiShu-SB-Estd-BF"
    );
    expect(getTrickyFontName("Arial")).toBeNull();
    expect(getTrickyFontName(undefined)).toBeNull();
    // Use the ASCII match when the name would require Mac Roman transcoding.
    expect(getTrickyFontName("DFHei Caf\u00e9")).toBe("DFHei");
  });
});
