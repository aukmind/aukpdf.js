import { calculateMD5 } from "./downloadutils.mjs";
import { execFileSync } from "child_process";
import fs from "fs";

const testManifest = "test/test_manifest.json";
const pdfFolder = "test/pdfs/";
const gitIgnore = "test/pdfs/.gitignore";

if (process.argv.length < 3) {
  console.log("\nUsage: node test/add_test.mjs FILE\n");
  console.log(
    `  Add a PDF as a reference test. FILE must be located in ${pdfFolder}`
  );
  process.exit(1);
}

const file = process.argv[2];
if (!file.startsWith(pdfFolder)) {
  throw new Error(`PDF file must be in '${pdfFolder}' directory.`);
}
if (!fs.existsSync(file)) {
  throw new Error(`PDF file does not exist '${file}'.`);
}

function getRandomArbitrary(min, max) {
  return Math.floor(Math.random() * (max - min) + min);
}

const md5 = await calculateMD5(file);

let contents = fs.readFileSync(gitIgnore, "utf8").split("\n");
const randomLine = getRandomArbitrary(10, contents.length - 2);
contents.splice(randomLine, 0, "!" + file.substring(file.lastIndexOf("/") + 1));
fs.writeFileSync("test/pdfs/.gitignore", contents.join("\n"));

contents = fs.readFileSync(testManifest, "utf8");
const pdf = file.substring(file.lastIndexOf("/") + 1, file.length - 4);
// The entries are inserted at a random place to avoid merge conflicts.
const entries = contents.split("\n  },\n");
const entry = { id: pdf, file: `pdfs/${pdf}.pdf`, md5, rounds: 1, type: "eq" };
entries.splice(
  getRandomArbitrary(1, entries.length),
  0,
  `  ${JSON.stringify(entry, null, 2).replaceAll("\n", "\n  ").slice(0, -4)}`
);
const out = entries.join("\n  },\n");
fs.writeFileSync("test/test_manifest.json", out);
execFileSync("git", ["add", "--", testManifest, gitIgnore, file]);
