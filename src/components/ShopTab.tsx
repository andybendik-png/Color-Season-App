import { useEffect, useMemo, useRef, useState } from 'react';
import { analyseHex, simpleVerdict } from '../engine/seasonalMatching';
import { garmentRead, type GarmentOptions, type GarmentPart } from '../engine/garmentColour';
import { getSetting, setSetting } from '../storage/database';
import { ScreenshotSplit } from './ScreenshotSplit';
import { deleteShop, listShop, parseShopFile, putShop, shopId, type ShopProduct } from '../storage/shopStore';

type Level = 'all' | 'fit' | 'close' | 'no';
const TONE = { fit: 'ok', close: 'warn', no: 'bad' } as const;
const LABEL = { fit: 'Fit', close: 'Close', no: 'Not a fit' } as const;

/** Products imported from shops by the browser extension, measured and filterable by season fit. */
export function ShopTab({ rev = 0, lead, savedIds, onToast, onSaveColour, onAdjust, onSaveMany }: {
  rev?: number; lead?: React.ReactNode; savedIds: Set<string>; onToast: (m: string) => void; onSaveColour: (p: ShopProduct) => void; onAdjust: (p: ShopProduct) => void;
  onSaveMany: (ps: ShopProduct[]) => Promise<Record<string, string>>;
}) {
  const [items, setItems] = useState<ShopProduct[]>([]);
  const [level, setLevel] = useState<Level>('all');
  const [store, setStore] = useState('all');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const cancel = useRef(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [part, setPart] = useState<GarmentPart>('any');
  const [selecting, setSelecting] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [onlyNew, setOnlyNew] = useState(false);
  const [onlyUnsaved, setOnlyUnsaved] = useState(false);
  const isSaved = (p: ShopProduct) => !!p.savedId && savedIds.has(p.savedId);
  const latest = useMemo(() => items.reduce<ShopProduct | null>((m, i) => (i.batch && (!m || i.addedAt > m.addedAt) ? i : m), null)?.batch, [items]);
  /** After an import: show just the new batch, in select mode, with its Fit items ticked. */
  const review = (all: ShopProduct[], batch: string) => {
    const fresh = all.filter((i) => i.batch === batch);
    if (!fresh.length) return;
    setLevel('all'); setStore('all'); setQ(''); setOnlyNew(true); setOnlyUnsaved(false); setSelecting(true);
    setSel(new Set(fresh.filter((i) => i.level === 'fit' && !isSaved(i)).map((i) => i.id)));
  };

  useEffect(() => { listShop().then(setItems).catch(() => {}); }, [rev]);
  useEffect(() => { getSetting<GarmentPart | null>('shopPart', null).then((v) => v && setPart(v)).catch(() => {}); }, []);

  const [mOpen, setMOpen] = useState(false);
  const [mo, setMo] = useState<Required<GarmentOptions>>({ part: 'any', cluster: 'largest', area: 'auto', trim: 0.1 });
  const measure = async (img: string, o: GarmentOptions = { part }) => {
    const r = await garmentRead(img, o);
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
      const batch = Date.now().toString(36);
      const added: ShopProduct[] = [];
      for (let k = 0; k < jobs.length && !cancel.current; k++) {
        const { store: st, p, id } = jobs[k];
        try {
          const prod: ShopProduct = { id, store: st, title: p.title, price: p.price, link: p.link, img: p.img, ...(await measure(p.img)), addedAt: Date.now(), batch };
          await putShop(prod); added.push(prod);
        } catch { /* unreadable image: skip */ }
        setBusy({ done: k + 1, total: jobs.length });
        if (k % 5 === 4) setItems((x) => [...added.slice(-5), ...x.filter((i) => !added.some((a) => a.id === i.id))]);
        await new Promise((r) => setTimeout(r, 0));
      }
      const all = await listShop(); setItems(all); review(all, batch);
      onToast(`Added ${added.length} products${skipped ? `, ${skipped} already there` : ''}`);
    } catch (e) { onToast(e instanceof Error ? e.message : 'Import failed'); }
    setBusy(null);
  };
  const addScreenshot = async (st: string, imgs: string[]) => {
    setSplitOpen(false); cancel.current = false; setBusy({ done: 0, total: imgs.length });
    const stamp = Date.now().toString(36); let n = 0;
    for (let k = 0; k < imgs.length && !cancel.current; k++) {
      try { await putShop({ id: shopId(st, `shot:${stamp}:${k}`), store: st, title: `${st} #${k + 1}`, link: '', img: imgs[k], ...(await measure(imgs[k])), addedAt: Date.now(), batch: stamp }); n++; } catch { /* skip */ }
      setBusy({ done: k + 1, total: imgs.length }); await new Promise((r) => setTimeout(r, 0));
    }
    const all = await listShop(); setItems(all); setBusy(null); review(all, stamp); onToast(`Added ${n} items from the screenshot`);
  };
  /** Re-measure some items. With `o`, those options are used and remembered on each item; without, each keeps its own (or the Garment setting). */
  const remeasure = async (todo: ShopProduct[] = items, o?: GarmentOptions) => {
    cancel.current = false; setBusy({ done: 0, total: todo.length });
    for (let k = 0; k < todo.length && !cancel.current; k++) {
      const use = o ?? todo[k].opts ?? { part };
      try { await putShop({ ...todo[k], ...(await measure(todo[k].img, use)), ...(o ? { opts: o } : {}) }); } catch { /* keep old */ }
      setBusy({ done: k + 1, total: todo.length });
      await new Promise((r) => setTimeout(r, 0));
    }
    setItems(await listShop()); setBusy(null); onToast(`Re-measured ${todo.length} ${todo.length === 1 ? 'item' : 'items'}`);
  };
  const openMeasure = () => { const f = chosen[0]?.opts; setMo({ part: f?.part ?? part, cluster: f?.cluster ?? 'largest', area: f?.area ?? 'auto', trim: f?.trim ?? 0.1 }); setMOpen(true); };

  const stores = useMemo(() => [...new Set(items.map((i) => i.store))].sort(), [items]);
  const counts = useMemo(() => ({ fit: items.filter((i) => i.level === 'fit').length, close: items.filter((i) => i.level === 'close').length, no: items.filter((i) => i.level === 'no').length }), [items]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return items.filter((i) => (level === 'all' || i.level === level) && (!onlyNew || i.batch === latest) && (!onlyUnsaved || !isSaved(i)) && (store === 'all' || i.store === store) && (!t || (i.title + ' ' + i.store + ' ' + i.hex + ' ' + i.best).toLowerCase().includes(t)))
      .sort((a, b) => (a.level === b.level ? b.index - a.index : a.level === 'fit' ? -1 : b.level === 'fit' ? 1 : a.level === 'close' ? -1 : 1));
  }, [items, level, store, q, onlyNew, onlyUnsaved, latest, savedIds]);

  const toggle = (id: string) => setSel((s0) => { const n = new Set(s0); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  /** Quick picks act on what is shown and never re-pick items already in Colours. */
  const pick = (f: (p: ShopProduct) => boolean) => setSel(new Set(list.filter((p) => f(p) && !isSaved(p)).map((p) => p.id)));
  const chosen = items.filter((i) => sel.has(i.id));
  const hidden = chosen.filter((c) => !list.some((l) => l.id === c.id)).length;
  const saveChosen = async () => {
    const todo = chosen.filter((c) => !isSaved(c)); if (!todo.length) return;
    const ids = await onSaveMany(todo);
    for (const c of todo) if (ids[c.id]) await putShop({ ...c, savedId: ids[c.id] });
    setItems(await listShop()); setSel(new Set());
  };
  const removeChosen = async () => {
    if (!chosen.length || !confirm(`Remove ${chosen.length} items from Shop? Colours you already saved stay in Colours.`)) return;
    for (const c of chosen) await deleteShop(c.id);
    setItems(await listShop()); setSel(new Set());
  };
  const endSelect = () => { setSelecting(false); setSel(new Set()); setOnlyNew(false); };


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
      <p className="small muted shop__hint">Everything you fetch or split stays here. Pick the ones you like and save them to Colours.</p>
      <div className="row gap wrap shop__filters" role="group" aria-label="Season fit">
        {(['all', 'fit', 'close', 'no'] as Level[]).map((l) => (
          <button key={l} className={`chip ${level === l ? 'is-on' : ''}`} onClick={() => setLevel(l)} aria-pressed={level === l}>
            {l === 'all' ? `All (${items.length})` : `${LABEL[l]} (${counts[l]})`}
          </button>
        ))}
        {latest && <button className={`chip ${onlyNew ? 'is-on' : ''}`} aria-pressed={onlyNew} onClick={() => setOnlyNew((v) => !v)}>Latest import ({items.filter((i) => i.batch === latest).length})</button>}
        <button className={`chip ${onlyUnsaved ? 'is-on' : ''}`} aria-pressed={onlyUnsaved} onClick={() => setOnlyUnsaved((v) => !v)}>Not in Colours ({items.filter((i) => !isSaved(i)).length})</button>
        {items.length > 0 && <button className={`btn btn--sm ${selecting ? 'btn--primary' : ''}`} onClick={() => (selecting ? endSelect() : setSelecting(true))}>{selecting ? 'Done selecting' : 'Select…'}</button>}
        <label className="small muted">Garment <select aria-label="Which part of the outfit to measure" value={part} onChange={(e) => { const v = e.target.value as GarmentPart; setPart(v); setSetting('shopPart', v); }}>
          <option value="any">Whole outfit (largest colour)</option><option value="top">Top / shirt</option><option value="bottom">Trousers / skirt</option></select></label>
        {items.length > 0 && !busy && <button className="btn btn--sm" onClick={() => remeasure()}>Re-measure all</button>}
        {items.length > 0 && !selecting && <button className="btn btn--sm" onClick={clearStore}>Remove {store === 'all' ? 'all' : 'store'}</button>}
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
          <li key={p.id} className={`gal__item ${selecting && sel.has(p.id) ? 'is-sel' : ''}`}>
            {selecting ? (
              <button className={`gal__pic gal__pic--${TONE[p.level]}`} onClick={() => toggle(p.id)} aria-pressed={sel.has(p.id)} aria-label={`Select ${p.title}`}>
                <img src={p.img} alt="" loading="lazy" /><span className="gal__dot" style={{ background: p.hex }} />
                <span className="selchk" aria-hidden>{sel.has(p.id) ? '✓' : ''}</span>
              </button>
            ) : p.link ? (
              <a className={`gal__pic gal__pic--${TONE[p.level]}`} href={p.link} target="_blank" rel="noopener noreferrer" aria-label={`Open ${p.title} in ${p.store}`}>
                <img src={p.img} alt="" loading="lazy" /><span className="gal__dot" style={{ background: p.hex }} />
              </a>
            ) : (
              <div className={`gal__pic gal__pic--${TONE[p.level]}`}><img src={p.img} alt={p.title} loading="lazy" /><span className="gal__dot" style={{ background: p.hex }} /></div>
            )}
            <div className="gal__meta">
              <p className="gal__name" title={p.title}>{p.title}</p>
              <p className="small"><span className={`pill pill--${TONE[p.level]}`}>{LABEL[p.level]}</span> <strong className="gal__actual">{p.best}</strong>{isSaved(p) && <span className="small muted"> · ✓ In Colours</span>}</p>
              <p className="small muted gal__season">{p.store}{p.price ? ` · ${p.price}` : ''} · <span className="mono">{p.hex}</span></p>
              <p className="small"><button className="linkbtn" onClick={() => onAdjust(p)}>Adjust…</button> · <button className="linkbtn" onClick={() => onSaveColour(p)}>Save colour</button></p>
            </div>
          </li>
        ))}
      </ul>
      {selecting && (
        <div className="selbar" role="toolbar" aria-label="Selection">
          <span className="small"><strong>{chosen.length}</strong> selected{hidden ? ` (${hidden} not shown)` : ''}</span>
          <span className="small muted">Pick from shown:</span>
          <button className="chip" onClick={() => pick((p) => p.level === 'fit')}>Fit</button>
          <button className="chip" onClick={() => pick((p) => p.level !== 'no')}>Fit + Close</button>
          <button className="chip" onClick={() => pick(() => true)}>All</button>
          <button className="chip" onClick={() => setSel(new Set())}>None</button>
          <span className="selbar__end">
            <button className="btn btn--sm" disabled={!chosen.length || !!busy} onClick={openMeasure} aria-expanded={mOpen}>Re-measure…</button>
            <button className="btn btn--sm" disabled={!chosen.length} onClick={removeChosen}>Remove</button>
            <button className="btn btn--primary btn--sm" disabled={!chosen.some((c) => !isSaved(c))} onClick={saveChosen}>Save {chosen.filter((c) => !isSaved(c)).length} to Colours</button>
            <button className="btn btn--sm" onClick={endSelect}>Done</button>
          </span>
          {mOpen && (
            <div className="measurebox" role="group" aria-label="Re-measure options">
              <label className="small">Garment <select value={mo.part} onChange={(e) => setMo({ ...mo, part: e.target.value as GarmentPart })}>
                <option value="any">Whole outfit</option><option value="top">Top / shirt</option><option value="bottom">Trousers / skirt</option></select></label>
              <label className="small">Colour to take <select value={mo.cluster} onChange={(e) => setMo({ ...mo, cluster: e.target.value as typeof mo.cluster })}>
                <option value="largest">Main colour (largest area)</option><option value="second">Second colour</option><option value="darkest">Darkest colour</option><option value="lightest">Lightest colour</option></select></label>
              <label className="small">Look at <select value={mo.area} onChange={(e) => setMo({ ...mo, area: e.target.value as typeof mo.area })}>
                <option value="auto">Clothes (auto-detect)</option><option value="centre">Middle of picture (flat-lay / no model)</option></select></label>
              <label className="small">Ignore shadows &amp; shine <select value={mo.trim} onChange={(e) => setMo({ ...mo, trim: +e.target.value })}>
                <option value={0.03}>A little</option><option value={0.1}>Normal</option><option value={0.25}>A lot</option></select></label>
              <span className="selbar__end">
                <button className="btn btn--sm" onClick={() => setMOpen(false)}>Cancel</button>
                <button className="btn btn--primary btn--sm" disabled={!chosen.length} onClick={() => { setMOpen(false); remeasure(chosen, { ...mo }); }}>Re-measure {chosen.length}</button>
              </span>
              <p className="small muted measurebox__note">Replaces the shop colour and picker spot (also any you placed with Adjust…). Colours already saved to Colours are not changed.</p>
            </div>
          )}
        </div>
      )}
      {splitOpen && <ScreenshotSplit onAdd={addScreenshot} onClose={() => setSplitOpen(false)} onToast={onToast} />}
    </section>
  );
}
