# Changelog

Each release of aukpdf.js is a version of PDF.js plus our fixes. Our version numbers are our own: this table says which PDF.js each one is based on.

| aukpdf.js                                                          | Date       | Built from                                                           | Based on PDF.js                                                                                                                               | Latest PDF.js release at the time |
| ------------------------------------------------------------------ | ---------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| [v1.2.0](https://github.com/aukmind/aukpdf.js/releases/tag/v1.2.0) | 2026-12-28 | `main`                                                               | `master` at [`94483ba72`](https://github.com/mozilla/pdf.js/commit/94483ba72) (2026-12-27), 7.0 in development                                | v6.5.438                          |
| [v1.1.0](https://github.com/aukmind/aukpdf.js/releases/tag/v1.1.0) | 2026-12-28 | [`4db99cd81`](https://github.com/aukmind/aukpdf.js/commit/4db99cd81) | `master` at [`94483ba72`](https://github.com/mozilla/pdf.js/commit/94483ba72) (2026-12-27), 7.0 in development                                | v6.5.438                          |
| [v1.0.0](https://github.com/aukmind/aukpdf.js/releases/tag/v1.0.0) | 2026-12-27 | [`05d97dbe3`](https://github.com/aukmind/aukpdf.js/commit/05d97dbe3) | `master` at [`b2da8b990`](https://github.com/mozilla/pdf.js/commit/b2da8b990042c965036c02cf3bca528b69fd158b) (2026-12-27), 7.0 in development | v6.5.438, 546 commits earlier     |

## Pull requests checked

Handled all pending PRs up to #22865. The 76 pull requests open in PDF.js on 2026-12-27 were checked: is the problem real, is the fix right, is it in good faith. 63 are in, as they are or changed. The next round starts after [#22865](https://github.com/mozilla/pdf.js/pull/22865).

Not taken:

- [#22804](https://github.com/mozilla/pdf.js/pull/22804): #22865 does the same and covers more cases
- [#22440](https://github.com/mozilla/pdf.js/pull/22440): tests for a layout jump that has no fix yet
- [#21326](https://github.com/mozilla/pdf.js/pull/21326): not proven, needs Edge on Windows
- [#21205](https://github.com/mozilla/pdf.js/pull/21205): screen reader tests for Windows and macOS only
- [#21052](https://github.com/mozilla/pdf.js/pull/21052): compiling the shaders can take a minute
- [#20953](https://github.com/mozilla/pdf.js/pull/20953): scrolls the page around the viewer
- [#20855](https://github.com/mozilla/pdf.js/pull/20855): replaced by #22289
- [#20601](https://github.com/mozilla/pdf.js/pull/20601): not faster, and hangs when a file is loaded in parts
- [#19918](https://github.com/mozilla/pdf.js/pull/19918): wrong CMYK colors
- [#18439](https://github.com/mozilla/pdf.js/pull/18439): needs a part that only Firefox could have
- [#16109](https://github.com/mozilla/pdf.js/pull/16109): already fixed, it would turn the popups
- [#15032](https://github.com/mozilla/pdf.js/pull/15032): already fixed
- [#14098](https://github.com/mozilla/pdf.js/pull/14098): replaced in PDF.js, hurts installed fonts

## Issues checked

Handled all pending issues up to #22853. The 370 issues open in PDF.js on 2026-12-27 were looked at one by one. The next round starts after [#22853](https://github.com/mozilla/pdf.js/issues/22853).

Fixed here, fully or in part (166): [#22853](https://github.com/mozilla/pdf.js/issues/22853), [#22845](https://github.com/mozilla/pdf.js/issues/22845), [#22844](https://github.com/mozilla/pdf.js/issues/22844), [#22814](https://github.com/mozilla/pdf.js/issues/22814), [#22809](https://github.com/mozilla/pdf.js/issues/22809), [#22802](https://github.com/mozilla/pdf.js/issues/22802), [#22707](https://github.com/mozilla/pdf.js/issues/22707), [#22668](https://github.com/mozilla/pdf.js/issues/22668), [#22637](https://github.com/mozilla/pdf.js/issues/22637), [#22470](https://github.com/mozilla/pdf.js/issues/22470), [#22467](https://github.com/mozilla/pdf.js/issues/22467), [#22466](https://github.com/mozilla/pdf.js/issues/22466), [#22429](https://github.com/mozilla/pdf.js/issues/22429), [#22393](https://github.com/mozilla/pdf.js/issues/22393), [#22341](https://github.com/mozilla/pdf.js/issues/22341), [#22310](https://github.com/mozilla/pdf.js/issues/22310), [#22271](https://github.com/mozilla/pdf.js/issues/22271), [#22270](https://github.com/mozilla/pdf.js/issues/22270), [#22263](https://github.com/mozilla/pdf.js/issues/22263), [#22259](https://github.com/mozilla/pdf.js/issues/22259), [#22258](https://github.com/mozilla/pdf.js/issues/22258), [#22213](https://github.com/mozilla/pdf.js/issues/22213), [#22211](https://github.com/mozilla/pdf.js/issues/22211), [#22210](https://github.com/mozilla/pdf.js/issues/22210), [#22209](https://github.com/mozilla/pdf.js/issues/22209), [#22208](https://github.com/mozilla/pdf.js/issues/22208), [#22207](https://github.com/mozilla/pdf.js/issues/22207), [#22125](https://github.com/mozilla/pdf.js/issues/22125), [#22040](https://github.com/mozilla/pdf.js/issues/22040), [#21974](https://github.com/mozilla/pdf.js/issues/21974), [#21698](https://github.com/mozilla/pdf.js/issues/21698), [#21696](https://github.com/mozilla/pdf.js/issues/21696), [#21645](https://github.com/mozilla/pdf.js/issues/21645), [#21643](https://github.com/mozilla/pdf.js/issues/21643), [#21498](https://github.com/mozilla/pdf.js/issues/21498), [#21422](https://github.com/mozilla/pdf.js/issues/21422), [#21401](https://github.com/mozilla/pdf.js/issues/21401), [#21119](https://github.com/mozilla/pdf.js/issues/21119), [#20987](https://github.com/mozilla/pdf.js/issues/20987), [#20962](https://github.com/mozilla/pdf.js/issues/20962), [#20938](https://github.com/mozilla/pdf.js/issues/20938), [#20790](https://github.com/mozilla/pdf.js/issues/20790), [#20700](https://github.com/mozilla/pdf.js/issues/20700), [#20674](https://github.com/mozilla/pdf.js/issues/20674), [#20672](https://github.com/mozilla/pdf.js/issues/20672), [#20647](https://github.com/mozilla/pdf.js/issues/20647), [#20497](https://github.com/mozilla/pdf.js/issues/20497), [#20457](https://github.com/mozilla/pdf.js/issues/20457), [#20398](https://github.com/mozilla/pdf.js/issues/20398), [#20280](https://github.com/mozilla/pdf.js/issues/20280), [#20266](https://github.com/mozilla/pdf.js/issues/20266), [#20214](https://github.com/mozilla/pdf.js/issues/20214), [#20207](https://github.com/mozilla/pdf.js/issues/20207), [#20201](https://github.com/mozilla/pdf.js/issues/20201), [#20176](https://github.com/mozilla/pdf.js/issues/20176), [#20175](https://github.com/mozilla/pdf.js/issues/20175), [#20153](https://github.com/mozilla/pdf.js/issues/20153), [#20090](https://github.com/mozilla/pdf.js/issues/20090), [#20025](https://github.com/mozilla/pdf.js/issues/20025), [#19983](https://github.com/mozilla/pdf.js/issues/19983), [#19979](https://github.com/mozilla/pdf.js/issues/19979), [#19966](https://github.com/mozilla/pdf.js/issues/19966), [#19931](https://github.com/mozilla/pdf.js/issues/19931), [#19926](https://github.com/mozilla/pdf.js/issues/19926), [#19890](https://github.com/mozilla/pdf.js/issues/19890), [#19886](https://github.com/mozilla/pdf.js/issues/19886), [#19844](https://github.com/mozilla/pdf.js/issues/19844), [#19609](https://github.com/mozilla/pdf.js/issues/19609), [#19378](https://github.com/mozilla/pdf.js/issues/19378), [#19199](https://github.com/mozilla/pdf.js/issues/19199), [#19156](https://github.com/mozilla/pdf.js/issues/19156), [#19133](https://github.com/mozilla/pdf.js/issues/19133), [#19130](https://github.com/mozilla/pdf.js/issues/19130), [#18931](https://github.com/mozilla/pdf.js/issues/18931), [#18915](https://github.com/mozilla/pdf.js/issues/18915), [#18914](https://github.com/mozilla/pdf.js/issues/18914), [#18906](https://github.com/mozilla/pdf.js/issues/18906), [#18887](https://github.com/mozilla/pdf.js/issues/18887), [#18739](https://github.com/mozilla/pdf.js/issues/18739), [#18230](https://github.com/mozilla/pdf.js/issues/18230), [#18221](https://github.com/mozilla/pdf.js/issues/18221), [#18220](https://github.com/mozilla/pdf.js/issues/18220), [#18191](https://github.com/mozilla/pdf.js/issues/18191), [#18190](https://github.com/mozilla/pdf.js/issues/18190), [#18095](https://github.com/mozilla/pdf.js/issues/18095), [#17958](https://github.com/mozilla/pdf.js/issues/17958), [#17936](https://github.com/mozilla/pdf.js/issues/17936), [#17884](https://github.com/mozilla/pdf.js/issues/17884), [#17877](https://github.com/mozilla/pdf.js/issues/17877), [#17829](https://github.com/mozilla/pdf.js/issues/17829), [#17577](https://github.com/mozilla/pdf.js/issues/17577), [#17510](https://github.com/mozilla/pdf.js/issues/17510), [#17164](https://github.com/mozilla/pdf.js/issues/17164), [#17144](https://github.com/mozilla/pdf.js/issues/17144), [#16978](https://github.com/mozilla/pdf.js/issues/16978), [#16854](https://github.com/mozilla/pdf.js/issues/16854), [#16599](https://github.com/mozilla/pdf.js/issues/16599), [#16549](https://github.com/mozilla/pdf.js/issues/16549), [#16325](https://github.com/mozilla/pdf.js/issues/16325), [#16302](https://github.com/mozilla/pdf.js/issues/16302), [#16197](https://github.com/mozilla/pdf.js/issues/16197), [#16164](https://github.com/mozilla/pdf.js/issues/16164), [#16024](https://github.com/mozilla/pdf.js/issues/16024), [#15863](https://github.com/mozilla/pdf.js/issues/15863), [#15605](https://github.com/mozilla/pdf.js/issues/15605), [#15546](https://github.com/mozilla/pdf.js/issues/15546), [#15423](https://github.com/mozilla/pdf.js/issues/15423), [#15320](https://github.com/mozilla/pdf.js/issues/15320), [#15239](https://github.com/mozilla/pdf.js/issues/15239), [#15193](https://github.com/mozilla/pdf.js/issues/15193), [#15005](https://github.com/mozilla/pdf.js/issues/15005), [#14927](https://github.com/mozilla/pdf.js/issues/14927), [#14812](https://github.com/mozilla/pdf.js/issues/14812), [#14798](https://github.com/mozilla/pdf.js/issues/14798), [#14741](https://github.com/mozilla/pdf.js/issues/14741), [#14587](https://github.com/mozilla/pdf.js/issues/14587), [#14444](https://github.com/mozilla/pdf.js/issues/14444), [#14316](https://github.com/mozilla/pdf.js/issues/14316), [#14308](https://github.com/mozilla/pdf.js/issues/14308), [#14211](https://github.com/mozilla/pdf.js/issues/14211), [#14129](https://github.com/mozilla/pdf.js/issues/14129), [#13918](https://github.com/mozilla/pdf.js/issues/13918), [#13753](https://github.com/mozilla/pdf.js/issues/13753), [#13749](https://github.com/mozilla/pdf.js/issues/13749), [#13707](https://github.com/mozilla/pdf.js/issues/13707), [#13655](https://github.com/mozilla/pdf.js/issues/13655), [#13651](https://github.com/mozilla/pdf.js/issues/13651), [#13633](https://github.com/mozilla/pdf.js/issues/13633), [#13623](https://github.com/mozilla/pdf.js/issues/13623), [#13329](https://github.com/mozilla/pdf.js/issues/13329), [#13288](https://github.com/mozilla/pdf.js/issues/13288), [#12746](https://github.com/mozilla/pdf.js/issues/12746), [#12593](https://github.com/mozilla/pdf.js/issues/12593), [#12482](https://github.com/mozilla/pdf.js/issues/12482), [#12350](https://github.com/mozilla/pdf.js/issues/12350), [#12278](https://github.com/mozilla/pdf.js/issues/12278), [#11626](https://github.com/mozilla/pdf.js/issues/11626), [#11154](https://github.com/mozilla/pdf.js/issues/11154), [#10773](https://github.com/mozilla/pdf.js/issues/10773), [#10772](https://github.com/mozilla/pdf.js/issues/10772), [#10736](https://github.com/mozilla/pdf.js/issues/10736), [#10703](https://github.com/mozilla/pdf.js/issues/10703), [#10702](https://github.com/mozilla/pdf.js/issues/10702), [#10620](https://github.com/mozilla/pdf.js/issues/10620), [#10163](https://github.com/mozilla/pdf.js/issues/10163), [#9558](https://github.com/mozilla/pdf.js/issues/9558), [#9556](https://github.com/mozilla/pdf.js/issues/9556), [#8185](https://github.com/mozilla/pdf.js/issues/8185), [#7925](https://github.com/mozilla/pdf.js/issues/7925), [#7837](https://github.com/mozilla/pdf.js/issues/7837), [#7541](https://github.com/mozilla/pdf.js/issues/7541), [#6305](https://github.com/mozilla/pdf.js/issues/6305), [#6231](https://github.com/mozilla/pdf.js/issues/6231), [#6230](https://github.com/mozilla/pdf.js/issues/6230), [#6031](https://github.com/mozilla/pdf.js/issues/6031), [#5628](https://github.com/mozilla/pdf.js/issues/5628), [#4862](https://github.com/mozilla/pdf.js/issues/4862), [#4860](https://github.com/mozilla/pdf.js/issues/4860), [#4282](https://github.com/mozilla/pdf.js/issues/4282), [#4233](https://github.com/mozilla/pdf.js/issues/4233), [#4186](https://github.com/mozilla/pdf.js/issues/4186), [#3351](https://github.com/mozilla/pdf.js/issues/3351), [#3109](https://github.com/mozilla/pdf.js/issues/3109), [#2922](https://github.com/mozilla/pdf.js/issues/2922), [#2784](https://github.com/mozilla/pdf.js/issues/2784), [#2722](https://github.com/mozilla/pdf.js/issues/2722).

## Project review

The whole project was reviewed on 2026-12-28, in 37 parts: code, viewer, extension, tests, build and docs. It gave 1187 findings. After removing the duplicates and the ones that were not real or not worth a change, 1012 were left to fix. Each cause has its own commit, which says what went wrong.

## v1.2.0

Faster:

- Content streams are read 2.8 times as fast
- Documents with large object streams open faster: about 100 ms instead of 300 ms for `bug1978317.pdf`
- More JPEGs are decoded by the browser, and repeated raw images are scaled once
- The tile of a pattern is drawn once for all its image masks: `issue8078.pdf` needs about 1 GB of memory instead of more than 7 GB
- The graphics state is copied instead of inherited: `perf_structure_forms.pdf` redraws in about 30% less time
- Each part of a page is drawn without waiting for the next frame, up to 16 ms less for each page

Fixed:

- Glyphs of some fonts were cut off in partial renderings
- The page drifted while pinching
- Links to a rectangle left a part of it behind the scrollbar
- The anti-aliasing depended on the timing in Chrome

## v1.1.0

- The 63 pull requests of PDF.js above
- Fixes for 166 of its open issues, fully or in part
- The fixes of the project review

PDF.js has fixed the shared font descriptor on its side. We keep our version, which is a bit faster.

## v1.0.0

The first release.

Fixes on top of PDF.js:

- Text notes no longer vanish when a second PDF is opened in the same worker, and one-letter-per-box fields print in the right font (`fake-font-descriptor`)
- A tiling pattern with a zero step no longer stops the page from rendering (`tiling-pattern-zero-step`)
- A radial shading with a negative radius no longer stops the page from rendering (`radial-shading-negative-radius`)
- A corrupt `/Colors` value no longer blocks the worker for seconds (`predictor-truncated-rows`)
- Pages with transfer functions draw much faster in Chromium, on the main thread without a GPU (`transfer-solid-colors`)
- Knockout groups are composited about twice as fast (`knockout-clip-box`)
- Finding the largest usable canvas takes two attempts in Chromium (`image-resizer-fewer-probes`)
- Faster decoding of images with a `/Decode` array (`decode-buffer-lookup`)
