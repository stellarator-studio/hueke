// Cycles and statements at query time (docs/core/cycles.md, "API"): `periods`, `periodRange`,
// and `reconcile`, which gives one view per statement on an account with a billing cycle and
// the reconciliation view of docs/core/balance.md on any other account.

import {
  findPeriod,
  closingsOf,
  labelMonth,
  statementDates,
  type StatementDates,
} from "../data/model/cycle.js";
import { compareText } from "../data/model/order.js";
import type {
  Account,
  Amount,
  Balance,
  BillingCycle,
  Id,
  Period,
  Posting,
  Tag,
  TimeValue,
} from "../data/model/types.js";
import { matches, parseTime, timeInput } from "../data/time/time.js";
import { cmp, decimal, rational, sub, sum, ZERO } from "../data/values/decimal.js";
import { accountsById, balanceChecks, initialized, type Hueke } from "../engine/hueke.js";
import { schedulePeriods } from "./schedules.js";
import { withinHalfUnit } from "../engine/normalize/shared.js";
import { query, type TimeInput } from "../engine/query/query.js";
import {
  reconcile as accountReconcile,
  type ReconcileView,
  type StatementProgress,
} from "../engine/query/reconcile.js";

export interface PeriodsOptions {
  /** The anchor of the record the cycle belongs to: an account or a schedule. */
  readonly cycle: string;
  /** The point at which periods are judged; only records up to it count. */
  readonly at: TimeInput;
  /**
   * Only the periods whose month overlaps it; without it, those whose range starts by `at`, or for a
   * schedule those dated up to `at` and the first one after them.
   */
  readonly range?: TimeInput;
}

/** The range a period anchor covers, for a query: `(after, until]`, local dates. */
export interface PeriodRange {
  readonly axis: "effective";
  readonly after?: string; // absent for the first period
  readonly until: string;
}

export interface ReconcileOptions {
  readonly account: Id;
  readonly at: TimeInput;
  /** A period label or `n<number>`: only that statement. Only with a billing cycle. */
  readonly statement?: string;
  /** Only overdue statements. Only with a billing cycle. */
  readonly overdue?: boolean;
}

/** The account whose anchor is `anchor` and has a billing cycle. */
function billingOf(
  ledger: Hueke,
  anchor: string,
): { account: Account & { anchor: string }; billing: BillingCycle } | undefined {
  for (const account of ledger.accounts)
    if (account.anchor === anchor && account.statement)
      return { account: { ...account, anchor }, billing: account.statement };
  return undefined;
}

/** The statements of a billing cycle as judged at `at`, while `more` holds. */
function statementsAt(
  ledger: Hueke,
  anchor: string,
  billing: BillingCycle,
  at: TimeValue,
  more: Parameters<typeof statementDates>[3],
): StatementDates[] {
  const { weekStart } = ledger.settings;
  const closings = closingsOf(anchor, billing, ledger.transactions, weekStart, (t) =>
    matches(t.effective, "until", at),
  );
  return statementDates(billing, weekStart, closings, more);
}

/** Whether a period's range starts by `at`: closed before it, open at it or closing on it. */
const startedBy =
  (at: TimeValue) =>
  (_: StatementDates["period"], previous: string | undefined): boolean =>
    previous === undefined || previous < at.localEnd;

const periodOf = (anchor: string, d: StatementDates): Period => {
  const transaction = d.transaction ?? d.transactionOutOfRange;
  return {
    cycle: anchor,
    n: d.period.n,
    label: d.period.label,
    nominal: d.period.nominal,
    date: d.date,
    realization: transaction === undefined ? "planned" : "fulfilled",
    ...(transaction !== undefined && { transaction }),
  };
};

/** The periods of a cycle, by number (docs/core/cycles.md, "API"). */
export function periods(ledger: Hueke, req: PeriodsOptions): Period[] {
  if (!initialized(ledger)) throw new Error("periods() before init()");
  const at = timeInput(req.at, ledger.settings);
  const range = req.range === undefined ? undefined : timeInput(req.range, ledger.settings);
  const scheduled = schedulePeriods(ledger, req.cycle, at, range);
  if (scheduled) return scheduled;
  const found = billingOf(ledger, req.cycle);
  if (!found) throw new Error(`periods(): ${req.cycle} names no record with a cycle`);
  const more = range
    ? (p: StatementDates["period"]): boolean => labelMonth(p.label) <= range.localEnd.slice(0, 7)
    : startedBy(at);
  return statementsAt(ledger, req.cycle, found.billing, at, more)
    .filter((d) => !range || labelMonth(d.period.label) >= range.localDate.slice(0, 7))
    .map((d) => periodOf(req.cycle, d));
}

/** The range a period anchor covers, judged at `at` (docs/core/cycles.md, "API"). */
export function periodRange(ledger: Hueke, req: { anchor: string; at: TimeInput }): PeriodRange {
  if (!initialized(ledger)) throw new Error("periodRange() before init()");
  const at = timeInput(req.at, ledger.settings);
  const slash = req.anchor.indexOf("/");
  const name = req.anchor.slice(0, slash);
  const found = slash < 0 ? undefined : billingOf(ledger, name);
  const period =
    found &&
    findPeriod(found.billing.cycle, ledger.settings.weekStart, req.anchor.slice(slash + 1));
  if (!found || !period) throw new Error(`periodRange(): ${req.anchor} names no period`);
  const dates = statementsAt(ledger, name, found.billing, at, (p) => p.n <= period.n);
  const own = dates.at(-1);
  if (!own) throw new Error(`periodRange(): ${req.anchor} names no period`);
  const previous = dates.at(-2)?.date;
  return { axis: "effective", ...(previous !== undefined && { after: previous }), until: own.date };
}

/**
 * The reconciliation views of an account (docs/core/balance.md, "API"): one per statement and
 * commodity on an account with a billing cycle, one per commodity on any other.
 */
export function reconcile(ledger: Hueke, req: ReconcileOptions): ReconcileView[] {
  if (!initialized(ledger)) throw new Error("reconcile() before init()");
  const account = accountsById(ledger).get(req.account);
  const anchor = account?.anchor;
  const billing = account?.statement;
  if (anchor === undefined || !billing) {
    if (req.statement !== undefined || req.overdue !== undefined)
      throw new Error(`reconcile(): ${req.account} has no billing cycle`);
    return accountReconcile(ledger, req);
  }
  const at = timeInput(req.at, ledger.settings);
  const { weekStart } = ledger.settings;
  const dates = statementsAt(ledger, anchor, billing, at, startedBy(at));
  const postings = query(ledger).axis("effective").accounts(req.account).until(at).postings();
  const checks = new Map<Balance, ReturnType<typeof balanceChecks>[number]>();
  balanceChecks(ledger).forEach((c, i) => {
    const b = ledger.balances[i];
    if (b) checks.set(b, c);
  });
  const balances = ledger.balances.filter(
    (b) => b.account === req.account && b.entity === undefined && matches(b.effective, "until", at),
  );
  const precision = new Map(ledger.commodities.map((c) => [c.id, c.precision]));
  // The period number a `statement` tag of this cycle names, looked up once per posting.
  const namedOf = new Map<Posting, number | undefined>();
  const named = (p: Posting): number | undefined => {
    if (namedOf.has(p)) return namedOf.get(p);
    const n = namedIn(p.tags);
    namedOf.set(p, n);
    return n;
  };
  const namedIn = (tags: readonly Tag[]): number | undefined => {
    let n: number | undefined;
    for (const t of tags)
      if (t.scope === "statement" && t.ref.name === anchor && t.ref.period !== undefined) {
        const p = findPeriod(billing.cycle, weekStart, t.ref.period);
        if (p) n = n === undefined ? p.n : Math.min(n, p.n);
      }
    return n;
  };
  const day = (p: Posting): string => p.effective.localEnd;

  const views: ReconcileView[] = [];
  dates.forEach((d, i) => {
    const after = dates[i - 1]?.date;
    const period = periodOf(anchor, d);
    const ends = d.date < at.localEnd ? d.date : at.localEnd;
    const inRange = (date: string): boolean =>
      (after === undefined || date > after) && date <= d.date;
    const commodities = new Set([
      ...postings.filter((p) => day(p) <= ends).map((p) => p.amount.commodity),
      ...balances.filter((b) => inRange(b.effective.localEnd)).map((b) => b.amount.commodity),
    ]);
    for (const commodity of [...commodities].sort(compareText)) {
      const own = postings.filter((p) => p.amount.commodity === commodity);
      const total = (ps: readonly Posting[]): Amount => ({
        value: sum(ps.map((p) => p.amount.value)),
        commodity,
      });
      const listed = own.filter((p) => inRange(day(p)));
      const opening = total(own.filter((p) => after !== undefined && day(p) <= after));
      const closing = total(own.filter((p) => day(p) <= d.date));
      const balance = balances.find(
        (b) => b.amount.commodity === commodity && b.effective.localEnd === d.date,
      );
      const check = balance && checks.get(balance);
      const checked = check?.status === "holds" || check?.status === "padded";
      let progress: StatementProgress | undefined;
      if (at.localEnd >= d.date) {
        const owed = rational(closing.value);
        const original = cmp(owed, ZERO) < 0 ? sub(ZERO, owed) : ZERO;
        const paid = own.filter((p) => {
          if (day(p) <= d.date || cmp(rational(p.amount.value), ZERO) <= 0) return false;
          const n = named(p);
          // A payment for a later statement does not count for this one.
          return n === undefined || d.period.n >= n;
        });
        const repaid = rational(total(paid).value);
        const left = sub(original, repaid);
        const remaining = cmp(left, ZERO) > 0 ? left : ZERO;
        progress = {
          original: { value: decimal(original), commodity },
          repaid: { value: decimal(repaid), commodity },
          remaining: { value: decimal(remaining), commodity },
          settled: withinHalfUnit(remaining, precision.get(commodity) ?? 0),
        };
      }
      const overdue =
        progress !== undefined && !progress.settled && d.due !== undefined && at.localEnd > d.due;
      const time = (date: string): TimeValue => parseTime(date, ledger.settings);
      views.push({
        account: req.account,
        commodity,
        range: { ...(after !== undefined && { after: time(after) }), until: time(d.date) },
        opening,
        postings: listed.map((p) => p.id),
        closing,
        uncleared: own.filter((p) => p.status === "none").map((p) => p.id),
        ...(balance && {
          asserted: balance.amount,
          difference: {
            value: decimal(sub(rational(closing.value), rational(balance.amount.value))),
            commodity,
          },
        }),
        period,
        ...(d.due !== undefined && { due: d.due }),
        checked,
        ...(progress && { progress }),
        overdue,
      });
    }
  });
  const only =
    req.statement === undefined ? undefined : findPeriod(billing.cycle, weekStart, req.statement);
  return views.filter(
    (v) =>
      (req.statement === undefined || v.period?.n === only?.n) &&
      (req.overdue !== true || v.overdue === true),
  );
}
