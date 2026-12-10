import { describe, expect, it } from 'vitest';
import { judgeDealing } from '../src/fairness';

const LOBBY = '0xEb4F6BC1A644fc5Fd57569d982129621C623AA18';
const base = { isTable: true, preset: false, modded: false, creator: '0x00000000000000000000000000000000000000aa', open: false };

describe('judgeDealing', () => {
  it('refuses a contract the factory never made', () => {
    expect(judgeDealing({ ...base, isTable: false }, [LOBBY])).toEqual({ fair: false, reason: 'not-a-table' });
  });
  it('refuses preset hazards and modded seats', () => {
    expect(judgeDealing({ ...base, preset: true }, [LOBBY])).toEqual({ fair: false, reason: 'preset' });
    expect(judgeDealing({ ...base, modded: true }, [LOBBY])).toEqual({ fair: false, reason: 'modded' });
  });
  it('treats a Lobby table as fair by contract, even while open', () => {
    expect(judgeDealing({ ...base, open: true, creator: LOBBY.toLowerCase() }, [LOBBY])).toEqual({ fair: true, by: 'contract', final: true });
  });
  it('keeps a player-made open table provisional until it starts', () => {
    expect(judgeDealing({ ...base, open: true }, [LOBBY])).toEqual({ fair: true, by: 'checked', final: false });
    expect(judgeDealing({ ...base, open: false }, [LOBBY])).toEqual({ fair: true, by: 'checked', final: true });
  });
});
