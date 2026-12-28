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

import { DecodeStream } from "./decode_stream.js";

class RunLengthStream extends DecodeStream {
  constructor(str, maybeLength) {
    super(maybeLength);

    this.stream = str;
    this.dict = str.dict;
  }

  /**
   * Check, without decoding the data, that all of its bytes have one value.
   * @param {number} value
   * @param {number} length - The minimum number of decoded bytes.
   * @returns {boolean}
   */
  isUniform(value, length) {
    const { stream } = this;
    if (stream.isAsync || this.bufferLength > 0) {
      return false;
    }
    const data = stream.getBytes();
    stream.reset();

    let decoded = 0;
    for (let i = 0, ii = data.length; i < ii && decoded < length;) {
      const n = data[i++];
      if (n === 128) {
        break;
      }
      if (n > 128) {
        if (data[i++] !== value) {
          return false;
        }
        decoded += 257 - n;
        continue;
      }
      for (const end = i + n + 1; i < end; i++) {
        if (data[i] !== value) {
          return false;
        }
      }
      decoded += n + 1;
    }
    return decoded >= length;
  }

  readBlock() {
    // The repeatHeader has following format. The first byte defines type of run
    // and amount of bytes to repeat/copy: n = 0 through 127 - copy next n bytes
    // (in addition to the second byte from the header), n = 129 through 255 -
    // duplicate the second byte from the header (257 - n) times, n = 128 - end.
    const repeatHeader = this.stream.getBytes(2);
    if (repeatHeader.length < 2 || repeatHeader[0] === 128) {
      this.eof = true;
      return;
    }

    let buffer;
    let bufferLength = this.bufferLength;
    let n = repeatHeader[0];
    if (n < 128) {
      // copy n bytes
      buffer = this.ensureBuffer(bufferLength + n + 1);
      buffer[bufferLength++] = repeatHeader[1];
      if (n > 0) {
        const source = this.stream.getBytes(n);
        buffer.set(source, bufferLength);
        bufferLength += source.length;
      }
    } else {
      n = 257 - n;
      buffer = this.ensureBuffer(bufferLength + n + 1);
      buffer.fill(repeatHeader[1], bufferLength, bufferLength + n);
      bufferLength += n;
    }
    this.bufferLength = bufferLength;
  }
}

export { RunLengthStream };
