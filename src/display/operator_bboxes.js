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

/** @typedef {import("./page_viewport").PageViewport} PageViewport */

import { BBOX_INIT, transformedRectBoundingBox, Util } from "../shared/util.js";

// More than the rounding errors of the 32-bit bounds.
const BBOX_EPSILON = 1e-3;

// Anti-aliasing and hinting can draw glyphs slightly past their outlines.
const AREA_PADDING = 2;

// The recordedBBoxes API exposes packed bounds normalized to the canvas.
class BBoxReader {
  #data;

  constructor(data) {
    this.#data = data;
  }

  get buffer() {
    return this.#data.buffer;
  }

  get length() {
    return this.#data.length / 4;
  }

  isEmpty(index) {
    const offset = index * 4;
    return this.#data[offset] > this.#data[offset + 2];
  }

  minX(index) {
    return this.#data[index * 4] / 256;
  }

  minY(index) {
    return this.#data[index * 4 + 1] / 256;
  }

  maxX(index) {
    return (this.#data[index * 4 + 2] + 1) / 256;
  }

  maxY(index) {
    return (this.#data[index * 4 + 3] + 1) / 256;
  }
}

/**
 * Operation bounds stored as `[minX, minY, maxX, maxY]` in page space.
 */
class OperatorBBoxes {
  #data;

  #dependencies;

  /**
   * @param {Float32Array} data
   * @param {object | null} [dependencies] - Dependency graph for the debugger,
   *   only recorded with `pdfBug`.
   */
  constructor(data, dependencies = null) {
    this.#data = data;
    this.#dependencies = dependencies;
  }

  get length() {
    return this.#data.length >> 2;
  }

  /**
   * @param {number} index
   * @param {PageViewport} viewport
   * @returns {Array<number> | null} `[minX, minY, maxX, maxY]` in viewport
   *   coordinates.
   */
  getViewportBBox(index, viewport) {
    return this.#getBBox(index, viewport.transform);
  }

  #getBBox(index, transform) {
    const data = this.#data;
    const offset = index * 4;
    if (!(data[offset] <= data[offset + 2])) {
      return null;
    }
    const bbox = BBOX_INIT.slice();
    transformedRectBoundingBox(
      data[offset],
      data[offset + 1],
      data[offset + 2],
      data[offset + 3],
      transform,
      bbox
    );
    return bbox;
  }

  getCanvasBBoxes(transform, width, height) {
    const data = new Uint8ClampedArray(this.#data.length);
    const scaleX = 256 / width;
    const scaleY = 256 / height;
    for (let i = 0, ii = this.length; i < ii; i++) {
      const offset = i * 4;
      const bbox = this.#getBBox(i, transform);
      if (!bbox) {
        data[offset] = data[offset + 1] = 255;
        continue;
      }
      data[offset] = Math.floor(bbox[0] * scaleX + BBOX_EPSILON);
      data[offset + 1] = Math.floor(bbox[1] * scaleY + BBOX_EPSILON);
      data[offset + 2] = Math.ceil(bbox[2] * scaleX - BBOX_EPSILON);
      data[offset + 3] = Math.ceil(bbox[3] * scaleY - BBOX_EPSILON);
    }
    return new BBoxReader(data);
  }

  /**
   * @returns {Map<number, object>} The operations needed by each drawing one.
   */
  getDebugMetadata() {
    const metadata = new Map();
    if (!this.#dependencies) {
      return metadata;
    }
    const { offsets, dependencies, renderingOps } = this.#dependencies;
    for (let index = 0, ii = this.length; index < ii; index++) {
      if (!renderingOps[index]) {
        continue;
      }
      const reached = new Set();
      const stack = [index];
      while (stack.length > 0) {
        const current = stack.pop();
        for (let i = offsets[current], j = offsets[current + 1]; i < j; i++) {
          const dependency = dependencies[i];
          if (!reached.has(dependency)) {
            reached.add(dependency);
            stack.push(dependency);
          }
        }
      }
      metadata.set(index, {
        dependencies: reached,
        isRenderingOperation: true,
      });
    }
    return metadata;
  }

  /**
   * @param {PageViewport} viewport
   * @param {Array<number>} rect - `[minX, minY, maxX, maxY]` in viewport
   *   coordinates, padded by two units.
   * @returns {function(number): boolean} Filter retaining operations whose
   *   bounds intersect `rect`, including dependencies.
   */
  getFilter(viewport, rect) {
    const bbox = BBOX_INIT.slice();
    transformedRectBoundingBox(
      rect[0] - AREA_PADDING,
      rect[1] - AREA_PADDING,
      rect[2] + AREA_PADDING,
      rect[3] + AREA_PADDING,
      Util.inverseTransform(viewport.transform),
      bbox
    );
    const minX = bbox[0] - BBOX_EPSILON;
    const minY = bbox[1] - BBOX_EPSILON;
    const maxX = bbox[2] + BBOX_EPSILON;
    const maxY = bbox[3] + BBOX_EPSILON;
    const data = this.#data;
    return index => {
      const offset = index * 4;
      return (
        data[offset] <= data[offset + 2] &&
        data[offset] <= maxX &&
        data[offset + 2] >= minX &&
        data[offset + 1] <= maxY &&
        data[offset + 3] >= minY
      );
    };
  }
}

export { OperatorBBoxes };
