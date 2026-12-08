const { assert, assertEq } = require('./assert');
const { pickTile, scoreTile, variantTokens, packSize } = require('../match');

function tile(title, extra = {}) {
  return {
    title,
    text: extra.text || title,
    section: extra.section || 'Browse products',
    sponsored: !!extra.sponsored,
    browse: extra.sponsored ? false : true,
    price: extra.price == null ? 359 : extra.price,
    merchant: extra.merchant || '',
    catalogid: extra.catalogid || '1',
    gpcid: extra.gpcid || '2',
    google_product_id: extra.google_product_id || '',
    ...extra,
  };
}

const client = {
  product_name: 'Extech DO210 Dissolved Oxygen Meter',
  brand: 'Extech',
  mpn: 'DO210',
  gtin: '793950062104',
};

const grid = [
  tile('Portable Dissolved Oxygen Meter DO210E', { catalogid: '10' }),
  tile('Extech 407510 Dissolved Oxygen Meter', { catalogid: '11' }),
  tile('Extech do210 Dissolved Oxygen Meter', { catalogid: '12' }),
  tile('Extech DO600-K ExStik II Dissolved Oxygen Kit', { catalogid: '13' }),
  tile('Replacement probe membrane for Extech DO210', { catalogid: '14' }),
];

const picked = pickTile(grid, client);
assert(picked.best, 'a tile was picked');
assertEq(picked.best.tile.catalogid, '12', 'exact DO210 card wins');
assertEq(picked.best.confidence, 'high', 'mpn + brand is a high-confidence match');
assert(/mpn DO210/.test(picked.best.reasons.join(';')), 'match reason names the mpn');

const sibling = picked.ranked.find((r) => r.tile.catalogid === '10');
assert(
  sibling.score < picked.best.score,
  `DO210E sibling scores lower (${sibling.score} < ${picked.best.score})`
);
const accessory = picked.ranked.find((r) => r.tile.catalogid === '14');
assert(
  accessory.score < picked.best.score,
  `replacement membrane scores lower (${accessory.score} < ${picked.best.score})`
);

const withGtin = scoreTile(tile('Dissolved Oxygen Meter 793950062104', { catalogid: '20' }), client);
assertEq(withGtin.confidence, 'high', 'gtin in tile text alone is high confidence');

const sponsored = scoreTile(tile('Extech do210 Dissolved Oxygen Meter', { sponsored: true }), client);
assert(
  sponsored.score < picked.best.score,
  'same title in the sponsored carousel scores below the organic tile'
);

assertEq(variantTokens('True Union Ball Valve - Size : 1"'), ['1'], 'variant token from Size');
assertEq(packSize('4" Flexible Mist Nozzle Extension - Pack Of 5'), 5, 'pack size parsed');

const packClient = {
  product_name: '4" Flexible Mist Nozzle Extension - Pack Of 5',
  brand: 'Orbit',
  mpn: '10056H',
};
const packWrong = scoreTile(tile('Orbit 4 in Flexible Mist Nozzle Extension - Pack Of 10'), packClient);
const packRight = scoreTile(tile('Orbit 4 in Flexible Mist Nozzle Extension - Pack Of 5'), packClient);
assert(packRight.score > packWrong.score, 'pack size mismatch is penalised');

const nothing = pickTile([tile('Milwaukee Instruments pH Meter', { catalogid: '30' })], client, {
  minConfidence: 'medium',
});
assertEq(nothing.best, null, 'unrelated grid returns no match at medium confidence');

console.log('test_match.js passed');
