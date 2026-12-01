/** Local wardrobe, reference twin, render cache and model cache (IndexedDB). Images are stored as Blobs / ArrayBuffers; nothing leaves the device. */
import { dbDelete, dbGet, dbGetAll, dbPut } from './database';
import type { SubSeasonId } from '../data/types';
import type { TryOnCategory } from '../engine/tryon/labels';
import type { TwinFeatures, ViewId } from '../engine/tryon/twin';

export interface GarmentRecord {
  id: string; name: string; category: TryOnCategory; createdAt: number; image: Blob; w: number; h: number;
  gate: { season: SubSeasonId; score: number; pass: boolean; reason: string; hex: string; L: number; C: number; h: number; best: string | null };
}
export interface TwinRecord { id: 'twin'; updatedAt: number; views: Partial<Record<ViewId, { image: Blob; w: number; h: number; features: TwinFeatures | null }>> }
export interface RenderRecord { id: string; createdAt: number; image: Blob; w: number; h: number; meta: Record<string, unknown> }
export interface ModelRecord { id: string; version: string; bytes: ArrayBuffer }

export const putGarment = (g: GarmentRecord) => dbPut('garments', g);
export const listGarments = () => dbGetAll<GarmentRecord>('garments').then((a) => a.sort((x, y) => y.createdAt - x.createdAt));
export const getGarment = (id: string) => dbGet<GarmentRecord>('garments', id);
export const deleteGarment = (id: string) => dbDelete('garments', id);
export const putTwin = (t: TwinRecord) => dbPut('twins', t);
export const getTwin = () => dbGet<TwinRecord>('twins', 'twin');
export const putRender = (r: RenderRecord) => dbPut('renders', r);
export const getRender = (id: string) => dbGet<RenderRecord>('renders', id);
export const deleteRender = (id: string) => dbDelete('renders', id);
export const listRenders = () => dbGetAll<RenderRecord>('renders');

/** Model bytes cache: returns the cached ArrayBuffer for `id` when its version matches, else downloads, stores and returns it. */
export async function cachedModel(id: string, version: string, url: string, fetcher: typeof fetch = fetch): Promise<ArrayBuffer> {
  try { const hit = await dbGet<ModelRecord>('models', id); if (hit && hit.version === version && hit.bytes.byteLength > 0) return hit.bytes; } catch { /* no IDB: fall through to the network */ }
  const res = await fetcher(url); if (!res.ok) throw new Error(`Model download failed (${res.status})`);
  const bytes = await res.arrayBuffer();
  try { await dbPut('models', { id, version, bytes } satisfies ModelRecord); } catch { /* quota / private mode: still usable this session */ }
  return bytes;
}
