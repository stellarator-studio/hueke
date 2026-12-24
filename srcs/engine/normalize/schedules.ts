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
import type { DeclarationData, TransactionData } from "../../data/raw/model.js";
import { diagnostic } from "../../data/source/diagnostics.js";
import type { Diagnostic, SourcePath } from "../../data/source/source.js";
import { cycleOf } from "./cycles.js";
import { buildTransaction, type RecordContext } from "./records.js";
import { metaFrom, type SourcedItem } from "./shared.js";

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

/** A schedule's template, read as the planned transaction of its first segment's start. */
export function scheduleTemplate(s: ScheduleCycle, ctx: RecordContext): Transaction | undefined {
  const { data } = s;
  const template: TransactionData = {
    kind: "transaction",
    ...(data.span && { span: data.span }),
    effective: s.cycle.segments[0]?.from ?? "",
    mark: "!",
    ...(data.tail ?? { refs: [], tags: [] }),
    lines: [],
    postings: data.postings,
  };
  return buildTransaction(template, s.id, ctx);
}

/** The schedule, from its template with its tags resolved. */
export function scheduleOf(s: ScheduleCycle, template: Transaction): Schedule {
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
