// The derived model: what init() builds from the Raw model. Inheritance, name resolution and
// expansion are applied; system-generated records exist only here. Each record points back to the
// Raw record it came from through `origin`.

import type {
  AnchorRef,
  BalanceData,
  PostingData,
  PriceRecordData,
  TransactionData,
} from "../raw/model.js";
import type { SourcePath, SourceSpan } from "../source/source.js";
import type { TimeValue, Weekday } from "../time/types.js";
import type { Amount, Decimal, Id } from "../values/types.js";
import type { NumberFormat } from "../values/number.js";

export type { Axis, Precision, TimeValue, Weekday } from "../time/types.js";
export type { Amount, Decimal, Id } from "../values/types.js";

export type Metadata = Readonly<Record<string, string>>;

// ---------- Values ----------

export interface CommodityAlias {
  readonly text: string;
  readonly position: "prefix" | "suffix";
}

export interface Commodity {
  readonly id: Id; // the full code, e.g. "TWSE:0050"
  readonly span?: SourceSpan; // absent when used without a declaration
  readonly parent?: Id;
  /** Declared, or inherited from a commodity above. */
  readonly item: boolean;
  readonly precision: number; // fixed at 0 for items
  /**
   * `precision` was written, on the commodity or a commodity above; only then is
   * posting.excess-precision reported.
   */
  readonly precisionWritten: boolean;
  readonly aliases: readonly CommodityAlias[];
  readonly displayName?: string;
  /** Declared, or inherited from a commodity above. */
  readonly format?: string;
  readonly meta: Metadata;
}

// ---------- Accounts ----------

export type AccountType = "asset" | "liability" | "equity" | "income" | "expense" | "shared";

export interface AccountRoot {
  readonly name: string;
  readonly type: AccountType;
  readonly builtin: boolean;
}

export type ObligationKind = "receivable" | "payable";

export interface Account {
  readonly id: Id; // the full name, e.g. "Bank:Checking"
  readonly span?: SourceSpan; // absent when used without a declaration
  readonly type?: AccountType; // from the root; absent when the root is unknown
  readonly parent?: Id;
  readonly anchor?: string;
  readonly displayName?: string;
  readonly primaryCommodity?: Id;
  /** Declared, or inherited from the obligation account it is inside. */
  readonly obligation?: ObligationKind;
  /** Declared, or inherited from the obligation account it is inside. */
  readonly padAccount?: Id;
  /** Only on a shared account declared with `source` and `self`. */
  readonly shared?: SharedAccount;
  /** The billing cycle, on an account with an anchor (docs/core/cycles.md, "Billing cycles"). */
  readonly statement?: BillingCycle;
  readonly meta: Metadata;
}

// ---------- Cycles (docs/core/cycles.md) ----------

export type CycleUnit = "day" | "week" | "month" | "quarter" | "year";

/** One segment of a cycle: a start date and a step. */
export interface CycleSegment {
  readonly from: string; // a local date, YYYY-MM-DD
  readonly every: { readonly n: number; readonly unit: CycleUnit };
}

/** A billing cycle's `due`: days after the closing date, or a day of the next month. */
export type Due =
  | { readonly kind: "days"; readonly days: number }
  | { readonly kind: "next-month"; readonly day: number };

/** An override line: the periods it selects, from and to inclusive, and one parameter. */
export interface CycleOverride {
  readonly from: string; // a label or `n<number>`, as written
  readonly to?: string;
  readonly param: "close" | "due" | "date"; // `date` on a schedule, the others on a statement
  readonly close?: string; // a local date, for `close`
  readonly date?: string; // a local date, for `date`
  readonly due?: Due; // for `due`
  readonly span?: SourceSpan;
}

/** A `skip` line of a schedule: the periods it selects, from and to inclusive. */
export interface CycleSkip {
  readonly from: string; // a label or `n<number>`, as written
  readonly to?: string;
  readonly span?: SourceSpan;
}

export interface Cycle {
  readonly segments: readonly CycleSegment[]; // sorted by `from`
  readonly count?: number;
  readonly until?: string; // a local date
  readonly overrides: readonly CycleOverride[]; // in source order; unknown periods left out
  readonly skips?: readonly CycleSkip[]; // only when written; unknown periods left out
}

export interface BillingCycle {
  readonly cycle: Cycle;
  readonly due?: Due; // absent when not written: statements have no due date
}

/** One period of a cycle (docs/core/cycles.md, "Concepts"). */
export interface Period {
  readonly cycle: string; // the anchor of the record the cycle belongs to
  readonly n: number;
  readonly label: string;
  readonly nominal: string; // a local date
  readonly date: string; // the actual date: for a billing cycle, the closing date
  readonly realization: "planned" | "fulfilled" | "skipped"; // never skipped for a statement
  readonly transaction?: Id;
  readonly overdue?: boolean; // only for a schedule or an installment plan
}

// ---------- Schedules (docs/core/schedules.md) ----------

/** A template line of a schedule: what the postings of its planned transactions have in common. */
export type TemplatePosting = Pick<
  Posting,
  "span" | "account" | "amount" | "price" | "tags" | "refs" | "meta" | "breakdown"
>;

/** The template of some periods of a schedule, by `override … posting`. */
export interface ScheduleChange {
  readonly first: number; // period numbers
  readonly last?: number; // absent when there is no end
  readonly postings: readonly TemplatePosting[]; // the whole template
}

export interface Schedule {
  readonly id: string; // its anchor
  readonly source: SourcePath;
  readonly span?: SourceSpan;
  readonly cycle: Cycle;
  readonly automatic: boolean; // its periods post themselves; false with `!` in the header
  readonly description?: string;
  readonly refs: readonly Reference[];
  readonly primaryTag?: string;
  readonly primaryTarget?: Id;
  readonly tags: readonly Tag[];
  readonly postings: readonly TemplatePosting[];
  readonly changes?: readonly ScheduleChange[]; // in order, without overlaps
  readonly meta: Metadata;
}

/** One period of an installment plan, as planned. */
export interface InstallmentPeriod {
  readonly n: number;
  readonly label: string;
  readonly nominal: string; // a local date
  readonly date?: string; // the override's, a local date
  readonly skipped?: true;
  readonly rate?: Decimal; // annual, with `amortized`: the plan's, or the override's
  readonly amount: Amount; // principal
  readonly interest: Amount;
  readonly fee: Amount;
  /** The template with the figures in its slots; without the lines of interest or a fee of zero. */
  readonly postings: readonly TemplatePosting[];
}

/** An installment plan (docs/core/installments.md). */
export interface Installment {
  readonly id: string; // its anchor
  readonly source: SourcePath;
  readonly span?: SourceSpan;
  readonly principal: Amount;
  readonly count: number;
  readonly method: "zero-rate" | "amortized";
  readonly rate?: Decimal; // annual: 0.12 for 12%
  readonly periodicRate?: "nominal" | "effective"; // with `rate`
  readonly rounding: "half-up" | "half-even" | "down";
  readonly absorb: "last" | "first";
  readonly fee?: Amount;
  /** Its own cycle; or the billing cycle it follows, and the statement that is its period 1. */
  readonly cycle?: Cycle;
  readonly follows?: { readonly anchor: string; readonly from: string; readonly first: number };
  readonly liability: Id;
  readonly automatic: boolean; // as on a schedule
  readonly description?: string;
  readonly refs: readonly Reference[];
  readonly primaryTag?: string;
  readonly primaryTarget?: Id;
  readonly tags: readonly Tag[];
  readonly periods: readonly InstallmentPeriod[];
  readonly meta: Metadata;
}

/** A period of a schedule or a plan that has not happened, as a transaction. */
export interface PlannedTransaction {
  readonly period: Period;
  readonly transaction: Transaction;
}

/** What a shared account refers to (docs/core/group-ledgers.md, "Concepts"). */
export interface SharedAccount {
  readonly source: string; // the path as written
  readonly as: string;
  /** Written `as ^<name>`: converted transactions take the primary tag `^shared:<name>`. */
  readonly primary?: true;
  readonly self: Id;
  /** Group accounts to accounts of this ledger, in written order. */
  readonly accountMap: readonly (readonly [Id, Id])[];
  readonly entityMap: Readonly<Record<Id, Id>>;
  readonly commodityMap: Readonly<Record<Id, Id>>;
}

// ---------- Group ledgers ----------

export interface GroupShare {
  readonly entity: Id;
  readonly ratio: Decimal;
}

/** A group ledger that a shared account refers to and that converts. */
export interface GroupLedger {
  readonly path: SourcePath;
  readonly name: string;
  readonly description?: string;
  readonly shares: readonly GroupShare[];
  readonly account: Id;
  readonly rows: readonly GroupRow[];
  readonly positions: readonly MemberAmounts[];
  readonly spending: readonly Amount[];
}

/** One group transaction in its group ledger's table. */
export interface GroupRow {
  readonly id: Id; // in the group ledger
  readonly converted?: Id;
  readonly effective: TimeValue;
  readonly description?: string;
  readonly span?: SourceSpan;
  readonly spending: readonly Amount[];
  readonly positions?: readonly MemberAmounts[]; // absent when its members cannot be read
}

export interface MemberAmounts {
  readonly entity: Id;
  readonly amounts: readonly Amount[];
}

// ---------- Entities ----------

export interface Entity {
  readonly id: Id;
  readonly span?: SourceSpan; // absent when used without a declaration
  readonly displayName?: string;
  readonly meta: Metadata;
}

// ---------- Metadata keys ----------

/** What the values of a metadata key are (docs/core/metadata.md, "Metadata types"). */
export type MetadataType = "date" | "number" | "file" | "url" | "choice";

export interface MetadataKey {
  readonly key: string;
  readonly span?: SourceSpan; // absent on a built-in key
  readonly type?: MetadataType; // absent when the values are any text
  readonly choices?: readonly string[]; // only with the type `choice`
  readonly displayName?: string;
  readonly meta: Metadata;
}

// ---------- Tags and references ----------

export interface Tag {
  readonly scope: string; // "tag" unless written
  readonly ref: AnchorRef;
  readonly target?: Id; // the ID of the record defining the anchor; absent on a plain tag
}

export interface Reference {
  readonly role: string; // "person" when omitted
  readonly entity: Id;
}

// ---------- Transactions ----------

export type Status = "none" | "cleared";
export type Occurrence = "occurred" | "planned" | "cancelled";

/** A number written in a breakdown, with its commodity when one is written. */
export interface Figure {
  readonly value: Decimal;
  readonly commodity?: Id;
}

/** Kept as written; Core never computes with it (docs/core/transactions.md, "Breakdowns"). */
export interface Breakdown {
  readonly name: string;
  readonly quantity?: { readonly value: Decimal; readonly unit?: string };
  readonly unitPrice?: Figure;
  readonly total?: Figure;
}

export interface Posting {
  readonly id: Id;
  readonly span?: SourceSpan;
  readonly origin?: PostingData; // absent on generated postings
  readonly transaction: Id;
  readonly account: Id;
  readonly amount: Amount;
  readonly price?: Amount; // total
  readonly cost?: Amount; // total
  readonly status: Status;
  readonly effective: TimeValue; // inherited from the transaction when not written
  readonly tags: readonly Tag[]; // own tags plus the transaction's
  readonly refs: readonly Reference[];
  readonly meta: Metadata;
  readonly breakdown: readonly Breakdown[];
}

export interface Transaction {
  readonly id: Id;
  readonly source: SourcePath;
  readonly span?: SourceSpan;
  readonly origin?: TransactionData; // absent on generated transactions
  readonly effective: TimeValue;
  readonly accounting: TimeValue;
  readonly description?: string;
  readonly occurrence: Occurrence;
  readonly status: Status; // the default of its postings
  readonly primaryTag?: string;
  readonly primaryTarget?: Id;
  readonly tags: readonly Tag[];
  readonly refs: readonly Reference[];
  readonly meta: Metadata;
  readonly payment?: Id; // converted from a group ledger: the actual payment replacing its money
  readonly pays?: Id; // an actual payment: the converted transaction whose money it replaced
  readonly postings: readonly Posting[];
}

export interface Balance {
  readonly source: SourcePath;
  readonly span?: SourceSpan;
  readonly origin?: BalanceData;
  readonly account: Id;
  readonly entity?: Id; // the assertion is limited to this entity's postings
  readonly effective: TimeValue; // the point asserted: one day
  readonly accounting?: TimeValue; // for the transaction a pad generates
  readonly amount: Amount;
  readonly mode: "hard" | "pad";
  readonly pad?: Amount; // written padding on the asserted account
  readonly padPrice?: Amount; // total
  readonly padAccount?: Id;
  readonly meta: Metadata;
}

/** A price record: one unit of `commodity` is worth `unitPrice` of `quote` (docs/core/valuation.md). */
export interface PriceRecord {
  readonly source: SourcePath;
  readonly span?: SourceSpan;
  readonly origin?: PriceRecordData;
  readonly commodity: Id;
  readonly quote: Id;
  readonly unitPrice: Decimal; // positive
  readonly effective: TimeValue; // one day or one moment
  readonly meta: Metadata;
}

/** What checking one Balance found (docs/core/balance.md, "Balance checks"). */
export interface BalanceCheck {
  readonly status: "holds" | "padded" | "mismatch" | "unchecked";
  readonly recorded: Amount;
  readonly padding?: Amount; // only when padded
  readonly difference: Amount;
}

// ---------- Ledger ----------

export interface LedgerSettings {
  readonly timezone: string;
  readonly padAccount?: Id;
  readonly weekStart: Weekday;
  readonly strict: readonly ("account" | "commodity" | "entity")[];
  readonly incomeExpenseRoot?: string;
  readonly decimalMark: NumberFormat["decimalMark"];
  readonly groupMark: NumberFormat["groupMark"];
}
