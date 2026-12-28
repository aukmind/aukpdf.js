/* Copyright 2024 Mozilla Foundation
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
  awaitPromise,
  closePages,
  createPromise,
  decodePNG,
  getAnnotationSelector,
  getRect,
  getSpanRectFromText,
  loadAndWait,
  pinch,
  scrollIntoView,
  showViewsManager,
  switchToEditor,
  waitAndClick,
  waitForBrowserTrip,
  waitForPageChanging,
  waitForPageRendered,
  waitForTextToBe,
  withPages,
} from "./test_utils.mjs";
import path from "path";

const __dirname = import.meta.dirname;

async function openLayersView(page) {
  await showViewsManager(page);
  await waitAndClick(page, "#viewsManagerSelectorButton");
  await waitAndClick(page, "#layersViewMenu");

  const selector = "#layersView input[type='checkbox']";
  await page.waitForSelector(selector);
  return page.$$(selector);
}

// The viewer handles a scroll in the next animation frame.
async function waitForScroll(page) {
  await waitForBrowserTrip(page);
  await waitForBrowserTrip(page);
}

describe("PDF viewer", () => {
  describe("EFOpen attachments", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "auth-event-ef-open.pdf",
        ".textLayer .endOfContent",
        "page-fit"
      );
    });

    afterEach(async () => {
      if (pages) {
        await closePages(pages);
      }
    });

    it("keeps rendering after cancelling attachment password prompt", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // Open the views manager sidebar.
          await showViewsManager(page);

          // Open the view selector menu.
          await page.click("#viewsManagerSelectorButton");

          // Check that the attachments option is not disabled.
          await page.waitForSelector("#attachmentsViewMenu", { visible: true });
          const attachmentsEnabled = await page.$eval(
            "#attachmentsViewMenu",
            el => !el.disabled
          );
          expect(attachmentsEnabled)
            .withContext(`In ${browserName}`)
            .toBeTrue();

          // Switch to the attachments view.
          await page.click("#attachmentsViewMenu");
          await page.waitForSelector("#attachmentsView a", { timeout: 0 });

          await page.click("#attachmentsView a");
          await page.waitForSelector("#passwordDialog[open]", { timeout: 0 });
          await waitAndClick(page, "#passwordCancel");

          const stillRendered = await page.evaluate(() => {
            const textLayer = document.querySelector(
              ".page[data-page-number='1'] .textLayer .endOfContent"
            );
            const canvas = document.querySelector(
              ".page[data-page-number='1'] canvas"
            );
            return !!textLayer && !!canvas;
          });
          expect(stillRendered).withContext(`In ${browserName}`).toBeTrue();
        })
      );
    });
  });

  describe("Zoom origin", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        "page-width",
        null,
        { page: 2 }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    async function zoomAt(page, point, scale) {
      const handlePromise = await createPromise(page, resolve => {
        const callback = e => {
          if (e.pageNumber === 2) {
            window.PDFViewerApplication.eventBus.off(
              "textlayerrendered",
              callback
            );
            resolve();
          }
        };
        window.PDFViewerApplication.eventBus.on("textlayerrendered", callback);
      });

      await page.evaluate(
        (scaleFactor, origin) => {
          window.PDFViewerApplication.pdfViewer.updateScale({
            drawingDelay: 0,
            scaleFactor,
            origin,
          });
        },
        scale,
        point
      );

      await awaitPromise(handlePromise);
    }

    it("supports specifying a custom origin", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // We use this text span of page 2 because:
          // - it's in the visible area even when zooming at page-width
          // - it's small, so it easily catches if the page moves too much
          // - it's in a "random" position: not near the center of the
          //   viewport, and not near the borders
          const text = "guards";

          const rect = await getSpanRectFromText(page, 2, text);
          const originX = rect.x + rect.width / 2;
          const originY = rect.y + rect.height / 2;
          const origin = [originX, originY];

          for (const scale of [2, 0.8]) {
            await zoomAt(page, origin, scale);

            const { x, y, width, height } = await getSpanRectFromText(
              page,
              2,
              text
            );
            const context = `In ${browserName} after zooming by ${scale}`;
            expect(originX).withContext(context).toBeGreaterThanOrEqual(x);
            expect(originX)
              .withContext(context)
              .toBeLessThanOrEqual(x + width);
            expect(originY).withContext(context).toBeGreaterThanOrEqual(y);
            expect(originY)
              .withContext(context)
              .toBeLessThanOrEqual(y + height);
          }
        })
      );
    });
  });

  describe("Zoom with the mouse wheel", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty.pdf", ".textLayer .endOfContent", 1000);
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that we can zoom with the mouse wheel and pressed control key", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.keyboard.down("Control");
          let zoom = 10;
          const zoomGetter = () =>
            page.evaluate(
              () => window.PDFViewerApplication.pdfViewer.currentScale
            );
          while (zoom > 0.1) {
            await page.mouse.wheel({ deltaY: 100 });
            zoom = await zoomGetter();
          }
          while (zoom < 10) {
            await page.mouse.wheel({ deltaY: -100 });
            zoom = await zoomGetter();
          }
          await page.keyboard.up("Control");
        })
      );
    });
  });

  describe("Zoom while scrolling (bug 1915803)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        "page-width"
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("allows pinching during scrolling while blocking Ctrl+wheel", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          for (const { scrolling, ctrlKeyDown, zoomed } of [
            { scrolling: true, ctrlKeyDown: true, zoomed: false },
            { scrolling: true, ctrlKeyDown: false, zoomed: true },
            { scrolling: false, ctrlKeyDown: true, zoomed: true },
          ]) {
            // Check in an animation frame: a zoom moves the scroll position
            // synchronously but the `scroll` event only comes with the next
            // frame, before the rAF callbacks.
            await page.waitForFunction(
              () =>
                new Promise(resolve => {
                  requestAnimationFrame(() =>
                    resolve(!window.PDFViewerApplication._isScrolling)
                  );
                })
            );
            const result = await page.evaluate(
              (shouldScroll, withCtrlKey) => {
                const app = window.PDFViewerApplication;
                const zoom = () => {
                  if (withCtrlKey) {
                    // Don't use `page.keyboard.down/up`: the key must be
                    // pressed in the same task as the wheel event.
                    window.dispatchEvent(
                      new KeyboardEvent("keydown", { key: "Control" })
                    );
                  }
                  const { currentScale } = app.pdfViewer;
                  const isScrolling = app._isScrolling;
                  window.dispatchEvent(
                    new WheelEvent("wheel", {
                      // Use a full tick for Ctrl+wheel, less for pinching.
                      deltaY: withCtrlKey ? -30 : -3,
                      deltaMode: WheelEvent.DOM_DELTA_PIXEL,
                      ctrlKey: true,
                      cancelable: true,
                    })
                  );
                  if (withCtrlKey) {
                    window.dispatchEvent(
                      new KeyboardEvent("keyup", { key: "Control" })
                    );
                  }
                  return {
                    isScrolling,
                    zoomed: app.pdfViewer.currentScale !== currentScale,
                  };
                };
                if (!shouldScroll) {
                  return zoom();
                }

                const container = document.getElementById("viewerContainer");
                return new Promise(resolve => {
                  // Dispatch within the scroll listener, after the viewer sets
                  // `_isScrolling`, so scrollend or its timeout can't reset it
                  // before the wheel event is handled.
                  container.addEventListener("scroll", () => resolve(zoom()), {
                    once: true,
                  });
                  container.scrollBy({ top: 1000 });
                });
              },
              scrolling,
              ctrlKeyDown
            );
            expect(result)
              .withContext(
                `In ${browserName}: scrolling=${scrolling}, ctrlKeyDown=${ctrlKeyDown}`
              )
              .toEqual({ isScrolling: scrolling, zoomed });
          }
        })
      );
    });
  });

  describe("Zoom commands", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".textLayer .endOfContent");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that zoom commands don't scroll the document", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          for (let i = 0; i < 10; i++) {
            await page.evaluate(() => window.PDFViewerApplication.zoomIn());
            await page.evaluate(() => window.PDFViewerApplication.zoomReset());
            await page.waitForSelector(
              `.page[data-page-number="1"] .textLayer .endOfContent`
            );
            const scrollTop = await page.evaluate(
              () => document.getElementById("viewerContainer").scrollTop
            );
            expect(scrollTop < 100)
              .withContext(`In ${browserName}`)
              .toBeTrue();
          }
        })
      );
    });
  });

  describe("Zoom right after a page change", () => {
    it("must stay on the new page", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const pageNumbers = await page.evaluate(() => {
            const { pdfViewer } = window.PDFViewerApplication;
            // No scroll event is handled in between.
            pdfViewer.currentPageNumber = 10;
            pdfViewer.currentScale = 0.7;
            const zoomed = pdfViewer.currentPageNumber;
            pdfViewer.scrollPageIntoView({ pageNumber: 4 });
            pdfViewer.currentScale = 0.6;
            return [zoomed, pdfViewer.currentPageNumber];
          });
          expect(pageNumbers).withContext(`In ${browserName}`).toEqual([10, 4]);
        }
      );
    });
  });

  describe("CSS-only zoom", () => {
    describe("triggers when going bigger than maxCanvasPixels", () => {
      let pages;

      const MAX_CANVAS_PIXELS = new Map();

      beforeEach(async () => {
        pages = await loadAndWait(
          "tracemonkey.pdf",
          ".textLayer .endOfContent",
          null,
          null,
          async (page, browserName) => {
            const ratio = await page.evaluate(() => window.devicePixelRatio);
            const maxCanvasPixels = 1_000_000 * ratio ** 2;
            MAX_CANVAS_PIXELS.set(browserName, maxCanvasPixels);

            return { maxCanvasPixels };
          }
        );

        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const handle = await waitForPageRendered(page);
            if (
              await page.evaluate(() => {
                if (
                  window.PDFViewerApplication.pdfViewer.currentScale !== 0.5
                ) {
                  window.PDFViewerApplication.pdfViewer.currentScale = 0.5;
                  return true;
                }
                return false;
              })
            ) {
              await awaitPromise(handle);
            }
          })
        );
      });

      afterEach(async () => {
        await closePages(pages);
      });

      function getCanvasSize(page) {
        return page.evaluate(() => {
          const canvas = window.document.querySelector(".canvasWrapper canvas");
          return canvas.width * canvas.height;
        });
      }

      // MAX_CANVAS_PIXELS must be big enough that the originally rendered
      // canvas still has enough space to grow before triggering CSS-only zoom
      it("test correctly configured", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const canvasSize = await getCanvasSize(page);

            expect(canvasSize)
              .withContext(`In ${browserName}`)
              .toBeLessThan(MAX_CANVAS_PIXELS.get(browserName) / 4);
            expect(canvasSize)
              .withContext(`In ${browserName}`)
              .toBeGreaterThan(MAX_CANVAS_PIXELS.get(browserName) / 16);
          })
        );
      });

      it("does not trigger CSS-only zoom below maxCanvasPixels", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const originalCanvasSize = await getCanvasSize(page);
            const factor = 2;

            const handle = await waitForPageRendered(page, 1);
            await page.evaluate(scaleFactor => {
              window.PDFViewerApplication.pdfViewer.increaseScale({
                drawingDelay: 0,
                scaleFactor,
              });
            }, factor);
            await awaitPromise(handle);

            const canvasSize = await getCanvasSize(page);

            expect(canvasSize)
              .withContext(`In ${browserName}`)
              .toBe(originalCanvasSize * factor ** 2);

            expect(canvasSize)
              .withContext(`In ${browserName}, MAX_CANVAS_PIXELS`)
              .toBeLessThan(MAX_CANVAS_PIXELS.get(browserName));
          })
        );
      });

      it("triggers CSS-only zoom above maxCanvasPixels", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const originalCanvasSize = await getCanvasSize(page);
            const factor = 4;

            const handle = await waitForPageRendered(page, 1);
            await page.evaluate(scaleFactor => {
              window.PDFViewerApplication.pdfViewer.increaseScale({
                drawingDelay: 0,
                scaleFactor,
              });
            }, factor);
            await awaitPromise(handle);

            const canvasSize = await getCanvasSize(page);

            expect(canvasSize)
              .withContext(`In ${browserName}`)
              .toBeLessThan(originalCanvasSize * factor ** 2);

            expect(canvasSize)
              .withContext(`In ${browserName}, <= MAX_CANVAS_PIXELS / 4`)
              .toBeLessThanOrEqual(MAX_CANVAS_PIXELS.get(browserName) / 4);

            expect(canvasSize)
              .withContext(`In ${browserName}, > MAX_CANVAS_PIXELS / 4 * 0.95`)
              .toBeGreaterThan((MAX_CANVAS_PIXELS.get(browserName) / 4) * 0.95);
          })
        );
      });
    });
  });

  describe("Canvas fits the page", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "issue18694.pdf",
        ".textLayer .endOfContent",
        "page-width",
        null,
        { capCanvasAreaFactor: -1 }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that canvas perfectly fits the page whatever the zoom level is", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // The pdf has a single page with a red background.
          // We set the viewer background to red, because when screenshoting
          // some part of the viewer background can be visible.
          // But here we don't care about the viewer background: we only
          // care about the page background and the canvas default color.
          await page.evaluate(() => {
            document.body.style.background = "#ff0000";
          });

          for (let i = 0; ; i++) {
            const handle = await waitForPageRendered(page);
            await page.evaluate(() => window.PDFViewerApplication.zoomOut());
            await awaitPromise(handle);
            await scrollIntoView(page, `.page[data-page-number="1"]`);

            const element = await page.$(`.page[data-page-number="1"]`);
            const png = await element.screenshot({ type: "png" });
            const pageImage = await decodePNG(png);
            let buffer = new Uint32Array(pageImage.data.buffer);

            // Search for the first red pixel.
            const j = buffer.indexOf(0xff0000ff);
            buffer = buffer.slice(j);

            expect(buffer.every(x => x === 0xff0000ff))
              .withContext(`In ${browserName}, in the ${i}th zoom in`)
              .toBeTrue();

            const currentScale = await page.evaluate(
              () => window.PDFViewerApplication.pdfViewer.currentScale
            );
            if (currentScale <= 0.1) {
              break;
            }
          }
        })
      );
    });
  });

  describe("Canvas isn't cropped (bug 2094402)", () => {
    let pages;

    beforeEach(async () => {
      // At 60% zoom and DPR 1.5, the 489.6 x 633.6 viewport is rounded
      // down to 488 x 632 CSS pixels.
      pages = await loadAndWait(
        "bug2094402.pdf",
        ".textLayer .endOfContent",
        "60",
        {
          earlySetup: () => {
            Object.defineProperty(window, "devicePixelRatio", { value: 1.5 });
          },
        },
        { capCanvasAreaFactor: -1 },
        { width: 800, height: 1000 }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must render the page edges when the page dimensions are rounded", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const wrapper = await page.$(".canvasWrapper");
          const { data, width, height } = await decodePNG(
            await wrapper.screenshot({ type: "png" })
          );
          const redAt = (x, y) => data[4 * (y * width + x)];

          // The PDF has a black frame on a white background. Check each
          // midpoint away from the corners, where two edges meet.
          expect(redAt(Math.floor(width / 2), height - 1))
            .withContext(`In ${browserName}, bottom edge`)
            .toBeLessThan(0x40);
          expect(redAt(width - 1, Math.floor(height / 2)))
            .withContext(`In ${browserName}, right edge`)
            .toBeLessThan(0x40);
        })
      );
    });

    it("must keep the canvas dimensions when a page is redrawn", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const getCanvasSize = () =>
            page.$eval(".canvasWrapper canvas", ({ width, height }) => [
              width,
              height,
            ]);
          const size = await getCanvasSize();

          // Simulate the page being evicted from the cache and redrawn.
          const handle = await waitForPageRendered(page);
          await page.evaluate(() => {
            const { pdfViewer } = window.PDFViewerApplication;
            pdfViewer.getPageView(0).reset();
            pdfViewer.update();
          });
          await awaitPromise(handle);

          expect(await getCanvasSize())
            .withContext(`In ${browserName}`)
            .toEqual(size);
        })
      );
    });
  });

  describe("Page background under the canvas (bug 2070624)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".textLayer .endOfContent");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must only paint the page background when there's no main canvas", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const getBackgroundColor = pageNumber =>
            page.evaluate(
              n =>
                getComputedStyle(
                  document.querySelector(`.page[data-page-number="${n}"]`)
                ).backgroundColor,
              pageNumber
            );

          expect(await getBackgroundColor(1))
            .withContext(`In ${browserName}, rendered page`)
            .toEqual("rgba(0, 0, 0, 0)");
          expect(await getBackgroundColor(14))
            .withContext(`In ${browserName}, not rendered page`)
            .toEqual("rgb(255, 255, 255)");

          const handle = await waitForPageRendered(page, 1);
          await page.evaluate(() => window.PDFViewerApplication.zoomIn());
          await awaitPromise(handle);

          expect(await getBackgroundColor(1))
            .withContext(`In ${browserName}, re-rendered page`)
            .toEqual("rgba(0, 0, 0, 0)");

          const redrawHandle = await waitForPageRendered(page, 1);
          const backgroundAfterReset = await page.evaluate(() => {
            const { pdfViewer } = window.PDFViewerApplication;
            const pageView = pdfViewer.getPageView(0);
            pageView.reset();
            // Capture the placeholder before scheduling a redraw.
            const { backgroundColor } = getComputedStyle(pageView.div);
            pdfViewer.update();
            return backgroundColor;
          });
          await awaitPromise(redrawHandle);

          expect(backgroundAfterReset)
            .withContext(`In ${browserName}, reset page`)
            .toEqual("rgb(255, 255, 255)");
          expect(await getBackgroundColor(1))
            .withContext(`In ${browserName}, redrawn page`)
            .toEqual("rgba(0, 0, 0, 0)");
        })
      );
    });

    it("must paint the page background when a worker rendering is paused before any frame (issue 22229)", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.evaluate(() => {
            const { pdfViewer } = window.PDFViewerApplication;
            const { renderingQueue } = pdfViewer;
            // Pause at the first onContinue callback.
            renderingQueue.isHighestPriority = () => false;
            renderingQueue.renderHighestPriority = () => {};
            const pageView = pdfViewer.getPageView(0);
            pageView.reset();
            pageView.draw().catch(() => {});
          });
          await page.waitForFunction(
            () =>
              window.PDFViewerApplication.pdfViewer.getPageView(0)
                .renderingState === 2 /* RenderingStates.PAUSED */
          );

          const { isWorkerRendering, backgroundColor } = await page.evaluate(
            () => {
              const pageView =
                window.PDFViewerApplication.pdfViewer.getPageView(0);
              return {
                isWorkerRendering: pageView.renderTask.isWorkerRendering,
                backgroundColor: getComputedStyle(pageView.div).backgroundColor,
              };
            }
          );

          expect(isWorkerRendering).withContext(`In ${browserName}`).toBeTrue();
          expect(backgroundColor)
            .withContext(`In ${browserName}`)
            .toEqual("rgb(255, 255, 255)");
        })
      );
    });

    function checkBackgroundOnRenderFailure(keepCanvas) {
      return Promise.all(
        pages.map(async ([browserName, page]) => {
          const result = await page.evaluate(async keep => {
            const pageView =
              window.PDFViewerApplication.pdfViewer.getPageView(0);
            if (keep) {
              // Keep the canvas from the previous render.
              pageView.update({});
            } else {
              pageView.reset();
            }
            // Fail before graphics initialization.
            pageView._optionalContentConfigPromise = Promise.reject(
              new Error("Rendering failure")
            );
            await pageView.draw().catch(() => {});

            return {
              canvasCount: pageView.div.querySelectorAll(
                ".canvasWrapper > canvas"
              ).length,
              backgroundColor: getComputedStyle(pageView.div).backgroundColor,
            };
          }, keepCanvas);
          expect(result).withContext(`In ${browserName}`).toEqual({
            canvasCount: 0,
            backgroundColor: "rgb(255, 255, 255)",
          });
        })
      );
    }

    it("must paint the page background when rendering fails before drawing with a kept canvas (issue 22437)", async () => {
      await checkBackgroundOnRenderFailure(/* keepCanvas = */ true);
    });

    it("must paint the page background when rendering fails before drawing with a reset canvas (issue 22437)", async () => {
      await checkBackgroundOnRenderFailure(/* keepCanvas = */ false);
    });
  });

  describe("Detail view on zoom", () => {
    const BASE_MAX_CANVAS_PIXELS = 1e6;

    function setupPages(
      zoom,
      devicePixelRatio,
      capCanvasAreaFactor,
      setups = {}
    ) {
      let pages;

      beforeEach(async () => {
        pages = await loadAndWait(
          "colors.pdf",
          null,
          zoom,
          {
            // When running Firefox with Puppeteer, setting the
            // devicePixelRatio Puppeteer option does not properly set
            // the `window.devicePixelRatio` value. Set it manually.
            earlySetup: `() => {
              window.devicePixelRatio = ${devicePixelRatio};
            }`,
            ...setups,
          },
          {
            maxCanvasPixels: BASE_MAX_CANVAS_PIXELS * devicePixelRatio ** 2,
            capCanvasAreaFactor,
          },
          { height: 600, width: 800, devicePixelRatio }
        );
      });

      afterEach(async () => {
        await closePages(pages);
      });

      return function forEachPage(fn) {
        return Promise.all(
          pages.map(([browserName, page]) => fn(browserName, page))
        );
      };
    }

    function extractCanvases(pageNumber) {
      const pageOne = document.querySelector(
        `.page[data-page-number='${pageNumber}']`
      );
      return Array.from(pageOne.querySelectorAll("canvas"), canvas => {
        const { width, height } = canvas;
        const ctx = canvas.getContext("2d");
        const topLeft = ctx.getImageData(2, 2, 1, 1).data;
        const bottomRight = ctx.getImageData(width - 3, height - 3, 1, 1).data;
        return {
          size: width * height,
          width,
          height,
          topLeft: globalThis.pdfjsLib.Util.makeHexColor(...topLeft),
          bottomRight: globalThis.pdfjsLib.Util.makeHexColor(...bottomRight),
        };
      });
    }

    function waitForDetailRendered(page) {
      return createPromise(page, resolve => {
        const controller = new AbortController();
        window.PDFViewerApplication.eventBus.on(
          "pagerendered",
          ({ isDetailView }) => {
            if (isDetailView) {
              resolve();
              controller.abort();
            }
          },
          { signal: controller.signal }
        );
      });
    }

    for (const pixelRatio of [1, 2]) {
      describe(`with pixel ratio ${pixelRatio}`, () => {
        describe("setupPages()", () => {
          const forEachPage = setupPages("100%", pixelRatio, -1);

          it("sets the proper devicePixelRatio", async () => {
            await forEachPage(async (browserName, page) => {
              const devicePixelRatio = await page.evaluate(
                () => window.devicePixelRatio
              );

              expect(devicePixelRatio)
                .withContext(`In ${browserName}`)
                .toBe(pixelRatio);
            });
          });
        });

        describe("when zooming with a cap on the canvas dimensions", () => {
          const forEachPage = setupPages("10%", pixelRatio, 0);

          it("must render the detail view", async () => {
            await forEachPage(async (browserName, page) => {
              await page.waitForSelector(
                ".page[data-page-number='1'] .textLayer"
              );

              const before = await page.evaluate(extractCanvases, 1);
              expect(before.length)
                .withContext(`In ${browserName}, before`)
                .toBe(1);

              const factor = 50;
              const handle = await waitForDetailRendered(page);
              await page.evaluate(scaleFactor => {
                window.PDFViewerApplication.pdfViewer.updateScale({
                  drawingDelay: 0,
                  scaleFactor,
                });
              }, factor);
              await awaitPromise(handle);

              const after = await page.evaluate(extractCanvases, 1);
              // The page dimensions are 595x841, so the base canvas is a scale
              // version of that but the number of pixels is capped to
              // 800x600 = 480000.
              expect(after.length)
                .withContext(`In ${browserName}, after`)
                .toBe(2);
              expect(after[0].width)
                .withContext(`In ${browserName}`)
                .toBe(Math.floor(291 * pixelRatio));
              expect(after[0].height)
                .withContext(`In ${browserName}`)
                .toBe(Math.floor(411.5 * pixelRatio));

              // The dimensions of the detail canvas are capped to 800x600 but
              // it depends on the visible area which depends itself of the
              // scrollbars dimensions, hence we just check that the canvas
              // dimensions are capped.
              expect(after[1].width)
                .withContext(`In ${browserName}`)
                .toBeLessThan(810 * pixelRatio);
              expect(after[1].height)
                .withContext(`In ${browserName}`)
                .toBeLessThan(575 * pixelRatio);
              expect(after[1].size)
                .withContext(`In ${browserName}`)
                .toBeLessThan(800 * 600 * pixelRatio ** 2);
            });
          });
        });

        describe("when zooming in past max canvas size", () => {
          const forEachPage = setupPages("100%", pixelRatio, -1);

          it("must render the detail view", async () => {
            await forEachPage(async (browserName, page) => {
              await page.waitForSelector(
                ".page[data-page-number='1'] .textLayer"
              );

              const before = await page.evaluate(extractCanvases, 1);

              expect(before.length)
                .withContext(`In ${browserName}, before`)
                .toBe(1);
              expect(before[0].size)
                .withContext(`In ${browserName}, before`)
                .toBeLessThan(BASE_MAX_CANVAS_PIXELS * pixelRatio ** 2);
              expect(before[0])
                .withContext(`In ${browserName}, before`)
                .toEqual(
                  jasmine.objectContaining({
                    topLeft: "#85200c", // dark berry
                    bottomRight: "#b6d7a8", // light green
                  })
                );

              const factor = 3;
              // Check that we are going to trigger CSS zoom.
              expect(before[0].size * factor ** 2)
                .withContext(`In ${browserName}`)
                .toBeGreaterThan(BASE_MAX_CANVAS_PIXELS * pixelRatio ** 2);

              const handle = await waitForDetailRendered(page);
              await page.evaluate(scaleFactor => {
                window.PDFViewerApplication.pdfViewer.updateScale({
                  drawingDelay: 0,
                  scaleFactor,
                });
              }, factor);
              await awaitPromise(handle);

              const after = await page.evaluate(extractCanvases, 1);

              expect(after.length)
                .withContext(`In ${browserName}, after`)
                .toBe(2);
              expect(after[0].size)
                .withContext(`In ${browserName}, after (first)`)
                .toBeLessThan(4e6);
              expect(after[0])
                .withContext(`In ${browserName}, after (first)`)
                .toEqual(
                  jasmine.objectContaining({
                    topLeft: "#85200c", // dark berry
                    bottomRight: "#b6d7a8", // light green
                  })
                );
              expect(after[1].size)
                .withContext(`In ${browserName}, after (second)`)
                .toBeLessThan(4e6);
              expect(after[1])
                .withContext(`In ${browserName}, after (second)`)
                .toEqual(
                  jasmine.objectContaining({
                    topLeft: "#85200c", // dark berry
                    bottomRight: "#ff0000", // bright red
                  })
                );
            });
          });
        });

        describe("when starting already zoomed in past max canvas size", () => {
          const forEachPage = setupPages("300%", pixelRatio, -1);

          it("must render the detail view", async () => {
            await forEachPage(async (browserName, page) => {
              await page.waitForSelector(
                ".page[data-page-number='1'] canvas:nth-child(2)"
              );

              const canvases = await page.evaluate(extractCanvases, 1);

              expect(canvases.length).withContext(`In ${browserName}`).toBe(2);
              expect(canvases[0].size)
                .withContext(`In ${browserName} (first)`)
                .toBeLessThan(4e6);
              expect(canvases[0])
                .withContext(`In ${browserName} (first)`)
                .toEqual(
                  jasmine.objectContaining({
                    topLeft: "#85200c", // dark berry
                    bottomRight: "#b6d7a8", // light green
                  })
                );
              expect(canvases[1].size)
                .withContext(`In ${browserName} (second)`)
                .toBeLessThan(4e6);
              expect(canvases[1])
                .withContext(`In ${browserName} (second)`)
                .toEqual(
                  jasmine.objectContaining({
                    topLeft: "#85200c", // dark berry
                    bottomRight: "#ff0000", // bright red
                  })
                );
            });
          });

          it("must paint the page background when only the detail view is left (bug 2070624)", async () => {
            await forEachPage(async (browserName, page) => {
              await page.waitForSelector(
                ".page[data-page-number='1'] canvas:nth-child(2)"
              );

              const { canvasCount, backgroundColor } = await page.evaluate(
                () => {
                  const pageView =
                    window.PDFViewerApplication.pdfViewer.getPageView(0);
                  // Remove only the main canvas.
                  pageView._resetCanvas();
                  return {
                    canvasCount: pageView.div.querySelectorAll("canvas").length,
                    backgroundColor: getComputedStyle(pageView.div)
                      .backgroundColor,
                  };
                }
              );

              expect(canvasCount).withContext(`In ${browserName}`).toBe(1);
              expect(backgroundColor)
                .withContext(`In ${browserName}`)
                .toEqual("rgb(255, 255, 255)");
            });
          });
        });

        describe("when scrolling", () => {
          const forEachPage = setupPages("300%", pixelRatio, -1);

          it("must update the detail view", async () => {
            await forEachPage(async (browserName, page) => {
              await page.waitForSelector(
                ".page[data-page-number='1'] canvas:nth-child(2)"
              );

              const handle = await waitForDetailRendered(page);
              await page.evaluate(() => {
                const container = document.getElementById("viewerContainer");
                container.scrollTop += 1600;
                container.scrollLeft += 1100;
              });
              await awaitPromise(handle);

              const canvases = await page.evaluate(extractCanvases, 1);

              expect(canvases.length).withContext(`In ${browserName}`).toBe(2);
              expect(canvases[1].size)
                .withContext(`In ${browserName}`)
                .toBeLessThan(4e6);
              expect(canvases[1])
                .withContext(`In ${browserName}`)
                .toEqual(
                  jasmine.objectContaining({
                    topLeft: "#ff9900", // bright orange
                    bottomRight: "#ffe599", // light yellow
                  })
                );
            });
          });
        });

        describe("when scrolling little enough that the existing detail covers the new viewport", () => {
          const forEachPage = setupPages("300%", pixelRatio, -1);

          it("must not re-create the detail canvas", async () => {
            await forEachPage(async (browserName, page) => {
              const detailCanvasSelector =
                ".page[data-page-number='1'] canvas:nth-child(2)";

              await page.waitForSelector(detailCanvasSelector);

              const detailCanvasHandle = await page.$(detailCanvasSelector);

              let rendered = false;
              const handle = await waitForDetailRendered(page);
              await page.evaluate(() => {
                const container = document.getElementById("viewerContainer");
                container.scrollTop += 10;
                container.scrollLeft += 10;
              });
              awaitPromise(handle)
                .then(() => {
                  rendered = true;
                })
                .catch(() => {});

              // Give some time to the page to re-render. If it re-renders it's
              // a bug, but without waiting we would never catch it.
              await new Promise(resolve => {
                setTimeout(resolve, 100);
              });

              const isSame = await page.evaluate(
                (prev, selector) => prev === document.querySelector(selector),
                detailCanvasHandle,
                detailCanvasSelector
              );

              expect(isSame).withContext(`In ${browserName}`).toBeTrue();
              expect(rendered).withContext(`In ${browserName}`).toBeFalse();
            });
          });
        });

        describe("when scrolling to have two visible pages", () => {
          const forEachPage = setupPages("300%", pixelRatio, -1);

          it("must update the detail view", async () => {
            await forEachPage(async (browserName, page) => {
              await page.waitForSelector(
                ".page[data-page-number='1'] canvas:nth-child(2)"
              );

              const handle = await createPromise(page, resolve => {
                // wait for two 'pagerendered' events for detail views
                let second = false;
                const { eventBus } = window.PDFViewerApplication;
                eventBus.on(
                  "pagerendered",
                  function onPageRendered({ isDetailView }) {
                    if (!isDetailView) {
                      return;
                    }
                    if (!second) {
                      second = true;
                      return;
                    }
                    eventBus.off("pagerendered", onPageRendered);
                    resolve();
                  }
                );
              });
              await page.evaluate(() => {
                const container = document.getElementById("viewerContainer");
                container.scrollLeft += 600;
                container.scrollTop += 3000;
              });
              await awaitPromise(handle);

              const [canvases1, canvases2] = await Promise.all([
                page.evaluate(extractCanvases, 1),
                page.evaluate(extractCanvases, 2),
              ]);

              expect(canvases1.length)
                .withContext(`In ${browserName}, first page`)
                .toBe(2);
              expect(canvases1[1].size)
                .withContext(`In ${browserName}, first page`)
                .toBeLessThan(4e6);
              expect(canvases1[1])
                .withContext(`In ${browserName}, first page`)
                .toEqual(
                  jasmine.objectContaining({
                    topLeft: "#38761d", // dark green
                    bottomRight: "#b6d7a8", // light green
                  })
                );

              expect(canvases2.length)
                .withContext(`In ${browserName}, second page`)
                .toBe(2);
              expect(canvases2[1].size)
                .withContext(`In ${browserName}, second page`)
                .toBeLessThan(4e6);
              expect(canvases2[1])
                .withContext(`In ${browserName}, second page`)
                .toEqual(
                  jasmine.objectContaining({
                    topLeft: "#134f5c", // dark cyan
                    bottomRight: "#a2c4c9", // light cyan
                  })
                );
            });
          });
        });

        describe("pagerendered event", () => {
          const forEachPage = setupPages("100%", pixelRatio, -1, {
            eventBusSetup: eventBus => {
              globalThis.__pageRenderedEvents = [];

              eventBus.on(
                "pagerendered",
                ({ pageNumber, isDetailView, cssTransform }) => {
                  globalThis.__pageRenderedEvents.push({
                    pageNumber,
                    isDetailView,
                    cssTransform,
                  });
                }
              );
            },
          });

          it("is dispatched properly", async () => {
            await forEachPage(async (browserName, page) => {
              const getPageRenderedEvents = () =>
                page.evaluate(() => {
                  const events = globalThis.__pageRenderedEvents;
                  globalThis.__pageRenderedEvents = [];
                  return events;
                });
              const waitForPageRenderedEvent = filter =>
                page.waitForFunction(
                  filterStr =>
                    // eslint-disable-next-line no-eval
                    globalThis.__pageRenderedEvents.some(eval(filterStr)),
                  { polling: 50 },
                  String(filter)
                );

              // Initial render
              await waitForPageRenderedEvent(e => e.pageNumber === 2);
              expect(await getPageRenderedEvents())
                .withContext(`In ${browserName}, initial render`)
                .toEqual([
                  { pageNumber: 1, isDetailView: false, cssTransform: false },
                  { pageNumber: 2, isDetailView: false, cssTransform: false },
                ]);

              // Zoom-in without triggering the detail view
              await page.evaluate(() => {
                window.PDFViewerApplication.pdfViewer.updateScale({
                  drawingDelay: -1,
                  scaleFactor: 1.05,
                });
              });
              await waitForPageRenderedEvent(e => e.pageNumber === 2);
              expect(await getPageRenderedEvents())
                .withContext(`In ${browserName}, first zoom`)
                .toEqual([
                  { pageNumber: 1, isDetailView: false, cssTransform: false },
                  { pageNumber: 2, isDetailView: false, cssTransform: false },
                ]);

              // Zoom-in on the first page, triggering the detail view
              await page.evaluate(() => {
                window.PDFViewerApplication.pdfViewer.updateScale({
                  drawingDelay: -1,
                  scaleFactor: 2,
                });
              });
              await Promise.all([
                waitForPageRenderedEvent(
                  e => e.isDetailView && e.pageNumber === 1
                ),
                waitForPageRenderedEvent(e => e.pageNumber === 2),
              ]);
              expect(await getPageRenderedEvents())
                .withContext(`In ${browserName}, second zoom`)
                .toEqual([
                  { pageNumber: 1, isDetailView: false, cssTransform: false },
                  { pageNumber: 1, isDetailView: true, cssTransform: false },
                  { pageNumber: 2, isDetailView: false, cssTransform: false },
                ]);

              // Zoom-in more
              await page.evaluate(() => {
                window.PDFViewerApplication.pdfViewer.updateScale({
                  drawingDelay: -1,
                  scaleFactor: 2,
                });
              });
              await Promise.all([
                waitForPageRenderedEvent(
                  e => e.isDetailView && e.pageNumber === 1
                ),
                waitForPageRenderedEvent(e => e.pageNumber === 2),
              ]);
              expect(await getPageRenderedEvents())
                .withContext(`In ${browserName}, third zoom`)
                .toEqual([
                  { pageNumber: 1, isDetailView: false, cssTransform: true },
                  { pageNumber: 2, isDetailView: false, cssTransform: true },
                  { pageNumber: 1, isDetailView: true, cssTransform: false },
                ]);

              // Scroll to another area of the first page
              await page.evaluate(() => {
                const container = document.getElementById("viewerContainer");
                container.scrollTop += 1600;
                container.scrollLeft += 1100;
              });
              await waitForPageRenderedEvent(e => e.isDetailView);
              expect(await getPageRenderedEvents())
                .withContext(`In ${browserName}, first scroll`)
                .toEqual([
                  { pageNumber: 1, isDetailView: true, cssTransform: false },
                ]);

              // Scroll to the second page
              await page.evaluate(() => {
                const container = document.getElementById("viewerContainer");
                const pageElement = document.querySelector(".page");
                container.scrollTop +=
                  pageElement.getBoundingClientRect().height;
              });
              await waitForPageRenderedEvent(e => e.isDetailView);
              expect(await getPageRenderedEvents())
                .withContext(`In ${browserName}, second scroll`)
                .toEqual([
                  { pageNumber: 2, isDetailView: true, cssTransform: false },
                ]);

              // Zoom-out, to not have the detail view anymore
              await page.evaluate(() => {
                window.PDFViewerApplication.pdfViewer.updateScale({
                  drawingDelay: -1,
                  scaleFactor: 0.25,
                });
              });
              await Promise.all([
                waitForPageRenderedEvent(e => e.pageNumber === 1),
                waitForPageRenderedEvent(e => e.pageNumber === 2),
              ]);
              expect(await getPageRenderedEvents())
                .withContext(`In ${browserName}, second zoom`)
                .toEqual([
                  { pageNumber: 2, isDetailView: false, cssTransform: false },
                  { pageNumber: 1, isDetailView: false, cssTransform: false },
                ]);

              const canvasesPerPage = await page.evaluate(() =>
                Array.from(
                  document.querySelectorAll(".canvasWrapper"),
                  wrapper => wrapper.childElementCount
                )
              );
              expect(canvasesPerPage)
                .withContext(`In ${browserName}, number of canvases`)
                .toEqual([1, 1]);
            });
          });
        });
      });
    }

    describe("when immediately cancelled and re-rendered", () => {
      const forEachPage = setupPages("100%", 1, -1, {
        eventBusSetup: eventBus => {
          globalThis.__pageRenderedEvents = [];
          eventBus.on("pagerendered", ({ pageNumber, isDetailView }) => {
            globalThis.__pageRenderedEvents.push({ pageNumber, isDetailView });
          });
        },
      });

      it("properly cleans up old canvases from the dom", async () => {
        await forEachPage(async (browserName, page) => {
          const waitForPageRenderedEvent = filter =>
            page.waitForFunction(
              filterStr => {
                // eslint-disable-next-line no-eval
                if (globalThis.__pageRenderedEvents.some(eval(filterStr))) {
                  globalThis.__pageRenderedEvents = [];
                  return true;
                }
                return false;
              },
              { polling: 50 },
              String(filter)
            );
          const getCanvasCount = () =>
            page.evaluate(
              () =>
                document.querySelector("[data-page-number='1'] .canvasWrapper")
                  .childElementCount
            );

          await waitForPageRenderedEvent(e => e.pageNumber === 1);

          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.updateScale({
              drawingDelay: -1,
              scaleFactor: 4,
            });
          });
          await waitForPageRenderedEvent(
            e => e.pageNumber === 1 && e.isDetailView
          );
          expect(await getCanvasCount())
            .withContext(`In ${browserName}, after the first zoom-in`)
            .toBe(2);

          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.updateScale({
              drawingDelay: -1,
              scaleFactor: 0.75,
            });
            window.PDFViewerApplication.pdfViewer.updateScale({
              drawingDelay: -1,
              scaleFactor: 0.25,
            });
          });
          await waitForPageRenderedEvent(e => e.pageNumber === 1);
          expect(await getCanvasCount())
            .withContext(`In ${browserName}, after the two zoom-out`)
            .toBe(1);
        });
      });
    });

    describe("when cancelled and re-rendered after 1 microtick", () => {
      const forEachPage = setupPages("100%", 1, -1, {
        eventBusSetup: eventBus => {
          globalThis.__pageRenderedEvents = [];
          eventBus.on("pagerendered", ({ pageNumber, isDetailView }) => {
            globalThis.__pageRenderedEvents.push({ pageNumber, isDetailView });
          });
        },
      });

      it("properly cleans up old canvases from the dom", async () => {
        await forEachPage(async (browserName, page) => {
          const waitForPageRenderedEvent = filter =>
            page.waitForFunction(
              filterStr => {
                // eslint-disable-next-line no-eval
                if (globalThis.__pageRenderedEvents.some(eval(filterStr))) {
                  globalThis.__pageRenderedEvents = [];
                  return true;
                }
                return false;
              },
              { polling: 50 },
              String(filter)
            );
          const getCanvasCount = () =>
            page.evaluate(
              () =>
                document.querySelector("[data-page-number='1'] .canvasWrapper")
                  .childElementCount
            );

          await waitForPageRenderedEvent(e => e.pageNumber === 1);

          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.updateScale({
              drawingDelay: -1,
              scaleFactor: 4,
            });
          });
          await waitForPageRenderedEvent(
            e => e.pageNumber === 1 && e.isDetailView
          );
          expect(await getCanvasCount())
            .withContext(`In ${browserName}, after the first zoom-in`)
            .toBe(2);

          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.updateScale({
              drawingDelay: -1,
              scaleFactor: 0.75,
            });
            Promise.resolve().then(() => {
              window.PDFViewerApplication.pdfViewer.updateScale({
                drawingDelay: -1,
                scaleFactor: 0.25,
              });
            });
          });
          await waitForPageRenderedEvent(e => e.pageNumber === 1);
          expect(await getCanvasCount())
            .withContext(`In ${browserName}, after the two zoom-out`)
            .toBe(1);
        });
      });
    });

    describe("when the detail view rendering is cancelled", () => {
      const forEachPage = setupPages("300%", 1, -1);

      it("must release the cancelled canvas", async () => {
        await forEachPage(async (browserName, page) => {
          await page.waitForFunction(
            () =>
              window.PDFViewerApplication.pdfViewer.getPageView(0)?.detailView
                ?.renderingState === /* RenderingStates.FINISHED = */ 3
          );

          const handle = await createPromise(page, resolve => {
            const removedCanvases = [];
            const { remove } = Element.prototype;
            Element.prototype.remove = function () {
              if (this instanceof HTMLCanvasElement) {
                removedCanvases.push(this);
              }
              remove.call(this);
            };
            const controller = new AbortController();
            window.PDFViewerApplication.eventBus.on(
              "pagerender",
              ({ source }) => {
                if (source.pageView?.detailView !== source) {
                  return;
                }
                controller.abort();
                source.reset({ keepCanvas: true });
                Element.prototype.remove = remove;
                resolve(removedCanvases.map(c => [c.width, c.height]));
              },
              { signal: controller.signal }
            );
            const container = document.getElementById("viewerContainer");
            container.scrollTop += 1600;
            container.scrollLeft += 1100;
          });
          const sizes = await awaitPromise(handle);

          expect(sizes.length)
            .withContext(`In ${browserName}`)
            .toBeGreaterThan(0);
          expect(sizes)
            .withContext(`In ${browserName}`)
            .toEqual(sizes.map(() => [0, 0]));
        });
      });
    });
  });

  describe("SecondaryToolbar", () => {
    let pages;

    function normalizeRotation(rotation) {
      return ((rotation % 360) + 360) % 360;
    }

    function waitForRotationChanging(page, pagesRotation) {
      return page.evaluateHandle(
        rotation => [
          new Promise(resolve => {
            const { eventBus } = window.PDFViewerApplication;
            eventBus.on("rotationchanging", function handler(e) {
              if (rotation === undefined || e.pagesRotation === rotation) {
                resolve();
                eventBus.off("rotationchanging", handler);
              }
            });
          }),
        ],
        normalizeRotation(pagesRotation)
      );
    }

    beforeEach(async () => {
      pages = await loadAndWait("issue18694.pdf", ".textLayer .endOfContent");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that the SecondaryToolbar doesn't close between rotations", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.click("#secondaryToolbarToggleButton");
          await page.waitForSelector("#secondaryToolbar", { visible: true });

          for (let i = 1; i <= 4; i++) {
            const secondaryToolbarIsOpen = await page.evaluate(
              () => window.PDFViewerApplication.secondaryToolbar.isOpen
            );
            expect(secondaryToolbarIsOpen)
              .withContext(`In ${browserName}`)
              .toBeTrue();

            const rotation = i * 90;
            const handle = await waitForRotationChanging(page, rotation);

            await page.click("#pageRotateCw");
            await awaitPromise(handle);

            const pagesRotation = await page.evaluate(
              () => window.PDFViewerApplication.pdfViewer.pagesRotation
            );
            expect(pagesRotation)
              .withContext(`In ${browserName}`)
              .toBe(normalizeRotation(rotation));
          }
        })
      );
    });
  });

  describe("Filename with a hash sign", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("empty%23hash.pdf", ".textLayer .endOfContent");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must extract the filename correctly", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const filename = await page.evaluate(() => document.title);

          expect(filename)
            .withContext(`In ${browserName}`)
            .toBe("empty#hash.pdf");
        })
      );
    });
  });

  describe("File param with an URL", () => {
    let pages;

    beforeEach(async () => {
      const baseURL = new URL(global.integrationBaseUrl);
      const url = `${baseURL.origin}/build/generic/web/compressed.tracemonkey-pldi-09.pdf`;
      pages = await loadAndWait(
        encodeURIComponent(url),
        ".textLayer .endOfContent"
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must load and extract the filename correctly", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const filename = await page.evaluate(() => document.title);

          expect(filename)
            .withContext(`In ${browserName}`)
            .toBe("compressed.tracemonkey-pldi-09.pdf");
        })
      );
    });
  });

  describe("File param with encoded characters (issue 20420)", () => {
    let pages;

    beforeEach(async () => {
      const baseURL = new URL(global.integrationBaseUrl);
      const url = `${baseURL.origin}/build/generic/web/compressed.tracemonkey-pldi-09.pdf?token=%2Ffoo`;
      pages = await loadAndWait(
        encodeURIComponent(url),
        ".textLayer .endOfContent"
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must not double-decode the file param", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const pdfUrl = await page.evaluate(
            () => window.PDFViewerApplication.url
          );

          expect(pdfUrl)
            .withContext(`In ${browserName}`)
            .toContain("token=%2Ffoo");
          expect(pdfUrl)
            .withContext(`In ${browserName}`)
            .not.toContain("token=/foo");
        })
      );
    });
  });

  describe("File param with a relative URL and a query string (issue 20137)", () => {
    let pages;

    beforeEach(async () => {
      // The `file` parameter is `/test/pdfs/basicapi.pdf?token=%2Ffoo`.
      pages = await loadAndWait(
        "basicapi.pdf%3Ftoken%3D%252Ffoo",
        ".textLayer .endOfContent"
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must not re-encode the file param", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const pdfUrl = await page.evaluate(
            () => window.PDFViewerApplication.url
          );

          expect(pdfUrl)
            .withContext(`In ${browserName}`)
            .toBe("/test/pdfs/basicapi.pdf?token=%2Ffoo");
        })
      );
    });
  });

  describe("Keyboard scrolling on startup (bug 843653)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".textLayer .endOfContent");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that keyboard scrolling works without having to give the focus to the viewer", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const pdfViewer = await page.evaluateHandle(
            () => window.PDFViewerApplication.pdfViewer
          );

          // The viewer should not have the focus.
          const hasFocus = await pdfViewer.evaluate(viewer =>
            viewer.container.contains(document.activeElement)
          );
          expect(hasFocus).withContext(`In ${browserName}`).toBeFalse();

          let currentPageNumber = await pdfViewer.evaluate(
            viewer => viewer.currentPageNumber
          );
          expect(currentPageNumber).withContext(`In ${browserName}`).toBe(1);

          // Press the 'PageDown' key to check that it works.
          const handle = await waitForPageChanging(page);
          await page.keyboard.press("PageDown");
          await awaitPromise(handle);

          // The second page should be displayed.
          currentPageNumber = await pdfViewer.evaluate(
            viewer => viewer.currentPageNumber
          );
          expect(currentPageNumber).withContext(`In ${browserName}`).toBe(2);
        })
      );
    });
  });

  describe("Keyboard tab order (issue 20674)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".textLayer .endOfContent");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must not stop on the viewer container when tabbing out of the toolbar", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // With its menu closed, the "Tools" button is the last focusable
          // toolbar control before the viewer container.
          await page.focus("#secondaryToolbarToggleButton");
          await page.keyboard.press("Tab");

          const activeId = await page.evaluate(
            () => document.activeElement?.id
          );
          expect(activeId)
            .withContext(`In ${browserName}`)
            .not.toBe("viewerContainer");
        })
      );
    });

    it("must still allow focusing the viewer container programmatically", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const hasFocus = await page.evaluate(() => {
            const container = document.getElementById("viewerContainer");
            container.focus();
            return document.activeElement === container;
          });
          expect(hasFocus).withContext(`In ${browserName}`).toBeTrue();
        })
      );
    });
  });

  describe("Printing can be disallowed for some pdfs (bug 1978985)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "print_protection.pdf",
        "#passwordDialog",
        null,
        null,
        { enablePermissions: true }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must check that printing is disallowed", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.waitForSelector("#printButton", {
            visible: true,
          });

          const selector = "#passwordDialog input#password";
          await page.waitForSelector(selector, { visible: true });
          await page.type(selector, "1234");
          await page.click("#passwordDialog button#passwordSubmit");

          await page.waitForSelector(".textLayer .endOfContent");

          // The print button should be hidden.
          await page.waitForSelector("#printButton", {
            hidden: true,
          });
          await page.waitForSelector("#secondaryPrint", {
            hidden: true,
          });

          await page.waitForSelector("#viewsManagerStatusActionPrint.hidden");

          const hasThrown = await page.evaluate(() => {
            try {
              window.print();
            } catch {
              return true;
            }
            return false;
          });
          expect(hasThrown).withContext(`In ${browserName}`).toBeTrue();
        })
      );
    });
  });

  describe("Save/download disabled when supportsDownloading is false", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        null,
        null,
        { supportsDownloading: false }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must hide the download buttons and skip save/download", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.waitForSelector("#downloadButton", { hidden: true });
          await waitAndClick(page, "#secondaryToolbarToggleButton");
          await page.waitForSelector("#secondaryDownload", { hidden: true });

          const triggered = await page.evaluate(async () => {
            const app = window.PDFViewerApplication;
            const calls = [];
            const saveDocument = app.pdfDocument.saveDocument.bind(
              app.pdfDocument
            );
            app.pdfDocument.saveDocument = (...args) => {
              calls.push("saveDocument");
              return saveDocument(...args);
            };

            // Each bail-out path dispatches a TESTING-only "downloadskipped"
            // event, so we can deterministically wait for all four attempts to
            // run to completion.
            let skipped = 0;
            const allSkipped = new Promise(resolve => {
              app.eventBus.on("downloadskipped", function listener() {
                if (++skipped === 4) {
                  app.eventBus.off("downloadskipped", listener);
                  resolve();
                }
              });
            });

            await app.download();
            await app.save();
            await app.downloadOrSave();
            app.eventBus.dispatch("download", { source: null });
            await allSkipped;

            return { calls, skipped, downloadManager: app.downloadManager };
          });
          expect(triggered.downloadManager)
            .withContext(`In ${browserName}`)
            .toBeNull();
          expect(triggered.calls).withContext(`In ${browserName}`).toEqual([]);
          expect(triggered.skipped).withContext(`In ${browserName}`).toBe(4);
        })
      );
    });
  });

  describe("Pinch-zoom", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        `.page[data-page-number = "1"] .endOfContent`,
        // Pin the zoom: the drift checked below is proportional to the zoom
        // level reached at the end of the pinch, and the default `page-fit`
        // depends on the size of the window.
        50
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("keeps the content under the pinch center fixed on the screen", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const rect = await getSpanRectFromText(page, 1, "type-stable");
          const originX = rect.x + rect.width / 2;
          const originY = rect.y + rect.height / 2;
          const rendered = await createPromise(page, resolve => {
            const cb = e => {
              if (e.pageNumber === 1) {
                window.PDFViewerApplication.eventBus.off(
                  "textlayerrendered",
                  cb
                );
                resolve();
              }
            };
            window.PDFViewerApplication.eventBus.on("textlayerrendered", cb);
          });
          // Spread the two fingers from 50 to 200 pixels apart: the first
          // moves are swallowed until the distance between them changed by
          // more than 35 pixels, hence a zoom factor of about 200/85 = 2.4.
          await pinch(page, {
            centerX: originX,
            centerY: originY,
            startGap: 25,
            endGap: 100,
          });
          await awaitPromise(rendered);

          const spanHandle = await page.evaluateHandle(() =>
            Array.from(
              document.querySelectorAll(
                '.page[data-page-number="1"] .textLayer span'
              )
            ).find(span => span.textContent.includes("type-stable"))
          );
          expect(await spanHandle.isIntersectingViewport())
            .withContext(`In ${browserName}`)
            .toBeTrue();

          // The text which was under the fingers must still be at the same
          // height: only vertically because a page which is larger than its
          // container isn't centered in it anymore.
          // A few pixels are tolerated because the origin is preserved by
          // scrolling: Chrome snaps the scroll offsets to the device pixels and
          // the discarded fractions show up as a small drift. It's exact in
          // Firefox, which keeps them.
          const newRect = await getSpanRectFromText(page, 1, "type-stable");
          expect(Math.abs(newRect.y + newRect.height / 2 - originY))
            .withContext(`In ${browserName}`)
            .toBeLessThan(5);
        })
      );
    });

    it("keeps the content under the fingers when they also move", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const rect = await getSpanRectFromText(page, 1, "type-stable");
          const originX = rect.x + rect.width / 2;
          const originY = rect.y + rect.height / 2;
          const centerDeltaY = -100;
          const rendered = await createPromise(page, resolve => {
            const cb = e => {
              if (e.pageNumber === 1) {
                window.PDFViewerApplication.eventBus.off(
                  "textlayerrendered",
                  cb
                );
                resolve();
              }
            };
            window.PDFViewerApplication.eventBus.on("textlayerrendered", cb);
          });
          // Spread the fingers, like above, but move them up at the same time:
          // the zoom origin then follows the gesture instead of being fixed.
          await pinch(page, {
            centerX: originX,
            centerY: originY,
            centerDeltaY,
            startGap: 25,
            endGap: 100,
          });
          await awaitPromise(rendered);

          // The text which was under the fingers must have followed them, hence
          // the same tolerance as above applies.
          const newRect = await getSpanRectFromText(page, 1, "type-stable");
          expect(
            Math.abs(newRect.y + newRect.height / 2 - (originY + centerDeltaY))
          )
            .withContext(`In ${browserName}`)
            .toBeLessThan(5);
        })
      );
    });

    it("keeps the page under the pinch center far from the document start (bug 2100636)", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const pageNumber = "12";
          await page.evaluate(n => {
            window.PDFViewerApplication.pdfViewer.currentPageNumber = Number(n);
          }, pageNumber);
          const selector = `.page[data-page-number = "${pageNumber}"]`;
          await page.waitForSelector(`${selector} .endOfContent`);

          const { x, y, width, height } = await getRect(page, selector);
          const centerX = x + width / 2;
          const centerY = y + height / 2;
          const getState = () =>
            page.evaluate(
              (cx, cy) => ({
                scale: window.PDFViewerApplication.pdfViewer.currentScale,
                pageNumber: document.elementFromPoint(cx, cy)?.closest(".page")
                  ?.dataset.pageNumber,
              }),
              centerX,
              centerY
            );

          let state = await getState();
          expect(state.pageNumber).withContext(browserName).toBe(pageNumber);
          for (const [startGap, endGap] of [
            [25, 100],
            [100, 25],
          ]) {
            await pinch(page, { centerX, centerY, startGap, endGap });
            const previousScale = state.scale;
            state = await getState();
            const context = `In ${browserName}, ${startGap} -> ${endGap}`;
            expect(state.scale).withContext(context).not.toBe(previousScale);
            expect(state.pageNumber).withContext(context).toBe(pageNumber);
          }
        })
      );
    });

    it("keeps pinching when going from three fingers back to two", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const getScale = () =>
            page.evaluate(
              () => window.PDFViewerApplication.pdfViewer.currentScale
            );
          const centerX = 300,
            centerY = 400;
          const initialScale = await getScale();
          const minDistance = await page.evaluate(
            () =>
              window.PDFViewerApplication._touchManager
                .MIN_TOUCH_DISTANCE_TO_PINCH
          );
          let scale;

          // Spread the two fingers well past the dead zone, which zooms in.
          await pinch(page, {
            centerX,
            centerY,
            startGap: 25,
            endGap: 100,
            beforeEnd: async ([finger0, finger1]) => {
              scale = await getScale();
              expect(scale)
                .withContext(`In ${browserName}`)
                .toBeGreaterThan(initialScale);

              // A third finger lands and is lifted right away: the pinch in
              // progress mustn't have to earn the dead zone all over again.
              const finger2 = await page.touchscreen.touchStart(
                centerX,
                centerY + 200
              );
              await finger2.end();

              // Hence this move, at half the dead-zone distance, still zooms.
              await finger1.move(centerX + 100 + minDistance / 2, centerY);
            },
          });

          expect(await getScale())
            .withContext(`In ${browserName}`)
            .toBeGreaterThan(scale);
        })
      );
    });
  });

  describe("Two-finger pan", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        `.page[data-page-number = "1"] .endOfContent`
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    const getScrollTop = page =>
      page.evaluate(() => document.querySelector("#viewerContainer").scrollTop);

    // Return the scroll delta for a two-finger translation without scaling.
    async function twoFingerDrag(page, dy) {
      const before = await getScrollTop(page);
      await pinch(page, {
        centerX: 200,
        centerY: 400,
        centerDeltaY: dy,
        startGap: 50,
      });
      return (await getScrollTop(page)) - before;
    }

    it("scrolls the viewer when two fingers move together", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const scale = await page.evaluate(
            () => window.PDFViewerApplication.pdfViewer.currentScale
          );

          const scrolled = await twoFingerDrag(page, -150);

          // A pure pan changes the scroll position, not the scale. The content
          // follows the fingers, hence the scrolling matches their movement: a
          // few pixels are tolerated because Chrome snaps the scroll offsets to
          // the device pixels.
          expect(scrolled)
            .withContext(`In ${browserName}`)
            .toBeGreaterThan(145);
          expect(scrolled).withContext(`In ${browserName}`).toBeLessThan(155);
          expect(
            await page.evaluate(
              () => window.PDFViewerApplication.pdfViewer.currentScale
            )
          )
            .withContext(`In ${browserName}`)
            .toEqual(scale);
        })
      );
    });

    it("scrolls the viewer in highlighting mode", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // The text layer sets `touch-action: none` in this mode, hence the
          // scrolling below can only come from this manager, not from the
          // browser.
          await switchToEditor("Highlight", page);
          await page.waitForSelector(".textLayer.highlighting");

          const scrolled = await twoFingerDrag(page, -150);
          expect(scrolled)
            .withContext(`In ${browserName}`)
            .toBeGreaterThan(145);
          expect(scrolled).withContext(`In ${browserName}`).toBeLessThan(155);
        })
      );
    });

    it("doesn't pan while a dialog is open", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.click("#secondaryToolbarToggleButton");
          await page.waitForSelector("#secondaryToolbar", { visible: true });
          await page.click("#documentProperties");
          await page.waitForSelector("#documentPropertiesDialog", {
            visible: true,
          });

          expect(await twoFingerDrag(page, -150))
            .withContext(`In ${browserName}`)
            .toEqual(0);
        })
      );
    });
  });

  describe("Hand tool", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "multimedia_annotations.pdf",
        getAnnotationSelector("4R"),
        200
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("leaves the controls of an embedded video alone", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const annotation = getAnnotationSelector("4R");
          await waitAndClick(page, `${annotation} .mediaPlayButton`);
          await page.waitForSelector(`${annotation} video`);
          await page.evaluate(() => {
            window.PDFViewerApplication.pdfCursorTools.switchTool(1);
          });

          const mouseDownPrevented = selector =>
            page.$eval(selector, el => {
              const event = new MouseEvent("mousedown", {
                bubbles: true,
                cancelable: true,
              });
              el.dispatchEvent(event);
              document.dispatchEvent(new MouseEvent("mouseup"));
              return event.defaultPrevented;
            });

          expect(await mouseDownPrevented(".page"))
            .withContext(`In ${browserName}, page`)
            .toBeTrue();
          expect(await mouseDownPrevented(`${annotation} video`))
            .withContext(`In ${browserName}, video`)
            .toBeFalse();
        })
      );
    });
  });

  describe("Outline tree shift-click toggle (PR 20740)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "nested_outline.pdf",
        "#viewsManagerToggleButton"
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("should only toggle the clicked item's subtree, not the whole outline", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // Open the sidebar.
          await showViewsManager(page);

          // Switch to outline view.
          await page.click("#viewsManagerSelectorButton");
          await page.waitForSelector("#outlinesViewMenu", { visible: true });
          await page.click("#outlinesViewMenu");

          // Wait for the outline tree to render with nesting (toggle buttons).
          await page.waitForSelector("#outlinesView.withNesting");

          // Initially all three top-level togglers must be expanded.
          const initialHiddenCount = await page.$$eval(
            "#outlinesView > .treeItem > .treeItemToggler",
            togglers =>
              togglers.filter(t => t.classList.contains("treeItemsHidden"))
                .length
          );
          expect(initialHiddenCount).withContext(`In ${browserName}`).toBe(0);

          // Shift-click the first top-level toggler (section "1. Introduction")
          // to collapse only its subtree.
          // The toggler has width/height 0 (visual content via ::before), so
          // we dispatch the MouseEvent directly rather than using page.click().
          await page.evaluate(() => {
            const toggler = document.querySelector(
              "#outlinesView > .treeItem:nth-child(1) > .treeItemToggler"
            );
            toggler.dispatchEvent(
              new MouseEvent("click", {
                shiftKey: true,
                bubbles: true,
                cancelable: true,
              })
            );
          });

          // Section 1's toggler must now be collapsed.
          const section1Collapsed = await page.$eval(
            "#outlinesView > .treeItem:nth-child(1) > .treeItemToggler",
            t => t.classList.contains("treeItemsHidden")
          );
          expect(section1Collapsed).withContext(`In ${browserName}`).toBeTrue();

          // Sections 2 and 3 must remain expanded (the bug collapsed the whole
          // outline by passing `this.container` instead of
          // `target.parentNode`).
          const otherHiddenCount = await page.$$eval(
            "#outlinesView > .treeItem:nth-child(n+2) > .treeItemToggler",
            togglers =>
              togglers.filter(t => t.classList.contains("treeItemsHidden"))
                .length
          );
          expect(otherHiddenCount).withContext(`In ${browserName}`).toBe(0);
        })
      );
    });
  });

  describe("Find current outline item scrolls into view (PR 20742)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "freeculture.pdf",
        ".textLayer .endOfContent",
        null,
        null,
        null,
        { width: 1280, height: 600 }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must scroll the selected outline item into the visible sidebar area", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // Open the sidebar.
          await showViewsManager(page);

          // Switch to outline view.
          await page.click("#viewsManagerSelectorButton");
          await waitAndClick(page, "#outlinesViewMenu");

          // Wait for the outline tree to render.
          await page.waitForSelector("#outlinesView .treeItem", {
            visible: true,
          });

          // Navigate to page 310, which maps to a nested outline item inside
          // a collapsed parent; _scrollToCurrentTreeItem will expand the parent
          // and scroll the item into view.
          await page.evaluate(() => {
            window.PDFViewerApplication.page = 310;
          });
          await page.waitForFunction(
            () => window.PDFViewerApplication.page === 310
          );
          await page.waitForSelector(
            ".page[data-page-number='310'] .textLayer .endOfContent"
          );

          await waitAndClick(
            page,
            "#viewsManagerCurrentOutlineButton:not(:disabled)"
          );

          // Wait for an outline item to receive the "selected" class.
          const itemSelector =
            "#outlinesView .treeItemToggler:not(.treeItemsHidden) + a + .treeItems > .treeItem.selected";
          const item = await page.waitForSelector(itemSelector, {
            visible: true,
          });
          const isVisible = await item.isIntersectingViewport();
          expect(isVisible).withContext(`In ${browserName}`).toBeTrue();
          await waitForTextToBe(page, itemSelector, "Fire Lots of Lawyers");
        })
      );
    });
  });

  describe("Scroll into view", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey_annotation_on_page_8.pdf",
        `.page[data-page-number = "1"] .endOfContent`
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("Check that the top right corner of the annotation is centered vertically", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const handle = await page.evaluateHandle(() => [
            new Promise(resolve => {
              const container = document.getElementById("viewerContainer");
              container.addEventListener("scrollend", resolve, {
                once: true,
              });
              window.PDFViewerApplication.pdfLinkService.goToXY(
                8,
                43.55,
                198.36,
                {
                  center: "vertical",
                }
              );
            }),
          ]);
          await awaitPromise(handle);
          const annotationSelector =
            ".page[data-page-number='8'] .stampAnnotation";
          await page.waitForSelector(annotationSelector, { visible: true });
          const rect = await getRect(page, annotationSelector);
          const containerRect = await getRect(page, "#viewerContainer");
          expect(
            Math.abs(
              2 * (Math.ceil(rect.y) - containerRect.y) - containerRect.height
            )
          )
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(1);
        })
      );
    });
  });

  describe("Outline with SE (Structure Element) entries", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "outlines_se.pdf",
        `.page[data-page-number="1"] .endOfContent`
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("should navigate to the correct page when clicking an outline item with an SE entry", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // Open the sidebar.
          await showViewsManager(page);

          // Switch to the outline view.
          await page.click("#viewsManagerSelectorButton");
          await page.waitForSelector("#outlinesViewMenu", { visible: true });
          await page.click("#outlinesViewMenu");

          for (let i = 2; i >= 1; i--) {
            await waitAndClick(
              page,
              `#outlinesView .treeItem .treeItem:nth-child(${i}) a`
            );
            await page.waitForFunction(
              pageNum => window.PDFViewerApplication.page === pageNum,
              {},
              i
            );
          }
        })
      );
    });
  });

  describe("Double-click on title collapses/expands all outline items", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "nested_outline.pdf",
        "#viewsManagerToggleButton"
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("should collapse all outline items on first double-click and expand them on second", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await showViewsManager(page);

          await page.click("#viewsManagerSelectorButton");
          await page.waitForSelector("#outlinesViewMenu", { visible: true });
          await page.click("#outlinesViewMenu");
          await page.waitForSelector("#outlinesView.withNesting");

          // Initially all togglers must be expanded (none hidden).
          const initialHiddenCount = await page.$$eval(
            "#outlinesView .treeItemToggler",
            togglers =>
              togglers.filter(t => t.classList.contains("treeItemsHidden"))
                .length
          );
          expect(initialHiddenCount).withContext(`In ${browserName}`).toBe(0);

          // Double-click the title label (not on a button) to collapse all.
          await page.click("#viewsManagerHeaderLabel", { count: 2 });
          await page.waitForFunction(
            () =>
              document.querySelectorAll(
                "#outlinesView .treeItemToggler:not(.treeItemsHidden)"
              ).length === 0
          );

          // Double-click again to expand all.
          await page.click("#viewsManagerHeaderLabel", { count: 2 });
          await page.waitForFunction(
            () =>
              document.querySelectorAll(
                "#outlinesView .treeItemToggler.treeItemsHidden"
              ).length === 0
          );
        })
      );
    });
  });

  describe("Double-click on title resets all layer checkboxes", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("issue17679.pdf", "#viewsManagerToggleButton");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("should restore all layer checkboxes to checked after unchecking them", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          // Uncheck all checkboxes.
          const checkboxes = await openLayersView(page);
          for (const checkbox of checkboxes) {
            await checkbox.click();
          }
          await page.waitForSelector("#layersView:not(:has(:checked))");

          // Double-click the title label to reset layers to their default
          // state.
          await page.click("#viewsManagerHeaderLabel", { count: 2 });

          await page.waitForSelector(
            `#layersView:not(:has(input[type="checkbox"]:not(:checked)))`
          );
        })
      );
    });
  });

  describe("PDFPrintService", () => {
    let pages;

    function loadPrintTest(filename, selector, setup) {
      return loadAndWait(filename, selector, null, {
        prePageSetup: page => page.evaluateOnNewDocument(setup),
        earlySetup: () => {
          window.print = () => {
            window._printResult = window._capturePrint();
          };
        },
      });
    }

    async function printAndCapture(page) {
      const result = await createPromise(page, resolve => {
        window.addEventListener(
          "afterprint",
          () => resolve(window._printResult),
          { once: true }
        );
      });
      await waitAndClick(page, "#printButton");
      return awaitPromise(result);
    }

    afterEach(async () => {
      if (pages) {
        await closePages(pages);
        pages = null;
      }
    });

    it("prints user-selected layer visibility and retains untouched print defaults (bug 2099520)", async () => {
      pages = await loadPrintTest("bug2099520.pdf", ".page canvas", () => {
        window._capturePrint = () => {
          const layerCount = 4;
          const image = document.querySelector("#printContainer img");
          const ctx = new OffscreenCanvas(layerCount, 1).getContext("2d");
          // Sample the centers of the four layer rectangles.
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(image, 0, 0, layerCount, 1);
          const { data } = ctx.getImageData(0, 0, layerCount, 1);
          return Array.from(data).filter((_, index) => index % 4 === 0);
        };
      });

      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const [shown, hidden] = await openLayersView(page);
          await shown.click();
          await hidden.click();

          // Hidden layers leave the paper white.
          expect(await printAndCapture(page))
            .withContext(`In ${browserName}`)
            .toEqual([255, 0, 255, 0]);
        })
      );
    });

    it("keeps print image blob URLs accessible until destroy() is called (issue #19988)", async () => {
      pages = await loadPrintTest(
        "basicapi.pdf",
        ".textLayer .endOfContent",
        () => {
          // Track blob URLs created after print rendering starts.
          let trackPrintURLs = false;
          const printURLs = [];
          const createObjectURL = URL.createObjectURL.bind(URL);
          URL.createObjectURL = blob => {
            const url = createObjectURL(blob);
            if (trackPrintURLs) {
              printURLs.push(url);
            }
            return url;
          };
          window.addEventListener("beforeprint", () => {
            trackPrintURLs = true;
          });

          window._capturePrint = () => {
            if (navigator.userAgent.includes("Firefox")) {
              // Firefox re-fetches blob URLs when rendering the preview.
              return Promise.allSettled(printURLs.map(url => fetch(url))).then(
                results => results.map(({ status }) => status === "fulfilled")
              );
            }
            // Chrome uses the images that were already decoded.
            return Array.from(
              document.querySelectorAll("#printContainer img"),
              img => img.complete && img.naturalWidth > 0
            );
          };
        }
      );

      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const accessible = await printAndCapture(page);
          expect(accessible.length)
            .withContext(`In ${browserName}: print pages were rendered`)
            .toBeGreaterThan(0);
          expect(accessible.every(Boolean))
            .withContext(`In ${browserName}: print images were accessible`)
            .toBeTrue();
        })
      );
    });

    it("prints a page at a lower resolution when its canvas is too large", async () => {
      pages = await loadPrintTest(
        "empty.pdf",
        ".textLayer .endOfContent",
        () => {
          // Like a browser with a limit of five million pixels.
          const { toBlob } = HTMLCanvasElement.prototype;
          HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
            if (this.width * this.height > 5e6) {
              setTimeout(callback, 0, null);
            } else {
              toBlob.call(this, callback, ...args);
            }
          };
          window._capturePrint = () =>
            Array.from(
              document.querySelectorAll("#printContainer img"),
              img => img.naturalWidth
            );
        }
      );

      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.evaluate(() => {
            window.PDFViewerApplicationOptions.set("printResolution", 300);
          });
          const printed = await printAndCapture(page);
          // 612pt at 150 dpi.
          expect(printed).withContext(`In ${browserName}`).toEqual([1275]);
        })
      );
    });

    for (const when of ["encoded", "loaded"]) {
      it(`can be cancelled while an image is being ${when}`, async () => {
        pages = await loadPrintTest(
          "basicapi.pdf",
          ".textLayer .endOfContent",
          () => {}
        );

        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const result = await page.evaluate(async encoded => {
              const cancel = () =>
                document.getElementById("printCancel").click();
              const urls = new Set();
              const { createObjectURL, revokeObjectURL } = URL;
              URL.createObjectURL = blob => {
                const url = createObjectURL.call(URL, blob);
                urls.add(url);
                if (!encoded) {
                  // Once the image has its URL.
                  Promise.resolve().then(cancel);
                }
                return url;
              };
              URL.revokeObjectURL = url => {
                urls.delete(url);
                revokeObjectURL.call(URL, url);
              };
              const errors = [];
              window.addEventListener("unhandledrejection", ({ reason }) =>
                errors.push(reason.message)
              );

              const { toBlob } = HTMLCanvasElement.prototype;
              await new Promise(resolve => {
                HTMLCanvasElement.prototype.toBlob = function (callback) {
                  toBlob.call(this, blob => {
                    if (encoded) {
                      cancel();
                    }
                    callback(blob);
                    setTimeout(resolve, 200);
                  });
                };
                document.getElementById("printButton").click();
              });

              return { urls: urls.size, errors };
            }, when === "encoded");
            expect(result)
              .withContext(`In ${browserName}`)
              .toEqual({ urls: 0, errors: [] });
          })
        );
      });
    }

    for (const name of ["button", "shortcut"]) {
      it(`waits for the document to be loaded, with the ${name} (issue 6031)`, async () => {
        pages = await loadPrintTest(
          "empty.pdf",
          ".textLayer .endOfContent",
          () => {
            window._capturePrint = () =>
              document.querySelectorAll("#printContainer img").length;
          }
        );

        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const printed = await createPromise(page, resolve => {
              window.addEventListener(
                "afterprint",
                () => resolve(window._printResult),
                { once: true }
              );
            });
            await page.evaluate(async useButton => {
              const app = window.PDFViewerApplication;
              await app.close();
              app.open({ url: "/test/pdfs/basicapi.pdf" });

              if (useButton) {
                document.getElementById("printButton").click();
              } else {
                window.dispatchEvent(
                  new KeyboardEvent("keydown", { keyCode: 80, ctrlKey: true })
                );
              }
            }, name === "button");
            expect(await awaitPromise(printed))
              .withContext(`In ${browserName}`)
              .toEqual(3);
          })
        );
      });
    }

    it("ignores the shortcut when the document is closed", async () => {
      pages = await loadPrintTest(
        "basicapi.pdf",
        ".textLayer .endOfContent",
        () => {
          window._capturePrint = () =>
            document.querySelectorAll("#printContainer img").length;
        }
      );

      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.evaluate(async () => {
            const app = window.PDFViewerApplication;
            await app.close();
            await app.triggerPrinting().catch(() => {});
            await app.open({ url: "/test/pdfs/basicapi.pdf" });
          });
          expect(await printAndCapture(page))
            .withContext(`In ${browserName}`)
            .toEqual(3);
        })
      );
    });

    // A constructable stylesheet lets the viewer apply the print page size
    // under viewer.html's Content Security Policy.
    it("applies the print @page rule under CSP", async () => {
      pages = await loadPrintTest(
        "basicapi.pdf",
        ".textLayer .endOfContent",
        () => {
          window._capturePrint = () =>
            document.adoptedStyleSheets.some(sheet =>
              Array.from(sheet.cssRules).some(rule =>
                rule.cssText.includes("@page")
              )
            );
        }
      );

      await Promise.all(
        pages.map(async ([browserName, page]) => {
          expect(await printAndCapture(page))
            .withContext(`In ${browserName}`)
            .toBeTrue();
        })
      );
    });

    it("prints each page at its own size", async () => {
      pages = await loadPrintTest(
        "boundingBox_invalid.pdf",
        ".textLayer .endOfContent",
        () => {
          window._capturePrint = () => {
            const rules = document.adoptedStyleSheets.flatMap(sheet =>
              Array.from(sheet.cssRules)
            );
            return Array.from(
              document.querySelectorAll("#printContainer .printedPage"),
              ({ style: { page, width, height } }) => [
                width,
                height,
                rules.find(rule => rule.selectorText === page).style.size,
              ]
            );
          };
        }
      );

      await Promise.all(
        pages.map(async ([browserName, page]) => {
          if (browserName === "firefox") {
            return;
          }
          expect(await printAndCapture(page))
            .withContext(`In ${browserName}`)
            .toEqual([
              ["", "", "612pt 792pt"],
              ["600pt", "800pt", "600pt 800pt"],
              ["600pt", "800pt", "600pt 800pt"],
            ]);
        })
      );
    });
  });

  describe("Open a new PDF via the file input", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".textLayer .endOfContent");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    // The "Open" input wraps the chosen file in a blob URL,
    // which the worker then fetches. `connect-src` in the production CSP must
    // therefore allow `blob:` — see web/viewer.html.
    it("must load a PDF picked through the file input (blob URL)", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const fileInput = await page.$("#fileInput");
          await fileInput.uploadFile(
            path.join(__dirname, "../pdfs/basicapi.pdf")
          );

          await page.waitForFunction(
            () => window.PDFViewerApplication.pdfDocument?.numPages === 3
          );
        })
      );
    });

    it("must be possible to pick the same file again", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const fileInput = await page.$("#fileInput");
          await fileInput.uploadFile(
            path.join(__dirname, "../pdfs/basicapi.pdf")
          );
          await page.waitForFunction(
            () => window.PDFViewerApplication.pdfDocument?.numPages === 3
          );

          const count = await fileInput.evaluate(input => {
            input.click = () => {};
            window.PDFViewerApplication.eventBus.dispatch("openfile", {});
            return input.files.length;
          });
          expect(count).withContext(`In ${browserName}`).toEqual(0);
        })
      );
    });

    it("must work after a file parameter was refused", async () => {
      await withPages(
        "http://example.com/a.pdf",
        `#viewer > [role="alert"]`,
        async (browserName, page) => {
          expect(await page.$("#fileInput"))
            .withContext(`In ${browserName}`)
            .not.toBeNull();
        }
      );
    });
  });

  describe("Changing the document", () => {
    const hasChangesAfter = (page, callback) =>
      page.evaluate(async cb => {
        const app = window.PDFViewerApplication;
        // eslint-disable-next-line no-eval
        await eval(`(${cb})`)(app);
        return app._hasChanges();
      }, callback.toString());

    it("must notice the values which are set right after opening", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          expect(
            await hasChangesAfter(page, async app => {
              await app.open({ url: "/test/pdfs/basicapi.pdf" });
              app.pdfDocument.annotationStorage.setValue("x", { value: "y" });
              await app.pdfViewer.pagesPromise;
            })
          )
            .withContext(`In ${browserName}`)
            .toBeTrue();
        }
      );
    });

    it("must forget a merge which wasn't saved", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          expect(
            await hasChangesAfter(page, async app => {
              app.pdfDocument.annotationStorage.setValue("x", { value: "y" });
              const { close } = app;
              app.close = function () {
                // It would download the file from before the merge.
                window.isSaving ||= !!this._annotationStorageModified;
                return close.call(this);
              };
              await app.onSaveAndLoad({
                data: {
                  pageInfos: [{ document: null }, { document: null }],
                  copyLevels: null,
                },
              });
              app.close = close;
            })
          )
            .withContext(`In ${browserName}, merged`)
            .toBeTrue();
          expect(
            await page.evaluate(() => {
              const app = window.PDFViewerApplication;
              return [
                app.pagesCount,
                app._isMergedDocument,
                app._downloadUrl.endsWith("/empty.pdf"),
                window.isSaving,
              ];
            })
          )
            .withContext(`In ${browserName}`)
            .toEqual([2, true, true, false]);

          expect(
            await hasChangesAfter(page, app =>
              app.open({ url: "/test/pdfs/basicapi.pdf" })
            )
          )
            .withContext(`In ${browserName}, next document`)
            .toBeFalse();
        }
      );
    });

    it("must show the last one of several documents opened at once", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const result = await page.evaluate(async () => {
            const app = window.PDFViewerApplication;
            const loaded = [];
            const { load } = app;
            app.load = function (pdfDocument) {
              loaded.push(pdfDocument.numPages);
              load.call(this, pdfDocument);
            };
            await Promise.all([
              app.open({ url: "/test/pdfs/tracemonkey.pdf" }),
              app.open({ url: "/test/pdfs/basicapi.pdf" }),
            ]);
            return [loaded, app.pagesCount];
          });
          expect(result)
            .withContext(`In ${browserName}`)
            .toEqual([[3], 3]);
        }
      );
    });

    it("must not apply the initial view of the previous document", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const count = await page.evaluate(async () => {
            const app = window.PDFViewerApplication;
            let initCount = 0;
            app.eventBus.on("documentinit", () => initCount++);
            const { promise, resolve } = Promise.withResolvers();
            app.eventBus.on(
              "pagesinit",
              () => resolve(app.open({ url: "/test/pdfs/basicapi.pdf" })),
              { once: true }
            );
            await app.open({ url: "/test/pdfs/tracemonkey.pdf" });
            await promise;
            await app.pdfViewer.pagesPromise;
            await new Promise(r => {
              setTimeout(r, 200);
            });
            return initCount;
          });
          expect(count).withContext(`In ${browserName}`).toEqual(1);
        }
      );
    });

    it("must release the URLs of the downloaded files", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const [created, revoked] = await page.evaluate(() => {
            const { downloadManager } = window.PDFViewerApplication;
            const urls = [[], []];
            const { createObjectURL } = URL;
            URL.createObjectURL = blob => {
              const url = createObjectURL.call(URL, blob);
              urls[0].push(url);
              return url;
            };
            URL.revokeObjectURL = url => urls[1].push(url);
            window.setTimeout = callback => callback();

            const data = new Uint8Array([1]);
            downloadManager.downloadData(data, "a.txt", "text/plain");
            downloadManager.download(data, "a.pdf", "a.pdf");
            return urls;
          });
          expect(created.length).withContext(`In ${browserName}`).toEqual(2);
          expect(revoked).withContext(`In ${browserName}`).toEqual(created);
        }
      );
    });
  });

  describe("Changes made during a download", () => {
    it("must still be unsaved", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const isModified = await page.evaluate(async () => {
            const app = window.PDFViewerApplication;
            const { annotationStorage } = app.pdfDocument;
            app.downloadManager = { download() {} };
            annotationStorage.setModified();
            app.pdfDocument.getData = async () => {
              annotationStorage.setValue("field", { value: "hello" });
              return new Uint8Array();
            };
            await app.downloadOrSave();
            return app._annotationStorageModified === true;
          });
          expect(isModified).withContext(`In ${browserName}`).toBeTrue();
          await page.evaluate(() =>
            window.PDFViewerApplication.pdfDocument.annotationStorage.resetModified()
          );
        }
      );
    });
  });

  describe("Editing stays disabled after opening another PDF (issue 21899)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        undefined,
        undefined,
        { annotationEditorMode: -1 }
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must not enable editing for the new document", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const isEditingDisabled = () =>
            window.PDFViewerApplication.pdfViewer.annotationEditorMode === -1;

          expect(await page.evaluate(isEditingDisabled))
            .withContext(`In ${browserName}`)
            .toBeTrue();

          // Editor manager creation, if enabled, precedes "pagesinit".
          const handle = await createPromise(page, resolve => {
            window.PDFViewerApplication.eventBus.on("pagesinit", resolve, {
              once: true,
            });
          });
          const fileInput = await page.$("#fileInput");
          await fileInput.uploadFile(
            path.join(__dirname, "../pdfs/basicapi.pdf")
          );
          await awaitPromise(handle);

          expect(await page.evaluate(isEditingDisabled))
            .withContext(`In ${browserName}`)
            .toBeTrue();
        })
      );
    });
  });

  describe("Pages that are scrolled past (issue 22263)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("tracemonkey.pdf", ".textLayer .endOfContent");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("must stop rendering them", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const goToPage = pageNumber =>
            page.evaluate(n => {
              const { pdfViewer } = window.PDFViewerApplication;
              pdfViewer.currentPageNumber = n;
            }, pageNumber);
          const waitForState = (pageNumber, state) =>
            page.waitForFunction(
              (n, value) =>
                window.PDFViewerApplication.pdfViewer.getPageView(n - 1)
                  .renderingState === value,
              {},
              pageNumber,
              state
            );

          // Pause every page as soon as it starts to be drawn.
          await page.evaluate(() => {
            const { pdfRenderingQueue } = window.PDFViewerApplication;
            pdfRenderingQueue.isHighestPriority = () => false;
          });
          await goToPage(6);
          await waitForState(6, /* PAUSED = */ 2);

          await goToPage(7);
          await waitForState(7, /* PAUSED = */ 2);
          expect(
            await page.evaluate(
              () =>
                window.PDFViewerApplication.pdfViewer.getPageView(5)
                  .renderingState
            )
          )
            .withContext(`In ${browserName}`)
            .toEqual(2);

          await goToPage(12);
          await waitForState(6, /* INITIAL = */ 0);
        })
      );
    });
  });

  describe("Spreads of a right-to-left document (issue 10736)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait("vertical.pdf", ".textLayer .endOfContent");
    });

    afterEach(async () => {
      await closePages(pages);
    });

    it("puts the first page of a spread on the right", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await page.waitForSelector(".pdfViewer.rightToLeft");
          const getLefts = scrollMode =>
            page.evaluate(mode => {
              const { pdfViewer } = window.PDFViewerApplication;
              pdfViewer.scrollMode = mode;
              pdfViewer.spreadMode = 1; // = SpreadMode.ODD
              return Array.from(
                document.querySelectorAll(".spread:first-child .page"),
                el => el.getBoundingClientRect().left
              );
            }, scrollMode);

          for (const scrollMode of [0, 3] /* = VERTICAL, PAGE */) {
            const [first, second] = await getLefts(scrollMode);
            expect(first)
              .withContext(`In ${browserName}, mode ${scrollMode}`)
              .toBeGreaterThan(second);
          }
          await page.evaluate(() => window.PDFViewerApplication.close());
          await page.waitForSelector(".pdfViewer:not(.rightToLeft)");
        })
      );
    });
  });

  describe("Preferences", () => {
    describe('handles "updatedPreference" event correctly', () => {
      let pages;

      beforeEach(async () => {
        pages = await loadAndWait("empty.pdf", ".textLayer .endOfContent");
      });

      afterEach(async () => {
        await closePages(pages);
      });

      async function getToolbarState(page) {
        return page.evaluate(() => ({
          density: document
            .getElementsByTagName("html")[0]
            .getAttribute("data-toolbar-density"),
          height: document.getElementById("toolbarContainer").clientHeight,
        }));
      }

      it("changes the toolbar height", async () => {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            const initial = await getToolbarState(page);
            expect(initial.density).toEqual("normal");
            expect(initial.height).toEqual(32);

            // Update the preference to change the toolbar height.
            await page.evaluate(() => {
              const event = new CustomEvent("updatedPreference", {
                bubbles: true,
                cancelable: true,
                detail: { name: "toolbarDensity", value: 2 },
              });
              window.dispatchEvent(event);
            });
            await page.waitForFunction(
              `document.getElementsByTagName("html")[0].getAttribute("data-toolbar-density") !== "normal"`
            );

            const changed = await getToolbarState(page);
            expect(changed.density).toEqual("touch");
            expect(changed.height).toEqual(44);
          })
        );
      });
    });
  });

  describe("Pages which fit in the viewer", () => {
    it("must not have a scrollbar when a single page fits (issue 7541)", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const [scrollHeight, clientHeight] = await page.$eval(
            "#viewerContainer",
            el => [el.scrollHeight, el.clientHeight]
          );
          expect(scrollHeight)
            .withContext(`In ${browserName}`)
            .toEqual(clientHeight);
        },
        { zoom: "page-fit" }
      );
    });

    it("must go to the next page with the keyboard in page scrolling mode (issue 21974)", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          await page.evaluate(() => {
            const { pdfViewer } = window.PDFViewerApplication;
            pdfViewer.scrollMode = 3; /* = ScrollMode.PAGE = */
          });
          await page.keyboard.press("PageDown");
          await page.waitForFunction(
            () => window.PDFViewerApplication.page === 2
          );
        },
        { zoom: "page-height" }
      );
    });

    it("must be centered after having been zoomed in (issue 4186)", async () => {
      await withPages(
        "sizes.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const scrollLeft = await page.evaluate(async () => {
            const { pdfViewer } = window.PDFViewerApplication;
            await pdfViewer.pagesPromise;
            for (const value of ["auto", "3.5", "auto"]) {
              pdfViewer.currentScaleValue = value;
              await new Promise(resolve => {
                requestAnimationFrame(() => requestAnimationFrame(resolve));
              });
            }
            return pdfViewer.container.scrollLeft;
          });
          expect(scrollLeft).withContext(`In ${browserName}`).toEqual(0);
        }
      );
    });
  });

  describe("Zoom level after reloading", () => {
    it("must be kept when a page number has been entered (issue 14798)", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.currentScaleValue = "2";
          });
          await page.click("#pageNumber", { count: 3 });
          await page.type("#pageNumber", "4");
          await page.keyboard.press("Enter");
          await page.waitForFunction(() => {
            const { files } = JSON.parse(
              localStorage.getItem("pdfjs.history") || '{ "files": [] }'
            );
            return files.some(({ page: p, zoom }) => p === 4 && zoom === 200);
          });

          await page.reload();
          await page.waitForSelector(
            ".page[data-page-number='4'] .textLayer .endOfContent"
          );
          const state = await page.evaluate(() => [
            window.PDFViewerApplication.page,
            window.PDFViewerApplication.pdfViewer.currentScale,
          ]);
          expect(state).withContext(`In ${browserName}`).toEqual([4, 2]);
        }
      );
    });
  });

  describe("Zoom step of the mouse wheel", () => {
    it("must zoom by one step for each roll of the wheel (issue 16325)", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const scales = await page.evaluate(() => {
            const app = window.PDFViewerApplication;
            const wheel = (deltaY, deltaMode) => {
              app.pdfViewer.currentScaleValue = "1";
              window.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Control" })
              );
              window.dispatchEvent(
                new WheelEvent("wheel", {
                  deltaY,
                  deltaMode,
                  ctrlKey: true,
                  cancelable: true,
                })
              );
              window.dispatchEvent(
                new KeyboardEvent("keyup", { key: "Control" })
              );
              return app.pdfViewer.currentScale;
            };
            app.zoomIn();
            const { currentScale } = app.pdfViewer;
            return [
              currentScale,
              wheel(-3, WheelEvent.DOM_DELTA_LINE),
              wheel(-100, WheelEvent.DOM_DELTA_PIXEL),
              wheel(-250, WheelEvent.DOM_DELTA_PIXEL),
            ];
          });
          expect(new Set(scales))
            .withContext(`In ${browserName}: ${scales}`)
            .toHaveSize(1);
        },
        { zoom: "100" }
      );
    });
  });

  describe("Drag and drop of a file", () => {
    it("must let the browser choose the drop effect (issue 19979)", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const result = await page.evaluate(() => {
            // The properties of a real `DataTransfer` are only updated during
            // a drag and drop operation.
            const dataTransfer = {
              items: [{ type: "application/pdf" }],
              effectAllowed: "copyLink",
              dropEffect: "copy",
            };
            const event = new Event("dragover", { cancelable: true });
            event.dataTransfer = dataTransfer;
            document.getElementById("viewerContainer").dispatchEvent(event);
            return [event.defaultPrevented, dataTransfer.dropEffect];
          });
          expect(result)
            .withContext(`In ${browserName}`)
            .toEqual([true, "copy"]);
        }
      );
    });

    it("must open the first PDF and ignore the rest", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const results = await page.evaluate(async () => {
            const errors = [];
            window.addEventListener("error", e => errors.push(e.message));
            const drop = files => {
              const event = new Event("drop", { cancelable: true });
              event.dataTransfer = { files };
              document.getElementById("viewerContainer").dispatchEvent(event);
              return event.defaultPrevented;
            };
            const response = await fetch("/test/pdfs/basicapi.pdf");
            const pdf = new File([await response.blob()], "basicapi.pdf", {
              type: "application/pdf",
            });
            const image = new File(["x"], "a.png", { type: "image/png" });
            return [drop([]), drop([image]), drop([image, pdf]), errors];
          });
          expect(results)
            .withContext(`In ${browserName}`)
            .toEqual([false, false, true, []]);
          await page.waitForFunction(
            () => window.PDFViewerApplication.pagesCount === 3
          );
        }
      );
    });
  });

  describe("Views manager with reduced motion", () => {
    it("must fit the page to the real width when it opens", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          await page.emulateMediaFeatures([
            { name: "prefers-reduced-motion", value: "reduce" },
          ]);
          await page.reload();
          await page.waitForSelector(".textLayer .endOfContent");
          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.currentScaleValue =
              "page-width";
          });
          const getScale = () =>
            page.evaluate(
              () => window.PDFViewerApplication.pdfViewer.currentScale
            );
          await page.click("#viewsManagerToggleButton");
          await page.waitForSelector("#viewsManager", { visible: true });
          await waitForBrowserTrip(page);
          const scale = await getScale();
          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.currentScaleValue =
              "page-width";
          });
          expect(scale)
            .withContext(`In ${browserName}`)
            .toBeCloseTo(await getScale(), 5);
        },
        { zoom: "page-width" }
      );
    });
  });

  describe("Loading icon", () => {
    it("must be in the visible part of a large page (issue 19130)", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          // The icon is above the layers, hence it hides them from the mouse.
          const isIconVisible = scrollTop =>
            page.evaluate(top => {
              const container = document.getElementById("viewerContainer");
              container.scrollTop = top;
              const div = document.querySelector(".page");
              const child = div.querySelector(".canvasWrapper");
              const before = child.getBoundingClientRect().top;
              div.classList.add("loadingIcon", "loading");
              div.style.setProperty("--loading-icon-delay", "0ms");
              const { height } = getComputedStyle(div, "::after");
              const rect = container.getBoundingClientRect();
              const element = document.elementFromPoint(
                rect.x + rect.width / 2,
                rect.y + rect.height / 2
              );
              return (
                element === div &&
                parseFloat(height) <= window.innerHeight &&
                child.getBoundingClientRect().top === before
              );
            }, scrollTop);

          for (const scrollTop of [0, 1500]) {
            expect(await isIconVisible(scrollTop))
              .withContext(`In ${browserName}, at ${scrollTop}`)
              .toBeTrue();
          }
        },
        { zoom: "400" }
      );
    });
  });

  describe("Toolbar on a phone", () => {
    it("must keep all the buttons in the window", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          for (const [density, widths] of [
            ["normal", [561, 600]],
            ["touch", [400, 520, 561, 692, 752, 816]],
          ]) {
            await page.evaluate(value => {
              document.documentElement.dataset.toolbarDensity = value;
              for (const id of [
                "editorComment",
                "editorSignature",
                "editorEraser",
              ]) {
                document.getElementById(id).hidden = false;
              }
            }, density);
            for (const viewportWidth of widths) {
              await page.setViewport({ width: viewportWidth, height: 700 });
              await page.waitForFunction(
                w => window.innerWidth === w,
                {},
                viewportWidth
              );
              const { x, width } = await getRect(
                page,
                "#secondaryToolbarToggleButton"
              );
              expect(x + width)
                .withContext(
                  `In ${browserName}, ${density}, ${viewportWidth}px`
                )
                .toBeLessThanOrEqual(viewportWidth);
            }
          }
        }
      );
    });

    it("must keep the button of the secondary toolbar reachable (issue 21119)", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          await page.setViewport({ width: 360, height: 700 });
          await page.waitForFunction(() => window.innerWidth === 360);
          const { x, width } = await getRect(
            page,
            "#secondaryToolbarToggleButton"
          );
          expect(x + width)
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(360);
        }
      );
    });

    it("must only hide the zoom buttons when there is no room for them", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const checkToolbar = async (viewportWidth, hasZoom) => {
            await page.setViewport({ width: viewportWidth, height: 700 });
            await page.waitForFunction(
              w => window.innerWidth === w,
              {},
              viewportWidth
            );
            const { x, width } = await getRect(
              page,
              "#secondaryToolbarToggleButton"
            );
            expect(x + width)
              .withContext(`In ${browserName}, at ${viewportWidth}px`)
              .toBeLessThanOrEqual(viewportWidth);
            expect(
              await page.$eval("#zoomInButton", el => el.checkVisibility())
            )
              .withContext(`In ${browserName}, at ${viewportWidth}px`)
              .toEqual(hasZoom);
          };
          const showButtons = hidden =>
            page.evaluate(value => {
              for (const id of [
                "editorComment",
                "editorSignature",
                "editorEraser",
              ]) {
                document.getElementById(id).hidden = value;
              }
            }, hidden);

          await showButtons(true);
          await checkToolbar(420, true);
          await showButtons(false);
          await checkToolbar(600, true);
          await checkToolbar(445, false);
          await checkToolbar(380, false);
        }
      );
    });
  });

  describe("Page parameter with a rotated page", () => {
    it("must show the requested page (issue 10163)", async () => {
      await withPages(
        "issue10163.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const offset = await page.evaluate(async () => {
            const { pdfViewer } = window.PDFViewerApplication;
            await pdfViewer.pagesPromise;
            const { div } = pdfViewer.getPageView(1);
            return (
              div.offsetTop + div.clientTop - pdfViewer.container.scrollTop
            );
          });
          expect(Math.abs(offset))
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(1);
        },
        { zoom: "page-fit&page=2" }
      );
    });
  });

  describe("Loading error", () => {
    it("must be shown until another document is opened (issue 16599)", async () => {
      await withPages("missing.pdf", null, async (browserName, page) => {
        const selector = `#viewer > [role="alert"]`;
        await page.waitForSelector(selector, { timeout: 10000 });
        await waitForTextToBe(page, selector, "Missing PDF file.");

        await page.evaluate(() =>
          window.PDFViewerApplication.open({ url: "/test/pdfs/empty.pdf" })
        );
        await page.waitForSelector(".textLayer .endOfContent");
        expect(await page.$(selector))
          .withContext(`In ${browserName}`)
          .toBeNull();
      });
    });

    it("must be removed when the viewer is closed", async () => {
      await withPages("missing.pdf", null, async (browserName, page) => {
        const selector = `#viewer > [role="alert"]`;
        await page.waitForSelector(selector, { timeout: 10000 });
        await page.evaluate(() => window.PDFViewerApplication.close());
        expect(await page.$(selector))
          .withContext(`In ${browserName}`)
          .toBeNull();
      });
    });

    it("must be shown when the viewer contains white space", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const count = await page.evaluate(async () => {
            const app = window.PDFViewerApplication;
            await app.close();
            const viewer = document.getElementById("viewer");
            viewer.replaceChildren("\n");
            await app._documentError(null);
            return viewer.childElementCount;
          });
          expect(count).withContext(`In ${browserName}`).toEqual(1);
        }
      );
    });
  });

  describe("Password dialog", () => {
    it("must show the password on demand (issue 15239)", async () => {
      await withPages(
        "issue15893_reduced.pdf",
        "#passwordDialog[open]",
        async (browserName, page) => {
          const getType = () => page.$eval("#password", el => el.type);

          await page.type("#password", "wrong");
          expect(await getType())
            .withContext(`In ${browserName}`)
            .toEqual("password");
          await page.click("#passwordShow");
          expect(await getType())
            .withContext(`In ${browserName}`)
            .toEqual("text");

          // It must be hidden again for the next attempt.
          await page.click("#passwordSubmit");
          await page.waitForSelector(
            `#passwordText[data-l10n-id="pdfjs-password-invalid"]`
          );
          expect(await getType())
            .withContext(`In ${browserName}`)
            .toEqual("password");
        }
      );
    });
  });

  describe("Outline", () => {
    it("must focus the page when following a link (issue 9558)", async () => {
      await withPages(
        "outlines_for_editor.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          await showViewsManager(page);
          await waitAndClick(page, "#viewsManagerSelectorButton");
          await waitAndClick(page, "#outlinesViewMenu");
          await page.waitForSelector("#outlinesView a", { visible: true });
          await page.focus("#outlinesView a");
          await page.keyboard.press("Enter");
          await page.waitForSelector(".page > .textLayer:focus", {
            timeout: 10000,
          });
        }
      );
    });
  });

  describe("Toolbar", () => {
    it("must move between the buttons with the arrow keys (issue 9556)", async () => {
      await withPages(
        "basicapi.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const press = async key => {
            await page.keyboard.press(key);
            return page.evaluate(() => document.activeElement.id);
          };
          expect(
            await page.$eval("#toolbarContainer", el => [el.role, el.ariaLabel])
          )
            .withContext(`In ${browserName}`)
            .toEqual(["toolbar", "Toolbar"]);

          await page.focus("#next");
          expect(await press("ArrowRight"))
            .withContext(`In ${browserName}`)
            .toEqual("zoomOutButton");
          expect(await press("ArrowLeft"))
            .withContext(`In ${browserName}`)
            .toEqual("next");
          // The first page is shown, hence the previous button is disabled.
          expect(await press("ArrowLeft"))
            .withContext(`In ${browserName}`)
            .toEqual("viewFindButton");
          expect(await page.evaluate(() => window.PDFViewerApplication.page))
            .withContext(`In ${browserName}`)
            .toEqual(1);
        }
      );
    });

    it("must turn the page with the arrow keys after a click on a button", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const waitForPage = number =>
            page.waitForFunction(
              n => window.PDFViewerApplication.page === n,
              {},
              number
            );
          await waitAndClick(page, "#next");
          await waitForPage(2);
          await page.keyboard.press("ArrowRight");
          await waitForPage(3);
          await page.keyboard.press("ArrowLeft");
          await waitForPage(2);
          expect(await page.evaluate(() => document.activeElement.id))
            .withContext(`In ${browserName}`)
            .toEqual("next");
        },
        { zoom: "page-fit" }
      );
    });

    it("must turn the page after a click on a button focused with the keyboard", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const waitForPage = number =>
            page.waitForFunction(
              n => window.PDFViewerApplication.page === n,
              {},
              number
            );
          await page.focus("#zoomOutButton");
          await page.keyboard.press("ArrowLeft");
          expect(await page.evaluate(() => document.activeElement.id))
            .withContext(`In ${browserName}`)
            .toEqual("next");
          await waitAndClick(page, "#next");
          await waitForPage(2);
          await page.keyboard.press("ArrowRight");
          await waitForPage(3);
        },
        { zoom: "page-fit" }
      );
    });

    it("must use the same font size everywhere (issue 16024)", async () => {
      await withPages(
        "empty.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const sizes = await page.evaluate(() =>
            ["#pageNumber", "#numPages", "#scaleSelect", "#firstPage"].map(
              selector =>
                getComputedStyle(document.querySelector(selector)).fontSize
            )
          );
          expect(new Set(sizes).size)
            .withContext(`In ${browserName}`)
            .toEqual(1);
        }
      );
    });
  });

  describe("URL parameters (issues 10773, 10772, 4862, 2784)", () => {
    const setHash = async (page, hash) => {
      await page.evaluate(
        h =>
          new Promise(resolve => {
            window.addEventListener("hashchange", resolve, { once: true });
            window.location.hash = h;
          }),
        hash
      );
      await waitForScroll(page);
    };

    // Where the window starts, in points from the top left corner of the page.
    const getPosition = page =>
      page.evaluate(() => {
        const { pdfViewer } = window.PDFViewerApplication;
        const { div, viewport } = pdfViewer.getPageView(
          pdfViewer.currentPageNumber - 1
        );
        const { container } = pdfViewer;
        return {
          page: pdfViewer.currentPageNumber,
          scale: pdfViewer.currentScaleValue,
          left: Math.round(
            (container.scrollLeft - div.offsetLeft - div.clientLeft) /
              viewport.scale
          ),
          top: Math.round(
            (container.scrollTop - div.offsetTop - div.clientTop) /
              viewport.scale
          ),
          width: container.clientWidth / viewport.scale,
          height: container.clientHeight / viewport.scale,
        };
      });

    it("must support view and viewrect", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          for (const rotation of [0, 90]) {
            await page.evaluate(r => {
              window.PDFViewerApplication.pdfViewer.pagesRotation = r;
            }, rotation);
            const context = `In ${browserName}, rotation ${rotation}`;

            await setHash(page, "page=3&view=FitH,150");
            let position = await getPosition(page);
            expect(position.scale).withContext(context).toEqual("page-width");
            expect(position.page).withContext(context).toEqual(3);
            expect(Math.abs(position.top - 150))
              .withContext(context)
              .toBeLessThanOrEqual(1);

            await setHash(page, "page=2&view=Fit");
            position = await getPosition(page);
            expect(position.scale).withContext(context).toEqual("page-fit");
            expect(position.page).withContext(context).toEqual(2);

            await setHash(page, "page=2&viewrect=100,200,150,100");
            position = await getPosition(page);
            expect(position.page).withContext(context).toEqual(2);
            expect(Math.abs(position.left - 100))
              .withContext(context)
              .toBeLessThanOrEqual(1);
            expect(Math.abs(position.top - 200))
              .withContext(context)
              .toBeLessThanOrEqual(1);
            // The whole rectangle is visible, and fills one of the directions.
            expect(position.width).withContext(context).toBeGreaterThan(149);
            expect(position.height).withContext(context).toBeGreaterThan(99);
            expect(Math.min(position.width / 150, position.height / 100))
              .withContext(context)
              .toBeLessThan(1.2);

            // Limited by the height, with a horizontal scrollbar.
            await setHash(page, "page=2&viewrect=100,200,50,100");
            position = await getPosition(page);
            expect(position.height)
              .withContext(context)
              .toBeGreaterThanOrEqual(100);
            expect(position.height).withContext(context).toBeLessThan(103);
          }
        }
      );
    });

    it("must highlight an area", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const getCoordinates = points =>
            page.evaluate(async pts => {
              const { div, viewport } =
                window.PDFViewerApplication.pdfViewer.getPageView(1);
              const { x, y } = div.getBoundingClientRect();
              return pts.map(([left, top]) => [
                Math.round(x + div.clientLeft + left * viewport.scale),
                Math.round(y + div.clientTop + top * viewport.scale),
              ]);
            }, points);
          const areYellow = async points => {
            // Chrome hides the scrollbars in the screenshots with a `clip`,
            // which moves the page: take the whole viewport.
            const base64 = await page.screenshot({ encoding: "base64" });
            return page.evaluate(
              async (data, pts) => {
                const img = new Image();
                img.src = `data:image/png;base64,${data}`;
                await img.decode();
                const { width, height } = img;
                const ctx = new OffscreenCanvas(width, height).getContext("2d");
                ctx.drawImage(img, 0, 0);
                const ratio = width / window.innerWidth;
                return pts.map(([x, y]) => {
                  const [r, , b] = ctx.getImageData(
                    Math.floor(x * ratio),
                    Math.floor(y * ratio),
                    1,
                    1
                  ).data;
                  return r - b > 50;
                });
              },
              base64,
              points
            );
          };
          const check = async () => {
            await page.waitForSelector(".highlightedArea", { visible: true });
            // Wait for the page to be at its final place.
            await waitForBrowserTrip(page);
            // In the margins of the page, where there's no text.
            const points = await getCoordinates([
              [12, 302],
              [28, 318],
              [8, 310],
              [32, 310],
              [20, 298],
              [20, 322],
            ]);
            return areYellow(points);
          };

          await setHash(page, "page=2&highlight=10,30,300,320");
          const expected = [true, true, false, false, false, false];
          expect(await check())
            .withContext(`In ${browserName}`)
            .toEqual(expected);

          await page.evaluate(() => {
            window.PDFViewerApplication.zoomIn();
          });
          expect(await check())
            .withContext(`In ${browserName}`)
            .toEqual(expected);

          await setHash(page, "page=2&zoom=100,0,500");
          expect(
            await page.evaluate(
              () => document.querySelectorAll(".highlightedArea").length
            )
          )
            .withContext(`In ${browserName}`)
            .toEqual(0);
        }
      );
    });

    it("must hide the toolbar and the sidebar", async () => {
      await withPages(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          const getTop = () =>
            page.evaluate(
              () =>
                document
                  .querySelector("#viewerContainer")
                  .getBoundingClientRect().top
            );
          const height = await getTop();
          expect(height).withContext(`In ${browserName}`).toBeGreaterThan(0);

          // The page is made to fit in the new space.
          const getPageHeight = async () =>
            (await getRect(page, ".page")).height;
          const pageHeight = await getPageHeight();
          await setHash(page, "toolbar=0");
          expect(await getPageHeight())
            .withContext(`In ${browserName}`)
            .toBeGreaterThan(pageHeight + height / 2);
          await setHash(page, "toolbar=1");
          // The size of the page is rounded.
          expect(Math.abs((await getPageHeight()) - pageHeight))
            .withContext(`In ${browserName}`)
            .toBeLessThanOrEqual(1);
          await setHash(page, "page=3&toolbar=0");
          expect(await page.evaluate(() => window.PDFViewerApplication.page))
            .withContext(`In ${browserName}`)
            .toEqual(3);
          await setHash(page, "page=1&toolbar=1");

          await page.click("#viewsManagerToggleButton");
          await page.waitForSelector("#viewsManager:not([hidden])");
          await setHash(page, "navpanes=0");
          await page.waitForSelector("#viewsManager", {
            hidden: true,
          });
          expect(await getTop())
            .withContext(`In ${browserName}`)
            .toBe(height);

          await page.click("#viewsManagerToggleButton");
          await page.waitForSelector("#viewsManager:not([hidden])");
          await setHash(page, "toolbar=0");
          await page.waitForSelector(".toolbar", { hidden: true });
          expect(await getTop())
            .withContext(`In ${browserName}`)
            .toBe(0);

          // The search still works.
          await page.keyboard.down("Control");
          await page.keyboard.press("f");
          await page.keyboard.up("Control");
          await page.waitForSelector("#findInput:focus", { visible: true });
          await page.keyboard.press("Escape");
          await page.waitForSelector(".toolbar", { hidden: true });

          await setHash(page, "toolbar=1");
          await page.waitForSelector(".toolbar", { visible: true });
          expect(await getTop())
            .withContext(`In ${browserName}`)
            .toBe(height);
        }
      );
    });
  });

  describe("Keyboard navigation in the outline (issue 20962)", () => {
    it("must move with the arrow keys", async () => {
      await withPages(
        "nested_outline.pdf",
        "#viewsManagerToggleButton",
        async (browserName, page) => {
          await showViewsManager(page);
          await page.click("#viewsManagerSelectorButton");
          await waitAndClick(page, "#outlinesViewMenu");
          await page.waitForSelector("#outlinesView.withNesting");

          const texts = await page.$$eval("#outlinesView a", links =>
            links.map(link => link.textContent)
          );
          const firstChild = await page.$eval(
            "#outlinesView > .treeItem .treeItem > a",
            link => link.textContent
          );
          const second = await page.$eval(
            "#outlinesView > .treeItem:nth-child(2) > a",
            link => link.textContent
          );
          expect(texts[1]).withContext(`In ${browserName}`).toBe(firstChild);
          await page.focus("#outlinesView a");

          for (const [key, text, isOpen] of [
            ["ArrowRight", firstChild, true],
            ["ArrowLeft", texts[0], true],
            ["ArrowLeft", texts[0], false],
            ["ArrowDown", second, false],
            ["ArrowUp", texts[0], false],
            ["ArrowUp", texts[0], false],
            ["ArrowRight", texts[0], true],
            ["ArrowDown", firstChild, true],
          ]) {
            await page.keyboard.press(key);
            const state = await page.evaluate(() => [
              document.activeElement.textContent,
              !document.querySelector(
                "#outlinesView > .treeItem > .treeItemsHidden"
              ),
            ]);
            expect(state)
              .withContext(`In ${browserName}, ${key}`)
              .toEqual([text, isOpen]);
          }
        }
      );
    });
  });

  describe("Outline item of the current page (issue 21422)", () => {
    it("must follow the current page", async () => {
      await withPages(
        "freeculture.pdf",
        ".textLayer .endOfContent",
        async (browserName, page) => {
          await showViewsManager(page);
          await page.click("#viewsManagerSelectorButton");
          await waitAndClick(page, "#outlinesViewMenu");
          await page.waitForSelector("#outlinesView.withNesting");

          const goTo = pageNumber =>
            page.evaluate(n => {
              window.PDFViewerApplication.page = n;
            }, pageNumber);
          const countClosed = () =>
            page.$$eval("#outlinesView .treeItemsHidden", els => els.length);
          const waitForItem = text =>
            page.waitForFunction(
              t => {
                const el = document.querySelector(
                  "#outlinesView .selected > a"
                );
                return el?.textContent === t && !!el.offsetParent;
              },
              {},
              text
            );
          const closed = await countClosed();
          expect(closed).withContext(`In ${browserName}`).toBeGreaterThan(0);

          // The item of the page is in a closed one, which stays closed.
          await goTo(310);
          const parent = await page.evaluate(
            () =>
              Array.from(document.querySelectorAll("#outlinesView a"))
                .find(a => a.textContent === "Fire Lots of Lawyers")
                .closest("#outlinesView > .treeItem")
                .querySelector("a").textContent
          );
          await waitForItem(parent);
          expect(await countClosed())
            .withContext(`In ${browserName}`)
            .toBe(closed);

          await page.evaluate(() => {
            for (const el of document.querySelectorAll(
              "#outlinesView .treeItemsHidden"
            )) {
              el.classList.remove("treeItemsHidden");
            }
          });
          await goTo(309);
          await goTo(310);
          await waitForItem("Fire Lots of Lawyers");

          // An item which was clicked stays selected.
          const clicked = await page.evaluate(() => {
            const link = document.querySelector("#outlinesView a");
            link.click();
            return link.textContent;
          });
          await page.waitForFunction(
            () => window.PDFViewerApplication.page < 300
          );
          await page.waitForSelector(
            "#outlinesView > .treeItem:first-child.selected"
          );
          // Nothing else gets selected once the page has been handled.
          await waitForScroll(page);
          await waitForItem(clicked);
        }
      );
    });
  });

  describe("Horizontal scrolling of a right-to-left document (issue 11154)", () => {
    it("must put the next page on the left", async () => {
      await withPages(
        "vertical.pdf",
        ".pdfViewer.rightToLeft .textLayer .endOfContent",
        async (browserName, page) => {
          const getState = async pageNumber => {
            await page.evaluate(n => {
              const { pdfViewer } = window.PDFViewerApplication;
              pdfViewer.scrollMode = 1; // = ScrollMode.HORIZONTAL
              pdfViewer.currentPageNumber = n;
            }, pageNumber);
            await waitForScroll(page);
            return page.evaluate(n => {
              const { pdfViewer } = window.PDFViewerApplication;
              const { left, right } =
                pdfViewer.container.getBoundingClientRect();
              const { div } = pdfViewer.getPageView(n - 1);
              const rect = div.getBoundingClientRect();
              return {
                current: pdfViewer.currentPageNumber,
                isVisible: rect.right > left && rect.left < right,
                lefts: Array.from(
                  document.querySelectorAll(".page"),
                  el => el.getBoundingClientRect().left
                ),
              };
            }, pageNumber);
          };

          const pagesCount = await page.evaluate(
            () => window.PDFViewerApplication.pagesCount
          );
          expect(pagesCount)
            .withContext(`In ${browserName}`)
            .toBeGreaterThan(1);
          for (const pageNumber of [2, 1]) {
            const { current, isVisible, lefts } = await getState(pageNumber);
            expect(current)
              .withContext(`In ${browserName}`)
              .toEqual(pageNumber);
            expect(isVisible).withContext(`In ${browserName}`).toBeTrue();
            expect(lefts[0])
              .withContext(`In ${browserName}`)
              .toBeGreaterThan(lefts[1]);
          }
        },
        { zoom: 300 }
      );
    });
  });

  describe("Shortcuts in the tooltips (issue 21765)", () => {
    const waitForTitle = (page, id, title) =>
      page.waitForFunction(
        (i, t) => document.getElementById(i).title === t,
        {},
        id,
        title
      );

    for (const [platform, locale, titles] of [
      [
        "Linux x86_64",
        "en-US",
        {
          printButton: "Print (Ctrl+P)",
          presentationMode: "Switch to Presentation Mode (Ctrl+Alt+P)",
          pageRotateCcw: "Rotate Counterclockwise (Shift+R)",
          zoomInButton: "Zoom In (Ctrl++)",
          secondaryToolbarToggleButton: "Tools",
          // The title is the name of the field for the screen readers.
          pageNumber: "Page",
        },
      ],
      [
        "MacIntel",
        "en-US",
        {
          printButton: "Print (Cmd+P)",
          presentationMode: "Switch to Presentation Mode (Cmd+Option+P)",
        },
      ],
      ["Linux x86_64", "fr", { printButton: "Imprimer (Ctrl+P)" }],
    ]) {
      it(`must show them on ${platform} in ${locale}`, async () => {
        const pages = await loadAndWait(
          "outline_goto_action.pdf",
          ".textLayer .endOfContent",
          null,
          {
            prePageSetup: page =>
              page.evaluateOnNewDocument(value => {
                Object.defineProperty(navigator, "platform", {
                  get: () => value,
                });
              }, platform),
          },
          { locale }
        );
        try {
          await Promise.all(
            pages.map(async ([, page]) => {
              for (const [id, title] of Object.entries(titles)) {
                await waitForTitle(page, id, title);
              }
              // The text of this button changes when there's an outline.
              await page.waitForFunction(() => {
                const { title } = document.getElementById(
                  "viewsManagerToggleButton"
                );
                return title.length > 10 && title.endsWith(" (F4)");
              });
              await page.evaluate(() => {
                document
                  .getElementById("printButton")
                  .setAttribute("data-l10n-id", "pdfjs-save-button");
              });
              await page.waitForFunction(
                old => {
                  const { title } = document.getElementById("printButton");
                  return (
                    title !== old && /^[^(]+ \((?:Ctrl|Cmd)\+P\)$/.test(title)
                  );
                },
                {},
                titles.printButton
              );
            })
          );
        } finally {
          await closePages(pages);
        }
      });
    }
  });

  describe("Languages", () => {
    for (const locale of ["ckb", "skr"]) {
      it(`must lay out the viewer from right to left in ${locale}`, async () => {
        await withPages(
          "empty.pdf",
          ".textLayer .endOfContent",
          async (browserName, page) => {
            expect(await page.evaluate(() => document.documentElement.dir))
              .withContext(`In ${browserName}`)
              .toEqual("rtl");
          },
          { options: { locale } }
        );
      });
    }

    it("must use English when a translation cannot be fetched", async () => {
      const pages = await loadAndWait(
        "empty.pdf",
        ".textLayer .endOfContent",
        null,
        {
          prePageSetup: page =>
            page.evaluateOnNewDocument(() => {
              const { fetch } = window;
              window.fetch = (url, ...args) =>
                fetch(
                  `${url}`.endsWith("/de/viewer.ftl") ? "/missing.ftl" : url,
                  ...args
                );
            }),
        },
        { locale: "de" }
      );
      try {
        await Promise.all(
          pages.map(([, page]) =>
            page.waitForFunction(
              () =>
                document.getElementById("printButton").title ===
                "Print (Ctrl+P)"
            )
          )
        );
      } finally {
        await closePages(pages);
      }
    });
  });

  describe("Swipe to turn the pages (issue 21805)", () => {
    let pages;

    beforeEach(async () => {
      pages = await loadAndWait(
        "tracemonkey.pdf",
        ".textLayer .endOfContent",
        "page-fit"
      );
    });

    afterEach(async () => {
      await closePages(pages);
    });

    const setup = (page, options) =>
      page.evaluate(async opts => {
        const { pdfViewer } = window.PDFViewerApplication;
        Object.assign(pdfViewer, opts);
        await new Promise(resolve => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        });
      }, options);

    async function swipe(page, dx, dy = 0) {
      const { x, y, width, height } = await getRect(page, "#viewerContainer");
      const startX = x + width / 2 - dx / 2;
      const startY = y + height / 2 - dy / 2;
      const finger = await page.touchscreen.touchStart(startX, startY);
      for (let i = 1; i <= 5; i++) {
        await finger.move(startX + (dx * i) / 5, startY + (dy * i) / 5);
      }
      await finger.end();
      return page.evaluate(
        () => window.PDFViewerApplication.pdfViewer.currentPageNumber
      );
    }

    it("must go to the next and the previous pages", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const check = async (expected, dx, dy) =>
            expect(await swipe(page, dx, dy))
              .withContext(`In ${browserName}, ${dx}, ${dy}`)
              .toEqual(expected);

          // Only with page scrolling.
          await setup(page, { currentPageNumber: 2 });
          await check(2, -200);

          await setup(page, { scrollMode: 3 /* = ScrollMode.PAGE */ });
          await page.evaluate(() => {
            window.addEventListener("touchmove", e => {
              window.isPrevented = e.defaultPrevented;
            });
          });
          await check(3, -200);
          expect(await page.evaluate(() => window.isPrevented))
            .withContext(`In ${browserName}`)
            .toBeTrue();
          await check(2, 200);
          await check(2, -30);

          await page.evaluate(() => {
            window.PDFViewerApplication.pdfViewer.viewer.classList.add(
              "rightToLeft"
            );
          });
          await check(3, 200);
          await check(2, -200);

          // Mostly vertical.
          await check(2, -100, 150);
          expect(await page.evaluate(() => window.isPrevented))
            .withContext(`In ${browserName}`)
            .toBeFalse();
        })
      );
    });

    it("must work when the browser re-uses the touch object", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          await setup(page, { currentPageNumber: 2, scrollMode: 3 });
          const pageNumber = await page.evaluate(() => {
            const target = document.getElementById("viewer");
            const touch = { clientX: 300, clientY: 300 };
            const dispatch = (type, clientX) => {
              touch.clientX = clientX;
              const event = new Event(type, { bubbles: true });
              event.touches = event.changedTouches = [touch];
              target.dispatchEvent(event);
            };
            dispatch("touchstart", 300);
            dispatch("touchmove", 200);
            dispatch("touchend", 100);
            return window.PDFViewerApplication.page;
          });
          expect(pageNumber).withContext(`In ${browserName}`).toEqual(3);
        })
      );
    });

    it("must not disturb the zoomed pages, the selection, the tools and the pinches", async () => {
      await Promise.all(
        pages.map(async ([browserName, page]) => {
          const check = async context =>
            expect(await swipe(page, -200))
              .withContext(`In ${browserName}, ${context}`)
              .toEqual(2);
          await setup(page, { currentPageNumber: 2, scrollMode: 3 });

          await setup(page, { currentScaleValue: "4" });
          await check("zoomed");
          await setup(page, { currentScaleValue: "page-fit" });

          await page.waitForSelector(
            ".page[data-page-number='2'] .textLayer .endOfContent"
          );
          await page.evaluate(() => {
            const span = document.querySelector(
              ".page[data-page-number='2'] .textLayer span[role='presentation']"
            );
            document.getSelection().selectAllChildren(span);
          });
          await page.evaluate(() => {
            window.addEventListener("touchmove", e => {
              window.isPrevented = e.defaultPrevented;
            });
          });
          await check("selection");
          expect(await page.evaluate(() => window.isPrevented))
            .withContext(`In ${browserName}, selection`)
            .toBeFalse();
          await page.evaluate(() => document.getSelection().empty());

          await switchToEditor("Ink", page);
          await check("drawing");
          await switchToEditor("Ink", page, /* disable = */ true);

          const { x, y, width, height } = await getRect(
            page,
            "#viewerContainer"
          );
          await pinch(page, {
            centerX: x + width / 2,
            centerY: y + height / 2,
            startGap: 150,
            endGap: 50,
          });
          expect(
            await page.evaluate(
              () => window.PDFViewerApplication.pdfViewer.currentPageNumber
            )
          )
            .withContext(`In ${browserName}, pinch`)
            .toEqual(2);

          // It works again once all this is over.
          expect(await swipe(page, -200))
            .withContext(`In ${browserName}`)
            .toEqual(3);
        })
      );
    });
  });

  describe("Dark mode (issue 22586)", () => {
    const DARK = 0xff1e1e1e;
    const WHITE = 0xffffffff;

    // The color of the corner of a page, or of its thumbnail or printed image.
    const waitForColor = (page, selector, color) =>
      page.waitForFunction(
        (sel, col) => {
          const element = document.querySelector(sel);
          if (!element || (element.tagName === "IMG" && !element.src)) {
            return false;
          }
          const ctx = new OffscreenCanvas(1, 1).getContext("2d");
          ctx.drawImage(element, -3, -3);
          const { data } = ctx.getImageData(0, 0, 1, 1);
          return new Uint32Array(data.buffer)[0] === col;
        },
        {},
        selector,
        color
      );
    const toggle = async page => {
      await waitAndClick(page, "#secondaryToolbarToggleButton");
      await waitAndClick(page, "#darkMode");
    };
    const mainCanvas = ".page[data-page-number='1'] .canvasWrapper canvas";

    it("must switch the pages, not the printed ones, and be remembered", async () => {
      const setups = {
        earlySetup: () => {
          window.print = () => {
            const ctx = new OffscreenCanvas(1, 1).getContext("2d");
            const image = document.querySelector("#printContainer img");
            ctx.drawImage(image, -3, -3);
            window.printedColor = Array.from(ctx.getImageData(0, 0, 1, 1).data);
          };
        },
      };
      const pages = await loadAndWait(
        "issue17826.pdf",
        mainCanvas,
        null,
        setups
      );
      try {
        await Promise.all(
          pages.map(async ([browserName, page]) => {
            await showViewsManager(page);
            const thumbnail = ".thumbnailImageContainer[page-number='1'] img";
            await waitForColor(page, mainCanvas, WHITE);
            await waitForColor(page, thumbnail, WHITE);

            await toggle(page);
            await waitForColor(page, mainCanvas, DARK);
            await waitForColor(page, thumbnail, DARK);

            await waitAndClick(page, "#printButton");
            await page.waitForFunction(() => window.printedColor);
            expect(await page.evaluate(() => window.printedColor))
              .withContext(`In ${browserName}`)
              .toEqual([255, 255, 255, 255]);

            await page.reload();
            await page.waitForSelector("#darkMode[aria-checked='true']");
            await waitForColor(page, mainCanvas, DARK);

            await toggle(page);
            await page.waitForSelector("#darkMode[aria-checked='false']");
            await waitForColor(page, mainCanvas, WHITE);
          })
        );
      } finally {
        await closePages(pages);
      }
    });
  });
});
