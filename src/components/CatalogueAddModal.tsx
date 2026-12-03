import { useState } from 'react';
import { CATEGORIES, MALLS, STORES, parseItemInput, type CatalogueItem } from '../catalogue/catalogue';
import { colourNameFor, withScore } from '../catalogue/analyse';
import { garmentRead } from '../engine/garmentColour';
import { imageFileToDataUrl } from '../engine/sampleFields';

type Draft = Omit<CatalogueItem, 'id' | 'createdAt' | 'updatedAt'>;
const EMPTY: Draft = { title: '', category: 'shirt', brand: '', store: '', shoppingCenters: [], isDeal: false, isSecondhand: false, colorName: '', hex: '#6D7F98', source: 'manual', status: 'saved' };

/** Add a catalogue item by hand, or edit one. An uploaded photo is shrunk and its dominant garment colour fills the colour picker. */
export function CatalogueAddModal({ initial, onSave, onCancel }: { initial?: CatalogueItem; onSave: (draft: Draft) => void; onCancel: () => void }) {
  const [d, setD] = useState<Draft>(() => (initial ? { ...initial } : EMPTY));
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [num, setNum] = useState({ price: initial?.priceDkk?.toString() ?? '', orig: initial?.originalPriceDkk?.toString() ?? '' });
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const toggleMall = (m: string) => set('shoppingCenters', d.shoppingCenters.includes(m) ? d.shoppingCenters.filter((x) => x !== m) : [...d.shoppingCenters, m]);

  const upload = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      const img = await imageFileToDataUrl(file, 640);
      let hex = d.hex;
      try { hex = (await garmentRead(img)).hex; } catch { /* keep the current colour */ }
      setD((x) => ({ ...x, imageUrl: img, hex, colorName: x.colorName || colourNameFor(hex) }));
    } catch { setErrors(['That file could not be read as an image.']); }
    setBusy(false);
  };
  const extractFromUrl = async () => {
    if (!d.imageUrl) return;
    setBusy(true);
    try { const hex = (await garmentRead(d.imageUrl)).hex; setD((x) => ({ ...x, hex, colorName: x.colorName || colourNameFor(hex) })); }
    catch { setErrors(['The colour could not be read from that image (some shops block reading images from other sites). Pick the colour by hand or upload the photo.']); }
    setBusy(false);
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = { ...d, priceDkk: num.price === '' ? undefined : Number(num.price), originalPriceDkk: num.orig === '' ? undefined : Number(num.orig), url: d.url || undefined, imageUrl: d.imageUrl || undefined, colorName: d.colorName || colourNameFor(d.hex) };
    const p = parseItemInput(raw);
    if (!p.ok) { setErrors(p.errors); return; }
    const v = p.value;
    if (v.originalPriceDkk !== undefined && v.priceDkk !== undefined && v.priceDkk < v.originalPriceDkk) v.isDeal = true;
    const { id: _i, createdAt: _c, updatedAt: _u, ...draft } = withScore({ ...v, id: '', createdAt: 0, updatedAt: 0 });
    onSave(draft);
  };

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="cat-add-title" onClick={onCancel}>
      <form className="sheet__panel" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="sheet__head">
          <h2 id="cat-add-title" className="card__title">{initial ? 'Edit item' : 'Add item manually'}</h2>
          <button type="button" className="linkbtn" onClick={onCancel}>Cancel</button>
        </div>
        {errors.length > 0 && <ul className="cat__errors" role="alert">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}
        <label className="field"><span>Title *</span><input value={d.title} onChange={(e) => set('title', e.target.value)} placeholder="e.g. Oxford shirt, dusty blue" required /></label>
        <div className="cat__row">
          <label className="field"><span>Category</span><select value={d.category} onChange={(e) => set('category', e.target.value as Draft['category'])}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label className="field"><span>Brand</span><input value={d.brand} onChange={(e) => set('brand', e.target.value)} /></label>
        </div>
        <div className="cat__row">
          <label className="field"><span>Store</span><input list="cat-stores" value={d.store} onChange={(e) => set('store', e.target.value)} placeholder="H&M Denmark" /><datalist id="cat-stores">{STORES.map((s) => <option key={s} value={s} />)}</datalist></label>
          <label className="field"><span>Fabric</span><input value={d.fabric ?? ''} onChange={(e) => set('fabric', e.target.value || undefined)} placeholder="cotton, wool…" /></label>
        </div>
        <div className="field"><span>Available at</span>
          <div className="chips" role="group" aria-label="Shopping centres">{MALLS.map((m) => <button type="button" key={m} aria-pressed={d.shoppingCenters.includes(m)} className={`chipbtn ${d.shoppingCenters.includes(m) ? 'is-on' : ''}`} onClick={() => toggleMall(m)}>{m}</button>)}</div>
        </div>
        <div className="cat__row">
          <label className="field"><span>Price (DKK)</span><input inputMode="decimal" value={num.price} onChange={(e) => setNum((n) => ({ ...n, price: e.target.value }))} /></label>
          <label className="field"><span>Original price (DKK)</span><input inputMode="decimal" value={num.orig} onChange={(e) => setNum((n) => ({ ...n, orig: e.target.value }))} /></label>
        </div>
        <div className="cat__row">
          <label className="check"><input type="checkbox" checked={d.isDeal} onChange={(e) => set('isDeal', e.target.checked)} /> Deal</label>
          <label className="check"><input type="checkbox" checked={d.isSecondhand} onChange={(e) => set('isSecondhand', e.target.checked)} /> Secondhand</label>
        </div>
        <label className="field"><span>Product URL</span><input type="url" value={d.url ?? ''} onChange={(e) => set('url', e.target.value || undefined)} placeholder="https://…" /></label>
        <div className="field"><span>Image</span>
          <input type="url" value={d.imageUrl?.startsWith('data:') ? '' : d.imageUrl ?? ''} placeholder={d.imageUrl?.startsWith('data:') ? 'Uploaded photo' : 'Image URL, or upload below'} onChange={(e) => set('imageUrl', e.target.value || undefined)} />
          <div className="cat__row">
            <label className="btn btn--sm">Upload photo<input type="file" accept="image/*" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} /></label>
            <button type="button" className="btn btn--sm" disabled={!d.imageUrl || busy} onClick={extractFromUrl}>Read colour from image</button>
          </div>
          {d.imageUrl && <img className="cat__preview" src={d.imageUrl} alt="Item preview" />}
          {busy && <span className="small muted">Reading the colour…</span>}
        </div>
        <div className="field"><span>Colour</span>
          <div className="cat__row">
            <input type="color" value={d.hex.toLowerCase()} onChange={(e) => set('hex', e.target.value.toUpperCase())} aria-label="Colour picker" />
            <input className="mono" value={d.hex} maxLength={7} onChange={(e) => set('hex', e.target.value.toUpperCase())} aria-label="HEX" spellCheck={false} />
            <input value={d.colorName} onChange={(e) => set('colorName', e.target.value)} placeholder={colourNameFor(/^#[0-9a-f]{6}$/i.test(d.hex) ? d.hex : '#808080')} aria-label="Colour name" />
          </div>
        </div>
        <button className="btn btn--primary btn--block" type="submit" disabled={busy}>{initial ? 'Save changes' : 'Add to Catalogue'}</button>
      </form>
    </div>
  );
}
