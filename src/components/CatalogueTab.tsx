import { useCallback, useEffect, useMemo, useState } from 'react';
import { CATEGORIES, MALLS, STATUSES, filterItems, type CatalogueFilter, type CatalogueItem } from '../catalogue/catalogue';
import { withScore } from '../catalogue/analyse';
import { addCatalogueItems, deleteCatalogueItem, listCatalogue, patchCatalogueItem, putCatalogueItem } from '../storage/catalogueStore';
import { CatalogueAddModal } from './CatalogueAddModal';
import { CatalogueSimilar } from './CatalogueSimilar';

const MAX_SLIDER = 2000;
const dkk = (n: number) => `${Math.round(n).toLocaleString('da-DK')} DKK`;

/** The Catalogue: a wish list that you and the Grok shopping bot both add to. */
export function CatalogueTab({ rev = 0, onToast, onUseInAnalysis }: { rev?: number; onToast: (m: string) => void; onUseInAnalysis: (item: CatalogueItem) => void }) {
  const [items, setItems] = useState<CatalogueItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [mall, setMall] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [dealsOnly, setDealsOnly] = useState(false);
  const [secondhandOnly, setSecondhandOnly] = useState(false);
  const [source, setSource] = useState<'' | 'grok_bot' | 'manual'>('');
  const [status, setStatus] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<CatalogueItem | null>(null);
  const [similar, setSimilar] = useState<CatalogueItem | null>(null);

  const reload = useCallback(() => listCatalogue().then((l) => { setItems(l); setLoaded(true); }).catch(() => { setLoaded(true); onToast('Could not read the Catalogue from this device'); }), [onToast]);
  useEffect(() => { void reload(); }, [reload, rev]);

  const filter: CatalogueFilter = useMemo(() => ({
    q, category: category || undefined, shoppingCenter: mall || undefined, maxPriceDkk: maxPrice.trim() !== '' && Number.isFinite(Number(maxPrice)) ? Number(maxPrice) : undefined,
    isDeal: dealsOnly || undefined, isSecondhand: secondhandOnly || undefined, source: source || undefined, status: status || undefined,
  }), [q, category, mall, maxPrice, dealsOnly, secondhandOnly, source, status]);
  const shown = useMemo(() => filterItems(items, filter), [items, filter]);
  const filtering = Object.values(filter).some((v) => v !== undefined && v !== '');
  const clear = () => { setQ(''); setCategory(''); setMall(''); setMaxPrice(''); setDealsOnly(false); setSecondhandOnly(false); setSource(''); setStatus(''); };

  const saveNew = async (draft: unknown) => {
    const r = await addCatalogueItems(draft, 'manual');
    setAdding(false); await reload();
    onToast(r.errors.length ? r.errors[0].errors[0] : r.updated ? 'Already saved: price and deal updated' : 'Added to Catalogue');
  };
  const saveEdit = async (draft: unknown) => {
    if (!editing) return;
    // Fields the user emptied are absent from the draft: send them as cleared so the patch removes them.
    const r = await patchCatalogueItem(editing.id, { priceDkk: null, originalPriceDkk: null, url: '', imageUrl: '', fabric: '', ...(draft as object) });
    setEditing(null); await reload(); onToast(r.ok ? 'Saved' : r.errors[0]);
  };
  const setItemStatus = async (i: CatalogueItem, s: CatalogueItem['status']) => { await putCatalogueItem({ ...i, status: s, updatedAt: Date.now() }); await reload(); };
  const remove = async (i: CatalogueItem) => { if (!window.confirm(`Delete “${i.title}” from the Catalogue?`)) return; await deleteCatalogueItem(i.id); await reload(); onToast('Deleted'); };

  /** Bot output: one item, an array, or the API's `{ items: [...] }` response. */
  const importFile = async (files: FileList | null) => {
    if (!files?.length) return;
    let created = 0, updated = 0, rejected = 0;
    try {
      for (const f of Array.from(files)) {
        const j = JSON.parse(await f.text());
        const list: unknown[] = Array.isArray(j) ? j : Array.isArray(j?.items) ? j.items : [j];
        const r = await addCatalogueItems(list, 'grok_bot');
        // Fill in a missing Soft Summer score for what was just stored (a score sent by the bot is kept).
        for (const i of r.changed) await putCatalogueItem(withScore(i));
        created += r.created; updated += r.updated; rejected += r.errors.length;
      }
      await reload();
      onToast(`Imported ${created} new${updated ? `, ${updated} updated` : ''}${rejected ? `, ${rejected} skipped (invalid)` : ''}`);
    } catch { onToast('That file is not valid JSON'); }
  };

  return (
    <section className="cat">
      <div className="cat__top">
        <h2 className="card__title">Catalogue</h2>
        <div className="cat__actions">
          <label className="btn btn--sm" title="Import items found by the Grok bot (JSON)">Import bot JSON<input type="file" accept="application/json,.json" multiple hidden onChange={(e) => { void importFile(e.target.files); e.target.value = ''; }} /></label>
          <button className="btn btn--primary btn--sm" onClick={() => setAdding(true)}>+ Add item</button>
        </div>
      </div>

      <div className="cat__filters card">
        <input type="search" className="cat__q" placeholder="Search title, brand, store, colour…" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="chips" role="group" aria-label="Category">
          <button className={`chipbtn ${category === '' ? 'is-on' : ''}`} onClick={() => setCategory('')}>All</button>
          {CATEGORIES.map((c) => <button key={c} className={`chipbtn ${category === c ? 'is-on' : ''}`} aria-pressed={category === c} onClick={() => setCategory(category === c ? '' : c)}>{c}</button>)}
        </div>
        <div className="chips" role="group" aria-label="Shopping centre">
          {MALLS.map((m) => <button key={m} className={`chipbtn ${mall === m ? 'is-on' : ''}`} aria-pressed={mall === m} onClick={() => setMall(mall === m ? '' : m)}>{m}</button>)}
        </div>
        <div className="cat__row cat__row--wrap">
          <label className="cat__price">Max price
            <input type="range" min={0} max={MAX_SLIDER} step={50} value={Math.min(Number(maxPrice) || MAX_SLIDER, MAX_SLIDER)} onChange={(e) => setMaxPrice(Number(e.target.value) >= MAX_SLIDER ? '' : e.target.value)} aria-label="Max price slider" />
            <input inputMode="numeric" className="cat__num" placeholder="any" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Max price in DKK" /> DKK
          </label>
          <label className="check"><input type="checkbox" checked={dealsOnly} onChange={(e) => setDealsOnly(e.target.checked)} /> Deals only</label>
          <label className="check"><input type="checkbox" checked={secondhandOnly} onChange={(e) => setSecondhandOnly(e.target.checked)} /> Secondhand</label>
          <div className="seg seg--mode" role="group" aria-label="Source">
            <button className={`seg__btn ${source === '' ? 'is-on' : ''}`} onClick={() => setSource('')}>All</button>
            <button className={`seg__btn ${source === 'grok_bot' ? 'is-on' : ''}`} onClick={() => setSource('grok_bot')}>Grok Bot</button>
            <button className={`seg__btn ${source === 'manual' ? 'is-on' : ''}`} onClick={() => setSource('manual')}>Manual</button>
          </div>
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">Any status</option>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
          {filtering && <button className="linkbtn" onClick={clear}>Clear filters</button>}
        </div>
      </div>

      <p className="small muted cat__count" aria-live="polite">{loaded ? `${shown.length} of ${items.length} items` : 'Loading…'}</p>
      {loaded && items.length === 0 && <div className="card"><p>Nothing here yet. Add an item by hand, or import a JSON file from the Grok shopping bot.</p></div>}
      {loaded && items.length > 0 && shown.length === 0 && <p className="muted">No items match these filters.</p>}

      <ul className="cat__grid">
        {shown.map((i) => (
          <li key={i.id} className="cat__card">
            <div className="cat__pic">
              {i.imageUrl ? <img src={i.imageUrl} alt={i.title} loading="lazy" referrerPolicy="no-referrer" /> : <span className="cat__nopic" style={{ background: i.hex }} aria-hidden />}
              <span className={`cat__tag ${i.source === 'grok_bot' ? 'cat__tag--bot' : ''}`}>{i.source === 'grok_bot' ? 'Grok Bot' : 'Manual'}</span>
              {i.softSummerScore !== undefined && <span className={`pill ${i.softSummerScore >= 70 ? 'pill--ok' : i.softSummerScore >= 45 ? 'pill--warn' : 'pill--bad'} cat__score`} title={i.softSummerNotes ?? 'Soft Summer score'}>Soft Summer {i.softSummerScore}</span>}
            </div>
            <div className="cat__body">
              <div className="cat__swatchrow"><span className="cat__sw" style={{ background: i.hex }} /><span className="mono small">{i.hex}</span>{i.colorName && <span className="small muted">{i.colorName}</span>}</div>
              <h3 className="cat__title">{i.url ? <a href={i.url} target="_blank" rel="noopener noreferrer">{i.title}</a> : i.title}</h3>
              <p className="small muted cat__meta">{[i.brand, i.store, i.category].filter(Boolean).join(' · ')}</p>
              <p className="cat__price-line">
                {i.priceDkk !== undefined ? <b>{dkk(i.priceDkk)}</b> : <span className="muted small">No price</span>}
                {i.originalPriceDkk !== undefined && i.originalPriceDkk !== i.priceDkk && <s className="muted small">{dkk(i.originalPriceDkk)}</s>}
                {i.isDeal && <span className="pill pill--ok">Deal</span>}
                {i.isSecondhand && <span className="pill pill--warn">Secondhand</span>}
              </p>
              {i.shoppingCenters.length > 0 && <div className="cat__malls">{i.shoppingCenters.map((m) => <span key={m} className="cat__mall">{m}</span>)}</div>}
              {i.analysisResult && <p className="small muted">Analysed: {i.analysisResult.verdict} · {i.analysisResult.topSeason}</p>}
              <div className="cat__btns">
                <button className="btn btn--sm" onClick={() => setSimilar(i)}>Find similar</button>
                <button className="btn btn--sm" onClick={() => onUseInAnalysis(i)}>Use in Color Analysis</button>
              </div>
              <div className="cat__foot">
                <select value={i.status} onChange={(e) => void setItemStatus(i, e.target.value as CatalogueItem['status'])} aria-label={`Status of ${i.title}`}>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
                <button className="linkbtn" onClick={() => setEditing(i)}>Edit</button>
                <button className="linkbtn" onClick={() => void remove(i)}>Delete</button>
              </div>
            </div>
          </li>
        ))}
      </ul>

      {adding && <CatalogueAddModal onSave={(d) => void saveNew(d)} onCancel={() => setAdding(false)} />}
      {editing && <CatalogueAddModal initial={editing} onSave={(d) => void saveEdit(d)} onCancel={() => setEditing(null)} />}
      {similar && <CatalogueSimilar item={similar} all={items} onClose={() => setSimilar(null)} onOpen={(i) => setSimilar(i)} />}
    </section>
  );
}
