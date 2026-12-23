# Cycles and billing statements

A **cycle** is a sequence of dates, one per **period**: the 25th of every month, every other Monday. A cycle produces nothing by itself; records that recur use it. The first is the **billing cycle** of an account, such as a credit card: each period is one **statement**, which closes on a date, covers the postings since the previous one, and is due some days later. A **closing transaction** records the actual closing of a period, and other records name a period by its **period anchor**, such as `card/2026-10`. This document covers cycles, their periods and segments, overrides, billing cycles, closing transactions, statement ranges, due dates, the status of each statement, paying a given statement, and `periods` and `periodRange`. Schedules and installment plans use the same cycles (see [schedules.md](schedules.md) and [installments.md](installments.md)). Per-period rules will too; their syntax is reserved (see [diagnostics.md](diagnostics.md), "Unsupported syntax").

## Features

| Feature | Status |
| --- | --- |
| Cycles | `implemented` |
| Segments | `implemented` |
| Overrides | `implemented` |
| Billing cycles | `implemented` |
| Closing transactions | `implemented` |
| Statement ranges | `implemented` |
| Due dates | `implemented` |
| Statement status | `implemented` |
| Paying a given statement | `implemented` |

## Concepts

**Cycle**

| Field | Meaning |
| --- | --- |
| `segments` | One or more segments, each a start (`from`) and a step (`every`, a whole number and a unit: `day`, `week`, `month`, `quarter` or `year`). A later segment takes over from the earlier one at its `from` (see "Segments"). |
| `count` | The number of periods of the whole cycle, if written. |
| `until` | The last nominal date a period may fall on, if written. |
| `overrides` | Changes agreed in advance for some periods: a period selector, a parameter and its value (see "Overrides"). |
| `skips` | The periods a schedule leaves out, when it writes `skip` (see [schedules.md](schedules.md), "Schedules"). |

A cycle with neither `count` nor `until` has no end.

**Period**

| Field | Meaning |
| --- | --- |
| `cycle` | The anchor of the record the cycle belongs to; for a billing cycle, the account's anchor. |
| `n` | The period number, from 1. |
| `label` | The period label, such as `2026-10`, or `2026-10/2` for the second period of a month (see "Cycles"). |
| `nominal` | The date the cycle gives the period, before any override or record. |
| `date` | The period's actual date: for a billing cycle, the actual closing date (see "Statement ranges"). |
| `realization` | `fulfilled` when an `occurred` transaction defines the period; `planned` otherwise. A schedule's or an installment plan's period may also be `skipped` (see [schedules.md](schedules.md), "Fulfilling a period"). |
| `transaction` | The ID of the `occurred` transaction that defines the period; absent when there is none. For a schedule or an installment plan, a planned or cancelled one too. |
| `overdue` | Only for a schedule or an installment plan: whether the period has not happened by its date. |

**Billing cycle** (an account's `statement`)

| Field | Meaning |
| --- | --- |
| `cycle` | The cycle; each period is one statement, and its date is the closing date. |
| `due` | When a statement is due: a number of days after the closing date, or a day of the month after it. Absent when not written: statements then have no due date and are never overdue. |

**Statement**: one period of a billing cycle, in one commodity, as the reconciliation view shows it (see [balance.md](balance.md), "Statements in the reconciliation view"). It has no record of its own: its range, amount and progress are derived from the cycle, the closing transaction, the account's postings and its Balances.

| Field | Meaning |
| --- | --- |
| `period` | The period. |
| `due` | The due date; absent when the billing cycle has no `due`. |
| `checked` | Whether a Balance at the closing date holds (see "Statement status"). |
| `progress` | `original`, the statement amount, made positive; `repaid`, what has been paid against it; `remaining`, `original − repaid`, never below zero; `settled`. Absent before the closing date (see "Statement status"). |
| `overdue` | Whether the due date has passed and the statement is not settled. |

## Behavior

### Cycles

Status: `implemented`

- A cycle is written with `from` and `every`, and optionally `count`, `until` and `override` (see [../dsl/records.md](../dsl/records.md), "Billing cycles").
- **Dates.** With a step of n units, period k of a segment falls on its `from` plus (k − 1) × n units. For months, quarters and years, a day that the month does not have is the last day of that month: from 2026-01-31 every month gives 2026-01-31, 2026-02-28, 2026-03-31. Every date is counted from `from`, so dates never drift.
- **Labels.** A period's label is the month of its nominal date, whatever the unit of its step: `2026-11`. When several periods have their nominal dates in one month, the first has the month alone, and each later one adds `/` and its place in the month: `2026-11`, `2026-11/2`, `2026-11/3`. The month alone always names the first, however many follow it. `2026-11/1` names the first too; its label is `2026-11`.
- A period's accounting time is the month of its nominal date, such as `2026-11`, for every period of that month.
- Overrides and closing transactions move a period's date, never its label, so two periods never share a label.
- **Numbers.** Periods are numbered from 1 across the whole cycle, segments included. A number changes when a period before it is added or removed, such as by another `from`; a label changes only when that happens in the same month. Records are therefore better written with labels.
- **End.** `count` is the number of periods of the whole cycle. `until` keeps the periods whose nominal date is on or before the end of `until`. With both, the cycle ends at whichever comes first. Every cycle ends by 9998-12-31, the last date Core reads in a ledger: a period number or label past it names no period.
- A cycle is a list of dates, not a record: it has no ID, and only the record it belongs to does. A cycle without an end is only listed up to the point asked for (see "API").
- A cycle without `from`, or a segment without `every`, is `cycle.incomplete`. The record that writes it has no cycle and no periods. An `every` before the first `from`, or a second `every` in one segment, is `parse.syntax` (see [../dsl/records.md](../dsl/records.md), "Billing cycles").

### Segments

Status: `implemented`

A lasting change, such as a card that closes on the 27th from July on, starts a new segment with another `from`.

- Each `from` starts a segment, and the `every` after it belongs to it. Segments are sorted by `from`, whatever order they are written in; of two with the same `from`, the one written later comes later.
- A segment has the periods whose nominal dates are before the next segment's `from`.
- When the next segment's step has the same unit, it also replaces the period in the same day, week, month, quarter or year as its `from`: the earlier segment has no period there. With `from 2026-01-25` and `from 2026-07-27`, both every month, July has one period, on 2026-07-27, and June's is 2026-06-25. Weeks follow the ledger's `week-start` (see [time.md](time.md), "Weeks").
- With different units, nothing more is replaced. Every month from 2026-01-25, then every week from 2026-03-04, gives 2026-01-25, 2026-02-25, 2026-03-04, 2026-03-11. Every week from 2026-03-02, then every month from 2026-03-25, gives 2026-03-16, 2026-03-23, 2026-03-25, 2026-04-25 at the change.
- Nominal dates therefore always go forward, from one segment to the next as well.
- A segment left with no period at all, because a later segment replaces all of it or the cycle ends before it, is `cycle.empty-segment`, a warning; the cycle is computed as written. It usually means a wrong `from`.
- Numbering goes on across segments: in the example above, the July period is number 7.

### Overrides

Status: `implemented`

An override is a change agreed in advance for some periods, written on the cycle. What actually happened is written as a record instead (see "Closing transactions").

- `override <selector> <parameter> <value>` sets one parameter for the selected periods; several parameters take several lines. A billing cycle takes the parameters `close`, a date, and `due`, written as the statement's `due` (see "Due dates").
- A selector is a label (`2026-10`, `2026-10/2`), a period number (`n10`), or a range of two labels or two numbers joined by `..` (`2026-01..2026-03`, `2026-10/2..2026-10/4`, `n1..n3`), both ends included. A label names one period at either end of a range too: `2026-10..2026-11` ends with the first period of November, not the last. A range mixing the two, such as `2026-01..n3`, is `parse.syntax`.
- A selector that names any period the cycle does not have, such as `n10..n20` in a cycle of 12, is `cycle.unknown-period`; the whole override line is skipped. So is a range whose end comes before its start, such as `n3..n1`.
- An `override close` outside the bounds of a closing transaction (see "Closing transactions") is `statement.close-out-of-range`, reported on the override line, and that line is skipped.
- When the selected periods of two override lines overlap on one parameter, the later line in the source wins for those periods.
- Order of precedence: a record over an override, and an override over the cycle's own rule. When an `occurred` closing transaction whose date is used and an `override close` give one period different closing dates, `cycle.override-conflict` is reported, a warning, and the transaction's date is used. The same date is no conflict, and neither is a `planned` or `cancelled` closing transaction, or one that is `statement.close-out-of-range`, since its date is not used.

### Billing cycles

Status: `implemented`

- An account gets a billing cycle with `statement`, written under the account's declaration with the cycle's properties and `due` (see [../dsl/records.md](../dsl/records.md), "Billing cycles").
- An account with a billing cycle must have an anchor (`account Liabilities:CreditCard %card`), because periods are named after it. Without one, it is `statement.missing-anchor`: the account loads, without a billing cycle.
- Each period is a **period anchor** `<anchor>/<label>`, such as `card/2026-10` or `card/2026-10/2`, or `<anchor>/n<number>`, such as `card/n10`; a label and a number may name the same period. The label is the canonical form (see [../dsl/formatting.md](../dsl/formatting.md)).
- An anchor is a billing cycle's when an account declaration that takes effect writes both that anchor and `statement`, whether or not the cycle loads: with `cycle.incomplete`, `%card/2026-10` is `cycle.unknown-period`, not reserved syntax. This is known from the declarations as written, before records are normalized.
- A billing cycle belongs to its account only, not to its sub-accounts; postings of sub-accounts count, as they do in the reconciliation view.

### Closing transactions

Status: `implemented`

A statement closes with a **closing transaction**: an ordinary transaction whose `%anchor` is the period anchor, dated with the actual closing date on the statement. It usually has no postings, and a `document` metadata naming the statement file; fees and interest on the statement may be recorded on it. The statement amount is checked with a separate Balance on the same date.

- The transaction defines the period, and its anchor. When it is `occurred`, the period is `fulfilled`, and it is the period's `transaction`. A `planned` or `cancelled` transaction defines the anchor but does not fulfil the period.
- Its ID is the period anchor with the label, `card/2026-10`, however the anchor is written: `%card/n10` and `%card/2026-10/1` give the same ID (see [ledger.md](ledger.md), "IDs").
- Its accounting time is the period's, the month of the nominal date (see "Cycles"). A closing transaction that writes an accounting time (`2026-10-25=2026-11`) is `cycle.period-accounting-time`; its accounting time is still the period's.
- Two transactions defining one period are `anchor.duplicate`, and neither defines it (see [anchors.md](anchors.md), "Anchors").
- A period anchor naming a period the cycle does not have, such as one before `from` or after the last period, is `cycle.unknown-period`; the transaction loads, defining no period.
- A period on an anchor that is not that of a billing cycle, a schedule or an installment plan stays reserved until per-period rules are supported (see [diagnostics.md](diagnostics.md), "Unsupported syntax").
- A closing transaction dated before the previous period's actual closing date, or after the next period's nominal closing date (before any override), is `statement.close-out-of-range`. It usually means a wrong label. The transaction loads and still fulfils the period, but its date is not used as the closing date (see "Statement ranges").

### Statement ranges

Status: `implemented`

- A period's **actual closing date** is, in this order: the local date of the effective time of its `occurred` closing transaction, unless that is `statement.close-out-of-range`; the period's `override close`; its nominal date. It is the period's `date`.
- A delayed closing, such as one moved past a holiday, needs no override: the closing transaction is written on the actual date.
- A statement covers the account's postings whose effective time has a local date after the previous period's actual closing date, up to and including its own: `(previous date, date]`. The first period starts at the beginning of the ledger.
- Only `occurred` postings count, on the effective axis, as in the reconciliation view.
- A purchase in another time zone falls on its own local date, whatever the ledger's zone: one at 2026-10-26T00:30 in Tokyo, 2026-10-25T23:30 in Taipei, is on 2026-10-26, after a closing on 2026-10-25 (see [time.md](time.md), "Comparing times").

### Due dates

Status: `implemented`

- `due +<n> days` sets the due date n days after the actual closing date.
- `due next-month <day>` sets it on that day of the month after the closing date's month; a day the month does not have is its last day.
- `override <selector> due …` changes it for some periods.
- The due date follows the actual closing date: a statement closed two days late is due two days later.

### Statement status

Status: `implemented`

The status of a statement is four separate things, all judged at the point `at` given to the API (see "API"). Only records up to `at` count.

| Part | Rule |
| --- | --- |
| Realization | `fulfilled` when an `occurred` closing transaction on or before `at` defines the period; otherwise `planned`, including a period not closed yet |
| Checked | A Balance on the account, in the statement's commodity, at the actual closing date, whose check is `holds` or `padded` (see [balance.md](balance.md), "Balance checks") |
| Settled | `remaining` is zero, within the tolerance of Balances; whether it is checked does not matter |
| Overdue | `at` is after the due date and the statement is not settled |

- **Statement amount.** `original` is the account's balance at the end of the actual closing date, in the statement's commodity, negated: what is owed is a balance below zero, as on a liability. When the balance is zero or above, `original` is 0.
- **Paid.** `repaid` is the sum of the account's postings after the actual closing date and up to `at` that bring the balance up, made positive: payments, refunds, rewards and balances moved to installments all count.
- The statement amount is the running balance, so it already holds what earlier statements left unpaid. A payment counts towards every statement closed before it; what is overpaid shows in the next statement amount, so `remaining` never goes below zero.
- A posting tagged with a statement counts as above, except towards statements before the one it names (see "Paying a given statement").
- Before `at` reaches the actual closing date, a statement has no `progress`, and is neither settled nor overdue.
- A statement is not overdue only because it was once late; a late fee is an ordinary posting. A minimum payment does not change any of these rules.
- Each commodity of the account is a statement of its own, as in the reconciliation view; amounts are never converted.

### Paying a given statement

Status: `implemented`

- `#statement:<period anchor>`, such as `#statement:card/2026-10`, on a transaction or one of its postings, says which statement a payment is for. On a transaction, it is a tag of each of its postings.
- A tagged posting on the account counts like any other payment (see "Statement status"), except towards statements before the one it names. A payment made before the named statement closes is in that statement's amount already, so it counts for no statement.
- The anchor must name a period of a billing cycle. An anchor that names no billing cycle is `tag.wrong-target`, and one that names a period the cycle does not have is `cycle.unknown-period`; the tag is skipped either way (see [anchors.md](anchors.md), "Scopes").

## API

- `periods(ledger, { cycle, at, range? })` returns the periods of a cycle, by `n`. `cycle` is the anchor of the record the cycle belongs to, such as an account's anchor, a schedule's or an installment plan's (see [schedules.md](schedules.md), "API"); `at` is the point at which periods are judged, a query time (see [time.md](time.md), "Times given to the API"), and is required; only records up to `at` count, except that for a schedule a planned or cancelled transaction counts whatever its date. With `range`, a query time, the periods whose month, that of their label, overlaps it are returned; without it, the periods whose range starts on or before `at`: every period closed before `at`, and the one after them, open at `at` or closing on it. The first period starts at the beginning of the ledger, so it is always among them. A cycle without an end is listed only that far. It throws before initialization, when `at` or `range` is rejected, and when `cycle` names no record with a cycle.
- `periodRange(ledger, { anchor, at })` returns the range a period anchor covers, judged at `at` as `periods` judges it, so it is the range `reconcile` uses: for a billing cycle, the axis `effective` and the statement's range as `after` and `until`, local dates, `after` absent for the first period. A query lists the statement's postings with `axis("effective")` and `within` the days from the day after `after` to `until`, or `until(until)` for the first period. The anchor is written as a period anchor, with a label or a number. It throws before initialization, when `at` is rejected, and when the anchor names no period.
- A billing cycle's statements, with their progress and due dates, come from `reconcile` (see [balance.md](balance.md), "API").

## Examples

The examples in this document also load this declaration:

```hueke
account Liabilities:CreditCard %card
    primary NTD
    statement
        from 2026-01-25
        every 1 month
        due +16 days
```

**Periods**

| Ledger text added | Result |
| --- | --- |
| None | `periods(ledger, { cycle: "card", at: "2026-11-12" })` returns periods 1 to 11: n 10 has label `2026-10`, nominal 2026-10-25, date 2026-10-25, `planned`; n 11 has label `2026-11`, nominal 2026-11-25 |
| `override 2027-01 close 2027-02-02` in the statement | With `at` 2027-02-28: the January 2027 period has date 2027-02-02, label `2027-01`, and is due 2027-02-18 |
| `from 2026-07-27` and `every 1 month` added after the first segment | June's period is 2026-06-25, n 6; July's is 2026-07-27, n 7 |
| `from 2026-03-04` and `every 1 week` added after the first segment | With `at` 2026-03-12: `2026-01` 2026-01-25, n 1; `2026-02` 2026-02-25, n 2; `2026-03` 2026-03-04, n 3; `2026-03/2` 2026-03-11, n 4; `2026-03/3` 2026-03-18, n 5, not closed yet |
| `every 1 quarter` instead | With `at` 2026-05-01: `2026-01` 2026-01-25, n 1; `2026-04` 2026-04-25, n 2; `2026-07` 2026-07-25, n 3, not closed yet |
| `from 2026-07-27` without `every` | `cycle.incomplete`; the account has no billing cycle |
| `count 12` | With `at` 2027-06-30: periods 1 to 12, the last in December 2026 |
| `from 2026-01-31` instead | 2026-01-31, 2026-02-28, 2026-03-31 |

**A statement, its payment and its status**

```hueke
2026-10-03 "Bookstore"
    Expenses:Other            500 NTD
    Liabilities:CreditCard   -500 NTD

2026-10-12 * "Supermarket"
    Expenses:Groceries        2700 NTD
    Liabilities:CreditCard   -2700 NTD

2026-10-25 %card/2026-10 "October statement"
    ;; document: statements/card-2026-10.pdf

2026-10-25 balance Liabilities:CreditCard -3200 NTD

2026-11-05 * "Card payment"
    Liabilities:CreditCard    2000 NTD
    Bank:Checking            -2000 NTD

2026-11-20 "Dinner"
    Expenses:Food             800 NTD
    Liabilities:CreditCard   -800 NTD
```

No diagnostics. The October statement covers 2026-09-26 to 2026-10-25, is due 2026-11-10, and is checked by the Balance.

| `at` | October statement | November statement |
| --- | --- | --- |
| `2026-10-20` | `planned`; no progress | Not listed: its range starts on 2026-10-26 |
| `2026-11-05` | `fulfilled`; original 3200, repaid 2000, remaining 1200; not overdue | `planned`; no progress |
| `2026-11-12` | The same, overdue | `planned`; no progress |
| `2026-11-30` | The same, overdue | `planned`, closing date 2026-11-25 (nominal); original 2000 (the 800 dinner and the 1200 left from October), repaid 0, remaining 2000; not overdue until after 2026-12-11 |

`periodRange(ledger, { anchor: "card/2026-11", at: "2026-11-30" })` gives the axis `effective`, `after` 2026-10-25 and `until` 2026-11-25: a query `within("2026-10-26..2026-11-25")`.

| Change | Result |
| --- | --- |
| The payment tagged `#statement:card/2026-10` | The same rows. Tagged `#statement:card/2026-11` instead, it does not count for October: at `2026-11-12`, October's repaid is 0 and remaining 3200. November's amount, its balance at closing, already includes it |
| A second payment, `2026-11-26 * "Card payment"` of 1200 NTD tagged `#statement:card/2026-10`, at `2026-11-30` | October: repaid 3200, settled. November: repaid 1200, remaining 800: November's amount holds October's 1200 |
| The closing transaction dated 2026-12-01 | `statement.close-out-of-range`: after November's nominal closing date. October's closing date is 2026-10-25 (nominal); October is `planned` at `at` before 2026-12-01, and `fulfilled` from then on |
| The closing transaction written `2026-10-25=2026-11 %card/2026-10` | `cycle.period-accounting-time`; its accounting time is `2026-10` |
| A second `2026-10-26 %card/2026-10` | `anchor.duplicate` on it; October is `planned`, closing date 2026-10-25 (nominal) |
| `2026-10-25 %card/2025-12` | `cycle.unknown-period`: the cycle starts in January 2026; the transaction loads |
| The account declared without `%card` | `statement.missing-anchor`; `%card/2026-10` is reserved syntax, and the transaction is not loaded |
| A purchase `2026-10-26T00:30[Asia/Tokyo]` of 300 NTD | In the November statement: its local date is 2026-10-26, though it is 2026-10-25 in Taipei. October is unchanged |
