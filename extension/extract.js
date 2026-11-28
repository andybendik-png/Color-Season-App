// Runs INSIDE the shop page (injected by background.js). Self-contained: no imports, returns plain data.
async function csExtract() {
  const MAX = 400;
  const abs = (u) => { try { return new URL(u, location.href).href; } catch { return ''; } };
  const store = location.hostname.replace(/^(www\d?|m)\./, '');
  const out = []; const seen = new Set();
  const add = (title, price, link, img) => {
    link = abs(link); img = abs(img);
    if (!link || !img || /^data:/.test(img) || seen.has(link) || out.length >= MAX) return;
    seen.add(link); out.push({ title: (title || '').replace(/\s+/g, ' ').trim().slice(0, 160), price: (price || '').trim().slice(0, 40), link, img });
  };

  // 1) Shopify shops expose clean JSON.
  try {
    const m = location.pathname.match(/^(.*\/collections\/[^/]+)/);
    const bases = m ? [m[1]] : [''];
    for (const base of bases) for (let page = 1; page <= 4; page++) {
      const r = await fetch(`${base}/products.json?limit=250&page=${page}`, { credentials: 'same-origin' });
      if (!r.ok) break;
      const j = await r.json(); const ps = j && j.products;
      if (!Array.isArray(ps) || !ps.length) break;
      const cur = (window.Shopify && window.Shopify.currency && window.Shopify.currency.active) || '';
      for (const p of ps) {
        const img = (p.images && p.images[0] && p.images[0].src) || (p.image && p.image.src);
        const price = p.variants && p.variants[0] ? p.variants[0].price + (cur ? ' ' + cur : '') : '';
        if (img) add(p.title, price, `${location.origin}/products/${p.handle}`, img);
      }
      if (ps.length < 250) break;
    }
  } catch (e) { /* not Shopify */ }
  if (out.length) return { store, page: location.href, method: 'shopify', products: out };

  // 2) Structured data (JSON-LD Product / ItemList).
  const walk = (n, f) => { if (Array.isArray(n)) n.forEach((x) => walk(x, f)); else if (n && typeof n === 'object') { f(n); Object.values(n).forEach((x) => (typeof x === 'object') && walk(x, f)); } };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      walk(JSON.parse(s.textContent), (n) => {
        const t = [].concat(n['@type'] || []);
        if (!t.includes('Product')) return;
        let img = n.image; if (Array.isArray(img)) img = img[0]; if (img && typeof img === 'object') img = img.url;
        const o = [].concat(n.offers || [])[0] || {};
        const price = o.price ? `${o.price} ${o.priceCurrency || ''}` : (o.lowPrice ? `${o.lowPrice} ${o.priceCurrency || ''}` : '');
        if (img && n.url) add(n.name, price, n.url, img);
      });
    } catch (e) { /* ignore bad block */ }
  }
  if (out.length >= 8) return { store, page: location.href, method: 'json-ld', products: out };

  // 3) Generic: product cards = a link containing a sizeable picture and a price somewhere in the card.
  const PRICE = /(\d[\d.,]*\s?(kr\.?|dkk|sek|nok|eur|€|\$|£|usd|gbp))|((kr\.?|dkk|€|\$|£)\s?\d)/i;
  const pick = (img) => {
    const cands = [];
    const ss = img.getAttribute('srcset') || img.getAttribute('data-srcset') || '';
    ss.split(',').forEach((p) => { const [u, w] = p.trim().split(/\s+/); if (u) cands.push([u, parseInt(w) || 0]); });
    const best = cands.filter(([, w]) => w <= 900).sort((a, b) => b[1] - a[1])[0] || cands.sort((a, b) => b[1] - a[1])[0];
    return (best && best[0]) || img.currentSrc || img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || img.src;
  };
  for (const a of document.querySelectorAll('a[href]')) {
    const img = a.querySelector('img'); if (!img) continue;
    const r = img.getBoundingClientRect(); if (r.width < 90 || r.height < 90) continue;
    let card = a, price = '';
    for (let i = 0; i < 5 && card; i++, card = card.parentElement) {
      const t = (card.innerText || '').slice(0, 600); const m = t.match(PRICE);
      if (m) { price = m[0]; break; }
    }
    if (!price) continue;
    let src = pick(img); if (/^data:/.test(src)) src = img.getAttribute('data-src') || '';
    add(img.alt || a.getAttribute('aria-label') || a.innerText, price, a.href, src);
  }
  return { store, page: location.href, method: 'dom', products: out };
}
async function csAutoScroll() {
  let last = -1;
  for (let i = 0; i < 30; i++) {
    window.scrollTo(0, document.body.scrollHeight);
    await new Promise((r) => setTimeout(r, 700));
    const h = document.body.scrollHeight; if (h === last) break; last = h;
  }
  window.scrollTo(0, 0);
}
