// Normalization of anchors and tags (docs/core/anchors.md). Anchors are collected from the Raw
// records first, so that a duplicated anchor is no record's ID; once the records are built, each
// tag and primary tag is checked against its scope and resolved to the record its anchor names.

import type { Account, Id, Posting, Tag, Transaction } from "../../data/model/types.js";
import { anchorKey } from "../../data/raw/anchor.js";
import type { AnchorRef, DeclarationData, TagData } from "../../data/raw/model.js";
import type { Diagnostic, SourcePath, SourceSpan } from "../../data/source/source.js";
import { diagnostic, type Code } from "../../data/source/diagnostics.js";
import type { PeriodNames } from "./cycles.js";
import type { Where } from "./declarations.js";
import type { SourcedItem } from "./shared.js";

/** The scopes Core defines and where each may be written. */
const SCOPES: Readonly<Record<string, readonly ("transaction" | "posting")[]>> = {
  tag: ["transaction", "posting"],
  refund: ["transaction"],
  shared: ["transaction"],
  statement: ["transaction", "posting"],
  installment: ["transaction", "posting"],
};

/**
 * Whether a transaction or posting defines the anchor it writes: its ID is the anchor's key. One
 * defined more than once takes another ID (docs/core/anchors.md, "Anchors").
 */
export const definesAnchor = (r: Transaction | Posting): boolean => {
  const anchor = r.origin?.anchor;
  if (anchor === undefined) return false;
  // A billing cycle's period is the ID with its label, however it is written.
  return (
    r.id === anchorKey(anchor) ||
    (anchor.period !== undefined && r.id.startsWith(`${anchor.name}/`))
  );
};

/**
 * Reports every definition of an anchor after the first, in source order, and returns the anchors
 * defined more than once: none of their definitions defines them. Of the account declarations,
 * only those that took effect in `accounts` define anchors.
 */
export function duplicateAnchors(
  items: readonly SourcedItem[],
  accounts: ReadonlyMap<Id, Account>,
  where: Where,
  out: Diagnostic[],
  keyOf: (ref: AnchorRef) => string = anchorKey,
): Set<string> {
  const first = new Map<string, { source: SourcePath; span: SourceSpan | undefined }>();
  const duplicated = new Set<string>();
  const define = (ref: AnchorRef, source: SourcePath, span: SourceSpan | undefined): void => {
    const key = keyOf(ref);
    const earlier = first.get(key);
    if (!earlier) {
      first.set(key, { source, span });
      return;
    }
    duplicated.add(key);
    out.push(
      diagnostic(
        "anchor.duplicate",
        `%${key} is already defined at ${where(earlier.source, earlier.span)}; no definition of it counts`,
        source,
        span,
      ),
    );
  };
  for (const { ref, source, span } of writtenAnchors(items, accounts)) define(ref, source, span);
  return duplicated;
}

/** Every anchor that a record or a declaration in effect defines, in source order. */
export function* writtenAnchors(
  items: readonly SourcedItem[],
  accounts: ReadonlyMap<Id, Account>,
): Generator<{ ref: AnchorRef; source: SourcePath; span: SourceSpan | undefined }> {
  for (const { item, source } of items) {
    if (item.kind === "transaction") {
      if (item.anchor) yield { ref: item.anchor, source, span: item.span };
      for (const p of item.postings) if (p.anchor) yield { ref: p.anchor, source, span: p.span };
    } else if (item.kind === "account" && item.anchor && declaredAccount(accounts, item))
      yield { ref: item.anchor, source, span: item.span };
    else if ((item.kind === "schedule" || item.kind === "installment") && item.anchor)
      yield { ref: item.anchor, source, span: item.span };
  }
}

/** Whether an account declaration is the one that took effect for its account. */
const declaredAccount = (accounts: ReadonlyMap<Id, Account>, item: DeclarationData): boolean =>
  accounts.get(item.args[0] ?? "")?.span === item.span;

/** A record that defines an anchor. */
type Definer =
  | { readonly kind: "transaction"; readonly transaction: Transaction }
  | { readonly kind: "posting"; readonly posting: Posting; readonly transaction: Transaction }
  | { readonly kind: "account"; readonly account: Account }
  | Recurring;

/** A declaration whose template stands as a transaction with the anchor as its ID. */
export interface Recurring {
  readonly kind: "schedule" | "installment";
  readonly id: string;
}

function idOf(d: Definer): Id {
  if (d.kind === "transaction") return d.transaction.id;
  if (d.kind === "posting") return d.posting.id;
  return d.kind === "account" ? d.account.id : d.id;
}

/**
 * What `shared` anchors and tags may name (docs/core/anchors.md, "Scoped anchors"): the names of
 * this ledger's group ledgers, and the IDs that their anchored transactions convert to,
 * `shared:<name>:<anchor>`.
 */
export interface SharedNames {
  readonly groups: ReadonlySet<string>;
  readonly transactions: ReadonlySet<Id>;
}

const NO_GROUPS: SharedNames = { groups: new Set(), transactions: new Set() };

/**
 * The transactions with their tags and primary tags checked and resolved. Tags with a scope error
 * are skipped. `decimals` is moved to the new postings. A transaction defining `%shared:<name>`
 * for a group ledger this ledger does not have is reported.
 */
export function resolveTags(
  transactions: readonly Transaction[],
  accounts: Iterable<Account>,
  decimals: Map<Posting, number>,
  out: Diagnostic[],
  shared: SharedNames = NO_GROUPS,
  periods?: PeriodNames,
  recurring: Iterable<Recurring> = [],
): Transaction[] {
  const definers = new Map<string, Definer>();
  for (const t of transactions) {
    if (definesAnchor(t)) definers.set(t.id, { kind: "transaction", transaction: t });
    for (const p of t.postings)
      if (definesAnchor(p)) definers.set(p.id, { kind: "posting", posting: p, transaction: t });
  }
  for (const a of accounts)
    if (a.anchor !== undefined) definers.set(a.anchor, { kind: "account", account: a });
  for (const r of recurring) definers.set(r.id, r);
  // The billing cycles a `statement` tag may name (docs/core/cycles.md, "Paying a given statement").
  const names = {
    ...shared,
    billing: periods?.billing ?? new Set<string>(),
    plans: periods?.plans ?? new Set<string>(),
    key: periods?.key ?? anchorKey,
    label: periods?.label ?? (() => undefined),
  };

  return transactions.map((t) => {
    const at = (span: SourceSpan | undefined) => (code: Code, message: string) =>
      out.push(diagnostic(code, message, t.source, span));
    const anchor = t.origin?.anchor;
    if (anchor?.scope === "shared" && !shared.groups.has(anchor.name))
      at(t.span)(
        "shared.unknown-module",
        `%${anchorKey(anchor)}: this ledger has no group ledger named ${anchor.name}`,
      );
    const own = resolve(
      t.origin?.tags ?? [],
      "transaction",
      t.id,
      t.id,
      definers,
      names,
      at(t.span),
    );
    let primaryTarget: Id | undefined;
    let primaryDropped = false;
    const primary = t.origin?.primaryTag;
    if (primary) {
      const key = anchorKey(primary.ref);
      const definer = definers.get(key);
      if (primary.ref.scope === "shared" && !shared.groups.has(primary.ref.name)) {
        at(t.span)("tag.wrong-target", `^${key} must name a group ledger of this ledger`);
        primaryDropped = true;
      } else if (
        definer &&
        definer.kind !== "posting" &&
        definer.kind !== "account" &&
        idOf(definer) === t.id
      ) {
        at(t.span)("tag.self-reference", `^${key} names its own ${definer.kind}`);
        primaryDropped = true;
      } else if (definer) primaryTarget = idOf(definer);
    }
    const postings = t.postings.map((p) => {
      const tags = [
        ...resolve(p.origin?.tags ?? [], "posting", p.id, t.id, definers, names, at(p.span)),
        ...own,
      ];
      const posting: Posting = { ...p, tags };
      const d = decimals.get(p);
      if (d !== undefined) {
        decimals.delete(p);
        decimals.set(posting, d);
      }
      return posting;
    });
    const { primaryTag, ...rest } = t;
    return {
      ...rest,
      ...(primaryTag !== undefined && !primaryDropped && { primaryTag }),
      ...(primaryTarget !== undefined && { primaryTarget }),
      tags: own,
      postings,
    };
  });
}

function resolve(
  written: readonly TagData[],
  level: "transaction" | "posting",
  self: Id,
  transaction: Id,
  definers: ReadonlyMap<string, Definer>,
  shared: SharedNames & {
    readonly billing: ReadonlySet<string>;
    readonly plans: ReadonlySet<string>;
    readonly key: (ref: AnchorRef) => string;
    readonly label: (ref: AnchorRef) => string | undefined;
  },
  report: (code: Code, message: string) => void,
): Tag[] {
  const tags: Tag[] = [];
  for (const w of written) {
    const scope = w.scope ?? "tag";
    const key = shared.key(w.ref);
    const text = w.ref.scope === undefined ? `#${scope}:${key}` : `#${key}`;
    if (scope === "system") {
      report("tag.reserved-scope", `${text}: the scope system is only for generated records`);
      continue;
    }
    const levels = SCOPES[scope];
    if (!levels) {
      report("tag.unknown-scope", `${text}: Core defines no scope "${scope}"`);
      continue;
    }
    if (!levels.includes(level)) {
      report("tag.wrong-level", `${text} cannot be written on a ${level}`);
      continue;
    }
    if (scope === "shared" && w.ref.module !== undefined) {
      // `#shared:<name>:<anchor>` names a group transaction, in that group ledger's namespace.
      if (!shared.transactions.has(key))
        report(
          "tag.wrong-target",
          `${text} must name an anchored transaction of a group ledger of this ledger`,
        );
      else tags.push({ scope, ref: w.ref, target: key });
      continue;
    }
    if (scope === "statement") {
      const named =
        w.ref.period !== undefined && w.ref.scope === undefined && shared.billing.has(w.ref.name);
      if (!named) {
        report("tag.wrong-target", `${text} must name a period of a billing cycle`);
        continue;
      }
      if (shared.label(w.ref) === undefined) {
        report("cycle.unknown-period", `${text}: the cycle has no such period`);
        continue;
      }
    }
    if (scope === "shared" && !shared.groups.has(w.ref.name)) {
      report("tag.wrong-target", `${text} must name a group ledger of this ledger`);
      continue;
    }
    const definer = definers.get(key);
    // A schedule's template stands for the schedule: the ID of its transaction is the anchor.
    if (
      definer &&
      (definer.kind === "schedule" || definer.kind === "installment"
        ? definer.id === transaction
        : definer.kind === level && idOf(definer) === self)
    ) {
      report("tag.self-reference", `${text} names the ${definer.kind} it is written on`);
      continue;
    }
    // A plan that does not load is reported at the plan; a tag naming it has no target.
    const unloaded = !definer && shared.plans.has(key);
    if (scope === "installment" && definer?.kind !== "installment" && !unloaded) {
      report("tag.wrong-target", `${text} must name an installment plan`);
      continue;
    }
    if (scope === "refund" && !refundable(definer, self)) {
      report(
        "tag.wrong-target",
        `${text} must name an occurred transaction, or a posting of another occurred transaction`,
      );
      continue;
    }
    tags.push({ scope, ref: w.ref, ...(definer && { target: idOf(definer) }) });
  }
  return tags;
}

/**
 * Whether a refund tag written on the transaction `self` may name `definer`: an occurred
 * transaction, or a posting of an occurred transaction other than `self`.
 */
function refundable(definer: Definer | undefined, self: Id): boolean {
  if (definer?.kind === "transaction") return definer.transaction.occurrence === "occurred";
  if (definer?.kind === "posting")
    return definer.transaction.occurrence === "occurred" && definer.transaction.id !== self;
  return false;
}
