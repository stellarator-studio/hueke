// Anchors and tags as written, split into their parts (docs/dsl/records.md, "Transaction headers").

import { timeTextError } from "../../data/time/text.js";
import type { AnchorRef, TagData } from "../../data/raw/model.js";
import { BlockError, identifier } from "./errors.js";
import { anchorError, scopeError } from "./identifiers.js";

/**
 * `%name` or `%name/period`, with or without `tag:`; `%shared:<name>` where `shared` is true, on a
 * transaction header (docs/core/anchors.md, "Scoped anchors").
 */
export function definedAnchor(text: string, allowPeriod: boolean, shared = false): AnchorRef {
  let body = text.slice(1);
  const colon = body.indexOf(":");
  if (colon >= 0) {
    const scope = body.slice(0, colon);
    body = body.slice(colon + 1);
    if (scope === "shared") {
      if (!shared)
        throw new BlockError("parse.syntax", `only a transaction header may define "${text}"`);
      return sharedName(text, body);
    }
    if (scope !== "tag")
      throw new BlockError(
        "parse.syntax",
        `the scope of an anchor must be tag or shared: "${text}"`,
      );
  }
  const slash = body.indexOf("/");
  if (slash < 0) return { name: anchorName(body) };
  if (!allowPeriod) throw new BlockError("parse.syntax", `"${text}" cannot have a period`);
  return { name: anchorName(body.slice(0, slash)), period: period(body.slice(slash + 1)) };
}

export function anchorName(name: string): string {
  const error = anchorError(name);
  if (error !== undefined) throw new BlockError("anchor.invalid-name", error);
  return name;
}

/** A label, a month and a place in it (`2026-11`, `2026-11/2`), or a period number (`n3`). */
export function period(text: string): string {
  if (text === "") throw new BlockError("parse.syntax", "an anchor's period cannot be empty");
  if (/^n[1-9]\d*$/.test(text)) return text;
  const month = /^(\d{4}-\d{2})(?:\/[1-9]\d*)?$/.exec(text)?.[1];
  if (month === undefined)
    throw new BlockError("parse.syntax", `"${text}" is not a period label or a period number`);
  // The month is checked as a time: `2026-13` is an invalid time wherever it stands.
  const error = timeTextError(month, false);
  if (error) throw new BlockError("parse.invalid-time", error);
  return text;
}

/** `#x`, `#scope:x`, `#scope:x/period`, `#shared:module:x`, `#shared:module:x/period`. */
export function tag(text: string): TagData {
  const body = text.slice(1);
  if (body.startsWith("#")) throw new BlockError("parse.syntax", `"${text}" is not a tag`);
  const colon = body.indexOf(":");
  const scope = colon < 0 ? undefined : body.slice(0, colon);
  if (scope !== undefined) identifier(scopeError(scope));
  const written = colon < 0 ? body : body.slice(colon + 1);
  // Only `#shared:` names a module; anchors cannot contain `:`, so the second `:` ends it.
  const moduleColon = scope === "shared" ? written.indexOf(":") : -1;
  const module = moduleColon < 0 ? undefined : anchorName(written.slice(0, moduleColon));
  const ref = written.slice(moduleColon + 1);
  const slash = ref.indexOf("/");
  const name = anchorName(slash < 0 ? ref : ref.slice(0, slash));
  return {
    ...(scope !== undefined && { scope }),
    ref: {
      ...(scope === "shared" && { scope }),
      ...(module !== undefined && { module }),
      name,
      ...(slash >= 0 && { period: period(ref.slice(slash + 1)) }),
    },
  };
}

/** `^x`, `^tag:x` or `^shared:<name>`. */
export function primary(text: string): TagData {
  const body = text.slice(1);
  if (body.includes("/"))
    throw new BlockError("parse.syntax", `"${text}": a primary tag has no period`);
  const colon = body.indexOf(":");
  if (colon < 0) return { ref: { name: anchorName(body) } };
  const scope = body.slice(0, colon);
  if (scope === "shared") return { scope, ref: sharedName(text, body.slice(colon + 1)) };
  if (scope !== "tag")
    throw new BlockError(
      "parse.syntax",
      `the scope of a primary tag must be tag or shared: "${text}"`,
    );
  return { scope, ref: { name: anchorName(body.slice(colon + 1)) } };
}

/**
 * The group ledger name of `%shared:<name>` or `^shared:<name>`. An anchor of a group transaction,
 * `shared:<name>:<anchor>`, is only ever defined by conversion, and the name takes no period.
 */
function sharedName(text: string, name: string): AnchorRef {
  if (name.includes(":"))
    throw new BlockError(
      "parse.syntax",
      `"${text}" names a group transaction; only #shared: may name one`,
    );
  if (name.includes("/")) throw new BlockError("parse.syntax", `"${text}" cannot have a period`);
  return { scope: "shared", name: anchorName(name) };
}
