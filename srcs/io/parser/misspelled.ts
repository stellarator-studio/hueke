// Lines that read as postings but are misspelled declarations (docs/dsl/lexical.md, "Error
// recovery"), such as `inclde accounts.hueke`: taken for postings, they would drop the transaction
// above them.

const DECLARATIONS = [
  "option",
  "account-root",
  "commodity",
  "account",
  "entity",
  "metadata",
  "include",
  "rule",
  "module",
  "schedule",
  "installment",
];
/** From this length on, a keyword may be two edits away. */
const LONG = 8;
/**
 * The first word of an amount: a number, an expression, or a number after a currency symbol; or a
 * slot of a template line, such as `amount` or `-interest`.
 */
const AMOUNT = /^-?[\d(]|^-?(?:amount|interest|fee)$|^-$|\p{Sc}/u;

/** The declaration keyword that `word` misspells, when what follows it is not an amount. */
export function misspelled(word: string, next: string): string | undefined {
  if (AMOUNT.test(next)) return undefined;
  return DECLARATIONS.find((k) => {
    const n = edits(word, k);
    return n > 0 && n <= (k.length >= LONG ? 2 : 1);
  });
}

/** Characters added, left out or changed, and neighbors swapped, from `a` to `b`. */
function edits(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return Infinity;
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      let least = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (same ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        least = Math.min(least, (before[j - 2] ?? 0) + 1);
      next.push(least);
    }
    before = row;
    row = next;
  }
  return row[b.length] ?? Infinity;
}
