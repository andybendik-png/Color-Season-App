import { useState } from 'react';
import type { SavedSample } from '../storage/colourHistory';
/** Home: the main actions first (live camera, photo, HEX), recent items, then every tool; the bottom-bar setup is folded away. */
export interface HomeItem { id: string; label: string; icon: string; blurb: string }
export const HOME_ITEMS: HomeItem[] = [
  { id: 'scan', label: 'Scan', icon: '◎', blurb: 'Read a colour with the camera, a HEX code or calibration' },
  { id: 'colour', label: 'My colours', icon: '◐', blurb: 'Selfie analysis and your season' },
  { id: 'face', label: 'Face', icon: '☺', blurb: 'Face, brow and proportion studio' },
  { id: 'saved', label: 'Saved', icon: '▦', blurb: 'Saved colours, comparison and shop' },
  { id: 'catalogue', label: 'Catalogue', icon: '♡', blurb: 'Wish list of clothes to buy, with Grok bot finds' },
  { id: 'tryon', label: 'Try-On', icon: '✦', blurb: 'Virtual try-on and lighting studio' },
  { id: 'info', label: 'Guide', icon: 'i', blurb: 'How the colour engine works' },
];
export const DEFAULT_NAV = ['scan', 'colour', 'face', 'saved', 'catalogue'];
export const MAX_NAV = 5;
const ids = new Set(HOME_ITEMS.map((h) => h.id));
/** Keep only known items, no duplicates, in canonical order, at most MAX_NAV. */
export const sanitiseNav = (v: unknown): string[] => {
  const want = new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && ids.has(x)) : DEFAULT_NAV);
  return HOME_ITEMS.map((h) => h.id).filter((id) => want.has(id)).slice(0, MAX_NAV);
};

export function Home({ nav, onNav, onOpen, recent = [], onCamera, onPhoto, onHex, onItem }: {
  nav: string[]; onNav: (n: string[]) => void; onOpen: (id: string) => void;
  recent?: SavedSample[]; onCamera?: () => void; onPhoto?: (f: File | undefined) => void; onHex?: (hex: string) => void; onItem?: (s: SavedSample) => void;
}) {
  const full = nav.length >= MAX_NAV;
  const toggle = (id: string) => onNav(nav.includes(id) ? nav.filter((x) => x !== id) : [...nav, id]);
  const [hex, setHex] = useState('');
  const okHex = /^#?[0-9a-f]{6}$/i.test(hex.trim());
  return (
    <div className="home">
      <section className="home__hero">
        <h2>What colour season is it?</h2>
        <p>Point the camera at clothes or open a photo. Every item gets its own season, read on this device.</p>
        <div className="home__actions">
          {onCamera && <button className="home__act home__act--main" onClick={onCamera}><span aria-hidden>◉</span><b>Live camera</b><small>Items read as you move</small></button>}
          {onPhoto && <label className="home__act"><span aria-hidden>▣</span><b>Open photo</b><small>Or paste / drop one anywhere</small><input type="file" accept="image/*" hidden onChange={(e) => { onPhoto(e.target.files?.[0]); e.target.value = ''; }} /></label>}
        </div>
        {onHex && (
          <form className="home__hex" onSubmit={(e) => { e.preventDefault(); if (okHex) onHex('#' + hex.trim().replace('#', '').toUpperCase()); }}>
            <input aria-label="HEX colour" placeholder="#8E9196" value={hex} onChange={(e) => setHex(e.target.value)} maxLength={7} spellCheck={false} autoCapitalize="off" />
            <i className="home__hexchip" style={{ background: okHex ? '#' + hex.trim().replace('#', '') : 'transparent' }} aria-hidden />
            <button className="btn btn--sm" disabled={!okHex}>Check HEX</button>
          </form>
        )}
      </section>
      {recent.length > 0 && onItem && (
        <>
          <h3 className="home__sec">Recent</h3>
          <div className="home__recent">
            {recent.slice(0, 12).map((r) => (
              <button key={r.id} className="home__rc" onClick={() => onItem(r)} title={`${r.name} · ${r.bestSeasonName}`}>
                {r.photo ? <img src={r.photo} alt="" loading="lazy" /> : <span className="home__rcsw" style={{ background: r.hex }} />}
                <i style={{ background: r.hex }} aria-hidden />
                <small>{r.bestSeasonName}</small>
              </button>
            ))}
          </div>
        </>
      )}
      <h3 className="home__sec">All tools</h3>
      <div className="home__grid">
        {HOME_ITEMS.map((h) => (
          <div className="home__tile" key={h.id}>
            <button className="home__open" onClick={() => onOpen(h.id)}>
              <span className="home__ico" aria-hidden>{h.icon}</span>
              <span className="home__txt"><b>{h.label}</b><span>{h.blurb}</span></span>
            </button>
          </div>
        ))}
      </div>
      <details className="home__navcfg">
        <summary>Customise the bottom bar</summary>
        <div className="home__grid">
          {HOME_ITEMS.map((h) => {
            const on = nav.includes(h.id);
            return (
              <label className="home__pinrow" key={h.id}>
                <span>{h.icon} {h.label}</span>
                <button type="button" role="switch" aria-checked={on} aria-label={`Show ${h.label} in navigation`} className="home__pin" disabled={!on && full} onClick={() => toggle(h.id)} />
              </label>
            );
          })}
        </div>
        <p className="home__hint">{nav.length} of {MAX_NAV} slots used. Home is always in the bar.{full ? ' Turn one off to add another.' : ''}</p>
        <button className="btn btn--sm home__reset" onClick={() => onNav(DEFAULT_NAV)}>Reset navigation</button>
      </details>
    </div>
  );
}
