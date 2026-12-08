/**
 * Vision-assisted challenge clicks using the local Qwen VL model (Ollama).
 *
 * Cloudflare Turnstile / "Verify you are human" is usually a checkbox or button —
 * not a reCAPTCHA image grid. YOLO (shell captcha) is for Google image tiles;
 * here Qwen looks at a page screenshot and returns a click point.
 *
 *   LLM_CHALLENGE=1          enable (default on when Ollama is up)
 *   LLM_MODEL=qwen2.5vl:7b
 */
const fs = require('fs');
const path = require('path');
const ollama = require('./ollama');

const ENABLED = !['0', 'false', 'no', 'off'].includes(String(process.env.LLM_CHALLENGE || '1').toLowerCase());
const DUMP = process.env.CHALLENGE_DUMP || path.join(require('os').tmpdir(), 'pairs-challenge');

const CLICK_SCHEMA = {
  type: 'object',
  properties: {
    found: { type: 'boolean' },
    kind: { type: 'string' },
    x: { type: 'number' },
    y: { type: 'number' },
    note: { type: 'string' },
  },
  required: ['found'],
};

async function locateClick(tab, { log = () => {}, hint = '' } = {}) {
  if (!ENABLED) return null;
  const st = await ollama.status();
  if (!st.up || !st.modelInstalled) {
    log(`vision: ollama ${st.up ? `missing model ${st.model}` : 'down'} — skip`);
    return null;
  }
  fs.mkdirSync(DUMP, { recursive: true });
  const shotPath = path.join(DUMP, `challenge-${Date.now()}.png`);
  await tab.screenshot({ path: shotPath, type: 'png' });
  const b64 = fs.readFileSync(shotPath).toString('base64');
  const { width, height } = await tab.evaluate(() => ({
    width: window.innerWidth || document.documentElement.clientWidth,
    height: window.innerHeight || document.documentElement.clientHeight,
  }));

  const prompt =
    'This is a screenshot of a browser product/challenge page. ' +
    'Find the interactive control a human must click to continue: ' +
    'Cloudflare Turnstile checkbox, "Verify you are human", "I am human", "Continue", "Submit", or similar. ' +
    (hint ? `Context: ${hint}. ` : '') +
    'Return JSON: found (bool), kind (short label), x and y as percentages 0–100 of the image ' +
    '(0,0 = top-left). If nothing clickable is visible (hard block / blank 403), found=false.';

  let out;
  try {
    out = await ollama.chatJson({
      prompt,
      images: [b64],
      format: CLICK_SCHEMA,
      numPredict: 80,
      timeoutMs: 90000,
    });
  } catch (e) {
    log(`vision: locate failed (${e.message.slice(0, 100)})`);
    return null;
  }
  if (!out || !out.found || out.x == null || out.y == null) {
    log(`vision: no click target (${out && out.note ? out.note : 'not found'})`);
    return null;
  }
  const x = Math.max(0, Math.min(100, Number(out.x))) / 100 * width;
  const y = Math.max(0, Math.min(100, Number(out.y))) / 100 * height;
  log(`vision: click ${out.kind || 'control'} at ${Math.round(x)},${Math.round(y)} (${ollama.MODEL})`);
  return { x, y, kind: out.kind || 'control', shotPath };
}

async function clickLocated(tab, point, { log = () => {} } = {}) {
  if (!point) return false;
  try {
    await tab.mouse.move(point.x - 40, point.y - 20, { steps: 6 });
    await tab.mouse.move(point.x, point.y, { steps: 10 });
    await new Promise((r) => setTimeout(r, 80 + Math.random() * 120));
    await tab.mouse.down();
    await new Promise((r) => setTimeout(r, 40 + Math.random() * 60));
    await tab.mouse.up();
    log(`vision: clicked ${point.kind}`);
    return true;
  } catch (e) {
    log(`vision: click failed (${e.message.slice(0, 80)})`);
    return false;
  }
}

/** Screenshot → Qwen → click. → { clicked, kind } */
async function visionClick(tab, opts = {}) {
  const point = await locateClick(tab, opts);
  if (!point) return { clicked: false };
  const ok = await clickLocated(tab, point, opts);
  return { clicked: ok, kind: point.kind };
}

module.exports = { locateClick, clickLocated, visionClick, ENABLED };
