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

// Modified in aukpdf.js, a fork of PDF.js: see README.md.

import { EventBus } from "../../web/event_utils.js";
import { isNodeJS } from "../../src/shared/util.js";
import { PDFLinkService } from "../../web/pdf_link_service.js";

describe("PDFLinkService", function () {
  describe("custom viewer", function () {
    let linkService, viewer;

    beforeEach(function () {
      viewer = {
        currentPageNumber: 1,
        pagesRotation: 0,
        scrollPageIntoView: jasmine.createSpy("scrollPageIntoView"),
      };
      linkService = new PDFLinkService({ eventBus: new EventBus() });
      linkService.setDocument({ pagesMapper: { pagesNumber: 5 } });
      linkService.setViewer(viewer);
    });

    it("navigates with a hash", function () {
      linkService.setHash("page=3");
      expect(viewer.currentPageNumber).toEqual(3);

      linkService.setHash("page=2&zoom=100&highlight=1,2,3,4");
      expect(viewer.scrollPageIntoView).toHaveBeenCalledTimes(1);
      expect(viewer.scrollPageIntoView.calls.first().args[0].pageNumber).toBe(
        2
      );
    });

    it("navigates to a destination", async function () {
      if (isNodeJS) {
        pending("document is not supported in Node.js.");
      }
      const destArray = [2, { name: "Fit" }];
      await linkService.goToDestination(destArray);

      viewer.getPageView = () => undefined;
      await linkService.goToDestination(destArray);

      expect(viewer.scrollPageIntoView.calls.allArgs()).toEqual(
        Array(2).fill([
          { pageNumber: 3, destArray, ignoreDestinationZoom: false },
        ])
      );
    });
  });

  describe("focus of the page", function () {
    let eventBus, linkService, page, input;

    beforeEach(function () {
      if (isNodeJS) {
        pending("The DOM is not supported in Node.js.");
      }
      eventBus = new EventBus();
      linkService = new PDFLinkService({ eventBus });
      linkService.setDocument({ pagesMapper: { pagesNumber: 5 } });
      linkService.setViewer({ scrollPageIntoView() {} });

      page = document.createElement("div");
      page.tabIndex = 0;
      input = document.createElement("input");
      document.body.append(page, input);
      document.activeElement.blur();
    });

    afterEach(function () {
      page?.remove();
      input?.remove();
    });

    const goTo = pageIndex =>
      linkService.goToDestination([pageIndex, { name: "Fit" }]);
    const render = pageNumber =>
      eventBus.dispatch("textlayerrendered", {
        source: { textLayer: { div: page } },
        pageNumber,
      });

    it("is set once the page is rendered", async function () {
      await goTo(2);
      render(2);
      expect(document.activeElement).toBe(document.body);
      render(3);
      expect(document.activeElement).toBe(page);
    });

    it("isn't set after another navigation", async function () {
      await goTo(2);
      await goTo(3);
      render(3);
      expect(document.activeElement).toBe(document.body);

      linkService.goToPage(1);
      render(4);
      expect(document.activeElement).toBe(document.body);

      await goTo(2);
      linkService.setDocument(null);
      render(3);
      expect(document.activeElement).toBe(document.body);
    });

    it("isn't taken from another element", async function () {
      await goTo(2);
      input.focus();
      render(3);
      expect(document.activeElement).toBe(input);
    });
  });

  describe("addLinkAttributes", function () {
    function createLinkService({ externalLinkEnabled = true } = {}) {
      const linkService = new PDFLinkService();
      linkService.externalLinkEnabled = externalLinkEnabled;
      return linkService;
    }

    // Use a plain object instead of a real DOM element so tests run in Node.js.
    function createLink() {
      return { href: "", title: "", target: "", rel: "" };
    }

    it("sets href and title for a plain URL", function () {
      const linkService = createLinkService();
      const link = createLink();

      linkService.addLinkAttributes(link, "https://example.com/path");

      expect(link.href).toEqual("https://example.com/path");
      expect(link.title).toEqual("https://example.com/path");
    });

    it("strips userinfo from the title to prevent hostname spoofing", function () {
      const linkService = createLinkService();
      const link = createLink();

      // URL with username that looks like a trusted domain.
      linkService.addLinkAttributes(
        link,
        "https://trusted.example@attacker.example/path"
      );

      expect(link.href).toEqual(
        "https://trusted.example@attacker.example/path"
      );
      expect(link.title).toEqual("https://attacker.example/path");
    });

    it("strips username and password from the title", function () {
      const linkService = createLinkService();
      const link = createLink();

      linkService.addLinkAttributes(
        link,
        "https://user:password@example.com/path"
      );

      expect(link.href).toEqual("https://user:password@example.com/path");
      expect(link.title).toEqual("https://example.com/path");
    });

    it("strips only username (no password) from the title", function () {
      const linkService = createLinkService();
      const link = createLink();

      linkService.addLinkAttributes(link, "https://user@example.com/page");

      expect(link.href).toEqual("https://user@example.com/page");
      expect(link.title).toEqual("https://example.com/page");
    });

    it("does not alter the title when there is no userinfo", function () {
      const linkService = createLinkService();
      const link = createLink();

      linkService.addLinkAttributes(
        link,
        "https://example.com/path?q=1#anchor"
      );

      expect(link.title).toEqual("https://example.com/path?q=1#anchor");
    });

    it("disables the link and prefixes the title when externalLinkEnabled is false", function () {
      const linkService = createLinkService({ externalLinkEnabled: false });
      const link = createLink();

      linkService.addLinkAttributes(link, "https://example.com/path");

      expect(link.href).toEqual("");
      expect(link.title).toEqual("Disabled: https://example.com/path");
    });

    it("strips userinfo from the title even when the link is disabled", function () {
      const linkService = createLinkService({ externalLinkEnabled: false });
      const link = createLink();

      linkService.addLinkAttributes(
        link,
        "https://trusted.example@attacker.example/path"
      );

      expect(link.href).toEqual("");
      expect(link.title).toEqual("Disabled: https://attacker.example/path");
    });
  });
});
