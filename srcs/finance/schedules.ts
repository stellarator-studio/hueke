// Schedules at query time (docs/core/schedules.md): their periods, and the planned transactions of
// those that have not happened.

import type { Period, PlannedTransaction, TimeValue } from "../data/model/types.js";
import { compareTime, timeInput } from "../data/time/time.js";
import { initialized, type Hueke } from "../engine/hueke.js";
import { recurring, RecurringView } from "../engine/normalize/recurring.js";
import type { TimeInput } from "../engine/query/query.js";

export interface PlannedTransactionsOptions {
  /** Only the periods whose date is in it. */
  readonly range: TimeInput;
  /** The point at which periods are judged. */
  readonly at: TimeInput;
  /** Anchors: only these schedules. An empty list is no list. */
  readonly schedules?: readonly string[];
}

/**
 * The periods of a schedule (docs/core/schedules.md, "API"): with `range`, those of its months;
 * without it, those dated up to `at` and the first one after them. Undefined when `anchor` names no
 * schedule.
 */
export function schedulePeriods(
  ledger: Hueke,
  anchor: string,
  at: TimeValue,
  range: TimeValue | undefined,
): Period[] | undefined {
  const found = recurring(ledger, anchor);
  if (!found) return undefined;
  const view = new RecurringView(ledger, found, at);
  return (range ? view.inMonths(range) : view.upTo(at.localEnd, true)).map((j) => j.period);
}

/** The planned transactions of schedules (docs/core/schedules.md, "Planned transactions"). */
export function plannedTransactions(
  ledger: Hueke,
  req: PlannedTransactionsOptions,
): PlannedTransaction[] {
  if (!initialized(ledger)) throw new Error("plannedTransactions() before init()");
  const at = timeInput(req.at, ledger.settings);
  const range = timeInput(req.range, ledger.settings);
  const only = req.schedules ?? [];
  const ids = ledger.schedules.map((s) => s.id);
  for (const anchor of only)
    if (!ids.includes(anchor))
      throw new Error(`plannedTransactions(): ${anchor} names no schedule`);
  return ids
    .filter((id) => only.length === 0 || only.includes(id))
    .flatMap((id) => recurring(ledger, id) ?? [])
    .flatMap((of) =>
      new RecurringView(ledger, of, at)
        .upTo(range.localEnd)
        .filter(({ period }) => period.realization === "planned" && period.date >= range.localDate)
        .map(({ period, transaction }) => ({
          period,
          transaction: transaction ?? of.planned(period),
        })),
    )
    .sort((a, b) => compareTime(a.transaction.effective, b.transaction.effective));
}
