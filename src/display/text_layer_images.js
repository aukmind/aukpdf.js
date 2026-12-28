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

import { rotateFraction } from "./dom_utils.js";
import { Util } from "../shared/util.js";

function percentage(value) {
  return `${(value * 100).toFixed(2)}%`;
}

/**
 * @param {Array<number>} coords - The top left, bottom left and top right
 *   corners of an image, as fractions of the page.
 * @param {number} rotation - The rotation to apply to the page.
 * @param {number} pageWidth - The width of the rotated page.
 * @param {number} pageHeight - The height of the rotated page.
 */
function getImageBox(coords, rotation, pageWidth, pageHeight) {
  const [[x1, y1], [x2, y2], [x3, y3]] = [0, 2, 4].map(i => {
    const [x, y] = rotateFraction(coords[i], coords[i + 1], rotation);
    return [x * pageWidth, y * pageHeight];
  });
  const width = Math.hypot(x3 - x1, y3 - y1);
  const height = Math.hypot(x2 - x1, y2 - y1);
  const transform = [
    (x3 - x1) / width,
    (y3 - y1) / width,
    (x2 - x1) / height,
    (y2 - y1) / height,
    0,
    0,
  ];
  return { x: x1, y: y1, width, height, transform };
}

/**
 * Used to manage paceholder <canvas> elements that, when right-clicked on,
 * are populated with the corresponding image extracted from the PDF page.
 */
class TextLayerImages {
  #coordinates = [];

  #coordinatesByElement = new Map();

  #getCanvasRotation = null;

  #getPageCanvas = null;

  #minSize = 0;

  #pageWidth = 0;

  #pageHeight = 0;

  #recordedRotation = 0;

  static #activeImage = null;

  // `coordinates` are relative to the canvas they were recorded on, which can
  // have another rotation than the current one.
  constructor(
    minSize,
    coordinates,
    viewport,
    getPageCanvas,
    recordedRotation = viewport.rotation,
    getCanvasRotation = () => viewport.rotation
  ) {
    this.#minSize = minSize;
    this.#coordinates = coordinates;
    this.#pageWidth = viewport.rawDims.pageWidth;
    this.#pageHeight = viewport.rawDims.pageHeight;
    this.#getPageCanvas = getPageCanvas;
    this.#recordedRotation = recordedRotation;
    this.#getCanvasRotation = getCanvasRotation;
  }

  render() {
    const container = document.createElement("div");
    container.className = "textLayerImages";

    for (let i = 0; i < this.#coordinates.length; i += 6) {
      const el = this.#createImagePlaceholder(
        this.#coordinates.subarray(i, i + 6)
      );
      if (el) {
        container.append(el);
      }
    }

    container.addEventListener("contextmenu", event => {
      if (!(event.target instanceof HTMLCanvasElement)) {
        return;
      }
      const imgElement = event.target;
      const coords = this.#coordinatesByElement.get(imgElement);
      if (!coords) {
        return;
      }

      const activeImage = TextLayerImages.#activeImage?.deref();
      if (activeImage && activeImage !== imgElement) {
        activeImage.width = 0;
        activeImage.height = 0;
      }
      TextLayerImages.#activeImage = new WeakRef(imgElement);

      const pageCanvas = this.#getPageCanvas();
      const { x, y, width, height, transform } = getImageBox(
        coords,
        this.#getCanvasRotation() - this.#recordedRotation,
        pageCanvas.width,
        pageCanvas.height
      );
      const [a, b, c, d] = transform;

      // Start at the first whole pixel inside the image.
      const imageX = a + c < 0 ? Math.floor(x) : Math.ceil(x);
      const imageY = b + d < 0 ? Math.floor(y) : Math.ceil(y);
      const dx = imageX - x;
      const dy = imageY - y;

      imgElement.width = Math.floor(width - Math.abs(a * dx + b * dy));
      imgElement.height = Math.floor(height - Math.abs(c * dx + d * dy));

      const ctx = imgElement.getContext("2d");
      ctx.setTransform(...Util.inverseTransform(transform));
      ctx.translate(-imageX, -imageY);
      ctx.drawImage(pageCanvas, 0, 0);
    });

    return container;
  }

  #createImagePlaceholder(coords) {
    const { x, y, width, height, transform } = getImageBox(
      coords,
      -this.#recordedRotation,
      this.#pageWidth,
      this.#pageHeight
    );

    if (width < this.#minSize || height < this.#minSize) {
      return null;
    }

    const imgElement = document.createElement("canvas");
    imgElement.className = "textLayerImagePlaceholder";
    imgElement.width = 0;
    imgElement.height = 0;
    Object.assign(imgElement.style, {
      opacity: 0,
      position: "absolute",
      left: percentage(x / this.#pageWidth),
      top: percentage(y / this.#pageHeight),
      width: percentage(width / this.#pageWidth),
      height: percentage(height / this.#pageHeight),
      transformOrigin: "0% 0%",
      transform: `matrix(${transform.join(",")})`,
    });

    this.#coordinatesByElement.set(imgElement, coords);

    return imgElement;
  }
}

export { TextLayerImages };
