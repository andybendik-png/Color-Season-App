import { ingestItems, parsePatch, type CatalogueItem, type IngestResult } from '../catalogue/catalogue';
import { dbDelete, dbGetAll, dbPut } from './database';

export const listCatalogue = async () => (await dbGetAll<CatalogueItem>('catalogue')).sort((a, b) => b.updatedAt - a.updatedAt);
export const putCatalogueItem = (i: CatalogueItem) => dbPut('catalogue', i);
export const deleteCatalogueItem = (id: string) => dbDelete('catalogue', id);

/** Validate and add one item or an array (bot JSON, manual form). De-duplicates by URL against what is stored. */
export async function addCatalogueItems(input: unknown, source?: CatalogueItem['source']): Promise<IngestResult> {
  const r = ingestItems(await listCatalogue(), input, { source });
  for (const i of r.changed) await putCatalogueItem(i);
  return r;
}

/** Apply a validated partial update and stamp updatedAt. Returns the new item or the validation errors. */
export async function patchCatalogueItem(id: string, patch: unknown): Promise<{ ok: true; item: CatalogueItem } | { ok: false; errors: string[] }> {
  const cur = (await listCatalogue()).find((i) => i.id === id);
  if (!cur) return { ok: false, errors: ['not found'] };
  const p = parsePatch(patch, cur);
  if (!p.ok) return p;
  const item = { ...p.value, updatedAt: Date.now() };
  await putCatalogueItem(item);
  return { ok: true, item };
}
