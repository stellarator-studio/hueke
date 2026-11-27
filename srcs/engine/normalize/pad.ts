// Normalization step 6: `pad` balances, point by point (docs/core/balance.md, "Point-by-point expansion").

import type {
  Account,
  AccountRoot,
  Amount,
  Balance,
  BalanceCheck,
  Id,
  LedgerSettings,
  Posting,
  Transaction,
} from "../../data/model/types.js";
import type { Diagnostic } from "../../data/source/source.js";
import {
  obligationPlaceIn,
  rootType,
  inAccount,
  type ObligationPlace,
} from "../../data/model/account.js";
import {
  add,
  decimal,
  isZero,
  neg,
  rational,
  sub,
  type Rational,
} from "../../data/values/decimal.js";
import { diagnostic, type Code } from "../../data/source/diagnostics.js";
import { compareTime } from "../../data/time/time.js";
import {
  balanceAt,
  indexPostings,
  balanceBelongs,
  show,
  withinHalfUnit,
  type ObligationEntities,
} from "./shared.js";

/** A posting a pad would generate: on which account, in which commodity. */
interface Effect {
  readonly account: Id;
  readonly commodity: Id;
}

/**
 * Expands `pad` balances, given in source order. Returns the generated transactions, each with
 * the Balance it pads. `precision` gives each commodity's precision, declared or inferred;
 * `accounts` are the declared accounts, `roots` the account roots, and `obligations` the entities
 * of each obligation.
 */
export function expandPads(
  balances: readonly Balance[],
  transactions: Transaction[],
  settings: LedgerSettings,
  accounts: ReadonlyMap<Id, Account>,
  roots: ReadonlyMap<string, AccountRoot>,
  obligations: ObligationEntities,
  precision: (commodity: Id) => number,
  out: Diagnostic[],
  checks: Map<Balance, BalanceCheck>,
): { balance: Balance; transaction: Transaction }[] {
  // Array.prototype.sort is stable, so source order decides ties.
  const pads = balances
    .filter((b) => b.mode === "pad")
    .sort((a, b) => compareTime(a.effective, b.effective));
  // The Balance's, then the account's (declared, or inherited from an obligation account), then
  // the ledger's.
  const padAccountOf = (b: Balance, place: ObligationPlace | undefined): Id | undefined => {
    const own =
      accounts.get(b.account)?.padAccount ??
      (place ? accounts.get(place.root)?.padAccount : undefined);
    return b.padAccount ?? own ?? settings.padAccount;
  };
  const report = (code: Code, message: string, b: Balance): void => {
    out.push(diagnostic(code, message, b.source, b.span));
  };

  // A pad fills only the asserted commodity, from a counter-account. Only pads that pass these
  // checks take part in conflicts.
  const padAccounts = new Map<Balance, Id>();
  for (const b of pads) {
    const place = obligationPlaceIn(b.account, accounts);
    const padAccount = padAccountOf(b, place);
    const shared = rootType(roots, b.account) === "shared";
    if ((place || shared) && !b.pad)
      report(
        "balance.pad-needs-amount",
        shared
          ? `the pad of ${b.account} is on a shared account and must write its padding`
          : `the pad of ${b.account} is on an obligation account or inside one and must write its padding`,
        b,
      );
    else if (place?.kind === "root")
      report(
        "balance.ambiguous",
        `${b.account} is an obligation account; a pad closes one obligation`,
        b,
      );
    else if (b.pad && b.pad.commodity !== b.amount.commodity)
      report(
        "balance.pad-commodity",
        `the pad of ${b.account} asserts ${b.amount.commodity} but pads ${b.pad.commodity}`,
        b,
      );
    else if (padAccount === undefined)
      report("balance.missing-pad-account", `pad of ${b.account} has no account to pad from`, b);
    else padAccounts.set(b, padAccount);
  }

  // What a pad changes: its padding on its account, and the counter-posting on its counter-account.
  const effects = (a: Balance, counter: Id): Effect[] => [
    { account: a.account, commodity: a.amount.commodity },
    { account: counter, commodity: a.padPrice?.commodity ?? a.amount.commodity },
  ];
  // Pads at the same point must not affect each other, nor pad from inside their own account.
  const affects = (a: Balance, b: Balance): boolean => {
    const counter = padAccounts.get(a);
    return (
      counter !== undefined &&
      effects(a, counter).some(
        (e) => e.commodity === b.amount.commodity && inAccount(e.account, b.account),
      )
    );
  };
  const conflicted = new Set<Balance>();
  // A pad in conflict both ways is reported once, as affecting the other pad.
  for (const [a, padAccount] of padAccounts) {
    const [, counter] = effects(a, padAccount);
    const other = [...padAccounts.keys()].find(
      (b) => a !== b && a.effective.end === b.effective.end && (affects(a, b) || affects(b, a)),
    );
    if (other) {
      conflicted.add(a);
      report(
        "balance.pad-conflict",
        `the pad of ${a.account} and the pad of ${other.account} at the same point affect each other`,
        a,
      );
    } else if (
      counter &&
      counter.commodity === a.amount.commodity &&
      inAccount(counter.account, a.account)
    ) {
      conflicted.add(a);
      report(
        "balance.pad-conflict",
        `the pad of ${a.account} pads from ${counter.account}, inside ${a.account} itself`,
        a,
      );
    }
  }

  const generated: Transaction[] = [];
  const result: { balance: Balance; transaction: Transaction }[] = [];
  // The pads generated so far count toward the balances after them.
  const index = indexPostings(transactions);
  for (const b of pads) {
    const padAccount = padAccounts.get(b);
    const commodity = b.amount.commodity;
    const belongs = balanceBelongs(b, accounts, obligations);
    // Fractions generated by a split or a conversion widen the tolerance to one unit.
    const { total: current, k } = balanceAt(index, b.account, commodity, b.effective, belongs);
    const asserted = rational(b.amount.value);
    const amount = (r: Rational): Amount => ({ value: decimal(r), commodity });
    // What the check found: the recorded balance, and it plus the padding, minus the assertion.
    const found = (status: BalanceCheck["status"], padding?: Rational): void => {
      const written = b.pad?.commodity === commodity ? rational(b.pad.value) : undefined;
      const added = padding ?? written;
      checks.set(b, {
        status,
        recorded: amount(current),
        ...(padding && { padding: amount(padding) }),
        difference: amount(sub(added ? add(current, added) : current, asserted)),
      });
    };
    if (conflicted.has(b) || padAccount === undefined) {
      found("unchecked");
      continue;
    }
    let diff: Rational;
    if (b.pad) {
      diff = rational(b.pad.value);
      const off = sub(add(current, diff), asserted);
      if (!withinHalfUnit(off, precision(commodity), k)) {
        report(
          "balance.mismatch",
          `${b.account}: asserted ${show(asserted, commodity)}, recorded ${show(current, commodity)} plus pad ${show(diff, commodity)}, off by ${show(off, commodity)}`,
          b,
        );
        found("mismatch");
        continue;
      }
      // Within the widened tolerance, the pad covers the actual difference.
      if (k > 1 && !isZero(diff)) diff = sub(asserted, current);
    } else diff = sub(asserted, current);
    if (isZero(diff) || (!b.pad && withinHalfUnit(diff, precision(commodity), k))) {
      found("holds");
      continue;
    }
    found("padded", diff);
    const transaction = padTransaction(
      b,
      padAccount,
      { value: decimal(diff), commodity },
      generated.length + 1,
    );
    generated.push(transaction);
    indexPostings([transaction], index);
    result.push({ balance: b, transaction });
  }
  return result;
}

function padTransaction(b: Balance, padAccount: Id, diff: Amount, n: number): Transaction {
  const id = `~balance.${String(n)}`;
  const tags = [{ scope: "system", ref: { name: "balance" } }];
  const counter: Amount = b.padPrice
    ? { value: decimal(neg(rational(b.padPrice.value))), commodity: b.padPrice.commodity }
    : { value: decimal(neg(rational(diff.value))), commodity: diff.commodity };
  const posting = (k: number, account: Id, amount: Amount, price?: Amount): Posting => ({
    id: `${id}.${String(k)}`,
    transaction: id,
    account,
    amount,
    ...(price && { price }),
    status: "none",
    effective: b.effective,
    tags,
    // The Balance's entity goes on the posting on the asserted account only.
    refs: k === 1 && b.entity !== undefined ? [{ role: "person", entity: b.entity }] : [],
    meta: {},
    breakdown: [],
  });
  return {
    id,
    source: b.source,
    effective: b.effective,
    accounting: b.accounting ?? b.effective,
    occurrence: "occurred",
    status: "none",
    tags,
    refs: [],
    meta: {},
    postings: [posting(1, b.account, diff, b.padPrice), posting(2, padAccount, counter)],
  };
}
