import { describe, expect, it } from 'vitest';
import { buildGrokPrompt, colourWords, customStores, STORES } from '../engine/shopping';
import type { SavedSample } from '../storage/colourHistory';

const mk = (id: string, name: string, hex: string) => ({ id, name, hex, category: 'Shirt / blouse', bestSeasonName: 'Soft Summer', rgb: { r: 1, g: 2, b: 3 } }) as unknown as SavedSample;

describe('shopping', () => {
  it('describes colours', () => { expect(colourWords('#1F4E5A')).toMatch(/dark/); });
  it('prompt contains every item and every store incl. custom', () => {
    const st = [...STORES.filter((s) => s.on), ...customStores('bubbleroom.dk, Lindex')];
    const p = buildGrokPrompt([{ sample: mk('1', 'Alpha', '#1F4E5A'), word: 'shirt' }, { sample: mk('2', 'Beta', '#B0A0C0'), word: 'knit sweater' }], st, 'unisex');
    for (const x of ['Alpha', 'Beta', '#1F4E5A', '#B0A0C0', 'H&M', 'Zara', 'Zalando', 'bubbleroom.dk', 'Lindex']) expect(p).toContain(x);
  });
});
