# Hueke ledgers

Hueke keeps a ledger in plain-text `.hueke` files. Everything it knows is written in those files: transactions, Balance assertions, cleared marks, IDs. Reading is done with the `hueke` command; writing is done by editing the text, then checking it with `hueke check`.

- Syntax of the files: [references/syntax.md](references/syntax.md). Read it before writing anything.
- Entries for common situations: [references/recipes.md](references/recipes.md).
- The full specification: https://github.com/stellarator-studio/hueke/blob/main/docs/README.md. Features marked `specified` or `draft` there do not work yet.

## Running `hueke`

The command comes from the npm package `@hueke/hueke` (Node 22.12 or later). Use `hueke` when it is on the `PATH`, otherwise `npx @hueke/hueke`.

```sh
hueke <command> [arguments] --file <root file> [--root <dir>] [options]
```

- `--file` is required: the ledger's **root file**, a `.hueke` file that no other file names in an `include` line (or in a `source` line, which reads a group ledger). List the `.hueke` files and their `include` and `source` lines to find it; when there are several roots, ask which ledger the user means.
- `--root` is the directory include paths start from; default the current directory. The root file must be inside it. In an Obsidian vault, use the vault folder.
- `hueke <command> --help` lists a command's options. Use `--format csv` to read results reliably; `reconcile` and `register` print tables only.
- `hueke: no account "<name>"` on standard error means an account argument matches no account of the ledger: check its spelling instead of reading the empty result as zero.
- Exit status: 0 success, 1 `check` found an error, 2 usage error (message on standard error). Commands other than `check` still print their result when the ledger has errors, then list the warnings and errors on standard error.

| Command | Use |
| --- | --- |
| `check` | Every diagnostic: `<file>:<line>:<col>: <severity> <code>: <message>` |
| `balance [account…]` | Balances per account, with subtotals. `--depth n` limits the depth |
| `query [account…]` | Matching postings, one row each |
| `register [account…]` | Balances, each followed by its postings |
| `reconcile <account> --at <day>` | Opening, postings, closing and the uncleared postings of one account; `--balance` adds a running balance; on a card with a billing cycle, one view per statement |
| `obligations [account…]` | What others owe the user and what the user owes: original, repaid, remaining |
| `periods <anchor> --at <day>` | A card's statements: closing and due dates, amount, paid, remaining, overdue. For a schedule's or an installment plan's anchor, its periods: paid, skipped, planned or overdue |
| `installments [<plan>…] --at <day>` | Installment plans: borrowed, repaid, remaining, periods paid |
| `planned [<schedule>…] --period <time> --at <day>` | The payments of schedules and installment plans still to come or overdue; those whose date has passed count in every command unless marked `!`. `--now <day>`, on any command, says which day it is |
| `trades <commodity> [account…] --in <commodity>` | Purchases and sales of a stock or currency: price, cost, realized gain, average cost |
| `holdings [commodity] [account…] --in <commodity> --at <day>` | What is held, with its cost; `--value ledger` adds value and unrealized gain at the ledger's prices, `--price AAPL=175` at a given one |
| `group '#scope:anchor'` or `group '^anchor'` | A record and every record tagged with its anchor |

Filters for `balance`, `query` and `register`, combined with AND:

| Option | Meaning |
| --- | --- |
| `--period <time>` | Records inside a day, week, month, quarter, year or range: `2026-10`, `2026-Q4`, `2026-W45`, `2026-10-01..2026-12-31` |
| `--at <time>` | Everything up to the end of that time |
| `--axis accounting` | Use the accounting time. **Required for income and expense reports** (what a month earned or spent); the default, `effective`, is for account balances and cash flow |
| `--who <entity>`, `--tag tag:<name>`, `--primary <anchor>`, `--id <id>` | By person, tag, primary tag, record ID |
| `--status none` or `cleared`, `--planned`, `--cancelled` | By cleared mark; planned or cancelled records instead of the ones that happened |
| `--name` | Show display names in place of IDs |
| `--all` | Also list settled receivables and payables (`balance`, `register` and `obligations`, not `query`) |

Query times are dates, never times of day. Account arguments include sub-accounts, but not other roots: for everything held and owed, name every asset and liability root, those declared with `account-root` (such as `Bank`) included.

Typical questions:

```sh
hueke balance Expenses --file main.hueke --axis accounting --period 2026-10 --depth 2   # October spending by category
hueke balance Assets Bank Liabilities --file main.hueke --at 2026-10-31                  # what is held and owed
hueke query Expenses:Food --file main.hueke --axis accounting --period 2026-10 --format csv
hueke obligations --file main.hueke --name                                               # who owes what, as recorded in the whole ledger; add --at for a day
hueke reconcile Bank:Checking --file main.hueke --at 2026-10-31 --balance
hueke periods card --file main.hueke --at 2026-11-12                                      # card statements
```

For `trades` and `holdings`, `--in` is the commodity costs and gains are shown in. Costs written in another one are unknown there unless `--convert-costs` is given; a `valuation.*` warning on standard error says which figure is missing and why. Their tables round long figures, such as an average cost; `--format csv` gives them exactly.

Amounts are exact decimals. Do not add them up in your head or with floating-point code: ask `hueke` for the total (`balance` with filters), or write the sum as an expression in the ledger, such as `(1200 + 380) NTD`.

## Writing to the ledger

`hueke` never writes files. You edit the text yourself, following [references/syntax.md](references/syntax.md), and let `hueke check` judge the result.

1. **Run `hueke check` first** and keep its output, so you can tell the problems you add from those already there.
2. **Read the ledger's conventions** before writing: the account names, commodities and entities already in use (`hueke balance --file … --format csv`, the `account`, `commodity` and `entity` declarations in the root file), how descriptions are written, and which file new records go to. Reuse existing account names; do not invent a new `Expenses:` branch when one fits. Ask when no account fits.
3. **Write in the canonical form**, as in the examples: four spaces before postings, eight before a posting's own lines; within a transaction, the posting amounts end in one column, so the line with the least room has exactly two spaces before its number (count characters, a Chinese or Japanese one as one); the ledger's group mark every three digits (`1,200 NTD`); commodity codes rather than aliases; one space between other parts.
4. **Put records where the user keeps them.** Usually the file for that month or the root file; follow what is there. Declarations (`option`, `account`, `commodity`, `entity`, `metadata`, `account-root`) take effect only in the root file.
5. **Run `hueke check` again.** Every new diagnostic is yours to fix before you finish; do not leave `error` behind. `txn.unbalanced` lists each commodity's sum, `balance.mismatch` the difference and the uncleared postings since the last assertion.
   When you cannot run `hueke`, say that the result is unchecked, and go through the new records yourself: every `@entity` is a valid ID (no spaces, not starting with a digit); the header's parts are in order; descriptions are quoted; amounts add up to zero, or one is left out; no `*` the user did not ask for. Ask the user to look at the diagnostics in the Obsidian plugin, or to run `hueke check`.
6. **Show the user what you wrote**: the lines added or changed, and the file.

Rules:

- **Never invent amounts, dates or accounts.** Take them from what the user gave (receipt, statement, message); ask when something is missing. One posting per transaction may leave its amount out, and Hueke fills it in.
- **Do not delete or rewrite history to fix a mistake.** Mark the wrong transaction cancelled and write the right one, unless the user asks you to edit the original: put `#` after the date, in place of any `*` or `!`, remove `*` from its postings, and move its `%anchor`, if it has one, to the new transaction. A refund is a new transaction tagged `#refund:<anchor>`, never a change to the purchase.
- **Cleared marks (`*`) mean the user checked the record against a statement.** Add them only when reconciling with the user, never on new records by default, even when the records around them have one.
- **Give records that others will refer to an anchor** (`%name`): the purchase that may be refunded, the lunch someone will pay back. IDs without an anchor change when records are added before them.
- **Keep the user's comments, metadata and formatting** of records you do not change.
- Do not change `option` lines, declarations or included files the user did not ask about.

When the ledger is open in Obsidian with the Hueke plugin, the plugin reloads when a file changes; nothing else is needed. If the user has the file open and is typing in it, ask them to save and pause before you edit.

## Reconciling an account

1. `hueke reconcile <account> --file … --at <statement date> --balance`: compare the postings with the statement the user gives.
2. Add what is missing; correct what differs (see the rules above).
3. Mark the postings that match the statement as cleared with `*` (on the header when every posting is checked, else before the posting's account). A period of a schedule or an installment plan that counted by itself has no line to mark: write its transaction, `2026-11-05 * %rent/2026-11`.
4. Add a Balance assertion at the statement date: `2026-10-31 balance Bank:Checking 9,100 NTD`.
5. `hueke check` must report no `balance.mismatch` for it.
