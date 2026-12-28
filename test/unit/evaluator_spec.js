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
  buildPdfWithFont,
  buildTextPdf,
  CMAP_URL,
  createIdFactory,
  DefaultBinaryDataFactory,
  fetchBuiltInCMapHelper,
  STANDARD_FONT_DATA_URL,
  streamObject,
  XRefMock,
} from "./test_utils.js";
import { Dict, Name, Ref, RefMap } from "../../src/core/primitives.js";
import {
  DrawOPS,
  FormatError,
  OPS,
  RenderingIntentFlag,
} from "../../src/shared/util.js";
import { EvalState, PartialEvaluator } from "../../src/core/evaluator.js";
import {
  GlobalColorSpaceCache,
  GlobalImageCache,
} from "../../src/core/image_utils.js";
import { Stream, StringStream } from "../../src/core/stream.js";
import { CMapFactory } from "../../src/core/cmap.js";
import { getDocument } from "../../src/display/api.js";
import { OperatorList } from "../../src/core/operator_list.js";
import { TextExtraction } from "../../src/core/text_extraction.js";
import { WorkerTask } from "../../src/core/worker.js";

describe("evaluator", function () {
  async function runOperatorListCheck(
    evaluator,
    stream,
    resources = Dict.empty
  ) {
    const operatorList = new OperatorList();
    const task = new WorkerTask("OperatorListCheck");
    await evaluator.getOperatorList({
      stream,
      task,
      resources,
      operatorList,
    });
    return operatorList;
  }

  function makeDict(entries) {
    const dict = new Dict();
    for (const [key, value] of Object.entries(entries)) {
      dict.set(key, value);
    }
    return dict;
  }

  function makeForm(content, entries = {}) {
    const form = new StringStream(content);
    form.dict = makeDict({ Subtype: Name.get("Form"), ...entries });
    return form;
  }

  function createFontEvaluator(params = {}) {
    return new PartialEvaluator({
      xref: new XRefMock(),
      handler: { send() {} },
      pageIndex: 0,
      idFactory: createIdFactory(/* pageIndex = */ 0),
      fontCache: new RefMap(),
      globalColorSpaceCache: new GlobalColorSpaceCache(),
      globalImageCache: new GlobalImageCache(),
      systemFontCache: new Map(),
      ...params,
    });
  }

  // Ignores errors, as the API does by default.
  function runTolerantCheck(content, resources = {}) {
    return runOperatorListCheck(
      partialEvaluator.clone({ ignoreErrors: true }),
      new StringStream(content),
      makeDict(resources)
    );
  }

  let partialEvaluator;

  beforeEach(function () {
    partialEvaluator = new PartialEvaluator({
      xref: new XRefMock(),
      handler: { send() {} },
      pageIndex: 0,
      idFactory: createIdFactory(/* pageIndex = */ 0),
      globalColorSpaceCache: new GlobalColorSpaceCache(),
    });
  });

  afterEach(function () {
    partialEvaluator = null;
  });

  describe("splitCombinedOperations", function () {
    it("should reject unknown operations", async function () {
      const stream = new StringStream("fTT");
      const result = await runOperatorListCheck(partialEvaluator, stream);

      expect(result.fnArray.length).toEqual(1);
      expect(result.fnArray[0]).toEqual(OPS.constructPath);
      expect(result.argsArray[0]).toEqual([OPS.fill, [null], null]);
    });

    it("should handle one operation", async function () {
      const stream = new StringStream("W");
      const result = await runOperatorListCheck(partialEvaluator, stream);

      expect(result.fnArray).toEqual([OPS.clip]);
    });

    it("should handle two glued operations", async function () {
      const imgDict = new Dict();
      imgDict.set("Subtype", Name.get("Image"));
      imgDict.set("Width", 1);
      imgDict.set("Height", 1);

      const imgStream = new Stream([0]);
      imgStream.dict = imgDict;

      const xObject = new Dict();
      xObject.set("Res1", imgStream);

      const resources = new Dict();
      resources.set("XObject", xObject);

      const stream = new StringStream("q/Res1 DoQ");
      const result = await runOperatorListCheck(
        partialEvaluator,
        stream,
        resources
      );
      expect(result.fnArray).toEqual([
        OPS.save,
        OPS.dependency,
        OPS.paintImageXObject,
        OPS.restore,
      ]);
      expect(result.argsArray).toEqual([
        null,
        ["img_p0_1"],
        ["img_p0_1", 1, 1],
        null,
      ]);
    });

    it("should handle three glued operations", async function () {
      const stream = new StringStream("fff");
      const result = await runOperatorListCheck(partialEvaluator, stream);

      expect(result.fnArray).toEqual([
        OPS.constructPath,
        OPS.constructPath,
        OPS.constructPath,
      ]);
      expect(result.argsArray[0][0]).toEqual(OPS.fill);
      expect(result.argsArray[1][0]).toEqual(OPS.fill);
      expect(result.argsArray[2][0]).toEqual(OPS.fill);
    });

    it("should handle three glued operations #2", async function () {
      const stream = new StringStream("B*Bf*");
      const result = await runOperatorListCheck(partialEvaluator, stream);

      expect(result.fnArray).toEqual([
        OPS.constructPath,
        OPS.constructPath,
        OPS.constructPath,
      ]);
      expect(result.argsArray[0][0]).toEqual(OPS.eoFillStroke);
      expect(result.argsArray[1][0]).toEqual(OPS.fillStroke);
      expect(result.argsArray[2][0]).toEqual(OPS.eoFill);
    });

    it("should handle glued operations and operands", async function () {
      const stream = new StringStream("f5 Ts");
      const result = await runOperatorListCheck(partialEvaluator, stream);

      expect(result.fnArray.length).toEqual(2);
      expect(result.fnArray[0]).toEqual(OPS.constructPath);
      expect(result.fnArray[1]).toEqual(OPS.setTextRise);
      expect(result.argsArray.length).toEqual(2);
      expect(result.argsArray[1].length).toEqual(1);
      expect(result.argsArray[1][0]).toEqual(5);
    });

    it("should handle glued operations and literals", async function () {
      const stream = new StringStream("trueifalserinulln");
      const result = await runOperatorListCheck(partialEvaluator, stream);

      expect(result.fnArray.length).toEqual(3);
      expect(result.fnArray[0]).toEqual(OPS.setFlatness);
      expect(result.fnArray[1]).toEqual(OPS.setRenderingIntent);
      expect(result.fnArray[2]).toEqual(OPS.constructPath);
      expect(result.argsArray.length).toEqual(3);
      expect(result.argsArray[0].length).toEqual(1);
      expect(result.argsArray[0][0]).toBeTrue();
      expect(result.argsArray[1].length).toEqual(1);
      expect(result.argsArray[1][0]).toBeFalse();
      expect(result.argsArray[2]).toEqual([OPS.endPath, [null], null]);
    });
  });

  describe("validateNumberOfArgs", function () {
    it("should execute if correct number of arguments", async function () {
      const stream = new StringStream("5 1 d0");
      const result = await runOperatorListCheck(partialEvaluator, stream);
      expect(result.argsArray[0][0]).toEqual(5);
      expect(result.argsArray[0][1]).toEqual(1);
      expect(result.fnArray[0]).toEqual(OPS.setCharWidth);
    });

    it("should execute if too many arguments", async function () {
      const stream = new StringStream("5 1 4 d0");
      const result = await runOperatorListCheck(partialEvaluator, stream);
      expect(result.argsArray[0][0]).toEqual(1);
      expect(result.argsArray[0][1]).toEqual(4);
      expect(result.fnArray[0]).toEqual(OPS.setCharWidth);
    });

    it("should execute if nested commands", async function () {
      const gState = new Dict();
      gState.set("LW", 2);
      gState.set("CA", 0.5);

      const extGState = new Dict();
      extGState.set("GS2", gState);

      const resources = new Dict();
      resources.set("ExtGState", extGState);

      const stream = new StringStream("/F2 /GS2 gs 5.711 Tf");
      const result = await runOperatorListCheck(
        partialEvaluator,
        stream,
        resources
      );
      expect(result.fnArray.length).toEqual(3);
      expect(result.fnArray[0]).toEqual(OPS.setGState);
      expect(result.fnArray[1]).toEqual(OPS.dependency);
      expect(result.fnArray[2]).toEqual(OPS.setFont);
      expect(result.argsArray.length).toEqual(3);
      expect(result.argsArray[0]).toEqual([
        [
          ["LW", 2],
          ["CA", 0.5],
        ],
      ]);
      expect(result.argsArray[1]).toEqual(["g_font_error"]);
      expect(result.argsArray[2]).toEqual(["g_font_error", 5.711]);
    });

    it("should skip if too few arguments", async function () {
      const stream = new StringStream("5 d0");
      const result = await runOperatorListCheck(partialEvaluator, stream);
      expect(result.argsArray).toEqual([]);
      expect(result.fnArray).toEqual([]);
    });

    it(
      "should error if (many) path operators have too few arguments " +
        "(bug 1443140)",
      async function () {
        const NUM_INVALID_OPS = 25;

        // Non-path operators, should be ignored.
        const invalidMoveText = "10 Td\n".repeat(NUM_INVALID_OPS);
        const moveTextStream = new StringStream(invalidMoveText);
        const result = await runOperatorListCheck(
          partialEvaluator,
          moveTextStream
        );
        expect(result.argsArray).toEqual([]);
        expect(result.fnArray).toEqual([]);

        // Path operators, should throw error.
        const invalidLineTo = "20 l\n".repeat(NUM_INVALID_OPS);
        const lineToStream = new StringStream(invalidLineTo);

        await expectAsync(
          runOperatorListCheck(partialEvaluator, lineToStream)
        ).toBeRejectedWithError(
          FormatError,
          "Invalid command l: expected 2 args, but received 1 args."
        );
      }
    );

    it("should error on paintXObject if name is missing", async function () {
      const stream = new StringStream("/ Do");

      await expectAsync(
        runOperatorListCheck(partialEvaluator, stream)
      ).toBeRejectedWithError(FormatError, "XObject should be a stream");
    });

    it("should skip paintXObject if subtype is PS", async function () {
      const xobjStreamDict = new Dict();
      xobjStreamDict.set("Subtype", Name.get("PS"));
      const xobjStream = new Stream([], 0, 0, xobjStreamDict);

      const xobjs = new Dict();
      xobjs.set("Res1", xobjStream);

      const resources = new Dict();
      resources.set("XObject", xobjs);

      const stream = new StringStream("/Res1 Do");
      const result = await runOperatorListCheck(
        partialEvaluator,
        stream,
        resources
      );
      expect(result.argsArray).toEqual([]);
      expect(result.fnArray).toEqual([]);
    });

    it("should skip empty set fill/stroke color operators", async function () {
      const colorOps = [
        "SC",
        "SCN",
        "sc",
        "scn",
        "G",
        "g",
        "RG",
        "rg",
        "K",
        "k",
      ];

      for (const op of colorOps) {
        const stream = new StringStream(`/DeviceRGB CS /DeviceRGB cs ${op}`);
        const result = await runOperatorListCheck(partialEvaluator, stream);
        expect(result.argsArray).toEqual([]);
        expect(result.fnArray).toEqual([]);
      }
    });

    it("should handle invalid dash stuff", async function () {
      const stream = new StringStream("[ none ] 0 d");
      const result = await runOperatorListCheck(partialEvaluator, stream);
      expect(result.argsArray[0][0]).toEqual([]);
      expect(result.argsArray[0][1]).toEqual(0);
      expect(result.fnArray[0]).toEqual(OPS.setDash);
    });
  });

  describe("invalid content", function () {
    const expectOnlyLineWidth = ({ fnArray, argsArray }) => {
      expect(fnArray).toEqual([OPS.setLineWidth]);
      expect(argsArray).toEqual([[7]]);
    };

    it("should only skip a missing or invalid pattern", async function () {
      const patterns = makeDict({
        P1: makeDict({ PatternType: 5 }),
        P2: 5,
      });
      for (const name of ["P1", "P2", "P9"]) {
        for (const [cs, scn] of [
          ["cs", "scn"],
          ["CS", "SCN"],
        ]) {
          const content = `/Pattern ${cs} /${name} ${scn} 7 w`;
          for (const Pattern of [patterns, 5]) {
            const { fnArray, argsArray } = await runTolerantCheck(content, {
              Pattern,
            });
            expect(fnArray.at(-1)).toEqual(OPS.setLineWidth);
            expect(argsArray.at(-1)).toEqual([7]);
          }
        }
      }
    });

    it("should not paint with the previous color after an invalid pattern", async function () {
      const tiling = new StringStream("0 0 5 5 re f");
      tiling.dict = makeDict({ PatternType: 1, BBox: [0, 0, 0, 0] });
      const Pattern = makeDict({
        P1: tiling,
        P2: makeDict({ PatternType: 7 }),
      });
      for (const name of ["P1", "P2", "P3"]) {
        const { fnArray } = await runTolerantCheck(
          `1 0 0 rg 1 0 0 RG /Pattern cs /${name} scn /Pattern CS /${name} SCN`,
          { Pattern }
        );
        expect(fnArray).toEqual([
          OPS.setFillRGBColor,
          OPS.setStrokeRGBColor,
          OPS.setFillTransparent,
          OPS.setStrokeTransparent,
        ]);
      }
    });

    it("should skip setting a color in a pattern color space", async function () {
      expectOnlyLineWidth(
        await runTolerantCheck("/Pattern cs 0.5 sc /Pattern CS 0.5 SC 7 w")
      );
    });

    it("should only skip an inline image mask that can't be decoded", async function () {
      expectOnlyLineWidth(
        await runTolerantCheck(
          "BI /IM true /W 8 /H 8 /F /DCT ID corrupt\nEI 7 w"
        )
      );
    });

    it("should close a form that includes itself", async function () {
      const form = makeForm("/F Do 3 w");
      form.dict.objId = "5R";
      const { fnArray } = await runTolerantCheck("q /F Do Q 7 w", {
        XObject: makeDict({ F: form }),
      });
      expect(fnArray).toEqual([
        OPS.save,
        OPS.paintFormXObjectBegin,
        OPS.paintFormXObjectBegin,
        OPS.paintFormXObjectEnd,
        OPS.setLineWidth,
        OPS.paintFormXObjectEnd,
        OPS.restore,
        OPS.setLineWidth,
      ]);
    });

    it("should draw a form and an image with invalid optional content", async function () {
      const OC = Name.get("Missing");
      const image = new Stream([0]);
      image.dict = makeDict({
        Subtype: Name.get("Image"),
        Width: 1,
        Height: 1,
        OC,
      });
      const { fnArray } = await runTolerantCheck("/F Do /Im Do", {
        XObject: makeDict({ F: makeForm("3 w", { OC }), Im: image }),
      });
      expect(fnArray).toEqual([
        OPS.beginMarkedContentProps,
        OPS.paintFormXObjectBegin,
        OPS.setLineWidth,
        OPS.paintFormXObjectEnd,
        OPS.endMarkedContent,
        OPS.dependency,
        OPS.beginMarkedContentProps,
        OPS.paintImageXObject,
        OPS.endMarkedContent,
      ]);
    });

    it("should ignore a membership dictionary without groups", async function () {
      const group = Ref.get(5, 0);
      const getProps = async OCGs => {
        const { argsArray } = await runTolerantCheck("/OC /M BDC EMC", {
          Properties: makeDict({
            M: makeDict({ Type: Name.get("OCMD"), OCGs }),
          }),
        });
        return argsArray[0][1];
      };
      expect(await getProps([])).toBeNull();
      expect(await getProps([null])).toBeNull();
      expect((await getProps([null, group])).ids).toEqual(["5R"]);
    });

    it("should skip TJ without an array, but accept a string", async function () {
      const { fnArray } = await runTolerantCheck(
        "/GS gs 5 TJ (a) TJ [(a)] TJ 7 w",
        {
          ExtGState: makeDict({ GS: makeDict({}) }),
          Font: 5,
        }
      );
      expect(fnArray).toEqual([OPS.setLineWidth]);

      // Uses the error font.
      const result = await runOperatorListCheck(
        partialEvaluator,
        new StringStream("/F1 12 Tf 5 TJ (a) TJ [(a)] TJ 7 w"),
        makeDict({ Font: 5 })
      );
      expect(result.fnArray).toEqual([
        OPS.dependency,
        OPS.setFont,
        OPS.showText,
        OPS.showText,
        OPS.setLineWidth,
      ]);
    });

    it("should skip operators with a dictionary as argument", async function () {
      expectOnlyLineWidth(
        await runTolerantCheck("[<</a 1>>] ri /F1 <</a 1>> Tf <</a 1>> Tr 7 w")
      );
    });
  });

  describe("thread control", function () {
    it("should abort operator list parsing", async function () {
      const stream = new StringStream("qqQQ");
      const resources = new Dict();
      const result = new OperatorList();
      const task = new WorkerTask("OperatorListAbort");
      task.terminate();

      await expectAsync(
        partialEvaluator.getOperatorList({
          stream,
          task,
          resources,
          operatorList: result,
        })
      ).toBeRejectedWithError(Error, "Worker task was terminated");
      expect(result.fnArray).toEqual([]);
    });

    it("should abort text content parsing", async function () {
      const resources = new Dict();
      const stream = new StringStream("qqQQ");
      const task = new WorkerTask("TextContentAbort");
      task.terminate();

      await expectAsync(
        partialEvaluator.getTextContent({
          stream,
          task,
          resources,
          textExtraction: new TextExtraction(null),
        })
      ).toBeRejectedWithError(Error, "Worker task was terminated");
    });
  });

  describe("text content", function () {
    async function getMarkers(operators) {
      const markers = [];
      const textExtraction = new TextExtraction({
        enqueue({ items }) {
          markers.push(...items.map(({ tag, type }) => tag ?? type));
        },
      });
      await partialEvaluator.getTextContent({
        stream: new StringStream(operators),
        task: new WorkerTask("TextContentCheck"),
        resources: Dict.empty,
        textExtraction,
      });
      textExtraction.send();
      return markers;
    }

    it("should find a form whose first use is outside the page", async function () {
      const loadingTask = getDocument({
        data: buildTextPdf(
          "q 1 0 0 1 -5000 0 cm /Label Do Q /Label Do /Label Do",
          {
            resources: "/XObject << /Label 6 0 R >>",
            objects: [
              streamObject(
                "BT /F1 10 Tf 20 20 Td (Label) Tj ET",
                "/Type /XObject /Subtype /Form /BBox [0 0 200 200] " +
                  "/Resources << /Font << /F1 5 0 R >> >>"
              ),
            ],
          }
        ),
        standardFontDataUrl: STANDARD_FONT_DATA_URL,
      });
      const page = await (await loadingTask.promise).getPage(1);
      const { items } = await page.getTextContent();
      expect(items.map(({ str }) => str).join("")).toEqual("LabelLabel");
      await loadingTask.destroy();
    });

    const end = "endMarkedContent";
    const nestedMarkers = ["Artifact", "Inner", end, end];

    it("should close marked content opened in a text object", async function () {
      const markers = await getMarkers(
        "/Artifact BMC BT /Inner <</MCID 0>> BDC ET " +
          "/Sibling <</MCID 1>> BDC EMC EMC"
      );
      expect(markers).toEqual(["Artifact", "Inner", end, "Sibling", end, end]);
    });

    it("should preserve marked content opened before a text object", async function () {
      const markers = await getMarkers(
        "/Artifact BMC BT ET BT ET /Inner <</MCID 0>> BDC EMC EMC"
      );
      expect(markers).toEqual(nestedMarkers);
    });

    it("should not close marked content on an unmatched endText", async function () {
      const markers = await getMarkers(
        "/Artifact BMC ET /Inner <</MCID 0>> BDC EMC EMC"
      );
      expect(markers).toEqual(nestedMarkers);
    });
  });

  describe("operator list", function () {
    it("should start a curve after closePath at the start of the subpath", async function () {
      for (const start of ["1 2 m 10 0 l 10 10 l h", "1 2 10 10 re"]) {
        const { argsArray } = await runOperatorListCheck(
          partialEvaluator,
          new StringStream(`${start} 5 20 8 8 v f`)
        );
        const [path] = argsArray[0][1];
        expect(Array.from(path.slice(-7))).toEqual([
          DrawOPS.curveTo,
          1,
          2,
          5,
          20,
          8,
          8,
        ]);
      }
    });

    it("should transfer path data and bounds in one buffer per chunk", async function () {
      let chunk, transferCount;
      const operatorList = new OperatorList(RenderingIntentFlag.OPLIST, {
        enqueue(data, size, transfer) {
          transferCount = transfer.length;
          chunk = structuredClone(data, { transfer });
        },
      });
      await partialEvaluator.getOperatorList({
        stream: new StringStream("1 2 m 3 4 l S f 5 6 m 7 8 l 9 10 l f"),
        task: new WorkerTask("OperatorListCheck"),
        resources: Dict.empty,
        operatorList,
      });
      operatorList.flush(/* lastChunk = */ true);

      expect(transferCount).toEqual(1);
      expect(chunk.fnArray).toEqual([
        OPS.constructPath,
        OPS.constructPath,
        OPS.constructPath,
      ]);
      expect(chunk.argsArray).toEqual([
        [
          OPS.stroke,
          [new Float32Array([DrawOPS.moveTo, 1, 2, DrawOPS.lineTo, 3, 4])],
          new Float32Array([1, 2, 3, 4]),
        ],
        [OPS.fill, [null], null],
        [
          OPS.fill,
          [
            new Float32Array([
              DrawOPS.moveTo,
              5,
              6,
              DrawOPS.lineTo,
              7,
              8,
              DrawOPS.lineTo,
              9,
              10,
            ]),
          ],
          new Float32Array([5, 6, 9, 10]),
        ],
      ]);
    });
  });

  describe("fonts", function () {
    it("should use distinct names for concurrently loaded fallback fonts", async function () {
      const evaluator = new PartialEvaluator({
        xref: new XRefMock(),
        idFactory: createIdFactory(/* pageIndex = */ 0),
        fontCache: new RefMap(),
        systemFontCache: new Map(),
      }).clone({ ignoreErrors: true });

      // Missing refs share the fallback dictionary.
      const [font1, font2] = await Promise.all(
        [10, 11].map(num =>
          evaluator.loadFont(null, Ref.get(num, 0), Dict.empty)
        )
      );

      expect(font1.dict).toBe(font2.dict);
      expect(font1.loadedName).not.toEqual(font2.loadedName);
    });

    it("should not use the fallback font of another document", async function () {
      const load = (evaluator, font) =>
        evaluator.loadFont("Missing", font, Dict.empty);
      const createEvaluator = docId => {
        const idFactory = Object.create(createIdFactory(/* pageIndex = */ 0));
        idFactory.getDocId = () => docId;
        return createFontEvaluator({ idFactory }).clone({ ignoreErrors: true });
      };
      await load(createEvaluator("g_d1"), null);

      const evaluator = createEvaluator("g_d2");
      const inlineFont = await load(
        evaluator,
        makeDict({
          Subtype: Name.get("Type1"),
          BaseFont: Name.get("Courier"),
        })
      );
      const fallback = await load(evaluator, null);
      expect(fallback.dict).not.toBe(inlineFont.dict);
    });

    it("should limit the ranges of glyph widths to valid CIDs", function () {
      const properties = {
        composite: true,
        firstChar: 0,
        vertical: true,
        flags: 0,
      };
      createFontEvaluator().extractWidths(
        makeDict({
          W: [-5, 200000, 500],
          W2: [-5, 200000, -900, 250, 880],
        }),
        Dict.empty,
        properties,
        { isCIDFont: true }
      );
      for (const metrics of [properties.widths, properties.vmetrics]) {
        expect(metrics.length).toEqual(0x10000);
        expect(Object.keys(metrics).length).toEqual(0x10000);
      }
    });

    it("should not alias fonts with different default metrics", function () {
      const evaluator = createFontEvaluator();
      const descriptor = makeDict({ Type: Name.get("FontDescriptor") });
      const getHash = metrics =>
        evaluator.preEvaluateFont(
          makeDict({
            Subtype: Name.get("Type0"),
            Encoding: Name.get("Identity-H"),
            DescendantFonts: [
              makeDict({
                Subtype: Name.get("CIDFontType2"),
                FontDescriptor: descriptor,
                ...metrics,
              }),
            ],
          })
        ).hash;
      const hashes = [
        {},
        { DW: 1000 },
        { DW: 500 },
        { DW2: [880, -500] },
        { W2: [1, [-500, 250, 880]] },
        { W: [1, [500]] },
        { W: [1, 500] },
      ].map(getHash);
      expect(new Set(hashes).size).toEqual(hashes.length);
      expect(getHash({ DW: 500 })).toEqual(getHash({ DW: 500 }));
    });

    it("should only skip the invalid values of CID mappings", async function () {
      const evaluator = createFontEvaluator().clone({ ignoreErrors: false });
      const binaryDataFactory = new DefaultBinaryDataFactory({
        cMapUrl: CMAP_URL,
      });
      evaluator._fetchBuiltInCMapBound = name =>
        fetchBuiltInCMapHelper(
          binaryDataFactory,
          /* cMapPacked = */ true,
          name
        );

      const toUnicode = await evaluator.readToUnicode(
        new StringStream("begincidchar <01> 65 <02> 1114112 <03> -1 endcidchar")
      );
      expect(toUnicode.get(1)).toEqual("A");
      expect(toUnicode.has(2)).toBeFalse();
      expect(toUnicode.has(3)).toBeFalse();

      const cMap = await CMapFactory.create({
        encoding: new StringStream("begincidrange <0000> <FFFF> 1 endcidrange"),
      });
      const map = await evaluator.buildToUnicode({
        composite: true,
        cMap,
        cidSystemInfo: { registry: "Adobe", ordering: "Japan1" },
      });
      expect(map.get(33)).toEqual("A");
      expect(map.has(0xffff)).toBeFalse();
    });

    it("should show text despite invalid font entries", async function () {
      const cidFont = (encoding, cidSystemInfo) =>
        buildPdfWithFont("BT /F1 10 Tf 20 20 Td <00410042> Tj ET", [
          `<< /Type /Font /Subtype /Type0 /BaseFont /Test /Encoding ${encoding} ` +
            "/DescendantFonts [6 0 R] >>",
          "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Test " +
            `${cidSystemInfo} /FontDescriptor << /Type /FontDescriptor ` +
            "/FontName /Test /Flags 4 >> >>",
        ]);
      const simpleFont = fontEntries =>
        buildTextPdf("BT /F1 10 Tf 20 20 Td (AB) Tj ET", { fontEntries });

      for (const data of [
        cidFont("/Identity-H", "/CIDSystemInfo << /Registry (Adobe) >>"),
        cidFont("/Identity-H", "/CIDSystemInfo << /Ordering (Identity) >>"),
        cidFont("/UniJIS-UTF16-H", ""),
        simpleFont("/ToUnicode /Identity"),
        simpleFont("/Encoding << /Differences [65 /A true /B] >>"),
        simpleFont("/Encoding << /Differences 5 >>"),
      ]) {
        const loadingTask = getDocument({
          data,
          cMapUrl: CMAP_URL,
          standardFontDataUrl: STANDARD_FONT_DATA_URL,
        });
        const page = await (await loadingTask.promise).getPage(1);
        const { items } = await page.getTextContent();
        expect(items.map(({ str }) => str).join("")).toEqual("AB");
        await loadingTask.destroy();
      }
    });

    it("should draw Type3 glyphs with an empty path or a transparent color", async function () {
      const fontDict = makeDict({
        Subtype: Name.get("Type3"),
        FontBBox: [0, 0, 0, 0],
        FontMatrix: [0.1, 0, 0, 0.1, 0, 0],
        CharProcs: makeDict({
          a: new StringStream("10 0 d0 f 0 0 5 5 re f"),
          b: new StringStream(
            "10 0 0 0 10 10 d1 /P1 scn /P1 SCN 0 0 10 10 re f"
          ),
        }),
        Encoding: makeDict({
          Differences: [97, Name.get("a"), Name.get("b")],
        }),
        FirstChar: 97,
        LastChar: 98,
        Widths: [10, 10],
      });
      const { font } = await createFontEvaluator().loadFont(
        null,
        fontDict,
        Dict.empty,
        new WorkerTask("Type3Glyphs")
      );
      const getOps = name => font.charProcOperatorList.get(name).fnArray;
      expect(getOps("a")).toEqual([
        OPS.setCharWidth,
        OPS.setGState,
        OPS.constructPath,
        OPS.constructPath,
      ]);
      expect(getOps("b")).toEqual([
        OPS.setCharWidthAndBounds,
        OPS.constructPath,
      ]);
    });

    it("should make Type3 text depend on the images of its glyphs", async function () {
      const image = new Stream(new Uint8Array(400));
      image.dict = makeDict({
        Subtype: Name.get("Image"),
        Width: 20,
        Height: 20,
        ColorSpace: Name.get("DeviceGray"),
        BitsPerComponent: 8,
      });
      const fontDict = makeDict({
        Type: Name.get("Font"),
        Subtype: Name.get("Type3"),
        FontBBox: [0, 0, 1000, 1000],
        FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        CharProcs: makeDict({
          a: new StringStream(
            "1000 0 0 0 1000 1000 d1 1000 0 0 1000 0 0 cm /Im0 Do"
          ),
        }),
        Encoding: makeDict({ Differences: [97, Name.get("a")] }),
        FirstChar: 97,
        LastChar: 97,
        Widths: [1000],
        Resources: makeDict({ XObject: makeDict({ Im0: image }) }),
      });
      const fontRef = Ref.get(10, 0);
      const resources = makeDict({ Font: makeDict({ F1: fontRef }) });

      const evaluator = new PartialEvaluator({
        xref: new XRefMock([{ ref: fontRef, data: fontDict }]),
        handler: { send() {} },
        pageIndex: 0,
        idFactory: createIdFactory(/* pageIndex = */ 0),
        fontCache: new RefMap(),
        globalColorSpaceCache: new GlobalColorSpaceCache(),
        globalImageCache: new GlobalImageCache(),
        systemFontCache: new Map(),
      });
      const chunks = [];
      const operatorList = new OperatorList(0, {
        enqueue(chunk) {
          chunks.push(structuredClone(chunk));
        },
      });
      operatorList.enableBBoxes([0, 0, 100, 100]);
      await evaluator.getOperatorList({
        stream: new StringStream("BT /F1 10 Tf 20 30 Td (a) Tj ET"),
        task: new WorkerTask("Type3Dependencies"),
        resources,
        operatorList,
      });
      operatorList.flush(/* lastChunk = */ true);

      const { fnArray, argsArray, bboxes } = chunks[0];
      // The image is loaded by an operation before the text.
      const imageDependency = fnArray.findIndex(
        (fn, i) =>
          fn === OPS.dependency && argsArray[i].some(id => id.includes("img"))
      );
      const showText = fnArray.indexOf(OPS.showText);
      expect(imageDependency).toBeGreaterThan(-1);
      expect(imageDependency).toBeLessThan(showText);
      const getBBox = i => Array.from(bboxes.slice(4 * i, 4 * i + 4));
      expect(getBBox(showText)[0]).toBeLessThanOrEqual(getBBox(showText)[2]);
      expect(getBBox(imageDependency)).toEqual(getBBox(showText));
    });
  });

  describe("graphics-state operators", function () {
    it("should ignore a restore without a save", async function () {
      const stream = new StringStream("Q q Q Q");
      const result = await runOperatorListCheck(partialEvaluator, stream);
      expect(result.fnArray).toEqual([OPS.save, OPS.restore]);
    });

    it("should not chain the states of nested saves", function () {
      const state = new EvalState();
      state.textRenderingMode = 2;
      const clone = state.clone().clone();
      expect(Object.getPrototypeOf(clone)).toBe(EvalState.prototype);
      expect(clone.textRenderingMode).toEqual(2);
      expect(clone.pathBuffer).toBe(state.pathBuffer);
    });

    async function getGState(gState, resources) {
      const { fnArray, argsArray } = await runTolerantCheck("/GS gs", {
        ExtGState: makeDict({ GS: makeDict(gState) }),
        ...resources,
      });
      const i = fnArray.indexOf(OPS.setGState);
      return { fnArray, states: argsArray[i]?.[0] };
    }

    it("should ignore invalid values in the graphics state", async function () {
      const dict = makeDict({});
      const { states } = await getGState({
        LC: dict,
        LJ: dict,
        ML: dict,
        FL: dict,
        CA: dict,
        ca: dict,
        RI: dict,
        D: [3, 0],
        LW: 7,
      });
      expect(states).toEqual([["LW", 7]]);

      const { states: dashStates } = await getGState({ D: [[3, null], 1] });
      expect(dashStates).toEqual([["D", [[3], 1]]]);
    });

    it("should clamp and round the values of transfer functions", async function () {
      const getMap = async max => {
        const { states } = await getGState({
          TR: makeDict({
            FunctionType: 2,
            Domain: [0, 1],
            C0: [0],
            C1: [max],
            N: 1,
          }),
        });
        return Array.from(states[0][1][0]);
      };
      expect(await getMap(1)).toEqual(Array.from({ length: 256 }, (_, i) => i));
      const map = await getMap(1.2);
      expect(map[100]).toEqual(120);
      expect(map[255]).toEqual(255);
      expect((await getMap(-1))[255]).toEqual(0);
    });

    it("should handle a soft mask without a group or a subtype", async function () {
      const { fnArray, states } = await getGState({
        LW: 3,
        SMask: makeDict({
          G: makeForm("0 0 5 5 re f", { BBox: [0, 0, 5, 5] }),
        }),
      });
      expect(fnArray).toEqual([
        OPS.beginGroup,
        OPS.paintFormXObjectBegin,
        OPS.constructPath,
        OPS.paintFormXObjectEnd,
        OPS.endGroup,
        OPS.setGState,
      ]);
      expect(states).toEqual([
        ["LW", 3],
        ["SMask", true],
      ]);
    });

    it("should only ignore the soft mask when its content is missing", async function () {
      for (const smask of [{}, { G: makeDict({}) }]) {
        const { fnArray, states } = await getGState({
          LW: 3,
          SMask: makeDict({ S: Name.get("Luminosity"), ...smask }),
        });
        expect(fnArray).toEqual([OPS.setGState]);
        expect(states).toEqual([["LW", 3]]);
      }
    });

    it("should close opened saves", async function () {
      const stream = new StringStream("qq");
      const result = await runOperatorListCheck(partialEvaluator, stream);

      expect(result.fnArray).toEqual([
        OPS.save,
        OPS.save,
        OPS.restore,
        OPS.restore,
      ]);
    });

    it("should convert negative line width to absolute value in the graphic state", async function () {
      const gState = new Dict();
      gState.set("LW", -5);
      const extGState = new Dict();
      extGState.set("GSneg", gState);

      const resources = new Dict();
      resources.set("ExtGState", extGState);

      const stream = new StringStream("/GSneg gs");
      const result = await runOperatorListCheck(
        partialEvaluator,
        stream,
        resources
      );

      expect(result.fnArray).toEqual([OPS.setGState]);

      const stateEntries = result.argsArray[0][0];
      const lwEntry = stateEntries.find(([key]) => key === "LW");
      expect(lwEntry).toBeDefined();
      expect(lwEntry[1]).toEqual(5);
    });
  });
});
