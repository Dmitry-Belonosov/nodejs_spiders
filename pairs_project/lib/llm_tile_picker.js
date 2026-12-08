/**
 * reCAPTCHA tile picker via local Qwen VL (Ollama).
 * Prefer the shell picker when SHELL_URL is set — that uses YOLO + Qwen.
 *
 *   LLM_CAPTCHA=1 (default on)
 *   LLM_CAPTCHA_MODEL / LLM_MODEL=qwen2.5vl:7b
 *   LLM_CAPTCHA_ROUNDS=2
 */
const fs = require('fs');
const ollama = require('./ollama');

const ENABLED = !['0', 'false', 'no', 'off'].includes(String(process.env.LLM_CAPTCHA || '1').toLowerCase());
const MAX_LLM_ROUNDS = parseInt(process.env.LLM_CAPTCHA_ROUNDS || '2', 10);

const SINGULAR = {
  buses: 'a bus',
  bicycles: 'a bicycle',
  motorcycles: 'a motorcycle',
  cars: 'a car',
  'fire hydrants': 'a fire hydrant',
  'fire hydrant': 'a fire hydrant',
  crosswalks: 'a crosswalk',
  'traffic lights': 'a traffic light',
  stairs: 'stairs',
  chimneys: 'a chimney',
  bridges: 'a bridge',
  'palm trees': 'a palm tree',
  tractors: 'a tractor',
  boats: 'a boat',
  taxis: 'a taxi',
  'parking meters': 'a parking meter',
  'mountains or hills': 'mountains or hills',
};

function targetFromPrompt(prompt) {
  const text = String(prompt || '').replace(/\s+/g, ' ').trim();
  const m = text.match(/(?:images|squares|pictures)\s+with\s+(?:a |an )?(.+?)(?:\s+(?:Click|If there|once)\b|[.]|$)/i);
  if (!m) return null;
  const noun = m[1].trim().toLowerCase();
  return SINGULAR[noun] || noun;
}

async function askTile(file, target) {
  const text = await ollama.chat({
    prompt: `This is one tile cut from a reCAPTCHA image grid. Does this tile contain any part of ${target}? Answer with exactly one word: yes or no.`,
    images: [fs.readFileSync(file).toString('base64')],
    numPredict: 4,
    timeoutMs: 60000,
    model: process.env.LLM_CAPTCHA_MODEL || ollama.MODEL,
  });
  const answer = String(text || '').trim().toLowerCase();
  return { yes: answer.startsWith('yes'), answer };
}

function createLlmTilePicker({ log = console.log, ask = askTile } = {}) {
  return async function llmTilePicker(meta) {
    if (!ENABLED) return [];
    if (meta.round > MAX_LLM_ROUNDS && !meta.recheck && !meta.emptyOk) {
      log(`llm-captcha: round ${meta.round} > ${MAX_LLM_ROUNDS} — handing to human`);
      return [];
    }
    const target = targetFromPrompt(meta.prompt);
    if (!target || !meta.tilePaths || !meta.tilePaths.length) {
      log(`llm-captcha: cannot read target/tiles (prompt="${meta.prompt}") — handing to human`);
      return [];
    }
    const st = await ollama.status();
    if (!st.up || !st.modelInstalled) {
      log(`llm-captcha: ollama ${st.up ? `missing ${st.model}` : 'down'} — skip`);
      return [];
    }
    const started = Date.now();
    const answers = [];
    try {
      for (const file of meta.tilePaths) answers.push((await ask(file, target)).yes);
    } catch (e) {
      log(`llm-captcha: ${ollama.MODEL} failed (${e.message}) — handing to human`);
      return [];
    }
    const picked = answers.flatMap((yes, i) => (yes ? [i] : []));
    log(
      `llm-captcha: "${target}" ${meta.tilePaths.length} tiles → [${picked.join(',')}] ` +
        `in ${((Date.now() - started) / 1000).toFixed(1)}s`
    );
    return picked;
  };
}

module.exports = { createLlmTilePicker, targetFromPrompt, ENABLED };
