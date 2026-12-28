/* Copyright 2017 Mozilla Foundation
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

import { Cmd, EOF, Name } from "../../src/core/primitives.js";
import { FormatError, stringToBytes } from "../../src/shared/util.js";
import { Lexer, Linearization, Parser } from "../../src/core/parser.js";
import { DecodeStream } from "../../src/core/decode_stream.js";
import { EvaluatorPreprocessor } from "../../src/core/evaluator.js";
import { StringStream } from "../../src/core/stream.js";

describe("parser", function () {
  describe("Parser", function () {
    describe("inline images", function () {
      const knownCommands = {
        EI: { numArgs: 0 },
        Q: { numArgs: 0 },
        q: { numArgs: 0 },
      };

      function createParser(string) {
        const lexer = new Lexer(new StringStream(string), knownCommands);
        return new Parser({ lexer, xref: null });
      }

      function parseImage(string) {
        const parser = createParser(string);
        const image = parser.getObj();
        return { data: image.getString(), next: parser.getObj() };
      }

      it("should find an EI marker with tabs around it", function () {
        const second = "\nBI /W 1 /H 1 ID wxyz\nEI\nQ ";
        for (const separator of ["\tQ", "\n\tQ"]) {
          expect(
            parseImage(`BI /W 1 /H 1 ID abcd\nEI${separator}${second}`)
          ).toEqual({ data: "abcd", next: Cmd.get("EI") });
        }
      });

      it("should find an EI marker glued to data ending with an E", function () {
        for (const data of ["E", "abE", "EI"]) {
          expect(parseImage(`BI /W 1 /H 1 ID ${data}EI Q q Q q`).data).toEqual(
            data
          );
        }
      });

      it("should skip a false EI followed by invalid content", function () {
        expect(
          parseImage("BI /W 1 /H 1 ID ab EI )hello world\nEI Q q Q q").data
        ).toEqual("ab EI )hello world");
      });

      it("should not hang on a truncated JPEG image", function () {
        const parser = createParser("BI /W 1 /H 1 /F /DCT ID \xff\xd8\xff\xe0");
        expect(parser.getObj().dict.get("W")).toEqual(1);
        expect(parser.getObj()).toEqual(Cmd.get("EI"));
      });
    });

    describe("makeStream", function () {
      function parseStream(string) {
        const parser = new Parser({
          lexer: new Lexer(new StringStream(string)),
          xref: null,
          allowStreams: true,
        });
        return parser.getObj().getString();
      }

      it("should find endstream at the very end of the data", function () {
        for (const length of [1, 2039, 2040, 2048, 5000]) {
          const data = "x".repeat(length);
          expect(
            parseStream(`<</Length 99999>>\nstream\n${data}endstream`)
          ).toEqual(data);
        }
      });

      it("should use the DecodeParms of the only filter of an array", function () {
        const data =
          "\x78\x01\x01\x06\x00\xf9\xff\x02ab\x02\x01\x01\x00\x00\x00\x00";
        expect(
          parseStream(
            `<</Length ${data.length} /Filter [/FlateDecode] ` +
              "/DecodeParms <</Predictor 12 /Columns 2>>>>\n" +
              `stream\n${data}\nendstream `
          )
        ).toEqual("abbc");
      });

      it("should use DecodeParms given as an array with a Name filter", function () {
        // zlib header, one stored block with two rows using the Up predictor.
        const flate =
          "\x78\x01\x01\x06\x00\xf9\xff\x02ab\x02\x01\x01\x00\x00\x00\x00";
        // The same rows as 9 bit codes: clear, the data, end.
        const codes = [256, 2, 97, 98, 2, 1, 1, 257]
          .map(code => code.toString(2).padStart(9, "0"))
          .join("");
        const lzw = codes
          .match(/.{8}/g)
          .map(byte => String.fromCharCode(parseInt(byte, 2)))
          .join("");
        for (const [filter, data] of [
          ["FlateDecode", flate],
          ["LZWDecode", lzw],
        ]) {
          expect(
            parseStream(
              `<</Length ${data.length} /Filter /${filter} ` +
                "/DecodeParms [<</Predictor 12 /Columns 2>>]>>\n" +
                `stream\n${data}\nendstream `
            )
          ).toEqual("abbc");
        }
      });
    });

    describe("inlineStreamSkipEI", function () {
      it("should skip over the EI marker if it is found", function () {
        const string =
          "q 1 0 0 1 0 0 cm BI /W 10 /H 10 /BPC 1 " +
          "/F /A85 ID abc123~> EI Q";
        const input = new StringStream(string);
        const parser = new Parser({
          lexer: new Lexer(input),
          xref: null,
          allowStreams: true,
        });

        parser.inlineStreamSkipEI(input, 0);
        expect(input.pos).toEqual(string.indexOf("Q"));
        expect(input.peekByte()).toEqual(0x51); // 'Q'
      });

      it("should skip to the end of stream if the EI marker is not found", function () {
        const string =
          "q 1 0 0 1 0 0 cm BI /W 10 /H 10 /BPC 1 /F /A85 ID abc123~> Q";
        const input = new StringStream(string);
        const parser = new Parser({
          lexer: new Lexer(input),
          xref: null,
          allowStreams: true,
        });

        parser.inlineStreamSkipEI(input, 0);
        expect(input.pos).toEqual(string.length);
        expect(input.peekByte()).toEqual(-1);
      });
    });
  });

  describe("Lexer", function () {
    describe("nextChar", function () {
      it("should return and set -1 when the end of the stream is reached", function () {
        const input = new StringStream("");
        const lexer = new Lexer(input);
        expect(lexer.nextChar()).toEqual(-1);
        expect(lexer.currentChar).toEqual(-1);
      });

      it("should return and set the character after the current position", function () {
        const input = new StringStream("123");
        const lexer = new Lexer(input);
        expect(lexer.nextChar()).toEqual(0x32); // '2'
        expect(lexer.currentChar).toEqual(0x32); // '2'
      });
    });

    describe("peekChar", function () {
      it("should only return -1 when the end of the stream is reached", function () {
        const input = new StringStream("");
        const lexer = new Lexer(input);
        expect(lexer.peekChar()).toEqual(-1);
        expect(lexer.currentChar).toEqual(-1);
      });

      it("should only return the character after the current position", function () {
        const input = new StringStream("123");
        const lexer = new Lexer(input);
        expect(lexer.peekChar()).toEqual(0x32); // '2'
        expect(lexer.currentChar).toEqual(0x31); // '1'
      });
    });

    describe("getNumber", function () {
      it("should stop parsing numbers at the end of stream", function () {
        const input = new StringStream("11.234");
        const lexer = new Lexer(input);
        expect(lexer.getNumber()).toEqual(11.234);
      });

      it("should parse PDF numbers", function () {
        const numbers = [
          "-.002",
          "34.5",
          "-3.62",
          "-1.",
          "0.0",
          "123",
          "-98",
          "43445",
          "0",
          "+17",
        ];
        for (const number of numbers) {
          const input = new StringStream(number);
          const lexer = new Lexer(input);

          const result = lexer.getNumber(),
            expected = parseFloat(number);

          if (result !== expected && Math.abs(result - expected) < 1e-15) {
            console.error(
              `Fuzzy matching "${result}" with "${expected}" to ` +
                "work-around rounding bugs in Chromium browsers."
            );

            expect(true).toBeTrue();
            continue;
          }
          expect(result).toEqual(expected);
        }
      });

      it("should ignore double negative before number", function () {
        const input = new StringStream("--205.88");
        const lexer = new Lexer(input);
        expect(lexer.getNumber()).toEqual(-205.88);
      });

      it("should ignore minus signs in the middle of number", function () {
        const input = new StringStream("205--.88");
        const lexer = new Lexer(input);
        expect(lexer.getNumber()).toEqual(205.88);
      });

      it("should ignore line-breaks between operator and digit in number", function () {
        const minusInput = new StringStream("-\r\n205.88");
        const minusLexer = new Lexer(minusInput);
        expect(minusLexer.getNumber()).toEqual(-205.88);

        const plusInput = new StringStream("+\r\n205.88");
        const plusLexer = new Lexer(plusInput);
        expect(plusLexer.getNumber()).toEqual(205.88);
      });

      it("should treat a single decimal point, or minus/plus sign, as zero", function () {
        const validNums = [
          ".",
          "-",
          "+",
          "-.",
          "+.",
          "-\r\n.",
          "+\r\n.",
          "-(",
          "-<",
        ];
        for (const number of validNums) {
          const validInput = new StringStream(number);
          const validLexer = new Lexer(validInput);

          expect(validLexer.getNumber()).toEqual(0);
        }

        const invalidNums = ["..", ".-", ".+"];
        for (const number of invalidNums) {
          const invalidInput = new StringStream(number);
          const invalidLexer = new Lexer(invalidInput);

          expect(function () {
            return invalidLexer.getNumber();
          }).toThrowError(FormatError, /^Invalid number:\s/);
        }
      });

      it("should handle glued numbers and operators", function () {
        const input = new StringStream("123ET");
        const lexer = new Lexer(input);
        expect(lexer.getNumber()).toEqual(123);
        // The lexer must not have consumed the 'E'
        expect(lexer.currentChar).toEqual(0x45); // 'E'
      });
    });

    it("should parse numbers with very many decimals", function () {
      for (const [string, expected] of [
        [`0.${"3".repeat(320)}`, 1 / 3],
        [`-12.${"0".repeat(400)}`, -12],
      ]) {
        const lexer = new Lexer(new StringStream(string));
        expect(lexer.getNumber()).toBeCloseTo(expected, 10);
      }
    });

    describe("getString", function () {
      it("should stop parsing strings at the end of stream", function () {
        const input = new StringStream("(1$4)");
        input.getByte = function (super_getByte) {
          // Simulating end of file using null (see issue 2766).
          const ch = super_getByte.call(input);
          return ch === 0x24 /* '$' */ ? -1 : ch;
        }.bind(input, input.getByte);
        const lexer = new Lexer(input);
        expect(lexer.getString()).toEqual("1");
      });

      it("should ignore escaped CR and LF", function () {
        // '(\101\<CR><LF>\102)' should be parsed as 'AB'.
        const input = new StringStream("(\\101\\\r\n\\102\\\r\\103\\\n\\104)");
        const lexer = new Lexer(input);
        expect(lexer.getString()).toEqual("ABCD");
      });
    });

    it("should ignore the overflow of octal escapes", function () {
      const lexer = new Lexer(new StringStream("(\\777\\501)"));
      expect(lexer.getString()).toEqual("\xffA");
    });

    describe("getHexString", function () {
      it("should handle an odd number of digits", function () {
        // '7 0 2 15 5 2 2 2 4 3 2 4' should be parsed as
        // '70 21 55 22 24 32 40'.
        const input = new StringStream("<7 0 2 15 5 2 2 2 4 3 2 4>");
        const lexer = new Lexer(input);
        expect(lexer.getHexString()).toEqual('p!U"$2@');
      });
    });

    describe("getName", function () {
      it("should handle Names with invalid usage of NUMBER SIGN (#)", function () {
        const inputNames = [
          "/# 680 0 R",
          "/#AQwerty",
          "/#A<</B",
          "/Foo#",
          "/Foo#4",
        ];
        const expectedNames = ["#", "#AQwerty", "#A", "Foo#", "Foo#4"];

        for (let i = 0, ii = inputNames.length; i < ii; i++) {
          const input = new StringStream(inputNames[i]);
          const lexer = new Lexer(input);
          expect(lexer.getName()).toEqual(Name.get(expectedNames[i]));
        }
      });
    });

    describe("buffered data", function () {
      const getAll = stream => {
        const lexer = new Lexer(stream, EvaluatorPreprocessor.opMap);
        const objs = [];
        let obj;
        while ((obj = lexer.getObj()) !== EOF) {
          objs.push(obj);
        }
        return objs;
      };

      it("should give the same tokens wherever the buffer ends", function () {
        const data =
          "q -1.50 .25 -.5 3. 0 0 cm /F1 12 Tf /F#31 9 Tf/Na\xefme gs q1 w\n" +
          "1-2 0 l f*[1 -2]TJ true null BT ET BT ET Q Q /F1";
        const expected = [
          Cmd.get("q"),
          -1.5,
          0.25,
          -0.5,
          3,
          0,
          0,
          Cmd.get("cm"),
          Name.get("F1"),
          12,
          Cmd.get("Tf"),
          Name.get("F1"),
          9,
          Cmd.get("Tf"),
          Name.get("Na\xefme"),
          Cmd.get("gs"),
          Cmd.get("q"),
          1,
          Cmd.get("w"),
          12,
          0,
          Cmd.get("l"),
          Cmd.get("f*"),
          Cmd.get("["),
          1,
          -2,
          Cmd.get("]"),
          Cmd.get("TJ"),
          true,
          null,
          Cmd.get("BT"),
          Cmd.get("ET"),
          Cmd.get("BT"),
          Cmd.get("ET"),
          Cmd.get("Q"),
          Cmd.get("Q"),
          Name.get("F1"),
        ];
        expect(getAll(new StringStream(data))).toEqual(expected);

        // Same data, which becomes available one block at a time.
        for (let size = 1; size < 20; size++) {
          const stream = new DecodeStream();
          let pos = 0;
          stream.readBlock = function () {
            const chunk = stringToBytes(data.substring(pos, (pos += size)));
            const length = this.bufferLength + chunk.length;
            this.ensureBuffer(length).set(chunk, this.bufferLength);
            this.bufferLength = length;
            this.eof = pos >= data.length;
          };
          expect(getAll(stream)).toEqual(expected);
        }
      });

      it("should tell apart the names with the same hash", function () {
        // "Aa" and "BB" are a collision for a hash multiplied by 31.
        const names = getAll(new StringStream("/Aa /BB /Aa /AaBB /BBAa /BB "));
        expect(names.map(({ name }) => name)).toEqual([
          "Aa",
          "BB",
          "Aa",
          "AaBB",
          "BBAa",
          "BB",
        ]);
        expect(names[0]).toBe(Name.get("Aa"));
      });
    });

    describe("getObj", function () {
      it(
        "should stop immediately when the start of a command is " +
          "a non-visible ASCII character (issue 13999)",
        function () {
          const input = new StringStream("\x14q\nQ");
          const lexer = new Lexer(input);

          let obj = lexer.getObj();
          expect(obj).toBeInstanceOf(Cmd);
          expect(obj.cmd).toEqual("\x14");

          obj = lexer.getObj();
          expect(obj).toBeInstanceOf(Cmd);
          expect(obj.cmd).toEqual("q");

          obj = lexer.getObj();
          expect(obj).toBeInstanceOf(Cmd);
          expect(obj.cmd).toEqual("Q");

          obj = lexer.getObj();
          expect(obj).toEqual(EOF);
        }
      );
    });
  });

  describe("Linearization", function () {
    it("should not find a linearization dictionary", function () {
      // Not an actual linearization dictionary.
      // prettier-ignore
      const stream1 = new StringStream(
        "3 0 obj\n" +
        "<<\n" +
        "/Length 4622\n" +
        "/Filter /FlateDecode\n" +
        ">>\n" +
        "endobj"
      );
      expect(Linearization.create(stream1)).toBeNull();

      // Linearization dictionary with invalid version number.
      // prettier-ignore
      const stream2 = new StringStream(
        "1 0 obj\n" +
        "<<\n" +
        "/Linearized 0\n" +
        ">>\n" +
        "endobj"
      );
      expect(Linearization.create(stream2)).toBeNull();
    });

    it("should accept a valid linearization dictionary", function () {
      // prettier-ignore
      const stream = new StringStream(
        "131 0 obj\n" +
        "<<\n" +
        "/Linearized 1\n" +
        "/O 133\n" +
        "/H [ 1388 863 ]\n" +
        "/L 90\n" +
        "/E 43573\n" +
        "/N 18\n" +
        "/T 193883\n" +
        ">>\n" +
        "endobj"
      );
      const expectedLinearizationDict = {
        length: 90,
        hints: [1388, 863],
        objectNumberFirst: 133,
        endFirst: 43573,
        numPages: 18,
        mainXRefEntriesOffset: 193883,
        pageFirst: 0,
      };
      expect(Linearization.create(stream)).toEqual(expectedLinearizationDict);
    });

    it(
      "should reject a linearization dictionary with invalid " +
        "integer parameters",
      function () {
        // The /L parameter should be equal to the stream length.
        // prettier-ignore
        const stream1 = new StringStream(
        "1 0 obj\n" +
        "<<\n" +
        "/Linearized 1\n" +
        "/O 133\n" +
        "/H [ 1388 863 ]\n" +
        "/L 196622\n" +
        "/E 43573\n" +
        "/N 18\n" +
        "/T 193883\n" +
        ">>\n" +
        "endobj"
      );
        expect(function () {
          return Linearization.create(stream1);
        }).toThrowError(
          'The "L" parameter in the linearization dictionary does not equal the stream length.'
        );

        // The /E parameter should not be zero.
        // prettier-ignore
        const stream2 = new StringStream(
        "1 0 obj\n" +
        "<<\n" +
        "/Linearized 1\n" +
        "/O 133\n" +
        "/H [ 1388 863 ]\n" +
        "/L 84\n" +
        "/E 0\n" +
        "/N 18\n" +
        "/T 193883\n" +
        ">>\n" +
        "endobj"
      );
        expect(function () {
          return Linearization.create(stream2);
        }).toThrowError(
          'The "E" parameter in the linearization dictionary is invalid.'
        );

        // The /O parameter should be an integer.
        // prettier-ignore
        const stream3 = new StringStream(
        "1 0 obj\n" +
        "<<\n" +
        "/Linearized 1\n" +
        "/O /abc\n" +
        "/H [ 1388 863 ]\n" +
        "/L 89\n" +
        "/E 43573\n" +
        "/N 18\n" +
        "/T 193883\n" +
        ">>\n" +
        "endobj"
      );
        expect(function () {
          return Linearization.create(stream3);
        }).toThrowError(
          'The "O" parameter in the linearization dictionary is invalid.'
        );
      }
    );

    it("should reject a linearization dictionary with invalid hint parameters", function () {
      // The /H parameter should be an array.
      // prettier-ignore
      const stream1 = new StringStream(
        "1 0 obj\n" +
        "<<\n" +
        "/Linearized 1\n" +
        "/O 133\n" +
        "/H 1388\n" +
        "/L 80\n" +
        "/E 43573\n" +
        "/N 18\n" +
        "/T 193883\n" +
        ">>\n" +
        "endobj"
      );
      expect(function () {
        return Linearization.create(stream1);
      }).toThrowError("Hint array in the linearization dictionary is invalid.");

      // The hint array should contain two, or four, elements.
      // prettier-ignore
      const stream2 = new StringStream(
        "1 0 obj\n" +
        "<<\n" +
        "/Linearized 1\n" +
        "/O 133\n" +
        "/H [ 1388 ]\n" +
        "/L 84\n" +
        "/E 43573\n" +
        "/N 18\n" +
        "/T 193883\n" +
        ">>\n" +
        "endobj"
      );
      expect(function () {
        return Linearization.create(stream2);
      }).toThrowError("Hint array in the linearization dictionary is invalid.");

      // The hint array should not contain zero.
      // prettier-ignore
      const stream3 = new StringStream(
        "1 0 obj\n" +
        "<<\n" +
        "/Linearized 1\n" +
        "/O 133\n" +
        "/H [ 1388 863 0 234]\n" +
        "/L 93\n" +
        "/E 43573\n" +
        "/N 18\n" +
        "/T 193883\n" +
        ">>\n" +
        "endobj"
      );
      expect(function () {
        return Linearization.create(stream3);
      }).toThrowError("Hint (2) in the linearization dictionary is invalid.");
    });
  });
});
