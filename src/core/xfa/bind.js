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
  $appendChild,
  $clone,
  $consumed,
  $content,
  $data,
  $finalize,
  $getAttributeIt,
  $getChildren,
  $getDataValue,
  $getParent,
  $getRealChildrenByNameIt,
  $globalData,
  $hasSettableValue,
  $indexOf,
  $insertAt,
  $isBindable,
  $isDataValue,
  $isDescendent,
  $isTransparent,
  $namespaceId,
  $nodeName,
  $nsAttributes,
  $removeChild,
  $restoreState,
  $setValue,
  $text,
} from "./symbol_utils.js";
import {
  BindItems,
  ExData,
  Field,
  formatNumber,
  Items,
  SetProperty,
  Subform,
  SubformSet,
  Text,
} from "./template.js";
import { createDataNode, searchNode } from "./som.js";
import {
  MAX_CREATED_NODES,
  XFAAttribute,
  XFAObjectArray,
  XmlObject,
} from "./xfa_object.js";
import { NamespaceIds } from "./namespaces.js";
import { warn } from "../../shared/util.js";

const NS_DATASETS = NamespaceIds.datasets.id;

function createText(content) {
  const node = new Text({});
  node[$content] = content;
  return node;
}

function getEmbeddings(node) {
  return node.embed ? [node] : node[$getChildren]().flatMap(getEmbeddings);
}

function isMultiSelect(node) {
  return node instanceof Field && node.ui?.choiceList?.open === "multiSelect";
}

class Binder {
  constructor(root) {
    this.root = root;
    this.datasets = root.datasets;
    this.data = root.datasets?.data || new XmlObject(NS_DATASETS, "data");
    this.emptyMerge = this.data[$getChildren]().length === 0;
    this.consumedCount = 0;
    this.createdCount = 0;

    this.savedState = root.form?.subform;
    this.root.form = this.form = root.template[$clone]();
  }

  _isConsumeData() {
    return !this.emptyMerge && this._mergeMode;
  }

  _isMatchTemplate() {
    return !this._isConsumeData();
  }

  bind() {
    this._bindElement(this.form, this.data);
    const root = this.form.subform.children[0];
    if (root?.pageSet) {
      this._bindPageFields(root.pageSet, root[$data] || this.data);
    }
    if (root && this.savedState) {
      root[$restoreState](this.savedState);
    }
    this._embedFields();
    return this.form;
  }

  /**
   * The fields of the pages only show the data they explicitly refer to.
   */
  _bindPageFields(node, dataNode) {
    for (const child of node[$getChildren]()) {
      const { match, ref } = (child instanceof Field && child.bind) || {};
      let data;
      if (match === "global") {
        data = this._findDataByNameToConsume(child.name, true, this.data, true);
      } else if (match === "dataRef" && ref) {
        data = searchNode(this.root, dataNode, ref, true, false)?.[0];
      }
      if (data?.[$isDataValue]()) {
        this._bindValue(child, data, null);
      }
      this._bindPageFields(child, dataNode);
    }
  }

  /**
   * Put the values of the floating fields in the rich texts which embed them.
   */
  _embedFields() {
    const fields = [];
    const richTexts = [];
    const walk = node => {
      if (node instanceof Field && node.id) {
        fields.push(node);
      } else if (node instanceof ExData && node[$content]?.isXFAObject) {
        richTexts.push(node);
      }
      node[$getChildren]().forEach(walk);
    };
    walk(this.form);

    for (const exData of richTexts) {
      if (!getEmbeddings(exData[$content]).length) {
        continue;
      }
      // The content is shared by all the occurrences of a subform.
      exData[$content] = exData[$content][$clone]();
      for (const span of getEmbeddings(exData[$content])) {
        const candidates = fields.filter(({ id }) => id === span.embed);
        // Take the field which is in the same occurrence, if any.
        let parent = exData;
        let field;
        while (candidates.length > 0 && !field) {
          parent = parent[$getParent]();
          field = candidates.find(node => node[$isDescendent](parent));
        }
        const value = field?.value?.[$text]() || "";
        span[$content] = field?.ui?.numericEdit
          ? formatNumber(value) || value
          : value;
      }
    }
  }

  getData() {
    return this.data;
  }

  _consume(node) {
    if (!node[$consumed]) {
      node[$consumed] = true;
      this.consumedCount++;
    }
  }

  _bindValue(formNode, data, picture) {
    // Nodes must have the same "type": container or value.
    // Here we make the link between form node and
    // data node (through $data property): we'll use it
    // to save form data.

    formNode[$data] = data;
    if (formNode[$hasSettableValue]()) {
      if (data[$isDataValue]()) {
        const value = data[$getDataValue]();
        // TODO: use picture.
        formNode[$setValue](createText(value));
      } else if (isMultiSelect(formNode)) {
        const value = data[$getChildren]()
          .map(child => child[$text]().trim())
          .join("\n");
        formNode[$setValue](createText(value));
      } else if (this._isConsumeData()) {
        warn(`XFA - Nodes haven't the same type.`);
      }
    } else if (
      data.isXFAObject &&
      (!data[$isDataValue]() || this._isMatchTemplate())
    ) {
      this._bindElement(formNode, data);
    } else {
      warn(`XFA - Nodes haven't the same type.`);
    }
  }

  /**
   * @param {string} name
   * @param {boolean|null} isValue - Null for a value or a group: the choices
   *   of a list are the children of its data.
   * @param {XmlObject} dataNode
   * @param {boolean} global
   */
  _findDataByNameToConsume(name, isValue, dataNode, global) {
    if (!name) {
      return null;
    }

    // Firstly, we try to find a node with the given name:
    //  - in dataNode;
    //  - if not found, then in parent;
    //  - and if not in found, then in grand-parent.
    let generator, match;
    for (let i = 0; i < 3; i++) {
      generator = dataNode[$getRealChildrenByNameIt](
        name,
        /* allTransparent = */ false,
        /* skipConsumed = */ true
      );
      // Try to find a match of the same kind.
      while (true) {
        match = generator.next().value;
        if (!match) {
          break;
        }

        if (isValue === null || isValue === match[$isDataValue]()) {
          return match;
        }
      }
      if (
        dataNode[$namespaceId] === NS_DATASETS &&
        dataNode[$nodeName] === "data"
      ) {
        break;
      }
      dataNode = dataNode[$getParent]();
    }

    if (!global) {
      return null;
    }

    // Secondly, if global try to find it just under the root of datasets
    // (which is the location of global variables).
    generator = this.data[$getRealChildrenByNameIt](
      name,
      /* allTransparent = */ true,
      /* skipConsumed = */ false
    );

    match = generator.next().value;
    if (match) {
      return match;
    }

    // Thirdly, try to find it in attributes.
    generator = this.data[$getAttributeIt](name, /* skipConsumed = */ true);
    match = generator.next().value;
    return match?.[$isDataValue]() ? match : null;
  }

  _setProperties(formNode, dataNode) {
    // For example:
    // <field name="LastName" ...>
    //   <setProperty ref="$data.Main.Style.NameFont" target="font.typeface"/>
    //   <setProperty ref="$data.Main.Style.NameSize" target="font.size"/>
    //   <setProperty ref="$data.Main.Help.LastName" target="assist.toolTip"/>
    // </field>

    if (!Object.hasOwn(formNode, "setProperty")) {
      return;
    }

    for (const { ref, target, connection } of formNode.setProperty.children) {
      if (connection) {
        // TODO: evaluate if we should implement this feature.
        // Skip for security reasons.
        continue;
      }
      if (!ref) {
        continue;
      }

      const nodes = searchNode(
        this.root,
        dataNode,
        ref,
        false /* = dotDotAllowed */,
        false /* = useCache */
      );
      if (!nodes) {
        warn(`XFA - Invalid reference: ${ref}.`);
        continue;
      }
      const [node] = nodes;

      if (!node[$isDescendent](this.data)) {
        warn(`XFA - Invalid node: must be a data node.`);
        continue;
      }

      const targetNodes = searchNode(
        this.root,
        formNode,
        target,
        false /* = dotDotAllowed */,
        false /* = useCache */
      );
      if (!targetNodes) {
        warn(`XFA - Invalid target: ${target}.`);
        continue;
      }
      const [targetNode] = targetNodes;

      if (!targetNode[$isDescendent](formNode)) {
        warn(`XFA - Invalid target: must be a property or subproperty.`);
        continue;
      }

      const targetParent = targetNode[$getParent]();
      if (
        targetNode instanceof SetProperty ||
        targetParent instanceof SetProperty
      ) {
        warn(
          `XFA - Invalid target: cannot be a setProperty or one of its properties.`
        );
        continue;
      }

      if (
        targetNode instanceof BindItems ||
        targetParent instanceof BindItems
      ) {
        warn(
          `XFA - Invalid target: cannot be a bindItems or one of its properties.`
        );
        continue;
      }

      const content = node[$text]();
      const name = targetNode[$nodeName];

      if (targetNode instanceof XFAAttribute) {
        const attrs = Object.create(null);
        attrs[name] = content;
        const obj = Reflect.construct(
          Object.getPrototypeOf(targetParent).constructor,
          [attrs]
        );
        targetParent[name] = obj[name];
        if (name === "typeface") {
          targetParent[$globalData].usedTypefaces.add(obj[name]);
        }
        continue;
      }

      if (!Object.hasOwn(targetNode, $content)) {
        warn(`XFA - Invalid node to use in setProperty`);
        continue;
      }

      targetNode[$data] = node;
      targetNode[$content] = content;
      targetNode[$finalize]();
    }
  }

  _bindItems(formNode, dataNode) {
    // For example:
    // <field name="CardName"...>
    //   <bindItems ref="$data.main.ccs.cc[*]" labelRef="uiname"
    //              valueRef="token"/>
    //   <ui><choiceList/></ui>
    // </field>

    if (
      !Object.hasOwn(formNode, "items") ||
      !Object.hasOwn(formNode, "bindItems") ||
      formNode.bindItems.isEmpty()
    ) {
      return;
    }

    const labels = new Items({});
    const values = new Items({});

    for (const { ref, labelRef, valueRef, connection } of formNode.bindItems
      .children) {
      if (connection) {
        // TODO: evaluate if we should implement this feature.
        // Skip for security reasons.
        continue;
      }
      if (!ref) {
        continue;
      }

      const nodes = searchNode(
        this.root,
        dataNode,
        ref,
        false /* = dotDotAllowed */,
        false /* = useCache */
      );
      if (!nodes) {
        warn(`XFA - Invalid reference: ${ref}.`);
        continue;
      }
      for (const node of nodes) {
        if (!node[$isDescendent](this.datasets)) {
          warn(`XFA - Invalid ref (${ref}): must be a datasets child.`);
          continue;
        }

        const labelNodes = searchNode(
          this.root,
          node,
          labelRef,
          true /* = dotDotAllowed */,
          false /* = useCache */
        );
        if (!labelNodes) {
          warn(`XFA - Invalid label: ${labelRef}.`);
          continue;
        }
        const [labelNode] = labelNodes;

        if (!labelNode[$isDescendent](this.datasets)) {
          warn(`XFA - Invalid label: must be a datasets child.`);
          continue;
        }

        const valueNodes = searchNode(
          this.root,
          node,
          valueRef,
          true /* = dotDotAllowed */,
          false /* = useCache */
        );
        if (!valueNodes) {
          warn(`XFA - Invalid value: ${valueRef}.`);
          continue;
        }
        const [valueNode] = valueNodes;

        if (!valueNode[$isDescendent](this.datasets)) {
          warn(`XFA - Invalid value: must be a datasets child.`);
          continue;
        }

        const label = createText(labelNode[$text]());
        const value = createText(valueNode[$text]());

        labels[$appendChild](label);
        labels.text.push(label);

        values[$appendChild](value);
        values.text.push(value);
      }
    }

    if (labels.text.isEmpty()) {
      // Keep the choices of the template.
      return;
    }
    for (const item of formNode.items.children) {
      formNode[$removeChild](item);
    }
    formNode.items.clear();
    for (const items of [labels, values]) {
      formNode[$appendChild](items);
      formNode.items.push(items);
    }
  }

  _bindOccurrences(formNode, matches, picture) {
    // Insert nodes which are not in the template but reflect
    // what we've in data tree.

    let baseClone;
    if (matches.length > 1) {
      // Clone before binding to avoid bad state.
      baseClone = this._cloneWithoutOccur(formNode);
    }

    this._bindValue(formNode, matches[0], picture);
    this._setProperties(formNode, matches[0]);
    this._bindItems(formNode, matches[0]);

    if (matches.length === 1) {
      return;
    }

    const parent = formNode[$getParent]();
    const name = formNode[$nodeName];
    const pos = parent[$indexOf](formNode);

    for (let i = 1, ii = matches.length; i < ii; i++) {
      const match = matches[i];
      const clone = baseClone[$clone]();
      parent[name].push(clone);
      parent[$insertAt](pos + i, clone);

      this._bindValue(clone, match, picture);
      this._setProperties(clone, match);
      this._bindItems(clone, match);
    }
  }

  _cloneWithoutOccur(formNode) {
    const clone = formNode[$clone]();
    clone[$removeChild](clone.occur);
    clone.occur = null;
    return clone;
  }

  _limitCreated(count) {
    if (this.createdCount + count > MAX_CREATED_NODES) {
      warn("XFA - Too many occurrences to create.");
      count = MAX_CREATED_NODES - this.createdCount;
    }
    this.createdCount += Math.max(count, 0);
    return count;
  }

  /**
   * Add the occurrences which are required even if there is no data for them.
   */
  _addMissingOccurrences(formNode, baseClone, count, min, dataNode, copies) {
    const missing = this._limitCreated(min - count);
    const parent = formNode[$getParent]();
    const pos = parent[$indexOf](formNode) + count;
    for (let i = 0; i < missing; i++) {
      const clone = baseClone[$clone]();
      copies.add(clone);
      parent[formNode[$nodeName]].push(clone);
      parent[$insertAt](pos + i, clone);
      if (this._isConsumeData()) {
        this._setAndBind(clone, dataNode);
      }
    }
  }

  _createOccurrences(formNode) {
    if (!this.emptyMerge) {
      return;
    }

    const { occur } = formNode;
    if (!occur || occur.initial <= 1) {
      return;
    }

    const parent = formNode[$getParent]();
    const name = formNode[$nodeName];

    if (!(parent[name] instanceof XFAObjectArray)) {
      return;
    }

    const currentNumber = parent[name].children.filter(
      e => e.name === formNode.name
    ).length;

    const pos = parent[$indexOf](formNode) + 1;
    const ii = this._limitCreated(occur.initial - currentNumber);
    if (ii > 0) {
      const nodeClone = this._cloneWithoutOccur(formNode);
      parent[name].push(nodeClone);
      parent[$insertAt](pos, nodeClone);

      for (let i = 1; i < ii; i++) {
        const clone = nodeClone[$clone]();
        parent[name].push(clone);
        parent[$insertAt](pos + i, clone);
      }
    }
  }

  _getOccurInfo(formNode) {
    const { name, occur } = formNode;
    if (!occur || !name) {
      return [1, 1];
    }
    const max = occur.max === -1 ? Infinity : occur.max;
    return [occur.min, max];
  }

  _setAndBind(formNode, dataNode) {
    this._setProperties(formNode, dataNode);
    this._bindItems(formNode, dataNode);
    if (formNode instanceof SubformSet && formNode.relation === "choice") {
      this._choose(formNode, dataNode);
    }
    this._bindElement(formNode, dataNode);
  }

  _getDataAttributes(formNode) {
    // An empty group would be read as a value the next time.
    const type = formNode[$hasSettableValue]() ? "" : "dataGroup";
    return { [$nsAttributes]: { xfa: { dataNode: type } } };
  }

  /**
   * Bind a node to the data node which has been created for it.
   */
  _bindCreated(formNode, data) {
    formNode[$data] = data;
    this._setAndBind(formNode, data);
    // The data have priority over the default value the next time.
    const value = formNode.ui?.imageEdit
      ? formNode.value?.image?.[$content]
      : formNode.value?.[$text]();
    if (value) {
      data[$setValue]({ value });
    }
  }

  /**
   * Keep only the child which matches the first data node.
   */
  _choose(subformSet, dataNode) {
    const candidates = subformSet[$getChildren]().filter(
      node => node instanceof Subform || node instanceof SubformSet
    );
    const matches = new Map();
    for (const node of this._isConsumeData() ? candidates : []) {
      const { match, ref } = node.bind || {};
      let data = null;
      if (match === "dataRef" && ref) {
        data = searchNode(this.root, dataNode, ref, true, false)?.find(
          x => !x[$consumed]
        );
      } else if (match !== "none") {
        data = this._findDataByNameToConsume(node.name, false, dataNode, false);
      }
      if (data) {
        matches.getOrInsert(data, node);
      }
    }
    const first = dataNode[$getChildren]().find(node => matches.has(node));
    const chosen =
      matches.get(first) || matches.values().next().value || candidates[0];
    for (const node of candidates) {
      if (node !== chosen) {
        subformSet[$removeChild](node);
      }
    }
  }

  /**
   * Bind a container which has no data node of its own: it's repeated as long
   * as its descendants find some new data.
   */
  _bindUnbound(formNode, dataNode, copies, uselessNodes) {
    const max = (this._isConsumeData() && formNode.occur?.max) || 1;
    const min = this.emptyMerge ? 1 : (formNode.occur?.min ?? 1);
    const parent = formNode[$getParent]();
    const pos = parent[$indexOf](formNode);
    let baseClone;
    if (max !== 1 || min > 1) {
      baseClone = this._cloneWithoutOccur(formNode);
    }

    for (let i = 1, node = formNode; ; i++) {
      const count = this.consumedCount;
      this._setAndBind(node, dataNode);
      const isUseless = count === this.consumedCount && i > 1;
      if (isUseless) {
        uselessNodes.push(node);
      }
      if (count === this.consumedCount || i === max) {
        if (min > 1) {
          this._addMissingOccurrences(
            formNode,
            baseClone,
            isUseless ? i - 1 : i,
            min,
            dataNode,
            copies
          );
        }
        break;
      }
      node = baseClone[$clone]();
      copies.add(node);
      parent[formNode[$nodeName]].push(node);
      parent[$insertAt](pos + i, node);
    }
  }

  _bindElement(formNode, dataNode) {
    // Some nodes can be useless because min=0 so remove them
    // after the loop to avoid bad things.

    const uselessNodes = [];
    const copies = new Set();

    this._createOccurrences(formNode);

    for (const child of formNode[$getChildren]()) {
      if (child[$data] || copies.has(child)) {
        // Already bound.
        continue;
      }

      if (this._mergeMode === undefined && child[$nodeName] === "subform") {
        this._mergeMode = child.mergeMode === "consumeData";

        // XFA specs p. 182:
        // The highest-level subform and the data node representing
        // the current record are special; they are always
        // bound even if their names don't match.
        let [record] = dataNode[$getChildren]();
        if (!record) {
          record = new XmlObject(-1, child.name || "root");
          dataNode[$appendChild](record);
        }
        child[$data] = record;
        this._setAndBind(child, record);
        continue;
      }

      if (!child[$isBindable]()) {
        // The node cannot contain some new data so there is nothing
        // to create in the data node.
        continue;
      }

      let global = false;
      let picture = null;
      let ref = null;
      let match = null;
      if (child.bind) {
        switch (child.bind.match) {
          case "none":
            this._bindUnbound(child, dataNode, copies, uselessNodes);
            continue;
          case "global":
            global = true;
            break;
          case "dataRef":
            if (!child.bind.ref) {
              warn(`XFA - ref is empty in node ${child[$nodeName]}.`);
              this._setAndBind(child, dataNode);
              continue;
            }
            ref = child.bind.ref;
            break;
          default:
            break;
        }
        if (child.bind.picture) {
          picture = child.bind.picture[$content];
        }
      }

      const [min, max] = this._getOccurInfo(child);
      const baseClone =
        min > 1 && !this.emptyMerge ? this._cloneWithoutOccur(child) : null;
      let created = null;

      if (ref) {
        // Don't use a cache for searching: nodes can change during binding.
        match = searchNode(
          this.root,
          dataNode,
          ref,
          true /* = dotDotAllowed */,
          false /* = useCache */
        );
        if (match === null) {
          // Nothing found: we must create some nodes in data in order
          // to have something to match with the given expression.
          // See http://citeseerx.ist.psu.edu/viewdoc/download?doi=10.1.1.364.2157&rep=rep1&type=pdf#page=199
          created = createDataNode(
            this.data,
            dataNode,
            ref,
            this._getDataAttributes(child)
          );
          if (!created) {
            // For example if the node contains a .(...) then it isn't
            // findable.
            // TODO: remove this when .(...) is implemented.
            continue;
          }
          if (this._isConsumeData()) {
            created[$consumed] = true;
          }
        } else {
          if (this._isConsumeData()) {
            // Filter out consumed nodes.
            match = match.filter(node => !node[$consumed]);
          }
          if (match.length > max) {
            match = match.slice(0, max);
          } else if (match.length === 0) {
            match = null;
          }
          if (match && this._isConsumeData()) {
            match.forEach(node => this._consume(node));
          }
        }
      } else {
        if (child[$isTransparent]()) {
          // Unnamed nodes and areas must not be matched with a data node
          // (otherwise they could consume the data of a same-named subform).
          this._bindUnbound(child, dataNode, copies, uselessNodes);
          continue;
        }
        if (this._isConsumeData()) {
          // In consumeData mode, search for the next node with the given name.
          // occurs.max gives us the max number of node to match.
          const matches = [];
          while (matches.length < max) {
            const found = this._findDataByNameToConsume(
              child.name,
              isMultiSelect(child) ? null : child[$hasSettableValue](),
              dataNode,
              global
            );

            // The global data are found again once they're consumed.
            if (!found || (found[$consumed] && matches.includes(found))) {
              break;
            }
            this._consume(found);
            matches.push(found);
          }
          match = matches.length > 0 ? matches : null;
        } else {
          // If we've an empty merge, there are no reason
          // to make multiple bind so skip consumed nodes.
          match = dataNode[$getRealChildrenByNameIt](
            child.name,
            /* allTransparent = */ false,
            /* skipConsumed = */ this.emptyMerge
          )
            .take(baseClone ? min : 1)
            .toArray();
          if (match.length === 0) {
            // If there is no match (no data) and `min === 0` then
            // the container is entirely excluded.
            // https://www.pdfa.org/norm-refs/XFA-3_3.pdf#G12.1428332
            if (min === 0) {
              uselessNodes.push(child);
              continue;
            }
            // We're in matchTemplate mode so create a node in data to reflect
            // what we've in template.
            const nsId =
              dataNode[$namespaceId] === NS_DATASETS
                ? -1
                : dataNode[$namespaceId];
            created = new XmlObject(
              nsId,
              child.name,
              this._getDataAttributes(child)
            );
            dataNode[$appendChild](created);
          }
          if (this.emptyMerge) {
            (created || match[0])[$consumed] = true;
          }
        }
      }

      if (created) {
        this._bindCreated(child, created);
      } else if (match) {
        this._bindOccurrences(child, match, picture);
      } else if (min > 0) {
        this._setAndBind(child, dataNode);
      } else {
        uselessNodes.push(child);
      }
      if (baseClone) {
        this._addMissingOccurrences(
          child,
          baseClone,
          created ? 1 : (match?.length ?? 1),
          min,
          dataNode,
          copies
        );
      }
    }

    uselessNodes.forEach(node => node[$getParent]()[$removeChild](node));
  }
}

export { Binder };
