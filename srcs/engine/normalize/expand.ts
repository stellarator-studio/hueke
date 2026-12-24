// The expansion of step 6 (docs/core/ledger.md): the periods that post themselves, the group
// ledgers' transactions and the pads join the written transactions, which are then sorted.

import type { Balance, BalanceCheck, GroupLedger, Transaction } from "../../data/model/types.js";
import type { Diagnostic } from "../../data/source/source.js";
import { compareTime } from "../../data/time/time.js";
import type { Declarations } from "./declarations.js";
import { convertGroups, groupLedgers, type Group } from "./groups.js";
import type { Modules } from "./modules.js";
import type { Names } from "./names.js";
import { expandPads } from "./pad.js";
import type { ReadLedger } from "./read.js";
import { automaticTransactions, possibleDuplicates } from "./recurring.js";
import { obligationEntities } from "./shared.js";

export interface Expanded {
  /** Every transaction, in the order of the ledger. */
  readonly transactions: Transaction[];
  readonly groups: GroupLedger[];
  /** The transactions made from the group ledgers. */
  readonly converted: readonly Transaction[];
  /** The transaction of each pad that needs one. */
  readonly padded: ReadonlyMap<Balance, Transaction>;
}

export function expand(
  modules: Modules,
  declared: Declarations,
  names: Names,
  groups: readonly Group[],
  read: ReadLedger,
  today: string | undefined,
  order: Map<Transaction, number>,
  checks: Map<Balance, BalanceCheck>,
  out: Diagnostic[],
): Expanded {
  const { settings, accounts, roots } = declared;
  const all: Transaction[] = [];
  // Generated transactions come after every source record.
  const add = (transactions: readonly Transaction[]): void => {
    for (const t of transactions) {
      order.set(t, order.size);
      all.push(t);
    }
  };
  add(read.transactions);
  const named = new Set(
    modules.items.flatMap(({ item }) =>
      item.kind === "transaction" && item.anchor ? [names.periods.key(item.anchor)] : [],
    ),
  );
  const automatic = automaticTransactions(
    {
      settings,
      accounts: [...accounts.values()],
      transactions: read.transactions,
      schedules: read.schedules,
      installments: read.installments,
      ...(today !== undefined && { today }),
    },
    named,
  );
  possibleDuplicates(automatic, read.transactions, out);
  add(automatic);
  const converted = convertGroups(groups, all, read.precision, out);
  add(converted);
  const generated = expandPads(
    read.balances,
    [...all],
    settings,
    accounts,
    roots,
    obligationEntities(all, accounts),
    read.precision,
    out,
    checks,
  );
  add(generated.map((g) => g.transaction));

  // An actual payment names the converted transaction whose money it replaced.
  const pays = new Map(
    converted.flatMap((t) => (t.payment === undefined ? [] : [[t.payment, t.id]])),
  );
  return {
    transactions: all
      .sort(
        (a, b) =>
          compareTime(a.effective, b.effective) || (order.get(a) ?? 0) - (order.get(b) ?? 0),
      )
      .map((t) => {
        const id = pays.get(t.id);
        return id === undefined ? t : { ...t, pays: id };
      }),
    groups: groupLedgers(groups, new Set(converted.map((t) => t.id))),
    converted,
    padded: new Map(generated.map((g) => [g.balance, g.transaction])),
  };
}
