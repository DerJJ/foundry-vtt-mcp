/**
 * Who sees a roll in chat. Foundry 14 calls this `messageMode` ("gm", "blind"); Foundry 13 called
 * it `rollMode` ("gmroll", "blindroll"). Core still translates the old name in some places, but
 * pf2e 8.7 ignores it, which posts a roll meant for the GM where every player can read it.
 */
export type RollVisibility = 'public' | 'gm' | 'blind';

const OLD_NAMES: Record<RollVisibility, string> = {
  public: 'publicroll',
  gm: 'gmroll',
  blind: 'blindroll',
};

/** The option for this Foundry: { messageMode } or { rollMode }. Anything unknown is GM only. */
export function visibilityOption(
  visibility: string,
  g: any = globalThis
): { messageMode: string } | { rollMode: string } {
  const mode = (Object.hasOwn(OLD_NAMES, visibility) ? visibility : 'gm') as RollVisibility;
  return g.CONFIG?.ChatMessage?.modes ? { messageMode: mode } : { rollMode: OLD_NAMES[mode] };
}
