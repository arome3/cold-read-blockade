// The caster: one line per public event, for spectators and the table log.
import { LANES } from '@blockade/engine';
import { laneLabel } from '../lib';

let names: string[] = [];
const who = (s: number, me = -1) => (s === me ? 'You' : names[s] ?? `Seat ${s + 1}`);
/** `seatNames`: known names for seats (a saved replay knows who sat where); others read "Seat N". */
export function commentary(events: any[], me = -1, seatNames: string[] = []): string[] {
  names = seatNames;
  const out: string[] = [];
  for (const e of events) {
    const r = `R${e.round ?? '-'}`;
    switch (e.type) {
      case 'bid': out.push(`${r} · ${who(e.seat, me)} bids ${e.q} hulls in ${laneLabel(e.lane)}`); break;
      case 'call': out.push(`${r} · ${who(e.seat, me)} calls ${who(e.bidder, me)}: are there really ${e.q} in ${LANES[e.lane]}?`); break;
      case 'verdict': out.push(`${r} · The patrol searches ${LANES[e.lane]}: ${e.pass ? `PASS, the bid stands; ${who(e.caller, me)} takes a strike` : `SEIZED, the bid was a bluff; ${who(e.bidder, me)} takes a strike`}`); break;
      case 'spotted': out.push(`${r} · A flare: ${who(e.seat, me)}'s boat ${e.boat + 1} is spotted at ${'ABCD'[e.row - 1] ?? '?'}${e.col}`); break;
      case 'ping': out.push(`${r} · ${who(e.seat, me)} pings ${who(e.target, me)}`); break;
      case 'surrender': out.push(`${r} · ${who(e.seat, me)} scuttles a boat`); break;
      case 'moved': out.push(`${r} · ${who(e.seat, me)} moves under cover${e.second ? ' (a second move, heat rising)' : ''}`); break;
      case 'out': out.push(`${who(e.seat, me)} is out of the strait`); break;
    }
  }
  return out;
}
