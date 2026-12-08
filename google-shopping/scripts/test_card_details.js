const { assert, assertEq } = require('./assert');
const { normalizeCard, dedupeSpecs } = require('../card_details');

const description =
  'Compact, handheld meter for quick measurements of dissolved oxygen, % oxygen, and temperature in water. ' +
  'The Extech DO210 dissolved oxygen meter is a compact, handheld instrument designed to take quick, accurate ' +
  'measurements of dissolved oxygen or % oxygen plus temperature in water.';

const payload = {
  url:
    'https://www.google.com/search?ibp=oshop&q=Extech+DO210&prds=catalogid:1935391518553474765,gpcid:2849136329033739572&gl=us&hl=en&udm=28',
  page_title: 'Extech do210 Dissolved Oxygen Meter - Google Shopping',
  h1: 'Extech do210 Dissolved Oxygen Meter',
  headings: ['Buying options', 'About this product', 'User reviews'],
  body_text: [
    'Extech do210 Dissolved Oxygen Meter',
    '3.7 (3 user reviews)',
    'Typically $359–$360',
    'Buying options',
    'Most popular Global Test Supply $359.00',
  ].join(' '),
  specs: [
    { key: 'Accuracy', value: '0.8 °C (temp accuracy)' },
    { key: 'Fluid Type', value: 'Water' },
    { key: 'Device Type', value: 'Dissolved Oxygen Meter' },
    { key: 'Measuring Range', value: '0 % to 100 % (DO concentration)' },
    { key: 'Power Source', value: '9V Battery' },
    { key: 'Brand', value: 'Extech' },
    { key: 'Model', value: 'DO210' },
    { key: 'UPC', value: '793950062104' },
    { key: 'Sponsored', value: 'Test Equipment Depot' },
    { key: 'Total', value: '$359.00 +tax' },
    { key: '12', value: '34' },
  ],
  descriptions: [description, 'Cookie banner text that is long enough to be picked up by the scraper but unrelated.'],
  images: [
    'https://encrypted-tbn0.gstatic.com/main.png',
    'https://encrypted-tbn0.gstatic.com/side.png',
  ],
  product_links: ['https://www.google.com/shopping/product/5836335822505158750?gl=us'],
};

const card = normalizeCard(payload);
assertEq(card.card_title, 'Extech do210 Dissolved Oxygen Meter', 'card title from h1');
assertEq(card.rating, 3.7, 'rating');
assertEq(card.review_count, 3, 'review count');
assertEq(card.price_typical_low, 359, 'typical range low');
assertEq(card.price_typical_high, 360, 'typical range high');
assertEq(card.brand, 'Extech', 'brand from specs');
assertEq(card.mpn, 'DO210', 'model from specs');
assertEq(card.gtin, '793950062104', 'upc from specs');
assertEq(card.catalogid, '1935391518553474765', 'catalogid from card url');
assertEq(card.gpcid, '2849136329033739572', 'gpcid from card url');
assertEq(card.google_product_id, '5836335822505158750', 'shopping/product id from links');
assertEq(card.images.length, 2, 'gallery images');
assertEq(card.description, description, 'description is the block that matches the title');
assertEq(card.specs.Accuracy, '0.8 °C (temp accuracy)', 'spec value kept');
assertEq(card.specs.Sponsored, undefined, 'seller chrome is not a spec');
assertEq(card.specs.Total, undefined, 'price rows are not specs');
assertEq(card.specs['12'], undefined, 'numeric keys dropped');
assert(card.specs_count >= 8, `spec count ${card.specs_count}`);

assertEq(
  dedupeSpecs([
    { key: 'Material', value: 'ABS' },
    { key: 'Material', value: 'ABS plastic housing' },
  ]).Material,
  'ABS plastic housing',
  'duplicate spec keys keep the fuller value'
);

console.log('test_card_details.js passed');
