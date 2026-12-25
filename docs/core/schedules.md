# Schedules

A **schedule** describes a transaction that recurs, such as rent on the 5th of every month: a cycle, and the transaction expected in each **period**. Nothing needs to be written for a period. Before its date, Core gives a **planned transaction** for it, which no balance counts. On its date the period is posted by itself, as a transaction that is not cleared; a transaction written for the period takes its place. A schedule marked `!` posts nothing by itself: its periods wait to be written, and are overdue after their date. This document covers declaring a schedule, its posting template, automatic posting, how a period is fulfilled, skipped or overdue, and `plannedTransactions`. Cycles, their dates, labels and segments are in [cycles.md](cycles.md).

## Features

| Feature | Status |
| --- | --- |
| Schedules | `implemented` |
| Schedule templates | `implemented` |
| Automatic posting | `implemented` |
| Fulfilling a period | `implemented` |
| Writing only what differs | `implemented` |
| Planned transactions | `implemented` |

## Concepts

**Schedule**

| Field | Meaning |
| --- | --- |
| `id` | Its anchor. |
| `source`, `span` | Where it is declared. |
| `cycle` | Its cycle (see [cycles.md](cycles.md), "Concepts"). |
| `automatic` | Whether its periods are posted by themselves (see "Automatic posting"); false when the header is marked `!`. |
| `description`, `refs`, `primaryTag`, `tags` | Given to the transaction of each period, as written on a transaction's header. |
| `primaryTarget` | The ID of the record that defines the primary tag's anchor, as on a transaction. |
| `postings` | The template: the postings of each period's transaction, without an ID, a time or a status (see "Schedule templates"). |
| `changes` | The periods whose template has other amounts, by `override … posting`: each with `first` and `last`, period numbers, `last` absent when there is no end, and the whole template as `postings`. In order, without overlaps; absent when there are none. |
| `meta` | The metadata of the schedule itself; the transactions of its periods do not get it. |

**Period of a schedule**: a period as in [cycles.md](cycles.md), "Concepts", except:

| Field | Meaning |
| --- | --- |
| `date` | The day of the transaction that defines the period, the last one when its time is longer than a day; otherwise the period's `override date`; otherwise its nominal date. |
| `realization` | `fulfilled`, `skipped` or `planned` (see "Fulfilling a period"). |
| `overdue` | Whether the period is `planned` and `at` is after its `date`. A period still to be posted by itself, after today, is never overdue. |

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
- `override <selector> date <date>` moves the selected periods to a day. A period moved to another month keeps its label and accounting time.
- `skip <selector>` leaves periods out that are known in advance not to happen. They keep their numbers and labels. A selector that names a period the cycle does not have is `cycle.unknown-period`, and that `skip` line is ignored.
- `override <selector> posting <account> <amount>` gives the template line on that account another amount in the selected periods, such as a rent increase from January on: `override 2027-01.. posting Expenses:Housing 16000 NTD`. Earlier periods, posted by themselves or not, keep theirs.
  - The rest of the line stays. A template line that omits its amount is filled in again; when every line has an amount, each account that changes takes its own `override` line, and a template that then does not balance is `txn.unbalanced`.
  - When two lines name one account for the same period, the later line in the source wins.
  - An account that no template line, or more than one, is on is `template.unknown-account`, and that `override` line is ignored. A selector that names a period the cycle does not have is `cycle.unknown-period`, as for `skip`. An amount that cannot be read is `parse.invalid-number`, and the schedule is not loaded.
- A new segment changes the dates only. When the accounts change, the schedule ends with `until` and another one with its own anchor begins.

### Schedule templates

Status: `implemented`

- A template line is written as a posting with an account and a constant amount, and may have a price, references, tags, metadata and breakdowns. A schedule has no slots: any slot is `template.unknown-slot`.
- One line at most omits its amount, which is filled in as in [transactions.md](transactions.md), "Filling in an omitted amount".
- The template must balance as a transaction does (see [transactions.md](transactions.md), "Balancing"). One that does not is `txn.unbalanced`, reported once, on the declaration; its periods still get their transactions, with the amounts written. Its amounts are checked for `posting.excess-precision` and `item.fractional` too, and its accounts for `obligation.root-posting` and `obligation.nested`.
- A template line defines no anchor (`parse.syntax`). One anchor given to every period would be defined many times; a period is named by its own anchor instead, such as `rent/2026-11`.
- The accounts, commodities and entities a template names count as used by the declaration (see [ledger.md](ledger.md), "Declarations and strict mode").

### Automatic posting

Status: `implemented`

- Core reads no clock. The time it is, `now`, is given when creating the ledger (see [ledger.md](ledger.md), "API"), and **today** is that time's date in the ledger's time zone (see [time.md](time.md), "Today").
- Each period dated on or before today is **posted by itself**: the ledger's `transactions` hold an `occurred` transaction for it, with the status `none`, made from the template as a planned transaction is. Balances, queries, reports, `pad` and `hard` Balances count it like any other. Its ID is the period anchor, `rent/2026-11`, its `source` and `span` are the schedule's, it has no `origin`, and it carries the tag `#system:schedule` after the schedule's own tags.
- A period is not posted when a `skip` names it, or when any transaction is written with its period anchor, whatever its date or mark. One that does not load, or one of two that define the same period, still keeps the period from being posted: what is wrong with it is reported, and nothing is counted twice. Text that could not be parsed is not a transaction, and keeps nothing from being posted.
- A schedule marked `!`, as in `schedule %power ! "Electricity"`, posts none of its periods.
- Without `now`, no period is posted, and every period not written is `planned`.
- The result therefore depends on the day: the same files give other balances tomorrow. A platform that stays open loads the ledger again when the day changes.
- Nothing is written to the files. A period that was posted by itself follows its schedule: changing the template's amounts changes the past periods that are not written, too. Writing the transaction of a period in full settles its amounts; for a change from some period on, write `override <period>.. posting` (see "Schedules").
- A schedule whose `from` is in the past posts every period since then. A transaction already written for one of them counts besides it unless it names the period, `%rent/2026-09`.
- Such a transaction is reported, not left out: an `occurred` transaction whose postings have the same accounts and amounts as those of a period posted by itself, dated within seven days of it, is `schedule.possible-duplicate`, a warning on the transaction that names the period. Each transaction and each period are matched at most once, the nearest first. A transaction with its own `%anchor`, or one tagged `#installment:` with the plan the period belongs to, says what it is and is not reported; an anchor such as `%rent-extra` is how to say that a second payment is meant.

### Fulfilling a period

Status: `implemented`

Each period is a period anchor, `<anchor>/<label>` or `<anchor>/n<number>`, as for billing cycles. A transaction whose `%anchor` is the period anchor says what happened to that period.

| The transaction that defines the period | `realization` |
| --- | --- |
| `occurred`, with an effective time up to `at`; written, or posted by itself | `fulfilled` |
| `cancelled` | `skipped` |
| `planned` | `planned`; the transaction's own date and postings stand in place of the template's. On a schedule that posts by itself, this one period then waits to be written |
| None, or an `occurred` one after `at` | `skipped` when a `skip` names the period, otherwise `planned` |

- The transaction counts with its own date, accounts and amounts. They may differ from the template's, and nothing is reported when they do: an electricity bill is never the same twice.
- Its accounting time is the period's month, and an accounting time written on it is `cycle.period-accounting-time`, as on a closing transaction (see [cycles.md](cycles.md), "Closing transactions").
- A period is matched only by its anchor, never by amount or date.
- Two transactions defining one period are `anchor.duplicate`, and neither defines it. A period the cycle does not have is `cycle.unknown-period`; the transaction loads, defining no period.
- An `occurred` transaction defining a period that a `skip` names fulfils it: what happened comes before what was agreed.
- A planned period is overdue from the day after its `date`; there are no days of grace. On a schedule that posts by itself, a period dated after today is not overdue at any `at`, since it will be posted on its date, unless a `planned` transaction is written for it.

### Writing only what differs

Status: `implemented`

The transaction of a period may leave out what is the same as in the template.

| Postings written | Result |
| --- | --- |
| None | The template's lines |
| Complete by themselves: one line omits its amount beside others, or two or more lines balance | The transaction exactly as written; nothing is taken from the template |
| Otherwise, when each is on an account that one template line, and no other written line, is on | Each takes the place of that template line; the other lines are the template's |
| Otherwise | As written, and checked as such, usually `txn.unbalanced` |

- When lines are taken from the template, so are the description, the references, the primary tag and the tags, each only when the transaction writes none of its own.
- A written line replaces the whole template line, with its price, references, tags, metadata and breakdowns. An amount the template line omits is filled in from the lines the transaction ends up with, so a template whose balancing line omits its amount needs only the amount that differs. When every template line has an amount, one changed amount does not balance.
- Lines from the template have no `origin` and no `span`, and take the transaction's status and time. `markStatus` marks the transaction as a whole, and throws when asked to unmark one posting of a cleared transaction that has such lines.
- What is wrong with a line of the template is reported on the declaration only, and so is `txn.unbalanced` when every line is the template's.
- Such a transaction still follows the template: when the template's amounts change, so do the lines taken from it. Write every line to settle a period for good.
- A cancelled transaction without postings takes nothing from the template: its period does not happen. One with postings follows the table, so that cancelling a transaction that writes only what differs is no error.

### Planned transactions

Status: `implemented`

- Planned transactions are worked out when asked for, for the time asked about. They are not among the ledger's `transactions`, so no balance, query, report or check includes them. A period already posted by itself is `fulfilled`, and has none at an `at` on or after its date.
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

Without `now`, `periods(ledger, { cycle: "rent", range: "2026-09..2027-01", at: "2026-11-20" })`:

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
| `now: "2026-11-20"` given when creating the ledger | November is `fulfilled` by the transaction `rent/2026-11`, not cleared; `balance(ledger)` gives `Expenses:Housing` 45800 NTD; at 2027-01-31, January is `planned` and not overdue |
| `now: "2026-11-20"`, and the header `schedule %rent ! "Rent" @landlord` | As without `now`: November is `planned` and overdue |
| `2026-11-05 # %rent/2026-11 "Waived"` added | November is `skipped`; only January is planned |
| `2026-11-25 ! %rent/2026-11 "Paying late"` with 15500 NTD added | November is `planned`, dated 2026-11-25, 15500 NTD, and not overdue at 2026-11-20 |
| `2026-12-05 * %rent/2026-12 "Paid after all"` added, at 2026-12-31 | December is `fulfilled`, though `skip` names it |
| `skip 2026-08` in the schedule | `cycle.unknown-period`; every period stays |
| `Bank:Checking -14000 NTD` in the template | `txn.unbalanced` once, on the declaration |
| `override 2027-01.. posting Expenses:Housing 16000 NTD` and the same with `Bank:Checking -16000 NTD` | `rent/2027-01` and every later period are 16000 NTD; earlier ones stay 15000 NTD |
| Only the first of those two lines | `txn.unbalanced`, on the declaration |
| `override 2027-01.. posting Assets:Cash 16000 NTD` | `template.unknown-account`; every period stays 15000 NTD |
| `now: "2026-11-20"`, and `2026-11-03 "Rent"` with the template's postings, without an anchor | `schedule.possible-duplicate`: it and `rent/2026-11` both count |

With the schedule `%power` below and `now: "2026-11-21"`, each written transaction gives:

```hueke
schedule %power "Electricity" @TAIPOWER
    from 2026-08-20
    every 1 month
    Expenses:Utilities   1200 NTD
    Bank:Checking
```

| Written | `power/2026-11` |
| --- | --- |
| Nothing | 2026-11-20, not cleared, 1200 NTD |
| `2026-11-20 * %power/2026-11` | 2026-11-20, cleared, "Electricity", `@TAIPOWER`, 1200 NTD |
| The same with the posting `Expenses:Utilities 1320 NTD` | 1320 NTD; `Bank:Checking` gets -1320 NTD |
| The same with `Expenses:Utilities 1320 NTD` and `Assets:Cash` without an amount | Paid in cash: nothing is taken from the template, not even `@TAIPOWER` |
| The same with only `Assets:Cash -1320 NTD` | `txn.unbalanced`: the template has no line on `Assets:Cash` |
| `2026-11-20 ! %power/2026-11` | `planned`, 1200 NTD, and overdue on 2026-11-21 |
| `2026-11-20 # %power/2026-11` | `skipped`; nothing is posted |
