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
npm run pilot2              # pilot 2 pairs: input/pilot2_pages_to_capture.csv (skips already_captured), merged into the same out/capture_output.csv
npm start                   # full run (resumes)
npm run export              # rebuild the CSVs from out/pages without opening Chrome
npm test                    # offline tests
```

From Scraper Shell 2, pilot-2 re-run with the 4 already-captured pages and `Very:v8nvc`:
set `.shell.json` to `PILOT2=1` `RECAPTURE=1` `EXTRA=Very:v8nvc` (already set for this hand-back).

Env: `SITES=AO,Very` `ONLY=url_id,url_id` `EXTRA=Very:v8nvc` `LIMIT_PER_SITE=0` `PARALLEL_SITES=4` `PAGE_GAP_MS=5000` (minimum 5000)
`SITE_STOP_AFTER=0` (0 = keep crawling the site after CF; `3` restores PRD stop) `REQUIRE_COUNTRY=GB` (empty = skip) `HEADLESS=0` `MAX_IMAGES=40` `RECAPTURE=1` `OUT=out`

## What one page visit does

1. `goto` → the document response body is saved byte for byte as `html/<name>.raw.html`
2. waits for the network to settle, clicks **reject / essential only** on the cookie banner (never "accept")
3. scrolls for lazy content, opens collapsed *Specification / What's in the box / Details* sections; the URL's own
   variant is kept, colour/size selectors are never touched
4. reads the fields (JSON-LD first, then spec tables / drawers, then visible text; disagreements → `notes`)
5. saves `html/<name>.rendered.html` and `screenshots/<name>.png` (full page)
6. downloads the gallery images through the same browser → `images/<name>_01.<ext>`… (numbering follows `image_urls`;
   the extension is the format the CDN sent: jpg/webp/png/avif)

`<name>` = the input `file_id` when that column is present (pilot 2), otherwise `url_id` with `:` and other characters unsafe in a file name replaced by `_` (`AppDirect:a1/bredon1wh` →
`AppDirect_a1_bredon1wh`).

## Responsible access (PRD §5.2), built in

- One tab per site; the next page starts ≥ 5 s after the previous one started and ≥ 2 s after it finished
  (its images included). Up to `PARALLEL_SITES` sites at once.
- `robots.txt` is not read. Disallow rules are not applied, so every input URL is visited.
  **Terms of use are not checked automatically** — check them per site before the full run.
- **Cloudflare / captcha challenges are solved (departs from PRD §5.2.3).** Operator decision of 2026-11-01 after the pilot:
  on a "Just a moment…" / "Verify you are human" page the spider waits and clicks the Turnstile checkbox
  (`lib/challenge.js`). If the DOM click misses, **Qwen VL** (`LLM_CHALLENGE=1`, Ollama `qwen2.5vl:7b`)
  screenshots the page and clicks the control. Google reCAPTCHA image grids use **YOLO + Qwen** via
  scraper-shell-2 when `SHELL_URL` is set, otherwise local Qwen tile picks (`LLM_CAPTCHA=1`).
  `CHALLENGES=record` restores the PRD behaviour. **Tell the PRD owner** before hand-back.
- Other refusals (plain 403, connection drops, Cloudflare block pages) are recorded as `blocked` / `bot_check`.
  After **3** refusals in a row the shell switches VPN **once** and the rest of the site still runs
  (`SITE_STOP_AFTER=0`). `SITE_STOP_AFTER=3` restores the PRD stop (skip remaining URLs).
- Log lines use neutral words ("REFUSED", "site closed the connection"): the shell watchdog reacts to "blocked" /
  "Access Denied" / some `ERR_` codes with a VPN change + fresh profile, which is the workaround the PRD rules out.
  Real network faults (VPN down) still show as `ERR_…` and the shell can fix the tunnel.
- Run **headed** (`HEADLESS=0`, the default). Headless is refused by John Lewis / Currys / Very / JoyBuy.
- **Normal-browser launch (departs from PRD §5.2.3 "no fingerprint tricks").** Operator decision of 2026-11-02:
  everyday Google Chrome.app (not Chrome for Testing), `AutomationControlled` off, Puppeteer automation
  defaults stripped, Client-Hints / `en-GB` / stealth patches on every tab (`lib/browser_setup.js`).
  Persistent profile: `.chrome-profile/`. `BROWSER=cft AUTOMATION_FLAG=1` restores the old launch.
- **Bypass CF / 403 / login (operator):**
  - Default: `CHALLENGES=solve` — auto-click Turnstile + Qwen vision (~75s), then record and move on.
    No human-assist wait (it never helped when nobody was at the window).
  - Ollama must be up for vision (`ollama serve`, model `qwen2.5vl:7b`). Off: `LLM_CHALLENGE=0` / `LLM_CAPTCHA=0`.
  - JoyBuy always **direct-opens** the product URL (homepage navigation forces `/login`).
  - Clearance cookies are **kept** on refuse (no profile wipe / cookie clear on CF 403).
  - Chrome launches with `--disable-extensions` (AO/CF otherwise shows “Incompatible browser extension…”).
  - Default launch is everyday **Google Chrome.app**, headed, 4 sites at once — not Chrome for Testing, not CONNECT.
    `CONNECT=9222` is last resort: CDP itself often triggers the same CF wall.
- `robots.txt` is ignored. **Tell the PRD owner** before hand-back.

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

Vision captcha uses the same stack as google_shopping_2 / scraper-shell-2: Ollama `qwen2.5vl:7b`
for Turnstile clicks and (without `SHELL_URL`) reCAPTCHA tiles; with shell captcha on, YOLO runs in
the shell. Pull the repo, `npm install`, copy `input/*.csv` (git-ignored), Happ on a UK server.
`out/` is git-ignored: copy it if a run is moved half-way.
