import { describe, expect, it } from 'vitest';
import { toUpdateOperators } from './documents.js';

const del = Symbol('delete');
const g = { _del: del, _replace: (value: unknown) => ({ replaced: value }) };

describe('toUpdateOperators', () => {
  it('turns "-=key" into the delete operator, dotted or nested', () => {
    expect(
      toUpdateOperators(
        {
          'flags.-=some-poisons': null,
          flags: { 'some-reactions': { '-=uses': null, muted: false } },
        },
        g
      )
    ).toEqual({
      'flags.some-poisons': del,
      flags: { 'some-reactions': { uses: del, muted: false } },
    });
  });

  it('turns "==key" into the replace operator', () => {
    expect(toUpdateOperators({ 'flags.mod.==state': { a: 1 } }, g)).toEqual({
      'flags.mod.state': { replaced: { a: 1 } },
    });
  });

  it('leaves everything else alone, and the old spelling where Foundry has no operators', () => {
    const data = { name: 'x', 'system.hp.value': 3, list: [{ '-=a': null }] };
    expect(toUpdateOperators(data, g)).toEqual(data);
    const old = { 'flags.-=mod': null };
    expect(toUpdateOperators(old, {})).toBe(old);
  });
});
