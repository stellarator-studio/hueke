// Valuation (docs/core/valuation.md): the prices the ledger gives between commodities, with
// price tables given by the caller; a commodity's price history, and the price at a point.

import type { Amount, Decimal, Id, TimeValue } from "../data/model/types.js";
import { compareText } from "../data/model/order.js";
import type { SourcePath, SourceSpan } from "../data/source/source.js";
import { compareTime, matches, timeInput } from "../data/time/time.js";
import {
  abs,
  add,
  decimal,
  div,
  isZero,
  mul,
  rational,
  ZERO,
  type Rational,
} from "../data/values/decimal.js";
import { initialized, sourceOrder, type Hueke } from "../engine/hueke.js";
import type { TimeInput } from "../engine/query/query.js";
import { tableOf } from "./price-table.js";

/** One entry of a price table: one unit of `commodity` is worth `unitPrice` of `quote`. */
export interface PriceEntry {
  readonly commodity: Id;
  readonly quote: Id;
  readonly unitPrice: Decimal;
}

/** One price the ledger gives between two commodities (docs/core/valuation.md, "Price history"). */
export interface PriceRow {
  readonly effective: TimeValue;
  readonly commodity: Id;
  readonly quote: Id;
  readonly unitPrice: Decimal;
  readonly basis: "posting" | "price";
  /** Whether `unitPrice` is as written: a price record, a unit price or a unit cost. */
  readonly written: boolean;
  readonly transaction?: Id; // a posting's
  readonly posting?: Id;
  readonly source?: SourcePath; // a price record's
  readonly span?: SourceSpan;
}

/** One step of a path: a price row, or an entry of a price table. */
export interface PriceStep {
  readonly commodity: Id;
  readonly quote: Id;
  readonly unitPrice: Decimal;
  readonly basis: "posting" | "price" | "override" | "fallback";
  /** Whether `unitPrice` is as written or given, not worked out or turned around. */
  readonly written: boolean;
  readonly effective?: TimeValue;
  readonly transaction?: Id;
  readonly posting?: Id;
  readonly source?: SourcePath;
  readonly span?: SourceSpan;
}

/** The price of one commodity in another at a point (docs/core/valuation.md, "Price at a point"). */
export interface PriceQuote {
  readonly commodity: Id;
  readonly quote: Id;
  readonly at: TimeValue;
  readonly unitPrice: Decimal;
  readonly basis: "ledger" | "override" | "fallback";
  readonly steps: readonly PriceStep[];
}

export interface PricesOptions {
  readonly commodity: Id;
  readonly quote?: Id;
  readonly range?: TimeInput;
}

export interface PriceAtOptions {
  readonly commodity: Id;
  readonly quote: Id;
  readonly at: TimeInput;
  readonly override?: readonly PriceEntry[];
  readonly fallback?: readonly PriceEntry[];
}

const ONE: Rational = { n: 1n, d: 1n };

/** A price the ledger gives: one unit of `a` is worth `price` of `b`. */
interface Observation {
  readonly a: Id;
  readonly b: Id;
  readonly price: Rational;
  /** Whether `price`, of `a` in `b`, is as written. */
  readonly written: boolean;
  readonly row: Omit<PriceRow, "commodity" | "quote" | "unitPrice" | "written">;
}

/** Each ledger's observations, kept: a ledger never changes after `init`. */
const kept = new WeakMap<Hueke, readonly Observation[]>();

/**
 * The prices of postings and price records, in the order of "Prices from the ledger": by time at
 * its end; at the same time, postings in transaction order, then price records in ledger order.
 */
function observations(ledger: Hueke): readonly Observation[] {
  const found = kept.get(ledger);
  if (found) return found;
  const order = sourceOrder(ledger);
  const ranked: { o: Observation; rank: readonly number[] }[] = [];
  for (const t of ledger.transactions) {
    if (t.occurrence !== "occurred") continue;
    t.postings.forEach((p, i) => {
      const other = p.price ?? p.cost;
      if (!other || other.commodity === p.amount.commodity) return;
      const quantity = abs(rational(p.amount.value));
      const total = abs(rational(other.value));
      if (isZero(quantity) || isZero(total)) return;
      // As written only when the price or cost used was written per unit.
      const used = p.price ? p.origin?.price : p.origin?.cost;
      ranked.push({
        o: {
          a: p.amount.commodity,
          b: other.commodity,
          price: div(total, quantity),
          written: used?.kind === "unit",
          row: { effective: p.effective, basis: "posting", transaction: t.id, posting: p.id },
        },
        rank: [0, order(t), i],
      });
    });
  }
  ledger.prices.forEach((p, i) => {
    ranked.push({
      o: {
        a: p.commodity,
        b: p.quote,
        price: rational(p.unitPrice),
        written: true,
        row: {
          effective: p.effective,
          basis: "price",
          source: p.source,
          ...(p.span && { span: p.span }),
        },
      },
      rank: [1, i, 0],
    });
  });
  const list = ranked
    .sort(
      (x, y) => compareTime(x.o.row.effective, y.o.row.effective) || compareRanks(x.rank, y.rank),
    )
    .map((r) => r.o);
  if (initialized(ledger)) kept.set(ledger, list);
  return list;
}

function compareRanks(a: readonly number[], b: readonly number[]): number {
  for (const [i, x] of a.entries()) {
    const d = x - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * The observations of one pair, in either direction, by the local date they end on. `latest[i]` is
 * the one that comes last in the order of `observations` among those up to `days[i]`: local dates
 * and that order differ between time zones.
 */
interface PairHistory {
  readonly days: readonly string[];
  readonly latest: readonly Observation[];
}

const keptPairs = new WeakMap<Hueke, readonly PairHistory[]>();

function pairHistories(ledger: Hueke): readonly PairHistory[] {
  const found = keptPairs.get(ledger);
  if (found) return found;
  const pairs = new Map<string, { o: Observation; order: number }[]>();
  observations(ledger).forEach((o, order) => {
    const key = o.a < o.b ? `${o.a} ${o.b}` : `${o.b} ${o.a}`;
    const list = pairs.get(key);
    if (list) list.push({ o, order });
    else pairs.set(key, [{ o, order }]);
  });
  const histories = [...pairs.values()].map((list) => {
    const days: string[] = [];
    const latest: Observation[] = [];
    let last: { o: Observation; order: number } | undefined;
    const day = (x: { o: Observation }): string => x.o.row.effective.localEnd;
    for (const x of list.sort((a, b) => (day(a) < day(b) ? -1 : day(a) > day(b) ? 1 : 0))) {
      if (!last || x.order > last.order) last = x;
      if (days.at(-1) === day(x)) latest[latest.length - 1] = last.o;
      else {
        days.push(day(x));
        latest.push(last.o);
      }
    }
    return { days, latest };
  });
  if (initialized(ledger)) keptPairs.set(ledger, histories);
  return histories;
}

/** A pair's latest observation at the end of a point, as `until` reads it. */
function latest(pair: PairHistory, at: TimeValue): Observation | undefined {
  let low = 0;
  let high = pair.days.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((pair.days[middle] ?? "") <= at.localEnd) low = middle + 1;
    else high = middle;
  }
  return pair.latest[low - 1];
}

/** An observation read as `commodity` in the other commodity; turned around, not as written. */
function oriented(o: Observation, commodity: Id): { quote: Id; price: Rational; written: boolean } {
  return o.a === commodity
    ? { quote: o.b, price: o.price, written: o.written }
    : { quote: o.a, price: div(ONE, o.price), written: false };
}

/** The price history of a commodity (docs/core/valuation.md, "Price history"). */
export function prices(ledger: Hueke, options: PricesOptions): PriceRow[] {
  if (!initialized(ledger)) throw new Error("prices() before init()");
  if (!options.commodity) throw new Error("prices() needs a commodity");
  const range = options.range === undefined ? undefined : timeInput(options.range, ledger.settings);
  const rows: PriceRow[] = [];
  for (const o of observations(ledger)) {
    if (o.a !== options.commodity && o.b !== options.commodity) continue;
    const { quote, price, written } = oriented(o, options.commodity);
    if (options.quote !== undefined && quote !== options.quote) continue;
    if (range && !matches(o.row.effective, "within", range)) continue;
    rows.push({
      commodity: options.commodity,
      quote,
      unitPrice: decimal(price),
      written,
      ...o.row,
    });
  }
  return rows;
}

/** Edges of the price graph: from a commodity, to each other commodity, the step there. */
type Edges = Map<Id, Map<Id, PriceStep>>;

function setEdge(edges: Edges, step: PriceStep): void {
  let out = edges.get(step.commodity);
  if (!out) edges.set(step.commodity, (out = new Map<Id, PriceStep>()));
  out.set(step.quote, step);
}

/**
 * Both directions of one price: `a` → `b` as given, as written when `written`; `b` → `a` as its
 * reciprocal, never as written.
 */
function setPair(
  edges: Edges,
  a: Id,
  b: Id,
  price: Rational,
  written: boolean,
  step: Omit<PriceStep, "commodity" | "quote" | "unitPrice" | "written">,
): void {
  setEdge(edges, { commodity: a, quote: b, unitPrice: decimal(price), written, ...step });
  setEdge(edges, {
    commodity: b,
    quote: a,
    unitPrice: decimal(div(ONE, price)),
    written: false,
    ...step,
  });
}

const hasPair = (edges: Edges, a: Id, b: Id): boolean => edges.get(a)?.has(b) === true;

/**
 * The path with the fewest steps from `from` to `to`; among paths of one length, the one whose
 * commodity codes sort first, step by step. Breadth first, each commodity's neighbors in code
 * order, so the first path to reach a commodity is that one.
 */
function shortestPath(edges: Edges, from: Id, to: Id): PriceStep[] | undefined {
  const via = new Map<Id, PriceStep>();
  const seen = new Set([from]);
  let level = [from];
  while (level.length > 0 && !seen.has(to)) {
    const next: Id[] = [];
    for (const c of level)
      for (const [n, step] of [...(edges.get(c) ?? [])].sort(([x], [y]) => compareText(x, y))) {
        if (seen.has(n)) continue;
        seen.add(n);
        via.set(n, step);
        next.push(n);
      }
    level = next;
  }
  if (!seen.has(to)) return undefined;
  const steps: PriceStep[] = [];
  for (let c = to; c !== from;) {
    const step = via.get(c);
    if (!step) return undefined;
    steps.unshift(step);
    c = step.commodity;
  }
  return steps;
}

/** The price of a commodity in another at the end of a point (docs/core/valuation.md). */
export function priceAt(ledger: Hueke, options: PriceAtOptions): PriceQuote | undefined {
  if (!initialized(ledger)) throw new Error("priceAt() before init()");
  if (!options.commodity || !options.quote)
    throw new Error("priceAt() needs a commodity and a quote");
  const at = timeInput(options.at, ledger.settings);
  const override = tableOf("override", options.override);
  const fallback = tableOf("fallback", options.fallback);
  const { commodity, quote } = options;
  if (commodity === quote)
    return { commodity, quote, at, unitPrice: "1", basis: "ledger", steps: [] };

  // The latest price of each pair at the point.
  const edges: Edges = new Map();
  for (const pair of pairHistories(ledger)) {
    const o = latest(pair, at);
    if (o) setPair(edges, o.a, o.b, o.price, o.written, o.row);
  }
  for (const e of override) setPair(edges, e.a, e.b, e.price, true, { basis: "override" });
  let steps = shortestPath(edges, commodity, quote);
  if (!steps && fallback.length > 0) {
    for (const e of fallback)
      if (!hasPair(edges, e.a, e.b)) setPair(edges, e.a, e.b, e.price, true, { basis: "fallback" });
    steps = shortestPath(edges, commodity, quote);
  }
  if (!steps) return undefined;
  const unitPrice = steps.reduce((p, s) => mul(p, rational(s.unitPrice)), ONE);
  const basis = steps.some((s) => s.basis === "fallback")
    ? "fallback"
    : steps.some((s) => s.basis === "override")
      ? "override"
      : "ledger";
  return { commodity, quote, at, unitPrice: decimal(unitPrice), basis, steps };
}

export interface ConvertOptions {
  readonly amounts: readonly Amount[];
  readonly quote: Id;
  readonly at: TimeInput;
  readonly override?: readonly PriceEntry[];
  readonly fallback?: readonly PriceEntry[];
}

/** Amounts added up in one commodity (docs/core/valuation.md, "Converting amounts"). */
export interface Conversion {
  readonly amount: Amount;
  readonly unconverted: readonly Amount[];
}

/**
 * The amounts in `quote` at the end of `at`: each at the price `priceAt` gives its commodity,
 * those without a path left out and listed.
 */
export function convert(ledger: Hueke, options: ConvertOptions): Conversion {
  const { amounts, quote, at, override, fallback } = options;
  if (!initialized(ledger)) throw new Error("convert() before init()");
  if (!quote) throw new Error("convert() needs a quote");
  // The time and the tables are checked even when nothing needs a price.
  timeInput(at, ledger.settings);
  tableOf("override", override);
  tableOf("fallback", fallback);
  const price = new Map<Id, Rational | undefined>();
  const priceOf = (commodity: Id): Rational | undefined => {
    if (!price.has(commodity)) {
      const q = priceAt(ledger, {
        commodity,
        quote,
        at,
        ...(override && { override }),
        ...(fallback && { fallback }),
      });
      price.set(commodity, q && rational(q.unitPrice));
    }
    return price.get(commodity);
  };
  let total = ZERO;
  const unconverted: Amount[] = [];
  for (const a of amounts) {
    const p = a.commodity === quote ? ONE : priceOf(a.commodity);
    if (p === undefined) unconverted.push(a);
    else total = add(total, mul(rational(a.value), p));
  }
  return { amount: { value: decimal(total), commodity: quote }, unconverted };
}
