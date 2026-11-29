// The reconciliation view of an account (docs/core/balance.md, "Reconciliation view"): one view
// per commodity, from the latest Balance in that commodity before `at` to `at`.

import { initialized, type Hueke } from "../hueke.js";
import { compareText } from "../../data/model/order.js";
import type { Amount, Id, Period, Posting, TimeValue } from "../../data/model/types.js";
import { compareTime, matches, timeInput } from "../../data/time/time.js";
import { decimal, rational, sub, sum } from "../../data/values/decimal.js";
import { query, type TimeInput } from "./query.js";

export interface ReconcileView {
  readonly account: Id;
  readonly commodity: Id;
  readonly range: { readonly after?: TimeValue; readonly until: TimeValue }; // (after, until]
  readonly opening: Amount;
  readonly postings: Id[]; // in effective order
  readonly closing: Amount;
  readonly uncleared: Id[]; // up to `until`, earlier periods included; up to `at` for a statement
  readonly asserted?: Amount;
  readonly difference?: Amount;
  // Only for an account with a billing cycle (docs/core/balance.md, "Statements in the
  // reconciliation view").
  readonly period?: Period;
  readonly due?: string; // a local date; absent when the billing cycle has no `due`
  readonly checked?: boolean;
  readonly progress?: StatementProgress; // absent before the closing date
  readonly overdue?: boolean;
}

/** What has been paid of one statement (docs/core/cycles.md, "Statement status"). */
export interface StatementProgress {
  readonly original: Amount;
  readonly repaid: Amount;
  readonly remaining: Amount;
  readonly settled: boolean;
}

export function reconcile(ledger: Hueke, req: { account: Id; at: TimeInput }): ReconcileView[] {
  if (!initialized(ledger)) throw new Error("reconcile() before init()");
  const { timezone, weekStart } = ledger.settings;
  const at = timeInput(req.at, { timezone, weekStart });
  // Only Balances on exactly this account count, not those on its sub-accounts nor those with an
  // entity.
  const mine = ledger.balances.filter(
    (b) => b.account === req.account && b.entity === undefined && matches(b.effective, "until", at),
  );
  const postings = query(ledger).axis("effective").accounts(req.account).until(at).postings();
  const commodities = new Set([
    ...postings.map((p) => p.amount.commodity),
    ...mine.map((b) => b.amount.commodity),
  ]);

  return [...commodities].sort(compareText).map((commodity) => {
    const own = postings.filter((p) => p.amount.commodity === commodity);
    const assertions = mine.filter((b) => b.amount.commodity === commodity);
    // The latest Balance strictly before `at`, by local dates.
    const after = assertions
      .filter((b) => !matches(at, "until", b.effective))
      .sort((a, b) => compareTime(a.effective, b.effective))
      .at(-1)?.effective;
    const total = (ps: readonly Posting[]): Amount => ({
      value: sum(ps.map((p) => p.amount.value)),
      commodity,
    });
    const before = (p: Posting): boolean =>
      after !== undefined && matches(p.effective, "until", after);
    const closing = total(own);
    // The first Balance, in source position, that sits at `until`.
    const asserted = assertions.find((b) => b.effective.localEnd === at.localEnd)?.amount;
    return {
      account: req.account,
      commodity,
      range: { ...(after && { after }), until: at },
      opening: total(own.filter(before)),
      postings: own.filter((p) => !before(p)).map((p) => p.id),
      closing,
      uncleared: own.filter((p) => p.status === "none").map((p) => p.id),
      ...(asserted && {
        asserted,
        difference: {
          value: decimal(sub(rational(closing.value), rational(asserted.value))),
          commodity,
        },
      }),
    };
  });
}
