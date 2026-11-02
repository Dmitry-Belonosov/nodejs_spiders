# Pairs project

AO "potential matches" (1,230 pairs: colour / bundle / needs review) are settled from the product pages,
not the feeds. This spider captures **both pages of every pair** (312 AO + 782 competitor pages on 26 sites)
and returns facts, text, images, a screenshot and raw + rendered HTML for each. **It does not decide matches**:
people (or a model) approve each pair from this output.

The brief is `PRD_Product_Page_Capture.md` in `~/Downloads/AO_Potential_Matches_Page_Capture/` (client-confidential,
not in git).

## Run

From **Scraper Shell 2**: select **Pairs Project** → Start (progress via `/status`). For this spider set
**Shell captcha: off** in its settings (it never calls the service anyway), and the VPN to a **UK** server
(Happ; shell `.env` `VPN_COUNTRY=GB`). The spider refuses to start unless the exit IP is in GB.

Alone:
```bash
npm install                 # puppeteer-core; Chrome for Testing as for google_shopping_2
cp ~/Downloads/AO_Potential_Matches_Page_Capture/csv/{pages_to_capture,pairs_reference}.csv input/
npm run pilot               # PRD step 1: 10 pages each from Very, LittleWoods, Currys, JohnLewis + the AO pages they pair with
npm start                   # full run (resumes)
npm run export              # rebuild the CSVs from out/pages without opening Chrome
npm test                    # offline tests
```

Env: `SITES=AO,Very` `ONLY=url_id,url_id` `LIMIT_PER_SITE=0` `PARALLEL_SITES=4` `PAGE_GAP_MS=5000` (minimum 5000)
`SITE_STOP_AFTER=3` `REQUIRE_COUNTRY=GB` (empty = skip the check) `HEADLESS=0` `MAX_IMAGES=40` `RECAPTURE=1` `OUT=out`

## What one page visit does

1. `goto` → the document response body is saved byte for byte as `html/<name>.raw.html`
2. waits for the network to settle, clicks **reject / essential only** on the cookie banner (never "accept")
3. scrolls for lazy content, opens collapsed *Specification / What's in the box / Details* sections; the URL's own
   variant is kept, colour/size selectors are never touched
4. reads the fields (JSON-LD first, then spec tables / drawers, then visible text; disagreements → `notes`)
5. saves `html/<name>.rendered.html` and `screenshots/<name>.png` (full page)
6. downloads the gallery images through the same browser → `images/<name>_01.<ext>`… (numbering follows `image_urls`;
   the extension is the format the CDN sent: jpg/webp/png/avif)

`<name>` = `url_id` with `:` and other characters unsafe in a file name replaced by `_` (`AppDirect:a1/bredon1wh` →
`AppDirect_a1_bredon1wh`).

## Responsible access (PRD §5.2), built in

- One tab per site; the next page starts ≥ 5 s after the previous one started and ≥ 2 s after it finished
  (its images included). Up to `PARALLEL_SITES` sites at once.
- `robots.txt` is read per site first; a disallowed URL is not visited (`blocked`, note "robots.txt Disallow: …").
  **Terms of use are not checked automatically** — check them per site before the full run.
- **Cloudflare challenges are solved (departs from PRD §5.2.3).** Operator decision of 2026-11-01 after the pilot:
  on a "Just a moment…" / "Verify you are human" page the spider waits for the check and clicks the Turnstile
  checkbox (`lib/challenge.js`, up to 3 clicks in 45 s). Each such page says so in `notes`
  ("Cloudflare challenge passed in 12s (checkbox clicked 1x)"). `CHALLENGES=record` restores the PRD behaviour.
  **Tell the PRD owner** before hand-back. No proxy, stealth plugin or fingerprint change is used.
- Other refusals (plain 403, connection drops, Cloudflare block pages) are recorded as `blocked` / `bot_check`;
  no profile wipe or VPN change on a block.
  `SITE_STOP_AFTER` refusals in a row stop the site (`sites_state.json`, reported to the shell feed); its other pages
  are returned as `blocked` with the reason, to agree an approach with the team.
- Log lines use neutral words ("REFUSED", "site closed the connection"): the shell watchdog reacts to "blocked" /
  "Access Denied" / some `ERR_` codes with a VPN change + fresh profile, which is the workaround the PRD rules out.
  Real network faults (VPN down) still show as `ERR_…` and the shell can fix the tunnel.
- Run **headed** (`HEADLESS=0`, the default). John Lewis drops headless Chrome (`ERR_HTTP2_PROTOCOL_ERROR`).
- **Normal-browser launch (departs from PRD §5.2.3 "no fingerprint tricks").** Operator decision of 2026-11-02:
  the everyday Google Chrome.app is used (falls back to Chrome for Testing when it isn't installed), without
  the `--enable-automation` switch and with `AutomationControlled` off, so `navigator.webdriver` is false.
  The profile is persistent (`.chrome-profile/`, git-ignored) so cookies build up like in a normal browser.
  `BROWSER=cft AUTOMATION_FLAG=1` restores the old launch. **Tell the PRD owner** before hand-back.

## Output (`out/`)

| File | |
|---|---|
| `capture_output.csv` / `.jsonl` | PRD §4.1: one row per input `url_id` (all 1,094, uncaptured ones too), PRD column order |
| `images/`, `screenshots/`, `html/` | PRD §4.2 |
| `site_report.csv` | per site: pages, ok %, each status, model/specs/image fill, robots, stopped — for the hand-back note |
| `pairs_side_by_side.csv` | each pair on one line, AO fields next to the competitor's — for whoever approves the pairs |
| `pages/<name>.json` | per-page state; resume skips `ok`, retries the rest; a failed retry never overwrites an `ok` |

## Tuning after the pilot

The extractor is generic (`lib/page_extract.js` in the page, `lib/fields.js` in Node). When a site comes out wrong,
add a selector to `lib/sites.js` and check it against the saved pages, without visiting the site again:

```bash
SITE=Currys node scripts/reextract.js          # print the fields for every saved Currys page
node scripts/reextract.js Currys:325976        # one page
WRITE=1 SITE=Currys node scripts/reextract.js  # and update out/pages (then npm run export)
```

Images, screenshots and raw HTML come only from a real visit (`ONLY=… RECAPTURE=1 npm start`).

## Mac mini

The spider has no model in it (no captcha, no vision), so the Mac mini's different qwen / YOLO setup doesn't matter.
Pull the repo, `npm install` here, copy `input/*.csv` separately (they are git-ignored on purpose), Happ on a UK
server. `out/` is git-ignored as well: copy it if a run is moved half-way.
