// What every subcommand shares: its options, and turning filter options into one query
// (docs/cli.md, "Filters").

import {
  inAccount,
  query,
  type Axis,
  type Hueke,
  type Id,
  type Query,
  type Status,
} from "../../index.js";
import type { CliIO } from "../io.js";
import { UsageError } from "../io.js";
import type { Format } from "../output.js";

/** Every option of the command line, as `parseArgs` takes them. */
export const OPTIONS = {
  root: { type: "string" },
  file: { type: "string" },
  strict: { type: "boolean" },
  now: { type: "string" },
  format: { type: "string" },
  at: { type: "string" },
  period: { type: "string" },
  overlaps: { type: "string" },
  covers: { type: "string" },
  axis: { type: "string" },
  status: { type: "string" },
  involves: { type: "string" },
  planned: { type: "boolean" },
  cancelled: { type: "boolean" },
  id: { type: "string" },
  who: { type: "string" },
  tag: { type: "string" },
  primary: { type: "string" },
  breakdown: { type: "string" },
  all: { type: "boolean" },
  name: { type: "boolean" },
  pairs: { type: "boolean" },
  depth: { type: "string" },
  balance: { type: "boolean" },
  statement: { type: "string" },
  overdue: { type: "boolean" },
  in: { type: "string" },
  value: { type: "string" },
  price: { type: "string", multiple: true },
  "convert-costs": { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
} as const;

/** The options every command takes; `run` reads them, and `Options` shows only the format. */
const COMMON_OPTIONS = ["root", "file", "strict", "now", "format", "help"] as const;
export const COMMON: ReadonlySet<string> = new Set(COMMON_OPTIONS);

type Values = {
  readonly [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]["type"] extends "boolean"
    ? boolean
    : (typeof OPTIONS)[K] extends { readonly multiple: true }
      ? string[]
      : string;
};

/** What a command reads: the format, and the options of its own that are written. */
export interface Options extends Omit<Values, (typeof COMMON_OPTIONS)[number]> {
  readonly format: Format;
}

/** The arguments of `trades` and `holdings` (docs/cli.md, "`trades` and `holdings`"). */
export interface HeldArguments {
  readonly commodity?: Id;
  readonly accounts: readonly Id[];
}

export interface Command {
  readonly usage: string;
  readonly options: readonly string[]; // besides the common ones
  /** Set when the arguments are accounts: read as a query's filter, or as account IDs only. */
  readonly accounts?: "filter" | "ids";
  /** Set when only some arguments are accounts: the commodity asked about, and the accounts. */
  held?(hueke: Hueke, args: readonly string[]): HeldArguments;
  run(hueke: Hueke, args: readonly string[], options: Options, io: CliIO): number;
}

export const FILTERS = [
  "at",
  "period",
  "overlaps",
  "covers",
  "axis",
  "status",
  "involves",
  "id",
  "who",
  "tag",
  "primary",
  "breakdown",
];
export const OCCURRENCE = ["planned", "cancelled"] as const;

export function filtered(hueke: Hueke, accounts: readonly string[], o: Options): Query {
  let q = query(hueke);
  if (o.axis !== undefined) q = q.axis(axisOf(o.axis));
  if (accounts.length > 0) q = q.accounts(...accounts);
  if (o.at !== undefined) q = q.until(o.at);
  if (o.period !== undefined) q = q.within(o.period);
  if (o.overlaps !== undefined) q = q.overlaps(o.overlaps);
  if (o.covers !== undefined) q = q.covers(o.covers);
  if (o.status !== undefined) q = q.status(...list(o.status).map(statusOf));
  if (o.involves !== undefined) q = q.involves(...list(o.involves));
  if (o.id !== undefined) q = q.ids(...list(o.id));
  if (o.who !== undefined) q = q.entities(...list(o.who));
  if (o.tag !== undefined) q = q.tags(...list(o.tag));
  if (o.primary !== undefined) q = q.primaryTag(o.primary);
  if (o.breakdown !== undefined) q = q.breakdown(...list(o.breakdown));
  const occurrence = OCCURRENCE.filter((k) => o[k] === true);
  if (occurrence.length > 0) q = q.occurrence(...occurrence);
  return q;
}

export const list = (text: string): string[] => text.split(",").map((s) => s.trim());

/** With `--name`, the display name of an account or entity in place of its ID, when it has one. */
export function shownName(
  hueke: Hueke,
  o: Options,
): { readonly account: (id: Id) => string; readonly entity: (id: Id) => string } {
  if (o.name !== true) return { account: (id) => id, entity: (id) => id };
  const accounts = new Map(hueke.accounts.map((a) => [a.id, a.displayName ?? a.id]));
  const entities = new Map(hueke.entities.map((e) => [e.id, e.displayName ?? e.id]));
  return {
    account: (id) => accounts.get(id) ?? id,
    entity: (id) => entities.get(id) ?? id,
  };
}

function axisOf(text: string): Axis {
  if (text === "accounting" || text === "effective" || text === "txn-effective") return text;
  throw new UsageError(`unknown axis "${text}"`);
}

/**
 * The axis `--axis` names; without it, the API's default, `effective` (docs/cli.md, "Filters"). A
 * query does not tell its axis, so the dates the CLI prints need it from here.
 */
export function axisOption(o: Options): Axis {
  return o.axis === undefined ? "effective" : axisOf(o.axis);
}

function statusOf(text: string): Status {
  if (text === "none" || text === "cleared") return text;
  throw new UsageError(`unknown status "${text}"`);
}

/**
 * The account arguments that name no account of the ledger, each once (docs/cli.md, "Commands").
 * A filter also takes the merged income and expense root and its accounts.
 */
function unknownAccounts(hueke: Hueke, args: readonly string[], kind: "filter" | "ids"): string[] {
  const names = new Set(hueke.accounts.map((a) => a.id));
  const known = new Set(hueke.roots.map((r) => r.name));
  const merged = hueke.settings.incomeExpenseRoot;
  if (kind === "filter" && merged !== undefined) {
    known.add(merged);
    for (const r of hueke.roots)
      if (r.type === "income" || r.type === "expense")
        for (const a of hueke.accounts)
          if (inAccount(a.id, r.name)) names.add(merged + a.id.slice(r.name.length));
  }
  return [...new Set(args)].filter(
    (arg) => !known.has(arg) && ![...names].some((name) => inAccount(name, arg)),
  );
}

/**
 * The names among a command's arguments that the ledger does not have, as lines for standard error
 * (docs/cli.md, "Commands" and "`trades` and `holdings`").
 */
export function unknownNames(command: Command, hueke: Hueke, args: readonly string[]): string {
  const held = command.held?.(hueke, args);
  const commodity = held?.commodity;
  const unused = commodity !== undefined && !hueke.commodities.some((c) => c.id === commodity);
  const accounts = held
    ? unknownAccounts(hueke, held.accounts, "ids")
    : command.accounts
      ? unknownAccounts(hueke, args, command.accounts)
      : [];
  return [
    ...(unused ? [`hueke: no commodity "${commodity}"\n`] : []),
    ...accounts.map((a) => `hueke: no account "${a}"\n`),
  ].join("");
}

export function noArguments(name: string, args: readonly string[]): void {
  if (args.length > 0) throw new UsageError(`${name} takes no arguments`);
}
