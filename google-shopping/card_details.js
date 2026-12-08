/**
 * Product-level values from a Google Shopping card (ibp=oshop / product page).
 *
 * Everything here comes from Google, not from the merchant sites: title,
 * description, gallery, rating, typical price range and the "More details"
 * spec table. Merchant pages are only visited to resolve a seller URL.
 */
const { inPageScript, __norm, __priceValue } = require('./dom_helpers');
const { extractCardIdsFromUrl } = require('./card_url');

const TYPICAL_RE = /typically\s*([$£€]\s?[\d,]+(?:\.\d{1,2})?)\s*[–—-]\s*([$£€]\s?[\d,]+(?:\.\d{1,2})?)/i;
const RATING_RE = /(\d(?:\.\d)?)\s*(?:★+|out of 5|\/5)?\s*\((\d[\d,]*)\s*(?:user\s*)?(?:reviews?|ratings?)\)/i;
const REVIEWS_RE = /(\d[\d,]*)\s*(?:user\s*)?(?:reviews?|ratings?)/i;

const SPEC_KEY_BLOCKLIST =
  /^(sponsored|most popular|best price|in stock|out of stock|free delivery|track price|about this product|buying options|share|price history|user reviews|more details|more stores|total|base price|delivery fee|typically|quantity|availability)$/i;

/* ------------------------------------------------------------- in the page */

function __specPairs() {
  const pairs = [];
  const push = (key, value) => {
    const k = __norm(key);
    const v = __norm(value);
    if (!k || !v || k === v) return;
    if (k.length < 2 || k.length > 48) return;
    if (v.length > 300) return;
    if (!/[A-Za-z]/.test(k)) return;
    if (__hasPrice(k)) return;
    if (/[.!?]$/.test(k) && k.split(' ').length > 6) return;
    pairs.push({ key: k, value: v });
  };
  for (const tr of document.querySelectorAll('tr')) {
    const cells = [...tr.children].filter((c) => /^(td|th)$/i.test(c.tagName));
    if (cells.length === 2) push(__text(cells[0]), __text(cells[1]));
  }
  for (const dl of document.querySelectorAll('dl')) {
    const kids = [...dl.children];
    for (let i = 0; i < kids.length - 1; i += 1) {
      if (/^dt$/i.test(kids[i].tagName) && /^dd$/i.test(kids[i + 1].tagName)) {
        push(__text(kids[i]), __text(kids[i + 1]));
      }
    }
  }
  for (const el of document.querySelectorAll('div, li')) {
    const kids = [...el.children];
    if (kids.length !== 2) continue;
    if (kids.some((kid) => kid.querySelector('img, a, button'))) continue;
    push(__text(kids[0]), __text(kids[1]));
  }
  return pairs;
}

function __descriptionCandidates() {
  const out = [];
  for (const el of document.querySelectorAll('div, p, span')) {
    const text = __text(el);
    if (text.length < 120 || text.length > 4000) continue;
    if (__hasPrice(text)) continue;
    if (el.querySelector('a, button, input')) continue;
    out.push(text);
  }
  return out.sort((a, b) => b.length - a.length).slice(0, 5);
}

function __extractCard() {
  const headings = __headingList();
  const bodyText = __text(document.body).slice(0, 20000);
  const h1 = document.querySelector('h1');
  const gallery = [];
  for (const img of document.images || []) {
    const src = img.currentSrc || img.src || '';
    if (!/^https?:/i.test(src)) continue;
    if ((img.naturalWidth || img.width || 0) < 60) continue;
    if (!gallery.includes(src)) gallery.push(src);
    if (gallery.length >= 14) break;
  }
  const productLinks = [];
  for (const a of document.querySelectorAll('a[href*="/shopping/product/"]')) {
    if (!productLinks.includes(a.href)) productLinks.push(a.href);
  }
  return {
    url: location.href,
    page_title: document.title,
    h1: __text(h1),
    headings: headings.map((heading) => heading.text),
    body_text: bodyText,
    specs: __specPairs(),
    descriptions: __descriptionCandidates(),
    images: gallery,
    product_links: productLinks.slice(0, 5),
  };
}

function cardScript() {
  return inPageScript([__specPairs, __descriptionCandidates, __extractCard], '__extractCard()');
}

/* ------------------------------------------------------------------ in node */

function dedupeSpecs(pairs) {
  const specs = {};
  for (const pair of pairs || []) {
    const key = __norm(pair && pair.key);
    const value = __norm(pair && pair.value);
    if (!key || !value) continue;
    if (SPEC_KEY_BLOCKLIST.test(key)) continue;
    if (/^\d+$/.test(key)) continue;
    if (specs[key] && specs[key].length >= value.length) continue;
    specs[key] = value;
  }
  return specs;
}

function pickTitle(payload) {
  const h1 = __norm(payload && payload.h1);
  if (h1 && !/^(google|about this page|shopping)$/i.test(h1)) return h1;
  const pageTitle = __norm(payload && payload.page_title).replace(/\s*[-–|]\s*Google.*$/i, '');
  return pageTitle;
}

function pickDescription(payload, title) {
  const list = (payload && payload.descriptions) || [];
  const titleWords = __norm(title).toLowerCase().split(' ').filter((w) => w.length > 3);
  const scored = list
    .map((text) => {
      const lower = text.toLowerCase();
      const hits = titleWords.filter((w) => lower.includes(w)).length;
      return { text, hits };
    })
    .sort((a, b) => b.hits - a.hits || b.text.length - a.text.length);
  return scored.length ? scored[0].text : '';
}

function specValue(specs, names) {
  for (const name of names) {
    for (const key of Object.keys(specs)) {
      if (key.toLowerCase() === name.toLowerCase()) return specs[key];
    }
  }
  return '';
}

function normalizeCard(payload) {
  const body = (payload && payload.body_text) || '';
  const specs = dedupeSpecs(payload && payload.specs);
  const title = pickTitle(payload);
  const typical = body.match(TYPICAL_RE);
  const rating = body.match(RATING_RE);
  const reviews = rating ? null : body.match(REVIEWS_RE);
  const ids = extractCardIdsFromUrl((payload && payload.url) || '');
  const productId =
    (String((payload && payload.url) || '').match(/\/shopping\/product\/(\d+)/i) || [])[1] ||
    (((payload && payload.product_links) || [])
      .map((href) => (String(href).match(/\/shopping\/product\/(\d+)/i) || [])[1])
      .find(Boolean) ||
      '');
  return {
    url: (payload && payload.url) || '',
    card_title: title,
    description: pickDescription(payload, title),
    brand: specValue(specs, ['Brand', 'Manufacturer']),
    mpn: specValue(specs, ['MPN', 'Model', 'Model Number', 'Part Number', 'Item Number']),
    gtin: specValue(specs, ['GTIN', 'UPC', 'EAN', 'Barcode']),
    rating: rating ? parseFloat(rating[1]) : null,
    review_count: rating
      ? parseInt(rating[2].replace(/,/g, ''), 10)
      : reviews
        ? parseInt(reviews[1].replace(/,/g, ''), 10)
        : null,
    price_typical_low: typical ? __priceValue(typical[1]) : null,
    price_typical_high: typical ? __priceValue(typical[2]) : null,
    images: ((payload && payload.images) || []).slice(0, 12),
    specs,
    specs_count: Object.keys(specs).length,
    catalogid: ids.catalogid || '',
    gpcid: ids.gpcid || '',
    google_product_id: productId,
  };
}

module.exports = {
  TYPICAL_RE,
  RATING_RE,
  SPEC_KEY_BLOCKLIST,
  cardScript,
  dedupeSpecs,
  pickTitle,
  pickDescription,
  normalizeCard,
  specValue,
};
