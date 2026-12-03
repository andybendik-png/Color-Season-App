import { describe, expect, it } from 'vitest';
import { filterItems, hexDeltaE, hexToLab, ingestItems, normaliseUrl, parseItemInput, parsePatch, rankSimilar, searchLinks, type CatalogueItem } from '../catalogue/catalogue';
import { deltaE2000 } from '../engine/deltaE';

let n = 0;
const ids = () => `id-${++n}`;
const good = (o: Record<string, unknown> = {}) => ({ title: 'Dusty blue shirt', hex: '#6D7F98', category: 'shirt', store: 'H&M Denmark', priceDkk: 199, url: 'https://www2.hm.com/da_dk/p/1', ...o });
const mk = (o: Partial<CatalogueItem>): CatalogueItem => ({ id: ids(), createdAt: 1, updatedAt: 1, title: 't', category: 'shirt', brand: '', store: '', shoppingCenters: [], isDeal: false, isSecondhand: false, colorName: '', hex: '#6D7F98', source: 'manual', status: 'saved', ...o });

describe('Delta-E colour similarity (CIEDE2000 on CIELAB from HEX)', () => {
  it('sRGB white and black convert to CIELAB D65 reference values', () => {
    const w = hexToLab('#FFFFFF'), k = hexToLab('#000000');
    expect(w.L).toBeCloseTo(100, 1); expect(Math.abs(w.a)).toBeLessThan(0.05); expect(Math.abs(w.b)).toBeLessThan(0.05);
    expect(k.L).toBeCloseTo(0, 3);
  });
  it('identical colours are 0 and the distance is symmetric', () => {
    expect(hexDeltaE('#6D7F98', '#6d7f98')).toBe(0);
    expect(hexDeltaE('#6D7F98', '#C2939B')).toBeCloseTo(hexDeltaE('#C2939B', '#6D7F98'), 10);
  });
  it('black vs white is about 100 and a one-step change is under 1', () => {
    expect(hexDeltaE('#000000', '#FFFFFF')).toBeCloseTo(100, 0);
    expect(hexDeltaE('#6D7F98', '#6D7F99')).toBeLessThan(1);
  });
  it('orders colours perceptually: a near blue is closer than a rose', () => {
    expect(hexDeltaE('#6D7F98', '#6F8199')).toBeLessThan(hexDeltaE('#6D7F98', '#C2939B'));
  });
  it('matches published CIEDE2000 values (Sharma et al. 2005, pairs 1 and 17)', () => {
    expect(deltaE2000({ L: 50, a: 2.6772, b: -79.7751 }, { L: 50, a: 0, b: -82.7485 })).toBeCloseTo(2.0425, 3);
    expect(deltaE2000({ L: 50, a: 2.5, b: 0 }, { L: 73, a: 25, b: -18 })).toBeCloseTo(27.1492, 3);
  });
  it('invalid HEX is infinitely far, never NaN', () => { expect(hexDeltaE('nope', '#fff')).toBe(Infinity); });
});

describe('rankSimilar', () => {
  const target = mk({ id: 'T', hex: '#6D7F98', fabric: 'cotton' });
  it('keeps the same category only, sorted by colour distance, and skips itself and archived items', () => {
    const near = mk({ id: 'near', hex: '#6F8199' }), mid = mk({ id: 'mid', hex: '#7D8FA8' }), far = mk({ id: 'far', hex: '#9AACC4' }), rose = mk({ id: 'rose', hex: '#C2939B' });
    const other = mk({ id: 'trs', hex: '#6D7F98', category: 'trousers' }), arch = mk({ id: 'arch', hex: '#6D7F98', status: 'archived' });
    const r = rankSimilar(target, [far, mid, target, other, arch, near, rose]);
    expect(r.map((m) => m.item.id)).toEqual(['near', 'mid', 'far']); // rose is beyond the default Delta-E cap
    expect(r[0].deltaE).toBeLessThan(r[1].deltaE);
    expect(r[0].label).toBe('Near identical');
  });
  it('prefers a matching fabric when colours are nearly equal', () => {
    const a = mk({ id: 'wool', hex: '#6E8099', fabric: 'wool' }), b = mk({ id: 'cot', hex: '#6F8199', fabric: 'Cotton' });
    expect(rankSimilar(target, [a, b]).map((m) => m.item.id)).toEqual(['cot', 'wool']);
  });
  it('an "other" target matches any category and a Delta-E cap drops far colours', () => {
    const t = mk({ category: 'other', hex: '#000000' });
    expect(rankSimilar(t, [mk({ category: 'shoes', hex: '#050505' }), mk({ hex: '#FFFFFF' })]).length).toBe(1);
  });
});

describe('search links', () => {
  it('builds Danish queries and four store links', () => {
    const { query, links } = searchLinks({ category: 'shirt', hex: '#6D7F98' }, 'dusty blue');
    expect(query).toBe('herre dusty blue skjorte');
    expect(links.map((l) => l.name)).toEqual(['H&M DK', 'Zara DK', 'Zalando DK', 'DBA.dk']);
    expect(links.every((l) => l.url.startsWith('https://') && l.url.includes(encodeURIComponent(query)))).toBe(true);
  });
});

describe('validation', () => {
  it('applies defaults for optional fields', () => {
    const r = parseItemInput({ title: ' Shirt ', hex: '#abcdef' });
    expect(r.ok && r.value).toMatchObject({ title: 'Shirt', hex: '#ABCDEF', category: 'other', status: 'saved', source: 'manual', isDeal: false, isSecondhand: false, shoppingCenters: [] });
  });
  it.each([
    [{ hex: '#123456' }, 'title is required'], [{ title: 'x' }, 'hex is required'], [{ title: 'x', hex: '123456' }, 'hex must be'],
    [{ title: 'x', hex: '#123456', category: 'hat' }, 'category must be'], [{ title: 'x', hex: '#123456', priceDkk: -1 }, 'priceDkk'],
    [{ title: 'x', hex: '#123456', url: 'javascript:alert(1)' }, 'url must be'], [{ title: 'x', hex: '#123456', status: 'gone' }, 'status must be'],
    [{ title: 'x', hex: '#123456', softSummerScore: 101 }, 'softSummerScore'], [{ title: 'x', hex: '#123456', imageUrl: 'data:text/html;base64,AAAA' }, 'imageUrl'],
  ])('rejects %j', (body, msg) => { const r = parseItemInput(body); expect(!r.ok && r.errors.join()).toContain(msg); });
  it('patch rejects locked or unknown keys and can clear optionals', () => {
    const cur = mk({ priceDkk: 100, fabric: 'wool' });
    expect(parsePatch({ id: 'x' }, cur).ok).toBe(false);
    expect(parsePatch({ nope: 1 }, cur).ok).toBe(false);
    const r = parsePatch({ status: 'bought', fabric: '' }, cur);
    expect(r.ok && r.value.status).toBe('bought'); expect(r.ok && r.value.fabric).toBeUndefined(); expect(r.ok && r.value.priceDkk).toBe(100);
  });
});

describe('POST ingestion', () => {
  it('accepts a single item', () => {
    const r = ingestItems([], good(), { newId: ids, now: 5 });
    expect(r).toMatchObject({ created: 1, updated: 0, errors: [] }); expect(r.changed[0]).toMatchObject({ createdAt: 5, updatedAt: 5, source: 'manual' });
  });
  it('accepts an array, stamps the bot source and reports per-item errors without losing the good ones', () => {
    const r = ingestItems([], [good({ url: 'https://a.dk/1' }), { title: '' }, good({ url: 'https://a.dk/2' })], { newId: ids, source: 'grok_bot' });
    expect(r.created).toBe(2); expect(r.errors).toEqual([{ index: 1, errors: expect.arrayContaining(['title is required']) }]);
    expect(r.changed.every((i) => i.source === 'grok_bot')).toBe(true);
  });
  it('de-duplicates by url: refreshes price and deal status, keeps the user\'s status and fills blanks', () => {
    const first = ingestItems([], good({ imageUrl: undefined }), { newId: ids, now: 1 }).changed[0];
    const saved = { ...first, status: 'tried' as const };
    const r = ingestItems([saved], good({ priceDkk: 99, originalPriceDkk: 199, isDeal: true, imageUrl: 'https://img.dk/a.jpg', status: 'saved' }), { newId: ids, now: 9 });
    expect(r).toMatchObject({ created: 0, updated: 1 });
    expect(r.changed[0]).toMatchObject({ id: saved.id, priceDkk: 99, originalPriceDkk: 199, isDeal: true, status: 'tried', imageUrl: 'https://img.dk/a.jpg', updatedAt: 9, createdAt: 1 });
  });
  it('recognises the same product through www, tracking params, hash and trailing slash', () => {
    expect(normaliseUrl('https://WWW.shop.dk/p/1/?utm_source=x&b=2&a=1#top')).toBe(normaliseUrl('https://shop.dk/p/1?a=1&b=2'));
    expect(normaliseUrl('https://shop.dk/p/1?a=1&b=2')).toBe('shop.dk/p/1?a=1&b=2'); // same literal as worker/tests/test_catalogue.py
    const stored = ingestItems([], good({ url: 'https://shop.dk/p/1' }), { newId: ids }).changed;
    const r = ingestItems(stored, good({ url: 'https://www.shop.dk/p/1/?utm_campaign=z', priceDkk: 150 }), { newId: ids });
    expect(r).toMatchObject({ created: 0, updated: 1 });
  });
  it('an identical re-push changes nothing; duplicates inside one batch collapse to one row', () => {
    const stored = ingestItems([], good(), { newId: ids }).changed;
    expect(ingestItems(stored, good(), { newId: ids })).toMatchObject({ created: 0, updated: 0, unchanged: 1, changed: [] });
    const r = ingestItems([], [good({ url: 'https://x.dk/1' }), good({ url: 'https://x.dk/1', priceDkk: 50 })], { newId: ids });
    expect(r.created).toBe(1); expect(r.changed).toHaveLength(1); expect(r.changed[0].priceDkk).toBe(50);
  });
  it('items without a url are never treated as duplicates', () => {
    const r = ingestItems([], [good({ url: undefined }), good({ url: undefined })], { newId: ids });
    expect(r.created).toBe(2);
  });
});

describe('filters', () => {
  const items = [
    mk({ id: 'a', title: 'Blue shirt', store: 'H&M Denmark', shoppingCenters: ['City2', "Field's"], priceDkk: 100, isDeal: true, source: 'grok_bot' }),
    mk({ id: 'b', title: 'Grey jacket', category: 'jacket', store: 'DBA.dk', priceDkk: 300, isSecondhand: true }),
    mk({ id: 'c', title: 'Rose sweater', category: 'sweater', status: 'bought', colorName: 'dusty rose' }),
  ];
  const ids2 = (f: object) => filterItems(items, f).map((i) => i.id);
  it('combines every query filter', () => {
    expect(ids2({ category: 'jacket' })).toEqual(['b']); expect(ids2({ store: 'h&m denmark' })).toEqual(['a']);
    expect(ids2({ shoppingCenter: "field's" })).toEqual(['a']); expect(ids2({ maxPriceDkk: 150 })).toEqual(['a']);
    expect(ids2({ isDeal: true })).toEqual(['a']); expect(ids2({ isSecondhand: true })).toEqual(['b']);
    expect(ids2({ source: 'grok_bot' })).toEqual(['a']); expect(ids2({ status: 'bought' })).toEqual(['c']);
    expect(ids2({ q: 'ROSE' })).toEqual(['c']); expect(ids2({ category: 'shirt', maxPriceDkk: 500, q: 'blue' })).toEqual(['a']);
  });
  it('a price cap excludes items with no price', () => { expect(ids2({ maxPriceDkk: 1000 })).toEqual(['a', 'b']); });
});
