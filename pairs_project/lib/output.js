/**
 * out/pages/<name>.json (one per url_id, the resume state) →
 *   capture_output.csv / .jsonl   PRD §4.1, every input url_id, PRD column order
 *   site_report.csv                per-site counts for the hand-back note (PRD §6 step 3)
 *   pairs_side_by_side.csv         AO page next to the competitor page, for the people approving pairs
 */
const fs = require('fs');
const path = require('path');

const COLUMNS = [
  'url_id', 'url', 'site', 'page_role', 'captured_at', 'capture_status', 'http_status', 'final_url', 'page_title',
  'product_name', 'brand', 'price_gbp', 'was_price_gbp', 'in_stock', 'model_number', 'gtin_ean', 'retailer_sku',
  'colour', 'size_dimensions', 'capacity', 'selected_variant', 'whats_in_the_box', 'condition', 'category_breadcrumb',
  'key_specs_json', 'description_text', 'full_page_text', 'image_urls', 'image_files', 'json_ld', 'screenshot_file',
  'html_raw_file', 'html_rendered_file', 'notes',
];

// not_visited is ours, not the PRD's: a page the run has not opened yet (pilot, or its site stopped)
const STATUSES = ['ok', 'blocked', 'bot_check', 'not_found', 'product_unavailable', 'redirected_to_other_product', 'error', 'not_visited'];

/** PRD §4.2: url_id with ":" → "_"; other characters unsafe in a file name too ("/" and spaces occur in the input). */
const fileName = (urlId) => String(urlId).replace(/[^\w.+-]+/g, '_');

/**
 * Names to try for one page. Pilot 2's file_id turns "/" and "_" in the code into "-".
 * Older captures used fileName(), so both are accepted on read.
 */
function pageStems(urlId, fileId) {
  const out = [];
  const add = (n) => {
    if (n && !out.includes(n)) out.push(n);
  };
  add(fileId);
  add(fileName(urlId));
  const id = String(urlId == null ? '' : urlId);
  const i = id.indexOf(':');
  if (i > 0) add(`${id.slice(0, i)}_${id.slice(i + 1).replace(/[/_]+/g, '-').replace(/[^\w.+-]+/g, '-')}`);
  return out;
}

const cell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function writeCsv(file, header, rows) {
  fs.writeFileSync(file, [header.join(','), ...rows.map((r) => header.map((h) => cell(r[h])).join(','))].join('\n') + '\n');
}

function readResult(outDir, urlId, fileId) {
  for (const stem of pageStems(urlId, fileId)) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(outDir, 'pages', `${stem}.json`), 'utf8'));
      if (!data.file_stem) data.file_stem = stem;
      return data;
    } catch (e) {}
  }
  return null;
}

function readSiteState(outDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(outDir, 'sites_state.json'), 'utf8'));
  } catch (e) {
    return {};
  }
}

/** Row for a url_id that has no capture yet: still returned (PRD: 100% of url_ids). */
function placeholder(row, siteState) {
  const st = siteState[row.site] || {};
  return {
    url_id: row.url_id,
    url: row.url,
    site: row.site,
    page_role: row.page_role,
    capture_status: 'not_visited',
    notes: st.stopped ? `not visited: ${st.stopped}` : 'not visited yet',
  };
}

function exportAll(outDir, rows, pairs) {
  const siteState = readSiteState(outDir);
  const results = rows.map((r) => readResult(outDir, r.url_id, r.file_id) || placeholder(r, siteState));
  const csvRows = results.map((r) => Object.fromEntries(COLUMNS.map((c) => [c, r[c] == null ? '' : r[c]])));
  writeCsv(path.join(outDir, 'capture_output.csv'), COLUMNS, csvRows);
  fs.writeFileSync(path.join(outDir, 'capture_output.jsonl'), csvRows.map((r) => JSON.stringify(r)).join('\n') + '\n');

  // per site
  const bySite = new Map();
  for (const r of results) {
    if (!bySite.has(r.site)) bySite.set(r.site, { site: r.site, pages: 0, ...Object.fromEntries(STATUSES.map((s) => [s, 0])), with_model: 0, with_specs: 0, with_image: 0 });
    const s = bySite.get(r.site);
    s.pages += 1;
    s[r.capture_status] = (s[r.capture_status] || 0) + 1;
    if (r.capture_status === 'ok') {
      if (r.model_number) s.with_model += 1;
      if (r.key_specs_json) s.with_specs += 1;
      if (r.image_files) s.with_image += 1;
    }
  }
  const siteRows = [...bySite.values()]
    .sort((a, b) => b.pages - a.pages)
    .map((s) => ({ ...s, ok_pct: s.pages ? Math.round((100 * s.ok) / s.pages) : 0, robots: (siteState[s.site] || {}).robots || '', stopped: (siteState[s.site] || {}).stopped || '' }));
  writeCsv(path.join(outDir, 'site_report.csv'), ['site', 'pages', 'ok_pct', ...STATUSES, 'with_model', 'with_specs', 'with_image', 'robots', 'stopped'], siteRows);

  // pairs: the pairs_reference.csv columns unchanged, then what each page showed (ao_page_*, comp_page_*)
  if (pairs && pairs.length) {
    const byId = new Map(results.map((r) => [r.url_id, r]));
    const SIDE = ['capture_status', 'product_name', 'brand', 'price_gbp', 'was_price_gbp', 'in_stock', 'model_number', 'gtin_ean', 'retailer_sku', 'colour', 'selected_variant', 'size_dimensions', 'capacity', 'whats_in_the_box', 'condition', 'main_image', 'image_files', 'screenshot_file', 'final_url', 'notes'];
    const side = (prefix, r) => {
      const o = {};
      for (const k of SIDE) o[`${prefix}${k}`] = k === 'main_image' ? String((r && r.image_files) || '').split(' | ')[0] : r ? r[k] : '';
      return o;
    };
    const refCols = Object.keys(pairs[0]);
    const out = pairs.map((p) => ({ ...p, ...side('ao_page_', byId.get(p.client_url_id)), ...side('comp_page_', byId.get(p.competitor_url_id)) }));
    writeCsv(path.join(outDir, 'pairs_side_by_side.csv'), [...refCols, ...SIDE.map((k) => `ao_page_${k}`), ...SIDE.map((k) => `comp_page_${k}`)], out);
  }
  return { rows: results.length, ok: results.filter((r) => r.capture_status === 'ok').length, sites: siteRows };
}

/** Pair sheet from pages already on disk. Used for the pilot-2 reference without replacing pairs_side_by_side.csv. */
function writePairsSheet(outDir, filename, pairs) {
  if (!pairs || !pairs.length) return;
  const SIDE = ['capture_status', 'product_name', 'brand', 'price_gbp', 'was_price_gbp', 'in_stock', 'model_number', 'gtin_ean', 'retailer_sku', 'colour', 'selected_variant', 'size_dimensions', 'capacity', 'whats_in_the_box', 'condition', 'main_image', 'image_files', 'screenshot_file', 'final_url', 'notes'];
  const side = (prefix, r) => {
    const o = {};
    for (const k of SIDE) o[`${prefix}${k}`] = k === 'main_image' ? String((r && r.image_files) || '').split(' | ')[0] : r ? r[k] : '';
    return o;
  };
  const refCols = Object.keys(pairs[0]);
  const out = pairs.map((p) => ({ ...p, ...side('ao_page_', readResult(outDir, p.client_url_id)), ...side('comp_page_', readResult(outDir, p.competitor_url_id)) }));
  writeCsv(path.join(outDir, filename), [...refCols, ...SIDE.map((k) => `ao_page_${k}`), ...SIDE.map((k) => `comp_page_${k}`)], out);
}

module.exports = { COLUMNS, STATUSES, fileName, pageStems, exportAll, readResult, writeCsv, writePairsSheet };
