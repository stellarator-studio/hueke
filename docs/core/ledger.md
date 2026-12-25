# Loading and normalization

Core never sees files. The platform parses each file into a **module** and loads it; initializing a **ledger** from a root module follows its `include`s, reads its settings and declarations, and normalizes every record into one derived model. This document covers the two models, loading and initialization, declarations and strict mode, the normalization steps, IDs, source positions, the text patches through which Core changes a module's text, and how those patches write, replace and remove records.

## Features

| Feature | Status |
| --- | --- |
| Loading and initialization | `implemented` |
| Declarations and strict mode | `implemented` |
| Duplicate declarations | `implemented` |
| Normalization | `implemented` |
| IDs | `implemented` |
| Source positions | `implemented` |
| Text patches | `implemented` |
| Writing records | `implemented` |

## Concepts

A **module** is the parsed text of one file, identified by a **logical path** (see [modules.md](modules.md)). A **ledger** is one root module plus the modules it includes. Initializing a ledger turns its modules into one derived model: the **ledger** object, called `Hueke` in the API.

**The two models**

| Model | Contents | Used for |
| --- | --- | --- |
| Raw model | What each file says, as written: only the fields written, such as a posting's own tags, an explicit `[time]` or `*`, an omitted amount left out, numbers and times as text, where comments and metadata stand. Nothing inherited, derived or generated. | Writing text back (see [../dsl/formatting.md](../dsl/formatting.md)) |
| Derived model | The result of normalization: inheritance, name resolution, expansion and derivation applied; generated records exist only here. | Queries, validation, views |

- The Raw model is plain immutable data. A module's Raw model holds its records in written order, the comments before its first record, the start offset of each line, and the parse diagnostics.
- A module's Raw model also holds its `text`, exactly as parsed, so that text patches can name what they replace.
- Each derived record points back to its Raw record through `origin`. Rules that depend on what was written, such as `posting.pnl-effective`, look at `origin`, not at derived values.

**Ledger**

| Field | Meaning |
| --- | --- |
| `root` | The logical path of the root module. |
| `modules` | The logical paths of the modules of this ledger, in module order (see [modules.md](modules.md), "Modules and `include`"). |
| `data` | Every Raw model loaded, by logical path, unchanged. It is the ledger's own map, for reading only: modules are added with `load`, before initialization. |
| `settings` | The ledger settings in effect (see [settings.md](settings.md)). |
| `roots` | The account roots, built-in and declared. |
| `accounts` | Every account, declared ones first, then those used without a declaration. |
| `commodities` | Every commodity, declared ones first, then those used without a declaration. |
| `entities` | Every entity, declared ones first, then those used without a declaration (see [entities.md](entities.md)). |
| `metadataKeys` | The metadata keys whose values or names the ledger knows: the built-in one, then the declared ones (see [metadata.md](metadata.md)). |
| `transactions` | Every transaction, in order (see [transactions.md](transactions.md), "Order of transactions"), including generated ones. |
| `balances` | Every Balance assertion (see [balance.md](balance.md)). |
| `today` | The day it is, when `now` was given (see [time.md](time.md), "Today"). |
| `prices` | Every price record, in ledger order: module order, then source position (see [valuation.md](valuation.md), "Price records"). |
| `rules` | Every rule, in source order (see [generators.md](generators.md)). [specified] |
| `schedules` | Every schedule that loads, in source order (see [schedules.md](schedules.md)). |
| `installments` | Every installment plan that loads, in source order (see [installments.md](installments.md)). |
| `groups` | Every group ledger that shared accounts refer to and that converts (see [group-ledgers.md](group-ledgers.md)), in the order of their shared accounts. |

**Text patch**: one change to a module's text, returned by Core for the platform to apply.

| Field | Meaning |
| --- | --- |
| `source` | The logical path of the module. |
| `start`, `end` | The range replaced: offsets in the module's text as parsed, end exclusive. They are equal for an insertion. |
| `text` | The text put in place of the range. |
| `expect` | The text of the range as parsed; empty for an insertion. |

## Behavior

### Loading and initialization

Status: `implemented`

The platform reads each file, parses its text into a module, and loads it under its logical path. Then it initializes the ledger from one root.

| Stage | What it does |
| --- | --- |
| Load, once per module | Stores the module under its path. Nothing is interpreted or linked. Loading the same path again replaces the earlier module. |
| Initialize, once | Normalizes the ledger rooted at the given path into the derived model. |

- After initialization, nothing more can be loaded. When sources change, create a new ledger.
- A root that was never loaded is `module.missing`, and the ledger is empty: no records, no accounts, commodities or roots (not even the built-in ones), and `settings` at their defaults with the time zone UTC, whatever the creation options say.
- Modules are immutable, so several ledgers can share the same parsed modules, each with its own root, giving different views of the same files.
- The result depends only on the modules loaded and the options given when creating the ledger, `now` among them, not on the order of loading or on a clock.

### Declarations and strict mode

Status: `implemented`

Accounts, commodities and entities may be declared, or used without a declaration. Strict mode is turned on per kind with the ledger setting `strict`. Kinds not listed follow normal mode.

| Kind | Normal mode | Strict mode |
| --- | --- | --- |
| `account` | Any account can be used; an unknown root leaves it untyped (see [accounts.md](accounts.md), "Untyped accounts") | Only declared accounts can be used, and their root must be known |
| `commodity` | Any commodity can be used; it inherits from the commodities above it (see [commodities.md](commodities.md), "Commodity hierarchy"), its precision is otherwise inferred (see [commodities.md](commodities.md), "Inferred precision"), and `name.inferred-commodity` is reported | Must be declared; declaring a commodity above it is not enough |
| `entity` | Any entity can be referenced; it has no display name (see [entities.md](entities.md)) | Must be declared |

- Objects used without a declaration are created during normalization, after the declared ones, in the order of their first use in the source. The info diagnostics about them follow the same order.
- In strict mode, using an undeclared object is `strict.undeclared`, and a declared account with an unknown root is `strict.unknown-root`. An obligation's sub-account counts as declared (see [obligations.md](obligations.md), "Obligation accounts"). Both are errors, but the ledger is computed exactly as in normal mode.
- The `strict` option given when creating the ledger turns on strict mode for every kind, whatever the ledger says.

### Duplicate declarations

Status: `implemented`

- When the root module declares a commodity, an account, an account root, an entity or a metadata key more than once, the first declaration is used and the later ones are ignored. Each later one is `declaration.duplicate`, naming the first one as `<module>:<line>`. This holds in every mode, strict or not.
- A group ledger's declarations follow the same rule within it.
- Ledger settings follow their own rule (see [settings.md](settings.md), "Errors in settings").

### Normalization

Status: `implemented`

Initialization turns the Raw models into the derived model in fixed steps. The result does not depend on the order records are written in, except where these documents say source order decides.

| Step | What happens |
| --- | --- |
| 1. Modules | Find the root, follow its `include`s, and find the group ledgers its shared accounts refer to (see [modules.md](modules.md)); collect parse diagnostics, and drop unsupported syntax (see [diagnostics.md](diagnostics.md), "Unsupported syntax"). |
| 2. Declarations | Read the root module's account roots (built-in and declared), then its ledger settings; then its commodities with their aliases, its accounts, with what obligation sub-accounts inherit, its entities, its metadata keys, its schedules, its installment plans and its rules. Each group ledger's declarations are read the same way, in its own namespace (see [group-ledgers.md](group-ledgers.md)). |
| 3–5. Records | Read numbers, amounts and times now that the settings are known. Resolve names and roles. Collect anchors and resolve tags and primary tags, skipping tags with scope errors (see [anchors.md](anchors.md)). Inherit times, status and tags. Turn prices and costs into totals. Fill in what a period's transaction leaves out from its template (see [schedules.md](schedules.md), "Writing only what differs"). The same for each group ledger's transactions. |
| 6. Expansion | In this order: post the periods of schedules and installment plans up to today (see [schedules.md](schedules.md), "Automatic posting"); convert group transactions (see [group-ledgers.md](group-ledgers.md), "Conversion"); expand splits, then rules (see [generators.md](generators.md)); fill in omitted amounts (see [transactions.md](transactions.md), "Filling in an omitted amount"); expand `pad` Balances point by point (see [balance.md](balance.md)). Sort transactions. Create undeclared accounts, commodities and entities, and infer precisions; report accounts in use whose root is not known (see [accounts.md](accounts.md), "Untyped accounts") and what strict mode forbids (see "Declarations and strict mode"). Last, a merged income and expense root whose name an account already uses is reported (`option.invalid-root`) and dropped from the settings (see [accounts.md](accounts.md), "Combined income and expense"). |
| 7. Validation | Balancing, precision, item rules, `hard` Balance assertions; obligation postings and refunds; metadata values (see [metadata.md](metadata.md), "Metadata types"); allowed commodities and active periods. |

- Splits and rules in these steps, filling in omitted amounts after them, and the checks of allowed commodities and active periods are not implemented yet. [specified]
- Steps 1 to 6 run during initialization, because every other result depends on them.
- Step 7 only flags problems and never changes what is computed. It runs on the first call to `check`, and its result is kept.
- `check` is the only way to get diagnostics. It returns the parse diagnostics, those found during initialization, and step 7's, in that order.

### IDs

Status: `implemented`

| Record | ID |
| --- | --- |
| Transaction with a `%anchor` | The anchor's key (see [anchors.md](anchors.md), "Concepts"), such as `lunch` or `shared:tokyo-trip` |
| Transaction without one | `~<n>`, numbered in source order from 1, counting only the transactions without an anchor: a transaction with an anchor takes no number |
| Posting with a `%anchor` | The anchor |
| Posting without one | `<transaction ID>.<n>`, numbered within the transaction from 1 |
| Transaction generated by `pad` | `~balance.<n>`, numbered in expansion order; its postings `~balance.<n>.<k>` |
| Posting generated by a split or a rule | `<transaction ID>.<n>`, numbered after the transaction's written postings (see [generators.md](generators.md), "Generated postings") [specified] |
| Transaction of a period posted by itself | The period anchor, such as `rent/2026-11` or `phone/n2` (see [schedules.md](schedules.md), "Automatic posting"); its postings `rent/2026-11.<n>` |
| Transaction converted from a group ledger | `shared:<group ledger name>:<anchor>`, or `shared:<group ledger name>:~<n>` for one without an anchor; its postings numbered under it (see [group-ledgers.md](group-ledgers.md), "Conversion") |

- The IDs that start with `~` never collide with anchors, which cannot contain it. A converted transaction is in the `shared` namespace, and a period is posted by itself only when no transaction is written with its anchor.
- A transaction dropped while loading still takes its number, whether it is dropped during normalization, such as one with `txn.amount-not-inferable`, or for syntax reported as `syntax.unsupported`. A block that could not be parsed takes none.
- IDs without an anchor change when records are added before them. To keep an ID, write an anchor.
- An anchor defined more than once is no record's ID: those records take the IDs they would have without it (see [anchors.md](anchors.md), "Anchors").

### Source positions

Status: `implemented`

- Every record parsed from text carries its span: start and end offsets in its module's text, end exclusive. A record's span covers its whole block, from its first line to the last line it owns.
- Offsets and columns count UTF-16 code units, as JS string indexes do.
- Line and column are computed from the module on request; they are not stored on records.

### Text patches

Status: `implemented`

Core never writes files. A function that changes a ledger's text, such as `setOption` (see [settings.md](settings.md), "Changing settings"), returns text patches, and the platform applies them.

- The patches of one call refer to the text the module was parsed from. They never overlap and are sorted by `start`.
- Before applying, the platform compares the file's current text with the module's `text`. When they differ, the file has changed since it was parsed: the platform applies none of the patches, and parses and loads the file again before asking again. Checking each patch's `expect` alone is not enough, since an insertion expects nothing.
- Applied from the last to the first, each patch's offsets stay valid.
- The ledger the patches came from does not change. To see the result, the platform parses and loads the changed module and initializes a new ledger.

### Writing records

Status: `implemented`

The functions that add, replace or remove records, `addRecords` (see "API"), `addTransaction`, `replaceTransaction` and `removeTransaction` (see [transactions.md](transactions.md), "Writing transactions") and `addBalance` (see [balance.md](balance.md), "Writing a Balance"), and `replaceRule`, which replaces a schedule or an installment plan (see "API"), follow these rules. `addPrice` (see [valuation.md](valuation.md), "Writing a price record") takes its parts rather than a Raw record and checks them, but follows the rules on which modules, canonical form, line breaks and adding.

- **Which records.** Only a record written in one of the ledger's `modules`, the root or a module it includes, can be replaced or removed, and a record is added only to one of them. A generated transaction (see [transactions.md](transactions.md), "System-generated transactions"), a converted one included, and a record of a group ledger are refused: the platform changes the record they come from.
- **As Raw records.** A record to write is given as its Raw record, without `span`: what is written, not what it derives to. Its parts are text as written in a ledger, such as `180 NTD` or `2026-10-12`. To change a record, a platform starts from its `origin` and changes the parts it means to change, so that the rest, such as metadata, comments and breakdown lines, stays as it was.
- **Canonical form.** A record is written in canonical form (see [../dsl/formatting.md](../dsl/formatting.md)), with its metadata and comments in place. Lines follow the module's own line break: `\r\n` when the module has at least one line break and all of them are `\r\n`, otherwise `\n`.
- **Adding** appends the record at the end of the module, after one blank line when the module has text; a line of only spaces counts as blank. A module whose text does not end with a line break gets one first. Several records added at once follow one another in the order given, each after one blank line, in one patch.
- **Declarations** are added only to the root module, since only its declarations take effect (see [modules.md](modules.md), "Declarations in included modules"), such as an account with its opening Balance after it.
- **Replacing** writes the record's canonical form over its block, the text its `span` covers. Comments that end the block, each at the start of its line, usually introduce what comes next, though they belong to the record above them (see [../dsl/lexical.md](../dsl/lexical.md), "Comments and metadata"): when the new record ends with the same comments, they stay as and where they are.
- **Removing** takes out the record's lines and the blank lines after it, up to the next line that is not blank. When nothing but blank lines follows the record, the blank lines before it go instead, so the module still ends with a line break after its last record.
- **Refusals.** A function throws when the record is not of the kind it writes, or a declaration is to go outside the root module; when the record has a part the canonical form does not cover, such as a slot in a transaction, or a value it cannot read, such as an amount or a time; and when its canonical form would not read back, without parse errors, as exactly one record of the same kind with the same parts, written the same way again. What the canonical form writes its own way (see [../dsl/formatting.md](../dsl/formatting.md)) is no difference: amounts, figures, weights, ratios, periods and the commodity of a price record are compared only for being there, and a reference's default scope (`person:`, `tag:`), the order of a declaration's lines, and the spaces and quotes between a property's tokens are not compared. A parse warning, such as `parse.metadata-after-breakdown`, refuses nothing. It does not check what loading checks, such as balancing or undeclared accounts: loading the result reports those, as for any text.

## API

- `parse(path, text)` reads one file's text into a module (its Raw model, with parse diagnostics). The path is used only as the `source` of its diagnostics.
- `new Hueke(options)` creates an empty ledger. Options: `timezone` (see [time.md](time.md), "Default time zone"), `strict` (see "Declarations and strict mode"), and `now`, the time it is (see [time.md](time.md), "Today"). It throws when `now` cannot be read.
- `load(path, module)` stores a module. It throws after initialization.
- `init(root)` initializes the ledger from the root path. It throws when called twice, even when the root was missing.
- `check(ledger)` returns every diagnostic of the ledger (see "Normalization"). It throws before initialization.
- `position(module, offset)` returns the line and column of an offset, both from 1.
- `anchorKey(anchor)` returns the key of an anchor, such as `lunch`, or `shared:tokyo-trip:hotel` in the `shared` namespace (see [anchors.md](anchors.md), "Concepts"); definitions and references of the same anchor give the same text.
- `compareText(a, b)` compares two texts by Unicode code points, the order in which Core sorts text (see [../README.md](../README.md), "Conventions"). It returns a negative number, zero or a positive number as `a` comes before, is equal to or comes after `b`, the same in every locale.
- The functions for modules and paths, `referencedSources` and `resolvePath`, are described in [modules.md](modules.md).
- Records are looked up by anchor or ID with the query clause `ids` (see [anchors.md](anchors.md), "Looking up by ID").
- `addRecords(ledger, { source, records })` returns the text patch that appends `records`, Raw records of any kind, in that order, to the module `source` (see "Writing records"). It throws before initialization, when `source` is not one of the ledger's modules or was never loaded, when `records` is empty, and on anything refused.
- `replaceRule(ledger, { id, declaration })` returns the text patch that writes `declaration`, the Raw record of a schedule or an installment plan, over the block of the schedule or plan whose anchor is `id` (see "Writing records"). `declaration` may have another anchor; the records that name the old one are not changed. It throws before initialization, when `id` names no schedule or plan, when `declaration` is of the other kind, and on anything refused. The periods already written, and the lines that name periods, are not changed either: a change that gives periods other numbers or labels is for the caller to follow up.

## Examples

| Ledger | Result |
| --- | --- |
| Nothing loaded under the root path | `module.missing`; `transactions` is empty |
| `option strict account` and `account Spending:Food` | `strict.unknown-root` |
| `option strict account, commodity, entity`, postings on undeclared `Expenses:Other`, `Assets:Points` in undeclared `POINT` | `strict.undeclared` for each undeclared account and for `POINT`; none for declared accounts |
| `option strict commodity`, the same postings | One `strict.undeclared`, for `POINT` |
| The same postings, with strict mode given when creating the ledger | The same diagnostics as `option strict account, commodity, entity` |
| `account-root Bank asset`, then `account-root Bank liability` | `Bank` is an asset root; `declaration.duplicate` on the second declaration |
| `commodity NTD` with `precision 0`, then `commodity NTD` with `precision 2` | Precision 0; `declaration.duplicate` on the second declaration |

**Adding records**, with the root `main.hueke` being `option timezone Asia/Taipei` and `include 2026.hueke`, each line ending with a line break:

| Call | Result |
| --- | --- |
| `addRecords(ledger, { source: "main.hueke", records })`, `records` being the account `Assets:Bank:Savings` with the properties `display-name Savings` and `primary NTD`, then a Balance of it on `2026-12-15`, `12000 NTD`, padded from `Equity:Opening` | One insertion at the end of `main.hueke`: a blank line, `account Assets:Bank:Savings`, `    display-name Savings`, `    primary NTD`, a blank line, then `2026-12-15 balance Assets:Bank:Savings 12,000 NTD pad -> Equity:Opening`, each with a line break |
| The same with `source: "2026.hueke"` | Throws: a declaration is added only to the root module |
| The Balance alone with `source: "2026.hueke"` | One insertion at the end of `2026.hueke` |
| `records: []` | Throws |
