# Time

Every time written in a ledger is a **time value**: a point or an interval at some precision, in some IANA time zone. Records carry time on two **axes**: the effective time, when something happened or hit an account, and the accounting time, the period a transaction belongs to. This document covers how time values are written and read, time zones and daylight saving time, weeks, the axes, how times are compared, and the time predicates queries use.

## Features

| Feature | Status |
| --- | --- |
| Time values | `implemented` |
| Daylight saving time | `implemented` |
| Default time zone | `implemented` |
| Today | `implemented` |
| Weeks | `implemented` |
| Time axes | `implemented` |
| Comparing times | `implemented` |
| Points and periods | `implemented` |
| Time predicates | `implemented` |
| Times given to the API | `implemented` |

## Concepts

A time value becomes a UTC half-open interval `[start, end)`, while the local dates it covers are kept for calendar comparisons.

**Time value**

| Field | Meaning |
| --- | --- |
| `literal` | The text as written, such as `2026-12` or `2026-10-10..2026-10-13`. |
| `precision` | `year`, `quarter`, `month`, `week`, `day` or `time` (a time of day, to the minute): that of the first point of an interval. |
| `timezone` | The IANA zone name the value was read in. |
| `localDate` | The first local date covered. |
| `localEnd` | The last local date covered, inclusive. |
| `start`, `end` | The UTC interval `[start, end)`, to the minute, such as `2026-10-11T16:00Z`. |

## Behavior

### Time values

Status: `implemented`

| Written | Precision | Interval |
| --- | --- | --- |
| `2026` | year | The whole year |
| `2026-Q4` | quarter | The whole quarter: Q1 is January to March, Q2 April to June, Q3 July to September, Q4 October to December |
| `2026-10` | month | The whole month |
| `2026-W05` | week | The whole week (see "Weeks") |
| `2026-10-12` | day | The whole calendar day |
| `2026-10-12T09:30` | time | A point: an interval of length 0 |
| `a..b` | that of `a` | From the start of `a` to the end of `b` |

- A time of day is written to the minute and has precision `time`. Seconds are not written: `2026-10-12T09:30:15` is `parse.invalid-time`.
- A value may carry a zone (see [../dsl/records.md](../dsl/records.md), "Time values"), such as `2026-10-21T00:30[Asia/Tokyo]`. Zones are IANA names in their own case, never offsets: `asia/tokyo` and `+08:00` are unknown zones. A value without a zone uses the ledger's default time zone.
- `a..b` where `b` ends before `a` starts is `parse.invalid-time`.
- Values wrong from their text alone (`2026-13`, `2026-02-30`, `W00`, `W54`, `Q0`, `Q5`, `T25:00`) and unknown zones are `parse.invalid-time`.
- A record with a time error is not loaded; an error in a posting's time drops the whole transaction.
- Out of scope:
  - Times in the years 0000 and 9999, at the edges of the four-digit range. They may be read wrongly, or stop the ledger from loading.
  - Times in a period when the zone's offset is not a whole number of minutes, such as local mean time before a zone adopted standard time. Their UTC instants may be one minute off.

### Daylight saving time

Status: `implemented`

- A local time that does not exist in its zone (America/New_York 2026-03-08T02:30) is `time.nonexistent-local-time`.
- A local time that occurs twice (America/New_York 2026-11-01T01:30) is `time.ambiguous-local-time`. Write its UTC offset to pick one: `2026-11-01T01:30-04:00[America/New_York]` is the first, `-05:00` the second.
- A UTC offset may follow any time of day, and only a time of day: one on a date alone (`2026-10-12+08:00`), or one of 24 hours or more, is `parse.invalid-time`. It never changes the zone; it only has to be an offset the zone has at that local time, or the value is `time.offset-mismatch`: `2026-10-12T09:00+08:00` is valid with the default zone Asia/Taipei, `+09:00` is not.
- Date-only values are never affected.

### Default time zone

Status: `implemented`

| Source | Used when |
| --- | --- |
| The ledger setting `timezone` | Written once, with a known zone |
| The `timezone` option given when creating the ledger | The ledger sets none, or its setting is invalid or duplicated |
| UTC | Neither; `option.missing-timezone` is reported when the ledger does not write `timezone` at all, and the creation options give none. A `timezone` that is written but invalid or repeated does not report it |

- See [settings.md](settings.md), "Errors in settings", for errors in the setting itself.
- The `timezone` option given when creating the ledger is not checked. When it is not a known zone and the ledger sets none, every time without its own zone is `parse.invalid-time`.

### Today

Status: `implemented`

- Core never reads a clock. `now`, given when creating the ledger, says what time it is: an instant in ISO 8601 with its offset from UTC, `2026-11-05T09:00:00+08:00` or `2026-11-05T01:00:00Z`; seconds may be left out or have decimals; or a day, `2026-11-05`, which is that day in any time zone. Anything else throws.
- `today` on the ledger is the local date of `now` in the ledger's time zone, not the device's, so that the same moment is the same day on every device. It is absent when `now` is not given.
- Only schedules and installment plans depend on it: which periods are posted, and which are overdue (see [schedules.md](schedules.md), "Automatic posting" and "Fulfilling a period"). No query takes it as its time.

### Weeks

Status: `implemented`

- The first day of the week is the ledger setting `week-start` (see [settings.md](settings.md), "Settings").
- Week 1 is the week that contains January 1, counted from `week-start`. The week that contains the next January 1 is week 1 of the next year, so a year has 52 or 53 weeks and the last days of December may belong to the next year's week 1 (2026-12-29 can be 2027-W01).
- This rule applies to `monday` too; ISO 8601 week numbering is not used.
- A week that does not exist in its year under the ledger's week start (such as `W53` in a 52-week year) is `time.nonexistent-week`.

### Time axes

Status: `implemented`

| Axis | On | Meaning |
| --- | --- | --- |
| `accounting` | Transaction and Balance | The period the transaction belongs to. May be a month, a quarter, a year or an interval. On a Balance, it is only the accounting time of the transaction its `pad` generates (see [balance.md](balance.md), "`pad` assertions"). |
| `effective` | Transaction, posting and Balance | On a transaction: when it happened. On a posting: when the amount actually hit that account (bank value date, card posting date). |
| `txn-effective` | Transaction | The transaction's own effective time, ignoring the postings' own times. Used for calendar views. |

- **Inheritance.** A transaction without an accounting time uses its effective time. A posting without an effective time uses its transaction's.
- **A posting's effective time is one day or one moment**: precision `day` or `time`. It is never a week, a month, a quarter, a year or an interval (`a..b`), not even an interval within one day. The rule applies to the time the posting uses, whether written on it or inherited from its transaction. A violation is `posting.invalid-effective`, and the transaction is not loaded.
  - A transaction whose effective time is a period may have postings only when each of them writes its own time. Income and expense postings cannot, so such a transaction writes the period as its accounting time instead: `2026-10-01=2026-10`.
  - A transaction with no postings may have any effective time. The accounting time is not restricted.
- Postings have no accounting time of their own: all postings of a transaction share one accounting period, so income, expenses and equity agree.
- Postings on income and expense accounts (types `income` and `expense`) cannot have their own effective time, because they follow only the transaction's accounting time. Writing one is `posting.pnl-effective`; the written time is ignored. Accounts without a type are not checked.
- Metadata may hold dates, but a metadata date is never one of these axes: it changes no balance and no inheritance. A query may still compare and group by it, with the axis `meta:<key>` (see [query.md](query.md), "Metadata axes"). [specified]

**Axis by use**

Uses that need another axis than the API's default, `effective` (see [query.md](query.md), "Axis of a query"), must set it.

| Use | Axis |
| --- | --- |
| Income statement, primary-tag reports | `accounting` |
| Account balances and details, cash flow | `effective` (each posting's own time) |
| Balance assertions, reconciliation | `effective` |
| Calendar views | `txn-effective` |

### Comparing times

Status: `implemented`

- **Calendar comparison.** A query time is compared with a record by local dates, whatever the record's precision: the dates written in the ledger, in the record's own time zone. Query times never have a time of day (see "Times given to the API"). Example: a purchase in Tokyo at 2026-10-21T00:30 (UTC 2026-10-20T15:30) has local date 2026-10-21. A query for 2026-10-21 finds it; the balance at the end of 2026-10-20 does not include it.
- Sorting is described in [transactions.md](transactions.md), "Order of transactions".

### Points and periods

Status: `implemented`

- **A point** used by a balance or a Balance assertion is the **end** of its time value. A date D means the end of day D.
- Points are compared by local dates, like a query time with a record: two Balances whose days have the same local date are at the same point, even when their days are in different time zones, and an earlier local date is an earlier point.
- `until(D)` counts a record when it has ended by the end of D: its last local date (`localEnd`) is D or earlier, so an interval or a month counts only once it has ended.
- **Period reports do not spread amounts.** A record whose time is an interval (a yearly premium with accounting time `2026-07..2027-06`) shows in full in every period it overlaps. Such amounts cannot be added across periods.

### Time predicates

Status: `implemented`

A time filter compares the record's interval R on the query's axis with the query time Q.

| Predicate | Matches when |
| --- | --- |
| `within(Q)` | R lies entirely inside Q |
| `overlaps(Q)` | R and Q share some time |
| `covers(Q)` | R contains Q |
| `until(t)` | R has ended by the end of t: from the start of the ledger up to t (see "Points and periods") |

- A record that is a point is inside Q when its local date falls in Q; then both `within(Q)` and `overlaps(Q)` hold, and otherwise neither does.
- A record that is a point (length 0) never covers a query time.
- A week (`2026-W01`) or a quarter (`2026-Q4`) in a query is shorthand for the interval of days it covers.

### Times given to the API

Status: `implemented`

- Wherever the API takes a time, it accepts a time value or its text.
- Text is read with the ledger's default time zone and week start, and checked by exactly the rules for ledger text: `2026-13`, `2026-02-30` and `T25:00` are rejected, never adjusted.
- Text that cannot be read is a misuse of the API: the call throws an error whose message names the diagnostic code the same text would get in a ledger (`parse.invalid-time`, `time.nonexistent-local-time`, `time.ambiguous-local-time`, `time.nonexistent-week`, `time.offset-mismatch`).
- A query time (`within`, `overlaps`, `covers`, `until`, `reconcile`'s and `obligations`' `at`, `periods`' and `periodRange`'s `at` and `periods`' `range`, and `holdings`' `at` and `trades`' `range`) is a day, a week, a month, a quarter or a year, or an interval of those. A query time with a time of day is a misuse of the API: the call throws an error whose message names `query.time-of-day`. This code belongs to the API alone: a time of day is valid in a ledger, so `check` never reports it. Records keep their own times of day.
- The date given to `periodLabel` is narrower than a query time: a day alone, in text (see [query.md](query.md), "Period labels").
- Text is read before its time of day is checked, so text that cannot be read throws with its ledger code even when it has a time of day: `2026-03-08T02:30[America/New_York]` given to `within` names `time.nonexistent-local-time`. A time value given instead of text is checked only for a time of day.

## API

- `timeOnAxis(transaction, posting, axis)` returns the time a posting has on an axis (see "Time axes"). Queries order and filter postings by this time.
- `compareTime(a, b)` compares two time values in the order of transactions: negative when `a` comes first, positive when `b` does, and 0 when their times do not tell them apart, which leaves the order to whether the record is generated and to source position (see [transactions.md](transactions.md), "Order of transactions").
- `timeText(value, timezone)` writes a time value for display: as written, except that when it was read in a zone other than `timezone` and its text names no zone, each of its points is followed by its zone in brackets, as a time value is written (see [../dsl/records.md](../dsl/records.md), "Time values"). A time whose text names a zone is written as it is. Given the ledger's `settings.timezone`, it shows which times are read in another zone, such as those of a group ledger with its own `timezone` (see [group-ledgers.md](group-ledgers.md)).

| `timeText` of a value written | Read in | `timezone` | Result |
| --- | --- | --- | --- |
| `2025-01-26T20:11` | Asia/Tokyo | Asia/Taipei | `2025-01-26T20:11[Asia/Tokyo]` |
| `2025-03-25` | Asia/Tokyo | Asia/Taipei | `2025-03-25[Asia/Tokyo]` |
| `2025-03-01..2025-03-31` | Asia/Tokyo | Asia/Taipei | `2025-03-01[Asia/Tokyo]..2025-03-31[Asia/Tokyo]` |
| `2025-01-26T19:11` | Asia/Taipei | Asia/Taipei | `2025-01-26T19:11` |
| `2025-01-26T19:11[Asia/Taipei]` | Asia/Taipei | Asia/Tokyo | `2025-01-26T19:11[Asia/Taipei]` |

## Examples

The rows whose ledger time zone is not Asia/Taipei are loaded without the shared declarations.

| Ledger time zone | Written | `localDate` | `start` | `end` |
| --- | --- | --- | --- | --- |
| Asia/Taipei | `2026-10-12` | 2026-10-12 | 2026-10-11T16:00Z | 2026-10-12T16:00Z |
| Asia/Taipei | `2026-10` | 2026-10-01 | 2026-09-30T16:00Z | 2026-10-31T16:00Z |
| Asia/Taipei | `2026-10-21T00:30[Asia/Tokyo]` | 2026-10-21 | 2026-10-20T15:30Z | 2026-10-20T15:30Z |
| None, none given when creating the ledger | `2026-10-12` | 2026-10-12 | 2026-10-12T00:00Z, with `option.missing-timezone` | 2026-10-13T00:00Z |
| None, Asia/Tokyo given when creating the ledger | `2026-10-12` | 2026-10-12 | 2026-10-11T15:00Z | 2026-10-12T15:00Z |
| America/New_York | `2026-03-07T12:00`, `2026-03-09T12:00` | — | 2026-03-07T17:00Z, 2026-03-09T16:00Z | — |

| Written | Result |
| --- | --- |
| `2026-02-30`, `2026-13`, `2026-10-12T25:00` in a ledger | `parse.invalid-time`; the transaction is not loaded |
| `2026-03-08T02:30[America/New_York]` | `time.nonexistent-local-time` |
| `2026-11-01T01:30[America/New_York]` | `time.ambiguous-local-time` |
| `2026-12-30=2026-W53` | `time.nonexistent-week`: 2026 has 52 weeks |
| `2026-10 * "October building fee"` with postings on `Expenses:Housing` and `Bank:Checking` | `posting.invalid-effective` on the transaction: both postings inherit a month; the transaction is not loaded. `2026-10-01=2026-10` loads |
| `Bank:Checking -100 NTD [2026-10-10..2026-10-12]` | `posting.invalid-effective` on the posting; the transaction is not loaded |
| `2026-13` given to `query(ledger).within(…)` | Throws; the message names `parse.invalid-time` |
| `2026-10-12T09:00..2026-10-12T10:00` given to `query(ledger).within(…)` | Throws; the message names `query.time-of-day` |

```hueke
2026-11-30=2026-12 * "Prepaid December rent"
    Expenses:Housing     15000 NTD
    Bank:Checking       -15000 NTD [2026-12-02]
```

The expense is in December's income statement (`accounting` axis), not November's. `Bank:Checking` is 0 at 2026-12-01 and −15000 at 2026-12-02.

```hueke
2026-07-01=2026-07..2027-06 * "Yearly insurance premium"
    Expenses:Insurance     12000 NTD
    Bank:Checking         -12000 NTD
```

On the `accounting` axis, `overlaps("2026-10")` finds it and `within("2026-10")` does not. The income statements for October and for November each show 12000 NTD.

```hueke
2026-10-12T10:00 * "Coffee"
    Expenses:Food     100 NTD
    Assets:Cash      -100 NTD

2026-10-12T18:00=2026-10-12T09:00..2026-10-12T18:00 * "Shift meal allowance"
    Assets:Cash        200 NTD
    Income:Allowance  -200 NTD
```

The shift is paid at 18:00; the shift itself is its accounting time. On the `accounting` axis, `within("2026-10-12")` and `overlaps("2026-10-12")` find both. `covers("2026-10-12")` compares local dates, so it finds the shift (its local dates are 2026-10-12 to 2026-10-12) but not the coffee, a point.

| Transactions on | `week-start sunday`: `2026-W01` | Default: `2026-W01` | Default: `2025-W52` |
| --- | --- | --- | --- |
| 2025-12-27, 2025-12-28, 2026-01-03, 2026-01-04, 2026-12-28 | 2025-12-28, 2026-01-03 | 2026-01-03, 2026-01-04 | 2025-12-27, 2025-12-28 |

2026-12-28 is in `2027-W01` under both week starts.
