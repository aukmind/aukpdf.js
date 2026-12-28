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

import { $buildXFAObject, NamespaceIds } from "./namespaces.js";
import {
  $data,
  $getChildren,
  $getParent,
  $namespaceId,
  $nodeName,
  $onChildCheck,
  $text,
  $uid,
} from "./symbol_utils.js";
import { ExclGroup, Field, TemplateNamespace } from "./template.js";
import { SimpleDOMNode, SimpleXMLParser } from "../xml_parser.js";
import { utf8StringToString } from "../../shared/util.js";
import { XFAObject } from "./xfa_object.js";

class Form extends XFAObject {
  constructor() {
    super(NamespaceIds.form.id, "form", /* hasChildren = */ true);
    this.subform = null;
  }

  [$onChildCheck](child) {
    return child[$namespaceId] === NamespaceIds.template.id;
  }
}

// The saved state of a form: what it contains is written like a template.
class FormNamespace {
  static [$buildXFAObject](name, attributes) {
    return name === "form"
      ? new Form()
      : TemplateNamespace[$buildXFAObject](name, attributes);
  }
}

function createElement(nodeName, attributes, childNodes = []) {
  const attrs = Object.entries(attributes).map(([name, value]) => ({
    name,
    value,
  }));
  return Object.assign(new SimpleDOMNode(nodeName), {
    attributes: attrs,
    childNodes,
  });
}

function parsePacket(packet) {
  const parser = new SimpleXMLParser({ hasAttributes: true });
  // Keep the blank texts, but not the ones around the root.
  parser.onText = text => {
    if (parser._stack.length > 0) {
      parser.onCdata(text);
    }
  };
  return parser.parseFromString(packet)?.documentElement;
}

function getLocalName({ nodeName }) {
  return nodeName.slice(nodeName.indexOf(":") + 1);
}

/**
 * Get the values of the fields bound to some data, for the choices made in the
 * radio groups which have no data themselves.
 * @param {XFAObject} node
 * @param {Map} storage
 * @returns {Array} The storage entries of the data.
 */
function getGroupChoices(node, storage) {
  const entry =
    node instanceof ExclGroup && !node[$data] && storage.get(node[$uid]);
  if (!entry) {
    return node[$getChildren]().flatMap(child =>
      getGroupChoices(child, storage)
    );
  }
  return node.field.children
    .filter(field => field[$data])
    .map(field => {
      const items = field.items.children[0]?.[$getChildren]() ?? [];
      const [on = "on", off = ""] = items.map(item => `${item[$text]()}`);
      return [field[$data][$uid], { value: entry.value === on ? on : off }];
    });
}

/**
 * Write the values of the fields which aren't bound to some data.
 * @param {string|undefined} packet - The current form packet.
 * @param {Template} form - The bound template.
 * @param {Map} storage
 * @returns {string|null} The new packet, if there is something to write.
 */
function serializeForm(packet, form, storage) {
  let root = null;
  let prefix = "";

  const getElement = node => {
    if (node === form) {
      return root;
    }
    const { [$nodeName]: nodeName, name = "" } = node;
    const formParent = node[$getParent]();
    const siblings = formParent[$getChildren](nodeName).filter(
      sibling => (sibling.name ?? "") === name
    );
    const parent = getElement(formParent);
    const isSibling = child =>
      getLocalName(child) === nodeName &&
      (child.attributes.find(attr => attr.name === "name")?.value ?? "") ===
        name;
    let elements = parent.childNodes.filter(isSibling);
    if (elements.length !== siblings.length) {
      // Their state can't be restored, see $restoreState.
      elements = siblings.map(() =>
        createElement(prefix + nodeName, name ? { name } : {})
      );
      parent.childNodes = parent.childNodes
        .filter(child => !isSibling(child))
        .concat(elements);
    }
    return elements[siblings.indexOf(node)];
  };

  const walk = (node, groupEntry) => {
    const entry = storage.get(node[$uid]);
    if (!(node instanceof Field)) {
      for (const child of node[$getChildren]()) {
        walk(child, node instanceof ExclGroup ? entry : undefined);
      }
      return;
    }
    const { value } = entry || groupEntry || {};
    if (value === undefined) {
      return;
    }
    if (!root) {
      root =
        (packet && parsePacket(packet)) ||
        createElement("form", {
          xmlns: "http://www.xfa.org/schema/xfa-form/2.8/",
        });
      prefix = root.nodeName.slice(0, root.nodeName.indexOf(":") + 1);
    }
    const { childNodes } = getElement(node);
    const pos = childNodes.findIndex(child => getLocalName(child) === "value");
    childNodes.splice(
      pos === -1 ? childNodes.length : pos,
      1,
      createElement(`${prefix}value`, { override: "1" }, [
        createElement(`${prefix}text`, {}, [
          new SimpleDOMNode(
            "#text",
            Array.isArray(value) ? value.join("\n") : `${value}`
          ),
        ]),
      ])
    );
  };
  walk(form);

  if (!root) {
    return null;
  }
  const buffer = [];
  root.dump(buffer);
  return utf8StringToString(buffer.join(""));
}

export { FormNamespace, getGroupChoices, serializeForm };
