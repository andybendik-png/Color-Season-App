import type { PhotoPick } from '../storage/colourHistory';

/** Ring (and optional colour dot) drawn over a photo at a stored picker position. Parent must be position: relative. */
export function PhotoRing({ pick, fill }: { pick?: PhotoPick; fill?: string }) {
  if (!pick) return null;
  return (
    <span className="ring" style={{ left: `${pick.x * 100}%`, top: `${pick.y * 100}%`, width: `${pick.r * 200}%` }} aria-hidden>
      {fill && <span className="ring__fill" style={{ background: fill }} />}
    </span>
  );
}
