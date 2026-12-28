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

import {
  $acceptWhitespace,
  $clean,
  $content,
  $finalize,
  $globalData,
  $ids,
  $isCDATAXml,
  $namespaceId,
  $nsAttributes,
  $onChild,
  $onText,
  $resolvePrototypes,
  $root,
  $setId,
  $source,
} from "./symbol_utils.js";
import { replaceNbsps, XFAObject } from "./xfa_object.js";
import { XMLParserBase, XMLParserErrorCode } from "../xml_parser.js";
import { Builder } from "./builder.js";
import { NamespaceIds } from "./namespaces.js";
import { warn } from "../../shared/util.js";

class Root extends XFAObject {
  constructor() {
    super(-1, "root", Object.create(null));
    this.element = null;
  }

  [$onChild](child) {
    this.element = child;
    return true;
  }
}

class XFAParserBase extends XMLParserBase {
  constructor({ namespaces, templateClass, rootNamespace, richText = false }) {
    super();
    this._xfaOptions = { namespaces, templateClass };
    this._builder = new Builder(namespaces, rootNamespace);
    this._stack = [];
    this._globalData = {
      usedTypefaces: new Set(),
    };
    this._ids = new Map();
    this._current = new Root();
    this._errorCode = XMLParserErrorCode.NoError;
    // The datasets or form element which is being parsed.
    this._packet = null;
    // The spaces at the end of the last text.
    this._spaces = "";
    this._richText = richText;
  }

  parse(data) {
    this.parseXml(data);

    if (this._errorCode !== XMLParserErrorCode.NoError) {
      return undefined;
    }

    const root = this._current.element;
    const { templateClass } = this._xfaOptions;
    if (templateClass && root?.template instanceof templateClass) {
      // Use a symbol for the root so it cannot conflict with an XML ID.
      this._ids.set($root, root);
      root.template[$resolvePrototypes](this._ids);
      root.template[$ids] = this._ids;
    }
    return root;
  }

  _isIn(packetName) {
    return this._packet?.[$namespaceId] === NamespaceIds[packetName].id;
  }

  onText(text) {
    if (!this._isIn("datasets")) {
      text = replaceNbsps(text);
    }
    const node = this._current;
    if (this._richText || node[$acceptWhitespace]()) {
      node[$onText](text, this._richText);
      return;
    }

    // Only keep the outer spaces which are between two parts of a text.
    text = node[$content] ? this._spaces + text : text.trimStart();
    const trimmed = text.trimEnd();
    this._spaces = text.slice(trimmed.length);
    if (trimmed) {
      node[$onText](trimmed);
    }
  }

  onCdata(text) {
    this._current[$onText](this._spaces + text);
    this._spaces = "";
  }

  _mkAttributes(attributes, tagName) {
    // Transform attributes into an object and get out
    // namespaces information.
    let namespace = null;
    let prefixes = null;
    const attributeObj = Object.create({});
    for (const { name, value } of attributes) {
      if (name === "xmlns") {
        if (!namespace) {
          namespace = value;
        } else {
          warn(`XFA - multiple namespace definition in <${tagName}>`);
        }
      } else if (name.startsWith("xmlns:")) {
        const prefix = name.substring("xmlns:".length);
        prefixes ??= [];
        prefixes.push({ prefix, value });
      } else {
        const i = name.indexOf(":");
        if (i === -1) {
          attributeObj[name] = value;
        } else {
          // Attributes can have their own namespace.
          // For example in data, we can have <foo xfa:dataNode="dataGroup"/>
          const nsAttrs = (attributeObj[$nsAttributes] ??= Object.create(null));
          const [ns, attrName] = [name.slice(0, i), name.slice(i + 1)];
          const attrs = (nsAttrs[ns] ||= Object.create(null));
          attrs[attrName] = value;
        }
      }
    }

    return [namespace, prefixes, attributeObj];
  }

  _getNameAndPrefix(name, nsAgnostic) {
    const i = name.indexOf(":");
    if (i === -1) {
      return [name, null];
    }
    return [name.substring(i + 1), nsAgnostic ? "" : name.substring(0, i)];
  }

  onBeginElement(tagName, attributes, isEmpty) {
    this._spaces = "";
    const [namespace, prefixes, attributesObj] = this._mkAttributes(
      attributes,
      tagName
    );
    const [name, nsPrefix] = this._getNameAndPrefix(
      tagName,
      this._builder.isNsAgnostic()
    );
    const node = this._builder.build({
      nsPrefix,
      name,
      attributes: attributesObj,
      namespace,
      prefixes,
      isData: this._isIn("datasets"),
    });
    node[$globalData] = this._globalData;
    const nsId = node[$namespaceId];
    if (nsId === NamespaceIds.datasets.id || nsId === NamespaceIds.form.id) {
      this._packet ||= node;
    }
    if (this._isIn("datasets")) {
      node[$source] = { tagName, attributes };
    }

    if (isEmpty) {
      this.#appendNode(node);
      return;
    }

    this._stack.push(this._current);
    this._current = node;
  }

  onEndElement() {
    this._spaces = "";
    const node = this._current;
    if (node[$isCDATAXml]() && typeof node[$content] === "string") {
      const parser = new XFAParserBase(this._xfaOptions);
      parser._globalData = this._globalData;
      const root = parser.parse(node[$content]);
      node[$content] = "";
      if (root) {
        node[$onChild](root);
      }
    }

    this._current = this._stack.pop();
    this.#appendNode(node);
  }

  #appendNode(node) {
    node[$finalize]();
    // The ids of the saved state are the ones of the template.
    if (this._current[$onChild](node) && !this._isIn("form")) {
      node[$setId](this._ids);
    }
    node[$clean](this._builder);
    if (node === this._packet) {
      this._packet = null;
    }
  }

  onError(code) {
    this._errorCode = code;
  }
}

export { XFAParserBase };
