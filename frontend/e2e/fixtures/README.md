# Test fixtures

## `basemap-z0.pmtiles` (#1786)

A 67 KB world extract (zoom 0 only) of the Protomaps v4 daily build of 2026-10-11, used by the basemap unit tests and the 375 px basemap smoke. Rebuild it with:

```bash
pmtiles extract https://build.protomaps.com/20261011.pmtiles basemap-z0.pmtiles --maxzoom=0
```

(Protomaps keeps daily builds for one week. Use any current `YYYYMMDD.pmtiles` build.)

Licence: map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, available under the Open Database License (ODbL). The tileset is a Produced Work of [Protomaps](https://github.com/protomaps/basemaps). It also contains Natural Earth data, which is public domain.

## CDN fixtures for the PR Preview shards (#2545)

The preview build reads `https://cdn-staging.taverns.red`. Staging was 73% of the project's CDN cache lookups, mostly previews and CI, so the PR Preview shards no longer read it live. Nothing here is committed except the manifest.

- `scripts/smoke-fixtures.manifest.json` names the objects the shards read: path templates with `{date}`, `{prev}`, `{ago14}`, `{yearEnd}`, `{monthEnd}`, `{py}`, `{pyCurrent}`, `{district}`, `{allDistrict}`, `{shard}` and `{region}`, resolved against the CDN's own dates. A smoke that pins a date (`?date=YYYY-MM-DD`) needs that date written literally in the manifest (`snapshots/2026-10-24/...`), never only through a relative token, which moves with the latest snapshot (#2595; `smokeFixturesPinnedDates.test.ts` enforces it). The same test requires the September 30 and March 31 rankings of any `?py=YYYY` district page to be written literally. `optional` records a 404 as a 404. `copyFrom` serves a committed file instead (the basemap archive, `basemap-z0.pmtiles`, with range reads).
- The `preview` job runs `npx tsx scripts/refresh-smoke-fixtures.ts --out <dir>` once per run. It fetches each object, parses it with the reader schema the frontend uses, and fails with the path and the zod issue on drift, before any shard starts. It writes the objects and `_index.json` and uploads them as the `smoke-fixtures-*` artifact. Each shard downloads it and sets `SMOKE_FIXTURES_DIR`.
- `e2e/helpers/cdnFixtures.ts`, installed by the shared fixture in `fixtures/test.ts`, answers cdn-staging from that directory. A path with no fixture, or any response that came off the network, fails the test at teardown. With `SMOKE_FIXTURES_DIR` unset (the real-preview job's `staging.smoke.ts` and the wire-cost test, prod sweeps, local runs) nothing is intercepted and the CDN is read live.
- A spec that rewrites a CDN response uses `fixtureFetch(route)` where it would use `route.fetch()`, and `route.fallback()` where it would use `route.continue()`. A helper that reads a CDN file itself uses `fixtureRequestGet(page, url)` in place of `page.request.get()`. A spec that needs a context of its own uses the `newFixtureContext` fixture in place of `browser.newContext()`, since a hand-made context never meets the auto fixture. `smokes-do-not-bypass-cdn-fixtures.test.ts` enforces all of it, for specs and for `e2e/helpers/*.ts`.
- `e2e/staging.smoke.ts` reads the deployed CDN live and runs only in the real-preview job. `PREVIEW_ONLY_SPECS` in `scripts/lib/smokeSpecCoverage.ts` keeps it out of the shards, and a shard that names it fails the coverage test.
- `cdn.taverns.red` (prod) is answered from the same directory for `videos/` only, with the same miss and leak policy (#2570). Any other prod path is aborted and listed in the tally's `prodReads`, so a data read that reaches prod fails the test instead of passing on a staging fixture (#2855). The only app read of it is the how-to videos (`VIDEO_CDN_BASE` in `howToVideos.ts`); `videos-page.smoke.ts` only checks that one `<video>` loads its metadata (CSP `media-src` and a playable file), so every published cut maps to `video-standin.mp4` (1.6 KB, 64x64, one second of H.264, faststart) through a `copyFrom` entry served as `video/mp4`. `smokeFixturesManifest.test.ts` fails a video in `HOW_TO_VIDEOS` with no entry: add the new one to the manifest when a video is published. A spec that relays the CDN on a local build calls `relayCdnRead(route)`. With `SMOKE_FIXTURES_DIR` set it calls `route.fallback()`, so the fixture route answers the request: a cdn-staging path from the directory, a prod `videos/` path from the directory, and any other prod path is aborted by `installCdnFixtures` and listed in `prodReads`. It relays nothing to the network. With `SMOKE_FIXTURES_DIR` unset it fetches the read through Playwright and adds `access-control-allow-origin: *`.
- To rebuild the stand-in: `ffmpeg -f lavfi -i color=c=black:s=64x64:d=1:r=10 -c:v libx264 -profile:v baseline -pix_fmt yuv420p -an -movflags +faststart video-standin.mp4`. It is test data, not a rendered video: real renders stay out of git.
- Objects with no schema rule are listed as unvalidated by the refresh step, and do not fail it; a new object type is not drift-checked until a rule is added.

Debug a shard locally:

Build against staging first, as `pr-preview.yml` does for the shards. A plain `npm run build` with `VITE_CDN_BASE_URL` unset falls back to the prod CDN (`https://cdn.taverns.red`, baked in by `frontend/vite.config.ts`; CI refuses to build without it, #2994). With `SMOKE_FIXTURES_DIR` set, every data read of that build goes to prod, so `installCdnFixtures` aborts it and the test fails on `prodReads` (#2855).

```bash
VITE_CDN_BASE_URL=https://cdn-staging.taverns.red npm run build:frontend
npx tsx scripts/refresh-smoke-fixtures.ts --out /tmp/fx
BASE_URL=http://127.0.0.1:4173 SMOKE_FIXTURES_DIR=/tmp/fx npx playwright test e2e/some.smoke.ts
```

A fixture miss names the path. Add it to the manifest. To find what a run requests, set `SMOKE_FIXTURES_RECORD_FILE=rec.txt` (it passes through to the live CDN and logs each path), then run `npx tsx scripts/smoke-fixtures-uncovered.ts rec.txt`.

## Seeded cookie consent (#2584)

Toast Stats asks visitors to choose All, Minimal or None before it saves
anything or loads Google Analytics. A fresh browser has no `rt_consent` cookie,
so every page would open with the consent banner. The shared fixture
(`test.ts`) therefore seeds `rt_consent=v1.minimal` in every context by
default: the banner stays closed, preferences persist and GA does not load.
Override per file with `test.use({ consent: 'all' | 'minimal' | 'none' | 'unset' })`.
`ga-page-view.smoke.ts` uses `all`; `consent-banner.smoke.ts` uses `unset`.
