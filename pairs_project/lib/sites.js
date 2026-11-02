/**
 * Per-site settings. Everything is optional: the generic extractor (lib/page_extract.js)
 * handles a page without any of it. Add a selector here when the pilot shows the generic
 * guess is wrong for a site — keep each one short and say what it fixes.
 *
 *   main        CSS: the product area (full_page_text, specs and gallery are looked for inside it)
 *   gallery     CSS: the product image gallery container
 *   price       CSS: the current price element
 *   wasPrice    CSS: the was/previous price element
 *   cookieReject CSS list: "reject / essential only" buttons, tried before the generic text match
 *   upgradeImage(url) → url of the largest size the CDN offers
 */

// Shopify CDN: drop the size suffix/params → original upload.
const shopifyOriginal = (u) =>
  u.replace(/_(\d+x\d*|\d*x\d+|pico|icon|thumb|small|compact|medium|large|grande)(@\dx)?(?=\.\w+(\?|$))/i, '').replace(/([?&])(width|height|crop)=[^&]*/gi, '$1').replace(/[?&]+$/, '');

// Amplience (/i/<Account>/<id>): the original is served when sizing params are removed.
const amplienceOriginal = (u) => u.replace(/\?.*$/, '');

const SITES = {
  AO: {},
  Very: {},
  LittleWoods: {},
  Currys: {},
  JohnLewis: { upgradeImage: amplienceOriginal },
  Argos: { upgradeImage: amplienceOriginal },
  AppWorld: { upgradeImage: shopifyOriginal },
};

const GENERIC_COOKIE_REJECT = [
  '#onetrust-reject-all-handler',
  'button#CybotCookiebotDialogBodyButtonDecline',
  '#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll',
  'button[data-testid="uc-deny-all-button"]',
  '.didomi-continue-without-agreeing',
  'button#didomi-notice-disagree-button',
  'button[data-cookiefirst-action="reject"]',
  '#truste-consent-required',
];

function siteConfig(site) {
  const own = SITES[site] || {};
  return {
    main: own.main || '',
    gallery: own.gallery || '',
    price: own.price || '',
    wasPrice: own.wasPrice || '',
    cookieReject: [...(own.cookieReject || []), ...GENERIC_COOKIE_REJECT],
    upgradeImage: (u) => {
      let out = u;
      if (/cdn\.shopify\.com|\/cdn\/shop\//.test(out)) out = shopifyOriginal(out);
      return own.upgradeImage ? own.upgradeImage(out) : out;
    },
  };
}

module.exports = { siteConfig, shopifyOriginal, amplienceOriginal };
