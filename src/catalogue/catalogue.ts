/**
 * Catalogue: wish-list / shopping items, shared between manual entry and the Grok shopping bot.
 * Pure logic only (no DOM, no IndexedDB): validation, URL de-duplication, filtering and colour-similarity ranking.
 * The Python service in worker/catalogue.py implements the same field names and rules.
 */
import { hexToSrgb, isValidHex, linearRgbToXyz, normaliseHex, srgbToLinear, xyzToLab, type Lab } from '../engine/colourConversion';
import { deltaE2000 } from '../engine/deltaE';

export const CATEGORIES = ['shirt', 'sweater', 'trousers', 'jacket', 'shoes', 'accessory', 'other'] as const;
export type CatalogueCategory = (typeof CATEGORIES)[number];
export const SOURCES = ['grok_bot', 'manual'] as const;
export type CatalogueSource = (typeof SOURCES)[number];
export const STATUSES = ['saved', 'tried', 'bought', 'archived'] as const;
export type CatalogueStatus = (typeof STATUSES)[number];
export const MALLS = ['City2', "Field's", "RO's Torv", 'Rødovre Centrum'] as const;
export const STORES = ['H&M Denmark', 'Zara Denmark', 'Zalando Denmark', 'DBA.dk', 'Other'] as const;

/** Saved output of the Colour analysis for this item. */
export interface CatalogueAnalysis {
  hex: string;
  level: 'fit' | 'close' | 'no';
  verdict: string;
  topSeason: string;
  bestSeason: string;
  softSummerMatch: string;
  softSummerScore: number;
  analysedAt: number;
}

export interface CatalogueItem {
  id: string; createdAt: number; updatedAt: number;
  title: string; category: CatalogueCategory; brand: string; store: string; shoppingCenters: string[];
  priceDkk?: number; originalPriceDkk?: number; isDeal: boolean; isSecondhand: boolean;
  url?: string; imageUrl?: string; colorName: string; hex: string; fabric?: string;
  softSummerScore?: number; softSummerNotes?: string; analysisResult?: CatalogueAnalysis;
  source: CatalogueSource; status: CatalogueStatus;
}

// ---------- validation ----------
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const httpUrl = (v: unknown): string => { try { const u = new URL(String(v).trim()); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : ''; } catch { return ''; } };
/** Remote http(s) URL, or an uploaded image as a data URL (jpeg/png/webp). */
const imageRef = (v: unknown): string => (typeof v === 'string' && /^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(v) ? v : httpUrl(v));
const bool = (v: unknown, dflt: boolean) => (typeof v === 'boolean' ? v : dflt);

export type Parsed<T> = { ok: true; value: T } | { ok: false; errors: string[] };

/** Validate untrusted input for one new item (POST body, bot push or manual form). Everything except `title` has a default. */
export function parseItemInput(raw: unknown, defaults: { source?: CatalogueSource } = {}): Parsed<Omit<CatalogueItem, 'id' | 'createdAt' | 'updatedAt'>> {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['item must be an object'] };
  const r = raw as Record<string, unknown>;
  const title = str(r.title, 200);
  if (!title) errors.push('title is required');
  if (r.category !== undefined && !oneOf(CATEGORIES, r.category)) errors.push(`category must be one of ${CATEGORIES.join(', ')}`);
  if (r.source !== undefined && !oneOf(SOURCES, r.source)) errors.push(`source must be one of ${SOURCES.join(', ')}`);
  if (r.status !== undefined && !oneOf(STATUSES, r.status)) errors.push(`status must be one of ${STATUSES.join(', ')}`);
  const price = (k: string): number | undefined => {
    const v = r[k]; if (v === undefined || v === null || v === '') return undefined;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) { errors.push(`${k} must be a non-negative number`); return undefined; }
    return Math.round(v * 100) / 100;
  };
  const priceDkk = price('priceDkk'), originalPriceDkk = price('originalPriceDkk');
  let hex = '';
  if (r.hex !== undefined && r.hex !== '') {
    if (typeof r.hex === 'string' && /^#[0-9a-f]{6}$/i.test(r.hex.trim())) hex = r.hex.trim().toUpperCase();
    else errors.push('hex must be #RRGGBB');
  } else errors.push('hex is required (#RRGGBB)');
  if (r.url !== undefined && r.url !== '' && !httpUrl(r.url)) errors.push('url must be an http(s) URL');
  if (r.imageUrl !== undefined && r.imageUrl !== '' && !imageRef(r.imageUrl)) errors.push('imageUrl must be an http(s) URL or an image data URL');
  if (r.shoppingCenters !== undefined && !(Array.isArray(r.shoppingCenters) && r.shoppingCenters.every((x) => typeof x === 'string'))) errors.push('shoppingCenters must be an array of strings');
  let score: number | undefined;
  if (r.softSummerScore !== undefined && r.softSummerScore !== null) {
    if (typeof r.softSummerScore === 'number' && r.softSummerScore >= 0 && r.softSummerScore <= 100) score = Math.round(r.softSummerScore);
    else errors.push('softSummerScore must be a number from 0 to 100');
  }
  if (r.analysisResult !== undefined && r.analysisResult !== null && (typeof r.analysisResult !== 'object' || Array.isArray(r.analysisResult))) errors.push('analysisResult must be an object');
  if (errors.length) return { ok: false, errors };

  const centers = [...new Set(((r.shoppingCenters as string[] | undefined) ?? []).map((x) => str(x, 60)).filter(Boolean))];
  const item: Omit<CatalogueItem, 'id' | 'createdAt' | 'updatedAt'> = {
    title, category: (r.category as CatalogueCategory) ?? 'other', brand: str(r.brand, 80), store: str(r.store, 80), shoppingCenters: centers,
    isDeal: bool(r.isDeal, false), isSecondhand: bool(r.isSecondhand, false), colorName: str(r.colorName, 60), hex,
    source: (r.source as CatalogueSource) ?? defaults.source ?? 'manual', status: (r.status as CatalogueStatus) ?? 'saved',
  };
  if (priceDkk !== undefined) item.priceDkk = priceDkk;
  if (originalPriceDkk !== undefined) item.originalPriceDkk = originalPriceDkk;
  const url = httpUrl(r.url); if (url) item.url = url;
  const img = imageRef(r.imageUrl); if (img) item.imageUrl = img;
  const fabric = str(r.fabric, 80); if (fabric) item.fabric = fabric;
  const notes = str(r.softSummerNotes, 500); if (notes) item.softSummerNotes = notes;
  if (score !== undefined) item.softSummerScore = score;
  if (r.analysisResult) item.analysisResult = r.analysisResult as CatalogueAnalysis;
  return { ok: true, value: item };
}

/** Whitelisted, validated fields for PATCH. Unknown keys are rejected so typos are not silently dropped. */
export function parsePatch(raw: unknown, current: CatalogueItem): Parsed<CatalogueItem> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['patch must be an object'] };
  const locked = new Set(['id', 'createdAt', 'updatedAt']);
  const keys = Object.keys(raw);
  const bad = keys.filter((k) => locked.has(k) || !(k in current) && !PATCHABLE_EXTRA.has(k));
  if (bad.length) return { ok: false, errors: [`cannot patch: ${bad.join(', ')}`] };
  const merged = { ...stripMeta(current), ...(raw as object) };
  const p = parseItemInput(merged);
  if (!p.ok) return p;
  // parseItemInput drops cleared optionals, which is what we want when a field is set to ''/null.
  return { ok: true, value: { ...p.value, id: current.id, createdAt: current.createdAt, updatedAt: current.updatedAt } };
}
const PATCHABLE_EXTRA = new Set(['priceDkk', 'originalPriceDkk', 'url', 'imageUrl', 'fabric', 'softSummerScore', 'softSummerNotes', 'analysisResult']);
const stripMeta = (i: CatalogueItem) => { const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = i; return rest; };

// ---------- URL de-duplication ----------
const TRACKING = /^(utm_|fbclid|gclid|mc_|ref$|ref_$)/i;
/** Canonical form of a product URL for duplicate detection: lower-case host without www, no hash, no tracking params, no trailing slash. */
export function normaliseUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    const path = u.pathname.replace(/\/+$/, '') || '';
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${path}${u.search}`;
  } catch { return url.trim().toLowerCase(); }
}

/** RFC 4122 v4 id. crypto.randomUUID needs a secure context, which the LAN dev server is not. */
export function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16); });
}

export interface IngestResult {
  /** Items to write: new ones and updated existing ones. */
  changed: CatalogueItem[];
  created: number; updated: number; unchanged: number;
  /** One entry per rejected input: its index in the request and the reasons. */
  errors: { index: number; errors: string[] }[];
}

/**
 * Add items to the catalogue. Accepts one object or an array. Duplicates (same normalised `url`, either already saved
 * or earlier in the same batch) are not added again: price, original price and deal flag are refreshed, and blank
 * fields (image, fabric, brand...) are filled in. Status, notes and analysis the user set are never overwritten.
 */
export function ingestItems(existing: CatalogueItem[], input: unknown, opt: { now?: number; newId?: () => string; source?: CatalogueSource } = {}): IngestResult {
  const now = opt.now ?? Date.now();
  const newId = opt.newId ?? uuid;
  const list = Array.isArray(input) ? input : [input];
  const byUrl = new Map<string, CatalogueItem>();
  for (const e of existing) if (e.url) byUrl.set(normaliseUrl(e.url), e);
  const changed = new Map<string, CatalogueItem>();
  const res: IngestResult = { changed: [], created: 0, updated: 0, unchanged: 0, errors: [] };
  list.forEach((raw, index) => {
    const p = parseItemInput(raw, { source: opt.source });
    if (!p.ok) { res.errors.push({ index, errors: p.errors }); return; }
    const v = p.value;
    const dup = v.url ? byUrl.get(normaliseUrl(v.url)) : undefined;
    if (!dup) {
      const item: CatalogueItem = { ...v, id: newId(), createdAt: now, updatedAt: now };
      changed.set(item.id, item); if (item.url) byUrl.set(normaliseUrl(item.url), item); res.created++;
      return;
    }
    const next: CatalogueItem = { ...dup };
    // Live offer data always follows the newest sighting.
    next.priceDkk = v.priceDkk ?? dup.priceDkk;
    next.originalPriceDkk = v.originalPriceDkk ?? (v.priceDkk !== undefined ? undefined : dup.originalPriceDkk);
    next.isDeal = v.isDeal || (v.originalPriceDkk !== undefined && v.priceDkk !== undefined && v.priceDkk < v.originalPriceDkk);
    for (const k of ['imageUrl', 'fabric', 'softSummerNotes'] as const) if (!dup[k] && v[k]) next[k] = v[k];
    for (const k of ['brand', 'store', 'colorName'] as const) if (!dup[k] && v[k]) next[k] = v[k];
    if (!dup.shoppingCenters.length && v.shoppingCenters.length) next.shoppingCenters = v.shoppingCenters;
    const same = JSON.stringify({ ...next, updatedAt: 0 }) === JSON.stringify({ ...dup, updatedAt: 0 });
    if (same) { res.unchanged++; return; }
    next.updatedAt = now;
    byUrl.set(normaliseUrl(next.url!), next);
    // Replace an earlier change to the same row (duplicate inside one batch) instead of counting it twice.
    if (changed.has(next.id)) { changed.set(next.id, next); return; }
    changed.set(next.id, next); res.updated++;
  });
  res.changed = [...changed.values()];
  return res;
}

// ---------- filtering ----------
export interface CatalogueFilter {
  category?: string; store?: string; shoppingCenter?: string; maxPriceDkk?: number;
  isDeal?: boolean; isSecondhand?: boolean; source?: string; status?: string; q?: string;
}
const eq = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function filterItems(items: CatalogueItem[], f: CatalogueFilter): CatalogueItem[] {
  const q = f.q?.trim().toLowerCase();
  return items.filter((i) => {
    if (f.category && !eq(i.category, f.category)) return false;
    if (f.store && !eq(i.store, f.store)) return false;
    if (f.shoppingCenter && !i.shoppingCenters.some((c) => eq(c, f.shoppingCenter!))) return false;
    if (f.maxPriceDkk !== undefined && !(i.priceDkk !== undefined && i.priceDkk <= f.maxPriceDkk)) return false;
    if (f.isDeal !== undefined && i.isDeal !== f.isDeal) return false;
    if (f.isSecondhand !== undefined && i.isSecondhand !== f.isSecondhand) return false;
    if (f.source && i.source !== f.source) return false;
    if (f.status && i.status !== f.status) return false;
    if (q && ![i.title, i.brand, i.store, i.colorName, i.fabric ?? '', i.hex, i.softSummerNotes ?? '', ...i.shoppingCenters].some((s) => s.toLowerCase().includes(q))) return false;
    return true;
  });
}

// ---------- colour similarity ----------
export function hexToLab(hex: string): Lab {
  const [x, y, z] = linearRgbToXyz(srgbToLinear(hexToSrgb(hex)));
  return xyzToLab([x, y, z]);
}
/** Perceptual distance between two HEX colours: CIEDE2000 (the refined CIELAB Delta-E) on D65 CIELAB. */
export function hexDeltaE(a: string, b: string): number {
  if (!isValidHex(a) || !isValidHex(b)) return Number.POSITIVE_INFINITY;
  return deltaE2000(hexToLab(normaliseHex(a)), hexToLab(normaliseHex(b)));
}
/** Plain-language reading of a Delta-E 2000 value. */
export function deltaLabel(d: number): 'Near identical' | 'Very close' | 'Close' | 'Similar' | 'Different' {
  return d < 1 ? 'Near identical' : d < 3 ? 'Very close' : d < 6 ? 'Close' : d < 12 ? 'Similar' : 'Different';
}

export interface SimilarMatch { item: CatalogueItem; deltaE: number; label: ReturnType<typeof deltaLabel>; fabricMatch: boolean | null; score: number }
/**
 * Rank other catalogue items against `target`. Only the same category is considered (an "other" target matches any).
 * Order = Delta-E 2000 of the HEX colours, adjusted so that, for near-equal colours, a matching fabric ranks first and
 * a stronger Soft Summer score breaks ties: score = ΔE − 1.5 if same fabric (+3 if both fabrics are known and differ)
 * − up to 1 for a Soft Summer score of 100 (neutral at 50). Lower is better. Archived items are skipped.
 */
export function rankSimilar(target: CatalogueItem, all: CatalogueItem[], opt: { limit?: number; maxDeltaE?: number; includeArchived?: boolean } = {}): SimilarMatch[] {
  const { limit = 12, maxDeltaE = 25, includeArchived = false } = opt;
  const tl = hexToLab(target.hex);
  const out: SimilarMatch[] = [];
  for (const item of all) {
    if (item.id === target.id) continue;
    if (!includeArchived && item.status === 'archived') continue;
    if (target.category !== 'other' && item.category !== target.category) continue;
    const dE = deltaE2000(tl, hexToLab(item.hex));
    if (dE > maxDeltaE) continue;
    const tf = target.fabric?.trim().toLowerCase(), f = item.fabric?.trim().toLowerCase();
    const fabricMatch = tf && f ? tf === f : null;
    const score = dE + (fabricMatch === true ? -1.5 : fabricMatch === false ? 3 : 0) - ((item.softSummerScore ?? 50) - 50) / 50;
    out.push({ item, deltaE: dE, label: deltaLabel(dE), fabricMatch, score });
  }
  return out.sort((a, b) => a.score - b.score).slice(0, limit);
}

// ---------- Danish search links ----------
const DA_WORD: Record<CatalogueCategory, string> = { shirt: 'skjorte', sweater: 'sweater', trousers: 'bukser', jacket: 'jakke', shoes: 'sko', accessory: 'accessories', other: '' };
export const categoryWordDa = (c: CatalogueCategory) => DA_WORD[c];

export interface SearchLink { id: string; name: string; url: string }
/** Store search pages on the Danish sites. The patterns are kept together so a changed site layout is a one-line fix. */
export const DK_SEARCH: { id: string; name: string; build: (q: string) => string }[] = [
  { id: 'hm', name: 'H&M DK', build: (q) => `https://www2.hm.com/da_dk/search-results.html?q=${encodeURIComponent(q)}` },
  { id: 'zara', name: 'Zara DK', build: (q) => `https://www.zara.com/dk/da/search?searchTerm=${encodeURIComponent(q)}` },
  { id: 'zalando', name: 'Zalando DK', build: (q) => `https://www.zalando.dk/katalog/?q=${encodeURIComponent(q)}` },
  { id: 'dba', name: 'DBA.dk', build: (q) => `https://www.dba.dk/soeg/?soeg=${encodeURIComponent(q)}` },
];
/** e.g. "herre dusty blue skjorte": department, colour words (from the HEX) and the Danish garment word. */
export function searchQuery(item: Pick<CatalogueItem, 'category' | 'hex'>, colourPhrase: string, dept: 'herre' | 'dame' | '' = 'herre'): string {
  return [dept, colourPhrase, DA_WORD[item.category]].filter(Boolean).join(' ');
}
export function searchLinks(item: Pick<CatalogueItem, 'category' | 'hex'>, colourPhrase: string, dept: 'herre' | 'dame' | '' = 'herre'): { query: string; links: SearchLink[] } {
  const query = searchQuery(item, colourPhrase, dept);
  return { query, links: DK_SEARCH.map((s) => ({ id: s.id, name: s.name, url: s.build(query) })) };
}
