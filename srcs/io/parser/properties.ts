// The values of properties (docs/dsl/records.md): each is checked as its line is read, and a
// schedule or an installment plan as a whole once it has all its lines.

import { mapOf, sourceOf } from "../../data/raw/include.js";
import type {
  ItemChild,
  ItemData,
  PostingChild,
  PostingData,
  PropertyLine,
} from "../../data/raw/model.js";
import { METADATA_TYPES } from "../../data/model/metadata.js";
import { timeTextError } from "../../data/time/text.js";
import { anchorName, period } from "./anchors.js";
import { BlockError, identifier } from "./errors.js";
import {
  accountError,
  aliasError,
  amountError,
  anchorError,
  commodityError,
  entityError,
  templateError,
} from "./identifiers.js";

export type Kind = ItemData["kind"];

/** A record being read, with the lines it has so far. */
export interface Block {
  item: ItemData;
  kind: Kind;
  span: { start: number; end: number };
  lines: ItemChild[];
  postings?: PostingData[];
  posting?: { lines: PostingChild[]; span: { start: number; end: number } };
  statement?: CycleState & {
    children: ItemChild[];
    span: { start: number; end: number };
  };
  /** Keys seen in the record; for a rule, segment keys only since the last `active`. */
  seen: Set<string>;
  /** Only on a schedule: its cycle. */
  cycle?: CycleState;
}

/**
 * `share @<entity> <ratio>` in a `module` declaration, returning `@<entity>`; the ratio is read
 * during normalization.
 */
function moduleShare(value: string): string {
  const m = /^@(\S+)\s+(\S+)$/.exec(value);
  if (!m) throw new BlockError("parse.syntax", `share takes @<entity> and a ratio: "${value}"`);
  identifier(entityError(m[1] ?? ""));
  if ((m[2] ?? "").startsWith("-"))
    throw new BlockError("parse.syntax", `a ratio cannot be negative: "${m[2] ?? ""}"`);
  return `@${m[1] ?? ""}`;
}

/** `map <account> -> <account>`, `map @<entity> -> @<entity>`, `map commodity <code> -> <code>`. */
function mapping(value: string): void {
  const m = mapOf(value);
  if (!m) throw new BlockError("parse.syntax", `map takes a name, "->" and a name: "${value}"`);
  const { from, to } = m;
  if (m.commodity) {
    identifier(commodityError(from));
    identifier(commodityError(to));
  } else if (from.startsWith("@") || to.startsWith("@")) {
    if (!from.startsWith("@") || !to.startsWith("@"))
      throw new BlockError("parse.syntax", `map an entity to an entity: "${value}"`);
    identifier(entityError(from.slice(1)));
    identifier(entityError(to.slice(1)));
  } else {
    identifier(accountError(from));
    identifier(accountError(to));
  }
}

// ---- Billing cycles (docs/dsl/records.md, "Billing cycles") ----

const UNITS = /^([1-9]\d*) (day|week|month|quarter|year)s?$/;
const DUE = /^(?:\+(\d+) days?|next-month ([1-9]|[12]\d|3[01]))$/;

// ---- Schedules and installment plans (docs/dsl/records.md, "Schedules" and "Installments") ----

export const PLAN_OVERRIDES = ["date", "amount", "interest", "fee", "rate"] as const;
/** The properties of a plan that take one of a few words. */
const PLAN_WORDS: Readonly<Record<string, readonly string[]>> = {
  method: ["zero-rate", "amortized"],
  "periodic-rate": ["nominal", "effective"],
  "first-period": ["whole", "daily"],
  rounding: ["half-up", "half-even", "down"],
  absorb: ["last", "first"],
};

/** Checks one property of an installment plan that is not its cycle's. */
export function planProperty(line: PropertyLine): void {
  const { key } = line;
  const value = tokensOf(line.value);
  const words = PLAN_WORDS[key];
  if (words && !words.includes(value))
    throw new BlockError("parse.syntax", `${key} is ${words.join(" or ")}, not "${value}"`);
  if (key === "rate") rateText(value);
  if (key === "principal" || key === "fee") moneyText(key, value);
  if (key === "follows") anchorName(value);
}

/** `type choice` and `choice` lines go together. */
function metadataComplete({ lines, seen }: Block): void {
  const choice = lines.some(
    (l) => l.kind === "property" && l.key === "type" && l.value === "choice",
  );
  if (choice && !seen.has("choice"))
    throw new BlockError("parse.syntax", "type choice needs a choice");
  if (!choice && seen.has("choice"))
    throw new BlockError("parse.syntax", "choice goes with type choice");
}

/** `3.5%`; the number is read during normalization. */
function rateText(value: string): void {
  if (!/^[^\s-]\S*%$/.test(value))
    throw new BlockError("parse.syntax", `a rate is a number and "%": "${value}"`);
}

/** An amount, as the value of a property. */
function moneyText(what: string, value: string): void {
  if (value === "") throw new BlockError("parse.syntax", `${what} needs an amount`);
  identifier(amountError(value));
}

/** Checks a record that has all its lines. */
export function complete(block: Block): void {
  const { kind, seen, postings = [] } = block;
  if (kind === "metadata") metadataComplete(block);
  if (kind !== "schedule" && kind !== "installment") return;
  if (postings.length === 0)
    throw new BlockError(
      "parse.syntax",
      `${kind === "schedule" ? "a schedule" : "an installment plan"} needs template lines`,
    );
  if (kind === "schedule") return;
  for (const key of ["principal", "count", "method"])
    if (!seen.has(key)) throw new BlockError("parse.syntax", `an installment plan needs ${key}`);
  const written = (key: string): PropertyLine[] =>
    block.lines.filter((l): l is PropertyLine => l.kind === "property" && l.key === key);
  const amortized = tokensOf(written("method")[0]?.value ?? "") === "amortized";
  if (amortized && !seen.has("rate"))
    throw new BlockError("parse.syntax", "method amortized needs a rate");
  for (const key of ["rate", "periodic-rate"])
    if (!amortized && seen.has(key))
      throw new BlockError("parse.unexpected-property", `method zero-rate does not take "${key}"`);
  if (!amortized && written("override").some((l) => tokensOf(l.value).split(" ")[1] === "rate"))
    throw new BlockError("parse.syntax", "method zero-rate has no rate to override");
  if (seen.has("follows") && (written("from").length > 1 || seen.has("every")))
    throw new BlockError("parse.syntax", "follows takes at most one from, and no every");
  const amounts = postings.filter((p) => p.slot?.name === "amount" && !p.slot.negated);
  if (amounts.length === 0)
    throw new BlockError("template.missing-slot", "a template line must hold amount");
  if (amounts.length > 1)
    throw new BlockError("parse.syntax", "one template line holds amount, not more");
}

type OverrideParam = "close" | "due" | "posting" | (typeof PLAN_OVERRIDES)[number];

/** What the properties of a cycle written so far say about the next one. */
interface CycleState {
  readonly seen: Set<string>;
  /** Whether the current segment has its `every`; undefined before the first `from`. */
  every?: boolean;
}

/** Checks one property under `statement`, in the order written. */
export function statementProperty(statement: CycleState, line: PropertyLine): void {
  const { key } = line;
  if (key === "follows" || key === "skip")
    throw new BlockError("parse.unexpected-property", `statement does not take "${key}"`);
  if (key !== "from" && key !== "every" && key !== "override") {
    if (statement.seen.has(key))
      throw new BlockError("parse.duplicate-property", `"${key}" is written twice`);
    statement.seen.add(key);
  }
  cycleProperty(statement, line, ["close", "due"]);
}

/**
 * Checks one property of a cycle, in the order written: under `statement`, on a schedule or on a plan.
 * `params` are the parameters its overrides take.
 */
export function cycleProperty(
  cycle: CycleState,
  line: PropertyLine,
  params: readonly OverrideParam[],
): void {
  const { key } = line;
  // Tokens are separated by any run of spaces and tabs (docs/dsl/lexical.md, "Whitespace").
  const value = tokensOf(line.value);
  if (key === "from") {
    cycle.every = false;
    date(value, "from");
  } else if (key === "every") {
    if (cycle.every !== false)
      throw new BlockError(
        "parse.syntax",
        cycle.every === undefined
          ? "every comes after a from"
          : "a segment has one every; start another with from",
      );
    cycle.every = true;
    if (!UNITS.test(value))
      throw new BlockError("parse.syntax", `every takes a whole number and a unit: "${value}"`);
  } else if (key === "override") override(value, params);
  else if (key === "skip") selector(value);
  else if (key === "count" && !/^[1-9]\d*$/.test(value))
    throw new BlockError("parse.syntax", `count takes a whole number from 1: "${value}"`);
  else if (key === "until") date(value, "until");
  else if (key === "due" && !DUE.test(value))
    throw new BlockError("parse.syntax", `due is "+<n> days" or "next-month <day>": "${value}"`);
}

/** Checks the value of a property that is not a cycle's or a plan's. */
export function checkProperty(kind: Kind, line: PropertyLine, seen: Set<string>): void {
  const { key } = line;
  if (kind === "commodity") {
    if (seen.has("item") && seen.has("precision"))
      throw new BlockError("parse.unexpected-property", "an item commodity has no precision");
    if (key === "precision" && !/^\d+$/.test(line.value))
      throw new BlockError("parse.syntax", `precision must be a whole number: "${line.value}"`);
    if (key === "alias") {
      const m = /^(\S+)\s+(prefix|suffix)$/.exec(line.value);
      if (!m?.[1])
        throw new BlockError(
          "parse.syntax",
          `alias needs a text and prefix or suffix: "${line.value}"`,
        );
      identifier(aliasError(m[1]));
    }
    if (key === "format") {
      identifier(templateError(line.value));
    }
  }
  if (kind === "account" && key === "primary") identifier(commodityError(line.value));
  if (kind === "module" && key === "share") {
    const member = `share ${moduleShare(line.value)}`;
    if (seen.has(member))
      throw new BlockError("parse.syntax", `${member.slice(6)} is already a member`);
    seen.add(member);
  }
  if (kind === "account" && key === "source") {
    const source = sourceOf(line.value);
    if (!source)
      throw new BlockError(
        "parse.syntax",
        `source takes a path, then "as <name>" or "as ^<name>": "${line.value}"`,
      );
    identifier(anchorError(source.as));
  }
  if (kind === "account" && key === "self") {
    if (!line.value.startsWith("@") || /\s/.test(line.value))
      throw new BlockError("parse.syntax", `self takes one entity: "${line.value}"`);
    identifier(entityError(line.value.slice(1)));
  }
  if (kind === "account" && key === "map") mapping(line.value);
  if (key === "display-name" && line.value === "")
    throw new BlockError("parse.syntax", "display-name needs a text");
  if (kind === "metadata" && key === "type" && !METADATA_TYPES.some((t) => t === line.value))
    throw new BlockError(
      "parse.syntax",
      `type is ${METADATA_TYPES.join(", ")}, not "${line.value}"`,
    );
  if (key === "choice") {
    if (line.value === "") throw new BlockError("parse.syntax", "choice needs a text");
    const written = `choice ${line.value}`;
    if (seen.has(written))
      throw new BlockError("parse.syntax", `the choice "${line.value}" is written twice`);
    seen.add(written);
  }
  if (key === "obligation" && line.value !== "receivable" && line.value !== "payable")
    throw new BlockError(
      "parse.syntax",
      `obligation is receivable or payable, not "${line.value}"`,
    );
  if (key === "pad-account") {
    if (line.value === "" || /\s/.test(line.value))
      throw new BlockError("parse.syntax", "pad-account takes one account");
    identifier(accountError(line.value));
  }
}

/** The tokens of a value, joined by single spaces. */
function tokensOf(text: string): string {
  return text.trim().split(/\s+/).join(" ");
}

/** A local date: `2026-01-25`. */
function date(text: string, what: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text))
    throw new BlockError("parse.syntax", `${what} takes a date: "${text}"`);
  const error = timeTextError(text, false);
  if (error) throw new BlockError("parse.invalid-time", error);
}

/** `override <selector> <parameter> <value>`: `close` and `date` take a date, `due` a due,
 * `posting` an account and an amount, and the figures of a plan an amount. */
function override(text: string, params: readonly OverrideParam[]): void {
  const [periods = "", param = "", ...rest] = text.split(" ");
  const value = rest.join(" ");
  if (!(params as readonly string[]).includes(param) || value === "")
    throw new BlockError(
      "parse.syntax",
      `override takes periods, ${params.join(" or ")}, and a value: "${text}"`,
    );
  if (param === "posting") {
    const [account = "", ...amount] = rest;
    selector(periods.replace(/^((?:(?!\.\.).)+)\.\.$/, "$1")); // it may have no end
    identifier(accountError(account));
    moneyText(param, amount.join(" "));
    return;
  }
  selector(periods);
  if (param === "close" || param === "date") date(value, param);
  else if (param === "rate") rateText(value);
  else if (param !== "due") moneyText(param, value);
  else if (!DUE.test(value))
    throw new BlockError("parse.syntax", `due is "+<n> days" or "next-month <day>": "${value}"`);
}

/** The periods a line selects: a label or a period number, or a range of either. */
function selector(text: string): void {
  const ends = text.split("..");
  if (ends.length > 2 || ends.some((e) => e === "") || /\s/.test(text))
    throw new BlockError("parse.syntax", `"${text}" is not a period or a range of periods`);
  const kinds = ends.map((e) => (period(e).startsWith("n") ? "n" : "label"));
  if (kinds.length === 2 && kinds[0] !== kinds[1])
    throw new BlockError("parse.syntax", `"${text}" mixes a label and a period number`);
}
