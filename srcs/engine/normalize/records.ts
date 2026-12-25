// Normalization of records: Raw transactions and balances become derived ones. Times and status
// are inherited, prices and costs become totals, and an omitted amount is filled in. References
// with a role Core does not define are skipped.

import type {
  Account,
  AccountRoot,
  Amount,
  Balance,
  Breakdown,
  PriceRecord,
  Figure,
  Id,
  Posting,
  Reference,
  Status,
  TimeValue,
  Transaction,
} from "../../data/model/types.js";
import { anchorKey } from "../../data/raw/anchor.js";
import { labelMonth } from "../../data/model/cycle.js";
import { isPnl, obligationPlaceIn } from "../../data/model/account.js";
import type {
  AnchorRef,
  BalanceData,
  BreakdownLine,
  ItemData,
  PostingData,
  PriceData,
  PriceRecordData,
  TransactionData,
} from "../../data/raw/model.js";
import type { Diagnostic, SourcePath, SourceSpan } from "../../data/source/source.js";
import {
  isOneDay,
  isOneDayOrMoment,
  parseTime,
  TimeError,
  type TimeContext,
} from "../../data/time/time.js";
import { abs, decimal, mul, neg, rational, sum } from "../../data/values/decimal.js";
import {
  NumberError,
  parseAmount,
  parseFigureValue,
  parseCommodity,
  parseNumber,
  splitFigure,
  type AliasTable,
  type NumberFormat,
} from "../../data/values/number.js";
import { diagnostic, type Code } from "../../data/source/diagnostics.js";
import { metaFrom, weightOf, type SourcedItem } from "./shared.js";

export interface RecordContext {
  /** The module of the record being read. */
  readonly source: SourcePath;
  readonly format: NumberFormat;
  readonly aliases: AliasTable;
  readonly time: TimeContext;
  readonly roots: ReadonlyMap<string, AccountRoot>;
  readonly accounts: ReadonlyMap<Id, Account>;
  /** Whether an anchor defines its record: an anchor defined more than once does not. */
  readonly defines: (anchor: AnchorRef) => boolean;
  /** An anchor's key, a billing cycle's period written as its label; `anchorKey` by default. */
  readonly key?: (anchor: AnchorRef) => string;
  /** The label of a billing cycle's period; its month is the accounting time of its transaction. */
  readonly label?: (anchor: AnchorRef) => string | undefined;
  /** What a slot of a template stands for. */
  readonly slot?: (slot: NonNullable<PostingData["slot"]>) => Amount;
  /**
   * What is taken from a template: the lines, and the references of the header. What is wrong with
   * them is reported on the template.
   */
  readonly given?: { readonly lines: ReadonlySet<PostingData>; readonly refs: boolean };
  readonly out: Diagnostic[];
  /** Digits after the decimal mark of each written posting amount, for precision checks. */
  readonly decimals: Map<Posting, number>;
  /** Largest number of digits written per commodity, for commodities without `precision`. */
  readonly usedDecimals: Map<Id, number>;
}

/** The digits written in one record, counted only once the record loads. */
type Written = [Id, number][];

/** The record is not loaded; the diagnostic has been reported (or none is due). */
class Dropped extends Error {}

function fail(
  ctx: RecordContext,
  code: Code,
  message: string,
  data: { span?: TransactionData["span"] },
): never {
  ctx.out.push(diagnostic(code, message, ctx.source, data.span));
  throw new Dropped(message);
}

/** Reads one record; undefined when it is not loaded, which has been reported. */
export function loaded<T>(
  ctx: RecordContext,
  data: { span?: TransactionData["span"] },
  read: () => T,
): T | undefined {
  const report = (code: Code, message: string): void => {
    ctx.out.push(diagnostic(code, message, ctx.source, data.span));
  };
  try {
    return read();
  } catch (e) {
    if (e instanceof NumberError) report("parse.invalid-number", e.message);
    else if (e instanceof TimeError) report(e.code, e.message);
    else if (!(e instanceof Dropped)) throw e;
    return undefined;
  }
}

/** Roles Core defines (docs/core/entities.md, "References and roles"). */
const ROLES = new Set(["person"]);

/** The references written, without those whose role is unknown. */
function referencesOf(
  ctx: RecordContext,
  written: readonly string[],
  span: SourceSpan | undefined,
): Reference[] {
  const refs: Reference[] = [];
  for (const text of written) {
    const colon = text.indexOf(":");
    const ref =
      colon < 0
        ? { role: "person", entity: text }
        : { role: text.slice(0, colon), entity: text.slice(colon + 1) };
    if (ROLES.has(ref.role)) refs.push(ref);
    else
      ctx.out.push(
        diagnostic(
          "name.unknown-role",
          `@${text}: Core defines no role "${ref.role}"`,
          ctx.source,
          span,
        ),
      );
  }
  return refs;
}

function amountOf(ctx: RecordContext, text: string, written?: (decimals: number) => void): Amount {
  const a = parseAmount(text, ctx.format, ctx.aliases);
  written?.(a.decimals);
  return { value: a.value, commodity: a.commodity };
}

function noteUse(ctx: RecordContext, written: Written): void {
  for (const [commodity, decimals] of written)
    ctx.usedDecimals.set(commodity, Math.max(ctx.usedDecimals.get(commodity) ?? 0, decimals));
}

/** A price or cost as a total (always positive); a written sign is reported and dropped. */
function totalOf(
  ctx: RecordContext,
  price: PriceData,
  quantity: Amount,
  span: SourceSpan | undefined,
): Amount {
  const p = amountOf(ctx, price.amount);
  if (rational(p.value).n < 0n)
    ctx.out.push(
      diagnostic(
        "posting.signed-price",
        `"${price.amount}" is written with a sign; prices and costs are used without one`,
        ctx.source,
        span,
      ),
    );
  const value =
    price.kind === "total"
      ? abs(rational(p.value))
      : abs(mul(rational(p.value), rational(quantity.value)));
  return { value: decimal(value), commodity: p.commodity };
}

interface Draft {
  readonly data: PostingData;
  readonly given: boolean; // from a template
  readonly id: Id;
  amount?: Amount;
  decimals?: number;
  price?: Amount;
  cost?: Amount;
  effective: TimeValue;
  status: Status;
  breakdown: Breakdown[];
}

/** One transaction, or undefined when it does not load. */
export function buildTransaction(
  data: TransactionData,
  id: Id,
  ctx: RecordContext,
): Transaction | undefined {
  const written: Written = [];
  const t = loaded(ctx, data, () => transaction(data, id, ctx, written));
  if (t) noteUse(ctx, written);
  return t;
}

function transaction(
  data: TransactionData,
  id: Id,
  ctx: RecordContext,
  written: Written,
): Transaction {
  const effective = parseTime(data.effective, ctx.time);
  // A transaction that defines a period has the month its label names as accounting time
  // (docs/core/cycles.md, "Closing transactions").
  const label = data.anchor && ctx.label?.(data.anchor);
  const accounting =
    label !== undefined
      ? parseTime(labelMonth(label), ctx.time)
      : data.accounting === undefined
        ? effective
        : parseTime(data.accounting, ctx.time);
  const occurrence = data.mark === "!" ? "planned" : data.mark === "#" ? "cancelled" : "occurred";
  const status: Status = data.mark === "*" ? "cleared" : "none";

  const templateOf = (given: boolean | undefined): RecordContext =>
    given ? { ...ctx, out: [] } : ctx;
  const draftOf = (p: PostingData, i: number): Draft => {
    const given = ctx.given?.lines.has(p) ?? false;
    const at = templateOf(given);
    let decimals: number | undefined;
    const amount =
      p.amount === undefined
        ? p.slot && ctx.slot?.(p.slot)
        : amountOf(ctx, p.amount, (d) => (decimals = d));
    let own = p.effective === undefined ? undefined : parseTime(p.effective, ctx.time);
    if (own && isPnl(ctx.roots, p.account)) {
      ctx.out.push(
        diagnostic(
          "posting.pnl-effective",
          `${p.account} is an income or expense account and cannot have its own time`,
          ctx.source,
          p.span,
        ),
      );
      own = undefined;
    }
    // A posting's effective time, its own or its transaction's, is one day or one moment.
    if (own && !isOneDayOrMoment(own))
      fail(
        ctx,
        "posting.invalid-effective",
        `${p.account}: [${own.literal}] is not one day or one moment`,
        p,
      );
    if (!own && !isOneDayOrMoment(effective))
      fail(
        ctx,
        "posting.invalid-effective",
        `${p.account} takes the transaction's time ${effective.literal}, which is not one day or one moment; write the period as the accounting time`,
        data,
      );
    const draft: Draft = {
      data: p,
      given,
      id: p.anchor && ctx.defines(p.anchor) ? anchorKey(p.anchor) : `${id}.${String(i + 1)}`,
      effective: own ?? effective,
      status: p.cleared ? "cleared" : status,
      breakdown: [],
      ...(amount && { amount }),
      ...(decimals !== undefined && { decimals }),
    };
    if (amount) {
      if (p.cost) draft.cost = totalOf(at, p.cost, amount, p.span);
      if (p.price) draft.price = totalOf(at, p.price, amount, p.span);
      written.push([amount.commodity, decimals ?? 0]);
    }
    // Without a written amount, a line has no posting commodity to agree with.
    const onPosting =
      amount === undefined ? [] : [amount.commodity, draft.price?.commodity, draft.cost?.commodity];
    draft.breakdown = breakdownOf(at, p, onPosting);
    return draft;
  };
  const drafts = data.postings.map((p, i) => {
    try {
      return draftOf(p, i);
    } catch (e) {
      // Reported on its own line; a line from a template is not in this transaction.
      const at = p.span && !ctx.given?.lines.has(p) ? p : data;
      if (e instanceof NumberError) return fail(ctx, "parse.invalid-number", e.message, at);
      if (e instanceof TimeError) return fail(ctx, e.code, e.message, at);
      throw e;
    }
  });

  // An omitted amount is the negated sum of the other weights, when they share one commodity.
  const omitted = drafts.filter((d) => !d.amount);
  if (omitted.length > 0) {
    const [missing] = omitted;
    const weights = drafts
      .filter((d) => d.amount)
      .map((d) => weightOf(d as Draft & { amount: Amount }));
    const commodities = new Set(weights.map((w) => w.commodity));
    const [commodity] = commodities;
    if (!missing || omitted.length > 1 || commodities.size !== 1 || commodity === undefined)
      fail(
        ctx,
        "txn.amount-not-inferable",
        omitted.length > 1
          ? "only one posting can omit its amount"
          : "the other postings' weights must all be in one commodity",
        data,
      );
    missing.amount = { value: decimal(neg(rational(sum(weights.map((w) => w.value))))), commodity };
  }

  if (occurrence !== "occurred" && drafts.some((d) => d.status === "cleared")) {
    ctx.out.push(
      diagnostic(
        "txn.cleared-not-occurred",
        `a ${occurrence} transaction cannot have cleared postings`,
        ctx.source,
        data.span,
      ),
    );
    for (const d of drafts) d.status = "none";
  }

  const postings = drafts.map((d): Posting => {
    const posting: Posting = {
      id: d.id,
      ...(!d.given && { ...(d.data.span && { span: d.data.span }), origin: d.data }),
      transaction: id,
      account: d.data.account,
      // Every amount is written or filled in: a transaction that cannot fill one in has failed.
      amount: d.amount as Amount,
      ...(d.price && { price: d.price }),
      ...(d.cost && { cost: d.cost }),
      status: d.status,
      effective: d.effective,
      tags: [], // resolved with every anchor known (anchors.ts, resolveTags)
      refs: referencesOf(templateOf(d.given), d.data.refs, d.data.span),
      meta: metaFrom(d.data.lines, d.data.trailer),
      breakdown: d.breakdown,
    };
    if (d.decimals !== undefined && !d.given) ctx.decimals.set(posting, d.decimals);
    return posting;
  });

  return {
    id,
    source: ctx.source,
    ...(data.span && { span: data.span }),
    origin: data,
    effective,
    accounting,
    ...(data.description !== undefined && { description: data.description }),
    occurrence,
    status,
    ...(data.primaryTag && { primaryTag: anchorKey(data.primaryTag.ref) }),
    tags: [], // resolved with every anchor known (anchors.ts, resolveTags)
    refs: referencesOf(templateOf(ctx.given?.refs), data.refs, data.span),
    meta: metaFrom(data.lines, data.trailer),
    postings,
  };
}

/**
 * Breakdown lines as written. A line's commodities are compared with each other and with those
 * written on the posting (its amount's, price's or cost's); none is ever taken from the posting.
 */
function breakdownOf(
  ctx: RecordContext,
  p: PostingData,
  onPosting: readonly (Id | undefined)[],
): Breakdown[] {
  const allowed = onPosting.filter((c) => c !== undefined);
  const out: Breakdown[] = [];
  for (const line of p.lines) {
    if (line.kind !== "breakdown") continue;
    const b = breakdownLine(ctx, line);
    out.push(b);
    const commodities = [
      ...new Set([b.unitPrice?.commodity, b.total?.commodity].filter((c) => c !== undefined)),
    ];
    const [commodity] = commodities;
    const message =
      commodities.length > 1
        ? `${line.name}: ${commodities.join(", ")} are different commodities`
        : commodity !== undefined && allowed.length > 0 && !allowed.includes(commodity)
          ? `${line.name}: ${commodity} is not written on the posting (${[...new Set(allowed)].join(", ")})`
          : undefined;
    if (message !== undefined)
      ctx.out.push(diagnostic("breakdown.commodity-mismatch", message, ctx.source, line.span));
  }
  return out;
}

/** A figure that cannot be read is only a warning: the line keeps its name. */
function breakdownLine(ctx: RecordContext, line: BreakdownLine): Breakdown {
  if (line.figure === undefined) return { name: line.name };
  const figure = (text: string): Figure => {
    const v = parseFigureValue(text, ctx.format, ctx.aliases);
    return { value: v.value, ...(v.commodity !== undefined && { commodity: v.commodity }) };
  };
  try {
    const parts = splitFigure(line.figure);
    const q = parts.quantity;
    return {
      name: line.name,
      ...(q && {
        quantity: {
          value: parseNumber(q.number, ctx.format).value,
          ...(q.unit && { unit: q.unit }),
        },
      }),
      ...(parts.unitPrice !== undefined && { unitPrice: figure(parts.unitPrice) }),
      ...(parts.total !== undefined && { total: figure(parts.total) }),
    };
  } catch (e) {
    if (!(e instanceof NumberError)) throw e;
    ctx.out.push(
      diagnostic(
        "breakdown.invalid-figure",
        `${line.name}: "${line.figure}" cannot be read; only the name is kept`,
        ctx.source,
        line.span,
      ),
    );
    return { name: line.name };
  }
}

function buildBalance(data: BalanceData, ctx: RecordContext): Balance | undefined {
  return loaded(ctx, data, () => {
    const effective = parseTime(data.time, ctx.time);
    if (!isOneDay(effective))
      fail(ctx, "balance.invalid-effective", `a Balance is on one day, not ${data.time}`, data);
    const accounting =
      data.accounting === undefined ? undefined : parseTime(data.accounting, ctx.time);
    let decimals = 0;
    const amount = amountOf(ctx, data.amount, (d) => (decimals = d));
    const [ref] = data.entity === undefined ? [] : referencesOf(ctx, [data.entity], data.span);
    // On obligations, only a pad on one obligation names an entity
    // (docs/core/balance.md, "Obligations in Balance assertions").
    const place = obligationPlaceIn(data.account, ctx.accounts);
    if (ref && place && !(data.pad && place.kind === "obligation"))
      fail(
        ctx,
        "balance.obligation-entity",
        `a Balance on ${data.account} asserts whole obligations and takes no entity`,
        data,
      );
    const pad = data.pad?.amount === undefined ? undefined : amountOf(ctx, data.pad.amount);
    const padPrice =
      data.pad?.price && pad ? totalOf(ctx, data.pad.price, pad, data.span) : undefined;
    const balance: Balance = {
      source: ctx.source,
      ...(data.span && { span: data.span }),
      origin: data,
      account: data.account,
      ...(ref && { entity: ref.entity }),
      effective,
      ...(accounting && { accounting }),
      amount,
      mode: data.pad ? "pad" : "hard",
      ...(pad && { pad }),
      ...(padPrice && { padPrice }),
      ...(data.pad?.account !== undefined && { padAccount: data.pad.account }),
      meta: metaFrom(data.lines, data.trailer),
    };
    noteUse(ctx, [[amount.commodity, decimals]]);
    return balance;
  });
}

/** A price record (docs/core/valuation.md, "Price records"). */
function buildPrice(data: PriceRecordData, ctx: RecordContext): PriceRecord | undefined {
  return loaded(ctx, data, () => {
    const effective = parseTime(data.time, ctx.time);
    if (!isOneDayOrMoment(effective))
      fail(
        ctx,
        "price.invalid-time",
        `a price record is at one day or one moment, not ${data.time}`,
        data,
      );
    const commodity = parseCommodity(data.commodity, ctx.aliases);
    const price = amountOf(ctx, data.amount);
    if (price.commodity === commodity)
      fail(ctx, "price.same-commodity", `${commodity} is priced in itself`, data);
    if (rational(price.value).n <= 0n)
      fail(ctx, "price.not-positive", `the price of ${commodity} must be positive`, data);
    return {
      source: ctx.source,
      ...(data.span && { span: data.span }),
      origin: data,
      commodity,
      quote: price.commodity,
      unitPrice: price.value,
      effective,
      meta: metaFrom(data.lines, data.trailer),
    };
  });
}

/** The records of a ledger or a group ledger, in module order. */
export interface Records {
  readonly transactions: Transaction[];
  readonly balances: Balance[];
  readonly prices: PriceRecord[];
  /** All of them, in the order they were written. */
  readonly records: (Transaction | Balance | PriceRecord)[];
}

/**
 * Steps 3 to 5 for each item: transactions and Balances, `ctx` giving the context of each
 * module. A transaction without an anchor that defines it is numbered `~1`, `~2`, … in order,
 * dropped ones included, so that dropping one does not renumber the others
 * (docs/core/ledger.md, "IDs").
 */
export function buildRecords(
  items: readonly SourcedItem[],
  ctx: (source: SourcePath, item: ItemData) => RecordContext,
): Records {
  let auto = 0;
  const out: Records = { transactions: [], balances: [], prices: [], records: [] };
  for (const { item, source, dropped } of items) {
    if (item.kind === "transaction") {
      const c = ctx(source, item);
      const id =
        item.anchor && c.defines(item.anchor)
          ? (c.key ?? anchorKey)(item.anchor)
          : `~${String(++auto)}`;
      if (dropped) continue;
      const t = buildTransaction(item, id, c);
      if (!t) continue;
      out.transactions.push(t);
      out.records.push(t);
    } else if (item.kind === "balance") {
      const b = buildBalance(item, ctx(source, item));
      if (!b) continue;
      out.balances.push(b);
      out.records.push(b);
    } else if (item.kind === "price") {
      const p = buildPrice(item, ctx(source, item));
      if (!p) continue;
      out.prices.push(p);
      out.records.push(p);
    }
  }
  return out;
}
