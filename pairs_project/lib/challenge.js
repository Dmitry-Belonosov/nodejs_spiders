/**
 * Challenge pages: Cloudflare Turnstile ("Just a moment…"), Imperva/Incapsula,
 * soft 403 / WAF interstitials, and hard CF block pages.
 *
 * Modes (CHALLENGES env, handled by the caller):
 *   solve   — auto-click Turnstile + Qwen vision click, short wait (default)
 *   record  — do not try; save as bot_check
 *
 * Vision:
 *   - Cloudflare Turnstile / soft 403: lib/challenge_vision.js (Qwen screenshot → click)
 *   - Google reCAPTCHA image grids: lib/recaptcha.js + YOLO (shell SHELL_URL) or local Qwen tiles
 *
 *   detect(tab)  → '' | 'recaptcha' | 'cloudflare-challenge' | 'cloudflare-block' | 'incapsula' | 'soft-block'
 *   pass(tab, …) → { passed, clicks, seconds, vision, recaptcha }
 */
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const vision = require('./challenge_vision');
const recaptcha = require('./recaptcha');

async function detect(tab) {
  if (await recaptcha.pageLooksLikeRecaptcha(tab)) return 'recaptcha';
  return tab
    .evaluate(() => {
      const t = document.title || '';
      const body = ((document.body && document.body.innerText) || '').slice(0, 4000);
      const html = (document.documentElement && document.documentElement.innerHTML) || '';
      if (document.querySelector('iframe[src*="_Incapsula_Resource"]') || /Incapsula incident ID|Request unsuccessful/i.test(body)) return 'incapsula';
      const challenge =
        /just a moment|checking your browser|verify you are human|one more step|enable javascript and cookies/i.test(t) ||
        /just a moment|checking your browser|verify you are human/i.test(body.slice(0, 500)) ||
        !!document.querySelector('#challenge-form, #challenge-running, #challenge-stage, #cf-challenge-running, .cf-turnstile-wrapper, form[action*="__cf_chl"], [name="cf-turnstile-response"]') ||
        /challenge-platform|cf-browser-verification|__cf_chl/i.test(html.slice(0, 8000));
      if (challenge) return 'cloudflare-challenge';
      if (
        /attention required.*cloudflare|access denied.*cloudflare|sorry, you have been blocked|you have been blocked/i.test(`${t} ${body}`) ||
        document.querySelector('#cf-error-details, .cf-error-overview')
      ) {
        return 'cloudflare-block';
      }
      if (/using a vpn|disable it and try again/i.test(`${t} ${body}`)) return 'vpn-block';
      // Soft 403 / WAF interstitial (Very / LittleWoods often return a short Access Denied body)
      if (
        (/access refused|request unsuccessful|pardon our interruption|errors\.edgesuite\.net|access denied|http error 403|403 forbidden/i.test(`${t} ${body}`) &&
          body.length < 3500) ||
        (/^403\b|access denied/i.test(t) && body.length < 3500)
      ) {
        return 'soft-block';
      }
      return '';
    })
    .catch(() => '');
}

/** Turnstile lives in a cross-origin iframe (often in a closed shadow root). Checkbox is the left edge of the bar. */
async function clickTurnstile(tab) {
  const frame = tab.frames().find((f) => /challenges\.cloudflare\.com/.test(f.url()));
  let el = null;
  let box = null;
  if (frame) {
    el = await frame.frameElement().catch(() => null);
    box = el ? await el.boundingBox().catch(() => null) : null;
  }
  if (!box) {
    box = await tab
      .evaluate(() => {
        const node = document.querySelector('.cf-turnstile, .cf-turnstile-wrapper, #turnstile-wrapper, [id^="cf-chl-widget"]');
        if (!node) return null;
        const r = node.getBoundingClientRect();
        return r.width ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
      })
      .catch(() => null);
  }
  if (!box || box.width < 20) return false;
  const ox = Math.min(28, Math.max(20, box.width * 0.1));
  const oy = box.height / 2;
  if (el) {
    try {
      await el.click({ offset: { x: ox, y: oy }, delay: 45 });
      return true;
    } catch (e) {}
  }
  const x = box.x + ox + rand(-3, 3);
  const y = box.y + oy + rand(-3, 3);
  await tab.mouse.move(x - rand(80, 160), y - rand(20, 60));
  await tab.mouse.move(x, y, { steps: Math.round(rand(8, 16)) });
  await delay(rand(60, 140));
  await tab.mouse.down();
  await delay(rand(40, 90));
  await tab.mouse.up();
  return true;
}

/**
 * Wait for the challenge to clear (auto Turnstile / Qwen / reCAPTCHA only — no human wait).
 */
async function pass(tab, { waitMs = 75000, maxClicks = 4, log = () => {} } = {}) {
  const t0 = Date.now();
  let clicks = 0;
  let lastClick = 0;
  let softReload = 0;
  let visionTries = 0;
  let visionHits = 0;
  let recaptchaTried = false;
  let recaptchaOk = false;
  const deadline = () => t0 + waitMs;

  while (Date.now() < deadline()) {
    await delay(1500);
    const kind = await detect(tab);
    if (!kind) {
      return {
        passed: true,
        clicks,
        seconds: Math.round((Date.now() - t0) / 1000),
        vision: visionHits,
        recaptcha: recaptchaOk,
      };
    }

    if (kind === 'incapsula') continue; // interstitial reloads itself
    if (kind === 'cloudflare-block') break; // hard block — no clickable check

    // Google reCAPTCHA image grid → YOLO (shell) or local Qwen tile picker
    if (kind === 'recaptcha' && !recaptchaTried) {
      recaptchaTried = true;
      log('reCAPTCHA shown — solving with YOLO/Qwen');
      const left = Math.max(30000, deadline() - Date.now());
      recaptchaOk = await recaptcha.solveRecaptchaIfPresent(tab, { log, timeout: left });
      if (recaptchaOk || !(await detect(tab))) {
        return {
          passed: true,
          clicks,
          seconds: Math.round((Date.now() - t0) / 1000),
          vision: visionHits,
          recaptcha: true,
        };
      }
      continue;
    }

    if (kind === 'soft-block' && softReload < 1 && Date.now() - t0 > 4000) {
      softReload += 1;
      log('soft block page, reloading once');
      await tab.reload({ waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      continue;
    }

    // Auto-click Turnstile
    if (kind === 'cloudflare-challenge' && Date.now() - t0 > 4000 && clicks < maxClicks && Date.now() - lastClick > 8000) {
      if (await clickTurnstile(tab)) {
        clicks += 1;
        lastClick = Date.now();
        log(`cloudflare check: clicked the checkbox (${clicks})`);
        continue;
      }
    }

    // Qwen VL: screenshot → find checkbox / Verify / Continue → click
    if (
      vision.ENABLED &&
      visionTries < 2 &&
      Date.now() - t0 > 8000 &&
      Date.now() - lastClick > 10000 &&
      (kind === 'cloudflare-challenge' || kind === 'soft-block')
    ) {
      visionTries += 1;
      const v = await vision.visionClick(tab, {
        log,
        hint: kind === 'soft-block' ? 'Access Denied / 403 interstitial' : 'Cloudflare or bot check',
      });
      if (v.clicked) {
        visionHits += 1;
        lastClick = Date.now();
        await delay(2500);
        continue;
      }
    }
  }
  return {
    passed: false,
    clicks,
    seconds: Math.round((Date.now() - t0) / 1000),
    vision: visionHits,
    recaptcha: recaptchaOk,
  };
}

module.exports = { detect, pass };
