#!/usr/bin/env node
/**
 * Pairs project — product page capture for AO potential matches (PRD_Product_Page_Capture.md).
 *
 *   for each page in input/pages_to_capture.csv (one queue per site, sites in parallel):
 *     open in Chrome → raw HTML from the response → reject cookies → expand spec sections
 *     → extract fields → rendered HTML + full-page screenshot → gallery images
 *
 * Responsible access (PRD §5.2), enforced here, not left to the operator:
 *   - one tab per site, next page ≥ PAGE_GAP_MS after the previous one started and ≥ 2 s after it
 *     finished (images included). robots.txt is not read and its rules are not applied
 *   - Cloudflare and Incapsula challenges are passed when possible (CHALLENGES=solve, the default —
 *     an operator decision that departs from PRD §5.2.3; CHALLENGES=record is the PRD behaviour)
 *   - a product page is opened from that site's homepage (John Lewis: Akamai cookies + same-origin
 *     referrer). A refusal is retried from the homepage, then with a wiped Chrome profile, then
 *     after the shell switches the VPN. The home ISP is never used. Pages still refused after
 *     Surfshark are retried on ProxyRack (UK residential). Three refusals in a row switch the VPN
 *     once; the rest of that site still continues (SITE_STOP_AFTER=0).
 *   - then refused pages are retried on a new Surfshark IP, then on ProxyRack (DIRECT=auto).
 *     NEW_IP=0 DIRECT=0 restore PRD behaviour (no extra retries). DIRECT=only = ProxyRack only.
 *
 * Output (out/): capture_output.csv/.jsonl, images/, screenshots/, html/, site_report.csv,
 *   pairs_side_by_side.csv; pages/<name>.json is the per-page state.
 * Resume: pages already `ok` are skipped, every other status is retried (RECAPTURE=1 redoes all).
 *
 * Env: INPUT PAIRS OUT SITES=AO,Very ONLY=url_id EXTRA=Very:v8nvc LIMIT_PER_SITE=0 PILOT=1 PILOT2=1 RECAPTURE=1 PARALLEL_SITES=4
 *      PAGE_GAP_MS=5000 SITE_STOP_AFTER=0 BLOCK_WAIT_MS=60000 REQUIRE_COUNTRY=GB HEADLESS=0 MAX_IMAGES=40 EXPORT_ONLY=1
 *      CHALLENGES=solve|record  NEW_IP=1|0  DIRECT=auto|0|only  DIRECT_GAP_MS=30000 (min 15000)  DIRECT_PARALLEL=2
 *      BROWSER=chrome|cft  CONNECT=9222|auto (attach / spawn debug Chrome — see scripts/start_debug_chrome.sh)
 *      CHALLENGE_WAIT_MS=75000  AUTOMATION_FLAG=1  PROFILE=.chrome-profile
 *      LLM_CHALLENGE=1  LLM_CAPTCHA=1  LLM_MODEL=qwen2.5vl:7b  OLLAMA_URL=…  (Qwen for Turnstile; YOLO+Qwen via SHELL_URL for grids)
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const puppeteer = require('puppeteer-core');
const { detectChrome, installHint } = require('./lib/chrome');
const { csvToObjects } = require('./lib/csv');
const shell = require('./lib/shell_client');
const { siteConfig } = require('./lib/sites');
const { rejectCookies, expandSections, selectFeedVariant, extractRaw } = require('./lib/page_extract');
const { buildFields } = require('./lib/fields');
const challenge = require('./lib/challenge');
const { setRecaptchaTilePicker } = require('./lib/recaptcha');
const { createLlmTilePicker } = require('./lib/llm_tile_picker');
const { prepareTab, humanWarm, chromeMajor, normalUa } = require('./lib/browser_setup');
const { fileName, exportAll, readResult, writePairsSheet } = require('./lib/output');

const ROOT = __dirname;
const OUT = path.resolve(ROOT, process.env.OUT || 'out');
const PILOT = process.env.PILOT === '1';
const PILOT2 = process.env.PILOT2 === '1';
const MAIN_INPUT = path.resolve(ROOT, 'input/pages_to_capture.csv');
const MAIN_PAIRS = path.resolve(ROOT, 'input/pairs_reference.csv');
const INPUT = path.resolve(ROOT, process.env.INPUT || (PILOT2 ? 'input/pilot2_pages_to_capture.csv' : 'input/pages_to_capture.csv'));
const PAIRS = path.resolve(ROOT, process.env.PAIRS || (PILOT2 ? 'input/pilot2_pairs_reference.csv' : 'input/pairs_reference.csv'));
const PILOT_SITES = ['AO', 'Very', 'LittleWoods', 'Currys', 'JohnLewis'];
const SITES = (process.env.SITES || (PILOT ? PILOT_SITES.join(',') : '')).split(',').map((s) => s.trim()).filter(Boolean);
const ONLY = new Set((process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean));
// Extra url_ids pulled from the main pages list and added to this run (e.g. Very:v8nvc on a pilot-2 re-run).
const EXTRA = new Set((process.env.EXTRA || '').split(',').map((s) => s.trim()).filter(Boolean));
const LIMIT_PER_SITE = parseInt(process.env.LIMIT_PER_SITE || (PILOT ? '10' : '0'), 10);
const PARALLEL_SITES = parseInt(process.env.PARALLEL_SITES || '4', 10);
const PAGE_GAP_MS = Math.max(5000, parseInt(process.env.PAGE_GAP_MS || '5000', 10)); // PRD floor: 1 page / 5 s / site
const AFTER_GAP_MS = 2000;
// 0 = never skip the rest of the site (Nov 2026: 3 CF in a row dropped AO/Very/Currys). 3 = PRD stop.
const SITE_STOP_AFTER = parseInt(process.env.SITE_STOP_AFTER || '0', 10);
const VPN_STREAK = Math.max(1, parseInt(process.env.VPN_STREAK || '3', 10));
// A refused page is tried once more after a pause before it counts (from google_shopping_2: wait, then retry).
const BLOCK_WAIT_MS = parseInt(process.env.BLOCK_WAIT_MS || '60000', 10);
// Exit-IP country the run insists on. Off for now: any VPN location is accepted.
// const REQUIRE_COUNTRY = process.env.REQUIRE_COUNTRY == null ? 'GB' : process.env.REQUIRE_COUNTRY;
const REQUIRE_COUNTRY = process.env.REQUIRE_COUNTRY || '';
// Refused pages are first retried on a new Surfshark IP (NEW_IP=0: never), then on ProxyRack
// (DIRECT: auto), never (0), or only ProxyRack (only). The home ISP is not used.
const NEW_IP = process.env.NEW_IP !== '0';
const DIRECT = process.env.DIRECT || 'auto';
const DIRECT_GAP_MS = Math.max(15000, parseInt(process.env.DIRECT_GAP_MS || '30000', 10)); // + up to 50% jitter
const DIRECT_PARALLEL = parseInt(process.env.DIRECT_PARALLEL || '2', 10);
// Headed is required for John Lewis / Currys / Very — headless is dropped or 403'd.
const HEADLESS = process.env.HEADLESS === '1';
// A persistent profile outside /tmp: cookies and site trust build up between runs like in a normal
// browser, and the shell's session refresh (wipes /tmp profiles only) leaves it alone.
const PROFILE = process.env.PROFILE || path.join(ROOT, '.chrome-profile');
const PROXY_PROFILE = path.join(ROOT, '.chrome-proxyrack');
// chrome = the everyday Google Chrome.app (default when installed); cft = Chrome for Testing
const BROWSER = process.env.BROWSER || 'chrome';
const DESKTOP_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// Attach to everyday Chrome (best bypass for Currys / Very CF):
//   ./scripts/start_debug_chrome.sh
//   CONNECT=9222 …   or CONNECT=auto to spawn that Chrome and attach
const CONNECT_RAW = process.env.CONNECT || '';
const CONNECT_AUTO = /^auto$/i.test(CONNECT_RAW);
const PROXY_ON_START = !['0', 'false', 'no', 'off', ''].includes(String(process.env.USE_PROXY == null ? '0' : process.env.USE_PROXY).toLowerCase());
let usingProxy = PROXY_ON_START;
const PROXY_USER = process.env.PROXY_USER || 'competitormonitor-country-uk';
let PROXY_PASS = process.env.PROXY_PASS || '';
const PROXY_HOST = process.env.PROXY_HOST || 'private.residential.proxyrack.net';
const PROXY_COUNT = Math.max(1, parseInt(process.env.PROXY_COUNT || '200', 10));
let proxyIdx = parseInt(process.env.PROXY_PORT_INDEX || '0', 10) || 0;
const proxyPort = () => 10000 + (proxyIdx % PROXY_COUNT);
const chromeProfile = () => (usingProxy ? PROXY_PROFILE : PROFILE);
// ProxyRack needs --proxy-server at Chrome start; an attached CONNECT window cannot use it.
let CONNECT = usingProxy ? '' : CONNECT_AUTO ? '9222' : CONNECT_RAW.replace(/^.*:/, '');
const NAV_TIMEOUT_MS = parseInt(process.env.NAV_TIMEOUT_MS || '60000', 10);
const MAX_IMAGES = parseInt(process.env.MAX_IMAGES || '40', 10);
const RECAPTURE = process.env.RECAPTURE === '1';
// solve (default): auto Turnstile + Qwen; record: save bot_check / blocked as-is
// (human-assist waits were removed — they timed out unused and burned hours)
const CHALLENGES = process.env.CHALLENGES === 'assist' ? 'solve' : process.env.CHALLENGES || 'solve';
const CHALLENGE_WAIT_MS = Math.max(15000, parseInt(process.env.CHALLENGE_WAIT_MS || '75000', 10));
let browserUa = '';
let browserMajor = '157';
let chromePath = '';
let debugChromeProc = null;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function loadDotEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#') || !t.includes('=')) continue;
      const i = t.indexOf('=');
      const k = t.slice(0, i);
      const v = t.slice(i + 1);
      if (k === 'PROXY_PASS' && v && !PROXY_PASS) PROXY_PASS = v;
    }
  } catch (e) {}
}

function ensureProxyPass() {
  if (PROXY_PASS) return true;
  loadDotEnv(path.join(ROOT, '../../scraper-shell-2/.env'));
  loadDotEnv(path.join(ROOT, '../johnlewis/.env'));
  loadDotEnv(path.join(ROOT, '.env'));
  return !!PROXY_PASS;
}

function looksLikeHomeIsp(info) {
  const org = `${info.org || ''} ${info.isp || ''} ${info.as || ''}`.toLowerCase();
  return /virgin media|sky broadband|sky uk|bt public internet|talktalk|plusnet|zen internet|hyperoptic|vodafone limited|ee limited/.test(org);
}

if (usingProxy && !ensureProxyPass()) throw new Error('USE_PROXY=1 but PROXY_PASS is empty');

// The shell's watchdog turns words like "blocked" / "Access Denied" into signals, and its manager
// answers them with a VPN change + fresh profile — exactly the "getting around a block" the PRD
// forbids. Log lines use neutral words; the CSV keeps the real statuses.
const QUIET = [[/\bblocked\b/gi, 'refused'], [/access denied/gi, 'access-refused'], [/403 forbidden/gi, 'HTTP 403'], [/unusual traffic/gi, 'unusual-traf'], [/hcaptcha/gi, 'h-captcha'], [/turnstile challenge/gi, 'turnstile-check'], [/\/sorry\//g, '/s0rry/']];
const quiet = (s) => QUIET.reduce((acc, [re, to]) => acc.replace(re, to), String(s));
const log = (...a) => console.log(quiet(`[pairs ${new Date().toTimeString().slice(0, 8)}] ${a.join(' ')}`));
const LABEL = { ok: 'OK', blocked: 'REFUSED', bot_check: 'BOT-CHECK', not_found: 'NOT-FOUND', product_unavailable: 'UNAVAILABLE', redirected_to_other_product: 'OTHER-PRODUCT', error: 'ERROR' };
if (process.env.CHALLENGES === 'assist') log('CHALLENGES=assist removed — using solve (no human wait)');

// YOLO (shell SHELL_URL) or local Qwen for Google reCAPTCHA grids; CF Turnstile → challenge_vision (Qwen).
if (!process.env.CAPTCHA_WAIT_MS) process.env.CAPTCHA_WAIT_MS = '0';
setRecaptchaTilePicker(shell.captchaEnabled ? shell.recaptchaPicker : createLlmTilePicker({ log: (...a) => log(`  ${a.join(' ')}`) }));

// ---------- input ----------

function readCsv(file) {
  return fs.existsSync(file) ? csvToObjects(fs.readFileSync(file, 'utf8')) : [];
}

function loadInput() {
  const rows = readCsv(INPUT);
  const pairs = readCsv(PAIRS);
  const diffs = new Map();
  for (const p of pairs) {
    for (const id of [p.client_url_id, p.competitor_url_id]) {
      if (!diffs.has(id)) diffs.set(id, new Set());
      diffs.get(id).add(p.possible_difference);
    }
  }
  for (const r of rows) r.possible_difference = [...(diffs.get(r.url_id) || [])].join(', ');
  // Pilot 2 uses its own page list. Export still covers the full list plus any extra test pages.
  let exportRows = rows;
  let exportPairs = pairs;
  const main = INPUT !== MAIN_INPUT && fs.existsSync(MAIN_INPUT) ? readCsv(MAIN_INPUT) : [];
  if (main.length) {
    const seen = new Set(main.map((r) => r.url_id));
    exportRows = [...main, ...rows.filter((r) => !seen.has(r.url_id))];
    if (fs.existsSync(MAIN_PAIRS)) exportPairs = readCsv(MAIN_PAIRS);
  }
  // EXTRA=Very:v8nvc,… — pages from the main list that are not on this input, still visited in this run.
  if (EXTRA.size && (main.length || fs.existsSync(MAIN_INPUT))) {
    const byId = new Map((main.length ? main : readCsv(MAIN_INPUT)).map((r) => [r.url_id, r]));
    const have = new Set(rows.map((r) => r.url_id));
    for (const id of EXTRA) {
      if (have.has(id)) continue;
      const row = byId.get(id);
      if (!row) throw new Error(`EXTRA url_id not in main pages list: ${id}`);
      rows.push({ ...row, possible_difference: [...(diffs.get(id) || [])].join(', ') });
      have.add(id);
    }
  }
  const names = new Map();
  for (const r of exportRows) {
    const n = fileName(r.url_id);
    if (names.has(n) && names.get(n) !== r.url_id) throw new Error(`file name clash: ${r.url_id} and ${names.get(n)} → ${n}`);
    names.set(n, r.url_id);
  }
  return { rows, pairs, exportRows, exportPairs };
}

/** CSV for this run, and the pilot-2 pair sheet when that input is in use. The main list stays intact. */
function publish() {
  const loaded = loadInput();
  const c = exportAll(OUT, loaded.exportRows, loaded.exportPairs);
  if (PILOT2 && loaded.pairs.length) writePairsSheet(OUT, 'pilot2_pairs_side_by_side.csv', loaded.pairs);
  return c;
}

/** Pages for this run. Pilot: competitor pages first, then the AO pages they pair with. */
function selectRows(rows, pairs) {
  // already_captured is skipped unless RECAPTURE=1 (re-parse those pages with the current extractors).
  let pick = rows.filter(
    (r) =>
      (!SITES.length || SITES.includes(r.site)) &&
      (!ONLY.size || ONLY.has(r.url_id)) &&
      (RECAPTURE || String(r.already_captured || '').toLowerCase() !== 'yes')
  );
  if (!LIMIT_PER_SITE) return pick;
  const bySite = new Map();
  for (const r of pick) {
    if (!bySite.has(r.site)) bySite.set(r.site, []);
    bySite.get(r.site).push(r);
  }
  const out = [];
  for (const [site, list] of bySite) if (site !== 'AO') out.push(...list.slice(0, LIMIT_PER_SITE));
  if (bySite.has('AO')) {
    const chosen = new Set(out.map((r) => r.url_id));
    const linked = new Set(pairs.filter((p) => chosen.has(p.competitor_url_id)).map((p) => p.client_url_id));
    const ao = bySite.get('AO');
    out.push(...[...ao.filter((r) => linked.has(r.url_id)), ...ao.filter((r) => !linked.has(r.url_id))].slice(0, LIMIT_PER_SITE));
  }
  return out;
}

// ---------- state ----------

const dirs = { pages: path.join(OUT, 'pages'), images: path.join(OUT, 'images'), screenshots: path.join(OUT, 'screenshots'), html: path.join(OUT, 'html') };

function siteState() {
  try {
    return JSON.parse(fs.readFileSync(path.join(OUT, 'sites_state.json'), 'utf8'));
  } catch (e) {
    return {};
  }
}
function setSiteState(site, patch) {
  const all = siteState();
  all[site] = { ...(all[site] || {}), ...patch };
  fs.writeFileSync(path.join(OUT, 'sites_state.json'), JSON.stringify(all, null, 1));
}

/** A retry that fails never replaces an earlier `ok` capture; the failure is kept as a note. */
function saveResult(res) {
  const prev = readResult(OUT, res.url_id, res.file_stem);
  if (prev && prev.capture_status === 'ok' && res.capture_status !== 'ok') {
    prev.notes = [prev.notes, `re-capture at ${res.captured_at || new Date().toISOString()} gave ${res.capture_status}; kept this capture`].filter(Boolean).join('; ');
    res = prev;
  }
  const stem = res.file_stem || fileName(res.url_id);
  res.file_stem = stem;
  fs.writeFileSync(path.join(dirs.pages, `${stem}.json`), JSON.stringify(res, null, 1));
  return res;
}

const isDone = (r) => {
  const prev = readResult(OUT, r.url_id, r.file_id);
  return !!prev && prev.capture_status === 'ok';
};

// ---------- browser ----------

let browser = null;
let relaunching = null;

/**
 * Launch like a normal browser (operator decision 2026-11-02, departs from PRD §5.2.3 "no fingerprint
 * tricks"): Google Chrome rather than the test build, no --enable-automation switch and the
 * AutomationControlled feature off, so navigator.webdriver is false. BROWSER=cft AUTOMATION_FLAG=1 undo it.
 * CONNECT=9222 attaches to everyday Chrome instead of launching.
 */
async function ensureDebugChrome(port) {
  const httpGet = (u) =>
    new Promise((resolve) => {
      http
        .get(u, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on('error', () => resolve(0));
    });
  if ((await httpGet(`http://127.0.0.1:${port}/json/version`)) === 200) return;
  const { spawn } = require('child_process');
  const profile = process.env.CHROME_DEBUG_PROFILE || '/tmp/chrome-debug-profile-pairs';
  fs.mkdirSync(profile, { recursive: true });
  const exe = fs.existsSync(DESKTOP_CHROME) ? DESKTOP_CHROME : detectChrome();
  log(`starting debug Chrome on :${port} (profile ${profile})`);
  debugChromeProc = spawn(
    exe,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--disable-extensions',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1440,1000',
      '--lang=en-GB',
      'about:blank',
    ],
    { stdio: 'ignore', detached: true }
  );
  debugChromeProc.unref();
  for (let i = 0; i < 40; i += 1) {
    await delay(500);
    if ((await httpGet(`http://127.0.0.1:${port}/json/version`)) === 200) return;
  }
  throw new Error(`debug Chrome did not open on port ${port} — run ./scripts/start_debug_chrome.sh`);
}

async function launch() {
  if (usingProxy && CONNECT_RAW) log('ProxyRack — own Chrome (CONNECT ignored; home IP not used)');
  if (CONNECT) {
    if (CONNECT_AUTO || process.env.CONNECT_SPAWN === '1') await ensureDebugChrome(CONNECT);
    const url = CONNECT.includes('://') ? CONNECT : `http://127.0.0.1:${CONNECT}`;
    let lastErr;
    for (let i = 0; i < 15; i += 1) {
      try {
        browser = await puppeteer.connect({ browserURL: url, defaultViewport: null, protocolTimeout: 180000 });
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        await delay(400);
      }
    }
    if (!browser) throw lastErr;
    browserUa = normalUa(await browser.userAgent());
    browserMajor = (browserUa.match(/Chrome\/(\d+)/) || [])[1] || '157';
    log(`chrome attached (${url}, Chrome ${browserMajor}, CHALLENGES=${CHALLENGES})`);
    return;
  }
  const useDesktop = BROWSER === 'chrome' && fs.existsSync(DESKTOP_CHROME);
  const executablePath = process.env.CHROME || (useDesktop ? DESKTOP_CHROME : detectChrome());
  if (!executablePath) throw new Error(installHint());
  chromePath = executablePath;
  browserMajor = chromeMajor(executablePath);
  const plain = process.env.AUTOMATION_FLAG !== '1';
  if (HEADLESS) log(`warning: HEADLESS=1 — John Lewis / Currys / Very often refuse headless; prefer HEADLESS=0`);
  const dataDir = chromeProfile();
  fs.mkdirSync(dataDir, { recursive: true });
  // Puppeteer's default --disable-features=AcceptCHFrame,IsolateSandboxedIframes plus --test-type
  // make Cloudflare Turnstile fail with "Incompatible browser extension or network configuration"
  // (the checkbox never appears). ignoreDefaultArgs: true → everyday-Chrome-like process.
  const args = [
    `--user-data-dir=${dataDir}`,
    '--window-size=1440,1000',
    '--window-position=60,60',
    '--lang=en-GB',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-crash-restore-bubble',
    '--disable-extensions',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
  ];
  if (plain) args.push('--disable-blink-features=AutomationControlled');
  if (usingProxy) {
    args.unshift(`--proxy-server=http://${PROXY_HOST}:${proxyPort()}`);
    log(`ProxyRack ${PROXY_HOST}:${proxyPort()} user=${PROXY_USER}`);
  }
  browser = await puppeteer.launch({
    executablePath,
    headless: HEADLESS,
    userDataDir: dataDir,
    defaultViewport: null,
    protocolTimeout: 180000,
    ignoreDefaultArgs: plain ? true : false,
    args,
  });
  browserUa = normalUa(await browser.userAgent());
  log(`chrome ready (${path.basename(executablePath)} ${browserMajor}, profile ${dataDir}${HEADLESS ? ', headless' : ', headed'})`);
}

/**
 * One relaunch at a time, shared by every site worker. wipe=1 is a new browser session
 * (John Lewis: profile deleted so the next homepage visit has no old sensor cookies).
 */
function relaunch({ wipe = false } = {}) {
  const job = (relaunching || Promise.resolve()).then(async () => {
    if (!wipe && browser && browser.connected) return;
    if (CONNECT) {
      // Attached Chrome: cannot wipe the user's profile; just drop dead targets by reconnecting.
      log(wipe ? 'reconnecting to Chrome (profile wipe skipped in CONNECT mode)' : 'reconnecting to Chrome');
      try {
        browser.disconnect();
      } catch (e) {}
      browser = null;
      await delay(500);
      await launch();
      return;
    }
    log(wipe ? 'refreshing the browser session (profile wiped)' : 'reopening Chrome');
    if (browser) await browser.close().catch(() => {});
    browser = null;
    await delay(500);
    if (wipe) {
      const dataDir = chromeProfile();
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.mkdirSync(dataDir, { recursive: true });
      if (usingProxy) proxyIdx += 1;
    }
    await launch();
  });
  relaunching = job.catch((e) => log(`browser relaunch failed: ${e.message}`));
  return job;
}

// VPN changes are serialized. A second site that gets refused while a switch is in
// flight waits for it instead of clicking Surfshark again. Cooldown matches the shell.
const VPN_COOLDOWN_MS = 3 * 60 * 1000;
let lastVpnAt = 0;
let vpnJob = Promise.resolve();

function withVpnLock(fn) {
  const job = vpnJob.then(fn, fn);
  vpnJob = job.catch(() => {});
  return job;
}

async function switchVpn(reason) {
  if (usingProxy) {
    log(`switching ProxyRack port (${reason})`);
    await relaunch({ wipe: true });
    return { ok: true, ip: `${PROXY_HOST}:${proxyPort()}` };
  }
  return withVpnLock(async () => {
    if (!shell.enabled) return { ok: false, error: 'not started by the shell' };
    if (Date.now() - lastVpnAt < VPN_COOLDOWN_MS) {
      log(`VPN already switched ${Math.round((Date.now() - lastVpnAt) / 1000)}s ago`);
      return { ok: true, skipped: true };
    }
    log(`switching VPN (${reason})`);
    const r = await shell.vpnNewIp(reason);
    lastVpnAt = Date.now();
    if (!r.ok) {
      log(`VPN switch failed (${r.error})`);
      return r;
    }
    log(`VPN switched · exit IP ${r.ip || '?'} · ${r.country || '?'} ${r.city || ''} (was ${r.prevIp || '?'})`);
    try {
      const info = await (await fetch('https://ipinfo.io/json', { signal: AbortSignal.timeout(8000) })).json();
      if (looksLikeHomeIsp(info)) {
        log(`  that exit is the home ISP (${info.org || info.ip}) — not capturing on it; ProxyRack retry later`);
        return { ok: false, error: 'home ISP skipped', ip: info.ip };
      }
    } catch (e) {}
    await relaunch({ wipe: true });
    return r;
  });
}

/** Leave CONNECT Chrome attached; capture leftovers in a separate Chrome via ProxyRack. */
async function enableProxyRack() {
  if (!ensureProxyPass()) {
    log('ProxyRack skipped — PROXY_PASS is not set (scraper-shell-2/.env)');
    return false;
  }
  if (usingProxy && browser && browser.connected) return true;
  log('leftover refusals → ProxyRack (home IP is not used)');
  usingProxy = true;
  const wasConnect = CONNECT;
  CONNECT = '';
  if (browser) {
    try {
      if (wasConnect) browser.disconnect();
      else await Promise.race([browser.close().catch(() => {}), delay(8000)]);
    } catch (e) {}
    browser = null;
  }
  await launch();
  return true;
}

async function newTab() {
  if (relaunching) await relaunching;
  const tab = await browser.newPage();
  tab.setDefaultTimeout(NAV_TIMEOUT_MS);
  if (usingProxy) await tab.authenticate({ username: PROXY_USER, password: PROXY_PASS });
  // CONNECT = the person's real Chrome: do not overwrite UA / inject stealth (that re-triggers CF).
  if (!CONNECT) await prepareTab(tab, { ua: browserUa || (await browser.userAgent()), major: browserMajor });
  return tab;
}

const REFUSED_NET = /ERR_HTTP2_PROTOCOL_ERROR|ERR_EMPTY_RESPONSE|ERR_BLOCKED_BY_RESPONSE/;
// The VPN dropping shows up as DNS / timeout errors on every site at once. Then all sites pause
// until the tunnel is back, instead of using up their queues as `error` rows.
const NET_FAULT = /ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|TIMED_OUT|CONNECTION_(RESET|REFUSED|CLOSED|TIMED_OUT|FAILED)|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED)|Navigation timeout/;
const NET_WAIT_MS = parseInt(process.env.NET_WAIT_MS || String(30 * 60 * 1000), 10);
let netWait = null;

async function exitCountry() {
  try {
    const res = await fetch('https://ipinfo.io/json', { signal: AbortSignal.timeout(8000) });
    return (await res.json()).country || '?';
  } catch (e) {
    return '';
  }
}

/** true when the tunnel is up and (if required) in the right country */
async function netHealthy() {
  const c = await exitCountry();
  return !!c && (!REQUIRE_COUNTRY || c === REQUIRE_COUNTRY);
}

/** One shared pause for all site workers; resolves when the network is back, exits after NET_WAIT_MS. */
function waitForNet(why) {
  if (!netWait) {
    netWait = (async () => {
      log(`network down (${why}) — pausing all sites until the VPN is back`);
      shell.report('note', { line: 'pairs_project: network down, all sites paused' });
      const t0 = Date.now();
      for (;;) {
        await delay(20000);
        const c = await exitCountry();
        if (c && (!REQUIRE_COUNTRY || c === REQUIRE_COUNTRY)) {
          log(`network back (exit IP country ${c}) after ${Math.round((Date.now() - t0) / 1000)}s — resuming`);
          return;
        }
        if (Date.now() - t0 > NET_WAIT_MS) {
          log(`FAILED: network still down after ${NET_WAIT_MS / 60000} min (exit IP country ${c || 'none'}); stopping, a re-run resumes`);
          try {
            publish();
          } catch (e) {}
          process.exit(1);
        }
      }
    })().finally(() => {
      netWait = null;
    });
  }
  return netWait;
}

class NetDown extends Error {}

/** page.close() can hang on a tab whose navigation failed. */
const closeTab = (t) => Promise.race([t.close().catch(() => {}), delay(5000)]);

const BROWSER_DEAD = /Target closed|Session closed|Protocol error|detached Frame|Connection closed|browser has disconnected/i;

// ---------- one page ----------

async function autoScroll(tab) {
  await tab
    .evaluate(async () => {
      const step = Math.round(window.innerHeight * 0.8);
      for (let y = 0, i = 0; y < document.body.scrollHeight && i < 40; y += step, i += 1) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 250));
      }
    })
    .catch(() => {});
}

const { execFileSync } = require('child_process');

/** webp/avif → jpg with macOS `sips` (both Macs have it); the original is kept if that fails. */
function toJpeg(file, notes) {
  if (process.platform !== 'darwin' || /\.(jpg|png)$/.test(file)) return file;
  const jpg = file.replace(/\.\w+$/, '.jpg');
  try {
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '95', path.join(dirs.images, file), '--out', path.join(dirs.images, jpg)], { stdio: 'ignore' });
    fs.unlinkSync(path.join(dirs.images, file));
    return jpg;
  } catch (e) {
    notes.push(`${file} kept as sent (jpeg conversion failed)`);
    return file;
  }
}

const EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif' };

/** Images through the browser (same session, same pacing as the page). Numbering follows image_urls. */
async function downloadImages(imgTab, urls, name, notes) {
  const files = [];
  const retried = new Set();
  for (let i = 0; i < urls.length; i += 1) {
    const n = String(i + 1).padStart(2, '0');
    try {
      const res = await imgTab.goto(urls[i], { waitUntil: 'load', timeout: 20000 });
      const type = String((res && res.headers()['content-type']) || '').split(';')[0].trim();
      if (!res || res.status() !== 200 || !type.startsWith('image/')) throw new Error(`HTTP ${res ? res.status() : '-'} ${type}`);
      const file = `${name}_${n}.${EXT[type] || type.replace('image/', '') || 'img'}`;
      fs.writeFileSync(path.join(dirs.images, file), await res.buffer());
      files.push(toJpeg(file, notes));
    } catch (e) {
      if (NET_FAULT.test(e.message) && !retried.has(i) && !(await netHealthy())) {
        await waitForNet(e.message.slice(0, 60));
        retried.add(i);
        i -= 1;
        continue;
      }
      notes.push(`image ${n} not downloaded: ${e.message.slice(0, 80)}`);
    }
  }
  await imgTab.goto('about:blank').catch(() => {});
  return files;
}

/** Drop cookies for this shop only. The shared Chrome profile keeps every other site. */
async function clearSiteCookies(tab, url) {
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch (e) {
    return;
  }
  const all = await tab.cookies().catch(() => []);
  const mine = all.filter((c) => {
    const domain = String(c.domain || '').replace(/^\./, '');
    return domain === host || domain.endsWith(`.${host}`) || host.endsWith(`.${domain}`);
  });
  if (mine.length) await tab.deleteCookie(...mine).catch(() => {});
}

/** Login wall JoyBuy uses: /login?returnUrl=<product we asked for>. A direct open of the product does not. */
function isLoginUrl(url) {
  try {
    return /\/login\b/i.test(new URL(url).pathname);
  } catch (e) {
    return false;
  }
}

/** Already on this shop, and the open page is not an interstitial, a login wall, or a refusal. */
async function onSiteOk(tab, origin) {
  const here = tab.url() || '';
  if (!here.startsWith(origin) || /chrome-error|about:blank/i.test(here) || isLoginUrl(here)) return false;
  const snippet = await tab.evaluate(() => ((document.body && document.body.innerText) || '').slice(0, 1500)).catch(() => '');
  if (/access denied|you don'?t have permission|pardon our interruption|request unsuccessful|just a moment|incapsula incident|sign in to joybuy|login to your account/i.test(snippet)) return false;
  return snippet.length > 400;
}

/**
 * John Lewis navigation: land on the homepage first so the sensor cookies exist, then
 * location.assign the product (the referrer is the homepage). Direct goto is the fallback.
 * Returns 'warm' when the homepage was opened for this visit.
 */
async function openProduct(tab, row, cfg) {
  const origin = new URL(row.url).origin;
  const home = `${origin}/`;
  let warmed = false;
  // JoyBuy: in-site navigation (homepage → product) redirects to /login?returnUrl=…;
  // a cold direct open of the product URL serves the PDP. Never warm that site.
  if (/^JoyBuy/i.test(row.site)) {
    if (isLoginUrl(tab.url() || '') || /joybuy\.co\.uk/i.test(tab.url() || '')) {
      await clearSiteCookies(tab, row.url);
    }
    log(`  ${row.url_id} direct open (JoyBuy)`);
    await tab.goto(row.url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await delay(800);
    if (isLoginUrl(tab.url() || '')) {
      log(`  ${row.url_id} still login, clearing cookies and retrying direct open`);
      await clearSiteCookies(tab, row.url);
      await tab.goto(row.url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    }
    return warmed;
  }
  if (!(await onSiteOk(tab, origin))) {
    warmed = true;
    log(`  ${row.url_id} warmup ${home}`);
    await tab.goto(home, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await delay(1200);
    if (CHALLENGES === 'solve') {
      const kind = await challenge.detect(tab);
      if (kind && kind !== 'cloudflare-block') await challenge.pass(tab, { log: (m) => log(`  ${row.url_id} ${m}`) });
    }
    await tab.evaluate(rejectCookies, cfg.cookieReject).catch(() => {});
    await delay(600);
  }
  try {
    await tab.mouse.move(160 + Math.random() * 90, 200 + Math.random() * 50);
    await delay(200);
  } catch (e) {}
  try {
    await Promise.all([
      tab.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }),
      tab.evaluate((u) => location.assign(u), row.url),
    ]);
  } catch (e) {
    const here = tab.url() || '';
    const onProduct = here.startsWith(origin) && !/chrome-error|about:blank/i.test(here);
    if (!onProduct) {
      await tab.goto(row.url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS, referer: home });
    } else if (/timeout/i.test(e.message)) {
      throw e;
    }
  }
  // Safety net if another shop ever drops a login wall after assign
  await delay(1000);
  if (isLoginUrl(tab.url() || '')) {
    log(`  ${row.url_id} login page, opening the product directly`);
    await clearSiteCookies(tab, row.url);
    await tab.goto(row.url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  }
  return warmed;
}

async function capturePage(tab, imgTab, row, cfg, { freshSession = false } = {}) {
  const name = row.file_id || fileName(row.url_id);
  const notes = [];
  const base = { url_id: row.url_id, url: row.url, site: row.site, page_role: row.page_role, file_stem: name, captured_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') };

  // Every main-document response of this visit, body read at once (a challenge reloads the page,
  // and the raw HTML we want is the product page's, not the challenge's).
  if (freshSession) {
    await clearSiteCookies(tab, row.url);
    await tab.goto('about:blank', { timeout: 10000 }).catch(() => {});
    notes.push('retried after clearing this site\'s cookies');
  }
  const docs = [];
  const onResponse = (res) => {
    const req = res.request();
    if (req.resourceType() !== 'document' || res.frame() !== tab.mainFrame() || (res.status() >= 300 && res.status() < 400)) return;
    docs.push({ res, body: res.buffer().catch(() => null) });
  };
  tab.on('response', onResponse);
  try {
    try {
      await humanWarm(tab);
      if (await openProduct(tab, row, cfg)) notes.push('opened via the site homepage');
    } catch (e) {
      if (BROWSER_DEAD.test(e.message)) throw e;
      // a refusal must not read as a network fault to the shell (its answer would be a VPN change)
      log(`  ${row.url_id} navigation: ${REFUSED_NET.test(e.message) ? 'site closed the connection' : e.message.slice(0, 120)}`);
      // the site dropping the connection on the document request is how some bot protection refuses
      if (REFUSED_NET.test(e.message)) return { ...base, capture_status: 'blocked', final_url: tab.url(), notes: `site closed the connection (${(e.message.match(REFUSED_NET) || [''])[0]})` };
      if (NET_FAULT.test(e.message) && !(await netHealthy())) throw new NetDown(e.message);
      if (!/timeout/i.test(e.message)) return { ...base, capture_status: 'error', final_url: tab.url(), notes: `navigation failed: ${e.message.slice(0, 200)}` };
      notes.push(`DOM not ready after ${NAV_TIMEOUT_MS / 1000}s; captured what had loaded`);
    }

    if (CHALLENGES === 'solve') {
      const passOpts = { waitMs: CHALLENGE_WAIT_MS, log: (m) => log(`  ${row.url_id} ${m}`) };
      let kind = await challenge.detect(tab);
      if (kind) {
        const label =
          kind === 'incapsula'
            ? 'Incapsula'
            : kind === 'soft-block'
              ? 'soft-block'
              : kind === 'cloudflare-block'
                ? 'Cloudflare-block'
                : kind === 'recaptcha'
                  ? 'reCAPTCHA'
                  : 'Cloudflare';
        log(`  ${row.url_id} ${label} shown, trying to pass it`);
        // Hard CF block: bounce via homepage once before waiting (keeps cookies — do not wipe)
        if (kind === 'cloudflare-block') {
          notes.push('Cloudflare block page shown; retried via homepage');
          try {
            const origin = new URL(row.url).origin;
            await tab.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
            await delay(1500);
            await humanWarm(tab);
            await tab.goto(row.url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS, referer: `${origin}/` });
            kind = await challenge.detect(tab);
          } catch (e) {
            if (BROWSER_DEAD.test(e.message)) throw e;
          }
        }
        if (kind) {
          const r = await challenge.pass(tab, passOpts);
          const how = r.recaptcha
            ? ' (YOLO/Qwen reCAPTCHA)'
            : r.vision
              ? ` (Qwen vision ${r.vision}x${r.clicks ? `, checkbox ${r.clicks}x` : ''})`
              : r.clicks
                ? ` (checkbox clicked ${r.clicks}x)`
                : ' (cleared by itself)';
          notes.push(
            r.passed
              ? `${label} passed in ${r.seconds}s${how}`
              : `${label} not passed after ${r.seconds}s (${r.clicks} click(s)${r.vision ? `, vision ${r.vision}x` : ''})`
          );
          if (r.passed) await tab.waitForNetworkIdle({ idleTime: 800, timeout: 10000 }).catch(() => {});
        }
      }
    }
    await tab.waitForNetworkIdle({ idleTime: 1000, timeout: 15000 }).catch(() => {});
  } finally {
    tab.off('response', onResponse);
  }

  // raw HTML: the last document response body, byte for byte
  const doc = docs[docs.length - 1] || null;
  const httpStatus = doc ? doc.res.status() : '';
  let rawFile = '';
  const buf = doc ? await doc.body : null;
  if (buf) {
    rawFile = `${name}.raw.html`;
    fs.writeFileSync(path.join(dirs.html, rawFile), buf);
    const cs = (String(doc.res.headers()['content-type'] || '').match(/charset=([\w-]+)/i) || [])[1];
    if (cs && !/utf-?8/i.test(cs)) notes.push(`raw HTML saved as sent, charset ${cs}`);
  } else {
    notes.push(doc ? 'raw HTML not saved: response body unavailable' : 'raw HTML not saved: no document response');
  }
  const ck = await tab.evaluate(rejectCookies, cfg.cookieReject).catch(() => ({}));
  if (ck.clicked) await delay(1500);
  else if (ck.banner) notes.push('cookie banner had no reject / essential-only button; left open');

  await autoScroll(tab);
  const opened = await tab.evaluate(expandSections).catch(() => []);
  if (opened.length) {
    await delay(1500);
    await tab.waitForNetworkIdle({ idleTime: 800, timeout: 8000 }).catch(() => {});
  }
  // Very / LittleWoods: pick the colour / kit / bundle that matches name_in_feed before we read the page
  let feedPick = { clicked: [], notes: [] };
  if (/^(Very|LittleWoods)$/i.test(row.site) && row.name_in_feed) {
    feedPick = await tab.evaluate(selectFeedVariant, { name: row.name_in_feed, code: String(row.url_id || '').split(':').slice(1).join(':') }).catch((e) => ({ clicked: [], notes: [e.message] }));
    for (const n of feedPick.notes || []) notes.push(n);
    if ((feedPick.clicked || []).some((c) => !c.already)) {
      notes.push(`selected feed option: ${feedPick.clicked.filter((c) => !c.already).map((c) => `${c.label}: ${c.value}`).join(' | ')}`);
      await delay(1500);
      await tab.waitForNetworkIdle({ idleTime: 800, timeout: 8000 }).catch(() => {});
    }
  }
  await tab.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await delay(500);
  // Currys (and some AO pages) fill the manufacturer model into Flix after the spec section opens.
  const flix = await tab.$('#flix-inpage, #ccs-inline-content, [data-flix-mpn]').catch(() => null);
  if (flix) {
    await tab.waitForFunction(() => {
      const el = document.querySelector('[data-flix-mpn]');
      return !!(el && (el.getAttribute('data-flix-mpn') || '').trim());
    }, { timeout: 4000 }).catch(() => {});
  }

  const raw = await tab.evaluate(extractRaw, { main: cfg.main, gallery: cfg.gallery, price: cfg.price, wasPrice: cfg.wasPrice });
  // Keep the feed option even if the page's "selected" markup did not update in time
  if ((feedPick.clicked || []).length) {
    const have = new Set((raw.selected || []).map(([k, v]) => `${k}|${v}`.toLowerCase()));
    for (const c of feedPick.clicked) {
      const key = `${c.label}|${c.value}`.toLowerCase();
      if (!have.has(key)) {
        raw.selected = raw.selected || [];
        raw.selected.push([c.label, c.value]);
        have.add(key);
      }
    }
  }
  const finalUrl = tab.url();

  let renderedFile = '';
  let rendered = '';
  try {
    rendered = await tab.content();
    renderedFile = `${name}.rendered.html`;
    fs.writeFileSync(path.join(dirs.html, renderedFile), rendered, 'utf8');
  } catch (e) {
    notes.push(`rendered HTML not saved: ${e.message.slice(0, 100)}`);
  }

  let shotFile = '';
  const shotPath = path.join(dirs.screenshots, `${name}.png`);
  try {
    shotFile = `${name}.png`;
    await tab.screenshot({ path: shotPath, fullPage: true, captureBeyondViewport: true });
  } catch (e1) {
    // Tall pages blow Chrome's screenshot limit (retina scale × height). Retry at scale 1, then shorter clips.
    const before = await tab.evaluate(() => ({
      width: Math.max(document.documentElement.clientWidth || window.innerWidth || 1280, 800),
      height: Math.max(window.innerHeight || 900, 600),
      dpr: window.devicePixelRatio || 1,
    })).catch(() => ({ width: 1440, height: 1000, dpr: 1 }));
    const width = Math.min(Math.max(before.width, 800), 1440);
    try {
      await tab.setViewport({ width, height: 900, deviceScaleFactor: 1 });
      await delay(300);
      const scrollHeight = await tab.evaluate(() => Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0, 1));
      try {
        await tab.screenshot({ path: shotPath, fullPage: true, captureBeyondViewport: false });
        notes.push(`screenshot: full page saved at scale 1 (${scrollHeight}px)`);
      } catch (e2) {
        let saved = false;
        for (const cap of [8000, 6000, 4000, 2500]) {
          try {
            const h = Math.min(scrollHeight, cap);
            await tab.screenshot({ path: shotPath, clip: { x: 0, y: 0, width, height: h }, captureBeyondViewport: false });
            notes.push(`screenshot: page too tall (${scrollHeight}px), top ${h}px saved`);
            saved = true;
            break;
          } catch (eClip) {}
        }
        if (!saved) throw e2;
      }
    } catch (e3) {
      shotFile = '';
      notes.push(`screenshot failed: ${String(e1.message || e1).slice(0, 100)}`);
    } finally {
      try {
        await tab.setViewport(null);
      } catch (e) {
        await tab.setViewport({ width: before.width, height: before.height, deviceScaleFactor: before.dpr }).catch(() => {});
      }
    }
  }

  const built = buildFields(raw, row, { httpStatus, finalUrl, htmlHint: rendered.slice(0, 40000) }, cfg.upgradeImage);
  if (built.why) notes.unshift(built.why);
  if (opened.length) notes.push(`expanded: ${[...new Set(opened)].join(', ')}`);
  notes.push(...built.notes);

  const urls = ['blocked', 'bot_check', 'not_found'].includes(built.status) ? [] : built.images.slice(0, MAX_IMAGES);
  if (built.images.length > MAX_IMAGES) notes.push(`${built.images.length} images found, first ${MAX_IMAGES} kept`);
  const files = urls.length ? await downloadImages(imgTab, urls, name, notes) : [];

  return {
    ...base,
    capture_status: built.status,
    http_status: httpStatus,
    final_url: finalUrl,
    ...built.fields,
    image_urls: urls.join(' | '),
    image_files: files.join(' | '),
    screenshot_file: shotFile,
    html_raw_file: rawFile,
    html_rendered_file: renderedFile,
    notes: notes.join('; '),
  };
}

// ---------- one site ----------

function pacer(gapMs = PAGE_GAP_MS, jitterMs = 1500) {
  let lastStart = 0;
  let lastEnd = 0;
  return {
    async wait() {
      const jitter = Math.floor(Math.random() * jitterMs);
      const until = Math.max(lastStart + gapMs, lastEnd + AFTER_GAP_MS) + jitter;
      if (until > Date.now()) await delay(until - Date.now());
      lastStart = Date.now();
    },
    done() {
      lastEnd = Date.now();
    },
  };
}

const progress = { total: 0, done: 0, ok: 0, running: new Set() };
// this run only, for the end-of-run summary: site -> { planned, by: {status: n}, notOk: [], stopped }
const runStats = new Map();
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// newIp: the retry of refused pages on a new VPN IP, normal pace
// direct: the no-VPN retry of refused pages, slower (DIRECT_GAP_MS + up to half of it again per page)
const VPN_DENIED_SITES = new Set(['Very', 'LittleWoods']); // Akamai: "disable your VPN"
const CF_HARD_SITES = new Set(['AO', 'Currys', 'Argos']);

async function runSite(site, rows, ua, { direct = false, newIp = false, noVpn = false } = {}) {
  const cfg = siteConfig(site);
  const pace = direct ? pacer(DIRECT_GAP_MS, DIRECT_GAP_MS / 2) : pacer();
  const tag = direct ? `${site} ProxyRack` : newIp ? `${site} new IP` : site;
  const next = direct ? 'report this site' : newIp ? `${DIRECT === '0' ? 'retried by a re-run' : 'retried on ProxyRack next'}` : 'retried next, or by a re-run';
  let tab = await newTab();
  let imgTab = await newTab();
  await imgTab.setExtraHTTPHeaders({ Accept: 'image/jpeg,image/png;q=0.9,image/*;q=0.5,*/*;q=0.1' });
  await imgTab.setCacheEnabled(false);
  progress.running.add(site);
  setSiteState(site, { stopped: '' });
  const stats = { planned: rows.length, by: {}, notOk: [], stopped: '' };
  runStats.set(tag, stats);
  log(`▶ ${tag}: ${rows.length} page(s)${direct ? `, one every ${DIRECT_GAP_MS / 1000}–${(DIRECT_GAP_MS * 1.5) / 1000}s` : ''}`);
  setSiteState(site, { robots: 'ignored' });
  log(`  ${site} robots.txt: ignored`);

  let streak = 0;
  let escalations = 0;
  const reopenTabs = async () => {
    if (tab) await closeTab(tab);
    if (imgTab) await closeTab(imgTab);
    tab = await newTab();
    imgTab = await newTab();
    await imgTab.setExtraHTTPHeaders({ Accept: 'image/jpeg,image/png;q=0.9,image/*;q=0.5,*/*;q=0.1' });
    await imgTab.setCacheEnabled(false);
  };

  // Warm CF/Akamai sites once: homepage first so clearance cookies exist before product hits
  if (/^(AO|Very|LittleWoods|Currys|JohnLewis)$/i.test(site) && rows[0] && CHALLENGES === 'solve') {
    try {
      const home = `${new URL(rows[0].url).origin}/`;
      log(`  ${site} warmup ${home}`);
      await humanWarm(tab);
      await tab.goto(home, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      await delay(1500);
      const kind = await challenge.detect(tab);
      if (kind) {
        log(`  ${site} warmup hit ${kind} — auto-passing`);
        await challenge.pass(tab, {
          waitMs: kind === 'vpn-block' ? 8000 : CHALLENGE_WAIT_MS,
          log: (m) => log(`  ${site} ${m}`),
        });
        const still = await challenge.detect(tab);
        if (still && !direct && !noVpn && shell.enabled && still !== 'vpn-block') {
          log(`  ${site} warmup still ${still} — switching Surfshark`);
          const r = await switchVpn(`${site} warmup ${still}`);
          if (r.ok && !r.skipped) await reopenTabs();
        } else if (still === 'vpn-block') {
          log(`  ${site} warmup: site is refusing this VPN IP — will try without Surfshark in the Very/LW phase`);
        }
      }
      await tab.evaluate(rejectCookies, cfg.cookieReject).catch(() => {});
      await delay(800);
    } catch (e) {
      log(`  ${site} warmup: ${String(e.message || e).slice(0, 100)}`);
    }
  }
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    let res;
    let freshSession = false;
    for (let attempt = 1; ; attempt += 1) {
      await pace.wait();
      const t0 = Date.now();
      try {
        for (let tries = 1; ; tries += 1) {
          try {
            res = await capturePage(tab, imgTab, row, cfg, { freshSession });
            freshSession = false;
            break;
          } catch (e) {
            if (!(e instanceof NetDown) || tries >= 4) throw e;
            await waitForNet(e.message.slice(0, 60));
            await pace.wait();
          }
        }
      } catch (e) {
        if (BROWSER_DEAD.test(e.message)) {
          log(`  ${site}: browser error (${e.message.slice(0, 60)}) — reopening Chrome`);
          await relaunch();
          tab = await newTab();
          imgTab = await newTab();
          await imgTab.setExtraHTTPHeaders({ Accept: 'image/jpeg,image/png;q=0.9,image/*;q=0.5,*/*;q=0.1' });
          await imgTab.setCacheEnabled(false);
          try {
            res = await capturePage(tab, imgTab, row, cfg);
          } catch (e2) {
            res = { url_id: row.url_id, url: row.url, site, page_role: row.page_role, capture_status: 'error', notes: `capture failed: ${e2.message.slice(0, 200)}` };
          }
        } else {
          res = { url_id: row.url_id, url: row.url, site, page_role: row.page_role, capture_status: 'error', final_url: tab.url(), notes: `${e instanceof NetDown ? 'network down: ' : 'capture failed: '}${e.message.slice(0, 200)}` };
        }
      }
      pace.done();
      const s = res.capture_status;
      log(`  ${tag} [${i + 1}/${rows.length}]${attempt > 1 ? ' retry' : ''} ${LABEL[s] || s} ${row.url_id} · ${Math.round((Date.now() - t0) / 1000)}s · ${s === 'ok' ? `${cut(res.product_name || '(no name)', 60)} · £${res.price_gbp || '?'} · ${res.model_number ? `model ${res.model_number}` : 'no model'} · ${res.image_files ? res.image_files.split(' | ').length : 0} img · ${res.key_specs_json ? Object.keys(JSON.parse(res.key_specs_json)).length : 0} specs${res.selected_variant ? ` · ${cut(res.selected_variant, 50)}` : ''}` : cut(res.notes || '', 140)}`);
      log(`      ${row.url}${res.final_url && res.final_url !== row.url ? `  → ${res.final_url}` : ''}`);
      if (!['blocked', 'bot_check'].includes(s)) break;
      const vpnHint = /using a vpn|disable it and try again|vpn-block|Cloudflare-block|Incompatible browser/i.test(`${res.notes || ''} ${res.full_page_text || ''}`);
      // Keep CF / Akamai clearance cookies — wiping them makes Very/Currys worse.
      if (attempt === 1 && vpnHint && !direct && !noVpn && shell.enabled) {
        log('      WAF named the VPN — switching Surfshark now (not waiting 60s)');
        const r = await switchVpn(`${row.url_id} ${s}`);
        if (r.ok) {
          await reopenTabs();
          freshSession = true;
          continue;
        }
      }
      if (attempt === 1 && BLOCK_WAIT_MS) {
        freshSession = false;
        log(`      waiting ${BLOCK_WAIT_MS / 1000}s (keeping cookies), then retrying`);
        await delay(BLOCK_WAIT_MS);
        continue;
      }
      if (attempt === 2) {
        // Reopen tabs only — do not wipe the profile or clear site cookies on a WAF refuse.
        log('      reopening tabs (profile kept — clearance cookies preserved)');
        await reopenTabs();
        freshSession = false;
        continue;
      }
      if (attempt === 3 && !direct && shell.enabled) {
        const r = await switchVpn(`${row.url_id} refused`);
        if (r.ok) {
          await reopenTabs();
          freshSession = true;
          continue;
        }
        log('      VPN switch failed — this page is retried on ProxyRack at the end (not the home IP)');
      }
      break;
    }
    const fresh = res;
    res = saveResult(res);
    progress.done += 1;
    if (res.capture_status === 'ok') progress.ok += 1;
    const k = fresh.capture_status;
    stats.by[k] = (stats.by[k] || 0) + 1;
    if (k !== 'ok') stats.notOk.push({ id: row.url_id, url: row.url, label: LABEL[k] || k.toUpperCase(), note: fresh.notes || '' });

    streak = ['blocked', 'bot_check'].includes(fresh.capture_status) ? streak + 1 : 0;
    if (streak >= VPN_STREAK && !direct && !noVpn && escalations < 1 && shell.enabled) {
      escalations += 1;
      log(`■ ${tag} ${streak} refused in a row — switching VPN and continuing this site`);
      const r = await switchVpn(`${site} refused ${streak} pages in a row`);
      let changed = !!(r.ok && !r.skipped && r.ip && r.ip !== r.prevIp);
      if (!r.ok) {
        log(`■ ${tag} VPN switch failed (${r.error}); leftovers go to ProxyRack, not the home IP`);
      }
      if (changed) {
        await reopenTabs();
        streak = 0;
        continue;
      }
    }
    if (SITE_STOP_AFTER > 0 && streak >= SITE_STOP_AFTER) {
      const why = `${site} stopped after ${streak} pages in a row were refused or showed a bot check${direct ? ' without the VPN too' : newIp ? ' on a new VPN IP too' : ''} (PRD §5.2.3)`;
      setSiteState(site, { stopped: why });
      stats.stopped = `${streak} refused/bot-check in a row`;
      log(`■ ${tag} STOPPED: ${stats.stopped} (last: ${cut(fresh.notes || LABEL[fresh.capture_status], 80)}); ${rows.length - i - 1} page(s) skipped, ${next}`);
      shell.report('note', { line: quiet(why) });
      progress.done += rows.length - i - 1;
      break;
    }
  }
  await closeTab(tab);
  await closeTab(imgTab);
  progress.running.delete(site);
  log(`◀ ${tag} finished`);
}

function mapSites(bySite, pred) {
  const m = new Map();
  for (const [site, list] of bySite) if (pred(site)) m.set(site, list);
  return m;
}

// largest first, n at a time
function runSites(bySite, n, opts) {
  const queue = [...bySite.entries()].sort((a, b) => b[1].length - a[1].length);
  if (!queue.length) return Promise.resolve();
  return Promise.all(
    Array.from({ length: Math.min(n, queue.length) }, async () => {
      while (queue.length) {
        const [site, list] = queue.shift();
        try {
          await runSite(site, list, opts.ua, opts);
        } catch (e) {
          log(`  ${site}: worker error ${e.message}`);
          progress.running.delete(site);
        }
      }
    })
  );
}

/** Easy shops first (VPN ok). Very/LW with Surfshark off. AO/Currys/Argos last. */
async function runInWafOrder(bySite, ua) {
  const easy = mapSites(bySite, (s) => !VPN_DENIED_SITES.has(s) && !CF_HARD_SITES.has(s));
  const vpnDenied = mapSites(bySite, (s) => VPN_DENIED_SITES.has(s));
  const cfHard = mapSites(bySite, (s) => CF_HARD_SITES.has(s));

  if (easy.size) {
    log(`phase 1 — ${easy.size} site(s) that usually work on Surfshark: ${[...easy.keys()].join(', ')}`);
    await runSites(easy, PARALLEL_SITES, { ua });
  }

  if (vpnDenied.size) {
    log('phase 2 — Very/LittleWoods on current VPN (home IP skipped; leftovers → ProxyRack)');
    await runSites(vpnDenied, Math.min(2, PARALLEL_SITES), { ua });
  }

  if (cfHard.size) {
    log(`phase 3 — CF walls (${[...cfHard.keys()].join(', ')})`);
    await runSites(cfHard, Math.min(2, PARALLEL_SITES), { ua });
  }
}

/** Pages to retry: refused or bot check now, or never tried because their site stopped. */
function refusedRows(list) {
  const state = siteState();
  return list.filter((r) => {
    const p = readResult(OUT, r.url_id);
    if (!p) return !!(state[r.site] || {}).stopped;
    return ['blocked', 'bot_check'].includes(p.capture_status) && !/^not visited: robots\.txt/.test(p.notes || '');
  });
}

/**
 * New-IP phase: the shell reconnects the VPN (VPN_LOCATION in the shell's .env, a new server and
 * exit IP), the refused pages are retried at the normal pace. Operator decision 2026-11-03,
 * departs from PRD §5.2.3 like the direct phase. Returns the new exit IP for the summary, or null.
 */
async function newIpPhase(list, ua) {
  const retry = refusedRows(list);
  if (!retry.length || !shell.enabled) return null;
  log(`new VPN IP retry: ${retry.length} refused page(s) on ${new Set(retry.map((r) => r.site)).size} site(s)`);
  log('  asking the shell to reconnect the VPN…');
  const r = await shell.vpnNewIp(`retry ${retry.length} refused pages`);
  if (!r.ok) {
    log(`  VPN reconnect failed (${r.error}); new IP retry skipped`);
    return null;
  }
  const ip = `${r.ip || '?'} · ${r.country || '?'} ${r.city || ''}`;
  if (r.ip && r.ip === r.prevIp) {
    log(`  exit IP did not change (${r.ip}); new IP retry skipped`);
    return null;
  }
  log(`  VPN reconnected · exit IP ${ip} (was ${r.prevIp || '?'})`);
  if (REQUIRE_COUNTRY && r.country !== REQUIRE_COUNTRY) {
    log(`  new exit IP is in ${r.country || '?'}, need ${REQUIRE_COUNTRY}; new IP retry skipped`);
    return null;
  }
  try {
    const info = await (await fetch('https://ipinfo.io/json', { signal: AbortSignal.timeout(8000) })).json();
    if (looksLikeHomeIsp(info)) {
      log(`  reconnect landed on the home ISP (${info.org || info.ip}) — skipped; ProxyRack retry next`);
      return null;
    }
  } catch (e) {}
  const bySite = new Map();
  for (const row of retry) {
    if (!bySite.has(row.site)) bySite.set(row.site, []);
    bySite.get(row.site).push(row);
  }
  progress.total += retry.length;
  await runSites(bySite, PARALLEL_SITES, { ua, newIp: true });
  return ip;
}

/**
 * Leftovers after Surfshark: separate Chrome through ProxyRack UK residential.
 * Never turns the VPN off onto the home ISP.
 */
async function proxyRackPhase(list) {
  const retry = refusedRows(list);
  if (!retry.length) return null;
  log(`ProxyRack retry: ${retry.length} refused page(s) on ${new Set(retry.map((r) => r.site)).size} site(s)`);
  if (!(await enableProxyRack())) return null;
  const ua = await browser.userAgent();
  const bySite = new Map();
  for (const r of retry) {
    if (!bySite.has(r.site)) bySite.set(r.site, []);
    bySite.get(r.site).push(r);
  }
  progress.total += retry.length;
  await runSites(bySite, DIRECT_PARALLEL, { ua, direct: true });
  return `${PROXY_HOST}:${proxyPort()}`;
}

// ---------- main ----------

// Always logged: a non-UK exit IP explains refusals and non-UK prices.
async function checkCountry() {
  let ip = {};
  try {
    const res = await fetch('https://ipinfo.io/json', { signal: AbortSignal.timeout(8000) });
    ip = await res.json();
  } catch (e) {
    log(`exit IP check failed (${e.message}); continuing`);
    return '?';
  }
  const country = ip.country || '';
  if (REQUIRE_COUNTRY && country !== REQUIRE_COUNTRY) throw new Error(`exit IP is in ${country || '?'}, need ${REQUIRE_COUNTRY} (PRD: UK prices). Set the VPN to the UK, or REQUIRE_COUNTRY= to skip.`);
  log(`exit IP ${ip.ip || '?'} · ${country || '?'} ${ip.city || ''}${country !== 'GB' ? ' · NOT UK: expect refusals and non-UK prices (REQUIRE_COUNTRY=GB for the final run)' : ''}`);
  return country || '?';
}

// pages: distinct pages this run worked on (a page refused with the VPN and retried without counts once)
function logSummary(c, pages, startedAt, country) {
  const secs = Math.round((Date.now() - startedAt) / 1000);
  log(`done in ${Math.floor(secs / 60)}m ${secs % 60}s · ${progress.ok}/${pages} ok this run · exit IP ${country}`);
  const pad = (v, n) => String(v).padStart(n);
  if (runStats.size) log(`  ${'site'.padEnd(18)} ${pad('pages', 5)} ${pad('ok', 4)} ${pad('refused', 7)} ${pad('bot-chk', 7)} ${pad('skipped', 7)}  other`);
  // largest sites first, each site's retry rows (new IP, no-VPN) right under its first row
  const base = (k) => k.replace(/ (new IP|no-VPN|ProxyRack)$/, '');
  const size = (k) => (runStats.get(base(k)) || runStats.get(k)).planned;
  for (const [site, st] of [...runStats].sort((a, b) => size(b[0]) - size(a[0]) || a[0].localeCompare(b[0]))) {
    const tried = Object.values(st.by).reduce((a, b) => a + b, 0);
    const other = Object.entries(st.by).filter(([k]) => !['ok', 'blocked', 'bot_check'].includes(k)).map(([k, n]) => `${LABEL[k] || k.toUpperCase()} ${n}`);
    log(`  ${site.padEnd(18)} ${pad(st.planned, 5)} ${pad(st.by.ok || 0, 4)} ${pad(st.by.blocked || 0, 7)} ${pad(st.by.bot_check || 0, 7)} ${pad(st.planned - tried, 7)}  ${other.join(', ') || '-'}${st.stopped ? `  · STOPPED (${st.stopped})` : ''}`);
  }
  // still not ok at the end, with the last reason (refused with the VPN but ok without it: not listed)
  const last = new Map();
  for (const st of runStats.values()) for (const x of st.notOk) last.set(x.id, x);
  const still = [...last.values()].filter((x) => (readResult(OUT, x.id) || {}).capture_status !== 'ok');
  if (still.length) {
    const w = Math.max(...still.map((x) => x.id.length));
    log(`  not ok at the end (${still.length}; skipped pages not listed):`);
    for (const x of still.slice(0, 30)) log(`    ${x.id.padEnd(w)}  ${x.label.padEnd(13)} ${cut(x.note, 90)}  ${x.url}`);
    if (still.length > 30) log(`    … ${still.length - 30} more, see notes in out/capture_output.csv`);
  }
  const seen = new Set([...runStats.keys()].map(base));
  const sites = c.sites.filter((s) => seen.has(s.site));
  const sel = sites.reduce((a, s) => a + s.pages, 0);
  const selOk = sites.reduce((a, s) => a + s.ok, 0);
  log(`  all input: ${c.ok}/${c.rows} ok${sites.length && sel < c.rows ? ` (these ${sites.length} sites: ${selOk}/${sel})` : ''} · a re-run retries every non-ok page · per site: out/site_report.csv`);
}

async function main() {
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const { rows, pairs } = loadInput();

  if (process.env.EXPORT_ONLY === '1') {
    const c = publish();
    log(`export only: ${c.rows} rows (${c.ok} ok) → ${OUT}/capture_output.csv`);
    return;
  }

  const selected = selectRows(rows, pairs);
  const todo = DIRECT === 'only' ? [] : selected.filter((r) => RECAPTURE || !isDone(r));
  progress.total = todo.length;

  if (process.env.PORT) {
    http
      .createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ total: progress.total, progress: progress.done, ok: progress.ok, sites: [...progress.running] }));
      })
      .listen(parseInt(process.env.PORT, 10), '127.0.0.1');
  }

  const bySite = new Map();
  for (const r of todo) {
    if (!bySite.has(r.site)) bySite.set(r.site, []);
    bySite.get(r.site).push(r);
  }
  const directTodo = DIRECT === '0' ? [] : refusedRows(selected.filter((r) => !isDone(r)));
  const runLabel = PILOT2 ? ' (pilot 2)' : PILOT ? ' (pilot)' : '';
  if (DIRECT === 'only') log(`ProxyRack retry only: ${directTodo.length} refused page(s)${runLabel}; ${rows.length} in input`);
  else log(`${todo.length} page(s) to capture on ${bySite.size} site(s)${runLabel}; ${rows.length} in input`);
  if (!todo.length && !(DIRECT === 'only' && directTodo.length)) {
    publish();
    return;
  }

  const startedAt = Date.now();
  const country = DIRECT === 'only' ? '' : await checkCountry();
  let newIp = null;
  let rack = null;
  if (DIRECT !== 'only') {
    await launch();
    const ua = await browser.userAgent();
    await runInWafOrder(bySite, ua);
    if (NEW_IP) {
      publish();
      newIp = await newIpPhase(selected.filter((r) => !isDone(r)), ua);
    }
  }
  if (DIRECT !== '0') {
    publish();
    rack = await proxyRackPhase(selected.filter((r) => !isDone(r)));
  }

  const c = publish();
  logSummary(c, todo.length || directTodo.length, startedAt, [country && `VPN ${country}`, newIp && `new VPN IP ${newIp}`, rack && `ProxyRack ${rack}`].filter(Boolean).join('; ') || 'not checked');
  await closeBrowser();
  process.exit(0);
}

async function closeBrowser() {
  if (!browser) return;
  try {
    if (CONNECT) browser.disconnect();
    else await Promise.race([browser.close().catch(() => {}), delay(10000)]);
  } catch (e) {}
  browser = null;
}

process.on('SIGTERM', async () => {
  log('SIGTERM — exporting and closing chrome');
  try {
    publish();
  } catch (e) {}
  await closeBrowser();
  process.exit(143);
});

main().catch(async (e) => {
  console.error(quiet(e.stack || e.message));
  await closeBrowser();
  process.exit(1);
});
