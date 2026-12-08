/**
 * Which Google Shopping storefront we crawl.
 *
 * The US grid (gl=us&hl=en) and the UK grid (gl=uk&hl=en on google.co.uk) are
 * different datasets: different cards, sellers and prices. One place decides it
 * so a run cannot mix them.
 */
const HOSTS = {
  us: 'www.google.com',
  uk: 'www.google.co.uk',
  gb: 'www.google.co.uk',
  de: 'www.google.de',
  ca: 'www.google.ca',
  au: 'www.google.com.au',
};

function shoppingLocale() {
  const gl = String(process.env.SHOP_GL || 'us').trim().toLowerCase();
  const hl = String(process.env.SHOP_HL || 'en').trim().toLowerCase();
  const host = process.env.SHOP_HOST || HOSTS[gl] || 'www.google.com';
  return { gl, hl, host, origin: `https://${host}` };
}

module.exports = { HOSTS, shoppingLocale };
