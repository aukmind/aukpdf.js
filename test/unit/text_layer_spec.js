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

import {
  AbortException,
  AnnotationMode,
  isNodeJS,
} from "../../src/shared/util.js";
import {
  buildGetDocumentParams,
  buildSinglePagePdf,
  buildTextPdf,
  buildToUnicodeTextPdf,
  buildVerticalTextPdf,
  CMAP_URL,
} from "./test_utils.js";
import { DEFAULT_FONT_SIZE, TextLayer } from "../../src/display/text_layer.js";
import { buildTextLayerFont } from "../../src/core/text_layer_font.js";
import { DrawLayer } from "../../src/display/draw_layer.js";
import { EventBus } from "../../web/event_utils.js";
import { getDocument } from "../../src/display/api.js";
import { OutputScale } from "../../src/display/output_scale.js";
import { PageViewport } from "../../src/display/page_viewport.js";
import { PDFFindController } from "../../web/pdf_find_controller.js";
import { PDFPageView } from "../../web/pdf_page_view.js";
import { SimpleLinkService } from "../../web/pdf_link_service.js";
import { TextHighlighter } from "../../web/text_highlighter.js";
import { TextLayerImages } from "../../src/display/text_layer_images.js";
import { yieldToEventLoop } from "../../src/display/display_utils.js";

function getTextLayout({ textDivs }) {
  return textDivs.map(({ style: { fontSize, transform } }) => ({
    fontSize,
    transform,
  }));
}

function getTextMatrix({ style }) {
  return new DOMMatrix(style.transform || undefined);
}

function createTextLayerContainer() {
  const container = document.createElement("div");
  container.className = "textLayer";
  container.style.setProperty("--total-scale-factor", "1");
  container.style.setProperty("--scale-round-x", "1px");
  container.style.setProperty("--scale-round-y", "1px");
  document.body.append(container);
  return container;
}

function createViewport({ scale = 1, userUnit = 1 } = {}) {
  return new PageViewport({
    viewBox: [0, 0, 800, 800],
    userUnit,
    scale,
    rotation: 0,
  });
}

function createSyntheticTextLayer(
  items,
  {
    viewport = createViewport(),
    container = document.createElement("div"),
    style,
  } = {}
) {
  return new TextLayer({
    textContentSource: {
      items: items.map(item => ({
        str: "A",
        dir: "ltr",
        hasEOL: false,
        fontName: "f1",
        ...item,
      })),
      styles: { f1: { fontFamily: "sans-serif", vertical: false, ...style } },
      lang: "en",
    },
    container,
    viewport,
  });
}

describe("textLayer", function () {
  const textLayerOptions = { includeTextLayerFonts: true };

  const basicApiText = [
    "Table Of Content",
    "Chapter 1 ",
    ".......................................................... ",
    "2",
    "Paragraph 1.1 ",
    "...................................................... ",
    "3",
    "page 1 / 3",
  ];

  beforeEach(function () {
    if (isNodeJS) {
      pending("document.createElement is not supported in Node.js.");
    }
  });

  async function expectBasicApiText(createSource) {
    const loadingTask = getDocument(buildGetDocumentParams("basicapi.pdf"));
    let textLayer;
    try {
      const page = await (await loadingTask.promise).getPage(1);
      textLayer = new TextLayer({
        textContentSource: await createSource(page),
        container: document.createElement("div"),
        viewport: page.getViewport({ scale: 1 }),
      });
      await textLayer.render();
      expect(
        textLayer.textContentItemsStr.map(str => str.replaceAll(/\s/gu, " "))
      ).toEqual(basicApiText);
    } finally {
      textLayer?.cancel();
      await loadingTask.destroy();
    }
  }

  it("creates textLayer from ReadableStream", async function () {
    await expectBasicApiText(page => page.streamTextContent(textLayerOptions));
  });

  it("creates textLayer from TextContent", async function () {
    await expectBasicApiText(page => page.getTextContent(textLayerOptions));
  });

  it("creates textLayers in parallel, from ReadableStream", async function () {
    if (typeof ReadableStream.from !== "function") {
      pending("ReadableStream.from is not supported.");
    }
    const loadingTask = getDocument(buildGetDocumentParams("basicapi.pdf"));
    const pdfDocument = await loadingTask.promise;
    const [page1, page2] = await Promise.all([
      pdfDocument.getPage(1),
      pdfDocument.getPage(2),
    ]);

    // Create text-content streams with dummy content.
    const items1 = [
      {
        str: "Chapter A",
        dir: "ltr",
        width: 100,
        height: 20,
        transform: [20, 0, 0, 20, 45, 744],
        fontName: "g_d0_f1",
        hasEOL: false,
      },
      {
        str: "page 1",
        dir: "ltr",
        width: 50,
        height: 20,
        transform: [20, 0, 0, 20, 45, 744],
        fontName: "g_d0_f1",
        hasEOL: false,
      },
    ];
    const items2 = [
      {
        str: "Chapter B",
        dir: "ltr",
        width: 120,
        height: 10,
        transform: [10, 0, 0, 10, 492, 16],
        fontName: "g_d0_f2",
        hasEOL: false,
      },
      {
        str: "page 2",
        dir: "ltr",
        width: 60,
        height: 10,
        transform: [10, 0, 0, 10, 492, 16],
        fontName: "g_d0_f2",
        hasEOL: false,
      },
    ];

    const styles = {
      g_d0_f1: {
        ascent: 0.75,
        descent: -0.25,
        fontFamily: "serif",
        vertical: false,
      },
      g_d0_f2: {
        ascent: 0.5,
        descent: -0.5,
        fontFamily: "sans-serif",
        vertical: false,
      },
    };
    const lang = "en";

    // Render the textLayers serially, to have something to compare against.
    const serialContainer1 = document.createElement("div"),
      serialContainer2 = document.createElement("div");

    const serialTextLayer1 = new TextLayer({
      textContentSource: { items: items1, styles, lang },
      container: serialContainer1,
      viewport: page1.getViewport({ scale: 1 }),
    });
    await serialTextLayer1.render();

    const serialTextLayer2 = new TextLayer({
      textContentSource: { items: items2, styles, lang },
      container: serialContainer2,
      viewport: page2.getViewport({ scale: 1 }),
    });
    await serialTextLayer2.render();

    const serialLayout1 = getTextLayout(serialTextLayer1),
      serialLayout2 = getTextLayout(serialTextLayer2);

    expect(serialLayout1.length).toEqual(2);
    expect(serialLayout2.length).toEqual(2);

    // Reset any global textLayer-state before rendering in parallel.
    TextLayer.cleanup();

    const container1 = document.createElement("div"),
      container2 = document.createElement("div");
    const waitCapability1 = Promise.withResolvers();

    const streamGenerator1 = (async function* () {
      for (const item of items1) {
        yield { items: [item], styles, lang };
        await waitCapability1.promise;
      }
    })();
    const streamGenerator2 = (async function* () {
      for (const item of items2) {
        yield { items: [item], styles, lang };
      }
    })();

    const textLayer1 = new TextLayer({
      textContentSource: ReadableStream.from(streamGenerator1),
      container: container1,
      viewport: page1.getViewport({ scale: 1 }),
    });
    const textLayer1Promise = textLayer1.render();

    const textLayer2 = new TextLayer({
      textContentSource: ReadableStream.from(streamGenerator2),
      container: container2,
      viewport: page2.getViewport({ scale: 1 }),
    });
    await textLayer2.render();

    // Ensure that the first textLayer has its rendering "paused" while
    // the second textLayer renders.
    waitCapability1.resolve();
    await textLayer1Promise;

    // Sanity check to make sure that all text was parsed.
    expect(textLayer1.textContentItemsStr).toEqual(["Chapter A", "page 1"]);
    expect(textLayer2.textContentItemsStr).toEqual(["Chapter B", "page 2"]);

    // Ensure that the transforms are identical when parsing in series/parallel.
    expect(getTextLayout(textLayer1)).toEqual(serialLayout1);
    expect(getTextLayout(textLayer2)).toEqual(serialLayout2);

    await loadingTask.destroy();
  });

  it("renders line breaks independently of the text item boundaries", async function () {
    const container = document.createElement("div");
    const items = [
      { str: "A " },
      { str: "B" },
      { str: "", hasEOL: true },
      { str: "C", hasEOL: true },
      { str: "D" },
    ].map(item => ({
      width: 10,
      height: 10,
      transform: [10, 0, 0, 10, 10, 700],
      ...item,
    }));
    const textLayer = createSyntheticTextLayer(items, { container });
    await textLayer.render();

    expect(textLayer.textContentItemsStr).toEqual(["A ", "B", "", "C", "D"]);
    expect(Array.from(container.children, span => span.textContent)).toEqual([
      "A ",
      "B\n",
      "C\n",
      "D",
    ]);
  });

  it("fits a single glyph of a font with scaled advances", async function () {
    const container = createTextLayerContainer();
    // The 80 em advance of A is encoded with a scale in the font.
    const textLayer = createSyntheticTextLayer(
      [{ width: 40, height: 0.5, transform: [0.5, 0, 0, 0.5, 50, 700] }],
      {
        container,
        style: {
          textLayerFont: {
            name: "scaled_advances",
            data: buildTextLayerFont(new Map([[0x41, 80000]]), 1, false, 4),
            ascent: 1,
            advanceScale: 4,
          },
        },
      }
    );
    try {
      await textLayer.render();
      expect(textLayer.textDivs[0].getBoundingClientRect().width).toBeCloseTo(
        40,
        0
      );
    } finally {
      textLayer.cancel();
      container.remove();
    }
  });

  describe("when processing many text items", function () {
    const itemCount = 100;
    let textLayer, onNextTask;

    beforeEach(function () {
      textLayer = createSyntheticTextLayer(
        Array.from({ length: itemCount }, () => ({
          width: 10,
          height: 10,
          transform: [10, 0, 0, 10, 10, 700],
        }))
      );
      onNextTask = null;
      let now = 0;
      spyOn(Date, "now").and.callFake(() => {
        if (onNextTask && textLayer.textDivs.length > 0) {
          // Queue the callback before the text layer queues its continuation.
          yieldToEventLoop().then(onNextTask);
          onNextTask = null;
        }
        return (now += 100);
      });
    });

    afterEach(function () {
      textLayer.cancel();
    });

    it("yields to the event loop", async function () {
      let countDuringRender = 0;
      onNextTask = () => {
        countDuringRender = textLayer.textDivs.length;
      };

      await textLayer.render();
      expect(countDuringRender).toBeGreaterThan(0);
      expect(countDuringRender).toBeLessThan(itemCount);
      expect(textLayer.textDivs.length).toEqual(itemCount);
    });

    it("stops when cancelled while yielding", async function () {
      let countAtCancellation = itemCount;
      onNextTask = () => {
        countAtCancellation = textLayer.textDivs.length;
        textLayer.cancel();
      };

      await expectAsync(textLayer.render()).toBeRejectedWith(
        jasmine.any(AbortException)
      );
      await yieldToEventLoop();
      expect(countAtCancellation).toBeLessThan(itemCount);
      expect(textLayer.textDivs.length).toEqual(countAtCancellation);
    });
  });

  describe("with text layer fonts", function () {
    let loadingTask, textContent, viewport, textLayers;

    const hasFont = (name, ownerDocument = document) =>
      [...ownerDocument.fonts].some(
        ({ family }) => family.replaceAll('"', "") === name
      );

    function createTextLayer(container = document.createElement("div")) {
      const textLayer = new TextLayer({
        textContentSource: textContent,
        container,
        viewport,
      });
      textLayers.push(textLayer);
      return textLayer;
    }

    beforeEach(async function () {
      textLayers = [];
      loadingTask = getDocument(buildGetDocumentParams("tracemonkey.pdf"));
      const pdfDocument = await loadingTask.promise;
      const page = await pdfDocument.getPage(1);
      textContent = await page.getTextContent({
        ...textLayerOptions,
        enableNormalization: false,
      });
      viewport = page.getViewport({ scale: 1 });
    });

    afterEach(async function () {
      for (const textLayer of textLayers || []) {
        textLayer.cancel();
      }
      await loadingTask?.destroy();
    });

    it("only scales width-fitted spans when the endpoint moves appreciably", async function () {
      const item = textContent.items.find(({ str }) => str);
      const { advanceScale } = textContent.styles[item.fontName].textLayerFont;
      const fontSize = 20;
      const scale = 1.00005;
      // The same relative error moves the endpoint farther in a longer span.
      textContent.items = [1, 100].map(count => {
        const advance = count * 0.5;
        return {
          ...item,
          str: "A".repeat(count),
          transform: [fontSize, 0, 0, fontSize, 10, 100],
          width: advance * fontSize * scale,
          letterSpacing: undefined,
          textLayerAdvance: advance * advanceScale,
        };
      });
      const layer = createTextLayer();
      await layer.render();
      const [short, long] = layer.textDivs;
      expect(short.style.transform).toBe("");
      expect(getTextMatrix(long).a).toBeCloseTo(scale, 6);
    });

    it("fits isolated glyphs with the same text and different PDF widths", async function () {
      const item = textContent.items.find(({ str }) => /^[A-Z]/i.test(str));
      const widths = [3, 12];
      textContent.items = widths.map(width => ({
        ...item,
        str: item.str[0],
        width,
        letterSpacing: undefined,
        textLayerAdvance: undefined,
      }));
      const container = createTextLayerContainer();
      try {
        const layer = createTextLayer(container);
        await layer.render();
        for (const [i, span] of layer.textDivs.entries()) {
          expect(span.getBoundingClientRect().width).toBeCloseTo(widths[i], 1);
        }
      } finally {
        container.remove();
      }
    });

    it("lays out the text and shares the fonts until the last cancellation", async function () {
      const first = createTextLayer();
      const second = createTextLayer();
      await Promise.all(textLayers.map(textLayer => textLayer.render()));

      const { pageHeight, pageY } = viewport.rawDims;
      const { items, styles } = textContent;
      const names = new Set();
      expect(first.textDivs.length).toEqual(items.length);
      for (const [i, { style }] of first.textDivs.entries()) {
        const { name, ascent } = styles[items[i].fontName].textLayerFont;
        names.add(name);
        expect(style.fontFamily.replaceAll('"', "")).toBe(name);
        // The span is moved up by the ascent of the font.
        const [, , , d, , f] = items[i].transform;
        expect(parseFloat(style.top)).toBeCloseTo(
          (100 * (pageY + pageHeight - f - ascent * d)) / pageHeight,
          2
        );
      }
      expect([...names].every(name => hasFont(name))).toBeTrue();
      first.cancel();
      expect([...names].every(name => hasFont(name))).toBeTrue();
      second.cancel();
      expect([...names].some(name => hasFont(name))).toBeFalse();
    });

    it("loads and measures fonts in the container's document", async function () {
      const iframe = document.createElement("iframe");
      document.body.append(iframe);
      const { contentDocument } = iframe;
      const inner = createTextLayer(contentDocument.createElement("div"));
      const outer = createTextLayer();
      const { name } =
        textContent.styles[textContent.items[0].fontName].textLayerFont;

      try {
        await inner.render();
        expect(hasFont(name, contentDocument)).toBeTrue();
        expect(hasFont(name)).toBeFalse();

        await outer.render();
        expect(hasFont(name)).toBeTrue();
        expect(getTextLayout(inner)).toEqual(getTextLayout(outer));

        inner.cancel();
        expect(hasFont(name, contentDocument)).toBeFalse();
        expect(hasFont(name)).toBeTrue();
      } finally {
        inner.cancel();
        TextLayer.cleanup();
        iframe.remove();
      }
    });

    it("doesn't load fonts when cancelled before rendering starts", async function () {
      const { name } =
        textContent.styles[textContent.items[0].fontName].textLayerFont;
      const textLayer = createTextLayer();
      const promise = textLayer.render();
      textLayer.cancel();
      await expectAsync(promise).toBeRejectedWith(jasmine.any(AbortException));
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });
      expect(textLayer.textDivs).toEqual([]);
      expect(hasFont(name)).toBeFalse();
    });

    it("cancels rendering while the fonts are still loading", async function () {
      const loading = Promise.withResolvers();
      const started = Promise.withResolvers();
      spyOnProperty(FontFace.prototype, "loaded", "get").and.callFake(() => {
        started.resolve();
        return loading.promise;
      });

      const textLayer = createTextLayer();
      const promise = textLayer.render();
      try {
        await started.promise;
        textLayer.cancel();
        await expectAsync(promise).toBeRejectedWith(
          jasmine.any(AbortException)
        );
        expect(textLayer.textDivs).toEqual([]);
      } finally {
        loading.resolve();
      }
    });

    it("removes a failed font and renders with the fallback font", async function () {
      const { fontFamily, textLayerFont } =
        textContent.styles[textContent.items[0].fontName];
      textLayerFont.data = new Uint8Array(1);
      const textLayer = createTextLayer();
      await textLayer.render();

      expect(hasFont(textLayerFont.name)).toBeFalse();
      expect(textLayer.textDivs[0].style.fontFamily).toBe(
        TextLayer.fontFamilyMap.get(fontFamily) || fontFamily
      );
    });
  });

  describe("glyph positions", function () {
    let loadingTask, container, textLayer;

    async function renderPage(params, pageNumber = 1, textOptions) {
      loadingTask = getDocument(params);
      const page = await (await loadingTask.promise).getPage(pageNumber);
      container = createTextLayerContainer();
      const textContent = await page.getTextContent({
        ...textLayerOptions,
        ...textOptions,
      });
      textLayer = new TextLayer({
        textContentSource: textContent,
        container,
        viewport: page.getViewport({ scale: 1 }),
      });
      await textLayer.render();
      return textContent.items;
    }

    function renderVerticalText(content, textOptions) {
      return renderPage(
        {
          data: buildVerticalTextPdf(content),
          cMapUrl: CMAP_URL,
          useWorkerFetch: false,
        },
        1,
        textOptions
      );
    }

    afterEach(async function () {
      textLayer?.cancel();
      container?.remove();
      await loadingTask?.destroy();
      textLayer = container = loadingTask = null;
    });

    function getTextRange(span, start = 0, end = span.textContent.length) {
      const range = document.createRange();
      range.setStart(span.firstChild, start);
      range.setEnd(span.firstChild, end);
      return range;
    }

    function getTextRect(span) {
      return getTextRange(span).getBoundingClientRect();
    }

    function getGlyphRanges(span) {
      return Array.from(
        span.textContent.matchAll(/\S/gu),
        ({ 0: char, index }) => getTextRange(span, index, index + char.length)
      );
    }

    function getGlyphRects(span) {
      return getGlyphRanges(span).map(range => range.getBoundingClientRect());
    }

    function expectGlyphPositions(span, side, expected, tolerance = 0.5) {
      const text = span.textContent;
      const ranges = getGlyphRanges(span);
      expect(ranges.length).withContext(text).toBe(expected.length);
      const { style } = container;
      for (const zoom of [1, 4 / 3, 2, 3]) {
        style.setProperty("--total-scale-factor", zoom);
        const origin = container.getBoundingClientRect()[side];
        for (const [i, range] of ranges.entries()) {
          const edge = range.getBoundingClientRect()[side];
          expect(Math.abs((edge - origin) / zoom - expected[i]))
            .withContext(`"${text}", glyph ${i} (${range}), zoom ${zoom}`)
            .toBeLessThan(tolerance);
        }
      }
      style.setProperty("--total-scale-factor", 1);
    }

    async function expectLigatureSpans(content, mappings, expected) {
      const items = await renderPage({
        data: buildToUnicodeTextPdf(content, mappings),
      });
      const { textDivs } = textLayer;
      const features = textDivs.map(({ style }) => style.fontFeatureSettings);
      expect(items.map(({ str }, i) => [str, !!features[i]])).toEqual(expected);
      for (const [i, { str, width }] of items.entries()) {
        expect(getTextRect(textDivs[i]).width)
          .withContext(str)
          .toBeCloseTo(width, 0);
      }
      return features;
    }

    it("positions glyphs with kerning, letter spacing and uneven word spacing", async function () {
      const content =
        "BT /F1 20.00100012 Tf 10 150 Td 1 Tc 3 Tw [(A) 80 (VA) 80 (VA) 80 (V B)] TJ " +
        "0 -30 Td 0 Tc [(A) -350 (B) -350 (A) -550 (B)] TJ " +
        "0 -30 Td 80 Tz 0.001 Tc -0.001 Tw (AB CD) Tj ET";
      await renderPage({ data: buildTextPdf(content) });

      const { textDivs, textContentItemsStr } = textLayer;
      expect(
        textContentItemsStr.map(str => str.replaceAll(/\s/gu, " "))
      ).toEqual(["AVAVAV B", "A B A B", "AB CD"]);
      expect(container.classList.contains("textLayerFonts")).toBeTrue();
      expect(getComputedStyle(textDivs[0]).transform).toBe("none");
      expect(getTextMatrix(textDivs.at(-1)).a).toBeCloseTo(0.8, 6);

      const expectedX = [
        [10, 22.74, 37.08, 49.82, 64.16, 76.9, 100.8],
        [10, 30.34, 50.68, 75.02],
        [10, 20.673, 35.795, 47.348],
      ];
      for (const [i, span] of textDivs.entries()) {
        expectGlyphPositions(span, "left", expectedX[i], 1);
      }
    });

    it("uses different features for glyphs mapping to the same text with different advances", async function () {
      const [, first, second] = await expectLigatureSpans(
        "BT /F1 20 Tf 10 150 Td (CDEXM) Tj ET",
        [
          ["X", "CDE"],
          ["M", "CDE"],
        ],
        [
          ["CDE", false],
          ["CDE", true],
          ["CDE", true],
        ]
      );
      expect(first).not.toEqual(second);
    });

    it("keeps the PDF advance when shaping composes the mapped characters", async function () {
      await expectLigatureSpans(
        "BT /F1 20 Tf 10 150 Td (X\\351) Tj ET",
        [["X", "e\u0301"]],
        [
          ["e\u0301", true],
          ["é", false],
        ]
      );
    });

    it("measures mapped text that needs more than one shaping run", async function () {
      await expectLigatureSpans(
        "BT /F1 20 Tf 10 150 Td (X) Tj 0 -30 Td (Y) Tj 0 -30 Td (Z) Tj ET",
        [
          ["X", "Wא"],
          ["Y", "a\u200cb"],
          ["Z", "aЖ"],
        ],
        [
          ["אW", false],
          ["a\u200cb", false],
          ["aЖ", false],
        ]
      );
    });

    it("keeps vertical columns aligned without measuring on canvas", async function () {
      TextLayer.cleanup();
      const getContext = spyOn(
        HTMLCanvasElement.prototype,
        "getContext"
      ).and.callThrough();
      const measureText = spyOn(
        CanvasRenderingContext2D.prototype,
        "measureText"
      ).and.callThrough();
      const fontSize = 9.2126;
      await renderVerticalText(
        "BT /F1 10 Tf 1 0 -.5 2 40 180 Tm <30423044> Tj " +
          `/F1 ${fontSize} Tf 1 0 0 1 120 180 Tm <${"3042".repeat(20)}> Tj ET`
      );

      const [skewed, long] = textLayer.textDivs;
      const { writingMode, textOrientation } = getComputedStyle(long);
      expect(writingMode).toBe("vertical-rl");
      expect(textOrientation).toBe("sideways");

      const matrix = getTextMatrix(skewed);
      const size = parseFloat(skewed.style.fontSize);
      expect(matrix.a * size).toBeCloseTo(10, 5);
      expect(matrix.b * size).toBeCloseTo(0, 5);
      expect(matrix.c * size).toBeCloseTo(5, 5);
      expect(matrix.d * size).toBeCloseTo(20, 5);

      const expectedY = Array.from(
        long.textContent,
        (_, i) => 20 + i * 0.9 * fontSize
      );
      expectGlyphPositions(long, "top", expectedY);
      expect(getContext).not.toHaveBeenCalled();
      expect(measureText).not.toHaveBeenCalled();
    });

    it("uses the PDF vertical advances and kerning for selection", async function () {
      // An 18 px advance, 1 px character spacing and a -3 px pair adjustment.
      await renderVerticalText(
        "BT /F1 20 Tf -1 Tc 40 180 Td [<3042> -150 <30443042> -150 <304430fcff11>] TJ ET",
        { enableNormalization: false }
      );
      expect(textLayer.textContentItemsStr).toEqual(["あいあいー１"]);
      const [span] = textLayer.textDivs;
      const expectedY = [20, 36, 55, 71, 90, 109];
      // Fractional zoom can shift a selection edge by more than half a pixel.
      expectGlyphPositions(span, "top", expectedY, 1);
      const { left, top } = container.getBoundingClientRect();
      for (const [i, rect] of getGlyphRects(span).entries()) {
        expect(rect.top - top).toBeCloseTo(expectedY[i], 0);
        expect(rect.left - left).toBeCloseTo(30, 0);
        expect(rect.width).toBeCloseTo(20, 0);
      }
    });

    it("fits a lone space in a rotated column to its gap", async function () {
      await renderVerticalText(
        "BT /F1 20 Tf 50 Tz -2 Tc 0 1 -1 0 20 80 Tm [100 <3048304a> 800 <3042>] TJ ET"
      );
      const { textDivs, textContentItemsStr } = textLayer;
      const index = textContentItemsStr.indexOf(" ");
      const origin = container.getBoundingClientRect().left;
      const space = getTextRect(textDivs[index]);
      const next = getTextRect(textDivs[index + 1]);
      expect(space.left - origin).toBeCloseTo(60, 0);
      expect(space.width).toBeCloseTo(18, 0);
      expect(next.left - origin).toBeCloseTo(78, 0);
    });

    it("measures vertical spans containing emoji on canvas", async function () {
      const measureText = spyOn(
        CanvasRenderingContext2D.prototype,
        "measureText"
      ).and.callThrough();
      await renderVerticalText(
        "BT /F1 20 Tf 50 Tz 40 180 Td <304226153046> Tj ET"
      );
      expect(measureText).toHaveBeenCalledOnceWith("あ☕う");
      expectGlyphPositions(textLayer.textDivs[0], "top", [20, 38, 56]);
    });

    it("keeps vertical writing when find highlights span boundaries", async function () {
      await renderVerticalText(
        "BT /F1 20 Tf 120 180 Td <30423044> Tj " +
          "-40 0 Td <30463048> Tj -40 0 Td <304a304b> Tj ET"
      );
      const { textDivs, textContentItemsStr } = textLayer;
      const middle = textDivs[1];
      const highlighter = new TextHighlighter({
        findController: {
          highlightMatches: true,
          pageMatches: [[1]],
          pageMatchesLength: [[2 * textContentItemsStr[0].length]],
          selected: { pageIdx: 0, matchIdx: 0 },
          state: { highlightAll: false },
          scrollMatchIntoView() {},
        },
        eventBus: new EventBus(),
        pageIndex: 0,
      });
      highlighter.setTextMapping(textDivs, textContentItemsStr);
      highlighter.enable();
      try {
        expect(middle.classList.contains("selected")).toBeTrue();
        expect(getComputedStyle(middle).writingMode).toBe("vertical-rl");
      } finally {
        highlighter.disable();
      }
      expect(middle.classList.contains("highlight")).toBeFalse();
      expect(getComputedStyle(middle).writingMode).toBe("vertical-rl");
    });
  });

  it("measures the text with the correct font after computing the ascent", async function () {
    const scale = 1.5;
    const userUnit = 2;
    const pageScale = scale * userUnit;
    const measuredSizes = [DEFAULT_FONT_SIZE, DEFAULT_FONT_SIZE + 3];
    const items = measuredSizes.map(size => {
      const fontSize = size / pageScale;
      return {
        str: "Hello World",
        width: 5 * fontSize,
        height: fontSize,
        transform: [fontSize, 0, 0, fontSize, 50, 700],
      };
    });

    // Force the ascent to be computed for this font.
    TextLayer.cleanup();

    // Use DPR 1 so the first run and the ascent use the same canvas font.
    spyOnProperty(OutputScale, "pixelRatio", "get").and.returnValue(1);
    const setFont = spyOnProperty(
      CanvasRenderingContext2D.prototype,
      "font",
      "set"
    ).and.callThrough();
    const textLayer = createSyntheticTextLayer(items, {
      viewport: createViewport({ scale, userUnit }),
    });
    await textLayer.render();

    const [first, second] = textLayer.textDivs.map(getTextMatrix);
    expect(first.a / second.a).toBeCloseTo(1, 1);
    // The family can be mapped (e.g. Calibri on Windows), see fontFamilyMap.
    expect(setFont).toHaveBeenCalledWith(
      jasmine.stringMatching(new RegExp(`^${measuredSizes[1]}px `))
    );
  });

  describe("minimum font size", function () {
    // The browser is measured once, so use a new copy of the module.
    async function render(TextLayerCopy) {
      const container = createTextLayerContainer();
      const textLayer = new TextLayerCopy({
        textContentSource: {
          items: [
            {
              str: "A",
              dir: "ltr",
              width: 12,
              height: 12,
              transform: [12, 0, 0, 12, 50, 700],
              fontName: "f1",
              hasEOL: false,
            },
          ],
          styles: { f1: { fontFamily: "sans-serif", vertical: false } },
          lang: null,
        },
        container,
        viewport: createViewport(),
      });
      await textLayer.render();
      const [span] = textLayer.textDivs;
      const size =
        parseFloat(getComputedStyle(span).fontSize) * getTextMatrix(span).d;
      container.remove();
      return size;
    }

    afterEach(function () {
      if (!isNodeJS) {
        document.body.removeAttribute("style");
      }
    });

    it("ignores the zoom and the scale of the page", async function () {
      for (const [i, style] of [
        "zoom: 1.5",
        "transform: scale(1.5)",
      ].entries()) {
        // eslint-disable-next-line no-unsanitized/method
        const { TextLayer: TextLayerCopy } = await import(
          `../../src/display/text_layer.js?scaled${i}`
        );
        document.body.style.cssText = style;
        expect(await render(TextLayerCopy))
          .withContext(style)
          .toBeCloseTo(12, 3);
      }
    });

    it("is measured again once the page is displayed", async function () {
      const { TextLayer: TextLayerCopy } =
        await import("../../src/display/text_layer.js?hidden");
      document.body.style.display = "none";
      expect(await render(TextLayerCopy)).toBeCloseTo(12, 3);
      document.body.style.display = "";
      expect(await render(TextLayerCopy)).toBeCloseTo(12, 3);
    });
  });

  it("positions the text precisely", async function () {
    const viewport = createViewport();
    const { pageWidth, pageX } = viewport.rawDims;
    // Badly rounded with two decimals: 10.00% instead of 10.0045%.
    const left = (pageWidth * 10.0045) / 100;

    const textLayer = createSyntheticTextLayer(
      [{ width: 10, height: 10, transform: [10, 0, 0, 10, pageX + left, 100] }],
      { viewport }
    );
    await textLayer.render();

    const { style } = textLayer.textDivs[0];
    expect(
      Math.abs((parseFloat(style.left) * pageWidth) / 100 - left)
    ).toBeLessThan(5e-3);
  });

  it("preserves the orientation of rotated and skewed text", async function () {
    const textLayer = createSyntheticTextLayer([
      { transform: [6, 8, -8, 6, 50, 100], width: 10, height: 10 },
      { transform: [10, 0, 2, 10, 50, 100], width: 10, height: 10 },
    ]);
    await textLayer.render();

    const [rotated, skewed] = textLayer.textDivs.map(getTextMatrix);
    expect(rotated.b / rotated.a).toBeCloseTo(-4 / 3, 6);
    expect(rotated.c / rotated.d).toBeCloseTo(4 / 3, 6);
    expect(skewed.b).toBe(0);
    expect(skewed.c / skewed.d).toBeCloseTo(-0.2, 6);
  });

  it("fits isolated stretched glyphs regardless of baseline orientation", async function () {
    const textLayer = createSyntheticTextLayer([
      { transform: [50, 0, 0, 30, 50, 100], width: 50, height: 30 },
      { transform: [30, 40, 0, 30, 50, 100], width: 50, height: 30 },
    ]);
    await textLayer.render();

    const [horizontal, angled] = textLayer.textDivs.map(getTextMatrix);
    expect(Math.hypot(angled.a, angled.b) / horizontal.a).toBeCloseTo(1, 5);
  });

  it("measures text without a language in the document's language", async function () {
    if (isNodeJS) {
      pending("document.createElement is not supported in Node.js.");
    }
    const loadingTask = getDocument(buildGetDocumentParams("basicapi.pdf"));
    const pdfDocument = await loadingTask.promise;
    const page = await pdfDocument.getPage(1);

    const items = [
      {
        str: "Hello World",
        dir: "ltr",
        width: 55,
        height: 10,
        transform: [10, 0, 0, 10, 50, 700],
        fontName: "g_d0_f1",
        hasEOL: false,
      },
    ];
    const styles = {
      g_d0_f1: {
        ascent: 0.75,
        descent: -0.25,
        fontFamily: "sans-serif",
        vertical: false,
      },
    };

    // Create the measuring canvases anew.
    TextLayer.cleanup();
    const canvases = () =>
      [...document.body.children].filter(
        element => element instanceof HTMLCanvasElement
      );
    const before = new Set(canvases());

    for (const lang of [null, "ja"]) {
      const textLayer = new TextLayer({
        textContentSource: { items, styles, lang },
        container: document.createElement("div"),
        viewport: page.getViewport({ scale: 1 }),
      });
      await textLayer.render();
    }

    // The text layer inherits the document's language, so the canvas measuring
    // text without one must inherit it as well: lang="" would make it unknown.
    const langs = canvases()
      .filter(canvas => !before.has(canvas))
      .map(canvas => canvas.getAttribute("lang"));
    expect(langs).toEqual([null, "ja"]);

    TextLayer.cleanup();
    await loadingTask.destroy();
  });

  describe("images", function () {
    const RED = [255, 0, 0, 255];
    const GREEN = [0, 255, 0, 255];
    const BLUE = [0, 0, 255, 255];
    const BLACK = [0, 0, 0, 255];

    async function render(pdfPage, viewport) {
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await pdfPage.render({ canvas, viewport, recordImages: true }).promise;
      return canvas;
    }

    it("places and copies an image whatever the rotations", async function () {
      const content =
        "q 80 0 0 40 20 30 cm BI /W 2 /H 2 /BPC 8 /CS /RGB /F /AHx " +
        "ID FF000000FF000000FF000000> EI Q";
      const data = buildSinglePagePdf(
        "/MediaBox [0 0 200 100] /Contents 4 0 R",
        [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]
      );

      for (const rotation of [0, 90, 180, 270]) {
        // The coordinates are only recorded once per page.
        const loadingTask = getDocument({ data: data.slice() });
        const pdfPage = await (await loadingTask.promise).getPage(1);
        let viewport = pdfPage.getViewport({ scale: 1, rotation });
        let canvas = await render(pdfPage, viewport);
        const images = new TextLayerImages(
          1,
          pdfPage.imageCoordinates,
          viewport,
          () => canvas,
          pdfPage._imageCoordinatesRotation,
          () => viewport.rotation
        );
        const image = images.render().firstChild;
        const { left, top, width, height } = image.style;
        for (const [value, expected] of [
          [left, 10],
          [top, 30],
          [width, 40],
          [height, 40],
        ]) {
          expect(parseFloat(value))
            .withContext(`Recorded at ${rotation}`)
            .toBeCloseTo(expected, 1);
        }

        // The image is copied again when the canvas has changed.
        for (const scale of [1, 2]) {
          const context = `Recorded at ${rotation}, copied at ${viewport.rotation}`;
          image.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
          const w = image.width;
          const h = image.height;
          expect(Math.abs(w - 80 * scale))
            .withContext(context)
            .toBeLessThanOrEqual(1);
          expect(Math.abs(h - 40 * scale))
            .withContext(context)
            .toBeLessThanOrEqual(1);
          const ctx = image.getContext("2d");
          expect(
            [
              [0, 0],
              [w - 1, 0],
              [0, h - 1],
              [w - 1, h - 1],
            ].map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data))
          )
            .withContext(context)
            .toEqual([RED, GREEN, BLUE, BLACK]);

          viewport = pdfPage.getViewport({ scale: 2, rotation: rotation + 90 });
          canvas = await render(pdfPage, viewport);
        }
        await loadingTask.destroy();
      }
    });
  });

  describe("selection in the draw layer", function () {
    let host, textLayer, drawLayer, spans;

    beforeEach(function () {
      if (isNodeJS) {
        pending("document.createElement is not supported in Node.js.");
      }
      host = document.createElement("div");
      textLayer = createTextLayerContainer();
      textLayer.style.width = textLayer.style.height = "500px";
      const parent = document.createElement("div");
      spans = ["Hello", "World", "outside"].map(text => {
        const span = document.createElement("span");
        span.textContent = text;
        return span;
      });
      textLayer.append(spans[0], document.createElement("br"), spans[1]);
      host.append(parent, textLayer, spans[2]);
      document.body.append(host);
      drawLayer = new DrawLayer({ pageIndex: 0, textLayer });
      drawLayer.setParent(parent);
    });

    afterEach(function () {
      document.getSelection?.().removeAllRanges();
      drawLayer?.destroy();
      host?.remove();
    });

    async function select(start, startOffset, end, endOffset) {
      const { promise, resolve } = Promise.withResolvers();
      document.addEventListener("selectionchange", resolve, { once: true });
      document
        .getSelection()
        .setBaseAndExtent(
          start.firstChild,
          startOffset,
          end.firstChild,
          endOffset
        );
      await promise;
      return host.querySelector(".selection path")?.getAttribute("d");
    }

    it("is removed when nothing visible is selected", async function () {
      const [hello, world] = spans;
      expect(await select(hello, 0, hello, 5)).toBeTruthy();
      expect(await select(hello, 5, world, 0)).toBeUndefined();
    });

    it("is kept while the text layer is hidden", async function () {
      const [hello] = spans;
      const path = await select(hello, 0, hello, 5);
      textLayer.hidden = true;
      expect(await select(hello, 0, hello, 4)).toEqual(path);
    });

    it("follows the selection after a cancelled pointer", async function () {
      const [hello, , outside] = spans;
      document.dispatchEvent(new PointerEvent("pointerdown"));
      const path = await select(hello, 0, hello, 2);
      expect(path).toBeTruthy();
      document.dispatchEvent(new PointerEvent("pointercancel"));
      expect(await select(hello, 0, outside, 3)).not.toEqual(path);
    });
  });

  describe("language", function () {
    function getMeasuringLanguages(before) {
      return [...document.querySelectorAll("body > canvas")]
        .filter(canvas => !before.has(canvas))
        .map(canvas => canvas.getAttribute("lang"));
    }

    const styles = {
      g_d0_f1: { ascent: 0.75, descent: -0.25, fontFamily: "sans-serif" },
    };
    const items = [
      {
        str: "Hello World",
        dir: "ltr",
        width: 55,
        height: 10,
        transform: [10, 0, 0, 10, 50, 700],
        fontName: "g_d0_f1",
        hasEOL: false,
      },
    ];
    let host, before;

    beforeEach(function () {
      if (isNodeJS) {
        pending("document.createElement is not supported in Node.js.");
      }
      TextLayer.cleanup();
      before = new Set(document.querySelectorAll("body > canvas"));
      host = document.createElement("div");
      document.body.append(host);
    });

    afterEach(function () {
      host?.remove();
      TextLayer.cleanup();
    });

    for (const [title, hostLang, pdfLang, expected] of [
      ["the language of the container's ancestor", "ja", null, "ja"],
      ["an ancestor's unknown language", "", null, ""],
      ["the PDF's language, whatever the page's one", "ko", "ja", "ja"],
    ]) {
      it(`measures and draws text in ${title}`, async function () {
        host.lang = hostLang;
        const container = createTextLayerContainer();
        host.append(container);
        const textLayer = new TextLayer({
          textContentSource: { items, styles, lang: pdfLang },
          container,
          viewport: createViewport(),
        });
        await textLayer.render();

        expect(getMeasuringLanguages(before)).toEqual([expected]);
        const [span] = textLayer.textDivs;
        expect(span.closest("[lang]").lang).toEqual(expected);
      });
    }

    it("restores the container's language when cancelled", async function () {
      for (const lang of [null, "ko"]) {
        const container = createTextLayerContainer();
        if (lang) {
          container.lang = lang;
        }
        host.append(container);
        const textLayer = new TextLayer({
          textContentSource: { items, styles, lang: "ja" },
          container,
          viewport: createViewport(),
        });
        await textLayer.render();
        expect(container.lang).toEqual("ja");

        textLayer.cancel();
        expect(container.getAttribute("lang")).toEqual(lang);
      }
    });

    it("measures text in the language around a page view", async function () {
      host.lang = "ja";
      const loadingTask = getDocument(buildGetDocumentParams("basicapi.pdf"));
      const pdfDocument = await loadingTask.promise;
      const pdfPage = await pdfDocument.getPage(1);
      // Only text without a generated font is measured.
      spyOn(pdfPage, "streamTextContent").and.returnValue(
        new ReadableStream({
          start(controller) {
            controller.enqueue({ items, styles, lang: null });
            controller.close();
          },
        })
      );
      const eventBus = new EventBus();
      const linkService = new SimpleLinkService();
      const pageView = new PDFPageView({
        container: host,
        eventBus,
        id: 1,
        scale: 1,
        defaultViewport: pdfPage.getViewport({ scale: 1 }),
        annotationMode: AnnotationMode.DISABLE,
        l10n: { pause() {}, resume() {} },
        layerProperties: {
          findController: new PDFFindController({ eventBus, linkService }),
          linkService,
        },
      });
      pageView.setPdfPage(pdfPage);
      const { promise, resolve } = Promise.withResolvers();
      eventBus.on("textlayerrendered", resolve);
      await pageView.draw();
      expect((await promise).error).toBeNull();

      expect(pageView.textLayer.div.textContent).toEqual("Hello World");
      expect(getMeasuringLanguages(before)).toEqual(["ja"]);

      pageView.destroy();
      await loadingTask.destroy();
    });
  });
});
