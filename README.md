# aukpdf.js

A fork of [PDF.js](https://github.com/mozilla/pdf.js) that handles some PDFs which otherwise fail to render or render very slowly. It powers the PDF tools on [aukmind.com](https://aukmind.com).

Licensed under [Apache 2.0](LICENSE), like PDF.js.

## What's different

aukpdf.js is PDF.js `master` plus our fixes, one commit each. The API is the one of PDF.js, so it is a drop-in replacement.

### 1.1.0

- Handled all pending PRs up to [#22865](https://github.com/mozilla/pdf.js/pull/22865)
- Handled all pending issues up to [#22853](https://github.com/mozilla/pdf.js/issues/22853)
- Full review of the whole project

Handled means checked one by one, then fixed or taken over, or left out for a reason. The [changelog](CHANGELOG.md) lists them.

### 1.0.0

- 8 bug fixes our apps needed to actually work, rejected by PDF.js because of "AI use"

## Use it

The [releases](https://github.com/aukmind/aukpdf.js/releases) are laid out like `pdfjs-dist`. The [changelog](CHANGELOG.md) says which version of PDF.js each one is based on.

```js
import * as pdfjs from "https://cdn.jsdelivr.net/gh/aukmind/aukpdf.js@v1.1.0/legacy/build/pdf.min.mjs";
```

The API is the one of PDF.js, names included.

## Build it

```bash
npm ci
npx gulp generic         # build/generic, with the viewer
npx gulp minified-legacy # build/minified-legacy, what the releases contain
```
