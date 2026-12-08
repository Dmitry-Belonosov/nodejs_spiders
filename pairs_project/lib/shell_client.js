/**
 * Scraper Shell 2 client: event reporting, VPN changes, and (optional) YOLO+Qwen captcha.
 *
 *   SHELL_API  — always set by the shell (events, VPN)
 *   SHELL_URL  — set when shell captcha is on; enables YOLO+Qwen tile solving
 *
 * On a refusal the spider calls vpnNewIp itself (and vpnOff / vpnOn if reconnect fails).
 * It does not emit a "blocked" event (that would restart the crawl mid-recovery).
 *
 *   shell.report('note', { line: 'Very stopped after 3 refused pages' });
 *   await shell.vpnNewIp('retry refused pages')
 *   setRecaptchaTilePicker(shell.recaptchaPicker)  // when shell.captchaEnabled
 */
const fs = require('fs');

const SHELL_URL = (process.env.SHELL_API || process.env.SHELL_URL || '').replace(/\/$/, '');
const CAPTCHA_URL = (process.env.SHELL_URL || '').replace(/\/$/, '');
const SPIDER = process.env.SHELL_SPIDER || 'pairs_project';

function report(type, data = {}) {
  if (!SHELL_URL) return;
  fetch(`${SHELL_URL}/api/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, spider: SPIDER, ...data }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}

async function post(route, body, timeoutMs = 4 * 60 * 1000, base = SHELL_URL) {
  if (!base) return { ok: false, error: 'not started by the shell (no SHELL_API)' };
  try {
    const res = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spider: SPIDER, ...body }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return await res.json();
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** YOLO (COCO) + Qwen confirm via scraper-shell-2 /api/captcha/recaptcha */
async function recaptchaPicker(meta) {
  if (!CAPTCHA_URL) return [];
  try {
    const tiles = (meta.tilePaths || []).map((p) => fs.readFileSync(p).toString('base64'));
    const out = await post(
      '/api/captcha/recaptcha',
      {
        prompt: meta.prompt,
        round: meta.round,
        tab: meta.tab,
        recheck: !!(meta.recheck || meta.emptyOk),
        positions: meta.positions,
        tiles,
      },
      10 * 60 * 1000,
      CAPTCHA_URL
    );
    return Array.isArray(out.indices) ? out.indices : [];
  } catch (e) {
    console.error(`shell captcha failed: ${e.message}`);
    return [];
  }
}

const vpnNewIp = (reason) => post('/api/vpn/reconnect', { reason });
const vpnOff = (reason) => post('/api/vpn/disconnect', { reason });
const vpnOn = (reason = 'direct phase done') => post('/api/vpn/release', { reason });

module.exports = {
  enabled: !!SHELL_URL,
  captchaEnabled: !!CAPTCHA_URL,
  report,
  recaptchaPicker,
  vpnNewIp,
  vpnOff,
  vpnOn,
};
