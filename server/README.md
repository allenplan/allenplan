# AllenPlan offerings Worker

A Cloudflare Worker that scrapes the
[CSE teaching schedule](https://courses.cs.washington.edu/courses/cse000/time-sched/teaching2026-2027.html)
once a day and serves the undergrad (100–499) offerings as JSON. Once a week it also looks up
the instructors' [RateMyProfessors](https://www.ratemyprofessors.com/) ratings (used with RMP's
written permission). It runs separately from the extension, so generating a schedule never
triggers a scrape.

| Route | What it does |
|---|---|
| `GET /v1/offerings.json` | Offerings data. `ETag`, 304s, `Access-Control-Allow-Origin: *` |
| `GET /v1/ratings.json` | Instructor ratings (rating and count) keyed by teaching-schedule name. Same caching |
| `GET /v1/status` | Last refresh result of each job (`updated` / `unchanged` / `not-modified` / `error`). `ratings.lastRun` lists unmatched and ambiguous instructors |
| `POST /v1/refresh` | Runs a refresh now. Needs `Authorization: Bearer $REFRESH_TOKEN`. Add `?force=1` to re-parse even if the page is unchanged, or `?target=ratings` to refresh ratings |

## Instructor ratings
- **Weekly cron** (Mondays 14:00 UTC) reads the instructor names from the stored offerings, lists
  UW teachers in six RMP departments (6 requests), and matches the names.
- **Matching** is automatic only when exactly one person fits the surname (and initial, if any),
  checking Computer Science and Computer Engineering first, then Engineering, Electrical
  Engineering, Information Science and HCDE. Shared surnames are left unmatched rather than
  guessed.
- **Reviewed overrides** go in `src/instructor-overrides.js` (schedule name → RMP ID, or `null`
  for "no RMP profile"). `/v1/status` shows what still needs a decision.
- Ratings are display-only in the extension; they never affect scheduling.

## How it keeps costs low
- **Conditional GET.** The page's `ETag`/`Last-Modified` are stored with the data. On a normal
  day UW answers `304` with 0 bytes, and nothing is parsed.
- **Streaming parse.** A small hand-written scanner (`src/parse-html.js`) looks only at
  `tr`/`td`/`br` tags and skips the ~200 KB of inline styles without parsing them.
  `HTMLRewriter` was tried first and measured at 65–134 ms of CPU per parse. The scanner
  measures 6–14 ms per full fetch and parse in production.
- **Early stop.** Reading stops at the first course numbered 500 or above, so about half the
  page is never downloaded.
- **Small output.** ~23 KB instead of the 270 KB page. Data is only written to KV when the
  page changed. Bad parses fail validation and keep the last good data.
- **Year rollover.** Each run sends one `HEAD` for next year's page and switches to it once
  it exists.

## Develop
```sh
cd server
npm install
npm test                      # also runs as part of `node --test` at the repo root
echo REFRESH_TOKEN=dev > .dev.vars
npm run dev                   # then: curl "http://127.0.0.1:8787/__scheduled?cron=0+13+*+*+*"
```
All of `src/` uses only standard web APIs, so the tests run the exact production code in
Node, including the streaming parser at several chunk sizes.
If you change parsing or the output format, bump `PARSER_VERSION` in `src/refresh.js`.
The next run then re-parses even if the page hasn't changed.

## Extension side
`extension/scripts/offerings.js` caches the data in `chrome.storage.local`. The planner page refreshes
it in the background, at most once a day, with `If-None-Match`. `getOfferings()` never waits on
the network: it returns the cached copy or the bundled fallback,
`extension/data/uw_cse_offerings.json`. Refresh the fallback before each release:
```sh
cd server && npm run export-bundled
```

## Deploy (first time)
```sh
cd server
npx wrangler login
npx wrangler kv namespace create OFFERINGS   # paste the id into wrangler.toml
npx wrangler secret put REFRESH_TOKEN        # any long random string
npm run deploy
curl -X POST -H "Authorization: Bearer <token>" https://allenplan-offerings.<subdomain>.workers.dev/v1/refresh
```
Deployed at https://allenplan-offerings.baden-schroeder.workers.dev. The cron (`0 13 * * *`, 13:00 UTC daily) keeps the data up to date. The CPU time
per run is shown in the dashboard under Workers → allenplan-offerings → Metrics.
