const { assert, assertEq } = require('./assert');
const { rowFromProduct } = require('../product_row');

const task = {
  product_name: 'Extech DO210 Dissolved Oxygen Meter',
  brand: 'Extech',
  mpn: 'DO210',
  gtin: '793950062104',
  client_price_usd: '318.74',
  client_url: 'https://inspectortools.com/compact-dissolved-oxygen-meter-extech-do210',
  density: 'dense',
  sellers_seen_by_api: 27,
};

const tile = {
  title: 'Extech do210 Dissolved Oxygen Meter',
  section: 'Browse products',
  sponsored: false,
  price: 359,
  merchant: 'Global Test...',
  catalogid: '1935391518553474765',
  gpcid: '2849136329033739572',
};

const result = {
  status: 'ok',
  search_query: 'Extech DO210 Dissolved Oxygen Meter',
  search_url: 'https://www.google.com/search?q=Extech+DO210&gl=us&hl=en&udm=28',
  card_url: 'https://www.google.com/search?ibp=oshop&prds=catalogid:1935391518553474765',
  match: { tile, score: 80, confidence: 'high', reasons: ['mpn DO210', 'brand Extech'] },
  ranked: [{ tile, score: 80, confidence: 'high', reasons: ['mpn DO210'] }],
  expansion: { more_left: false, rounds: [{ clicked: 'More stores', prices: 22 }] },
  product: {
    card_title: 'Extech do210 Dissolved Oxygen Meter',
    description: 'Compact, handheld meter.',
    brand: 'Extech',
    mpn: 'DO210',
    gtin: '793950062104',
    rating: 3.7,
    review_count: 3,
    price_typical_low: 359,
    price_typical_high: 360,
    images: ['https://example.com/1.png', 'https://example.com/2.png'],
    specs: { 'IP Rating': 'Waterproof', Model: 'DO210' },
    specs_count: 2,
    catalogid: '1935391518553474765',
    gpcid: '2849136329033739572',
    google_product_id: '5836335822505158750',
  },
  sellers: [
    {
      merchant: 'Global Test Supply',
      merchant_host: 'globaltestsupply.com',
      url: 'https://globaltestsupply.com/product/extech-do210',
      price: 359,
      sponsored: false,
    },
    {
      merchant: 'InspectorTools',
      merchant_host: 'inspectortools.com',
      url: 'https://inspectortools.com/compact-dissolved-oxygen-meter-extech-do210',
      price: 318.99,
      sponsored: false,
    },
    {
      merchant: 'Test Equipment Depot',
      merchant_host: 'testequipmentdepot.com',
      url: 'https://www.testequipmentdepot.com/extech-do210',
      price: 359,
      sponsored: true,
    },
  ],
};

const row = rowFromProduct(task, result, { merchantAliases: ['inspectortools.com'] });

assertEq(row.identifier, '1935391518553474765|2849136329033739572', 'identifier is the card id pair');
assertEq(row.status, 'ok', 'status');
assertEq(row.match_confidence, 'high', 'match confidence kept for review');
assertEq(row.match_reasons, 'mpn DO210; brand Extech', 'match reasons kept for review');
assertEq(row.match_section, 'Browse products', 'section the product was found in');
assertEq(row.verdict_tier, 'VERIFIED_GTIN', 'gtin from the spec table proves the card');
assertEq(row.seller_count, 3, 'seller count');
assertEq(row.sponsored_seller_count, 1, 'sponsored sellers counted separately');
assertEq(row.seller_urls, 3, 'seller urls counted');
assertEq(row.seller_list_complete, 'yes', 'no More stores button left');
assertEq(row.price_best, 318.99, 'cheapest seller');
assertEq(row.price_best_merchant, 'InspectorTools', 'cheapest seller name');
assertEq(row.competitor_count, 2, "the client's own listing is not a competitor");
assertEq(row.image_count, 2, 'image count');
assertEq(row.specs_count, 2, 'spec count');
assertEq(row.sellers.length, 3, 'sellers travel with the row for the sellers csv');
assert(row.candidates.length >= 1, 'runner-up tiles kept for review');

const unmatched = rowFromProduct(task, {
  status: 'no_match',
  search_query: 'Extech DO210',
  search_url: 'https://www.google.com/search?q=Extech+DO210&udm=28',
  ranked: [{ tile, score: 12, confidence: 'low', reasons: ['name 40%'] }],
});
assertEq(unmatched.status, 'no_match', 'unmatched status');
assertEq(unmatched.verdict_tier, '', 'no verdict when we never opened a card');
assertEq(unmatched.competitor_count, null, 'no competitor count when we never looked');
assertEq(unmatched.seller_count, 0, 'no sellers');
assertEq(unmatched.seller_list_complete, 'unknown', 'seller completeness unknown');
assert(unmatched.candidates.length === 1, 'rejected tiles are still reported');

const empty = rowFromProduct(task, { ...result, status: 'looked_empty', sellers: [] });
assertEq(empty.seller_count, 0, 'looked_empty has no sellers');
assertEq(empty.competitor_count, null, 'looked_empty claims no competitor count');
assert(empty.verdict_tier, 'looked_empty still reports how the card was proved');

console.log('test_product_row.js passed');
