/** Helpers for "Find online": text-search links per store and a ready-to-send prompt for an assistant (e.g. Grok). */
import { analyseHex, simpleVerdict } from './seasonalMatching';
import type { SavedSample } from '../storage/colourHistory';

export interface Store { id: string; name: string; domain: string; on: boolean }
export const STORES: Store[] = [
  { id: 'hm', name: 'H&M', domain: 'hm.com', on: true },
  { id: 'zara', name: 'Zara', domain: 'zara.com', on: true },
  { id: 'zalando', name: 'Zalando', domain: 'zalando.dk', on: true },
  { id: 'asos', name: 'ASOS', domain: 'asos.com', on: true },
  { id: 'boozt', name: 'Boozt', domain: 'boozt.com', on: true },
  { id: 'aboutyou', name: 'About You', domain: 'aboutyou.dk', on: true },
  { id: 'mango', name: 'Mango', domain: 'mango.com', on: true },
  { id: 'jj', name: 'Jack & Jones', domain: 'jackjones.com', on: true },
  { id: 'vm', name: 'Vero Moda', domain: 'veromoda.com', on: true },
  { id: 'bershka', name: 'Bershka', domain: 'bershka.com', on: true },
  { id: 'pb', name: 'Pull&Bear', domain: 'pullandbear.com', on: true },
  { id: 'uniqlo', name: 'Uniqlo', domain: 'uniqlo.com', on: true },
  { id: 'weekday', name: 'Weekday', domain: 'weekday.com', on: false },
  { id: 'nelly', name: 'Nelly', domain: 'nelly.com', on: false },
  { id: 'cos', name: 'COS', domain: 'cos.com', on: false },
  { id: 'amazon', name: 'Amazon', domain: 'amazon.de', on: false },
];

export type Dept = 'men' | 'women' | 'unisex';
const ITEM_WORD: Record<string, string> = {
  'Top': 'top', 'Shirt / blouse': 'shirt', 'Knitwear': 'knit sweater', 'Jacket / coat': 'jacket', 'Blazer / suit': 'blazer', 'Dress': 'dress',
  'Skirt': 'skirt', 'Trousers / jeans': 'trousers', 'Scarf': 'scarf', 'Shoes': 'shoes', 'Bag': 'bag',
};
export const itemWord = (cat?: string) => (cat && ITEM_WORD[cat]) || 'shirt';

const HUES: [number, string][] = [[20, 'pink'], [45, 'red'], [75, 'orange'], [100, 'yellow'], [135, 'olive green'], [170, 'green'], [205, 'teal'], [245, 'blue'], [275, 'indigo'], [305, 'purple'], [340, 'pink'], [361, 'red']];
/** A plain-language colour description from a HEX, e.g. "muted medium teal". */
export function colourWords(hex: string): string {
  const { oklch } = analyseHex(hex).colour;
  const l = oklch.L, c = oklch.C;
  if (c < 0.03) return l > 0.85 ? 'off-white' : l > 0.65 ? 'light grey' : l > 0.4 ? 'grey' : l > 0.25 ? 'charcoal' : 'black';
  const hue = (HUES.find(([m]) => oklch.h < m) ?? HUES[0])[1];
  const tone = l > 0.8 ? 'light' : l < 0.4 ? 'dark' : '';
  const sat = c < 0.07 ? 'muted' : c > 0.15 ? 'vivid' : '';
  return [sat, tone, hue].filter(Boolean).join(' ');
}

export interface ShopItem { sample: SavedSample; word: string }
const qFor = (it: ShopItem, dept: Dept) => `${colourWords(it.sample.hex)} ${it.word}${dept === 'unisex' ? '' : ` ${dept}`}`;
export const googleShopUrl = (q: string) => `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(q)}`;
export const siteSearchUrl = (domain: string, q: string) => `https://www.google.com/search?q=${encodeURIComponent(`site:${domain} ${q}`)}`;
export const shopQuery = qFor;

export function customStores(text: string): Store[] {
  return text.split(/[,\n]/).map((x) => x.trim()).filter(Boolean).map((x, i) => {
    const dom = x.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    return { id: 'c' + i, name: x, domain: /\.[a-z]{2,}$/i.test(dom) ? dom : '', on: true };
  });
}

export function buildGrokPrompt(items: ShopItem[], stores: Store[], dept: Dept, region = 'Denmark', currency = 'DKK'): string {
  const lines = items.map((it, i) => {
    const s = it.sample, a = analyseHex(s.hex), v = simpleVerdict(a);
    return `${i + 1}. ${s.name}\n   - Item type: ${it.word}${s.category ? ` (saved as "${s.category}")` : ''}\n   - Target colour: ${s.hex.toUpperCase()} (RGB ${s.rgb.r}, ${s.rgb.g}, ${s.rgb.b}), described as "${colourWords(s.hex)}"; nearest named colour "${a.closestOverall.ref.name}"\n   - Colour season: ${v.best}${v.level === 'fit' ? ' (fits my season)' : ''}`;
  }).join('\n');
  const storeList = stores.map((s) => (s.domain ? `${s.name} (${s.domain})` : s.name)).join(', ');
  return `You are my shopping assistant. Find real, currently purchasable clothing products that match EACH of the items below as closely as possible in garment type AND colour.

ITEMS (${items.length}):
${lines}

WHERE TO LOOK (check all of these, plus any similar cheap or mid-priced shop I may have missed): ${storeList}.
Prefer shops that ship to ${region} / the EU. Show prices in ${currency}. Department: ${dept}. I want affordable options.

HOW TO MATCH COLOUR
- The target HEX is a real colour measured from a photo. Judge product colour from the product photo, not the marketing colour name ("blue" can mean many things).
- Colour matters more than exact style: accept a close garment type if the colour is right, but flag it.
- Reject anything that is clearly lighter, darker, brighter or more saturated than the target. Within about 10 HEX steps per channel is great; a little further is acceptable if flagged.
- Do not guess the colour of a product you cannot see. If unsure, say so.

OUTPUT, one section per item, as a table with up to 5 results each:
Store | Product name | Price (${currency}) | Colour as shown on the product | Estimated HEX | Match (great / ok / weak) | Direct product link | Sizes in stock if visible

RULES
- Only include products you actually found, with working direct links. Never invent products, prices or links. If nothing good exists for an item, say so and suggest the closest alternative colour and why.
- After the tables, give a short summary: the best single buy per item and which store is cheapest overall.`;
}
