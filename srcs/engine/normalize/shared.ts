// Helpers used by more than one normalization step.

import type {
  Account,
  Amount,
  Balance,
  Id,
  Metadata,
  Posting,
  Transaction,
} from "../../data/model/types.js";
import { inAccount, obligationPlaceIn } from "../../data/model/account.js";
import { compareText } from "../../data/model/order.js";
import type { ItemData, Note } from "../../data/raw/model.js";
import type { SourcePath } from "../../data/source/source.js";
import { matches } from "../../data/time/time.js";
import {
  abs,
  add,
  cmp,
  decimal,
  mul,
  neg,
  rational,
  sub,
  tenToMinus,
  ZERO,
  type Rational,
} from "../../data/values/decimal.js";

/** A Raw record of the ledger with its module, in module order (docs/core/ledger.md). */
export interface SourcedItem {
  readonly item: ItemData;
  readonly source: SourcePath;
  /**
   * A transaction dropped for unsupported syntax: it is not loaded, but it still takes its number
   * and defines its anchors (docs/core/ledger.md, "IDs").
   */
  readonly dropped?: true;
}

interface NotedLine {
  readonly kind: string;
  readonly note?: Note;
  readonly trailer?: Note;
  readonly children?: readonly NotedLine[];
}

/**
 * Metadata in written order, the later value winning: whole lines and the ends of child lines,
 * those under `statement` included.
 */
export function metaFrom(lines: readonly NotedLine[], trailer?: Note): Metadata {
  const meta: Record<string, string> = {};
  const add = (note: Note | undefined): void => {
    if (note?.kind === "meta") meta[note.key] = note.value;
  };
  const addLines = (list: readonly NotedLine[]): void => {
    for (const l of list) {
      add(l.kind === "note" ? l.note : l.trailer);
      if (l.children) addLines(l.children);
    }
  };
  add(trailer);
  addLines(lines);
  return meta;
}

/** Weight for balancing: cost, else price, else the amount itself; signed like the amount. */
export function weightOf(p: { amount: Amount; price?: Amount; cost?: Amount }): Amount {
  const basis = p.cost ?? p.price;
  if (!basis) return p.amount;
  const value = rational(basis.value);
  return {
    value: decimal(rational(p.amount.value).n < 0n ? neg(value) : value),
    commodity: basis.commodity,
  };
}

/** Adds an amount to running totals by commodity. */
export function addTo(totals: Map<Id, Rational>, amount: Amount): Map<Id, Rational> {
  return totals.set(
    amount.commodity,
    add(totals.get(amount.commodity) ?? ZERO, rational(amount.value)),
  );
}

/** Running totals as amounts, one per commodity, sorted by commodity. */
export function amountsOf(totals: ReadonlyMap<Id, Rational>): Amount[] {
  return [...totals]
    .sort(([a], [b]) => compareText(a, b))
    .map(([commodity, total]) => ({ value: decimal(total), commodity }));
}

export const show = (r: Rational, commodity: Id): string => `${decimal(r)} ${commodity}`;

/**
 * Half a unit of a commodity's precision, times k: the tolerance of balancing
 * (docs/core/transactions.md, "Balancing") and, with k = 1, of Balance assertions.
 */
const halfUnit = (precision: number, k = 1): Rational =>
  mul(mul(rational("0.5"), tenToMinus(precision)), rational(String(k)));

/** Whether a difference is within the tolerance (`halfUnit`). */
export const withinHalfUnit = (difference: Rational, precision: number, k = 1): boolean =>
  cmp(abs(difference), halfUnit(precision, k)) <= 0;

/** The commodities in which postings do not balance, each with what is left over. */
export function imbalances(
  postings: readonly Posting[],
  precision: (id: Id) => number,
): { commodity: Id; total: Rational }[] {
  const groups = new Map<Id, { total: Rational; converted: number }>();
  for (const p of postings) {
    const w = weightOf(p);
    const g = groups.get(w.commodity) ?? { total: ZERO, converted: 0 };
    g.total = add(g.total, rational(w.value));
    if (p.cost ?? p.price) g.converted++;
    groups.set(w.commodity, g);
  }
  // k counts the weights converted by a price or cost, at least 1.
  return [...groups]
    .filter(([id, g]) => !withinHalfUnit(g.total, precision(id), Math.max(1, g.converted)))
    .map(([commodity, { total }]) => ({ commodity, total }));
}

/** The key of one account and one commodity, such as a line a refund is measured on. */
export const lineKey = (account: Id, commodity: Id): string => `${account}\u0000${commodity}`;

/** The account and commodity of a `lineKey`. */
export const lineOfKey = (key: string): { account: Id; commodity: Id } => {
  const [account = "", commodity = ""] = key.split("\u0000");
  return { account, commodity };
};

/** The entities of each obligation, by the obligation's account ID. */
export type ObligationEntities = ReadonlyMap<Id, readonly Id[]>;

/**
 * The entities of each obligation (docs/core/obligations.md, "Entities of an obligation"): the own
 * references of its occurred lending postings; without any, those of its repayment postings.
 */
export function obligationEntities(
  transactions: Iterable<Transaction>,
  accounts: ReadonlyMap<Id, Account>,
): Map<Id, Id[]> {
  const found = new Map<Id, { lending: Set<Id>; repayment: Set<Id> }>();
  for (const t of transactions) {
    if (t.occurrence !== "occurred") continue;
    for (const p of t.postings) {
      const place = obligationPlaceIn(p.account, accounts);
      if (place?.kind !== "obligation") continue;
      let entry = found.get(place.obligation);
      if (!entry) {
        entry = { lending: new Set(), repayment: new Set() };
        found.set(place.obligation, entry);
      }
      const direction = directionOf(p, accounts.get(place.root));
      if (direction === undefined) continue;
      const side = direction === "lending" ? entry.lending : entry.repayment;
      for (const r of p.refs) side.add(r.entity);
    }
  }
  return new Map(
    [...found].map(([id, e]) => [id, [...(e.lending.size > 0 ? e.lending : e.repayment)]]),
  );
}

/**
 * On a receivable, a positive posting lends and a negative one repays; on a payable, the other way
 * round. A zero posting does neither.
 */
export function directionOf(
  p: Posting,
  root: Account | undefined,
): "lending" | "repayment" | undefined {
  const n = rational(p.amount.value).n;
  if (n === 0n) return undefined;
  return (root?.obligation === "payable" ? n < 0n : n > 0n) ? "lending" : "repayment";
}

/**
 * The entities a posting is read with (docs/core/query.md, "Matched postings"): on an obligation,
 * the obligation's; otherwise its own references, else its transaction's.
 */
export function entitiesOf(
  t: Transaction,
  p: { readonly account?: Id; readonly refs: Posting["refs"] },
  accounts: ReadonlyMap<Id, Account>,
  obligations: ObligationEntities,
): readonly Id[] {
  if (p.account !== undefined) {
    const place = obligationPlaceIn(p.account, accounts);
    if (place?.kind === "obligation") return obligations.get(place.obligation) ?? [];
  }
  return (p.refs.length > 0 ? p.refs : t.refs).map((r) => r.entity);
}

/** Which postings a Balance counts: with an entity, only those read with it. */
type Belongs = (t: Transaction, p: Posting) => boolean;

/**
 * The postings of occurred transactions by account, each with its transaction: a balance then
 * reads only the postings of its account and the accounts under it, not the whole ledger.
 */
type PostingsByAccount = Map<Id, (readonly [Transaction, Posting])[]>;

/** Adds the postings of the occurred transactions to `index`; a new index without one. */
export function indexPostings(
  transactions: Iterable<Transaction>,
  index: PostingsByAccount = new Map(),
): PostingsByAccount {
  for (const t of transactions) {
    if (t.occurrence !== "occurred") continue;
    for (const p of t.postings) {
      const list = index.get(p.account);
      if (list) list.push([t, p]);
      else index.set(p.account, [[t, p]]);
    }
  }
  return index;
}

/**
 * Whether a posting holds an amount with no finite decimal form that a split or a group ledger's
 * conversion generated (docs/core/generators.md, "Tolerance for split fractions").
 */
function generatedFraction(p: Posting): boolean {
  return (
    p.origin === undefined &&
    p.tags.some(
      (t) => t.scope === "system" && (t.ref.name === "shared" || t.ref.name === "split"),
    ) &&
    // Values are written as decimals where they can be, so `n/d` has no finite decimal form.
    p.amount.value.includes("/")
  );
}

/**
 * The tolerance of a balance over these postings, as the k of `withinHalfUnit`: 2, one unit, when
 * they include a generated fraction; otherwise 1, half a unit.
 */
export function balanceTolerance(postings: Iterable<Posting>): 1 | 2 {
  for (const p of postings) if (generatedFraction(p)) return 2;
  return 1;
}

/**
 * Balance of `account` (with sub-accounts) in one commodity, up to the balance's point, and its
 * tolerance (see `balanceTolerance`).
 */
export function balanceAt(
  index: PostingsByAccount,
  account: Id,
  commodity: Id,
  at: Balance["effective"],
  belongs: Belongs,
): { total: Rational; k: 1 | 2 } {
  let total = ZERO;
  const counted: Posting[] = [];
  for (const [posted, postings] of index) {
    if (!inAccount(posted, account)) continue;
    for (const [t, p] of postings)
      if (p.amount.commodity === commodity && matches(p.effective, "until", at) && belongs(t, p)) {
        total = add(total, rational(p.amount.value));
        counted.push(p);
      }
  }
  return { total, k: balanceTolerance(counted) };
}

/**
 * The postings a Balance asserts (docs/core/balance.md, "Entities in Balance assertions"). On
 * obligations the entity never narrows the assertion.
 */
export function balanceBelongs(
  b: Balance,
  accounts: ReadonlyMap<Id, Account>,
  obligations: ObligationEntities,
): Belongs {
  const entity = b.entity;
  if (entity === undefined || obligationPlaceIn(b.account, accounts)) return () => true;
  return (t, p) => entitiesOf(t, p, accounts, obligations).includes(entity);
}

/** Postings not yet cleared in (after, at] for the diagnostics of a failed assertion. */
export function unclearedBetween(
  transactions: Iterable<Transaction>,
  b: Balance,
  after: Balance | undefined,
  belongs: Belongs,
): Posting[] {
  const out: Posting[] = [];
  for (const t of transactions) {
    if (t.occurrence !== "occurred") continue;
    for (const p of t.postings)
      if (
        p.status === "none" &&
        p.amount.commodity === b.amount.commodity &&
        inAccount(p.account, b.account) &&
        matches(p.effective, "until", b.effective) &&
        !(after && matches(p.effective, "until", after.effective)) &&
        belongs(t, p)
      )
        out.push(p);
  }
  return out;
}

/** One refunded record, measured (docs/core/anchors.md, "Refunds"). */
export interface RefundMeasure {
  /**
   * The original's signed net per measured account and commodity (`lineKey`), in the order
   * the measured postings first name them.
   */
  readonly original: Map<string, Rational>;
  /** The signed net of the occurred refunds on each of those accounts and commodities. */
  readonly refunded: Map<string, Rational>;
  /** The occurred refund transactions that name the record, in transaction order. */
  readonly refunds: Transaction[];
}

/**
 * Every record a refund tag names, by its ID, measured over the occurred refunds in transaction
 * order: a transaction on its income and expense postings, a posting on itself. A record named
 * only by planned or cancelled refunds has nothing refunded. `added` runs after each
 * refund is counted, for the diagnostic that names the refund which first exceeds.
 */
export function measureRefunds(
  transactions: readonly Transaction[],
  accounts: ReadonlyMap<Id, Account>,
  added?: (measure: RefundMeasure, refund: Transaction) => void,
): Map<Id, RefundMeasure> {
  const byId = new Map(transactions.map((t) => [t.id, t]));
  const postingById = new Map(transactions.flatMap((t) => t.postings.map((p) => [p.id, p])));
  const pnl = (account: Id): boolean => {
    const type = accounts.get(account)?.type;
    return type === "income" || type === "expense";
  };
  const net = (postings: readonly Posting[]): Map<string, Rational> => {
    const totals = new Map<string, Rational>();
    for (const p of postings) {
      const key = lineKey(p.account, p.amount.commodity);
      totals.set(key, add(totals.get(key) ?? ZERO, rational(p.amount.value)));
    }
    return totals;
  };
  const measures = new Map<Id, RefundMeasure>();
  for (const t of transactions) {
    const targets = new Set(
      t.tags.flatMap((tag) => (tag.scope === "refund" && tag.target ? [tag.target] : [])),
    );
    for (const target of targets) {
      let m = measures.get(target);
      if (!m) {
        const original = byId.get(target);
        const posting = postingById.get(target);
        const measured = original
          ? original.postings.filter((p) => pnl(p.account))
          : posting && [posting];
        if (!measured) continue;
        m = { original: net(measured), refunded: new Map(), refunds: [] };
        measures.set(target, m);
      }
      if (t.occurrence !== "occurred") continue;
      m.refunds.push(t);
      for (const [key, value] of net(t.postings))
        if (m.original.has(key)) m.refunded.set(key, add(m.refunded.get(key) ?? ZERO, value));
      added?.(m, t);
    }
  }
  return measures;
}

/** A refunded net counted in the opposite direction from the original's. */
export const refundedBack = (original: Rational, refunded: Rational): Rational =>
  original.n > 0n ? neg(refunded) : refunded;

/**
 * Whether the refunds exceed the original by more than the tolerance of Balance assertions; never
 * when the original is zero.
 */
export const refundExceeds = (original: Rational, refunded: Rational, precision: number): boolean =>
  original.n !== 0n &&
  cmp(sub(refundedBack(original, refunded), abs(original)), halfUnit(precision)) > 0;
