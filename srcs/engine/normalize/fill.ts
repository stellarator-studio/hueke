// A period's transaction may write only what differs from the template of its schedule or
// installment plan (docs/core/schedules.md, "Writing only what differs"): the rest is filled in
// from the template before its amounts are.

import type { Id, Posting, Transaction } from "../../data/model/types.js";
import type { HeaderTailData, PostingData, TransactionData } from "../../data/raw/model.js";
import type { Diagnostic } from "../../data/source/source.js";
import { buildTransaction, type RecordContext } from "./records.js";
import { imbalances } from "./shared.js";

/** The template lines of one period, and what their slots stand for. */
export interface PeriodLines {
  readonly postings: readonly PostingData[];
  /** The lines of the template itself, one for each, when this period has other amounts. */
  readonly base?: readonly PostingData[];
  readonly slot?: NonNullable<RecordContext["slot"]>;
}

/** What a transaction took from the template; the tags are added once they are resolved. */
export interface Filled {
  readonly transaction: Transaction;
  /** The anchor of the schedule or plan. */
  readonly of: string;
  readonly tags: boolean;
  readonly primaryTag: boolean;
  /** For each posting, the template line it is, if it is one. */
  readonly lines: readonly (PostingData | undefined)[];
}

/**
 * Whether a transaction's postings say everything by themselves: one line omits its amount beside
 * others, or two or more lines balance.
 */
function complete(
  data: TransactionData,
  built: Transaction | undefined,
  precision: (id: Id) => number,
): boolean {
  if (data.postings.length < 2) return false;
  if (data.postings.some((p) => p.amount === undefined)) return true;
  return built !== undefined && imbalances(built.postings, precision).length === 0;
}

/**
 * The template's lines, each replaced by the written one on the same account; undefined when a
 * written line replaces no line, or it is not clear which.
 */
function merged(
  written: readonly PostingData[],
  template: readonly PostingData[],
): PostingData[] | undefined {
  const once = (lines: readonly PostingData[], account: string): boolean =>
    lines.filter((p) => p.account === account).length === 1;
  if (!written.every((p) => once(written, p.account) && once(template, p.account)))
    return undefined;
  return template.map((line) => written.find((p) => p.account === line.account) ?? line);
}

/**
 * The transaction `data` of a period, filled in from the template; undefined when it stays as it
 * is written. `built` is the transaction as written, when it loads.
 */
export function filled(
  data: TransactionData,
  built: Transaction | undefined,
  id: Id,
  from: { readonly id: string; readonly tail?: HeaderTailData; readonly lines: PeriodLines },
  precision: (id: Id) => number,
  ctx: RecordContext,
): { readonly fill?: Filled; readonly out: readonly Diagnostic[] } | undefined {
  if (complete(data, built, precision)) return undefined;
  const postings = merged(data.postings, from.lines.postings);
  if (!postings) return undefined;
  // Every line is written: there is nothing to take.
  if (postings.length > 0 && postings.every((p) => data.postings.includes(p))) return undefined;
  const { tail, lines } = from;
  const description = data.description ?? tail?.description;
  const refs = data.refs.length === 0;
  const given = new Set(postings.filter((p) => !data.postings.includes(p)));
  const out: Diagnostic[] = [];
  const transaction = buildTransaction(
    {
      ...data,
      ...(description !== undefined && { description }),
      ...(refs && tail && { refs: tail.refs }),
      postings,
    },
    id,
    { ...ctx, out, given: { lines: given, refs }, ...(lines.slot && { slot: lines.slot }) },
  );
  if (!transaction) return { out };
  return {
    out,
    fill: {
      // What is written stays the origin, so that writing it back changes only that.
      transaction: { ...transaction, origin: data },
      of: from.id,
      tags: data.tags.length === 0,
      primaryTag: data.primaryTag === undefined,
      lines: postings.map((p, i) => (given.has(p) ? (lines.base?.[i] ?? p) : undefined)),
    },
  };
}

/** The transaction with the tags it takes from the template, both with their tags resolved. */
export function withTemplateTags(
  t: Transaction,
  fill: Filled,
  template: Transaction,
  decimals: Map<Posting, number>,
): Transaction {
  // A posting's tags are its own, then its transaction's.
  const own = (p: Posting, of: Transaction): Posting["tags"] =>
    p.tags.slice(0, p.tags.length - of.tags.length);
  const tags = fill.tags ? template.tags : t.tags;
  const { primaryTag, primaryTarget } = template;
  return {
    ...t,
    ...(fill.primaryTag && {
      ...(primaryTag !== undefined && { primaryTag }),
      ...(primaryTarget !== undefined && { primaryTarget }),
    }),
    tags,
    postings: t.postings.map((p, i) => {
      const line = fill.lines[i];
      const source = line && template.postings.find((x) => x.origin === line);
      const posting = { ...p, tags: [...(source ? own(source, template) : own(p, t)), ...tags] };
      const d = decimals.get(p);
      if (d !== undefined) decimals.set(posting, d);
      return posting;
    }),
  };
}
