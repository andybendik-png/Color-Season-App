import { useEffect, useMemo, useRef, useState } from 'react';
import { SEASONS } from '../data/seasons';
import type { SubSeasonId } from '../data/types';
import { gateGarment, measureGarment, type GateReport } from '../engine/tryon/gatekeeper';
import { CATEGORIES, type TryOnCategory } from '../engine/tryon/labels';
import { segmentImage } from '../engine/tryon/segformerClient';
import { VIEW_IDS, VIEW_LABELS, applyWhiteBalance, estimateWhiteBalance, extractTwinFeatures, mergeTwin, type TwinFeatures, type ViewId } from '../engine/tryon/twin';
import { prepareStrictRecolour } from '../engine/strictRecolour';
import { FINISH_OPTIONS, materialFor, prepareMaterialRecolour, type FinishChoice } from '../engine/materialSynth';
import { deleteGarment, getTwin, listGarments, putGarment, putTwin, type GarmentRecord, type TwinRecord } from '../storage/wardrobe';
import { uid } from '../storage/database';
import { OutfitStudio } from './OutfitStudio';
import { LightingStudio } from './LightingStudio';

const MAX = 768;
async function decode(file: Blob): Promise<ImageData> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(img, 0, 0, c.width, c.height); return g.getImageData(0, 0, c.width, c.height);
  } finally { URL.revokeObjectURL(url); }
}
const toBlob = (d: ImageData) => { const c = document.createElement('canvas'); c.width = d.width; c.height = d.height; c.getContext('2d')!.putImageData(d, 0, 0); return new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9)); };
function paint(c: HTMLCanvasElement | null, d: ImageData | null) { if (!c || !d) return; c.width = d.width; c.height = d.height; c.getContext('2d')!.putImageData(d, 0, 0); }

export function TryOnStudio() {
  const [twin, setTwin] = useState<TwinRecord>({ id: 'twin', updatedAt: 0, views: {} });
  const [garments, setGarments] = useState<GarmentRecord[]>([]);
  const [season, setSeason] = useState<SubSeasonId>('soft-summer');
  const [category, setCategory] = useState<TryOnCategory>('tops');
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [active, setActive] = useState<GarmentRecord | null>(null);
  const [report, setReport] = useState<GateReport | null>(null);
  const [finish, setFinish] = useState<FinishChoice>('auto');
  const [recoloured, setRecoloured] = useState(false);
  const srcRef = useRef<{ img: ImageData; labels: Uint8Array | null } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  const subject = useMemo(() => mergeTwin(Object.fromEntries(Object.entries(twin.views).filter(([, v]) => v?.features).map(([k, v]) => [k, v!.features as TwinFeatures])) as Partial<Record<ViewId, TwinFeatures>>), [twin]);
  useEffect(() => { void getTwin().then((t) => t && setTwin(t)); void listGarments().then(setGarments); }, []);

  async function addView(view: ViewId, file: File) {
    setBusy(`Reading ${VIEW_LABELS[view]}…`);
    try {
      const raw = await decode(file), labels = await segmentImage(raw), wb = estimateWhiteBalance(raw, labels), img = applyWhiteBalance(raw, wb);
      const f = labels ? extractTwinFeatures(img, labels) : null;
      setNote(labels ? (f ? `${VIEW_LABELS[view]}: white balance ${wb.method}.` : `${VIEW_LABELS[view]}: no face found.`) : 'Segmentation model unavailable: view saved without skin/hair features.');
      const next: TwinRecord = { ...twin, updatedAt: Date.now(), views: { ...twin.views, [view]: { image: await toBlob(img), w: img.width, h: img.height, features: f?.features ?? null } } };
      setTwin(next); await putTwin(next);
    } finally { setBusy(null); }
  }

  async function addGarment(file: File) {
    setBusy('Checking garment…');
    try {
      const img = await decode(file), labels = await segmentImage(img), r = gateGarment(img, category, season, subject, labels);
      if (!r) { setNote('Could not find the garment in that photo.'); return; }
      const rec: GarmentRecord = { id: uid(), name: file.name.replace(/\.[^.]+$/, ''), category, createdAt: Date.now(), image: await toBlob(img), w: img.width, h: img.height,
        gate: { season, score: r.score, pass: r.pass, reason: r.reason, hex: r.hex, L: r.dominant.L, C: r.dominant.C, h: r.dominant.h, best: r.best?.hex ?? null } };
      await putGarment(rec); setGarments(await listGarments()); await select(rec, img, labels);
    } finally { setBusy(null); }
  }
  async function select(g: GarmentRecord, img?: ImageData, labels?: Uint8Array | null) {
    const im = img ?? await decode(g.image), lb = labels === undefined ? await segmentImage(im) : labels;
    srcRef.current = { img: im, labels: lb }; setActive(g); setRecoloured(false); setReport(gateGarment(im, g.category, season, subject, lb)); paint(canvas.current, im);
  }
  useEffect(() => { if (active && srcRef.current) { const { img, labels } = srcRef.current; setReport(gateGarment(img, active.category, season, subject, labels)); } }, [season, subject, active]);
  useEffect(() => { if (!recoloured) paint(canvas.current, srcRef.current?.img ?? null); }, [recoloured]);

  function recolour() {
    if (!active || !srcRef.current || !report?.best) return;
    const { img, labels } = srcRef.current, m = measureGarment(img, active.category, labels); if (!m) return;
    const mask = new Float32Array(m.mask.length); for (let k = 0; k < mask.length; k++) mask[k] = m.mask[k];
    const spec = materialFor(season, finish);
    paint(canvas.current, (spec ? prepareMaterialRecolour(img, mask, spec) : prepareStrictRecolour(img, mask)).apply(report.best.hex).image); setRecoloured(true);
  }

  return (
    <section className="tryon stack">
      <div className="card">
        <h2>Reference twin</h2>
        <p className="small muted">Upload 1–4 daylight photos. Background / gray-world white balance is applied, then skin and hair are measured. Stored on this device only.</p>
        <div className="tryon__views">{VIEW_IDS.map((v) => (
          <label key={v} className="tryon__view"><span>{VIEW_LABELS[v]}</span>
            {twin.views[v] ? <span className="pill pill--ok">{twin.views[v]!.features ? 'measured' : 'saved'}</span> : <span className="pill">add</span>}
            <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void addView(v, f); e.target.value = ''; }} /></label>))}</div>
        {subject && <p className="small">Skin L {subject.skin.L.toFixed(2)} · C {subject.skin.C.toFixed(3)} · h {subject.skin.h.toFixed(0)}°{subject.hairL != null ? ` · hair L ${subject.hairL.toFixed(2)} · ΔL ${subject.deltaLUser?.toFixed(2)}` : ''}</p>}
      </div>

      <div className="card">
        <h2>Garment gatekeeper</h2>
        <div className="tryon__row">
          <label className="field"><span>Season</span><select value={season} onChange={(e) => setSeason(e.target.value as SubSeasonId)}>{SEASONS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label className="field"><span>Category</span><select value={category} onChange={(e) => setCategory(e.target.value as TryOnCategory)}>{CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
        </div>
        <label className="btn btn--primary btn--block">Upload garment photo<input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void addGarment(f); e.target.value = ''; }} /></label>
        {busy && <p className="small muted">{busy}</p>}{note && <p className="small muted">{note}</p>}
        {active && report && (
          <div className="tryon__report">
            <canvas ref={canvas} className="tryon__canvas" />
            <div className={`verdict ${report.pass ? 'verdict--fit' : 'verdict--no'}`}><div className="verdict__headline"><strong>{report.score}%</strong> {report.pass ? 'Pass' : 'Fail'}</div><div className="verdict__meta">{report.reason}</div></div>
            <p className="small"><span className="tryon__sw" style={{ background: report.hex }} /> {report.hex} · L {report.dominant.L.toFixed(2)} C {report.dominant.C.toFixed(3)} h {report.dominant.h.toFixed(0)}° · {report.segmentation} · {report.ms.toFixed(0)} ms</p>
            {report.best && <>
              <label className="field"><span>Finish</span><select value={finish} onChange={(e) => setFinish(e.target.value as FinishChoice)}>{FINISH_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
              <button className="btn btn--block" onClick={recolour}>Recolor to Best Season Match ({report.best.hex})</button>
              {recoloured && <button className="btn btn--block" onClick={() => setRecoloured(false)}>Show original</button>}
            </>}
          </div>)}
      </div>

      <OutfitStudio twin={twin} garments={garments} season={season} />
      <LightingStudio />

      {garments.length > 0 && <div className="card"><h2>Wardrobe</h2><div className="tryon__grid">{garments.map((g) => (
        <div key={g.id} className={`tryon__item ${g.gate.pass ? 'ok' : 'bad'}`}><button className="linkish" onClick={() => void select(g)}>{g.name}</button>
          <span className="small muted">{g.category} · {g.gate.score}% {g.gate.pass ? '✓' : '✕'}</span>
          <button className="btn btn--danger" onClick={() => void deleteGarment(g.id).then(async () => setGarments(await listGarments()))}>Delete</button></div>))}</div></div>}
    </section>
  );
}
