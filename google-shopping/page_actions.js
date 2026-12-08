/**
 * Clicks the card needs before anything is readable.
 *
 * Google hides most of what we collect behind two controls: "More details"
 * (the spec table) and "More stores" (the rest of the seller list). Both are
 * text buttons with generated class names, so they are found by their label.
 */
const DETAILS_RE = /^(more details|product details|specifications|specs|see more details|details)$/i;
const DESCRIPTION_RE = /^(more|show more|read more)$/i;
const MORE_STORES_RE =
  /^(more stores|all stores|other stores|compare prices|view all|show more stores|see all stores|more sellers)$/i;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function clickByLabel(page, re, options = {}) {
  const maxLen = options.maxLen || 80;
  try {
    return await page.evaluate(
      (source, flags, limit) => {
        const pattern = new RegExp(source, flags);
        const nodes = [
          ...document.querySelectorAll('button, a, summary, [role="button"], [role="tab"], [jsaction]'),
        ];
        for (const el of nodes) {
          if (el.dataset && el.dataset.gsClicked === '1') continue;
          const label = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''}`
            .replace(/\s+/g, ' ')
            .trim();
          if (!label || label.length > limit || !pattern.test(label)) continue;
          try {
            el.dataset.gsClicked = '1';
          } catch (e) {
            /* read-only dataset on some nodes */
          }
          try {
            el.scrollIntoView({ block: 'center' });
          } catch (e) {
            /* detached */
          }
          el.click();
          return label.slice(0, 80);
        }
        return null;
      },
      re.source,
      re.flags.replace(/g/g, ''),
      maxLen
    );
  } catch (e) {
    return null;
  }
}

async function countPriceRows(page) {
  try {
    return await page.evaluate(() => {
      const text = (document.body && document.body.innerText) || '';
      return (text.match(/[$£€]\s?\d[\d,]*(?:\.\d{2})?/g) || []).length;
    });
  } catch (e) {
    return 0;
  }
}

async function scrollPanels(page) {
  try {
    await page.evaluate(() => {
      const roots = [
        ...document.querySelectorAll('[role="dialog"], [role="listbox"], [aria-modal="true"]'),
        document.scrollingElement,
      ].filter(Boolean);
      for (const el of roots) {
        try {
          el.scrollTop = (el.scrollTop || 0) + 1400;
        } catch (e) {
          /* not scrollable */
        }
      }
      window.scrollBy(0, 900);
    });
  } catch (e) {
    /* navigation mid-scroll */
  }
}

/** Open the spec table and the truncated description. */
async function expandProductDetails(page) {
  const opened = [];
  for (let round = 0; round < 3; round += 1) {
    const clicked = await clickByLabel(page, DETAILS_RE);
    if (!clicked) break;
    opened.push(clicked);
    await delay(1800);
    await scrollPanels(page);
    await delay(600);
  }
  const description = await clickByLabel(page, DESCRIPTION_RE, { maxLen: 20 });
  if (description) {
    opened.push(description);
    await delay(900);
  }
  return opened;
}

/**
 * Click through "More stores" until the list stops growing. Rounds are capped
 * so one busy card cannot eat the whole crawl.
 */
async function expandSellerList(page, options = {}) {
  const maxRounds = options.maxRounds || 6;
  const rounds = [];
  let lastCount = await countPriceRows(page);
  for (let round = 0; round < maxRounds; round += 1) {
    const clicked = await clickByLabel(page, MORE_STORES_RE);
    if (!clicked) break;
    await delay(2600);
    await scrollPanels(page);
    await delay(800);
    const count = await countPriceRows(page);
    rounds.push({ clicked, prices: count });
    if (count <= lastCount) break;
    lastCount = count;
  }
  for (let i = 0; i < 3; i += 1) {
    await scrollPanels(page);
    await delay(600);
  }
  const moreLeft = await page
    .evaluate((source) => {
      const pattern = new RegExp(source, 'i');
      return [...document.querySelectorAll('button, a, [role="button"]')].some((el) => {
        const label = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''}`
          .replace(/\s+/g, ' ')
          .trim();
        return label.length < 80 && pattern.test(label) && !(el.dataset && el.dataset.gsClicked === '1');
      });
    }, MORE_STORES_RE.source)
    .catch(() => false);
  return { rounds, more_left: !!moreLeft };
}

module.exports = {
  DETAILS_RE,
  MORE_STORES_RE,
  clickByLabel,
  countPriceRows,
  scrollPanels,
  expandProductDetails,
  expandSellerList,
};
