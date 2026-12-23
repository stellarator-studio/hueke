// Billing cycles in normalization (docs/core/cycles.md): reading an account's `statement`,
// naming each period by its label, and the checks that need the closing transactions: closings and overrides out of range,
// and overrides in conflict with a closing.

import type {
  Account,
  BillingCycle,
  Cycle,
  CycleOverride,
  CycleSegment,
  CycleSkip,
  CycleUnit,
  Due,
  Id,
  Transaction,
  Weekday,
} from "../../data/model/types.js";
import {
  closingsOf,
  emptySegments,
  findPeriod,
  labelMonth,
  selectedPeriods,
  statementDates,
} from "../../data/model/cycle.js";
import { anchorKey } from "../../data/raw/anchor.js";
import type { AnchorRef, ItemChild } from "../../data/raw/model.js";
import type { Diagnostic, SourcePath, SourceSpan } from "../../data/source/source.js";
import { diagnostic, type Code } from "../../data/source/diagnostics.js";
import type { SourcedItem } from "./shared.js";

type Report = (code: Code, message: string, span: SourceSpan | undefined) => void;

/**
 * The cycle written under `statement`, with its `due`, or on a schedule; undefined when it is
 * incomplete. The parser has checked the shape of each line; overrides and skips naming periods
 * the cycle lacks are reported and left out, and segments with no period are reported.
 */
export function cycleOf(
  lines: readonly ItemChild[],
  owner: SourceSpan | undefined,
  weekStart: Weekday,
  report: Report,
): BillingCycle | undefined {
  const segments: { from: string; every?: CycleSegment["every"]; span?: SourceSpan }[] = [];
  const overrides: CycleOverride[] = [];
  const skips: CycleSkip[] = [];
  let count: number | undefined;
  let until: string | undefined;
  let due: Due | undefined;
  for (const line of lines) {
    if (line.kind !== "property") continue;
    // Tokens are separated by any run of spaces and tabs; the parser has checked them.
    const { key } = line;
    const value = line.value.trim().split(/\s+/).join(" ");
    if (key === "from") segments.push({ from: value, ...(line.span && { span: line.span }) });
    else if (key === "every") {
      const [n = "1", unit = "day"] = value.split(" ");
      const last = segments.at(-1);
      if (last) last.every = { n: Number(n), unit: unit.replace(/s$/, "") as CycleUnit };
    } else if (key === "count") count = Number(value);
    else if (key === "until") until = value;
    else if (key === "due") due = dueOf(value);
    else if (key === "skip")
      skips.push({ ...selectorOf(value), ...(line.span && { span: line.span }) });
    else if (key === "override") {
      const [selector = "", param = "", ...rest] = value.split(" ");
      const written = rest.join(" ");
      overrides.push({
        ...selectorOf(selector),
        param: param as CycleOverride["param"],
        ...(param === "close"
          ? { close: written }
          : param === "date"
            ? { date: written }
            : { due: dueOf(written) }),
        ...(line.span && { span: line.span }),
      });
    }
  }
  const complete = segments.flatMap((s) => (s.every ? [{ from: s.from, every: s.every }] : []));
  if (segments.length === 0 || complete.length < segments.length) {
    report(
      "cycle.incomplete",
      segments.length === 0 ? "the cycle has no from" : "a segment of the cycle has no every",
      owner,
    );
    return undefined;
  }
  const order = complete
    .map((s, i) => ({ s, span: segments[i]?.span }))
    .sort((a, b) => (a.s.from < b.s.from ? -1 : a.s.from > b.s.from ? 1 : 0));
  const cycle = {
    segments: order.map((o) => o.s),
    ...(count !== undefined && { count }),
    ...(until !== undefined && { until }),
    overrides: [] as CycleOverride[],
  };
  for (const i of emptySegments(cycle, weekStart))
    report(
      "cycle.empty-segment",
      `the segment from ${order[i]?.s.from ?? ""} has no period: a later segment replaces it, or the cycle ends before it`,
      order[i]?.span,
    );
  const known =
    (key: string) =>
    (o: CycleSkip): boolean => {
      if (selectedPeriods(cycle, weekStart, o.from, o.to) !== undefined) return true;
      report(
        "cycle.unknown-period",
        `${key} ${o.to === undefined ? o.from : `${o.from}..${o.to}`}: the cycle has no such period`,
        o.span,
      );
      return false;
    };
  const skipped = skips.filter(known("skip"));
  return {
    cycle: {
      ...cycle,
      overrides: overrides.filter(known("override")),
      ...(skipped.length > 0 && { skips: skipped }),
    },
    ...(due && { due }),
  };
}

function selectorOf(text: string): { from: string; to?: string } {
  const [from = "", to] = text.split("..");
  return { from, ...(to !== undefined && { to }) };
}

function dueOf(text: string): Due {
  const days = /^\+(\d+) days?$/.exec(text);
  if (days) return { kind: "days", days: Number(days[1]) };
  return { kind: "next-month", day: Number(text.split(" ")[1]) };
}

/** How periods of billing cycles and schedules are named: by their labels (docs/core/cycles.md). */
export interface PeriodNames {
  /** The anchor's key, with a cycle's period written as its label: `card/2026-10`. */
  readonly key: (ref: AnchorRef) => string;
  /** The label of a cycle's period; undefined when the anchor names none. */
  readonly label: (ref: AnchorRef) => string | undefined;
  /** The anchors whose accounts write `statement`, whether or not the cycle loads. */
  readonly billing: ReadonlySet<string>;
}

/**
 * How the periods of the billing cycles and the schedules are named, and the checks on the
 * anchors of the transactions that define them (docs/core/cycles.md, "Closing transactions"): a period the cycle does not have
 * (`cycle.unknown-period`; the transaction keeps the anchor as written and defines no period), and
 * an accounting time written on a closing transaction (`cycle.period-accounting-time`). The Raw
 * records are not changed.
 */
export function periodNames(
  items: readonly SourcedItem[],
  accounts: ReadonlyMap<Id, Account>,
  anchors: { readonly billing: ReadonlySet<string>; readonly schedules: ReadonlySet<string> },
  schedules: readonly { readonly id: string; readonly cycle: Cycle }[],
  weekStart: Weekday,
  out: Diagnostic[],
): PeriodNames {
  const { billing } = anchors;
  const cycles = new Map<string, Cycle>();
  // An anchor of two cycles names the periods of neither, whichever comes first.
  const shared = new Set<string>();
  const add = (anchor: string, cycle: Cycle): void => {
    if (cycles.has(anchor)) shared.add(anchor);
    cycles.set(anchor, cycle);
  };
  for (const s of schedules) add(s.id, s.cycle);
  for (const a of accounts.values())
    if (a.anchor !== undefined && a.statement) add(a.anchor, a.statement.cycle);
  for (const anchor of shared) cycles.delete(anchor);
  const label = (ref: AnchorRef): string | undefined => {
    const cycle = ref.scope === undefined ? cycles.get(ref.name) : undefined;
    if (ref.period === undefined || !cycle) return undefined;
    return findPeriod(cycle, weekStart, ref.period)?.label;
  };
  const key = (ref: AnchorRef): string => {
    const own = label(ref);
    return own === undefined ? anchorKey(ref) : `${ref.name}/${own}`;
  };
  for (const { item, source } of items) {
    if (item.kind !== "transaction") continue;
    const anchor = item.anchor;
    if (anchor?.period === undefined || anchor.scope !== undefined) continue;
    if (!billing.has(anchor.name) && !anchors.schedules.has(anchor.name)) continue;
    const own = label(anchor);
    if (own === undefined)
      out.push(
        diagnostic(
          "cycle.unknown-period",
          `%${anchor.name}/${anchor.period}: the cycle has no such period`,
          source,
          item.span,
        ),
      );
    else if (item.accounting !== undefined)
      out.push(
        diagnostic(
          "cycle.period-accounting-time",
          `%${anchor.name}/${own} defines a period: its accounting time is ${labelMonth(own)}, not ${item.accounting}`,
          source,
          item.span,
        ),
      );
  }
  return { key, label, billing };
}

/**
 * Reports closing transactions and `override close` lines out of range, and closing transactions
 * whose date is used over a different override (docs/core/cycles.md, "Overrides" and "Closing
 * transactions"). Checked over the whole ledger.
 */
export function checkStatements(
  accounts: Iterable<Account>,
  transactions: readonly Transaction[],
  accountSources: ReadonlyMap<Id, SourcePath>,
  weekStart: Weekday,
  out: Diagnostic[],
): void {
  const byId = new Map(transactions.map((t) => [t.id, t]));
  for (const account of accounts) {
    const billing = account.statement;
    if (!billing || account.anchor === undefined) continue;
    const closings = closingsOf(account.anchor, billing, transactions, weekStart);
    let last = 0;
    for (const n of closings.keys()) last = Math.max(last, n);
    for (const o of billing.cycle.overrides)
      for (const n of selectedPeriods(billing.cycle, weekStart, o.from, o.to) ?? [])
        last = Math.max(last, n);
    const dates = statementDates(billing, weekStart, closings, (p) => p.n <= last);
    const at = (id: Id | undefined): Transaction | undefined =>
      id === undefined ? undefined : byId.get(id);
    for (const d of dates) {
      const label = `${account.anchor}/${d.period.label}`;
      const outOfRange = at(d.transactionOutOfRange);
      if (outOfRange)
        out.push(
          diagnostic(
            "statement.close-out-of-range",
            `%${label} is dated ${outOfRange.effective.literal}, outside the previous and the next closing; its date is not the closing date`,
            outOfRange.source,
            outOfRange.span,
          ),
        );
      for (const o of d.overridesOutOfRange ?? [])
        out.push(
          diagnostic(
            "statement.close-out-of-range",
            `override close ${o.close} for ${label} is outside the previous and the next closing; it is not used`,
            accountSources.get(account.id),
            o.span,
          ),
        );
      const closing = at(d.transaction);
      if (d.conflict !== undefined && closing)
        out.push(
          diagnostic(
            "cycle.override-conflict",
            `%${label} closes on ${d.date}, not on the override's ${d.conflict}; the transaction's date is used`,
            closing.source,
            closing.span,
          ),
        );
    }
  }
}
