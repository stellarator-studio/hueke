# Schedules

A **schedule** describes a transaction that recurs, such as rent on the 5th of every month: a cycle, and the transaction expected in each **period**. Nothing is written for a period until it happens. Until then Core gives a **planned transaction** for it, which no balance counts; the transaction that records what happened names the period and takes its place. This document covers declaring a schedule, its posting template, how a period is fulfilled, skipped or overdue, and `plannedTransactions`. Cycles, their dates, labels and segments are in [cycles.md](cycles.md).

## Features

| Feature | Status |
| --- | --- |
| Schedules | `implemented` |
| Schedule templates | `implemented` |
| Fulfilling a period | `implemented` |
| Planned transactions | `implemented` |

## Concepts

**Schedule**

| Field | Meaning |
| --- | --- |
| `id` | Its anchor. |
| `source`, `span` | Where it is declared. |
| `cycle` | Its cycle (see [cycles.md](cycles.md), "Concepts"). |
| `description`, `refs`, `primaryTag`, `tags` | Given to each planned transaction, as written on a transaction's header. |
| `primaryTarget` | The ID of the record that defines the primary tag's anchor, as on a transaction. |
| `postings` | The template: the postings of each planned transaction, without an ID, a time or a status (see "Schedule templates"). |
| `meta` | The metadata of the schedule itself; planned transactions do not get it. |

**Period of a schedule**: a period as in [cycles.md](cycles.md), "Concepts", except:

| Field | Meaning |
| --- | --- |
| `date` | The day of the transaction that defines the period, the last one when its time is longer than a day; otherwise the period's `override date`; otherwise its nominal date. |
| `realization` | `fulfilled`, `skipped` or `planned` (see "Fulfilling a period"). |
| `overdue` | Whether the period is `planned` and `at` is after its `date`. |

**Planned transaction**: a schedule's period that has not happened, as a transaction.

| Field | Meaning |
| --- | --- |
| `period` | The period, with the schedule's anchor as its `cycle`. |
| `transaction` | A transaction with the occurrence `planned`, the period's `date` as its effective time and the period's month as its accounting time. Its ID is the period anchor, `rent/2026-11`, its `source` and `span` are the schedule's, and it has no `origin`. |

## Behavior

### Schedules

Status: `implemented`

- A schedule is declared in the root module with its anchor, its cycle and its template (see [../dsl/records.md](../dsl/records.md), "Schedules"). Its anchor is defined like any other and follows the same rules (see [anchors.md](anchors.md), "Anchors").
- A schedule in an included module is `module.ignored-declaration`; one in a group ledger is `module.forbidden-record`.
- A schedule whose cycle is incomplete (`cycle.incomplete`), whose template cannot be read, such as one with `txn.amount-not-inferable`, or whose anchor is defined more than once is not loaded. Its anchor still names a schedule as written, so `%rent/2026-11` is then not reserved syntax.
- Its cycle takes `from`, `every`, `count`, `until`, `override` and `skip`. Without `count` and `until` it has no end.
- `override <selector> date <date>` moves the selected periods to a day; `date` is the only parameter. A period moved to another month keeps its label and accounting time.
- `skip <selector>` leaves periods out that are known in advance not to happen. They keep their numbers and labels. A selector that names a period the cycle does not have is `cycle.unknown-period`, and that `skip` line is ignored.
- A new segment changes the dates only. When the amount or the accounts change, such as a rent increase, the schedule ends with `until` and another one with its own anchor begins.

### Schedule templates

Status: `implemented`

- A template line is written as a posting with an account and a constant amount, and may have a price, references, tags, metadata and breakdowns. A schedule has no slots: any slot is `template.unknown-slot`.
- One line at most omits its amount, which is filled in as in [transactions.md](transactions.md), "Filling in an omitted amount".
- The template must balance as a transaction does (see [transactions.md](transactions.md), "Balancing"). One that does not is `txn.unbalanced`, reported once, on the declaration; planned transactions are still given, with the amounts written. Its amounts are checked for `posting.excess-precision` and `item.fractional` too.
- A template line defines no anchor (`parse.syntax`). One anchor given to every period would be defined many times; a period is named by its own anchor instead, such as `rent/2026-11`.
- The accounts, commodities and entities a template names count as used by the declaration (see [ledger.md](ledger.md), "Declarations and strict mode").

### Fulfilling a period

Status: `implemented`

Each period is a period anchor, `<anchor>/<label>` or `<anchor>/n<number>`, as for billing cycles. A transaction whose `%anchor` is the period anchor says what happened to that period.

| The transaction that defines the period | `realization` |
| --- | --- |
| `occurred`, with an effective time up to `at` | `fulfilled` |
| `cancelled` | `skipped` |
| `planned` | `planned`; the transaction's own date and postings stand in place of the template's |
| None, or an `occurred` one after `at` | `skipped` when a `skip` names the period, otherwise `planned` |

- The transaction counts with its own date, accounts and amounts. They may differ from the template's, and nothing is reported when they do: an electricity bill is never the same twice.
- Its accounting time is the period's month, and an accounting time written on it is `cycle.period-accounting-time`, as on a closing transaction (see [cycles.md](cycles.md), "Closing transactions").
- A period is matched only by its anchor, never by amount or date.
- Two transactions defining one period are `anchor.duplicate`, and neither defines it. A period the cycle does not have is `cycle.unknown-period`; the transaction loads, defining no period.
- An `occurred` transaction defining a period that a `skip` names fulfils it: what happened comes before what was agreed.
- A planned period is overdue from the day after its `date`; there are no days of grace.

### Planned transactions

Status: `implemented`

- Planned transactions are worked out when asked for, for the time asked about. They are not among the ledger's `transactions`, so no balance, query, report or check includes them.
- There is one for each `planned` period, overdue ones included. `fulfilled` and `skipped` periods have none.
- A transaction written as `planned` in the ledger is an ordinary record: it is listed by a query with `occurrence("planned")`. When it defines a period of a schedule, it is also that period's planned transaction.

## API

- `plannedTransactions(ledger, { range, at, schedules? })` returns the planned transactions whose `date` is in `range`, judged at `at`, both query times (see [time.md](time.md), "Times given to the API"). Installment plans give theirs too (see [installments.md](installments.md)). `schedules`, a list of anchors, keeps those schedules and plans only; an empty list is no list. They are sorted by effective time, then by schedule and then by plan in the order declared, then by period number. It throws before initialization, when a time is rejected, and when an anchor names neither.
- `periods` (see [cycles.md](cycles.md), "API") also takes a schedule's anchor. With `range`, it returns the periods whose month, that of their label, overlaps it; without it, the periods whose `date` is on or before `at`, and the one with the next date after them.
- `periodRange` is for billing cycles only: it throws for a schedule's period.

## Examples

```hueke
schedule %rent "Rent" @landlord
    from 2026-09-05
    every 1 month
    skip 2026-12
    override 2027-01 date 2027-01-08
    Expenses:Housing   15000 NTD
    Bank:Checking     -15000 NTD

2026-09-05 * %rent/2026-09 "September rent"
    Expenses:Housing   15000 NTD
    Bank:Checking     -15000 NTD

2026-10-06 * %rent/2026-10 "October rent, with a repair"
    Expenses:Housing   15800 NTD
    Bank:Checking     -15800 NTD
```

`periods(ledger, { cycle: "rent", range: "2026-09..2027-01", at: "2026-11-20" })`:

| `label` | `date` | `realization` | `overdue` |
| --- | --- | --- | --- |
| `2026-09` | 2026-09-05 | `fulfilled` | false |
| `2026-10` | 2026-10-06 | `fulfilled` | false |
| `2026-11` | 2026-11-05 | `planned` | true |
| `2026-12` | 2026-12-05 | `skipped` | false |
| `2027-01` | 2027-01-08 | `planned` | false |

| Call or change | Result |
| --- | --- |
| `plannedTransactions(ledger, { range: "2026-11..2027-01", at: "2026-11-20" })` | Two: `rent/2026-11` on 2026-11-05, overdue, and `rent/2027-01` on 2027-01-08, each 15000 NTD from `Bank:Checking` to `Expenses:Housing` |
| `balance(ledger)` | `Expenses:Housing` 30800 NTD: planned periods are not counted |
| `2026-11-05 # %rent/2026-11 "Waived"` added | November is `skipped`; only January is planned |
| `2026-11-25 ! %rent/2026-11 "Paying late"` with 15500 NTD added | November is `planned`, dated 2026-11-25, 15500 NTD, and not overdue at 2026-11-20 |
| `2026-12-05 * %rent/2026-12 "Paid after all"` added, at 2026-12-31 | December is `fulfilled`, though `skip` names it |
| `skip 2026-08` in the schedule | `cycle.unknown-period`; every period stays |
| `Bank:Checking -14000 NTD` in the template | `txn.unbalanced` once, on the declaration |
