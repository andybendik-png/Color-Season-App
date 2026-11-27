import { SEASONS } from '../data/seasons';
import { personSeasonId, type SavedAnalysis } from '../storage/analyses';
import type { SubSeasonId } from '../data/types';

export interface TargetChoice { id: SubSeasonId; person?: string }
const nameOf = (id: string) => SEASONS.find((s) => s.id === id)?.name ?? id;
const enc = (t: TargetChoice | null) => (t ? (t.person ? `p:${t.person}` : `s:${t.id}`) : '');

/** Pick "best fit", one of the 12 seasons, or a saved person (their season). */
export function SeasonTargetSelect({ people, value, onChange, label = 'Judge against' }: { people: SavedAnalysis[]; value: TargetChoice | null; onChange: (t: TargetChoice | null) => void; label?: string }) {
  return (
    <label className="field"><span>{label}</span>
      <select value={enc(value)} onChange={(e) => {
        const v = e.target.value;
        if (!v) return onChange(null);
        if (v.startsWith('s:')) return onChange({ id: v.slice(2) as SubSeasonId });
        const p = people.find((x) => x.name === v.slice(2));
        if (p) onChange({ id: personSeasonId(p) as SubSeasonId, person: p.name });
      }}>
        <option value="">Best fit (all 12 seasons)</option>
        {people.length > 0 && <optgroup label="People">{people.map((p) => <option key={p.id} value={`p:${p.name}`}>{p.name} — {nameOf(personSeasonId(p))}</option>)}</optgroup>}
        <optgroup label="Seasons">{SEASONS.map((s) => <option key={s.id} value={`s:${s.id}`}>{s.name}</option>)}</optgroup>
      </select>
    </label>
  );
}
export { nameOf as seasonName };
