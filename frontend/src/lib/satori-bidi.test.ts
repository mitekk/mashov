import { describe, expect, it } from 'vitest';
import { toVisualOrder } from './satori-bidi';

/**
 * Satori, the renderer behind `next/og`'s ImageResponse, does not implement the
 * Unicode bidirectional algorithm. It draws code points in logical order,
 * left to right, so Hebrew comes out mirrored -- `מרכז הורים` renders as
 * `םירוה זכרמ`. `direction: 'rtl'` does not change this; both were measured
 * against a real build before this helper existed.
 *
 * So the card's strings are reordered before Satori sees them. That is only
 * sound for a pure RTL run, which is why the guard below is the important part:
 * the day someone adds a Latin word or a digit to the card, this must fail the
 * build rather than ship a subtly scrambled image nobody looks at.
 */
describe('toVisualOrder', () => {
  it('reverses a Hebrew run so Satori draws it the right way round', () => {
    expect(toVisualOrder('מרכז הורים')).toBe('םירוה זכרמ');
  });

  it('carries neutral punctuation to the correct visual side', () => {
    // The comma follows `ציונים` logically, so in a right-to-left reading it
    // sits to the LEFT of it on screen.
    expect(toVisualOrder('ציונים, שיעורי בית')).toBe('תיב ירועיש ,םינויצ');
  });

  it('is its own inverse, which is what makes the source string readable', () => {
    const logical = 'ציונים, שיעורי בית ומסרים במקום אחד';

    expect(toVisualOrder(toVisualOrder(logical))).toBe(logical);
  });

  it('refuses Latin letters, which a plain reversal would scramble', () => {
    // `Mashov מרכז` reversed puts the Latin word backwards AND on the wrong
    // side. Real bidi would keep the Latin run in its own direction; this
    // helper cannot, so it must not pretend to.
    expect(() => toVisualOrder('Mashov מרכז')).toThrow(/latin|bidi|visual order/i);
  });

  it('refuses digits for the same reason', () => {
    expect(() => toVisualOrder('מרכז 2026')).toThrow(/digit|bidi|visual order/i);
  });

  it('refuses combining marks, which a reversal would detach from their letter', () => {
    // Hebrew nikud are combining code points that follow their base letter.
    // Reversed, each one lands on the letter before it instead.
    expect(() => toVisualOrder('שָׁלוֹם')).toThrow(/combining|bidi|visual order/i);
  });

  it('refuses an emoji, whose modifiers do not survive a reversal', () => {
    // U+FE0F (variation selector) and U+200D (ZWJ) follow the character they
    // modify. Reversed, a selector lands before its base and a ZWJ sequence
    // comes apart. Neither is a Hebrew combining mark, so a blacklist of
    // Hebrew marks would wave both through -- which is why the guard is an
    // allowlist. A tagline gaining an emoji is a very plausible edit.
    expect(() => toVisualOrder('מרכז הורים ❤️')).toThrow(/visual order/i);
    expect(() => toVisualOrder('מרכז 👨‍👩‍👧')).toThrow(/visual order/i);
  });

  it('refuses non-ASCII left-to-right scripts, not just Latin', () => {
    // Cyrillic, Greek and CJK all read left-to-right and would be reversed
    // wholesale. `/[A-Za-z]/` sees none of them.
    expect(() => toVisualOrder('מרכז Привет')).toThrow(/visual order/i);
    expect(() => toVisualOrder('מרכז 東京')).toThrow(/visual order/i);
  });

  it('refuses digits that are not ASCII or Arabic-Indic', () => {
    expect(() => toVisualOrder('מרכז ٢٠٢٦')).toThrow(/visual order/i);
    expect(() => toVisualOrder('מרכז २०२६')).toThrow(/visual order/i);
  });

  it('accepts the punctuation the card actually uses', () => {
    // Guarding by allowlist is only useful if the allowlist covers real copy.
    // These are the neutrals a Hebrew line legitimately carries.
    expect(() => toVisualOrder('מרכז הורים: ציונים, שיעורים — והודעות (אחד)')).not.toThrow();
    // Hebrew's own punctuation: geresh, gershayim, maqaf. All bidi class R or
    // symmetric, so reversal places them correctly.
    expect(() => toVisualOrder('צה״ל ו׳ אב-גד')).not.toThrow();
  });
});
