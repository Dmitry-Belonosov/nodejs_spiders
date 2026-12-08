/**
 * Turn one crawl result into the row the client gets.
 *
 * Kept out of the worker so the exported shape can be tested without a browser:
 * this is the contract the CSV and JSONL are built from.
 */
const { proveCard, competitorOffers } = require('./proof');
const { sellerStats } = require('./sellers');

function clientFromTask(data, aliases = []) {
  return {
    product_name: data.product_name,
    title: data.product_name,
    brand: data.brand,
    mpn: data.mpn,
    gtin: data.gtin,
    productUrl: data.client_url || '',
    client_price_usd: data.client_price_usd,
    merchantAliases: aliases,
  };
}

function summarizeCandidates(ranked) {
  return (ranked || []).slice(0, 8).map((entry) => ({
    title: entry.tile.title,
    price: entry.tile.price,
    merchant: entry.tile.merchant,
    section: entry.tile.section,
    sponsored: entry.tile.sponsored,
    catalogid: entry.tile.catalogid,
    gpcid: entry.tile.gpcid,
    score: entry.score,
    confidence: entry.confidence,
    reasons: (entry.reasons || []).join('; '),
  }));
}

function rowFromProduct(task, result, options = {}) {
  const client = clientFromTask(task, options.merchantAliases || []);
  const product = result.product || {};
  const sellers = result.sellers || [];
  const stats = sellerStats(sellers);
  const offers = sellers.map((seller) => ({
    merchant: seller.merchant,
    price: seller.price,
    url: seller.url,
    title: seller.offer_title,
    gtin: '',
    mpn: '',
  }));
  // The spec table is where a gtin/mpn usually shows up, so it is part of the
  // text proveCard() looks through.
  const specsBlob = Object.entries(product.specs || {})
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
  const proof = proveCard(
    {
      title: [product.card_title, specsBlob].filter(Boolean).join('\n'),
      brand: product.brand || task.brand,
      gtin: product.gtin,
      mpn: product.mpn,
      catalogid: product.catalogid,
      gpcid: product.gpcid,
      offers,
    },
    client
  );
  const competitors = competitorOffers({ offers }, client);
  const status = result.status || 'fetch_failed';
  const looked = status === 'ok' || status === 'looked_empty';
  const expansion = result.expansion || {};
  const catalogid = product.catalogid || '';
  const gpcid = product.gpcid || '';
  const match = result.match || null;
  return {
    identifier:
      catalogid && gpcid
        ? `${catalogid}|${gpcid}`
        : product.google_product_id || `${task.product_name}|${task.mpn || ''}`,
    product_name: task.product_name,
    brand: task.brand,
    mpn: task.mpn || '',
    gtin: task.gtin || '',
    client_price_usd: task.client_price_usd,
    client_url: task.client_url || '',

    search_query: result.search_query || '',
    search_url: result.search_url || '',
    match_confidence: match ? match.confidence : '',
    match_score: match ? match.score : '',
    match_reasons: match ? (match.reasons || []).join('; ') : '',
    match_section: match ? match.tile.section : '',
    match_title: match ? match.tile.title : '',

    catalogid,
    gpcid,
    google_product_id: product.google_product_id || '',
    card_url: result.card_url || '',
    card_title: product.card_title || '',
    card_brand: product.brand || '',
    card_mpn: product.mpn || '',
    card_gtin: product.gtin || '',
    description: product.description || '',
    rating: product.rating == null ? '' : product.rating,
    review_count: product.review_count == null ? '' : product.review_count,
    price_typical_low: product.price_typical_low == null ? '' : product.price_typical_low,
    price_typical_high: product.price_typical_high == null ? '' : product.price_typical_high,
    price_best: stats.price_best == null ? '' : stats.price_best,
    price_best_merchant: stats.price_best_merchant,
    price_max: stats.price_max == null ? '' : stats.price_max,
    images: product.images || [],
    image_count: (product.images || []).length,
    specs: product.specs || {},
    specs_count: product.specs_count || 0,

    seller_count: stats.seller_count,
    sponsored_seller_count: stats.sponsored_seller_count,
    seller_urls: stats.seller_urls,
    seller_list_complete:
      expansion.more_left === undefined ? 'unknown' : expansion.more_left ? 'partial' : 'yes',
    sellers_seen_by_api: task.sellers_seen_by_api == null ? '' : task.sellers_seen_by_api,
    density: task.density || '',

    status,
    verdict_tier: looked ? proof.tier : '',
    proof_detail: looked ? proof.detail : '',
    competitor_count: status === 'ok' ? competitors.length : null,
    note: options.note || task.note || '',

    sellers,
    candidates: summarizeCandidates(result.ranked),
  };
}

module.exports = { clientFromTask, summarizeCandidates, rowFromProduct };
