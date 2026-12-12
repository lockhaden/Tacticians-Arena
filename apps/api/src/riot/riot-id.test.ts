import { describe, expect, it } from 'vitest';
import { normalizeRiotId, riotAccountRequestSchema } from '@tacticians-arena/contracts';

// "Café" with a precomposed é (U+00E9) and with e + combining acute (U+0301).
const composed = 'Café';
const decomposed = 'Café';

describe('Riot ID normalization', () => {
  it('matches the same name typed with composed and decomposed accents', () => {
    expect(composed).not.toBe(decomposed);
    expect(normalizeRiotId(decomposed, 'EUW')).toBe(normalizeRiotId(composed, 'euw'));
  });

  it('stores the game name and tag line in NFC', () => {
    const parsed = riotAccountRequestSchema.parse({
      gameName: ` ${decomposed}Ta `,
      tagLine: '#Tést',
      platform: 'EUW1',
    });
    expect(parsed.gameName).toBe(`${composed}Ta`);
    expect(parsed.tagLine).toBe('Tést');
  });

  it('counts length after normalizing', () => {
    // 16 visible letters, 17 code points before NFC.
    const name = `${'a'.repeat(15)}é`;
    expect(
      riotAccountRequestSchema.safeParse({ gameName: name, tagLine: 'EUW', platform: 'EUW1' })
        .success,
    ).toBe(true);
  });
});
