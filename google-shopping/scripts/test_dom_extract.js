#!/usr/bin/env node
/**
 * Runs the in-page extractors in a real Chrome against local fixtures that
 * mimic the Shopping layout. Unit tests cover the normalizers; this covers the
 * part that can only break inside a browser: what counts as a tile, what the
 * nearest heading is, and whether "More details" / "More stores" get clicked.
 *
 * No network and no Google: the fixtures are served from 127.0.0.1.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const puppeteer = require('puppeteer-core');
const { assert, assertEq } = require('./assert');
const { detectChrome, installHint } = require('../chrome');
const { serpScript, normalizeSerp, matchableTiles } = require('../serp');
const { cardScript, normalizeCard } = require('../card_details');
const { sellersScript, normalizeSellers } = require('../sellers');
const { expandProductDetails, expandSellerList } = require('../page_actions');
const { pickTile } = require('../match');

const DIR = path.join(__dirname, 'fixtures', 'live');
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAYAAABw4pVUAAAAJUlEQVR42u3QMQEAAAgCoPy/9J3hARQAAAAAAAAAAAAAAAAAAOALZk4AAX2HmtsAAAAASUVORK5CYII=',
  'base64'
);

function serve() {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(String(req.url).split('?')[0]).replace(/^\//, '') || 'serp.html';
    if (name === 'pixel.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(PIXEL);
      return;
    }
    const file = path.join(DIR, path.basename(name));
    if (!fs.existsSync(file)) {
      res.writeHead(404);
      res.end('no');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function main() {
  const chrome = detectChrome();
  if (!chrome) {
    console.log(`skipped — ${installHint()}`);
    return;
  }
  const { server, port } = await serve();
  const base = `http://127.0.0.1:${port}`;
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check', '--lang=en-US'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });

    /* ------------------------------------------------- step 2 and 3: search */
    await page.goto(`${base}/serp.html`, { waitUntil: 'load' });
    const serp = normalizeSerp(await page.evaluate(serpScript()));
    assert(serp.has_browse_section, 'Browse products heading found in a real DOM');
    assertEq(serp.browse_tiles.length, 4, `4 organic tiles (got ${serp.browse_tiles.length})`);
    assertEq(serp.sponsored_tiles.length, 2, `2 sponsored tiles (got ${serp.sponsored_tiles.length})`);
    assert(
      matchableTiles(serp).every((tile) => !tile.sponsored),
      'sponsored carousel excluded from matching'
    );

    const client = {
      product_name: 'Extech DO210 Dissolved Oxygen Meter',
      brand: 'Extech',
      mpn: 'DO210',
      gtin: '793950062104',
    };
    const picked = pickTile(matchableTiles(serp), client);
    assert(picked.best, 'a tile matched');
    assertEq(picked.best.tile.catalogid, '1935391518553474765', 'matched the DO210 card, not a sibling');
    assertEq(picked.best.confidence, 'high', 'confidence high');
    assertEq(picked.best.tile.price, 359, 'tile price read from the DOM');
    assertEq(picked.best.tile.rating, 3.7, 'tile rating read from the DOM');

    /* ------------------------------------------ steps 4 and 5: card + sellers */
    await page.goto(`${base}/card.html`, { waitUntil: 'load' });

    const opened = await expandProductDetails(page);
    assert(opened.length >= 1, `clicked More details (${opened.join(', ') || 'nothing'})`);
    const product = normalizeCard(await page.evaluate(cardScript()));
    assert(product.specs_count >= 13, `spec table collected (${product.specs_count} pairs)`);
    assertEq(product.card_title, 'Extech do210 Dissolved Oxygen Meter', 'card title');
    assertEq(product.rating, 3.7, 'card rating');
    assertEq(product.review_count, 3, 'card review count');
    assertEq(product.price_typical_low, 359, 'typical low');
    assertEq(product.price_typical_high, 360, 'typical high');
    assertEq(product.mpn, 'DO210', 'model from the spec table');
    assertEq(product.gtin, '793950062104', 'upc from the spec table');
    assertEq(product.specs['IP Rating'], 'Waterproof', 'spec value');
    assert(product.images.length >= 3, `gallery images (${product.images.length})`);
    assert(/handheld meter/i.test(product.description), 'description picked up');

    const expansion = await expandSellerList(page, { maxRounds: 3 });
    assert(
      expansion.rounds.some((round) => /more stores/i.test(round.clicked)),
      'clicked More stores'
    );
    assertEq(expansion.more_left, false, 'no unexpanded store button left');
    const sellers = normalizeSellers(await page.evaluate(sellersScript()));
    assertEq(sellers.length, 6, `6 sellers total (got ${sellers.length})`);

    const hosts = sellers.map((seller) => seller.merchant_host).sort();
    assertEq(
      hosts,
      [
        'ebay.com',
        'globaltestsupply.com',
        'inspectortools.com',
        'testequipmentdepot.com',
        'wallco.com',
        'zoro.com',
      ],
      'one url per seller, unwrapped from the Google redirect'
    );
    const popular = sellers.find((seller) => seller.merchant === 'Global Test Supply');
    assertEq(popular.price, 359, 'seller price');
    assertEq(popular.stock, 'In stock online', 'seller stock');
    assertEq(popular.seller_reviews, 631, 'seller review count');
    assertEq(popular.badge, 'Most popular', 'seller badge');
    assertEq(sellers.filter((seller) => seller.sponsored).length, 1, 'one sponsored seller');
    assert(
      !sellers.some((seller) => /^\$/.test(seller.merchant)),
      'the price-history figure is not a seller'
    );

    console.log('test_dom_extract.js passed');
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
}

main().catch((e) => {
  console.error(e.stack || e.message);
  process.exit(1);
});
