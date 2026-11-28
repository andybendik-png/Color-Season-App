import type { GarmentOptions } from '../engine/garmentColour';
import { dbDelete, dbGetAll, dbPut } from './database';

/** A product imported from a shop page by the browser extension, with its measured garment colour. */
export interface ShopProduct {
  id: string; store: string; title: string; price?: string; link: string; img: string;
  hex: string; pick?: { x: number; y: number }; level: 'fit' | 'close' | 'no'; best: string; index: number; addedAt: number;
  /** Which import added it (one stamp per import). */ batch?: string;
  /** Id of the colour in Colours it was saved as, if any. */ savedId?: string;
  /** Measuring options last used for this item, reused by “Re-measure all”. */ opts?: GarmentOptions;
}
export interface ShopImportItem { title: string; price?: string; link: string; img: string }
export interface ShopImportFile { store: string; products: ShopImportItem[] }

const PREFIX = 'shop:';
const rec = (p: ShopProduct) => ({ key: PREFIX + p.id, value: p });

export async function listShop(): Promise<ShopProduct[]> {
  const all = await dbGetAll<{ key: string; value: ShopProduct }>('settings');
  return all.filter((r) => r.key.startsWith(PREFIX) && r.value).map((r) => r.value);
}
export const putShop = (p: ShopProduct) => dbPut('settings', rec(p));
export const deleteShop = (id: string) => dbDelete('settings', PREFIX + id);

export function shopId(store: string, link: string): string {
  let h = 5381; const s = store + '|' + link;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + s.length.toString(36);
}

const cut = (s: unknown, n: number) => (typeof s === 'string' ? s.trim().slice(0, n) : '');
const httpUrl = (s: unknown) => { try { const u = new URL(String(s)); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : ''; } catch { return ''; } };

/** Parse and sanitise a file made by the extension. Throws on anything that is not that format. */
export function parseShopFile(text: string): ShopImportFile {
  const j = JSON.parse(text);
  if (!j || j.format !== 'colour-scanner-shop' || !Array.isArray(j.products)) throw new Error('Not a Colour Scanner shop file');
  const store = cut(j.store, 80) || 'shop';
  const products: ShopImportItem[] = [];
  for (const p of j.products) {
    const link = httpUrl(p?.link); const img = typeof p?.img === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(p.img) ? p.img : '';
    if (!link || !img) continue;
    products.push({ title: cut(p.title, 160) || 'Item', price: cut(p.price, 40) || undefined, link, img });
  }
  return { store, products };
}
