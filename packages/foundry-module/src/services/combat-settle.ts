/** Quiet time after which a turn change counts as done, and the longest wait for it. */
const QUIET_MS = 200;
const MAX_MS = 2500;

/**
 * Runs a change of turn and waits until the updates it causes have arrived.
 *
 * Foundry sends the current turn along with every update of a combatant and applies it when the
 * update comes back. Systems and modules write to combatants on each turn, so a second change of
 * turn made meanwhile is undone in this browser: the tracker jumps back, and the next step starts
 * from the wrong turn. A person rarely clicks that fast; a client that calls one action after the
 * other does.
 */
export async function changeTurn(
  combatId: string,
  change: () => Promise<unknown>,
  { quiet = QUIET_MS, max = MAX_MS } = {}
): Promise<void> {
  const hooks = (globalThis as any).Hooks;
  let last = Date.now();
  const touch = (id: unknown) => {
    if (id === combatId) last = Date.now();
  };
  const onCombat = hooks.on('updateCombat', (combat: any) => touch(combat?.id));
  const onCombatant = hooks.on('updateCombatant', (combatant: any) => touch(combatant?.parent?.id));
  try {
    await change();
    last = Date.now();
    const until = last + max;
    while (Date.now() - last < quiet && Date.now() < until) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  } finally {
    hooks.off('updateCombat', onCombat);
    hooks.off('updateCombatant', onCombatant);
  }
}
