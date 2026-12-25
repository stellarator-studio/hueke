// Queries (docs/core/query.md): filter → group → aggregate. Each clause returns a new query.

import { accountsById, obligationEntitiesOf, sourceOrder, type Hueke } from "../hueke.js";
import { entitiesOf } from "../normalize/shared.js";
import { inAccount } from "../../data/model/account.js";
import { timeOnAxis, transactionTime } from "../../data/model/axis.js";
import type {
  Account,
  Axis,
  Breakdown,
  Id,
  Occurrence,
  Posting,
  Status,
  Tag,
  TimeValue,
  Transaction,
} from "../../data/model/types.js";
import { anchorKey } from "../../data/raw/anchor.js";
import type { AnchorRef } from "../../data/raw/model.js";
import { compareTime, matches, timeInput, type Predicate } from "../../data/time/time.js";
import { GroupedQuery, type GroupKey, type Grouped, type Hit } from "./group.js";
import { mergedPnlAccount } from "./tree.js";

const AXES: readonly Axis[] = ["accounting", "effective", "txn-effective"];

/** A time value, or its DSL text read with the ledger's time zone and week start. */
export type TimeInput = TimeValue | string;
/** A tag, or its DSL text written in full, with or without `#`: "tag:travel", "system:balance". */
export type TagInput = Tag | { readonly scope?: string; readonly ref: AnchorRef } | string;

/** One breakdown line, with the posting it is written under and that posting's transaction. */
export interface BreakdownLineRow {
  readonly transaction: Transaction;
  readonly posting: Posting;
  readonly line: Breakdown;
}

export interface TimeClause {
  readonly predicate: Predicate;
  readonly time: TimeValue;
}

interface State {
  readonly axis?: Axis;
  readonly times: readonly TimeClause[];
  readonly ids?: readonly Id[];
  readonly accounts?: readonly Id[];
  readonly entities?: readonly Id[];
  readonly tags?: readonly { scope: string; key: string }[];
  readonly primaryTag?: string;
  readonly occurrence: readonly Occurrence[];
  readonly status?: readonly Status[];
  readonly breakdown?: readonly string[];
  readonly involves?: readonly Id[];
}

/** The clauses that take a list of values. */
type ListClause = "ids" | "accounts" | "entities" | "tags" | "status" | "breakdown" | "involves";

// Kept outside the class so that the public API has only the clauses of the documents.
const states = new WeakMap<Query, { readonly hueke: Hueke; readonly state: State }>();

export function query(ledger: Hueke): Query {
  return new Query(ledger, { times: [], occurrence: ["occurred"] });
}

export class Query implements Iterable<Transaction> {
  constructor(hueke: Hueke, state: State) {
    states.set(this, { hueke, state });
  }

  /** Without a call, the query uses `effective`. Any other value is a misuse and throws. */
  axis(a: Axis): Query {
    if (!AXES.includes(a)) throw new Error(`"${a}" is not an axis`);
    return this.#with({ axis: a });
  }
  within(t: TimeInput): Query {
    return this.#time("within", t);
  }
  overlaps(t: TimeInput): Query {
    return this.#time("overlaps", t);
  }
  /** Up to t: from the start of the ledger; balances and reconciliation use it. */
  until(t: TimeInput): Query {
    return this.#time("until", t);
  }
  covers(t: TimeInput): Query {
    return this.#time("covers", t);
  }
  /** A transaction's ID at transaction level, a posting's ID at posting level. */
  ids(...ids: Id[]): Query {
    return this.#filter("ids", ids);
  }
  /** Posting level; sub-accounts included; a merged income and expense name also matches. */
  accounts(...ids: Id[]): Query {
    return this.#filter("accounts", ids);
  }
  /** Posting level, on the posting's references, else its transaction's; see `entitiesOf`. */
  entities(...ids: Id[]): Query {
    return this.#filter("entities", ids);
  }
  /** Posting level, on the posting's own tags plus its transaction's. */
  tags(...tags: TagInput[]): Query {
    return this.#filter("tags", tags.map(tagKey));
  }
  /** Transaction level. */
  primaryTag(anchor: string): Query {
    return this.#with({ primaryTag: anchor });
  }
  /**
   * Omitted: occurred only. Written: only these; without arguments, planned and cancelled.
   * Occurred records never mix with the others: listing them together is a misuse and throws.
   */
  occurrence(...o: Occurrence[]): Query {
    if (o.includes("occurred") && o.some((x) => x !== "occurred"))
      throw new Error('"occurred" cannot be listed with "planned" or "cancelled"');
    return this.#with({ occurrence: o.length > 0 ? o : ["planned", "cancelled"] });
  }
  /** Posting level. */
  status(...s: Status[]): Query {
    return this.#filter("status", s);
  }
  /** Posting level: the posting has a breakdown line with one of the names, as written. */
  breakdown(...names: string[]): Query {
    return this.#filter("breakdown", names);
  }
  /** Transaction level; every commodity must appear in some posting's amount (AND). */
  involves(...commodities: Id[]): Query {
    return this.#filter("involves", commodities);
  }

  *[Symbol.iterator](): Iterator<Transaction> {
    const { hueke, axis, hits } = evaluate(this);
    inTimeOrder(hits, (h) => transactionTime(h.transaction, axis), sourceOrder(hueke));
    for (const { transaction } of hits) yield transaction;
  }

  /** The postings that matched, ordered on the query's axis. */
  postings(): Posting[] {
    return orderedPostings(evaluate(this)).map((x) => x.posting);
  }

  /**
   * The breakdown lines of the matched postings, postings in order and lines as written; with a
   * `breakdown` clause, only the lines it names (docs/core/query.md, "Breakdown lines").
   */
  breakdownLines(): BreakdownLineRow[] {
    const e = evaluate(this);
    const names = e.state.breakdown;
    return orderedPostings(e).flatMap(({ transaction, posting }) =>
      posting.breakdown
        .filter((line) => names === undefined || names.includes(line.name))
        .map((line) => ({ transaction, posting, line })),
    );
  }

  groupBy(...keys: GroupKey[]): Grouped {
    const { hueke, axis, state, hits, read } = evaluate(this);
    // A key given twice counts once (docs/core/query.md, "Grouping").
    const unique = [...new Set(keys)];
    return new GroupedQuery(hueke.settings.weekStart, axis, state.times, hits, unique, (t, p) =>
      entitiesOf(t, p, read.accounts, read.obligations),
    );
  }

  /** A clause of values: with none, it does not filter (docs/core/query.md, "Filtering"). */
  #filter<K extends ListClause>(key: K, values: NonNullable<State[K]>): Query {
    const { hueke, state } = inner(this);
    if (values.length > 0) return new Query(hueke, { ...state, [key]: values });
    const rest = Object.fromEntries(Object.entries(state).filter(([k]) => k !== key));
    return new Query(hueke, rest as unknown as State);
  }

  #with(change: Partial<State>): Query {
    const { hueke, state } = inner(this);
    return new Query(hueke, { ...state, ...change });
  }

  #time(predicate: Predicate, t: TimeInput): Query {
    const { hueke, state } = inner(this);
    return this.#with({
      times: [...state.times, { predicate, time: timeInput(t, hueke.settings) }],
    });
  }
}

/** The matched postings with their transactions, ordered on the query's axis. */
function orderedPostings({
  hueke,
  axis,
  hits,
}: ReturnType<typeof evaluate>): { transaction: Transaction; posting: Posting }[] {
  const order = sourceOrder(hueke);
  const out = hits.flatMap((m) =>
    m.postings.map((posting) => ({
      transaction: m.transaction,
      posting,
      time: timeOnAxis(m.transaction, posting, axis),
    })),
  );
  // The sort is stable: within a transaction, postings keep their written order.
  return inTimeOrder(out, (x) => x.time, order).map(({ transaction, posting }) => ({
    transaction,
    posting,
  }));
}

/** Sorts by time, then by the transactions' source order (docs/core/query.md, "Ordering"). */
function inTimeOrder<T extends { readonly transaction: Transaction }>(
  items: T[],
  time: (item: T) => TimeValue,
  order: (t: Transaction) => number,
): T[] {
  return items.sort(
    (a, b) => compareTime(time(a), time(b)) || order(a.transaction) - order(b.transaction),
  );
}

function inner(q: Query): { readonly hueke: Hueke; readonly state: State } {
  const s = states.get(q);
  if (!s) throw new Error("a query is made with query(hueke)");
  return s;
}

/** The end of the query's range: the time clause that ends first; none without one. */
export function rangeEnd(q: Query): TimeValue | undefined {
  let end: TimeValue | undefined;
  for (const c of inner(q).state.times) if (!end || c.time.end < end.end) end = c.time;
  return end;
}

/**
 * The same query as a period report: a record whose time overlaps the period shows in full, so
 * `within` reads as `overlaps` (docs/core/query.md, "`balance`").
 */
export function periodReport(q: Query): Query {
  const { hueke, state } = inner(q);
  return new Query(hueke, {
    ...state,
    times: state.times.map((c) => (c.predicate === "within" ? { ...c, predicate: "overlaps" } : c)),
  });
}

/**
 * A transaction matches when one of its postings, or its empty posting, meets every clause
 * (docs/core/query.md, "Matched postings"). The hits are in the ledger's order; what lists them
 * sorts them on the axis.
 */
function evaluate(q: Query): {
  hueke: Hueke;
  axis: Axis;
  state: State;
  hits: Hit[];
  read: Reader;
} {
  const { hueke, state: s } = inner(q);
  const axis = s.axis ?? "effective";
  const show = mergedPnlAccount(hueke);
  const read: Reader = {
    show,
    accounts: accountsById(hueke),
    obligations: obligationEntitiesOf(hueke),
  };
  const hits: Hit[] = [];
  for (const t of hueke.transactions) {
    if (!s.occurrence.includes(t.occurrence)) continue;
    if (s.primaryTag !== undefined && t.primaryTag !== s.primaryTag) continue;
    if (s.involves && !s.involves.every((c) => t.postings.some((p) => p.amount.commodity === c)))
      continue;
    if (axis !== "effective") {
      const time = transactionTime(t, axis);
      if (!s.times.every((c) => matches(time, c.predicate, c.time))) continue;
    }
    if (t.postings.length === 0) {
      // The empty posting: the transaction's values, no account and no amount.
      const empty = {
        status: t.status,
        refs: [],
        tags: t.tags,
        effective: t.effective,
        breakdown: [],
      };
      if (postingMatches(s, t, empty, axis, read)) hits.push({ transaction: t, postings: [] });
      continue;
    }
    const hit = t.postings.filter((p) => postingMatches(s, t, p, axis, read));
    if (hit.length > 0) hits.push({ transaction: t, postings: hit });
  }
  return { hueke, axis, state: s, hits, read };
}

/** What a clause reads from a posting; the empty posting has no account. */
type QueryPosting = Pick<Posting, "status" | "refs" | "tags" | "effective" | "breakdown"> & {
  readonly id?: Id;
  readonly account?: Id;
};

/** What reading a posting needs from the ledger. */
interface Reader {
  readonly show: (account: Id) => Id;
  readonly accounts: ReadonlyMap<Id, Account>;
  readonly obligations: ReturnType<typeof obligationEntitiesOf>;
}

/** A posting's values in a query: its tags include its transaction's; references fall back. */
function postingMatches(
  s: State,
  t: Transaction,
  p: QueryPosting,
  axis: Axis,
  { show, accounts, obligations }: Reader,
): boolean {
  const account = p.account;
  if (s.ids && !s.ids.includes(t.id) && !(p.id !== undefined && s.ids.includes(p.id))) return false;
  if (
    s.accounts &&
    !s.accounts.some(
      (a) => account !== undefined && (inAccount(account, a) || inAccount(show(account), a)),
    )
  )
    return false;
  if (s.status && !s.status.includes(p.status)) return false;
  const names = s.breakdown;
  if (names && !p.breakdown.some((line) => names.includes(line.name))) return false;
  if (s.entities) {
    const refs = entitiesOf(t, p, accounts, obligations);
    if (!s.entities.some((e) => refs.includes(e))) return false;
  }
  if (s.tags) {
    // The record an anchor names is not a member of its group (docs/core/anchors.md, "Groups").
    const own = p.tags
      .filter((tag) => tag.target !== t.id && (p.id === undefined || tag.target !== p.id))
      .map((tag) => ({ scope: tag.scope, key: anchorKey(tag.ref) }));
    if (!s.tags.some((q) => own.some((o) => o.scope === q.scope && o.key === q.key))) return false;
  }
  if (axis === "effective" && !s.times.every((c) => matches(p.effective, c.predicate, c.time)))
    return false;
  return true;
}

function tagKey(t: TagInput): { scope: string; key: string } {
  if (typeof t !== "string") {
    const scope = t.scope ?? "tag";
    // A `shared` tag's anchor is in the `shared` namespace, whether or not the ref says so.
    const ref =
      scope === "shared" && t.ref.scope === undefined
        ? { ...t.ref, scope: "shared" as const }
        : t.ref;
    return { scope, key: anchorKey(ref) };
  }
  const body = t.startsWith("#") ? t.slice(1) : t;
  const colon = body.indexOf(":");
  if (colon < 0)
    throw new Error(`query.tag-without-scope: "${t}": write a tag in full, such as "tag:${body}"`);
  // The text after the scope is written as `anchorKey` gives it, `<module>:` included; in the
  // `shared` namespace, the key keeps the scope (docs/core/anchors.md, "Concepts").
  const scope = body.slice(0, colon);
  return { scope, key: scope === "shared" ? body : body.slice(colon + 1) };
}
