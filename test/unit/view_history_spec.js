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

import { ViewHistory } from "../../web/view_history.js";

describe("ViewHistory", function () {
  const KEY = "pdfjs.history";
  let saved;

  beforeEach(function () {
    saved = localStorage.getItem(KEY);
    localStorage.removeItem(KEY);
  });

  afterEach(function () {
    if (saved === null) {
      localStorage.removeItem(KEY);
    } else {
      localStorage.setItem(KEY, saved);
    }
  });

  const getPage = async (fingerprint, cacheSize) => {
    const { page } = await new ViewHistory(fingerprint, cacheSize).getMultiple({
      page: null,
    });
    return page;
  };

  it("keeps the oldest document when it is opened again", async function () {
    for (const [i, name] of ["a", "b", "c"].entries()) {
      await new ViewHistory(name, 3).setMultiple({ page: i + 1 });
    }
    expect(await getPage("a", 3)).toEqual(1);

    await new ViewHistory("d", 3).setMultiple({ page: 4 });
    expect(await getPage("a", 3)).toBeNull();
    expect(await getPage("b", 3)).toEqual(2);
    expect(await getPage("d", 3)).toEqual(4);
  });

  it("keeps the changes made in another tab", async function () {
    const a = new ViewHistory("a"),
      b = new ViewHistory("b");
    await a.setMultiple({ page: 1 });
    await b.setMultiple({ page: 2 });
    await a.setMultiple({ page: 3 });

    expect(await getPage("a")).toEqual(3);
    expect(await getPage("b")).toEqual(2);
  });
});
