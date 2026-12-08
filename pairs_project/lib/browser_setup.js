/**
 * Make each tab look like everyday Chrome: matching Client Hints, no webdriver flag,
 * and a real en-GB Accept-Language. Used before every navigation.
 *
 * CONNECT / headed + desktop Chrome already remove most automation tells; this closes the rest.
 */
const fs = require('fs');
const { execFileSync } = require('child_process');

function chromeMajor(executablePath) {
  try {
    const out = execFileSync(executablePath, ['--version'], { encoding: 'utf8', timeout: 5000 });
    const m = String(out).match(/(\d+)\.\d+\.\d+/);
    if (m) return m[1];
  } catch (e) {}
  try {
    // macOS Info.plist fallback
    const plist = executablePath.replace(/\/Contents\/MacOS\/[^/]+$/, '/Contents/Info.plist');
    if (fs.existsSync(plist)) {
      const t = fs.readFileSync(plist, 'utf8');
      const m = t.match(/<key>CFBundleShortVersionString<\/key>\s*<string>(\d+)/);
      if (m) return m[1];
    }
  } catch (e) {}
  return '157';
}

function clientHints(major, platform = 'macOS') {
  return {
    'Accept-Language': 'en-GB,en;q=0.9',
    'sec-ch-ua': `"Google Chrome";v="${major}", "Chromium";v="${major}", "Not_A Brand";v="24"`,
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': `"${platform}"`,
  };
}

/** Strip HeadlessChrome from the UA Puppeteer reports in headless mode. */
function normalUa(ua) {
  return String(ua || '')
    .replace(/HeadlessChrome/g, 'Chrome')
    .replace(/\s+Edg\/[\d.]+/i, '');
}

/**
 * Stealth patches applied before any page script runs.
 * Keeps navigator.webdriver false and fills the usual Chrome surface bots probe.
 */
function stealthSource() {
  return `(() => {
    try {
      Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => undefined, configurable: true });
    } catch (e) {}
    if (!window.chrome) window.chrome = {};
    if (!window.chrome.runtime) window.chrome.runtime = { connect: () => ({}), sendMessage: () => {} };
    try {
      Object.defineProperty(navigator, 'languages', { get: () => ['en-GB', 'en'], configurable: true });
      Object.defineProperty(navigator, 'plugins', {
        get: () => [{ name: 'PDF Viewer' }, { name: 'Chrome PDF Viewer' }, { name: 'Chromium PDF Viewer' }],
        configurable: true,
      });
    } catch (e) {}
    const orig = Permissions.prototype.query;
    Permissions.prototype.query = function (params) {
      if (params && params.name === 'notifications') return Promise.resolve({ state: Notification.permission });
      return orig.apply(this, arguments);
    };
  })();`;
}

/**
 * Apply UA + Client Hints + stealth to a tab. `ua` should already be non-headless.
 * → void
 */
async function prepareTab(tab, { ua, major, platform = 'macOS' } = {}) {
  const hints = clientHints(major || '157', platform);
  if (ua) await tab.setUserAgent(normalUa(ua), hints).catch(() => tab.setUserAgent(normalUa(ua)));
  await tab.setExtraHTTPHeaders({
    'Accept-Language': hints['Accept-Language'],
    'Upgrade-Insecure-Requests': '1',
  }).catch(() => {});
  await tab.evaluateOnNewDocument(stealthSource()).catch(() => {});
}

/** Light human noise before a navigation (mouse + short pause). */
async function humanWarm(tab) {
  try {
    const { width, height } = await tab.evaluate(() => ({
      width: window.innerWidth || 1440,
      height: window.innerHeight || 900,
    }));
    await tab.mouse.move(80 + Math.random() * 120, 120 + Math.random() * 80);
    await tab.mouse.move(width * (0.3 + Math.random() * 0.4), height * (0.25 + Math.random() * 0.3), {
      steps: 8 + Math.floor(Math.random() * 10),
    });
  } catch (e) {}
  await new Promise((r) => setTimeout(r, 200 + Math.random() * 400));
}

module.exports = { chromeMajor, clientHints, normalUa, prepareTab, humanWarm, stealthSource };
