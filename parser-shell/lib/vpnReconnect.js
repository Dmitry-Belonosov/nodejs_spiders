/**
 * Switch Surfshark to the next UK city (never Cyprus / other countries).
 * Uses Accessibility + HID clicks — Parser Shell / Cursor / Terminal must be
 * allowed in System Settings → Privacy & Security → Accessibility.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const { STORE_DIR, ROOT } = require('./paths');

const UK_CITIES = [
  'Glasgow',
  'Birmingham',
  'Edinburgh',
  'Bristol',
  'Leeds',
  'Liverpool',
  'Cardiff',
  'Newcastle',
  'Southampton',
  'Manchester',
  'London',
];

const STATE_FILE = path.join(STORE_DIR, 'vpn.json');
const CLICK_SRC = path.join(ROOT, 'scripts', 'hid-click.swift');
const CLICK_BIN = path.join(os.tmpdir(), 'parser-shell-hid-click');
const IP_ENDPOINTS = ['api.ipify.org', 'ifconfig.me', 'icanhazip.com'];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}

function writeState(patch) {
  const next = { ...readState(), ...patch };
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 2));
  return next;
}

function nextUkCity() {
  const last = String(readState().lastCity || '');
  let idx = UK_CITIES.indexOf(last);
  idx = idx === -1 ? 0 : (idx + 1) % UK_CITIES.length;
  const city = UK_CITIES[idx];
  writeState({ lastCity: city, updatedAt: new Date().toISOString() });
  return city;
}

function fetchPublicIp() {
  return new Promise((resolve) => {
    const tryHost = (i) => {
      if (i >= IP_ENDPOINTS.length) return resolve('');
      const req = https.get(
        { hostname: IP_ENDPOINTS[i], path: '/', timeout: 8000 },
        (res) => {
          let body = '';
          res.on('data', (c) => {
            body += c;
          });
          res.on('end', () => {
            const ip = String(body || '')
              .trim()
              .split(/\s+/)[0];
            if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || (ip && ip.includes(':'))) {
              resolve(ip);
            } else {
              tryHost(i + 1);
            }
          });
        }
      );
      req.on('error', () => tryHost(i + 1));
      req.on('timeout', () => {
        req.destroy();
        tryHost(i + 1);
      });
    };
    tryHost(0);
  });
}

async function osa(lines) {
  const args = [];
  for (const line of lines) {
    args.push('-e', line);
  }
  try {
    const { stdout } = await execFileAsync('/usr/bin/osascript', args, {
      timeout: 20000,
      maxBuffer: 1024 * 1024,
    });
    return String(stdout || '').trim();
  } catch (e) {
    const msg = e.stderr || e.message || String(e);
    if (/not authorised|not authorized|-1743/i.test(msg)) {
      throw new Error(
        'macOS blocked AppleScript. Allow Cursor (and Terminal/Node) in System Settings → Privacy & Security → Accessibility and Automation'
      );
    }
    throw new Error(msg.trim());
  }
}

async function ensureClickBin() {
  if (fs.existsSync(CLICK_BIN)) {
    try {
      const binStat = fs.statSync(CLICK_BIN);
      const srcStat = fs.statSync(CLICK_SRC);
      if (binStat.mtimeMs >= srcStat.mtimeMs) return CLICK_BIN;
    } catch (e) {
      /* rebuild */
    }
  }
  await execFileAsync('swiftc', ['-O', '-o', CLICK_BIN, CLICK_SRC], {
    timeout: 60000,
  });
  return CLICK_BIN;
}

async function hidClick(x, y) {
  const bin = await ensureClickBin();
  await execFileAsync(bin, [String(Math.round(x)), String(Math.round(y))], {
    timeout: 5000,
  });
}

async function surfsharkWindow() {
  await osa(['tell application "Surfshark" to activate']);
  await delay(350);
  const raw = await osa([
    'tell application "System Events"',
    'tell process "Surfshark"',
    'set frontmost to true',
    'set p to position of window 1',
    'set s to size of window 1',
    'return (item 1 of p as text) & "," & (item 2 of p as text) & "," & (item 1 of s as text) & "," & (item 2 of s as text)',
    'end tell',
    'end tell',
  ]);
  const parts = raw.split(',').map((n) => parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
    throw new Error(`could not read Surfshark window (${raw || 'empty'})`);
  }
  return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
}

async function typeText(text) {
  const escaped = String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  await osa([
    'tell application "System Events"',
    'keystroke "a" using command down',
    'delay 0.12',
    `keystroke "${escaped}"`,
    'end tell',
  ]);
}

/**
 * Rotate Surfshark to the next UK city and wait until the public IP changes.
 */
async function reconnectNextUkCity() {
  if (process.platform !== 'darwin') {
    throw new Error('Surfshark auto-reconnect is macOS only');
  }
  const fromIp = await fetchPublicIp();
  const city = nextUkCity();
  const win = await surfsharkWindow();

  await hidClick(win.x + 190, win.y + 72);
  await delay(250);
  await typeText(city);
  await delay(1500);
  await hidClick(win.x + 210, win.y + 168);
  await delay(700);
  await hidClick(win.x + 210, win.y + 185);
  await delay(1200);
  await osa(['tell application "Surfshark" to activate']);
  await delay(200);
  await osa(['tell application "System Events" to keystroke return']);

  for (let i = 0; i < 12; i += 1) {
    await delay(2000);
    const toIp = await fetchPublicIp();
    if (toIp && toIp !== fromIp) {
      return { city, fromIp, toIp };
    }
    if (i === 3 || i === 7) {
      await osa(['tell application "System Events" to keystroke return']);
    }
  }

  const toIp = await fetchPublicIp();
  if (toIp && toIp !== fromIp) return { city, fromIp, toIp };
  throw new Error(`IP did not change after switching to ${city} (still ${toIp || fromIp || 'unknown'})`);
}

/**
 * Same as reconnectNextUkCity, but shared across Parser Shell watchdog and
 * the spider so they cannot rotate Surfshark twice in one cooldown window.
 */
async function reconnectNextUkCityIfDue({ cooldownMs = 120000 } = {}) {
  const last = Date.parse(readState().lastReconnectAt || 0) || 0;
  if (last && Date.now() - last < cooldownMs) {
    const wait = Math.ceil((cooldownMs - (Date.now() - last)) / 1000);
    return { skipped: true, reason: `cooldown ${wait}s` };
  }
  writeState({ lastReconnectAt: new Date().toISOString() });
  const result = await reconnectNextUkCity();
  writeState({
    lastReconnectAt: new Date().toISOString(),
    lastCity: result.city,
    fromIp: result.fromIp,
    toIp: result.toIp,
  });
  return result;
}

module.exports = {
  UK_CITIES,
  nextUkCity,
  fetchPublicIp,
  reconnectNextUkCity,
  reconnectNextUkCityIfDue,
};
