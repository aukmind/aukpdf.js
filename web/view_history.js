/* Copyright 2012 Mozilla Foundation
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

const DEFAULT_VIEW_HISTORY_CACHE_SIZE = 20;

/**
 * View History - This is a utility for saving various view parameters for
 *                recently opened files.
 *
 * The way that the view parameters are stored depends on how PDF.js is built,
 * for 'gulp <flag>' the following cases exist:
 *  - MOZCENTRAL        - uses sessionStorage.
 *  - GENERIC or CHROME - uses localStorage, if it is available.
 */
class ViewHistory {
  constructor(fingerprint, cacheSize = DEFAULT_VIEW_HISTORY_CACHE_SIZE) {
    this.cacheSize = cacheSize;
    this._initializedPromise = this._readDatabase().then(({ files }) => {
      this.file = files.find(file => file.fingerprint === fingerprint) ?? {
        fingerprint,
      };
    });
  }

  async _readDatabase() {
    const database = JSON.parse((await this._readFromStorage()) || "{}");
    if (!Array.isArray(database.files)) {
      database.files = [];
    }
    return database;
  }

  async _writeToStorage() {
    // Read it again, since other tabs may have changed it.
    const database = await this._readDatabase();
    const { files } = database;
    const index = files.findIndex(
      ({ fingerprint }) => fingerprint === this.file.fingerprint
    );
    if (index === -1) {
      while (files.length >= this.cacheSize) {
        files.shift();
      }
      files.push(this.file);
    } else {
      files[index] = this.file;
    }
    const databaseStr = JSON.stringify(database);

    if (typeof PDFJSDev !== "undefined" && PDFJSDev.test("MOZCENTRAL")) {
      sessionStorage.setItem("pdfjs.history", databaseStr);
      return;
    }
    localStorage.setItem("pdfjs.history", databaseStr);
  }

  async _readFromStorage() {
    return typeof PDFJSDev !== "undefined" && PDFJSDev.test("MOZCENTRAL")
      ? sessionStorage.getItem("pdfjs.history")
      : localStorage.getItem("pdfjs.history");
  }

  async setMultiple(properties) {
    await this._initializedPromise;
    for (const name in properties) {
      this.file[name] = properties[name];
    }
    return this._writeToStorage();
  }

  async getMultiple(properties) {
    await this._initializedPromise;
    const values = Object.create(null);

    for (const name in properties) {
      const val = this.file[name];
      values[name] = val !== undefined ? val : properties[name];
    }
    return values;
  }
}

export { ViewHistory };
