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
});
