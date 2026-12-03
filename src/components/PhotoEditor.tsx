import { warmGarmentModel } from '../engine/garmentParsing';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyCorrection, IDENTITY_CORRECTION, type CorrectionSettings } from '../engine/colourCorrection';
import { srgbToHex, hexToSrgb } from '../engine/colourConversion';
import { samplePoint } from '../hooks/useColourSampling';
import { outfitFromSource, type OutfitCache } from '../engine/outfitFromCanvas';
import type { OutfitSeason } from '../engine/outfitSeason';
import { OutfitBlock } from './ColourResult';
import { sampleFields, imageFileToDataUrl } from '../engine/sampleFields';
import { analyseHex, simpleVerdict } from '../engine/seasonalMatching';
import { SeasonTargetSelect, seasonName, type TargetChoice } from './SeasonTargetSelect';
import type { SavedAnalysis } from '../storage/analyses';
import { ITEM_CATEGORIES, type ItemCategory, type PhotoPick, type PhotoView, type SavedSample } from '../storage/colourHistory';
import type { CalibrationProfile } from '../storage/calibrationProfiles';
import { Slider, SLIDERS } from './CalibrationPanel';
import { PhotoRing } from './PhotoRing';

export const PICK_RADIUS: Record<'S' | 'M' | 'L', number> = { S: 0.033, M: 0.072, L: 0.133 };
const MAX_ZOOM = 8;

interface Props {
  /** Existing sample being edited, or null when `photo` is a fresh upload. */
  sample: SavedSample | null;
  photo: string;
  /** Where to put the picker on a fresh photo (0..1), e.g. on the garment. */
  initialPick?: { x: number; y: number };
  people: SavedAnalysis[];
  profiles: CalibrationProfile[];
  activeId: string | null;
  defaultTarget: TargetChoice | null;
  onDefaultTarget: (t: TargetChoice | null) => void;
  /** Persist a sample (new when id is empty). Resolves to the stored sample, or null if it failed. */
  onSave: (s: SavedSample) => Promise<SavedSample | null>;
  onClose: () => void;
}

interface View { x: number; y: number; w: number }
const clampView = (v: View): View => {
  const w = Math.min(1, Math.max(1 / MAX_ZOOM, v.w));
  return { w, x: Math.min(1 - w, Math.max(0, v.x)), y: Math.min(1 - w, Math.max(0, v.y)) };
};

/** Move the colour picker on a saved or uploaded photo (with zoom), judge it against a season, and match the colour to reality. */
export function PhotoEditor({ people, sample, photo, initialPick, profiles, activeId, defaultTarget, onDefaultTarget, onSave, onClose }: Props) {
  useEffect(() => { warmGarmentModel(); }, []);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // The full-size photo the editor works on. A zoomed saved photo keeps its original in `photoOrig`.
  const [src, setSrc] = useState(sample?.photoOrig ?? sample?.photo ?? photo);
  const [current, setCurrent] = useState<SavedSample | null>(sample);
  const [aspect, setAspect] = useState(sample?.photoOrig || sample?.photo ? 4 / 3 : 4 / 3);
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<View>(() => (sample?.photoOrig && sample.view ? clampView(sample.view) : { x: 0, y: 0, w: 1 }));
  const [pick, setPick] = useState<PhotoPick>(() => {
    const p = sample?.pick ?? { x: initialPick?.x ?? 0.5, y: initialPick?.y ?? 0.5, r: PICK_RADIUS.M };
    const v = sample?.photoOrig && sample.view ? sample.view : null;
    return v ? { x: v.x + p.x * v.w, y: v.y + p.y * v.w, r: p.r * v.w } : p;
  });
  const [rawHex, setRawHex] = useState<string | null>(null);
  const [profileId, setProfileId] = useState<string | null>(sample ? (sample.profile && profiles.some((p) => p.id === sample.profile!.id) ? sample.profile.id : null) : activeId);
  const [settings, setSettings] = useState<CorrectionSettings>(() => sample?.profile?.settings ?? profiles.find((p) => p.id === activeId)?.settings ?? { ...IDENTITY_CORRECTION });
  const [basis, setBasis] = useState<'corrected' | 'raw'>(sample ? sample.basis : (activeId ? 'corrected' : 'raw'));
  const [name, setName] = useState(sample?.name ?? '');
  const [category, setCategory] = useState<ItemCategory | ''>(sample?.category ?? '');
  const [target, setTarget] = useState<TargetChoice | null>(sample ? (sample.target ? { id: sample.target.id, person: sample.target.person } : null) : defaultTarget);
  const [mode, setMode] = useState<'place' | 'pan'>('place');
  const [busy, setBusy] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ dist: number; view: View; fx: number; fy: number; ox: number; oy: number } | null>(null);
  const viewRef = useRef(view); viewRef.current = view;

  useEffect(() => {
    setReady(false);
    const img = new Image();
    img.onload = () => {
      const c = canvasRef.current; if (!c) return;
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings)!.drawImage(img, 0, 0);
      setAspect(img.naturalWidth / img.naturalHeight);
      setReady(true);
    };
    img.src = src;
  }, [src]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!ready || !c) return;
    const r = samplePoint(c, pick.x * c.width, pick.y * c.height, pick.r * c.width);
    setRawHex(r ? srgbToHex(r.srgb) : null);
  }, [ready, pick]);

  // Whole-outfit season for the picked spot (clothes mask + clustering); reuses the decoded photo and mask while the picker moves.
  const [outfit, setOutfit] = useState<OutfitSeason | null>(null);
  const outfitCache = useRef<OutfitCache | null>(null);
  useEffect(() => {
    const c = canvasRef.current;
    if (!ready || !c) return;
    let dead = false;
    const t = setTimeout(() => {
      // Judge only what is visible: the zoomed-in view (e.g. just the upper body), not the whole photo.
      const bounds = { x0: view.x * c.width, y0: view.y * c.height, x1: (view.x + view.w) * c.width, y1: (view.y + view.w) * c.height };
      outfitFromSource(c, c.width, c.height, { cx: pick.x * c.width, cy: pick.y * c.height, r: pick.r * c.width },
        { correction: basis === 'corrected' ? settings : null, auto: basis === 'corrected' }, { bounds, cache: outfitCache, key: src })
        .then((o) => { if (!dead) setOutfit(o); }).catch(() => undefined);
    }, 200);
    return () => { dead = true; clearTimeout(t); };
  }, [ready, pick, view, settings, basis, src]);

  const result = useMemo(() => {
    if (!rawHex) return null;
    const corr = applyCorrection(hexToSrgb(rawHex), settings);
    const correctedHex = srgbToHex(corr.srgb);
    const prof = { id: profileId ?? 'custom', name: profiles.find((p) => p.id === profileId)?.name ?? 'Custom adjustment', lighting: profiles.find((p) => p.id === profileId)?.lighting ?? 'Custom conditions', settings: { ...settings } };
    const f = sampleFields(rawHex, correctedHex, basis, prof);
    const t = target ? analyseHex(f.hex, target.id) : null;
    const targetRes = t && target ? { id: target.id, name: seasonName(target.id), match: t.primary.result.match, index: t.primary.result.similarityIndex, clothing: t.primary.clothing, ...(target.person ? { person: target.person } : {}), analysis: t } : null;
    const verdict = simpleVerdict(t ?? analyseHex(f.hex));
    return { correctedHex, f, targetRes, verdict };
  }, [rawHex, settings, basis, profileId, profiles, target]);

  // ---- zoom / pan / place ----
  const zoom = 1 / view.w;
  const setZoomAt = useCallback((z: number, fx = 0.5, fy = 0.5) => {
    setView((v) => {
      const w = Math.min(1, Math.max(1 / MAX_ZOOM, 1 / z));
      return clampView({ w, x: v.x + fx * v.w - fx * w, y: v.y + fy * v.w - fy * w });
    });
  }, []);

  useEffect(() => {
    const el = stageRef.current; if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setZoomAt((1 / viewRef.current.w) * (e.deltaY < 0 ? 1.15 : 1 / 1.15), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [setZoomAt]);

  const toImage = (e: { clientX: number; clientY: number }) => {
    const r = stageRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: Math.min(1, Math.max(0, v.x + ((e.clientX - r.left) / r.width) * v.w)), y: Math.min(1, Math.max(0, v.y + ((e.clientY - r.top) / r.height) * v.w)) };
  };
  const onDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const r = stageRef.current!.getBoundingClientRect();
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      gesture.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, view: viewRef.current, fx: (mx - r.left) / r.width, fy: (my - r.top) / r.height, ox: viewRef.current.x + ((mx - r.left) / r.width) * viewRef.current.w, oy: viewRef.current.y + ((my - r.top) / r.height) * viewRef.current.w };
    } else if (mode === 'place') setPick((p) => ({ ...p, ...toImage(e) }));
  };
  const onMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const r = stageRef.current!.getBoundingClientRect();
    if (pointers.current.size >= 2 && gesture.current) {
      const [a, b] = [...pointers.current.values()];
      const g = gesture.current;
      const w = Math.min(1, Math.max(1 / MAX_ZOOM, g.view.w / ((Math.hypot(a.x - b.x, a.y - b.y) || 1) / g.dist)));
      const fx = ((a.x + b.x) / 2 - r.left) / r.width, fy = ((a.y + b.y) / 2 - r.top) / r.height;
      setView(clampView({ w, x: g.ox - fx * w, y: g.oy - fy * w }));
    } else if (pointers.current.size === 1) {
      if (mode === 'place') setPick((p) => ({ ...p, ...toImage(e) }));
      else setView((v) => clampView({ ...v, x: v.x - ((e.clientX - prev.x) / r.width) * v.w, y: v.y - ((e.clientY - prev.y) / r.height) * v.w }));
    }
  };
  const onUp = (e: React.PointerEvent) => { pointers.current.delete(e.pointerId); if (pointers.current.size < 2) gesture.current = null; };

  const chooseProfile = (id: string) => {
    const p = profiles.find((x) => x.id === id);
    setProfileId(p ? p.id : null); setSettings({ ...(p?.settings ?? IDENTITY_CORRECTION) });
    if (p) setBasis('corrected');
  };
  const adjust = (k: keyof CorrectionSettings, v: number) => { setSettings((s) => ({ ...s, [k]: v })); setBasis('corrected'); };

  /** Photo as it will be stored: the whole photo, or (when zoomed) the visible crop plus the original for later re-editing. */
  const photoFields = (): { photo: string; photoOrig?: string; view?: PhotoView; pick: PhotoPick } => {
    const c = canvasRef.current!;
    if (view.w >= 0.999) return { photo: src, photoOrig: undefined, view: undefined, pick };
    const sw = view.w * c.width, sh = view.w * c.height;
    const k = Math.min(1, 720 / Math.max(sw, sh));
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(sw * k)); out.height = Math.max(1, Math.round(sh * k));
    out.getContext('2d')!.drawImage(c, view.x * c.width, view.y * c.height, sw, sh, 0, 0, out.width, out.height);
    return { photo: out.toDataURL('image/jpeg', 0.85), photoOrig: src, view: { ...view }, pick: { x: (pick.x - view.x) / view.w, y: (pick.y - view.y) / view.w, r: pick.r / view.w } };
  };

  const persist = async (): Promise<boolean> => {
    if (!result || !rawHex || busy) return false;
    setBusy(true);
    try {
      const { suggestedName, inPalette, ...f } = result.f;
      const now = Date.now();
      const pf = photoFields();
      const base: SavedSample = current
        ? { ...current, ...f, inPalette: current.inPalette, name: name.trim() || current.name }
        : { id: '', createdAt: now, name: name.trim() || suggestedName, source: 'picker', inPalette, ...f };
      const tr = result.targetRes ? (({ analysis: _a, ...x }) => x)(result.targetRes) : undefined;
      const saved = await onSave({ ...base, ...pf, source: current ? current.source : 'picker', updatedAt: now, target: tr, ...(category ? { category } : { category: undefined }) });
      if (!saved) return false;
      setSavedCount((n) => n + 1);
      return true;
    } finally { setBusy(false); }
  };
  /** After saving, keep working on the same photo, ready to save another item from it. */
  const nextItem = () => { setCurrent(null); setName(''); setCategory(''); };

  const saveClose = async () => { if (await persist()) onClose(); };
  const saveStay = async () => { if (await persist()) nextItem(); };
  const saveAnother = async () => {
    const input = fileRef.current;
    if (!result || !input) return;
    input.click(); // open the picker straight away (needs the tap), while the save runs
    if (await persist()) nextItem();
  };
  const loadFile = async (f: File) => {
    try {
      const url = await imageFileToDataUrl(f);
      setSrc(url); setCurrent(null); setName(''); setCategory(''); setView({ x: 0, y: 0, w: 1 }); setPick((p) => ({ x: 0.5, y: 0.5, r: p.r })); setMode('place');
    } catch { /* leave the current photo */ }
  };

  const cropPick = { x: (pick.x - view.x) / view.w, y: (pick.y - view.y) / view.w, r: pick.r / view.w };
  const legacyRing = !!current && !current.pick && !current.photoOrig;
  const defaultLabel = defaultTarget ? (defaultTarget.person ? `${defaultTarget.person} (${seasonName(defaultTarget.id)})` : seasonName(defaultTarget.id)) : 'Best fit (all 12)';
  const sameAsDefault = (target?.id ?? '') === (defaultTarget?.id ?? '') && (target?.person ?? '') === (defaultTarget?.person ?? '');

  return (
    <div className="pe" role="dialog" aria-modal="true" aria-label="Photo colour picker">
      <header className="pe__bar">
        <h2 className="pe__title">{current ? 'Edit photo colour' : 'Colour from photo'}{savedCount > 0 && <span className="pe__count"> · {savedCount} saved</span>}</h2>
        <div className="pe__actions">
          <button className="btn btn--primary btn--sm" disabled={!result || busy} onClick={saveClose}>Save &amp; close</button>
          <button className="btn btn--sm" disabled={!result || busy} onClick={saveStay} title="Save this item and keep the same photo open to pick the next one">Save &amp; stay on photo</button>
          <button className="btn btn--sm" disabled={!result || busy} onClick={saveAnother} title="Save this item, then choose another photo">Save &amp; add another photo</button>
          <button className="btn btn--sm" onClick={onClose} aria-label="Close without saving">{savedCount > 0 ? 'Done' : 'Cancel'}</button>
        </div>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) loadFile(f); e.target.value = ''; }} />
      </header>

      <div className="pe__body">
        <section className="pe__view">
          <div className="pe__stage" ref={stageRef} style={{ aspectRatio: aspect, ['--pe-aspect' as string]: aspect, touchAction: 'none', cursor: mode === 'pan' ? 'grab' : 'crosshair' }}
            onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
            <div className="pe__layer" style={{ left: `${(-view.x / view.w) * 100}%`, top: `${(-view.y / view.w) * 100}%`, width: `${100 / view.w}%`, height: `${100 / view.w}%` }}>
              <canvas ref={canvasRef} className="pe__canvas" />
            </div>
            <PhotoRing pick={cropPick} fill={result?.f.hex} />
          </div>
          <div className="pe__zoom">
            <button className="iconbtn" onClick={() => setZoomAt(zoom / 1.4)} aria-label="Zoom out">−</button>
            <input type="range" min={1} max={MAX_ZOOM} step={0.05} value={zoom} onChange={(e) => setZoomAt(Number(e.target.value))} aria-label="Zoom" />
            <button className="iconbtn" onClick={() => setZoomAt(zoom * 1.4)} aria-label="Zoom in">+</button>
            <span className="small mono pe__zlabel">{zoom.toFixed(1)}×</span>
            <div className="seg" role="group" aria-label="Drag action">
              <button className={`seg__btn ${mode === 'place' ? 'is-on' : ''}`} onClick={() => setMode('place')} aria-pressed={mode === 'place'}>Place</button>
              <button className={`seg__btn ${mode === 'pan' ? 'is-on' : ''}`} onClick={() => setMode('pan')} aria-pressed={mode === 'pan'}>Move image</button>
            </div>
            {zoom > 1.01 && <button className="linkbtn" onClick={() => setView({ x: 0, y: 0, w: 1 })}>Reset</button>}
          </div>
          {result && (
            <p className="pe__live small">
              <span className="sw" style={{ background: result.f.hex }} /> <span className="mono">{result.f.hex}</span>{' '}
              {result.targetRes
                ? <><span className={`pill pill--${result.verdict.tone}`}>{result.verdict.label}</span> <strong>it’s {result.verdict.best}</strong> <span className="muted">· vs {result.targetRes.person ? `${result.targetRes.person} · ` : ''}{result.targetRes.name} · index {result.targetRes.index}</span></>
                : <><span className={`pill pill--${result.verdict.tone}`}>{result.verdict.label}</span> <strong>it’s {result.verdict.best}</strong> <span className="muted">· vs Soft Summer</span></>}
            </p>
          )}
          {outfit && <OutfitBlock outfit={outfit} />}
        </section>

        <aside className="pe__side">
          <p className="small muted">Tap or drag to place the picker. Pinch or use the slider to zoom; the zoom you save with is the zoom you see.{legacyRing ? ' This photo was saved with the ring drawn in; place the picker away from it for a clean reading.' : ''}</p>

          <div className="card">
            <SeasonTargetSelect people={people} value={target} onChange={setTarget} />
            <div className="row gap wrap small">
              <span className="muted">Default: {defaultLabel}</span>
              {!sameAsDefault && <button className="linkbtn" onClick={() => onDefaultTarget(target)}>Make this my default</button>}
            </div>
            {result?.targetRes && (
              <>
                <p className="small"><strong>{result.targetRes.person ? `${result.targetRes.person} (${result.targetRes.name})` : result.targetRes.name}</strong>: <span className={`pill pill--${result.verdict.tone}`}>{result.verdict.label}</span> <strong>it’s {result.verdict.best}</strong> · index {result.targetRes.index} · {result.targetRes.clothing}</p>
                <p className="small muted">{result.targetRes.analysis.primary.reasons.join(' ')}</p>
              </>
            )}
          </div>

          <div className="card">
            <div className="seg" role="group" aria-label="Sampling area">
              {(['S', 'M', 'L'] as const).map((k) => (
                <button key={k} className={`seg__btn ${Math.abs(pick.r - PICK_RADIUS[k]) < 0.002 ? 'is-on' : ''}`} onClick={() => setPick((p) => ({ ...p, r: PICK_RADIUS[k] }))}>{k === 'S' ? 'Small' : k === 'M' ? 'Medium' : 'Large'}</button>
              ))}
            </div>
            <label className="slider"><span className="slider__top"><span>Circle size</span><span className="mono">{Math.round(pick.r * 200)}% of photo width</span></span>
              <input type="range" min={0.01} max={0.3} step={0.005} value={pick.r} onChange={(e) => setPick((p) => ({ ...p, r: Number(e.target.value) }))} aria-label="Circle size" /></label>
            {result && (
              <div className="calib__compare">
                <div className="calib__sw"><div className="calib__chip" style={{ background: rawHex! }} /><p className="small">Photo reading</p><p className="mono">{rawHex}</p></div>
                <div className="calib__sw"><div className="calib__chip" style={{ background: result.correctedHex }} /><p className="small">Corrected</p><p className="mono">{result.correctedHex}</p></div>
              </div>
            )}
          </div>

          <div className="card">
            <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder={current ? current.name : (result?.f.suggestedName ?? 'e.g. Grey wool scarf')} /></label>
            <label className="field"><span>What is it?</span>
              <select value={category} onChange={(e) => setCategory(e.target.value as ItemCategory | '')}>
                <option value="">—</option>{ITEM_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
          </div>

          <details className="card" open={!!sample?.profile && sample.basis === 'corrected'}>
            <summary>Match the colour to reality</summary>
            <label className="field"><span>Profile</span>
              <select value={profileId ?? ''} onChange={(e) => chooseProfile(e.target.value)}>
                <option value="">No profile (start from raw)</option>
                {profiles.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.lighting}</option>)}
              </select>
            </label>
            <div className="sliders">
              {SLIDERS.map((s) => <Slider key={s.key} s={s} value={settings[s.key]} onChange={(v) => adjust(s.key, v)} />)}
            </div>
            <div className="seg" role="group" aria-label="Score using">
              <button className={`seg__btn ${basis === 'corrected' ? 'is-on' : ''}`} onClick={() => setBasis('corrected')}>Corrected</button>
              <button className={`seg__btn ${basis === 'raw' ? 'is-on' : ''}`} onClick={() => setBasis('raw')}>Raw</button>
            </div>
            <p className="small muted">Adjust until the swatch looks like the real item. Adjustments apply to this item only; manage reusable profiles under Scan → Calibrate.</p>
          </details>
        </aside>
      </div>
    </div>
  );
}
