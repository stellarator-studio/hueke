# Anchors and tags

An **anchor** names a record: it is the record's ID, and other records refer to it by that name. A **tag** puts a record in a group named by an anchor; when a record defines that anchor, the tag also links to it. A **scope**, defined by Core, gives a tag a meaning, such as `refund`. The **primary tag** says what a transaction is mainly about. This document covers anchors and their namespace, how tags resolve, scopes and where they may stand, primary tags, groups, refunds, and looking records up by their IDs.

## Features

| Feature | Status |
| --- | --- |
| Anchors | `implemented` |
| Resolving tags | `implemented` |
| Scopes | `implemented` |
| Scope `rule` | `specified` |
| Scope `shared` | `implemented` |
| Scope `statement` | `implemented` |
| Scoped anchors | `implemented` |
| Primary tags | `implemented` |
| Groups | `implemented` |
| Refunds | `implemented` |
| `refunds` | `implemented` |
| Looking up by ID | `implemented` |

## Concepts

**Anchor**: a name written after `%`, such as `%t_book`. Transactions, postings, accounts, schedules and installment plans may define one; a schedule and a plan must. A rule must define one [specified]. A transaction's, posting's or rule's anchor is its ID (see [ledger.md](ledger.md), "IDs"); an account keeps its full name as its ID and has the anchor besides. Which names are allowed is in [../dsl/lexical.md](../dsl/lexical.md), "Identifiers".

**Scope of an anchor**: `%`, `^` and `#` all write `<scope>:<anchor>`. An anchor is in scope `tag` unless written otherwise; `%tag:x` is `%x`, and the short form is preferred. The only other scope an anchor may be in is `shared`, the namespace of the group ledgers (see "Scoped anchors").

**Key** of an anchor: the text that identifies it, given by `anchorKey` (see [ledger.md](ledger.md), "API"). For scope `tag`, the name, such as `lunch`; in the `shared` namespace, `shared:<name>` or `shared:<name>:<anchor>`.

**Tag**

| Field | Meaning |
| --- | --- |
| `scope` | What the tag means, one of the scopes in "Scopes"; `tag` unless written. |
| `ref` | The anchor it names: its `name`; `scope`, `shared` for an anchor in the `shared` namespace and left out otherwise; in that namespace, `module` when the anchor is a group transaction's: the group ledger's name in this ledger, its shared account's `as` (see [group-ledgers.md](group-ledgers.md)); `period`, the period of a period anchor, as written: for a billing cycle's anchor and in a `statement` tag; reserved otherwise (see [diagnostics.md](diagnostics.md), "Unsupported syntax"). |
| `target` | The ID of the record that defines the anchor; absent when no record does. |

- A tag with a `target` is **anchored**; one without is **plain**. A plain tag is a tag like any other: it is in the record's tags, groups its members, and is filtered, grouped and listed exactly as an anchored one. The only difference is that no record is linked, so a listing of its group has no anchor record first.
- Transactions and postings carry any number of tags. A posting's tags are its own plus its transaction's (see [transactions.md](transactions.md), "Concepts"). Balances carry none.

**Primary tag**: at most one per transaction, written `^name`, or `^shared:<name>`. The transaction's `primaryTag` holds the anchor's key and `primaryTarget` the ID of the record that defines it, when one does.

**Group**: the records that carry a tag, or a primary tag. They are its **members**. The record the anchor names is not a member.

**Refund progress** (one row of `refunds`): one refunded record, measured on one account in one commodity (see "Refunds").

| Field | Meaning |
| --- | --- |
| `target` | The ID of the refunded transaction or posting. |
| `account` | The account measured. |
| `commodity` | The commodity. |
| `original` | The original amount, made positive. |
| `refunded` | The refunded amount, counted in the opposite direction from the original: positive when money came back. When the original net is zero there is no direction, and it is counted as for an income: the net of the refund postings as written. |
| `remaining` | `original − refunded`. Negative when more was refunded than the original. |
| `full` | Whether `remaining` is zero, within the tolerance of [balance.md](balance.md), "Balance assertions". |
| `exceeds` | Whether the refunded amount exceeds the original amount by more than that tolerance, the condition of `refund.exceeds`. Never when the original amount is zero. |
| `refunds` | The IDs of the `occurred` refund transactions that name the target, in transaction order. |

## Behavior

### Anchors

Status: `implemented`

- Anchors share one namespace across the whole ledger: those of transactions and postings in the root module and in every included module, and those of schedules, of installment plans and of the account declarations that take effect (see [ledger.md](ledger.md), "Declarations and strict mode"). Rules' anchors share it too [specified]. A group ledger has a namespace of its own; in the ledger that refers to it, its transactions' anchors are under `shared:<name>:`, as in `#shared:tokyo-trip:hotel` (see "Scoped anchors" and [group-ledgers.md](group-ledgers.md), "Actual payments").
- An anchor is defined at most once. When it is defined more than once, each definition after the first in source order is `anchor.duplicate`, naming the first as `<module>:<line>`. **None** of the definitions defines the anchor: each transaction or posting takes the ID it would have without one, an account has no anchor, a schedule or a plan is not loaded, and tags naming it are plain. An anchor that two cycles write names the periods of neither: such a period is `cycle.unknown-period`. So the result does not depend on which definition comes first.
- Anchors are compared by their keys, case included: `shared:tokyo-trip` and `tokyo-trip` are different anchors.
- A transaction dropped while loading, such as one with `txn.amount-not-inferable` or with syntax reported as `syntax.unsupported`, still defines its anchors and those of its postings, so they count toward `anchor.duplicate` and serve as IDs (see [ledger.md](ledger.md), "IDs"). No record is linked, though: tags naming such an anchor are plain, and a tag whose scope needs a record, such as `#refund:<anchor>`, is `tag.wrong-target`. A block that could not be parsed defines nothing.
- An anchor whose name breaks the rules for anchors, such as `%lunch.1005` or `#refund:lunch.1005`, is `anchor.invalid-name`, reported by the parser, and the block is not loaded (see [../dsl/lexical.md](../dsl/lexical.md), "Identifiers").
- An anchor followed by a period, such as `%card/2026-10`, names a period of a cycle. When the anchor is that of an account with a billing cycle, the transaction is the period's closing transaction, and it defines the period anchor `card/2026-10` (see [cycles.md](cycles.md), "Closing transactions"). When it is a schedule's or an installment plan's, the transaction says what happened to that period (see [schedules.md](schedules.md), "Fulfilling a period"). On any other anchor a period is reserved (see [diagnostics.md](diagnostics.md), "Unsupported syntax").

### Resolving tags

Status: `implemented`

- After every anchor is collected, each tag and each primary tag is resolved: when a record defines its anchor, `target` is that record's ID; otherwise the tag is plain.
- A plain tag is not an error. Writing an anchor later anchors every tag that names it, with no diagnostic.
- A tag whose `target` is the record it is written on is `tag.self-reference`, and the tag is skipped. That holds for a tag on the header or template lines of a schedule or a plan that names it too. A posting tagged with its own transaction's anchor, or the other way round, is not a self-reference.
- A `statement` tag takes a period: `#statement:card/2026-10` names a statement, and its `target` is the transaction that defines the period, when one does. Any other tag with a period, such as `#x/2026-10`, is reserved (see [diagnostics.md](diagnostics.md), "Unsupported syntax").

### Scopes

Status: `implemented`

Scopes are defined by Core; a ledger cannot add any.

| Scope | Written on | Its anchor names | Rule |
| --- | --- | --- | --- |
| `tag` (default) | Transaction, posting | Any record, or none | None |
| `refund` | Transaction | An `occurred` transaction, or a posting of one | See "Refunds" |
| `system` | Transaction, posting | Nothing | Only on generated transactions and postings, such as `system:balance` (see [transactions.md](transactions.md), "System-generated transactions") |
| `rule` [specified] | Posting | A rule | The posting is an input of the rule (see [generators.md](generators.md), "Per-posting rules") |
| `statement` | Transaction, posting | A period of a billing cycle, such as `card/2026-10` | See [cycles.md](cycles.md), "Paying a given statement" |
| `installment` | Transaction, posting | An installment plan | See [installments.md](installments.md), "Progress of a plan" |
| `shared` | Transaction | `<name>`: a group ledger, whose anchor's record, if any, is the transaction that defines `%shared:<name>`; `<name>:<anchor>`: a transaction of a group ledger | `<name>`: none; the transaction is in the group ledger's group (see [group-ledgers.md](group-ledgers.md), "Group tags"). `<name>:<anchor>`: the transaction is the actual payment for it (see [group-ledgers.md](group-ledgers.md), "Actual payments") |

- A scope that Core does not define, such as `#category:camera`, is `tag.unknown-scope`.
- A tag written where its scope may not stand, such as `#refund:x` on a posting, is `tag.wrong-level`. Only where a tag is written counts: a transaction's tags are also a posting's tags, and are not checked again there.
- A tag whose anchor does not name the record its scope needs is `tag.wrong-target`. For `refund`, this includes an anchor no record defines, and one that names an account, a `planned` or `cancelled` transaction or a posting of one, or a posting of the transaction the tag is written on. For `shared`, a group ledger this ledger does not have, or, with `<name>:<anchor>`, an anchor its group ledger does not define on a transaction. Only a `shared` tag names a module: in any other tag, `:` after the scope is part of the anchor, and an anchor cannot contain it (`anchor.invalid-name`).
- A `rule` tag whose anchor names no rule is `tag.wrong-target` [specified].
- A `statement` tag whose anchor is not a billing cycle's, or has no period, is `tag.wrong-target`; one naming a period the cycle does not have is `cycle.unknown-period`, and the tag is skipped as well.
- A `system` tag written in a ledger is `tag.reserved-scope`.
- In all these cases, and for `cycle.unknown-period` on a `statement` tag, the tag is skipped: it is not in the derived record's tags, and the record loads. The Raw record keeps it, as written (see [ledger.md](ledger.md), "Concepts"). The diagnostic is reported on the record the tag is written on: the transaction for a tag on its header, the posting for a tag on a posting line.
- A `rule` tag on a rule's template line is `tag.wrong-level`, since generated postings never chain (see [generators.md](generators.md), "Posting templates") [specified].
- `#installment:<id>` says that a posting borrows or repays under an installment plan; one that names anything else is `tag.wrong-target`, and is skipped (see [installments.md](installments.md), "Progress of a plan"). It is written on a transaction or a posting.
- The scope `fulfills` is reserved (see [diagnostics.md](diagnostics.md), "Unsupported syntax").

### Primary tags

Status: `implemented`

- Primary tags never overlap: grouping by primary tag gives totals that add up to the whole, with the transactions that have none in the "none" group (see [query.md](query.md), "Grouping").
- Tags may overlap: one transaction can carry several (see [query.md](query.md), "Grouping", for what that does to totals).
- A primary tag resolves as a tag does, plain or anchored (see "Resolving tags"). `^shared:<name>` is checked as `#shared:<name>` is (see "Scopes"); when it is skipped, `primaryTag` and `primaryTarget` are left out.
- A primary tag naming the transaction it is written on, such as `%trip … ^trip`, is `tag.self-reference`. `primaryTag` and `primaryTarget` are left out.
- A second `^` on one header is `txn.multiple-primary-tag`, reported by the parser; the block is not loaded.

### Scoped anchors

Status: `implemented`

- On `%` and `^`, a scope other than `tag` or `shared` (see "Concepts"), such as `%refund:x`, is `parse.syntax`, and the block is not loaded. `#` takes every scope in "Scopes".
- The `shared` namespace holds the anchors of this ledger's group ledgers, each under the name its shared account gives it with `as` (see [group-ledgers.md](group-ledgers.md)):

| Key | Names | Defined by |
| --- | --- | --- |
| `shared:<name>` | The group ledger `<name>` as a whole | A transaction of this ledger that writes `%shared:<name>`, such as the event of a trip |
| `shared:<name>:<anchor>` | The group transaction that defines `%<anchor>` in that group ledger | Conversion only (see [group-ledgers.md](group-ledgers.md), "Conversion") |

- `%shared:<name>` stands only on a transaction header; on a posting, an account or a rule it is `parse.syntax`. `%shared:<name>:<anchor>` and `^shared:<name>:<anchor>` are never written: they are `parse.syntax` wherever they stand.
- `%shared:<name>` naming a group ledger this ledger does not have is `shared.unknown-module`, reported on the transaction. The anchor is still defined, so tags naming it link to it.
- An anchor in the `shared` namespace is defined once, as any anchor (`anchor.duplicate`). A group ledger that is not converted, such as one with `module.name-conflict`, still has its name: `%shared:<name>` for it is not an error.
- `#shared:<name>` and `^shared:<name>` may be written on any transaction of this ledger (see [group-ledgers.md](group-ledgers.md), "Group tags").

### Groups

Status: `implemented`

- The members of a tag are found with the `tags` clause of a query, written in full as `<scope>:<anchor>`, such as `tag:travel` or `refund:t_book`; those of a primary tag with the `primaryTag` clause (see [query.md](query.md), "Filtering" and "Matched postings").
- The record the anchor names is found with the `ids` clause (see "Looking up by ID"). It is not a member, even when it carries the tag itself: a posting that defines the anchor, or whose transaction defines it, is never matched by that tag.
- To give a group information, such as a budget, write a transaction with no postings that defines the anchor, and put the information in its metadata.

### Refunds

Status: `implemented`

A **refund** is money that actually comes back. It is a new transaction tagged `#refund:<anchor>`, naming the original: a transaction, or one posting of it. The original is never changed. A mistake is not a refund: it is corrected by cancelling the wrong transaction (see [transactions.md](transactions.md), "Status and occurrence").

- The refund counts with its own postings and its own times, like any transaction. A transaction may be refunded more than once.
- **Refunded amount.** When the anchor names a transaction, refunds are measured on its income and expense postings, per account and commodity, and the **original amount** is the transaction's net amount on that account in that commodity. When the anchor names a posting, they are measured on that posting alone, whatever the type of its account, and the original amount is the posting's amount, on its account in its commodity. This refunds money that was set aside rather than spent, such as a stock subscription kept in a receivable. The **refunded amount** is the net of every `occurred` refund transaction's postings on the same account and commodity, counted in the opposite direction. Other accounts, such as the bank the money comes back to, and other commodities are not measured.
- A refund transaction that names one record in several refund tags counts once for it. One that names both a transaction and a posting of it counts for each of the two.
- When, on some account and commodity, the refunded amount exceeds the original amount by more than the tolerance of [balance.md](balance.md), "Balance assertions", that is `refund.exceeds`. It is a warning about the anchor, so it is reported once per refunded transaction or posting, however many accounts or commodities exceed, on the refund transaction that first makes one exceed, in transaction order. The message names the anchor and, for each account and commodity that exceeds, the original amount and the refunded amount over every `occurred` refund in the ledger, not only those up to the refund it is reported on. A refund beyond the original is allowed, since a shop may add compensation; nothing is changed.
- A fee kept by the shop is a third posting in the refund. The refunded amount is still what was taken off the original's account, so it is not counted as short.

### `refunds`

Status: `implemented`

- It takes the IDs of refunded records, optional; without them, or with an empty list, every refunded record. A **refunded record** is a transaction or posting named by a refund tag, on a transaction of any occurrence; one named only by `planned` or `cancelled` refunds has nothing refunded (see "Refunds"). An ID that names no refunded record gives no rows.
- It returns one row per refunded record, account and commodity measured (see "Refunds"). A refunded transaction with no income or expense postings gives no rows.
- Rows follow the refunded records in transaction order, a posting right after its transaction, postings in their order; within one record, the order in which the measured postings first name each account and commodity.
- It counts every `occurred` refund in the ledger; it has no time limit.

### Looking up by ID

Status: `implemented`

- The `ids` clause of a query (see [query.md](query.md), "Filtering") selects records by their IDs: anchors, or generated IDs such as `~3` or `~3.2` (see [ledger.md](ledger.md), "IDs").
- An ID names a transaction or a posting; both share one namespace, so the value alone says which. A transaction's ID matches that transaction, with every posting of it matched; a posting's ID matches its transaction, with only that posting matched.
- Like every clause, it follows the query's occurrence: a `planned` or `cancelled` record is found only with the `occurrence` clause.
- An ID no record has, including an anchor defined more than once, matches nothing. It is never a diagnostic.
- Accounts are not query results. An account is found in the ledger's `accounts`, by its `id` or by its `anchor`.

## API

- Records are looked up with the query clause `ids`, and members of a group with `tags` and `primaryTag` (see [query.md](query.md), "API").
- `refunds(ledger, { ids })` returns the rows of "`refunds`". The argument is optional. It throws before initialization.

## Examples

```hueke
2026-10-18 %tokyo-trip "Tokyo trip"
    ;; budget: 60000 NTD

2026-10-18 * "Flight" ^tokyo-trip #travel
    Expenses:Transport     12000 NTD
    Bank:Checking         -12000 NTD

2026-10-19 * "Hotel" ^tokyo-trip #travel #claim
    Expenses:Lodging     8000 NTD
    Bank:Checking       -8000 NTD

2026-10-20 * "Lunch" #claim
    Expenses:Food     300 NTD
    Assets:Cash      -300 NTD
```

No diagnostics. With `q = query(ledger).axis("accounting").within("2026-10")`:

| Call | Result |
| --- | --- |
| Iterating `query(ledger).ids("tokyo-trip")` | "Tokyo trip", with `budget` in its metadata |
| Iterating `query(ledger).primaryTag("tokyo-trip")` | Flight, Hotel; the anchor's record is not a member |
| Iterating `query(ledger).tags("tag:travel")` | Flight, Hotel |
| Iterating `query(ledger).tags("tag:claim")` | Hotel, Lunch |
| `query(ledger).tags("travel")` | Throws `query.tag-without-scope`: a tag is written in full |
| `balance(ledger, q.accounts("Expenses").primaryTag("tokyo-trip"))` | `Expenses` (subtotal) 20000 NTD, `Expenses:Lodging` 8000 NTD, `Expenses:Transport` 12000 NTD |
| `balance(ledger, q.primaryTag("tokyo-trip"))` | Also `Bank` (subtotal) −20000 NTD and `Bank:Checking` −20000 NTD: with only transaction-level clauses, every posting matches |
| `q.accounts("Expenses").groupBy("primaryTag").sum()` | The "none" group 300 NTD, then `tokyo-trip` 20000 NTD |
| `balance(ledger, q.accounts("Expenses").tags("tag:claim"))` | `Expenses` (subtotal) 8300 NTD, `Expenses:Food` 300 NTD, `Expenses:Lodging` 8000 NTD |

The flight's and the hotel's primary tag has `primaryTarget` set to the ID of "Tokyo trip", `tokyo-trip`. The `#travel` tags are plain.

```hueke
2026-10-18 * "Flight" #trip-1018
    Expenses:Transport     12000 NTD
    Bank:Checking         -12000 NTD

2026-10-18 %trip-1018 "Tokyo trip"
```

No diagnostics. The flight's tag `trip-1018` is anchored: its `target` is `trip-1018`.

| Ledger text | `check` |
| --- | --- |
| `2026-10-03 * %t_book "Bookstore"` and `2026-10-04 * %t_book "Bookstore again"`, each with postings | `anchor.duplicate` on the second, naming the first; the two transactions have IDs `~1` and `~2` |
| The same, and `account Assets:Wallet %t_book` | Two `anchor.duplicate`; no record has the anchor `t_book` |
| `2026-10-05 * %lunch.1005 "Lunch"` with postings | `anchor.invalid-name`; the block is not loaded |

```hueke
2026-10-11 ! "Hotel deposit"
    Expenses:Lodging     1000 NTD  %deposit-1011
    Bank:Checking       -1000 NTD

2026-10-12 * "Camera strap" #category:camera
    Expenses:Equipment     900 NTD
    Assets:Cash           -900 NTD

2026-10-15 * "Refund written on a posting"
    Assets:Cash        30 NTD  #refund:t_self
    Expenses:Food     -30 NTD

2026-10-16 * "Refund of the wrong record" #refund:deposit-1011
    Assets:Cash       100 NTD
    Expenses:Food    -100 NTD

2026-10-17 * %t_self "Refund of itself" #refund:t_self
    Assets:Cash        50 NTD
    Expenses:Food     -50 NTD

2026-10-25 * "Hand-written padding" #system:balance
    Bank:Checking              10 NTD
    Expenses:ReconcileDiff    -10 NTD
```

`check` reports `tag.unknown-scope` for `#category:camera`; `tag.wrong-level` for `#refund:t_self` on the 2026-10-15 posting; `tag.wrong-target` for `#refund:deposit-1011`, which names a posting of a `planned` transaction; `tag.self-reference` for 2026-10-17; `tag.reserved-scope` for `#system:balance`. Every transaction loads, without the faulty tag.

**Refunds**

```hueke
2026-10-03 * %t_book "Bookstore"
    Expenses:Other     500 NTD
    Assets:Cash       -500 NTD

2026-10-20 * "Returned one book" #refund:t_book
    Assets:Cash        200 NTD
    Expenses:Other    -200 NTD
```

No diagnostics. `Expenses:Other` totals 300 NTD for October; iterating `query(ledger).tags("refund:t_book")` gives the refund, and iterating `query(ledger).ids("t_book")` the bookstore.

```hueke
2026-10-12 * %t_hp "Headphones"
    Expenses:Equipment     1500 NTD
    Bank:Checking         -1500 NTD

2026-10-18 * "Headphones returned, full refund" #refund:t_hp
    Expenses:Equipment    -1500 NTD
    Bank:Checking          1500 NTD [2026-10-21]
```

No diagnostics. `Expenses:Equipment` totals 0 NTD for October on the accounting axis. `Bank:Checking` is −1500 NTD on 2026-10-20 and 0 NTD on 2026-10-21.

```hueke
2026-10-10 * %t_sofa "Sofa"
    Expenses:Furniture     5000 NTD
    Bank:Checking         -5000 NTD

2026-10-20 * "Sofa returned, 10% restocking fee" #refund:t_sofa
    Bank:Checking          4500 NTD
    Expenses:Fees           500 NTD
    Expenses:Furniture    -5000 NTD
```

No diagnostics: the refunded amount on `Expenses:Furniture` is 5000 NTD, equal to the original. `Expenses:Furniture` totals 0 NTD and `Expenses:Fees` 500 NTD; `Bank:Checking` is −500 NTD on 2026-10-20.

```hueke
2026-10-03 * %t_gift "Gift"
    Expenses:Other     500 NTD
    Assets:Cash       -500 NTD

2026-10-10 * "Partly refunded" #refund:t_gift
    Assets:Cash        300 NTD
    Expenses:Other    -300 NTD

2026-10-20 * "Shop added compensation" #refund:t_gift
    Assets:Cash        300 NTD
    Expenses:Other    -300 NTD
```

One `refund.exceeds`, on the 2026-10-20 transaction: `t_gift`, `Expenses:Other`, original 500 NTD, refunded 600 NTD. `Expenses:Other` totals −100 NTD.

`refunds(ledger)` gives one row: `target` `t_gift`, `Expenses:Other`, `original` 500 NTD, `refunded` 600 NTD, `remaining` −100 NTD, `full` false, `exceeds` true, `refunds` the two refund transactions.

```hueke
account Assets:Receivable
    obligation receivable

2026-10-05 * %t_lottery "Stock lottery" @broker
    Assets:Receivable:lottery-1005    50000 NTD  %p_subscription @broker
    Expenses:Fees                        20 NTD
    Bank:Checking                    -50020 NTD

2026-10-08 * "Lottery not won" #refund:p_subscription
    Assets:Receivable:lottery-1005   -50000 NTD
    Bank:Checking                     50000 NTD
```

No diagnostics. The refund names the posting, so it is measured on `Assets:Receivable:lottery-1005` alone: original 50000 NTD, refunded 50000 NTD; `refunds(ledger)` gives that one row, `full` true. `Expenses:Fees` is not measured. The refund's posting is also a repayment, so the obligation `lottery-1005` is settled. Naming the transaction instead, `#refund:t_lottery`, measures only `Expenses:Fees`, original 20 NTD, refunded 0 NTD.

| Ledger text | `check` |
| --- | --- |
| The same, and a third transaction `2026-10-09 * "Refunded twice" #refund:p_subscription` with `Assets:Receivable:lottery-1005 -50000 NTD` and `Bank:Checking 50000 NTD` | One `refund.exceeds` on 2026-10-09: `p_subscription`, `Assets:Receivable:lottery-1005`, original 50000 NTD, refunded 100000 NTD; the obligation is also over-repaid, `remaining` −50000 NTD |
| `2026-10-06 * "Own posting" #refund:p_own` with `Assets:Cash 30 NTD %p_own` and `Expenses:Food -30 NTD` | `tag.wrong-target`: the anchor names a posting of the transaction the tag is written on |
