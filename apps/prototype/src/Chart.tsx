import { CLASS_INFO, Cell, Dir, Move, Table, cellName } from '@blockade/engine';
import { CLASS_GLYPH, SEAT_COLORS } from './lib';

const M = 40;
const S = 100;
const cx = (c: number) => M + c * S;
const cy = (r: number) => M + r * S;

export interface Marker {
  key: string;
  seat: number;
  pos: Cell;
  label: string;
}

interface Props {
  table: Table;
  me: number;
  highlightLane?: number | null;
  selected?: number | null;
  queued?: Move[];
  canMove?: boolean;
  reveal?: boolean;
  markers?: Marker[];
  onSelect?: (boat: number) => void;
  onTarget?: (boat: number, dirs: Dir[]) => void;
}

function stepCell(p: Cell, d: Dir): Cell {
  if (d === 1) return { r: Math.max(0, p.r - 1), c: p.c };
  if (d === 2) return { r: Math.min(3, p.r + 1), c: p.c };
  if (d === 3) return { r: p.r, c: Math.max(0, p.c - 1) };
  if (d === 4) return { r: p.r, c: Math.min(3, p.c + 1) };
  return p;
}

/** Cells a boat can reach with its step allowance, and the directions to get there. */
export function reachable(from: Cell, steps: number): { cell: Cell; dirs: Dir[] }[] {
  const out = new Map<string, { cell: Cell; dirs: Dir[] }>();
  const dirs: Dir[] = [1, 2, 3, 4];
  for (const a of dirs) {
    const c1 = stepCell(from, a);
    const k1 = `${c1.r},${c1.c}`;
    if (!(c1.r === from.r && c1.c === from.c) && !out.has(k1)) out.set(k1, { cell: c1, dirs: [a] });
    if (steps > 1)
      for (const b of dirs) {
        const c2 = stepCell(c1, b);
        const k2 = `${c2.r},${c2.c}`;
        if (!(c2.r === from.r && c2.c === from.c) && !out.has(k2)) out.set(k2, { cell: c2, dirs: [a, b] });
      }
  }
  return [...out.values()];
}

export function previewPos(t: Table, me: number, queued: Move[]): Cell[] {
  const pos = t.seats[me].boats.map((b) => ({ ...b.pos }));
  for (const m of queued) {
    const b = t.seats[me].boats[m.boat];
    if (b.grounded) continue;
    let p = pos[m.boat];
    for (const d of m.dirs.slice(0, CLASS_INFO[b.cls].steps)) p = stepCell(p, d);
    pos[m.boat] = p;
  }
  return pos;
}

const SLOT = [
  [-24, -14],
  [24, -14],
  [-24, 30],
  [24, 30],
];

export default function Chart({ table: t, me, highlightLane, selected, queued = [], canMove, reveal, markers = [], onSelect, onTarget }: Props) {
  const preview = previewPos(t, me, queued);
  const seatsToDraw = reveal ? t.seats.map((s) => s.id) : [me];
  // Slots per cell so boats sharing a cell do not overlap.
  const slotCount = new Map<string, number>();
  const slotFor = (p: Cell) => {
    const k = `${p.r},${p.c}`;
    const n = slotCount.get(k) ?? 0;
    slotCount.set(k, n + 1);
    return SLOT[n % 4];
  };
  const sel = selected !== null && selected !== undefined ? t.seats[me].boats[selected] : null;
  const targets = sel && canMove && sel.alive ? reachable(preview[sel.id], CLASS_INFO[sel.cls].steps) : [];

  return (
    <svg className="chart" viewBox="0 0 460 460" role="img" aria-label="The strait: a 4 by 4 chart">
      <defs>
        <pattern id="fogpat" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(30)">
          <rect width="10" height="10" fill="rgba(160,190,205,0.05)" />
          <line x1="0" y1="0" x2="0" y2="10" stroke="rgba(160,190,205,0.06)" strokeWidth="4" />
        </pattern>
        <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" fill="var(--you)" />
        </marker>
      </defs>
      {['A', 'B', 'C', 'D'].map((l, r) => (
        <text key={l} className="label" x={18} y={cy(r) + S / 2 + 5} textAnchor="middle">
          {l}
        </text>
      ))}
      {[1, 2, 3, 4].map((l, c) => (
        <text key={l} className="label" x={cx(c) + S / 2} y={26} textAnchor="middle">
          {l}
        </text>
      ))}
      {[0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => <rect key={`${r}${c}`} className="cell" x={cx(c)} y={cy(r)} width={S} height={S} />))}
      {highlightLane !== null && highlightLane !== undefined &&
        (highlightLane < 4 ? (
          <rect className="lane-hl" x={cx(0)} y={cy(highlightLane)} width={S * 4} height={S} rx="6" />
        ) : (
          <rect className="lane-hl" x={cx(highlightLane - 4)} y={cy(0)} width={S} height={S * 4} rx="6" />
        ))}
      {!reveal && <rect className="fog" x={M} y={M} width={S * 4} height={S * 4} />}

      {reveal &&
        t.reefs.map((r, i) => (
          <g key={`reef${i}`} opacity="0.85">
            <path d={`M${cx(r.c) + 18} ${cy(r.r) + 82} l10 -14 l8 9 l10 -18 l9 14 l9 -8 l10 17 z`} fill="#3d4b55" stroke="#8aa0ad" strokeWidth="1" />
            <text x={cx(r.c) + 50} y={cy(r.r) + 96} textAnchor="middle" fontSize="10" fill="#8aa0ad">
              reef
            </text>
          </g>
        ))}
      {t.coves.map((c, i) =>
        reveal || (c.claimed && c.by?.seat === me) ? (
          <g key={`cove${i}`}>
            <circle cx={cx(c.pos.c) + 50} cy={cy(c.pos.r) + 50} r="38" fill="none" stroke="var(--brass)" strokeDasharray={c.claimed ? '0' : '5 4'} strokeWidth="1.5" opacity="0.8" />
            <text x={cx(c.pos.c) + 50} y={cy(c.pos.r) + 12} textAnchor="middle" fontSize="10" fill="var(--brass)">
              cove{c.claimed ? ' · found' : ''}
            </text>
          </g>
        ) : null,
      )}

      {reveal &&
        t.seats.flatMap((s) =>
          s.boats.map((b) => {
            if (b.track.length < 2) return null;
            const pts = b.track.map((p) => `${cx(p.c) + 50 + (s.id - 1.5) * 6},${cy(p.r) + 50 + (b.id - 1.5) * 6}`).join(' ');
            return <polyline key={`tr${s.id}-${b.id}`} points={pts} fill="none" stroke={SEAT_COLORS[s.id]} strokeWidth="2" strokeOpacity="0.55" strokeLinejoin="round" />;
          }),
        )}

      {markers.map((m) => (
        <g key={m.key} transform={`translate(${cx(m.pos.c) + 50} ${cy(m.pos.r) + 50})`}>
          <path d="M0 -12 L12 0 L0 12 L-12 0 z" fill="none" stroke={SEAT_COLORS[m.seat]} strokeWidth="2" strokeDasharray="3 2" />
          <text y="24" textAnchor="middle" fontSize="9.5" fill={SEAT_COLORS[m.seat]}>
            {m.label}
          </text>
        </g>
      ))}

      {targets.map(({ cell, dirs }) => {
        const extra = queued.filter((q) => q.boat !== selected).length >= 1;
        return (
          <g key={`t${cell.r}${cell.c}`} onClick={() => onTarget?.(selected!, dirs)}>
            <rect className="target" x={cx(cell.c) + 4} y={cy(cell.r) + 4} width={S - 8} height={S - 8} rx="8" />
            <text x={cx(cell.c) + 50} y={cy(cell.r) + 94} textAnchor="middle" fontSize="10" fill={extra ? 'var(--heat)' : 'var(--you)'} pointerEvents="none">
              {extra ? `to ${cellName(cell)} · +1 heat` : `to ${cellName(cell)}`}
            </text>
          </g>
        );
      })}

      {seatsToDraw.flatMap((sid) =>
        t.seats[sid].boats.map((b) => {
          if (!b.alive && !reveal) return null;
          const isMe = sid === me;
          const pos = isMe && !reveal ? preview[b.id] : b.pos;
          const [ox, oy] = slotFor(pos);
          const x = cx(pos.c) + 50 + ox;
          const y = cy(pos.r) + 50 + oy;
          const moved = isMe && !reveal && (pos.r !== b.pos.r || pos.c !== b.pos.c);
          const color = SEAT_COLORS[sid];
          const isSel = isMe && selected === b.id;
          return (
            <g key={`b${sid}-${b.id}`} style={{ cursor: isMe && !reveal ? 'pointer' : 'default' }} onClick={() => isMe && !reveal && onSelect?.(b.id)} opacity={b.alive ? 1 : 0.35}>
              {moved && (
                <line x1={cx(b.pos.c) + 50} y1={cy(b.pos.r) + 50} x2={x} y2={y} stroke="var(--you)" strokeDasharray="4 3" markerEnd="url(#arrow)" />
              )}
              <circle cx={x} cy={y} r={isSel ? 17 : 15} fill="#0b1822" stroke={color} strokeWidth={isSel ? 3 : 2} strokeDasharray={moved ? '4 3' : undefined} />
              <text x={x} y={y + 5} textAnchor="middle" fontSize="15" fill={color}>
                {CLASS_GLYPH[b.cls]}
              </text>
              <text className="boat-name" x={x} y={y - 20} textAnchor="middle">
                {b.name}
              </text>
              {b.heat > 0 &&
                Array.from({ length: b.heat }).map((_, i) => <circle key={i} cx={x - 6 + i * 7} cy={y + 22} r="3" fill="var(--heat)" />)}
              {b.grounded && (
                <text x={x} y={y + 30} textAnchor="middle" fontSize="9" fill="var(--heat)">
                  aground
                </text>
              )}
              {b.seized && (
                <text x={x} y={y + 30} textAnchor="middle" fontSize="9" fill="var(--seized)">
                  seized
                </text>
              )}
            </g>
          );
        }),
      )}
    </svg>
  );
}
