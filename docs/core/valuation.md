# Valuation

**Valuation** expresses what one commodity is worth in another. Its prices come from the ledger: the prices and costs written on postings, and **price records**, which state a price at a time without moving anything. A **price table** given by the caller can replace them (`override`) or fill in where the ledger has none (`fallback`). For one pair of commodities, the held commodity and the **quote** commodity it is reported in, Core lists the **trades** between them with their cost and realized gain, and the **holdings** at a point with their quantity, average cost and, when asked, their value and unrealized gain. Valuation is a view: it generates no postings. This document covers price records, how a price is chosen, price tables, the history of a commodity's prices, the price at a point, converting amounts, writing a price record, where a value comes from, cost and gains, and the functions `prices`, `priceAt`, `convert`, `addPrice`, `trades` and `holdings`.

## Features

| Feature | Status |
| --- | --- |
| Price records | `implemented` |
| Prices from the ledger | `implemented` |
| Price tables | `implemented` |
| Price history | `implemented` |
| Price at a point | `implemented` |
| Converting amounts | `implemented` |
| Writing a price record | `implemented` |
| Value sources | `implemented` |
| Cost and gains | `implemented` |
| `trades` | `implemented` |
| `holdings` | `implemented` |

## Concepts

All amounts in these rows are in the quote commodity; quantities are in the held commodity.

**Trade row** (one row of `trades`)

| Field | Meaning |
| --- | --- |
| `transaction`, `posting` | The IDs of the transaction and of the posting on the held commodity. |
| `effective` | The posting's effective time. |
| `quantity` | The change in the held commodity: positive for a purchase, negative for a sale. |
| `unitPrice`, `total` | The price per unit and in total; absent when the posting has no price in the quote commodity, and none that `convertCosts` converts to it. |
| `cost` | The cost of what was bought, or of the part sold; absent when it cannot be known. |
| `realized` | For a sale only; absent when it cannot be known (see "Cost and gains"). |
| `averageCost` | The average cost per unit after this row; absent when it cannot be known, or when nothing is held any more. |

**Holding** (one row of `holdings`)

| Field | Meaning |
| --- | --- |
| `commodity`, `quote` | The held commodity and the quote commodity. |
| `at` | The point. |
| `quantity` | The quantity held at `at`. |
| `cost`, `averageCost` | The cost of what is held, and per unit; absent when it cannot be known. When nothing is held, `cost` is zero and `averageCost` is absent. |
| `unitPrice`, `value` | The price per unit and the value of the quantity; absent without valuation or without a price. |
| `unrealized` | `value − cost`; absent when either is. |
| `valueSource` | Where the value came from: `ledger`, `override`, `fallback` or `cost` (see "Value sources"); absent without valuation or without a value. |

**Price record** (one of the ledger's `prices`)

| Field | Meaning |
| --- | --- |
| `commodity` | The priced commodity. |
| `quote` | The commodity the price is in. |
| `unitPrice` | The price of one unit of `commodity`, in `quote`. Always positive. |
| `effective` | Its time: one day or one moment. |
| `source`, `span` | The module it is written in, and where. |
| `meta` | Its metadata. |
| `origin` | Its Raw record. |

**Price table**: a list of entries, each a `commodity`, a `quote` and a `unitPrice`: one unit of `commodity` is worth `unitPrice` of `quote`. It is given to a call, as `override` or `fallback` (see "Price tables"), and is never written to the ledger. An entry has no time: it holds at every point.

**Price row** (one row of `prices`): one price the ledger gives between two commodities.

| Field | Meaning |
| --- | --- |
| `effective` | When it holds: the posting's effective time, or the price record's. |
| `commodity`, `quote` | The commodity asked about, and the other commodity. |
| `unitPrice` | One unit of `commodity` in `quote`. |
| `basis` | `posting` or `price`: a posting's price or cost, or a price record. |
| `written` | Whether `unitPrice` is as written: a price record, or a posting's unit price (`@`) or unit cost (`{…}`). A total (`@@`, `{{…}}`) divided by the quantity, the price of a posting Core generated, converted or took from a template, or a price turned around, is not. |
| `transaction`, `posting` | For a posting: the IDs of its transaction and of the posting. |
| `source`, `span` | For a price record: where it is written. |

**Conversion** (the result of `convert`)

| Field | Meaning |
| --- | --- |
| `amount` | The amounts that convert, added up in the quote commodity. |
| `unconverted` | The amounts given that do not convert, as given, in their order. |

**Price quote** (the result of `priceAt`)

| Field | Meaning |
| --- | --- |
| `commodity`, `quote`, `at` | What was asked. |
| `unitPrice` | One unit of `commodity` in `quote` at the end of `at`, multiplied along the path. |
| `basis` | `ledger` when every step comes from the ledger; `override` when some step comes from `override` and none from `fallback`; `fallback` when some step comes from `fallback`. |
| `steps` | The path from `commodity` to `quote`, one step per pair: its `commodity`, `quote` and `unitPrice`, and its `basis`: `posting`, `price`, `override` or `fallback`. A step from the ledger also has the fields of its price row: `effective`, `written`, and `transaction` and `posting`, or `source` and `span`. A step from a price table has `written` true when it is the entry as given, false when turned around. |

## Behavior

### Price records

Status: `implemented`

A price record, such as `2026-11-27 price USD 32.1 NTD`, states that one unit of USD is worth 32.1 NTD at that time (see [../dsl/records.md](../dsl/records.md), "Price records"). It moves nothing: it is not a transaction, takes no part in balances or balancing, and is only read by valuation.

- Its time is one day or one moment. A week, month, year or interval is `price.invalid-time`, and the record is not loaded.
- Its unit price must be positive: zero or a negative price is `price.not-positive`, and the record is not loaded. A price record has no sign to drop, unlike a posting's price.
- A price in the priced commodity itself, such as `price USD 1 USD`, is `price.same-commodity`, and the record is not loaded.
- Its commodities are uses like any other: an undeclared one is created as in [ledger.md](ledger.md), "Declarations and strict mode". Like prices and costs, it does not count toward inferred precision (see [commodities.md](commodities.md), "Inferred precision").
- Two price records of one pair, in either direction, at the same time are `price.duplicate`, reported on the later one in ledger order (module order, then source position); the later one is used.
- Price records in included modules count as those of the root module. A group ledger holds none (see [group-ledgers.md](group-ledgers.md), "Group ledgers").
- Price records have no IDs, occurrence or status.

### Prices from the ledger

Status: `implemented`

The ledger's price of commodity X in commodity Q at a point is the latest of these, at or before the point:

- A posting that involves both X and Q through its amount and its price or cost. A posting with both a price and a cost gives its price (see [values.md](values.md), "Prices and costs"). Either side may be X: `1000 NTD @@ 4600 JPY` also gives the price of JPY in NTD, as the reciprocal. Only `occurred` postings give prices. A posting of quantity zero, or whose price or cost is zero, gives none.
- A price record of X in Q, or of Q in X, as the reciprocal.

Which one is latest:

- Postings follow the order of postings in [query.md](query.md), "Ordering", on the effective axis. A price record's time sorts in the same way, at its end: `2026-10-01 price …` comes after a posting at `2026-10-01T09:00`.
- At the same time, a price record comes after the postings: it is written for valuation, and wins. Price records at the same time follow ledger order.
- A posting's unit price is its price (or cost) total over its quantity, without signs.

Paths:

- Without a direct price, the price goes through other commodities, such as AAPL to USD to NTD, along the path with the fewest steps. Among paths of the same length, the one whose commodity codes sort first, step by step, is used. Each step is the latest price of its pair at the point.
- The price along a path is exact: each step's unit price is multiplied as a fraction (see [values.md](values.md), "Arithmetic").
- When no path exists, even with the price tables (see "Price tables"), X is not valued.
- A view that returns diagnostics with its result, `holdings`, then returns `valuation.missing-price`.

### Price tables

Status: `implemented`

A call that values may take two price tables. They change only that call's result.

- **`override`** replaces the ledger's prices: an entry is the price of its pair, in either direction, at every point, whatever the ledger says. Its entries are steps of paths like the ledger's prices. It is for trying out a price, such as today's value at another rate.
- **`fallback`** is used only when the ledger and `override` give no path from X to Q. The path is then searched again with `fallback`'s entries added as steps, with the same rules; a pair that the ledger or `override` already prices keeps that price. It is for prices kept outside the ledger, such as a platform's table of rates, used when the ledger has nothing to go by.
- A table with two entries for one pair, in either direction, an entry whose commodity and quote are the same, or one whose unit price is not a positive value (see [values.md](values.md), "Arithmetic") is a misuse: the call throws.

### Price history

Status: `implemented`

`prices` lists every price the ledger gives between one commodity and the others, as "Prices from the ledger" reads them, so that a reader can show a commodity's history of exchange.

- Each posting that gives a price, and each price record, that involves the commodity gives one row, turned to read as the commodity in the other: `1000 NTD @@ 4600 JPY`, asked about JPY, gives one JPY at 5/23 NTD.
- With a quote, only rows with that other commodity are listed. Without one, rows in every other commodity are.
- Rows are in the order of "Prices from the ledger": the later of two rows at the same time is the one a valuation at that time would use.
- A range limits which rows are listed, read as `within` is.
- Price tables are not listed: they have no time.

### Price at a point

Status: `implemented`

`priceAt` gives the price of one commodity in another at the end of a point, as valuation would use it, with the path it took, so that a reader can show the current value and where it comes from.

- The path and the unit price are those of "Prices from the ledger", with the price tables of "Price tables".
- Without a path, there is no quote.
- A commodity in itself is priced 1, with no steps.

### Converting amounts

Status: `implemented`

`convert` adds up amounts in several commodities as one amount in a quote commodity at a point, so that a reader can show a total, such as a balance or a period's spending, in one commodity.

- Each amount in the quote commodity counts as it is. Each other amount is multiplied by the price of its commodity in the quote at the end of the point, as `priceAt` gives it, with the same price tables; the products are exact.
- An amount whose commodity has no path is left out of `amount` and listed in `unconverted`. With nothing that converts, `amount` is zero.
- It only converts what it is given: which prices hold when, such as converting a period's spending at the period's end or each posting at its own time, is the caller's choice.

### Writing a price record

Status: `implemented`

`addPrice` gives the text patch (see [ledger.md](ledger.md), "Text patches") that adds one price record to a module of the ledger, such as a price entered by hand or one fetched by a platform, so that the platform never writes ledger text itself.

- The record is added as [ledger.md](ledger.md), "Writing records", describes: to one of the ledger's `modules`, appended at the end in canonical form.
- The unit price is written in the ledger's decimal and group marks; a value that is a fraction is written as an expression, such as `(100/3)`.
- Metadata, when given, is written under the record, one key per line, in the order given.
- The time is text, read as a ledger time in the ledger's default time zone: one day or one moment, such as `2026-11-27` or `2026-11-27T13:30`.
- It refuses what would not read back as the same price record: a time that is not one day or one moment, a commodity priced in itself, a unit price that is not a positive value, a commodity code, metadata key or metadata value that cannot be written, or a metadata key given twice. It does not check whether a record of the same pair is already at that time: loading the result then reports `price.duplicate`, as for any text.

### Value sources

Status: `implemented`

`holdings` values nothing unless asked: by default it gives quantity and cost only, and never `valuation.missing-price`. When asked, the value comes from one source:

| `value` | Unit price and value | `valueSource` |
| --- | --- | --- |
| `ledger` | The price at `at`, as in "Prices from the ledger", with the price tables given | `ledger`, `override` or `fallback`: the `basis` of that price (see "Price at a point") |
| `cost` | Value = cost and unit price = average cost, so `unrealized` is zero; nothing when the cost is not known | `cost` |

- `trades` takes no value source: its prices are those of each posting.
- `convertCosts` (see "Cost and gains") converts at the ledger's prices of each posting's own time, with `fallback` when it is given; `override` is for trying out a price now, and is not used.

### Cost and gains

Status: `implemented`

Cost and gains are computed for one held commodity X and one quote Q, over the accounts given, taken together as one holding with one average cost. Without accounts, they are the accounts of type `asset` (see [accounts.md](accounts.md)): over every account of the ledger, what an expense receives would offset what the asset account paid, and nothing would ever leave.

- The postings in X on those accounts, sub-accounts included, are taken in the order of postings in [query.md](query.md), "Ordering", on the effective axis. Only `occurred` postings count, and a posting of quantity zero does not.
- **Moves.** Within one transaction, postings without a price that increase X and those that decrease it are moves between the given accounts, and offset each other, whenever each takes effect: they change neither the quantity nor the cost, and give no row. When one side is larger, only what is left of it counts; the postings written first are offset first, and a posting offset in part counts with the matching proportion of its cost. A posting with a price is a trade, and is never offset.
- **Purchase** (X increases): the cost is the posting's weight in Q: its cost when written, otherwise its price. Fees in the same transaction are not included; to include them, write the cost.
- **Sale** (X decreases): the cost of the part sold is the posting's cost when written, otherwise the average cost times the quantity. `realized` is the price, the amount sold for, minus that cost. A sale without a price, such as yen spent on lunch, is sold at cost: `realized` is zero.
- **Average cost** is the total cost held over the quantity held. A purchase adds its cost; a sale removes the cost of the part sold. When the quantity returns to zero, the average starts over.
- **Rounding.** The cost of what is bought or sold, and an amount `convertCosts` converts, is rounded to 12 decimal places, half away from zero, when it has more. Otherwise each sale at the average cost would add digits to the exact fraction of every later one. What a sale removes is what its row says, so no cost is lost or made. The figures worked out from these, such as `averageCost`, are exact.
- **Costs in other commodities.** A purchase whose weight is not in Q, or that has neither price nor cost, such as an opening balance moved in from another account, adds its quantity but no cost; the cost held and `averageCost` are then unknown from that point until the quantity returns to zero. So they are after a sale whose written cost is not in Q. A sale whose price is not in Q has no `realized`, but the cost held stays known. With the option `convertCosts`, a price or cost in another commodity is converted to Q at the price at the end of the posting's own day, as in "Prices from the ledger", and a purchase with neither, such as dollars received for shares sold, costs what its quantity is worth in Q at that price; what cannot be converted counts as not in Q.
- **Negative quantities** (short positions) are not covered: a posting that leads to a quantity below zero, or from below zero to zero, has no cost or gain, and no cost is held while the quantity is below zero. A posting that takes the quantity from below zero to above it is split at zero: the part up to zero closes the negative stretch; the part above zero is a new purchase, with the matching proportion of the posting's cost, which is the row's `cost`.
- **Warnings.** A result that leaves out a cost or a gain returns why, at most once per code and commodity, naming the first posting responsible: `valuation.incomplete-cost` when it cannot be known in Q, `valuation.negative-position` when the quantity is below zero. `trades` looks at the rows it lists, `holdings` at what is held at the point.
- Balancing does not change: a sale without a written cost still balances at its price. A gain is recorded in the ledger only when the user writes it.

### `trades`

Status: `implemented`

- It lists one row per posting that changes the quantity in "Cost and gains", in that order, whether or not it involves Q.
- A range limits which rows are listed; the average cost is still computed from the beginning of the ledger.

### `holdings`

Status: `implemented`

- It gives the holding of X at the end of `at` (see [time.md](time.md), "Points and periods"), on the given accounts, sub-accounts included.
- Without X, it gives one row for each commodity other than Q that the accounts hold in a quantity other than zero at `at`, sorted by commodity code. Each row is computed as if it had been asked for alone.
- With X, it gives one row even when nothing is held.
- With a value source, each row adds `unitPrice`, `value`, `unrealized` and `valueSource`, as in "Value sources". `valueSource` is the source the value actually came from.

## API

- `prices(ledger, { commodity, quote, range })` returns the price rows of `commodity` (see "Price history"). `commodity` is required; `quote` is optional; `range` is a time or an interval, read as `within` is. It throws before initialization, without `commodity`, and when a time is rejected (see [time.md](time.md), "Times given to the API").
- `priceAt(ledger, { commodity, quote, at, override, fallback })` returns the price quote, or nothing when no path exists (see "Price at a point"). `commodity`, `quote` and `at` are required; `override` and `fallback` are price tables. It throws as `prices` does, and when a table is a misuse (see "Price tables").
- `convert(ledger, { amounts, quote, at, override, fallback })` returns the conversion (see "Converting amounts"). `amounts`, `quote` and `at` are required. It throws as `priceAt` does.
- `addPrice(ledger, { source, at, commodity, quote, unitPrice, meta })` returns the text patch that adds the price record (see "Writing a price record"). `meta` is an optional list of `[key, value]` pairs. It throws before initialization, when `source` is not one of the ledger's modules or was never loaded, and on anything refused.
- `trades(ledger, { commodity, quote, accounts, range, convertCosts, fallback })` returns `rows`, the trade rows, and `diagnostics`, the `valuation.*` warnings of this result. `commodity` and `quote` are required; `accounts` defaults to every asset account, as an empty list does; `range` is a time or an interval, read as `within` is; `convertCosts` defaults to false. It throws before initialization, without `commodity` or `quote`, when the two are the same, when a time is rejected (see [time.md](time.md), "Times given to the API"), and when a table is a misuse.
- `holdings(ledger, { commodity, quote, accounts, at, convertCosts, value, override, fallback })` returns `holdings`, the holding rows, and `diagnostics`. `quote` and `at` are required; `commodity` is optional; `value` is `"ledger"` or `"cost"`, and without it nothing is valued, whatever tables are given. It throws as `trades` does, and without `at`.
- The ledger's price records are its `prices` (see [ledger.md](ledger.md), "Concepts").
- The `valuation.*` warnings are never returned by `check` (see [diagnostics.md](diagnostics.md), "Codes returned with results").

## Examples


```hueke
2026-10-01 * "Buy"
    Assets:Broker    10 AAPL @ 150 USD
    Bank:USD       -1500 USD

2026-10-05 * "Buy more"
    Assets:Broker    10 AAPL @ 170 USD
    Bank:USD       -1700 USD

2026-10-10 * "Sell"
    Assets:Broker    -5 AAPL @ 180 USD
    Bank:USD         900 USD

2026-10-12 * "Exchange"
    Bank:USD        -100 USD @ 32 NTD
    Bank:Checking   3200 NTD
```

| Call | Result |
| --- | --- |
| `trades(ledger, { commodity: "AAPL", quote: "USD", accounts: ["Assets:Broker"] })` | Three rows: +10, unit price 150, total 1500, cost 1500, average 150; +10, unit price 170, total 1700, cost 1700, average 160; −5, unit price 180, total 900, cost 800, realized 100, average 160 |
| `holdings(ledger, { commodity: "AAPL", quote: "USD", accounts: ["Assets:Broker"], at: "2026-10-12" })` | Quantity 15, cost 2400, average cost 160; no value |
| The same with `value: "ledger"` | Unit price 180, value 2700, unrealized 300, `valueSource` `ledger` |
| The same with `value: "ledger"` and `override: [{ commodity: "AAPL", quote: "USD", unitPrice: "175" }]` | Unit price 175, value 2625, unrealized 225, `valueSource` `override` |
| The same with `value: "cost"` | Value 2400, unrealized 0 |
| `holdings(ledger, { commodity: "AAPL", quote: "NTD", accounts: ["Assets:Broker"], at: "2026-10-12", value: "ledger" })` | Cost and average cost absent, with `valuation.incomplete-cost`: the costs are in USD. The value goes AAPL → USD → NTD: 15 × 180 × 32 = 86400 NTD |
| The same with `convertCosts: true` | Each cost converted at the USD price of its own time. No price of USD in NTD exists before 2026-10-12, so `valuation.incomplete-cost` remains |
| `holdings(ledger, { quote: "USD", accounts: ["Bank:USD"], at: "2026-10-12" })` | No rows: `Bank:USD` holds only USD |

**Moves, spending and short positions**, asked about AAPL in USD, or JPY in NTD, without accounts

| Transactions, in order | Result |
| --- | --- |
| Buy 10 AAPL at 150 USD in `Assets:Broker`; move them to `Assets:Other` | One row; 10 held at 1500 USD |
| Buy 10 AAPL at 150 USD; move them, `Assets:Broker -10 AAPL`, `Assets:Other 9 AAPL`, `Expenses:Fees 1 AAPL` | A second row, −1 from the posting on `Assets:Broker`, cost 150, realized 0; 9 held at 1350 USD |
| Buy 5000 JPY for 1000 NTD; spend 500 JPY on `Expenses:Food` | A second row, −500, cost 100 NTD, realized 0; 4500 held at 900 NTD |
| Buy 5 AAPL at 150 USD; sell 8 at 180; buy 10 at 170 | The sale has no cost, realized or average, with `valuation.negative-position`; the last row has cost 1190, for the 7 above zero, and average 170 |

**A price written on the other side, and two prices at once**

```hueke
2026-10-29 * "Got yen"
    Assets:Cash    10000 JPY
    Income:Other  -10000 JPY

2026-10-30 * "Changed some back"
    Bank:Checking   1000 NTD @@ 5000 JPY
    Assets:Cash    -5000 JPY
```

`holdings(ledger, { commodity: "JPY", quote: "NTD", accounts: ["Assets:Cash"], at: "2026-10-31", value: "ledger" })` gives quantity 5000, unit price 0.2, value 1000 NTD, with `valuation.incomplete-cost`: the income has no price in NTD.

Two exchanges on 2026-10-01 without a time of day, `%fx-a` at 32.0 NTD and `%fx-b` at 32.5 NTD per USD, are at the same moment: the price is 32.5, from `fx-b`, written after `fx-a`. Writing times on the headers decides the order instead.

A purchase of `1.250 GOLD @@ 3250000 KRW` in a ledger with no trade between KRW and NTD, valued in NTD, gives no value for GOLD and `valuation.missing-price`.

**Price records and price tables**

```hueke
2026-10-01 * "Exchange"
    Bank:USD        1000 USD @ 32 NTD
    Bank:Checking  -32000 NTD

2026-10-15 price USD 32.5 NTD
    ;; source: rate.bot.com.tw

2026-10-20 * "Exchange more"
    Bank:USD         500 USD @@ 16100 NTD
    Bank:Checking  -16100 NTD

2026-10-31 price USD 32.3 NTD
```

| Call | Result |
| --- | --- |
| `prices(ledger, { commodity: "USD" })` | Four rows in NTD: 2026-10-01, 32, `posting`, `~1`; 2026-10-15, 32.5, `price`; 2026-10-20, 32.2, `posting`, `~2`; 2026-10-31, 32.3, `price` |
| `prices(ledger, { commodity: "NTD", quote: "USD", range: "2026-10-01..2026-10-15" })` | Two rows in USD: 0.03125 and 2/65 |
| `priceAt(ledger, { commodity: "USD", quote: "NTD", at: "2026-10-16" })` | 32.5, `basis` `ledger`, one step from the price record of 2026-10-15 |
| `priceAt(ledger, { commodity: "USD", quote: "NTD", at: "2026-10-31", override: [{ commodity: "NTD", quote: "USD", unitPrice: "0.03" }] })` | 100/3, `basis` `override`: the entry is turned around |
| `priceAt(ledger, { commodity: "JPY", quote: "NTD", at: "2026-10-31", fallback: [{ commodity: "JPY", quote: "USD", unitPrice: "0.0067" }] })` | 0.21641 NTD, `basis` `fallback`: JPY → USD from `fallback`, then USD → NTD from the price record of 2026-10-31 |
| The same without `fallback` | No quote |
| `priceAt(ledger, { commodity: "USD", quote: "NTD", at: "2026-10-31", fallback: [{ commodity: "USD", quote: "NTD", unitPrice: "30" }] })` | 32.3, `basis` `ledger`: the ledger has a price, so `fallback` is not used |
| `convert(ledger, { amounts: [{ value: "100", commodity: "USD" }, { value: "500", commodity: "NTD" }, { value: "2", commodity: "GOLD" }], quote: "NTD", at: "2026-10-31" })` | `amount` 3730 NTD; `unconverted` the 2 GOLD |
| The `written` of `prices(ledger, { commodity: "USD" })` | True, true, false, true: the price of 2026-10-20 is a total over 500 |

| Price record | Result |
| --- | --- |
| `2026-10 price USD 32 NTD` | `price.invalid-time`; not loaded |
| `2026-10-15 price USD 0 NTD` | `price.not-positive`; not loaded |
| `2026-10-15 price USD 1 USD` | `price.same-commodity`; not loaded |
| A second `2026-10-15 price NTD 0.03 USD` | `price.duplicate`; at 2026-10-15 and after, the price of USD is 100/3 NTD until the next one |

`addPrice(ledger, { source: "main.hueke", at: "2026-11-27", commodity: "USD", quote: "NTD", unitPrice: "32.15", meta: [["source", "rate.bot.com.tw"]] })` on this ledger gives one insertion at the end of `main.hueke`: a blank line, `2026-11-27 price USD 32.15 NTD`, then `    ;; source: rate.bot.com.tw`, each ending with a line break. With `unitPrice: "100/3"`, the line is `2026-11-27 price USD (100/3) NTD`; with `at: "2026-11"` or `unitPrice: "0"`, it throws.
