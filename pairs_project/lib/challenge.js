/**
 * Cloudflare challenge pages ("Just a moment…", Turnstile "Verify you are human").
 *
 * NOTE: solving these departs from PRD §5.2.3 ("no CAPTCHA solving"). Decided by the
 * operator on 2026-11-01; CHALLENGES=record restores the PRD behaviour. Every page that
 * needed it says so in `notes`.
 *
 *   detect(tab)          → '' | 'cloudflare-challenge' | 'cloudflare-block'
 *   pass(tab, log)       → { passed, clicks, seconds }
 *
 * Passing = waiting for the interstitial to clear, clicking the Turnstile checkbox when one
 * is shown. Nothing else: no fingerprint changes, no proxy/IP change.
 */
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

async function detect(tab) {
  return tab
    .evaluate(() => {
      const t = document.title || '';
      const challenge =
        /just a moment|checking your browser|verify you are human|one more step/i.test(t) ||
        !!document.querySelector('#challenge-form, #challenge-running, #challenge-stage, #cf-challenge-running, .cf-turnstile-wrapper, form[action*="__cf_chl"]');
      if (challenge) return 'cloudflare-challenge';
      if (/attention required.*cloudflare|access denied.*cloudflare/i.test(t) || document.querySelector('#cf-error-details, .cf-error-overview')) return 'cloudflare-block';
      return '';
    })
    .catch(() => '');
}

/** Turnstile lives in a cross-origin iframe (often in a closed shadow root): click its checkbox by position. */
async function clickTurnstile(tab) {
  const frame = tab.frames().find((f) => /challenges\.cloudflare\.com/.test(f.url()));
  let box = null;
  if (frame) {
    const el = await frame.frameElement().catch(() => null);
    box = el ? await el.boundingBox().catch(() => null) : null;
  }
  if (!box) {
    // fallback: the visible widget container on the challenge page
    box = await tab
      .evaluate(() => {
        const el = document.querySelector('.cf-turnstile, .cf-turnstile-wrapper, #turnstile-wrapper, [id^="cf-chl-widget"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
      })
      .catch(() => null);
  }
  if (!box || box.width < 20) return false;
  const x = box.x + Math.min(30, box.width / 2) + rand(-4, 4);
  const y = box.y + box.height / 2 + rand(-4, 4);
  await tab.mouse.move(x - rand(80, 160), y - rand(20, 60));
  await tab.mouse.move(x, y, { steps: Math.round(rand(8, 16)) });
  await delay(rand(150, 400));
  await tab.mouse.click(x, y, { delay: Math.round(rand(60, 140)) });
  return true;
}

/** Wait for the challenge to clear; click the checkbox when one appears (at most `maxClicks`). */
async function pass(tab, { waitMs = 45000, maxClicks = 3, log = () => {} } = {}) {
  const t0 = Date.now();
  let clicks = 0;
  let lastClick = 0;
  while (Date.now() - t0 < waitMs) {
    await delay(1500);
    const kind = await detect(tab);
    if (!kind) return { passed: true, clicks, seconds: Math.round((Date.now() - t0) / 1000) };
    if (kind === 'cloudflare-block') break; // a block page has nothing to solve
    // give the automatic check a few seconds before touching anything
    if (Date.now() - t0 > 4000 && clicks < maxClicks && Date.now() - lastClick > 8000) {
      if (await clickTurnstile(tab)) {
        clicks += 1;
        lastClick = Date.now();
        log(`cloudflare check: clicked the checkbox (${clicks})`);
      }
    }
  }
  return { passed: false, clicks, seconds: Math.round((Date.now() - t0) / 1000) };
}

module.exports = { detect, pass };
