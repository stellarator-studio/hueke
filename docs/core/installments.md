# Installments

An **installment plan** describes a debt repaid in a fixed number of **periods**: a phone paid in 12 months, a statement turned into installments, a loan. It holds the principal, the number of periods, the calculation method and a posting template. From these Core works out each period's principal, interest and fee, and gives a transaction for every period: **planned** before its date, and posted by itself on it. What is still owed comes from the postings, not from the plan. This document covers declaring a plan, its dates, its amounts, what happens to each period, progress and `installments`. Cycles are in [cycles.md](cycles.md); planned transactions and what becomes of a period are as for [schedules](schedules.md).

## Features

| Feature | Status |
| --- | --- |
| Installment plans | `implemented` |
| Dates of the periods | `implemented` |
| Amounts of the periods | `implemented` |
| Periods and their transactions | `implemented` |
| Progress of a plan | `implemented` |

## Concepts

**Installment plan**

| Field | Meaning |
| --- | --- |
| `id` | Its anchor. |
| `source`, `span` | Where it is declared. |
| `principal` | The amount repaid over all periods, without interest and fees. |
| `count` | The number of periods. |
| `method` | `zero-rate` or `amortized`. |
| `rate`, `periodicRate` | The annual rate, 0.12 for 12%, and how a period's rate comes from it. Only with `amortized`. |
| `rounding`, `absorb` | How amounts are rounded, and which period takes the difference. |
| `fee` | The fixed fee of each period; absent when not written or zero. |
| `cycle` | Its own cycle; absent when it follows another. |
| `follows` | The billing cycle it follows: the account's `anchor`, the date it starts `from`, and `first`, the number of the statement that is period 1. |
| `liability` | The account of the template line whose slot is `amount`: what is still owed is there. |
| `automatic`, `description`, `refs`, `primaryTag`, `primaryTarget`, `tags`, `meta` | As on a schedule (see [schedules.md](schedules.md), "Concepts"). |
| `periods` | Every period as planned: `n`, `label`, `nominal`, `date` when overridden, `skipped`, `rate` with `amortized`, `amount` (its principal), `interest`, `fee`, and `postings`, the template with these figures in place of its slots. |

**Slot**: a word that stands for a period's figure on a template line: `amount` (the principal of the period), `interest` or `fee`, each optionally with `-` before it.

## Behavior

### Installment plans

Status: `implemented`

- A plan is declared in the root module with its anchor (see [../dsl/records.md](../dsl/records.md), "Installments"). `principal`, `count`, `method` and a cycle are required. `amortized` also requires `rate`.
- A plan that cannot be read or dated is not loaded: it has no periods and no progress. Its anchor still names a plan as written, so `%phone/n1` is not reserved syntax, and it is `cycle.unknown-period` only when the plan cannot be dated; and `#installment:phone` is kept, without a target.
- A plan in an included module is `module.ignored-declaration`; one in a group ledger is `module.forbidden-record`.
- Exactly one template line holds the slot `amount`, without `-`: its account is `liability`. When interest is not zero, a line must hold `interest`; when a fee is not zero, a line must hold `fee`. Otherwise `template.missing-slot`, and the plan is not loaded. A line that holds `interest` or `fee` is left out of a period in which that figure is zero.
- One line at most omits its amount, usually the account paid from. It is filled in from the others. A period that does not balance is `txn.unbalanced`, reported once for the plan.
- What the template names counts as used, and its written amounts are checked, as on a schedule. So are the amounts of its properties, `principal`, `fee` and `override`: they are kept as written, and one with too many decimal places is `posting.excess-precision`, or `item.fractional`.
- The declaration has no effect on any balance. The debt itself is a transaction the user writes: the purchase, with a posting on `liability`.

### Dates of the periods

Status: `implemented`

- With `from` and `every`, the periods are those of its own cycle, and period 1 is on `from`.
- With `follows <anchor>`, the periods are statements of that account's billing cycle, and a period is dated on the statement's actual closing date. Period 1 is the first statement that closes after the day the plan starts; one that closes on that day is not counted.
- The plan starts on the day of the purchase: the date of the earliest posting on `liability` that carries `#installment:<id>`, itself or from its transaction. A cancelled transaction does not count; a planned one does, and so does one that is not loaded because of its amounts. Write `from <date>` with `follows` to start from another day. Without either, `installment.unknown-start` is reported and the plan is not loaded.
- Which statement is period 1 is decided from the billing cycle and its `override close` lines, not from closing transactions, so the numbers do not change when a statement closes a day early or late.
- When the billing cycle changes its closing day, the number of periods stays the same and the dates follow.
- `follows` naming no billing cycle, or an anchor defined more than once, is `installment.unknown-cycle`; a billing cycle that ends before the last period is `installment.too-few-periods`, and so is an own cycle that does. The plan is not loaded.
- `override <selector> date <date>` moves periods, and `skip <selector>` leaves them out, as on a schedule. Skipping a period changes no other period's amounts.

### Amounts of the periods

Status: `implemented`

Every amount is rounded to the precision of the principal's commodity with `rounding`: `half-up` (default), `half-even` or `down`.

- **`zero-rate`**: each period's principal is `principal ÷ count`.
- **`amortized`**: every period pays the same total. With the period rate r, P the principal and n the number of periods, the total is `P × r ÷ (1 − (1 + r)^−n)`, rounded. A period's interest is the principal left before it × r, rounded; its principal is the total − the interest. A rate of 0 is the same as `zero-rate`.
- The period rate is the annual rate ÷ 12 with `periodic-rate nominal` (default), and `(1 + rate)^(1/12) − 1` with `effective`, whatever the step of the cycle.
- **A change of rate**: `override <selector> rate <percent>` gives the selected periods another annual rate, only with `amortized`. Wherever the rate changes from one period to the next, the principal left is spread anew over the periods left, so that these pay the same total again. For a rate that changes for good, the selector runs to the last period.
- **The difference left by rounding** goes to one period's principal, so that all periods add up to `principal`: the last with `absorb last` (default), the first with `absorb first`. Only that period's principal changes: with `amortized`, the interest of every period stays as worked out before the difference is given out.
- `fee` is added to every period. It is not part of the principal.
- `override <selector> amount <amount>`, `interest <amount>` and `fee <amount>` replace that figure for the selected periods, in the commodity of the principal. Other periods keep the figures they would have, except the absorbing one, which still takes the difference unless its own `amount` is overridden.
- `installment.invalid-amount` is reported and the plan is not loaded when the principal is not positive, a figure is negative or in another commodity, or a period would have a principal below zero. A percentage has no sign: `rate -3%` is `parse.syntax`.
- `first-period`, whether interest of the first period is by days, is reserved (see [diagnostics.md](diagnostics.md), "Unsupported syntax"): every plan counts a whole period. `override <selector> interest <amount>` writes such an interest directly.

### Periods and their transactions

Status: `implemented`

- A period anchor is written with the number, `%phone/n3`; the label, `%phone/2026-12`, is accepted. The number is the canonical form, since a plan is counted in periods.
- A period is `fulfilled`, `skipped`, `planned` or overdue exactly as on a schedule (see [schedules.md](schedules.md), "Fulfilling a period"). The transaction's own amounts count, and may differ from the plan's.
- A period is posted by itself on its date as on a schedule (see [schedules.md](schedules.md), "Automatic posting"), with its figures in the slots and the tag `#system:installment`; a plan whose header is marked `!` posts none. A period of a plan that follows a billing cycle is dated on the statement's closing date as known today: a closing transaction dated after today does not count yet.
- A period's transaction may write only what differs from the template, as on a schedule (see [schedules.md](schedules.md), "Writing only what differs"). The template lines are those of that period: the slots hold its figures, and a line for interest or a fee that is zero is left out.
- `plannedTransactions` gives the periods of plans too, with the slots filled in.

### Progress of a plan

Status: `implemented`

- The postings of a plan are the occurred postings on `liability` that carry `#installment:<id>`, or that belong to a transaction that defines one of its periods. The second need no tag; writing it changes nothing. A transaction naming a period the plan does not have defines none.
- Only postings in the commodity of the principal count.
- `original` is the total of the postings that add to the debt; `repaid`, of those that reduce it, whether by a period, an early repayment or a refund; `remaining` is `original − repaid`; `settled` when nothing remains within the tolerance of Balance assertions. A plan whose debt is not written yet is not settled.
- The debt written and `principal` should agree: when `original`, over the whole ledger, is not zero and differs from `principal`, `installment.principal-mismatch` is reported.
- `#installment:` naming anything but a plan is `tag.wrong-target`; a plan that is written but not loaded is still a plan.
- **Paying off early**: write the repayment with `#installment:<id>` and `skip` the periods that will not happen; otherwise they are still posted on their dates.

## API

- `installments(ledger, { at, installments?, all? })` returns one row per plan, in the order declared, judged at `at`, a query time (see [time.md](time.md), "Times given to the API"): `installment`, `original`, `repaid`, `remaining`, `settled`, `fulfilled` (the number of fulfilled periods), `count`, and `periods`. Each of `periods` is a period (see [cycles.md](cycles.md), "Concepts") with its `rate`, `amount`, `interest` and `fee` in the plan. `installments` keeps those anchors only. Settled plans are left out unless `all` is true or they are named. It throws before initialization, when `at` is rejected, and when an anchor names no plan.
- `periods` and `plannedTransactions` take a plan's anchor as they take a schedule's (see [schedules.md](schedules.md), "API").

## Examples

A phone bought on a card in 12 periods, each posted to the card on its closing day (the 25th):

```hueke
2026-10-12 * "Phone, 12 installments"
    Assets:Equipment             36000 NTD
    Liabilities:Installments    -36000 NTD  #installment:phone

installment %phone "Phone"
    principal 36000 NTD
    count 12
    method zero-rate
    follows card
    Liabilities:Installments     amount
    Liabilities:CreditCard

2026-10-25 * %phone/n1 "Phone, period 1"
    Liabilities:Installments      3000 NTD
    Liabilities:CreditCard       -3000 NTD
```

| Call or change | Result |
| --- | --- |
| `installments(ledger, { at: "2026-10-25" })` | `phone`: original 36000, repaid 3000, remaining 33000, 1 of 12 |
| `plannedTransactions(ledger, { range: "2026-11", at: "2026-10-25" })` | `phone/n2` on 2026-11-25, 3000 NTD from `Liabilities:CreditCard` to `Liabilities:Installments` |
| `now: "2026-12-01"` given when creating the ledger | `phone/n2` is posted on 2026-11-25, not cleared: repaid 6000, 2 of 12 |
| `override 2027-01 close 2027-02-02` on the card | Period 4 is on 2027-02-02; still 12 periods |
| 27000 NTD repaid on 2027-01-15 after period 3, tagged `#installment:phone`, and `skip n4..n12` | Settled; nothing more is planned |

The plan has no `from`: it starts on 2026-10-12, the day of the purchase. Bought on 2026-10-25, a closing day, its period 1 would be on 2026-11-25.

10000 NTD in 3 periods, `zero-rate`: 3333, 3333, 3334; with `absorb first`: 3334, 3333, 3333.

12000 NTD in 12 periods, `amortized`, `rate 12%`: 1066 a period.

| Period | Interest | Principal | Total | Left |
| --- | --- | --- | --- | --- |
| 1 | 120 | 946 | 1066 | 11054 |
| 2 | 111 | 955 | 1066 | 10099 |
| 3 | 101 | 965 | 1066 | 9134 |
| 11 | 21 | 1045 | 1066 | 1059 |
| 12 | 11 | 1059 | 1070 | 0 |
| All | 796 | 12000 | 12796 | |

With `absorb first`, period 1 is 950 of principal and 1070 in all, and period 12 is 1055 and 1066; the interest is the same.

The same loan with `override n7..n12 rate 6%`: periods 1 to 6 pay 1066 as above and leave 6181, which is spread over 6 periods at 0.5%: 1048 a period.

| Period | Interest | Principal | Total | Left |
| --- | --- | --- | --- | --- |
| 7 | 31 | 1017 | 1048 | 5164 |
| 8 | 26 | 1022 | 1048 | 4142 |
| 11 | 10 | 1038 | 1048 | 1045 |
| 12 | 5 | 1045 | 1050 | 0 |
| 1 to 12 | 686 | 12000 | 12686 | |
