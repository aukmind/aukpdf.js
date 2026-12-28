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

import { DecodeStream } from "./decode_stream.js";
import { makeBrotliDecode } from "../../external/brotli/decode.js";

class BrotliStream extends DecodeStream {
  static #decode = null;

  #isAsync = true;

  constructor(stream, maybeLength) {
    super(maybeLength);

    this.stream = stream;
    this.dict = stream.dict;
  }

  readBlock() {
    // TODO: add some telemetry to measure how often we fallback here.
    const bytes = this.stream.getBytes();
    BrotliStream.#decode ??= makeBrotliDecode();
    const decodedData = BrotliStream.#decode(
      new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length)
    );

    this.buffer = new Uint8Array(
      decodedData.buffer,
      decodedData.byteOffset,
      decodedData.length
    );
    this.bufferLength = this.buffer.length;
    this.eof = true;
  }

  async getImageData(length, _decoderOptions) {
    const data = await this.asyncGetBytes();
    if (!data) {
      return this.getBytes(length);
    }
    return data.length <= length ? data : data.subarray(0, length);
  }

  async asyncGetBytes() {
    const data = await this.asyncGetBytesFromDecompressionStream("brotli");
    // DecompressionStream can fail (for example because there are some extra
    // bytes after the end of the compressed data), then we fallback to our
    // decoder.
    this.#isAsync = !!data;
    this.reset();
    return data;
  }

  get isAsync() {
    return this.#isAsync;
  }
}

export { BrotliStream };
