/**
 * Helpers that run inside the page.
 *
 * Google Shopping markup is generated and its class names rotate, so the
 * extractors below never key off classes. They work from two stable signals:
 * the leaf-most block that contains a price (one tile / one seller row), and
 * the nearest preceding section heading ("Browse products", "All stores").
 *
 * Each helper is a plain function so it can be stringified into the page and
 * still be read in node.
 */

function __norm(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

function __text(el) {
  if (!el) return '';
  return __norm(el.innerText || el.textContent || '');
}

function __lines(el) {
  const raw = (el && (el.innerText || el.textContent)) || '';
  return String(raw)
    .split('\n')
    .map((line) => __norm(line))
    .filter(Boolean);
}

function __priceValue(raw) {
  const m = String(raw == null ? '' : raw)
    .replace(/,/g, '')
    .match(/(\d+(?:\.\d{1,2})?)/);
  return m ? parseFloat(m[1]) : null;
}

function __prices(text) {
  const out = [];
  const re = /(?:US)?[$£€]\s?\d[\d,]*(?:\.\d{1,2})?/g;
  let m;
  while ((m = re.exec(String(text == null ? '' : text)))) {
    out.push({ raw: __norm(m[0]), value: __priceValue(m[0]) });
  }
  return out;
}

function __hasPrice(text) {
  return __prices(text).length > 0;
}

function __headingList() {
  const out = [];
  for (const el of document.querySelectorAll('h1, h2, h3, h4, [role="heading"]')) {
    const text = __text(el);
    if (!text || text.length > 60) continue;
    out.push({ el, text });
  }
  return out;
}

/** Nearest heading at or before `el` in document order. */
function __headingFor(el, headings) {
  let found = '';
  for (const heading of headings) {
    if (heading.el === el || heading.el.contains(el)) {
      found = heading.text;
      continue;
    }
    if (heading.el.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) {
      found = heading.text;
    }
  }
  return found;
}

/** Drop elements that contain another element from the same list. */
function __leafMost(elements) {
  return elements.filter((el) => !elements.some((other) => other !== el && el.contains(other)));
}

function __attrTitles(el) {
  const out = [];
  const push = (value) => {
    const text = __norm(value);
    if (text && !out.includes(text)) out.push(text);
  };
  if (el.getAttribute) {
    push(el.getAttribute('aria-label'));
    push(el.getAttribute('title'));
  }
  const anchor = el.closest ? el.closest('a') : null;
  if (anchor) {
    push(anchor.getAttribute('aria-label'));
    push(anchor.getAttribute('title'));
  }
  for (const node of el.querySelectorAll('[aria-label], [title], img[alt]')) {
    push(node.getAttribute('aria-label'));
    push(node.getAttribute('title'));
    push(node.getAttribute('alt'));
  }
  return out;
}

function __hrefOf(el) {
  const own = el.closest ? el.closest('a[href]') : null;
  if (own && own.href) return own.href;
  const inner = el.querySelector('a[href]');
  return inner ? inner.href : '';
}

function __hrefsIn(el) {
  const out = [];
  for (const a of el.querySelectorAll('a[href]')) {
    if (a.href && !out.includes(a.href)) out.push(a.href);
  }
  const own = el.closest ? el.closest('a[href]') : null;
  if (own && own.href && !out.includes(own.href)) out.push(own.href);
  return out;
}

function __imagesIn(el) {
  const out = [];
  for (const img of el.querySelectorAll('img')) {
    const src = img.currentSrc || img.src || '';
    if (/^https?:/i.test(src) && !out.includes(src)) out.push(src);
  }
  return out;
}

const IN_PAGE_HELPERS = [
  __norm,
  __text,
  __lines,
  __priceValue,
  __prices,
  __hasPrice,
  __headingList,
  __headingFor,
  __leafMost,
  __attrTitles,
  __hrefOf,
  __hrefsIn,
  __imagesIn,
];

function sharedSource() {
  return IN_PAGE_HELPERS.map((fn) => fn.toString()).join('\n');
}

/**
 * Build a string expression for page.evaluate: shared helpers + the given
 * extractor functions + the call that returns the payload.
 */
function inPageScript(fns, call) {
  const body = [sharedSource(), ...fns.map((fn) => fn.toString())].join('\n');
  return `(() => {\n${body}\nreturn ${call};\n})()`;
}

module.exports = {
  __norm,
  __priceValue,
  __prices,
  __hasPrice,
  sharedSource,
  inPageScript,
};
