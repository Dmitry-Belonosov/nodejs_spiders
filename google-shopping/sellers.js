/**
 * Seller list of a Google Shopping card ("Buying options" / "All stores").
 *
 * A seller row is more than a URL: store name, the store's own listing title
 * (often a different variant), price, total with delivery, stock, delivery and
 * returns wording, store rating, and whether the row is a paid placement.
 * "More stores" has to be clicked first — the crawler does that, this module
 * only reads what is on screen.
 */
const { inPageScript, __norm, __priceValue, __prices } = require('./dom_helpers');
const { unwrapGoogleUrl, hostOf } = require('./proof');

const SELLER_SECTION_RE =
  /buying options|sponsored stores?|all stores?|other stores?|more stores?|compare prices|stores/i;
const GROUP_BADGE_RE = /^(most popular|best price|best overall|top quality store|fastest delivery|sponsored)$/i;
const STOCK_RE = /(in stock online|in stock nearby|in stock|out of stock online|out of stock|pre-?owned|refurbished|open box|used)/i;
const DELIVERY_RE =
  /(free delivery(?: between[^|]*| by[^|]*)?|free shipping[^|]*|delivery (?:by|between)[^|]*|\+?\s?[$£€][\d,.]+ delivery|delivery [$£€][\d,.]+)/i;
const RETURNS_RE = /(\d+-day returns|free returns|no returns|returns)/i;
const RATING_RE = /(\d(?:\.\d)?)\s*(?:\/5|★+|out of 5)(?:\s*\((\d[\d,]*)[^)]*\))?/;
const TOTAL_RE = /total\s*([$£€]\s?[\d,]+(?:\.\d{1,2})?)/i;
const BASE_RE = /base price\s*([$£€]\s?[\d,]+(?:\.\d{1,2})?)/i;
const NOISE_MERCHANT_RE =
  /^(sponsored|most popular|best price|in stock|out of stock|free delivery|total|base price|delivery fee|visit site|track price|buying options|all stores|sponsored stores|more stores|price history|about this product|user reviews)$/i;

/* ------------------------------------------------------------- in the page */

function __extractSellers() {
  const headings = __headingList();
  const candidates = [];
  for (const el of document.querySelectorAll('div, li, a, tr')) {
    const text = __text(el);
    if (text.length < 6 || text.length > 320) continue;
    if (!__hasPrice(text)) continue;
    // A seller row is a price plus who is selling it. Requiring a second line
    // keeps the bare "$359.00" node from being mistaken for the whole row.
    if (__lines(el).length < 2) continue;
    candidates.push(el);
  }
  const rows = [];
  for (const el of __leafMost(candidates)) {
    rows.push({
      section: __headingFor(el, headings),
      lines: __lines(el),
      titles: __attrTitles(el),
      hrefs: __hrefsIn(el).slice(0, 8),
      images: __imagesIn(el).slice(0, 2),
    });
  }
  return { url: location.href, headings: headings.map((h) => h.text), rows };
}

function sellersScript() {
  return inPageScript([__extractSellers], '__extractSellers()');
}

/* ------------------------------------------------------------------ in node */

function merchantUrl(hrefs) {
  for (const href of hrefs || []) {
    const target = unwrapGoogleUrl(href);
    const host = hostOf(target);
    if (host && !/(^|\.)google\.[a-z.]+$/i.test(host) && !/gstatic\.com$/i.test(host)) {
      return { url: target, host, google_url: href };
    }
  }
  const first = (hrefs || [])[0] || '';
  return { url: '', host: '', google_url: first };
}

function merchantName(lines, titles) {
  const usable = (lines || []).filter(
    (line) => line.length >= 2 && line.length <= 60 && !__prices(line).length && !GROUP_BADGE_RE.test(line)
  );
  const first = usable.find((line) => !NOISE_MERCHANT_RE.test(line) && !STOCK_RE.test(line) && !RETURNS_RE.test(line));
  if (first) return first;
  const fromAttr = (titles || []).find((t) => t.length >= 2 && t.length <= 60 && !NOISE_MERCHANT_RE.test(t));
  return fromAttr || '';
}

function offerTitle(lines, merchant) {
  const candidates = (lines || []).filter(
    (line) =>
      line !== merchant &&
      line.length >= 12 &&
      !__prices(line).length &&
      !GROUP_BADGE_RE.test(line) &&
      !STOCK_RE.test(line) &&
      !RETURNS_RE.test(line) &&
      !DELIVERY_RE.test(line)
  );
  return candidates.sort((a, b) => b.length - a.length)[0] || '';
}

function sellerFromRaw(raw) {
  const lines = raw.lines || [];
  const text = lines.join(' | ');
  const prices = __prices(text);
  const merchant = merchantName(lines, raw.titles);
  const link = merchantUrl(raw.hrefs);
  const rating = text.match(RATING_RE);
  const total = text.match(TOTAL_RE);
  const base = text.match(BASE_RE);
  const section = __norm(raw.section);
  const badge = lines.find((line) => GROUP_BADGE_RE.test(line)) || '';
  return {
    merchant,
    merchant_host: link.host,
    url: link.url,
    google_url: link.google_url,
    offer_title: offerTitle(lines, merchant),
    price: base ? __priceValue(base[1]) : prices[0] ? prices[0].value : null,
    price_raw: prices[0] ? prices[0].raw : '',
    old_price: prices[1] ? prices[1].value : null,
    total_price: total ? __priceValue(total[1]) : null,
    stock: (text.match(STOCK_RE) || [''])[0],
    delivery: (text.match(DELIVERY_RE) || [''])[0],
    returns: (text.match(RETURNS_RE) || [''])[0],
    seller_rating: rating ? parseFloat(rating[1]) : null,
    seller_reviews: rating && rating[2] ? parseInt(rating[2].replace(/,/g, ''), 10) : null,
    badge,
    section,
    sponsored: /sponsored/i.test(section) || /sponsored/i.test(badge),
    lines,
  };
}

function isUsableSeller(seller) {
  if (!seller.merchant && !seller.merchant_host) return false;
  if (NOISE_MERCHANT_RE.test(seller.merchant)) return false;
  if (seller.price == null && !seller.url) return false;
  const inSellerSection = SELLER_SECTION_RE.test(seller.section);
  const looksLikeOffer = !!(seller.stock || seller.delivery || seller.returns || seller.url);
  return inSellerSection || looksLikeOffer;
}

function normalizeSellers(payload) {
  const rows = ((payload && payload.rows) || []).map(sellerFromRaw).filter(isUsableSeller);
  const seen = new Set();
  const sellers = [];
  for (const seller of rows) {
    const key = [
      seller.merchant.toLowerCase(),
      seller.merchant_host,
      seller.price == null ? '' : seller.price,
    ].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    sellers.push(seller);
  }
  sellers.sort((a, b) => {
    if (a.sponsored !== b.sponsored) return a.sponsored ? -1 : 1;
    if (a.price == null) return 1;
    if (b.price == null) return -1;
    return a.price - b.price;
  });
  return sellers;
}

function sellerStats(sellers) {
  const prices = sellers.map((s) => s.price).filter((p) => typeof p === 'number' && p > 0);
  const best = prices.length ? Math.min(...prices) : null;
  const bestSeller = best == null ? null : sellers.find((s) => s.price === best) || null;
  return {
    seller_count: sellers.length,
    sponsored_seller_count: sellers.filter((s) => s.sponsored).length,
    seller_urls: sellers.filter((s) => s.url).length,
    price_best: best,
    price_best_merchant: bestSeller ? bestSeller.merchant : '',
    price_min: best,
    price_max: prices.length ? Math.max(...prices) : null,
  };
}

module.exports = {
  SELLER_SECTION_RE,
  sellersScript,
  merchantUrl,
  merchantName,
  offerTitle,
  sellerFromRaw,
  isUsableSeller,
  normalizeSellers,
  sellerStats,
};
