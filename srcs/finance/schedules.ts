// Schedules and installment plans at query time (docs/core/schedules.md, installments.md): their
// periods, the planned transactions of those that have not happened, and the progress of plans.

import type {
  Amount,
  Decimal,
  InstallmentPeriod,
  Period,
  PlannedTransaction,
  TimeValue,
} from "../data/model/types.js";
import { compareTime, timeInput } from "../data/time/time.js";
import { decimal, sub, type Rational } from "../data/values/decimal.js";
import { initialized, type Hueke } from "../engine/hueke.js";
import { planTotals } from "../engine/normalize/installments.js";
import { ofPlan, recurring, RecurringView } from "../engine/normalize/recurring.js";
import { withinHalfUnit } from "../engine/normalize/shared.js";
import type { TimeInput } from "../engine/query/query.js";

export interface PlannedTransactionsOptions {
  /** Only the periods whose date is in it. */
  readonly range: TimeInput;
  /** The point at which periods are judged. */
  readonly at: TimeInput;
  /** Anchors: only these schedules and installment plans. An empty list is no list. */
  readonly schedules?: readonly string[];
}

/**
 * The periods of a schedule or an installment plan (docs/core/schedules.md, "API"): with `range`, those of its months;
 * without it, those dated up to `at` and the first one after them. Undefined when `anchor` names
 * neither.
 */
export function schedulePeriods(
  ledger: Hueke,
  anchor: string,
  at: TimeValue,
  range: TimeValue | undefined,
): Period[] | undefined {
  const found = recurring(ledger, anchor, at);
  if (!found) return undefined;
  const view = new RecurringView(ledger, found, at);
  return (range ? view.inMonths(range) : view.upTo(at.localEnd, true)).map((j) => j.period);
}

/** The planned transactions of schedules and installment plans (docs/core/schedules.md, "Planned transactions"). */
export function plannedTransactions(
  ledger: Hueke,
  req: PlannedTransactionsOptions,
): PlannedTransaction[] {
  if (!initialized(ledger)) throw new Error("plannedTransactions() before init()");
  const at = timeInput(req.at, ledger.settings);
  const range = timeInput(req.range, ledger.settings);
  const only = req.schedules ?? [];
  const ids = [...ledger.schedules, ...ledger.installments].map((r) => r.id);
  for (const anchor of only)
    if (!ids.includes(anchor))
      throw new Error(`plannedTransactions(): ${anchor} names no schedule or installment plan`);
  return ids
    .filter((id) => only.length === 0 || only.includes(id))
    .flatMap((id) => recurring(ledger, id, at) ?? [])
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

export interface InstallmentsOptions {
  /** The point at which progress and periods are judged. */
  readonly at: TimeInput;
  /** Anchors: only these plans, settled ones included. An empty list is no list. */
  readonly installments?: readonly string[];
  /** Settled plans too. */
  readonly all?: boolean;
}

/** A period of an installment plan, with its figures in the plan. */
export interface InstallmentPeriodView extends Period {
  readonly rate?: Decimal;
  readonly amount: Amount;
  readonly interest: Amount;
  readonly fee: Amount;
}

/** The progress of an installment plan (docs/core/installments.md, "Progress of a plan"). */
export interface InstallmentProgress {
  readonly installment: string;
  readonly original: Amount;
  readonly repaid: Amount;
  readonly remaining: Amount;
  readonly settled: boolean;
  readonly fulfilled: number;
  readonly count: number;
  readonly periods: readonly InstallmentPeriodView[];
}

/** The installment plans of a ledger with their progress, in the order declared. */
export function installments(ledger: Hueke, req: InstallmentsOptions): InstallmentProgress[] {
  if (!initialized(ledger)) throw new Error("installments() before init()");
  const at = timeInput(req.at, ledger.settings);
  const only = req.installments ?? [];
  for (const anchor of only)
    if (!ledger.installments.some((p) => p.id === anchor))
      throw new Error(`installments(): ${anchor} names no installment plan`);
  return ledger.installments
    .filter((p) => only.length === 0 || only.includes(p.id))
    .map((plan): InstallmentProgress => {
      const { commodity } = plan.principal;
      const precision = ledger.commodities.find((c) => c.id === commodity)?.precision ?? 0;
      const amount = (r: Rational): Amount => ({ value: decimal(r), commodity });
      const { original, repaid } = planTotals(plan, ledger.transactions, at);
      const remaining = sub(original, repaid);
      const periods = new RecurringView(ledger, ofPlan(ledger, plan, at), at)
        .all()
        .map(({ period }, i): InstallmentPeriodView => {
          const own = plan.periods[i] as InstallmentPeriod;
          return {
            ...period,
            ...(own.rate !== undefined && { rate: own.rate }),
            amount: own.amount,
            interest: own.interest,
            fee: own.fee,
          };
        });
      return {
        installment: plan.id,
        original: amount(original),
        repaid: amount(repaid),
        remaining: amount(remaining),
        // A plan whose debt is not written yet has nothing left, and is not settled.
        settled: original.n !== 0n && withinHalfUnit(remaining, precision),
        fulfilled: periods.filter((p) => p.realization === "fulfilled").length,
        count: plan.count,
        periods,
      };
    })
    .filter((p) => !p.settled || req.all === true || only.length > 0);
}
