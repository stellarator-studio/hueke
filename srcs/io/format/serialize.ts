// serialize(ledger, record): one Raw record in the canonical form (docs/dsl/formatting.md).
// Numbers and aliases are read with the ledger's settings and commodities, as resolved by
// initialization; the directives are never read here.

import { markedNumber } from "../../data/model/display.js";
import { findPeriod, findPlanPeriod } from "../../data/model/cycle.js";
import { compareText } from "../../data/model/order.js";
import type {
  Account,
  Cycle,
  Installment,
  Schedule,
  Commodity,
  LedgerSettings,
} from "../../data/model/types.js";
import { UNSUPPORTED_SCOPES } from "../../data/raw/anchor.js";
import { unquote } from "../../data/raw/include.js";
import type {
  AnchorRef,
  BalanceData,
  BreakdownLine,
  DeclarationData,
  HeaderTailData,
  ItemChild,
  ItemData,
  Note,
  PostingChild,
  PostingData,
  PaidByLine,
  PriceData,
  PriceRecordData,
  PropertyLine,
  SplitLine,
  TagData,
  TransactionData,
} from "../../data/raw/model.js";
import { timeTextError } from "../../data/time/text.js";
import {
  aliasTableOf,
  NumberError,
  parseAmount,
  parseCommodity,
  parseFigureValue,
  parseNumber,
  splitFigure,
  type AliasTable,
  type NumberFormat,
} from "../../data/values/number.js";

/** What serialization reads from an initialized ledger. */
export interface SerializeLedger {
  readonly settings: LedgerSettings;
  readonly commodities: readonly Commodity[];
  /** For period anchors, written with their labels; none without it. */
  readonly accounts?: readonly Account[];
  /** For the periods of schedules, written with their labels. */
  readonly schedules?: readonly Schedule[];
  /** For the periods of installment plans, written with their numbers. */
  readonly installments?: readonly Installment[];
}

const RECORD = "    ";
const CHILD = "        ";
/** Properties in their canonical order; others have no canonical form (docs/dsl/formatting.md). */
const PROPERTY_ORDER: Partial<Record<DeclarationData["kind"], readonly string[]>> = {
  commodity: ["display-name", "item", "precision", "format", "alias"],
  account: [
    "display-name",
    "obligation",
    "pad-account",
    "primary",
    "statement",
    "source",
    "self",
    "map",
  ],
  entity: ["display-name"],
  metadata: ["display-name", "type", "choice"],
  module: ["share"],
};
/** Of a schedule or an installment plan: what comes before its segments, and what after them. */
const RULE_ORDER = {
  schedule: { before: [], after: ["count", "until", "skip", "override"] },
  installment: {
    before: [
      "principal",
      "count",
      "method",
      "rate",
      "periodic-rate",
      "rounding",
      "absorb",
      "fee",
      "follows",
    ],
    after: ["skip", "override"],
  },
} as const satisfies Partial<
  Record<DeclarationData["kind"], Record<"before" | "after", readonly string[]>>
>;
/** Properties whose value is an amount. */
export const AMOUNTS: ReadonlySet<string> = new Set(["principal", "fee"]);
/** What `override` sets that is an amount. */
export const AMOUNT_OVERRIDES: ReadonlySet<string> = new Set(["amount", "interest", "fee"]);
/** Properties whose value is a few tokens, written with single spaces between them. */
export const TOKENS: ReadonlySet<string> = new Set(["alias", "source", "self", "map", "share"]);
/** Under `statement`, after its segments: each `from` with its `every`, in `from` order. */
const STATEMENT_ORDER = ["count", "until", "due", "override"];

/** Thrown when a record has a part the canonical form does not cover or a value it cannot read. */
class Unwritable extends Error {
  constructor(what: string) {
    super(`cannot serialize: ${what}`);
  }
}

/** The canonical text of one record, with its child lines and comments, ending with a line break. */
export function serialize(ledger: SerializeLedger, record: ItemData): string {
  const w = new Writer(ledger);
  const lines =
    record.kind === "transaction"
      ? w.transaction(record)
      : record.kind === "balance"
        ? w.balance(record)
        : record.kind === "price"
          ? w.priceRecord(record)
          : w.declaration(record);
  return lines.map((l) => `${l}\n`).join("");
}

class Writer {
  private readonly format: NumberFormat;
  private readonly aliases: AliasTable;
  private readonly period: (ref: AnchorRef) => string;

  constructor(ledger: SerializeLedger) {
    this.format = ledger.settings;
    this.aliases = aliasTable(ledger.commodities);
    const cycles = new Map<string, Cycle>();
    for (const a of ledger.accounts ?? [])
      if (a.anchor !== undefined && a.statement) cycles.set(a.anchor, a.statement.cycle);
    for (const s of ledger.schedules ?? []) cycles.set(s.id, s.cycle);
    // A period of a billing cycle or a schedule is written with its label; one the cycle does not have, as
    // written (docs/dsl/formatting.md). After another anchor, a period has no canonical form.
    this.period = (ref) => {
      const plan = ledger.installments?.find((p) => p.id === ref.name);
      if (plan && ref.period !== undefined) {
        const own = findPlanPeriod(plan.periods, ref.period);
        return own ? `n${String(own.n)}` : ref.period;
      }
      const cycle = cycles.get(ref.name);
      if (!cycle || ref.period === undefined) throw new Unwritable(`the period after ${ref.name}`);
      return findPeriod(cycle, ledger.settings.weekStart, ref.period)?.label ?? ref.period;
    };
  }

  // ---- Records ----

  transaction(t: TransactionData): string[] {
    const head = [timeOf(t.effective, t.accounting)];
    if (t.mark) head.push(t.mark);
    if (t.anchor)
      head.push(
        t.anchor.period === undefined
          ? `%${scopedText(t.anchor)}`
          : `%${t.anchor.name}/${this.period(t.anchor)}`,
      );
    head.push(...this.tail(t));
    const out = [trail(head.join(" "), t.trailer)];
    for (const line of t.lines) {
      if (line.kind === "property") throw new Unwritable(`transaction ${line.key}`);
      out.push(this.child(line, RECORD));
    }

    if (t.postings.some((p) => p.slot)) throw new Unwritable("a slot in a transaction");
    return [...out, ...this.postings(t.postings)];
  }

  /**
   * Posting lines with their child lines. Their numbers end in one column, the leftmost one that
   * leaves every line at least two spaces between its lead and its number; the slots of a template
   * start in one, likewise.
   */
  private postings(written: readonly PostingData[]): string[] {
    const out: string[] = [];
    const postings = written.map((p) => this.posting(p));
    const slots = Math.max(
      0,
      ...postings.map((p) => (p.slot === undefined ? 0 : p.lead.length + 2)),
    );
    const column = Math.max(
      0,
      ...postings.map((p) => (p.number === undefined ? 0 : p.lead.length + 2 + p.number.length)),
    );
    for (const [i, p] of postings.entries()) {
      const amount =
        p.slot !== undefined
          ? `${" ".repeat(slots - p.lead.length)}${p.slot}`
          : p.number === undefined
            ? ""
            : `${" ".repeat(column - p.lead.length - p.number.length)}${p.number} ${p.commodity ?? ""}`;
      out.push(trail(`${RECORD}${p.lead}${amount}${p.rest}`, written[i]?.trailer));
      for (const line of written[i]?.lines ?? []) out.push(this.postingChild(line));
    }
    return out;
  }

  /** What a header says after its anchor: the description, the entities and the tags. */
  private tail(t: HeaderTailData): string[] {
    return [
      ...(t.description === undefined ? [] : [quote(t.description)]),
      ...t.refs.map(reference),
      ...(t.primaryTag ? [`^${scopedText(t.primaryTag.ref)}`] : []),
      ...t.tags.map((x) => this.tag(x)),
    ];
  }

  balance(b: BalanceData): string[] {
    const parts = [timeOf(b.time, b.accounting), "balance", b.account];
    if (b.entity !== undefined) parts.push(reference(b.entity));
    parts.push(this.amount(b.amount));
    if (b.pad) {
      parts.push("pad");
      if (b.pad.amount !== undefined) parts.push(this.amount(b.pad.amount));
      if (b.pad.price) parts.push(this.price(b.pad.price));
      if (b.pad.account !== undefined) parts.push("->", b.pad.account);
    }
    return [trail(parts.join(" "), b.trailer), ...b.lines.map((l) => this.child(l, RECORD))];
  }

  /** `2026-11-27 price USD 32.1 NTD`: the commodity as its code. */
  priceRecord(p: PriceRecordData): string[] {
    const commodity = parseCommodity(p.commodity, this.aliases);
    const head = [timeOf(p.time), "price", commodity, this.amount(p.amount)].join(" ");
    return [trail(head, p.trailer), ...p.lines.map((l) => this.child(l, RECORD))];
  }

  declaration(d: DeclarationData): string[] {
    if (d.kind === "schedule" || d.kind === "installment") return this.rule(d, RULE_ORDER[d.kind]);
    let head: string;
    switch (d.kind) {
      case "option": {
        // The value runs to the end of the line, as a property's.
        const [name = "", text = ""] = d.args;
        head = text === "" ? `option ${name}` : `option ${name} ${value(text)}`;
        break;
      }
      case "account-root":
        head = ["account-root", ...d.args].join(" ");
        break;
      case "commodity":
        head = `commodity ${d.args[0] ?? ""}`;
        break;
      case "account":
      case "entity":
      case "metadata":
        head = `${d.kind} ${d.args[0] ?? ""}${d.anchor ? ` %${anchorText(d.anchor)}` : ""}`;
        break;
      case "module":
        head = `module ${d.args[0] ?? ""}${d.description === undefined ? "" : ` ${quote(d.description)}`}`;
        break;
      case "include":
        head = `include ${includePath(d.args[0] ?? "")}`;
        break;
      default:
        throw new Unwritable(d.kind);
    }
    const order = PROPERTY_ORDER[d.kind] ?? [];
    for (const line of d.lines)
      if (line.kind === "property" && !order.includes(line.key))
        throw new Unwritable(`${d.kind} ${line.key}`);
    const lines = inOrder(d.lines, order);
    return [trail(head, d.trailer), ...lines.map((l) => this.child(l, RECORD))];
  }

  /** A schedule or an installment plan: its header, its properties, then its template. */
  private rule(
    d: DeclarationData,
    { before, after }: Record<"before" | "after", readonly string[]>,
  ): string[] {
    if (!d.anchor) throw new Unwritable(`${d.kind} without an anchor`);
    const head = [d.kind, `%${anchorText(d.anchor)}`];
    if (d.mark) head.push(d.mark);
    if (d.tail) head.push(...this.tail(d.tail));
    const known = [...before, "from", "every", ...after];
    for (const line of d.lines)
      if (line.kind === "property" && (line.children || !known.includes(line.key)))
        throw new Unwritable(`${d.kind} ${line.key}`);
    // The segments by their `from`, each with its `every`, where `from` comes in the order.
    const froms = d.lines.filter((l) => l.kind === "property" && l.key === "from");
    const sorted = [...froms].sort((a, b) => compareText(valueOf(a), valueOf(b)));
    let segment: ItemChild | undefined;
    const place = (line: ItemChild): number => {
      if (line.kind === "note") return known.length + sorted.length * 2;
      if (line.key === "from") segment = line;
      else if (line.key !== "every") {
        const at = known.indexOf(line.key);
        return at < before.length ? at : at + sorted.length * 2;
      }
      if (!segment) throw new Unwritable(`${d.kind} every before from`);
      return before.length + sorted.indexOf(segment) * 2 + (line.key === "every" ? 1 : 0);
    };
    return [
      trail(head.join(" "), d.trailer),
      ...inPlace(d.lines, place).map((l) =>
        l.kind === "note"
          ? wholeLine(l.note, RECORD)
          : trail(`${RECORD}${l.key} ${this.ruleValue(l)}`, l.trailer),
      ),
      ...this.postings(d.postings),
    ];
  }

  /** The value of a line of a schedule or an installment plan: amounts canonical, else its tokens. */
  private ruleValue({ key, value: text }: PropertyLine): string {
    if (AMOUNTS.has(key)) return this.amount(text);
    const [selector = "", param = "", ...rest] = text.trim().split(/\s+/);
    if (key === "override" && AMOUNT_OVERRIDES.has(param))
      return `${selector} ${param} ${this.amount(rest.join(" "))}`;
    if (key === "override" && param === "posting") {
      const [account = "", ...amount] = rest;
      return `${selector} ${param} ${account} ${this.amount(amount.join(" "))}`;
    }
    return [selector, param, ...rest].join(" ").trim();
  }

  // ---- Lines ----

  private child(line: ItemChild, indent: string): string {
    if (line.kind === "note") return wholeLine(line.note, indent);
    if (line.children) {
      if (line.key !== "statement" || line.value !== "") throw new Unwritable(line.key);
      return [trail(`${indent}statement`, line.trailer), ...this.statement(line.children)].join(
        "\n",
      );
    }
    // Some values are a few tokens; the others run to the end of the line.
    const written = TOKENS.has(line.key) ? this.tokens(line.key, line.value) : value(line.value);
    const text = line.value === "" ? line.key : `${line.key} ${written}`;
    return trail(`${indent}${text}`, line.trailer);
  }

  /** The lines under `statement`: segments in `from` order, then the rest in canonical order. */
  private statement(children: readonly ItemChild[]): string[] {
    const segments: ItemChild[][] = [];
    const rest: ItemChild[] = [];
    for (const line of children) {
      if (line.kind === "property" && line.key === "from") segments.push([line]);
      else if (line.kind === "property" && line.key === "every") segments.at(-1)?.push(line);
      else rest.push(line);
    }
    const from = (g: ItemChild[]): string => (g[0]?.kind === "property" ? g[0].value : "");
    segments.sort((a, b) => (from(a) < from(b) ? -1 : from(a) > from(b) ? 1 : 0));
    return [...segments.flat(), ...inOrder(rest, STATEMENT_ORDER)].map((l) =>
      l.kind === "note"
        ? wholeLine(l.note, CHILD)
        : trail(`${CHILD}${l.key} ${l.value.trim().split(/\s+/).join(" ")}`, l.trailer),
    );
  }

  /** `#travel`, never `#tag:travel`; a statement tag's period is written with its label. */
  private tag(t: TagData): string {
    if (t.scope === "statement" && t.ref.period !== undefined && t.ref.module === undefined)
      return `#statement:${t.ref.name}/${this.period(t.ref)}`;
    return tag(t);
  }

  private posting(p: PostingData): {
    lead: string;
    slot?: string;
    number?: string;
    commodity?: string;
    rest: string;
  } {
    const lead = `${p.cleared ? "* " : ""}${p.account}`;
    const rest: string[] = [];
    if (p.cost)
      rest.push(
        p.cost.kind === "total"
          ? `{{${this.amount(p.cost.amount)}}}`
          : `{${this.amount(p.cost.amount)}}`,
      );
    if (p.price) rest.push(this.price(p.price));
    if (p.effective !== undefined) rest.push(`[${timeOf(p.effective)}]`);
    if (p.anchor) rest.push(`%${anchorText(p.anchor)}`);
    rest.push(...p.refs.map(reference), ...p.tags.map((x) => this.tag(x)));
    const tail = rest.map((r) => ` ${r}`).join("");
    if (p.slot) return { lead, slot: `${p.slot.negated ? "-" : ""}${p.slot.name}`, rest: tail };
    if (p.amount === undefined) return { lead, rest: tail };
    const amount = this.amount(p.amount);
    const space = amount.lastIndexOf(" ");
    return { lead, number: amount.slice(0, space), commodity: amount.slice(space + 1), rest: tail };
  }

  private postingChild(line: PostingChild): string {
    if (line.kind === "note") return wholeLine(line.note, CHILD);
    if (line.kind === "split") return trail(`${CHILD}${this.split(line)}`, line.trailer);
    if (line.kind === "paid-by") return trail(`${CHILD}${paidBy(line)}`, line.trailer);
    return trail(this.breakdown(line), line.trailer);
  }

  /** `split @AMY *2 @BOB 500 NTD -> Assets:Receivable:x`, or `split <table>`. */
  private split(line: SplitLine): string {
    const parts = ["split"];
    if (line.table) parts.push(anchorText(line.table));
    for (const m of line.members) {
      const who = m.who === "self" ? "self" : reference(m.who);
      if (m.weight === undefined) parts.push(who);
      else if (m.times) parts.push(who, `*${this.bare(m.weight)}`);
      else parts.push(who, this.amount(m.weight));
    }
    if (line.paidBy !== undefined) parts.push("paid-by", `@${line.paidBy}`);
    if (line.into !== undefined) parts.push("->", line.into);
    return parts.join(" ");
  }

  /**
   * A value of a few tokens, with single spaces between them. A quoted token keeps its quotes; a
   * `source` path is quoted as an `include` path is; references and a `share` ratio are canonical.
   */
  private tokens(key: string, text: string): string {
    return propertyTokens(text)
      .map((part, i) => {
        if (key === "source" && i === 0)
          return includePath(part.startsWith('"') ? unquote(part) : part);
        if (part.startsWith("@") && key !== "alias") return reference(part.slice(1));
        if (key === "share" && i === 1) return this.bare(part);
        return part;
      })
      .join(" ");
  }

  private breakdown(b: BreakdownLine): string {
    if (b.name === "") throw new Unwritable("a breakdown line without a name");
    const name = /;|\s\s|\t|^["\s]|\s$/.test(b.name) ? quote(b.name) : b.name;
    if (b.figure === undefined) return `${CHILD}- ${name}`;
    return `${CHILD}- ${name}  ${this.figure(b.figure)}`;
  }

  // ---- Values ----

  /** `180 NTD`: the number in the ledger's marks, or the expression as written, then the code. */
  private amount(text: string): string {
    const a = parseAmount(text, this.format, this.aliases);
    return `${a.expression ?? markedNumber(a.value, a.decimals, this.format)} ${a.commodity}`;
  }

  private price(p: PriceData): string {
    return `${p.kind === "total" ? "@@" : "@"} ${this.amount(p.amount)}`;
  }

  /**
   * A breakdown figure: `3 cups * 40 NTD = 120 NTD`. One that cannot be read is only a warning
   * in the ledger, so it is kept as written.
   */
  private figure(text: string): string {
    try {
      const { quantity: q, unitPrice, total } = splitFigure(text);
      const out: string[] = [];
      if (q)
        out.push(q.unit === undefined ? this.bare(q.number) : `${this.bare(q.number)} ${q.unit}`);
      if (unitPrice !== undefined) out.push("*", this.figureValue(unitPrice));
      if (total !== undefined) out.push("=", this.figureValue(total));
      return out.join(" ");
    } catch (e) {
      if (e instanceof NumberError) return text.trim();
      throw e;
    }
  }

  private figureValue(text: string): string {
    const v = parseFigureValue(text, this.format, this.aliases);
    const n = markedNumber(v.value, v.decimals, this.format);
    return v.commodity === undefined ? n : `${n} ${v.commodity}`;
  }

  private bare(text: string): string {
    const n = parseNumber(text, this.format);
    return n.expression ?? markedNumber(n.value, n.decimals, this.format);
  }
}

/** The tokens of a property's value, a quoted one with its quotes. */
export function propertyTokens(text: string): string[] {
  return text.match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? [];
}

/** Aliases as initialization resolved them: one in conflict is not loaded. */
function aliasTable(commodities: readonly Commodity[]): AliasTable {
  const codes = new Set(commodities.map((c) => c.id));
  const entries = commodities.flatMap((c) => c.aliases.map((a) => ({ ...a, owner: c.id })));
  return aliasTableOf(entries, (t) => codes.has(t)).table;
}

/** A time as written, checked as the parser checks it; `effective=accounting` with both. */
function timeOf(effective: string, accounting?: string): string {
  for (const time of [effective, accounting]) {
    const error = time === undefined ? undefined : timeTextError(time, false);
    if (error !== undefined) throw new Unwritable(error);
  }
  return accounting === undefined ? effective : `${effective}=${accounting}`;
}

/** `paid-by @AMY -> Liabilities:Payable:x`. */
function paidBy(line: PaidByLine): string {
  return `paid-by ${reference(line.entity)}${line.into === undefined ? "" : ` -> ${line.into}`}`;
}

function trail(line: string, trailer: Note | undefined): string {
  if (trailer?.kind === "meta" && trailer.value.includes("\n"))
    throw new Unwritable("Metadata with a line break at the end of a line");
  return trailer ? `${line}  ${note(trailer)}` : line;
}

/**
 * A note on its own line. A Metadata value with line breaks goes on continuation lines, four
 * spaces after `;;` plus each line's own indentation. When every further line is indented, the
 * least indented one is quoted with its spaces, so the indentation reads back the same.
 */
function wholeLine(n: Note, indent: string): string {
  if (n.kind !== "meta" || !n.value.includes("\n")) return `${indent}${note(n)}`;
  const [first = "", ...rest] = n.value.split("\n");
  const leads = rest.map((l) => /^ */.exec(l)?.[0].length ?? 0);
  const least = Math.min(...leads);
  const quoted = least > 0 ? leads.indexOf(least) : -1;
  const lines = rest.map((l, i) => {
    if (i === quoted) return quote(l);
    const body = l.slice(leads[i]);
    const text = body === "" || /^["\s]|;|\s$/.test(body) ? quote(body) : body;
    return " ".repeat(leads[i] ?? 0) + text;
  });
  // An empty first line is written `""`: a key line with no value would drop it.
  const head = first === "" ? '""' : value(first);
  return [`${indent};; ${n.key}: ${head}`, ...lines.map((l) => `${indent};;    ${l}`)].join("\n");
}

function note(n: Note): string {
  if (n.kind === "comment") return n.text === "" ? ";" : `; ${n.text}`;
  return n.value === "" ? `;; ${n.key}:` : `;; ${n.key}: ${value(n.value)}`;
}

/** Values are unquoted, unless they start with `"`, contain `;` or have leading or trailing spaces. */
function value(text: string): string {
  return text.startsWith('"') || text.includes(";") || text !== text.trim() ? quote(text) : text;
}

/**
 * Properties in the given order, then whole-line Metadata in written order. A whole-line comment
 * belongs to the line above it and moves with it; comments before any property stay first.
 */
function inOrder(lines: readonly ItemChild[], order: readonly string[]): ItemChild[] {
  return inPlace(lines, (l) => (l.kind === "property" ? order.indexOf(l.key) : order.length));
}

/** Lines by the place each has, a whole-line comment with the line above it. */
function inPlace(lines: readonly ItemChild[], place: (line: ItemChild) => number): ItemChild[] {
  const lead: ItemChild[] = [];
  const groups: { readonly at: number; readonly lines: ItemChild[] }[] = [];
  for (const line of lines) {
    const last = groups.at(-1);
    if (line.kind === "note" && line.note.kind === "comment") (last?.lines ?? lead).push(line);
    else groups.push({ at: place(line), lines: [line] });
  }
  // Array.prototype.sort is stable: repeated properties and Metadata keep their written order.
  return [...lead, ...groups.sort((a, b) => a.at - b.at).flatMap((g) => g.lines)];
}

const valueOf = (line: ItemChild): string => (line.kind === "property" ? line.value : "");

/** An include path is one token: quoted when it holds whitespace or a character listed in docs/dsl/formatting.md. */
function includePath(text: string): string {
  return /[\s;"()[\]{}]/.test(text) ? quote(text) : text;
}

function quote(text: string): string {
  return `"${text.replace(/["\\]/g, "\\$&")}"`;
}

/** A period after an anchor is unsupported syntax, which has no canonical form. */
function anchorText(ref: AnchorRef): string {
  if (ref.module !== undefined) throw new Unwritable(`the module of #shared:${ref.module}:`);
  if (ref.period !== undefined) throw new Unwritable(`the period after ${ref.name}`);
  return ref.name;
}

/** After `%` or `^`: `shared:` before a group ledger's name, never `tag:`. */
function scopedText(ref: AnchorRef): string {
  return `${ref.scope === undefined ? "" : `${ref.scope}:`}${anchorText(ref)}`;
}

/** `@NAT`, never `@person:NAT`. */
function reference(text: string): string {
  return `@${text.startsWith("person:") ? text.slice("person:".length) : text}`;
}

/** `#travel`, never `#tag:travel`; `#shared:<module>:<anchor>` names a group transaction. */
function tag(t: TagData): string {
  if (t.scope !== undefined && UNSUPPORTED_SCOPES.has(t.scope))
    throw new Unwritable(`the tag scope ${t.scope}`);
  const { module, ...ref } = t.ref;
  const anchor = module === undefined ? anchorText(ref) : `${module}:${anchorText(ref)}`;
  return `#${t.scope === undefined || t.scope === "tag" ? "" : `${t.scope}:`}${anchor}`;
}
