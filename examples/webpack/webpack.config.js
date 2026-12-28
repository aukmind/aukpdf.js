/* eslint-disable import/no-commonjs */

const path = require("path");

module.exports = {
  context: __dirname,
  entry: {
    main: "./main.mjs",
    "pdf.worker": "pdfjs-dist/build/pdf.worker.mjs",
  },
  mode: "none",
  output: {
    path: path.join(__dirname, "../../build/webpack"),
    publicPath: "../../build/webpack/",
    filename: "[name].bundle.js",
  },
};
