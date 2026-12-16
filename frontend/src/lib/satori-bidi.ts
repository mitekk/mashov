/**
 * Put a right-to-left string into visual order, for Satori only.
 *
 * WHY THIS EXISTS. `next/og`'s `ImageResponse` renders through Satori, which
 * does not implement the Unicode bidirectional algorithm: it draws code points
 * in logical order, left to right. Hebrew therefore comes out mirrored --
 * `מרכז הורים` renders as `םירוה זכרמ`. Setting `direction: 'rtl'` on the
 * element changes nothing; both were measured against a real build by rendering
 * the card and looking at the PNG, which is the only way this class of bug is
 * visible at all. There is no error and no warning.
 *
 * Reversing the code points is a correct reordering for ONE case: a run that is
 * entirely right-to-left, with neutral characters (spaces, punctuation) around
 * it. That is exactly what the card's two lines are. Anything else throws
 * rather than render something subtly scrambled that nobody re-checks -- and
 * the check is an ALLOWLIST, because the set of things that break a reversal
 * (Latin, digits, combining marks, emoji modifiers, every other LTR script) is
 * open-ended and a blacklist silently misses whatever it did not enumerate.
 *
 * ONE MORE ASSUMPTION, not checked here: a single unwrapped line. If a string
 * ever wraps inside Satori, the reversed text wraps at the wrong offsets and
 * the lines come out in reversed vertical order. Both of the card's lines fit
 * on one line at its width today; a longer one needs more than this function.
 *
 * NOWHERE ELSE SHOULD CALL THIS. The app itself renders in a browser, which has
 * a real bidi implementation; `dir="rtl"` on <html> is all the rest of the app
 * needs. This is a workaround for one renderer, scoped to the one file that
 * uses it.
 */

/**
 * What a line may contain. ALLOWLIST, not blacklist, and that distinction is
 * the point of this function.
 *
 * A blacklist of "Latin, digits, Hebrew combining marks" waves through
 * everything nobody thought of: an emoji variation selector (U+FE0F) or a ZWJ,
 * which follow the character they modify and come apart when reversed; Cyrillic,
 * Greek and CJK, which read left-to-right and would be reversed wholesale;
 * Devanagari digits. Each of those renders a scrambled card with no error.
 *
 * So: Hebrew letters and Hebrew punctuation, plus the neutral punctuation a
 * Hebrew line legitimately carries. Anything else is refused by name.
 */
const ALLOWED_CODE_POINT =
  /[\u05D0-\u05EA\u05F0-\u05F4\u05BE\uFB1D-\uFB4F \u00A0,.:;!?()[\]{}\-\u2013\u2014'"\u201C\u201D\u2018\u2019/]/;

/** At least one of these, or the string had no business being reordered. */
const RTL_LETTER = /[\u05D0-\u05EA\u05F0-\u05F2\uFB1D-\uFB4F]/;

export function toVisualOrder(text: string): string {
  for (const char of text) {
    if (!ALLOWED_CODE_POINT.test(char)) {
      throw new Error(
        `toVisualOrder cannot place ${JSON.stringify(char)} (U+${char
          .codePointAt(0)!
          .toString(16)
          .toUpperCase()
          .padStart(4, '0')}) in visual order, in ${JSON.stringify(text)}. ` +
          'It reverses code points, which is only correct for a run of Hebrew ' +
          'and neutral punctuation: a Latin or digit run would be drawn ' +
          'backwards and on the wrong side, and a combining mark or emoji ' +
          'modifier would attach to the wrong character. Keep the card text ' +
          'pure Hebrew, or render that line as an image.',
      );
    }
  }

  if (!RTL_LETTER.test(text)) {
    throw new Error(
      `toVisualOrder expects a right-to-left run, got ${JSON.stringify(text)}. ` +
        'A left-to-right string needs no reordering and must not be reversed.',
    );
  }

  // `[...text]` and not `.split('')`: iterating the string yields whole code
  // points, so anything outside the BMP survives instead of having its
  // surrogate halves swapped.
  return [...text].reverse().join('');
}
