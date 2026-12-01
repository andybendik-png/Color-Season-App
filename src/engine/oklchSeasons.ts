import type { SubSeasonId } from '../data/types';
import { describeHex } from './colourConversion';

/**
 * Declarative OKLCH gates for the 12 seasons. L in [0,1], C in [0,0.4], h in [0,360).
 * Warm = Spring/Autumn, cool = Summer/Winter. "True" seasons (cool-summer, warm-autumn, ...) have no crossover tolerance;
 * the neutral-leaning Soft / Light / Deep / Bright seasons get a slightly wider one.
 */
export interface HueZone { hMin: number; hMax: number; maxAllowedC: number; /** zone only applies below this lightness */ belowL?: number }
export interface SeasonSpec {
  id: SubSeasonId;
  name: string;
  temperature: 'warm' | 'cool';
  neutralLeaning: boolean;
  /** Hue bands (wrap-around allowed, hMin > hMax) where chroma above maxAllowedC is a cross-temperature leak. */
  bannedHueZones: HueZone[];
  chromaBounds: {
    min: number; max: number;
    /** pale (L > lightAbove) and dark (L < darkBelow) swatches get their own, lower caps */
    lightAbove: number; lightMax: number; darkBelow: number; darkMax: number;
  };
  lightnessBounds: [number, number];
  /** Low-chroma neutrals (C <= maxC and C >= ignoreBelowC) must sit in one of the allowed hue bands. */
  neutralUndertoneBias: { maxC: number; ignoreBelowC: number; allowed: [number, number][]; /** stricter hue band for dark neutrals (L < belowL), e.g. slate / pewter / cool plum-taupe */ dark?: { belowL: number; allowed: [number, number][] } };
  /** optional soft sweet-spot: contrast score is gently reduced when L leaves [lo, hi] (full penalty 0.12 away) */
  comfortL?: [number, number];
  /** Expected |L garment - L skin| band. */
  targetContrastRange: [number, number];
}

/** The prompt's twelve names → this app's ids. */
export const SEASON_ALIASES: Record<string, SubSeasonId> = {
  'soft-summer': 'soft-summer', 'light-summer': 'light-summer', 'cool-summer': 'true-summer',
  'soft-autumn': 'soft-autumn', 'warm-autumn': 'true-autumn', 'deep-autumn': 'deep-autumn',
  'light-spring': 'light-spring', 'warm-spring': 'true-spring', 'bright-spring': 'bright-spring',
  'cool-winter': 'true-winter', 'deep-winter': 'deep-winter', 'bright-winter': 'bright-winter',
};

const COOL_NEUTRALS: [number, number][] = [[140, 360], [0, 30]];
const COOL_NEUTRALS_WIDE: [number, number][] = [[140, 360], [0, 44]];
const WARM_NEUTRALS: [number, number][] = [[30, 140]];
const WARM_NEUTRALS_WIDE: [number, number][] = [[20, 150]];

// cool seasons: no warm yellows/oranges/olives (30°–141°); warm seasons: no blue/violet/magenta (cool hues)
const coolBan = (tol: number): HueZone[] => [
  { hMin: 15, hMax: 138, maxAllowedC: 0.008, belowL: 0.55 },   // dark/mid warm neutrals (cocoa, espresso, moss, rosewood)
  { hMin: 20, hMax: 138, maxAllowedC: Math.min(tol, 0.010) },   // everything else warm
];
// winters keep icy/lemon yellows (h≈98–112) but still reject orange/ochre and olive-green leaks
const winterBan = (tol: number): HueZone[] => [
  { hMin: 15, hMax: 97, maxAllowedC: 0.008, belowL: 0.55 }, { hMin: 116, hMax: 138, maxAllowedC: 0.008, belowL: 0.55 },
  { hMin: 20, hMax: 97, maxAllowedC: Math.min(tol, 0.010) }, { hMin: 116, hMax: 138, maxAllowedC: Math.min(tol, 0.010) },
];
const warmBan = (hMin: number, hMax: number, tol: number): HueZone[] => [{ hMin, hMax, maxAllowedC: tol }];

type Opts = Omit<SeasonSpec, 'id' | 'name' | 'temperature' | 'neutralLeaning' | 'neutralUndertoneBias'> & { neutral?: [number, number][] };
const mk = (id: SubSeasonId, name: string, temperature: 'warm' | 'cool', neutralLeaning: boolean, o: Opts & { darkCool?: boolean; comfortL?: [number, number] }): SeasonSpec => ({
  id, name, temperature, neutralLeaning,
  bannedHueZones: o.bannedHueZones, chromaBounds: o.chromaBounds, lightnessBounds: o.lightnessBounds, targetContrastRange: o.targetContrastRange,
  comfortL: o.comfortL,
  neutralUndertoneBias: { maxC: 0.025, ignoreBelowC: 0.004, dark: o.darkCool ? { belowL: 0.55, allowed: [[200, 355]] } : undefined, allowed: o.neutral ?? (temperature === 'cool' ? (neutralLeaning ? COOL_NEUTRALS_WIDE : COOL_NEUTRALS) : (neutralLeaning ? WARM_NEUTRALS_WIDE : WARM_NEUTRALS)) },
});
const cb = (min: number, max: number, lightMax: number, darkMax: number, lightAbove = 0.8, darkBelow = 0.42) => ({ min, max, lightAbove, lightMax, darkBelow, darkMax });

export const SEASON_SPECS: Record<SubSeasonId, SeasonSpec> = {
  'soft-summer': mk('soft-summer', 'Soft Summer', 'cool', true, { bannedHueZones: coolBan(0.012), chromaBounds: cb(0, 0.105, 0.055, 0.065), lightnessBounds: [0.30, 0.91], targetContrastRange: [0.14, 0.34], darkCool: true, comfortL: [0.45, 0.68] }),
  'light-summer': mk('light-summer', 'Light Summer', 'cool', true, { bannedHueZones: coolBan(0.012), chromaBounds: cb(0, 0.14, 0.095, 0.06), lightnessBounds: [0.50, 0.97], targetContrastRange: [0.08, 0.26], darkCool: true }),
  'true-summer': mk('true-summer', 'True Summer', 'cool', false, { bannedHueZones: coolBan(0.006), chromaBounds: cb(0, 0.16, 0.10, 0.08), lightnessBounds: [0.34, 0.96], targetContrastRange: [0.22, 0.44], darkCool: true }),
  'soft-autumn': mk('soft-autumn', 'Soft Autumn', 'warm', true, { bannedHueZones: warmBan(235, 345, 0.03), chromaBounds: cb(0, 0.10, 0.075, 0.06), lightnessBounds: [0.38, 0.93], targetContrastRange: [0.14, 0.34] }),
  'true-autumn': mk('true-autumn', 'True Autumn', 'warm', false, { bannedHueZones: warmBan(245, 335, 0.012), chromaBounds: cb(0, 0.17, 0.10, 0.12), lightnessBounds: [0.30, 0.93], targetContrastRange: [0.22, 0.44] }),
  'deep-autumn': mk('deep-autumn', 'Deep Autumn', 'warm', true, { bannedHueZones: warmBan(245, 330, 0.03), chromaBounds: cb(0, 0.15, 0.08, 0.12), lightnessBounds: [0.15, 0.94], targetContrastRange: [0.32, 0.60] }),
  'light-spring': mk('light-spring', 'Light Spring', 'warm', true, { bannedHueZones: warmBan(255, 345, 0.05), chromaBounds: cb(0, 0.17, 0.15, 0.08), lightnessBounds: [0.52, 0.99], targetContrastRange: [0.08, 0.26] }),
  'true-spring': mk('true-spring', 'True Spring', 'warm', false, { bannedHueZones: warmBan(255, 345, 0.02), chromaBounds: cb(0, 0.21, 0.17, 0.12), lightnessBounds: [0.45, 0.97], targetContrastRange: [0.22, 0.44] }),
  'bright-spring': mk('bright-spring', 'Bright Spring', 'warm', true, { bannedHueZones: warmBan(272, 335, 0.06), chromaBounds: cb(0.0, 0.23, 0.19, 0.14), lightnessBounds: [0.32, 0.99], targetContrastRange: [0.32, 0.60] }),
  'deep-winter': mk('deep-winter', 'Deep Winter', 'cool', true, { bannedHueZones: winterBan(0.03), chromaBounds: cb(0, 0.19, 0.20, 0.15), lightnessBounds: [0.12, 0.99], targetContrastRange: [0.32, 0.60] }),
  'true-winter': mk('true-winter', 'True Winter', 'cool', false, { bannedHueZones: winterBan(0.012), chromaBounds: cb(0, 0.25, 0.20, 0.16), lightnessBounds: [0.12, 1], targetContrastRange: [0.32, 0.60] }),
  'bright-winter': mk('bright-winter', 'Bright Winter', 'cool', true, { bannedHueZones: winterBan(0.03), chromaBounds: cb(0, 0.26, 0.20, 0.16), lightnessBounds: [0.12, 1], targetContrastRange: [0.32, 0.60] }),
};

export interface Oklch { L: number; C: number; h: number }
export const hexToOklch = (hex: string): Oklch => { const o = describeHex(hex).oklch; return { L: o.L, C: o.C, h: ((o.h % 360) + 360) % 360 }; };

const inBand = (h: number, a: number, b: number) => (a <= b ? h >= a && h <= b : h >= a || h <= b);
const angDist = (h: number, a: number, b: number) => (inBand(h, a, b) ? 0 : Math.min(Math.abs(((h - a + 540) % 360) - 180), Math.abs(((h - b + 540) % 360) - 180)));

export const chromaCap = (s: SeasonSpec, L: number) => {
  const c = s.chromaBounds; let cap = c.max;
  if (L > c.lightAbove) cap = Math.min(cap, c.lightMax);
  if (L < c.darkBelow) cap = Math.min(cap, c.darkMax);
  return cap;
};

export interface GateResult { ok: boolean; violations: string[]; /** 0..1: how far inside every gate (0 on an edge) */ margin: number }

/** Check one OKLCH colour against a season's gates. */
export function checkGates(spec: SeasonSpec, c: Oklch): GateResult {
  const v: string[] = [];
  const [lMin, lMax] = spec.lightnessBounds;
  if (c.L < lMin) v.push(`lightness ${c.L.toFixed(2)} below ${lMin}`);
  if (c.L > lMax) v.push(`lightness ${c.L.toFixed(2)} above ${lMax}`);
  const cap = chromaCap(spec, c.L);
  if (c.C > cap + 1e-6) v.push(`chroma ${c.C.toFixed(3)} above cap ${cap}`);
  const cb2 = spec.chromaBounds;
  if (cb2.min > 0 && c.C > spec.neutralUndertoneBias.maxC && c.C < cb2.min && c.L > 0.3 && c.L < 0.85) v.push(`chroma ${c.C.toFixed(3)} below min ${cb2.min}`);
  for (const z of spec.bannedHueZones) if ((z.belowL === undefined || c.L < z.belowL) && inBand(c.h, z.hMin, z.hMax) && c.C > z.maxAllowedC) v.push(`hue ${c.h.toFixed(0)}° in banned ${z.hMin}–${z.hMax}° (C ${c.C.toFixed(3)} > ${z.maxAllowedC})`);
  const nb = spec.neutralUndertoneBias;
  if (c.C <= nb.maxC && c.C >= nb.ignoreBelowC && !nb.allowed.some(([a, b]) => inBand(c.h, a, b))) v.push(`neutral undertone at hue ${c.h.toFixed(0)}° is wrong for ${spec.temperature} seasons`);

  if (nb.dark && c.L < nb.dark.belowL && c.C >= nb.ignoreBelowC && c.C <= 0.06 && !nb.dark.allowed.some(([a, b]) => inBand(c.h, a, b))) v.push(`dark neutral at hue ${c.h.toFixed(0)}° must lean slate/pewter/cool plum (200–355°)`);
  // margin: normalised distance to the nearest edge
  const ms: number[] = [Math.min(c.L - lMin, lMax - c.L) / ((lMax - lMin) / 2), (cap - c.C) / Math.max(0.02, cap)];
  for (const z of spec.bannedHueZones) {
    if (c.C <= nb.ignoreBelowC || (z.belowL !== undefined && c.L >= z.belowL)) continue;
    ms.push(inBand(c.h, z.hMin, z.hMax) ? (z.maxAllowedC - c.C) / Math.max(0.02, z.maxAllowedC + 0.02) : Math.min(1, angDist(c.h, z.hMin, z.hMax) / 30) * (c.C > z.maxAllowedC ? 1 : 1));
  }
  const margin = v.length ? 0 : Math.max(0, Math.min(1, Math.min(...ms) / 0.4));
  return { ok: v.length === 0, violations: v, margin };
}

export const checkHex = (spec: SeasonSpec, hex: string) => checkGates(spec, hexToOklch(hex));

export interface GatedSwatch { name: string; hex: string; oklch: Oklch; margin: number }
/** Keep only swatches that pass every gate. */
export function gatePalette(spec: SeasonSpec, palette: { name: string; hex: string }[]): { passed: GatedSwatch[]; failed: { name: string; hex: string; violations: string[] }[] } {
  const passed: GatedSwatch[] = [], failed: { name: string; hex: string; violations: string[] }[] = [];
  for (const p of palette) { const o = hexToOklch(p.hex), g = checkGates(spec, o); if (g.ok) passed.push({ ...p, oklch: o, margin: g.margin }); else failed.push({ ...p, violations: g.violations }); }
  return { passed, failed };
}

/** Shortest hue distance (deg) from `h` to the nearest banned zone that actually bites at chroma C; 180 if none. */
export function hueClearance(spec: SeasonSpec, c: Oklch): number {
  let m = 180;
  for (const z of spec.bannedHueZones) if (c.C > z.maxAllowedC * 0.5) m = Math.min(m, angDist(c.h, z.hMin, z.hMax));
  return m;
}
