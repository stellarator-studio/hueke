// The periods of schedules and installment plans (docs/core/schedules.md, installments.md): what
// became of each, judged at a point; the transaction of a period from the template; and the periods
// posted by themselves, up to today.

import {
  closingsOf,
  findPeriod,
  findPlanPeriod,
  labelMonth,
  overrideDates,
  periodDates,
  skippedPeriods,
  statementDates,
  type PeriodDate,
} from "../../data/model/cycle.js";
import type {
  Account,
  Installment,
  Period,
  Posting,
  Schedule,
  Tag,
  TemplatePosting,
  TimeValue,
  Transaction,
} from "../../data/model/types.js";
import { daysBetween, matches, parseTime, type TimeContext } from "../../data/time/time.js";
import { diagnostic } from "../../data/source/diagnostics.js";
import type { Diagnostic } from "../../data/source/source.js";
import { definesPeriodOf } from "./installments.js";
import { changeAt } from "./schedules.js";

/** What of a ledger the periods depend on. */
export interface RecurringLedger {
  readonly settings: TimeContext;
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly schedules: readonly Schedule[];
  readonly installments: readonly Installment[];
  /** The day it is, in the ledger's time zone; periods are posted by themselves only with it. */
  readonly today?: string;
}

/** A period of a schedule, and the transaction in the ledger that says what became of it. */
interface Judged {
  readonly period: Period;
  readonly transaction?: Transaction;
}

/** What a schedule and an installment plan have in common at query time. */
export interface Recurring {
  readonly id: string;
  /** Whether a period is posted by itself on its date. */
  readonly automatic: boolean;
  /** The periods in order; those of a schedule without an end are many, and callers stop. */
  readonly walk: () => Iterable<PeriodDate>;
  /** The period a label or `n<number>` names. */
  readonly find: (period: string) => PeriodDate | undefined;
  readonly skipped: ReadonlySet<number>;
  /** The periods not dated on their nominal date, by number. */
  readonly dates: ReadonlyMap<number, string>;
  /** The planned transaction of a period that no transaction defines. */
  readonly planned: (period: Period) => Transaction;
}

function ofSchedule(ledger: RecurringLedger, schedule: Schedule): Recurring {
  const { cycle, id } = schedule;
  const { weekStart } = ledger.settings;
  return {
    id,
    automatic: schedule.automatic,
    walk: () => periodDates(cycle, weekStart),
    find: (period) => findPeriod(cycle, weekStart, period),
    skipped: skippedPeriods(cycle, weekStart),
    dates: overrideDates(cycle, weekStart),
    planned: (period) => {
      const { postings } = changeAt(schedule.changes ?? [], period.n) ?? schedule;
      return generated(ledger, schedule, postings, period);
    },
  };
}

export function ofPlan(ledger: RecurringLedger, plan: Installment, at: TimeValue): Recurring {
  const periods = plan.periods.map((p) => ({ ...p, segment: 0 }));
  const dates = followedDates(ledger, plan, at);
  for (const p of periods) if (p.date !== undefined) dates.set(p.n, p.date);
  return {
    id: plan.id,
    automatic: plan.automatic,
    walk: () => periods,
    find: (period) => findPlanPeriod(periods, period),
    skipped: new Set(periods.filter((p) => p.skipped).map((p) => p.n)),
    dates,
    planned: (period) =>
      generated(ledger, plan, plan.periods[period.n - 1]?.postings ?? [], period),
  };
}

/** The actual closing dates of the statements a plan follows, as judged at `at`, by period number. */
function followedDates(
  ledger: RecurringLedger,
  plan: Installment,
  at: TimeValue,
): Map<number, string> {
  const { follows } = plan;
  const billing =
    follows && ledger.accounts.find((a) => a.anchor === follows.anchor && a.statement)?.statement;
  if (!billing) return new Map();
  const { weekStart } = ledger.settings;
  const closings = closingsOf(follows.anchor, billing, ledger.transactions, weekStart, (t) =>
    matches(t.effective, "until", at),
  );
  const last = follows.first + plan.count - 1;
  return new Map(
    statementDates(billing, weekStart, closings, (p) => p.n <= last)
      .filter((s) => s.period.n >= follows.first)
      .map((s) => [s.period.n - follows.first + 1, s.date]),
  );
}

/** The schedule or plan an anchor names; undefined when it names neither. */
export function recurring(
  ledger: RecurringLedger,
  anchor: string,
  at: TimeValue,
): Recurring | undefined {
  const schedule = ledger.schedules.find((s) => s.id === anchor);
  if (schedule) return ofSchedule(ledger, schedule);
  const plan = ledger.installments.find((p) => p.id === anchor);
  return plan && ofPlan(ledger, plan, at);
}

/** The periods of one schedule or plan, each judged at `at`. */
export class RecurringView {
  /** The transactions that define a period and count at `at`, by period number. */
  readonly #defined = new Map<number, { p: PeriodDate; t: Transaction }>();

  constructor(
    private readonly ledger: RecurringLedger,
    private readonly of: Recurring,
    private readonly at: TimeValue,
  ) {
    for (const t of ledger.transactions) {
      if (!definesPeriodOf(of.id, t)) continue;
      // What has not happened yet at `at` is not known then.
      if (t.occurrence === "occurred" && !matches(t.effective, "until", at)) continue;
      const p = of.find(t.id.slice(of.id.length + 1));
      if (p) this.#defined.set(p.n, { p, t });
    }
  }

  judge(p: PeriodDate): Judged {
    const t = this.#defined.get(p.n)?.t;
    const date = t?.effective.localEnd ?? this.of.dates.get(p.n) ?? p.nominal;
    const realization =
      t === undefined
        ? this.of.skipped.has(p.n)
          ? "skipped"
          : "planned"
        : t.occurrence === "occurred"
          ? "fulfilled"
          : t.occurrence === "cancelled"
            ? "skipped"
            : "planned";
    // A period still to come is posted on its date, whatever is asked about the time after it.
    const { today } = this.ledger;
    const awaited = this.of.automatic && !t && today !== undefined && date > today;
    return {
      period: {
        cycle: this.of.id,
        n: p.n,
        label: p.label,
        nominal: p.nominal,
        date,
        realization,
        ...(t && { transaction: t.id }),
        overdue: realization === "planned" && !awaited && this.at.localEnd > date,
      },
      ...(t && { transaction: t }),
    };
  }

  /** The periods whose month, that of their label, is in `range`, by number. */
  inMonths(range: TimeValue): Judged[] {
    const [first, last] = [range.localDate.slice(0, 7), range.localEnd.slice(0, 7)];
    const out: Judged[] = [];
    for (const p of this.of.walk()) {
      const month = labelMonth(p.label);
      if (month > last) break;
      if (month >= first) out.push(this.judge(p));
    }
    return out;
  }

  /**
   * The periods dated up to `end`, by number, and with `following` the first one dated after it. A
   * period moved by an override or a transaction may be dated apart from its neighbours, so each of
   * those is looked at whatever its nominal date.
   */
  upTo(end: string, following = false): Judged[] {
    const moved = new Set([...this.of.dates.keys(), ...this.#defined.keys()]);
    const found = new Map<number, PeriodDate>();
    for (const p of this.of.walk()) {
      found.set(p.n, p);
      // Every later period that nothing moves is dated after this one.
      if (p.nominal > end && !moved.has(p.n)) break;
    }
    for (const n of moved) {
      const p = this.of.find(`n${String(n)}`);
      if (p) found.set(n, p);
    }
    const all = [...found.values()].map((p) => this.judge(p));
    let next: Judged | undefined;
    for (const j of all)
      if (j.period.date > end && (!next || j.period.date < next.period.date)) next = j;
    return all
      .filter((j) => j.period.date <= end || (following && j === next))
      .sort((x, y) => x.period.n - y.period.n);
  }

  all(): Judged[] {
    return [...this.of.walk()].map((p) => this.judge(p));
  }
}

/** The planned transaction of a period that no transaction defines, from the template. */
function generated(
  ledger: RecurringLedger,
  schedule: Schedule | Installment,
  postings: readonly TemplatePosting[],
  period: Period,
): Transaction {
  // A plan's periods go by their numbers, a schedule's by their labels.
  const name = "principal" in schedule ? `n${String(period.n)}` : period.label;
  const id = `${schedule.id}/${name}`;
  const effective = parseTime(period.date, ledger.settings);
  const { description, primaryTag, primaryTarget } = schedule;
  return {
    id,
    source: schedule.source,
    ...(schedule.span && { span: schedule.span }),
    effective,
    accounting: parseTime(labelMonth(period.label), ledger.settings),
    ...(description !== undefined && { description }),
    occurrence: "planned",
    status: "none",
    ...(primaryTag !== undefined && { primaryTag }),
    ...(primaryTarget !== undefined && { primaryTarget }),
    tags: schedule.tags,
    refs: schedule.refs,
    meta: {},
    postings: postings.map((p, i): Posting => ({
      ...p,
      id: `${id}.${String(i + 1)}`,
      transaction: id,
      status: "none",
      effective,
    })),
  };
}

/**
 * The transactions of the periods that post themselves (docs/core/schedules.md, "Automatic
 * posting"): those dated up to today that nothing written says anything about. `written` holds the
 * keys of the period anchors written on transactions, whether or not they define their period.
 */
export function automaticTransactions(
  ledger: RecurringLedger,
  written: ReadonlySet<string>,
): Transaction[] {
  const posting = [...ledger.schedules, ...ledger.installments].filter((r) => r.automatic);
  if (ledger.today === undefined || posting.length === 0) return [];
  const at = parseTime(ledger.today, ledger.settings);
  return posting.flatMap(({ id }) => {
    const of = recurring(ledger, id, at);
    if (!of) return [];
    const system: Tag = {
      scope: "system",
      ref: { name: ledger.schedules.some((s) => s.id === id) ? "schedule" : "installment" },
    };
    return new RecurringView(ledger, of, at)
      .upTo(at.localEnd)
      .filter((j) => j.period.realization === "planned" && !j.transaction)
      .map((j) => of.planned(j.period))
      .filter((t) => !written.has(t.id))
      .map((t) => ({
        ...t,
        occurrence: "occurred" as const,
        tags: [...t.tags, system],
        postings: t.postings.map((p) => ({ ...p, tags: [...p.tags, system] })),
      }));
  });
}

/** How many days apart a transaction and a period with the same amounts may be the same payment. */
const NEAR_DAYS = 7;

/**
 * Reports each written transaction that looks like a period that posted itself, and so counts
 * besides it (docs/core/schedules.md, "Automatic posting").
 */
export function possibleDuplicates(
  automatic: readonly Transaction[],
  transactions: readonly Transaction[],
  out: Diagnostic[],
): void {
  if (automatic.length === 0) return;
  const amounts = (t: Transaction): string =>
    t.postings
      .map((p) => `${p.account} ${p.amount.value} ${p.amount.commodity}`)
      .sort()
      .join("\n");
  const periods = new Map<string, Transaction[]>();
  for (const t of automatic) {
    const key = amounts(t);
    const same = periods.get(key);
    if (same) same.push(t);
    else periods.set(key, [t]);
  }
  const pairs = transactions.flatMap((t) => {
    if (t.occurrence !== "occurred" || !t.origin || t.origin.anchor) return [];
    const plans = new Set(
      [t, ...t.postings].flatMap((x) =>
        x.tags.filter((g) => g.scope === "installment").map((g) => g.ref.name),
      ),
    );
    return (periods.get(amounts(t)) ?? [])
      .filter((p) => !plans.has(p.id.slice(0, p.id.indexOf("/"))))
      .map((p) => ({
        t,
        p,
        days: Math.abs(daysBetween(t.effective.localDate, p.effective.localDate)),
      }))
      .filter((x) => x.days <= NEAR_DAYS);
  });
  // The nearest first, each transaction and each period once.
  const matched = new Set<Transaction>();
  const found = new Map<Transaction, Transaction>();
  for (const { t, p } of pairs.sort((a, b) => a.days - b.days)) {
    if (matched.has(p) || found.has(t)) continue;
    matched.add(p);
    found.set(t, p);
  }
  for (const t of transactions) {
    const p = found.get(t);
    if (p)
      out.push(
        diagnostic(
          "schedule.possible-duplicate",
          `${p.id} is posted by itself with the same amounts: write %${p.id} on this transaction if it is that payment`,
          t.source,
          t.span,
        ),
      );
  }
}
