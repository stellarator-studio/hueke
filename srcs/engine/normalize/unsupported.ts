// Normalization step 1: syntax the parser reads but Core does not implement yet
// (docs/core/diagnostics.md, "Unsupported syntax"). Each such record is reported as
// syntax.unsupported and dropped, so a ledger never computes as if the line were not there.

import { UNSUPPORTED_SCOPES } from "../../data/raw/anchor.js";
import type { ItemData, PostingData, TagData } from "../../data/raw/model.js";
import type { Diagnostic, SourcePath } from "../../data/source/source.js";
import { diagnostic } from "../../data/source/diagnostics.js";

const UNSUPPORTED_DECLARATIONS = new Set(["rule"]);
const PROPERTIES = new Set([
  "entity type",
  "account active",
  "account allow",
  "account deny",
  "schedule follows",
  "installment first-period",
  "transaction share",
  "transaction into",
]);

/**
 * The items Core supports, and the transactions it does not, marked dropped; reports every
 * unsupported item. Other unsupported items are left out. With `group` set, for a group ledger,
 * a posting's split and paid-by are not reported: conversion reads them
 * (docs/core/group-ledgers.md, "Group ledgers"). A period may follow the anchors in `cycles`.
 */
export function supported(
  items: readonly ItemData[],
  source: SourcePath,
  out: Diagnostic[],
  group = false,
  cycles: ReadonlySet<string> = new Set(),
): { item: ItemData; dropped?: true }[] {
  return items.flatMap((item) => {
    const what = unsupported(item, group, cycles);
    if (what === undefined) return [{ item }];
    out.push(diagnostic("syntax.unsupported", `${what} is not supported yet`, source, item.span));
    return item.kind === "transaction" ? [{ item, dropped: true as const }] : [];
  });
}

/** Whether a record of the ledger, not of a group ledger, holds no unsupported syntax. */
export const isSupported = (item: ItemData): boolean =>
  unsupported(item, false, new Set()) === undefined;

/**
 * The anchors of the billing cycles a module declares: those of its account declarations that take
 * effect and write `statement` (docs/core/cycles.md, "Billing cycles"). A period may follow these
 * anchors.
 */
export function billingAnchors(items: readonly ItemData[]): Set<string> {
  const anchors = new Set<string>();
  // Only an account's first declaration takes effect (docs/core/ledger.md, "Duplicate
  // declarations"), so a later one names no billing cycle.
  const declared = new Set<string>();
  for (const item of items) {
    if (item.kind !== "account") continue;
    const [id = ""] = item.args;
    if (declared.has(id)) continue;
    declared.add(id);
    if (
      item.anchor !== undefined &&
      item.anchor.scope === undefined &&
      item.lines.some((l) => l.kind === "property" && l.key === "statement")
    )
      anchors.add(item.anchor.name);
  }
  return anchors;
}

/** The anchors of the schedules and installment plans a module declares; periods may follow them. */
export const scheduleAnchors = (items: readonly ItemData[]): Set<string> =>
  new Set(
    items.flatMap((i) =>
      (i.kind === "schedule" || i.kind === "installment") && i.anchor && isSupported(i)
        ? [i.anchor.name]
        : [],
    ),
  );

function unsupported(
  item: ItemData,
  group: boolean,
  cycles: ReadonlySet<string>,
): string | undefined {
  if (item.kind === "balance" || item.kind === "price") return undefined;
  if (item.kind === "transaction") {
    for (const line of item.lines)
      if (line.kind === "property" && PROPERTIES.has(`transaction ${line.key}`)) return line.key;
    const anchor = item.anchor;
    if (anchor?.period !== undefined && (anchor.scope !== undefined || !cycles.has(anchor.name)))
      return "a period after an anchor that names no billing cycle, schedule or installment plan";
    for (const p of item.postings) {
      const what = posting(p, group);
      if (what !== undefined) return what;
    }
    return tags(item.tags);
  }
  if (UNSUPPORTED_DECLARATIONS.has(item.kind)) return item.kind;
  for (const line of item.lines)
    if (line.kind === "property" && PROPERTIES.has(`${item.kind} ${line.key}`))
      return `${item.kind} ${line.key}`;
  const header = tags(item.tail?.tags ?? []);
  if (header !== undefined) return header;
  for (const p of item.postings) {
    const what = posting(p, group);
    if (what !== undefined) return what;
  }
  return undefined;
}

function posting(p: PostingData, group: boolean): string | undefined {
  if (!group)
    for (const line of p.lines)
      if (line.kind === "split" || line.kind === "paid-by") return line.kind;
  return tags(p.tags);
}

function tags(list: readonly TagData[]): string | undefined {
  for (const t of list) {
    if (t.scope !== undefined && UNSUPPORTED_SCOPES.has(t.scope)) return `the tag scope ${t.scope}`;
    if (t.ref.period !== undefined && t.scope !== "statement")
      return "a period in a tag other than statement";
  }
  return undefined;
}
