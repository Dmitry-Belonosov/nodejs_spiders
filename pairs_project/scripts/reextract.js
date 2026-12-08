#!/usr/bin/env node
/**
 * Re-run field extraction on saved html/<name>.rendered.html — no site visit, no network.
 * For tuning lib/page_extract.js, lib/fields.js and lib/sites.js after the pilot.
 *
 *   node scripts/reextract.js JohnLewis:109313789 [more ids]   print the fields
 *   SITE=JohnLewis node scripts/reextract.js                   every saved page of a site
 *   WRITE=1 …                                                  also update out/pages/*.json (images/files untouched)
 */
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const { detectChrome } = require('../lib/chrome');
const { csvToObjects } = require('../lib/csv');
const { siteConfig } = require('../lib/sites');
const { extractRaw, selectFeedVariant } = require('../lib/page_extract');
const { buildFields } = require('../lib/fields');
const { fileName, pageStems, readResult } = require('../lib/output');

const ROOT = path.join(__dirname, '..');
const OUT = path.resolve(ROOT, process.env.OUT || 'out');
const rows = csvToObjects(fs.readFileSync(path.resolve(ROOT, process.env.INPUT || 'input/pages_to_capture.csv'), 'utf8'));
const SHOW = ['capture_status', 'product_name', 'brand', 'price_gbp', 'was_price_gbp', 'in_stock', 'model_number', 'gtin_ean', 'retailer_sku', 'colour', 'size_dimensions', 'capacity', 'selected_variant', 'whats_in_the_box', 'condition', 'category_breadcrumb', 'key_specs_json'];

(async () => {
  const ids = process.argv.slice(2);
  const stemFor = (row) => pageStems(row.url_id, row.file_id).find((s) => fs.existsSync(path.join(OUT, 'html', `${s}.rendered.html`)));
  const pick = rows.filter((r) => (ids.length ? ids.includes(r.url_id) : !process.env.SITE || r.site === process.env.SITE) && stemFor(r));
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME || detectChrome(), headless: true });
  const page = await browser.newPage();
  await page.setJavaScriptEnabled(false);
  await page.setRequestInterception(true);
  page.on('request', (req) => (req.url().startsWith('data:') ? req.continue() : req.abort()));
  for (const row of pick) {
    const prev = readResult(OUT, row.url_id) || {};
    const pageUrl = /^https?:/.test(prev.final_url || '') ? prev.final_url : row.url;
    const stem = stemFor(row) || fileName(row.url_id);
    const html = fs.readFileSync(path.join(OUT, 'html', `${stem}.rendered.html`), 'utf8');
    await page.setContent(html.replace(/<head([^>]*)>/i, `<head$1><base href="${pageUrl}">`), { waitUntil: 'domcontentloaded' });
    const cfg = siteConfig(row.site);
    const raw = await page.evaluate(extractRaw, { main: cfg.main, gallery: cfg.gallery, price: cfg.price, wasPrice: cfg.wasPrice, pageUrl });
    // Very / LittleWoods: record the feed-matching colour / kit / bundle (offline clicks are best-effort)
    if (/^(Very|LittleWoods)$/i.test(row.site) && row.name_in_feed) {
      const feedPick = await page.evaluate(selectFeedVariant, { name: row.name_in_feed, code: String(row.url_id || '').split(':').slice(1).join(':') }).catch(() => ({ clicked: [] }));
      const have = new Set((raw.selected || []).map(([k, v]) => `${k}|${v}`.toLowerCase()));
      for (const c of feedPick.clicked || []) {
        const key = `${c.label}|${c.value}`.toLowerCase();
        if (!have.has(key)) {
          raw.selected = raw.selected || [];
          raw.selected.push([c.label, c.value]);
          have.add(key);
        }
      }
    }
    const built = buildFields(raw, row, { httpStatus: prev.http_status || 200, finalUrl: pageUrl }, cfg.upgradeImage);
    const fields = { capture_status: built.status, ...built.fields };
    console.log(`\n== ${row.url_id}  (${built.images.length} images${built.why ? `, ${built.why}` : ''})`);
    for (const k of SHOW) if (fields[k]) console.log(`  ${k.padEnd(20)} ${String(fields[k]).slice(0, 300)}`);
    console.log(`  ${'notes'.padEnd(20)} ${built.notes.join('; ')}`);
    console.log(`  ${'full_page_text'.padEnd(20)} ${fields.full_page_text.length} chars: ${fields.full_page_text.slice(0, 200)}…`);
    if (process.env.WRITE === '1' && prev.url_id) {
      const keepNotes = String(prev.notes || '').split('; ').filter((n) => /^(image|raw HTML|rendered HTML|screenshot|cookie|expanded|DOM not ready|selected feed option)/.test(n));
      const image_urls = built.images.length ? built.images.join(' | ') : prev.image_urls || '';
      fs.writeFileSync(
        path.join(OUT, 'pages', `${prev.file_stem || stem}.json`),
        JSON.stringify(
          {
            ...prev,
            ...fields,
            file_stem: prev.file_stem || stem,
            capture_status: built.status,
            image_urls,
            // Keep downloaded files if we already have them; URLs alone still update for the next image pass
            notes: [built.why, ...keepNotes, ...built.notes].filter(Boolean).join('; '),
          },
          null,
          1
        )
      );
    }
  }
  await browser.close();
})();
