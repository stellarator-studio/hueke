// Posting rows, shown by `query` and by the uncleared part of `reconcile`.

import {
  timeOnAxis,
  timeText,
  type Amount,
  type Axis,
  type Hueke,
  type Id,
  type Posting,
  type Status,
  type Transaction,
} from "../../index.js";
import { amountText, table } from "../output.js";

interface PostingRow {
  readonly date: string; // the posting's time on the axis, as written, with its zone when it differs
  readonly transaction: Id;
  readonly posting: Id;
  readonly occurrence: Transaction["occurrence"];
  readonly status: Status;
  readonly account: string; // the ID, or the display name with --name
  readonly amount: Amount;
  readonly description: string;
}

export function postingIndex(hueke: Hueke): Map<Id, Posting> {
  return new Map(hueke.transactions.flatMap((t) => t.postings.map((p) => [p.id, p] as const)));
}

/** Each ledger's transactions by ID, kept: `register` and `reconcile` ask for them per row. */
const kept = new WeakMap<Hueke, ReadonlyMap<Id, Transaction>>();

function transactionsById(hueke: Hueke): ReadonlyMap<Id, Transaction> {
  let transactions = kept.get(hueke);
  if (!transactions) {
    transactions = new Map(hueke.transactions.map((t) => [t.id, t]));
    kept.set(hueke, transactions);
  }
  return transactions;
}

export function postingRows(
  hueke: Hueke,
  postings: readonly Posting[],
  axis: Axis,
  shown: (account: Id) => string = (account) => account,
): PostingRow[] {
  const transactions = transactionsById(hueke);
  return postings.flatMap((p) => {
    const t = transactions.get(p.transaction);
    if (!t) return [];
    return [
      {
        date: timeText(timeOnAxis(t, p, axis), hueke.settings.timezone),
        transaction: t.id,
        posting: p.id,
        occurrence: t.occurrence,
        status: p.status,
        account: shown(p.account),
        amount: p.amount,
        description: t.description ?? "",
      },
    ];
  });
}

/** `!` planned, `#` cancelled, `*` cleared. */
export function mark(r: PostingRow): string {
  if (r.occurrence === "planned") return "!";
  if (r.occurrence === "cancelled") return "#";
  return r.status === "cleared" ? "*" : "";
}

export function postingTable(hueke: Hueke, rows: readonly PostingRow[]): string {
  const amount = amountText(hueke);
  return table(
    rows.map((r) => [r.date, mark(r), r.account, amount(r.amount), r.description]),
    [3],
  );
}
