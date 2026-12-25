# Transactions, postings and breakdowns

A **transaction** records one event; its **postings** change the balances of accounts, and their **breakdown** lines describe amounts without affecting balances. This document covers what a transaction and a posting hold, their occurrence and status, how a transaction must balance, how an omitted amount is filled in, the transactions and postings Core generates, and the text patches that add, change and remove transactions.

## Features

| Feature | Status |
| --- | --- |
| Transactions | `implemented` |
| Order of transactions | `implemented` |
| Tags, references and anchors | `implemented` |
| Status and occurrence | `implemented` |
| Balancing | `implemented` |
| Filling in an omitted amount | `implemented` |
| Postings | `implemented` |
| Breakdowns | `implemented` |
| System-generated transactions | `implemented` |
| Generated postings | `specified` |
| Writing transactions | `implemented` |

## Concepts

Posting amounts are signed: debit positive, credit negative.

**Transaction**

| Field | Meaning |
| --- | --- |
| `id` | Its ID (see [ledger.md](ledger.md), "IDs"). |
| `source` | The module it was written in; for a generated transaction, the module of the record that generated it. |
| `span` | The place it was written; absent on generated transactions, except converted ones and periods posted by themselves (see "System-generated transactions"). |
| `origin` | The Raw record it came from; absent on generated transactions. |
| `effective` | The time at the start of the header. |
| `accounting` | The accounting time; the effective time when not written. |
| `description` | The quoted description, if any. |
| `occurrence` | Whether it happened (see "Status and occurrence"). |
| `status` | `none` (default) or `cleared`: the default for its postings. |
| `primaryTag` | The key of the anchor after `^`, if any, such as `travel` or `shared:tokyo-trip`: what the transaction is mainly about. |
| `primaryTarget` | The ID of the record the primary tag names, if one defines it (see [anchors.md](anchors.md)). |
| `tags` | Its tags, each a scope and an anchor; the scope is `tag` unless written. A tag also has a `target` when a record defines its anchor (see [anchors.md](anchors.md), "Concepts"). |
| `refs` | Its entity references, each a role and an entity; the role is `person` unless written. |
| `meta` | Its metadata: a map from key to string. |
| `payment` | On a transaction converted from a group ledger, the ID of the actual payment that replaced the owner's money, if any (see [group-ledgers.md](group-ledgers.md), "Actual payments"). |
| `pays` | On an actual payment, the ID of the converted transaction whose money it replaced, if that transaction exists. |
| `splitTable` | The split table it defines, if any (see [generators.md](generators.md), "Split tables"). [specified] |
| `postings` | Its postings: the written ones in written order, then the generated ones (see "Generated postings"). Those of a period's transaction that takes lines from its template follow the template's order (see [schedules.md](schedules.md), "Writing only what differs"). |

**Posting**

| Field | Meaning |
| --- | --- |
| `id` | Its ID (see [ledger.md](ledger.md), "IDs"). |
| `span`, `origin` | Where it was written and its Raw record; absent on generated postings and on lines taken from a template. A posting of a period posted by itself has the `span` of its template line, and no `origin`. A converted posting has the `span` of the posting it comes from, and no `origin` (see [group-ledgers.md](group-ledgers.md), "Conversion"). |
| `transaction` | The ID of the transaction it belongs to. |
| `account` | The account's ID. |
| `amount` | The amount: its total change to the account. Under a split, the owner's share (see [generators.md](generators.md), "Splits"); the amount as written stays in `origin`. |
| `price`, `cost` | Totals, if written (see [values.md](values.md), "Prices and costs"). |
| `status` | Its own status when written, else the transaction's. |
| `effective` | Its own effective time when written, else the transaction's. |
| `tags` | Its own tags plus the transaction's. Its own tags alone are in `origin`, or on the template line. |
| `refs` | Its own entity references. Queries fall back to the transaction's (see [query.md](query.md), "Matched postings"). |
| `meta` | Its own metadata. Queries fall back to the transaction's, per key (see [query.md](query.md), "Matched postings"). |
| `breakdown` | Its breakdown lines. |
| `split` | The split or `paid-by` written under it, if any (see [generators.md](generators.md), "Concepts"). [specified] |

**Breakdown line**

| Field | Meaning |
| --- | --- |
| `name` | The name, such as `Bubble tea`. Always present. |
| `quantity` | The quantity, if written: a number, and a unit when one is written, a text label such as `cups`. |
| `unitPrice` | The unit price, if written: a number, and a commodity when one is written. |
| `total` | The total, if written: a number, and a commodity when one is written. |

## Behavior

### Transactions

Status: `implemented`

- A transaction may have zero postings. It never changes a balance by itself; only its postings do.
- Times, and how a posting's time is inherited, are described in [time.md](time.md), "Time axes".

### Order of transactions

Status: `implemented`

- The ledger keeps transactions in order of their effective time. Each time sorts at its **end**, in UTC; a point sorts at its moment. So within one day, records with a time of day come before date-only ones, and a month comes after every day in it.
- When two ends are equal:
  1. intervals come before points, because a point at that moment starts the next period;
  2. among intervals, the shorter one, with the later start, comes first: a day before the month that ends with it;
  3. a generated transaction comes after the source transactions, because it stands for the state at the end of its point;
  4. then source position.
- Sorting uses the actual UTC moment. After filtering by date, a record from another time zone may come before one with an earlier local date.
- Every list of transactions or postings that the API returns uses the same rule.

### Tags, references and anchors

Status: `implemented`

| Written | Kept in | Described in |
| --- | --- | --- |
| `%anchor` | The record's ID (see [ledger.md](ledger.md), "IDs") | [anchors.md](anchors.md), "Anchors" |
| `^anchor` (primary tag) | `primaryTag`, `primaryTarget` | [anchors.md](anchors.md), "Primary tags" |
| `#tag`, `#scope:anchor` | `tags` | [anchors.md](anchors.md), "Resolving tags", "Scopes" |
| `@entity`, `@role:entity` | `refs` | [entities.md](entities.md), "References and roles" |

- Queries can filter and group by tags, the primary tag and references (see [query.md](query.md)).
- A tag or a reference skipped for an error is not in the derived record; its Raw record still has it.

### Status and occurrence

Status: `implemented`

| Field | Question | Values |
| --- | --- | --- |
| `occurrence` | Did it happen? | `occurred` (default), `planned`, `cancelled` |
| `status` | Has it been checked against a statement? | `none` (default), `cleared` |

How they are written is in [../dsl/records.md](../dsl/records.md), "Transaction headers" and "Postings".

- Only `occurred` transactions count toward balances. `planned` and `cancelled` ones are kept but never counted.
- For `occurred` postings, `none` and `cleared` count exactly the same; `cleared` only records that the user has checked the posting.
- The posting's `status` is the only source of truth (see "Concepts" for how it is inherited).
- `cleared` makes sense only for `occurred`. A `planned` or `cancelled` transaction with a cleared posting is `txn.cleared-not-occurred`; every posting is loaded as `none`.
- A mistake is corrected by marking the wrong transaction cancelled and writing the right one. The cancelled one stays in the ledger and can still be queried.

### Balancing

Status: `implemented`

A transaction with postings must balance, whatever its occurrence: a `planned` or `cancelled` one is checked too.

1. Each posting has a **weight**: its `cost` if present, else its `price`, else its own amount. A weight from `cost` or `price` takes the sign of the posting's amount: `-2000 JPY @@ 433 NTD` weighs −433 NTD.
2. Weights are summed per commodity. No conversion is made between commodities.
3. Each sum must satisfy |sum| ≤ 0.5 × 10^−p × k, where p is that commodity's precision and k is the number of weights in the group that came from a price or cost (at least 1).

- Without prices, k = 1, so a whole-number currency must balance exactly. Each price conversion allows one more half unit of rounding.
- A transaction that does not balance is `txn.unbalanced`; the message lists each commodity's sum. Its postings still count with the amounts written.
- Generated transactions are not checked; they balance by construction, except a period posted by itself, whose template is checked instead (see [schedules.md](schedules.md), "Schedule templates").
- A transaction with generated postings is checked with them, after expansion (see [ledger.md](ledger.md), "Normalization"). [specified]

### Filling in an omitted amount

Status: `implemented`

- At most one posting in a transaction may omit its amount.
- The amount is filled in after splits and rules are expanded, so generated postings count among the other postings (see [generators.md](generators.md), "Generated postings"). [specified]
- The other postings' weights must all be in one commodity, and there must be at least one. The omitted amount is the negated sum of those weights, in that commodity.
- Otherwise, including when no other posting has an amount, the whole transaction is `txn.amount-not-inferable` and is not loaded.
- The filled-in posting keeps its own effective time if one is written.

### Postings

Status: `implemented`

- A posting line holds only a total. Quantity times unit price is written as a breakdown.
- An amount with more decimal places than its commodity's **declared** precision, written on it or inherited from a commodity above (see [commodities.md](commodities.md), "Commodity hierarchy"), is `posting.excess-precision` and is used as written. Inferred precision never triggers it; item commodities, prices, costs and filled-in amounts are never checked.

### Breakdowns

Status: `implemented`

A breakdown line is a note for display, such as one item on a receipt. It need not be complete.

- Core never computes with breakdowns. They never affect balances, income or balancing. No total is computed from quantity and unit price, and nothing checks that the two agree or that the lines add up to the posting's amount.
- Every part except the name is optional, and only what is written is kept. A commodity is never taken from the posting: a figure written without one has none.
- Numbers are read with the ledger's marks (see [values.md](values.md), "Numbers as written"). Decimal places are not checked against precision.
- A commodity written in a breakdown is not a use of it: it creates no commodity, is never `strict.undeclared` or `name.inferred-commodity`, and does not affect inferred precision. An alias is read as its commodity's code; any other code is kept as written.
- A figure that cannot be read, such as a number that does not fit the marks, an expression, parts out of order, or an alias on the wrong side, is `breakdown.invalid-figure`. The line keeps its name and drops all its figures; the transaction loads.
- The commodities written on a line's unit price and total must be the same, and must be one written on the posting: its amount's, its price's or its cost's. Only commodities written are compared: a line with none written always agrees, and under an omitted amount only the line's own two are compared. Each line chooses on its own: under `1200 JPY @@ 260 NTD`, one line may be in JPY and the next in NTD, but one line may not hold both. A difference is `breakdown.commodity-mismatch`; the line is kept as written and the transaction loads.

### System-generated transactions

Status: `implemented`

- Transactions generated by Core carry a `system:<kind>` tag, such as `system:balance` for `pad` (see [balance.md](balance.md)), `system:shared` for a group ledger's conversion (see [group-ledgers.md](group-ledgers.md), "Conversion"), or `system:schedule` and `system:installment` for a period posted by itself (see [schedules.md](schedules.md), "Automatic posting"). There is no separate flag.
- They have no `origin`, are never cleared automatically, and are never written back to the user's files. They have no `span`, except a converted transaction (see [group-ledgers.md](group-ledgers.md), "Conversion") and a period posted by itself, which has its schedule's or plan's.

### Generated postings

Status: `specified`

- Splits and rules add postings to the transaction they read; how they are marked is in [generators.md](generators.md), "Generated postings".
- The transaction itself is not generated: it keeps its `span`, `origin` and status, and only its generated postings are marked.

### Writing transactions

Status: `implemented`

A platform adds, changes and removes transactions through text patches (see [ledger.md](ledger.md), "Text patches"), so it never writes ledger text itself. Which transactions can be written, how they are given and written, and what is refused, follow [ledger.md](ledger.md), "Writing records".

| Function | Changes | Patches |
| --- | --- | --- |
| `addTransaction` | Adds a transaction to a module | Its canonical form, appended |
| `replaceTransaction` | Replaces a transaction with another | Its canonical form over the old block |
| `removeTransaction` | Removes a transaction | Takes out its lines |
| `markStatus` | Marks transactions or postings cleared, or not | Only the `*` marks |
| `setOccurrence` | Marks a transaction occurred, planned or cancelled | Only the marks |

- A transaction or posting is named by its ID (see [ledger.md](ledger.md), "IDs"). An ID without an anchor changes when records are added before it, but the patches are made from the ledger the ID came from, and apply only to that text.
- `markStatus` and `setOccurrence` change nothing but the marks, so the rest of the block stays as written. A header mark is written after the time, with one space before it, and goes with the space before it; when what follows is joined to the time or to the mark, as in `2026-10-12 *%lunch`, one space is put before it. A posting's `*` is written before its account, with one space after it, and goes with the spaces after it. When two or more spaces separate the account from what follows it, such as its amount, that gap gives up two spaces for a new `*`, as long as two remain, and takes back as many as go with a `*`, so the amount keeps its column.
- `markStatus` and `setOccurrence` give no patch when there is nothing to change. `replaceTransaction` always gives its one patch, whose `text` may equal its `expect`.
- Removing a transaction changes no other record: a record that names its anchor, such as a refund or an actual payment, is reported when the result loads, such as with `tag.wrong-target`.

**Marking status**

| Named | `cleared` | `none` |
| --- | --- | --- |
| A transaction | `*` in its header; its postings' own `*` go, since the header's covers them | Every `*` goes, the header's and the postings' |
| A posting | `*` before its account, unless the posting is cleared already, by its own `*` or by its transaction's | Its own `*` goes. When its transaction's `*` clears it, that `*` goes, and every other posting of the transaction gets its own `*`. It throws when the transaction takes postings from a template (see [schedules.md](schedules.md), "Writing only what differs") |

- One call takes several IDs and one status. IDs in the same transaction are marked together, in one patch per mark, and IDs may be in different modules: each patch names its own module, and they are sorted by module, in the ledger's module order, then by `start`.
- Only an `occurred` transaction, or a posting of one, can be marked `cleared` (see "Status and occurrence"); anything else throws.

**Setting occurrence**

| `occurrence` | Header mark | Postings' `*` |
| --- | --- | --- |
| `occurred` | `!` and `#` go; `*` stays | Stay |
| `planned` | `!`, in place of any mark | Go |
| `cancelled` | `#`, in place of any mark | Go |

- A planned or cancelled transaction cannot be cleared, so making one planned or cancelled drops its status; making it occurred again leaves it `none`.

## API

- `addTransaction(ledger, { source, transaction })` returns the text patch that appends `transaction`, a Raw transaction, to the module `source` (see "Writing transactions"). It throws before initialization, when `source` is not one of the ledger's modules or was never loaded, and on anything refused.
- `replaceTransaction(ledger, { id, transaction })` returns the text patch that writes `transaction` over the transaction `id`.
- `removeTransaction(ledger, { id })` returns the text patch that removes the transaction `id`.
- `markStatus(ledger, { ids, status })` returns the text patches that mark the transactions and postings `ids` with `status`, `cleared` or `none`; an empty list when nothing changes.
- `setOccurrence(ledger, { id, occurrence })` returns the text patches that make the transaction `id` `occurred`, `planned` or `cancelled`; an empty list when nothing changes.
- All of them throw before initialization and on anything refused. `replaceTransaction`, `removeTransaction` and `setOccurrence` throw on an ID that names no transaction, a posting's included; `markStatus` on one that names neither a transaction nor a posting. All of them throw on an ID that names a generated record or one outside the ledger's modules (see [ledger.md](ledger.md), "Writing records"), and `markStatus` when marking `cleared` what is not `occurred`.

## Examples

| Postings | Result |
| --- | --- |
| `Expenses:Food 180 NTD`, `Assets:Cash` (no amount) | `Assets:Cash` gets −180 NTD |
| `Expenses:Food 180 NTD`, `Assets:Cash`, `Bank:Checking` (two without amount) | `txn.amount-not-inferable`; not loaded |
| `Bank:USDAccount 100 USD @ 32 NTD`, `Bank:Checking` (no amount) | `Bank:Checking` gets −3200 NTD |
| `Bank:USDAccount 100 USD`, `Bank:JPYAccount 3000 JPY`, `Assets:Cash` (no amount) | `txn.amount-not-inferable` |
| `Expenses:Food 180 NTD`, `Assets:Cash -150 NTD` | `txn.unbalanced`, message includes `30 NTD` |
| `Assets:Cash 1000 JPY`, `Bank:Checking -220 NTD` | `txn.unbalanced`, message includes `1000 JPY` and `-220 NTD` |
| `Bank:USDAccount 3 USD @ 32.123 NTD`, `Bank:Checking -96 NTD` | Balances: off by 0.369, tolerance 0.5 |
| `Bank:USDAccount 3 USD @ 32.123 NTD`, `Bank:Checking -97 NTD` | `txn.unbalanced` |
| `Expenses:Groceries 1 USD @ 32.4 NTD`, `Expenses:Other 1 USD @ 32.4 NTD`, `Bank:Checking -64 NTD` | Balances: off by 0.8, tolerance 1 |
| `Expenses:Groceries 2 USD @ 32.4 NTD`, `Bank:Checking -64 NTD` | `txn.unbalanced`: off by 0.8, tolerance 0.5 |
| `Expenses:Food 180.5 NTD`, `Assets:Cash -180.5 NTD` | `posting.excess-precision` twice; balances −180.5 |

```hueke
2026-10-12 * "Breakfast" @xx_breakfast
    Expenses:Food     200 NTD
        - Bubble tea  3cups * 40 = 120
        - Toast  = 65 NTD
        - Apples  2 kg
        - Discount  = -10
        - Straws
    Assets:Cash      -200 NTD
```

The `Expenses:Food` posting has five breakdown lines: "Bubble tea" with quantity 3 `cups`, unit price 40 and total 120, none of them with a commodity; "Toast" with total 65 NTD; "Apples" with quantity 2 `kg`; "Discount" with total −10; "Straws" with a name only. The posting still counts 200 NTD; that the totals add up to 175 is not checked.

| Breakdown line, under `Expenses:Food 200 NTD` unless said | Result |
| --- | --- |
| `- Ramen  1 * 1200 JPY` | `breakdown.commodity-mismatch`; the line is kept as written and the transaction loads |
| `- Ramen  = 1200 JPY`, under `Expenses:Food 1200 JPY @@ 260 NTD` | No diagnostic: the posting's amount is in JPY |
| `- Ramen  = 260 NTD`, under `Expenses:Food 1200 JPY @@ 260 NTD` | No diagnostic: the posting's price is in NTD |
| `- Ramen  = 1000 JPY` and `- Tea  = 43 NTD`, both under `Expenses:Food 1200 JPY @@ 260 NTD` | No diagnostic: each line chooses its commodity on its own |
| `- Ramen  1 * 1000 JPY = 217 NTD`, under `Expenses:Food 1200 JPY @@ 260 NTD` | `breakdown.commodity-mismatch`: one line holds both |
| `- Ramen  = 260 USD`, under `Expenses:Food 1200 JPY @@ 260 NTD` | `breakdown.commodity-mismatch`: USD is not written on the posting |
| `- Toast  1 * 65 NTD = 65 USD` | `breakdown.commodity-mismatch` |
| `- Toast  = (130/2)` | `breakdown.invalid-figure`; the line keeps the name `Toast` and has no figures |
| `- Points  = 40 POINT`, under a posting whose amount is omitted, with `option strict commodity` and `POINT` not declared | No diagnostic, and no commodity `POINT` is created |

```hueke
2026-10-12 "Supermarket"
    * Expenses:Groceries     300 NTD
    Assets:Cash             -300 NTD

2026-10-13 * "Bookstore"
    Expenses:Other     200 NTD
    Assets:Cash       -200 NTD
```

Posting statuses, in order: `Expenses:Groceries` cleared, `Assets:Cash` none, `Expenses:Other` cleared, `Assets:Cash` cleared. Both transactions count: `Assets:Cash` is −500 NTD.

| Ledger text | Result |
| --- | --- |
| `2026-11-15 ! "Tax due"` with a posting marked `*` | `txn.cleared-not-occurred` |
| `2026-10-12 # "Lunch"` with 180 NTD, and `2026-10-12 * "Lunch (corrected to 150)"` with 150 NTD | `Assets:Cash` is −150 NTD; a query for cancelled transactions lists the 180 NTD lunch |

**Writing transactions**

```hueke
2026-10-12 * "Lunch"
    Expenses:Food    180 NTD
    Assets:Cash

2026-10-13 "Taxi"
    Expenses:Transport    250 NTD
    * Assets:Cash        -250 NTD

2026-10-14 balance Assets:Cash -500 NTD pad -> Equity:Opening
```

| Call | Patches to `main.hueke` |
| --- | --- |
| `markStatus(ledger, { ids: ["~2"], status: "cleared" })` | ` *` after `2026-10-13`; `* ` before the second `Assets:Cash` goes |
| `markStatus(ledger, { ids: ["~2.1"], status: "cleared" })` | `* ` before `Expenses:Transport` |
| `markStatus(ledger, { ids: ["~1.1"], status: "none" })` | ` *` after `2026-10-12` goes; `* ` before the first `Assets:Cash` |
| `markStatus(ledger, { ids: ["~1", "~2.2"], status: "cleared" })` | None |
| `markStatus(ledger, { ids: ["~balance.1"], status: "cleared" })` | Throws: the pad's transaction is generated |
| `setOccurrence(ledger, { id: "~1", occurrence: "cancelled" })` | `*` after `2026-10-12` becomes `#` |
| `setOccurrence(ledger, { id: "~2", occurrence: "planned" })` | ` !` after `2026-10-13`; `* ` before the second `Assets:Cash` goes |
| `markStatus(ledger, { ids: ["~2"], status: "cleared" })` after the transaction is made planned | Throws: a planned transaction cannot be cleared |
| `removeTransaction(ledger, { id: "~1" })` | "Lunch", its postings and the blank line after it go, so `2026-10-13 "Taxi"` follows the blank line that was before "Lunch" |
| `replaceTransaction(ledger, { id: "~2", transaction })`, `transaction` being its `origin` with `description: "Bus"` and the first posting's `amount: "30 NTD"`, the second's `"-30 NTD"` | The block of "Taxi" becomes `2026-10-13 "Bus"`, `    Expenses:Transport  30 NTD`, `    * Assets:Cash      -30 NTD` |
| `addTransaction(ledger, { source: "main.hueke", transaction })`, `transaction` being `{ kind: "transaction", effective: "2026-10-15", description: "Tea", refs: [], tags: [], lines: [], postings: [{ cleared: false, account: "Expenses:Food", amount: "60 NTD", refs: [], tags: [], lines: [] }, { cleared: false, account: "Assets:Cash", refs: [], tags: [], lines: [] }] }` | Appended after one blank line: `2026-10-15 "Tea"`, `    Expenses:Food  60 NTD`, `    Assets:Cash` |
| The same with `description: "Tea\nand cake"` | Throws: the description cannot be written on one line |
