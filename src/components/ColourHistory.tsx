import { ShopPanel } from './ShopPanel';
import { useEffect, useMemo, useState } from 'react';
import { ITEM_CATEGORIES, type ItemCategory, type SavedSample } from '../storage/colourHistory';
import { fmtDate, fmt } from './format';
import { analyseHex, simpleVerdict } from '../engine/seasonalMatching';
import { PhotoRing } from './PhotoRing';
import { SeasonTargetSelect, type TargetChoice } from './SeasonTargetSelect';
import type { SavedAnalysis } from '../storage/analyses';

export type GalleryView = 'tiles' | 'cards' | 'list' | 'full';
const VIEWS: [GalleryView, string, string][] = [['tiles', 'Photos', '▦'], ['cards', 'Cards', '▥'], ['list', 'List', '☰'], ['full', 'Full detail', '≣']];
const verdictCache = new Map<string, ReturnType<typeof simpleVerdict>>();
const verdictOf = (s: SavedSample) => {
  const k = `${s.hex}|${s.target?.id ?? ''}`;
  let v = verdictCache.get(k);
  if (!v) { v = simpleVerdict(analyseHex(s.hex, s.target?.id)); verdictCache.set(k, v); }
  return v;
};
/** Fit label + season shown on a compact item: green fit / orange close / red not, against its chosen season/person or Soft Summer. */
const fitOf = (s: SavedSample) => {
  const v = verdictOf(s);
  return { label: v.label, actual: v.best, season: s.target ? (s.target.person ? `${s.target.person} · ${s.target.name}` : s.target.name) : 'Soft Summer', tone: v.tone };
};
const focus = (s: SavedSample) => (s.pick ? `${(s.pick.x * 100).toFixed(1)}% ${(s.pick.y * 100).toFixed(1)}%` : 'center');

type Filter = 'all' | 'palette' | 'fits' | 'borderline' | 'not';
interface Props {
  samples: SavedSample[];
  compareIds: string[];
  onToggleCompare: (id: string) => void;
  onUpdate: (s: SavedSample) => void;
  onDelete: (id: string) => void;
  onCopy: (hex: string) => void;
  onOpen: (s: SavedSample) => void;
  onExport: () => void;
  onImport: (file: File) => void;
  onEditPhoto: (s: SavedSample) => void;
  onUploadPhoto: (file: File) => void;
  onGenerate: (s: SavedSample) => void;
  people: SavedAnalysis[];
  defaultTarget: TargetChoice | null;
  onDefaultTarget: (t: TargetChoice | null) => void;
  view: GalleryView;
  onView: (v: GalleryView) => void;
  lead?: React.ReactNode;
  onToast?: (m: string) => void;
}

export function ColourHistory({ samples, compareIds, onToggleCompare, onUpdate, onDelete, onCopy, onOpen, onExport, onImport, onEditPhoto, onUploadPhoto, onGenerate, people, defaultTarget, onDefaultTarget, view, onView, lead, onToast }: Props) {
  const [shopIds, setShopIds] = useState<string[]>([]);
  const [shopOpen, setShopOpen] = useState(false);
  const toggleShop = (id: string) => setShopIds((x) => (x.includes(id) ? x.filter((i) => i !== id) : [...x, id]));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [menu, setMenu] = useState<{ s: SavedSample; x: number; y: number } | null>(null);
  const openMenu = (s: SavedSample, x: number, y: number) => setMenu({ s, x: Math.min(x, window.innerWidth - 230), y: Math.min(y, window.innerHeight - 270) });
  useEffect(() => { if (!menu) return; const c = () => setMenu(null); window.addEventListener('scroll', c, true); window.addEventListener('resize', c); return () => { window.removeEventListener('scroll', c, true); window.removeEventListener('resize', c); }; }, [menu]);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [editing, setEditing] = useState<string | null>(null);
  const [cat, setCat] = useState<ItemCategory | 'all' | 'none'>('all');
  const [viewing, setViewing] = useState<SavedSample | null>(null);
  const usedCats = useMemo(() => ITEM_CATEGORIES.filter((c) => samples.some((s) => s.category === c)), [samples]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return samples.filter((s) => {
      if (filter === 'palette' && !s.inPalette) return false;
      if (filter === 'fits' && verdictOf(s).level !== 'fit') return false;
      if (filter === 'borderline' && verdictOf(s).level !== 'close') return false;
      if (filter === 'not' && verdictOf(s).level !== 'no') return false;
      if (cat === 'none' && s.category) return false;
      if (cat !== 'all' && cat !== 'none' && s.category !== cat) return false;
      if (!t) return true;
      return [s.name, s.hex, s.rawHex, s.bestSeasonName, s.softSummerMatch, s.clothing, s.notes ?? '', s.category ?? ''].some((x) => x.toLowerCase().includes(t));
    });
  }, [samples, q, filter, cat]);

  return (
    <section>
      <div className="savedbar">
        {lead}
        {shopIds.length > 0 && <button className="btn btn--sm btn--primary" onClick={() => setShopOpen(true)}>Find online ({shopIds.length})</button>}
        {shopIds.length > 0 && <button className="btn btn--sm" onClick={() => setShopIds([])} aria-label="Clear shopping selection">Clear</button>}
        <label className="btn btn--primary btn--sm savedbar__add">+ Add photo<input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onUploadPhoto(f); e.target.value = ''; }} /></label>
        <input className="search savedbar__search" type="search" placeholder="Search name, HEX, season…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        <div className="seg seg--icons" role="group" aria-label="Gallery view">
          {VIEWS.map(([k, l, ic]) => <button key={k} className={`seg__btn ${view === k ? 'is-on' : ''}`} onClick={() => onView(k)} aria-pressed={view === k} title={l} aria-label={l}>{ic}</button>)}
        </div>
        <div className="savedbar__filters">
          <button className={`btn btn--sm ${filter !== 'all' || cat !== 'all' ? 'btn--on' : ''}`} onClick={() => setFiltersOpen((o) => !o)} aria-expanded={filtersOpen}>Filters & season{filter !== 'all' || cat !== 'all' ? ' •' : ''} ▾</button>
          {filtersOpen && <div className="ctx__veil ctx__veil--clear" onClick={() => setFiltersOpen(false)} />}
          {filtersOpen && (
            <div className="fpop" role="dialog" aria-label="Filters">
              <SeasonTargetSelect people={people} value={defaultTarget} onChange={onDefaultTarget} label="Default season to judge against (used for new photos)" />
              <div className="chips" role="group" aria-label="Filter">
                {([['all', 'All'], ['palette', 'My palette'], ['fits', 'Fit (green)'], ['borderline', 'Close (orange)'], ['not', 'Not a fit (red)']] as [Filter, string][]).map(([k, l]) => (
                  <button key={k} className={`chipbtn ${filter === k ? 'is-on' : ''}`} onClick={() => setFilter(k)}>{l}</button>
                ))}
              </div>
              {usedCats.length > 0 && (
                <select value={cat} onChange={(e) => setCat(e.target.value as ItemCategory | 'all' | 'none')} aria-label="Filter by item type">
                  <option value="all">All item types</option>
                  {usedCats.map((c) => <option key={c} value={c}>{c}</option>)}
                  <option value="none">No type set</option>
                </select>
              )}
            </div>
          )}
        </div>
        <span className="savedbar__count small muted">{list.length}{list.length !== samples.length ? `/${samples.length}` : ''}</span>
      </div>
      {!samples.length && (
        <div className="empty">
          <p className="empty__title">No saved colours yet</p>
          <p className="small muted">Scan something, analyse a HEX code, or use “+ Add photo” above to pick a colour from a picture.</p>
        </div>
      )}
      {samples.length > 0 && !list.length && <p className="small muted center">No samples match this filter.</p>}
      {filter === 'palette' && list.length > 0 && (
        <div className="palette-strip" aria-label="Personal palette">{list.map((s) => <span key={s.id} style={{ background: s.hex }} title={`${s.name} ${s.hex}`} />)}</div>
      )}
      {view === 'full' ? (
      <ul className="hist">
          {list.map((s) => (
            <li key={s.id} className="hist__item">
              <div className="hist__thumb">
                {s.photo
                  ? <button className="hist__photo" onClick={() => setViewing(s)} aria-label={`View photo of ${s.name}`}><img src={s.photo} alt="" /></button>
                  : <button className="hist__sw" style={{ background: s.hex }} onClick={() => onOpen(s)} aria-label={`Open ${s.name}`} />}
                {s.photo && <button className="hist__chip" style={{ background: s.hex }} onClick={() => onOpen(s)} aria-label={`Analyse ${s.hex}`} />}
              </div>
              <div className="hist__main">
                {editing === s.id ? (
                  <input className="hist__rename" defaultValue={s.name} autoFocus
                    onBlur={(e) => { setEditing(null); const v = e.target.value.trim(); if (v && v !== s.name) onUpdate({ ...s, name: v }); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                ) : <button className="hist__name" onClick={() => setEditing(s.id)} title="Rename">{s.name}</button>}
                <p className="mono small"><button className="linkbtn mono" onClick={() => onCopy(s.hex)}>{s.hex}</button> · RGB {s.rgb.r},{s.rgb.g},{s.rgb.b}</p>
                <p className="small"><span className={`pill pill--${/Strong|Good/.test(s.softSummerMatch) ? 'ok' : /Possible/.test(s.softSummerMatch) ? 'warn' : 'bad'}`}>{s.clothing}</span> <span className="muted">Best: {s.bestSeasonName} · index {s.softSummerIndex}</span></p>
                <p className="small">
                  <select className="hist__cat" value={s.category ?? ''} onChange={(e) => onUpdate({ ...s, category: (e.target.value || undefined) as ItemCategory | undefined })} aria-label="Item type">
                    <option value="">+ Item type</option>
                    {ITEM_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  {s.camera === 'front' && <span className="muted"> · selfie camera</span>}
                </p>
                {s.target && <p className="small"><span className={`pill pill--${/Strong|Good/.test(s.target.match) ? 'ok' : /Possible/.test(s.target.match) ? 'warn' : 'bad'}`}>{s.target.match}</span> <span className="muted">for {s.target.person ? `${s.target.person} · ` : ''}{s.target.name} · index {s.target.index}</span></p>}
                {s.notes && <p className="small muted">{s.notes}</p>}
                <p className="small muted">{fmtDate(s.createdAt)} · {s.basis === 'corrected' && s.profile ? `Profile: ${s.profile.name}` : 'Raw camera'}{s.rawHex !== s.hex ? ` · raw ${s.rawHex}` : ''}</p>
              </div>
              <div className="hist__actions">
                <button className="iconbtn" onClick={() => onGenerate(s)} title="Generate season fitting colours" aria-label={`Generate season fitting colours for ${s.name}`}>✦</button>
              {s.photo && <button className="iconbtn" onClick={() => onEditPhoto(s)} title="Move colour picker on photo" aria-label={`Move colour picker for ${s.name}`}>◎</button>}
                <button className={`iconbtn ${s.inPalette ? 'is-on' : ''}`} onClick={() => onUpdate({ ...s, inPalette: !s.inPalette })} aria-pressed={s.inPalette} title="Personal palette">{s.inPalette ? '★' : '☆'}</button>
                <button className={`iconbtn ${shopIds.includes(s.id) ? 'is-on' : ''}`} onClick={() => toggleShop(s.id)} aria-pressed={shopIds.includes(s.id)} title="Select to find online">🛒</button>
                <button className={`iconbtn ${compareIds.includes(s.id) ? 'is-on' : ''}`} onClick={() => onToggleCompare(s.id)} aria-pressed={compareIds.includes(s.id)} title="Add to comparison">⇄</button>
                <button className="iconbtn iconbtn--danger" onClick={() => { if (confirm(`Delete "${s.name}"?`)) onDelete(s.id); }} title="Delete">✕</button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <ul className={`gal gal--${view}`}>
          {list.map((s) => {
            const f = fitOf(s);
            return (
              <li key={s.id} className="gal__item" onContextMenu={(e) => { e.preventDefault(); openMenu(s, e.clientX, e.clientY); }}>
                <button className={`gal__pic gal__pic--${f.tone}`} onClick={() => (s.photo ? setViewing(s) : onOpen(s))} aria-label={`Open ${s.name}`}
                  style={s.photo ? undefined : { background: s.hex }}>
                  {s.photo && <img src={s.photo} alt="" style={{ objectPosition: focus(s) }} loading="lazy" />}
                  <span className="gal__dot" style={{ background: s.hex }} />
                </button>
                {view !== 'tiles' && (
                  <div className="gal__meta">
                    <p className="gal__name">{s.name}</p>
                    <p className="small"><span className={`pill pill--${f.tone}`}>{f.label}</span> <strong className="gal__actual">{f.actual}</strong></p>
                    <p className="small muted gal__season">vs {f.season}</p>
                  </div>
                )}
                <button className="iconbtn gal__more" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openMenu(s, r.left - 150, r.bottom + 4); }} aria-label={`Actions for ${s.name}`} aria-haspopup="menu">⋯</button>
              </li>
            );
          })}
        </ul>
      )}
      {menu && (
        <div className="ctx__veil" onClick={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }}>
          <div className="ctx" role="menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
            <button role="menuitem" onClick={() => { onGenerate(menu.s); setMenu(null); }}>Generate season fitting colours</button>
            {menu.s.photo && <button role="menuitem" onClick={() => { onEditPhoto(menu.s); setMenu(null); }}>Move picker / adjust</button>}
            <button role="menuitem" onClick={() => { setShopIds((x) => (x.includes(menu.s.id) ? x : [...x, menu.s.id])); setShopOpen(true); setMenu(null); }}>Find online…</button>
            <button role="menuitem" onClick={() => { toggleShop(menu.s.id); setMenu(null); }}>{shopIds.includes(menu.s.id) ? 'Unselect for shopping' : 'Select for shopping (multi)'}</button>
            <button role="menuitem" onClick={() => { onOpen(menu.s); setMenu(null); }}>Analyse colour</button>
            <button role="menuitem" onClick={() => { onCopy(menu.s.hex); setMenu(null); }}>Copy {menu.s.hex}</button>
            <button role="menuitem" onClick={() => { onUpdate({ ...menu.s, inPalette: !menu.s.inPalette }); setMenu(null); }}>{menu.s.inPalette ? 'Remove from palette ★' : 'Add to palette ☆'}</button>
            <button role="menuitem" onClick={() => { onToggleCompare(menu.s.id); setMenu(null); }}>{compareIds.includes(menu.s.id) ? 'Remove from compare' : 'Compare'}</button>
            <button role="menuitem" className="ctx__danger" onClick={() => { const m = menu.s; setMenu(null); if (confirm(`Delete "${m.name}"?`)) onDelete(m.id); }}>Delete</button>
          </div>
        </div>
      )}
      {viewing && (
        <div className="sheet" role="dialog" aria-modal="true" aria-label={viewing.name} onClick={() => setViewing(null)}>
          <div className="sheet__panel" onClick={(e) => e.stopPropagation()}>
            <div className="sheet__head"><h2 className="card__title">{viewing.name}</h2><button className="linkbtn" onClick={() => setViewing(null)}>Close</button></div>
            <PhotoWithBadges sample={viewing} />
            <p className="small"><span className="sw" style={{ background: viewing.hex }} /><span className="mono">{viewing.hex}</span> · {viewing.clothing}{viewing.category ? ` · ${viewing.category}` : ''}</p>
            <button className="btn btn--block" onClick={() => { const v = viewing; setViewing(null); onGenerate(v); }}>Generate season fitting colours</button>
            <button className="btn btn--block" onClick={() => { const v = viewing; setViewing(null); onEditPhoto(v); }}>Move picker / adjust colour</button>
            <button className="btn btn--block" onClick={() => { onUpdate({ ...viewing, photo: undefined, pick: undefined }); setViewing(null); }}>Remove photo, keep colour</button>
          </div>
        </div>
      )}
      <div className="row gap wrap io">
        <button className="btn" onClick={onExport}>Export JSON</button>
        <label className="btn">Import JSON<input type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onImport(f); e.target.value = ''; }} /></label>
      </div>
      <p className="small muted">Export includes saved colours (with their photos) and calibration profiles. Without an account, everything stays on this device.</p>
      {shopOpen && <ShopPanel samples={samples.filter((x) => shopIds.includes(x.id))} onClose={() => setShopOpen(false)} onToast={onToast ?? (() => {})} />}
    </section>
  );
}

/** Saved photo with two corner badges: the item's colour + closest season, and the nearest Soft Summer colour. */
function PhotoWithBadges({ sample }: { sample: SavedSample }) {
  const a = useMemo(() => analyseHex(sample.hex), [sample.hex]);
  const ref = a.primary.closestReference;
  return (
    <div className="shot">
      <div className="shot__wrap"><img className="capture__full" src={sample.photo} alt={`Photo of ${sample.name}; the ring shows the sampled spot`} /><PhotoRing pick={sample.pick} /></div>
      <div className="shot__badge shot__badge--tr">
        <span className="shot__sw" style={{ background: sample.hex }} />
        <span><strong>{a.best.season.name}</strong><br /><span className="mono">{sample.hex}</span></span>
      </div>
      <div className="shot__badge shot__badge--bl">
        <span className="shot__sw" style={{ background: ref.ref.hex }} />
        <span><strong>Closest Soft Summer</strong><br />{ref.ref.name} <span className="mono">{ref.ref.hex}</span> · ΔE {fmt(ref.deltaE, 1)}</span>
      </div>
    </div>
  );
}
