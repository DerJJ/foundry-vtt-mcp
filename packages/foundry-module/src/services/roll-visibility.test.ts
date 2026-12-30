import { afterEach, describe, expect, it, vi } from 'vitest';
import { combatControl } from './table-actions.js';
import { visibilityOption } from './roll-visibility.js';

const v14 = { CONFIG: { ChatMessage: { modes: { public: {}, gm: {}, blind: {} } } } };

describe('visibilityOption', () => {
  it('uses the name the running Foundry knows', () => {
    expect(visibilityOption('blind', v14)).toEqual({ messageMode: 'blind' });
    expect(visibilityOption('blind', {})).toEqual({ rollMode: 'blindroll' });
    expect(visibilityOption('public', {})).toEqual({ rollMode: 'publicroll' });
  });

  it('hides a roll rather than publish it when the visibility is unknown', () => {
    expect(visibilityOption('none', v14)).toEqual({ messageMode: 'gm' });
    expect(visibilityOption('toString', {})).toEqual({ rollMode: 'gmroll' });
  });
});

describe('initiative', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is rolled for the GM only and without a dialog', async () => {
    const combat: any = { id: 'c', scene: { id: 's' }, active: true, turns: [], rollNPC: vi.fn() };
    const scene = { id: 's', name: 'Arena', tokens: { contents: [] } };
    vi.stubGlobal('CONFIG', v14.CONFIG);
    vi.stubGlobal('game', {
      user: { isGM: true },
      scenes: { active: scene },
      combats: { contents: [combat], get: () => combat },
    });
    await combatControl({ action: 'roll-initiative' });
    expect(combat.rollNPC).toHaveBeenCalledWith({
      skipDialog: true,
      messageMode: 'gm',
      messageOptions: { messageMode: 'gm' },
    });
  });
});
