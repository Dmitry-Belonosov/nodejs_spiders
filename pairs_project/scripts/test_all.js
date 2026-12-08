#!/usr/bin/env node
/** Offline tests: robots, status, field picking, file names (no Chrome, no network). */
const assert = require('assert/strict');
const { parseRobots, checkRobots } = require('../lib/robots');
const { buildFields, classify, pickProduct, nameOverlap, gtinValid, money, boxFromDescription, looksLikeCode } = require('../lib/fields');
const { fileName, pageStems } = require('../lib/output');
const { shopifyOriginal } = require('../lib/sites');

const UA = 'Mozilla/5.0 (Macintosh) Chrome/132.0.0.0 Safari/537.36';

const raw = (over = {}) => ({
  title: 'Russell Hobbs Sandwich Maker | John Lewis',
  url: 'https://www.johnlewis.com/x/p114355423',
  h1: 'Russell Hobbs Creations Easy Clean Sandwich Maker, Black',
  ldBlocks: [],
  ldNodes: [],
  metas: {},
  microdata: {},
  mainFound: true,
  mainText: 'Russell Hobbs Creations Easy Clean Sandwich Maker, Black £24.00 Model 26800',
  bodyText: '',
  specs: [],
  boxText: '',
  selected: [],
  breadcrumb: '',
  priceText: '£24.00',
  wasPriceText: '',
  description: '',
  images: [],
  galleryFound: true,
  ...over,
});
const row = { url_id: 'JohnLewis:114355423', url: 'https://www.johnlewis.com/x/p114355423', name_in_feed: 'Russell Hobbs Creations Sandwich Maker Black', model_number_in_feed: '26800', possible_difference: 'colour' };
const nav = { httpStatus: 200, finalUrl: row.url };

const tests = [
  ['robots: longest match wins, Allow wins a tie, wildcards', () => {
    const g = parseRobots('User-agent: *\nDisallow: /search\nDisallow: /*?sort=\nAllow: /search/help\n\nUser-agent: Googlebot\nDisallow: /');
    assert.equal(checkRobots(g, '/product/1', UA).allowed, true);
    assert.equal(checkRobots(g, '/search?q=1', UA).allowed, false);
    assert.equal(checkRobots(g, '/search/help', UA).allowed, true);
    assert.equal(checkRobots(g, '/c/tv?sort=price', UA).allowed, false);
    assert.equal(checkRobots(parseRobots(''), '/x', UA).allowed, true);
    assert.equal(checkRobots(parseRobots('User-agent: *\nDisallow:'), '/x', UA).allowed, true);
  }],
  ['file names: ":" and unsafe characters → "_"', () => {
    assert.equal(fileName('JohnLewis:114355423'), 'JohnLewis_114355423');
    assert.equal(fileName('AppDirect:a1/bredon1wh'), 'AppDirect_a1_bredon1wh');
    assert.equal(fileName('AppCity:combi 2.2 flex ch'), 'AppCity_combi_2.2_flex_ch');
    assert.equal(fileName('MarksElectrical:2.2+frblk'), 'MarksElectrical_2.2+frblk');
    assert.ok(pageStems('AO:mh7m4kn/a').includes('AO_mh7m4kn-a'));
    assert.equal(pageStems('AO:mh7m4kn/a', 'AO_mh7m4kn-a')[0], 'AO_mh7m4kn-a');
    assert.equal(pageStems('JohnLewis:114355423')[0], 'JohnLewis_114355423');
  }],
  ['values: money, GTIN check digit, name overlap', () => {
    assert.equal(money('£1,249.00'), '1249');
    assert.equal(money('Now £24.99 inc VAT'), '24.99');
    assert.equal(gtinValid('04059952611488'), true);
    assert.equal(gtinValid('04059952611489'), false);
    assert.ok(nameOverlap('Bosch EASYGRASSCUT 26 - Grass Trimmer - Green', 'Bosch EasyGrassCut 26 Grass Trimmer') > 0.7);
    assert.ok(nameOverlap('Bosch EASYGRASSCUT 26 - Grass Trimmer - Green', 'Garden Tools | Shop all') < 0.3);
  }],
  ['JSON-LD first, spec table second; disagreements go to notes', () => {
    const ld = { '@type': 'Product', name: 'Russell Hobbs Creations Easy Clean Sandwich Maker, Black', mpn: '26800', gtin13: '5038061105230', sku: '114355423', color: 'Black', brand: { '@type': 'Brand', name: 'Russell Hobbs' }, offers: { price: '24.00', priceCurrency: 'GBP', availability: 'https://schema.org/InStock', itemCondition: 'https://schema.org/NewCondition' } };
    const r = buildFields(raw({ ldNodes: [ld], ldBlocks: [JSON.stringify(ld)], specs: [['Manufacturer part number (MPN)', '26800X', 'table'], ['Dimensions', 'H10.50 x W23 x D23.50cm', 'table'], ['Power', '820.00W', 'table'], ['Delivery', '£4.50', 'table']] }), row, nav);
    assert.equal(r.status, 'ok');
    assert.equal(r.fields.model_number, '26800');
    assert.match(r.notes.join(), /model numbers differ: 26800 \(JSON-LD mpn\) vs 26800X/);
    assert.equal(r.fields.brand, 'Russell Hobbs');
    assert.equal(r.fields.price_gbp, '24');
    assert.equal(r.fields.in_stock, 'yes');
    assert.equal(r.fields.condition, 'new');
    assert.equal(r.fields.colour, 'Black');
    assert.equal(r.fields.size_dimensions, 'H10.50 x W23 x D23.50cm');
    assert.equal(r.fields.capacity, '820.00W');
    assert.ok(!/Delivery/.test(r.fields.key_specs_json));
  }],
  ['ProductGroup: the variant tied to the URL is the selected item', () => {
    const g = { '@type': 'ProductGroup', name: 'Phone', brand: 'X', hasVariant: [
      { '@type': 'Product', name: 'Phone Blue', color: 'Blue', sku: 'B', url: 'https://s.co/p/1?v=blue', offers: { price: 10 } },
      { '@type': 'Product', name: 'Phone Black', color: 'Black', sku: 'K', url: 'https://s.co/p/1', offers: { price: 12 } },
    ] };
    const r = buildFields(raw({ url: 'https://s.co/p/1', h1: 'Phone', ldNodes: [g], mainText: 'Phone' }), { ...row, url: 'https://s.co/p/1', name_in_feed: 'Phone Black', model_number_in_feed: '' }, { httpStatus: 200, finalUrl: 'https://s.co/p/1' });
    assert.equal(r.fields.colour, 'Black');
    assert.equal(r.fields.retailer_sku, 'K');
    assert.equal(r.fields.price_gbp, '12');
  }],
  ['box contents from a description; model numbers must look like codes', () => {
    assert.equal(boxFromDescription('Great mugs.\n\n Contents:\n\nCricut Mug Press\n2x Blank Mugs (350ml)\nHeat Resistant Tape\n'), 'Cricut Mug Press; 2x Blank Mugs (350ml); Heat Resistant Tape');
    assert.equal(boxFromDescription('No list here'), '');
    assert.equal(looksLikeCode('Mug Press Gift Bundle'), false);
    assert.equal(looksLikeCode('LFO7114AU4B'), true);
    assert.equal(looksLikeCode('26800'), true);
  }],
  ['Currys: retailer code in gtin13 is dropped; dataLayer mpn and the feed barcode are kept', () => {
    const ld = { '@type': 'Product', name: 'XBOX Wireless Controller (Red) & Twin Docking Station', sku: '10256978', gtin13: '10256978', brand: 'Xbox' };
    const r = buildFields(raw({
      h1: 'XBOX Wireless Controller (Red) & Twin Docking Station',
      mainText: 'XBOX Wireless Controller (Red) & Twin Docking Station',
      ldNodes: [ld],
      priceText: '£59.99',
      dataLayerProducts: [
        { sku: '381168', id: '10256978', name: 'XBOX Wireless Controller (Red) & Twin Docking Station', ean: [], mpn: '' },
        { sku: '706991', id: '10220320', name: 'XBOX Wireless Controller - Pulse Red', ean: ['196388518203', '889842707113'], mpn: 'QAU-00021' },
        { sku: '390301', id: '10263631', name: 'ADX FireStrom Core HS10 Gaming Headset - Black', ean: ['5017416828833'], mpn: 'HS10' },
      ],
    }), { ...row, url_id: 'Currys:381168', name_in_feed: 'XBOX Wireless Controller (Red) & Twin Docking Station', model_number_in_feed: '', barcode_in_feed: '196388518203' }, nav);
    assert.equal(r.fields.gtin_ean, '196388518203');
    assert.equal(r.fields.retailer_sku, '10256978');
    assert.equal(r.fields.model_number, 'QAU-00021');
    assert.match(r.notes.join(), /retailer product code/);
    assert.doesNotMatch(r.notes.join(), /5017416828833/);
  }],
  ['John Lewis: Manufacturer part number (MPN) beats Flix retailer code', () => {
    const ld = { '@type': 'Product', name: 'Sage Paradice 9 Food Processor, Almond Nougat', sku: '112733673', brand: 'Sage' };
    const r = buildFields(raw({
      h1: 'Sage Paradice 9 Food Processor, Almond Nougat',
      mainText: 'Sage Paradice 9 Food Processor, Almond Nougat',
      ldNodes: [ld],
      priceText: '£299',
      mpnValues: ['112733673'],
      specs: [
        ['Manufacturer part number (MPN)', 'SFP638ALM4GUK1', 'table'],
        ['Model name / number', 'SFP638ALM4GUK1', 'table'],
        ['Colour', 'Almond Nougat', 'table'],
      ],
    }), { ...row, url_id: 'JohnLewis:112733673', name_in_feed: 'Sage Paradice 9 Food Processor Almond Nougat', model_number_in_feed: '', barcode_in_feed: '' }, nav);
    assert.equal(r.fields.model_number, 'SFP638ALM4GUK1');
    assert.equal(r.fields.retailer_sku, '112733673');
    assert.match(r.notes.join(), /ignored retailer code "112733673"/);
  }],
  ['model from page text only when nothing is labelled', () => {
    const r = buildFields(raw(), row, nav);
    assert.equal(r.fields.model_number, '26800');
    assert.match(r.notes.join(), /feed model number appears in the page text/);
  }],
  ['status: bot check, refusal, not found, other product, unavailable', () => {
    const base = { httpStatus: 200, finalUrl: row.url, title: '', h1: '', bodyText: '', mainText: '', hasProduct: false, price: '', productName: '', modelOnPage: false };
    assert.equal(classify(row, { ...base, httpStatus: 403, title: 'Just a moment...' }).status, 'bot_check');
    assert.equal(classify(row, { ...base, httpStatus: 403, title: 'Access Denied' }).status, 'blocked');
    assert.equal(classify(row, { ...base, httpStatus: 403, title: 'Attention Required! | Cloudflare', bodyText: 'Sorry, you have been blocked', htmlHint: 'challenge-platform' }).status, 'blocked');
    assert.equal(classify(row, { ...base, finalUrl: 'chrome-error://chromewebdata/' }).status, 'error');
    assert.equal(classify(row, { ...base, httpStatus: 404, title: 'Oops' }).status, 'not_found');
    assert.equal(classify(row, { ...base, finalUrl: 'https://www.johnlewis.com/browse/electricals', title: 'Electricals' }).status, 'redirected_to_other_product');
    assert.equal(classify(row, { ...base, hasProduct: true, h1: 'Tefal Toaster', productName: 'Tefal Toaster' }).status, 'redirected_to_other_product');
    assert.equal(classify(row, { ...base, hasProduct: true, h1: row.name_in_feed, productName: row.name_in_feed, mainText: 'This product is no longer available' }).status, 'product_unavailable');
    assert.equal(classify(row, { ...base, h1: '', title: 'AO', bodyText: 'Sorry, this product is no longer available' }).status, 'product_unavailable');
    assert.equal(classify(row, { ...base, h1: row.name_in_feed, productName: row.name_in_feed, price: '705', hasProduct: false }).status, 'ok');
    assert.equal(classify(row, { ...base, hasProduct: true, h1: row.name_in_feed, productName: row.name_in_feed, htmlHint: 'datadome' }).status, 'ok');
  }],
  ['Currys: JSON-LD Product with mpn is preferred; JL letter-only MPN kept', () => {
    const a = { '@type': 'Product', name: 'Sage Bambino', sku: '10280125' };
    const b = { '@type': 'Product', name: 'Sage Bambino', sku: '10280125', mpn: 'SES500BST4GUK1' };
    assert.equal(pickProduct([a, b], row.url, []).mpn, 'SES500BST4GUK1');
    const r = buildFields(raw({
      h1: 'Dualit Classic Kettle',
      priceText: '£129',
      specs: [['Manufacturer part number (MPN)', 'DSHERTKHPC', 'table']],
    }), { ...row, url_id: 'JohnLewis:113545533', name_in_feed: 'Dualit Classic Kettle', model_number_in_feed: '', barcode_in_feed: '' }, nav);
    assert.equal(r.fields.model_number, 'DSHERTKHPC');
  }],
  ['images: gallery first, deduped, Shopify originals', () => {
    assert.equal(shopifyOriginal('https://cdn.shopify.com/s/files/1/a/products/tap_800x800.jpg?v=1&width=400'), 'https://cdn.shopify.com/s/files/1/a/products/tap.jpg?v=1');
    const ld = { '@type': 'Product', name: row.name_in_feed, image: ['https://img.co/1.jpg', 'https://img.co/3.jpg'] };
    const r = buildFields(raw({ ldNodes: [ld], images: ['https://img.co/1.jpg?w=200', 'https://img.co/2.jpg'] }), row, nav);
    assert.deepEqual(r.images, ['https://img.co/1.jpg?w=200', 'https://img.co/2.jpg', 'https://img.co/3.jpg']);
  }],
];

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`ok   ${name}`);
    } catch (e) {
      failed += 1;
      console.log(`FAIL ${name}\n     ${e.message}`);
    }
  }
  console.log(failed ? `${failed} failed` : `all ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
