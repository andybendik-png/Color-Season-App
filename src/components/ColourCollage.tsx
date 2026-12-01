import { useEffect, useMemo, useRef, useState } from 'react';
import { SEASON_BY_ID, PRIMARY_SEASON } from '../data/seasons';
import { type SavedAnalysis } from '../storage/analyses';
import type { SavedSample } from '../storage/colourHistory';
import { SeasonTargetSelect, seasonName, type TargetChoice } from './SeasonTargetSelect';
import { segmentLabels } from '../engine/segmentation';
import { verifyPalette } from '../engine/paletteVerify';
import { autoColumns, pickColours, prepareRecolour, type Swatch } from '../engine/recolour';
import { SEASON_SPECS, gatePalette } from '../engine/oklchSeasons';
import { prepareStrictRecolour } from '../engine/strictRecolour';
import { FINISH_OPTIONS, materialFor, prepareMaterialRecolour, seasonMaterials, syntheticCloth, type FinishChoice } from '../engine/materialSynth';
import { scoreHex, sortGarments, subjectFromLabels, subjectFromPoints, type SortMode, type SubjectFeatures } from '../engine/faceGarmentRanking';

export interface TileSave { hex: string; name: string; photo: string | null; pick?: { x: number; y: number }; category?: SavedSample['category'] }
interface Props { sample: SavedSample; people: SavedAnalysis[]; defaultTarget: TargetChoice | null; onClose: () => void; onToast: (m: string) => void; onSaveTiles: (items: TileSave[]) => Promise<void> | void }

/** "Generate season fitting colours": the item (recoloured) or plain swatches in colours from a season's palette. */
export function ColourCollage({ sample, people, defaultTarget, onClose, onToast, onSaveTiles }: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const seedPos = useRef<{ x: number; y: number } | null>(null);
  const [target, setTarget] = useState<TargetChoice | null>(sample.target ? { id: sample.target.id, person: sample.target.person } : defaultTarget ?? { id: PRIMARY_SEASON });
  const hasPhoto = !!sample.photo;
  const [mode, setMode] = useState<'recolour' | 'swatch'>(hasPhoto ? 'recolour' : 'swatch');
  const [n, setN] = useState(12);
  const [cols, setCols] = useState(0);
  const [tile, setTile] = useState(260);
  const [gap, setGap] = useState(8);
  const [labels, setLabels] = useState(true);
  const [showSeason, setShowSeason] = useState(true);
  const [strict, setStrict] = useState(false);
  const [sortBy, setSortBy] = useState<SortMode>('match');
  const [materialOn, setMaterialOn] = useState(true);
  const [finish, setFinish] = useState<FinishChoice>('auto');
  const [compare, setCompare] = useState<{ hex: string; label: string } | null>(null);
  const [cmpPos, setCmpPos] = useState(50);
  const [cmpFocus, setCmpFocus] = useState({ x: 0.5, y: 0.5 });
  const renderRef = useRef<{ plain: (hex: string) => ImageData; finished: (hex: string) => ImageData } | null>(null);
  const cmpOff = useRef<{ a: HTMLCanvasElement; b: HTMLCanvasElement } | null>(null);
  const cmpA = useRef<HTMLCanvasElement | null>(null), cmpB = useRef<HTMLCanvasElement | null>(null);
  const [subject, setSubject] = useState<SubjectFeatures | null>(null);
  const [dark, setDark] = useState(false);
  const [original, setOriginal] = useState(true);
  const [variety, setVariety] = useState(40);
  const [seed, setSeed] = useState(1);
  const [tol, setTol] = useState(0.5);
  const [zoomItem, setZoomItem] = useState(1);
  const [anchorMode, setAnchorMode] = useState<'item' | 'custom'>('item');
  const [custom, setCustom] = useState('#8a9bb5');
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!sample.photo) return;
    const i = new Image(); i.onload = () => setImg(i); i.src = sample.photo;
  }, [sample.photo]);

  const seasonId = target?.id ?? PRIMARY_SEASON;
  // every candidate colour is re-checked against the season; failures are dropped so picks are regenerated from the ones that pass
  const check = useMemo(() => verifyPalette(SEASON_BY_ID[seasonId].palette.map(([name, hex]) => ({ name, hex })), seasonId), [seasonId]);
  const spec = SEASON_SPECS[seasonId];
  // optical material / fabric finish: part of the strict pipeline (runs after chroma stripping, before the sRGB clamp)
  const material = useMemo(() => (strict && materialOn ? materialFor(seasonId, finish) : null), [strict, materialOn, seasonId, finish]);
  const plan = useMemo(() => seasonMaterials(seasonId), [seasonId]);
  const gated = useMemo(() => gatePalette(spec, check.verified), [spec, check]);
  const palette: Swatch[] = strict ? gated.passed : check.verified;
  const verdictOf = useMemo(() => new Map(check.verified.map((v) => [v.hex.toLowerCase(), v.verdict])), [check]);
  const seasonLabel = SEASON_BY_ID[seasonId].name;
  const anchor = anchorMode === 'item' ? sample.hex : custom;
  const nEff = Math.min(n, palette.length);
  const picks = useMemo(() => pickColours(palette, nEff, anchor, variety, seed), [palette, nEff, anchor, variety, seed]);
  const aspect = mode === 'recolour' && img ? img.naturalWidth / img.naturalHeight : 1;
  const ordered = useMemo(() => (strict ? sortGarments(picks, sortBy, spec, subject) : picks), [strict, picks, sortBy, spec, subject]);
  const tiles: { hex: string; label: string; orig?: boolean; season?: string; badge?: string; tip?: string }[] = useMemo(() => [
    ...(original ? [{ hex: sample.hex, label: 'Original', orig: true }] : []),
    ...ordered.map((p) => {
      const sc = strict ? scoreHex(spec, p.hex, subject) : null;
      return { hex: p.hex, label: p.name, season: strict ? `${seasonLabel} · Strict OKLCH gates passed` : `${seasonLabel} · ${verdictOf.get(p.hex.toLowerCase()) === 'fit' ? 'Fit' : 'Close'}`,
        badge: sc ? `${sc.total}%${material ? ` • ${material.shortLabel}` : ''}` : undefined, tip: sc ? `${p.name} ${p.hex} — ${sc.total}% match\nSeason Purity ${sc.purity}%\nContrast Match ${sc.contrast}%\nChroma Harmony ${sc.chroma}%${sc.note ? `\n(${sc.note})` : ''}${material ? `\nFinish: ${material.label} (roughness ${material.specularRoughness.toFixed(2)}, specular ${material.specularAmplitude.toFixed(2)})` : ''}` : undefined };
    }),
  ], [original, ordered, sample.hex, seasonLabel, verdictOf, strict, spec, subject, material]);
  const columns = cols || autoColumns(tiles.length, aspect);

  // on-device person/clothes segmentation of the whole photo (once per photo); falls back to colour-only masking
  const [seg, setSeg] = useState<{ w: number; h: number; data: Uint8Array } | null>(null);
  useEffect(() => {
    setSeg(null);
    if (mode !== 'recolour' || !img) return;
    let dead = false;
    const k = Math.min(1, 768 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d')!.drawImage(img, 0, 0, w, h);
    segmentLabels(cv).then((d) => { if (!dead && d) setSeg({ w, h, data: d }); });
    return () => { dead = true; };
  }, [img, mode]);

  // who the ranking is for: a saved person's photo points, else the photo's own face/hair segmentation, else season-only scoring
  useEffect(() => {
    setSubject(null);
    if (!strict) return;
    const person = target?.person ? people.find((p) => p.name === target.person) : undefined;
    if (person) {
      const i = new Image();
      i.onload = () => setSubject(subjectFromPoints(i, person.width || i.naturalWidth, person.height || i.naturalHeight, person.points as never));
      i.src = person.photo;
    } else if (img && seg) {
      const cv = document.createElement('canvas'); cv.width = seg.w; cv.height = seg.h; const cx = cv.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings)!;
      cx.drawImage(img, 0, 0, seg.w, seg.h); setSubject(subjectFromLabels(cx.getImageData(0, 0, seg.w, seg.h), seg.data));
    }
  }, [strict, target, people, img, seg]);

  useEffect(() => {
    const c = canvasRef.current; if (!c) return;
    if (mode === 'recolour' && !img) return;
    const tw = tile, th = Math.round(tile / aspect);
    const rows = Math.ceil(tiles.length / columns), pad = gap;
    const lab = (labels ? 34 : 0) + (showSeason ? 20 : 0);
    c.width = pad + columns * (tw + pad); c.height = pad + rows * (th + lab + pad);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = dark ? '#16181c' : '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);

    // source crop, centred on the pick, shrunk by zoomItem
    let base: ImageData | null = null;
    let prep: ReturnType<typeof prepareRecolour> | null = null;
    if (mode === 'recolour' && img) {
      const pk = sample.pick ?? { x: 0.5, y: 0.5, r: 0.07 };
      const cw = img.naturalWidth / zoomItem, ch = img.naturalHeight / zoomItem;
      const sx = Math.min(img.naturalWidth - cw, Math.max(0, pk.x * img.naturalWidth - cw / 2));
      const sy = Math.min(img.naturalHeight - ch, Math.max(0, pk.y * img.naturalHeight - ch / 2));
      const t = document.createElement('canvas'); t.width = tw; t.height = th;
      const tctx = t.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings)!;
      tctx.drawImage(img, sx, sy, cw, ch, 0, 0, tw, th);
      base = tctx.getImageData(0, 0, tw, th);
      seedPos.current = { x: ((pk.x * img.naturalWidth - sx) / cw), y: ((pk.y * img.naturalHeight - sy) / ch) };
      let tl: Uint8Array | undefined;
      if (seg) {
        tl = new Uint8Array(tw * th);
        for (let yy = 0; yy < th; yy++) { const py = Math.min(seg.h - 1, Math.floor(((sy + (yy / th) * ch) / img.naturalHeight) * seg.h)); for (let xx = 0; xx < tw; xx++) tl[yy * tw + xx] = seg.data[py * seg.w + Math.min(seg.w - 1, Math.floor(((sx + (xx / tw) * cw) / img.naturalWidth) * seg.w))]; }
      }
      prep = prepareRecolour(base, sample.hex, tol, { x: ((pk.x * img.naturalWidth - sx) / cw) * tw, y: ((pk.y * img.naturalHeight - sy) / ch) * th }, tl);
    }
    const strictPrep = strict && prep && base ? prepareStrictRecolour(base, prep.mask) : null;
    // material finish: on the photographed garment, or on a synthetic cloth patch for swatch-only grids
    let matPrep: ReturnType<typeof prepareMaterialRecolour> | null = null;
    if (strict && material) {
      if (base && prep) matPrep = prepareMaterialRecolour(base, prep.mask, material, 1);
      else if (mode === 'swatch') { const cl = syntheticCloth(tw, th); matPrep = prepareMaterialRecolour(cl.image, cl.mask, material, 1); }
    }
    const plain = (hex: string): ImageData => {
      if (strictPrep) return strictPrep.apply(hex).image;
      if (prep) return prep.apply(hex);
      const fl = new ImageData(tw, th), [r, g, b] = [1, 3, 5].map((o) => parseInt(hex.slice(o, o + 2), 16)); for (let k = 0; k < tw * th; k++) fl.data.set([r, g, b, 255], k * 4); return fl;
    };
    const finished = (hex: string): ImageData => (matPrep ? matPrep.apply(hex).image : plain(hex));
    renderRef.current = matPrep ? { plain, finished } : null;
    const cache = new Map<string, ImageData>();
    tiles.forEach((t, i) => {
      const x = pad + (i % columns) * (tw + pad), y = pad + Math.floor(i / columns) * (th + lab + pad);
      if (base) {
        const data = t.orig ? base : (cache.get(t.hex) ?? (() => { const r = finished(t.hex); cache.set(t.hex, r); return r; })());
        ctx.putImageData(data, x, y);
      } else if (matPrep && !t.orig) { ctx.putImageData(finished(t.hex), x, y); } else { ctx.fillStyle = t.hex; ctx.fillRect(x, y, tw, th); }
      if (labels) {
        ctx.fillStyle = dark ? '#e8eaee' : '#1f2328'; ctx.font = `600 ${Math.max(11, Math.round(tw / 20))}px system-ui, sans-serif`; ctx.textBaseline = 'top';
        ctx.fillText(t.label.length > 26 ? t.label.slice(0, 25) + '…' : t.label, x, y + th + 4, tw);
        ctx.fillStyle = dark ? '#9aa0a8' : '#6b7280'; ctx.font = `${Math.max(10, Math.round(tw / 24))}px ui-monospace, monospace`;
        ctx.fillText(t.hex.toUpperCase(), x, y + th + 4 + Math.max(13, Math.round(tw / 18)), tw);
      }
      if (t.badge) {
        const f = Math.max(11, Math.round(tw / 18)); ctx.font = `700 ${f}px system-ui, sans-serif`; ctx.textBaseline = 'middle';
        const bw = ctx.measureText(t.badge).width + 14, bh = f + 8, bx = x + tw - bw - 6, by = y + 6;
        ctx.fillStyle = 'rgba(31,35,40,0.82)'; ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, bh / 2); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.fillText(t.badge, bx + 7, by + bh / 2 + 1);
      }
      if (showSeason && t.season) {
        ctx.fillStyle = dark ? '#c9b8ff' : '#5b3fc4'; ctx.font = `600 ${Math.max(10, Math.round(tw / 22))}px system-ui, sans-serif`; ctx.textBaseline = 'top';
        ctx.fillText(t.season, x, y + th + 4 + (labels ? 34 : 0) - (labels ? 2 : 0), tw);
      }
    });
  }, [tiles, columns, tile, gap, labels, showSeason, dark, mode, img, aspect, tol, zoomItem, sample.hex, sample.pick, seg, strict, material]);

  // before/after loupe: offscreen copies are built once per opened swatch, then cropped at 2x around the pointer
  useEffect(() => {
    cmpOff.current = null;
    if (!compare || !renderRef.current) return;
    const mk = (im: ImageData) => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; c.getContext('2d')!.putImageData(im, 0, 0); return c; };
    cmpOff.current = { a: mk(renderRef.current.plain(compare.hex)), b: mk(renderRef.current.finished(compare.hex)) };
    setCmpFocus({ x: 0.5, y: 0.5 });
  }, [compare]);
  useEffect(() => {
    const off = cmpOff.current; if (!compare || !off) return;
    const draw = (cv: HTMLCanvasElement | null, src: HTMLCanvasElement) => {
      if (!cv) return; cv.width = src.width; cv.height = src.height;
      const cw = src.width / 2, ch = src.height / 2, sx = Math.min(src.width - cw, Math.max(0, cmpFocus.x * src.width - cw / 2)), sy = Math.min(src.height - ch, Math.max(0, cmpFocus.y * src.height - ch / 2));
      const cx = cv.getContext('2d')!; cx.imageSmoothingEnabled = true; cx.drawImage(src, sx, sy, cw, ch, 0, 0, src.width, src.height);
    };
    draw(cmpA.current, off.a); draw(cmpB.current, off.b);
  }, [compare, cmpFocus]);

  const download = () => canvasRef.current?.toBlob((b) => {
    if (!b) return onToast('Could not create the image');
    const a = document.createElement('a'); a.href = URL.createObjectURL(b);
    a.download = `${sample.name.replace(/[^\w-]+/g, '_') || 'colours'}-${seasonId}.png`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, 'image/png');
  const copyHex = async () => { try { await navigator.clipboard.writeText(picks.map((p) => `${p.name} ${p.hex}`).join('\n')); onToast('Colours copied'); } catch { onToast('Copy not available'); } };
  const tw0 = tile, th0 = Math.round(tile / aspect), lab0 = (labels ? 34 : 0) + (showSeason ? 20 : 0);
  const cW = gap + columns * (tw0 + gap), cH = gap + Math.ceil(tiles.length / columns) * (th0 + lab0 + gap);
  const rect = (i: number) => ({ x: gap + (i % columns) * (tw0 + gap), y: gap + Math.floor(i / columns) * (th0 + lab0 + gap) });
  const toggle = (hex: string) => setSelected((s0) => { const n2 = new Set(s0); if (n2.has(hex)) n2.delete(hex); else n2.add(hex); return n2; });
  const saveTiles = async (only: boolean) => {
    const c = canvasRef.current; if (!c) return;
    const chosen = tiles.map((t, i) => ({ t, i })).filter(({ t }) => !t.orig && (!only || selected.has(t.hex)));
    if (!chosen.length) return onToast('Select colours first (click a tile)');
    const items: TileSave[] = chosen.map(({ t, i }) => {
      let photo: string | null = null;
      if (mode === 'recolour') {
        const r = rect(i), tc = document.createElement('canvas'); tc.width = tw0; tc.height = th0;
        tc.getContext('2d')!.drawImage(c, r.x, r.y, tw0, th0, 0, 0, tw0, th0); photo = tc.toDataURL('image/jpeg', 0.88);
      }
      return { hex: t.hex, name: `${sample.name} · ${t.label}`, photo, pick: photo && seedPos.current ? { ...seedPos.current } : undefined, category: sample.category };
    });
    await onSaveTiles(items); setSelected(new Set());
  };
  const who = target?.person ? `${target.person} (${seasonName(seasonId)})` : seasonName(seasonId);

  return (
    <div className="pe" role="dialog" aria-modal="true" aria-label="Season fitting colours">
      <header className="pe__bar">
        <h2 className="pe__title">Season fitting colours · {sample.name}</h2>
        <div className="pe__actions">
          <button className="btn btn--primary btn--sm" onClick={download}>Download PNG</button>
          <button className="btn btn--sm" disabled={!selected.size} onClick={() => saveTiles(true)}>Save selected ({selected.size})</button>
          <button className="btn btn--sm" onClick={() => saveTiles(false)}>Save all</button>
          <button className="btn btn--sm" onClick={copyHex}>Copy colour list</button>
          <button className="btn btn--sm" onClick={() => setSeed((s) => s + 1)}>Shuffle</button>
          <button className="btn btn--sm" onClick={onClose}>Close</button>
        </div>
      </header>
      <div className="pe__body">
        <section className="pe__view pe__view--collage">
          <div className="collage__wrap">
            <canvas ref={canvasRef} className="collage__canvas" aria-label={`Collage of ${tiles.length} colours for ${who}`} />
            {tiles.map((t, i) => t.orig ? null : (() => { const r = rect(i); return (
              <button key={t.hex + i} type="button" className={`collage__sel ${selected.has(t.hex) ? 'is-on' : ''}`} aria-pressed={selected.has(t.hex)} aria-label={`Select ${t.label}`} title={t.tip} onClick={() => toggle(t.hex)}
                style={{ left: `${(r.x / cW) * 100}%`, top: `${(r.y / cH) * 100}%`, width: `${(tw0 / cW) * 100}%`, height: `${(th0 / cH) * 100}%` }} />); })())}
            {material && tiles.map((t, i) => t.orig ? null : (() => { const r = rect(i); return (
              <button key={`cmp-${t.hex}${i}`} type="button" className="collage__cmp" aria-label={`Compare finish on ${t.label}`} title="Before / after finish (2× loupe)" onClick={() => setCompare({ hex: t.hex, label: t.label })}
                style={{ left: `${((r.x + 6) / cW) * 100}%`, top: `${((r.y + 6) / cH) * 100}%` }}>⇄</button>); })())}
          </div>
          <p className="small muted">Click tiles to select them, then “Save selected”, or “Save all”. Saved colours appear in Saved like any other picture.</p>
          <p className="small muted">{picks.length} colours from {who}'s palette ({palette.length} available){mode === 'recolour' ? '. Recolouring finds the connected area around the picker that has the picked colour and shifts only that. Move the picker onto the item you want changed; lower the reach if neighbouring parts change, raise it if the item is only partly changed.' : '.'}</p>
        </section>
        <aside className="pe__side">
          <div className="card">
            <SeasonTargetSelect people={people} value={target} onChange={(t) => setTarget(t ?? { id: PRIMARY_SEASON })} label="Palette from" />
            <div className="seg" role="group" aria-label="Mode">
              <button className={`seg__btn ${mode === 'recolour' ? 'is-on' : ''}`} disabled={!hasPhoto} onClick={() => setMode('recolour')}>Recolour item</button>
              <button className={`seg__btn ${mode === 'swatch' ? 'is-on' : ''}`} onClick={() => setMode('swatch')}>Swatches only</button>
            </div>
            {!hasPhoto && <p className="small muted">This colour has no photo, so only swatches are possible.</p>}
          </div>
          <div className="card">
            <label className="slider"><span className="slider__top"><span>How many colours</span><span className="mono">{nEff}{n > palette.length ? ` (max ${palette.length})` : ''}</span></span>
              <input type="range" min={1} max={48} value={n} onChange={(e) => setN(Number(e.target.value))} /></label>
            <label className="slider"><span className="slider__top"><span>Variety</span><span className="mono">{variety}%</span></span>
              <input type="range" min={0} max={100} value={variety} onChange={(e) => setVariety(Number(e.target.value))} /></label>
            <p className="small muted">Low: only colours closest to the anchor. High: many different colours from the palette.</p>
            <div className="seg" role="group" aria-label="Closest to">
              <button className={`seg__btn ${anchorMode === 'item' ? 'is-on' : ''}`} onClick={() => setAnchorMode('item')}>Close to this item</button>
              <button className={`seg__btn ${anchorMode === 'custom' ? 'is-on' : ''}`} onClick={() => setAnchorMode('custom')}>Close to…</button>
            </div>
            {anchorMode === 'custom' && <label className="field"><span>Colour I prefer</span><input type="color" value={custom} onChange={(e) => setCustom(e.target.value)} /></label>}
            <label className="check"><input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} /> Strict OKLCH engine (season gates, luminance-decoupled recolour, face ranking)</label>
            {strict && (
              <>
                <div className="material">
                  <label className="check"><input type="checkbox" checked={materialOn} onChange={(e) => setMaterialOn(e.target.checked)} /> Optimize Material for Season</label>
                  {materialOn && (
                    <>
                      <label className="field"><span>Finish</span>
                        <select value={finish} onChange={(e) => setFinish(e.target.value as FinishChoice)}>
                          {FINISH_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select></label>
                      <p className="small muted">{finish === 'auto' ? `${seasonLabel} → ${plan.primary.label} (roughness ${plan.primary.specularRoughness.toFixed(2)}). Also suits: ${plan.secondary.map((m) => m.label).join(', ')}.` : finish === 'original' ? 'Keeps the photo’s own fabric look; only colour is changed.' : `${material?.label}: roughness ${material?.specularRoughness.toFixed(2)}. Auto would use ${plan.primary.label} for ${seasonLabel}.`} Hold the pointer over a tile’s ⇄ button to compare before / after.</p>
                    </>
                  )}
                </div>
                <label className="field"><span>Sort</span>
                  <select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortMode)}>
                    <option value="match">Best Match for You</option><option value="light">Light to Dark</option><option value="hue">By Hue</option>
                  </select></label>
                <p className="small muted">{gated.failed.length} of {check.verified.length} {seasonLabel} colours fail the strict gates and are skipped. {subject ? `Ranking uses your skin${subject.hairL != null ? ' and hair' : ''} (${subject.source}).` : 'No face found, so ranking uses the season alone.'}</p>
              </>
            )}
            <label className="check"><input type="checkbox" checked={original} onChange={(e) => setOriginal(e.target.checked)} /> Include the original</label>
          </div>
          <div className="card">
            <label className="field"><span>Columns</span>
              <select value={cols} onChange={(e) => setCols(Number(e.target.value))}>
                <option value={0}>Auto ({autoColumns(tiles.length, aspect)})</option>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((c) => <option key={c} value={c}>{c}</option>)}
              </select></label>
            <label className="slider"><span className="slider__top"><span>Tile size</span><span className="mono">{tile}px</span></span>
              <input type="range" min={120} max={480} step={20} value={tile} onChange={(e) => setTile(Number(e.target.value))} /></label>
            <label className="slider"><span className="slider__top"><span>Gap</span><span className="mono">{gap}px</span></span>
              <input type="range" min={0} max={32} value={gap} onChange={(e) => setGap(Number(e.target.value))} /></label>
            <label className="check"><input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Colour names and HEX</label>
            <label className="check"><input type="checkbox" checked={showSeason} onChange={(e) => setShowSeason(e.target.checked)} /> Colour season (verified)</label>
            {check.rejected.length > 0 && <p className="muted">{check.rejected.length} {seasonLabel} palette colour{check.rejected.length > 1 ? 's' : ''} failed the season check and {check.rejected.length > 1 ? 'were' : 'was'} replaced.</p>}
            <label className="check"><input type="checkbox" checked={dark} onChange={(e) => setDark(e.target.checked)} /> Dark background</label>
          </div>
          {mode === 'recolour' && (
            <div className="card">
              <label className="slider"><span className="slider__top"><span>Zoom on item</span><span className="mono">{zoomItem.toFixed(1)}×</span></span>
                <input type="range" min={1} max={4} step={0.1} value={zoomItem} onChange={(e) => setZoomItem(Number(e.target.value))} /></label>
              <label className="slider"><span className="slider__top"><span>Recolour reach</span><span className="mono">{Math.round(tol * 100)}%</span></span>
                <input type="range" min={0} max={1} step={0.05} value={tol} onChange={(e) => setTol(Number(e.target.value))} /></label>
            </div>
          )}
        </aside>
      </div>
      {compare && material && (
        <div className="cmp" role="dialog" aria-label="Before and after fabric finish" onClick={() => setCompare(null)}>
          <div className="cmp__box" onClick={(e) => e.stopPropagation()}>
            <div className="cmp__bar"><b>{compare.label}</b><span className="muted">{compare.hex.toUpperCase()} · {material.label}</span><button className="btn btn--sm" onClick={() => setCompare(null)}>Close</button></div>
            <div className="cmp__view" style={{ aspectRatio: `${tw0} / ${th0}` }}
              onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); setCmpFocus({ x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height }); }}>
              <canvas ref={cmpA} className="cmp__cv" />
              <canvas ref={cmpB} className="cmp__cv" style={{ clipPath: `inset(0 0 0 ${cmpPos}%)` }} />
              <div className="cmp__handle" style={{ left: `${cmpPos}%` }} />
              <span className="cmp__tag cmp__tag--l">Plain recolour</span><span className="cmp__tag cmp__tag--r">{material.shortLabel}</span>
            </div>
            <input className="cmp__range" type="range" min={0} max={100} value={cmpPos} aria-label="Before / after" onChange={(e) => setCmpPos(Number(e.target.value))} />
            <p className="small muted">2× loupe follows the pointer. Drag the slider to reveal the finished fabric.</p>
          </div>
        </div>
      )}
    </div>
  );
}
