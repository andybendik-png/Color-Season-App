import { useEffect, useMemo, useRef, useState } from 'react';
import { applyCorrection, IDENTITY_CORRECTION, type CorrectionSettings } from '../engine/colourCorrection';
import { srgbToHex, hexToSrgb } from '../engine/colourConversion';
import { samplePoint } from '../hooks/useColourSampling';
import { sampleFields } from '../engine/sampleFields';
import { ITEM_CATEGORIES, type ItemCategory, type PhotoPick, type SavedSample } from '../storage/colourHistory';
import type { CalibrationProfile } from '../storage/calibrationProfiles';
import { Slider, SLIDERS } from './CalibrationPanel';
import { PhotoRing } from './PhotoRing';

export const PICK_RADIUS: Record<'S' | 'M' | 'L', number> = { S: 0.033, M: 0.072, L: 0.133 };
const nearestSize = (r: number) => (Object.entries(PICK_RADIUS) as ['S' | 'M' | 'L', number][]).reduce((b, e) => (Math.abs(e[1] - r) < Math.abs(PICK_RADIUS[b] - r) ? e[0] : b), 'M' as 'S' | 'M' | 'L');

interface Props {
  /** Existing sample being edited, or null when `photo` is a fresh upload. */
  sample: SavedSample | null;
  photo: string;
  profiles: CalibrationProfile[];
  activeId: string | null;
  onSave: (s: SavedSample) => void;
  onCancel: () => void;
}

/** Move the colour picker on a saved or uploaded photo, with the same correction controls as the live scanner. */
export function PhotoEditor({ sample, photo, profiles, activeId, onSave, onCancel }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [ready, setReady] = useState(false);
  const [pick, setPick] = useState<PhotoPick>(sample?.pick ?? { x: 0.5, y: 0.5, r: PICK_RADIUS.M });
  const [rawHex, setRawHex] = useState<string | null>(null);
  const [profileId, setProfileId] = useState<string | null>(sample ? (sample.profile && profiles.some((p) => p.id === sample.profile!.id) ? sample.profile.id : null) : activeId);
  const [settings, setSettings] = useState<CorrectionSettings>(() => sample?.profile?.settings ?? profiles.find((p) => p.id === activeId)?.settings ?? { ...IDENTITY_CORRECTION });
  const [basis, setBasis] = useState<'corrected' | 'raw'>(sample ? sample.basis : (activeId ? 'corrected' : 'raw'));
  const [name, setName] = useState(sample?.name ?? '');
  const [category, setCategory] = useState<ItemCategory | ''>(sample?.category ?? '');
  const dragging = useRef(false);

  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      const c = canvasRef.current; if (!c) return;
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings)!.drawImage(img, 0, 0);
      setReady(true);
    };
    img.src = photo;
  }, [photo]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!ready || !c) return;
    const r = samplePoint(c, pick.x * c.width, pick.y * c.height, pick.r * c.width);
    setRawHex(r ? srgbToHex(r.srgb) : null);
  }, [ready, pick]);

  const result = useMemo(() => {
    if (!rawHex) return null;
    const corr = applyCorrection(hexToSrgb(rawHex), settings);
    const correctedHex = srgbToHex(corr.srgb);
    const prof = { id: profileId ?? 'custom', name: profiles.find((p) => p.id === profileId)?.name ?? 'Custom adjustment', lighting: profiles.find((p) => p.id === profileId)?.lighting ?? 'Custom conditions', settings: { ...settings } };
    return { correctedHex, f: sampleFields(rawHex, correctedHex, basis, prof) };
  }, [rawHex, settings, basis, profileId, profiles]);

  const place = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setPick((p) => ({ ...p, x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)) }));
  };
  const chooseProfile = (id: string) => {
    const p = profiles.find((x) => x.id === id);
    setProfileId(p ? p.id : null); setSettings({ ...(p?.settings ?? IDENTITY_CORRECTION) });
    if (p) setBasis('corrected');
  };
  const adjust = (k: keyof CorrectionSettings, v: number) => { setSettings((s) => ({ ...s, [k]: v })); setBasis('corrected'); };

  const save = () => {
    if (!result || !rawHex) return;
    const { suggestedName, inPalette, ...f } = result.f;
    const now = Date.now();
    const base: SavedSample = sample
      ? { ...sample, ...f, inPalette: sample.inPalette, name: name.trim() || sample.name }
      : { id: '', createdAt: now, name: name.trim() || suggestedName, source: 'picker', inPalette, ...f };
    onSave({ ...base, photo, pick, source: sample ? sample.source : 'picker', updatedAt: now, ...(category ? { category } : { category: undefined }) });
  };

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="Photo colour picker" onClick={onCancel}>
      <div className="sheet__panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet__head">
          <h2 className="card__title">{sample ? 'Move colour picker' : 'Colour from photo'}</h2>
          <button className="linkbtn" onClick={onCancel}>Cancel</button>
        </div>
        <div className="pe__stage" onPointerDown={(e) => { dragging.current = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); place(e); }}
          onPointerMove={(e) => { if (dragging.current) place(e); }} onPointerUp={() => { dragging.current = false; }} onPointerCancel={() => { dragging.current = false; }}>
          <canvas ref={canvasRef} className="pe__canvas" />
          <PhotoRing pick={pick} fill={result?.f.hex} />
        </div>
        <p className="small muted">Tap or drag on the photo to place the picker.{sample && !sample.pick ? ' This photo was saved with the ring drawn in; place the picker away from it for a clean reading.' : ''}</p>
        <div className="seg" role="group" aria-label="Sampling area">
          {(['S', 'M', 'L'] as const).map((k) => (
            <button key={k} className={`seg__btn ${nearestSize(pick.r) === k ? 'is-on' : ''}`} onClick={() => setPick((p) => ({ ...p, r: PICK_RADIUS[k] }))}>{k === 'S' ? 'Small' : k === 'M' ? 'Medium' : 'Large'}</button>
          ))}
        </div>

        {result && (
          <div className="calib__compare">
            <div className="calib__sw"><div className="calib__chip" style={{ background: rawHex! }} /><p className="small">Photo reading</p><p className="mono">{rawHex}</p></div>
            <div className="calib__sw"><div className="calib__chip" style={{ background: result.correctedHex }} /><p className="small">Corrected</p><p className="mono">{result.correctedHex}</p></div>
          </div>
        )}
        {result && <p className="small center"><span className={`pill pill--${/Strong|Good/.test(result.f.softSummerMatch) ? 'ok' : /Possible/.test(result.f.softSummerMatch) ? 'warn' : 'bad'}`}>{result.f.clothing}</span> <span className="muted">{result.f.softSummerMatch} · best: {result.f.bestSeasonName} · scored on {basis === 'raw' ? 'raw' : 'corrected'} {result.f.hex}</span></p>}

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
          <p className="small muted">Adjust until the swatch looks like the real item. Adjustments apply to this photo only; manage reusable profiles under Scan → Calibrate.</p>
        </details>

        <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder={sample ? sample.name : (result?.f.suggestedName ?? 'e.g. Grey wool scarf')} /></label>
        <label className="field"><span>What is it?</span>
          <select value={category} onChange={(e) => setCategory(e.target.value as ItemCategory | '')}>
            <option value="">—</option>{ITEM_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <button className="btn btn--primary btn--block" disabled={!result} onClick={save}>{sample ? 'Save changes' : 'Save colour'}</button>
      </div>
    </div>
  );
}
