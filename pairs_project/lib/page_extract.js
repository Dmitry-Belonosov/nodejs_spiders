/**
 * Functions that run inside the page (page.evaluate). Each one is self-contained:
 * no closures over Node scope, arguments are plain JSON.
 *
 *   rejectCookies(selectors)  click "reject / essential only"; never "accept"
 *   expandSections()          open collapsed Specifications / What's in the box / Details
 *   extractRaw(cfg)           everything lib/fields.js needs, as raw strings
 */

/** → { clicked: 'how' } or { clicked: '', banner: bool } */
function rejectCookies(selectors) {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  for (const sel of selectors) {
    let el = null;
    try {
      el = document.querySelector(sel);
    } catch (e) {}
    if (el && visible(el)) {
      el.click();
      return { clicked: sel };
    }
  }
  const REJECT = /^(reject( all)?( cookies)?|decline( all)?( cookies)?|refuse( all)?|deny( all)?|(accept |allow |use )?(only )?(essential|necessary|required|strictly necessary)( cookies)?( only)?|continue without (accepting|agreeing))$/i;
  const buttons = [...document.querySelectorAll('button, [role="button"], a[href="#"], a:not([href]), input[type="button"], input[type="submit"]')];
  for (const b of buttons) {
    const text = (b.innerText || b.value || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (text && text.length < 60 && REJECT.test(text) && visible(b)) {
      b.click();
      return { clicked: `text "${text}"` };
    }
  }
  const banner = [...document.querySelectorAll('[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], #onetrust-banner-sdk')].some(
    (el) => visible(el) && /cookie/i.test(el.innerText || '') && (el.innerText || '').length > 40
  );
  return { clicked: '', banner };
}

/** Click collapsed section toggles whose label is a product-info heading. → labels opened */
function expandSections() {
  const LABEL = /spec|what'?s in the box|in the box|box contents|what'?s included|included|features|product (details|information)|technical|details|dimensions|description|overview|key (info|features)|more info/i;
  const SKIP = /review|question|delivery|returns|finance|warranty|insurance|install|recycl|collect|basket|bag|size guide/i;
  const opened = [];
  for (const d of document.querySelectorAll('details:not([open])')) {
    const s = d.querySelector('summary');
    const label = (s ? s.innerText : '').replace(/\s+/g, ' ').trim();
    if (LABEL.test(label) && !SKIP.test(label)) {
      d.open = true;
      opened.push(label.slice(0, 40));
    }
  }
  const toggles = document.querySelectorAll('button[aria-expanded="false"], [role="button"][aria-expanded="false"], [role="tab"][aria-selected="false"]');
  for (const t of toggles) {
    if (t.closest('header, footer, nav, form[action*="basket" i], form[action*="cart" i]')) continue;
    if (t.tagName === 'A' && t.getAttribute('href') && !t.getAttribute('href').startsWith('#')) continue;
    const label = (t.innerText || t.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (!label || label.length > 60 || !LABEL.test(label) || SKIP.test(label)) continue;
    try {
      t.click();
      opened.push(label.slice(0, 40));
    } catch (e) {}
  }
  return opened;
}

function extractRaw(cfg) {
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const qs = (sel, root = document) => {
    if (!sel) return null;
    try {
      return root.querySelector(sel);
    } catch (e) {
      return null;
    }
  };
  const visible = (el) => {
    if (!el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none';
  };

  // Areas that are not the product: chrome of the site, consent, reviews, recommendations.
  const EXCLUDE_TAGS = new Set(['HEADER', 'FOOTER', 'NAV', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME', 'VIDEO']);
  const EXCLUDE_ROLES = /^(banner|contentinfo|navigation|search)$/;
  const EXCLUDE_CLASS = /(^|[\s_-])(reviews?|ratings-list|bv-|recommend\w*|recs?|similar\w*|also-?(bought|viewed|like)\w*|you-may-also\w*|recently-?viewed|upsell\w*|cross-?sell\w*|newsletter|mega-?menu|site-?(header|footer)|cookie\w*|consent\w*|onetrust\w*|trustpilot\w*|feefo\w*|finance\w*|credit\w*|bnpl|klarna\w*|clearpay\w*|paypal\w*|very-?pay\w*|pay-?in-?\d\w*|payment-?options?)([\s_-]|$)/i;
  const excludedCache = new Map();
  const isExcluded = (el) => {
    const chain = [];
    let cur = el;
    let res = false;
    while (cur && cur.nodeType === 1) {
      if (excludedCache.has(cur)) {
        res = excludedCache.get(cur);
        break;
      }
      chain.push(cur);
      const cls = typeof cur.className === 'string' ? cur.className : '';
      if (EXCLUDE_TAGS.has(cur.tagName) || EXCLUDE_ROLES.test(cur.getAttribute('role') || '') || EXCLUDE_CLASS.test(`${cls} ${cur.id || ''} ${cur.getAttribute('data-testid') || ''}`)) {
        res = true;
        break;
      }
      cur = cur.parentElement;
    }
    for (const c of chain) excludedCache.set(c, res);
    return res;
  };

  // ----- structured data -----
  const ldBlocks = [];
  const ldNodes = [];
  const walk = (n, out) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach((x) => walk(x, out));
    out.push(n);
    if (n['@graph']) walk(n['@graph'], out);
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    const txt = s.textContent || '';
    let j;
    try {
      j = JSON.parse(txt);
    } catch (e) {
      continue;
    }
    const nodes = [];
    walk(j, nodes);
    ldNodes.push(...nodes);
    if (nodes.some((n) => /Product/.test([].concat(n['@type'] || []).join(',')))) ldBlocks.push(txt.trim());
  }

  const metas = {};
  for (const m of document.querySelectorAll('meta[property], meta[name], meta[itemprop]')) {
    const k = m.getAttribute('property') || m.getAttribute('name') || `itemprop:${m.getAttribute('itemprop')}`;
    if (/^(og:|product:|twitter:image|description$|itemprop:)/.test(k) && !(k in metas)) metas[k] = m.getAttribute('content') || '';
  }
  const microdata = {};
  for (const el of document.querySelectorAll('[itemprop]')) {
    const k = el.getAttribute('itemprop');
    if (!/^(name|sku|mpn|gtin\d*|productID|price|priceCurrency|availability|color|brand|itemCondition|model)$/.test(k) || k in microdata) continue;
    microdata[k] = clean(el.getAttribute('content') || el.getAttribute('href') || el.textContent).slice(0, 300);
  }

  // ----- product area -----
  const h1s = [...document.querySelectorAll('h1')].filter((h) => visible(h) && !isExcluded(h));
  const h1 = h1s[0] || null;
  let main = qs(cfg.main);
  if (!main) {
    const cands = [...document.querySelectorAll('main, [role="main"], #main, #content, #maincontent, #main-content')];
    main = cands.find((c) => !h1 || c.contains(h1)) || null;
  }
  if (!main && h1) {
    // climb from the H1 until the block holds most of the page's product content
    main = h1;
    while (main.parentElement && main.parentElement !== document.body && (main.innerText || '').length < 1500) main = main.parentElement;
  }
  if (!main) main = document.body;

  // Spec / description drawers and dialogs: often rendered outside <main>, closed until clicked.
  const INFO = /spec|in the box|box contents|what'?s included|description|product details|product information|features|overview/i;
  const panels = [...document.querySelectorAll('dialog, [role="dialog"], [class*="drawer" i], [class*="modal" i], [class*="flyout" i]')].filter((d) => {
    if (isExcluded(d)) return false;
    const head = d.querySelector('h1, h2, h3, [role="heading"], [id*="title" i], [class*="title" i], [class*="header" i]');
    return INFO.test(clean(head ? head.textContent : '').slice(0, 80));
  });
  const infoPanels = panels.filter((d) => !panels.some((o) => o !== d && o.contains(d)));
  const roots = [main, ...infoPanels];

  // ----- visible text of the product area -----
  const parts = [];
  const tw = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  while (tw.nextNode()) {
    const n = tw.currentNode;
    const p = n.parentElement;
    // dialogs / modals (finance, size guides, store pickers…) stay out; product-info drawers are added below
    if (p && n.nodeValue.trim() && !isExcluded(p) && visible(p) && !p.closest('dialog, [role="dialog"], [aria-modal="true"]')) parts.push(n.nodeValue);
  }
  // drawer text counts as product text: it is what the shopper sees after clicking "Specification"
  for (const d of infoPanels) parts.push(d.textContent);
  const mainText = clean(parts.join(' '));

  // ----- spec rows: tables, definition lists, label/value pairs -----
  const specs = [];
  const pushSpec = (k, v, how) => {
    k = clean(k).replace(/[:：]\s*$/, '');
    v = clean(v);
    if (!k || !v || k.length > 120 || v.length > 2000 || k === v) return;
    specs.push([k, v, how]);
  };
  const specRoot = main;
  // cell text without tooltips / info buttons sitting inside a label
  const cellText = (el) => {
    const c = el.cloneNode(true);
    c.querySelectorAll('[role="tooltip"], button, svg, script, style').forEach((x) => x.remove());
    return c.textContent;
  };
  // list items as "a; b; c", anything else as its text
  const listText = (el) => {
    if (!el) return '';
    const lis = el.matches('ul, ol') ? [...el.children].filter((x) => x.tagName === 'LI') : [...el.querySelectorAll('li')];
    return lis.length ? lis.map((li) => clean(li.textContent)).filter(Boolean).join('; ') : clean(el.textContent);
  };
  const all = (sel) => roots.flatMap((r) => [...r.querySelectorAll(sel)]);
  for (const tr of all('table tr')) {
    if (isExcluded(tr)) continue;
    const cells = [...tr.children].filter((c) => c.tagName === 'TH' || c.tagName === 'TD');
    if (cells.length === 2) pushSpec(cellText(cells[0]), cellText(cells[1]), 'table');
  }
  for (const dl of all('dl')) {
    if (isExcluded(dl)) continue;
    const wrappers = [...dl.children].filter((c) => c.tagName === 'DIV');
    if (wrappers.length) {
      // <div><dt/><dd/></div> per row: first cell is the label whatever its tag (some sites swap dt/dd)
      for (const w of wrappers) {
        const pair = [...w.children].filter((c) => c.tagName === 'DT' || c.tagName === 'DD');
        if (pair.length === 2) pushSpec(cellText(pair[0]), cellText(pair[1]), 'dl');
      }
      continue;
    }
    const cells = [...dl.querySelectorAll(':scope > dt, :scope > dd')];
    if (cells.some((c) => c.tagName === 'DD')) {
      let key = null;
      for (const c of cells) {
        if (c.tagName === 'DT') key = cellText(c);
        else if (key != null) {
          pushSpec(key, cellText(c), 'dl');
          key = null;
        }
      }
    } else {
      // some sites mark both label and value as <dt>: pair them in order
      for (let i = 0; i + 1 < cells.length; i += 2) pushSpec(cellText(cells[i]), cellText(cells[i + 1]), 'dl-pairs');
    }
  }
  // <li><span>Label</span><span>Value</span></li> and similar two-child rows inside spec-like blocks
  const specBlocks = all('[class*="spec" i], [id*="spec" i], [data-testid*="spec" i]').filter((b) => !isExcluded(b) && !b.closest('[class*="price" i], [data-testid*="price" i]'));
  for (const b of specBlocks) {
    for (const row of b.querySelectorAll('li, div, p')) {
      if (row.closest('dl, table')) continue;
      const kids = [...row.children].filter((k) => clean(k.textContent));
      if (kids.length !== 2 || row.querySelector('table, dl, li li')) continue;
      if (kids[0].children.length > 2 || kids[1].querySelector('div div')) continue;
      const k = clean(cellText(kids[0]));
      const v = clean(cellText(kids[1]));
      if (k.length > 60 || v.length > 200 || /[.!?]$/.test(k) || /£\s?\d/.test(k) || /£\s?\d/.test(v)) continue;
      pushSpec(k, cellText(kids[1]), 'rows');
    }
    // "Label: value" lines
    for (const li of b.querySelectorAll('li')) {
      if (li.children.length > 2) continue;
      const m = clean(li.textContent).match(/^([^:]{2,60}):\s*(.{1,300})$/);
      if (m && !/£\s?\d/.test(m[0])) pushSpec(m[1], m[2], 'colon');
    }
  }

  // ----- what's in the box: a heading followed by its content -----
  const BOX = /what'?s in the box|in the box|box contents|what'?s included|included in the box|package contents|in the pack|what you get|^contents:?$/i;
  let boxText = '';
  for (const h of all('h2, h3, h4, h5, strong, b, summary, button, [role="heading"], dt, th')) {
    const label = clean(h.textContent);
    if (!label || label.length > 50 || !BOX.test(label) || isExcluded(h)) continue;
    let body = '';
    if (h.tagName === 'DT' || h.tagName === 'TH') body = listText(h.nextElementSibling);
    if (!body) {
      const ctl = h.getAttribute('aria-controls');
      const panel = ctl ? document.getElementById(ctl) : null;
      if (panel) body = listText(panel);
    }
    if (!body) {
      let sib = h.nextElementSibling;
      const bits = [];
      while (sib && bits.join(' ').length < 1500 && !/^H[1-5]$/.test(sib.tagName)) {
        bits.push(listText(sib));
        sib = sib.nextElementSibling;
      }
      body = bits.filter(Boolean).join('; ');
    }
    // <p><strong>Contents:</strong></p><ul>…</ul>
    if (!body && h.parentElement && h.parentElement.tagName === 'P' && h.parentElement.nextElementSibling) body = listText(h.parentElement.nextElementSibling);
    if (!body && h.parentElement) body = clean(h.parentElement.textContent.replace(h.textContent, ''));
    if (body) {
      boxText = body.slice(0, 2000);
      break;
    }
  }

  // ----- selected variant -----
  const selected = [];
  const groupLabel = (el) => {
    const g = el.closest('fieldset, [role="radiogroup"], [role="listbox"], [class*="swatch" i], [class*="variant" i], [class*="option" i], [class*="selector" i], [class*="picker" i]');
    if (!g) return '';
    const legend = g.querySelector('legend');
    if (legend) return clean(legend.textContent);
    if (g.getAttribute('aria-label')) return clean(g.getAttribute('aria-label'));
    const lb = g.getAttribute('aria-labelledby');
    if (lb && document.getElementById(lb)) return clean(document.getElementById(lb).textContent);
    const m = `${g.className || ''}`.match(/colou?r|size|capacity|storage|memory|style|finish|pack|bundle|edition|model/i);
    return m ? m[0] : '';
  };
  const VARIANT_AREA = (el) => el.closest('fieldset, [role="radiogroup"], [role="listbox"], [class*="swatch" i], [class*="variant" i], [class*="option" i], [class*="selector" i], [class*="picker" i]');
  const seenSel = new Set();
  const addSel = (label, value) => {
    value = clean(value).slice(0, 120);
    label = clean(label).replace(/[:：]\s*$/, '').slice(0, 60);
    if (!value || /^(select|choose|please select)/i.test(value)) return;
    if (label && value.toLowerCase() === label.toLowerCase()) return;
    const key = `${label}|${value}`;
    if (!seenSel.has(key)) {
      seenSel.add(key);
      selected.push([label, value]);
    }
  };
  for (const inp of specRoot.querySelectorAll('input[type="radio"]:checked')) {
    if (isExcluded(inp) || /qty|quantity|delivery|warranty|install|recycl|care|plan/i.test(`${inp.name} ${inp.id}`)) continue;
    const lab = (inp.id && document.querySelector(`label[for="${CSS.escape(inp.id)}"]`)) || inp.closest('label');
    addSel(groupLabel(inp) || inp.name, (lab && (lab.innerText || lab.getAttribute('aria-label') || lab.title)) || inp.getAttribute('aria-label') || inp.value);
  }
  for (const el of specRoot.querySelectorAll('[aria-checked="true"], [aria-selected="true"], [aria-pressed="true"], [aria-current="true"]')) {
    if (isExcluded(el) || !VARIANT_AREA(el) || el.closest('[role="tablist"], [class*="gallery" i], [class*="thumb" i], [class*="carousel" i]')) continue;
    addSel(groupLabel(el), el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('data-value') || '');
  }
  for (const sel of specRoot.querySelectorAll('select')) {
    if (isExcluded(sel) || /qty|quantity|sort|delivery|warranty/i.test(`${sel.name} ${sel.id}`)) continue;
    const o = sel.options[sel.selectedIndex];
    if (o && o.value) {
      const lab = sel.id && document.querySelector(`label[for="${CSS.escape(sel.id)}"]`);
      addSel((lab && lab.textContent) || sel.getAttribute('aria-label') || sel.name, o.textContent);
    }
  }
  for (const el of specRoot.querySelectorAll('[class*="swatch" i][class*="selected" i], [class*="swatch" i][class*="active" i], [class*="variant" i] [class*="selected" i], [class*="option" i] [class*="is-selected" i]')) {
    if (isExcluded(el)) continue;
    addSel(groupLabel(el), el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('data-value') || (el.querySelector('img') || {}).alt || '');
  }

  // ----- breadcrumb -----
  let breadcrumb = '';
  const bc = qs('nav[aria-label*="readcrumb" i], [class*="breadcrumb" i] ol, [class*="breadcrumb" i] ul, ol[class*="breadcrumb" i], [data-testid*="breadcrumb" i]');
  if (bc) {
    const items = [...bc.querySelectorAll('li, a')].filter((x) => x.tagName === 'LI' || !x.closest('li')).map((x) => clean(x.textContent)).filter(Boolean);
    breadcrumb = [...new Set(items)].join(' > ');
  }

  // ----- price -----
  const MONEY = /£\s?\d[\d,]*(\.\d{1,2})?/;
  const textOf = (el) => clean(el && (el.innerText || el.textContent));
  let priceText = textOf(qs(cfg.price));
  let wasPriceText = textOf(qs(cfg.wasPrice));
  if (!priceText) {
    const cands = [...specRoot.querySelectorAll('[class*="price" i], [data-testid*="price" i], [itemprop="price"]')].filter(
      (el) =>
        !isExcluded(el) &&
        visible(el) &&
        MONEY.test(textOf(el)) &&
        !/\b(was|save|rrp|from)\b/i.test(textOf(el)) &&
        !/was|old|before|rrp|prev|strike|save|saving|per-month|monthly|finance/i.test(`${el.className} ${el.getAttribute('data-testid') || ''}`) &&
        !el.closest('[class*="warrant" i], [class*="care" i], [class*="protect" i], [class*="insurance" i], [class*="replacement" i], [class*="service" i], [class*="finance" i], [class*="klarna" i], [class*="payment" i], [class*="instal" i], [class*="addon" i], [class*="add-on" i]')
    );
    // smallest element first: the number itself rather than its whole price box
    cands.sort((a, b) => textOf(a).length - textOf(b).length);
    if (cands[0]) priceText = textOf(cands[0]);
  }
  if (!wasPriceText) {
    const was = [...specRoot.querySelectorAll('[class*="was" i], [class*="old" i], [class*="prev" i], [data-testid*="prev" i], [class*="rrp" i], [class*="strike" i], s, del')].find(
      (el) => !isExcluded(el) && visible(el) && MONEY.test(textOf(el)) && textOf(el).length < 80
    );
    if (was) wasPriceText = textOf(was);
  }

  // ----- description -----
  let description = '';
  const desc = all('[itemprop="description"], [class*="description" i], [id*="description" i], [class*="overview" i], [id*="overview" i]').filter(
    (el) => !isExcluded(el) && clean(el.textContent).length > 40
  );
  if (desc.length) description = clean(desc.sort((a, b) => clean(b.textContent).length - clean(a.textContent).length)[0].textContent).slice(0, 20000);

  // ----- gallery images -----
  const best = (img) => {
    const sets = [img.getAttribute('srcset'), img.getAttribute('data-srcset'), ...[...(img.parentElement ? img.parentElement.querySelectorAll('source') : [])].map((s) => s.getAttribute('srcset') || s.getAttribute('data-srcset'))].filter(Boolean);
    let top = null;
    for (const s of sets) {
      for (const part of s.split(/,\s+(?=\S)/)) {
        const [u, d] = part.trim().split(/\s+/);
        const w = d ? parseFloat(d) * (/x$/.test(d) ? 1000 : 1) : 1;
        if (u && (!top || w > top.w)) top = { u, w };
      }
    }
    const zoom = img.getAttribute('data-zoom-image') || img.getAttribute('data-zoom') || img.getAttribute('data-large') || img.getAttribute('data-large-img') || img.getAttribute('data-full') || img.getAttribute('data-original');
    const link = img.closest('a[href]');
    const linkImg = link && /\.(jpe?g|png|webp|avif)(\?|$)/i.test(link.getAttribute('href')) ? link.getAttribute('href') : '';
    return zoom || linkImg || (top && top.u) || img.getAttribute('data-src') || img.currentSrc || img.getAttribute('src') || '';
  };
  let gallery = qs(cfg.gallery, specRoot) || qs(cfg.gallery);
  if (!gallery) {
    const cands = [...specRoot.querySelectorAll('[class*="gallery" i], [data-testid*="gallery" i], [class*="product-image" i], [class*="productImage" i], [class*="media-viewer" i], [class*="pdp-image" i], [class*="product-media" i], [class*="carousel" i], [class*="slider" i], [class*="zoom" i]')].filter(
      (el) => !isExcluded(el) && el.querySelector('img')
    );
    // the gallery is the image block nearest the top of the product area
    cands.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || b.querySelectorAll('img').length - a.querySelectorAll('img').length);
    gallery = cands[0] || null;
  }
  const images = [];
  const SKIP_IMG = /logo|icon|sprite|badge|placeholder|spinner|loader|blank|transparent|rating|star|payment|klarna|paypal|clearpay|flag|play-button|360|video/i;
  if (gallery) {
    for (const img of gallery.querySelectorAll('img')) {
      if (img.closest('[class*="video" i], [class*="360" i], [class*="spin" i]')) continue;
      const u = best(img);
      if (!u || u.startsWith('data:') || /\.svg(\?|$)/i.test(u) || SKIP_IMG.test(u)) continue;
      if (img.naturalWidth && img.naturalWidth < 60 && !img.getAttribute('srcset')) continue;
      try {
        images.push(new URL(u, cfg.pageUrl || document.baseURI).href);
      } catch (e) {}
    }
  }

  return {
    title: document.title,
    url: cfg.pageUrl || location.href,
    h1: h1 ? clean(h1.innerText) : '',
    ldBlocks,
    ldNodes,
    metas,
    microdata,
    mainFound: main !== document.body,
    mainText: mainText.slice(0, 200000),
    bodyText: clean(document.body ? document.body.innerText : '').slice(0, 5000),
    specs,
    boxText,
    selected,
    breadcrumb,
    priceText,
    wasPriceText,
    description,
    images,
    galleryFound: !!gallery,
  };
}

module.exports = { rejectCookies, expandSections, extractRaw };
