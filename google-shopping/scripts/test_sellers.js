const { assert, assertEq } = require('./assert');
const { normalizeSellers, sellerStats, merchantUrl } = require('../sellers');

const payload = {
  url:
    'https://www.google.com/search?ibp=oshop&q=Extech+DO210&prds=catalogid:1935391518553474765,gpcid:2849136329033739572',
  headings: ['Buying options', 'Sponsored stores', 'All stores', 'Price history'],
  rows: [
    {
      section: 'Sponsored stores',
      lines: [
        'Test Equipment Depot',
        '$359.00',
        'Extech DO210 Compact Dissolved Oxygen Meter',
        '4.8/5',
        'Free',
        '30-day returns',
      ],
      titles: [],
      hrefs: ['https://www.google.com/aclk?sa=l&adurl=https%3A%2F%2Fwww.testequipmentdepot.com%2Fextech-do210'],
      images: [],
    },
    {
      section: 'All stores',
      lines: [
        'Most popular',
        'Global Test Supply',
        '$359.00',
        'Extech do210 Dissolved Oxygen Meter',
        'In stock online',
        'Free delivery between Sep 28 – Oct 1',
        '30-day returns',
        '4.0/5 (631)',
      ],
      titles: [],
      hrefs: ['https://www.google.com/url?q=https://globaltestsupply.com/product/extech-do210-dissolved-oxygen-meter'],
      images: [],
    },
    {
      section: 'All stores',
      lines: [
        'Best price',
        'InspectorTools',
        '$318.99',
        'Usually $359',
        'Compact Dissolved Oxygen Meter Extech DO210 | Extech',
        'In stock online',
        '4.9/5',
        'Free delivery by Sep 28',
        '30-day returns',
      ],
      titles: [],
      hrefs: ['https://www.google.com/url?q=https://inspectortools.com/compact-dissolved-oxygen-meter'],
      images: [],
    },
    {
      section: 'All stores',
      lines: ['eBay - mattysworld2021', '$257.59', '8% off $280', 'Pre-owned', 'In stock online', 'Delivery by Sep 29 $5.49'],
      titles: [],
      hrefs: ['https://www.google.com/url?q=https://www.ebay.com/itm/123456'],
      images: [],
    },
    {
      section: 'Price history',
      lines: ['$300.00'],
      titles: [],
      hrefs: [],
      images: [],
    },
  ],
};

const sellers = normalizeSellers(payload);
assertEq(sellers.length, 4, 'four seller rows, price-history chart dropped');

const sponsored = sellers.find((s) => s.sponsored);
assertEq(sponsored.merchant, 'Test Equipment Depot', 'sponsored merchant name');
assertEq(sponsored.merchant_host, 'testequipmentdepot.com', 'ad url unwrapped to the merchant host');

const popular = sellers.find((s) => s.merchant === 'Global Test Supply');
assertEq(popular.url, 'https://globaltestsupply.com/product/extech-do210-dissolved-oxygen-meter', 'seller url');
assertEq(popular.price, 359, 'seller price');
assertEq(popular.stock, 'In stock online', 'stock wording');
assertEq(popular.returns, '30-day returns', 'returns wording');
assertEq(popular.seller_rating, 4, 'store rating');
assertEq(popular.seller_reviews, 631, 'store review count');
assertEq(popular.badge, 'Most popular', 'group badge');
assertEq(
  popular.offer_title,
  'Extech do210 Dissolved Oxygen Meter',
  "the store's own listing title, not the Google title"
);
assert(/Free delivery between/.test(popular.delivery), 'delivery wording');

const best = sellers.find((s) => s.merchant === 'InspectorTools');
assertEq(best.price, 318.99, 'best price row');
assertEq(best.old_price, 359, 'was-price kept');

const used = sellers.find((s) => /ebay/i.test(s.merchant));
assertEq(used.stock, 'Pre-owned', 'pre-owned flagged before in-stock');

const stats = sellerStats(sellers);
assertEq(stats.seller_count, 4, 'seller count');
assertEq(stats.sponsored_seller_count, 1, 'sponsored count');
assertEq(stats.seller_urls, 4, 'every row has a merchant url');
assertEq(stats.price_best, 257.59, 'cheapest offer');
assertEq(stats.price_max, 359, 'dearest offer');

assertEq(
  merchantUrl(['https://www.google.com/search?q=something']).url,
  '',
  'a google search link is not a seller url'
);

console.log('test_sellers.js passed');
