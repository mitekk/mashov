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
 * it. That is exactly what the card's two lines are. It is wrong the moment a
 * Latin word, a digit, or a combining mark appears, so those throw rather than
 * render something subtly scrambled that nobody re-checks.
 *
 * NOWHERE ELSE SHOULD CALL THIS. The app itself renders in a browser, which has
 * a real bidi implementation; `dir="rtl"` on <html> is all the rest of the app
 * needs. This is a workaround for one renderer, scoped to the one file that
 * uses it.
 */

/** Hebrew letters, plus the presentation forms the font also covers. */
const RTL_LETTER = /[֐-׿יִ-ﭏ]/;
/** Marks that attach to the preceding base letter -- nikud, cantillation. */
const COMBINING_MARK = /[̀-֑ͯ-ֽֿׁ-ׂׄ-ׇׅ]/;
const LATIN_LETTER = /[A-Za-z]/;
const DIGIT = /[0-9٠-٩]/;

export function toVisualOrder(text: string): string {
  if (LATIN_LETTER.test(text)) {
    throw new Error(
      `toVisualOrder cannot place a Latin run: ${JSON.stringify(text)}. ` +
        'A plain reversal would draw it backwards and on the wrong side. ' +
        'Keep the card text pure Hebrew, or render that line as an image.',
    );
  }
  if (DIGIT.test(text)) {
    throw new Error(
      `toVisualOrder cannot place a digit run: ${JSON.stringify(text)}. ` +
        'Digits read left-to-right inside right-to-left text, which a plain ' +
        'reversal does not preserve.',
    );
  }
  if (COMBINING_MARK.test(text)) {
    throw new Error(
      `toVisualOrder cannot reverse combining marks: ${JSON.stringify(text)}. ` +
        'Reversed, each mark would attach to the letter before its own.',
    );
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
