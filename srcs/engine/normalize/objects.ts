// The accounts, commodities and entities of a ledger: the declared ones, then those only used,
// created in the order of their first use (docs/core/ledger.md, step 6).

import { obligationPlaceIn, rootType } from "../../data/model/account.js";
import type { Account, Commodity, Entity, Id, Transaction } from "../../data/model/types.js";
import { diagnostic } from "../../data/source/diagnostics.js";
import type { Diagnostic, SourcePath, SourceSpan } from "../../data/source/source.js";
import { inherit, makeAccount, settledCommodity, type Declarations } from "./declarations.js";
import type { Expanded } from "./expand.js";
import type { ReadLedger } from "./read.js";

/** One use of an account, commodity or entity by a record, in source order. */
interface Use {
  readonly account?: Id;
  readonly commodity?: Id;
  readonly entity?: Id;
  readonly source: SourcePath;
  readonly span: SourceSpan | undefined;
}

/** What the records use, in source order. */
export function usesOf(read: ReadLedger, expanded: Expanded): Use[] {
  const uses: Use[] = [];
  const postingUses = (t: Transaction, span?: SourceSpan): void => {
    for (const p of t.postings) {
      // A line taken from a template is used by the declaration.
      if (t.origin && !p.origin) continue;
      const at = { source: t.source, span: span ?? p.span };
      uses.push({ ...at, account: p.account, commodity: p.amount.commodity });
      for (const r of p.refs) uses.push({ ...at, entity: r.entity });
      if (p.price) uses.push({ ...at, commodity: p.price.commodity });
      if (p.cost) uses.push({ ...at, commodity: p.cost.commodity });
    }
  };
  const transactionUses = (t: Transaction): void => {
    const own = t.origin === undefined || t.origin.refs.length > 0;
    for (const ref of own ? t.refs : [])
      uses.push({ source: t.source, span: t.span, entity: ref.entity });
    postingUses(t);
  };
  const pending = [...read.templateUses];
  for (const r of read.records) {
    const at = r.origin ? (read.place.get(r.origin) ?? 0) : 0;
    while ((pending[0]?.at ?? Infinity) < at) transactionUses(pending.shift()?.t as Transaction);
    if ("postings" in r) {
      transactionUses(r);
      continue;
    }
    if ("quote" in r) {
      uses.push({ source: r.source, span: r.span, commodity: r.commodity });
      uses.push({ source: r.source, span: r.span, commodity: r.quote });
      continue;
    }
    uses.push({
      source: r.source,
      span: r.span,
      account: r.account,
      commodity: r.amount.commodity,
      ...(r.entity !== undefined && { entity: r.entity }),
    });
    const pad = expanded.padded.get(r);
    if (pad) postingUses(pad, r.span);
  }
  for (const { t } of pending) transactionUses(t);
  for (const t of expanded.converted) transactionUses(t);
  return uses;
}

export interface Objects {
  readonly commodities: ReadonlyMap<Id, Commodity>;
  readonly accounts: ReadonlyMap<Id, Account>;
  readonly entities: ReadonlyMap<Id, Entity>;
}

/** The declared objects, and those `uses` names that are not declared. */
export function objectsOf(
  declared: Declarations,
  usedDecimals: ReadonlyMap<Id, number>,
  uses: readonly Use[],
  out: Diagnostic[],
): Objects {
  const strictCommodity = declared.settings.strict.includes("commodity");
  const strictAccount = declared.settings.strict.includes("account");
  const strictEntity = declared.settings.strict.includes("entity");
  const entities = new Map(declared.entities);
  const commodities = new Map<Id, Commodity>();
  for (const id of declared.commodities.keys())
    commodities.set(id, settledCommodity(id, declared.commodities, usedDecimals.get(id)));
  const accounts = new Map(declared.accounts);
  const known = (id: Id): boolean => rootType(declared.roots, id) !== undefined;
  if (strictAccount)
    for (const a of declared.accounts.values())
      if (!known(a.id))
        out.push(
          diagnostic(
            "strict.unknown-root",
            `the root of ${a.id} is not a known root`,
            declared.accountSources.get(a.id),
            a.span,
          ),
        );

  const reported = new Set<Id>();
  for (const { account, commodity, entity, source, span } of uses) {
    if (entity !== undefined && !entities.has(entity)) {
      entities.set(entity, { id: entity, meta: {} });
      if (strictEntity)
        out.push(diagnostic("strict.undeclared", `entity ${entity} is not declared`, source, span));
    }
    if (account !== undefined) {
      if (!accounts.has(account)) {
        accounts.set(account, inherit(makeAccount(account, declared.roots), declared.accounts));
        // An account inside an obligation account counts as declared.
        const place = obligationPlaceIn(account, declared.accounts);
        if (strictAccount && !place)
          out.push(
            diagnostic("strict.undeclared", `account ${account} is not declared`, source, span),
          );
      }
      if (!strictAccount && !known(account) && !reported.has(account)) {
        reported.add(account);
        out.push(
          diagnostic(
            "name.unknown-root",
            `${account}: "${account.split(":")[0] ?? ""}" is not a known root`,
            source,
            span,
          ),
        );
      }
    }
    if (commodity === undefined || commodity === "" || commodities.has(commodity)) continue;
    const c = settledCommodity(commodity, declared.commodities, usedDecimals.get(commodity));
    commodities.set(commodity, c);
    out.push(
      strictCommodity
        ? diagnostic("strict.undeclared", `commodity ${commodity} is not declared`, source, span)
        : diagnostic(
            "name.inferred-commodity",
            c.precisionWritten
              ? `commodity ${commodity} is not declared: its settings come from the commodities above it`
              : `commodity ${commodity} is not declared: its precision is inferred`,
            source,
            span,
          ),
    );
  }
  return { commodities, accounts, entities };
}
