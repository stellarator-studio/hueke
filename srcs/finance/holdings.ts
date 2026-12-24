// `trades` and `holdings` (docs/core/valuation.md, "Cost and gains"): what was bought and sold of a
// commodity, at what average cost, and what is held of it at a point.

import { inAccount } from "../data/model/account.js";
import { compareText } from "../data/model/order.js";
import type { Amount, Decimal, Id, Posting, TimeValue } from "../data/model/types.js";
import { diagnostic } from "../data/source/diagnostics.js";
import type { Diagnostic } from "../data/source/source.js";
import { compareTime, matches, timeInput } from "../data/time/time.js";
import {
  abs,
  add,
  cmp,
  decimal,
  div,
  isZero,
  mul,
  rational,
  rounded,
  sub,
  ZERO,
  type Rational,
} from "../data/values/decimal.js";
import { accountsById, initialized, sourceOrder, type Hueke } from "../engine/hueke.js";
import type { TimeInput } from "../engine/query/query.js";
import { tableOf } from "./price-table.js";
import { priceAt, type PriceEntry, type PriceQuote } from "./valuation.js";

/** One purchase or sale of the held commodity; amounts are in the quote commodity. */
export interface TradeRow {
  readonly transaction: Id;
  readonly posting: Id;
  readonly effective: TimeValue;
  readonly quantity: Decimal; // positive for a purchase, negative for a sale
  readonly unitPrice?: Decimal;
  readonly total?: Decimal;
  readonly cost?: Decimal; // of what was bought, or of the part sold
  readonly realized?: Decimal; // for a sale
  readonly averageCost?: Decimal; // after this row
}

/** What is held of one commodity at a point; amounts are in the quote commodity. */
export interface Holding {
  readonly commodity: Id;
  readonly quote: Id;
  readonly at: TimeValue;
  readonly quantity: Decimal;
  readonly cost?: Decimal;
  readonly averageCost?: Decimal;
  readonly unitPrice?: Decimal;
  readonly value?: Decimal;
  readonly unrealized?: Decimal;
  readonly valueSource?: PriceQuote["basis"] | "cost";
}

export interface TradesOptions {
  readonly commodity: Id;
  readonly quote: Id;
  /** Sub-accounts included; every asset account if absent or empty. */
  readonly accounts?: readonly Id[];
  /** Limits the rows listed, not what their average cost is computed from. */
  readonly range?: TimeInput;
  /** Convert what is not in the quote to it, at the price of each posting's own day. */
  readonly convertCosts?: boolean;
  readonly fallback?: readonly PriceEntry[];
}

export interface HoldingsOptions {
  /** Every commodity held but the quote if absent. */
  readonly commodity?: Id;
  readonly quote: Id;
  /** Sub-accounts included; every asset account if absent or empty. */
  readonly accounts?: readonly Id[];
  readonly at: TimeInput;
  /** Convert what is not in the quote to it, at the price of each posting's own day. */
  readonly convertCosts?: boolean;
  /** Where values come from; nothing is valued if absent. */
  readonly value?: "ledger" | "cost";
  readonly override?: readonly PriceEntry[];
  readonly fallback?: readonly PriceEntry[];
}

export interface Trades {
  readonly rows: readonly TradeRow[];
  readonly diagnostics: readonly Diagnostic[];
}

export interface Holdings {
  readonly holdings: readonly Holding[];
  readonly diagnostics: readonly Diagnostic[];
}

/** A posting that changes what is held, or what is left of it after moves offset the rest. */
interface Change {
  readonly posting: Posting;
  readonly quantity: Rational;
  readonly share: Rational; // the part of the posting that `quantity` is
}

/** An amount in the quote commodity, or undefined when it is not in it and is not converted. */
type InQuote = (amount: Amount, on: TimeValue) => Rational | undefined;

type Problem = "valuation.incomplete-cost" | "valuation.negative-position";

/** Why a figure is left out, and the first posting responsible. */
interface Gap {
  readonly code: Problem;
  readonly posting: Id;
}

/** What is held after some changes. `cost` is absent exactly when there is a gap. */
interface Position {
  readonly quantity: Rational;
  readonly cost?: Rational;
  readonly gap?: Gap;
}

const ONE: Rational = { n: 1n, d: 1n };
/**
 * Keeps a cost short: exact, the fraction held would grow with every sale at the average cost
 * (docs/core/valuation.md, "Cost and gains").
 */
const short = (r: Rational): Rational => rounded(r, 12);
const NOTHING: Position = { quantity: ZERO, cost: ZERO };

export function trades(ledger: Hueke, options: TradesOptions): Trades {
  const { commodity, quote } = options;
  if (!initialized(ledger)) throw new Error("trades() before init()");
  if (!commodity || !quote) throw new Error("trades() needs a commodity and a quote");
  if (commodity === quote) throw new Error(`trades(): ${commodity} is valued in itself`);
  const range = options.range === undefined ? undefined : timeInput(options.range, ledger.settings);
  const inQuote = quoted(ledger, options);
  const rows: TradeRow[] = [];
  const gaps: Gap[] = [];
  let position = NOTHING;
  for (const change of changes(ledger, options.accounts, commodity).get(commodity) ?? []) {
    const step = applied(position, change, inQuote);
    position = step.position;
    if (range && !matches(change.posting.effective, "within", range)) continue;
    rows.push(step.row);
    gaps.push(...step.gaps);
  }
  return { rows, diagnostics: warnings(commodity, quote, gaps) };
}

export function holdings(ledger: Hueke, options: HoldingsOptions): Holdings {
  const { commodity, quote, value } = options;
  if (!initialized(ledger)) throw new Error("holdings() before init()");
  if (!quote) throw new Error("holdings() needs a quote");
  if (commodity === quote) throw new Error(`holdings(): ${quote} is valued in itself`);
  const at = timeInput(options.at, ledger.settings);
  // Checked even when nothing is valued or converted.
  tableOf("override", options.override);
  const inQuote = quoted(ledger, options);
  const all = changes(ledger, options.accounts, commodity);
  const listed =
    commodity === undefined
      ? [...all.keys()].filter((c) => c !== quote).sort(compareText)
      : [commodity];
  const rows: Holding[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const c of listed) {
    let position = NOTHING;
    for (const change of all.get(c) ?? [])
      if (matches(change.posting.effective, "until", at))
        position = applied(position, change, inQuote).position;
    const { quantity, cost, gap } = position;
    if (commodity === undefined && isZero(quantity)) continue;
    const average = cost && !isZero(quantity) ? div(cost, quantity) : undefined;
    if (gap) diagnostics.push(...warnings(c, quote, [gap]));

    let price: Rational | undefined;
    let worth: Rational | undefined;
    let source: Holding["valueSource"];
    if (value === "cost") {
      price = average;
      worth = cost;
      source = "cost";
    } else if (value === "ledger") {
      const found = priceAt(ledger, {
        commodity: c,
        quote,
        at,
        ...(options.override && { override: options.override }),
        ...(options.fallback && { fallback: options.fallback }),
      });
      if (found) {
        price = rational(found.unitPrice);
        worth = mul(quantity, price);
        source = found.basis;
      } else
        diagnostics.push(
          diagnostic("valuation.missing-price", `${c} has no price in ${quote} at ${at.literal}`),
        );
    }
    rows.push({
      commodity: c,
      quote,
      at,
      quantity: decimal(quantity),
      ...(cost && { cost: decimal(cost) }),
      ...(average && { averageCost: decimal(average) }),
      ...(price && { unitPrice: decimal(price) }),
      ...(worth && { value: decimal(worth) }),
      ...(worth && cost && { unrealized: decimal(sub(worth, cost)) }),
      ...(worth && source && { valueSource: source }),
    });
  }
  return { holdings: rows, diagnostics };
}

/**
 * The changes in each commodity held on the accounts, or in one, in the order of postings on the
 * effective axis (docs/core/query.md, "Ordering").
 */
function changes(
  ledger: Hueke,
  given: readonly Id[] | undefined,
  commodity: Id | undefined,
): ReadonlyMap<Id, readonly Change[]> {
  const accounts = accountsById(ledger);
  const included = (account: Id): boolean =>
    given && given.length > 0
      ? given.some((a) => inAccount(account, a))
      : accounts.get(account)?.type === "asset";
  const order = sourceOrder(ledger);
  const found = new Map<Id, { change: Change; order: number }[]>();
  for (const t of ledger.transactions) {
    if (t.occurrence !== "occurred") continue;
    const own = new Map<Id, Posting[]>();
    for (const p of t.postings) {
      const c = p.amount.commodity;
      if (commodity !== undefined && c !== commodity) continue;
      if (p.amount.value === "0" || !included(p.account)) continue;
      const list = own.get(c);
      if (list) list.push(p);
      else own.set(c, [p]);
    }
    for (const [c, postings] of own) {
      const list = found.get(c) ?? [];
      found.set(c, list);
      for (const change of withoutMoves(postings)) list.push({ change, order: order(t) });
    }
  }
  // The sort is stable: within a transaction, postings keep their written order.
  return new Map(
    [...found].map(([c, list]) => [
      c,
      list
        .sort(
          (a, b) =>
            compareTime(a.change.posting.effective, b.change.posting.effective) ||
            a.order - b.order,
        )
        .map((x) => x.change),
    ]),
  );
}

/**
 * One transaction's postings in one commodity, with moves offset (docs/core/valuation.md, "Cost and
 * gains"): among those without a price, what goes out against what comes in, from the first written.
 */
function withoutMoves(postings: readonly Posting[]): Change[] {
  let incoming = ZERO;
  let outgoing = ZERO;
  for (const p of postings) {
    if (p.price) continue;
    const quantity = rational(p.amount.value);
    if (quantity.n > 0n) incoming = add(incoming, quantity);
    else outgoing = sub(outgoing, quantity);
  }
  const moved = cmp(incoming, outgoing) < 0 ? incoming : outgoing;
  const left = { in: moved, out: moved };
  const out: Change[] = [];
  for (const posting of postings) {
    const quantity = rational(posting.amount.value);
    if (posting.price) {
      out.push({ posting, quantity, share: ONE });
      continue;
    }
    const side = quantity.n > 0n ? "in" : "out";
    const size = abs(quantity);
    const offset = cmp(size, left[side]) < 0 ? size : left[side];
    left[side] = sub(left[side], offset);
    const share = div(sub(size, offset), size);
    if (!isZero(share)) out.push({ posting, quantity: mul(quantity, share), share });
  }
  return out;
}

/** Reads amounts in the quote, converting them when asked; each commodity and day priced once. */
function quoted(
  ledger: Hueke,
  options: Pick<TradesOptions, "quote" | "convertCosts" | "fallback">,
): InQuote {
  const { quote, convertCosts, fallback } = options;
  // Checked even when nothing needs a price.
  tableOf("fallback", fallback);
  const known = new Map<string, Rational | undefined>();
  return (amount, on) => {
    const value = rational(amount.value);
    if (amount.commodity === quote) return value;
    if (convertCosts !== true) return undefined;
    const key = `${amount.commodity} ${on.localEnd}`;
    if (!known.has(key)) {
      const found = priceAt(ledger, {
        commodity: amount.commodity,
        quote,
        at: on.localEnd,
        ...(fallback && { fallback }),
      });
      known.set(key, found && rational(found.unitPrice));
    }
    const price = known.get(key);
    return price && short(mul(value, price));
  };
}

/** What one change does to a position, and its row. */
function applied(
  before: Position,
  { posting, quantity, share }: Change,
  inQuote: InQuote,
): { position: Position; row: TradeRow; gaps: readonly Gap[] } {
  const read = (amount: Amount | undefined): Rational | undefined => {
    const value = amount && inQuote(amount, posting.effective);
    return value && mul(value, share);
  };
  const size = abs(quantity);
  const after = add(before.quantity, quantity);
  const total = read(posting.price);
  const unknown: Gap = { code: "valuation.incomplete-cost", posting: posting.id };
  const gaps: Gap[] = [];
  let cost: Rational | undefined; // of what was bought, or of the part sold
  let realized: Rational | undefined;
  let position: Position;

  if (after.n < 0n || (before.quantity.n < 0n && isZero(after))) {
    const gap: Gap =
      before.quantity.n < 0n && before.gap
        ? before.gap
        : { code: "valuation.negative-position", posting: posting.id };
    gaps.push(gap);
    position = isZero(after) ? NOTHING : { quantity: after, gap };
  } else if (quantity.n > 0n) {
    // From below zero, only the part above zero is bought.
    // Without a cost or price, its weight is its amount, which only converting puts in the quote.
    const weight = read(posting.cost ?? posting.price ?? posting.amount);
    const held = before.quantity.n < 0n ? NOTHING : before;
    cost = weight && short(before.quantity.n < 0n ? mul(weight, div(after, size)) : weight);
    const gap = held.gap ?? (cost ? undefined : unknown);
    position =
      gap || !held.cost || !cost
        ? { quantity: after, gap: gap ?? unknown }
        : { quantity: after, cost: add(held.cost, cost) };
    if (gap) gaps.push(gap);
  } else {
    const sold = posting.cost
      ? read(posting.cost)
      : before.cost && mul(before.cost, div(size, before.quantity));
    cost = sold && short(sold);
    realized = posting.price ? total && cost && sub(total, cost) : ZERO;
    const gap = before.gap ?? (cost ? undefined : unknown);
    if (isZero(after)) position = NOTHING;
    else if (gap || !before.cost || !cost) position = { quantity: after, gap: gap ?? unknown };
    else position = { quantity: after, cost: sub(before.cost, cost) };
    // The last sale closes a gap: it says why only when a figure of its own is missing.
    if (gap && (!isZero(after) || !cost)) gaps.push(gap);
    else if (!realized) gaps.push(unknown);
  }

  return {
    position,
    gaps,
    row: {
      transaction: posting.transaction,
      posting: posting.id,
      effective: posting.effective,
      quantity: decimal(quantity),
      ...(total && { unitPrice: decimal(div(total, size)), total: decimal(total) }),
      ...(cost && { cost: decimal(cost) }),
      ...(realized && { realized: decimal(realized) }),
      ...(position.cost && !isZero(after) && { averageCost: decimal(div(position.cost, after)) }),
    },
  };
}

/** One warning per code, naming the first posting responsible. */
function warnings(commodity: Id, quote: Id, gaps: readonly Gap[]): Diagnostic[] {
  const first = new Map<Problem, Id>();
  for (const g of gaps) if (!first.has(g.code)) first.set(g.code, g.posting);
  return [...first].map(([code, posting]) =>
    diagnostic(
      code,
      code === "valuation.incomplete-cost"
        ? `${commodity}: posting ${posting} has no cost or price in ${quote}`
        : `${commodity}: the quantity held is below zero from posting ${posting}`,
    ),
  );
}
