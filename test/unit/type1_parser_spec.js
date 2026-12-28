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

import { bytesToString, stringToBytes } from "../../src/shared/util.js";
import { Stream, StringStream } from "../../src/core/stream.js";
import { CFFParser } from "../../src/core/cff_parser.js";
import { SEAC_ANALYSIS_ENABLED } from "../../src/core/fonts_utils.js";
import { Type1Font } from "../../src/core/type1_font.js";
import { Type1Parser } from "../../src/core/type1_parser.js";

describe("Type1Parser", function () {
  function createCidKeyedFontStream({
    binary,
    cidCount = 3,
    fdBytes = 0,
    dataFormat = "Binary",
    declaredLength = binary.length,
    lenIV = -1,
    subrMapOffset = 0,
    subrCount = 0,
    sdBytes = 0,
    trailer = "",
    header = "",
  }) {
    const data = dataFormat === "Hex" ? binary.toHex() : bytesToString(binary);
    return new StringStream(
      "%!PS-Adobe-3.0 Resource-CIDFont\n" +
        "/CIDMapOffset 0 def\n" +
        `/FDBytes ${fdBytes} def\n` +
        "/GDBytes 1 def\n" +
        `/CIDCount ${cidCount} def\n` +
        header +
        `/SubrMapOffset ${subrMapOffset} def\n` +
        `/SDBytes ${sdBytes} def\n` +
        `/SubrCount ${subrCount} def\n` +
        "/Private 5 dict dup begin\n" +
        `/lenIV ${lenIV} def\n` +
        "end def\n" +
        `(${dataFormat}) ${declaredLength} StartData ${data}${trailer}`
    );
  }

  // Inverse of the Type 1 cipher: produces ciphertext that
  // `Type1Parser.readCharStrings` (with matching lenIV) decodes back to
  // `plain`. The leading `lenIV` plaintext bytes are zero padding.
  function encryptCharString(plain, lenIV, key = 4330) {
    const c1 = 52845,
      c2 = 22719;
    let r = key;
    const out = new Uint8Array(plain.length + lenIV);
    for (let i = 0; i < out.length; i++) {
      const src = i < lenIV ? 0 : plain[i - lenIV];
      const cipher = (src ^ (r >> 8)) & 0xff;
      out[i] = cipher;
      r = ((cipher + r) * c1 + c2) & 0xffff;
    }
    return out;
  }

  function createFontProgramStream(subrs, charstrings) {
    let program = `/lenIV -1 def\n/Subrs ${subrs.length} array\n`;
    for (let i = 0; i < subrs.length; i++) {
      const subr = bytesToString(new Uint8Array(subrs[i]));
      program += `dup ${i} ${subrs[i].length} RD ${subr} NP\n`;
    }
    program += `end\n/CharStrings ${charstrings.length} dict dup begin\n`;
    for (let i = 0; i < charstrings.length; i++) {
      const charstring = bytesToString(new Uint8Array(charstrings[i]));
      program += `/g${i} ${charstrings[i].length} RD ${charstring} ND\n`;
    }
    return new StringStream(program + "end");
  }

  function convertCharstrings(subrs, charstrings) {
    const stream = createFontProgramStream(subrs, charstrings);
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    return parser.extractFontProgram({}).charstrings.map(c => c.charstring);
  }

  const repeat = (ops, count) => new Array(count).fill(ops).flat();

  // 0 50 hsbw
  const hsbw = [139, 189, 13];

  it("splits tokens", function () {
    const stream = new StringStream("/BlueValues[-17 0]noaccess def");
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    expect(parser.getToken()).toEqual("/");
    expect(parser.getToken()).toEqual("BlueValues");
    expect(parser.getToken()).toEqual("[");
    expect(parser.getToken()).toEqual("-17");
    expect(parser.getToken()).toEqual("0");
    expect(parser.getToken()).toEqual("]");
    expect(parser.getToken()).toEqual("noaccess");
    expect(parser.getToken()).toEqual("def");
    expect(parser.getToken()).toBeNull();
  });

  it("handles glued tokens", function () {
    const stream = new StringStream("dup/CharStrings");
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    expect(parser.getToken()).toEqual("dup");
    expect(parser.getToken()).toEqual("/");
    expect(parser.getToken()).toEqual("CharStrings");
  });

  it("ignores whitespace", function () {
    const stream = new StringStream("\nab   c\t");
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    expect(parser.getToken()).toEqual("ab");
    expect(parser.getToken()).toEqual("c");
  });

  it("parses numbers", function () {
    const stream = new StringStream("123");
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    expect(parser.readNumber()).toEqual(123);
  });

  it("parses booleans", function () {
    const stream = new StringStream("true false");
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    expect(parser.readBoolean()).toEqual(1);
    expect(parser.readBoolean()).toEqual(0);
  });

  it("parses number arrays", function () {
    let stream = new StringStream("[1 2]");
    let parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    expect(parser.readNumberArray()).toEqual([1, 2]);
    // Variation on spacing.
    stream = new StringStream("[ 1 2 ]");
    parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    expect(parser.readNumberArray()).toEqual([1, 2]);
  });

  it("parses a number instead of an array", function () {
    const stream = new StringStream("50 def /StdVW [80]");
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    expect(parser.readNumberArray()).toEqual([50]);
    expect(parser.getToken()).toEqual("def");
  });

  it("skips comments", function () {
    const stream = new StringStream(
      "%!PS-AdobeFont-1.0: CMSY10 003.002\n" +
        "%%Title: CMSY10\n" +
        "%Version: 003.002\n" +
        "FontDirectory"
    );
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    expect(parser.getToken()).toEqual("FontDirectory");
  });

  it("parses font program", function () {
    const stream = new StringStream(
      "/ExpansionFactor  99\n" +
        "/Subrs 1 array\n" +
        "dup 0 1 RD x noaccess put\n" +
        "end\n" +
        "/CharStrings 46 dict dup begin\n" +
        "/.notdef 1 RD x ND\n" +
        "end"
    );
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const program = parser.extractFontProgram({});
    expect(program.charstrings.length).toEqual(1);
    expect(program.properties.privateData.get("ExpansionFactor")).toEqual(99);
  });

  it("finds the glyphs when the end of Subrs is missing", function () {
    for (const subrs of [
      "dup 0 1 RD x NP\n",
      "dup 0 1 RD x\n",
      "dup 0 1 RD x\ndup 1 1 RD x noaccess put\n",
    ]) {
      const stream = new StringStream(
        `/Subrs 2 array\n${subrs}/CharStrings 1 dict dup begin\n` +
          "/A 1 RD x ND\nend"
      );
      const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
      const { charstrings } = parser.extractFontProgram({});
      expect(charstrings.map(({ glyphName }) => glyphName)).toEqual(["A"]);
    }
  });

  it("uses the default lenIV when it isn't a number", function () {
    const stream = new StringStream(
      "/lenIV x def /StdHW 50 def /BlueFuzz 2 def"
    );
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const { privateData } = parser.extractFontProgram({}).properties;
    expect([...privateData]).toEqual([
      ["lenIV", 4],
      ["StdHW", 50],
      ["BlueFuzz", 2],
    ]);
  });

  it("fills the missing widths of all the codes of a glyph", function () {
    const stream = createFontProgramStream([], [[...hsbw, 14]]);
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const builtInEncoding = [];
    for (const code of [31, 32, 33, 160, 161]) {
      builtInEncoding[code] = "g0";
    }
    const widths = [];
    widths[33] = 7;
    parser.extractFontProgram({
      builtInEncoding,
      widths,
      firstChar: 32,
      lastChar: 160,
    });
    expect(Object.entries(widths)).toEqual([
      ["32", 50],
      ["33", 7],
      ["160", 50],
    ]);
  });

  it("rejects charstrings with too deeply nested subrs", function () {
    const subrs = [];
    for (let i = 0; i < 16; i++) {
      subrs.push([/* i + 1 */ 140 + i, /* callsubr */ 10, /* return */ 11]);
    }
    subrs.push([11]);
    const [deep, tooDeep] = convertCharstrings(subrs, [
      [...hsbw, /* 1 */ 140, 10, 14],
      [...hsbw, /* 0 */ 139, 10, 14],
    ]);
    expect(deep).not.toEqual([14]);
    expect(tooDeep).toEqual([14]);
  });

  it("rejects charstrings executing too many operators and operands", function () {
    const [short, tooLong, last] = convertCharstrings(
      [
        [...repeat([/* 1 */ 140, /* callsubr */ 10], 256), 11],
        [...repeat([/* 0 0 */ 139, 139, /* hstem */ 1], 1024), 11],
      ],
      [
        [...hsbw, /* 0 */ 139, 10, 14],
        [...hsbw, ...repeat([139, 10], 512), 14],
        [...hsbw, 139, 10, 14],
      ]
    );
    expect(short).not.toEqual([14]);
    expect(tooLong).toEqual([14]);
    // The limit is shared by all the glyphs.
    expect(last).toEqual([14]);
  });

  it("rejects charstrings overflowing the operand stack", function () {
    const [overflow, full] = convertCharstrings(
      [],
      [
        [...hsbw, ...repeat([139], 49), /* rlineto */ 5, 14],
        [...hsbw, ...repeat([139], 48), 5, 14],
      ]
    );
    expect(overflow).toEqual([14]);
    expect(full).not.toEqual([14]);
  });

  it("ignores the arguments of the counter control hints", function () {
    const counterControl = [
      ...repeat([139], 22),
      /* 22 12 callothersubr */ 161,
      151,
      12,
      16,
    ];
    const [hinted, plain] = convertCharstrings(
      [],
      [
        [...hsbw, ...repeat(counterControl, 3), 149, 149, /* rlineto */ 5, 14],
        [...hsbw, 149, 149, 5, 14],
      ]
    );
    expect(plain).not.toEqual([14]);
    expect(hinted).toEqual(plain);
  });

  it("ignores what follows the end of a glyph", function () {
    const line = [149, /* hlineto */ 6];
    const [plain, trailing, inSubr, seac] = convertCharstrings(
      [[14, 11]],
      [
        [...hsbw, ...line, 14],
        [...hsbw, ...line, 14, /* callsubr */ 10],
        [...hsbw, ...line, /* 0 callsubr */ 139, 10, 10],
        [...hsbw, ...repeat([139], 5), /* seac */ 12, 6, 10],
      ]
    );
    expect(plain).not.toEqual([14]);
    expect(trailing).toEqual(plain);
    expect(inSubr).toEqual(plain);
    expect(seac).not.toEqual([14]);
  });

  it("rejects a flex or seac with missing operands", function () {
    expect(
      convertCharstrings(
        [],
        [
          [
            ...hsbw,
            ...repeat([139], 16),
            /* 3 0 callothersubr */ 142,
            139,
            12,
          ].concat(16, 14),
          [...hsbw, ...repeat([139], 4), /* seac */ 12, 6],
        ]
      )
    ).toEqual([[14], [14]]);
  });

  it("writes the small integers with one or two bytes", function () {
    const line = [
      32,
      246,
      5, // -107 107 rlineto
      247,
      0,
      250,
      255,
      5, // 108 1131 rlineto
      251,
      0,
      254,
      255,
      5, // -108 -1131 rlineto
    ];
    const [glyph] = convertCharstrings(
      [],
      [[...hsbw, ...line, /* 1132 hlineto */ 255, 0, 0, 4, 108, 6, 14]]
    );
    expect(glyph).toEqual([189, 139, 22, ...line, 28, 4, 108, 6, 14]);
  });

  it("rejects charstrings exceeding the maximum length", function () {
    // Here, hsbw/rlineto emit 3 bytes and hlineto emits 2.
    const [tooLong, longest] = convertCharstrings(
      [],
      [
        [...hsbw, ...repeat([139, 139, /* rlineto */ 5], 21844), 14],
        [...hsbw, ...repeat([139, 139, 5], 21843), 139, /* hlineto */ 6, 14],
      ]
    );
    expect(tooLong).toEqual([14]);
    expect(longest.length).toEqual(65535);
  });

  it("parses a CID-keyed Type 1 font program", function () {
    // 0 500 hsbw endchar
    const notdefCharString = [0x8b, 0xf8, 0x88, 0x0d, 0x0e];
    // 0 250 hsbw endchar
    const cid2CharString = [0x8b, 0xf7, 0x8e, 0x0d, 0x0e];
    const binary = Uint8Array.of(
      // CIDMap: CID 0 has data, CID 1 is empty, CID 2 has data.
      4,
      9,
      9,
      14,
      ...notdefCharString,
      ...cid2CharString
    );
    const stream = createCidKeyedFontStream({ binary });
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const program = parser.extractCidKeyedFontProgram({});

    expect(program.charstrings.map(({ glyphName }) => glyphName)).toEqual([
      ".notdef",
      "cid1",
      "cid2",
    ]);
    expect(program.charstrings[0].width).toEqual(500);
    expect(program.charstrings[1].width).toEqual(500);
    expect(program.charstrings[1].charstring).toEqual(
      program.charstrings[0].charstring
    );
    expect(program.charstrings[2].width).toEqual(250);
  });

  it("parses a hex-encoded CID-keyed Type 1 data section", function () {
    const binary = Uint8Array.of(
      4,
      9,
      9,
      14,
      0x8b,
      0xf8,
      0x88,
      0x0d,
      0x0e,
      0x8b,
      0xf7,
      0x8e,
      0x0d,
      0x0e
    );
    const stream = createCidKeyedFontStream({ binary, dataFormat: "Hex" });
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const program = parser.extractCidKeyedFontProgram({});

    expect(program.charstrings[2].width).toEqual(250);
  });

  it("combines the font matrices of a CID-keyed Type 1 font", function () {
    const parse = header => {
      const binary = Uint8Array.of(2, 7, 0x8b, 0xf8, 0x88, 0x0d, 0x0e);
      const stream = createCidKeyedFontStream({ binary, cidCount: 1, header });
      const props = {};
      new Type1Parser(
        stream,
        false,
        SEAC_ANALYSIS_ENABLED
      ).extractCidKeyedFontProgram(props);
      return props.fontMatrix;
    };
    const small = "/FontMatrix [0.001 0 0 0.001 0 0] def\n",
      identity = "/FontMatrix [1 0 0 1 0 0] def\n",
      fdArray = "/FDArray 1 array\n";
    const expected = [0.001, 0, 0, 0.001, 0, 0];

    expect(parse(small + fdArray + identity)).toEqual(expected);
    expect(parse(identity + fdArray + small)).toEqual(expected);
    expect(parse(small + fdArray)).toEqual(expected);
    // Only the first font dictionary is used.
    expect(parse(fdArray + small + small)).toEqual(expected);
  });

  it("rejects CID-keyed Type 1 fonts with multiple FD indices", function () {
    const binary = Uint8Array.of(
      // CIDMap: CID 0 selects FD index 1, which is unsupported.
      1,
      4,
      0,
      9,
      0x8b,
      0xf8,
      0x88,
      0x0d,
      0x0e
    );
    const stream = createCidKeyedFontStream({
      binary,
      cidCount: 1,
      fdBytes: 1,
    });
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);

    expect(parser.extractCidKeyedFontProgram({})).toBeNull();
  });

  it("uses subrs when parsing a CID-keyed Type 1 font", function () {
    // 0 333 hsbw return -- callable subroutine.
    const subr0 = [0x8b, 0xf7, 0xe1, 0x0d, 0x0b];
    // 0 500 hsbw endchar.
    const cid0 = [0x8b, 0xf8, 0x88, 0x0d, 0x0e];
    // 0 callsubr endchar -- delegates the width to subr 0.
    const cid1 = [0x8b, 0x0a, 0x0e];
    // Layout: CIDMap(3) || SubrMap(2) || subr0 || cid0 || cid1.
    const subrStart = 5;
    const cid0Start = subrStart + subr0.length;
    const cid1Start = cid0Start + cid0.length;
    const binary = Uint8Array.of(
      cid0Start, // CID 0
      cid1Start, // CID 1
      cid1Start + cid1.length, // CIDMap sentinel
      subrStart, // subr 0
      cid0Start, // SubrMap sentinel
      ...subr0,
      ...cid0,
      ...cid1
    );
    const stream = createCidKeyedFontStream({
      binary,
      cidCount: 2,
      subrMapOffset: 3,
      subrCount: 1,
      sdBytes: 1,
    });
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const program = parser.extractCidKeyedFontProgram({});

    expect(program.charstrings[0].width).toEqual(500);
    expect(program.charstrings[1].width).toEqual(333);
  });

  it("decrypts charstrings when lenIV > 0", function () {
    const cid0Plain = [0x8b, 0xf8, 0x88, 0x0d, 0x0e]; // 0 500 hsbw endchar
    const cid0Cipher = encryptCharString(cid0Plain, 4);
    const binary = Uint8Array.of(
      // CIDMap: 2 entries (CIDCount + 1).
      2,
      2 + cid0Cipher.length,
      ...cid0Cipher
    );
    const stream = createCidKeyedFontStream({
      binary,
      cidCount: 1,
      lenIV: 4,
    });
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const program = parser.extractCidKeyedFontProgram({});

    expect(program.charstrings[0].width).toEqual(500);
  });

  it("decodes hex CID-keyed data with whitespace between digits", function () {
    const binary = Uint8Array.of(4, 9, 9, 14, 0x8b, 0xf8, 0x88, 0x0d, 0x0e);
    const hexWithSpaces = binary
      .toHex()
      .match(/.{1,2}/g)
      .join(" ");
    const stream = new StringStream(
      "%!PS-Adobe-3.0 Resource-CIDFont\n" +
        "/CIDMapOffset 0 def\n" +
        "/FDBytes 0 def\n" +
        "/GDBytes 1 def\n" +
        "/CIDCount 1 def\n" +
        "/Private 5 dict dup begin /lenIV -1 def end def\n" +
        `(Hex) ${binary.length} StartData ${hexWithSpaces}`
    );
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const program = parser.extractCidKeyedFontProgram({});

    expect(program.charstrings[0].width).toEqual(500);
  });

  it("rejects truncated CID-keyed binary data", function () {
    // CIDMap declares 3 CIDs (4 entries x 1 byte = 4 bytes) but only 2 bytes
    // of binary follow, so the CIDMap read goes past the end.
    const binary = Uint8Array.of(0, 0);
    const stream = createCidKeyedFontStream({ binary, cidCount: 3 });
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);

    expect(parser.extractCidKeyedFontProgram({})).toBeNull();
  });

  it("rejects malformed StartData token sequences", function () {
    const cases = [
      // Missing the "(Binary)" / "(Hex)" parenthesised tag.
      "Binary 4 StartData \x00\x00\x00\x00",
      // Non-numeric length.
      "(Binary) abc StartData \x00\x00\x00\x00",
      // Unsupported data type.
      "(Ascii) 4 StartData \x00\x00\x00\x00",
      // Zero length.
      "(Binary) 0 StartData",
    ];
    for (const tail of cases) {
      const stream = new StringStream(
        "%!PS-Adobe-3.0 Resource-CIDFont\n" +
          "/CIDMapOffset 0 def /FDBytes 0 def /GDBytes 1 def\n" +
          "/CIDCount 1 def\n" +
          "/Private 5 dict dup begin /lenIV -1 def end def\n" +
          tail
      );
      const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
      expect(parser.extractCidKeyedFontProgram({})).toBeNull();
    }
  });

  it("rejects oversized hex StartData lengths", function () {
    // Declares 1 GiB of hex data; must be rejected before any allocation.
    const stream = new StringStream(
      "%!PS-Adobe-3.0 Resource-CIDFont\n" +
        "/CIDMapOffset 0 def /FDBytes 0 def /GDBytes 1 def\n" +
        "/CIDCount 1 def\n" +
        "/Private 5 dict dup begin /lenIV -1 def end def\n" +
        "(Hex) 1073741824 StartData 00"
    );
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);

    expect(parser.extractCidKeyedFontProgram({})).toBeNull();
  });

  it("parses font header font matrix", function () {
    const stream = new StringStream(
      "/FontMatrix [0.001 0 0 0.001 0 0 ]readonly def\n"
    );
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const props = {};
    parser.extractFontHeader(props);
    expect(props.fontMatrix).toEqual([0.001, 0, 0, 0.001, 0, 0]);
  });

  it("parses font header encoding", function () {
    const stream = new StringStream(
      "/Encoding 256 array\n" +
        "0 1 255 {1 index exch /.notdef put} for\n" +
        "dup 33 /arrowright put\n" +
        "readonly def\n"
    );
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const props = { overridableEncoding: true };
    parser.extractFontHeader(props);
    expect(props.builtInEncoding[33]).toEqual("arrowright");
  });

  it("parses a literal font header encoding", function () {
    const stream = new StringStream("/Encoding [/A /.notdef/B] def\n");
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const props = {};
    parser.extractFontHeader(props);
    expect(props.builtInEncoding).toEqual(["A", ".notdef", "B"]);
  });

  it("parses the radix numbers of a font header encoding", function () {
    const stream = new StringStream(
      "/Encoding 256 array\n" +
        "dup 8#101 /A put\ndup 16#4a /J put\nreadonly def\n"
    );
    const parser = new Type1Parser(stream, false, SEAC_ANALYSIS_ENABLED);
    const props = {};
    parser.extractFontHeader(props);
    expect(Object.entries(props.builtInEncoding)).toEqual([
      ["65", "A"],
      ["74", "J"],
    ]);
  });

  it("ignores an empty font bounding box", function () {
    const parse = bbox => {
      const props = { ascent: 700, descent: -200 };
      new Type1Parser(
        new StringStream(`/FontBBox ${bbox} def\n`),
        false,
        SEAC_ANALYSIS_ENABLED
      ).extractFontHeader(props);
      return [props.ascent, props.descent, !!props.ascentScaled];
    };
    expect(parse("{0 0 0 0}")).toEqual([700, -200, false]);
    expect(parse("{}")).toEqual([700, -200, false]);
    expect(parse("{0 -300 1000 800}")).toEqual([800, -300, true]);
  });

  describe("Type1Font", function () {
    const HEADER = "%!PS-AdobeFont-1.0: Test\ncurrentfile eexec";
    const glyph = [...hsbw, 149, /* hlineto */ 6, 14];

    function encryptProgram(privateData = "") {
      const program = createFontProgramStream([], [glyph, glyph]).getString();
      return encryptCharString(stringToBytes(privateData + program), 4, 55665);
    }

    function createFont(chunks, length1) {
      const data = chunks.map(chunk =>
        typeof chunk === "string" ? chunk : bytesToString(chunk)
      );
      return new Type1Font("Test", new StringStream(data.join("")), {
        length1,
        fontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        bbox: [0, 0, 0, 0],
      });
    }

    function parsePrivateDict(font) {
      const cff = new CFFParser(new Stream(font.data), {}, true).parse();
      return cff.topDict.privateDict;
    }

    it("skips all the whitespace after a header of unknown length", function () {
      for (let length = 2040; length <= 2050; length++) {
        const header = HEADER.replace("\n", "\n".repeat(length)).slice(-length);
        const font = createFont(["%!", header, "\r\n", encryptProgram()], 10);
        expect(font.numGlyphs).withContext(length).toEqual(3);
      }
    });

    it("joins the binary segments of a PFB file", function () {
      const segment = (type, data) => [
        Uint8Array.of(0x80, type, data.length, data.length >> 8, 0, 0),
        data,
      ];
      const program = encryptProgram();
      const font = createFont([
        ...segment(1, HEADER + "\n"),
        ...segment(2, program.subarray(0, 90)),
        ...segment(2, program.subarray(90, 100)),
        ...segment(2, program.subarray(100)),
        ...segment(1, "cleartomark"),
      ]);
      expect(font.charstrings.map(c => c.charstring)).toEqual(
        repeat([[189, 139, 22, 149, 6, 14]], 2)
      );
    });

    it("ignores the invalid entries of the Private dictionary", function () {
      const program = encryptProgram(
        "/StdHW [] def /StdVW [80] def /StemSnapH [x 20] def " +
          "/StemSnapV [80 90] def /BlueFuzz x def "
      );
      const privateDict = parsePrivateDict(
        createFont([HEADER, "\n", program], HEADER.length + 1)
      );
      expect(privateDict.hasName("StdHW")).toBeFalse();
      expect(privateDict.getByName("StdVW")).toEqual(80);
      expect(privateDict.hasName("StemSnapH")).toBeFalse();
      // Delta-encoded.
      expect(privateDict.getByName("StemSnapV")).toEqual([80, 10]);
      expect(privateDict.hasName("BlueFuzz")).toBeFalse();
    });

    it("doesn't write the subroutines, which are inlined", function () {
      const font = createFont(
        [HEADER, "\n", encryptProgram()],
        HEADER.length + 1
      );
      expect(parsePrivateDict(font).subrsIndex).toBeNull();
    });
  });
});
