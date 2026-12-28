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

import { $data, $text, $uid } from "../../src/core/xfa/symbol_utils.js";
import { Binder } from "../../src/core/xfa/bind.js";
import { DataHandler } from "../../src/core/xfa/data.js";
import { searchNode } from "../../src/core/xfa/som.js";
import { serializeForm } from "../../src/core/xfa/form.js";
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
