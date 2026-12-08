const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { assert, assertEq } = require('./assert');
const { csvToObjects } = require('../csv');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-export-'));
fs.mkdirSync(path.join(tmp, 'data', 'products'), { recursive: true });

const product = {
  identifier: '1935391518553474765|2849136329033739572',
  product_name: 'Extech DO210 Dissolved Oxygen Meter',
  brand: 'Extech',
  mpn: 'DO210',
  gtin: '793950062104',
  client_price_usd: '318.74',
  search_query: 'Extech DO210 Dissolved Oxygen Meter',
  match_confidence: 'high',
  match_score: 80,
  match_reasons: 'mpn DO210; brand Extech; name 100%',
  match_section: 'Browse products',
  catalogid: '1935391518553474765',
  gpcid: '2849136329033739572',
  google_product_id: '5836335822505158750',
  card_url: 'https://www.google.com/search?ibp=oshop&prds=catalogid:1935391518553474765',
  card_title: 'Extech do210 Dissolved Oxygen Meter',
  card_brand: 'Extech',
  description: 'Compact, handheld meter, "quoted" and, comma heavy.',
  rating: 3.7,
  review_count: 3,
  price_typical_low: 359,
  price_typical_high: 360,
  price_best: 257.59,
  price_best_merchant: 'eBay - mattysworld2021',
  images: ['https://encrypted-tbn0.gstatic.com/main.png'],
  image_count: 1,
  specs: { Accuracy: '0.8 °C', 'Fluid Type': 'Water' },
  specs_count: 2,
  seller_count: 2,
  sponsored_seller_count: 1,
  seller_urls: 2,
  seller_list_complete: 'yes',
  status: 'ok',
  verdict_tier: 'VERIFIED_GTIN',
  competitor_count: 2,
  sellers: [
    {
      merchant: 'Global Test Supply',
      merchant_host: 'globaltestsupply.com',
      url: 'https://globaltestsupply.com/product/extech-do210',
      google_url: 'https://www.google.com/url?q=https://globaltestsupply.com/product/extech-do210',
      offer_title: 'Extech do210 Dissolved Oxygen Meter',
      price: 359,
      stock: 'In stock online',
      returns: '30-day returns',
      seller_rating: 4,
      badge: 'Most popular',
      section: 'All stores',
      sponsored: false,
    },
    {
      merchant: 'Test Equipment Depot',
      merchant_host: 'testequipmentdepot.com',
      url: 'https://www.testequipmentdepot.com/extech-do210',
      offer_title: 'Extech DO210 Compact Dissolved Oxygen Meter',
      price: 359,
      section: 'Sponsored stores',
      sponsored: true,
    },
  ],
};

fs.writeFileSync(path.join(tmp, 'data', 'products', '0.json'), JSON.stringify([product]));

function run(script, out) {
  const result = spawnSync(process.execPath, [path.join(ROOT, script)], {
    cwd: tmp,
    encoding: 'utf8',
    env: { ...process.env, OUT: out },
  });
  assertEq(result.status, 0, `${script} exits 0 (${result.stderr || result.stdout})`);
  return csvToObjects(fs.readFileSync(path.join(tmp, out), 'utf8'));
}

const products = run('export_csv.js', 'products.csv');
assertEq(products.length, 1, 'one product row');
assertEq(products[0].match_confidence, 'high', 'match confidence exported');
assertEq(products[0].specs, 'Accuracy: 0.8 °C | Fluid Type: Water', 'specs flattened');
assertEq(products[0].seller_count, '2', 'seller count exported');
assertEq(products[0].description, product.description, 'quotes and commas survive the csv');

assertEq(
  JSON.parse(products[0].sellers),
  ['https://globaltestsupply.com/product/extech-do210', 'https://www.testequipmentdepot.com/extech-do210'],
  'every seller url in one [] cell'
);

// Rows from the older card-mode flow still export.
fs.writeFileSync(
  path.join(tmp, 'data', 'products', '1.json'),
  JSON.stringify([
    {
      identifier: 'legacy',
      product_name: 'Orbit Cyclone II Rotating Sprinkler',
      status: 'ok',
      offer_list_complete: 'partial',
      offers: [{ merchant: 'Home Depot', price: 7.62, url: 'https://homedepot.com/p/1' }],
    },
  ])
);
const mixed = run('export_csv.js', 'products2.csv');
const legacy = mixed.find((row) => /Cyclone/.test(row.product_name));
assertEq(legacy.seller_count, '1', 'legacy offers counted as sellers');
assertEq(legacy.seller_list_complete, 'partial', 'legacy offer_list_complete reused');
assertEq(JSON.parse(legacy.sellers), ['https://homedepot.com/p/1'], 'legacy offer urls land in the same cell');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('test_export.js passed');
