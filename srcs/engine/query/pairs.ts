// Pairs as one (docs/core/group-ledgers.md, "Pairs as one"): a converted transaction and the
// actual payment that replaced its money, read as one posting per commodity on their shared
// account. Only a way to read postings; the ledger keeps both transactions.

import type { Id, Posting, Transaction } from "../../data/model/types.js";
import { compareTime } from "../../data/time/time.js";
import { sum } from "../../data/values/decimal.js";
import { initialized, type Hueke } from "../hueke.js";

/**
 * Each initialized ledger's pair postings by the ID of each posting they add up, kept: a ledger
 * never changes after `init`, and nothing in `init` reads them.
 */
const kept = new WeakMap<Hueke, ReadonlyMap<Id, Posting>>();

export function pairedPostings(ledger: Hueke, postings: readonly Posting[]): Posting[] {
  if (!initialized(ledger)) throw new Error("pairedPostings() before init()");
  const pairs = pairPostings(ledger);
  const shown = new Set<Posting>();
  const out: Posting[] = [];
  for (const p of postings) {
    const one = pairs.get(p.id);
    if (!one) out.push(p);
    else if (!shown.has(one)) {
      shown.add(one);
      out.push(one);
    }
  }
  return out;
}

/** The pair's posting for each posting of a pair on its shared account, the same object each time. */
function pairPostings(ledger: Hueke): ReadonlyMap<Id, Posting> {
  const known = kept.get(ledger);
  if (known) return known;
  const byId = new Map(ledger.transactions.map((t) => [t.id, t]));
  const pairs = new Map<Id, Posting>();
  for (const converted of ledger.transactions) {
    const payment = converted.payment === undefined ? undefined : byId.get(converted.payment);
    const account = ledger.groups.find((g) => g.path === converted.source)?.account;
    if (payment?.pays !== converted.id || account === undefined) continue;
    for (const one of pairOf(converted, payment, account))
      for (const id of one.ids) pairs.set(id, one.posting);
  }
  kept.set(ledger, pairs);
  return pairs;
}

/** A pair's postings on `account` itself, one per commodity, with the IDs of those they add up. */
function pairOf(
  converted: Transaction,
  payment: Transaction,
  account: Id,
): { posting: Posting; ids: Id[] }[] {
  const byCommodity = new Map<Id, Posting[]>();
  for (const p of [...converted.postings, ...payment.postings])
    if (p.account === account) {
      const list = byCommodity.get(p.amount.commodity);
      if (list) list.push(p);
      else byCommodity.set(p.amount.commodity, [p]);
    }
  const out: { posting: Posting; ids: Id[] }[] = [];
  for (const [commodity, all] of byCommodity) {
    const [first] = all;
    if (!first) continue;
    let effective = first.effective;
    for (const p of all) if (compareTime(p.effective, effective) > 0) effective = p.effective;
    out.push({
      posting: {
        ...first,
        transaction: converted.id,
        amount: { value: sum(all.map((p) => p.amount.value)), commodity },
        effective,
      },
      ids: all.map((p) => p.id),
    });
  }
  return out;
}
