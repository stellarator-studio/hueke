// Steps 3 to 5 of the pipeline (docs/core/ledger.md): the records of a ledger, with inherited times
// and status, totals and filled-in amounts; the templates of its schedules and installment plans;
// the periods' transactions filled in from them; then every tag.

import { findPeriod } from "../../data/model/cycle.js";
import type {
  Balance,
  Id,
  Installment,
  Posting,
  PriceRecord,
  Schedule,
  Transaction,
} from "../../data/model/types.js";
import type { ItemData, TransactionData } from "../../data/raw/model.js";
import type { Diagnostic } from "../../data/source/source.js";
import { resolveTags } from "./anchors.js";
import { settledCommodity, type Declarations } from "./declarations.js";
import { filled, withTemplateTags, type Filled, type PeriodLines } from "./fill.js";
import { sharedNames, type Group } from "./groups.js";
import { planDraft, planOf, type PlanDraft } from "./installments.js";
import type { Modules } from "./modules.js";
import type { Names } from "./names.js";
import { buildRecords, type RecordContext } from "./records.js";
import {
  changeAt,
  linesAt,
  scheduleOf,
  scheduleTemplate,
  type ScheduleTemplate,
} from "./schedules.js";
import type { Template } from "./validate.js";

type Record = Transaction | Balance | PriceRecord;

export interface ReadLedger {
  readonly transactions: readonly Transaction[];
  readonly balances: readonly Balance[];
  readonly prices: readonly PriceRecord[];
  /** All of them, in the order they were written. */
  readonly records: readonly Record[];
  readonly schedules: readonly Schedule[];
  readonly installments: readonly Installment[];
  /** The templates, each checked in validation. */
  readonly templates: Template[];
  /** What each declaration's template uses, by the place of the declaration among the items. */
  readonly templateUses: readonly { readonly at: number; readonly t: Transaction }[];
  /** The place of each item, by its Raw data. */
  readonly place: ReadonlyMap<ItemData, number>;
  /** Largest number of digits written per commodity. */
  readonly usedDecimals: ReadonlyMap<Id, number>;
  readonly precision: (commodity: Id) => number;
}

type PlanRead = { readonly draft: PlanDraft } & NonNullable<ReturnType<typeof planOf>>;

/** The templates of the schedules and plans that load. */
interface Templates {
  readonly schedules: readonly ScheduleTemplate[];
  readonly plans: readonly PlanRead[];
}

export function readLedger(
  modules: Modules,
  declared: Declarations,
  names: Names,
  groups: readonly Group[],
  decimals: Map<Posting, number>,
  out: Diagnostic[],
): ReadLedger {
  const { items } = modules;
  const { periods, defines } = names;
  const usedDecimals = new Map<Id, number>();
  const base: Omit<RecordContext, "source"> = {
    format: declared.settings,
    aliases: declared.aliases,
    time: declared.settings,
    roots: declared.roots,
    accounts: declared.accounts,
    defines,
    key: periods.key,
    label: periods.label,
    out,
    decimals,
    usedDecimals,
  };
  const precision = (id: Id): number =>
    settledCommodity(id, declared.commodities, usedDecimals.get(id)).precision;
  const place = new Map(items.map((x, i) => [x.item, i]));

  // What is wrong with a period's transaction is known once its template is read.
  const held = new Map<ItemData, Diagnostic[]>();
  const recurs = new Set([...names.schedules, ...names.plans].map((c) => c.id));
  const built = buildRecords(items, (source, item) => {
    if (item.kind !== "transaction" || (item.mark === "#" && item.postings.length === 0))
      return { ...base, source };
    const { anchor } = item;
    if (!anchor || !recurs.has(anchor.name) || !periods.label(anchor) || !defines(anchor))
      return { ...base, source };
    const own: Diagnostic[] = [];
    held.set(item, own);
    return { ...base, source, out: own };
  });
  const templates = readTemplates(names, precision, base);
  const fills = fillPeriods(modules, names, templates, held, built.transactions, precision, base);

  const at = (r: Record): number => (r.origin ? (place.get(r.origin) ?? 0) : 0);
  const loads = (r: Record): boolean =>
    !("postings" in r && r.origin && (fills.filled.has(r.origin) || fills.failed.has(r.origin)));
  const added = [...fills.filled.values()].map((f) => f.transaction);
  const inOrder = <T extends Record>(records: readonly T[]): (T | Transaction)[] =>
    held.size === 0
      ? [...records]
      : [...records.filter(loads), ...added].sort((a, b) => at(a) - at(b));
  const untagged = inOrder(built.transactions);

  // Tags and primary tags, once every record that defines an anchor is built.
  const drafts = [
    ...templates.schedules.map((s) => ({
      kind: "schedule" as const,
      id: s.of.id,
      template: s.template,
    })),
    ...templates.plans.map(({ draft }) => ({
      kind: "installment" as const,
      id: draft.of.id,
      template: draft.template,
    })),
  ];
  const resolved = resolveTags(
    [...untagged, ...drafts.map((d) => d.template)],
    declared.accounts.values(),
    decimals,
    out,
    sharedNames(groups),
    periods,
    drafts.map(({ kind, id }) => ({ kind, id })),
  );
  const tagged = new Map(
    resolved.splice(untagged.length).map((t, i) => [drafts[i]?.id ?? "", t] as const),
  );
  const transactions = resolved.map((t) => {
    const fill = t.origin && fills.filled.get(t.origin);
    const template = fill && tagged.get(fill.of);
    return template ? withTemplateTags(t, fill, template, decimals) : t;
  });
  const replaced = new Map(untagged.map((t, i) => [t, transactions[i] as Transaction]));

  return {
    transactions,
    balances: built.balances,
    prices: built.prices,
    records: inOrder(built.records).map((r) => ("postings" in r ? (replaced.get(r) ?? r) : r)),
    ...declarationsOf(templates, tagged, place),
    place,
    usedDecimals,
    precision,
  };
}

/** The templates; one whose anchor is defined more than once has no name to go by. */
function readTemplates(
  names: Names,
  precision: (id: Id) => number,
  base: Omit<RecordContext, "source">,
): Templates {
  const named = (c: { readonly id: string }): boolean => !names.duplicated.has(c.id);
  const schedules = names.schedules
    .filter(named)
    .flatMap((c) => scheduleTemplate(c, { ...base, source: c.source }) ?? []);
  const drafts = names.plans
    .filter(named)
    .flatMap((p) => planDraft(p, { ...base, source: p.source }) ?? []);
  // Every amount is read by now, so the precision of each commodity is known.
  const plans = drafts.flatMap((draft) => {
    const ctx = { ...base, source: draft.of.source };
    const read = planOf(draft, precision(draft.principal.commodity), ctx);
    return read ? [{ draft, ...read }] : [];
  });
  return { schedules, plans };
}

/**
 * The periods' transactions that write only what differs from the template, filled in. `held` has
 * what was found wrong with each as written, reported here unless the template settles it.
 */
function fillPeriods(
  modules: Modules,
  names: Names,
  templates: Templates,
  held: ReadonlyMap<ItemData, Diagnostic[]>,
  transactions: readonly Transaction[],
  precision: (id: Id) => number,
  base: Omit<RecordContext, "source">,
): {
  readonly filled: ReadonlyMap<TransactionData, Filled>;
  readonly failed: ReadonlySet<TransactionData>;
} {
  const fills = new Map<TransactionData, Filled>();
  const failed = new Set<TransactionData>();
  if (held.size === 0) return { filled: fills, failed };
  const linesOf = new Map<string, (period: string) => PeriodLines | undefined>([
    ...templates.schedules.map(
      (s) =>
        [
          s.of.id,
          (period: string): PeriodLines => {
            const n = findPeriod(s.of.cycle, base.time.weekStart, period)?.n ?? 0;
            const { postings } = s.of.data;
            return changeAt(s.changes, n)
              ? { postings: linesAt(s, n), base: postings }
              : { postings };
          },
        ] as const,
    ),
    ...templates.plans.map(
      (p) => [p.draft.of.id, (n: string) => p.lines(Number(n.slice(1)))] as const,
    ),
  ]);
  const tails = new Map([...names.schedules, ...names.plans].map((c) => [c.id, c.data.tail]));
  const written = new Map(transactions.map((t) => [t.origin, t]));
  for (const { item, source, dropped } of modules.items) {
    const own = held.get(item);
    if (!own || item.kind !== "transaction" || !item.anchor) continue;
    const { name } = item.anchor;
    const id = names.periods.key(item.anchor);
    const lines = dropped ? undefined : linesOf.get(name)?.(id.slice(name.length + 1));
    const tail = tails.get(name);
    const result =
      lines &&
      filled(item, written.get(item), id, { id: name, lines, ...(tail && { tail }) }, precision, {
        ...base,
        source,
      });
    for (const d of result?.out ?? own) base.out.push(d);
    if (result?.fill) fills.set(item, result.fill);
    else if (result) failed.add(item);
  }
  return { filled: fills, failed };
}

/** The schedules and plans, given their templates with their tags resolved. */
function declarationsOf(
  { schedules, plans }: Templates,
  tagged: ReadonlyMap<string, Transaction>,
  place: ReadonlyMap<ItemData, number>,
): Pick<ReadLedger, "schedules" | "installments" | "templates" | "templateUses"> {
  const checked: Template[] = [];
  const templateUses: { readonly at: number; readonly t: Transaction }[] = [];
  const read = {
    schedules: schedules.map((s) => {
      const template = tagged.get(s.of.id) as Transaction;
      const changed = s.changes.map((c) => c.template);
      checked.push({ template, periods: [template, ...changed], figures: s.figures });
      const at = place.get(s.of.data) ?? 0;
      templateUses.push(...[template, ...changed].map((t) => ({ at, t })));
      return scheduleOf(s, template);
    }),
    installments: plans.map(({ draft, plan, transactions }) => {
      const template = tagged.get(draft.of.id) as Transaction;
      checked.push({ template, periods: transactions, figures: draft.figures });
      templateUses.push({ at: place.get(draft.of.data) ?? 0, t: template });
      return plan(template);
    }),
  };
  return { ...read, templates: checked, templateUses: templateUses.sort((a, b) => a.at - b.at) };
}
