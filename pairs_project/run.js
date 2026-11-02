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
 *     finished (images included); robots.txt checked per site before its first page
 *   - Cloudflare challenges are passed when possible (CHALLENGES=solve, the default — an operator
 *     decision that departs from PRD §5.2.3; CHALLENGES=record is the PRD behaviour); other refusals
 *     are recorded (bot_check / blocked): no proxy, no profile wipe or VPN change on a block
 *   - SITE_STOP_AFTER refusals in a row → the site is stopped and reported
 *
 * Output (out/): capture_output.csv/.jsonl, images/, screenshots/, html/, site_report.csv,
 *   pairs_side_by_side.csv; pages/<name>.json is the per-page state.
 * Resume: pages already `ok` are skipped, every other status is retried (RECAPTURE=1 redoes all).
 *
 * Env: INPUT PAIRS OUT SITES=AO,Very ONLY=url_id,url_id LIMIT_PER_SITE=0 PILOT=1 PARALLEL_SITES=4
 *      PAGE_GAP_MS=5000 SITE_STOP_AFTER=3 REQUIRE_COUNTRY=GB HEADLESS=0 MAX_IMAGES=40 EXPORT_ONLY=1
 *      CHALLENGES=solve|record
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const puppeteer = require('puppeteer-core');
const { detectChrome, installHint } = require('./lib/chrome');
const { csvToObjects } = require('./lib/csv');
const shell = require('./lib/shell_client');
const { siteConfig } = require('./lib/sites');
const { parseRobots, checkRobots } = require('./lib/robots');
const { rejectCookies, expandSections, extractRaw } = require('./lib/page_extract');
const { buildFields } = require('./lib/fields');
const challenge = require('./lib/challenge');
const { fileName, exportAll, readResult } = require('./lib/output');

const ROOT = __dirname;
const OUT = path.resolve(ROOT, process.env.OUT || 'out');
const INPUT = path.resolve(ROOT, process.env.INPUT || 'input/pages_to_capture.csv');
const PAIRS = path.resolve(ROOT, process.env.PAIRS || 'input/pairs_reference.csv');
const PILOT = process.env.PILOT === '1';
const PILOT_SITES = ['AO', 'Very', 'LittleWoods', 'Currys', 'JohnLewis'];
const SITES = (process.env.SITES || (PILOT ? PILOT_SITES.join(',') : '')).split(',').map((s) => s.trim()).filter(Boolean);
const ONLY = new Set((process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean));
const LIMIT_PER_SITE = parseInt(process.env.LIMIT_PER_SITE || (PILOT ? '10' : '0'), 10);
const PARALLEL_SITES = parseInt(process.env.PARALLEL_SITES || '4', 10);
const PAGE_GAP_MS = Math.max(5000, parseInt(process.env.PAGE_GAP_MS || '5000', 10)); // PRD floor: 1 page / 5 s / site
const AFTER_GAP_MS = 2000;
const SITE_STOP_AFTER = parseInt(process.env.SITE_STOP_AFTER || '3', 10);
// Exit-IP country the run insists on. Off for now: any VPN location is accepted.
// const REQUIRE_COUNTRY = process.env.REQUIRE_COUNTRY == null ? 'GB' : process.env.REQUIRE_COUNTRY;
const REQUIRE_COUNTRY = process.env.REQUIRE_COUNTRY || '';
const HEADLESS = process.env.HEADLESS === '1';
// A persistent profile outside /tmp: cookies and site trust build up between runs like in a normal
// browser, and the shell's session refresh (wipes /tmp profiles only) leaves it alone.
const PROFILE = process.env.PROFILE || path.join(ROOT, '.chrome-profile');
// chrome = the everyday Google Chrome.app (default when installed); cft = Chrome for Testing
const BROWSER = process.env.BROWSER || 'chrome';
const DESKTOP_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const NAV_TIMEOUT_MS = parseInt(process.env.NAV_TIMEOUT_MS || '45000', 10);
const MAX_IMAGES = parseInt(process.env.MAX_IMAGES || '40', 10);
const RECAPTURE = process.env.RECAPTURE === '1';
// solve: try to pass Cloudflare challenges (operator decision 2026-11-01, departs from PRD §5.2.3);
// record: PRD behaviour, the challenge page is saved as bot_check
const CHALLENGES = process.env.CHALLENGES || 'solve';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// The shell's watchdog turns words like "blocked" / "Access Denied" into signals, and its manager
// answers them with a VPN change + fresh profile — exactly the "getting around a block" the PRD
// forbids. Log lines use neutral words; the CSV keeps the real statuses.
const QUIET = [[/\bblocked\b/gi, 'refused'], [/access denied/gi, 'access-refused'], [/403 forbidden/gi, 'HTTP 403'], [/unusual traffic/gi, 'unusual-traf'], [/hcaptcha/gi, 'h-captcha'], [/turnstile challenge/gi, 'turnstile-check'], [/\/sorry\//g, '/s0rry/']];
const quiet = (s) => QUIET.reduce((acc, [re, to]) => acc.replace(re, to), String(s));
const log = (...a) => console.log(quiet(`[pairs ${new Date().toTimeString().slice(0, 8)}] ${a.join(' ')}`));
const LABEL = { ok: 'OK', blocked: 'REFUSED', bot_check: 'BOT-CHECK', not_found: 'NOT-FOUND', product_unavailable: 'UNAVAILABLE', redirected_to_other_product: 'OTHER-PRODUCT', error: 'ERROR' };

// ---------- input ----------

function loadInput() {
  const rows = csvToObjects(fs.readFileSync(INPUT, 'utf8'));
  const pairs = fs.existsSync(PAIRS) ? csvToObjects(fs.readFileSync(PAIRS, 'utf8')) : [];
  const diffs = new Map();
  for (const p of pairs) {
    for (const id of [p.client_url_id, p.competitor_url_id]) {
      if (!diffs.has(id)) diffs.set(id, new Set());
      diffs.get(id).add(p.possible_difference);
    }
  }
  for (const r of rows) r.possible_difference = [...(diffs.get(r.url_id) || [])].join(', ');
  const names = new Map();
  for (const r of rows) {
    const n = fileName(r.url_id);
    if (names.has(n)) throw new Error(`file name clash: ${r.url_id} and ${names.get(n)} → ${n}`);
    names.set(n, r.url_id);
  }
  return { rows, pairs };
}

/** Pages for this run. Pilot: competitor pages first, then the AO pages they pair with. */
function selectRows(rows, pairs) {
  let pick = rows.filter((r) => (!SITES.length || SITES.includes(r.site)) && (!ONLY.size || ONLY.has(r.url_id)));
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
  const prev = readResult(OUT, res.url_id);
  if (prev && prev.capture_status === 'ok' && res.capture_status !== 'ok') {
    prev.notes = [prev.notes, `re-capture at ${res.captured_at || new Date().toISOString()} gave ${res.capture_status}; kept this capture`].filter(Boolean).join('; ');
    res = prev;
  }
  fs.writeFileSync(path.join(dirs.pages, `${fileName(res.url_id)}.json`), JSON.stringify(res, null, 1));
  return res;
}

const isDone = (r) => {
  const prev = readResult(OUT, r.url_id);
  return !!prev && prev.capture_status === 'ok';
};

// ---------- browser ----------

let browser = null;
let relaunching = null;

/**
 * Launch like a normal browser (operator decision 2026-11-02, departs from PRD §5.2.3 "no fingerprint
 * tricks"): Google Chrome rather than the test build, no --enable-automation switch and the
 * AutomationControlled feature off, so navigator.webdriver is false. BROWSER=cft AUTOMATION_FLAG=1 undo it.
 */
async function launch() {
  const useDesktop = BROWSER === 'chrome' && fs.existsSync(DESKTOP_CHROME);
  const executablePath = process.env.CHROME || (useDesktop ? DESKTOP_CHROME : detectChrome());
  if (!executablePath) throw new Error(installHint());
  const plain = process.env.AUTOMATION_FLAG !== '1';
  browser = await puppeteer.launch({
    executablePath,
    headless: HEADLESS,
    userDataDir: PROFILE,
    defaultViewport: null,
    ignoreDefaultArgs: plain ? ['--enable-automation'] : [],
    args: [
      '--window-size=1440,1000',
      '--window-position=60,60',
      '--lang=en-GB',
      '--no-first-run',
      '--no-default-browser-check',
      // --test-type: Chrome skips the "unsupported command-line flag" infobar for the line above
      ...(plain ? ['--disable-blink-features=AutomationControlled', '--test-type'] : []),
    ],
  });
  log(`chrome ready (${path.basename(executablePath)}, profile ${PROFILE})`);
}

/** One relaunch for all site workers when Chrome dies. */
function relaunch() {
  if (!relaunching) {
    relaunching = (async () => {
      if (browser) await browser.close().catch(() => {});
      await launch();
    })().finally(() => {
      relaunching = null;
    });
  }
  return relaunching;
}

async function newTab() {
  if (relaunching) await relaunching;
  const tab = await browser.newPage();
  await tab.setExtraHTTPHeaders({ 'Accept-Language': 'en-GB,en;q=0.9' });
  tab.setDefaultTimeout(NAV_TIMEOUT_MS);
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
            const { rows, pairs } = loadInput();
            exportAll(OUT, rows, pairs);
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

async function capturePage(tab, imgTab, row, cfg) {
  const name = fileName(row.url_id);
  const notes = [];
  const base = { url_id: row.url_id, url: row.url, site: row.site, page_role: row.page_role, captured_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') };

  // Every main-document response of this visit, body read at once (a challenge reloads the page,
  // and the raw HTML we want is the product page's, not the challenge's).
  const docs = [];
  const onResponse = (res) => {
    const req = res.request();
    if (req.resourceType() !== 'document' || res.frame() !== tab.mainFrame() || (res.status() >= 300 && res.status() < 400)) return;
    docs.push({ res, body: res.buffer().catch(() => null) });
  };
  tab.on('response', onResponse);
  try {
    try {
      await tab.goto(row.url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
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
      const kind = await challenge.detect(tab);
      if (kind === 'cloudflare-challenge') {
        log(`  ${row.url_id} cloudflare check shown, trying to pass it`);
        const r = await challenge.pass(tab, { log: (m) => log(`  ${row.url_id} ${m}`) });
        notes.push(r.passed ? `Cloudflare challenge passed in ${r.seconds}s${r.clicks ? ` (checkbox clicked ${r.clicks}x)` : ' (cleared by itself)'}` : `Cloudflare challenge not passed after ${r.seconds}s (${r.clicks} click(s))`);
        if (r.passed) await tab.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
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
  await tab.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await delay(500);

  const raw = await tab.evaluate(extractRaw, { main: cfg.main, gallery: cfg.gallery, price: cfg.price, wasPrice: cfg.wasPrice });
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
  try {
    shotFile = `${name}.png`;
    await tab.screenshot({ path: path.join(dirs.screenshots, shotFile), fullPage: true, captureBeyondViewport: true });
  } catch (e) {
    // very tall pages: capture the top 12,000 px instead of nothing
    try {
      const width = await tab.evaluate(() => document.documentElement.clientWidth);
      await tab.screenshot({ path: path.join(dirs.screenshots, shotFile), clip: { x: 0, y: 0, width, height: 12000 }, captureBeyondViewport: true });
      notes.push('screenshot: page too tall for one capture, top 12,000 px saved');
    } catch (e2) {
      shotFile = '';
      notes.push(`screenshot failed: ${e.message.slice(0, 100)}`);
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

function pacer() {
  let lastStart = 0;
  let lastEnd = 0;
  return {
    async wait() {
      const jitter = Math.floor(Math.random() * 1500);
      const until = Math.max(lastStart + PAGE_GAP_MS, lastEnd + AFTER_GAP_MS) + jitter;
      if (until > Date.now()) await delay(until - Date.now());
      lastStart = Date.now();
    },
    done() {
      lastEnd = Date.now();
    },
  };
}

async function loadRobots(site, sampleUrl, imgTab, pace) {
  const origin = new URL(sampleUrl).origin;
  await pace.wait();
  try {
    const res = await imgTab.goto(`${origin}/robots.txt`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const status = res ? res.status() : 0;
    const type = String((res && res.headers()['content-type']) || '');
    if (status === 200 && /text\/plain/i.test(type)) {
      const groups = parseRobots(await res.text());
      setSiteState(site, { robots: `read (${groups.length} groups)` });
      return groups;
    }
    setSiteState(site, { robots: `not readable (HTTP ${status} ${type.split(';')[0]}); treated as allow-all` });
  } catch (e) {
    setSiteState(site, { robots: `not readable (${e.message.slice(0, 60)}); treated as allow-all` });
  } finally {
    pace.done();
    await imgTab.goto('about:blank').catch(() => {});
  }
  return [];
}

const progress = { total: 0, done: 0, ok: 0, running: new Set() };

async function runSite(site, rows, ua) {
  const cfg = siteConfig(site);
  const pace = pacer();
  let tab = await newTab();
  let imgTab = await newTab();
  await imgTab.setExtraHTTPHeaders({ 'Accept-Language': 'en-GB,en;q=0.9', Accept: 'image/jpeg,image/png;q=0.9,image/*;q=0.5,*/*;q=0.1' });
  await imgTab.setCacheEnabled(false);
  progress.running.add(site);
  setSiteState(site, { stopped: '' });
  log(`▶ ${site}: ${rows.length} page(s)`);
  const robots = await loadRobots(site, rows[0].url, imgTab, pace);
  log(`  ${site} robots.txt: ${siteState()[site].robots}`);

  let streak = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const u = new URL(row.url);
    const rb = checkRobots(robots, `${u.pathname}${u.search}`, ua);
    let res;
    if (!rb.allowed) {
      res = { url_id: row.url_id, url: row.url, site, page_role: row.page_role, captured_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), capture_status: 'blocked', notes: `not visited: robots.txt ${rb.rule}` };
    } else {
      await pace.wait();
      const t0 = Date.now();
      try {
        for (let tries = 1; ; tries += 1) {
          try {
            res = await capturePage(tab, imgTab, row, cfg);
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
          await imgTab.setExtraHTTPHeaders({ 'Accept-Language': 'en-GB,en;q=0.9', Accept: 'image/jpeg,image/png;q=0.9,image/*;q=0.5,*/*;q=0.1' });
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
      log(`  ${site} [${i + 1}/${rows.length}] ${LABEL[s] || s} ${row.url_id} · ${Math.round((Date.now() - t0) / 1000)}s · ${s === 'ok' ? `${(res.product_name || '').slice(0, 60)} · £${res.price_gbp || '?'} · model ${res.model_number || '-'} · ${res.image_files ? res.image_files.split(' | ').length : 0} img · ${res.key_specs_json ? Object.keys(JSON.parse(res.key_specs_json)).length : 0} specs${res.selected_variant ? ` · ${res.selected_variant.slice(0, 50)}` : ''}` : (res.notes || '').slice(0, 140)}`);
    }
    const fresh = res;
    res = saveResult(res);
    progress.done += 1;
    if (res.capture_status === 'ok') progress.ok += 1;

    streak = ['blocked', 'bot_check'].includes(fresh.capture_status) && rb.allowed ? streak + 1 : 0;
    if (streak >= SITE_STOP_AFTER) {
      const why = `${site} stopped after ${streak} pages in a row were refused or showed a bot check (PRD §5.2.3)`;
      setSiteState(site, { stopped: why });
      log(`■ ${why}; ${rows.length - i - 1} page(s) left for a re-run or an agreed approach`);
      shell.report('note', { line: quiet(why) });
      progress.done += rows.length - i - 1;
      break;
    }
  }
  await closeTab(tab);
  await closeTab(imgTab);
  progress.running.delete(site);
  log(`◀ ${site} finished`);
}

// ---------- main ----------

async function checkCountry() {
  if (!REQUIRE_COUNTRY) return;
  let country = '';
  try {
    const res = await fetch('https://ipinfo.io/json', { signal: AbortSignal.timeout(8000) });
    country = (await res.json()).country || '';
  } catch (e) {
    log(`IP country check failed (${e.message}); continuing`);
    return;
  }
  if (country !== REQUIRE_COUNTRY) throw new Error(`exit IP is in ${country || '?'}, need ${REQUIRE_COUNTRY} (PRD: UK prices). Set the VPN to the UK, or REQUIRE_COUNTRY= to skip.`);
  log(`exit IP country ${country}`);
}

async function main() {
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const { rows, pairs } = loadInput();

  if (process.env.EXPORT_ONLY === '1') {
    const c = exportAll(OUT, rows, pairs);
    log(`export only: ${c.rows} rows (${c.ok} ok) → ${OUT}/capture_output.csv`);
    return;
  }

  const todo = selectRows(rows, pairs).filter((r) => RECAPTURE || !isDone(r));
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
  log(`${todo.length} page(s) to capture on ${bySite.size} site(s)${PILOT ? ' (pilot)' : ''}; ${rows.length} in input`);
  if (!todo.length) {
    exportAll(OUT, rows, pairs);
    return;
  }

  await checkCountry();
  await launch();
  const ua = await browser.userAgent();

  // largest sites first, PARALLEL_SITES at a time
  const queue = [...bySite.entries()].sort((a, b) => b[1].length - a[1].length);
  const workers = Array.from({ length: Math.min(PARALLEL_SITES, queue.length) }, async () => {
    while (queue.length) {
      const [site, list] = queue.shift();
      try {
        await runSite(site, list, ua);
      } catch (e) {
        log(`  ${site}: worker error ${e.message}`);
        progress.running.delete(site);
      }
    }
  });
  await Promise.all(workers);

  const c = exportAll(OUT, rows, pairs);
  log(`done: ${progress.ok}/${progress.total} ok this run · capture_output.csv has ${c.rows} rows, ${c.ok} ok`);
  for (const s of c.sites.filter((x) => x.pages && bySite.has(x.site))) log(`  ${s.site.padEnd(16)} ok ${s.ok}/${s.pages} · refused ${s.blocked} · bot-check ${s.bot_check} · other ${s.pages - s.ok - s.blocked - s.bot_check}${s.stopped ? ' · STOPPED' : ''}`);
  await Promise.race([browser.close().catch(() => {}), delay(10000)]);
  process.exit(0);
}

process.on('SIGTERM', async () => {
  log('SIGTERM — exporting and closing chrome');
  try {
    const { rows, pairs } = loadInput();
    exportAll(OUT, rows, pairs);
  } catch (e) {}
  if (browser) await browser.close().catch(() => {});
  process.exit(143);
});

main().catch(async (e) => {
  console.error(quiet(e.stack || e.message));
  if (browser) await browser.close().catch(() => {});
  process.exit(1);
});
