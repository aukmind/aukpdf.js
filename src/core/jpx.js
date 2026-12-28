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

import { BaseException, shadow } from "../shared/util.js";
import { WasmImage } from "./wasm_image.js";

class JpxError extends BaseException {
  constructor(msg) {
    super(msg, "JpxError");
  }
}

class JpxImage extends WasmImage {
  static get instance() {
    return shadow(
      this,
      "instance",
      new JpxImage("openjpeg.wasm", "openjpeg_nowasm_fallback.js")
    );
  }

  async decode(
    context,
    bytes,
    {
      numComponents,
      isIndexedColormap = false,
      smaskInData = false,
      reducePower = 0,
    } = {}
  ) {
    const padComponents = numComponents !== undefined;
    numComponents ??= 4;
    const module = await this._getModule(
      context,
      () =>
        import(
          /* webpackChunkName: "openjpeg" */ "../../external/openjpeg/openjpeg.js"
        )
    );

    if (!module) {
      throw new JpxError("OpenJPEG failed to initialize");
    }
    let ptr;

    try {
      const size = bytes.length;
      ptr = module._malloc(size);
      module.writeArrayToMemory(bytes, ptr);
      const ret = module._jp2_decode(
        ptr,
        size,
        numComponents > 0 ? numComponents : 0,
        !!isIndexedColormap,
        !!smaskInData,
        reducePower,
        padComponents
      );
      if (ret) {
        const { errorMessages } = module;
        if (errorMessages) {
          delete module.errorMessages;
          throw new JpxError(errorMessages);
        }
        throw new JpxError("Unknown error");
      }
      const { imageData } = module;
      return imageData;
    } finally {
      if (ptr) {
        module._free(ptr);
      }
      module.imageData = null;
    }
  }

  static parseImageProperties(stream) {
    // No need to use OpenJPEG here since we're only getting very basic
    // information which are located in the first bytes of the file.
    let newByte = stream.getByte();
    let lastBytes = 0;
    let hasPalette = false;
    let properties = null;
    while (newByte >= 0) {
      const oldByte = newByte;
      lastBytes = (lastBytes << 8) | oldByte;
      hasPalette ||= lastBytes === 0x70636c72; // "pclr" box
      newByte = stream.getByte();
      const code = (oldByte << 8) | newByte;
      // Image and tile size (SIZ), it always follows the start marker (SOC).
      if (code === 0xff51 && (lastBytes & 0xffffff) === 0xff4fff) {
        stream.skip(4);
        const Xsiz = stream.getInt32() >>> 0; // Byte 4
        const Ysiz = stream.getInt32() >>> 0; // Byte 8
        const XOsiz = stream.getInt32() >>> 0; // Byte 12
        const YOsiz = stream.getInt32() >>> 0; // Byte 16
        stream.skip(16);
        const Csiz = stream.getUint16(); // Byte 36
        properties = {
          width: Xsiz - XOsiz,
          height: Ysiz - YOsiz,
          offsetX: XOsiz,
          offsetY: YOsiz,
          // Results are always returned as `Uint8ClampedArray`s.
          bitsPerComponent: 8,
          componentsCount: Csiz,
          hasPalette,
          decompositionLevels: 0,
        };
        stream.skip(3 * Csiz);
        newByte = stream.getByte();
      } else if (properties && code === 0xff52) {
        // Coding style default (COD)
        stream.skip(7);
        properties.decompositionLevels = stream.getByte();
        break;
      }
    }
    if (!properties) {
      throw new JpxError("No size marker found in JPX stream");
    }
    return properties;
  }
}

export { JpxError, JpxImage };
