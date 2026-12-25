// Installment plans in normalization (docs/core/installments.md): the dates of a plan's periods are
// read first, so that they can be named; then its figures and its template; and once the precision
// of its commodity is known, the postings of every period.

import {
  findPeriod,
  findPlanPeriod,
  periodDates,
  statementDates,
  type PeriodDate,
} from "../../data/model/cycle.js";
import type {
  Account,
  Amount,
  Cycle,
  Id,
  Installment,
  InstallmentPeriod,
  Posting,
  TimeValue,
  Transaction,
} from "../../data/model/types.js";
import type {
  DeclarationData,
  PostingData,
  TagData,
  TransactionData,
} from "../../data/raw/model.js";
import { diagnostic, type Code } from "../../data/source/diagnostics.js";
import type { Diagnostic, SourcePath, SourceSpan } from "../../data/source/source.js";
import { matches, parseTime, TimeError, type TimeContext } from "../../data/time/time.js";
import {
  add,
  decimal,
  mul,
  neg,
  rational,
  ZERO,
  type Rational,
} from "../../data/values/decimal.js";
import { parseAmount, parseNumber } from "../../data/values/number.js";
import { writtenAnchors } from "./anchors.js";
import { cycleOf } from "./cycles.js";
import { planFigures, type PlanFigures } from "./installment-plan.js";
import type { PeriodLines } from "./fill.js";
import { buildTransaction, loaded, type RecordContext } from "./records.js";
import { templatePosting } from "./schedules.js";
import { metaFrom, type SourcedItem } from "./shared.js";
import type { WrittenAmount } from "./validate.js";

type Figure = "amount" | "interest" | "fee" | "rate";

/** A plan whose periods are dated; its amounts are not read yet. */
export interface PlanDates {
  readonly id: string;
  readonly source: SourcePath;
  readonly data: DeclarationData;
  /** Its periods, from 1 to `count`. */
  readonly dates: readonly PeriodDate[];
  readonly cycle?: Cycle;
  readonly follows?: NonNullable<Installment["follows"]>;
  readonly moved: ReadonlyMap<number, string>;
  readonly skipped: ReadonlySet<number>;
  /** The figures written for single periods, as text, in source order. */
  readonly written: readonly {
    readonly periods: readonly number[];
    readonly figure: Figure;
    readonly text: string;
    readonly span: SourceSpan | undefined;
  }[];
}

/** A property's tokens, joined by single spaces; the parser has checked them. */
const tokens = (text: string): string => text.trim().split(/\s+/).join(" ");

/** The value of a property written once. */
const valueOf = (data: DeclarationData, key: string): string | undefined =>
  propertyOf(data, key)?.text;

function propertyOf(
  data: DeclarationData,
  key: string,
): { text: string; span: SourceSpan | undefined } | undefined {
  for (const l of data.lines)
    if (l.kind === "property" && l.key === key) return { text: tokens(l.value), span: l.span };
  return undefined;
}

/** The account of the debt: that of the template line that holds the principal. */
const liabilityOf = (data: DeclarationData): Id | undefined =>
  data.postings.find((p) => p.slot?.name === "amount")?.account;

/** The plans whose periods can be dated, in source order. */
export function planDates(
  items: readonly SourcedItem[],
  accounts: ReadonlyMap<Id, Account>,
  time: TimeContext,
  out: Diagnostic[],
): PlanDates[] {
  const { weekStart } = time;
  return items.flatMap(({ item, source }) => {
    if (item.kind !== "installment" || !item.anchor) return [];
    const report = (code: Code, message: string, span: SourceSpan | undefined): void => {
      out.push(diagnostic(code, message, source, span));
    };
    const count = Number(valueOf(item, "count"));
    const anchor = valueOf(item, "follows");
    let dates: PeriodDate[];
    let basis: Pick<PlanDates, "cycle" | "follows">;
    if (anchor === undefined) {
      const own = item.lines.filter(
        (l) => l.kind === "property" && ["from", "every", "count"].includes(l.key),
      );
      const read = cycleOf(own, item.span, weekStart, report);
      if (!read) return [];
      // Asked first, since listing every date up to the last possible one takes long.
      const enough = findPeriod(read.cycle, weekStart, `n${String(count)}`) !== undefined;
      dates = enough ? [...periodDates(read.cycle, weekStart)] : [];
      basis = { cycle: read.cycle };
    } else {
      // An anchor defined more than once names no account.
      const defined = [...writtenAnchors(items, accounts)].filter(
        ({ ref }) => ref.scope === undefined && ref.period === undefined && ref.name === anchor,
      );
      const billing =
        defined.length === 1
          ? [...accounts.values()].find((a) => a.anchor === anchor)?.statement
          : undefined;
      if (!billing) {
        report(
          "installment.unknown-cycle",
          `follows ${anchor}: it is not the anchor of one account with a billing cycle`,
          item.span,
        );
        return [];
      }
      const from = valueOf(item, "from") ?? purchaseDate(items, item, time);
      if (from === undefined) {
        report(
          "installment.unknown-start",
          `without from, a posting on the account of the debt tagged #installment:${item.anchor.name} must say when the plan starts`,
          item.span,
        );
        return [];
      }
      // Closing transactions are left out: which statement is period 1 does not depend on them.
      let found = 0;
      const statements = statementDates(billing, weekStart, new Map(), (_, previous) => {
        if (previous !== undefined && previous > from) found++;
        return found < count;
      }).filter((s) => s.date > from);
      dates = statements.slice(0, count).map((s, i) => ({ ...s.period, n: i + 1 }));
      basis = { follows: { anchor, from, first: statements[0]?.period.n ?? 1 } };
    }
    if (dates.length < count) {
      report(
        "installment.too-few-periods",
        `the cycle ends before period ${String(count)}`,
        item.span,
      );
      return [];
    }

    const moved = new Map<number, string>();
    const skipped = new Set<number>();
    const written: PlanDates["written"][number][] = [];
    for (const line of item.lines) {
      if (line.kind !== "property" || (line.key !== "skip" && line.key !== "override")) continue;
      const [selector = "", param = "", ...rest] = tokens(line.value).split(" ");
      const periods = selected(dates, selector);
      if (!periods) {
        report(
          "cycle.unknown-period",
          `${line.key} ${selector}: the plan has no such period`,
          line.span,
        );
        continue;
      }
      if (line.key === "skip") for (const n of periods) skipped.add(n);
      else if (param === "date") for (const n of periods) moved.set(n, rest.join(" "));
      else
        written.push({ periods, figure: param as Figure, text: rest.join(" "), span: line.span });
    }
    return [{ id: item.anchor.name, source, data: item, dates, ...basis, moved, skipped, written }];
  });
}

/** The date of the first posting on the debt tagged with the plan: the purchase or the loan. */
function purchaseDate(
  items: readonly SourcedItem[],
  plan: DeclarationData,
  time: TimeContext,
): string | undefined {
  const id = plan.anchor?.name;
  const liability = liabilityOf(plan);
  const named = (tags: readonly TagData[]): boolean =>
    tags.some((t) => t.scope === "installment" && t.ref.name === id);
  let first: string | undefined;
  const note = (text: string): void => {
    try {
      const { localDate } = parseTime(text, time);
      if (first === undefined || localDate < first) first = localDate;
    } catch (e) {
      // The transaction does not load, and its time is reported there.
      if (!(e instanceof TimeError)) throw e;
    }
  };
  for (const { item, dropped } of items) {
    if (item.kind !== "transaction" || dropped || item.mark === "#") continue;
    for (const p of item.postings)
      if (p.account === liability && (named(item.tags) || named(p.tags)))
        note(p.effective ?? item.effective);
  }
  return first;
}

/** The numbers of the periods a selector names, or undefined when it names one the plan lacks. */
function selected(dates: readonly PeriodDate[], selector: string): number[] | undefined {
  const [from = "", to = from] = selector.split("..");
  const first = findPlanPeriod(dates, from);
  const last = findPlanPeriod(dates, to);
  if (!first || !last || last.n < first.n) return undefined;
  return Array.from({ length: last.n - first.n + 1 }, (_, i) => first.n + i);
}

/** A plan's written figures and its template, whose slots do not hold a period's figures yet. */
export interface PlanDraft {
  readonly of: PlanDates;
  readonly principal: Amount;
  readonly rate?: Rational;
  readonly fee: Rational;
  readonly written: ReadonlyMap<number, Partial<PlanFigures>>;
  readonly rates: ReadonlyMap<number, Rational>;
  readonly template: Transaction;
  /** The amounts written in the properties, to be checked like those of postings. */
  readonly figures: readonly WrittenAmount[];
}

export function planDraft(plan: PlanDates, ctx: RecordContext): PlanDraft | undefined {
  const { data } = plan;
  const invalid = (message: string, span = data.span): PlanDraft | undefined => {
    ctx.out.push(diagnostic("installment.invalid-amount", message, ctx.source, span));
    return undefined;
  };
  const figures: WrittenAmount[] = [];
  const read = loaded(ctx, data, () => {
    const amount = (text: string, span: SourceSpan | undefined): Amount => {
      const { value, commodity, decimals } = parseAmount(text, ctx.format, ctx.aliases);
      figures.push({ amount: { value, commodity }, decimals, span });
      return { value, commodity };
    };
    const percent = (text: string): Rational =>
      mul(rational(parseNumber(text.slice(0, -1), ctx.format).value), { n: 1n, d: 100n });
    const principal = propertyOf(data, "principal");
    const fee = propertyOf(data, "fee");
    const rate = valueOf(data, "rate");
    return {
      principal: amount(principal?.text ?? "", principal?.span),
      ...(fee && { fee: amount(fee.text, fee.span) }),
      ...(rate !== undefined && { rate: percent(rate) }),
      written: plan.written
        .filter((w) => w.figure !== "rate")
        .map((w) => ({ ...w, amount: amount(w.text, w.span) })),
      rates: new Map(
        plan.written
          .filter((w) => w.figure === "rate")
          .flatMap((w) => w.periods.map((n) => [n, percent(w.text)] as const)),
      ),
    };
  });
  if (!read) return undefined;
  const { principal } = read;
  if (rational(principal.value).n <= 0n) return invalid("the principal must be positive");
  if ([read.rate ?? ZERO, ...read.rates.values()].some((r) => r.n < 0n))
    return invalid("a rate cannot be negative");
  const written = new Map<number, Partial<PlanFigures>>();
  for (const w of [
    ...(read.fee ? [{ figure: "fee", amount: read.fee, span: data.span, periods: [] }] : []),
    ...read.written,
  ]) {
    if (w.amount.commodity !== principal.commodity)
      return invalid(
        `${w.figure} is in ${w.amount.commodity}, and the principal in ${principal.commodity}`,
        w.span,
      );
    if (rational(w.amount.value).n < 0n) return invalid(`${w.figure} cannot be negative`, w.span);
    for (const n of w.periods)
      written.set(n, { ...written.get(n), [w.figure]: rational(w.amount.value) });
  }
  // The slots stand for amounts in the principal's commodity; which ones is known later.
  const template = buildTransaction(periodData(plan, data.postings), plan.id, {
    ...ctx,
    slot: () => principal,
  });
  if (!template) return undefined;
  for (const { amount, decimals } of figures) {
    const { commodity } = amount;
    ctx.usedDecimals.set(commodity, Math.max(ctx.usedDecimals.get(commodity) ?? 0, decimals));
  }
  return {
    of: plan,
    principal,
    ...(read.rate && { rate: read.rate }),
    fee: read.fee ? rational(read.fee.value) : ZERO,
    written,
    rates: read.rates,
    template,
    figures,
  };
}

/** The transaction of one period as it would be written. */
const periodData = (plan: PlanDates, postings: readonly PostingData[]): TransactionData => ({
  kind: "transaction",
  ...(plan.data.span && { span: plan.data.span }),
  effective: plan.dates[0]?.nominal ?? "",
  mark: "!",
  ...(plan.data.tail ?? { refs: [], tags: [] }),
  lines: [],
  postings,
});

/** A plan whose figures are worked out. */
interface PlanRead {
  /** The plan, once its template's tags are resolved. */
  readonly plan: (template: Transaction) => Installment;
  readonly transactions: Transaction[];
  /** The template lines of period `n`, and what their slots stand for. */
  readonly lines: (n: number) => PeriodLines | undefined;
}

/**
 * The plan, from its draft and the precision of its commodity: complete once it is given its
 * template with its tags resolved. With the transactions of its periods, to be checked for balance.
 */
export function planOf(
  draft: PlanDraft,
  precision: number,
  ctx: RecordContext,
): PlanRead | undefined {
  const { of, principal, rate, fee } = draft;
  const { data } = of;
  const fail = (code: Code, message: string): ReturnType<typeof planOf> => {
    ctx.out.push(diagnostic(code, message, ctx.source, data.span));
    return undefined;
  };
  const count = of.dates.length;
  const method = valueOf(data, "method") as Installment["method"];
  const periodicRate = (valueOf(data, "periodic-rate") ?? "nominal") as "nominal" | "effective";
  const rounding = (valueOf(data, "rounding") ?? "half-up") as Installment["rounding"];
  const absorb = (valueOf(data, "absorb") ?? "last") as Installment["absorb"];
  const figures = planFigures({
    principal: rational(principal.value),
    count,
    ...(rate && { rate }),
    rates: draft.rates,
    periodicRate,
    rounding,
    absorb,
    fee,
    written: draft.written,
    precision,
  });
  if (!figures) return fail("installment.invalid-amount", "a period would repay less than nothing");
  for (const slot of ["interest", "fee"] as const)
    if (figures.some((f) => f[slot].n !== 0n) && !data.postings.some((p) => p.slot?.name === slot))
      return fail("template.missing-slot", `the plan has ${slot}, and no template line holds it`);

  const { commodity } = principal;
  // Periods with the same figures have the same transaction.
  const built = new Map<string, Transaction>();
  const lines = new Map<number, PeriodLines>();
  const periods: (Omit<InstallmentPeriod, "postings"> & { postings: readonly Posting[] })[] = [];
  for (const [i, f] of figures.entries()) {
    const date = of.dates[i];
    if (!date) return undefined;
    // A line for interest or a fee is left out of a period that has none.
    const postings = data.postings.filter(
      (p) => p.slot === undefined || p.slot.name === "amount" || f[p.slot.name].n !== 0n,
    );
    const slot: PeriodLines["slot"] = (s) => ({
      value: decimal(s.negated ? neg(f[s.name]) : f[s.name]),
      commodity,
    });
    lines.set(date.n, { postings, slot });
    // What is wrong with the lines themselves is reported once, on the template.
    const key = [f.amount, f.interest, f.fee].map(decimal).join(" ");
    const t =
      built.get(key) ??
      buildTransaction(periodData(of, postings), of.id, {
        ...ctx,
        out: [],
        decimals: new Map(),
        usedDecimals: new Map(),
        slot,
      });
    if (!t) return undefined;
    built.set(key, t);
    const moved = of.moved.get(date.n);
    const amount = (r: Rational): Amount => ({ value: decimal(r), commodity });
    periods.push({
      n: date.n,
      label: date.label,
      nominal: date.nominal,
      ...(moved !== undefined && { date: moved }),
      ...(of.skipped.has(date.n) && { skipped: true as const }),
      ...(rate && { rate: decimal(draft.rates.get(date.n) ?? rate) }),
      amount: amount(f.amount),
      interest: amount(f.interest),
      fee: amount(f.fee),
      postings: t.postings,
    });
  }
  const plan = (template: Transaction): Installment => {
    const { span, description, primaryTag, primaryTarget, refs, tags } = template;
    const tagsOf = new Map(template.postings.map((p) => [p.origin, p.tags]));
    return {
      id: of.id,
      source: of.source,
      ...(span && { span }),
      principal,
      count,
      method,
      ...(rate && { rate: decimal(rate), periodicRate }),
      rounding,
      absorb,
      ...(fee.n !== 0n && { fee: { value: decimal(fee), commodity } }),
      ...(of.cycle && { cycle: of.cycle }),
      ...(of.follows && { follows: of.follows }),
      liability: liabilityOf(data) ?? "",
      automatic: data.mark === undefined,
      ...(description !== undefined && { description }),
      refs,
      ...(primaryTag !== undefined && { primaryTag }),
      ...(primaryTarget !== undefined && { primaryTarget }),
      tags,
      periods: periods.map((x) => ({
        ...x,
        postings: x.postings.map((p) =>
          templatePosting({ ...p, tags: tagsOf.get(p.origin) ?? [] }),
        ),
      })),
      meta: metaFrom(data.lines, data.trailer),
    };
  };
  return { plan, transactions: [...built.values()], lines: (n) => lines.get(n) };
}

/** What was borrowed under a plan and what was repaid, up to `at` when it is given. */
export function planTotals(
  plan: Installment,
  transactions: Iterable<Transaction>,
  at?: TimeValue,
): { original: Rational; repaid: Rational } {
  let original = ZERO;
  let repaid = ZERO;
  const counts = (p: Posting, own: boolean): boolean =>
    p.account === plan.liability &&
    p.amount.commodity === plan.principal.commodity &&
    (own || p.tags.some((t) => t.scope === "installment" && t.target === plan.id)) &&
    (at === undefined || matches(p.effective, "until", at));
  for (const t of transactions) {
    if (t.occurrence !== "occurred") continue;
    // A transaction naming a period the plan does not have belongs to it only by its tags.
    const own =
      definesPeriodOf(plan.id, t) &&
      findPlanPeriod(plan.periods, t.id.slice(plan.id.length + 1)) !== undefined;
    for (const p of t.postings) {
      if (!counts(p, own)) continue;
      const value = rational(p.amount.value);
      if (value.n < 0n) original = add(original, neg(value));
      else repaid = add(repaid, value);
    }
  }
  return { original, repaid };
}

/** Whether a transaction defines a period of the schedule or plan `id`: its ID is the period's. */
export function definesPeriodOf(id: string, t: Transaction): boolean {
  if (!t.origin)
    return (
      t.tags.some(
        (g) => g.scope === "system" && (g.ref.name === "schedule" || g.ref.name === "installment"),
      ) && t.id.startsWith(`${id}/`)
    );
  const ref = t.origin.anchor;
  return (
    ref?.period !== undefined &&
    ref.scope === undefined &&
    ref.name === id &&
    t.id.startsWith(`${id}/`)
  );
}

/** Reports each plan whose debt, as written in the ledger, is not its principal. */
export function checkPrincipals(
  plans: readonly Installment[],
  transactions: readonly Transaction[],
  out: Diagnostic[],
): void {
  for (const plan of plans) {
    const original = decimal(planTotals(plan, transactions).original);
    const { value, commodity } = plan.principal;
    if (original === "0" || original === value) continue;
    out.push(
      diagnostic(
        "installment.principal-mismatch",
        `the principal is ${value} ${commodity}, and ${original} ${commodity} is owed on ${plan.liability}`,
        plan.source,
        plan.span,
      ),
    );
  }
}
