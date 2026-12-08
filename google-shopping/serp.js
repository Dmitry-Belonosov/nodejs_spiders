/**
 * Google Shopping search results (udm=28).
 *
 * The page has two grids that look alike: the "Sponsored Products" carousel at
 * the top and the organic "Browse products" grid below it. Only the organic
 * grid is a product card we can open and collect sellers from, so tiles keep
 * the section heading they were found under and the crawler filters on it.
 */
const { inPageScript, __norm, __priceValue, __prices } = require('./dom_helpers');
const { extractCardIdsFromUrl, buildCardUrl } = require('./card_url');

const BROWSE_SECTION_RE = /browse products|products for you|related products|more products/i;
const SPONSORED_SECTION_RE = /sponsored/i;

const BADGE_RE =
  /^(free delivery|free shipping|in stock|out of stock|nearby|used|pre-?owned|refurbished|open box|low price|sponsored|small business|price drop|track price|by \w+ \d+|delivery by|delivery between|free|\+tax|save \$?\d|\d+% off|usually \$?[\d,.]+|\d+-day returns|returns)$/i;
const RATING_LINE_RE = /^(\d(?:\.\d)?)\s*(?:★+|out of 5|\/5)?\s*\((\d[\d,]*)\)$/;
const RATING_ANY_RE = /(\d(?:\.\d)?)\s*(?:★+|out of 5|\/5)?\s*\((\d[\d,]*)\)/;
const STOCK_RE = /(in stock|out of stock|pre-?owned|used|refurbished|open box)/i;
const DELIVERY_RE = /(free delivery|free shipping|delivery (?:by|between)[^|]*|\+\s?\$[\d.]+ delivery|by \w+ \d+)/i;
const RETURNS_RE = /(\d+-day returns|free returns|no returns)/i;

/* ------------------------------------------------------------- in the page */

function __extractSerp() {
  const headings = __headingList();
  const candidates = [];
  for (const el of document.querySelectorAll('div, li, a, article, g-card')) {
    const text = __text(el);
    if (text.length < 8 || text.length > 400) continue;
    if (!__hasPrice(text)) continue;
    if (!el.querySelector('img')) continue;
    candidates.push(el);
  }
  const tiles = [];
  for (const el of __leafMost(candidates)) {
    const section = __headingFor(el, headings);
    const lines = __lines(el);
    tiles.push({
      section,
      lines,
      titles: __attrTitles(el),
      prices: __prices(lines.join(' ')).map((p) => p.raw),
      href: __hrefOf(el),
      hrefs: __hrefsIn(el).slice(0, 6),
      image: __imagesIn(el)[0] || '',
    });
  }
  return {
    url: location.href,
    page_title: document.title,
    headings: headings.map((h) => h.text),
    tiles,
  };
}

function serpScript() {
  return inPageScript([__extractSerp], '__extractSerp()');
}

/* -------------------------------------------------------------- in node */

function idsFromHrefs(hrefs) {
  for (const href of hrefs || []) {
    const ids = extractCardIdsFromUrl(href);
    if (ids.catalogid || ids.gpcid) {
      return { catalogid: ids.catalogid, gpcid: ids.gpcid, q: ids.q, href };
    }
  }
  return { catalogid: '', gpcid: '', q: '', href: '' };
}

function googleProductIdFrom(hrefs) {
  for (const href of hrefs || []) {
    const m = String(href).match(/\/shopping\/product\/(\d+)/i);
    if (m) return m[1];
  }
  return '';
}

/** Longest non-truncated attribute title, else the first text line. */
function bestTitle(raw) {
  const fromAttrs = (raw.titles || [])
    .filter((t) => t.length >= 8 && t.length <= 200)
    .filter((t) => !/^\$/.test(t) && !/^(sponsored|free delivery|track price|share|more options)$/i.test(t))
    .sort((a, b) => b.length - a.length);
  const lines = raw.lines || [];
  const firstLine = lines.find((l) => l.length >= 6 && !__prices(l).length && !BADGE_RE.test(l)) || '';
  const attrTitle = fromAttrs[0] || '';
  if (attrTitle && !/[…]$/.test(attrTitle)) return attrTitle;
  if (firstLine && !/[…]$/.test(firstLine)) return firstLine;
  return attrTitle || firstLine;
}

function tileFromRaw(raw, pageUrl) {
  const lines = raw.lines || [];
  const text = lines.join(' | ');
  const hrefs = [raw.href, ...(raw.hrefs || [])].filter(Boolean);
  const ids = idsFromHrefs(hrefs);
  const prices = (raw.prices || []).map((p) => ({ raw: p, value: __priceValue(p) }));
  const priceIndex = lines.findIndex((l) => __prices(l).length);
  const rest = priceIndex >= 0 ? lines.slice(priceIndex + 1) : lines.slice(1);
  const merchantLine =
    rest.find((l) => l.length >= 2 && l.length <= 60 && !BADGE_RE.test(l) && !RATING_LINE_RE.test(l) && !__prices(l).length) ||
    '';
  const ratingMatch = text.match(RATING_ANY_RE);
  const section = __norm(raw.section);
  const sponsored = SPONSORED_SECTION_RE.test(section) || /(^|\| )sponsored( \||$)/i.test(text);
  const title = bestTitle(raw);
  return {
    title,
    section,
    sponsored,
    browse: BROWSE_SECTION_RE.test(section) && !sponsored,
    price: prices[0] ? prices[0].value : null,
    price_raw: prices[0] ? prices[0].raw : '',
    old_price: prices[1] ? prices[1].value : null,
    merchant: merchantLine.replace(/\s*&\s*more$/i, '').trim(),
    merchant_more: /&\s*more$/i.test(merchantLine),
    rating: ratingMatch ? parseFloat(ratingMatch[1]) : null,
    review_count: ratingMatch ? parseInt(ratingMatch[2].replace(/,/g, ''), 10) : null,
    delivery: (text.match(DELIVERY_RE) || [''])[0],
    returns: (text.match(RETURNS_RE) || [''])[0],
    stock: (text.match(STOCK_RE) || [''])[0],
    catalogid: ids.catalogid,
    gpcid: ids.gpcid,
    google_product_id: googleProductIdFrom(hrefs),
    href: ids.href || raw.href || '',
    image: raw.image || '',
    card_url:
      ids.catalogid || ids.gpcid
        ? buildCardUrl({
            q: ids.q || extractCardIdsFromUrl(pageUrl).q || '',
            catalogid: ids.catalogid,
            gpcid: ids.gpcid,
          })
        : '',
    lines,
    text,
  };
}

function normalizeSerp(payload) {
  const url = (payload && payload.url) || '';
  const tiles = ((payload && payload.tiles) || []).map((raw) => tileFromRaw(raw, url));
  const seen = new Set();
  const unique = [];
  for (const tile of tiles) {
    const key = [tile.catalogid, tile.gpcid, tile.google_product_id, tile.title.toLowerCase(), tile.price].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(tile);
  }
  return {
    url,
    page_title: (payload && payload.page_title) || '',
    headings: (payload && payload.headings) || [],
    tiles: unique,
    browse_tiles: unique.filter((t) => t.browse),
    sponsored_tiles: unique.filter((t) => t.sponsored),
    has_browse_section: ((payload && payload.headings) || []).some((h) => BROWSE_SECTION_RE.test(h)),
  };
}

/**
 * Tiles worth matching against: the organic grid when Google rendered it,
 * otherwise every non-sponsored tile (layouts differ by query and locale).
 */
function matchableTiles(serp) {
  if (serp.browse_tiles.length) return serp.browse_tiles;
  return serp.tiles.filter((t) => !t.sponsored);
}

module.exports = {
  BROWSE_SECTION_RE,
  SPONSORED_SECTION_RE,
  serpScript,
  tileFromRaw,
  normalizeSerp,
  matchableTiles,
  bestTitle,
};
