import { SEASONS } from '../data/seasons';
import type { FaceSession } from '../hooks/useFaceSession';

/** Name the person, optionally override the season, save as this person or as a new one. */
export function PersonBar({ session: s, onSaved }: { session: FaceSession; onSaved: () => void }) {
  const top = (s.combined ?? s.colour?.ranking)?.[0];
  return (
    <div className="card personbar">
      <label className="field"><span>Person</span><input value={s.personName} onChange={(e) => s.setPersonName(e.target.value)} placeholder="Name, e.g. Anna" /></label>
      <label className="field"><span>Season for this person</span>
        <select value={s.seasonOverride ?? ''} onChange={(e) => s.setSeasonOverride(e.target.value || null)}>
          <option value="">Analyser{top ? `: ${top.name}` : ''}</option>
          {SEASONS.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </label>
      <div className="row gap wrap">
        <button className="btn btn--primary" style={{ flex: 1 }} disabled={!s.colour || s.saving} onClick={async () => { if (await s.save(false)) onSaved(); }}>
          {s.saving ? 'Saving…' : s.currentId ? 'Update this person' : 'Save person'}</button>
        {s.currentId && <button className="btn" disabled={!s.colour || s.saving} onClick={async () => { if (await s.save(true)) onSaved(); }}>Save as new person</button>}
      </div>
    </div>
  );
}
