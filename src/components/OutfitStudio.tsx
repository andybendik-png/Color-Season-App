import { useEffect, useMemo, useRef, useState } from 'react';
import type { SubSeasonId } from '../data/types';
import { hexToOklch } from '../engine/oklchSeasons';
import { FINISH_OPTIONS, materialFor, prepareMaterialRecolour, type FinishChoice } from '../engine/materialSynth';
import { prepareStrictRecolour } from '../engine/strictRecolour';
import { tryOnOutfit, type OutfitResult } from '../engine/tryon/outfit';
import { segmentImage } from '../engine/tryon/segformerClient';
import { TURNTABLE_LABELS, TURNTABLE_ORDER, turntableFrame } from '../engine/tryon/turntable';
import { VIEW_LABELS, type ViewId } from '../engine/tryon/twin';
import { workerUrlFromEnv } from '../engine/tryon/tryonClient';
import { getSetting, setSetting } from '../storage/database';
import type { GarmentRecord, TwinRecord } from '../storage/wardrobe';

type Post = 'locked' | 'best';
interface ViewRun { base: ImageData; res: OutfitResult; best: string | null }
async function decode(b: Blob): Promise<ImageData> { const bmp = await createImageBitmap(b), c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(bmp, 0, 0); return g.getImageData(0, 0, c.width, c.height); }
function paint(c: HTMLCanvasElement | null, d: ImageData | undefined) { if (!c || !d) return; c.width = d.width; c.height = d.height; c.getContext('2d')!.putImageData(d, 0, 0); }

export function OutfitStudio({ twin, garments, season }: { twin: TwinRecord; garments: GarmentRecord[]; season: SubSeasonId }) {
  const tops = garments.filter((g) => g.category === 'tops'), bottoms = garments.filter((g) => g.category === 'bottoms'), ones = garments.filter((g) => g.category === 'one-pieces');
  const [url, setUrl] = useState(workerUrlFromEnv() ?? ''), [topId, setTopId] = useState(''), [botId, setBotId] = useState(''), [oneId, setOneId] = useState('');
  const [runs, setRuns] = useState<Partial<Record<ViewId, ViewRun>>>({}), [busy, setBusy] = useState(''), [modes, setModes] = useState<string[]>([]);
  const [t, setT] = useState(1), [compare, setCompare] = useState(false), [post, setPost] = useState<Post>('locked'), [finish, setFinish] = useState<FinishChoice>('auto');
  const main = useRef<HTMLCanvasElement>(null), left = useRef<HTMLCanvasElement>(null), right = useRef<HTMLCanvasElement>(null);
  useEffect(() => { void getSetting<string>('tryonWorkerUrl', '').then((v) => v && setUrl(v)); }, []);
  const saveUrl = (v: string) => { setUrl(v); void setSetting('tryonWorkerUrl', v); };

  async function run() {
    const picks = oneId ? [ones.find((g) => g.id === oneId)] : [bottoms.find((g) => g.id === botId), tops.find((g) => g.id === topId)];
    const chosen = picks.filter((g): g is GarmentRecord => !!g); if (!chosen.length) return;
    const pieces = await Promise.all(chosen.map(async (g) => ({ category: g.category, garment: await decode(g.image), target: hexToOklch(g.gate.best ?? g.gate.hex), best: g.gate.best })));
    const next: Partial<Record<ViewId, ViewRun>> = {}, seen: string[] = [];
    for (const v of TURNTABLE_ORDER) {
      const rec = twin.views[v]; if (!rec) continue; setBusy(`Rendering ${VIEW_LABELS[v]}…`);
      const base = await decode(rec.image), labels = await segmentImage(base);
      if (!labels) { setBusy('Segmentation model unavailable: cannot lock identity safely.'); return; }
      const res = await tryOnOutfit(base, labels, pieces, segmentImage, url || null);
      next[v] = { base, res, best: pieces[pieces.length - 1].best }; seen.push(`${VIEW_LABELS[v]}: ${res.steps.map((s) => `${s.category} ${s.mode}${s.lock.applied ? ' +colour lock' : s.lock.skipped ? ` (${s.lock.skipped})` : ''}`).join(', ')}`);
    }
    setRuns(next); setModes(seen); setBusy(''); const first = TURNTABLE_ORDER.findIndex((v) => next[v]); if (first >= 0) setT(first);
  }

  const have = TURNTABLE_ORDER.filter((v) => runs[v]);
  /** Post-render toggles never call the GPU: they re-colour the locked render with the strict OKLab / material engine. */
  const frames = useMemo(() => have.map((v) => {
    const r = runs[v]!; if (post === 'locked' || !r.best) return r.res.image;
    const mask = r.res.garmentMasks[r.res.garmentMasks.length - 1], spec = materialFor(season, finish);
    return (spec ? prepareMaterialRecolour(r.res.image, mask, spec) : prepareStrictRecolour(r.res.image, mask)).apply(r.best).image;
  }), [runs, post, finish, season]); // eslint-disable-line react-hooks/exhaustive-deps
  const pos = Math.min(have.length - 1, Math.max(0, t - TURNTABLE_ORDER.findIndex((v) => v === have[0])));
  useEffect(() => { if (frames.length) paint(main.current, turntableFrame(frames, Math.max(0, pos))); }, [frames, pos]);
  useEffect(() => { if (compare && have.length) { const i = Math.round(Math.max(0, pos)); paint(left.current, runs[have[i]]?.base); paint(right.current, frames[i]); } }, [compare, frames, pos, runs]); // eslint-disable-line react-hooks/exhaustive-deps

  const sel = (label: string, v: string, set: (s: string) => void, list: GarmentRecord[]) => (
    <label className="field"><span>{label}</span><select value={v} onChange={(e) => set(e.target.value)}><option value="">None</option>{list.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.gate.score}%)</option>)}</select></label>);
  const ready = Object.keys(twin.views).length > 0 && (oneId || topId || botId);

  return (
    <div className="card">
      <h2>Outfit try-on</h2>
      <label className="field"><span>Worker URL (blank = offline Mock Mode)</span><input type="url" value={url} placeholder="https://…modal.run" onChange={(e) => saveUrl(e.target.value.trim())} /></label>
      <div className="tryon__row">{sel('Tops', topId, (s) => { setTopId(s); if (s) setOneId(''); }, tops)}{sel('Bottoms', botId, (s) => { setBotId(s); if (s) setOneId(''); }, bottoms)}</div>
      {sel('Or one-piece', oneId, (s) => { setOneId(s); if (s) { setTopId(''); setBotId(''); } }, ones)}
      <button className="btn btn--primary btn--block" disabled={!ready || !!busy} onClick={() => void run()}>Try on every reference view</button>
      {!Object.keys(twin.views).length && <p className="small muted">Add at least one reference photo above.</p>}
      {busy && <p className="small muted">{busy}</p>}
      {have.length > 0 && <>
        <p className="small muted">{modes.join(' · ')}{modes.some((m) => m.includes('mock')) ? ' — Mock Mode is a deterministic offline stand-in, not a real try-on.' : ''}</p>
        {compare ? <div className="tryon__pair"><canvas ref={left} className="tryon__canvas" /><canvas ref={right} className="tryon__canvas" /></div> : <canvas ref={main} className="tryon__canvas" />}
        {have.length > 1 && <label className="field"><span>Angle: {TURNTABLE_LABELS[Math.round(t)] ?? ''}</span>
          <input type="range" min={TURNTABLE_ORDER.indexOf(have[0])} max={TURNTABLE_ORDER.indexOf(have[have.length - 1])} step={0.01} value={t} onChange={(e) => setT(+e.target.value)} /></label>}
        <div className="tryon__row">
          <label className="field"><span>Colour</span><select value={post} onChange={(e) => setPost(e.target.value as Post)}><option value="locked">As rendered (colour-locked)</option><option value="best">Recolor to best season match</option></select></label>
          <label className="field"><span>Finish</span><select value={finish} disabled={post !== 'best'} onChange={(e) => setFinish(e.target.value as FinishChoice)}>{FINISH_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
        </div>
        <button className="btn btn--block" onClick={() => setCompare((c) => !c)}>{compare ? 'Single view' : 'Side-by-side: original vs try-on'}</button>
      </>}
    </div>
  );
}
