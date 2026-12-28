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

// Modified in aukpdf.js, a fork of PDF.js: see README.md.

import {
  AnnotationEditorUIManager,
  CommandManager,
  KeyboardManager,
} from "../../src/display/editor/tools.js";
import { FeatureTest, isNodeJS } from "../../src/shared/util.js";
import {
  InkDrawOutline,
  InkDrawOutliner,
} from "../../src/display/editor/drawers/inkdraw.js";
import { AnnotationEditor } from "../../src/display/editor/editor.js";
import { FreeDrawOutliner } from "../../src/display/editor/drawers/freedraw.js";
import { FreeTextEditor } from "../../src/display/editor/freetext.js";
import { HighlightEditor } from "../../src/display/editor/highlight.js";
import { HighlightOutline } from "../../src/display/editor/drawers/highlight.js";
import { InkEditor } from "../../src/display/editor/ink.js";
import { InputSmoother } from "../../src/display/editor/drawers/input_smoother.js";
import { SignatureEditor } from "../../src/display/editor/signature.js";
import { SignatureExtractor } from "../../src/display/editor/drawers/signaturedraw.js";

describe("editor", function () {
  const rotations = [0, 90, 180, 270];

  function createParent(pageIndex, rotation, pageWidth, pageHeight) {
    return {
      pageIndex,
      pageDimensions: [pageWidth, pageHeight],
      viewport: {
        rotation,
        rawDims: { pageWidth, pageHeight, pageX: 0, pageY: 0 },
      },
      detach() {},
    };
  }

  function createEditor(Editor) {
    const uiManager = {
      viewParameters: { rotation: 0, realScale: 1 },
      removeShouldRescale() {},
      _eventBus: { dispatch() {} },
    };
    const editor = new Editor({
      parent: createParent(0, 0, 600, 800),
      uiManager,
      x: 0,
      y: 0,
    });
    editor.div = {
      style: { width: "20%", height: "20%" },
      setAttribute() {},
      remove() {},
    };
    return { editor, viewParameters: uiManager.viewParameters };
  }

  function expectCoordinates(actual, expected, precision = 3, context = "") {
    expect(actual.length).withContext(context).toEqual(expected.length);
    for (const [index, value] of expected.entries()) {
      expect(actual[index])
        .withContext(`${context} [${index}]`)
        .toBeCloseTo(value, precision);
    }
  }

  it("must take the direction of a detached FreeText from its text", async function () {
    if (isNodeJS) {
      pending("window is not supported in Node.js.");
    }
    for (const [value, direction, expected] of [
      ["1. Hello!", "rtl", undefined],
      ["1. \u05e9\u05dc\u05d5\u05dd!", "ltr", true],
    ]) {
      const { editor } = createEditor(InkEditor);
      const editorFreeText = await FreeTextEditor.deserialize(
        {
          value,
          color: [0, 0, 0],
          fontSize: 10,
          rect: [10, 10, 50, 30],
          rotation: 0,
          annotationElementId: "1R",
        },
        editor.parent,
        Object.assign(editor._uiManager, {
          direction,
          getId: () => "id",
        })
      );
      editorFreeText.editorDiv = { innerText: value };
      expect(editorFreeText.serialize(true).isRTL)
        .withContext(value)
        .toEqual(expected);
    }
  });

  it("must restore detached drawing paths after moving to a rotated page and zooming", function () {
    for (const Editor of [InkEditor, SignatureEditor]) {
      for (const rotation of rotations) {
        for (const scale of [0.25, 0.5, 2]) {
          const context = `${Editor.name}, rotation ${rotation}, zoom ${scale}`;
          const { editor, viewParameters } = createEditor(Editor);
          editor._drawOutlines = InkDrawOutline.deserialize(0, 0, 600, 800, 3, {
            // At 0.25x, padding extends past the left page edge.
            paths: { points: [new Float32Array([8, 400, 128, 560])] },
            rotation: 0,
            thickness: 2,
          });
          [editor.x, editor.y, editor.width, editor.height] =
            editor._drawOutlines.box;
          const getPoints = () => editor.serializeDraw(true).points[0];
          const original = { state: editor.dragState, points: getPoints() };
          editor.setParent(null);

          editor._setParentAndPosition(null, {
            ...original.state,
            x: 0.5,
            y: 0.5,
            pageIndex: 1,
            pageDimensions: [800, 600],
            pageRotation: rotation,
          });
          const moved = { state: editor.dragState, points: getPoints() };
          const [x1, y1, x2, y2] = moved.points;
          expectCoordinates(
            [Math.abs(x2 - x1), Math.abs(y2 - y1)],
            rotation % 180 === 0 ? [120, 160] : [160, 120],
            3,
            `${context}, moved size`
          );

          for (const [zoom, { state, points }, name] of [
            [scale, original, "undo"],
            [1 / scale, moved, "redo"],
          ]) {
            viewParameters.realScale = zoom;
            editor._setParentAndPosition(null, state);
            expectCoordinates(getPoints(), points, 3, `${context}, ${name}`);
          }
        }
      }
    }
  });

  it("must preserve editor dimensions across page sizes and detached undo/redo", function () {
    class TestEditor extends AnnotationEditor {}
    const { editor } = createEditor(TestEditor);
    editor.x = editor.y = 0.5;
    editor.width = editor.height = 0.2;
    const original = { state: editor.dragState, ...editor.serialize() };

    editor.setParent(createParent(1, 90, 800, 600));
    const moved = { state: editor.dragState, ...editor.serialize() };
    const [left, bottom, right, top] = moved.rect;
    expectCoordinates([right - left, top - bottom], [160, 120], 6);

    for (const { state, rect, rotation } of [original, moved]) {
      editor._setParentAndPosition(null, state);
      const actual = editor.serialize();
      expect(actual.rotation).toEqual(rotation);
      expectCoordinates(actual.rect, rect, 6);
    }
  });

  describe("Command Manager", function () {
    it("should check undo/redo", function () {
      const manager = new CommandManager(4);
      let x = 0;
      const makeDoUndo = n => ({ cmd: () => (x += n), undo: () => (x -= n) });

      manager.add({ ...makeDoUndo(1), mustExec: true });
      expect(x).toEqual(1);

      manager.add({ ...makeDoUndo(2), mustExec: true });
      expect(x).toEqual(3);

      manager.add({ ...makeDoUndo(3), mustExec: true });
      expect(x).toEqual(6);

      manager.undo();
      expect(x).toEqual(3);

      manager.undo();
      expect(x).toEqual(1);

      manager.undo();
      expect(x).toEqual(0);

      manager.undo();
      expect(x).toEqual(0);

      manager.redo();
      expect(x).toEqual(1);

      manager.redo();
      expect(x).toEqual(3);

      manager.redo();
      expect(x).toEqual(6);

      manager.redo();
      expect(x).toEqual(6);

      manager.undo();
      expect(x).toEqual(3);

      manager.redo();
      expect(x).toEqual(6);
    });

    it("should still work after an error", function () {
      const manager = new CommandManager();
      let x = 0;
      const makeDoUndo = n => ({ cmd: () => (x += n), undo: () => (x -= n) });
      manager.add({ ...makeDoUndo(1), mustExec: true });
      manager.add({
        cmd() {},
        undo() {
          throw new Error("undo");
        },
        mustExec: false,
      });
      expect(() => manager.undo()).toThrowError("undo");

      manager.add({ ...makeDoUndo(2), mustExec: true });
      expect(x).toEqual(3);
      manager.undo();
      expect(x).toEqual(1);
      manager.undo();
      expect(x).toEqual(0);
    });
  });

  describe("Image Manager", function () {
    it("should count all the editors waiting for the same image", async function () {
      if (isNodeJS) {
        pending("createImageBitmap is not supported in Node.js.");
      }
      const { imageManager } = Object.create(
        AnnotationEditorUIManager.prototype
      );
      const canvas = new OffscreenCanvas(2, 2);
      canvas.getContext("2d").fillRect(0, 0, 2, 2);
      const blob = await canvas.convertToBlob();
      const file = new File([blob], "a.png", { type: blob.type });

      for (const load of [
        () => imageManager.getFromFile(file),
        () => imageManager.getFromBlob("blob", Promise.resolve(blob)),
      ]) {
        const [{ id }] = await Promise.all([load(), load()]);
        for (let i = 0; i < 2; i++) {
          imageManager.deleteId(id);
          imageManager.deleteId(id);
          const [first, second] = await Promise.all([
            imageManager.getFromId(id),
            imageManager.getFromId(id),
          ]);
          expect(second).toBe(first);
          imageManager.deleteId(id);
          expect(second.bitmap.width).toEqual(2);
          await imageManager.getFromId(id);
        }
      }
    });

    it("should return nothing when an image can't be loaded", async function () {
      if (isNodeJS) {
        pending("createImageBitmap is not supported in Node.js.");
      }
      const { imageManager } = Object.create(
        AnnotationEditorUIManager.prototype
      );
      const file = new File(["abc"], "a.png", { type: "image/png" });
      const load = () => imageManager.getFromFile(file);
      expect(await Promise.all([load(), load()])).toEqual([null, null]);
      expect(await load()).toBeNull();
    });
  });

  it("should hit the limit of the manager", function () {
    const manager = new CommandManager(3);
    let x = 0;
    const makeDoUndo = n => ({ cmd: () => (x += n), undo: () => (x -= n) });

    manager.add({ ...makeDoUndo(1), mustExec: true }); // 1
    manager.add({ ...makeDoUndo(2), mustExec: true }); // 3
    manager.add({ ...makeDoUndo(3), mustExec: true }); // 6
    manager.add({ ...makeDoUndo(4), mustExec: true }); // 10
    expect(x).toEqual(10);

    manager.undo();
    manager.undo();
    expect(x).toEqual(3);

    manager.undo();
    expect(x).toEqual(1);

    manager.undo();
    expect(x).toEqual(1);

    manager.redo();
    manager.redo();
    expect(x).toEqual(6);
    manager.add({ ...makeDoUndo(5), mustExec: true });
    expect(x).toEqual(11);
  });

  it("should check signature compression/decompression", async () => {
    let gen = n => new Float32Array(crypto.getRandomValues(new Uint16Array(n)));
    let outlines = [102, 28, 254, 4536, 10, 14532, 512].map(gen);
    const signature = {
      outlines,
      areContours: false,
      thickness: 1,
      width: 123,
      height: 456,
    };
    let compressed = await SignatureExtractor.compressSignature(signature);
    let decompressed = await SignatureExtractor.decompressSignature(compressed);
    expect(decompressed).toEqual(signature);

    signature.thickness = 2;
    compressed = await SignatureExtractor.compressSignature(signature);
    decompressed = await SignatureExtractor.decompressSignature(compressed);
    expect(decompressed).toEqual(signature);

    signature.areContours = true;
    compressed = await SignatureExtractor.compressSignature(signature);
    decompressed = await SignatureExtractor.decompressSignature(compressed);
    expect(decompressed).toEqual(signature);

    signature.thickness = 0;
    signature.color = "#001ac8";
    compressed = await SignatureExtractor.compressSignature(signature);
    decompressed = await SignatureExtractor.decompressSignature(compressed);
    expect(decompressed).toEqual(signature);

    // Numbers are small enough to be compressed with Uint8Array.
    gen = n =>
      new Float32Array(
        crypto.getRandomValues(new Uint8Array(n)).map(x => x / 10)
      );
    outlines = [100, 200, 300, 10, 80].map(gen);
    signature.outlines = outlines;
    compressed = await SignatureExtractor.compressSignature(signature);
    decompressed = await SignatureExtractor.decompressSignature(compressed);
    expect(decompressed).toEqual(signature);

    // Numbers are large enough to be compressed with Uint16Array.
    gen = n =>
      new Float32Array(
        crypto.getRandomValues(new Uint16Array(n)).map(x => x / 10)
      );
    outlines = [100, 200, 300, 10, 80].map(gen);
    signature.outlines = outlines;
    compressed = await SignatureExtractor.compressSignature(signature);
    decompressed = await SignatureExtractor.decompressSignature(compressed);
    expect(decompressed).toEqual(signature);
  });

  describe("Signature Extractor", function () {
    function draw(width, height, callback, paper = "white") {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = paper;
      ctx.fillRect(0, 0, width, height);
      callback(ctx);
      return canvas.transferToImageBitmap();
    }

    function extract(bitmap) {
      return SignatureExtractor.process(bitmap, 600, 800, 0, 0);
    }

    function drawInk(ink, paper) {
      return draw(
        120,
        80,
        ctx => {
          ctx.fillStyle = ink;
          ctx.fillRect(20, 30, 80, 12);
        },
        paper
      );
    }

    it("must draw a line up to its last point", function () {
      const getPath = points =>
        SignatureExtractor.processDrawnLines({
          lines: {
            curves: [{ points }],
            thickness: 1,
            width: 300,
            height: 300,
          },
          pageWidth: 300,
          pageHeight: 300,
          rotation: 0,
          innerMargin: 0,
          mustSmooth: false,
          areContours: false,
        }).outline.toSVGPath();

      expect(getPath([30, 30])).toEqual("M1000 1000Z");
      expect(getPath([30, 30, 150, 60])).toEqual("M1000 1000L5000 2000");
      expect(getPath([30, 30, 150, 60, 210, 90])).toMatch(/ 7000 3000$/);
    });

    it("must find a red ink without the canvas filters", function () {
      if (isNodeJS) {
        pending("OffscreenCanvas is not supported in Node.js.");
      }
      const descriptor = Object.getOwnPropertyDescriptor(
        OffscreenCanvasRenderingContext2D.prototype,
        "filter"
      );
      Object.defineProperty(
        OffscreenCanvasRenderingContext2D.prototype,
        "filter",
        { configurable: true, get: () => "none", set() {} }
      );
      try {
        const data = extract(drawInk("#ff0000", "white"));
        expect(data.newCurves.length).toEqual(1);
        expect(data.color).toEqual("#ff0000");
      } finally {
        Object.defineProperty(
          OffscreenCanvasRenderingContext2D.prototype,
          "filter",
          descriptor
        );
      }
    });

    it("must keep a black ink black on a warm photo", function () {
      if (isNodeJS) {
        pending("OffscreenCanvas is not supported in Node.js.");
      }
      const paper = "rgb(255 220 180)";
      expect(extract(drawInk("rgb(75 55 38)", paper)).color).toBeUndefined();
      expect(extract(drawInk("rgb(30 40 110)", paper)).color).toEqual(
        "#1e286e"
      );
    });
  });

  describe("Keyboard Manager", function () {
    function makeEvent(props) {
      return {
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        preventDefault() {},
        stopPropagation() {},
        ...props,
      };
    }

    function withPlatform(isMac, callback) {
      const descriptor = Object.getOwnPropertyDescriptor(
        FeatureTest,
        "platform"
      );
      Object.defineProperty(FeatureTest, "platform", {
        value: { isMac },
        configurable: true,
      });
      try {
        callback();
      } finally {
        Object.defineProperty(FeatureTest, "platform", descriptor);
      }
    }

    it("should match a shortcut by event.key", function () {
      let called = 0;
      const manager = new KeyboardManager([[["ctrl+a"], () => called++]]);

      manager.exec(null, makeEvent({ key: "a", code: "KeyA", ctrlKey: true }));
      expect(called).toEqual(1);
    });

    it("should not fire when the modifiers don't match", function () {
      let called = 0;
      const manager = new KeyboardManager([[["ctrl+a"], () => called++]]);

      manager.exec(null, makeEvent({ key: "a", code: "KeyA", metaKey: true }));
      expect(called).toEqual(0);
    });

    it("should fall back to event.code on a non-Latin layout", function () {
      let called = 0;
      const manager = new KeyboardManager([[["ctrl+a"], () => called++]]);

      manager.exec(null, makeEvent({ key: "ф", code: "KeyA", ctrlKey: true }));
      expect(called).toEqual(1);
    });

    it("should not remap a Latin letter via event.code", function () {
      let called = 0;
      const manager = new KeyboardManager([[["ctrl+q"], () => called++]]);

      manager.exec(null, makeEvent({ key: "a", code: "KeyQ", ctrlKey: true }));
      expect(called).toEqual(0);

      manager.exec(null, makeEvent({ key: "q", code: "KeyA", ctrlKey: true }));
      expect(called).toEqual(1);
    });

    it("should match an uppercase event.key (e.g. shift on mac)", function () {
      let called = 0;
      const manager = new KeyboardManager([
        [["ctrl+shift+z", "ctrl+shift+Z"], () => called++],
      ]);

      manager.exec(
        null,
        makeEvent({ key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true })
      );
      expect(called).toEqual(1);
    });

    it("should use the mac+ shortcut on macOS", function () {
      withPlatform(true, () => {
        let called = 0;
        const manager = new KeyboardManager([
          [["ctrl+a", "mac+meta+a"], () => called++],
        ]);

        manager.exec(
          null,
          makeEvent({ key: "a", code: "KeyA", metaKey: true })
        );
        expect(called).toEqual(1);

        manager.exec(
          null,
          makeEvent({ key: "a", code: "KeyA", ctrlKey: true })
        );
        expect(called).toEqual(1);
      });
    });

    it("should use the bare shortcut on non-macOS", function () {
      withPlatform(false, () => {
        let called = 0;
        const manager = new KeyboardManager([
          [["ctrl+a", "mac+meta+a"], () => called++],
        ]);

        manager.exec(
          null,
          makeEvent({ key: "a", code: "KeyA", ctrlKey: true })
        );
        expect(called).toEqual(1);

        manager.exec(
          null,
          makeEvent({ key: "a", code: "KeyA", metaKey: true })
        );
        expect(called).toEqual(1);
      });
    });
  });

  describe("Input Smoother", function () {
    function smooth(samples) {
      const smoother = new InputSmoother(...samples[0]);
      const points = [];
      for (let i = 1; i < samples.length; i++) {
        points.push(...smoother.add(...samples[i]));
      }
      points.push(...smoother.end());
      return points;
    }

    it("must keep a line drawn at a constant speed", function () {
      const samples = [];
      for (let t = 0; t <= 100; t += 4) {
        samples.push([t, 2 * t + 1, 1000 + t]);
      }
      const points = smooth(samples);
      // One point every 4ms: no upsampling.
      expect(points.length).toEqual(2 * (samples.length - 1));
      for (let i = 0; i < points.length; i += 2) {
        expect(points[i]).toBeCloseTo(4 * (i / 2 + 1), 10);
        expect(points[i + 1]).toBeCloseTo(2 * points[i] + 1, 10);
      }
    });

    it("must remove the jitter of a quantized input", function () {
      // Quantize the x-coordinate of a slow line to whole pixels.
      const samples = [];
      for (let t = 0; t <= 200; t++) {
        samples.push([Math.round(t / 20), t / 2, t]);
      }
      const points = smooth(samples);
      let maxError = 0;
      // Exclude the narrower windows near the endpoints.
      for (let i = 40; i < points.length - 40; i += 2) {
        maxError = Math.max(maxError, Math.abs(points[i] - points[i + 1] / 10));
      }
      expect(maxError).toBeLessThan(0.05);
    });

    it("must end at the last sample", function () {
      const smoother = new InputSmoother(0, 0, 0);
      // The latest sample is still pending.
      expect(smoother.add(10, 0, 8)).toEqual([]);
      expect(smoother.pendingPoints.slice(-2)).toEqual([10, 0]);

      smoother.add(10, 10, 16);
      expect(smoother.pendingPoints.slice(-2)).toEqual([10, 10]);
      expect(smoother.end().slice(-2)).toEqual([10, 10]);
    });

    it("must upsample sparse samples", function () {
      const smoother = new InputSmoother(0, 0, 0);
      const points = [...smoother.add(90, 0, 50), ...smoother.end()];
      // 50ms at 180Hz.
      expect(points.length).toEqual(2 * 9);
      for (let i = 0; i < points.length; i += 2) {
        expect(points[i]).toBeCloseTo((90 * (i / 2 + 1)) / 9, 10);
      }
    });

    it("must keep the samples having the same timestamp", function () {
      const points = smooth([
        [0, 0, 0],
        [10, 0, 0],
        [10, 10, 0],
      ]);
      expect(points.slice(-2)).toEqual([10, 10]);
    });

    it("must preserve averaging across a turn after a long stroke", function () {
      // Vary the turn's timing relative to buffer compaction.
      for (let end = 1000; end < 1040; end += 4) {
        const smoother = new InputSmoother(0, 0, 0);
        for (let t = 4; t <= end; t += 4) {
          smoother.add(0, 0, t);
        }
        smoother.add(20, 0, end + 4);
        smoother.add(20, 20, end + 8);
        smoother.add(40, 20, end + 12);
        expect(smoother.add(40, 40, end + 16)).toEqual([16, 8.5]);
        expect(smoother.pendingPoints).toEqual([25, 15, 35, 25, 40, 40]);
        expect(smoother.end()).toEqual([25, 15, 35, 25, 40, 40]);
      }
    });
  });

  describe("Free Draw Outliner", function () {
    it("must detect a sharp turn when the angle wraps", function () {
      const countCurves = slope => {
        const outliner = new FreeDrawOutliner(
          100,
          500,
          [0, 0, 1000, 1000],
          1,
          5,
          true
        );
        for (let i = 1; i <= 5; i++) {
          outliner.add(100 + 40 * i, 500);
        }
        for (let i = 1; i <= 5; i++) {
          outliner.add(300 - 40 * i, 500 + slope * i);
        }
        return outliner.toSVGPath().split("C").length - 1;
      };
      expect(countCurves(2)).toEqual(countCurves(-2));
    });
  });

  describe("Highlight Outline", function () {
    const getSubpathsCount = d => d.split("M").length - 1;

    // The bounding box of the lines, in the coordinates of the boxes.
    function getLinesBox(outline) {
      const [x, , width, height] = outline.box;
      const points = outline.serialize([x, 0, x + width, height], 0).flat();
      const xs = points.filter((_, i) => i % 2 === 0);
      const ys = points.filter((_, i) => i % 2 === 1);
      return {
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
      };
    }

    it("must not have holes in the lines when the highlight has none", function () {
      const horizontal = [
        { x: 0.1, y: 0.1, width: 0.2, height: 0.02 },
        { x: 0.3008, y: 0.1, width: 0.2, height: 0.02 },
      ];
      const vertical = horizontal.map(({ x, y, width, height }) => ({
        x: y,
        y: x,
        width: height,
        height: width,
      }));
      for (const [boxes, rotation] of [
        [horizontal, 0],
        [vertical, 90],
        [horizontal, 180],
        [vertical, 270],
      ]) {
        for (const style of ["highlight", "underline", "strikeout"]) {
          const outline = HighlightOutline.build(boxes, true, style, rotation);
          expect(getSubpathsCount(outline.toSVGPath()))
            .withContext(`${style}, ${rotation}`)
            .toEqual(1);
        }
        const { width, height } = getLinesBox(
          HighlightOutline.build(boxes, true, "underline", rotation)
        );
        expect(Math.min(width, height)).toBeCloseTo(0.002, 3);
      }
    });

    it("must follow the text when the annotation has no rotation", function () {
      const build = (width, height, rotation, viewRotation) =>
        HighlightEditor.deserializeDraw(
          0,
          0,
          600,
          800,
          0,
          {
            quadPoints: [
              [100, 100 + height],
              [100 + width, 100 + height],
              [100, 100],
              [100 + width, 100],
            ].flat(),
            rotation,
            style: "underline",
          },
          { direction: "ltr", viewParameters: { rotation: viewRotation } }
        );

      const outline = build(12, 300, 0, 0);
      const box = getLinesBox(outline);
      expect(box.width * 600).toBeLessThan(2);
      expect(box.height * 800).toBeGreaterThan(290);

      expect(outline.rotation).toEqual(90);
      expect(build(12, 300, 0, 270).rotation).toEqual(270);
      expect(build(12, 300, 270, 90).rotation).toEqual(270);
      expect(build(300, 12, 90, 90).rotation).toEqual(0);
      expect(build(300, 12, 180, 0).rotation).toEqual(180);
      expect(build(3, 12, 0, 90).rotation).toEqual(0);
    });
  });

  describe("Ink Draw Outliner", function () {
    // The points are normalized to [0, 1] relative to the parent dimensions,
    // and `Outline.svgRound` multiplies them by 10000 in the SVG path, to
    // match the "0 0 10000 10000" viewBox of the drawing.
    const getLastPoint = d =>
      d
        .match(/-?[\d.]+/g)
        .slice(-2)
        .map(Number);

    it("must end a line on its last point", function () {
      const outliner = new InkDrawOutliner(0, 0, 1000, 1000, 0, 1);
      for (let i = 1; i <= 5; i++) {
        outliner.add(10 * i, 5 * i * i);
      }
      expect(getLastPoint(outliner.end().path.d)).toEqual([500, 1250]);
    });

    it("must end a deserialized line on its last point", function () {
      const outline = InkDrawOutline.deserialize(0, 0, 100, 100, 0, {
        paths: { points: [new Float32Array([0, 0, 10, 20, 30, 20, 40, 0])] },
        rotation: 0,
        thickness: 1,
      });
      expect(getLastPoint(outline.toSVGPath())).toEqual([4000, 10000]);
    });

    function screenVector([x1, y1, x2, y2], rotation) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      switch (rotation) {
        case 90:
          return [dy, dx];
        case 180:
          return [-dx, dy];
        case 270:
          return [-dy, -dx];
        default:
          return [dx, -dy];
      }
    }

    it("must preserve geometry between different page sizes and rotations", function () {
      for (const sourceRotation of rotations) {
        for (const targetRotation of rotations) {
          const context = `${sourceRotation} -> ${targetRotation}`;
          const outline = InkDrawOutline.deserialize(0, 0, 600, 800, 0, {
            paths: { points: [new Float32Array([100, 200, 220, 360])] },
            rotation: sourceRotation,
            thickness: 0,
          });
          const originalBox = outline.box.slice();
          const originalPage = [0, 0, 600, 800];
          const original = outline.serialize(originalPage, true);

          outline.setRotation(targetRotation);
          outline.getPathTranslatedSVGProperties([0.3, 0.4], [800, 600]);
          const moved = outline.serialize([30, 40, 800, 600], true);
          expectCoordinates(
            screenVector(moved.points[0], targetRotation),
            screenVector(original.points[0], sourceRotation),
            3,
            `${context}, moved vector`
          );
          const [x1, y1, x2, y2] = moved.points[0];
          expectCoordinates(
            moved.rect,
            [
              Math.min(x1, x2),
              Math.min(y1, y2),
              Math.max(x1, x2),
              Math.max(y1, y2),
            ],
            3,
            `${context}, moved rect`
          );

          outline.setRotation(sourceRotation);
          outline.getPathTranslatedSVGProperties(originalBox, [600, 800]);
          const restored = outline.serialize(originalPage, true);
          expectCoordinates(
            restored.points[0],
            original.points[0],
            3,
            `${context}, restored points`
          );
          expectCoordinates(
            restored.rect,
            original.rect,
            3,
            `${context}, restored rect`
          );
        }
      }
    });

    it("must keep the other lines when the last one is removed", function () {
      const outliner = new InkDrawOutliner(0, 0, 1000, 1000, 0, 1);
      for (let i = 1; i <= 10; i++) {
        outliner.add(10 * i, 0);
      }
      outliner.end();
      // A line with only two points.
      outliner.startNew(0, 100, 1000, 1000, 0);
      outliner.add(50, 100);
      outliner.end();
      outliner.startNew(0, 200, 1000, 1000, 0);
      for (let i = 1; i <= 10; i++) {
        outliner.add(10 * i, 200);
      }
      const { d } = outliner.end().path;

      expect(outliner.removeLastElement().path.d).toEqual(
        d.slice(0, d.lastIndexOf("M"))
      );
    });

    it("must ignore the pointer once the line being drawn is removed", function () {
      for (const shape of [undefined, "rectangle", "arrow"]) {
        const outliner = new InkDrawOutliner(
          0,
          0,
          1000,
          1000,
          0,
          1,
          undefined,
          shape
        );
        outliner.add(50, 60);
        const { d } = outliner.end().path;
        const element = outliner.getLastElement();
        outliner.startNew(200, 200, 1000, 1000, 0);
        outliner.add(300, 300);
        outliner.removeLastElement();

        const context = `${shape}`;
        expect(outliner.add(400, 400).path.d).withContext(context).toEqual(d);
        expect(outliner.addPoints([410, 410, 420, 420]).path.d)
          .withContext(context)
          .toEqual(d);
        expect(outliner.end(430, 430).path.d).withContext(context).toEqual(d);
        expect(outliner.getLastElement()).withContext(context).toBe(element);

        // Undoing has only removed the line being drawn.
        expect(outliner.setLastElement(element).path.d)
          .withContext(context)
          .toEqual(d);

        outliner.removeLastElement();
        expect(outliner.add(400, 400).path.d).withContext(context).toEqual("");
      }
    });

    it("must follow the pointer whatever the rotation of the viewport is", function () {
      const reference = { clientX: 0, clientY: 0, offsetX: 50, offsetY: 60 };
      const pointer = { clientX: 3, clientY: 4 };
      try {
        for (const [rotation, coords] of [
          [-270, [54, 57]],
          [450, [54, 57]],
          [-90, [46, 63]],
          [540, [47, 56]],
          [360, [53, 64]],
        ]) {
          InkEditor._currentParent = { viewport: { rotation } };
          expect(InkEditor._getPointerCoords(pointer, reference))
            .withContext(rotation)
            .toEqual(coords);
        }
      } finally {
        InkEditor._currentParent = null;
      }
    });

    function createLine(points, thickness, innerMargin = 3) {
      return InkDrawOutline.deserialize(0, 0, 1000, 1000, innerMargin, {
        paths: { points: [new Float32Array(points)] },
        rotation: 0,
        thickness,
      });
    }

    it("must resize a flat line along its direction only", function () {
      for (const isVertical of [false, true]) {
        for (let pos = 50; pos <= 950; pos += 7.3) {
          const context = `${isVertical ? "vertical" : "horizontal"}, ${pos}`;
          const outline = createLine(
            isVertical ? [pos, 400, pos, 600] : [400, pos, 600, pos],
            4
          );
          const [x, y, width, height] = outline.box;
          const newBox = [x, y, 1.5 * width, 1.5 * height];

          const scales = outline
            .getPathResizingSVGProperties(newBox)
            .path.transform.matchAll(/scale\((\S+) (\S+)\)/g)
            .map(m => [+m[1], +m[2]])
            .toArray();
          const flat = isVertical ? 0 : 1;
          expect(scales[1][flat]).withContext(context).toEqual(1);
          expect(scales[1][1 - flat])
            .withContext(context)
            .toBeCloseTo((1.5 * 210 - 10) / 200, 2);

          outline.getPathResizedSVGProperties(newBox);
          const [points] = outline.serialize([0, 0, 1000, 1000], true).points;
          const center = isVertical
            ? 1000 * (newBox[0] + newBox[2] / 2)
            : 1000 * (1 - newBox[1] - newBox[3] / 2);
          expect(points[flat]).withContext(context).toBeCloseTo(center, 1);
          expect(points[flat + 2])
            .withContext(context)
            .toBeCloseTo(center, 1);
          expect(Math.abs(points[3 - flat] - points[1 - flat]))
            .withContext(context)
            .toBeCloseTo(1.5 * 210 - 10, 1);
        }
      }
    });

    it("must have a correct rectangle at the edge of the page", function () {
      const getRect = points =>
        createLine(points, 4).serialize([0, 0, 1000, 1000], true).rect;
      expectCoordinates(getRect([0, 300, 0, 500]), [0, 298, 2, 502], 2);
      expectCoordinates(
        getRect([300, 1000, 500, 1000]),
        [298, 998, 502, 1000],
        2
      );
      expectCoordinates(getRect([300, 400, 500, 600]), [298, 398, 502, 602], 2);
    });

    it("must check that a short smoothed line is cancellable", function () {
      // Upsampling must not count toward the five-input cancellation threshold.
      const outliner = new InkDrawOutliner(0, 0, 1000, 1000, 0, 1, 0);
      outliner.add(20, 0, 50);
      expect(outliner.isCancellable()).toBeTrue();

      for (let i = 1; i <= 4; i++) {
        outliner.add(20 + 10 * i, 0, 50 + 8 * i);
      }
      expect(outliner.isCancellable()).toBeFalse();
    });
  });
});
