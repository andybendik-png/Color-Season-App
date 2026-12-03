import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SaveSheet, type SaveDraft } from './components/SaveSheet';
import { useCamera } from './hooks/useCamera';
import { CameraView, type CaptureShot, type CurrentSample, SIZE_RADIUS, type SizeKey } from './components/CameraView';
import { ColourResult } from './components/ColourResult';
import { SeasonRanking } from './components/SeasonRanking';
import { listShop, putShop, type ShopProduct } from './storage/shopStore';
import { ColourHistory } from './components/ColourHistory';
import type { TargetChoice } from './components/SeasonTargetSelect';
import type { GalleryView } from './components/ColourHistory';
import { imageFileToDataUrl } from './engine/sampleFields';
import { HexAnalyser } from './components/HexAnalyser';
import { useFaceSession } from './hooks/useFaceSession';
import { DEFAULT_PROFILE, type FaceProfile } from './engine/faceStyling';
import { cloudConfigured, pushAnalysis, pushProfile, pushSample, removeAnalysis, removeProfile as removeCloudProfile, removeSample, watchUser, type CloudUser } from './cloud/cloud';
import { syncAll } from './cloud/sync';
import { deleteAnalysis, listAnalyses, putAnalysis, type SavedAnalysis } from './storage/analyses';
import { applyCorrection, IDENTITY_CORRECTION, type CorrectionSettings } from './engine/colourCorrection';
import { describeHex, srgbToHex, hexToSrgb } from './engine/colourConversion';
import { analyseColour, analyseHex, simpleVerdict } from './engine/seasonalMatching';
import type { OutfitSeason } from './engine/outfitSeason';
import { deleteProfile, listProfiles, newProfile, saveProfile, type CalibrationProfile, type LightingKind } from './storage/calibrationProfiles';
import { deleteSample, exportAll, importAll, listSamples, putSample, type ItemCategory, type PhotoPick, type SavedSample } from './storage/colourHistory';
import { getSetting, setSetting, uid } from './storage/database';
import { Home, DEFAULT_NAV, sanitiseNav } from './components/Home';
import type { CatalogueItem } from './catalogue/catalogue';
import { buildAnalysis } from './catalogue/analyse';
import { patchCatalogueItem } from './storage/catalogueStore';

// Heavy screens load on first use, so the first paint only ships the scanner.
const CatalogueTab = lazy(() => import('./components/CatalogueTab').then((m) => ({ default: m.CatalogueTab })));
const ShopTab = lazy(() => import('./components/ShopTab').then((m) => ({ default: m.ShopTab })));
const ColourComparison = lazy(() => import('./components/ColourComparison').then((m) => ({ default: m.ColourComparison })));
const PhotoEditor = lazy(() => import('./components/PhotoEditor').then((m) => ({ default: m.PhotoEditor })));
const ColourCollage = lazy(() => import('./components/ColourCollage').then((m) => ({ default: m.ColourCollage })));
const InfoPanel = lazy(() => import('./components/InfoPanel').then((m) => ({ default: m.InfoPanel })));
const TryOnStudio = lazy(() => import('./components/TryOnStudio').then((m) => ({ default: m.TryOnStudio })));
const SelfieStudio = lazy(() => import('./components/SelfieStudio').then((m) => ({ default: m.SelfieStudio })));
const FaceStudio = lazy(() => import('./components/FaceStudio').then((m) => ({ default: m.FaceStudio })));
const AccountPanel = lazy(() => import('./components/AccountPanel').then((m) => ({ default: m.AccountPanel })));
const CalibrationPanel = lazy(() => import('./components/CalibrationPanel').then((m) => ({ default: m.CalibrationPanel })));

// Home is always in the navigation; the other items are chosen by the user on Home (persisted in settings 'navItems'). Related tools live as segments inside a tab.
type Tab = 'home' | 'scan' | 'colour' | 'face' | 'saved' | 'catalogue' | 'tryon' | 'info';
type ScanMode = 'camera' | 'hex' | 'calibrate';
type SavedMode = 'colours' | 'compare' | 'shop';
export const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'home', label: 'Home', icon: '⌂' }, { id: 'scan', label: 'Scan', icon: '◎' }, { id: 'colour', label: 'My colours', icon: '◐' }, { id: 'face', label: 'Face', icon: '☺' },
  { id: 'saved', label: 'Saved', icon: '▦' }, { id: 'catalogue', label: 'Catalogue', icon: '♡' }, { id: 'tryon', label: 'Try-On', icon: '✦' }, { id: 'info', label: 'Guide', icon: 'i' },
];

export default function App() {
  const camera = useCamera();
  const [tab, setTab] = useState<Tab>('home');
  const [scanMode, setScanMode] = useState<ScanMode>('camera');
  const [savedMode, setSavedMode] = useState<SavedMode>('colours');
  const [faceProfile, setFaceProfile] = useState<FaceProfile>(DEFAULT_PROFILE);
  const [radius, setRadius] = useState<number>(SIZE_RADIUS.M);
  const [current, setCurrent] = useState<CurrentSample | null>(null);
  const [basis, setBasis] = useState<'corrected' | 'raw'>('corrected');
  const [profiles, setProfiles] = useState<CalibrationProfile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState<CorrectionSettings>({ ...IDENTITY_CORRECTION });
  const [samples, setSamples] = useState<SavedSample[]>([]);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [storageOk, setStorageOk] = useState(true);
  const [hexSeed, setHexSeed] = useState('#8E9196');
  const captureRef = useRef<(() => CaptureShot | null) | null>(null);
  const [shopRev, setShopRev] = useState(0);
  const [catRev, setCatRev] = useState(0);
  /** The Catalogue item currently open in the colour analysis (Scan → HEX), so its verdict can be saved back to it. */
  const [analysing, setAnalysing] = useState<CatalogueItem | null>(null);
  const [editor, setEditor] = useState<{ sample: SavedSample | null; photo: string; pick?: { x: number; y: number }; shopId?: string } | null>(null);
  const [pending, setPending] = useState<{ draft: SaveDraft; rawHex: string; correctedHex: string; used: 'corrected' | 'raw'; source: SavedSample['source']; stability?: string; profile: CalibrationProfile | null; camera?: 'rear' | 'front'; pick?: PhotoPick } | null>(null);
  const [defaultTarget, setDefaultTarget] = useState<TargetChoice | null>(null);
  const [galleryView, setGalleryView] = useState<GalleryView>('list');
  const [collage, setCollage] = useState<SavedSample | null>(null);
  const [lastCategory, setLastCategory] = useState<ItemCategory | null>(null);
  const [analyses, setAnalyses] = useState<SavedAnalysis[]>([]);
  const [user, setUser] = useState<CloudUser | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(null);
  // Fire-and-forget cloud write when signed in; failures are reported but never block local saves.
  const cloud = useCallback((fn: () => Promise<unknown>) => { if (user) fn().catch(() => setToast('Saved on this device; cloud sync failed. Use Sync now in Account.')); }, [user]);

  const say = useCallback((m: string) => { setToast(m); window.setTimeout(() => setToast((t) => (t === m ? null : t)), 2400); }, []);

  useEffect(() => {
    (async () => {
      try {
        const [p, s, an] = await Promise.all([listProfiles(), listSamples(), listAnalyses()]);
        setProfiles(p); setSamples(s); setAnalyses(an);
        const a = await getSetting<string | null>('activeProfile', null);
        const pr = p.find((x) => x.id === a);
        if (pr) { setActiveId(pr.id); setDraft({ ...pr.settings }); }
        setBasis(await getSetting('basis', 'corrected'));
        { const r = await getSetting<number | null>('radiusPx', null); setRadius(r ?? SIZE_RADIUS[await getSetting<SizeKey>('size', 'M')]); }
        setLastCategory(await getSetting<ItemCategory | null>('lastCategory', null));
        setDefaultTarget(await getSetting<TargetChoice | null>('defaultTarget', null));
        setGalleryView(await getSetting<GalleryView>('galleryView', 'list'));
        setFaceProfile({ ...DEFAULT_PROFILE, ...(await getSetting<Partial<FaceProfile>>('faceProfile', {})) });
      } catch { setStorageOk(false); }
    })();
  }, []);

  const persistAnalysis = useCallback(async (a: SavedAnalysis) => {
    await putAnalysis(a); setAnalyses((x) => [a, ...x.filter((y) => y.id !== a.id)]); cloud(() => pushAnalysis(a));
  }, [cloud]);
  const face = useFaceSession(faceProfile, analyses, persistAnalysis);
  const dropAnalysis = async (id: string) => { await deleteAnalysis(id); setAnalyses((x) => x.filter((y) => y.id !== id)); cloud(() => removeAnalysis(id)); };

  const doSync = useCallback(async () => {
    setSyncing(true);
    try {
      const r = await syncAll();
      const [p, sm, an] = await Promise.all([listProfiles(), listSamples(), listAnalyses()]);
      setProfiles(p); setSamples(sm); setAnalyses(an);
      setLastSync(new Date().toLocaleTimeString(undefined, { timeStyle: 'short' }));
      if (r.pulled || r.pushed) say(`Synced: ${r.pulled} down, ${r.pushed} up`);
    } catch { say('Sync failed. Check your connection.'); }
    finally { setSyncing(false); }
  }, [say]);

  useEffect(() => {
    let off: (() => void) | undefined;
    watchUser((u) => setUser(u)).then((f) => { off = f; }).catch(() => undefined);
    return () => off?.();
  }, []);
  useEffect(() => { if (user) doSync(); }, [user, doSync]);

  const active = profiles.find((p) => p.id === activeId) ?? null;
  // On the Calibrate tab the draft is previewed; elsewhere the saved active profile applies.
  const calibrating = tab === 'scan' && scanMode === 'calibrate';
  const settings = calibrating ? draft : active?.settings ?? IDENTITY_CORRECTION;

  const onSample = useCallback((s: CurrentSample) => {
    setCurrent((prev) => (prev && prev.source === s.source && srgbToHex(prev.srgb) === srgbToHex(s.srgb) && prev.stability === s.stability ? prev : s));
  }, []);

  const [outfit, setOutfit] = useState<OutfitSeason | null>(null);
  const outfitLighting = useMemo(() => ({ settings: basis === 'corrected' ? settings : null, auto: basis === 'corrected' }), [basis, settings]);

  const measured = useMemo(() => {
    if (!current) return null;
    const rawHex = srgbToHex(current.srgb);
    const corr = applyCorrection(hexToSrgb(rawHex), settings);
    const correctedHex = srgbToHex(corr.srgb);
    const usedHex = basis === 'raw' ? rawHex : correctedHex;
    return { rawHex, correctedHex, usedHex, clipped: corr.clipped && basis === 'corrected', analysis: analyseColour(describeHex(usedHex)) };
  }, [current, settings, basis]);

  const seasonChip = useMemo(() => {
    if (!measured) return null;
    const v = simpleVerdict(measured.analysis);
    const n = measured.analysis.primary.result.season.name;
    if (v.level === 'fit') return { text: `FIT · it’s ${n}`, tone: 'ok' as const };
    if (v.level === 'close') return { text: `CLOSE · it’s ${v.best}`, tone: 'warn' as const };
    return { text: `NOT A FIT · it’s ${v.best}`, tone: 'bad' as const };
  }, [measured]);

  const copy = useCallback(async (hex: string) => {
    try { await navigator.clipboard.writeText(hex); say(`Copied ${hex}`); } catch { say(`HEX: ${hex}`); }
  }, [say]);

  const saveFrom = useCallback(async (rawHex: string, correctedHex: string, used: 'corrected' | 'raw', source: SavedSample['source'], stability?: string, profile?: CalibrationProfile | null,
    extra: { name?: string; photo?: string | null; category?: ItemCategory | null; notes?: string; camera?: 'rear' | 'front'; pick?: PhotoPick } = {}) => {
    const hex = used === 'raw' ? rawHex : correctedHex;
    const a = analyseHex(hex);
    const d = a.colour;
    const s: SavedSample = {
      id: uid(), createdAt: Date.now(), updatedAt: Date.now(), name: extra.name || `Near ${a.closestOverall.ref.name}`, source, basis: used, rawHex, correctedHex, hex,
      rgb: d.rgb, lab: d.lab, oklch: d.oklch, softSummerMatch: a.primary.result.match, softSummerIndex: a.primary.result.similarityIndex,
      clothing: a.primary.clothing, bestSeason: a.best.season.id, bestSeasonName: a.best.season.name, stability,
      profile: used === 'corrected' && profile ? { id: profile.id, name: profile.name, lighting: profile.lighting, settings: { ...profile.settings } } : null,
      inPalette: /Strong|Good/.test(a.primary.result.match),
      ...(extra.photo ? { photo: extra.photo } : {}), ...(extra.category ? { category: extra.category } : {}),
      ...(extra.photo && extra.pick ? { pick: extra.pick } : {}), ...(extra.notes ? { notes: extra.notes } : {}), ...(extra.camera ? { camera: extra.camera } : {}),
    };
    try { await putSample(s); setSamples((x) => [s, ...x]); say('Saved to Colours'); cloud(() => pushSample(s)); } catch { say('Could not save — storage unavailable'); }
  }, [say, cloud]);

  const savedIds = useMemo(() => new Set(samples.map((x) => x.id)), [samples]);
  /** Save several shop items to Colours at once; returns shop id → new colour id. */
  const saveShopMany = async (ps: ShopProduct[]): Promise<Record<string, string>> => {
    const out: Record<string, string> = {}; const made: SavedSample[] = [];
    for (const p of ps) {
      const a = analyseHex(p.hex), d = a.colour, now = Date.now();
      const m = { id: uid(), createdAt: now, updatedAt: now, name: p.title, source: 'picker', basis: 'raw', rawHex: p.hex, correctedHex: p.hex, hex: p.hex, rgb: d.rgb, lab: d.lab, oklch: d.oklch,
        softSummerMatch: a.primary.result.match, softSummerIndex: a.primary.result.similarityIndex, clothing: a.primary.clothing, bestSeason: a.best.season.id, bestSeasonName: a.best.season.name,
        profile: null, inPalette: /Strong|Good/.test(a.primary.result.match), photo: p.img, ...(p.pick ? { pick: p.pick } : {}),
        notes: [p.store, p.price, p.link].filter(Boolean).join(' · ') } as SavedSample;
      try { await putSample(m); made.push(m); out[p.id] = m.id; cloud(() => pushSample(m)); } catch { /* skip */ }
    }
    setSamples((x) => [...[...made].reverse(), ...x]);
    say(made.length === ps.length ? `Saved ${made.length} to Colours` : `Saved ${made.length} of ${ps.length} — storage problem`);
    return out;
  };
  const openSaveSheet = (rawHex: string, correctedHex: string, used: 'corrected' | 'raw', source: SavedSample['source'], stability: string | undefined, profile: CalibrationProfile | null, photo: string | null, camera?: 'rear' | 'front', pick?: PhotoPick) => {
    const hex = used === 'raw' ? rawHex : correctedHex;
    const a = analyseHex(hex);
    setPending({ draft: { hex, verdict: `${a.primary.result.match} · ${a.primary.clothing}`, photo, pick, name: `Near ${a.closestOverall.ref.name}` }, rawHex, correctedHex, used, source, stability, profile, camera, pick });
  };
  const saveCurrent = () => {
    if (!measured || !current) return;
    const live = camera.state === 'live';
    let shot: CaptureShot | null = null;
    try { shot = live ? captureRef.current?.() ?? null : null; } catch { shot = null; }
    openSaveSheet(measured.rawHex, measured.correctedHex, basis, current.source === 'picker' ? 'picker' : 'camera', current.stability, active, shot?.photo ?? null,
      live ? (camera.facing === 'user' ? 'front' : 'rear') : undefined, shot?.pick);
  };

  const changeDefaultTarget = (t: TargetChoice | null) => { setDefaultTarget(t); setSetting('defaultTarget', t); };
  const updateSample = async (s0: SavedSample) => { const s = { ...s0, updatedAt: Date.now() }; await putSample(s); setSamples((x) => x.map((y) => (y.id === s.id ? s : y))); cloud(() => pushSample(s)); };
  const dropSample = async (id: string) => { await deleteSample(id); setSamples((x) => x.filter((y) => y.id !== id)); setCompareIds((c) => c.filter((y) => y !== id)); cloud(() => removeSample(id)); };
  const toggleCompare = (id: string) => setCompareIds((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  const activate = (id: string | null) => {
    setActiveId(id); setSetting('activeProfile', id);
    const p = profiles.find((x) => x.id === id);
    setDraft({ ...(p?.settings ?? IDENTITY_CORRECTION) });
  };
  const persistProfile = async (p: CalibrationProfile) => {
    await saveProfile(p);
    setProfiles((x) => x.map((y) => (y.id === p.id ? { ...p, updatedAt: Date.now() } : y)));
    cloud(() => pushProfile({ ...p, updatedAt: Date.now() }));
    if (p.id === activeId) setDraft({ ...p.settings });
    say('Profile saved');
  };
  const createProfile = async (name: string, lighting: LightingKind, s: CorrectionSettings) => {
    const p = newProfile(name, lighting, s);
    await saveProfile(p);
    setProfiles((x) => [...x, p]);
    cloud(() => pushProfile(p));
    setActiveId(p.id); setSetting('activeProfile', p.id); setDraft({ ...p.settings });
    say(`Profile “${name}” saved and applied`);
  };
  const removeProfile = async (id: string) => {
    await deleteProfile(id);
    setProfiles((x) => x.filter((y) => y.id !== id));
    cloud(() => removeCloudProfile(id));
    if (activeId === id) activate(null);
  };

  const doExport = async () => {
    const data = await exportAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `soft-summer-scanner-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const doImport = async (file: File) => {
    try {
      const json = JSON.parse(await file.text());
      const r = await importAll(json, false);
      setSamples(await listSamples()); setProfiles(await listProfiles());
      if (user) doSync();
      say(`Imported ${r.samples} colours, ${r.profiles} profiles`);
    } catch (e) { say(e instanceof Error ? e.message : 'Import failed'); }
  };

  const [navItems, setNavItems] = useState<string[]>(DEFAULT_NAV);
  useEffect(() => { void getSetting<string[]>('navItems', DEFAULT_NAV).then((v) => setNavItems(sanitiseNav(v))); }, []);
  const updateNav = (n: string[]) => { const v = sanitiseNav(n); setNavItems(v); void setSetting('navItems', v); };
  const goTab = (t: Tab) => { setTab(t); window.scrollTo({ top: 0 }); };
  const openHex = (hex: string) => { setAnalysing(null); setHexSeed(hex); setScanMode('hex'); goTab('scan'); };
  const useInAnalysis = (item: CatalogueItem) => { setHexSeed(item.hex); setScanMode('hex'); goTab('scan'); setAnalysing(item); };
  const saveAnalysisToCatalogue = async (hex: string) => {
    if (!analysing) return;
    const a = buildAnalysis(hex);
    const r = await patchCatalogueItem(analysing.id, { analysisResult: a, softSummerScore: a.softSummerScore });
    if (r.ok) { setAnalysing(r.item); setCatRev((x) => x + 1); say(`Saved to “${r.item.title}”: ${a.verdict}, score ${a.softSummerScore}`); } else say(r.errors[0]);
  };
  const openSample = (s: SavedSample) => openHex(s.hex);
  const openPhotoFile = useCallback(async (f: File | null | undefined) => {
    if (!f || !f.type.startsWith('image/')) return;
    try { setEditor({ sample: null, photo: await imageFileToDataUrl(f) }); } catch { say('Could not read that image'); }
  }, [say]);
  const openSavedItem = (s: SavedSample) => (s.photo ? setEditor({ sample: s, photo: s.photo }) : openHex(s.hex));
  const startCamera = () => { setScanMode('camera'); goTab('scan'); if (camera.state !== 'live') void camera.start('environment'); };
  // Paste (Ctrl/Cmd+V) or drop an image anywhere to read its garments.
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const img = (dt: DataTransfer | null) => Array.from(dt?.files ?? []).find((f) => f.type.startsWith('image/'));
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const f = img(e.clipboardData); if (f) { e.preventDefault(); void openPhotoFile(f); }
    };
    const onOver = (e: DragEvent) => { if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) { e.preventDefault(); setDragging(true); } };
    const onLeave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const onDrop = (e: DragEvent) => { setDragging(false); const f = img(e.dataTransfer); if (f) { e.preventDefault(); void openPhotoFile(f); } };
    window.addEventListener('paste', onPaste); window.addEventListener('dragover', onOver); window.addEventListener('dragleave', onLeave); window.addEventListener('drop', onDrop);
    return () => { window.removeEventListener('paste', onPaste); window.removeEventListener('dragover', onOver); window.removeEventListener('dragleave', onLeave); window.removeEventListener('drop', onDrop); };
  }, [openPhotoFile]);

  const modeSeg = (
    <div className="seg seg--mode" role="group" aria-label="Saved view">
            <button className={`seg__btn ${savedMode === 'colours' ? 'is-on' : ''}`} onClick={() => setSavedMode('colours')}>Colours</button>
            <button className={`seg__btn ${savedMode === 'compare' ? 'is-on' : ''}`} onClick={() => setSavedMode('compare')}>Compare{compareIds.length ? ` (${compareIds.length})` : ''}</button>
            <button className={`seg__btn ${savedMode === 'shop' ? 'is-on' : ''}`} onClick={() => setSavedMode('shop')}>Shop</button>
          </div>
  );
  return (
    <div className="app">
      <header className="appbar">
        <h1 className="appbar__title">Soft Summer <span>Scanner</span></h1>
        <div className="appbar__right">
          {active && !calibrating && <span className="appbar__profile" title="Active calibration profile">{active.name}</span>}
          {cloudConfigured() && <button className="appbar__acct" onClick={() => setAccountOpen(true)} aria-label="Account">{user ? (user.email?.[0] ?? '•').toUpperCase() : 'Sign in'}</button>}
          {!cloudConfigured() && <button className="appbar__acct appbar__acct--off" onClick={() => setAccountOpen(true)} aria-label="Account">Account</button>}
        </div>
      </header>
      {!storageOk && <p className="banner">Local storage is unavailable (private browsing?). Samples and profiles will not be kept.</p>}

      <main className={`main ${(tab === 'saved' && savedMode !== 'compare') || tab === 'catalogue' ? 'main--wide' : ''}`}>
        {tab === 'home' && <Home nav={navItems} onNav={updateNav} onOpen={(t) => goTab(t as Tab)} recent={samples} onCamera={startCamera} onPhoto={openPhotoFile} onHex={openHex} onItem={openSavedItem} />}
        <Suspense fallback={<p className="small muted center">Loading…</p>}>
        {tab === 'scan' && (
          <div className="seg seg--top" role="group" aria-label="Scan mode">
            <button className={`seg__btn ${scanMode === 'camera' ? 'is-on' : ''}`} onClick={() => setScanMode('camera')}>Camera</button>
            <button className={`seg__btn ${scanMode === 'hex' ? 'is-on' : ''}`} onClick={() => setScanMode('hex')}>HEX code</button>
            <button className={`seg__btn ${scanMode === 'calibrate' ? 'is-on' : ''}`} onClick={() => setScanMode('calibrate')}>Calibrate</button>
            <label className="seg__btn">Photo<input type="file" accept="image/*" hidden onChange={(e) => { void openPhotoFile(e.target.files?.[0]); e.target.value = ''; }} /></label>
          </div>
        )}
        {tab === 'scan' && scanMode === 'camera' && (
          <>
            <CameraView camera={camera} onSample={onSample} onOutfit={setOutfit} outfitLighting={outfitLighting} radius={radius} onRadius={(r) => { setRadius(r); setSetting('radiusPx', r); }} previewHex={measured?.usedHex} seasonChip={seasonChip} captureRef={captureRef} onCapture={saveCurrent} captureDisabled={!measured} onPhoto={openPhotoFile} />
            {measured ? (
              <>
                <ColourResult analysis={measured.analysis} rawHex={measured.rawHex} correctedHex={measured.correctedHex} basis={basis}
                  onBasis={(b) => { setBasis(b); setSetting('basis', b); }} profileName={active?.name ?? null}
                  stability={current?.source === 'camera' ? current.stability : undefined} onSave={saveCurrent} saveLabel={camera.state === 'live' ? 'Capture & save' : 'Save colour'} onCopy={copy} clipped={measured.clipped} outfit={outfit} />
                <SeasonRanking analysis={measured.analysis} />
              </>
            ) : camera.state === 'live' ? <p className="small muted center">Reading colour…</p> : null}
          </>
        )}
        {tab === 'colour' && <SelfieStudio session={face} saved={analyses} signedIn={!!user} onDelete={dropAnalysis} onSaved={() => say('Analysis saved')} />}
        {tab === 'face' && <FaceStudio session={face} saved={analyses} signedIn={!!user} onDelete={dropAnalysis} onSaved={() => say('Analysis saved')}
          profile={faceProfile} onProfile={(p) => { setFaceProfile(p); setSetting('faceProfile', p); }} />}
        {tab === 'scan' && scanMode === 'hex' && <HexAnalyser key={hexSeed} initial={hexSeed} onCopy={copy} onSave={(hex) => openSaveSheet(hex, hex, 'raw', 'manual', undefined, null, null)} catalogue={analysing ? { item: analysing, onSave: (hex) => void saveAnalysisToCatalogue(hex), onClose: () => setAnalysing(null) } : undefined} />}
        {tab === 'catalogue' && <Suspense fallback={null}><CatalogueTab rev={catRev} onToast={say} onUseInAnalysis={useInAnalysis} /></Suspense>}
        {tab === 'saved' && savedMode === 'colours' && (
          <ColourHistory samples={samples} compareIds={compareIds} onToggleCompare={toggleCompare} onUpdate={updateSample} onDelete={dropSample}
            onCopy={copy} onOpen={openSample} onExport={doExport} onImport={doImport}
            lead={modeSeg} onToast={say} people={analyses} defaultTarget={defaultTarget} onDefaultTarget={changeDefaultTarget}
            view={galleryView} onView={(v) => { setGalleryView(v); setSetting('galleryView', v); }} onGenerate={setCollage}
            onEditPhoto={(s) => s.photo && setEditor({ sample: s, photo: s.photo })}
            onUploadPhoto={openPhotoFile} />
        )}
        {tab === 'saved' && savedMode === 'shop' && <ShopTab rev={shopRev} lead={modeSeg} onToast={say} onAdjust={(p) => setEditor({ sample: null, photo: p.img, pick: p.pick, shopId: p.id })} onSaveColour={(p) => openSaveSheet(p.hex, p.hex, 'raw', 'manual', undefined, null, p.img)} savedIds={savedIds} onSaveMany={saveShopMany} />}
        {tab === 'saved' && savedMode === 'compare' && <div className="savedbar">{modeSeg}</div>}
        {tab === 'saved' && savedMode === 'compare' && <ColourComparison samples={samples} compareIds={compareIds} onToggle={toggleCompare} onClear={() => setCompareIds([])} />}
        {tab === 'scan' && scanMode === 'calibrate' && (
          <>
            <CameraView camera={camera} onSample={onSample} radius={radius} onRadius={setRadius} compact previewHex={measured?.correctedHex} seasonChip={seasonChip} />
            <CalibrationPanel sampleSrgb={current?.srgb ?? null} profiles={profiles} activeId={activeId} onActivate={activate}
              onSaveProfile={persistProfile} onCreateProfile={createProfile} onDeleteProfile={removeProfile} draft={draft} setDraft={setDraft} />
          </>
        )}
        {tab === 'tryon' && <TryOnStudio />}
        {tab === 'info' && <InfoPanel onAnalyse={openHex} />}
        </Suspense>
      </main>
      {dragging && <div className="dropzone" aria-hidden><span>Drop a photo to read its colours</span></div>}

      {toast && <div className="toast" role="status">{toast}</div>}
      {pending && (
        <SaveSheet draft={pending.draft} lastCategory={lastCategory} onCancel={() => setPending(null)}
          onSave={(v) => {
            const p = pending;
            setPending(null);
            if (v.category) { setLastCategory(v.category); setSetting('lastCategory', v.category); }
            saveFrom(p.rawHex, p.correctedHex, p.used, p.source, p.stability, p.profile,
              { name: v.name, photo: v.includePhoto ? p.draft.photo : null, category: v.category, notes: v.notes, camera: p.camera, pick: p.pick });
          }} />
      )}
      <Suspense fallback={null}>
      {editor && (
        <PhotoEditor people={analyses} sample={editor.sample} photo={editor.photo} initialPick={editor.pick} profiles={profiles} activeId={activeId}
          defaultTarget={defaultTarget} onDefaultTarget={(t) => { changeDefaultTarget(t); say('Default saved'); }} onClose={() => setEditor(null)}
          onSave={async (v) => {
            if (v.id) { try { await updateSample(v); say('Saved'); return { ...v }; } catch { say('Could not save'); return null; } }
            const s = { ...v, id: uid(), createdAt: Date.now() };
            if (editor.shopId) {
              // The shop card follows the colour you placed: re-judge it and move its picker.
              try {
                const it = (await listShop()).find((x) => x.id === editor.shopId);
                if (it) {
                  const a = analyseHex(v.hex), vd = simpleVerdict(a);
                  await putShop({ ...it, savedId: s.id, hex: v.hex, level: vd.level, best: vd.best, index: a.primary.result.similarityIndex, ...(v.photoOrig || !v.pick ? {} : { pick: { x: v.pick.x, y: v.pick.y } }) });
                  setShopRev((n) => n + 1);
                }
              } catch { /* card keeps its old colour */ }
            }
            try { await putSample(s); setSamples((x) => [s, ...x]); say('Saved to Colours'); cloud(() => pushSample(s)); return s; } catch { say('Could not save — storage unavailable'); return null; }
          }} />
      )}
      {collage && <ColourCollage sample={collage} people={analyses} defaultTarget={defaultTarget} onClose={() => setCollage(null)} onToast={say}
        onSaveTiles={async (items) => {
          const made: SavedSample[] = items.map((it) => {
            const a = analyseHex(it.hex), d = a.colour, now = Date.now();
            return { id: uid(), createdAt: now, updatedAt: now, name: it.name, source: 'picker', basis: 'raw', rawHex: it.hex, correctedHex: it.hex, hex: it.hex, rgb: d.rgb, lab: d.lab, oklch: d.oklch,
              softSummerMatch: a.primary.result.match, softSummerIndex: a.primary.result.similarityIndex, clothing: a.primary.clothing, bestSeason: a.best.season.id, bestSeasonName: a.best.season.name,
              profile: null, inPalette: /Strong|Good/.test(a.primary.result.match), ...(it.photo ? { photo: it.photo } : {}), ...(it.photo && it.pick ? { pick: it.pick } : {}), ...(it.category ? { category: it.category } : {}) } as SavedSample;
          });
          try { for (const m of made) { await putSample(m); cloud(() => pushSample(m)); } setSamples((x) => [...made.reverse(), ...x]); say(`Saved ${made.length} ${made.length === 1 ? 'colour' : 'colours'}`); } catch { say('Could not save — storage unavailable'); }
        }} />}
      {accountOpen && <AccountPanel user={user} syncing={syncing} lastSync={lastSync} onSync={doSync} onClose={() => setAccountOpen(false)} />}
      </Suspense>

      <nav className="tabbar" aria-label="Sections">
        {TABS.filter((t) => t.id === 'home' || navItems.includes(t.id)).map((t) => (
          <button key={t.id} className={`tabbar__btn ${tab === t.id ? 'is-on' : ''}`} onClick={() => goTab(t.id)} aria-current={tab === t.id ? 'page' : undefined}>
            <span className="tabbar__icon" aria-hidden>{t.icon}</span>
            <span>{t.label}</span>
            {t.id === 'saved' && compareIds.length > 0 && <span className="tabbar__badge">{compareIds.length}</span>}
          </button>
        ))}
      </nav>
    </div>
  );
}
