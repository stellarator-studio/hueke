// Normalization step 7: checks that only flag problems and never change what is computed. They run
// on the first check() call (docs/core/ledger.md, "Normalization").

import type {
  Account,
  Amount,
  Balance,
  BalanceCheck,
  Commodity,
  Id,
  Posting,
  Transaction,
} from "../../data/model/types.js";
import { obligationPlaceIn } from "../../data/model/account.js";
import type { Diagnostic, SourcePath, SourceSpan } from "../../data/source/source.js";
import { comparePoints, compareTime } from "../../data/time/time.js";
import {
  abs,
  add,
  decimal,
  isInteger,
  rational,
  sub,
  ZERO,
  type Rational,
} from "../../data/values/decimal.js";
import { diagnostic } from "../../data/source/diagnostics.js";
import {
  imbalances,
  balanceAt,
  indexPostings,
  balanceBelongs,
  lineKey,
  lineOfKey,
  measureRefunds,
  refundExceeds,
  show,
  unclearedBetween,
  withinHalfUnit,
  type ObligationEntities,
  type RefundMeasure,
} from "./shared.js";
import { metadataValues, type MetadataScope } from "./metadata.js";

/** The template of a schedule or an installment plan, and its transactions with their amounts. */
export interface Template {
  readonly template: Transaction;
  readonly periods: readonly Transaction[];
  /** The amounts written in an installment plan's properties. */
  readonly figures?: readonly WrittenAmount[];
}

/** An amount written outside a posting, with its decimal places. */
export interface WrittenAmount {
  readonly amount: Amount;
  readonly decimals: number;
  readonly span: SourceSpan | undefined;
}

interface ValidationInput {
  /** Filled in with what each `hard` Balance's check found. */
  readonly checks: Map<Balance, BalanceCheck>;
  readonly transactions: readonly Transaction[];
  readonly balances: readonly Balance[];
  readonly commodities: ReadonlyMap<Id, Commodity>;
  readonly accounts: ReadonlyMap<Id, Account>;
  readonly obligations: ObligationEntities;
  readonly decimals: ReadonlyMap<Posting, number>;
  /** The transactions of each group ledger, with its commodities: each must balance. */
  readonly groups: readonly {
    readonly transactions: readonly Transaction[];
    readonly commodities: ReadonlyMap<Id, Commodity>;
  }[];
  /** The templates of the schedules and installment plans. */
  readonly templates: readonly Template[];
  /** The records as written, of the ledger and of each group ledger. */
  readonly metadata: readonly MetadataScope[];
}

export function validate(input: ValidationInput): Diagnostic[] {
  const out: Diagnostic[] = [];
  const { transactions, commodities } = input;

  for (const t of transactions) {
    if (!t.origin) continue; // generated records balance by construction
    // One that is all taken from its template is reported there.
    if (t.postings.some((p) => p.origin)) unbalanced(t, commodities, out);
    amounts(t, input, out);
  }
  for (const { template, periods, figures = [] } of input.templates) {
    for (const f of figures) amountAsWritten(f, template.source, commodities, out);
    amounts(template, input, out);
    // Reported once: for the first period that does not balance.
    for (const t of periods) {
      const before = out.length;
      unbalanced(t, commodities, out);
      if (out.length > before) break;
    }
  }

  for (const g of input.groups) for (const t of g.transactions) unbalanced(t, g.commodities, out);

  itemBalances(transactions, commodities, out);
  hardBalances(input, out);
  obligationPostings(input, out);
  refunds(input, out);
  for (const scope of input.metadata) metadataValues(scope, out);
  return out;
}

/** Amounts as written: whole items, and no more decimal places than the commodity has. */
function amounts(t: Transaction, input: ValidationInput, out: Diagnostic[]): void {
  for (const p of t.postings) {
    // Only amounts as written are checked: a filled-in amount has no digits written.
    const decimals = input.decimals.get(p);
    if (decimals !== undefined)
      amountAsWritten(
        { amount: p.amount, decimals, span: p.span },
        t.source,
        input.commodities,
        out,
      );
  }
}

function amountAsWritten(
  { amount, decimals, span }: WrittenAmount,
  source: SourcePath,
  commodities: ReadonlyMap<Id, Commodity>,
  out: Diagnostic[],
): void {
  const c = commodities.get(amount.commodity);
  if (!c) return;
  if (c.item && !isInteger(rational(amount.value)))
    out.push(
      diagnostic(
        "item.fractional",
        `${amount.value} ${c.id} is not a whole number of items`,
        source,
        span,
      ),
    );
  if (!c.item && c.precisionWritten && decimals > c.precision)
    out.push(
      diagnostic(
        "posting.excess-precision",
        `${amount.value} ${c.id} has more than ${String(c.precision)} decimal places`,
        source,
        span,
      ),
    );
}

function unbalanced(
  t: Transaction,
  commodities: ReadonlyMap<Id, Commodity>,
  out: Diagnostic[],
): void {
  if (t.postings.length === 0) return;
  const off = imbalances(t.postings, (id) => commodities.get(id)?.precision ?? 0).map(
    ({ commodity, total }) => show(total, commodity),
  );
  if (off.length > 0)
    out.push(
      diagnostic(
        "txn.unbalanced",
        `the postings do not balance: ${off.join(", ")}`,
        t.source,
        t.span,
      ),
    );
}

function itemBalances(
  transactions: readonly Transaction[],
  commodities: ReadonlyMap<Id, Commodity>,
  out: Diagnostic[],
): void {
  const places = new Map<Posting, Transaction>();
  for (const t of transactions) for (const p of t.postings) places.set(p, t);
  const postings = transactions
    .filter((t) => t.occurrence === "occurred")
    .flatMap((t) => t.postings)
    .filter((p) => commodities.get(p.amount.commodity)?.item === true)
    .sort((a, b) => compareTime(a.effective, b.effective));
  const running = new Map<string, Rational>();
  const reported = new Set<string>();
  for (const p of postings) {
    const key = lineKey(p.account, p.amount.commodity);
    const total = add(running.get(key) ?? ZERO, rational(p.amount.value));
    running.set(key, total);
    if (total.n < 0n && !reported.has(key)) {
      reported.add(key);
      out.push(
        diagnostic(
          "item.invalid-balance",
          `${p.amount.commodity} in ${p.account} falls to ${decimal(total)} on ${p.effective.localDate}`,
          places.get(p)?.source,
          p.span ?? places.get(p)?.span,
        ),
      );
    }
  }
}

function hardBalances(input: ValidationInput, out: Diagnostic[]): void {
  const { balances, transactions, commodities } = input;
  const ordered = [...balances].sort((a, b) => comparePoints(a.effective, b.effective));
  const previous = new Map<string, Balance>();
  const index = indexPostings(transactions);
  for (const b of ordered) {
    // A Balance with an entity follows only those with the same entity.
    const key = `${lineKey(b.account, b.amount.commodity)}\u0000${b.entity ?? ""}`;
    const before = previous.get(key);
    previous.set(key, b);
    if (b.mode !== "hard") continue;
    const commodity = b.amount.commodity;
    const belongs = balanceBelongs(b, input.accounts, input.obligations);
    const { total: recorded, k } = balanceAt(index, b.account, commodity, b.effective, belongs);
    const asserted = rational(b.amount.value);
    const precision = commodities.get(commodity)?.precision ?? 0;
    const holds = withinHalfUnit(sub(recorded, asserted), precision, k);
    input.checks.set(b, {
      status: holds ? "holds" : "mismatch",
      recorded: { value: decimal(recorded), commodity },
      difference: { value: decimal(sub(recorded, asserted)), commodity },
    });
    if (holds) continue;
    const uncleared = unclearedBetween(transactions, b, before, belongs)
      .map((p) => `${p.effective.localDate} ${p.amount.value}`)
      .join(", ");
    out.push(
      diagnostic(
        "balance.mismatch",
        `${b.account}: asserted ${show(asserted, commodity)}, recorded ${show(recorded, commodity)}, off by ${show(sub(recorded, asserted), commodity)}` +
          (uncleared ? `; not cleared: ${uncleared}` : ""),
        b.source,
        b.span,
      ),
    );
  }
}

/** Postings outside any obligation, obligations without an entity, mixed commodities. */
function obligationPostings(input: ValidationInput, out: Diagnostic[]): void {
  const { transactions, accounts, obligations } = input;
  const seen = new Map<
    Id,
    {
      commodities: Set<Id>;
      linked: boolean;
      unlinked?: { span: SourceSpan | undefined; source: SourcePath };
    }
  >();
  // Where a record is written: generated postings are not written anywhere.
  for (const b of input.balances)
    if (obligationPlaceIn(b.account, accounts)?.kind === "nested")
      out.push(
        diagnostic(
          "obligation.nested",
          `${b.account} is inside an obligation; an obligation has no sub-accounts`,
          b.source,
          b.span,
        ),
      );
  for (const t of [...transactions, ...input.templates.map((x) => x.template)])
    for (const p of t.postings) {
      const place = obligationPlaceIn(p.account, accounts);
      if (!place) continue;
      if (place.kind === "root" && t.origin && p.origin)
        out.push(
          diagnostic(
            "obligation.root-posting",
            `${p.account} is an obligation account; post to one of its obligations`,
            t.source,
            p.span,
          ),
        );
      if (place.kind === "nested" && t.origin && p.origin)
        out.push(
          diagnostic(
            "obligation.nested",
            `${p.account} is inside the obligation ${place.obligation}; use a reference to say who it is with`,
            t.source,
            p.span,
          ),
        );
      if (place.kind !== "obligation" || t.occurrence !== "occurred") continue;
      let entry = seen.get(place.obligation);
      if (!entry) {
        entry = { commodities: new Set(), linked: false };
        seen.set(place.obligation, entry);
        if ((obligations.get(place.obligation) ?? []).length === 0)
          out.push(
            diagnostic(
              "obligation.missing-entity",
              `no posting of ${place.obligation} names anyone it is with`,
              t.source,
              p.span ?? t.span,
            ),
          );
      }
      if (entry.commodities.size > 0 && !entry.commodities.has(p.amount.commodity))
        entry.unlinked ??= { span: p.span ?? t.span, source: t.source };
      entry.commodities.add(p.amount.commodity);
      if (p.price ?? p.cost) entry.linked = true;
    }
  for (const [obligation, e] of seen)
    if (e.unlinked && !e.linked)
      out.push(
        diagnostic(
          "obligation.unlinked-commodity",
          `${obligation} has postings in ${[...e.commodities].join(", ")} and none has a price or a cost`,
          e.unlinked.source,
          e.unlinked.span,
        ),
      );
}

/**
 * Refunds beyond the original amount (docs/core/anchors.md, "Refunds"): per income and expense
 * account and commodity of a refunded transaction, or on the account and commodity of a refunded
 * posting alone; once per refunded transaction or posting.
 */
function refunds(input: ValidationInput, out: Diagnostic[]): void {
  const { transactions, accounts, commodities } = input;
  const exceeds = (m: RefundMeasure, key: string): boolean => {
    const precision = commodities.get(lineOfKey(key).commodity)?.precision ?? 0;
    return refundExceeds(m.original.get(key) ?? ZERO, m.refunded.get(key) ?? ZERO, precision);
  };
  const first = new Map<RefundMeasure, Transaction>();
  const measures = measureRefunds(transactions, accounts, (m, refund) => {
    if (!first.has(m) && [...m.refunded.keys()].some((key) => exceeds(m, key)))
      first.set(m, refund);
  });
  // `first` is filled in transaction order: in the order of the refunds that exceed.
  const targets = new Map([...measures].map(([target, m]) => [m, target]));
  for (const [m, t] of first) {
    const target = targets.get(m) ?? "";
    const parts = [...m.refunded]
      .filter(([key]) => exceeds(m, key))
      .map(([key, r]) => {
        const { account, commodity } = lineOfKey(key);
        const original = m.original.get(key) ?? ZERO;
        return `${account} original ${show(abs(original), commodity)}, refunded ${show(abs(r), commodity)}`;
      });
    out.push(
      diagnostic(
        "refund.exceeds",
        `the refunds of ${target} exceed it: ${parts.join("; ")}`,
        t.source,
        t.span,
      ),
    );
  }
}
