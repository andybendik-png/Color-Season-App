import { warmGarmentModel } from '../engine/garmentParsing';
import { useEffect, useRef, useState } from 'react';
import type { CameraApi } from '../hooks/useCamera';
import { useColourSampling, samplePoint } from '../hooks/useColourSampling';
import { displayToVideo, stabilityOf, type Stability } from '../engine/sampling';
import type { Vec3 } from '../engine/colourConversion';
import type { PhotoPick } from '../storage/colourHistory';
import type { CorrectionSettings } from '../engine/colourCorrection';
import { outfitFromSource, type OutfitCache } from '../engine/outfitFromCanvas';
import { blendOutfits, OUTFIT_CONFIG, type OutfitSeason } from '../engine/outfitSeason';

export type SizeKey = 'S' | 'M' | 'L';
export const SIZE_RADIUS: Record<SizeKey, number> = { S: 12, M: 26, L: 48 };

export interface CaptureShot { photo: string; pick: PhotoPick }

export interface CurrentSample { srgb: Vec3; spread: number; temporal: number; stability: Stability; source: 'camera' | 'picker' }

interface Props {
  camera: CameraApi;
  onSample: (s: CurrentSample) => void;
  radius: number;
  onRadius: (r: number) => void;
  compact?: boolean;
  previewHex?: string;
  seasonChip?: { text: string; tone: 'ok' | 'warn' | 'bad' } | null;
  /** Filled with a function that returns a small clean JPEG of what is on screen plus where the picker sits (the ring is drawn on top later, so it can be moved). */
  captureRef?: React.MutableRefObject<(() => CaptureShot | null) | null>;
  /** When set, a Capture button sits directly under the camera. */
  onCapture?: () => void;
  captureDisabled?: boolean;
  /** Receives the whole-outfit season estimate (smoothed over recent frames). */
  onOutfit?: (o: OutfitSeason | null) => void;
  /** User's correction + whether the automatic lighting fix may run. */
  outfitLighting?: { settings: CorrectionSettings | null; auto: boolean };
  /** Open a photo from the device instead of the live camera. */
  onPhoto?: (f: File | undefined) => void;
}

export function CameraView({ camera, onSample, radius, onRadius, compact, previewHex, seasonChip, captureRef, onCapture, captureDisabled, onOutfit, outfitLighting, onPhoto }: Props) {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const frozenRef = useRef<HTMLCanvasElement | null>(null);
  const outfitCache = useRef<OutfitCache | null>(null); // parsing of the frozen frame, reused while the circle moves
  const frozenKey = useRef('');
  const [frozen, setFrozen] = useState(false);
  const [pick, setPick] = useState<{ x: number; y: number } | null>(null);
  const [showControls, setShowControls] = useState(false);
  const [controlMsg, setControlMsg] = useState<string | null>(null);
  const live = camera.state === 'live';
  const mirrored = camera.facing === 'user';
  const stageRef = useRef<HTMLDivElement | null>(null);
  const sample = useColourSampling(video, live && !frozen, radius);

  useEffect(() => {
    if (video && camera.stream && video.srcObject !== camera.stream) {
      video.srcObject = camera.stream;
      video.play().catch(() => undefined);
    }
  }, [video, camera.stream]);

  useEffect(() => { if (sample && !frozen) onSample({ ...sample, source: 'camera' }); }, [sample, frozen, onSample]);
  useEffect(() => { if (!live) { setFrozen(false); setPick(null); } }, [live]);
  // Start straight away when camera access was already granted (no prompt, no extra tap).
  useEffect(() => {
    if (camera.state !== 'idle' || camera.error) return;
    let dead = false;
    navigator.permissions?.query({ name: 'camera' as PermissionName }).then((p) => { if (!dead && p.state === 'granted') void camera.start('environment'); }).catch(() => undefined);
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Fetch + compile the garment model as soon as the camera is on, so item readings appear quickly.
  useEffect(() => { if (live && onOutfit) warmGarmentModel(); }, [live, onOutfit]);


  // Whole-outfit season: re-estimated about once a second (live) or when the picked point moves (frozen).
  const lightRef = useRef(outfitLighting); lightRef.current = outfitLighting;
  const recentOutfits = useRef<OutfitSeason[]>([]);
  useEffect(() => {
    if (!onOutfit || !live || !video) return;
    let stopped = false, busy = false;
    recentOutfits.current = [];
    const run = async () => {
      if (busy || stopped) return;
      const stage = stageRef.current;
      if (!stage) return;
      const cw = stage.clientWidth, ch = stage.clientHeight;
      let src: HTMLVideoElement | HTMLCanvasElement, sw: number, sh: number, dx = cw / 2, dy = ch / 2;
      if (frozen && frozenRef.current) { src = frozenRef.current; sw = src.width; sh = src.height; if (pick) { dx = pick.x; dy = pick.y; } }
      else { src = video; sw = video.videoWidth; sh = video.videoHeight; if (video.readyState < 2) return; }
      if (!sw || !sh || !cw || !ch) return;
      const m = displayToVideo(dx, dy, cw, ch, sw, sh);
      busy = true;
      try {
        const lw = lightRef.current;
        const a = displayToVideo(0, 0, cw, ch, sw, sh), z = displayToVideo(cw, ch, cw, ch, sw, sh); // what the stage actually shows
        const o = await outfitFromSource(src, sw, sh, { cx: m.x, cy: m.y, r: radius / m.scale }, { correction: lw?.settings ?? null, auto: lw?.auto ?? true }, { bounds: { x0: a.x, y0: a.y, x1: z.x, y1: z.y }, ...(frozen ? { cache: outfitCache, key: frozenKey.current } : {}) });
        if (stopped) return;
        if (o) { recentOutfits.current.push(o); if (recentOutfits.current.length > OUTFIT_CONFIG.smoothFrames) recentOutfits.current.shift(); }
        onOutfit(blendOutfits(recentOutfits.current));
      } catch { /* outfit estimate is an add-on; never break the live reading */ }
      finally { busy = false; }
    };
    recentOutfits.current = [];
    const t = setInterval(run, frozen ? 100000 : 900);
    run();
    return () => { stopped = true; clearInterval(t); };
  }, [onOutfit, live, video, frozen, pick, radius]);

  const freeze = () => {
    if (!video || !video.videoWidth) return;
    const c = frozenRef.current!;
    const k = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    c.width = Math.round(video.videoWidth * k); c.height = Math.round(video.videoHeight * k);
    const ctx = c.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings)!;
    ctx.save();
    // Front camera: store the frame mirrored, exactly as the preview shows it, so taps map directly.
    if (mirrored) { ctx.translate(c.width, 0); ctx.scale(-1, 1); }
    ctx.drawImage(video, 0, 0, c.width, c.height);
    ctx.restore();
    frozenKey.current = String(Date.now()); outfitCache.current = null;
    setFrozen(true); setPick(null);
  };
  const resume = () => { setFrozen(false); setPick(null); };

  const onTap = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!frozen) return;
    const c = frozenRef.current!;
    const rect = c.getBoundingClientRect();
    const dx = e.clientX - rect.left, dy = e.clientY - rect.top;
    const m = displayToVideo(dx, dy, rect.width, rect.height, c.width, c.height);
    const r = samplePoint(c, m.x, m.y, radius / m.scale);
    if (r) {
      setPick({ x: dx, y: dy });
      onSample({ srgb: r.srgb, spread: r.spread, temporal: 0, stability: stabilityOf(r.spread, 0), source: 'picker' });
    }
  };

  // Capture: crop to what is visible on screen (object-fit: cover), scale to <= 720 px.
  useEffect(() => {
    if (!captureRef) return;
    captureRef.current = () => {
      const stage = stageRef.current;
      if (!stage || !video) return null;
      const src: CanvasImageSource | null = frozen ? frozenRef.current : video;
      const sw = frozen ? frozenRef.current!.width : video.videoWidth, sh = frozen ? frozenRef.current!.height : video.videoHeight;
      if (!src || !sw || !sh) return null;
      const cw = stage.clientWidth, ch = stage.clientHeight;
      const scale = Math.max(cw / sw, ch / sh);
      const vw = cw / scale, vh = ch / scale, x0 = (sw - vw) / 2, y0 = (sh - vh) / 2;
      const k = Math.min(1, 720 / Math.max(vw, vh));
      const out = document.createElement('canvas');
      out.width = Math.round(vw * k); out.height = Math.round(vh * k);
      const ctx = out.getContext('2d')!;
      ctx.save();
      if (!frozen && mirrored) { ctx.translate(out.width, 0); ctx.scale(-1, 1); }
      ctx.drawImage(src, x0, y0, vw, vh, 0, 0, out.width, out.height);
      ctx.restore();
      const px = (pick ? pick.x : cw / 2) / cw, py = (pick ? pick.y : ch / 2) / ch;
      return { photo: out.toDataURL('image/jpeg', 0.8), pick: { x: px, y: py, r: radius / cw } };
    };
    return () => { captureRef.current = null; };
  }, [captureRef, video, frozen, pick, radius, mirrored]);

  const stability = sample?.stability;
  const ctrlChange = async (name: Parameters<CameraApi['setControl']>[0], value: string | number) => {
    const r = await camera.setControl(name, value);
    setControlMsg(r.message);
  };

  return (
    <div className={`camera ${compact ? 'camera--compact' : ''}`}>
      <div className="camera__stage" ref={stageRef}>
        <video ref={setVideo} playsInline autoPlay muted className="camera__video" style={{ visibility: frozen ? 'hidden' : 'visible', transform: mirrored ? 'scaleX(-1)' : undefined }} />
        <canvas ref={frozenRef} className="camera__frozen" style={{ display: frozen ? 'block' : 'none' }} onPointerDown={onTap} />
        {live && (
          <div className="reticle" style={{
            width: radius * 2, height: radius * 2,
            left: pick ? pick.x : '50%', top: pick ? pick.y : '50%',
          }}>
            {previewHex && <span className="reticle__fill" style={{ background: previewHex }} />}
          </div>
        )}
        {!live && (
          <div className="camera__placeholder">
            {camera.state === 'starting' ? <p>Starting camera…</p> : (
              <>
                <p className="camera__ph-title">Point the camera at a fabric, object or paint.</p>
                <p className="camera__ph-sub">Colour analysis happens on this device. Captures you save sync to your account only if you're signed in.</p>
                <div className="row gap">
                  <button className="btn btn--primary" onClick={() => camera.start('environment')}>Start camera</button>
                  <button className="btn" onClick={() => camera.start('user')}>Selfie camera</button>
                  {onPhoto && <label className="btn">Upload photo<input type="file" accept="image/*" hidden onChange={(e) => { onPhoto(e.target.files?.[0]); e.target.value = ''; }} /></label>}
                </div>
                <p className="camera__ph-sub">Tip: you can also paste or drop a photo anywhere.</p>
                {camera.error && <p className="camera__error" role="alert">{camera.error}</p>}
              </>
            )}
          </div>
        )}
        {live && (
          <div className="camera__chips">
            <span className={`chip ${frozen ? 'chip--paused' : 'chip--live'}`}>{frozen ? (pick ? 'Paused · picked point' : 'Paused · tap to pick') : 'Live'}</span>
            {stability && !frozen && <span className={`chip chip--${stability === 'Stable' ? 'ok' : stability === 'Moderate variation' ? 'warn' : 'bad'}`}>{stability}</span>}
            {seasonChip && <span className={`chip chip--season chip--${seasonChip.tone}`}>{seasonChip.text}</span>}
          </div>
        )}
      </div>
      {live && (
        <>
        {onCapture && (
          <div className="camera__capture">
            <button className="btn btn--primary btn--capture" onClick={onCapture} disabled={captureDisabled}>
              <span className="btn__dot" aria-hidden />Capture
            </button>
            {frozen ? <button className="btn" onClick={resume}>Resume</button> : <button className="btn" onClick={freeze}>Freeze</button>}
          </div>
        )}
        <div className="camera__bar">
          <div className="seg" role="group" aria-label="Sampling area">
            {(['S', 'M', 'L'] as SizeKey[]).map((k) => (
              <button key={k} className={`seg__btn ${radius === SIZE_RADIUS[k] ? 'is-on' : ''}`} onClick={() => onRadius(SIZE_RADIUS[k])} aria-pressed={radius === SIZE_RADIUS[k]}>
                {k === 'S' ? 'Small' : k === 'M' ? 'Medium' : 'Large'}
              </button>
            ))}
          </div>
          <label className="sizeslider"><span className="small muted">Circle {Math.round(radius * 2)} px</span>
            <input type="range" min={6} max={80} step={1} value={radius} onChange={(e) => onRadius(Number(e.target.value))} aria-label="Circle size" /></label>
          <div className="camera__actions">
            {!onCapture && (frozen ? <button className="btn btn--primary" onClick={resume}>Resume</button> : <button className="btn btn--primary" onClick={freeze}>Freeze</button>)}
            <button className="btn" onClick={() => camera.flip()} aria-label={mirrored ? 'Switch to rear camera' : 'Switch to selfie camera'} title="Switch camera">{mirrored ? 'Rear' : 'Selfie'}</button>
            <button className="btn" onClick={camera.stop}>Stop</button>
          </div>
        </div>
        </>
      )}
      {live && mirrored && <p className="small muted">Selfie camera: hold the item next to your face. The front camera has its own colour processing, so a calibration profile made with the rear camera may not fit it. Make a separate profile if readings look off.</p>}
      {live && !compact && (
        <div className="camera__controls">
          <button className="linkbtn" onClick={() => setShowControls((v) => !v)} aria-expanded={showControls}>
            {showControls ? 'Hide' : 'Show'} camera controls
          </button>
          {showControls && camera.info && (
            <div className="controls">
              <p className="small">{camera.info.label} · {camera.info.width}×{camera.info.height}{camera.info.frameRate ? ` · ${Math.round(camera.info.frameRate)} fps` : ''}</p>
              {!camera.info.capabilitiesApi && <p className="small warn">This browser does not report camera capabilities, so white balance, exposure and focus cannot be locked. The camera's automatic processing is active.</p>}
              <ul className="controls__list">
                {camera.info.controls.map((c) => (
                  <li key={c.name}>
                    <span>{c.label}</span>
                    {!c.supported && <span className="tag tag--off">Not available</span>}
                    {c.supported && c.modes && (
                      <select value={String(c.current ?? '')} onChange={(e) => ctrlChange(c.name, e.target.value)}>
                        {c.current === undefined && <option value="">—</option>}
                        {c.modes.map((m) => <option key={m} value={m}>{m === 'manual' ? 'manual (locked)' : m}</option>)}
                      </select>
                    )}
                    {c.supported && c.range && (
                      <input type="range" min={c.range.min} max={c.range.max} step={c.range.step} defaultValue={Number(c.current ?? c.range.min)}
                        onChange={(e) => ctrlChange(c.name, Number(e.target.value))} />
                    )}
                  </li>
                ))}
              </ul>
              {controlMsg && <p className="small">{controlMsg}</p>}
              <p className="small muted">Only controls the browser reports are shown as available. A setting is only described as applied if the browser reports it back.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
