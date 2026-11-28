import { useEffect, useMemo, useRef, useState } from 'react';
import { analyseHex, simpleVerdict } from '../engine/seasonalMatching';
import { garmentRead, type GarmentPart } from '../engine/garmentColour';
import { getSetting, setSetting } from '../storage/database';
import { ScreenshotSplit } from './ScreenshotSplit';
import { deleteShop, listShop, parseShopFile, putShop, shopId, type ShopProduct } from '../storage/shopStore';

type Level = 'all' | 'fit' | 'close' | 'no';
const TONE = { fit: 'ok', close: 'warn', no: 'bad' } as const;
const LABEL = { fit: 'Fit', close: 'Close', no: 'Not a fit' } as const;

/** Products imported from shops by the browser extension, measured and filterable by season fit. */
export function ShopTab({ rev = 0, lead, onToast, onSaveColour, onAdjust }: { rev?: number; lead?: React.ReactNode; onToast: (m: string) => void; onSaveColour: (p: ShopProduct) => void; onAdjust: (p: ShopProduct) => void }) {
  const [items, setItems] = useState<ShopProduct[]>([]);
  const [level, setLevel] = useState<Level>('all');
  const [store, setStore] = useState('all');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const cancel = useRef(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [part, setPart] = useState<GarmentPart>('any');

  useEffect(() => { listShop().then(setItems).catch(() => {}); }, [rev]);
  useEffect(() => { getSetting<GarmentPart | null>('shopPart', null).then((v) => v && setPart(v)).catch(() => {}); }, []);

  const measure = async (img: string) => {
    const r = await garmentRead(img, part);
    const a = analyseHex(r.hex), v = simpleVerdict(a);
    return { hex: r.hex, pick: { x: r.x, y: r.y }, level: v.level, best: v.best, index: a.primary.result.similarityIndex };
  };
  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    cancel.current = false;
    try {
      const parsed = [];
      for (const f of Array.from(files)) parsed.push(parseShopFile(await f.text()));
      const have = new Set(items.map((i) => i.id));
      const jobs = parsed.flatMap((f) => f.products.map((p) => ({ store: f.store, p, id: shopId(f.store, p.link) }))).filter((j) => !have.has(j.id));
      const skipped = parsed.reduce((n, f) => n + f.products.length, 0) - jobs.length;
      setBusy({ done: 0, total: jobs.length });
      const added: ShopProduct[] = [];
      for (let k = 0; k < jobs.length && !cancel.current; k++) {
        const { store: st, p, id } = jobs[k];
        try {
          const prod: ShopProduct = { id, store: st, title: p.title, price: p.price, link: p.link, img: p.img, ...(await measure(p.img)), addedAt: Date.now() };
          await putShop(prod); added.push(prod);
        } catch { /* unreadable image: skip */ }
        setBusy({ done: k + 1, total: jobs.length });
        if (k % 5 === 4) setItems((x) => [...added.slice(-5), ...x.filter((i) => !added.some((a) => a.id === i.id))]);
        await new Promise((r) => setTimeout(r, 0));
      }
      setItems(await listShop());
      onToast(`Added ${added.length} products${skipped ? `, ${skipped} already there` : ''}`);
    } catch (e) { onToast(e instanceof Error ? e.message : 'Import failed'); }
    setBusy(null);
  };
  const addScreenshot = async (st: string, imgs: string[]) => {
    setSplitOpen(false); cancel.current = false; setBusy({ done: 0, total: imgs.length });
    const stamp = Date.now().toString(36); let n = 0;
    for (let k = 0; k < imgs.length && !cancel.current; k++) {
      try { await putShop({ id: shopId(st, `shot:${stamp}:${k}`), store: st, title: `${st} #${k + 1}`, link: '', img: imgs[k], ...(await measure(imgs[k])), addedAt: Date.now() }); n++; } catch { /* skip */ }
      setBusy({ done: k + 1, total: imgs.length }); await new Promise((r) => setTimeout(r, 0));
    }
    setItems(await listShop()); setBusy(null); onToast(`Added ${n} items from the screenshot`);
  };
  const remeasure = async () => {
    cancel.current = false; setBusy({ done: 0, total: items.length });
    for (let k = 0; k < items.length && !cancel.current; k++) {
      try { await putShop({ ...items[k], ...(await measure(items[k].img)) }); } catch { /* keep old */ }
      setBusy({ done: k + 1, total: items.length });
      await new Promise((r) => setTimeout(r, 0));
    }
    setItems(await listShop()); setBusy(null); onToast('Colours re-measured');
  };

  const stores = useMemo(() => [...new Set(items.map((i) => i.store))].sort(), [items]);
  const counts = useMemo(() => ({ fit: items.filter((i) => i.level === 'fit').length, close: items.filter((i) => i.level === 'close').length, no: items.filter((i) => i.level === 'no').length }), [items]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return items.filter((i) => (level === 'all' || i.level === level) && (store === 'all' || i.store === store) && (!t || (i.title + ' ' + i.store + ' ' + i.hex + ' ' + i.best).toLowerCase().includes(t)))
      .sort((a, b) => (a.level === b.level ? b.index - a.index : a.level === 'fit' ? -1 : b.level === 'fit' ? 1 : a.level === 'close' ? -1 : 1));
  }, [items, level, store, q]);

  const clearStore = async () => {
    const del = items.filter((i) => store === 'all' || i.store === store);
    if (!del.length || !confirm(`Remove ${del.length} products${store === 'all' ? '' : ' from ' + store}?`)) return;
    for (const d of del) await deleteShop(d.id);
    setItems(await listShop());
  };

  return (
    <section>
      <div className="savedbar">
        {lead}
        <button className="btn btn--sm" onClick={() => setSplitOpen(true)}>Split screenshot</button><a className="btn btn--sm" href="./colour-scanner-extension.zip" download>Get extension</a><label className="btn btn--primary btn--sm savedbar__add">Import shop file<input type="file" accept="application/json,.json" multiple hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }} /></label>
        <input className="search savedbar__search" type="search" placeholder="Search title, store, season…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search products" />
        <select aria-label="Store" value={store} onChange={(e) => setStore(e.target.value)}><option value="all">All stores</option>{stores.map((s) => <option key={s}>{s}</option>)}</select>
        <span className="savedbar__count small muted">{list.length}{list.length !== items.length ? `/${items.length}` : ''}</span>
      </div>
      <div className="row gap wrap shop__filters" role="group" aria-label="Season fit">
        {(['all', 'fit', 'close', 'no'] as Level[]).map((l) => (
          <button key={l} className={`chip ${level === l ? 'is-on' : ''}`} onClick={() => setLevel(l)} aria-pressed={level === l}>
            {l === 'all' ? `All (${items.length})` : `${LABEL[l]} (${counts[l]})`}
          </button>
        ))}
        <label className="small muted">Garment <select aria-label="Which part of the outfit to measure" value={part} onChange={(e) => { const v = e.target.value as GarmentPart; setPart(v); setSetting('shopPart', v); }}>
          <option value="any">Whole outfit (largest colour)</option><option value="top">Top / shirt</option><option value="bottom">Trousers / skirt</option></select></label>
        {items.length > 0 && !busy && <button className="btn btn--sm" onClick={remeasure}>Re-measure all</button>}
        {items.length > 0 && <button className="btn btn--sm" onClick={clearStore}>Remove {store === 'all' ? 'all' : 'store'}</button>}
      </div>
      {busy && (
        <p className="banner" role="status">Measuring colours… {busy.done}/{busy.total} <button className="btn btn--sm" onClick={() => { cancel.current = true; }}>Stop</button></p>
      )}
      {items.length === 0 && !busy && (
        <div className="card">
          <h3 className="card__title">No shop products yet</h3>
          <p className="small muted"><a className="linkbtn" href="./colour-scanner-extension.zip" download>Download the browser extension (.zip)</a>, unzip it, and in Chrome/Edge/Brave open <code>chrome://extensions</code> → Developer mode → Load unpacked. Then open a category page in a shop such as H&amp;M shirts, click the extension, then use “Import shop file” here to load the file it saves.</p>
        </div>
      )}
      <ul className="gal gal--cards shopgrid">
        {list.map((p) => (
          <li key={p.id} className="gal__item">
            {p.link ? (
              <a className={`gal__pic gal__pic--${TONE[p.level]}`} href={p.link} target="_blank" rel="noopener noreferrer" aria-label={`Open ${p.title} in ${p.store}`}>
                <img src={p.img} alt="" loading="lazy" /><span className="gal__dot" style={{ background: p.hex }} />
              </a>
            ) : (
              <div className={`gal__pic gal__pic--${TONE[p.level]}`}><img src={p.img} alt={p.title} loading="lazy" /><span className="gal__dot" style={{ background: p.hex }} /></div>
            )}
            <div className="gal__meta">
              <p className="gal__name" title={p.title}>{p.title}</p>
              <p className="small"><span className={`pill pill--${TONE[p.level]}`}>{LABEL[p.level]}</span> <strong className="gal__actual">{p.best}</strong></p>
              <p className="small muted gal__season">{p.store}{p.price ? ` · ${p.price}` : ''} · <span className="mono">{p.hex}</span></p>
              <p className="small"><button className="linkbtn" onClick={() => onAdjust(p)}>Adjust…</button> · <button className="linkbtn" onClick={() => onSaveColour(p)}>Save colour</button></p>
            </div>
          </li>
        ))}
      </ul>
      {splitOpen && <ScreenshotSplit onAdd={addScreenshot} onClose={() => setSplitOpen(false)} onToast={onToast} />}
    </section>
  );
}
