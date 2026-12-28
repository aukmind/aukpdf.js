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

import { shadow, warn } from "../shared/util.js";
import { ColorSpaceUtils } from "./colorspace_utils.js";
import { DecodeStream } from "./decode_stream.js";
import { Dict } from "./primitives.js";
import { getJpegImageInfo } from "./jpeg_utils.js";

// The JS decoder is fast enough for smaller images, in pixels.
const MIN_NATIVE_DECODE_AREA = 2 ** 18;

// The EOI (End of Image) marker is normally followed by padding at most.
function hasEndMarker(data) {
  for (let i = data.length - 1; i > 0; i--) {
    if (data[i] === 0xd9 && data[i - 1] === 0xff) {
      return true;
    }
  }
  return false;
}

// Without an EOI marker, `ImageDecoder` rejects the image as incomplete.
function appendEndMarker(data) {
  const { length } = data;
  const newData = new Uint8Array(length + 2);
  newData.set(data);
  newData[length] = 0xff;
  newData[length + 1] = 0xd9;
  return newData;
}

/**
 * For JPEG's we use a library to decode these images and the stream behaves
 * like all the other DecodeStreams.
 */
class JpegStream extends DecodeStream {
  #pdfManager;

  constructor(stream, maybeLength, params, pdfManager) {
    super(maybeLength);

    this.stream = stream;
    this.dict = stream.dict;
    this.maybeLength = maybeLength;
    this.params = params;
    this.#pdfManager = pdfManager;
  }

  static get canUseImageDecoder() {
    return shadow(
      this,
      "canUseImageDecoder",
      ImageDecoder.isTypeSupported("image/jpeg")
    );
  }

  get bytes() {
    // If `this.maybeLength` is null, we'll get the entire stream.
    return shadow(this, "bytes", this.stream.getBytes(this.maybeLength));
  }

  get isAsyncDecoder() {
    return true;
  }

  ensureBuffer(requested) {
    // The decoder supplies the entire buffer, even for a partial read.
  }

  get jpegOptions() {
    const jpegOptions = { colorTransform: undefined };

    // Fetching the 'ColorTransform' entry, if it exists.
    if (this.params instanceof Dict) {
      const colorTransform = this.params.get("ColorTransform");
      if (Number.isInteger(colorTransform)) {
        jpegOptions.colorTransform = colorTransform;
      }
    }
    return shadow(this, "jpegOptions", jpegOptions);
  }

  #skipUselessBytes(data) {
    // Some images may contain 'junk' before the SOI (start-of-image) marker.
    // Note: this seems to mainly affect inline images.
    for (let i = 0, ii = data.length - 1; i < ii; i++) {
      if (data[i] === 0xff && data[i + 1] === 0xd8) {
        if (i > 0) {
          data = data.subarray(i);
        }
        break;
      }
    }
    return data;
  }

  async getImageData(length, decoderOptions) {
    const data = await super.getImageData(length, decoderOptions);
    return this.canAsyncDecodeImageFromBuffer ? data : this.getBytes(length);
  }

  async decodeImage(bytes) {
    if (this.eof) {
      return this.buffer;
    }
    bytes = this.#skipUselessBytes(bytes || this.bytes);
    const nativeData = await this.#decodeNatively(bytes);
    if (nativeData) {
      this.buffer = nativeData;
      this.bufferLength = nativeData.length;
      this.eof = true;
      return this.buffer;
    }
    const { JpegImage } = await import(
      /* webpackChunkName: "jpeg" */ "./jpg.js"
    );

    // TODO: if an image has a mask we need to combine the data.
    // So ideally get a VideoFrame from getTransferableImage and then use
    // copyTo.

    const jpegImage = new JpegImage(this.jpegOptions);
    jpegImage.parse(bytes);
    const { forceRGBA, forceRGB } = this;
    const cmyk =
      jpegImage.numComponents === 4 && (forceRGBA || forceRGB)
        ? await ColorSpaceUtils.getCmyk(this.dict?.xref)
        : undefined;
    const data = jpegImage.getData({
      width: this.drawWidth,
      height: this.drawHeight,
      forceRGBA,
      forceRGB,
      cmyk,
    });
    this.buffer = data;
    this.bufferLength = data.length;
    this.eof = true;

    return this.buffer;
  }

  /**
   * Decode a large image with the decoder of the browser, which runs in
   * parallel and is a lot faster than the JS one.
   * @param {number} width - The expected width.
   * @param {number} height - The expected height.
   * @param {Uint8Array} [data]
   * @returns {Promise<object|null>} The RGBA pixels and the number of
   *   components of the image, or `null` if it isn't possible.
   */
  async getNativePixels(width, height, data = null) {
    if (
      !(width * height >= MIN_NATIVE_DECODE_AREA) ||
      !this.#pdfManager.evaluatorOptions.isImageDecoderSupported ||
      !(await JpegStream.canUseImageDecoder)
    ) {
      return null;
    }
    let decoder, frame;
    try {
      data ||= this.#skipUselessBytes(
        (this.canAsyncDecodeImageFromBuffer &&
          (await this.stream.asyncGetBytes())) ||
          this.bytes
      );
      const info = getJpegImageInfo(data, this.jpegOptions.colorTransform);
      if (info?.width !== width || info.height !== height) {
        return null;
      }
      const { exifStart, exifEnd, numComponents } = info;
      if (numComponents !== 1 && numComponents !== 3) {
        return null;
      }
      // Always use a copy, since the original data is still needed.
      data = hasEndMarker(data) ? data.slice() : appendEndMarker(data);
      // Ignore the orientation, see `getTransferableImage`.
      data.fill(0x00, exifStart, exifEnd);

      decoder = new ImageDecoder({
        data,
        type: "image/jpeg",
        preferAnimation: false,
        // The color space comes from the PDF.
        colorSpaceConversion: "none",
        transfer: [data.buffer],
      });
      frame = (await decoder.decode()).image;
      if (frame.displayWidth !== width || frame.displayHeight !== height) {
        return null;
      }
      const options = { format: "RGBA" };
      const size = width * height * 4;
      if (frame.allocationSize(options) !== size) {
        return null;
      }
      const rgba = new Uint8ClampedArray(size);
      const [{ offset, stride }] = await frame.copyTo(rgba, options);
      return offset === 0 && stride === width * 4
        ? { rgba, numComponents }
        : null;
    } catch (reason) {
      warn(`getNativePixels - failed: "${reason}".`);
      return null;
    } finally {
      frame?.close();
      decoder?.close();
    }
  }

  async #decodeNatively(data) {
    const { drawWidth, drawHeight, forceRGBA, forceRGB } = this;
    const image = await this.getNativePixels(drawWidth, drawHeight, data);
    if (!image) {
      return null;
    }
    const { rgba, numComponents } = image;
    if (forceRGBA) {
      return rgba;
    }
    const step = numComponents === 1 && !forceRGB ? 1 : 3;
    const components = new Uint8Array((rgba.length / 4) * step);
    if (step === 1) {
      for (let i = 0, ii = components.length; i < ii; i++) {
        components[i] = rgba[i << 2];
      }
    } else {
      for (let i = 0, j = 0, ii = rgba.length; i < ii; i += 4, j += 3) {
        components[j] = rgba[i];
        components[j + 1] = rgba[i + 1];
        components[j + 2] = rgba[i + 2];
      }
    }
    return new Uint8ClampedArray(components.buffer);
  }

  get canAsyncDecodeImageFromBuffer() {
    return this.stream.isAsync;
  }

  async getTransferableImage(width, height) {
    if (
      !this.#pdfManager.evaluatorOptions.isImageDecoderSupported ||
      !(await JpegStream.canUseImageDecoder)
    ) {
      return null;
    }
    const jpegOptions = this.jpegOptions;
    let decoder;
    try {
      // TODO: If the stream is Flate & DCT we could try to just pipe the
      // the DecompressionStream into the ImageDecoder: it'll avoid the
      // intermediate ArrayBuffer.
      const bytes =
        (this.canAsyncDecodeImageFromBuffer &&
          (await this.stream.asyncGetBytes())) ||
        this.bytes;
      if (!bytes) {
        return null;
      }
      let data = this.#skipUselessBytes(bytes);
      const info = getJpegImageInfo(data, jpegOptions.colorTransform);
      if (!info) {
        return null;
      }
      const {
        width: frameWidth,
        height: frameHeight,
        exifStart,
        exifEnd,
      } = info;
      const reducePower = this.#pdfManager.imageResizer.getReducePower(
        frameWidth,
        frameHeight
      );
      if (
        (frameWidth !== width || frameHeight !== height) &&
        (reducePower || !frameHeight)
      ) {
        // Only downscale when the SOF and image dictionary dimensions match.
        return null;
      }
      if (exifStart) {
        // Replace the entire EXIF-block with dummy data, to ensure that a
        // non-default EXIF orientation won't cause the image to be rotated
        // when using `ImageDecoder` (fixes bug1942064.pdf).
        //
        // Copy the data first, to avoid modifying the original PDF document.
        data = data.slice();
        data.fill(0x00, exifStart, exifEnd);
      }
      if (!hasEndMarker(data)) {
        data = appendEndMarker(data);
      }
      const init = {
        data,
        type: "image/jpeg",
        preferAnimation: false,
      };
      // Request reduced dimensions; ImageDecoder treats them as best-effort.
      if (reducePower) {
        const factor = 2 ** reducePower;
        init.desiredWidth = Math.ceil(frameWidth / factor);
        init.desiredHeight = Math.ceil(frameHeight / factor);
      }
      decoder = new ImageDecoder(init);

      return (await decoder.decode()).image;
    } catch (reason) {
      warn(`getTransferableImage - failed: "${reason}".`);
      return null;
    } finally {
      decoder?.close();
    }
  }

  get isImageStream() {
    return true;
  }
}

export { JpegStream };
