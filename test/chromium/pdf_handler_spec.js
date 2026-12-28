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

import fs from "fs";
import vm from "vm";

const loadScript = name => {
  const path = `extensions/chromium/${name}`;
  return new vm.Script(
    fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"),
    { filename: path, displayErrors: true }
  );
};
// In the order of background.js.
const scripts = [
  "pdf-opening-preference.js",
  "preserve-referer.js",
  "pdfHandler.js",
  "extension-router.js",
].map(loadScript);

const EXTENSION_ID = "oemmndcbldboiebfnladdacbdfmadadm";

// An extension event, on which the scripts add their listeners.
class MockEvent {
  listeners = [];

  addListener(listener) {
    this.listeners.push(listener);
  }

  dispatch(...args) {
    for (const listener of this.listeners) {
      listener(...args);
    }
  }
}

class MockStorageArea {
  constructor(name, onChanged) {
    this.name = name;
    this.onChanged = onChanged;
    this.data = {};
  }

  async get(key) {
    return key in this.data ? { [key]: this.data[key] } : {};
  }

  async set(items) {
    const changes = {};
    for (const [key, newValue] of Object.entries(items)) {
      if (this.data[key] !== newValue) {
        changes[key] = { newValue };
      }
    }
    Object.assign(this.data, items);
    if (Object.keys(changes).length) {
      this.onChanged.dispatch(changes, this.name);
    }
  }
}

// Evaluate the background scripts in a minimal mock of the extension
// environment.
function loadBackground({ local = {}, managed, sessionRules = [] } = {}) {
  const noop = () => {};
  const timeouts = [];
  const onChanged = new MockEvent();
  const storage = { onChanged };
  for (const name of ["local", "session", "sync"]) {
    storage[name] = new MockStorageArea(name, onChanged);
  }
  Object.assign(storage.local.data, local);
  storage.managed = { get: () => managed ?? Promise.resolve({}) };

  const background = {
    dynamicRules: [],
    listeners: {},
    sessionRules: new Map(sessionRules.map(rule => [rule.id, rule])),
    storage,
    updatedTabs: [],
    // Let the pending promises settle.
    settle: () =>
      new Promise(resolve => {
        setTimeout(resolve);
      }),
    runTimeouts() {
      for (const callback of timeouts.splice(0)) {
        callback();
      }
    },
  };
  const { listeners, sessionRules: rules } = background;
  const createEvent = name => (listeners[name] = new MockEvent());

  const sandbox = {
    console: { error: noop, log: noop, warn: noop },
    clearTimeout: noop,
    location: { hostname: EXTENSION_ID },
    Response: { redirect: url => url },
    setTimeout: callback => timeouts.push(callback),
    chrome: {
      declarativeNetRequest: {
        getDynamicRules: async () => background.dynamicRules,
        async updateDynamicRules({ addRules }) {
          background.dynamicRules = addRules;
        },
        async updateSessionRules({ removeRuleIds = [], addRules = [] }) {
          const ids = new Set(rules.keys()).difference(new Set(removeRuleIds));
          for (const { id, condition } of addRules) {
            if (ids.has(id) || condition.responseHeaders?.length === 0) {
              throw new Error("Invalid rule");
            }
          }
          for (const id of removeRuleIds) {
            rules.delete(id);
          }
          for (const rule of addRules) {
            rules.set(rule.id, rule);
          }
        },
      },
      runtime: {
        getURL: path =>
          `chrome-extension://${EXTENSION_ID}/${path.replace(/^\//, "")}`,
        onConnect: createEvent("connect"),
        onMessage: createEvent("message"),
      },
      storage,
      tabs: {
        update: (tabId, { url }) => background.updatedTabs.push([tabId, url]),
      },
      webNavigation: {
        onBeforeNavigate: createEvent("beforeNavigate"),
        onErrorOccurred: createEvent("navigationError"),
      },
      webRequest: { onSendHeaders: createEvent("sendHeaders") },
    },
  };
  sandbox.self = {
    addEventListener: (name, listener) =>
      createEvent(name).addListener(listener),
  };
  vm.createContext(sandbox);
  for (const script of scripts) {
    script.runInContext(sandbox);
  }
  return background;
}

function getParentOrigin(sender) {
  let response;
  loadBackground().listeners.message.dispatch(
    { action: "getParentOrigin" },
    sender,
    value => {
      response = value;
    }
  );
  return response;
}

describe("pdfHandler", function () {
  describe("getParentOrigin", function () {
    // `web/chromecom.js` compares this reply against `file:` and
    // `chrome-extension:` before embedding a local PDF, so a reply of
    // `undefined` silently disables that check.
    it("returns the origin of a remote tab", function () {
      expect(
        getParentOrigin({ tab: { url: "https://example.com/a/b.pdf" } })
      ).toEqual("https://example.com");
      expect(
        getParentOrigin({ tab: { url: "http://example.com:8080/b.pdf" } })
      ).toEqual("http://example.com:8080");
    });

    it("returns the origin of an extension tab", function () {
      expect(
        getParentOrigin({
          tab: { url: `chrome-extension://${EXTENSION_ID}/content/web/v.html` },
        })
      ).toEqual(`chrome-extension://${EXTENSION_ID}`);
    });

    it("returns the file scheme for a local tab", function () {
      expect(getParentOrigin({ tab: { url: "file:///tmp/a.pdf" } })).toEqual(
        "file://"
      );
    });

    it("returns the full URL when there is no authority", function () {
      expect(
        getParentOrigin({ tab: { url: "data:application/pdf,%25PDF-1.7" } })
      ).toEqual("data:application/pdf,%25PDF-1.7");
    });

    it("returns an empty string when the tab URL is unavailable", function () {
      expect(getParentOrigin({})).toEqual("");
      expect(getParentOrigin({ tab: {} })).toEqual("");
    });
  });

  describe("redirect rules", function () {
    it("uses the last known managed preference when it loads slowly", async function () {
      for (const [last, expected] of [
        [undefined, true],
        [false, false],
      ]) {
        const { promise, resolve } = Promise.withResolvers();
        const background = loadBackground({
          local:
            last === undefined ? {} : { managedOpenPdfAutomatically: last },
          managed: promise,
        });
        await background.settle();
        expect(background.dynamicRules.length).toEqual(0);

        background.runTimeouts();
        await background.settle();
        expect(background.dynamicRules.length > 0).toEqual(expected);

        // The managed value is the opposite of what was assumed.
        resolve({ openPdfAutomatically: !expected });
        await background.settle();
        expect(background.dynamicRules.length > 0).toEqual(!expected);
        expect(background.storage.local.data).toEqual({
          managedOpenPdfAutomatically: !expected,
        });
      }
    });

    it("ignores a test rule which was left over", async function () {
      const background = loadBackground({
        sessionRules: [{ id: 123456, condition: {} }],
      });
      await background.settle();
      expect(background.dynamicRules.length).toBeGreaterThan(0);
      expect(background.sessionRules.size).toEqual(0);
    });
  });

  describe("Referer", function () {
    const url = "https://example.com/a.pdf";
    const referer = "https://example.com/page.html";

    // Connect like the viewer, and return the rule which sets the Referer.
    async function getRefererRule(background, sender) {
      const port = {
        name: "chromecom-referrer",
        onDisconnect: new MockEvent(),
        onMessage: new MockEvent(),
        postMessage: () => {},
        sender,
      };
      background.listeners.connect.dispatch(port);
      port.onMessage.dispatch({ dnrRequestId: 1, requestUrl: url });
      await background.settle();
      return background.sessionRules.get(1);
    }

    it("is kept when the viewer is in another frame than the PDF", async function () {
      const background = loadBackground();
      await background.settle();
      background.listeners.sendHeaders.dispatch({
        tabId: 3,
        frameId: 5,
        method: "GET",
        requestHeaders: [{ name: "Referer", value: referer }],
        type: "object",
        url,
      });
      const rule = await getRefererRule(background, {
        frameId: 6,
        tab: { id: 3 },
      });
      expect(rule.action.requestHeaders[0].value).toEqual(referer);
      expect(rule.condition.tabIds).toEqual([3]);
    });

    it("is kept when the viewer is not in a tab", async function () {
      const background = loadBackground();
      await background.settle();
      background.listeners.sendHeaders.dispatch({
        tabId: -1,
        frameId: 5,
        method: "GET",
        requestHeaders: [{ name: "Referer", value: referer }],
        type: "sub_frame",
        url,
      });
      const rule = await getRefererRule(background, { frameId: 5 });
      expect(rule.condition.tabIds).toEqual([-1]);
    });
  });

  describe("extension URL router", function () {
    const base = `chrome-extension://${EXTENSION_ID}/`;
    const url = `${base}https://example.com/a.pdf`;
    const viewerUrl = `${base}content/web/viewer.html?file=https%3A%2F%2Fexample.com%2Fa.pdf`;

    it("opens the viewer when a tab or a frame is reloaded", function () {
      const { listeners } = loadBackground();
      for (const [destination, mode, expected] of [
        ["document", "navigate", viewerUrl],
        ["iframe", "navigate", viewerUrl],
        ["", "cors", undefined],
      ]) {
        let response;
        listeners.fetch.dispatch({
          request: { destination, mode, url },
          respondWith(value) {
            response = value;
          },
        });
        expect(response).toEqual(expected);
      }
    });

    it("opens the viewer when the extension URL is missing", function () {
      const { listeners, updatedTabs } = loadBackground();
      listeners.navigationError.dispatch({
        error: "net::ERR_FILE_NOT_FOUND",
        frameId: 0,
        tabId: 3,
        url,
      });
      expect(updatedTabs).toEqual([[3, viewerUrl]]);
    });

    it("doesn't open the viewer when the user went to another page", function () {
      const { listeners, updatedTabs } = loadBackground();
      listeners.navigationError.dispatch({
        error: "net::ERR_ABORTED",
        frameId: 0,
        tabId: 3,
        url,
      });
      expect(updatedTabs).toEqual([]);
    });
  });
});
