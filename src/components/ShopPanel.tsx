import { useEffect, useMemo, useState } from 'react';
import type { SavedSample } from '../storage/colourHistory';
import { getSetting, setSetting } from '../storage/database';
import { STORES, buildGrokPrompt, colourWords, customStores, googleShopUrl, itemWord, shopQuery, siteSearchUrl, type Dept, type ShopItem } from '../engine/shopping';

interface Props { samples: SavedSample[]; onClose: () => void; onToast: (m: string) => void }

/** "Find online": search links, a visual-search hand-off and a prompt for an AI assistant, for the selected saved colours. */
export function ShopPanel({ samples, onClose, onToast }: Props) {
  const [words, setWords] = useState<Record<string, string>>(() => Object.fromEntries(samples.map((s) => [s.id, itemWord(s.category)])));
  const [dept, setDept] = useState<Dept>('unisex');
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(STORES.map((s) => [s.id, s.on])));
  const [custom, setCustom] = useState('');
  const [region, setRegion] = useState('Denmark');
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => { (async () => {
    setDept(await getSetting<Dept>('shopDept', 'unisex'));
    const o = await getSetting<Record<string, boolean> | null>('shopStores', null); if (o) setOn((x) => ({ ...x, ...o }));
    setCustom(await getSetting<string>('shopCustom', ''));
    setRegion(await getSetting<string>('shopRegion', 'Denmark'));
  })().catch(() => {}); }, []);
  const save = (k: string, v: unknown) => { setSetting(k, v).catch(() => {}); };

  const items: ShopItem[] = useMemo(() => samples.map((s) => ({ sample: s, word: words[s.id] || 'shirt' })), [samples, words]);
  const stores = useMemo(() => [...STORES.filter((s) => on[s.id]), ...customStores(custom)], [on, custom]);
  const prompt = useMemo(() => buildGrokPrompt(items, stores, dept, region, region === 'Denmark' ? 'DKK' : 'EUR'), [items, stores, dept, region]);

  const copy = async (t: string, msg: string) => { try { await navigator.clipboard.writeText(t); onToast(msg); } catch { onToast('Copy not available — select the text and copy it'); } };
  const download = (s: SavedSample) => { if (!s.photo) return; const a = document.createElement('a'); a.href = s.photo; a.download = `${s.name.replace(/[^\w-]+/g, '_')}.jpg`; a.click(); };

  return (
    <div className="pe" role="dialog" aria-modal="true" aria-label="Find online">
      <header className="pe__bar">
        <h2 className="pe__title">Find online · {samples.length} {samples.length === 1 ? 'item' : 'items'}</h2>
        <div className="pe__actions"><button className="btn btn--sm" onClick={onClose}>Close</button></div>
      </header>
      <div className="pe__body shop">
        <section className="pe__view">
          <div className="card">
            <h3 className="card__title">1. Search shops by colour + item</h3>
            <p className="small muted">Opens a search for each item. No shop can filter by exact HEX, so check the real colour on the product photo.</p>
            <ul className="shop__items">
              {items.map(({ sample: s, word }) => {
                const q = shopQuery({ sample: s, word }, dept);
                return (
                  <li key={s.id} className="shop__item">
                    <div className="row gap">
                      {s.photo ? <img className="shop__thumb" src={s.photo} alt="" /> : <span className="shop__thumb" style={{ background: s.hex }} />}
                      <div className="grow">
                        <p className="gal__name">{s.name}</p>
                        <p className="small"><span className="sw" style={{ background: s.hex }} /> <span className="mono">{s.hex}</span> · {colourWords(s.hex)}</p>
                      </div>
                      <select aria-label="Item type" value={word} onChange={(e) => setWords((w) => ({ ...w, [s.id]: e.target.value }))}>
                        {[...new Set([word, 'shirt', 'top', 'knit sweater', 'jacket', 'blazer', 'dress', 'skirt', 'trousers', 'scarf', 'shoes', 'bag'])].map((w) => <option key={w} value={w}>{w}</option>)}
                      </select>
                    </div>
                    <div className="row gap wrap shop__links">
                      <a className="btn btn--sm btn--primary" href={googleShopUrl(q)} target="_blank" rel="noopener noreferrer">Google Shopping: “{q}”</a>
                      <button className="btn btn--sm" onClick={() => setOpen(open === s.id ? null : s.id)}>{open === s.id ? 'Hide' : 'Per store'} ({stores.length})</button>
                    </div>
                    {open === s.id && (
                      <div className="row gap wrap shop__links">
                        {stores.map((st) => <a key={st.id} className="chip" href={st.domain ? siteSearchUrl(st.domain, q) : googleShopUrl(`${st.name} ${q}`)} target="_blank" rel="noopener noreferrer">{st.name}</a>)}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="card">
            <h3 className="card__title">2. Search by picture (Google Lens)</h3>
            <p className="small muted">Lens matches the garment shape and style from a photo. Save the picture, open Lens, upload it. Browsers cannot hand a photo to Lens automatically.</p>
            <div className="row gap wrap">
              <a className="btn btn--sm btn--primary" href="https://lens.google.com/" target="_blank" rel="noopener noreferrer">Open Google Lens</a>
              {samples.filter((s) => s.photo).map((s) => <button key={s.id} className="btn btn--sm" onClick={() => download(s)}>Download “{s.name.length > 22 ? s.name.slice(0, 21) + '…' : s.name}”</button>)}
              {!samples.some((s) => s.photo) && <span className="small muted">These items have no picture, only a colour.</span>}
            </div>
          </div>

          <div className="card">
            <h3 className="card__title">3. Prompt for your Grok bot</h3>
            <p className="small muted">Includes all {samples.length} selected {samples.length === 1 ? 'item' : 'items'} (HEX, RGB, colour description, season) and your stores. Grok cannot see the photos, so attach them yourself if you want it to use the shape too.</p>
            <textarea className="shop__prompt" readOnly value={prompt} rows={14} onFocus={(e) => e.currentTarget.select()} aria-label="Prompt" />
            <div className="row gap"><button className="btn btn--primary" onClick={() => copy(prompt, 'Prompt copied')}>Copy prompt</button></div>
          </div>
        </section>

        <aside className="pe__side">
          <div className="card">
            <h3 className="card__title">Stores</h3>
            <div className="row gap wrap">
              {STORES.map((s) => (
                <label key={s.id} className={`chip ${on[s.id] ? 'is-on' : ''}`}>
                  <input type="checkbox" hidden checked={!!on[s.id]} onChange={(e) => { const n = { ...on, [s.id]: e.target.checked }; setOn(n); save('shopStores', n); }} />{s.name}
                </label>
              ))}
            </div>
            <label className="field">Add other stores (names or websites, comma separated)
              <textarea rows={2} value={custom} placeholder="e.g. nelly.com, bubbleroom.dk, Lindex" onChange={(e) => { setCustom(e.target.value); save('shopCustom', e.target.value); }} />
            </label>
            <label className="field">Department
              <select value={dept} onChange={(e) => { setDept(e.target.value as Dept); save('shopDept', e.target.value); }}>
                <option value="unisex">Any</option><option value="men">Men</option><option value="women">Women</option>
              </select>
            </label>
            <label className="field">Ships to
              <select value={region} onChange={(e) => { setRegion(e.target.value); save('shopRegion', e.target.value); }}>
                <option>Denmark</option><option>Germany</option><option>Sweden</option><option>Netherlands</option><option>the EU</option>
              </select>
            </label>
          </div>
        </aside>
      </div>
    </div>
  );
}
