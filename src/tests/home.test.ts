import { describe, expect, it } from 'vitest';
import { DEFAULT_NAV, HOME_ITEMS, MAX_NAV, sanitiseNav } from '../components/Home';

describe('home navigation picker', () => {
  it('defaults are valid and in canonical order', () => { expect(sanitiseNav(DEFAULT_NAV)).toEqual(DEFAULT_NAV); });
  it('drops unknown/duplicate ids, keeps canonical order', () => { expect(sanitiseNav(['tryon', 'nope', 'scan', 'scan'])).toEqual(['scan', 'tryon']); });
  it('caps at MAX_NAV', () => { expect(sanitiseNav(HOME_ITEMS.map((h) => h.id)).length).toBe(MAX_NAV); });
  it('allows an empty selection and falls back to defaults for garbage', () => { expect(sanitiseNav([])).toEqual([]); expect(sanitiseNav('x')).toEqual(DEFAULT_NAV); });
});
