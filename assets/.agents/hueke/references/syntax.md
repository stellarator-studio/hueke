# Hueke syntax

What can be written in a `.hueke` file today. Each section ends with the specification document that has the full rules, under https://github.com/stellarator-studio/hueke/blob/main/docs/.

## Lines

- One line holds one record header, posting, property or breakdown line. A record never spans lines.
- A line's kind comes from its first token, not its indentation: a date starts a record, a keyword starts a declaration or a property, `- ` a breakdown line, anything else is a posting. Indentation is only for people; write it in the canonical form (4 spaces for a record's lines, 8 for a posting's own lines).
- `; text` is a comment. `;; key: value` is metadata, on its own line or at the end of a line; the key needs the colon and a space. `;; TODO` without `key:` is an error. A value containing `;` is quoted.
- Metadata or a comment on its own line belongs to the record **above** it: write a transaction's metadata between its header and its first posting, a posting's metadata right after that posting.
- Descriptions are always in double quotes; inside, only `\"` and `\\` are escapes.
- Keywords take no colon: `precision 2`, not `precision: 2`.
- When a line cannot be parsed, its whole record is dropped and `check` reports it.

Spec: `dsl/README.md`, `dsl/lexical.md`.

## Declarations

Optional in normal mode: undeclared accounts, commodities and entities are created when used. With `option strict account, commodity, entity`, they must be declared. Only the root file's declarations take effect.

```hueke
option timezone Asia/Taipei
option pad-account Expenses:ReconcileDiff

account-root Bank asset

commodity NTD
    precision 0
    alias NT$ prefix
commodity USD
    precision 2

account Bank:Checking %main-bank
    display-name Main checking account
    primary NTD
account Assets:Receivable
    obligation receivable
account Liabilities:Payable
    obligation payable

entity NAT
    display-name Nat Chen

metadata channel
    type choice
    choice ATM
    choice Online banking
```

| Declaration | Meaning |
| --- | --- |
| `option <name> <value>` | Settings: `timezone` (IANA name; always set it), `pad-account`, `week-start`, `strict`, `income-expense`, `decimal-mark`, `group-mark` |
| `account-root <name> <type>` | A root besides the built-in `Assets`, `Liabilities`, `Equity`, `Income`, `Expenses`; type is `asset`, `liability`, `equity`, `income`, `expense` or `shared` |
| `commodity <code>` | `precision <n>` (decimal places; amounts with more are a warning), `item` (a single object such as `camera-01`), `alias <text> prefix\|suffix`, `display-name`, `format` |
| `account <name> [%anchor]` | `display-name`, `primary <commodity>`, `obligation receivable\|payable`, `pad-account <account>`, `statement` (billing cycle) |
| `entity <id>` | A person or organization: `display-name` |
| `metadata <key>` | What a metadata key holds: `display-name`, `type date\|number\|file\|url\|choice`, and with `type choice` one `choice <text>` line per value. A value that does not fit is a warning (`metadata.invalid-value`); `document` is a `file` without a declaration |
| `include <path>` | Another file of the same ledger, relative to the including file |

- Account names: segments joined by `:`, no spaces, such as `Expenses:Food:Lunch`. The first segment is the root and gives the type.
- Commodity codes start with a letter: `NTD`, `USD`, `AAPL`, `TWSE:0050`.
- Entity IDs: a letter (of any script) or `_`, then letters, digits, `_`, `-`. **No spaces, and not a digit first**: `@TOHO Cinemas` and `@7-Eleven` are `parse.syntax`, and the whole transaction is dropped. Use an ID that fits and put the real name in a declaration in the root file:

```hueke
entity seven-eleven
    display-name 7-Eleven
entity toho-cinemas
    display-name TOHO Cinemas
```

Spec: `dsl/records.md` "Declarations", `core/settings.md`, `core/accounts.md`, `core/commodities.md`, `core/entities.md`, `core/metadata.md`, `core/modules.md`.

## Transactions

```text
<time>[=<accounting time>] [*|!|#] [%anchor] ["description"] [@entity …] [^primary-tag] [#tag …]
    [*] <account>  [<amount> [{cost}|{{cost}}] [@ price|@@ price]] [[<time>]] [%anchor] [@entity …] [#tag …]
```

```hueke
2026-10-12 %lunch-1012 "Lunch" @seven #work
    ;; receipt: 42
    Expenses:Food  180 NTD
    Assets:Cash
```

- The parts after the time keep this order; out of order is `parse.token-order`.
- **Header mark**, at most one: none (recorded, not checked; the usual form for a new record), `*` cleared, `!` planned, `#` cancelled. Only transactions that occurred count in balances; planned and cancelled ones are kept but not counted. A lone `#` after the time means cancelled; `#word` is a tag.
- **Posting mark**: `*` before the account marks that posting cleared. `!` or `#` there is an error.
- Postings must balance per commodity: the amounts (or their prices or costs) add up to zero within the commodity's precision. Otherwise `txn.unbalanced`.
- **One posting may leave its amount out**; it takes the negated sum of the others, counted by their price or cost when they have one; these must all be in one commodity (`txn.amount-not-inferable` otherwise).
- A transaction with no postings is valid: use it as an event, a note, or a card statement's closing.

Spec: `dsl/records.md` "Transaction headers", "Postings"; `core/transactions.md`.

## Times

| Written | Meaning |
| --- | --- |
| `2026-10-11` | A day (the usual form) |
| `2026-10-11T14:30` | A moment, to the minute; seconds are an error |
| `2026-10-11T00:30[Asia/Tokyo]` | In another time zone than the ledger's |
| `2026-10`, `2026-Q4`, `2026-W45`, `2026` | A month, quarter, week, year |
| `2026-07..2027-06` | An interval |

- **Two axes.** The time on the header is the **effective** time, when it happened. `=<time>` after it adds the **accounting** time, the period it belongs to; without it, the accounting time is the effective time. Income statements use the accounting time.
- A posting's `[<time>]` after its amount is when it reached that account, such as a card's posting date or a bank's value date: `Liabilities:Card  -320 NTD [2026-10-14]`. Income and expense postings cannot have one.
- A posting's effective time is a day or a moment. A transaction whose effective time is a month must therefore write it as its accounting time: `2026-10-31=2026-10` for October's salary paid on the 31st, or `2026-11-05=2026-10`.

Spec: `dsl/records.md` "Time values", `core/time.md`.

## Amounts, prices and costs

| Written | Meaning |
| --- | --- |
| `180 NTD`, `-180 NTD` | Number, then the commodity code; the minus sign first |
| `NT$180` | Through an alias declared on the commodity; prefer the code |
| `1,500.25 USD` | Group and decimal marks as the ledger sets them (default `,` and `.`) |
| `(1000/3) NTD`, `(120 + 45) NTD` | An exact expression in place of the number |
| `100 USD @ 32.1 NTD` | Unit price: 100 USD bought at 32.1 NTD each |
| `-2000 JPY @@ 433 NTD` | Total price |
| `10 AAPL {150 USD}`, `10 AAPL {{1500 USD}}` | Unit or total cost of a holding |
| `-5 AAPL {150 USD} @ 180 USD` | Cost first, then price |

- Prices and costs carry no sign. A posting with a price or cost balances by that value: `-2000 JPY @@ 433 NTD` weighs −433 NTD.
- Price records: `2026-11-27 price USD 32.1 NTD`.

Spec: `dsl/records.md` "Amounts", "Price records"; `core/values.md`.

## Breakdowns

Lines under a posting listing what it was made of, such as items on a receipt. Notes only: Hueke never adds them up or compares them with the posting's amount. A commodity written on a line must be one written on its posting, the same for the unit price and the total (`breakdown.commodity-mismatch` otherwise). Figures are plain numbers, not expressions.

```hueke
2026-10-15 "Supermarket"
    Expenses:Groceries  245 NTD
        - Apples  2 kg = 120 NTD
        - Black tea  1 * 45 NTD = 45 NTD
        - Bread  = 80 NTD
    Assets:Cash
```

`- <name>  [<quantity>[unit]] [* <unit price>] [= <total>]`: two spaces after the name; quote a name containing `;`.

Spec: `dsl/records.md` "Breakdowns", `core/transactions.md` "Breakdowns".

## Anchors, tags and entities

| Written | Meaning |
| --- | --- |
| `%name` | Defines an anchor: the ID of this transaction or posting (or of an account, after its name). Once in the whole ledger. Letters, digits, `_`, `-`; no `.`, `/`, `:` |
| `#name` | A tag. When some record defines `%name`, the tag links to it; otherwise it is a plain label |
| `^name` | The primary tag, at most one per transaction: the project or event it belongs to, such as a trip. Totals by primary tag never overlap |
| `#refund:<anchor>` | This transaction refunds the transaction or posting `<anchor>` |
| `#statement:<card anchor>/<period>` | This payment is for that card statement, such as `#statement:card/2026-10` |
| `@NAT` | A reference to an entity: who the record deals with. An ID, never a name with spaces (see "Declarations"). On a header usually the shop; on a receivable or payable posting, who owes |

- `#refund:` goes on the header, and its anchor must be that of a transaction that occurred, or of a posting of one (`tag.wrong-level`, `tag.wrong-target` otherwise).
- Besides `refund`, `statement` and `shared` (group ledgers), other scopes (`#category:x`) are errors; `system:` is reserved for records Hueke generates.
- To give a group information such as a budget, write a transaction with no postings that defines the anchor, with metadata: `2026-10-18 %tokyo-trip "Tokyo trip"` then `;; budget: 60000 NTD`.

Spec: `core/anchors.md`, `core/entities.md`.

## Receivables and payables (obligations)

An account declared with `obligation receivable` (others owe the user) or `obligation payable` (the user owes others) holds **obligations**: each direct sub-account is one debt, such as `Assets:Receivable:lunch-1011`.

- Post only on the sub-accounts, never on the obligation account itself (`obligation.root-posting`), and only one level deep: `Assets:Receivable:NAT:lunch` is `obligation.nested`. Say who with `@entity` on the posting, not with a sub-account.
- The posting that creates the debt must name the entity (`obligation.missing-entity` otherwise); repayments may leave it out.
- Receivable: positive is lending, negative is repayment. Payable: negative is lending, positive is repayment.
- A debt is settled when it comes back to zero. Write off what will not be paid with `balance <obligation> 0 <commodity> pad <padding> -> <account>`; on an obligation the padding must be written, such as `pad -400 NTD` for 400 NTD still owed to the user.
- Keep one obligation per person to follow each one's share: `dinner-1013-amy`, `dinner-1013-bob`.

Spec: `core/obligations.md`.

## Balance assertions

```text
<day>[=<accounting time>] balance <account> [@entity] <amount> [pad [<padding>] [-> <counter-account>]]
```

```hueke
2026-10-31 balance Bank:Checking 9,100 NTD
2026-10-31 balance Assets:Cash 1,250 NTD pad -> Expenses:ReconcileDiff
```

- Asserts the account's balance (sub-accounts included) at the **end** of that day, in that commodity only, counting every posting that occurred, cleared or not. A difference is `balance.mismatch`.
- `pad` instead generates a transaction that makes the balance right, against `-> <account>`, or the account's `pad-account`, or the ledger's `option pad-account`. Use it only when the user agrees to book the difference.
- A Balance takes metadata (`;; document: statements/2026-10.pdf`), no tags.

Spec: `dsl/records.md` "Balance assertions", `core/balance.md`.

## Card statements (billing cycles)

```hueke
account Liabilities:CreditCard %card
    primary NTD
    statement
        from 2026-01-25
        every 1 month
        due +16 days

2026-10-25 %card/2026-10 "October statement"
    ;; document: statements/card-2026-10.pdf

2026-10-25 balance Liabilities:CreditCard -3,200 NTD

2026-11-05 "Card payment" #statement:card/2026-10
    Liabilities:CreditCard  3,200 NTD
    Bank:Checking          -3,200 NTD
```

- The account needs an anchor. Each period is `<anchor>/<month>`, or `<anchor>/<month>/<n>` for the nth closing in one month.
- The **closing transaction** defines `%card/2026-10` on the actual closing date; it usually has no postings. Do not give it an accounting time.
- A Balance on the closing date checks the statement amount.
- `due +<n> days` or `due next-month <day>`; `override <period> close <date>` or `override <period> due …` for exceptions; `count`, `until` to end the cycle.

Spec: `dsl/records.md` "Billing cycles", `core/cycles.md`.

## Schedules

A transaction that recurs, such as rent. Each period counts by itself from its date on, not cleared, without anything written. A transaction that names the period takes its place:

```hueke
schedule %rent "Rent" @landlord
    from 2026-09-05
    every 1 month
    skip 2026-12
    override 2027-01 date 2027-01-08
    Expenses:Housing   15000 NTD
    Bank:Checking

2026-10-06 * %rent/2026-10 "October rent"
    Expenses:Housing   15800 NTD
    Bank:Checking
```

- Written in the root file. Template lines take no mark, cost, `[time]` or `%anchor`.
- `schedule %power ! "Electricity"`: nothing counts by itself; each period waits to be written, and is overdue after its date.
- A period's transaction has its own date, and no accounting time. It may write only what differs: `2026-11-05 * %rent/2026-11` alone is the template, cleared; with one line on a template account, that line replaces the template's. Lines that balance by themselves, or with one amount omitted, are taken exactly as written. A cancelled one (`#`) skips its period; a planned one (`!`) keeps it from counting by itself.
- Never write a period's transaction without its `%rent/2026-11`: it would count twice. `from` in the past counts every period since then.
- A new amount from some period on: `override 2027-01.. posting Expenses:Housing 16000 NTD`, one line per template line whose amount is written. New accounts: end the schedule with `until <date>` and write another one with its own anchor.
- A payment written without its period's anchor counts besides the period: `schedule.possible-duplicate` warns when the amounts are the same. Write `%rent/2026-11` on it.
- `hueke periods rent --at <time>` and `hueke planned --period <time> --at <time>` list what is due.

Spec: `dsl/records.md` "Schedules", `core/schedules.md`.

## Installments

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

- `follows <card anchor>`: each period is on the card's closing day, from the first one after the purchase. A loan paid from a bank account writes `from <date>` and `every 1 month` instead.
- With interest: `method amortized`, `rate 12%`, and a template line with `interest`. A new rate: `override n7..n12 rate 6%`.
- As with a schedule, each period counts by itself from its date on; `installment %phone ! "Phone"` turns that off, and a written transaction may hold only what differs.
- Each period is written with its number, `%phone/n1`. Paid off early: tag the repayment `#installment:phone` and add `skip n4..n12`.
- `hueke installments --at <day>` shows what is left.

Spec: `dsl/records.md` "Installments", `core/installments.md`.

## Group ledgers

A shared expense file (a trip with friends) starts with `module shared "description"` and `share @<entity> <ratio>` lines, and is read into the user's ledger through an account under a root of type `shared` with `source <path> as <name>`, `self @<entity>` and `map` lines. It is advanced; read `core/group-ledgers.md` before writing one.

## Not supported yet

These are reserved or specified but not implemented; `check` reports them as `syntax.unsupported` and the record that writes them is not loaded. Do not write them:

- `split` and `paid-by` under a posting (a group ledger takes `split` among its members), and `share`/`into` on a transaction; `rule` declarations.
- `follows` on a schedule; `first-period` on an installment; a period after an anchor that is not a card's, a schedule's or an installment plan's.
- `allow`, `deny`, `active` under an account.
- `budget` declarations, and `spread` under a transaction or a posting. Both words are keywords, so neither can be a one-segment account or a commodity code.

The option `--meta` does not work yet either: using it is a usage error.

Splitting a bill today: write each person's share as a receivable posting (see `recipes.md`).
