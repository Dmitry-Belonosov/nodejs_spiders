const { assert, assertEq } = require('./assert');
const { normalizeSerp, matchableTiles, tileFromRaw } = require('../serp');

const SERP_URL =
  'https://www.google.com/search?q=Extech+DO210+Dissolved+Oxygen+Meter&gl=us&hl=en&udm=28';

const payload = {
  url: SERP_URL,
  page_title: 'Extech DO210 Dissolved Oxygen Meter - Google Shopping',
  headings: ['Refine results', 'Sponsored Products', 'Browse products'],
  tiles: [
    {
      section: 'Sponsored Products',
      lines: ['Extech DO210 Compact...', '$359.00', 'Test Equipme...', 'Free'],
      titles: ['Extech DO210 Compact Dissolved Oxygen Meter'],
      prices: ['$359.00'],
      href: 'https://www.google.com/aclk?sa=l&adurl=https://testequipmentdepot.com/extech-do210',
      hrefs: [],
      image: 'https://encrypted-tbn0.gstatic.com/sponsored.png',
    },
    {
      section: 'Browse products',
      lines: [
        'Extech do210 Dissolved Oxygen Meter',
        '$359.00',
        'Global Test... & more',
        'Free delivery',
        '30-day returns',
        '3.7 ★★★ (3)',
      ],
      titles: ['Extech do210 Dissolved Oxygen Meter'],
      prices: ['$359.00'],
      href:
        'https://www.google.com/search?ibp=oshop&q=Extech+DO210&prds=catalogid:1935391518553474765,gpcid:2849136329033739572',
      hrefs: [],
      image: 'https://encrypted-tbn0.gstatic.com/browse.png',
    },
    {
      section: 'Browse products',
      lines: ['Extech ExStik II Dissolved...', '$461.99', 'Usually $593', 'ValueTronics & more', 'Free delivery'],
      titles: ['Extech ExStik II Dissolved Oxygen Kit'],
      prices: ['$461.99', '$593'],
      href: 'https://www.google.com/shopping/product/12345678?gl=us',
      hrefs: [],
      image: '',
    },
  ],
};

const serp = normalizeSerp(payload);
assertEq(serp.tiles.length, 3, 'all tiles normalized');
assertEq(serp.has_browse_section, true, 'Browse products heading detected');
assertEq(serp.browse_tiles.length, 2, 'two organic tiles');
assertEq(serp.sponsored_tiles.length, 1, 'one sponsored tile');
assertEq(
  matchableTiles(serp).every((t) => !t.sponsored),
  true,
  'sponsored carousel is never matched against'
);

const target = serp.browse_tiles[0];
assertEq(target.catalogid, '1935391518553474765', 'catalogid from tile href');
assertEq(target.gpcid, '2849136329033739572', 'gpcid from tile href');
assertEq(target.price, 359, 'tile price');
assertEq(target.rating, 3.7, 'tile rating');
assertEq(target.review_count, 3, 'tile review count');
assertEq(target.merchant, 'Global Test...', 'merchant line, truncation kept');
assertEq(target.merchant_more, true, '"& more" means several sellers');
assertEq(target.returns, '30-day returns', 'returns badge');
assert(/prds=catalogid:1935391518553474765/.test(target.card_url), 'card url rebuilt from ids');

const kit = serp.browse_tiles[1];
assertEq(kit.google_product_id, '12345678', 'shopping/product id captured');
assertEq(kit.old_price, 593, 'strikethrough price kept as old_price');

const untitled = tileFromRaw(
  {
    section: 'Browse products',
    lines: ['$99.00', 'Yewhick', 'Free delivery'],
    titles: ['Digital Dissolved Oxygen Meter'],
    prices: ['$99.00'],
    href: '',
    hrefs: [],
    image: '',
  },
  SERP_URL
);
assertEq(untitled.title, 'Digital Dissolved Oxygen Meter', 'title falls back to aria-label/alt');

console.log('test_serp.js passed');
