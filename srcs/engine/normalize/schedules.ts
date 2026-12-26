// Schedules in normalization (docs/core/schedules.md): each declaration's cycle is read first, so
// that its periods can be named; then its template is read as a transaction is.

import type {
  Cycle,
  Posting,
  Schedule,
  TemplatePosting,
  Transaction,
  Weekday,
} from "../../data/model/types.js";
import { findPeriod } from "../../data/model/cycle.js";
import type { DeclarationData, PostingData, TransactionData } from "../../data/raw/model.js";
import { diagnostic } from "../../data/source/diagnostics.js";
import type { Diagnostic, SourcePath } from "../../data/source/source.js";
import { parseAmount } from "../../data/values/number.js";
import { cycleOf } from "./cycles.js";
import { buildTransaction, loaded, type RecordContext } from "./records.js";
import { metaFrom, type SourcedItem } from "./shared.js";
import type { WrittenAmount } from "./validate.js";

/** A schedule whose cycle is read. */
export interface ScheduleCycle {
  readonly id: string;
  readonly source: SourcePath;
  readonly data: DeclarationData;
  readonly cycle: Cycle;
}

/** The schedules whose cycle is complete, in source order. */
export function scheduleCycles(
  items: readonly SourcedItem[],
  weekStart: Weekday,
  out: Diagnostic[],
): ScheduleCycle[] {
  return items.flatMap(({ item, source }) => {
    if (item.kind !== "schedule" || !item.anchor) return [];
    const read = cycleOf(item.lines, item.span, weekStart, (code, message, span) =>
      out.push(diagnostic(code, message, source, span)),
    );
    return read ? [{ id: item.anchor.name, source, data: item, cycle: read.cycle }] : [];
  });
}

/** The template lines of some periods, by `override … posting`. */
interface Change {
  readonly first: number;
  readonly last?: number;
  readonly lines: readonly PostingData[];
  /** Read as the template is. */
  readonly template: Transaction;
}

/** An amount given by an `override` line, which is where it is reported. */
type ChangedAmount = Required<Pick<PostingData, "amount">> & Pick<PostingData, "span">;

/** A schedule's template, before its tags are resolved. */
export interface ScheduleTemplate {
  readonly of: ScheduleCycle;
  readonly template: Transaction;
  readonly changes: readonly Change[];
  /** The amounts of the changes, to be checked like those of postings. */
  readonly figures: readonly WrittenAmount[];
}

/** The template and its changes; undefined when one of them cannot be read. */
export function scheduleTemplate(
  s: ScheduleCycle,
  ctx: RecordContext,
): ScheduleTemplate | undefined {
  const found: Diagnostic[] = [];
  const template = templateOf(s, s.data.postings, { ...ctx, out: found });
  const figures: WrittenAmount[] = [];
  const cuts = changedLines(s, ctx, figures);
  for (const d of found) ctx.out.push(d);
  if (!template || !cuts) return undefined;
  const changes: Change[] = [];
  for (const cut of cuts) {
    const out: Diagnostic[] = [];
    const changed = templateOf(s, cut.lines, { ...ctx, out });
    // What is wrong with the lines whatever their amounts is reported once.
    const same = (a: Diagnostic, b: Diagnostic): boolean =>
      a.code === b.code && a.message === b.message && a.span?.start === b.span?.start;
    for (const d of out)
      if (!found.some((x) => same(x, d))) {
        found.push(d);
        ctx.out.push(d);
      }
    if (!changed) return undefined;
    changes.push({ ...cut, template: changed });
  }
  return { of: s, template, changes, figures };
}

/** The template lines a period goes by. */
export const linesAt = (t: ScheduleTemplate, n: number): readonly PostingData[] =>
  changeAt(t.changes, n)?.lines ?? t.of.data.postings;

/** The change a period is in, if any. */
export const changeAt = <T extends { readonly first: number; readonly last?: number }>(
  changes: readonly T[],
  n: number,
): T | undefined => changes.find((c) => c.first <= n && n <= (c.last ?? Infinity));

/**
 * The template lines under each `override … posting`, cut into ranges of periods that do not
 * overlap; undefined when an amount cannot be read.
 */
function changedLines(
  s: ScheduleCycle,
  ctx: RecordContext,
  figures: WrittenAmount[],
): Omit<Change, "template">[] | undefined {
  const { weekStart } = ctx.time;
  const { postings } = s.data;
  const written: { first: number; last: number; line: PostingData; by: ChangedAmount }[] = [];
  for (const l of s.data.lines) {
    if (l.kind !== "property" || l.key !== "override") continue;
    // Tokens are separated by any run of spaces and tabs; the parser has checked them.
    const [selector = "", param, account = "", ...rest] = l.value.trim().split(/\s+/);
    if (param !== "posting") continue;
    const [from = "", to] = selector.split("..");
    const first = findPeriod(s.cycle, weekStart, from)?.n;
    const last =
      to === undefined ? first : to === "" ? Infinity : findPeriod(s.cycle, weekStart, to)?.n;
    if (first === undefined || last === undefined || last < first) {
      ctx.out.push(
        diagnostic(
          "cycle.unknown-period",
          `override ${selector}: the cycle has no such period`,
          s.source,
          l.span,
        ),
      );
      continue;
    }
    const [line, ...more] = postings.filter((p) => p.account === account);
    if (!line || more.length > 0) {
      ctx.out.push(
        diagnostic(
          "template.unknown-account",
          line
            ? `more than one template line is on ${account}`
            : `no template line is on ${account}`,
          s.source,
          l.span,
        ),
      );
      continue;
    }
    const amount = rest.join(" ");
    const read = loaded(ctx, l, () => parseAmount(amount, ctx.format, ctx.aliases));
    if (!read) return undefined;
    const { value, commodity, decimals } = read;
    figures.push({ amount: { value, commodity }, decimals, span: l.span });
    written.push({ first, last, line, by: { amount, ...(l.span && { span: l.span }) } });
  }
  const starts = [...new Set(written.flatMap((w) => [w.first, w.last + 1]))].sort((a, b) => a - b);
  return starts.flatMap((first, i) => {
    const own = written.filter((w) => w.first <= first && first <= w.last);
    if (own.length === 0 || first === Infinity) return [];
    const next = starts[i + 1] ?? Infinity;
    // The later line in the source wins.
    const amounts = new Map(own.map((w) => [w.line, w.by]));
    const lines = postings.map((p) => ({ ...p, ...amounts.get(p) }));
    return [{ first, ...(next !== Infinity && { last: next - 1 }), lines }];
  });
}

/** Template lines, read as the planned transaction of the first segment's start. */
function templateOf(
  s: ScheduleCycle,
  postings: readonly PostingData[],
  ctx: RecordContext,
): Transaction | undefined {
  const { data } = s;
  const template: TransactionData = {
    kind: "transaction",
    ...(data.span && { span: data.span }),
    effective: s.cycle.segments[0]?.from ?? "",
    mark: "!",
    ...(data.tail ?? { refs: [], tags: [] }),
    lines: [],
    postings,
  };
  return buildTransaction(template, s.id, ctx);
}

/** The schedule, given its template with its tags resolved. */
export function scheduleOf({ of: s, changes }: ScheduleTemplate, template: Transaction): Schedule {
  const { span, description, primaryTag, primaryTarget, refs, tags } = template;
  return {
    id: s.id,
    source: s.source,
    ...(span && { span }),
    cycle: s.cycle,
    automatic: s.data.mark === undefined,
    ...(description !== undefined && { description }),
    refs,
    ...(primaryTag !== undefined && { primaryTag }),
    ...(primaryTarget !== undefined && { primaryTarget }),
    tags,
    postings: template.postings.map(templatePosting),
    ...(changes.length > 0 && {
      changes: changes.map(({ first, last, template: changed }) => ({
        first,
        ...(last !== undefined && { last }),
        // Only amounts differ: the rest is that of the same line.
        postings: changed.postings.map((p, i) => {
          const line = template.postings[i];
          return templatePosting({
            ...p,
            ...(line?.span && { span: line.span }),
            tags: line?.tags ?? [],
          });
        }),
      })),
    }),
    meta: metaFrom(s.data.lines, s.data.trailer),
  };
}

export const templatePosting = (p: Posting): TemplatePosting => ({
  ...(p.span && { span: p.span }),
  account: p.account,
  amount: p.amount,
  ...(p.price && { price: p.price }),
  tags: p.tags,
  refs: p.refs,
  meta: p.meta,
  breakdown: p.breakdown,
});
