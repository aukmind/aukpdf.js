/* Copyright 2021 Mozilla Foundation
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

import { $data, $text, $uid } from "../../src/core/xfa/symbol_utils.js";
import { Binder } from "../../src/core/xfa/bind.js";
import { DataHandler } from "../../src/core/xfa/data.js";
import { searchNode } from "../../src/core/xfa/som.js";
import { serializeForm } from "../../src/core/xfa/form.js";
import { XFAFactory } from "../../src/core/xfa/factory.js";
import { XFAParser } from "../../src/core/xfa/parser.js";

describe("Data serializer", function () {
  it("should serialize data with an annotationStorage", function () {
    const xml = `
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <foo>bar</foo>
    <xfa:data>
      <Receipt>
        <Page>1</Page>
        <Detail PartNo="GS001">
          <Description>Giant Slingshot</Description>
          <Units>1</Units>
          <Unit_Price>250.00</Unit_Price>
          <Total_Price>250.00</Total_Price>
          <àé></àé>
        </Detail>
        <Page>2</Page>
        <Detail PartNo="RRB-LB">
          <Description>Road Runner Bait, large bag</Description>
          <Units>5</Units>
          <Unit_Price>12.00</Unit_Price>
          <Total_Price>60.00</Total_Price>
        </Detail>
        <Sub_Total>310.00</Sub_Total>
        <Tax>24.80</Tax>
        <Total_Price>334.80</Total_Price>
      </Receipt>
    </xfa:data>
    <bar>foo</bar>
  </xfa:datasets>
</xdp:xdp>
    `;
    const root = new XFAParser().parse(xml);
    const data = root.datasets.data;
    const dataHandler = new DataHandler(root, data);

    const storage = new Map();
    for (const [path, value] of [
      ["Receipt.Detail[0].Units", "12&3"],
      ["Receipt.Detail[0].Unit_Price", "456>"],
      ["Receipt.Detail[0].Total_Price", "789"],
      ["Receipt.Detail[0].àé", "1011"],
      ["Receipt.Detail[1].PartNo", "foo-bar😀"],
      ["Receipt.Detail[1].Description", "hello world"],
    ]) {
      storage.set(searchNode(root, data, path)[0][$uid], { value });
    }

    const serialized = dataHandler.serialize(storage);
    const expected = `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><foo>bar</foo><bar>foo</bar><xfa:data><Receipt><Page>1</Page><Detail PartNo="GS001"><Description>Giant Slingshot</Description><Units>12&amp;3</Units><Unit_Price>456&gt;</Unit_Price><Total_Price>789</Total_Price><\xC3\xA0\xC3\xA9>1011</\xC3\xA0\xC3\xA9></Detail><Page>2</Page><Detail PartNo="foo-bar&#x1F600;"><Description>hello world</Description><Units>5</Units><Unit_Price>12.00</Unit_Price><Total_Price>60.00</Total_Price></Detail><Sub_Total>310.00</Sub_Total><Tax>24.80</Tax><Total_Price>334.80</Total_Price></Receipt></xfa:data></xfa:datasets>`;

    expect(serialized).toEqual(expected);
  });

  describe("data written back", function () {
    const XFA_NS = "http://www.xfa.org/schema/xfa-data/1.0/";
    const XHTML_NS = "http://www.w3.org/1999/xhtml";
    const getDatasets = content =>
      `<xfa:datasets xmlns:xfa="${XFA_NS}">${content}</xfa:datasets>`;
    const getData = content => getDatasets(`<xfa:data>${content}</xfa:data>`);
    const save = (datasets, values = {}, xdpAttributes = "") => {
      const root = new XFAParser().parse(
        `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/" ${xdpAttributes}>${datasets}</xdp:xdp>`
      );
      const { data } = root.datasets;
      const storage = new Map(
        Object.entries(values).map(([path, value]) => [
          searchNode(root, data, path)[0][$uid],
          { value },
        ])
      );
      return new DataHandler(root, data).serialize(storage);
    };

    it("should keep the rich texts", function () {
      const datasets = getData(
        `<r><a><body xmlns="${XHTML_NS}"><p style="color:red">Hi&#xA0;<a href="http://a.b/">you</a> <strong>!</strong></p></body></a></r>`
      );
      expect(save(datasets)).toEqual(datasets);
    });

    it("should keep the namespaces, the prefixes and the attributes", function () {
      for (const datasets of [
        getData(
          `<my:r xmlns:my="m" xmlns:xsi="u"><my:c xsi:nil="t" a="1">1</my:c><d xfa:dataNode="dataGroup"/></my:r>`
        ),
        getDatasets(
          `<dd:dataDescription xmlns:dd="d" dd:name="r"><r/></dd:dataDescription><xfa:data><r/></xfa:data>`
        ),
        `<xfa:datasets xmlns:xfa="${XFA_NS}" xmlns:my="m"><xfa:data><my:r/></xfa:data></xfa:datasets>`,
        `<datasets xmlns:xfa="${XFA_NS}" xmlns="${XFA_NS}"><data><r><a>1</a></r></data></datasets>`,
      ]) {
        expect(save(datasets)).toEqual(datasets);
      }
    });

    it("should keep the elements unknown in the default namespace", function () {
      const datasets = getDatasets(
        "<foo>1</foo><xfa:data><r><a>1</a></r></xfa:data>"
      );
      expect(save(datasets, {}, 'xmlns="http://ns.adobe.com/xdp/"')).toEqual(
        datasets
      );
    });

    it("should keep a signature", function () {
      const datasets = getDatasets(
        `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo/></Signature><xfa:data><r/></xfa:data>`
      );
      expect(save(datasets)).toEqual(datasets);
    });

    it("should support mixed contents", function () {
      const datasets = getData("<r>t<a>1</a></r>");
      expect(save(datasets, { "r.a": "2" })).toEqual(
        getData("<r>t<a>2</a></r>")
      );
    });

    it("should keep the spaces inside a text", function () {
      expect(
        save(getData("<r><a> one <![CDATA[two]]> three&#xA0;! </a></r>"))
      ).toEqual(getData("<r><a>one two three&#xA0;!</a></r>"));
    });

    it("should replace the children of an edited value", function () {
      const datasets = getData(
        `<r><a><value>x</value><value>y</value></a><b xfa:contentType="text/html"><body xmlns="${XHTML_NS}"><p>Hi</p></body></b></r>`
      );
      expect(save(datasets, { "r.a": "", "r.b": "z" })).toEqual(
        getData("<r><a/><b>z</b></r>")
      );
    });

    it("should save all the edited attributes of an element", function () {
      expect(
        save(getData('<r><d p="1" q="2">3</d></r>'), {
          "r.d": "c",
          "r.d.p": "a",
          "r.d.q": "b",
        })
      ).toEqual(getData('<r><d p="a" q="b">c</d></r>'));
    });

    it("should save a number equal to 0", function () {
      expect(
        save(getData('<r><a p="1">1</a></r>'), { "r.a": 0, "r.a.p": 0 })
      ).toEqual(getData('<r><a p="0">0</a></r>'));
    });
  });

  it("should save the choice of a radio group in the data of its fields", function () {
    const field = (name, on) =>
      `<field name="${name}"><ui><checkButton/></ui><items><integer>${on}</integer></items><value><text/></value></field>`;
    const factory = new XFAFactory(
      new Map([
        [
          "xdp:xdp",
          `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="r" mergeMode="consumeData"><exclGroup>${field("a", 1)}${field("b", 2)}</exclGroup></subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data><r><a>1</a><b/></r></xfa:data>
  </xfa:datasets>
</xdp:xdp>`,
        ],
      ])
    );
    const group = searchNode(factory.form, factory.form, "r.#exclGroup")[0];
    expect(
      factory.serializeData(new Map([[group[$uid], { value: "2" }]]))
    ).toContain("<r><a/><b>2</b></r>");
  });

  it("should find the values again when some groups are empty", function () {
    const parse = data => {
      const root = new XFAParser().parse(`
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root">
      <subform name="A"><draw/></subform>
      <subform name="A"><field name="B"><value><text/></value></field></subform>
    </subform>
  </template>
  ${data}
</xdp:xdp>`);
      const binder = new Binder(root);
      const form = binder.bind();
      const field = searchNode(form, form, "root.A[1].B")[0];
      return { root, binder, field };
    };

    const { root, binder, field } = parse("");
    const saved = new DataHandler(root, binder.getData()).serialize(
      new Map([[field[$data][$uid], { value: "foo" }]])
    );
    expect(parse(saved).field[$text]()).toEqual("foo");
  });

  it("should find the same form again when nothing was edited", function () {
    const image = "iVBORw0KGgo=";
    const parse = datasets => {
      const root = new XFAParser().parse(`
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="matchTemplate">
      <field name="A"><value><text>foo</text></value></field>
      <field name="B"><bind match="dataRef" ref="$.x.y"/><value><integer>12</integer></value></field>
      <field name="C"><ui><imageEdit/></ui><value><image>${image}</image></value></field>
      <field name="D"><value><exData contentType="text/html"><![CDATA[plain]]></exData></value></field>
      <subform name="E"><bind match="dataRef" ref="$.g"/><subform name="F"><occur min="0"/></subform></subform>
    </subform>
  </template>
  ${datasets}
</xdp:xdp>`);
      const binder = new Binder(root);
      const form = binder.bind();
      const get = path => searchNode(form, form, `root.${path}`)?.[0];
      const saved = new DataHandler(root, binder.getData()).serialize(
        new Map()
      );
      return { get, saved };
    };

    const { saved } = parse(
      '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><root><z/></root></xfa:data></xfa:datasets>'
    );
    const { get, saved: savedAgain } = parse(saved);
    expect(get("A")[$text]()).toEqual("foo");
    expect(get("B")[$text]()).toEqual("12");
    expect(get("C").value.image[$text]()).toEqual(image);
    expect(get("E.F")).toBeUndefined();
    expect(savedAgain).toEqual(saved);
  });

  it("should save the value of a field whose data node is missing", function () {
    const parse = datasets => {
      const root = new XFAParser().parse(`
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root">
      <field name="A"><bind match="dataRef" ref="$.foo.bar"/><value><text/></value></field>
    </subform>
  </template>
  ${datasets}
</xdp:xdp>`);
      const binder = new Binder(root);
      const form = binder.bind();
      return { root, binder, field: searchNode(form, form, "root.A")[0] };
    };

    const { root, binder, field } = parse("");
    const saved = new DataHandler(root, binder.getData()).serialize(
      new Map([[field[$data]?.[$uid], { value: "foo" }]])
    );
    expect(saved).toContain("<foo><bar>foo</bar></foo>");
    expect(parse(saved).field[$text]()).toEqual("foo");
  });

  it("should save the value of a field bound outside of the data", function () {
    const root = new XFAParser().parse(`
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root">
      <field name="A"><bind match="dataRef" ref="xfa.datasets.foo.bar"/><value><text/></value></field>
      <field name="B"><bind match="dataRef" ref="xfa.datasets.foo.b"/><value><text/></value></field>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><foo b="2"><bar>1</bar></foo><xfa:data><root/></xfa:data></xfa:datasets>
</xdp:xdp>`);
    const binder = new Binder(root);
    const form = binder.bind();
    const storage = new Map(
      ["A", "B"].map(name => {
        const [field] = searchNode(form, form, `root.${name}`);
        return [field[$data][$uid], { value: `new ${name}` }];
      })
    );
    expect(
      new DataHandler(root, binder.getData()).serialize(storage)
    ).toContain('<foo b="new B"><bar>new A</bar>');
  });

  it("should save all the choices of a list", function () {
    const parse = (mode, bind, datasets, form = "") => {
      const root = new XFAParser().parse(`
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="${mode}">
      <field name="A">${bind}<ui><choiceList open="multiSelect"/></ui><value><text/></value></field>
    </subform>
  </template>
  ${datasets}${form}
</xdp:xdp>`);
      const binder = new Binder(root);
      const bound = binder.bind();
      return {
        root,
        binder,
        bound,
        field: searchNode(bound, bound, "root.A")[0],
      };
    };
    const getDatasets = content =>
      `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><root>${content}</root></xfa:data></xfa:datasets>`;

    for (const mode of ["consumeData", "matchTemplate"]) {
      let datasets = getDatasets("<A>x</A>");
      for (const [value, content] of [
        [["a", "b&"], "<A><value>a</value><value>b&amp;</value></A>"],
        [["c"], "<A><value>c</value></A>"],
        [[], "<A/>"],
      ]) {
        const { root, binder, field } = parse(mode, "", datasets);
        datasets = new DataHandler(root, binder.getData()).serialize(
          new Map([[field[$data][$uid], { value }]])
        );
        expect(datasets).withContext(mode).toEqual(getDatasets(content));
        expect(parse(mode, "", datasets).field[$text]())
          .withContext(mode)
          .toEqual(value.join("\n"));
      }
    }

    // Without data.
    const none = ["consumeData", '<bind match="none"/>', getDatasets("")];
    const { bound, field } = parse(...none);
    const form = serializeForm(
      undefined,
      bound,
      new Map([[field[$uid], { value: ["a", "b"] }]])
    );
    expect(parse(...none, form).field[$text]()).toEqual("a\nb");
  });

  describe("values which aren't in the data", function () {
    const bind = form => {
      const field = (name, items = "") =>
        `<field name="${name}"><bind match="none"/>${items}<value><text/></value></field>`;
      const root = new XFAParser().parse(`
<?xml version="1.0"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.3">
    <subform name="root" mergeMode="consumeData">
      ${field("A")}
      ${field("B")}
      <subform>${field("A")}${field("A")}</subform>
      <subform name="row"><occur max="-1"/><field name="C"/>${field("D")}</subform>
      <exclGroup name="E"><bind match="none"/>
        ${field("yes", "<items><text>1</text></items>")}
        ${field("no", "<items><text>2</text></items>")}
      </exclGroup>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data><root><row><C>1</C></row><row><C>2</C></row></root></xfa:data>
  </xfa:datasets>
  ${form || ""}
</xdp:xdp>`);
      const bound = new Binder(root).bind();
      return {
        bound,
        getNode: path => searchNode(bound, bound, `root.${path}`)[0],
      };
    };
    const save = (form, values) => {
      const { bound, getNode } = bind(form);
      const storage = new Map(
        Object.entries(values).map(([path, value]) => [
          getNode(path)[$uid],
          { value },
        ])
      );
      return serializeForm(form, bound, storage);
    };
    const xmlns = 'xmlns="http://www.xfa.org/schema/xfa-form/2.8/"';

    it("should be found again in the form packet", function () {
      const values = {
        A: "é <1>\n\n 2",
        "#subform[0].A[1]": "foo",
        "row[1].D": "bar",
      };
      const form = save(undefined, { ...values, E: "2" });
      const { getNode } = bind(form);
      for (const [path, value] of Object.entries(values)) {
        expect(getNode(path)[$text]()).withContext(path).toEqual(value);
      }
      expect(getNode("E.no").value[$text]()).toEqual("2");
      for (const path of ["B", "#subform[0].A[0]", "row[0].D"]) {
        expect(getNode(path)[$text]()).withContext(path).toEqual("");
      }

      const cleared = save(form, { A: "" });
      expect(bind(cleared).getNode("A")[$text]()).toEqual("");
      expect(bind(cleared).getNode("row[1].D")[$text]()).toEqual("bar");
    });

    it("should be the only change in the form packet", function () {
      const getForm = value =>
        `<form checksum="foo=" ${xmlns}><subform name="root"><instanceManager name="_row"/><field name="B"><validate nullTest="error"/>${value}<caption><value><text> </text></value></caption></field><field name="A" access="readOnly"/></subform></form>`;
      const form = getForm("<value><float>1</float></value>");
      expect(save(form, {})).toBeNull();
      expect(save(form, { B: "2" })).toEqual(
        getForm('<value override="1"><text>2</text></value>')
      );
    });

    it("should be found again when the packet has a prefix", function () {
      const getForm = value =>
        `<xfa:form xmlns:xfa="http://www.xfa.org/schema/xfa-form/2.8/"><xfa:subform name="root"><xfa:field name="A">${value}</xfa:field></xfa:subform></xfa:form>`;
      const form = save(getForm(""), { A: "1" });
      expect(form).toEqual(
        getForm('<xfa:value override="1"><xfa:text>1</xfa:text></xfa:value>')
      );
      expect(bind(form).getNode("A")[$text]()).toEqual("1");
    });

    it("should be saved whatever is around the form element", function () {
      const form = `<form ${xmlns}/>`;
      const expected = save(form, { A: "1" });
      expect(expected).toContain("<text>1</text>");
      for (const packet of [
        `<?xml version="1.0"?>\n${form}`,
        `<!--c-->\n${form}\n`,
      ]) {
        expect(save(packet, { A: "1" })).toEqual(expected);
      }
      expect(save("\n", { A: "1" })).toEqual(save(undefined, { A: "1" }));
    });

    it("should not change the names which aren't ASCII", function () {
      expect(
        save(`<form ${xmlns}><extras><é日>k</é日></extras></form>`, { A: "1" })
      ).toContain("<\xC3\xA9\xE6\x97\xA5>k</\xC3\xA9\xE6\x97\xA5>");
    });

    it("should replace the instances which can't be restored", function () {
      const getForm = rows =>
        `<form ${xmlns}><subform name="root">${rows}</subform></form>`;
      const form = getForm(
        '<subform name="row"><field name="D"><value><text>x</text></value></field></subform>'
      );
      expect(save(form, { "row[1].D": "foo" })).toEqual(
        getForm(
          '<subform name="row"/><subform name="row"><field name="D"><value override="1"><text>foo</text></value></field></subform>'
        )
      );
    });
  });
});
