# Metadata

**Metadata** is what a ledger notes about its records beyond what Core computes with: an invoice number, a statement file, a channel. Each entry is a **key** and a value, and every value is text. A ledger may declare a key, to say what its values are and what to call it. This document covers metadata on records, the declarations of keys, and the types of their values.

## Features

| Feature | Status |
| --- | --- |
| Metadata on records | `implemented` |
| Metadata declarations | `implemented` |
| Metadata types | `implemented` |

## Concepts

**Metadata key**

| Field | Meaning |
| --- | --- |
| `key` | The key, as written before the colon in `;; key: value`. |
| `span` | Where it is declared; absent for a built-in key. |
| `type` | What its values are: `date`, `number`, `file`, `url` or `choice`; absent for a key whose values are any text. |
| `choices` | The values it takes, in the order written; only when `type` is `choice`. |
| `displayName` | The name to show, if declared. |
| `meta` | Metadata written under the declaration. |

- The **built-in key** `document` names the file a record is based on, such as a receipt or a statement. Its type is `file`.

## Behavior

### Metadata on records

Status: `implemented`

- Metadata stands on transactions, postings, Balance assertions, price records, and declarations that take it, which `option`, `account-root` and `include` do not. How it is written, and which record a line belongs to, is in [../dsl/lexical.md](../dsl/lexical.md), "Comments and metadata".
- A record's `meta` maps each key to its value, as text, whatever the key's type.
- Any key may be used without a declaration, also in strict mode.
- Metadata never changes balances. Queries read a posting's metadata with its transaction's (see [query.md](query.md), "Matched postings").

### Metadata declarations

Status: `implemented`

- A key is declared with `metadata <key>`, followed by optional `display-name <text>`, `type <type>`, `choice <text>` and metadata lines (see [../dsl/records.md](../dsl/records.md), "Declarations").
- Without `type`, the values of the key are any text. A declaration of `document` without `type` keeps the type `file`.
- `type choice` needs at least one `choice` line, and only it takes them. Each line adds one value.
- The ledger's `metadataKeys` lists the built-in key, then the declared ones in the order written. A declaration of the built-in key takes its place in the list.
- Declarations follow the rules of the others: only those of the root module take effect (see [modules.md](modules.md), "Declarations in included modules"), and a key declared twice keeps its first declaration (see [ledger.md](ledger.md), "Duplicate declarations"). The keys a group ledger declares hold for its own records only, and those of the ledger that refers to it do not hold there.

### Metadata types

Status: `implemented`

| Type | Its values |
| --- | --- |
| `date` | A time value (see [../dsl/records.md](../dsl/records.md), "Time values"), read with the ledger's time zone and week start: `2026-10-13`, `2026-10`, `2026-10-13T09:30`. A date in the year 9999, such as `9999-12-31`, fits too |
| `number` | A number or an expression, without a commodity, in the ledger's decimal and group marks (see [values.md](values.md)): `1,500.25` |
| `file` | A path written as in `include` (see [modules.md](modules.md), "Paths"), or a web address as for `url`. Core does not look whether the file exists |
| `url` | A web address: `http://` or `https://`, then text without whitespace |
| `choice` | Exactly one of the texts written in the `choice` lines |

- A value that is not one its key's type takes is `metadata.invalid-value`. The value stays as written, and the record counts as if the key had no type.
- The diagnostic stands at the line that writes the value. For a value at the end of a record's first line, its span is the record's.
- An empty value, as in `;; invoice_date:`, fits every type.
- Every value is checked where it is written, so once: what a period takes from its template, or a converted transaction from a group ledger, is not reported again. A value a later one of the same key replaces is checked as well.
- Values in a record or declaration that takes no effect because of where it stands, such as a declaration in an included module, are not checked. Those in a declaration that repeats an earlier one are.

## Examples

```hueke
metadata invoice_date
    display-name Invoice date
    type date
metadata channel
    type choice
    choice ATM
    choice Online banking

2026-10-12 * "Lunch"
    ;; invoice_date: 2026-10-13
    ;; channel: ATM
    ;; document: receipts/1012.pdf
    Expenses:Food     180 NTD
    Assets:Cash      -180 NTD
```

No diagnostics. The ledger's `metadataKeys` lists `document` (`type` `file`), `invoice_date` (`type` `date`, `displayName` "Invoice date") and `channel` (`type` `choice`, `choices` "ATM" and "Online banking").

| Changed in the text above | `check` |
| --- | --- |
| `;; invoice_date: not issued yet` | `metadata.invalid-value` on that line; the transaction loads, and its `meta` has `not issued yet` |
| `;; invoice_date:` | Nothing |
| `;; channel: atm` | `metadata.invalid-value` |
| `;; document: https://example.com/1012` | Nothing |
| `;; document: receipts/` | `metadata.invalid-value`: it names a folder |
| `metadata channel` twice | `declaration.duplicate` on the second |
| `type choice` without a `choice` line | `parse.syntax`; the declaration is not loaded |
| `type boolean` | `parse.syntax`; the declaration is not loaded |
