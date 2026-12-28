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

import { LZWStream } from "../lzw_stream.js";
import { RunLengthStream } from "../run_length_stream.js";
import { Stream } from "../stream.js";

const MAX_PIXELS = 1e8;

function readTags(view) {
  const littleEndian = view.getUint16(0) === 0x4949;
  const tags = new Map();
  const start = view.getUint32(4, littleEndian);
  for (let i = 0, ii = view.getUint16(start, littleEndian); i < ii; i++) {
    const pos = start + 2 + 12 * i;
    const type = view.getUint16(pos + 2, littleEndian);
    const isShort = type === 3;
    if (!isShort && type !== 4) {
      continue;
    }
    const count = view.getUint32(pos + 4, littleEndian);
    const size = isShort ? 2 : 4;
    const offset =
      count * size > 4 ? view.getUint32(pos + 8, littleEndian) : pos + 8;
    const values = [];
    for (let p = offset; p < offset + count * size; p += size) {
      values.push(
        isShort
          ? view.getUint16(p, littleEndian)
          : view.getUint32(p, littleEndian)
      );
    }
    tags.set(view.getUint16(pos, littleEndian), values);
  }
  return tags;
}

/**
 * The browsers cannot show TIFF images, hence convert the first page into a
 * BMP. Only black and white, gray and RGB images are supported, either
 * uncompressed or with a LZW or PackBits compression.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array|null}
 */
function convertTiffToBmp(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (![0x49492a00, 0x4d4d002a].includes(view.getUint32(0))) {
    return null;
  }
  const tags = readTags(view);
  const get = (tag, defaultValue) => tags.get(tag)?.[0] ?? defaultValue;
  const width = get(256, 0);
  const height = get(257, 0);
  const bits = get(258, 1);
  const compression = get(259, 1);
  const photometric = get(262, 0);
  const offsets = tags.get(273);
  const samples = get(277, 1);
  const isRGB = photometric === 2;
  const hasPredictor = compression === 5 && get(317, 1) === 2;

  if (
    !offsets ||
    !(width * height > 0 && width * height < MAX_PIXELS) ||
    ![1, 5, 32773].includes(compression) ||
    photometric > 2 ||
    (bits !== 8 && (bits !== 1 || samples > 1 || hasPredictor)) ||
    (isRGB && samples < 3) ||
    get(284, 1) !== 1 // The colors are in separate planes.
  ) {
    return null;
  }

  const rowSize = Math.ceil((width * bits * samples) / 8);
  const rowsPerStrip = Math.min(get(278, height), height);
  const bmpRowSize = (width * 3 + 3) & ~3;
  const bmp = new Uint8Array(54 + bmpRowSize * height);
  const header = new DataView(bmp.buffer);
  header.setUint16(0, 0x424d);
  header.setUint32(2, bmp.length, true);
  header.setUint32(10, 54, true);
  header.setUint32(14, 40, true);
  header.setInt32(18, width, true);
  header.setInt32(22, -height, true); // The first row is the top one.
  header.setUint16(26, 1, true);
  header.setUint16(28, 24, true);

  let strip, pos;
  for (let y = 0; y < height; y++) {
    const row = y % rowsPerStrip;
    if (row === 0) {
      let stream = new Stream(bytes, offsets[y / rowsPerStrip]);
      if (compression === 5) {
        stream = new LZWStream(stream, 0, /* earlyChange = */ 1);
      } else if (compression === 32773) {
        stream = new RunLengthStream(stream, 0);
      }
      strip = stream.getBytes(rowSize * rowsPerStrip);
      pos = 0;
    }
    if (hasPredictor) {
      for (let i = pos + samples; i < pos + rowSize; i++) {
        strip[i] += strip[i - samples];
      }
    }
    for (let x = 0, dest = 54 + bmpRowSize * y; x < width; x++, dest += 3) {
      if (isRGB) {
        const src = pos + x * samples;
        bmp[dest] = strip[src + 2];
        bmp[dest + 1] = strip[src + 1];
        bmp[dest + 2] = strip[src];
        continue;
      }
      const gray =
        bits === 8
          ? strip[pos + x * samples]
          : ((strip[pos + (x >> 3)] >> (7 - (x & 7))) & 1) * 255;
      bmp.fill(photometric === 0 ? 255 - gray : gray, dest, dest + 3);
    }
    pos += rowSize;
  }
  return bmp;
}

export { convertTiffToBmp };
