import { useEffect, useRef, useState } from 'react';
import { LightingGL } from '../engine/lighting/gl';
import { DEFAULT_D, LIGHT_PRESETS, clampD, lightSetup, relightImage, type IlluminantId } from '../engine/lighting/spectral';
import { listRenders } from '../storage/wardrobe';

const W = 480, H = 320;
/** Built-in test scene: neutral greys + saturated patches so the effect on neutrals vs colours is visible. */
function demoScene(): ImageData {
  const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d')!;
  const g = x.createLinearGradient(0, 0, W, 0); g.addColorStop(0, '#000'); g.addColorStop(1, '#fff'); x.fillStyle = g; x.fillRect(0, 0, W, 70);
  ['#c0392b', '#e67e22', '#f1c40f', '#27ae60', '#16a085', '#2980b9', '#8e44ad', '#d98880'].forEach((h, i) => { x.fillStyle = h; x.fillRect(i * (W / 8), 70, W / 8, 120); });
  ['#f2d2bd', '#d9a58a', '#a8715a', '#6b4332', '#e8e8e8', '#9a9a9a', '#4d4d4d', '#1a1a1a'].forEach((h, i) => { x.fillStyle = h; x.fillRect(i * (W / 8), 190, W / 8, 130); });
  return x.getImageData(0, 0, W, H);
}

export function LightingStudio() {
  const cv = useRef<HTMLCanvasElement>(null), gl = useRef<LightingGL | null>(null), src = useRef<ImageData | null>(null), cpu = useRef<HTMLCanvasElement>(null);
  const [left, setLeft] = useState<IlluminantId>('D65'), [right, setRight] = useState<IlluminantId>('A'), [D, setD] = useState(DEFAULT_D), [split, setSplit] = useState(0.5);
  const [mode, setMode] = useState<'compare' | 'single'>('compare'), [err, setErr] = useState(''), [ready, setReady] = useState(0);

  const load = async (img: ImageData | ImageBitmap) => {
    const w = img.width, h = img.height, c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d')!;
    if (img instanceof ImageData) x.putImageData(img, 0, 0); else x.drawImage(img, 0, 0);
    src.current = x.getImageData(0, 0, w, h);
    if (cv.current) { try { gl.current ??= new LightingGL(cv.current); gl.current.setImage(c, w, h); setErr(''); } catch { gl.current = null; setErr('WebGL2 unavailable - using the slower CPU fallback.'); } }
    setReady((n) => n + 1);
  };
  useEffect(() => { void load(demoScene()); }, []);
  useEffect(() => {
    if (!src.current) return;
    const s = mode === 'single' ? 1.01 : split;
    if (gl.current) gl.current.render({ id: left, D }, { id: right, D }, s);
    else if (cpu.current) { // CPU fallback: same maths, whole-image per side
      const img = src.current, a = relightImage(img, lightSetup(left, D)), b = relightImage(img, lightSetup(right, D)), out = new ImageData(img.width, img.height), cut = Math.round(s * img.width);
      for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) { const i = (y * img.width + x) * 4, from = x < cut ? a : b; out.data[i] = from[i]; out.data[i + 1] = from[i + 1]; out.data[i + 2] = from[i + 2]; out.data[i + 3] = 255; }
      cpu.current.width = img.width; cpu.current.height = img.height; cpu.current.getContext('2d')!.putImageData(out, 0, 0);
    }
  }, [left, right, D, split, mode, ready]);

  const pick = async (f: File | undefined) => { if (f) await load(await createImageBitmap(f)); };
  const useLatestRender = async () => { const r = (await listRenders()).sort((a, b) => b.createdAt - a.createdAt)[0]; if (r) await load(await createImageBitmap(r.image)); else setErr('No try-on render saved yet.'); };
  const sel = (v: IlluminantId, on: (i: IlluminantId) => void) => (
    <select value={v} onChange={(e) => on(e.target.value as IlluminantId)}>{LIGHT_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label} ({p.cct} K)</option>)}</select>);
  const note = (id: IlluminantId) => LIGHT_PRESETS.find((p) => p.id === id)!.note;

  return (
    <section className="tryon-card lighting" aria-label="Lighting studio">
      <h3>Lighting Studio</h3>
      <p className="muted">Spectral relighting: each colour is lifted to a smooth 31-band reflectance, lit by a real CIE illuminant, integrated with the CIE 1931 observer, then CAT16-adapted to your D65 screen. It is not an RGB tint. Colours are estimated from 3 channels, so true metamerism (fabrics that match in one light but not another) can't be detected from a photo.</p>
      <div className="tryon-row">
        <div role="group" aria-label="Preset switcher">{LIGHT_PRESETS.map((p) => (
          <button key={p.id} className={(mode === 'single' ? left : right) === p.id ? 'on' : ''} onClick={() => { if (mode === 'single') setLeft(p.id); else setRight(p.id); }}>{p.label}</button>))}</div>
        <label><input type="checkbox" checked={mode === 'compare'} onChange={(e) => setMode(e.target.checked ? 'compare' : 'single')} /> Compare</label>
      </div>
      <div className="tryon-row">
        {mode === 'compare' && <label>Left {sel(left, setLeft)}</label>}
        <label>{mode === 'compare' ? 'Right' : 'Light'} {sel(mode === 'compare' ? right : left, mode === 'compare' ? setRight : setLeft)}</label>
        <label>Adaptation D = {D.toFixed(2)} <input type="range" min={0.5} max={1} step={0.01} value={D} onChange={(e) => setD(clampD(+e.target.value))} aria-label="Degree of adaptation" /></label>
      </div>
      <p className="muted">{mode === 'compare' ? `${note(left)} | ${note(right)}` : note(left)}. D=1 fully discounts the light; 0.5 keeps more of its colour cast.</p>
      <div className="lighting-stage" style={{ position: 'relative', maxWidth: 720 }}>
        <canvas ref={cv} style={{ width: '100%', display: gl.current || !err ? 'block' : 'none' }} />
        {err && <canvas ref={cpu} style={{ width: '100%' }} />}
        {mode === 'compare' && <input type="range" min={0.02} max={0.98} step={0.005} value={split} onChange={(e) => setSplit(+e.target.value)} aria-label="Comparison split" style={{ width: '100%' }} />}
      </div>
      {err && <p className="muted" role="status">{err}</p>}
      <div className="tryon-row"><label className="btn">Use my photo<input type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0])} /></label>
        <button onClick={() => void useLatestRender()}>Use latest try-on render</button><button onClick={() => void load(demoScene())}>Test scene</button></div>
    </section>
  );
}
