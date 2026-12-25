// Metadata values against the types of their keys (docs/core/metadata.md, "Metadata types"). Part
// of validation: a value is only reported, and stays as written.

import type { LedgerSettings, MetadataKey } from "../../data/model/types.js";
import type { ItemChild, Note, PostingChild } from "../../data/raw/model.js";
import { diagnostic } from "../../data/source/diagnostics.js";
import { resolvePath } from "../../data/source/paths.js";
import type { Diagnostic, SourcePath, SourceSpan } from "../../data/source/source.js";
import { parseTime, TimeError } from "../../data/time/time.js";
import { NumberError, parseNumber } from "../../data/values/number.js";
import { DECLARATIONS, type Declarations } from "./declarations.js";
import type { SourcedItem } from "./shared.js";

/** The records of a ledger or a group ledger, with what it declares. */
export interface MetadataScope {
  readonly root: SourcePath;
  readonly items: readonly SourcedItem[];
  readonly declared: Pick<Declarations, "metadataKeys" | "settings">;
}

const URL = /^https?:\/\/\S+$/;

/** Reports each value written in `scope` that the type of its key does not take. */
export function metadataValues({ root, items, declared }: MetadataScope, out: Diagnostic[]): void {
  const { metadataKeys, settings } = declared;
  for (const { item, source, dropped } of items) {
    // A dropped transaction is not loaded, and a declaration outside the root takes no effect.
    if (dropped || (DECLARATIONS.has(item.kind) && source !== root)) continue;
    if (item.kind === "option" || item.kind === "account-root") continue; // they take none
    const check = (note: Note | undefined, span: SourceSpan | undefined): void => {
      if (note?.kind !== "meta" || note.value === "") return;
      const key = metadataKeys.get(note.key);
      const problem = key && mismatch(key, note.value, source, settings);
      if (problem !== undefined)
        out.push(diagnostic("metadata.invalid-value", `${note.key}: ${problem}`, source, span));
    };
    const lines = (list: readonly (ItemChild | PostingChild)[]): void => {
      for (const l of list) {
        check(l.kind === "note" ? l.note : l.trailer, l.span);
        if (l.kind === "property" && l.children) lines(l.children);
      }
    };
    check(item.trailer, item.span);
    lines(item.lines);
    if (!("postings" in item)) continue;
    for (const p of item.postings) {
      check(p.trailer, p.span);
      lines(p.lines);
    }
  }
}

/** Why a key does not take a value; undefined when it does. */
function mismatch(
  { type, choices = [] }: MetadataKey,
  value: string,
  source: SourcePath,
  settings: LedgerSettings,
): string | undefined {
  switch (type) {
    case undefined:
      return undefined;
    case "date":
      try {
        parseTime(value, settings);
        return undefined;
      } catch (e) {
        if (e instanceof TimeError) return e.message;
        // Written as a time, but at the end of year 9999, past what can be computed with
        // (docs/core/time.md): such as an expiry date that never comes.
        if (e instanceof RangeError) return undefined;
        throw e;
      }
    case "number":
      try {
        parseNumber(value, settings);
        return undefined;
      } catch (e) {
        if (e instanceof NumberError) return e.message;
        throw e;
      }
    case "url":
      return URL.test(value) ? undefined : `"${value}" is not a web address`;
    case "file": {
      if (URL.test(value)) return undefined;
      if (value.includes("\n")) return `"${value}" is not a path`;
      const path = resolvePath(source, value);
      return "error" in path ? path.message : undefined;
    }
    case "choice":
      return choices.includes(value)
        ? undefined
        : `"${value}" is not one of its choices: ${choices.join(", ")}`;
  }
}
