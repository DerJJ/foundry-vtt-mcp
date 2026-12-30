import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeTurn } from './combat-settle.js';

describe('changeTurn', () => {
  const listeners = new Map<number, [string, (doc: any) => void]>();
  const emit = (hook: string, doc: any) => {
    for (const [name, fn] of listeners.values()) if (name === hook) fn(doc);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    let id = 0;
    vi.stubGlobal('Hooks', {
      on: (hook: string, fn: any) => (listeners.set(++id, [hook, fn]), id),
      off: (_hook: string, which: number) => listeners.delete(which),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    listeners.clear();
  });

  /** How long changeTurn takes while `after` lists the times at which updates arrive. */
  async function duration(after: number[], doc: any = { parent: { id: 'c' } }) {
    const from = Date.now();
    let took = -1;
    const done = changeTurn('c', async () => undefined).then(() => (took = Date.now() - from));
    for (const at of after) setTimeout(() => emit('updateCombatant', doc), at);
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(listeners.size).toBe(0);
    return took;
  }

  it('waits until no update of the fight has arrived for a moment', async () => {
    expect(await duration([])).toBeLessThan(300);
    const took = await duration([100, 250]);
    expect(took).toBeGreaterThanOrEqual(450);
    expect(took).toBeLessThan(600);
  });

  it('does not wait for other fights, nor forever', async () => {
    expect(await duration([100, 250], { parent: { id: 'other' } })).toBeLessThan(300);
    expect(await duration(Array.from({ length: 90 }, (_, i) => i * 100))).toBeLessThan(2700);
  });

  it('removes its listeners when the change fails', async () => {
    await expect(
      changeTurn('c', async () => {
        throw new Error('no');
      })
    ).rejects.toThrow('no');
    expect(listeners.size).toBe(0);
  });
});
