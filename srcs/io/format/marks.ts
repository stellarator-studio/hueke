// markStatus and setOccurrence: the patches that change only the marks of written transactions
// and postings (docs/core/transactions.md, "Writing transactions"). Reads the initialized ledger
// as plain data; never writes files.

import type { PostingData, TransactionData } from "../../data/raw/model.js";
import type { SourcePath, TextPatch } from "../../data/source/source.js";
import type { Occurrence, Status, Transaction } from "../../data/model/types.js";
import type { Id } from "../../data/values/types.js";
import { named, patch, spanOf, written, writtenTransaction, type RecordLedger } from "./record.js";

export interface MarkStatusOptions {
  /** Transactions and postings, by ID. */
  readonly ids: readonly Id[];
  readonly status: Status;
}

export interface SetOccurrenceOptions {
  readonly id: Id;
  readonly occurrence: Occurrence;
}

const MARK: Record<Occurrence, "!" | "#" | undefined> = {
  occurred: undefined,
  planned: "!",
  cancelled: "#",
};

/** The patches that mark the transactions and postings `ids` with `status`. */
export function markStatus(ledger: RecordLedger, options: MarkStatusOptions): TextPatch[] {
  const fn = "markStatus";
  const { status } = options;
  if (ledger.modules.length === 0) throw new Error(`${fn}() needs an initialized ledger`);
  // What each transaction is asked: as a whole, or some of its written postings.
  const asked = new Map<Transaction, { whole: boolean; postings: Set<PostingData> }>();
  for (const id of options.ids) {
    const { transaction, posting } = named(ledger, fn, id);
    written(ledger, fn, transaction);
    if (status === "cleared" && transaction.occurrence !== "occurred")
      throw new Error(
        `${fn}(): ${transaction.id} is ${transaction.occurrence}, and cannot be cleared`,
      );
    let entry = asked.get(transaction);
    if (!entry) asked.set(transaction, (entry = { whole: false, postings: new Set() }));
    if (!posting) entry.whole = true;
    else if (!posting.origin) throw new Error(`${fn}(): ${id} is a generated posting`);
    else entry.postings.add(posting.origin);
  }

  const patches: TextPatch[] = [];
  for (const [transaction, { whole, postings }] of asked) {
    const { source, text, origin } = written(ledger, fn, transaction);
    const header = origin.mark === "*";
    const own = origin.postings.map((p) => p.cleared);
    let clearedHeader = header;
    let cleared = own;
    if (whole) {
      clearedHeader = status === "cleared";
      cleared = own.map(() => false);
    } else if (status === "cleared") {
      if (!header) cleared = origin.postings.map((p, i) => own[i] === true || postings.has(p));
    } else if (header) {
      // The header's `*` goes; every other posting keeps being cleared by its own.
      if (transaction.postings.some((p) => !p.origin))
        throw new Error(
          `${fn}(): ${transaction.id} takes postings from its template, which have no mark of their own`,
        );
      clearedHeader = false;
      cleared = origin.postings.map((p) => !postings.has(p));
    } else cleared = origin.postings.map((p, i) => own[i] === true && !postings.has(p));

    const marks = new Marks(fn, source, text, origin);
    if (clearedHeader !== header) marks.header(clearedHeader ? "*" : undefined);
    for (const [i, p] of origin.postings.entries())
      if ((cleared[i] ?? false) !== p.cleared) marks.posting(p, cleared[i] ?? false);
    patches.push(...marks.patches);
  }
  const order = (s: SourcePath): number => ledger.modules.indexOf(s);
  return patches.sort((a, b) => order(a.source) - order(b.source) || a.start - b.start);
}

/** The patches that make transaction `id` occurred, planned or cancelled. */
export function setOccurrence(ledger: RecordLedger, options: SetOccurrenceOptions): TextPatch[] {
  const fn = "setOccurrence";
  const { source, text, origin } = writtenTransaction(ledger, fn, options.id);
  const marks = new Marks(fn, source, text, origin);
  const mark = MARK[options.occurrence];
  if (mark === undefined) {
    if (origin.mark === "!" || origin.mark === "#") marks.header(undefined);
    return marks.patches;
  }
  if (origin.mark !== mark) marks.header(mark);
  // A planned or cancelled transaction cannot be cleared.
  for (const p of origin.postings) if (p.cleared) marks.posting(p, false);
  return marks.patches;
}

/** The patches of one transaction's marks, sorted by `start`. */
class Marks {
  readonly patches: TextPatch[] = [];

  constructor(
    private readonly fn: string,
    private readonly source: SourcePath,
    private readonly text: string,
    private readonly origin: TransactionData,
  ) {}

  /**
   * Writes the header mark after the time, with one space before it, in place of the one there;
   * without a mark, removes it with the space before it. What was joined to the time or to the old
   * mark, as in `2026-10-12 *%lunch`, gets one space before it, to stay a token of its own.
   */
  header(mark: "*" | "!" | "#" | undefined): void {
    const { start } = spanOf(this.fn, this.origin);
    const { effective, accounting } = this.origin;
    const time = accounting === undefined ? effective : `${effective}=${accounting}`;
    if (!this.text.startsWith(time, start)) this.lost();
    const after = start + time.length;
    let end = after;
    if (this.origin.mark !== undefined) {
      const m = /^[ \t]+/.exec(this.text.slice(after));
      end = after + (m?.[0].length ?? 0);
      if (this.text.charAt(end) !== this.origin.mark) this.lost();
      end += 1;
    }
    const joined = /\S/.test(this.text.charAt(end)) ? " " : "";
    this.add(after, end, `${mark === undefined ? "" : ` ${mark}`}${joined}`);
  }

  /**
   * Writes `* ` before the posting's account, or removes it with the spaces after it. When two or
   * more spaces separate the account from what follows, the gap gives two of them, while at least
   * two remain, or takes back as many as went, so that the amount keeps its column.
   */
  posting(p: PostingData, cleared: boolean): void {
    const { start, end: lineEnd } = spanOf(this.fn, p);
    let at = start;
    while (/[ \t]/.test(this.text.charAt(at))) at++;
    let account = at;
    if (p.cleared) {
      if (this.text.charAt(at) !== "*") this.lost();
      account = at + 1;
      while (/[ \t]/.test(this.text.charAt(account))) account++;
    }
    if (!this.text.startsWith(p.account, account)) this.lost();
    const gapStart = account + p.account.length;
    let gapEnd = gapStart;
    while (gapEnd < lineEnd && this.text.charAt(gapEnd) === " ") gapEnd++;
    const followed = gapEnd < lineEnd && !/[\r\n]/.test(this.text.charAt(gapEnd));
    const gap = followed ? gapEnd - gapStart : 0;
    if (cleared) {
      const spaces = gap >= 4 ? " ".repeat(gap - 2) : this.text.slice(gapStart, gapEnd);
      this.add(at, gapEnd, `* ${p.account}${spaces}`);
    } else {
      const spaces = gap >= 2 ? " ".repeat(gap + account - at) : this.text.slice(gapStart, gapEnd);
      this.add(at, gapEnd, `${p.account}${spaces}`);
    }
  }

  private add(start: number, end: number, replacement: string): void {
    this.patches.push(patch(this.source, this.text, start, end, replacement));
    this.patches.sort((a, b) => a.start - b.start);
  }

  private lost(): never {
    throw new Error(`${this.fn}(): the transaction's text does not match its record`);
  }
}
