/* Copyright 2025 Mozilla Foundation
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

import { FeatureTest, Util, warn } from "../shared/util.js";
import { ColorSpace } from "./colorspace.js";
import { QCMS } from "../../external/qcms/qcms_utils.js";
import { WasmLoader } from "./wasm_loader.js";

// The fraction is truncated when the value is converted to an integer.
function toByte(value) {
  if (value >= 1) {
    return 255;
  }
  return value > 0 ? value * 255 : 0;
}

// Images with at least this number of pixels, and not too many colors, have
// each color converted only once.
const MIN_CACHED_COUNT = 2 ** 16;
const MAX_CACHED_COLORS = 2 ** 12;

class IccColorSpace extends ColorSpace {
  #transformer;

  #convertPixel;

  static #loadPromises = new WeakMap();

  static #qcms = null;

  static #finalizer = null;

  constructor(iccProfile, name, numComps) {
    const qcms = IccColorSpace.#qcms;
    if (!qcms) {
      throw new Error("No ICC color space support");
    }

    super(name, numComps);

    let inType;
    switch (numComps) {
      case 1:
        inType = qcms.DataType.Gray8;
        this.#convertPixel = (src, srcOffset) =>
          qcms.qcms_convert_one(this.#transformer, toByte(src[srcOffset]));
        break;
      case 3:
        inType = qcms.DataType.RGB8;
        this.#convertPixel = (src, srcOffset) =>
          qcms.qcms_convert_three(
            this.#transformer,
            toByte(src[srcOffset]),
            toByte(src[srcOffset + 1]),
            toByte(src[srcOffset + 2])
          );
        break;
      case 4:
        inType = qcms.DataType.CMYK;
        this.#convertPixel = (src, srcOffset) =>
          qcms.qcms_convert_four(
            this.#transformer,
            toByte(src[srcOffset]),
            toByte(src[srcOffset + 1]),
            toByte(src[srcOffset + 2]),
            toByte(src[srcOffset + 3])
          );
        break;
      default:
        throw new Error(`Unsupported number of components: ${numComps}`);
    }
    this.#transformer = qcms.qcms_transformer_from_memory(
      iccProfile,
      inType,
      qcms.Intent.Perceptual
    );
    if (!this.#transformer) {
      throw new Error("Failed to create ICC color space");
    }
    IccColorSpace.#finalizer ||= new FinalizationRegistry(transformer => {
      qcms.qcms_drop_transformer(transformer);
    });
    IccColorSpace.#finalizer.register(this, this.#transformer);
  }

  getRgbHex(src, srcOffset) {
    const color = this.#convertPixel(src, srcOffset);
    return Util.makeHexColor(color >> 16, (color >> 8) & 0xff, color & 0xff);
  }

  getRgbItem(src, srcOffset, dest, destOffset) {
    const color = this.#convertPixel(src, srcOffset);
    dest[destOffset] = color >> 16;
    dest[destOffset + 1] = (color >> 8) & 0xff;
    dest[destOffset + 2] = color & 0xff;
  }

  getRgbItems(src, count, dest, destOffset, alpha01) {
    const { numComps } = this;
    const length = count * numComps;
    const scaled = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      scaled[i] = toByte(src[i]);
    }
    QCMS._destBuffer = dest;
    QCMS._destOffset = destOffset;
    // `scaled` is freshly allocated, so unlike in getRgbBuffer it can never
    // alias `dest`: an RGBA destination always has an alpha channel to keep.
    QCMS._keepAlpha = alpha01 === 1;
    IccColorSpace.#qcms.qcms_convert_array(
      this.#transformer,
      scaled,
      alpha01 === 1
    );
    QCMS._destBuffer = null;
  }

  getRgbBuffer(src, srcOffset, count, dest, destOffset, bits, alpha01) {
    src = src.subarray(srcOffset, srcOffset + count * this.numComps);
    if (bits !== 8) {
      const scale = 255 / ((1 << bits) - 1);
      for (let i = 0, ii = src.length; i < ii; i++) {
        src[i] *= scale;
      }
    }
    const destStart = dest.byteOffset + destOffset;
    if (
      this.numComps === 3 &&
      count >= MIN_CACHED_COUNT &&
      src.length === count * 3 &&
      alpha01 === 1 &&
      dest.buffer !== src.buffer &&
      FeatureTest.isLittleEndian &&
      destStart % 4 === 0
    ) {
      const pixels = new Uint32Array(dest.buffer, destStart, count);
      const converted = this.#convertCached(src, pixels);
      if (converted === count) {
        return;
      }
      src = src.subarray(converted * 3);
      destOffset += converted * 4;
    }
    this.#convertArray(src, dest, destOffset, alpha01);
  }

  /**
   * Convert the 8-bit colors of an image, each distinct color only once, as
   * long as there aren't too many of them.
   * @param {TypedArray} src - RGB components, or the pixels when it's `dest32`.
   * @param {Uint32Array} dest32 - Little-endian RGBA pixels. Their alpha is
   *   kept, and the transparent ones in `src` are ignored.
   * @returns {number} The number of converted pixels.
   */
  #convertCached(src, dest32) {
    const isInPlace = src === dest32;
    const mask = MAX_CACHED_COLORS * 4 - 1;
    const keys = new Int32Array(mask + 1).fill(-1);
    const values = new Uint32Array(mask + 1);
    const qcms = IccColorSpace.#qcms,
      transformer = this.#transformer;
    let numColors = 0,
      lastColor = -1,
      lastValue = 0;

    for (let i = 0, j = 0, ii = dest32.length; i < ii; i++, j += 3) {
      const pixel = dest32[i];
      let color;
      if (isInPlace) {
        if (pixel >>> 24 === 0) {
          continue;
        }
        color = pixel & 0xffffff;
      } else {
        color = src[j] | (src[j + 1] << 8) | (src[j + 2] << 16);
      }
      if (color !== lastColor) {
        let hash = (Math.imul(color, 0x9e3779b1) >>> 16) & mask;
        while (keys[hash] !== color && keys[hash] !== -1) {
          hash = (hash + 1) & mask;
        }
        if (keys[hash] === -1) {
          if (numColors++ === MAX_CACHED_COLORS) {
            return i;
          }
          const rgb = qcms.qcms_convert_three(
            transformer,
            color & 0xff,
            (color >> 8) & 0xff,
            color >> 16
          );
          keys[hash] = color;
          values[hash] = (rgb >> 16) | (rgb & 0xff00) | ((rgb & 0xff) << 16);
        }
        lastColor = color;
        lastValue = values[hash];
      }
      dest32[i] = (pixel & 0xff000000) | lastValue;
    }
    return dest32.length;
  }

  convertPixels(pixels) {
    const start = this.#convertCached(pixels, pixels);
    const count = pixels.length - start;
    if (count === 0) {
      return;
    }
    // Too many colors, convert the remaining ones together.
    const rgb = new Uint8Array(count * 3);
    for (let i = start, j = 0, ii = pixels.length; i < ii; i++, j += 3) {
      const pixel = pixels[i];
      rgb[j] = pixel;
      rgb[j + 1] = pixel >> 8;
      rgb[j + 2] = pixel >> 16;
    }
    const dest = new Uint8ClampedArray(pixels.buffer, pixels.byteOffset);
    this.#convertArray(rgb, dest, start * 4, /* alpha01 = */ 1);
  }

  #convertArray(src, dest, destOffset, alpha01) {
    QCMS._destBuffer = dest;
    QCMS._destOffset = destOffset;
    // The wasm side always fills alpha in, so say when the destination's own
    // alpha must survive: an /SMask has been decoded into it by now.
    QCMS._keepAlpha = alpha01 === 1 && dest.buffer !== src.buffer;
    IccColorSpace.#qcms.qcms_convert_array(
      this.#transformer,
      src,
      alpha01 === 1
    );
    QCMS._destBuffer = null;
  }

  static load(context) {
    if (!context?.options.useWasm) {
      return false;
    }
    // Keep the result for the lifetime of this document.
    return this.#loadPromises.getOrInsertComputed(context, async () => {
      try {
        const [qcms, module] = await Promise.all([
          this.#qcms ||
            import(
              /* webpackChunkName: "qcms" */ "../../external/qcms/qcms.js"
            ),
          WasmLoader.compile(context, "qcms_bg.wasm"),
        ]);
        if (!this.#qcms) {
          // initSync only instantiates the already compiled module.
          QCMS._memory = qcms.initSync({ module }).memory;
          this.#qcms = qcms;
        }
        return true;
      } catch (ex) {
        warn(`No ICC color space support: "${ex}".`);
        return false;
      }
    });
  }

  static async createCmyk(context) {
    if (!(await this.load(context))) {
      return null;
    }
    try {
      const iccProfile = await WasmLoader.fetch(
        context,
        "iccUrl",
        "CGATS001Compat-v2-micro.icc"
      );
      return new IccColorSpace(iccProfile, "DeviceCMYK", 4);
    } catch (ex) {
      warn(`No CMYK ICC profile support: "${ex}".`);
      return null;
    }
  }
}

export { IccColorSpace };
