import { useEffect, useMemo, useRef, useState } from 'react';
import { splitScreenshot, type TileBox } from '../engine/screenshotSplit';

interface Props { onAdd: (store: string, images: string[]) => void; onClose: () => void; onToast: (m: string) => void }

/** Upload one long full-page screenshot of a shop listing, check the detected product pictures, add them to Shop. */
export function ScreenshotSplit({ onAdd, onClose, onToast }: Props) {
  const [bmp, setBmp] = useState<ImageBitmap | null>(null);
  const [url, setUrl] = useState('');
  const [store, setStore] = useState('screenshot');
  const [columns, setColumns] = useState(0);
  const [gap, setGap] = useState(0.06);
  const [off, setOff] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const analysis = useRef<{ data: Uint8ClampedArray; W: number; H: number; k: number } | null>(null);
  const [boxes, setBoxes] = useState<TileBox[]>([]);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const load = async (f: File | undefined) => {
    if (!f) return;
    try {
      const b = await createImageBitmap(f);
      const W = Math.min(b.width, 400), k = W / b.width, H = Math.max(1, Math.round(b.height * k));
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d', { willReadFrequently: true })!; g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.drawImage(b, 0, 0, W, H);
      analysis.current = { data: g.getImageData(0, 0, W, H).data, W, H, k };
      if (url) URL.revokeObjectURL(url);
      setUrl(URL.createObjectURL(f)); setBmp(b); setOff(new Set());
      if (store === 'screenshot') setStore(f.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'screenshot');
    } catch { onToast('Could not read that image'); }
  };

  useEffect(() => {
    const a = analysis.current; if (!bmp || !a) return;
    setBoxes(splitScreenshot(a.data, a.W, a.H, { columns: columns || undefined, gap })); setOff(new Set());
  }, [bmp, columns, gap]);

  const chosen = useMemo(() => boxes.map((_, i) => i).filter((i) => !off.has(i)), [boxes, off]);

  const add = async () => {
    const a = analysis.current; if (!bmp || !a) return;
    setBusy(true);
    try {
      const out: string[] = [];
      for (const i of chosen) {
        const b = boxes[i];
        const sx = b.x / a.k, sy = b.y / a.k, sw = b.w / a.k, sh = b.h / a.k, s = Math.min(1, 480 / Math.max(sw, sh));
        const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(sw * s)); c.height = Math.max(1, Math.round(sh * s));
        const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
        out.push(c.toDataURL('image/jpeg', 0.82));
      }
      onAdd(store.trim() || 'screenshot', out);
    } finally { setBusy(false); }
  };

  const a = analysis.current;
  return (
    <div className="pe" role="dialog" aria-modal="true" aria-label="Split a screenshot">
      <header className="pe__bar">
        <h2 className="pe__title">Split a screenshot</h2>
        <div className="pe__actions">
          <button className="btn btn--primary btn--sm" disabled={!chosen.length || busy} onClick={add}>{busy ? 'Cutting…' : `Add ${chosen.length} items`}</button>
          <button className="btn btn--sm" onClick={onClose}>Cancel</button>
        </div>
      </header>
      <div className="pe__body shop">
        <section className="pe__view">
          <div className="card">
            <p className="small muted">Upload one tall, full-page screenshot of a shop listing (for example from Awesome Screenshot). Each product picture is cut out and measured like any other Shop item. Tap a box to leave it out.</p>
            <div className="row gap wrap">
              <label className="btn btn--sm">{bmp ? 'Choose another screenshot' : 'Choose screenshot'}<input type="file" accept="image/*" hidden onChange={(e) => { load(e.target.files?.[0]); e.target.value = ''; }} /></label>
              <label className="small">Name <input type="text" value={store} maxLength={40} onChange={(e) => setStore(e.target.value)} aria-label="Shop name" /></label>
              <label className="small">Columns <select value={columns} onChange={(e) => setColumns(+e.target.value)} aria-label="Columns">
                <option value={0}>Auto</option>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
              <label className="small">Split between rows
                <input type="range" min={0.02} max={0.3} step={0.01} value={gap} onChange={(e) => setGap(+e.target.value)} aria-label="Row gap sensitivity" /></label>
            </div>
            {bmp && <p className="small muted">{boxes.length} pictures found. If pictures are cut in two, move the slider right; if two are joined, left. If columns look wrong, set the column count.</p>}
          </div>
          {bmp && a && (
            <div className="shotprev">
              <img src={url} alt="Screenshot" style={{ width: '100%', display: 'block' }} />
              {boxes.map((b, i) => (
                <button key={i} aria-label={`Picture ${i + 1}`} aria-pressed={!off.has(i)}
                  onClick={() => setOff((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; })}
                  style={{ position: 'absolute', left: `${(b.x / a.W) * 100}%`, top: `${(b.y / a.H) * 100}%`, width: `${(b.w / a.W) * 100}%`, height: `${(b.h / a.H) * 100}%`,
                    border: off.has(i) ? '2px dashed #c0392b' : '3px solid #2e7d32', background: off.has(i) ? 'rgba(192,57,43,.25)' : 'rgba(46,125,50,.08)', padding: 0, cursor: 'pointer' }} />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
