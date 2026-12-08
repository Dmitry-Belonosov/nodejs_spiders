/**
 * Pick the client's product out of the "Browse products" grid.
 *
 * Titles alone are not enough: a search for one meter returns the meter, its
 * siblings, a kit that contains it and accessories for it. Identity comes from
 * gtin / mpn / brand first, and the title only breaks ties.
 */
const { normalizeGtin, gtinMatches, mpnLooksUsable, textContainsMpn, brandAgrees, AFTERMARKET } = require('./proof');
const { stripClientVariantSyntax, normalizeInches } = require('./query');

const ACCESSORY_RE =
  /\b(replacement|spare|probe only|membrane|electrolyte|carrying case|case only|adapter|cable|battery|manual|calibration solution|kit)\b/i;
const PACK_RE = /\bpack of (\d+)|\b(\d+)[- ]pack\b/i;

const STOP_TOKENS = new Set([
  'the', 'and', 'for', 'with', 'size', 'pack', 'new', 'inch', 'in', 'ft', 'pcs', 'set',
]);

function tokens(text) {
  return normalizeInches(String(text || ''))
    .toLowerCase()
    .split(/[^a-z0-9./]+/)
    .map((t) => t.replace(/^[./]+|[./]+$/g, ''))
    // Single digits matter ("Size : 1", "Pack Of 5"), single letters do not.
    .filter((t) => (t.length >= 2 || /\d/.test(t)) && !STOP_TOKENS.has(t));
}

function coverage(clientName, tileTitle) {
  const want = [...new Set(tokens(stripClientVariantSyntax(clientName)))];
  if (!want.length) return 0;
  const have = new Set(tokens(tileTitle));
  const hit = want.filter((t) => have.has(t)).length;
  return hit / want.length;
}

function packSize(text) {
  const m = String(text || '').match(PACK_RE);
  if (!m) return null;
  return parseInt(m[1] || m[2], 10);
}

/**
 * Variant bits the client row carries ("Size : 1/2\"", "Radius : 8'"). If the
 * client has them and the tile contradicts them, it is the wrong variant card.
 */
function variantTokens(productName) {
  const full = normalizeInches(String(productName || ''));
  const stripped = normalizeInches(stripClientVariantSyntax(productName));
  const tail = full.slice(stripped.length);
  return [...new Set(tokens(tail))].filter((t) => /\d/.test(t));
}

function scoreTile(tile, client) {
  const reasons = [];
  const blob = [tile.title, tile.text, tile.href].filter(Boolean).join(' ');
  const hits = { gtin: false, mpn: false, brand: false };
  let score = 0;

  const clientGtin = client.gtin || client.barcode;
  if (clientGtin) {
    const digits = normalizeGtin(clientGtin);
    const found = (blob.match(/\d{8,14}/g) || []).some((n) => gtinMatches(n, digits));
    if (found) {
      score += 60;
      hits.gtin = true;
      reasons.push(`gtin ${clientGtin}`);
    }
  }

  const clientMpn = client.mpn || client.sku;
  if (clientMpn) {
    const usable = mpnLooksUsable(clientMpn, client.product_name || client.title || '');
    if (usable.ok && textContainsMpn(blob, clientMpn)) {
      score += 40;
      hits.mpn = true;
      reasons.push(`mpn ${clientMpn}`);
    }
  }

  if (brandAgrees(blob, client.brand)) {
    score += 15;
    hits.brand = true;
    reasons.push(`brand ${client.brand}`);
  }

  const cov = coverage(client.product_name || client.title, tile.title);
  score += Math.round(cov * 25);
  reasons.push(`name ${Math.round(cov * 100)}%`);

  const wantVariants = variantTokens(client.product_name || client.title);
  if (wantVariants.length) {
    const titleTokens = new Set(tokens(tile.title));
    const matched = wantVariants.filter((t) => titleTokens.has(t));
    if (matched.length) {
      score += Math.min(20, matched.length * 10);
      reasons.push(`variant ${matched.join(' ')}`);
    } else {
      score -= 10;
      reasons.push('variant missing');
    }
  }

  const wantPack = packSize(client.product_name || client.title);
  const tilePack = packSize(tile.title);
  if (wantPack && tilePack && wantPack !== tilePack) {
    score -= 15;
    reasons.push(`pack ${tilePack} != ${wantPack}`);
  }

  if (AFTERMARKET.test(tile.title)) {
    score -= 25;
    reasons.push('aftermarket wording');
  }
  if (!ACCESSORY_RE.test(client.product_name || '') && ACCESSORY_RE.test(tile.title)) {
    score -= 20;
    reasons.push('accessory wording');
  }
  if (tile.sponsored) {
    score -= 5;
    reasons.push('sponsored tile');
  }
  if (!tile.catalogid && !tile.gpcid && !tile.google_product_id) {
    score -= 12;
    reasons.push('no card ids');
  }

  let confidence = 'low';
  if (hits.gtin || (hits.mpn && hits.brand)) confidence = 'high';
  else if (hits.mpn || (hits.brand && cov >= 0.6)) confidence = 'medium';

  return { tile, score, confidence, coverage: cov, hits, reasons };
}

const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1, none: 0 };

function pickTile(tiles, client, options = {}) {
  const minConfidence = options.minConfidence || 'low';
  const ranked = (tiles || [])
    .map((tile) => scoreTile(tile, client))
    .sort((a, b) => b.score - a.score || CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence]);
  const best = ranked.find(
    (r) => CONFIDENCE_RANK[r.confidence] >= CONFIDENCE_RANK[minConfidence] && r.score > 0
  );
  return { best: best || null, ranked };
}

module.exports = {
  ACCESSORY_RE,
  tokens,
  coverage,
  variantTokens,
  packSize,
  scoreTile,
  pickTile,
  CONFIDENCE_RANK,
};
