/**
 * Raw page data (lib/page_extract.js) → the PRD output fields + capture_status.
 * Order of trust (PRD §5.1.2): JSON-LD, then the spec table, then visible text.
 * Disagreements between sources go into notes, never silently dropped.
 */

const ENTITIES = { amp: '&', reg: '®', trade: '™', copy: '©', nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>', pound: '£' };
const decode = (s) => s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()] || m));
const clean = (s) => decode(String(s == null ? '' : s)).replace(/\s+/g, ' ').trim();
const norm = (s) => clean(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const types = (n) => [].concat((n && n['@type']) || []).join(',');

// ---------- JSON-LD ----------

/** Product for the selected item: a Product, or the ProductGroup variant whose url/sku fits the page. */
function pickProduct(nodes, pageUrl, notes) {
  const products = nodes.filter((n) => /(^|,)Product(,|$)/.test(types(n)));
  const groups = nodes.filter((n) => /ProductGroup/.test(types(n)));
  const samePage = (u) => {
    try {
      const a = new URL(u, pageUrl);
      const b = new URL(pageUrl);
      return a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '') && (!a.search || a.search === b.search);
    } catch (e) {
      return false;
    }
  };
  for (const g of groups) {
    const variants = [].concat(g.hasVariant || []);
    const v = variants.find((x) => x.url && samePage(x.url)) || variants.find((x) => [].concat(x.offers || []).some((o) => o.url && samePage(o.url)));
    if (v) return { ...g, ...v, brand: v.brand || g.brand, _group: g };
    if (variants.length) notes.push(`JSON-LD ProductGroup with ${variants.length} variants, none tied to this URL`);
    if (!products.length) return { ...g, _group: g };
  }
  if (products.length > 1) {
    const own = products.find((p) => p.url && samePage(p.url));
    if (own) return own;
    const names = new Set(products.map((p) => clean(p.name)).filter(Boolean));
    if (names.size > 1) notes.push(`${products.length} JSON-LD Product blocks; used the first`);
  }
  return products[0] || null;
}

const ldText = (v) => (v == null ? '' : typeof v === 'object' ? clean(v.name || v['@id'] || '') : clean(v));

function ldOffer(p) {
  if (!p) return null;
  const offers = [].concat(p.offers || []).flatMap((o) => (o && /AggregateOffer/.test(types(o)) ? [].concat(o.offers || [o]) : [o]));
  return offers.find((o) => o && (o.price != null || (o.priceSpecification && o.priceSpecification.price != null))) || offers[0] || null;
}

function ldImages(p) {
  if (!p || !p.image) return [];
  return [].concat(p.image).map((i) => (typeof i === 'string' ? i : i && (i.contentUrl || i.url))).filter(Boolean);
}

function ldBreadcrumb(nodes) {
  const bl = nodes.find((n) => /BreadcrumbList/.test(types(n)));
  if (!bl) return '';
  return [].concat(bl.itemListElement || [])
    .sort((a, b) => (a.position || 0) - (b.position || 0))
    .map((e) => clean(e.name || (e.item && (e.item.name || '')) || ''))
    .filter(Boolean)
    .join(' > ');
}

// ---------- values ----------

function money(s) {
  if (s == null || s === '') return '';
  if (typeof s === 'number') return String(s);
  const m = String(s).replace(/,/g, '').match(/(\d+(\.\d{1,2})?)/);
  return m ? String(parseFloat(m[1])) : '';
}

function gtinValid(code) {
  const d = String(code || '').replace(/\D/g, '');
  if (![8, 12, 13, 14].includes(d.length)) return false;
  const digits = d.split('').map(Number);
  const check = digits.pop();
  const sum = digits.reverse().reduce((s, x, i) => s + x * (i % 2 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === check;
}

function specMap(rows) {
  const out = {};
  for (const [k, v] of rows) {
    if (/deliver|collect|click\s*&\s*reserve|click and collect|returns|finance|recycl|installation (price|cost)|^(price|now|was|save|rrp|today)$|payment|instal+ment|^quantity$|image$|price match/i.test(k)) continue;
    if (!(k in out)) out[k] = v;
    else if (out[k] !== v && !String(out[k]).includes(v)) out[k] = `${out[k]} | ${v}`;
  }
  return out;
}

function specFind(specs, re) {
  for (const [k, v] of Object.entries(specs)) if (re.test(k)) return v;
  return '';
}

/** Value as written, like the PRD example ("H10.50 x W23 x D23.50cm", "820W"): the best-matching key wins. */
function specValue(specs, prefer, re) {
  for (const p of prefer) for (const [k, v] of Object.entries(specs)) if (p.test(k)) return v;
  for (const [k, v] of Object.entries(specs)) if (re.test(k)) return v;
  return '';
}

/** Separate Height / Width / Depth rows → "H… x W… x D…" */
function hwd(specs) {
  const h = specValue(specs, [/^(product )?height\b/i], /^$/);
  const w = specValue(specs, [/^(product )?width\b/i], /^$/);
  const d = specValue(specs, [/^(product )?depth\b/i], /^$/);
  return h && w && d ? `H${h} x W${w} x D${d}` : '';
}

const MPN_KEYS = [
  /^(manufacturer'?s?\s+)?(part|mpn)\s*(number|no\.?|code)?$/i,
  /manufacturer'?s?\s+(part|model)\s*(number|no\.?|code)/i,
  /^mpn$/i,
  /^model\s*(number|no\.?|code|reference|ref\.?)$/i,
  /^model name\s*\/\s*number$/i,
  /^model$/i,
];
const SKU_KEYS = /^(product|item|catalogue|cat\.?|retailer|our)\s*(code|number|no\.?|id)$|^sku$|^article (number|no\.?)$/i;
const GTIN_KEYS = /^(ean|gtin|upc|barcode|ean\s*(code|number)|ean\/upc)$/i;
const COLOUR_KEYS = /^(colou?r|colou?r name|main colou?r|finish|colour\/finish)$/i;
const SIZE_PREFER = [/^(product |overall |unit )?dimensions?( \(h ?x ?w ?x ?d\))?$/i, /^dimensions?\b(?!.*pack)/i, /^screen size$/i, /^(bed )?size$/i];
const SIZE_KEYS = /dimension(?!.*pack)|^size$|screen size|^h\s*x\s*w\s*x\s*d|^bed size/i;
const CAPACITY_PREFER = [/^(total |usable |net )?capacity$/i, /^(drum|load) (size|capacity)$/i, /^storage( capacity)?$/i, /^(rated |max(imum)? )?power$/i, /^wattage$/i, /^volume$/i];
const CAPACITY_KEYS = /capacity|storage|^volume$|drum size|load size|power$|wattage|^memory|^ram$|^litres?$/i;
const BOX_KEYS = /in the box|box contents?|what'?s included|included (items|accessories)|^contents$|package contents?|pack contents?|accessories included/i;
const CONDITION_KEYS = /^condition$|^product condition$|^grade$/i;

/** A model number is a code: has a digit, at most 3 words ("Mug Press Gift Bundle" is a name). */
const looksLikeCode = (v) => /\d/.test(v) && clean(v).split(' ').length <= 3 && clean(v).length <= 40;

/** Lines under a "Contents:" / "What's in the box:" heading inside a description. */
function boxFromDescription(text) {
  const lines = String(text || '').split(/\r?\n/).map(clean);
  const i = lines.findIndex((l) => /^(what'?s in the box|in the box|box contents|contents|package contents|what'?s included|included( in the box)?)\s*:?$/i.test(l));
  if (i < 0) return '';
  const out = [];
  for (const l of lines.slice(i + 1)) {
    if (!l) continue;
    if (/:$/.test(l) || out.length >= 30) break;
    out.push(l.replace(/^[-•*]\s*/, ''));
  }
  return out.join('; ');
}

/** Last "/" part when the value is "Name / 26800". */
function modelPart(k, v) {
  if (/model name\s*\/\s*number/i.test(k) && v.includes('/')) return clean(v.split('/').pop());
  return clean(v);
}

// ---------- status ----------

const BOT = /captcha-delivery\.com|px-captcha|_Incapsula_Resource|cf-chl|challenge-platform|just a moment\.\.\.|pardon our interruption|are you a (robot|human)|verify (that )?you are (a )?human|press (&|and) hold|checking your browser|unusual traffic|bot (protection|detection)|hcaptcha|perimeterx|datadome/i;
const REFUSED = /access denied|forbidden|request (was )?(blocked|rejected)|error 1020|you don'?t have permission|request unsuccessful/i;
const NOT_FOUND = /page not found|404|can'?t (find|be found)|cannot be found|doesn'?t exist|no longer exists|page you('re| are) looking for/i;
const UNAVAILABLE = /no longer available|discontinued|product (is )?(currently )?unavailable|no longer (sold|stocked)|this (item|product) is (not|no longer) available|not available to buy/i;

/** Share of the feed name's words that appear in the page name (0..1). */
function nameOverlap(feedName, pageName) {
  const words = (s) => clean(s).toLowerCase().replace(/[®™]/g, '').split(/[^a-z0-9.]+/).filter((w) => w.length >= 2 && !/^(the|and|with|for|in|of|a)$/.test(w));
  const feed = [...new Set(words(feedName))];
  const page = new Set(words(pageName));
  const pageJoined = norm(pageName);
  if (!feed.length || !page.size) return 0;
  return feed.filter((w) => page.has(w) || (w.length >= 4 && pageJoined.includes(norm(w)))).length / feed.length;
}

function samePath(a, b) {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.hostname.replace(/^www\./, '') === y.hostname.replace(/^www\./, '') && decodeURIComponent(x.pathname).replace(/\/$/, '').toLowerCase() === decodeURIComponent(y.pathname).replace(/\/$/, '').toLowerCase();
  } catch (e) {
    return a === b;
  }
}

/**
 * → { status, why }. Only decides between the PRD statuses; the caller adds `why` to notes.
 * page: { httpStatus, finalUrl, title, h1, bodyText, mainText, hasProduct, productName, modelOnPage }
 */
function classify(row, page) {
  const http = page.httpStatus || 0;
  const head = `${page.title} ${page.h1} ${page.bodyText.slice(0, 1500)}`;
  const looksLikeProduct = page.hasProduct || (!!page.h1 && !!page.price);
  if (/^chrome-error:/.test(page.finalUrl || '')) return { status: 'error', why: 'page did not load (browser error page)' };
  // Cloudflare firewall page: a block, there is no check to pass
  if (!looksLikeProduct && /you have been blocked|attention required.*cloudflare/i.test(head)) return { status: 'blocked', why: 'Cloudflare block page ("Sorry, you have been blocked")' };
  if (!looksLikeProduct && BOT.test(`${head} ${page.htmlHint || ''}`)) return { status: 'bot_check', why: 'challenge page shown' };
  if ([401, 403, 429].includes(http) && !looksLikeProduct) return { status: 'blocked', why: `HTTP ${http}` };
  if (!looksLikeProduct && REFUSED.test(head)) return { status: 'blocked', why: 'access refused page' };
  if ([404, 410].includes(http) || (!looksLikeProduct && NOT_FOUND.test(`${page.title} ${page.h1}`))) return { status: 'not_found', why: http >= 400 ? `HTTP ${http}` : 'not-found page' };
  if (http >= 500 && !looksLikeProduct) return { status: 'error', why: `HTTP ${http}` };

  const overlap = nameOverlap(row.name_in_feed, page.productName || page.h1);
  const moved = !samePath(row.url, page.finalUrl);
  if (moved && !looksLikeProduct) return { status: 'redirected_to_other_product', why: `redirected to ${page.finalUrl} (no product on it)` };
  if (looksLikeProduct && overlap < 0.35 && !page.modelOnPage) {
    return { status: 'redirected_to_other_product', why: `page shows "${clean(page.productName || page.h1).slice(0, 80)}" (name overlap ${overlap.toFixed(2)} with feed)${moved ? `, redirected to ${page.finalUrl}` : ''}` };
  }
  const top = `${page.h1} ${(page.mainText || '').slice(0, 3000)}`;
  if (UNAVAILABLE.test(top)) return { status: 'product_unavailable', why: `page says "${(top.match(UNAVAILABLE) || [''])[0]}"` };
  if (!looksLikeProduct) return { status: 'error', why: 'no product found on the page' };
  return { status: 'ok', why: moved ? `redirected to ${page.finalUrl} (same product)` : '' };
}

// ---------- assemble ----------

/**
 * raw: extractRaw() result; row: input row; nav: { httpStatus, finalUrl }; upgradeImage(url)
 * → { fields, images: [urls], notes: [] , status, why }
 */
function buildFields(raw, row, nav, upgradeImage = (u) => u) {
  const notes = [];
  const p = pickProduct(raw.ldNodes || [], raw.url || nav.finalUrl, notes);
  const offer = ldOffer(p);
  const md = raw.microdata || {};
  const meta = raw.metas || {};
  const specs = specMap(raw.specs || []);
  const pageText = `${raw.h1} ${raw.mainText}`;

  // model number: JSON-LD mpn → spec table → feed model seen on the page
  const modelCands = [];
  if (p && p.mpn) modelCands.push(['JSON-LD mpn', clean(p.mpn)]);
  if (md.mpn) modelCands.push(['microdata mpn', md.mpn]);
  for (const re of MPN_KEYS) {
    for (const [k, v] of Object.entries(specs)) if (re.test(k) && looksLikeCode(modelPart(k, v))) modelCands.push([`spec "${k}"`, modelPart(k, v)]);
  }
  if (p && p.model && looksLikeCode(ldText(p.model))) modelCands.push(['JSON-LD model', ldText(p.model)]);
  const feedModel = /^(none|null|nan|n\/a|-)$/i.test(clean(row.model_number_in_feed)) ? '' : clean(row.model_number_in_feed);
  const barcodeInModel = [];
  const okModels = modelCands.filter(([src, v]) => {
    if (gtinValid(v) && /^\d+$/.test(v.replace(/\s/g, ''))) {
      barcodeInModel.push([src, v]);
      return false;
    }
    return norm(v).length >= 3 && !/^0+$/.test(norm(v));
  });
  for (const [src, v] of modelCands) if (!okModels.some(([s2]) => s2 === src) && !barcodeInModel.some(([s2]) => s2 === src)) notes.push(`model_number: ignored placeholder "${v}" (${src})`);
  modelCands.length = 0;
  modelCands.push(...okModels);
  // the retailer's SKU is sometimes the manufacturer code itself (AO); use it when it is the feed's model number
  const ldSku = clean((p && p.sku) || specFind(specs, /^sku$/i));
  if (feedModel && ldSku && norm(ldSku) === norm(feedModel) && !modelCands.some(([, v]) => norm(v) === norm(feedModel))) modelCands.push(['SKU = feed model', ldSku]);
  const modelOnPage = !!feedModel && norm(feedModel).length >= 4 && norm(pageText + ldSku).includes(norm(feedModel));
  let model = modelCands.length ? modelCands[0][1] : '';
  if (!model && modelOnPage) {
    model = feedModel;
    notes.push('model_number: not labelled on the page; the feed model number appears in the page text');
  }
  if (model && feedModel && modelOnPage && norm(model) !== norm(feedModel)) notes.push(`feed model number ${feedModel} also on the page`);
  const distinctModels = [...new Map(modelCands.filter(([, v]) => v).map(([s, v]) => [norm(v), `${v} (${s})`])).values()];
  if (distinctModels.length > 1) notes.push(`model numbers differ: ${distinctModels.join(' vs ')}`);

  // GTIN: JSON-LD → microdata → spec
  const gtinCands = [];
  if (p) for (const k of ['gtin13', 'gtin', 'gtin12', 'gtin14', 'gtin8', 'ean']) if (p[k]) gtinCands.push([`JSON-LD ${k}`, clean(p[k])]);
  for (const k of ['gtin13', 'gtin', 'gtin12', 'gtin14', 'gtin8']) if (md[k]) gtinCands.push([`microdata ${k}`, md[k]]);
  for (const [k, v] of Object.entries(specs)) if (GTIN_KEYS.test(k)) gtinCands.push([`spec "${k}"`, clean(v)]);
  for (const [src, v] of barcodeInModel) {
    gtinCands.push([`${src} (a barcode)`, v.replace(/\s/g, '')]);
    notes.push(`barcode found in the model field: ${v} (${src})`);
  }
  const gtin = (gtinCands.find(([, v]) => gtinValid(v)) || ['', ''])[1].replace(/\s/g, '');
  const badGtins = gtinCands.filter(([, v]) => !gtinValid(v));
  if (badGtins.length) notes.push(`not a valid barcode, ignored: ${badGtins.map(([src, v]) => `${v} (${src})`).join(', ')}`);
  const distinctGtins = [...new Set(gtinCands.map(([, v]) => v.replace(/\D/g, '').replace(/^0+/, '')).filter(Boolean))];
  if (distinctGtins.length > 1) notes.push(`barcodes differ: ${gtinCands.map(([s, v]) => `${v} (${s})`).join(' vs ')}`);

  let sku = clean((p && (p.sku || p.productID)) || md.sku || md.productID || specFind(specs, SKU_KEYS));
  const ourCode = String(row.url_id || '').replace(/^[^:]*:/, '');
  if (!sku && ourCode && norm(ourCode).length >= 4 && (norm(pageText).includes(norm(ourCode)) || norm(raw.url || '').includes(norm(ourCode)))) sku = ourCode;

  // price: JSON-LD offer → microdata/meta → visible price
  const ldPrice = offer ? money(offer.price != null ? offer.price : offer.priceSpecification && offer.priceSpecification.price) : '';
  const visPrice = money(raw.priceText);
  const price = ldPrice || money(md.price) || money(meta['product:price:amount']) || visPrice;
  if (ldPrice && visPrice && Math.abs(parseFloat(ldPrice) - parseFloat(visPrice)) > 0.009) notes.push(`price differs: JSON-LD ${ldPrice} vs shown ${visPrice}`);
  if (offer && offer.priceCurrency && offer.priceCurrency !== 'GBP') notes.push(`price currency ${offer.priceCurrency}`);
  let wasPrice = money(raw.wasPriceText);
  if (wasPrice && price && parseFloat(wasPrice) <= parseFloat(price)) wasPrice = '';

  const avail = clean((offer && offer.availability) || md.availability || meta['product:availability'] || '');
  const inStock = /InStock|LimitedAvailability|OnlineOnly|PreOrder|in stock/i.test(avail) ? 'yes' : /OutOfStock|SoldOut|Discontinued|out of stock/i.test(avail) ? 'no' : 'unknown';

  const name = clean((p && p.name) || raw.h1 || meta['og:title'] || md.name);
  if (p && p.name && raw.h1 && nameOverlap(p.name, raw.h1) < 0.5) notes.push(`H1 differs from JSON-LD name: "${clean(raw.h1).slice(0, 80)}"`);
  const brand = clean(ldText(p && p.brand) || md.brand || specFind(specs, /^brand$|^manufacturer$/i));

  const selectedVariant = (raw.selected || []).map(([k, v]) => (k ? `${k}: ${v}` : v)).join(' | ');
  const selColour = (raw.selected || []).find(([k]) => /colou?r|finish/i.test(k));
  const colour = clean((p && ldText(p.color)) || md.color || specFind(specs, COLOUR_KEYS) || (selColour ? selColour[1] : ''));
  const specColour = clean(specFind(specs, COLOUR_KEYS));
  if (colour && specColour && !norm(specColour).includes(norm(colour)) && !norm(colour).includes(norm(specColour))) notes.push(`colour differs: "${colour}" (structured data) vs "${specColour}" (spec table)`);
  else if (colour && specColour && norm(specColour) !== norm(colour)) notes.push(`colour in spec table: "${specColour}"`);

  const box = specFind(specs, BOX_KEYS) || raw.boxText || boxFromDescription(p && p.description);

  const condRaw = clean((offer && offer.itemCondition) || (p && p.itemCondition) || md.itemCondition || specFind(specs, CONDITION_KEYS));
  const condText = `${name} ${condRaw}`;
  const condition = /refurb/i.test(condText) ? 'refurbished' : /ex[- ]?display/i.test(condText) ? 'ex-display' : /open[- ]?box/i.test(condText) ? 'open box' : /UsedCondition|pre[- ]?owned|\bused\b/i.test(condText) ? 'used' : /NewCondition|^new$|brand new/i.test(condRaw) || (price && !condRaw) ? 'new' : 'unknown';

  const description = clean((p && p.description) || raw.description || meta.description || '');

  // images: gallery order (what the shopper sees first), JSON-LD images added after; largest size
  const seen = new Set();
  const images = [];
  for (const u of [...(raw.images || []), ...ldImages(p), meta['og:image']].filter(Boolean)) {
    let abs;
    try {
      abs = upgradeImage(new URL(u, raw.url || nav.finalUrl).href);
    } catch (e) {
      continue;
    }
    const key = abs.replace(/^https?:/, '').replace(/[?#].*$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    images.push(abs);
  }
  if (!raw.galleryFound && images.length) notes.push('no gallery found; images from structured data / og:image only');

  const mainSnippet = raw.mainFound ? '' : 'product area not identified; full_page_text filtered from the whole page';
  if (mainSnippet) notes.push(mainSnippet);
  if ((raw.selected || []).length === 0 && /colou?r/i.test(row.possible_difference || '') && p) notes.push('no colour selector on the page (colour taken from title / structured data / specs)');

  const fields = {
    page_title: clean(raw.title),
    product_name: name,
    brand,
    price_gbp: price,
    was_price_gbp: wasPrice,
    in_stock: inStock,
    model_number: model,
    gtin_ean: gtin,
    retailer_sku: sku,
    colour,
    size_dimensions: specValue(specs, SIZE_PREFER, SIZE_KEYS) || hwd(specs),
    capacity: specValue(specs, CAPACITY_PREFER, CAPACITY_KEYS),
    selected_variant: selectedVariant,
    whats_in_the_box: clean(box),
    condition,
    category_breadcrumb: ldBreadcrumb(raw.ldNodes || []) || raw.breadcrumb || '',
    key_specs_json: Object.keys(specs).length ? JSON.stringify(specs) : '',
    description_text: description,
    full_page_text: raw.mainText || '',
    json_ld: (raw.ldBlocks || []).join('\n'),
  };

  const verdict = classify(row, {
    httpStatus: nav.httpStatus,
    finalUrl: nav.finalUrl,
    title: raw.title || '',
    h1: raw.h1 || '',
    bodyText: raw.bodyText || '',
    mainText: raw.mainText || '',
    hasProduct: !!p,
    price,
    productName: name,
    modelOnPage,
    htmlHint: nav.htmlHint || '',
  });
  return { fields, images, notes, ...verdict };
}

module.exports = { buildFields, classify, nameOverlap, gtinValid, money, specMap, pickProduct, boxFromDescription, looksLikeCode };
