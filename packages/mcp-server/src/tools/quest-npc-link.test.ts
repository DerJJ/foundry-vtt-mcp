import { describe, expect, it } from 'vitest';
import { addNpcLink } from './quest-creation.js';

describe('addNpcLink', () => {
  it('extends the list under Rewards & Status, also as Foundry stores it', () => {
    for (const heading of ['Rewards & Status', 'Rewards &amp; Status']) {
      const html = `<section><div><h3>${heading}</h3><ul><li>Gold</li></ul></div><h2>Later</h2><ul><li>x</li></ul></section>`;
      const out = addNpcLink(html, 'Mira', 'quest giver');
      expect(out).toContain(
        '<li>Gold</li><li><strong>Related NPCs:</strong></li><li><strong>Mira:</strong> quest giver</li></ul></div><h2>Later'
      );
      expect(addNpcLink(out, 'Tom', 'ally')).toContain(
        'quest giver</li><li><strong>Tom:</strong> ally</li></ul>'
      );
    }
  });

  it('adds a note where there is no such list, and extends it the next time', () => {
    const out = addNpcLink('<section><p>Text</p></section>', 'Mira', 'enemy');
    expect(out).toMatch(/^<section><p>Text<\/p><div class="gmnote">.*Mira.*<\/div><\/section>$/);
    const twice = addNpcLink(out, 'Tom', 'ally');
    expect(twice.match(/Related NPCs/g)).toHaveLength(1);
    expect(twice).toContain('Tom');
    expect(addNpcLink('', 'Mira', 'ally')).toContain('Mira');
  });

  it('takes a name as text, not as markup or a replacement pattern', () => {
    const out = addNpcLink('<ul></ul>', "A $& <b>'", 'ally');
    expect(out).toContain("A $&amp; &lt;b&gt;'");
    expect(out.startsWith('<ul></ul>')).toBe(true);
  });
});
