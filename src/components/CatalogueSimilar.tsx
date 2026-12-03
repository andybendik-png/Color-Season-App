import { useMemo, useState } from 'react';
import { rankSimilar, searchLinks, type CatalogueItem } from '../catalogue/catalogue';
import { searchColourPhrase } from '../catalogue/analyse';

/** "Find similar": closest items already in the Catalogue (Delta-E 2000) and one-tap Danish shop searches. */
export function CatalogueSimilar({ item, all, onClose, onOpen }: { item: CatalogueItem; all: CatalogueItem[]; onClose: () => void; onOpen: (i: CatalogueItem) => void }) {
  const [dept, setDept] = useState<'herre' | 'dame'>('herre');
  const matches = useMemo(() => rankSimilar(item, all), [item, all]);
  const { query, links } = useMemo(() => searchLinks(item, searchColourPhrase(item.hex), dept), [item, dept]);
  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="cat-sim-title" onClick={onClose}>
      <div className="sheet__panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet__head">
          <h2 id="cat-sim-title" className="card__title">Similar to {item.title}</h2>
          <button className="linkbtn" onClick={onClose}>Close</button>
        </div>
        <p className="small muted"><span className="cat__sw" style={{ background: item.hex }} /> <span className="mono">{item.hex}</span> · {item.category}{item.fabric ? ` · ${item.fabric}` : ''}</p>
        <h3 className="cat__h">In your Catalogue</h3>
        {matches.length === 0 ? <p className="small muted">No other {item.category} items within range yet.</p> : (
          <ul className="cat__sim">
            {matches.map((m) => (
              <li key={m.item.id}>
                <button className="cat__simrow" onClick={() => onOpen(m.item)}>
                  <span className="cat__sw cat__sw--lg" style={{ background: m.item.hex }} />
                  <span className="cat__simtxt"><b>{m.item.title}</b><small>{[m.item.brand, m.item.store, m.item.priceDkk !== undefined ? `${m.item.priceDkk} DKK` : ''].filter(Boolean).join(' · ')}</small></span>
                  <span className={`pill ${m.deltaE < 3 ? 'pill--ok' : m.deltaE < 6 ? 'pill--warn' : 'pill--bad'}`} title="CIEDE2000 colour difference (lower is closer)">ΔE {m.deltaE.toFixed(1)} · {m.label}</span>
                  {m.fabricMatch && <span className="pill pill--ok">same fabric</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        <h3 className="cat__h">Search the shops</h3>
        <div className="seg seg--mode" role="group" aria-label="Department">
          <button className={`seg__btn ${dept === 'herre' ? 'is-on' : ''}`} onClick={() => setDept('herre')}>Herre</button>
          <button className={`seg__btn ${dept === 'dame' ? 'is-on' : ''}`} onClick={() => setDept('dame')}>Dame</button>
        </div>
        <p className="small muted">Search: “{query}”</p>
        <div className="chips">{links.map((l) => <a key={l.id} className="btn btn--sm" href={l.url} target="_blank" rel="noopener noreferrer">{l.name} ↗</a>)}</div>
      </div>
    </div>
  );
}
