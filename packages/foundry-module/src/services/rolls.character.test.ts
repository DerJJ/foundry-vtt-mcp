import { afterEach, describe, expect, it, vi } from 'vitest';
import { characterOf, postRoll } from './rolls.js';

describe('characterOf', () => {
  afterEach(() => vi.unstubAllGlobals());
  const actor = (name: string, type: string, owned = true) => ({
    name,
    type,
    testUserPermission: () => owned,
  });
  const world = (...actors: any[]) => vi.stubGlobal('game', { actors });

  it('is the character assigned to the player', () => {
    const mira = actor('Mira', 'character');
    world(actor('Village Shop', 'loot'), actor('Other', 'character'), mira);
    expect(characterOf({ character: mira })).toBe(mira);
  });

  it('is an owned character otherwise, never a merchant or loot', () => {
    world(
      actor('Village Shop', 'loot'),
      actor('Not mine', 'character', false),
      actor('Mine', 'character')
    );
    expect(characterOf({}).name).toBe('Mine');
    world(actor('Village Shop', 'loot'));
    expect(characterOf({})).toBeUndefined();
    expect(characterOf({ isGM: true, character: {} })).toBeUndefined();
  });
});

describe('postRoll', () => {
  afterEach(() => vi.unstubAllGlobals());
  /** Foundry applies the visibility last: public clears the recipients, gm sets them to the GMs. */
  const roll = {
    toMessage: async (data: any, { messageMode, create }: any) => {
      expect(create).toBe(false);
      return { ...data, whisper: messageMode === 'gm' ? ['gm'] : [] };
    },
  };

  it('whispers a private roll to the player and the GM, and shows a public one to everybody', async () => {
    const create = vi.fn();
    vi.stubGlobal('ChatMessage', { create });
    vi.stubGlobal('CONFIG', { ChatMessage: { modes: {} } });
    await postRoll(roll, { flavor: 'x' }, ['player', 'gm']);
    expect(create).toHaveBeenLastCalledWith({ flavor: 'x', whisper: ['player', 'gm'] });
    await postRoll(roll, { flavor: 'x' }, []);
    expect(create).toHaveBeenLastCalledWith({ flavor: 'x', whisper: [] });
  });
});
