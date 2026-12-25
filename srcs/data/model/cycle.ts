// Cycles: the dates and labels of their periods, finding a period by label or number, and the
// actual closing and due dates of a billing cycle (docs/core/cycles.md). Calendar arithmetic on
// local dates only; no time zone is involved.

import { daysInMonth } from "../time/text.js";
import { addDays, addMonths, daysBetween, weekStartOf } from "../time/time.js";
import type { Weekday } from "../time/types.js";
import type {
  BillingCycle,
  Cycle,
  CycleSegment,
  CycleUnit,
  Due,
  Id,
  Transaction,
} from "./types.js";
import type { SourceSpan } from "../source/source.js";

/** One period as the cycle gives it: its number, label and nominal date. */
export interface PeriodDate {
  readonly n: number;
  readonly label: string;
  readonly nominal: string;
  readonly segment: number; // index in `cycle.segments`
}

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

/** The date `k` steps of `n` units after `from`. */
function step(from: string, k: number, n: number, unit: CycleUnit): string {
  switch (unit) {
    case "day":
      return addDays(from, k * n);
    case "week":
      return addDays(from, 7 * k * n);
    case "month":
      return addMonths(from, k * n);
    case "quarter":
      return addMonths(from, 3 * k * n);
    case "year":
      return addMonths(from, 12 * k * n);
  }
}

/** The first date of the unit holding `date`. */
function unitStart(date: string, unit: CycleUnit, weekStart: Weekday): string {
  switch (unit) {
    case "day":
      return date;
    case "week":
      return weekStartOf(date, weekStart);
    case "month":
      return `${date.slice(0, 7)}-01`;
    case "quarter": {
      const month = Number(date.slice(5, 7));
      return `${date.slice(0, 4)}-${pad(month - ((month - 1) % 3))}-01`;
    }
    case "year":
      return `${date.slice(0, 4)}-01-01`;
  }
}

/** The month a period's label names, which is its accounting time: `2026-03` for `2026-03/2`. */
export const labelMonth = (label: string): string => label.slice(0, 7);

/** Every cycle ends by this date, the last Core reads in a ledger (docs/core/cycles.md, "Cycles"). */
const LAST_DATE = "9998-12-31";

/** Where each segment's periods start and how many it has, per cycle and week start. */
interface Layout {
  readonly segments: readonly { readonly base: number; readonly length: number }[];
  readonly total: number;
}

const layouts = new WeakMap<Cycle, Map<Weekday, Layout>>();

/** The nominal date `k` steps into a segment. */
const nominalOf = (seg: CycleSegment, k: number): string =>
  step(seg.from, k, seg.every.n, seg.every.unit);

/** About how many steps of a segment lie between its `from` and `date`, never below zero. */
function estimate(seg: CycleSegment, date: string): number {
  const { n, unit } = seg.every;
  if (unit === "day" || unit === "week")
    return Math.max(0, Math.floor(daysBetween(seg.from, date) / (unit === "day" ? n : 7 * n)));
  const months = (d: string): number => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
  const per = unit === "month" ? n : unit === "quarter" ? 3 * n : 12 * n;
  return Math.max(0, Math.floor((months(date) - months(seg.from)) / per));
}

/** The smallest k at which `reached(k)` holds; `reached` only turns from false to true. */
function firstStep(seg: CycleSegment, date: string, reached: (k: number) => boolean): number {
  let k = Math.max(0, estimate(seg, date) - 2);
  while (k > 0 && reached(k - 1)) k--;
  while (!reached(k)) k++;
  return k;
}

function layoutOf(cycle: Cycle, weekStart: Weekday): Layout {
  let byWeek = layouts.get(cycle);
  const kept = byWeek?.get(weekStart);
  if (kept) return kept;
  const limit = cycle.until !== undefined && cycle.until < LAST_DATE ? cycle.until : LAST_DATE;
  const segments: { base: number; length: number }[] = [];
  let base = 0;
  cycle.segments.forEach((seg, i) => {
    const next = cycle.segments[i + 1];
    const nominal = (k: number): string => nominalOf(seg, k);
    // Periods up to the last date the cycle may reach, and before the next segment.
    // A date past year 9999 has five digits: its length decides before its text.
    const past = (d: string): boolean => d.length > limit.length || d > limit;
    let length = firstStep(seg, limit, (k) => past(nominal(k)));
    if (next) {
      // With the same unit, the next segment also replaces the period in the unit of its `from`.
      const end =
        next.every.unit === seg.every.unit
          ? unitStart(next.from, next.every.unit, weekStart)
          : next.from;
      length = Math.min(
        length,
        firstStep(seg, end, (k) => nominal(k) >= end),
      );
    }
    segments.push({ base, length });
    base += length;
  });
  const layout = {
    segments,
    total: cycle.count === undefined ? base : Math.min(base, cycle.count),
  };
  if (!byWeek) layouts.set(cycle, (byWeek = new Map<Weekday, Layout>()));
  byWeek.set(weekStart, layout);
  return layout;
}

/** The segment and the nominal date of period `n`, or undefined when the cycle has none. */
function dateAt(
  cycle: Cycle,
  weekStart: Weekday,
  n: number,
): { segment: number; nominal: string } | undefined {
  const layout = layoutOf(cycle, weekStart);
  if (!Number.isInteger(n) || n < 1 || n > layout.total) return undefined;
  const segment = layout.segments.findIndex((s) => n <= s.base + s.length);
  const seg = cycle.segments[segment];
  const at = layout.segments[segment];
  return seg && at && { segment, nominal: nominalOf(seg, n - at.base - 1) };
}

/** The number of the first period on or after `date`, past the last one when there is none. */
function numberFrom(cycle: Cycle, weekStart: Weekday, date: string): number {
  const layout = layoutOf(cycle, weekStart);
  for (const [i, seg] of cycle.segments.entries()) {
    const at = layout.segments[i];
    if (!at || at.length === 0 || nominalOf(seg, at.length - 1) < date) continue;
    return at.base + firstStep(seg, date, (k) => nominalOf(seg, k) >= date) + 1;
  }
  return layout.total + 1;
}

/** The label of the period at `place` in its month (docs/core/cycles.md, "Cycles"). */
const labelAt = (month: string, place: number): string =>
  place === 1 ? month : `${month}/${String(place)}`;

/** Period `n` of a cycle, or undefined when it has none. */
function periodAt(cycle: Cycle, weekStart: Weekday, n: number): PeriodDate | undefined {
  const own = dateAt(cycle, weekStart, n);
  if (!own) return undefined;
  // Nominal dates only go forward, so the periods of one month follow each other.
  const month = own.nominal.slice(0, 7);
  const place = n - numberFrom(cycle, weekStart, `${month}-01`) + 1;
  return { n, label: labelAt(month, place), ...own };
}

/**
 * The periods of a cycle, in order (docs/core/cycles.md, "Cycles" and "Segments"). Every cycle
 * ends by 9998-12-31, but one without an end has many periods: callers stop.
 */
export function* periodDates(cycle: Cycle, weekStart: Weekday): Generator<PeriodDate> {
  const { total } = layoutOf(cycle, weekStart);
  let month = "";
  let place = 0;
  for (let n = 1; n <= total; n++) {
    const own = dateAt(cycle, weekStart, n);
    if (!own) return;
    const ownMonth = own.nominal.slice(0, 7);
    place = ownMonth === month ? place + 1 : 1;
    month = ownMonth;
    yield { n, label: labelAt(month, place), ...own };
  }
}

/** The segments that have no period: a later segment replaces all of them, or the cycle ends first. */
export function emptySegments(cycle: Cycle, weekStart: Weekday): number[] {
  const layout = layoutOf(cycle, weekStart);
  return layout.segments.flatMap((s, i) => (s.length === 0 || s.base >= layout.total ? [i] : []));
}

/** The period a label or `n<number>` names, or undefined when the cycle has none. */
export function findPeriod(
  cycle: Cycle,
  weekStart: Weekday,
  period: string,
): PeriodDate | undefined {
  const number = /^n(\d+)$/.exec(period);
  if (number) return periodAt(cycle, weekStart, Number(number[1]));
  const label = /^(\d{4}-\d{2})(?:\/([1-9]\d*))?$/.exec(period);
  if (!label?.[1]) return undefined;
  const n = numberFrom(cycle, weekStart, `${label[1]}-01`) + Number(label[2] ?? 1) - 1;
  const p = periodAt(cycle, weekStart, n);
  return p && labelMonth(p.label) === label[1] ? p : undefined;
}

/** The period of an installment plan that `n<number>` or a label names, among its periods. */
export function findPlanPeriod<T extends { readonly n: number; readonly label: string }>(
  periods: readonly T[],
  period: string,
): T | undefined {
  const number = /^n(\d+)$/.exec(period);
  if (number) return periods[Number(number[1]) - 1];
  const label = period.replace(/\/1$/, "");
  return periods.find((p) => p.label === label);
}

/** The numbers of the periods a selector names, or undefined when it names one the cycle lacks. */
export function selectedPeriods(
  cycle: Cycle,
  weekStart: Weekday,
  from: string,
  to: string | undefined,
): number[] | undefined {
  const first = findPeriod(cycle, weekStart, from);
  const last = to === undefined ? first : findPeriod(cycle, weekStart, to);
  if (!first || !last || last.n < first.n) return undefined;
  return Array.from({ length: last.n - first.n + 1 }, (_, i) => first.n + i);
}

/** The numbers of the periods that the `skip` lines of a schedule's cycle name. */
export const skippedPeriods = (cycle: Cycle, weekStart: Weekday): Set<number> =>
  new Set(
    (cycle.skips ?? []).flatMap((s) => selectedPeriods(cycle, weekStart, s.from, s.to) ?? []),
  );

/** The `override date` of each period that has one, by period number; the last line wins. */
export function overrideDates(cycle: Cycle, weekStart: Weekday): Map<number, string> {
  const dates = new Map<number, string>();
  for (const o of cycle.overrides)
    if (o.date !== undefined)
      for (const n of selectedPeriods(cycle, weekStart, o.from, o.to) ?? []) dates.set(n, o.date);
  return dates;
}

/** The due date of a statement closed on `date`. */
export function dueDate(date: string, due: Due): string {
  if (due.kind === "days") return addDays(date, due.days);
  const first = addMonths(`${date.slice(0, 7)}-01`, 1);
  const last = daysInMonth(Number(first.slice(0, 4)), Number(first.slice(5, 7)));
  return `${first.slice(0, 8)}${pad(Math.min(due.day, last))}`;
}

/** An `occurred` closing transaction of one period: its ID and the local date it is on. */
export interface Closing {
  readonly transaction: Id;
  readonly date: string;
}

/**
 * The `occurred` closing transactions of a billing cycle, by period number: the transactions that
 * define a period anchor of `anchor`, written with its label. `counts` keeps only some, such as
 * those up to a point.
 */
export function closingsOf(
  anchor: string,
  billing: BillingCycle,
  transactions: readonly Transaction[],
  weekStart: Weekday,
  counts: (t: Transaction) => boolean = () => true,
): Map<number, Closing> {
  const closings = new Map<number, Closing>();
  for (const t of transactions) {
    const ref = t.origin?.anchor;
    if (ref?.period === undefined || ref.scope !== undefined || ref.name !== anchor) continue;
    // A closing transaction's ID is the period anchor with its label.
    if (t.occurrence !== "occurred" || !t.id.startsWith(`${anchor}/`) || !counts(t)) continue;
    const period = findPeriod(billing.cycle, weekStart, t.id.slice(anchor.length + 1));
    if (period) closings.set(period.n, { transaction: t.id, date: t.effective.localDate });
  }
  return closings;
}

/** One statement's dates, and what was found about its closing transaction and override. */
export interface StatementDates {
  readonly period: PeriodDate;
  readonly date: string; // the actual closing date
  readonly due?: string;
  /** The closing transaction whose date is used, when one is. */
  readonly transaction?: Id;
  /** The closing transaction was out of range, and its date is not used. */
  readonly transactionOutOfRange?: Id;
  /** The `override close` lines out of range, which are not used. */
  readonly overridesOutOfRange?: readonly { readonly close: string; readonly span?: SourceSpan }[];
  /** The closing transaction's date is used over a different `override close`. */
  readonly conflict?: string;
}

/**
 * The statements of a billing cycle in order, while `more` holds for the period and the actual
 * closing date of the one before it (docs/core/cycles.md, "Statement ranges"). `closings` are the
 * `occurred` closing transactions that count, by period number.
 */
export function statementDates(
  billing: BillingCycle,
  weekStart: Weekday,
  closings: ReadonlyMap<number, Closing>,
  more: (p: PeriodDate, previous: string | undefined) => boolean,
): StatementDates[] {
  const overrides = overrideMap(billing.cycle, weekStart);
  const out: StatementDates[] = [];
  const dates = periodDates(billing.cycle, weekStart);
  let current = dates.next();
  let previous: string | undefined;
  while (!current.done && more(current.value, previous)) {
    const period = current.value;
    const following = dates.next();
    const next = following.done ? undefined : following.value;
    const inRange = (d: string): boolean =>
      (previous === undefined || d >= previous) && (next === undefined || d <= next.nominal);
    const own = overrides.get(period.n);
    const closing = closings.get(period.n);
    // The last line in range wins; a line out of range is skipped, leaving the one before it.
    const closes = own?.closes ?? [];
    const override = [...closes].reverse().find((c) => inRange(c.close))?.close;
    const outOfRange = closes.filter((c) => !inRange(c.close));
    const used = closing && inRange(closing.date) ? closing : undefined;
    const date = used?.date ?? override ?? period.nominal;
    const due = own?.due ?? billing.due;
    out.push({
      period,
      date,
      ...(due && { due: dueDate(date, due) }),
      ...(used && { transaction: used.transaction }),
      ...(closing && !used && { transactionOutOfRange: closing.transaction }),
      ...(outOfRange.length > 0 && { overridesOutOfRange: outOfRange }),
      ...(used && override !== undefined && used.date !== override && { conflict: override }),
    });
    previous = date;
    current = following;
  }
  return out;
}

interface Overrides {
  /** Every `override close` of the period, in source order. */
  readonly closes: { readonly close: string; readonly span?: SourceSpan }[];
  /** The last `override due`. */
  due?: Due;
}

/** Each period's override lines: every `close` in source order, and the last `due`. */
function overrideMap(cycle: Cycle, weekStart: Weekday): Map<number, Overrides> {
  const map = new Map<number, Overrides>();
  for (const o of cycle.overrides)
    for (const n of selectedPeriods(cycle, weekStart, o.from, o.to) ?? []) {
      let own = map.get(n);
      if (!own) map.set(n, (own = { closes: [] }));
      if (o.close !== undefined)
        own.closes.push({ close: o.close, ...(o.span && { span: o.span }) });
      if (o.due !== undefined) own.due = o.due;
    }
  return map;
}
