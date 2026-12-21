// Bounded edit distance for spotting misspelled option names ("Firebsae" for "Firebase").
// Optimal string alignment (Damerau-Levenshtein with adjacent transpositions), so a swapped
// pair of letters costs 1. Pure and dependency-free, like the rest of src/engine.

/**
 * Edit distance between a and b, or Infinity as soon as it must exceed maxDist.
 * @param {string} a
 * @param {string} b
 * @param {number} maxDist
 * @returns {number}
 */
export function boundedDistance(a, b, maxDist) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return Infinity;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d = Array.from({ length: rows }, () => new Uint8Array(cols));
  for (let i = 0; i < rows; i++) d[i][0] = i;
  for (let j = 0; j < cols; j++) d[0][j] = j;

  for (let i = 1; i < rows; i++) {
    let rowMin = Infinity;
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, d[i - 2][j - 2] + 1);
      }
      d[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    // every later cell is at least this row's minimum, transpositions included
    if (rowMin > maxDist) return Infinity;
  }
  const dist = d[a.length][b.length];
  return dist <= maxDist ? dist : Infinity;
}

/** How many edits a word of this length may carry and still count as a misspelling. */
export function fuzzyLimit(length) {
  if (length >= 9) return 2;
  if (length >= 4) return 1;
  return 0;
}

/**
 * The one vocabulary term closest to `word`, within its edit limit, or null when there is
 * none or two different terms are equally close (ambiguous: better to say nothing).
 * Words of 4-5 letters must also share their first letter with the term.
 * @param {string} word
 * @param {Iterable<string>} vocab
 * @param {number} [limit]
 */
export function closestTerm(word, vocab, limit = fuzzyLimit(word.length)) {
  if (!limit) return null;
  let best = null;
  let bestDist = Infinity;
  let tied = false;
  for (const term of vocab) {
    if (term.length < 4 || term === word) continue;
    if (word.length <= 5 && term[0] !== word[0]) continue;
    const dist = boundedDistance(word, term, limit);
    if (dist === Infinity) continue;
    if (dist < bestDist) {
      best = term;
      bestDist = dist;
      tied = false;
    } else if (dist === bestDist && term !== best) {
      tied = true;
    }
  }
  return best && !tied ? best : null;
}
