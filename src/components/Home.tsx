/** Home: every feature as a tile; the switch on each tile decides whether it is pinned to the main navigation. */
export interface HomeItem { id: string; label: string; icon: string; blurb: string }
export const HOME_ITEMS: HomeItem[] = [
  { id: 'scan', label: 'Scan', icon: '◎', blurb: 'Read a colour with the camera, a HEX code or calibration' },
  { id: 'colour', label: 'My colours', icon: '◐', blurb: 'Selfie analysis and your season' },
  { id: 'face', label: 'Face', icon: '☺', blurb: 'Face, brow and proportion studio' },
  { id: 'saved', label: 'Saved', icon: '▦', blurb: 'Saved colours, comparison and shop' },
  { id: 'tryon', label: 'Try-On', icon: '✦', blurb: 'Virtual try-on and lighting studio' },
  { id: 'info', label: 'Guide', icon: 'i', blurb: 'How the colour engine works' },
];
export const DEFAULT_NAV = ['scan', 'colour', 'face', 'saved'];
export const MAX_NAV = 5;
const ids = new Set(HOME_ITEMS.map((h) => h.id));
/** Keep only known items, no duplicates, in canonical order, at most MAX_NAV. */
export const sanitiseNav = (v: unknown): string[] => {
  const want = new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && ids.has(x)) : DEFAULT_NAV);
  return HOME_ITEMS.map((h) => h.id).filter((id) => want.has(id)).slice(0, MAX_NAV);
};

export function Home({ nav, onNav, onOpen }: { nav: string[]; onNav: (n: string[]) => void; onOpen: (id: string) => void }) {
  const full = nav.length >= MAX_NAV;
  const toggle = (id: string) => onNav(nav.includes(id) ? nav.filter((x) => x !== id) : [...nav, id]);
  return (
    <div className="home">
      <section className="home__hero">
        <h2>Soft Summer<br />Scanner</h2>
        <p>Find the colours that love you. Pick what lives in your navigation bar below.</p>
        <div className="home__swatches" aria-hidden><i style={{ background: '#FFE3E8' }} /><i style={{ background: '#E7D6FF' }} /><i style={{ background: '#C6CFFF' }} /><i style={{ background: '#8EB7FF' }} /></div>
      </section>
      <h3 className="home__sec">Your tools</h3>
      <div className="home__grid">
        {HOME_ITEMS.map((h) => {
          const on = nav.includes(h.id);
          return (
            <div className="home__tile" key={h.id}>
              <button className="home__open" onClick={() => onOpen(h.id)}>
                <span className="home__ico" aria-hidden>{h.icon}</span>
                <span className="home__txt"><b>{h.label}</b><span>{h.blurb}</span></span>
              </button>
              <button role="switch" aria-checked={on} aria-label={`Show ${h.label} in navigation`} className="home__pin" disabled={!on && full} onClick={() => toggle(h.id)} />
            </div>
          );
        })}
      </div>
      <p className="home__hint">{nav.length} of {MAX_NAV} navigation slots used. Home is always in the bar.{full ? ' Turn one off to add another.' : ''}</p>
      <button className="btn btn--sm home__reset" onClick={() => onNav(DEFAULT_NAV)}>Reset navigation</button>
    </div>
  );
}
