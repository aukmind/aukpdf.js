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

import { $globalData, $toPages } from "../../src/core/xfa/symbol_utils.js";
import { FontFinder, getMetrics } from "../../src/core/xfa/fonts.js";
import { getMeasurement, getRelevant } from "../../src/core/xfa/utils.js";
import { getXfaFontDict, getXfaFontName } from "../../src/core/xfa_fonts.js";
import { AnnotationStorage } from "../../src/display/annotation_storage.js";
import { convertTiffToBmp } from "../../src/core/xfa/tiff.js";
import { getRichTextAsHtml } from "../../src/core/xfa/rich_text.js";
import { isNodeJS } from "../../src/shared/util.js";
import { PDFLinkService } from "../../web/pdf_link_service.js";
import { XFAFactory } from "../../src/core/xfa/factory.js";
import { XfaLayer } from "../../src/display/xfa_layer.js";

describe("XFAFactory", function () {
  function searchHtmlNode(root, name, value, byAttributes = false, nth = [0]) {
    if (
      (!byAttributes && root[name] === value) ||
      (byAttributes && root.attributes?.[name]?.toString() === value)
    ) {
      if (nth[0]-- === 0) {
        return root;
      }
    }
    if (!root.children) {
      return null;
    }
    for (const child of root.children) {
      const node = searchHtmlNode(child, name, value, byAttributes, nth);
      if (node) {
        return node;
      }
    }
    return null;
  }

  function createFactory(template, { data = "", form = "" } = {}) {
    const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" layout="tb">
      ${template}
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>${data}</xfa:data>
  </xfa:datasets>
  ${form}
</xdp:xdp>`;
    const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
    factory.setFonts([]);
    return factory;
  }

  function createPageArea(name, heights = [100], extra = "", attributes = "") {
    return `
      <pageArea name="${name}" ${attributes}>
        ${extra}
        ${heights.map((h, i) => `<contentArea name="c${i}" w="456pt" h="${h}pt"/>`).join("")}
        <medium stock="default" short="456pt" long="100pt"/>
      </pageArea>`;
  }

  function createDraw(text, h = 20) {
    return `<draw w="50pt" h="${h}pt"><value><text>${text}</text></value></draw>`;
  }

  // One string per page, e.g. "a{x y | z}": its name and what is in each of its
  // content areas.
  async function getLayout(factory) {
    const getTexts = ({ value, attributes, children = [] }) =>
      [value || attributes?.value, ...children.flatMap(getTexts)].filter(
        text => text
      );
    const pages = await factory._createPagesHelper();
    return pages.children.map(
      ({ attributes, children }) =>
        `${attributes.xfaName}{${children.map(child => getTexts(child).join(" ")).join(" | ")}}`
    );
  }

  describe("substitute fonts", function () {
    it("should find the fonts by their plain and PostScript names", function () {
      for (const [name, expected] of [
        ["Segoe UI-Regular", "Helvetica"],
        ["Segoe UI-Bold", "Helvetica-Bold"],
        ["Calibri", "Helvetica"],
        ["MyriadPro", "Helvetica"],
        ["Arial", "Helvetica"],
        ["Helvetica", "Helvetica"],
        ["Helvetica-Oblique", "Helvetica-Oblique"],
        ["Helvetica-BoldOblique", "Helvetica-BoldOblique"],
      ]) {
        expect(getXfaFontName(name)?.name).withContext(name).toEqual(expected);
      }
    });

    it("should give the width of the space to the non-breaking space", function () {
      const widths = getXfaFontDict("MyriadPro-Regular").get("W");
      expect(widths[widths.indexOf(160) + 1]).toEqual([widths[1][0]]);
    });
  });

  describe("toHTML", function () {
    it("should convert some basic properties to CSS", async () => {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="123pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <draw y="1pt" w="11pt" h="22pt" rotate="90" x="2pt">
            <assist><toolTip>A tooltip !!</toolTip></assist>
            <font size="7pt" typeface="FooBar" baselineShift="2pt">
              <fill>
                <color value="12,23,34"/>
                <solid/>
              </fill>
            </font>
            <value/>
            <margin topInset="1pt" bottomInset="2pt" leftInset="3pt" rightInset="4pt"/>
            <para spaceAbove="1pt" spaceBelow="2pt" textIndent="3pt" marginLeft="4pt" marginRight="5pt"/>
          </draw>
        </pageArea>
      </pageSet>
      <subform name="second">
        <breakBefore targetType="pageArea" startNew="1"/>
        <subform>
          <draw w="1pt" h="1pt"><value><text>foo</text></value></draw>
        </subform>
      </subform>
      <subform name="third">
        <breakBefore targetType="pageArea" startNew="1"/>
        <subform>
          <draw w="1pt" h="1pt"><value><text>bar</text></value></draw>
        </subform>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
      factory.setFonts([]);

      expect(await factory.getNumPages()).toEqual(2);

      const pages = await factory.getPages();
      const page1 = pages.children[0];
      expect(page1.attributes.style).toEqual({
        height: "789px",
        width: "456px",
      });

      expect(page1.children.length).toEqual(2);
      const container = page1.children[1];
      expect(container.attributes.class).toEqual(["xfaContentarea"]);
      expect(container.attributes.style).toEqual({
        height: "789px",
        width: "456px",
        left: "123px",
        top: "0px",
      });

      const wrapper = page1.children[0];
      const draw = wrapper.children[0];

      expect(wrapper.attributes.class).toEqual(["xfaWrapper"]);
      expect(wrapper.attributes.style).toEqual({
        alignSelf: "start",
        height: "22px",
        left: "2px",
        position: "absolute",
        top: "1px",
        transform: "rotate(-90deg)",
        transformOrigin: "top left",
        width: "11px",
      });

      expect(draw.attributes.class).toEqual([
        "xfaDraw",
        "xfaFont",
        "xfaWrapped",
      ]);
      expect(draw.attributes.title).toEqual("A tooltip !!");
      expect(draw.attributes.style).toEqual({
        color: "#0c1722",
        fontFamily: '"FooBar"',
        fontKerning: "none",
        letterSpacing: "0px",
        fontStyle: "normal",
        fontWeight: "normal",
        fontSize: "6.93px",
        padding: "1px 4px 2px 3px",
        verticalAlign: "2px",
      });

      // draw element must be on each page.
      expect(draw.attributes.style).toEqual(
        pages.children[1].children[0].children[0].attributes.style
      );
    });

    it("should repeat an overflow leader when an ancestor overflows too", async () => {
      const parentOverflows = [
        "",
        // The parent has its own overflow: it must not hide the leader.
        `<overflow target="#nextId"/>`,
      ];
      for (const parentOverflow of parentOverflows) {
        const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" layout="tb" mergeMode="matchTemplate">
      <pageSet>
        <pageArea name="first" id="firstId">
          <contentArea x="0pt" w="456pt" h="100pt"/>
          <medium stock="default" short="456pt" long="100pt"/>
        </pageArea>
        <pageArea name="next" id="nextId">
          <contentArea x="0pt" w="456pt" h="100pt"/>
          <medium stock="default" short="456pt" long="100pt"/>
        </pageArea>
      </pageSet>
      <subform name="part" layout="tb" w="456pt">
        ${parentOverflow}
        <subform name="list" layout="tb" w="456pt">
          <subform name="caption" w="456pt" h="10pt">
            <draw w="1pt" h="1pt"><value><text>caption</text></value></draw>
          </subform>
          <overflow leader="caption"/>
          ${[1, 2, 3, 4]
            .map(
              n => `
          <subform name="entry${n}" w="456pt" h="30pt">
            <draw w="1pt" h="1pt"><value><text>entry${n}</text></value></draw>
          </subform>`
            )
            .join("")}
        </subform>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
        const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
        factory.setFonts([]);
        const context = parentOverflow || "no parent overflow";

        expect(await factory.getNumPages())
          .withContext(context)
          .toEqual(2);

        const [page1, page2] = (await factory.getPages()).children;
        expect(searchHtmlNode(page1, "value", "entry3"))
          .withContext(context)
          .not.toBeNull();
        expect(searchHtmlNode(page2, "value", "entry4"))
          .withContext(context)
          .not.toBeNull();
        // The leader is laid out again at the top of the second page.
        expect(searchHtmlNode(page2, "value", "caption"))
          .withContext(context)
          .not.toBeNull();
      }
    });

    it("should only add an overflow leader to a subform which is split", async () => {
      const row = (name, h) =>
        `<subform name="${name}" w="456pt" h="${h}pt">
           <draw w="1pt" h="1pt"><value><text>${name}</text></value></draw>
         </subform>`;
      const count = (node, value) =>
        (node.value === value ? 1 : 0) +
        Math.sumPrecise((node.children || []).map(c => count(c, value)));

      for (const [before, rows, expected] of [
        // The list starts on the second page: only its own caption is there.
        [row("top", 95), [30, 30, 30, 30], [0, 1, 1]],
        // A row which is too tall to fit below the leader.
        ["", [30, 95, 30], [1, 1, 0, 1]],
      ]) {
        const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" layout="tb" mergeMode="matchTemplate">
      <pageSet>
        <pageArea id="pageId">
          <contentArea x="0pt" w="456pt" h="100pt"/>
          <medium stock="default" short="456pt" long="100pt"/>
        </pageArea>
      </pageSet>
      <subform name="part" layout="tb" w="456pt">
        <overflow target="#pageId"/>
        ${before}
        <subform name="list" layout="tb" w="456pt">
          ${row("caption", 10)}
          <overflow leader="caption"/>
          ${rows.map((h, i) => row(`entry${i}`, h)).join("")}
        </subform>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
        const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
        factory.setFonts([]);
        const pages = await factory.getPages();
        expect(pages.children.map(page => count(page, "caption"))).toEqual(
          expected
        );
      }
    });

    it("should give the para margins to each paragraph", async () => {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
        </pageArea>
      </pageSet>
      <draw name="rich" w="200pt" h="100pt">
        <para spaceBelow="5pt" marginLeft="7pt" textIndent="-2pt"/>
        <value>
          <exData contentType="text/html">
            <body xmlns="http://www.w3.org/1999/xhtml">
              <p>one</p><p style="margin-left:4pt;margin-bottom:0pt">two</p>
            </body>
          </exData>
        </value>
      </draw>
      <draw name="separator" w="200pt" h="100pt">
        <para spaceBelow="5pt"/>
        <value><text>three\u2029four</text></value>
      </draw>
      <draw name="plain" w="200pt" h="100pt">
        <para spaceBelow="5pt"/>
        <value><text>five</text></value>
      </draw>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
      factory.setFonts([]);
      const pages = await factory.getPages();
      const getRich = name =>
        searchHtmlNode(pages, "xfaName", name, true).children[0];
      const getPadding = ({ attributes: { style } }) => [
        style.paddingLeft,
        style.paddingBottom,
      ];

      const rich = getRich("rich");
      expect(getPadding(rich)).toEqual([undefined, undefined]);
      const [one, two] = rich.children.filter(({ name }) => name === "p");
      expect(getPadding(one)).toEqual(["9px", "5px"]);
      // Its own margins win, but it still has the hanging indent.
      expect(getPadding(two)).toEqual(["2px", undefined]);

      const separator = getRich("separator");
      expect(getPadding(separator)).toEqual([undefined, undefined]);
      expect(separator.children.map(getPadding)).toEqual([
        [undefined, "5px"],
        [undefined, "5px"],
      ]);

      expect(getPadding(getRich("plain"))).toEqual([undefined, "5px"]);
    });

    it("should only underline the text which has to be", async () => {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
        </pageArea>
      </pageSet>
      <draw name="mixed" w="200pt" h="100pt">
        <font typeface="FooBar" underline="1"/>
        <value>
          <exData contentType="text/html">
            <body xmlns="http://www.w3.org/1999/xhtml">
              <p>one<span style="text-decoration:none">two</span></p>
              <p style="text-decoration:none">three</p>
            </body>
          </exData>
        </value>
      </draw>
      <draw name="plain" w="200pt" h="100pt">
        <font typeface="FooBar" underline="1"/>
        <value><text>four</text></value>
      </draw>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
      factory.setFonts([]);
      const pages = await factory.getPages();
      const getDecoration = node => node.attributes?.style?.textDecoration;

      const mixed = searchHtmlNode(pages, "xfaName", "mixed", true);
      expect(getDecoration(mixed)).toBeUndefined();
      const decorations = Object.create(null);
      (function walk(node, ancestors) {
        if (node.value?.trim()) {
          // The decoration of an ancestor would also be drawn on the text.
          decorations[node.value] = [getDecoration(node), ...ancestors].filter(
            x => x && x !== "none"
          );
        }
        for (const child of node.children || []) {
          walk(child, [getDecoration(node), ...ancestors]);
        }
      })(mixed, []);
      expect(decorations).toEqual(
        Object.assign(Object.create(null), {
          one: ["underline"],
          two: [],
          three: [],
        })
      );

      const plain = searchHtmlNode(pages, "xfaName", "plain", true);
      expect(getDecoration(plain)).toEqual("underline");
    });

    it("should have an alt attribute from toolTip", async () => {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <draw name="BA-Logo" y="5.928mm" x="128.388mm" w="71.237mm" h="9.528mm">
            <value>
              <image contentType="image/png">iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVQYV2NgYAAAAAMAAWgmWQ0AAAAASUVORK5CYII=</image>
            </value>
            <assist><toolTip>alt text</toolTip></assist>
          </draw>
        </pageArea>
      </pageSet>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));

      expect(await factory.getNumPages()).toEqual(1);

      const pages = await factory.getPages();
      const field = searchHtmlNode(pages, "name", "img");

      expect(field.attributes.alt).toEqual("alt text");
    });

    it("should have a aria heading role and level", async () => {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <draw name="BA-Logo" y="5.928mm" x="128.388mm" w="71.237mm" h="9.528mm">
            <value><text>foo</text></value>
            <assist role="H2"></assist>
          </draw>
        </pageArea>
      </pageSet>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));

      expect(await factory.getNumPages()).toEqual(1);

      const pages = await factory.getPages();
      const page1 = pages.children[0];
      const wrapper = page1.children[0];
      const draw = wrapper.children[0];

      expect(draw.attributes.role).toEqual("heading");
      expect(draw.attributes["aria-level"]).toEqual("2");
    });

    it("should have aria table role", async () => {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <font size="7pt" typeface="FooBar" baselineShift="2pt">
          </font>
        </pageArea>
      </pageSet>
      <subform name="table" mergeMode="matchTemplate" layout="table">
        <subform layout="row" name="row1">
          <assist role="TH"></assist>
          <draw name="header1" y="5.928mm" x="128.388mm" w="71.237mm" h="9.528mm">
            <value><text>Header Col 1</text></value>
          </draw>
          <draw name="header2" y="5.928mm" x="128.388mm" w="71.237mm" h="9.528mm">
            <value><text>Header Col 2</text></value>
          </draw>
        </subform>
        <subform layout="row" name="row2">
          <draw name="cell1" y="5.928mm" x="128.388mm" w="71.237mm" h="9.528mm">
            <value><text>Cell 1</text></value>
          </draw>
          <draw name="cell2" y="5.928mm" x="128.388mm" w="71.237mm" h="9.528mm">
            <value><text>Cell 2</text></value>
          </draw>
        </subform>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
      factory.setFonts([]);

      expect(await factory.getNumPages()).toEqual(1);

      const pages = await factory.getPages();
      const table = searchHtmlNode(
        pages,
        "xfaName",
        "table",
        /* byAttributes */ true
      );
      expect(table.attributes.role).toEqual("table");
      const headerRow = searchHtmlNode(
        pages,
        "xfaName",
        "row1",
        /* byAttributes */ true
      );
      expect(headerRow.attributes.role).toEqual("row");
      const headerCell = searchHtmlNode(
        pages,
        "xfaName",
        "header2",
        /* byAttributes */ true
      );
      expect(headerCell.attributes.role).toEqual("columnheader");
      const row = searchHtmlNode(
        pages,
        "xfaName",
        "row2",
        /* byAttributes */ true
      );
      expect(row.attributes.role).toEqual("row");
      const cell = searchHtmlNode(
        pages,
        "xfaName",
        "cell2",
        /* byAttributes */ true
      );
      expect(cell.attributes.role).toEqual("cell");
    });

    it("should have a maxLength property", async () => {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <field y="1pt" w="11pt" h="22pt" x="2pt">
            <ui>
              <textEdit multiLine="0"/>
            </ui>
            <value>
              <text maxChars="123"/>
            </value>
          </field>
        </pageArea>
      </pageSet>
      <subform name="first">
        <draw w="1pt" h="1pt"><value><text>foo</text></value></draw>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));

      expect(await factory.getNumPages()).toEqual(1);

      const pages = await factory.getPages();
      const field = searchHtmlNode(pages, "name", "input");

      expect(field.attributes.maxLength).toEqual(123);
    });

    it("should have an aria-label property from speak", async () => {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <field y="1pt" w="11pt" h="22pt" x="2pt">
            <assist><speak>Screen Reader</speak></assist>
            <ui>
              <textEdit multiLine="0"/>
            </ui>
            <value>
              <text maxChars="123"/>
            </value>
          </field>
        </pageArea>
      </pageSet>
      <subform name="first">
        <draw w="1pt" h="1pt"><value><text>foo</text></value></draw>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));

      expect(await factory.getNumPages()).toEqual(1);

      const pages = await factory.getPages();
      const field = searchHtmlNode(pages, "name", "input");

      expect(field.attributes["aria-label"]).toEqual("Screen Reader");
    });

    it("should have an aria-label property from toolTip", async () => {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <field y="1pt" w="11pt" h="22pt" x="2pt">
            <assist><toolTip>Screen Reader</toolTip></assist>
            <ui>
              <textEdit multiLine="0"/>
            </ui>
            <value>
              <text maxChars="123"/>
            </value>
          </field>
        </pageArea>
      </pageSet>
      <subform name="first">
        <draw w="1pt" h="1pt"><value><text>foo</text></value></draw>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));

      expect(await factory.getNumPages()).toEqual(1);

      const pages = await factory.getPages();
      const field = searchHtmlNode(pages, "name", "input");

      expect(field.attributes["aria-label"]).toEqual("Screen Reader");
    });

    it("should have an input or textarea", async () => {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="123pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <field y="1pt" w="11pt" h="22pt" x="2pt">
            <ui>
              <textEdit/>
            </ui>
          </field>
          <field y="1pt" w="11pt" h="22pt" x="2pt">
            <ui>
              <textEdit multiLine="1"/>
            </ui>
          </field>
        </pageArea>
      </pageSet>
      <subform name="first">
        <draw w="1pt" h="1pt"><value><text>foo</text></value></draw>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));

      expect(await factory.getNumPages()).toEqual(1);

      const pages = await factory.getPages();
      const field1 = searchHtmlNode(pages, "name", "input");
      expect(field1).not.toBeNull();

      const field2 = searchHtmlNode(pages, "name", "textarea");
      expect(field2).not.toBeNull();
    });
  });

  it("should have an input or textarea", async () => {
    const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="123pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <field y="1pt" w="11pt" h="22pt" x="2pt">
            <ui>
              <textEdit multiLine="1"/>
            </ui>
          </field>
        </pageArea>
      </pageSet>
      <subform name="first">
        <field y="1pt" w="11pt" h="22pt" x="2pt" name="hello">
          <ui>
            <textEdit/>
          </ui>
          <value>
            <integer/>
          </value>
        </field>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
      <toto>
        <first>
          <hello>123
          </hello>
        </first>
      </toto>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
    `;
    const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));

    expect(await factory.getNumPages()).toEqual(1);

    const pages = await factory.getPages();
    const field1 = searchHtmlNode(pages, "name", "input");
    expect(field1).not.toBeNull();
    expect(field1.attributes.value).toEqual("123");
  });

  it("should parse URLs correctly", async () => {
    function getXml(href) {
      return `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <draw name="url" y="5.928mm" x="128.388mm" w="71.237mm" h="9.528mm">
            <value>
              <exData contentType="text/html">
                <body xmlns="http://www.w3.org/1999/xhtml">
                  <a href="${href}">${href}</a>
                </body>
              </exData>
            </value>
          </draw>
        </pageArea>
      </pageSet>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
    }
    let factory, pages, a;

    // A valid, and complete, URL.
    factory = new XFAFactory(
      new Map([["xdp:xdp", getXml("https://www.example.com/")]])
    );
    expect(await factory.getNumPages()).toEqual(1);
    pages = await factory.getPages();
    a = searchHtmlNode(pages, "name", "a");
    expect(a.value).toEqual("https://www.example.com/");
    expect(a.attributes.href).toEqual("https://www.example.com/");

    // A valid, but incomplete, URL.
    factory = new XFAFactory(
      new Map([["xdp:xdp", getXml("www.example.com/")]])
    );
    expect(await factory.getNumPages()).toEqual(1);
    pages = await factory.getPages();
    a = searchHtmlNode(pages, "name", "a");
    expect(a.value).toEqual("www.example.com/");
    expect(a.attributes.href).toEqual("http://www.example.com/");

    // A valid email-address.
    factory = new XFAFactory(
      new Map([["xdp:xdp", getXml("mailto:test@example.com")]])
    );
    expect(await factory.getNumPages()).toEqual(1);
    pages = await factory.getPages();
    a = searchHtmlNode(pages, "name", "a");
    expect(a.value).toEqual("mailto:test@example.com");
    expect(a.attributes.href).toEqual("mailto:test@example.com");

    // Not a valid URL.
    factory = new XFAFactory(new Map([["xdp:xdp", getXml("qwerty/")]]));
    expect(await factory.getNumPages()).toEqual(1);
    pages = await factory.getPages();
    a = searchHtmlNode(pages, "name", "a");
    expect(a.value).toEqual("qwerty/");
    expect(a.attributes.href).toEqual("");
  });

  it("should render a rich text link with an invalid URL", async () => {
    if (isNodeJS) {
      pending("DOM is not supported in Node.js.");
    }
    const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <draw name="url" y="5.928mm" x="128.388mm" w="71.237mm" h="9.528mm">
            <value>
              <exData contentType="text/html">
                <body xmlns="http://www.w3.org/1999/xhtml">
                  <p><a href="javascript:alert(1)">jslink</a> after</p>
                </body>
              </exData>
            </value>
          </draw>
        </pageArea>
      </pageSet>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
    `;
    const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
    expect(await factory.getNumPages()).toEqual(1);
    const pages = await factory.getPages();

    const div = document.createElement("div");
    XfaLayer.render({
      xfaHtml: pages.children[0],
      div,
      linkService: new PDFLinkService(),
      intent: "display",
    });

    const a = div.querySelector("a");
    expect(a.textContent).toEqual("jslink");
    expect(a.hasAttribute("href")).toBeFalse();
    expect(a.parentNode.textContent).toEqual("jslink after");
  });

  describe("stored values", function () {
    beforeEach(function () {
      if (isNodeJS) {
        pending("document.createElement is not supported in Node.js.");
      }
    });

    function render(children, annotationStorage, intent) {
      const div = document.createElement("div");
      XfaLayer.render({
        xfaHtml: { name: "div", attributes: {}, children },
        div,
        annotationStorage,
        linkService: new PDFLinkService(),
        intent,
      });
      return div;
    }

    it("should store all the choices of a list", function () {
      const annotationStorage = new AnnotationStorage();
      const renderList = intent => {
        const options = ["A", "B", "C"].map(value => ({
          name: "option",
          attributes: { value },
          value,
        }));
        // Shown when nothing is selected, see ChoiceList.
        options.unshift({
          name: "option",
          attributes: { hidden: true, selected: true, value: undefined },
          value: " ",
        });
        const list = {
          name: "select",
          attributes: { dataId: "list", multiple: true },
          children: options,
        };
        return render([list], annotationStorage, intent).querySelector(
          "select"
        );
      };

      const select = renderList("display");
      select.options[1].selected = select.options[3].selected = true;
      select.dispatchEvent(new Event("input"));
      expect(annotationStorage.getRawValue("list").value).toEqual(["A", "C"]);

      for (const intent of ["display", "print"]) {
        const selected = Array.from(
          renderList(intent).selectedOptions,
          o => o.value
        );
        expect(selected).withContext(intent).toEqual(["A", "C"]);
      }
    });

    it("should only check the stored radio button of a group", function () {
      const annotationStorage = new AnnotationStorage();
      annotationStorage.setValue("group", { value: "1" });
      for (const intent of ["display", "print"]) {
        const radios = ["1", "2", "3"].map(xfaOn => ({
          name: "input",
          attributes: {
            type: "radio",
            name: "group",
            dataId: "group",
            xfaOn,
            xfaOff: "",
            // The file selects the second one.
            checked: xfaOn === "2" || null,
          },
        }));
        const inputs = render(
          radios,
          annotationStorage,
          intent
        ).querySelectorAll("input");
        expect(Array.from(inputs, input => input.checked))
          .withContext(intent)
          .toEqual([true, false, false]);
      }
    });

    it("should only store the changes of displayed fields", function () {
      for (const [intent, expected] of [
        ["display", "new"],
        ["print", "old"],
      ]) {
        const annotationStorage = new AnnotationStorage();
        for (const name of ["input", "textarea", "select"]) {
          annotationStorage.setValue(name, { value: "old" });
          const div = render(
            [
              {
                name,
                attributes: { dataId: name },
                children: ["old", "new"].map(value => ({
                  name: "option",
                  attributes: { value },
                  value,
                })),
              },
            ],
            annotationStorage,
            intent
          );
          const element = div.querySelector(name);
          element.value = "new";
          element.dispatchEvent(new Event("input"));
          expect(annotationStorage.getRawValue(name).value)
            .withContext(`${name}, ${intent}`)
            .toEqual(expected);
        }
      }
    });
  });

  it("should replace button with an URL by a link", async () => {
    const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="123pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
        </pageArea>
      </pageSet>
      <subform name="first">
        <field y="1pt" w="11pt" h="22pt" x="2pt">
          <ui>
            <button/>
          </ui>
          <event activity="click" name="event__click">
            <script contentType="application/x-javascript">
              app.launchURL("https://github.com/mozilla/pdf.js", true);
            </script>
          </event>
        </field>
        <field y="1pt" w="11pt" h="22pt" x="2pt">
          <ui>
            <button/>
          </ui>
          <event activity="click" name="event__click">
            <script contentType="application/x-javascript">
              xfa.host.gotoURL("https://github.com/allizom/pdf.js");
            </script>
          </event>
        </field>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
    `;
    const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));

    expect(await factory.getNumPages()).toEqual(1);

    const pages = await factory.getPages();
    let a = searchHtmlNode(pages, "name", "a");
    expect(a.attributes.href).toEqual("https://github.com/mozilla/pdf.js");
    expect(a.attributes.newWindow).toBeTrue();

    a = searchHtmlNode(pages, "name", "a", false, [1]);
    expect(a.attributes.href).toEqual("https://github.com/allizom/pdf.js");
    expect(a.attributes.newWindow).toBeFalse();
  });

  it("should take the absolute value of the font size", async () => {
    const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <draw y="1pt" w="11pt" h="22pt" x="2pt">
            <value>
              <text>
                <body xmlns="http://www.w3.org/1999/xhtml">
                  <p style="foo: bar; text-indent:0.5in; line-height:11px;font-size: -14.0pt; bar:foo;tab-stop: left 0.5in;">
                    The first line of this paragraph is indented a half-inch.<br/>
                    Successive lines are not indented.<br/>
                    This is the last line of the paragraph.<br/>
                  </p>
                </body>
              </text>
            </value>
          </draw>
        </pageArea>
      </pageSet>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
    `;
    const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));

    expect(await factory.getNumPages()).toEqual(1);

    const pages = await factory.getPages();
    const p = searchHtmlNode(pages, "name", "p");
    expect(p.attributes.style.fontSize).toEqual("13.86px");
  });

  it("should give the para of a container to its texts", async () => {
    const getText = (tag, text, para = "") =>
      `<${tag}>${para}<value><exData contentType="text/html"><body xmlns="http://www.w3.org/1999/xhtml"><p>${text}</p></body></exData></value></${tag}>`;
    const getForm = hAlign => `
      <pageSet>${createPageArea("page")}</pageSet>
      <subform layout="tb"><para hAlign="${hAlign}" marginLeft="30pt"/>
        <subform layout="tb">
          ${getText("draw", "inherited")}
          ${getText("draw", "own", '<para hAlign="center"/>')}
        </subform>
        <field h="10pt" w="99pt">${getText("caption", "caption")}<ui><textEdit/></ui></field>
        ${getText("draw", "last")}
      </subform>`;
    const factory = createFactory(getForm("right"));
    const pages = await factory.getPages();
    const getStyle = text => {
      const stack = [pages];
      while (stack.length > 0) {
        const node = stack.pop();
        const children = node.children || [];
        if (children.some(x => x.name === "p" && x.value === text)) {
          return node.attributes.style;
        }
        stack.push(...children);
      }
      return null;
    };
    expect(getStyle("inherited").textAlign).toEqual("right");
    expect(getStyle("own").textAlign).toEqual("center");
    expect(getStyle("caption").textAlign).toBeUndefined();
    expect(getStyle("last").textAlign).toEqual("right");
    expect(
      searchHtmlNode(pages, "value", "inherited").attributes.style.paddingLeft
    ).toEqual("30px");
  });

  it("should report the error of a layout", async () => {
    const factory = createFactory("");
    factory.form[$toPages] = () => ({
      next() {
        throw new Error("Invalid layout.");
      },
    });
    await expectAsync(factory.getNumPages()).toBeRejectedWithError(
      "Invalid layout."
    );
  });

  it("should only make one layout at the same time", async () => {
    const factory = createFactory(
      `<pageSet>${createPageArea("page")}</pageSet>${'<draw w="99pt" h="90pt"/>'.repeat(3)}`
    );
    const [before, pages, after] = await Promise.all([
      factory.getNumPages(),
      factory.getPages(),
      factory.getNumPages(),
    ]);
    expect([before, pages.children.length, after]).toEqual([3, 3, 3]);
    expect((await factory.getPages()).children.length).toEqual(3);
  });

  describe("Fonts", function () {
    const createFont = (fontFamily, props = {}) => ({
      name: fontFamily,
      cssFontInfo: { fontFamily, fontWeight: "400", italicAngle: "0" },
      lineHeight: 1.5,
      lineGap: 0.3,
      ...props,
    });
    const getMissingFonts = (template, data) => {
      const factory = createFactory(template, { data });
      return { factory, missing: factory.setFonts([]) };
    };

    it("should load the fonts which come from the data", async () => {
      const { factory, missing } = getMissingFonts(
        `<pageSet>${createPageArea("page")}</pageSet>
        <field name="A"><setProperty ref="$data.root.font" target="font.typeface"/><font typeface="Zed"/><ui><textEdit/></ui></field>`,
        "<root><font>Foo Bar</font></root>"
      );
      expect(missing).toContain("Foo Bar");
      // The font can still be missing.
      expect(await factory.getNumPages()).toEqual(1);
    });

    it("should only load once a font whose name is quoted", function () {
      const { missing } = getMissingFonts(
        `<draw><font typeface="Zed"/></draw><draw><font typeface="'Zed'"/></draw>`
      );
      expect(missing).toEqual(["Zed"]);
    });

    it("should search a font when the fallback one is missing", function () {
      const finder = new FontFinder([]);
      finder.add([], new Set(["Zed"]));
      expect(finder.find("Unknown", false)).toBeNull();
    });

    it("should use the regular font when a style is missing", function () {
      const fontFinder = new FontFinder([createFont("Foo")]);
      const font = {
        typeface: "Foo",
        size: 30,
        [$globalData]: { fontFinder },
      };
      const expected = getMetrics(font);
      expect(expected.lineHeight).toEqual(45);
      expect(getMetrics({ ...font, weight: "bold" })).toEqual(expected);
      expect(
        getMetrics({ ...font, weight: "bold", posture: "italic" })
      ).toEqual(expected);
    });
  });

  it("should parse the measurements", function () {
    for (const [str, expected] of [
      [".5in", 36],
      ["-.5in", -36],
      ["0.5 in", 36],
      ["+2pt", 2],
      ["5.in", 360],
      ["foo", 0],
    ]) {
      expect(getMeasurement(str)).withContext(str).toEqual(expected);
    }
  });

  it("should parse the views without a sign", function () {
    expect(getRelevant("print +print -print")).toEqual([
      { excluded: false, viewname: "print" },
      { excluded: false, viewname: "print" },
      { excluded: true, viewname: "print" },
    ]);
  });

  it("should ignore a class step on a node without that class", async () => {
    // From the field on the page area, "page1[0]" finds the content area,
    // which has no subform property.
    const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea name="master">
          <contentArea name="page1" x="0pt" y="30pt" w="456pt" h="759pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
          <field name="first" x="0pt" y="0pt" w="100pt" h="20pt">
            <ui><textEdit/></ui>
            <traversal>
              <traverse operation="next" ref="page1[0].#subform[0].second[0]"/>
            </traversal>
          </field>
        </pageArea>
      </pageSet>
      <subform name="page1">
        <subform>
          <field name="second" w="100pt" h="20pt">
            <ui><textEdit/></ui>
          </field>
        </subform>
      </subform>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
    `;
    const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
    factory.setFonts([]);

    expect(await factory.getNumPages()).toEqual(1);
  });

  it("should measure b and i elements like the equivalent styles", async () => {
    const draws = {
      regular: "Hello World",
      b: "<b>Hello</b> World",
      boldSpan: `<span style="font-weight:bold">Hello</span> World`,
      i: "<i>Hello</i> World",
      italicSpan: `<span style="font-style:italic">Hello</span> World`,
      bi: "<b><i>Hello</i></b> World",
      boldItalicSpan: `<span style="font-weight:bold;font-style:italic">Hello</span> World`,
      bInSpan: `<span style="font-size:24pt"><b>Hello</b></span><br/>World`,
      boldSpanInSpan: `<span style="font-size:24pt"><span style="font-weight:bold">Hello</span></span><br/>World`,
      bWithStyle: `<b style="font-size:24pt;font-weight:normal">Hello</b>`,
      spanWithStyle: `<span style="font-size:24pt">Hello</span>`,
    };
    const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
        </pageArea>
      </pageSet>
      <subform name="draws" layout="tb">
        ${Object.entries(draws)
          .map(
            ([name, html]) => `
        <draw name="${name}">
          <font typeface="Helvetica" size="12pt"/>
          <value>
            <exData contentType="text/html">
              <body xmlns="http://www.w3.org/1999/xhtml"><p>${html}</p></body>
            </exData>
          </value>
        </draw>`
          )
          .join("")}
      </subform>
    </subform>
  </template>
</xdp:xdp>
    `;
    const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
    // Glyph widths differ per variant, so the selected font shows in the size.
    const makeFont = (name, fontWeight, italicAngle, width) => ({
      name,
      cssFontInfo: { fontFamily: "Helvetica", fontWeight, italicAngle },
      lineHeight: 1.2,
      lineGap: 0.2,
      defaultWidth: width,
      encodeString: str => [str],
      charsToGlyphs: str => Array.from(str, unicode => ({ unicode, width })),
    });
    factory.setFonts([
      makeFont("Helvetica", 400, 0, 500),
      makeFont("Helvetica-Bold", 700, 0, 600),
      makeFont("Helvetica-Oblique", 400, -12, 550),
      makeFont("Helvetica-BoldOblique", 700, -12, 650),
    ]);

    expect(await factory.getNumPages()).toEqual(1);

    const pages = await factory.getPages();
    const container = searchHtmlNode(pages, "xfaName", "draws", true);
    const sizes = new Map(
      container.children.map(({ attributes, children }) => {
        const { width, height } = attributes.style;
        return [children[0].attributes.xfaName, [width, height]];
      })
    );

    expect(sizes.size).toEqual(Object.keys(draws).length);
    expect(sizes.get("b")).not.toEqual(sizes.get("regular"));
    expect(sizes.get("i")).not.toEqual(sizes.get("regular"));
    for (const [element, span] of [
      ["b", "boldSpan"],
      ["i", "italicSpan"],
      ["bi", "boldItalicSpan"],
      ["bInSpan", "boldSpanInSpan"],
      ["bWithStyle", "spanWithStyle"],
    ]) {
      expect(sizes.get(element)).withContext(element).toEqual(sizes.get(span));
    }
  });

  it("should use a page set again once its page areas are used up", async () => {
    const pageSets = [
      // The page set can be used again any number of times.
      "",
      // The page set is used up too, so the layout starts it again.
      `<occur max="1"/>`,
    ];
    for (const pageSetOccur of pageSets) {
      const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        ${pageSetOccur}
        <pageArea>
          <occur max="1"/>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
        </pageArea>
      </pageSet>
      ${["first", "second", "third"]
        .map(
          name => `
      <subform name="${name}">
        <breakBefore targetType="pageArea" startNew="1"/>
        <draw w="1pt" h="1pt"><value><text>${name}</text></value></draw>
      </subform>`
        )
        .join("")}
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
      `;
      const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
      factory.setFonts([]);

      expect(await factory.getNumPages())
        .withContext(pageSetOccur || "no occur")
        .toEqual(3);
    }
  });

  it("should not show the hidden captions", async () => {
    for (const [presence, height, hasCaption, visibility] of [
      ["visible", "15px", true],
      ["invisible", "15px", true, "hidden"],
      ["hidden", "100%", false],
      ["inactive", "100%", false],
    ]) {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <field w="100pt" h="20pt">
          <ui><textEdit/></ui>
          <caption placement="top" reserve="5pt" presence="${presence}">
            <value><text>CAP</text></value>
          </caption>
        </field>`);
      const pages = await factory._createPagesHelper();
      const caption = searchHtmlNode(pages, "class", "xfaCaption", true);
      const input = searchHtmlNode(pages, "name", "input");
      expect(input.attributes.style.height)
        .withContext(presence)
        .toEqual(height);
      if (!hasCaption) {
        expect(caption).withContext(presence).toBeNull();
        continue;
      }
      expect(caption.attributes.style.visibility)
        .withContext(presence)
        .toEqual(visibility);
    }
  });

  it("should guess the user interface of a field", async () => {
    for (const ui of [
      "",
      "<ui/>",
      "<ui><defaultUi/></ui>",
      "<ui><picture>foo</picture></ui>",
    ]) {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <field w="100pt" h="20pt">
          ${ui}<value><text>ABC</text></value>
        </field>`);
      const pages = await factory._createPagesHelper();
      expect(searchHtmlNode(pages, "name", "input").attributes.value)
        .withContext(ui)
        .toEqual("ABC");
    }
  });

  it("should show the password, signature and barcode fields", async () => {
    const getField = ui => `
      <field w="100pt" h="20pt">
        <ui>${ui}</ui>
        <caption reserve="20pt"><value><text>CAP</text></value></caption>
        <value><text>foo</text></value>
      </field>`;
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${["<passwordEdit/>", "<signature/>", '<barcode type="code128"/>'].map(getField).join("")}`);
    const pages = await factory._createPagesHelper();
    const { type, value } = searchHtmlNode(pages, "name", "input").attributes;
    expect([type, value]).toEqual(["password", "foo"]);
    expect(searchHtmlNode(pages, "value", "CAP", false, [2])).not.toBeNull();
  });

  it("should show the radio groups of a page area", async () => {
    const group = `
      <exclGroup>
        <field w="50pt" h="10pt">
          <ui><checkButton/></ui>
          <caption><value><text>RADIO</text></value></caption>
        </field>
      </exclGroup>`;
    const factory = createFactory(`
      <pageSet>${createPageArea("a", [100], group)}</pageSet>
      ${createDraw("foo")}`);
    expect(await getLayout(factory)).toEqual(["a{RADIO | foo}"]);
  });

  it("should use the access and the relevance of the containers", async () => {
    const field = '<field w="50pt" h="10pt"><ui><textEdit/></ui></field>';
    for (const name of ["subform", "exclGroup"]) {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <${name} name="foo" access="nonInteractive" relevant="+print">
          ${field}
        </${name}>
        <${name} name="bar">${field}</${name}>`);
      const pages = await factory._createPagesHelper();
      const getClass = value =>
        searchHtmlNode(pages, "xfaName", value, true).attributes.class;
      const classNames = ["xfaPrintOnly", "xfaNonInteractive"];
      expect(getClass("foo")).toEqual(jasmine.arrayContaining(classNames));
      for (const className of classNames) {
        expect(getClass("bar")).not.toContain(className);
      }
    }
  });

  it("should use the minimum and maximum sizes of a draw", async () => {
    const getSize = async attributes => {
      const factory = createFactory(`
        <pageSet>${createPageArea("a", [1000])}</pageSet>
        <draw ${attributes}><value><text>aaa bbb</text></value></draw>`);
      const pages = await factory._createPagesHelper();
      const { width, height } = searchHtmlNode(
        pages,
        "class",
        "xfaWrapper",
        true
      ).attributes.style;
      return [width, height];
    };
    // Without any font in the pdf, a letter is as wide as the font size.
    expect(await getSize('minW="100pt" minH="80pt"')).toEqual([
      "100px",
      "80px",
    ]);
    expect(await getSize('maxW="50pt"')).toEqual(["30.60px", "22px"]);
  });

  it("should measure the fields with their caption and their border", async () => {
    const getHeights = async (content, attributes = 'w="200pt"') => {
      const factory = createFactory(`
        <pageSet>${createPageArea("a", [1000])}</pageSet>
        <subform layout="table" columnWidths="50pt 350pt">
          <subform layout="row">
            <field ${attributes}>${content}</field>
          </subform>
        </subform>
        <field ${attributes}>${content}</field>`);
      const pages = await factory._createPagesHelper();
      return [3, 4].map(
        nth =>
          searchHtmlNode(pages, "class", "xfaWrapper", true, [nth]).attributes
            .style.height
      );
    };
    const ui = '<ui><textEdit multiLine="1"/></ui>';
    const caption = placement => `
      <caption placement="${placement}" reserve="20pt">
        <value><text>C</text></value>
      </caption>`;
    const value = "<value><text>a\nb\nc\nd\ne</text></value>";

    expect((await getHeights(ui + value))[1]).toEqual("58px");
    expect((await getHeights(ui + caption("left") + value))[1]).toEqual("58px");
    expect((await getHeights(ui + caption("top") + value))[1]).toEqual("68px");
    // The value only has the place left by its caption.
    const words = `${ui}<value><text>${"a ".repeat(60)}b</text></value>`;
    const narrowHeight = (await getHeights(words, 'w="50pt"'))[1];
    for (const [placement, isNarrow] of [
      ["left", true],
      ["right", true],
      ["top", false],
    ]) {
      const [, height] = await getHeights(
        words + caption(placement),
        'w="70pt"'
      );
      expect(height === narrowHeight)
        .withContext(placement)
        .toEqual(isNarrow);
    }
    // In a cell of 50pt.
    expect(
      await getHeights(`${ui}<value><text>aa bb cc</text></value>`)
    ).toEqual(["22px", "10px"]);
    // No place at all for the text in the cell.
    expect(
      await getHeights(
        `${ui}<margin leftInset="50pt"/><value><text>aaaa</text></value>`
      )
    ).toEqual(["10px", "10px"]);
    expect(
      (
        await getHeights(`
        <ui><textEdit><border>
          <edge thickness="10pt"/><edge thickness="0pt"/>
        </border></textEdit></ui>
        <value><text>a</text></value>`)
      )[1]
    ).toEqual("20px");
  });

  it("should use the vertical margins for the height of a row", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${createDraw("foo", 10)}
      <subform layout="row">
        <margin leftInset="60pt" rightInset="60pt"/>
        ${createDraw("bar")}
      </subform>`);
    expect(await getLayout(factory)).toEqual(["a{foo bar}"]);
  });

  it("should compute the width of the automatic columns", async () => {
    // Without any font in the pdf, a letter is as wide as the font size.
    const cell = (text, attributes = "") =>
      `<draw ${attributes}><value><text>${text}</text></value></draw>`;
    const row = (...cells) =>
      `<subform layout="row">${cells.join("")}</subform>`;
    const getWidths = async (attributes, rows) => {
      const factory = createFactory(`
        <pageSet>${createPageArea("a", [1000])}</pageSet>
        <subform name="table" layout="table" ${attributes}>${rows}</subform>`);
      const pages = await factory._createPagesHelper();
      const table = searchHtmlNode(pages, "xfaName", "table", true);
      return table.children.map(wrapper =>
        wrapper.children[0].children.map(({ attributes: { style } }) =>
          Math.round(parseFloat(style.width))
        )
      );
    };

    const rows =
      row(cell("aa"), cell("b"), cell("c")) +
      row(cell("a"), cell("bbbb", 'colSpan="-1"')) +
      row(cell("a", 'presence="hidden"'), cell("aaa"), cell("b"));
    expect(await getWidths("", rows)).toEqual([
      [31, 10, 10],
      [31, 20],
      [31, 10],
    ]);
    expect(await getWidths('columnWidths="-1 100pt"', rows)).toEqual([
      [31, 100, 10],
      [31, 110],
      [31, 100],
    ]);
    expect(await getWidths('columnWidths="50pt 100pt 7pt"', rows)).toEqual([
      [50, 100, 7],
      [50, 107],
      [50, 100],
    ]);
    // The page is 456pt wide.
    expect(
      await getWidths(
        'columnWidths="56pt"',
        row(cell("a"), cell("b".repeat(90)), cell("c".repeat(30)))
      )
    ).toEqual([[56, 300, 100]]);
  });

  it("should move a text to the next line instead of squeezing it", async () => {
    const texts = `
      ${createDraw("foo").replace("50pt", "150pt")}
      <subform layout="tb">
        <draw><value><text>aaaa bbbb cccc</text></value></draw>
      </subform>`;
    const countOnSecondLine = async content => {
      const factory = createFactory(`
        <pageSet>${createPageArea("a", [1000])}</pageSet>
        <subform layout="lr-tb" w="200pt">${content}</subform>`);
      const pages = await factory._createPagesHelper();
      return searchHtmlNode(pages, "class", "xfaDraw,xfaWrapped", true, [1])
        ? searchHtmlNode(pages, "class", "xfaLr", true, [1])?.children.length
        : null;
    };
    expect(await countOnSecondLine(texts)).toEqual(1);
    expect(
      await countOnSecondLine(
        texts.replace("<subform", "<subformSet><subform") + "</subformSet>"
      )
    ).toEqual(1);
  });

  it("should keep the border of a subform which is before a break", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <subform name="foo" layout="tb" w="100pt" h="50pt">
        <border/>
        <breakAfter targetType="pageArea" startNew="1"/>
        ${createDraw("bar")}
      </subform>
      ${createDraw("end")}`);
    const pages = await factory._createPagesHelper();
    expect(pages.children.length).toEqual(2);
    const wrapper = searchHtmlNode(pages, "class", "xfaWrapper", true);
    expect(wrapper.attributes.style.width).toEqual("100px");
    expect(wrapper.attributes.style.height).toEqual("50px");
    expect(
      wrapper.children.map(({ attributes }) => attributes.class[0])
    ).toEqual(["xfaBorder", "xfaSubform"]);
    expect(searchHtmlNode(pages.children[0], "value", "bar")).not.toBeNull();
    expect(searchHtmlNode(pages.children[1], "value", "bar")).toBeNull();
  });

  it("should only decorate the value of a field", async () => {
    const getDecorations = async (font, captionFont) => {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <field w="100pt" h="20pt">
          <ui><textEdit/></ui>
          <font ${font}/>
          <caption>${captionFont}<value><text>CAP</text></value></caption>
        </field>`);
      const pages = await factory._createPagesHelper();
      return ["xfaFont", "xfaTextfield", "xfaCaption"].map(name => {
        const find = node =>
          node.attributes?.class?.includes(name)
            ? node
            : node.children?.map(child => find(child)).find(x => x);
        const { style } = find(pages).attributes;
        return [style.textDecoration, style.textDecorationStyle]
          .filter(x => x)
          .join(" ");
      });
    };

    expect(await getDecorations('underline="1"', "<font/>")).toEqual([
      "",
      "underline",
      "",
    ]);
    expect(await getDecorations('underline="2"', "")).toEqual([
      "",
      "underline double",
      "underline double",
    ]);
    expect(
      await getDecorations('underline="1" lineThrough="2" overline="1"', "")
    ).toEqual(["", ...Array(2).fill("line-through overline underline")]);
  });

  it("should not give the color of a field to a caption with a font", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <field w="100pt" h="20pt">
        <ui><textEdit/></ui>
        <font><fill><color value="255,0,0"/></fill></font>
        <caption><font/><value><text>CAP</text></value></caption>
      </field>`);
    const pages = await factory._createPagesHelper();
    expect(
      searchHtmlNode(pages, "class", "xfaCaption,xfaFont", true)
    ).not.toBeNull();
  });

  it("should start a nested page set again with its parent", async () => {
    const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <pageSet>
        <pageArea name="a">
          <occur max="1"/>
          <contentArea x="0pt" w="456pt" h="789pt"/>
          <medium stock="default" short="456pt" long="789pt"/>
        </pageArea>
        <pageSet>
          <occur max="1"/>
          <pageArea name="b">
            <occur max="1"/>
            <contentArea x="0pt" w="456pt" h="789pt"/>
            <medium stock="default" short="456pt" long="789pt"/>
          </pageArea>
        </pageSet>
      </pageSet>
      ${["first", "second", "third", "fourth"]
        .map(
          name => `
      <subform name="${name}">
        <breakBefore targetType="pageArea" startNew="1"/>
        <draw w="1pt" h="1pt"><value><text>${name}</text></value></draw>
      </subform>`
        )
        .join("")}
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data>
    </xfa:data>
  </xfa:datasets>
</xdp:xdp>
    `;
    const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
    factory.setFonts([]);

    expect(await factory.getNumPages()).toEqual(4);

    const pages = await factory.getPages();
    expect(pages.children.map(page => page.attributes.xfaName)).toEqual([
      "a",
      "b",
      "a",
      "b",
    ]);
  });

  it("should lay out a form whose page areas are all in nested page sets", async () => {
    const factory = createFactory(`
      <pageSet>
        <pageSet>${createPageArea("a")}</pageSet>
        <pageSet>${createPageArea("b")}</pageSet>
      </pageSet>
      <draw w="1pt" h="80pt"><value><text>foo</text></value></draw>
      <draw w="1pt" h="80pt"><value><text>bar</text></value></draw>`);

    expect(await factory.getNumPages()).toEqual(2);
    const pages = await factory.getPages();
    expect(pages.children.map(page => page.attributes.xfaName)).toEqual([
      "a",
      "a",
    ]);
  });

  it("should use the nested page sets after the page areas", async () => {
    const occur = '<occur max="1"/>';
    const factory = createFactory(`
      <pageSet>
        ${createPageArea("a", [20], occur)}
        <pageSet>${occur}${createPageArea("b", [20], occur)}</pageSet>
        <pageSet>${createPageArea("c", [20])}</pageSet>
      </pageSet>
      ${["1", "2", "3", "4"].map(text => createDraw(text)).join("")}`);

    expect(await getLayout(factory)).toEqual(["a{1}", "b{2}", "c{3}", "c{4}"]);
  });

  it("should choose the page areas from the page number", async () => {
    const getPageArea = (name, attributes) =>
      createPageArea(name, [20], "", attributes);
    const draws = ["1", "2", "3"].map(text => createDraw(text)).join("");

    for (const [relation, pageAreas, expected] of [
      [
        "duplexPaginated",
        getPageArea("odd", 'oddOrEven="odd"') +
          getPageArea("blank", 'oddOrEven="even" blankOrNotBlank="blank"') +
          getPageArea("even", 'oddOrEven="even"'),
        ["odd{1}", "even{2}", "odd{3}"],
      ],
      [
        "simplexPaginated",
        getPageArea("rest", 'pagePosition="rest"') +
          getPageArea("first", 'pagePosition="first"'),
        ["first{1}", "rest{2}", "rest{3}"],
      ],
      // Only a nested page set.
      [
        "duplexPaginated",
        `<pageSet><occur max="1"/>
           ${createPageArea("a", [20], '<occur max="1"/>')}
         </pageSet>`,
        ["a{1}", "a{2}", "a{3}"],
      ],
    ]) {
      const factory = createFactory(
        `<pageSet relation="${relation}">${pageAreas}</pageSet>${draws}`
      );
      expect(await getLayout(factory)).toEqual(expected);
    }
  });

  it("should always have a page area", async () => {
    const draws = createDraw("1") + createDraw("2");
    const unused = '<occur min="0" max="0"/>';
    for (const [pageSet, expected] of [
      ["", ["{1 2}"]],
      ["<pageSet/>", ["{1 2}"]],
      [
        `<pageSet>${createPageArea("a", [20], unused)}</pageSet>`,
        ["a{1}", "a{2}"],
      ],
      [
        `<pageSet>
           <pageSet>${createPageArea("a", [20], unused)}</pageSet>
           ${createPageArea("b", [20], '<occur max="1"/>')}
         </pageSet>`,
        ["b{1}", "b{2}"],
      ],
    ]) {
      const factory = createFactory(`${pageSet}${draws}`);
      expect(await getLayout(factory))
        .withContext(pageSet)
        .toEqual(expected);
    }
  });

  it("should support the overflow attributes of a break element", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}${createPageArea("b")}</pageSet>
      <subform layout="tb">
        <break overflowTarget="b"/>
        <draw w="1pt" h="80pt"><value><text>foo</text></value></draw>
        <draw w="1pt" h="80pt"><value><text>bar</text></value></draw>
      </subform>`);

    expect(await factory.getNumPages()).toEqual(2);
  });

  it("should support the overflow leader of a break element", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a", [50])}</pageSet>
      <subform name="head" layout="tb">${createDraw("head", 5)}</subform>
      <subform layout="tb">
        <break overflowLeader="head"/>
        ${["1", "2", "3"].map(text => createDraw(text)).join("")}
      </subform>`);

    expect(await getLayout(factory)).toEqual(["a{head 1 2}", "a{head 3}"]);
  });

  it("should add the overflow trailer to each page but the last one", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a", [50])}</pageSet>
      <subform presence="hidden">
        <subform id="end" layout="tb">${createDraw("end", 10)}</subform>
      </subform>
      <subform layout="tb">
        <overflow trailer="#end"/>
        ${["1", "2", "3", "4", "5"].map(text => createDraw(text)).join("")}
      </subform>`);

    expect(await getLayout(factory)).toEqual([
      "a{1 2 end}",
      "a{3 4 end}",
      "a{5}",
    ]);
  });

  it("should ignore the overflow of an attempt which has been retried", async () => {
    // The subform doesn't fit at the end of the first line but on the second.
    const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" layout="lr-tb">
      <pageSet>${createPageArea("a", [50])}${createPageArea("b", [50])}</pageSet>
      <draw w="400pt" h="20pt"><value><text>1</text></value></draw>
      <subform layout="tb">
        <overflow target="b"/>
        <subform layout="tb" w="100pt">${createDraw("2")}</subform>
      </subform>
      <draw w="400pt" h="20pt"><value><text>3</text></value></draw>
    </subform>
  </template>
</xdp:xdp>`;
    const factory = new XFAFactory(new Map([["xdp:xdp", xml]]));
    factory.setFonts([]);

    expect(await getLayout(factory)).toEqual(["a{1 2}", "a{3}"]);
  });

  it("should break the page with an old break element", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${createDraw("1")}
      <subform layout="tb">
        <break before="pageEven" startNew="1"/>
        ${createDraw("2")}
      </subform>
      <subform layout="tb">
        <break after="pageOdd" startNew="1"/>
        ${createDraw("3")}
      </subform>
      ${createDraw("4")}`);

    expect(await getLayout(factory)).toEqual(["a{1}", "a{2 3}", "a{4}"]);
  });

  it("should go to the next content area without an overflow target", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a", [50, 50])}</pageSet>
      <subform layout="tb">
        <overflow leader="head"/>
        <subform name="head" layout="tb">${createDraw("head", 5)}</subform>
        ${["1", "2", "3", "4"].map(text => createDraw(text)).join("")}
      </subform>`);

    expect(await getLayout(factory)).toEqual(["a{head 1 2 | head 3 4}"]);
  });

  it("should start at the first content area when the target is used up", async () => {
    const getSubform = text => `
      <subform layout="tb">
        <breakBefore targetType="contentArea" target="a.c1" startNew="1"/>
        ${createDraw(text)}
      </subform>`;
    const factory = createFactory(`
      <pageSet>
        ${createPageArea("a", [50, 50], '<occur max="1"/>')}
        ${createPageArea("b")}
      </pageSet>
      ${createDraw("1")}${getSubform("2")}${getSubform("3")}`);

    expect(await getLayout(factory)).toEqual(["a{1 | 2}", "b{3}"]);
  });

  it("should fill rectangles and ellipses with a gradient", async () => {
    const fill =
      '<fill><color value="255,0,0"/><linear><color value="0,0,255"/></linear></fill>';
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <draw w="9pt" h="9pt">
        <value><rectangle>${fill}<corner join="round" radius="2pt"/></rectangle></value>
      </draw>
      <draw w="9pt" h="9pt"><value><arc>${fill}</arc></value></draw>
      <draw w="9pt" h="9pt">
        <value><arc sweepAngle="90">${fill}</arc></value>
      </draw>`);

    const pages = await factory._createPagesHelper();
    for (const [nth, radius] of ["2px", "50%"].entries()) {
      const { attributes, children } = searchHtmlNode(
        pages,
        "name",
        "svg",
        false,
        [nth]
      );
      expect(attributes.style.background).toEqual(
        "linear-gradient(to right, #ff0000, #0000ff)"
      );
      expect(attributes.style.borderRadius).toEqual(radius);
      expect(children[0].attributes.style.fill).toEqual("transparent");
    }
    expect(searchHtmlNode(pages, "name", "path").attributes.style.fill).toEqual(
      "#ff0000"
    );
  });

  it("should draw with the default color when a color has no value", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <draw w="9pt" h="9pt">
        <value><line><edge><color/></edge></line></value>
      </draw>
      <draw w="9pt" h="9pt">
        <value><rectangle>
          <fill><color/><linear><color/></linear></fill>
        </rectangle></value>
      </draw>`);

    const pages = await factory._createPagesHelper();
    expect(
      searchHtmlNode(pages, "name", "line").attributes.style.stroke
    ).toEqual("#000000");
    expect(
      searchHtmlNode(pages, "name", "svg", false, [1]).attributes.style
        .background
    ).toEqual("linear-gradient(to right, #FFFFFF, #000000)");
  });

  it("should draw both directions of a crossed pattern", async () => {
    for (const type of ["crossHatch", "crossDiagonal"]) {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <subform layout="tb" w="9pt" h="9pt">
          <border><fill><pattern type="${type}"/></fill></border>
        </subform>`);

      const pages = await factory._createPagesHelper();
      const { background } = searchHtmlNode(
        pages,
        "class",
        "xfaWrapper",
        true,
        [1]
      ).attributes.style;
      expect(background).toMatch(
        /^repeating-linear-gradient\(.*transparent 5px.*\), repeating-linear-gradient\(.*#FFFFFF 5px.*\)$/
      );
    }
  });

  it("should support a negative rotation", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <draw w="9pt" h="9pt" rotate="-90"/>
      <draw w="9pt" h="9pt" rotate="360"/>`);

    const pages = await factory._createPagesHelper();
    expect(
      [1, 2].map(
        nth =>
          searchHtmlNode(pages, "class", "xfaWrapper", true, [nth]).attributes
            .style.transform
      )
    ).toEqual(["rotate(-270deg)", undefined]);
  });

  it("should convert the tabs and the alignment of a para", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <draw w="90pt" h="9pt">
        <para tabDefault="36pt" hAlign="justifyAll"/>
        <value><text>foo</text></value>
      </draw>`);

    const pages = await factory._createPagesHelper();
    const { tabSize, textAlign, textAlignLast } = searchHtmlNode(
      pages,
      "class",
      "xfaRich",
      true
    ).attributes.style;
    expect([tabSize, textAlign, textAlignLast]).toEqual([
      "36px",
      "justify",
      "justify",
    ]);
  });

  it("should draw the cells of a comb field", async () => {
    const field = (comb, extra = "") => `
      <field w="100pt" h="10pt">
        <ui><textEdit>
          <border hand="right">
            <edge thickness="1pt"><color value="255,0,0"/></edge>
          </border>
          <comb ${comb}/>
        </textEdit></ui>${extra}
      </field>`;
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${field('numberOfCells="7"')}
      ${field("", '<value><text maxChars="14">foo</text></value>')}`);

    const pages = await factory._createPagesHelper();
    for (const [nth, cells] of [7, 14].entries()) {
      const { attributes, children } = searchHtmlNode(
        pages,
        "class",
        "xfaCombContainer",
        true,
        [nth]
      );
      expect(attributes.style.borderColor).toContain("#ff0000");
      expect(attributes.style.backgroundImage).toContain("#ff0000 1px");
      expect(attributes.style.backgroundSize).toContain(`100% / ${cells}`);
      expect(children[0].attributes.maxLength).toEqual(cells);
      expect(children[0].attributes.style.letterSpacing).toEqual(
        `calc(100cqw / ${cells} - 1ch)`
      );
    }
  });

  it("should not draw the cells of a comb without a number or a border", async () => {
    const field = (comb, presence) => `
      <field w="100pt" h="10pt">
        <ui><textEdit>
          <border presence="${presence}"><edge/></border>
          <comb ${comb}/>
        </textEdit></ui>
        <value><text>ABCDEF</text></value>
      </field>`;
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${field("", "visible")}
      ${field('numberOfCells="7"', "hidden")}`);

    const pages = await factory._createPagesHelper();
    const { maxLength, value } = searchHtmlNode(
      pages,
      "name",
      "input"
    ).attributes;
    expect([maxLength, value]).toEqual([undefined, "ABCDEF"]);
    const comb = searchHtmlNode(pages, "class", "xfaCombContainer", true);
    expect(comb.attributes.style.backgroundSize).toContain("100% / 7");
    expect(comb.attributes.style.backgroundImage).toContain(
      "to left, transparent"
    );
  });

  it("should use the default values of a check button for its empty items", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <field w="10pt" h="10pt">
        <ui><checkButton/></ui>
        <items><integer/><decimal/></items>
      </field>`);

    const pages = await factory._createPagesHelper();
    const { xfaOn, xfaOff } = searchHtmlNode(pages, "name", "input").attributes;
    expect([xfaOn, xfaOff]).toEqual(["on", "off"]);
  });

  it("should show the value of a choice list", async () => {
    const getOptions = async (attributes, items, value) => {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <field w="100pt" h="10pt">
          <ui><choiceList ${attributes}/></ui>
          <value>${value}</value>
          ${items}
        </field>`);
      const pages = await factory._createPagesHelper();
      return searchHtmlNode(pages, "name", "select").children.map(
        ({ attributes: { selected, value: saved }, value: displayed }) =>
          `${selected ? "*" : ""}${displayed}=${saved}`
      );
    };
    const texts = "<items><text>A</text><text>B</text><text>C</text></items>";

    expect(
      await getOptions(
        "",
        `<items><text>No</text><text>Yes</text><text>?</text></items>
        <items save="1"><integer>0</integer><integer>1</integer><text/></items>`,
        "<text>0</text>"
      )
    ).toEqual(["*No=0", "Yes=1", "?="]);
    expect(
      await getOptions('open="multiSelect"', texts, "<text>A\nC</text>")
    ).toEqual(["*A=A", "B=B", "*C=C"]);
    expect(
      await getOptions('textEntry="1"', texts, "<text>Other</text>")
    ).toEqual(["*Other=Other", "A=A", "B=B", "C=C"]);
    expect(await getOptions("", texts, "<text/>")).toEqual([
      "* =undefined",
      "A=A",
      "B=B",
      "C=C",
    ]);
  });

  it("should not take a zero for an empty value", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <field w="10pt" h="10pt">
        <ui><checkButton/></ui>
        <value><integer>0</integer></value>
        <items><integer>0</integer><integer>1</integer></items>
      </field>
      <draw><value><integer>0</integer></value></draw>`);

    const pages = await factory._createPagesHelper();
    expect(
      searchHtmlNode(pages, "name", "input").attributes.checked
    ).toBeTrue();
    const draw = searchHtmlNode(pages, "class", "xfaDraw,xfaWrapped", true);
    expect(draw).not.toBeNull();
    const wrappers = [0, 1].map(nth =>
      searchHtmlNode(pages, "class", "xfaWrapper", true, [nth + 1])
    );
    expect(wrappers[1].attributes.style.height).not.toEqual("0px");
  });

  it("should keep the digits of the long numbers", async () => {
    for (const [value, expected] of Object.entries({
      "12345678901234567890": "12345678901234567890",
      "12345678901234567890.00": "12345678901234567890",
      "0.1234567890123456789": "0.1234567890123456789",
      "-0012.500": "-12.5",
      "5.00000000": "5",
      "+100": "100",
      ".5": "0.5",
      "-0.0": "0",
      "1e3": "1000",
      "12 EUR": "12",
      foo: "",
    })) {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <field w="100pt" h="10pt">
          <ui><numericEdit/></ui>
          <value><text>${value}</text></value>
        </field>`);
      const pages = await factory._createPagesHelper();
      expect(searchHtmlNode(pages, "name", "input").attributes.value)
        .withContext(value)
        .toEqual(expected);
    }
  });

  it("should put the lines of a text in a block", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <draw w="100pt" h="50pt">
        <para vAlign="middle"/>
        <value><text>a\nb</text></value>
      </draw>`);
    const pages = await factory._createPagesHelper();
    const { attributes, children } = searchHtmlNode(
      pages,
      "class",
      "xfaRich",
      true
    );
    // A <br> takes a whole line in a flex container.
    expect(attributes.style.display).toEqual("flex");
    expect(children.map(({ name }) => name)).toEqual(["p"]);
    expect(children[0].children.map(({ name }) => name)).toEqual([
      "span",
      "br",
      "span",
      "br",
    ]);
  });

  it("should keep the blank lines of a value", async () => {
    const factory = createFactory(
      `<pageSet>${createPageArea("a")}</pageSet>
      <field name="foo" w="100pt" h="50pt">
        <ui><textEdit multiLine="1"/></ui>
      </field>`,
      { data: "<root><foo>a\n\nb</foo></root>" }
    );
    const pages = await factory._createPagesHelper();
    const { attributes } = searchHtmlNode(pages, "name", "textarea");
    expect(attributes.textContent).toEqual("a\n\nb");
  });

  it("should show the dates and the times as they are written", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${[
        "<date>2026-01-02</date>",
        "<date>1. April 2025 - 11:47</date>",
        "<dateTime> 2026-01-02T10:30:00 </dateTime>",
        "<time>103000</time>",
      ]
        .map(value => `<draw w="100pt" h="10pt"><value>${value}</value></draw>`)
        .join("")}`);
    expect(await getLayout(factory)).toEqual([
      "a{2026-01-02 1. April 2025 - 11:47 2026-01-02T10:30:00 103000}",
    ]);
  });

  it("should show the rich text of the data made of div elements", async () => {
    const field = name => `
      <field name="${name}" w="400pt" minH="10pt">
        <ui><textEdit multiLine="1"/></ui>
        <value><exData contentType="text/html">
          <body xmlns="http://www.w3.org/1999/xhtml"/>
        </exData></value>
      </field>`;
    const factory = createFactory(
      `<pageSet>${createPageArea("a")}</pageSet>
      ${field("letter")}${field("empty")}`,
      {
        data: `<root><letter>
          <div xmlns="http://www.w3.org/1999/xhtml"><div>Hello,</div><div><br/></div><div>Bye</div></div>
        </letter></root>`,
      }
    );

    const pages = await factory._createPagesHelper();
    const [letter, empty] = [0, 1].map(nth =>
      searchHtmlNode(pages, "name", "textarea", false, [nth])
    );
    expect(letter.attributes.textContent).toEqual("Hello,\n\nBye");
    expect(empty.attributes.textContent).toBeUndefined();
  });

  it("should not fail on an unexpected HTML content", async () => {
    const xhtml = 'xmlns="http://www.w3.org/1999/xhtml"';
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${[
        // The only child isn't a body.
        `<html ${xhtml}><p>foo</p></html>`,
        "",
        "<![CDATA[<body]]>",
        // No namespace.
        "<![CDATA[<body><p>bar</p></body>]]>",
      ]
        .map(
          html => `
        <draw>
          <value><exData contentType="text/html">${html}</exData></value>
        </draw>`
        )
        .join("")}
      ${createDraw("end")}`);

    expect(await getLayout(factory)).toEqual(["a{foo end}"]);
  });

  it("should convert the rich text of an annotation", () => {
    const convert = (content, style = "") => {
      const { html, str } = getRichTextAsHtml(
        `<body xmlns="http://www.w3.org/1999/xhtml" style="${style}">${content}</body>`
      );
      return { html, str, style: html.children[0].attributes.style };
    };

    // The text is compared with the one of the annotation.
    expect(convert("<div>a</div><div>b</div>").str).toEqual("a\nb");
    expect(convert("<div><div>a</div></div><div>b</div>").str).toEqual("a\nb");
    expect(convert("<ul><li>a</li><li>b</li></ul><p>c</p>").str).toEqual(
      "a\nb\nc"
    );

    // All the sizes depend on the zoom.
    const content = "<p><span>Hi</span></p>";
    expect(
      convert(content, "font-size:12pt").html.attributes.style.fontSize
    ).toEqual("calc(11.88px * var(--total-scale-factor))");
    expect(
      convert(content, "font:italic 12pt Arial").html.attributes.style.font
    ).toEqual("italic calc(12px * var(--total-scale-factor)) Arial");

    const { style } = convert(
      `<p style="margin:1pt 0 3pt 4pt;line-height:14pt;text-indent:-5pt;page-break-after:always;xfa-font-horizontal-scale:50%;xfa-font-vertical-scale:80%">a</p>`
    );
    const scaled = size => `calc(${size} * var(--total-scale-factor))`;
    expect({ ...style }).toEqual({
      margin: `${scaled("1px")} 0px ${scaled("3px")} ${scaled("4px")}`,
      lineHeight: scaled("14px"),
      textIndent: scaled("-5px"),
      paddingLeft: scaled("5px"),
      transform: "scaleX(0.50) scaleY(0.80)",
    });

    const { children } = convert("<p>a</p><p/><p>b</p>").html;
    expect(children.length).toEqual(3);
    expect(children[1].children).toEqual([{ name: "br" }]);
  });

  it("should put a space between two lines of a rich text", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <draw w="100pt" h="20pt">
        <value><exData contentType="text/html">
          <body xmlns="http://www.w3.org/1999/xhtml"><p>
first
second
</p></body>
        </exData></value>
      </draw>`);
    expect(await getLayout(factory)).toEqual(["a{first second}"]);
  });

  it("should measure the texts as they are drawn", async () => {
    const width = 500;
    const createFont = (fontFamily, fontWeight = "400") => ({
      name: fontFamily,
      cssFontInfo: { fontFamily, fontWeight, italicAngle: "0" },
      lineHeight: 1.2,
      lineGap: 0.2,
      defaultWidth: width,
      encodeString: str => [str],
      charsToGlyphs: str => Array.from(str, unicode => ({ width, unicode })),
    });
    const getSize = async (content, attributes = "") => {
      const factory = createFactory(`
        <pageSet>${createPageArea("a", [1000])}</pageSet>
        <draw name="foo" ${attributes}>${content}</draw>`);
      factory.setFonts([createFont("Foo")]);
      const pages = await factory._createPagesHelper();
      const { width: w, height: h } = searchHtmlNode(
        pages,
        "class",
        "xfaWrapper",
        true
      ).attributes.style;
      return [parseFloat(w), parseFloat(h)];
    };
    const getHeight = async (...args) => (await getSize(...args))[1];
    const text = str => `<value><text>${str}</text></value>`;
    const rich = str =>
      `<value><exData contentType="text/html">
        <body xmlns="http://www.w3.org/1999/xhtml">${str}</body>
      </exData></value>`;

    // The first line is 10px high, and the others 12px.
    expect(await getHeight(text("a\nb"))).toEqual(22);
    expect(await getHeight(text("a\n\n\n\nb"))).toEqual(58);
    expect(await getHeight(text("a\u2028b"))).toEqual(22);
    expect(await getHeight(rich("<p>a</p><p>b</p>"))).toEqual(22);
    expect(await getHeight(rich("<p>a<br/></p><p><br/></p><p>b</p>"))).toEqual(
      34
    );
    expect(
      await getHeight(rich("<div><div>a</div></div><div>b</div>"))
    ).toEqual(22);

    // The typeface only has a regular font, or isn't in the pdf.
    for (const typeface of ["Foo", "Bar"]) {
      expect(
        await getHeight(
          `<font typeface="${typeface}" size="24pt" weight="bold"/>${text("a")}`
        )
      ).toEqual(24);
    }

    // The margins of the paragraphs.
    const para = attributes => `<para ${attributes}/>`;
    expect(
      await getHeight(para('spaceAbove="20pt" spaceBelow="5pt"') + text("a"))
    ).toEqual(35);
    expect(
      await getHeight(para('spaceAbove="20pt"') + text("a\u2029b"))
    ).toEqual(62);
    const margins = para('marginLeft="60pt" marginRight="10pt"');
    for (const value of [text("aaaa bbbb"), rich("<p>aaaa bbbb</p>")]) {
      expect(await getHeight(margins + value, 'w="120pt"')).toEqual(10);
      expect(await getHeight(margins + value, 'w="100pt"')).toEqual(22);
      expect((await getSize(margins + value))[0]).toBeGreaterThan(115);
    }

    expect(
      await getSize(rich('<p style="margin:1pt 20pt 3pt 40pt">aaaa</p>'))
    ).toEqual([81.6, 14]);
    expect(await getHeight(rich("<ul><li>a</li><li>b</li></ul>"))).toEqual(22);

    expect(
      await getSize(
        rich(
          '<p style="letter-spacing:5pt"><span style="letter-spacing:0">aa</span></p>'
        )
      )
    ).toEqual([10.2, 10]);
  });

  it("should ignore the font sizes and line heights without a length", async () => {
    const getStyle = async css => {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <draw w="50pt" h="20pt">
          <value>
            <exData contentType="text/html">
              <body xmlns="http://www.w3.org/1999/xhtml">
                <p style="${css}">foo</p>
              </body>
            </exData>
          </value>
        </draw>`);
      const pages = await factory._createPagesHelper();
      return searchHtmlNode(pages, "name", "p").attributes.style;
    };

    for (const css of [
      "line-height:normal",
      "line-height:1.5",
      "font-size:80%",
      "font-size:small",
    ]) {
      const { lineHeight, fontSize } = await getStyle(css);
      expect([lineHeight, fontSize])
        .withContext(css)
        .toEqual([undefined, undefined]);
    }
    const style = await getStyle("line-height:12pt;font-size:10pt");
    expect(style.lineHeight).toEqual("12px");
    expect(style.fontSize).toContain("9.90px");
  });

  it("should show the fields embedded in a rich text", async () => {
    const factory = createFactory(
      `<pageSet>${createPageArea("a")}</pageSet>
      <subform name="person" layout="tb">
        <occur min="0" max="-1"/>
        <field name="name" id="floating1" presence="hidden">
          <ui><textEdit/></ui>
        </field>
        <field name="age" id="floating2" presence="hidden">
          <ui><numericEdit/></ui>
        </field>
        <draw w="400pt" minH="10pt">
          <value><exData contentType="text/html">
            <body xmlns="http://www.w3.org/1999/xhtml" xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><div><p>Hi <span xfa:embedType="uri" xfa:embedMode="raw" xfa:embed="#floating1"/> (<span xfa:embed="#floating2"/><span xfa:embed="#unknown"/>)</p></div></body>
          </exData></value>
        </draw>
      </subform>`,
      {
        data: `<root>
          <person><name>Bruce</name><age>42.000</age></person>
          <person><name>Alice</name><age>12345678901234567890.50</age></person>
        </root>`,
      }
    );

    const pages = await factory._createPagesHelper();
    const getText = ({ value = "", children = [] }) =>
      value + children.map(getText).join("");
    expect(
      [0, 1].map(nth =>
        getText(searchHtmlNode(pages, "name", "p", false, [nth]))
      )
    ).toEqual(["Hi Bruce (42)", "Hi Alice (12345678901234567890.5)"]);
  });

  it("should keep all the digits of the default numbers", async () => {
    const number = "12345678901234567890";
    for (const [name, value, expected] of [
      ["decimal", `${number}.120`, `${number}.12`],
      ["float", `-${number}.0`, `-${number}`],
      ["float", "+1.50", "1.5"],
      ["integer", number, number],
      ["integer", "007.5", "7"],
      ["integer", "0", "0"],
      ["decimal", "abc", undefined],
    ]) {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <field w="100pt" h="10pt">
          <ui><textEdit/></ui><value><${name}>${value}</${name}></value>
        </field>`);
      const pages = await factory._createPagesHelper();
      expect(searchHtmlNode(pages, "name", "input").attributes.value)
        .withContext(value)
        .toEqual(expected);
    }
  });

  it("should go to the page area targeted by a break", async () => {
    const draw = '<draw w="1pt" h="1pt"><value><text>foo</text></value></draw>';
    const factory = createFactory(`
      <pageSet>${["a", "b"].map(name => createPageArea(name)).join("")}</pageSet>
      ${draw}
      <subform name="b">
        <breakBefore targetType="pageArea" target="b"/>
        ${draw}
      </subform>
      <subform>
        <pageSet>${createPageArea("c")}</pageSet>
        <breakBefore targetType="pageArea" startNew="1"/>
        ${draw}
      </subform>
      <subform>
        <breakBefore targetType="pageArea" startNew="1"/>
        ${draw}
      </subform>`);

    const pages = await factory._createPagesHelper();
    expect(pages.children.map(page => page.attributes.xfaName)).toEqual([
      "a",
      "b",
      "c",
      "c",
    ]);
  });

  it("should put the leader and trailer of a break in the content areas", async () => {
    for (const [presence, expected] of [
      ["visible", ["a{1 end | start 2}", "a{3 end | }", "a{start 4 | }"]],
      ["hidden", ["a{1 | 2 3}", "a{4 | }"]],
    ]) {
      const getExtraNode = name => `
        <subform name="${name}" id="${name}" layout="tb" presence="${presence}">
          ${createDraw(name, 25)}
        </subform>`;
      const pageBreak = 'leader="#start" trailer="#end" startNew="1"';
      const factory = createFactory(`
        <pageSet>${createPageArea("a", [50, 50])}</pageSet>
        <subform presence="hidden">
          ${getExtraNode("start")}${getExtraNode("end")}
        </subform>
        ${createDraw("1")}
        <subform layout="tb">
          <breakBefore targetType="contentArea" ${pageBreak}/>
          ${createDraw("2")}${createDraw("3")}
        </subform>
        <subform layout="tb">
          <breakBefore targetType="pageArea" ${pageBreak}/>
          ${createDraw("4")}
        </subform>`);

      expect(await getLayout(factory))
        .withContext(presence)
        .toEqual(expected);
    }
  });

  it("should break the page after an empty subform", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${createDraw("1")}
      <subform><breakAfter targetType="pageArea" startNew="1"/></subform>
      ${createDraw("2")}`);

    expect(await getLayout(factory)).toEqual(["a{1}", "a{2}"]);
  });

  it("should go on with the page area after the targeted one", async () => {
    const pageAreas = ["a", "b", "c"]
      .map(name => createPageArea(name, [20], '<occur max="1"/>'))
      .join("");
    const getSubform = target => `
      <subform layout="tb">
        <breakBefore targetType="pageArea" startNew="1" ${target}/>
        ${createDraw("2")}${createDraw("3")}
      </subform>`;

    for (const [content, expected] of [
      // Skip a page area.
      [createDraw("1") + getSubform('target="c"'), ["a{1}", "c{2}", "d{3}"]],
      // The first page is empty, so its page area isn't used.
      [getSubform('target="a"'), ["a{2}", "b{3}"]],
      [getSubform(""), ["a{2}", "b{3}"]],
      // In a nested page set.
      [createDraw("1") + getSubform('target="e"'), ["a{1}", "e{2}", "e{3}"]],
    ]) {
      const factory = createFactory(`
        <pageSet>
          ${pageAreas}
          <pageSet>${createPageArea("d", [20])}</pageSet>
          <pageSet>${createPageArea("e", [20])}</pageSet>
        </pageSet>
        ${content}`);
      expect(await getLayout(factory)).toEqual(expected);
    }
  });

  it("should find the bound nodes by their id", async () => {
    const factory = createFactory(
      `
      <pageSet>
        <pageArea name="a">
          <contentArea id="c1" w="456pt" h="50pt"/>
          <contentArea id="c2" w="456pt" h="50pt"/>
          <medium stock="default" short="456pt" long="100pt"/>
        </pageArea>
      </pageSet>
      <subform name="list" layout="tb">
        <occur max="-1"/>
        <overflow leader="#head"/>
        <subform name="head" id="head" layout="tb">
          <field name="title" w="50pt" h="10pt"><ui><textEdit/></ui></field>
        </subform>
        ${createDraw("x")}${createDraw("y")}
        <subform layout="tb">
          <breakBefore targetType="contentArea" target="#c2"/>
          ${createDraw("z")}
        </subform>
      </subform>`,
      {
        data: `
          <root>
            <list><head><title>foo</title></head></list>
            <list><head><title>bar</title></head></list>
          </root>`,
      }
    );

    expect(await getLayout(factory)).toEqual([
      "a{foo x y | z bar x}",
      "a{bar y | z}",
    ]);
  });

  it("should not change the page when a text sticks out of its parent", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <draw w="1pt" h="10pt"><value><text>foo</text></value></draw>
      <subform w="50pt" h="20pt">
        <draw y="10pt" w="1pt" h="20pt"><value><text>bar</text></value></draw>
      </subform>`);

    expect(await factory.getNumPages()).toEqual(1);
  });

  it("should fill in white when there is no color", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${[
        "<border><fill/>",
        '<border presence="hidden"><fill/>',
        "<border><fill><linear/></fill>",
      ]
        .map(
          border => `
        <subform name="foo" w="50pt" h="20pt">${border}</border>
          <draw w="1pt" h="1pt"><value><text>bar</text></value></draw>
        </subform>`
        )
        .join("")}`);

    const pages = await factory._createPagesHelper();
    const colors = [0, 1, 2].map(
      nth =>
        searchHtmlNode(pages, "xfaName", "foo", true, [nth]).attributes.style
          .backgroundColor
    );
    expect(colors).toEqual(["white", undefined, undefined]);
  });

  it("should fill with a stipple", async () => {
    const getFill = fill => `
      <subform name="foo" w="50pt" h="20pt">
        <border><fill>${fill}</fill></border>
      </subform>`;
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${getFill('<color value="1,2,3"/><stipple rate="50"><color value="9,8,7"/></stipple>')}
      ${getFill('<stipple rate="50"/>')}`);

    const pages = await factory._createPagesHelper();
    const colors = [0, 1].map(
      nth =>
        searchHtmlNode(pages, "xfaName", "foo", true, [nth]).attributes.style[
          "background-color"
        ]
    );
    expect(colors).toEqual(["#050505", "#808080"]);
  });

  async function getValues(factory) {
    const pages = await factory._createPagesHelper();
    const values = [];
    const walk = ({ attributes, children = [] }) => {
      if (attributes?.value !== undefined) {
        values.push(attributes.value);
      }
      children.forEach(walk);
    };
    walk(pages);
    return values.join(" ");
  }

  function createField(name, extra = "") {
    return `
      <field name="${name}" w="10pt" h="1pt">
        <ui><textEdit/></ui>${extra}
      </field>`;
  }

  it("should repeat a subform set as long as there is some data", async () => {
    const data = `<root>${["b1", "c1", "c2", "a1", "a2", "b2"]
      .map(x => `<${x[0]}><value>${x}</value></${x[0]}>`)
      .join("")}</root>`;
    const getTemplate = (relation, max) => `
      <pageSet>${createPageArea("a")}</pageSet>
      <subformSet>
        <occur min="0" max="-1"/>
        <subform name="start" layout="tb">
          <bind match="none"/>
          ${createField("x", '<bind match="none"/><value><text>|</text></value>')}
        </subform>
        <subformSet relation="${relation}">
          ${["a", "b", "c"]
            .map(
              name => `
            <subform name="${name}" layout="tb">
              <occur min="0" ${max}/>${createField("value")}
            </subform>`
            )
            .join("")}
        </subformSet>
      </subformSet>`;

    for (const [relation, max, expected] of [
      ["ordered", 'max="-1"', "| a1 a2 b1 b2 c1 c2"],
      ["ordered", "", "| a1 b1 c1 | a2 b2 c2"],
      ["choice", 'max="-1"', "| b1 b2 | c1 c2 | a1 a2"],
      ["choice", "", "| b1 | c1 | c2 | a1 | a2 | b2"],
    ]) {
      const factory = createFactory(getTemplate(relation, max), { data });
      expect(await getValues(factory)).toEqual(expected);
    }
  });

  it("should support the breaks and the overflow of a subform set", async () => {
    const subforms = ["1", "2", "3", "4"]
      .map(text => `<subform layout="tb">${createDraw(text)}</subform>`)
      .join("");
    const pageBreak = 'targetType="pageArea" startNew="1"';

    for (const [content, expected] of [
      [
        `<breakBefore ${pageBreak}/><breakAfter ${pageBreak}/>
         <subform presence="hidden"/>${subforms}`,
        ["a{x}", "a{1 2 3 4}", "a{y}"],
      ],
      [
        `<break before="pageArea" after="pageArea" startNew="1"/>${subforms}`,
        ["a{x}", "a{1 2 3 4}", "a{y}"],
      ],
      [
        `<overflow leader="#start" trailer="#end"/>${subforms}`,
        ["a{x 1 2 3 end}", "a{start 4 y}"],
      ],
      // The first subform is moved as a whole: the set isn't split.
      [
        `<overflow leader="#start"/>
         <subform layout="position">${createDraw("1", 90)}</subform>`,
        ["a{x}", "a{1}", "a{y}"],
      ],
    ]) {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <subform presence="hidden">
          <subform id="start" layout="tb">${createDraw("start", 10)}</subform>
          <subform id="end" layout="tb">${createDraw("end", 10)}</subform>
        </subform>
        ${createDraw("x")}
        <subformSet>${content}</subformSet>
        ${createDraw("y")}`);

      expect(await getLayout(factory))
        .withContext(content)
        .toEqual(expected);
    }
  });

  it("should repeat an unbound subform whose fields are bound", async () => {
    const bind = ref => `<bind match="dataRef" ref="${ref}"/>`;
    const factory = createFactory(
      `<pageSet>${createPageArea("a")}</pageSet>
      <subform name="item" layout="tb">
        <occur max="-1"/>
        <bind match="none"/>
        ${createField("name", bind("$.item[*].name"))}
        ${createField("item", bind("$.item[*]"))}
        ${createField("missing", bind("$.missing"))}
      </subform>`,
      { data: `<root><item name="a">1</item><item name="b">2</item></root>` }
    );

    expect(await getValues(factory)).toEqual("a 1 b 2");
  });

  it("should put an area on the next line when it's too wide", async () => {
    const area = `
      <area>${["0pt", "100pt"]
        .map(
          x =>
            `<draw x="${x}" w="100pt" h="10pt"><value><text>a</text></value></draw>`
        )
        .join("")}</area>`;
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <subform name="foo" layout="lr-tb" w="450pt">${area.repeat(5)}</subform>`);

    const pages = await factory._createPagesHelper();
    const foo = searchHtmlNode(pages, "xfaName", "foo", true);
    expect(foo.children.map(line => line.children.length)).toEqual([2, 2, 1]);
  });

  it("should put an area on the next page when it's too high", async () => {
    // The last one doesn't fit any page.
    const areas = ["0pt", "50pt", "50pt", "200pt"].map(
      y => `
      <area>${["0pt", y]
        .map(
          v =>
            `<draw y="${v}" w="10pt" h="10pt"><value><text>a</text></value></draw>`
        )
        .join("")}</area>`
    );
    for (const layout of ["tb", "lr-tb"]) {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        <subform layout="${layout}" w="15pt">${areas.join("")}</subform>`);
      expect(await factory.getNumPages()).toEqual(3);
    }
  });

  it("should split an area at a page break", async () => {
    const pageBreak = 'targetType="pageArea" startNew="1"';
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <area>
        ${createDraw("1")}
        <subform layout="tb"><breakAfter ${pageBreak}/>${createDraw("2")}</subform>
        ${createDraw("3")}
        <subform layout="tb"><breakBefore ${pageBreak}/>${createDraw("4")}</subform>
      </area>
      ${createDraw("5")}`);

    expect(await getLayout(factory)).toEqual(["a{1 2}", "a{3}", "a{4 5}"]);
  });

  it("should lay out a row which isn't in a table", async () => {
    const row = `<subform layout="row">${createDraw("foo")}</subform>`;
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <area>${row}</area>
      ${row}`);

    expect(await getLayout(factory)).toEqual(["a{foo foo}"]);
  });

  it("should align the content of a subform vertically", async () => {
    const values = ["middle", "bottom", "top"];
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${values
        .map(
          vAlign => `
        <subform name="${vAlign}" layout="tb" w="50pt" h="20pt">
          <para vAlign="${vAlign}"/>
          <draw w="1pt" h="1pt"><value><text>foo</text></value></draw>
        </subform>`
        )
        .join("")}`);

    const pages = await factory._createPagesHelper();
    expect(
      values.map(
        name =>
          searchHtmlNode(pages, "xfaName", name, true).attributes.style
            .justifyContent
      )
    ).toEqual(["safe center", "safe end", undefined]);
  });

  it("should align the content of a subform between its margins", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      ${["tb", "rl-tb"]
        .map(
          layout => `
          <subform name="${layout}" layout="${layout}" h="50pt">
            <margin leftInset="30pt" rightInset="10pt" topInset="5pt" bottomInset="2pt"/>
            <para vAlign="bottom"/>
            <draw w="1pt" h="1pt"><value><text>foo</text></value></draw>
          </subform>`
        )
        .join("")}`);

    const pages = await factory._createPagesHelper();
    const getStyle = name =>
      searchHtmlNode(pages, "xfaName", name, true).attributes.style;
    expect(getStyle("tb").width).toEqual("calc(100% - 40px)");
    expect(getStyle("tb").height).toEqual("calc(100% - 7px)");
    expect(getStyle("rl-tb").width).toEqual("calc(100% - 40px)");
  });

  it("should lay out a subform whose only margin is the one of its border", async () => {
    const border = '<border><margin leftInset="2pt"/></border>';
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <subform layout="tb" w="100pt">${border}${createDraw("foo")}</subform>
      <exclGroup layout="tb" w="100pt">${border}</exclGroup>`);

    expect(await getLayout(factory)).toEqual(["a{foo}"]);
  });

  it("should validate a text with a picture", async () => {
    const getPattern = async validate => {
      const factory = createFactory(`
        <pageSet>${createPageArea("a")}</pageSet>
        ${createField("foo", validate)}`);
      const pages = await factory._createPagesHelper();
      return searchHtmlNode(pages, "name", "input").attributes;
    };

    const { pattern, xfaMessage } = await getPattern(`
      <validate>
        <message>
          <text name="nullTest">Empty</text>
          <text name="formatTest">Wrong</text>
        </message>
        <picture>text{'(9)' 99-AXO}|99999</picture>
      </validate>`);
    expect(xfaMessage).toEqual("Wrong");
    const regExp = new RegExp(`^(?:${pattern})$`, "v");
    for (const text of ["(9) 12-é;7", "12345"]) {
      expect(regExp.test(text)).toBeTrue();
    }
    for (const text of ["", "1234", "123456", "(8) 12-é;7", "(9) 12-1;7"]) {
      expect(regExp.test(text)).toBeFalse();
    }

    expect(
      (
        await getPattern(
          "<validate><picture>text{9'|'9}|99</picture></validate>"
        )
      ).pattern
    ).toEqual("\\d\\|\\d|\\d\\d");

    for (const validate of [
      "",
      "<validate><picture>date{YYYY-MM-DD}</picture></validate>",
      "<validate><picture>99|num{zz9}</picture></validate>",
      '<validate formatTest="disabled"><picture>99</picture></validate>',
    ]) {
      expect((await getPattern(validate)).pattern).toBeUndefined();
    }
  });

  it("should show some data in the fields of the pages", async () => {
    const factory = createFactory(
      `<pageSet>
        <pageArea>
          <contentArea w="456pt" h="100pt"/>
          <medium stock="default" short="456pt" long="100pt"/>
          ${createField("a", '<bind match="global"/>')}
          ${createField("x", '<bind match="dataRef" ref="$.sub.b"/>')}
          ${createField("b", '<bind match="none"/>')}
        </pageArea>
      </pageSet>
      <subform name="sub" layout="tb">${createField("b")}</subform>`,
      { data: `<root><a>1</a><sub><b>2</b></sub></root>` }
    );

    expect(await getValues(factory)).toEqual("1 2 2");
  });

  it("should convert the TIFF images", () => {
    // A little-endian file with one row per strip.
    const createTiff = (tags, ...strips) => {
      const start = 200;
      tags = { ...tags, 257: strips.length, 278: 1 };
      const entries = Object.entries(tags);
      const bytes = new Uint8Array(start + strips.flat().length);
      const view = new DataView(bytes.buffer);
      view.setUint32(0, 0x49492a00);
      view.setUint32(4, 8, true);
      view.setUint16(8, entries.length + 1, true);
      let pos = 10;
      const addTag = (tag, type, count, value) => {
        view.setUint16(pos, tag, true);
        view.setUint16(pos + 2, type, true);
        view.setUint32(pos + 4, count, true);
        view.setUint32(pos + 8, value, true);
        pos += 12;
      };
      for (const [tag, value] of entries) {
        addTag(+tag, 3, 1, value);
      }
      addTag(273, 4, strips.length, strips.length > 1 ? 180 : start);
      let offset = start;
      for (const [i, strip] of strips.entries()) {
        view.setUint32(180 + 4 * i, offset, true);
        bytes.set(strip, offset);
        offset += strip.length;
      }
      return bytes;
    };
    const getRows = tiff => {
      const bmp = convertTiffToBmp(tiff);
      const view = new DataView(bmp.buffer);
      expect(view.getUint32(2, true)).toEqual(bmp.length);
      const start = view.getUint32(10, true);
      const width = view.getInt32(18, true);
      const bits = view.getUint16(28, true);
      const rowSize = Math.ceil((width * bits) / 32) * 4;
      return Array.from({ length: -view.getInt32(22, true) }, (_, y) => {
        const row = bmp.subarray(start + y * rowSize).slice(0, rowSize);
        if (bits === 24) {
          return Array.from(row.subarray(0, 3 * width));
        }
        return Array.from({ length: width }, (__, x) => {
          const color =
            bits === 8 ? row[x] : (row[x >> 3] >> (7 - (x & 7))) & 1;
          return Array.from(bmp.subarray(54 + 4 * color, 57 + 4 * color));
        }).flat();
      });
    };

    const [W, B] = [
      [255, 255, 255],
      [0, 0, 0],
    ];
    // Black and white.
    expect(
      getRows(createTiff({ 256: 9, 262: 0 }, [0x40, 0x80], [0, 0]))
    ).toEqual([
      [W, B, W, W, W, W, W, W, B].flat(),
      [W, W, W, W, W, W, W, W, W].flat(),
    ]);
    // The first pixel is in the lowest bit.
    expect(getRows(createTiff({ 256: 9, 262: 1, 266: 2 }, [2, 1]))).toEqual([
      [B, W, B, B, B, B, B, B, W].flat(),
    ]);
    // Gray with an extra sample.
    expect(
      getRows(createTiff({ 256: 2, 258: 8, 262: 0, 277: 2 }, [1, 9, 2, 9]))
    ).toEqual([[254, 254, 254, 253, 253, 253]]);
    // Gray, PackBits.
    expect(
      getRows(createTiff({ 256: 3, 258: 8, 259: 32773, 262: 1 }, [254, 7]))
    ).toEqual([[7, 7, 7, 7, 7, 7, 7, 7, 7]]);
    // RGB, LZW with a predictor: 256, 1, 2, 3, 1, 1, 1, 257 on 9 bits each.
    const codes = [256, 1, 2, 3, 1, 1, 1, 257]
      .map(code => code.toString(2).padStart(9, "0"))
      .join("");
    const lzw = codes.match(/.{8}/g).map(byte => parseInt(byte, 2));
    expect(
      getRows(
        createTiff({ 256: 2, 258: 8, 259: 5, 262: 2, 277: 3, 317: 2 }, lzw)
      )
    ).toEqual([[3, 2, 1, 4, 3, 2]]);
    // JPEG compression.
    expect(convertTiffToBmp(createTiff({ 256: 1, 259: 7 }, [0]))).toBeNull();
    // Too large for its data.
    expect(
      convertTiffToBmp(
        createTiff({ 256: 65000, 258: 8, 262: 2, 277: 3 }, ...Array(5).fill([]))
      )
    ).toBeNull();
  });

  it("should only create one url for the image of a page area", async () => {
    // One black pixel.
    const tag = (id, value) =>
      String.fromCharCode(id & 0xff, id >> 8, 3, 0, 1, 0, 0, 0, value, 0, 0, 0);
    const tiff = btoa(
      `II*\0\x08\0\0\0\x03\0${tag(256, 1)}${tag(257, 1)}${tag(273, 0)}`
    );
    const gif = btoa("GIF87a....");
    const getImage = (data, contentType = "") => `
      <draw w="9pt" h="9pt">
        <value><image contentType="${contentType}">${data}</image></value>
      </draw>`;
    const factory = createFactory(`
      <pageSet>
        ${createPageArea(
          "a",
          [20],
          getImage(gif) + getImage(tiff, "application/octet-stream")
        )}
      </pageSet>
      ${createDraw("foo")}${createDraw("bar")}`);

    const types = [];
    spyOn(URL, "createObjectURL").and.callFake(
      ({ type }) => `blob:${types.push(type)}`
    );
    const pages = await factory._createPagesHelper();
    expect(pages.children.length).toEqual(2);
    expect(types).toEqual(["image/gif", "image/bmp"]);
    expect(
      [0, 1, 2, 3].map(
        nth => searchHtmlNode(pages, "name", "img", false, [nth]).attributes.src
      )
    ).toEqual(["blob:1", "blob:2", "blob:1", "blob:2"]);
  });

  it("should not fail on the images it cannot show", async () => {
    const getValue = content =>
      `<value><image contentType="image/png">${content}</image></value>`;
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <draw w="50pt" h="20pt">${getValue("!!!!")}</draw>
      <field w="10pt" h="10pt">
        <ui><textEdit/></ui>
        ${getValue("AAAA")}
      </field>
      ${createDraw("foo")}`);

    expect(await getLayout(factory)).toEqual(["a{foo}"]);
  });

  it("should show the image of a field with a link", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <field w="10pt" h="10pt">
        <ui><imageEdit/></ui>
        <value><image contentType="image/png">AAAA</image></value>
      </field>`);

    const pages = await factory._createPagesHelper();
    expect(searchHtmlNode(pages, "name", "img")).not.toBeNull();
  });

  it("should show the image of a field without an ui", async () => {
    const factory = createFactory(`
      <pageSet>${createPageArea("a")}</pageSet>
      <field w="10pt" h="10pt">
        <value><image contentType="image/png">AAAA</image></value>
      </field>`);

    const pages = await factory._createPagesHelper();
    expect(searchHtmlNode(pages, "name", "img")).not.toBeNull();
    expect(searchHtmlNode(pages, "name", "input")).toBeNull();
  });

  it("should restore the saved state of a form", async () => {
    const field = (name, extra = "") => `
      <field name="${name}" w="100pt" h="10pt">
        <ui><textEdit/></ui>${extra}
      </field>`;
    const row = `
      <subform name="row" layout="tb">
        <occur min="0" max="-1"/>${field("inRow", '<bind match="none"/>')}
      </subform>`;
    const factory = createFactory(
      `<pageSet>${createPageArea("a")}</pageSet>
      ${field("bound", '<caption reserve="50pt"><value><text>old caption</text></value></caption>')}
      ${field("unbound", '<bind match="none"/><value><text maxChars="9">old</text></value>')}
      <draw name="label" w="100pt" h="10pt">
        <value><exData contentType="text/plain">old label</exData></value>
      </draw>
      <subform name="hidden" layout="tb">
        <draw w="100pt" h="10pt"><value><text>hidden text</text></value></draw>
      </subform>
      ${row}`,
      {
        data: `<root><bound>new</bound><row><x/></row><row><x/></row></root>`,
        form: `
  <form checksum="foo" xmlns="http://www.xfa.org/schema/xfa-form/2.8/">
    <subform name="root">
      <field name="bound">
        <value><text>old</text></value>
        <caption><value><text>new caption</text></value></caption>
      </field>
      <field name="unbound" access="readOnly">
        <value override="1"><text>saved</text></value>
      </field>
      <draw name="label"><value><text>new label</text></value></draw>
      <instanceManager name="_hidden"/>
      <subform name="hidden" presence="hidden"/>
      <instanceManager name="_row"/>
      <subform name="row">
        <field name="inRow"><value><text>which row?</text></value></field>
      </subform>
      <subform name="missing"/>
    </subform>
  </form>`,
      }
    );

    expect(await factory.getNumPages()).toEqual(1);
    const pages = await factory.getPages();
    const getInput = nth =>
      searchHtmlNode(pages, "name", "input", false, [nth]);
    expect(getInput(0).attributes.value).toEqual("new");
    expect(getInput(1).attributes.value).toEqual("saved");
    expect(getInput(1).attributes.maxLength).toEqual(9);
    expect(getInput(1).attributes.readOnly).toBeUndefined();
    expect(getInput(2).attributes.value).toBeUndefined();
    expect(getInput(3).attributes.value).toBeUndefined();
    expect(searchHtmlNode(pages, "value", "new caption")).not.toBeNull();
    expect(searchHtmlNode(pages, "value", "new label")).not.toBeNull();
    expect(searchHtmlNode(pages, "value", "old label")).toBeNull();
    expect(searchHtmlNode(pages, "value", "hidden text")).toBeNull();
  });
});
