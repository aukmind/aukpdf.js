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
import { $namespaceId, $onChildCheck } from "./symbol_utils.js";
import { TemplateNamespace } from "./template.js";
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

export { FormNamespace };
