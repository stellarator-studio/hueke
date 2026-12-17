// Writing records (docs/core/ledger.md, "Writing records"): adding records of any kind, adding,
// replacing and removing one transaction, and adding a Balance (docs/core/transactions.md,
// "Writing transactions"; docs/core/balance.md, "Writing a Balance"). Reads
// the initialized ledger as plain data; never writes files.

import { unquote } from "../../data/raw/include.js";
import type {
  BalanceData,
  DeclarationData,
  ItemChild,
  ItemData,
  ModuleData,
  TransactionData,
} from "../../data/raw/model.js";
import type { SourcePath, TextPatch } from "../../data/source/source.js";
import type { Posting, Transaction } from "../../data/model/types.js";
import type { Id } from "../../data/values/types.js";
import { parse } from "../parser/parse.js";
import { propertyTokens, serialize, TOKENS, type SerializeLedger } from "./serialize.js";

/** What the record functions read from an initialized ledger. */
export interface RecordLedger extends SerializeLedger {
  readonly root: SourcePath;
  readonly modules: readonly SourcePath[];
  readonly data: ReadonlyMap<SourcePath, ModuleData>;
  readonly transactions: readonly Transaction[];
}

export interface AddTransactionOptions {
  /** One of the ledger's modules: the root or a module it includes. */
  readonly source: SourcePath;
  readonly transaction: TransactionData;
}

export interface ReplaceTransactionOptions {
  readonly id: Id;
  readonly transaction: TransactionData;
}

export interface RemoveTransactionOptions {
  readonly id: Id;
}

export interface AddBalanceOptions {
  /** One of the ledger's modules: the root or a module it includes. */
  readonly source: SourcePath;
  readonly balance: BalanceData;
}

export interface AddRecordsOptions {
  readonly source: SourcePath;
  readonly records: readonly ItemData[];
}

/**
 * The patch that appends the records at the end of `source`, in order, each after one blank line;
 * a declaration only to the root module, where declarations take effect.
 */
export function addRecords(ledger: RecordLedger, options: AddRecordsOptions): TextPatch {
  const fn = "addRecords";
  const { source, records } = options;
  if (records.length === 0) throw new Error(`${fn}() needs a record`);
  const module = ownModule(ledger, fn, source);
  const declaration = records.find((r) => !RECORDS.has(r.kind));
  if (declaration && source !== ledger.root)
    throw new Error(`${fn}(): a declaration is added only to the root module, ${ledger.root}`);
  const text = records.map((r) => canonical(ledger, fn, source, r)).join("\n");
  return appendPatch(source, module.text, text);
}

/** The kinds of records that are not declarations. */
const RECORDS: ReadonlySet<string> = new Set(["transaction", "balance", "price"]);

/** The patch that appends the transaction at the end of `source`, after one blank line. */
export function addTransaction(ledger: RecordLedger, options: AddTransactionOptions): TextPatch {
  return appended(
    ledger,
    "addTransaction",
    options.source,
    ofKind("addTransaction", "transaction", options.transaction),
  );
}

/** The patch that appends the Balance at the end of `source`, after one blank line. */
export function addBalance(ledger: RecordLedger, options: AddBalanceOptions): TextPatch {
  return appended(
    ledger,
    "addBalance",
    options.source,
    ofKind("addBalance", "balance", options.balance),
  );
}

/** The patch that writes the transaction in canonical form over the block of transaction `id`. */
export function replaceTransaction(
  ledger: RecordLedger,
  options: ReplaceTransactionOptions,
): TextPatch {
  const fn = "replaceTransaction";
  const { source, text, origin } = writtenTransaction(ledger, fn, options.id);
  const block = canonical(ledger, fn, source, ofKind(fn, "transaction", options.transaction))
    .slice(0, -1)
    .replaceAll("\n", lineBreakOf(text));
  const { start, end } = spanOf(fn, origin);
  return patch(source, text, start, end, block);
}

/**
 * The patch that takes out transaction `id`'s lines and the blank lines after it; or, when only
 * blank lines follow it, those before it, so the module still ends after its last record.
 */
export function removeTransaction(
  ledger: RecordLedger,
  options: RemoveTransactionOptions,
): TextPatch {
  const fn = "removeTransaction";
  const { source, text, origin } = writtenTransaction(ledger, fn, options.id);
  const span = spanOf(fn, origin);
  let start = span.start;
  let end = span.end;
  while (end < text.length && /\s/.test(text.charAt(end))) end++;
  if (end === text.length) {
    // Only blank lines follow: keep the line break after the record before it.
    let last = start;
    while (last > 0 && /\s/.test(text.charAt(last - 1))) last--;
    if (last === 0) start = 0;
    else {
      const lineEnd = text.indexOf("\n", last);
      start = lineEnd === -1 || lineEnd >= start ? start : lineEnd + 1;
    }
  } else {
    // Back to the start of the next line that is not blank.
    while (end > span.end && text.charAt(end - 1) !== "\n") end--;
  }
  return patch(source, text, start, end, "");
}

// ---- Shared with the other patches ----

/** What finding a module reads from an initialized ledger. */
export type ModuleLedger = Pick<RecordLedger, "modules" | "data">;

/** One of the ledger's modules, the root or one it includes; undefined for any other source. */
const moduleOf = (ledger: ModuleLedger, source: SourcePath): ModuleData | undefined =>
  ledger.modules.includes(source) ? ledger.data.get(source) : undefined;

/** The module `fn` adds to; it throws when `source` is not one of the ledger's modules. */
export function ownModule(ledger: ModuleLedger, fn: string, source: SourcePath): ModuleData {
  const module = moduleOf(ledger, source);
  if (!module) throw new Error(`${fn}() needs an initialized ledger and one of its modules`);
  return module;
}

/** A written transaction, its module and its text; a generated one, or one outside, throws. */
export function writtenTransaction(
  ledger: RecordLedger,
  fn: string,
  id: Id,
): { transaction: Transaction; source: SourcePath; text: string; origin: TransactionData } {
  const transaction = ledger.transactions.find((t) => t.id === id);
  if (!transaction) throw new Error(`${fn}(): no transaction has the ID ${id}`);
  return written(ledger, fn, transaction);
}

/** The transaction or posting an ID names; it throws when there is none. */
export function named(
  ledger: RecordLedger,
  fn: string,
  id: Id,
): { transaction: Transaction; posting?: Posting } {
  for (const transaction of ledger.transactions) {
    if (transaction.id === id) return { transaction };
    const posting = transaction.postings.find((p) => p.id === id);
    if (posting) return { transaction, posting };
  }
  throw new Error(`${fn}(): no transaction or posting has the ID ${id}`);
}

/** The transaction's module and text, when it is written in one of the ledger's modules. */
export function written(
  ledger: RecordLedger,
  fn: string,
  transaction: Transaction,
): { transaction: Transaction; source: SourcePath; text: string; origin: TransactionData } {
  const { id, origin, source } = transaction;
  if (!origin) throw new Error(`${fn}(): ${id} is a generated transaction`);
  const module = moduleOf(ledger, source);
  if (!module) throw new Error(`${fn}(): ${id} is not written in one of the ledger's modules`);
  return { transaction, source, text: module.text, origin };
}

export function spanOf(fn: string, record: { readonly span?: { start: number; end: number } }) {
  if (!record.span) throw new Error(`${fn}(): the record has no place in its module`);
  return record.span;
}

/** `\r\n` when the text has a line break and every one is `\r\n`, otherwise `\n`. */
export function lineBreakOf(text: string): string {
  return /\r\n/.test(text) && !/(^|[^\r])\n/.test(text) ? "\r\n" : "\n";
}

/** Puts `replacement` in place of [start, end) of a module's text. */
export function patch(
  source: SourcePath,
  text: string,
  start: number,
  end: number,
  replacement: string,
): TextPatch {
  return { source, start, end, text: replacement, expect: text.slice(start, end) };
}

/** The insertion that appends a written record, ending with "\n", after one blank line. */
export function appendPatch(source: SourcePath, text: string, record: string): TextPatch {
  const eol = lineBreakOf(text);
  const blank = text === "" || /\n[ \t]*\r?\n$/.test(text);
  const lead = blank ? "" : text.endsWith("\n") ? eol : eol + eol;
  return patch(source, text, text.length, text.length, lead + record.replaceAll("\n", eol));
}

// ---- Canonical form ----

function appended(
  ledger: RecordLedger,
  fn: string,
  source: SourcePath,
  record: ItemData,
): TextPatch {
  const { text } = ownModule(ledger, fn, source);
  return appendPatch(source, text, canonical(ledger, fn, source, record));
}

/** The record, when it is of the kind `fn` writes; a plain JavaScript caller can pass any. */
function ofKind<T extends ItemData>(fn: string, kind: T["kind"], record: T): T {
  if (record.kind !== kind) throw new Error(`${fn}(): the record is not a ${kind}`);
  return record;
}

/**
 * The record's canonical form, ending with "\n"; it throws when the record cannot be written, or
 * would not read back as one record of the same kind with the same parts.
 */
function canonical(
  ledger: SerializeLedger,
  fn: string,
  source: SourcePath,
  record: ItemData,
): string {
  let text: string;
  try {
    text = serialize(ledger, record);
  } catch (e) {
    throw new Error(`${fn}(): ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  const back = parse(source, text);
  const [item] = back.items;
  let again: string | undefined;
  try {
    again = item ? serialize(ledger, item) : undefined;
  } catch {
    again = undefined;
  }
  if (
    back.diagnostics.some((d) => d.severity === "error") ||
    back.items.length !== 1 ||
    item?.kind !== record.kind ||
    again !== text ||
    !sameParts(item, record)
  )
    throw new Error(`${fn}(): the ${record.kind} cannot be written as given`);
  return text;
}

/**
 * Whether a record read back has the parts of the one given. What the canonical form writes its
 * own way is no difference: amounts, figures, weights and ratios (marks, aliases), periods
 * (labels), a price record's commodity (its code), a reference's default scope, the order of a
 * declaration's lines, and the spaces and quotes between a property's tokens.
 */
function sameParts(a: ItemData, b: ItemData): boolean {
  const text = (r: ItemData): string =>
    JSON.stringify(comparable("args" in r ? { ...r, lines: unordered(r.lines) } : r));
  return text(a) === text(b);
}

/** A declaration's lines without their order, and properties of a few tokens as those tokens. */
function unordered(lines: DeclarationData["lines"], nested = false): string[] {
  const part = (line: ItemChild): unknown => {
    if (line.kind === "note") return line;
    const { value, children, ...rest } = line;
    return {
      ...rest,
      value: nested || TOKENS.has(line.key) ? tokensOf(line.key, value) : value,
      ...(children && { children: unordered(children, true) }),
    };
  };
  return lines.map((line) => JSON.stringify(comparable(part(line)))).sort();
}

/** A property's tokens: unquoted, a reference without `person:`, a `share` ratio only as there. */
function tokensOf(key: string, value: string): string[] {
  return propertyTokens(value).map((token, i) => {
    if (token.startsWith('"')) return unquote(token);
    if (key === "share" && i === 1) return "ratio";
    return token.startsWith("@") ? `@${plainReference(token.slice(1))}` : token;
  });
}

const REWRITTEN = new Set(["amount", "figure", "weight", "period", "commodity"]);
/** Parts that hold an entity reference, written without `person:`. */
const ENTITIES = new Set(["entity", "who"]);

const plainReference = (text: string): string => text.replace(/^person:/, "");

function comparable(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) {
    const list: readonly unknown[] = value;
    if (key === "refs") return list.map((r) => (typeof r === "string" ? plainReference(r) : r));
    return list.map((v) => comparable(v));
  }
  if (typeof value === "string" && key !== undefined && ENTITIES.has(key))
    return plainReference(value);
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(value).sort()) {
    const v = (value as Record<string, unknown>)[k];
    if (v === undefined || k === "span" || (k === "scope" && v === "tag")) continue;
    // Only that a rewritten part is there.
    out[k] = REWRITTEN.has(k) ? true : comparable(v, k);
  }
  return out;
}
