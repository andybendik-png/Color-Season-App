
const progress = (text) => chrome.runtime.sendMessage({ type: 'progress', text }).catch(() => {});

async function toThumb(url) {
  const r = await fetch(url, { credentials: 'omit' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const bmp = await createImageBitmap(await r.blob());
  const k = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  return await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
}

async function scan(tabId, scroll) {
  if (scroll) { progress('Scrolling to load items…'); await chrome.scripting.executeScript({ target: { tabId }, files: ['extract.js'] }); await chrome.scripting.executeScript({ target: { tabId }, func: () => csAutoScroll() }); }
  else await chrome.scripting.executeScript({ target: { tabId }, files: ['extract.js'] });
  progress('Reading products…');
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: () => csExtract() });
  if (!result || !result.products.length) throw new Error('No products found on this page. Open a category/listing page and try again.');
  const items = result.products; const done = []; let failed = 0, n = 0;
  const queue = items.slice();
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const p = queue.shift();
      try { done.push({ title: p.title, price: p.price, link: p.link, img: await toThumb(p.img) }); } catch (e) { failed++; }
      progress(`Downloading pictures… ${++n}/${items.length}`);
    }
  }));
  if (!done.length) throw new Error('Found products but could not download any pictures (the shop may block image requests).');
  const file = { format: 'colour-scanner-shop', version: 1, store: result.store, page: result.page, method: result.method, products: done };
  const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
  const url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
  await chrome.downloads.download({ url, filename: `colour-scanner-${result.store}-${Date.now()}.json`, saveAs: false });
  return `Saved ${done.length} products from ${result.store}${failed ? ` (${failed} pictures failed)` : ''} to your Downloads folder. Import it in the app: Saved → Shop.`;
}

chrome.runtime.onMessage.addListener((m, _s, send) => {
  if (m && m.type === 'scan') { scan(m.tabId, m.scroll).then((text) => send({ ok: true, text }), (e) => send({ ok: false, error: e.message })); return true; }
});
