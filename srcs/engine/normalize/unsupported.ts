// Normalization step 1: syntax the parser reads but Core does not implement yet
// (docs/core/diagnostics.md, "Unsupported syntax"). Each such record is reported as
// syntax.unsupported and dropped, so a ledger never computes as if the line were not there.

import { UNSUPPORTED_SCOPES } from "../../data/raw/anchor.js";
import type { ItemData, PostingData, TagData } from "../../data/raw/model.js";
import type { Diagnostic, SourcePath } from "../../data/source/source.js";
import { diagnostic } from "../../data/source/diagnostics.js";

const UNSUPPORTED_DECLARATIONS = new Set(["schedule", "installment", "rule"]);
const PROPERTIES = new Set([
  "entity type",
  "account active",
  "account allow",
  "account deny",
  "account statement",
  "transaction share",
  "transaction into",
]);

/**
 * The items Core supports, and the transactions it does not, marked dropped; reports every
 * unsupported item. Other unsupported items are left out. With `group` set, for a group ledger,
 * a posting's split and paid-by are not reported: conversion reads them
 * (docs/core/group-ledgers.md, "Group ledgers").
 */
export function supported(
  items: readonly ItemData[],
  source: SourcePath,
  out: Diagnostic[],
  group = false,
): { item: ItemData; dropped?: true }[] {
  return items.flatMap((item) => {
    const what = unsupported(item, group);
    if (what === undefined) return [{ item }];
    out.push(diagnostic("syntax.unsupported", `${what} is not supported yet`, source, item.span));
    return item.kind === "transaction" ? [{ item, dropped: true as const }] : [];
  });
}

/** Whether a record of the ledger, not of a group ledger, holds no unsupported syntax. */
export const isSupported = (item: ItemData): boolean => unsupported(item, false) === undefined;

function unsupported(item: ItemData, group: boolean): string | undefined {
  if (item.kind === "balance" || item.kind === "price") return undefined;
  if (item.kind === "transaction") {
    for (const line of item.lines)
      if (line.kind === "property" && PROPERTIES.has(`transaction ${line.key}`)) return line.key;
    if (item.anchor?.period !== undefined) return "a period after an anchor";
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
    if (t.ref.period !== undefined) return "a period after an anchor";
  }
  return undefined;
}
