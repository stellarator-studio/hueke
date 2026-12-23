// `hueke trades` and `hueke holdings`: the rows of the API's `trades` and `holdings` (docs/cli.md,
// "`trades` and `holdings`").

import {
  holdings,
  timeText,
  trades,
  type Diagnostic,
  type Hueke,
  type Id,
  type PriceEntry,
} from "../../index.js";
import { UsageError, type CliIO } from "../io.js";
import { amountText, csv, roundedText, table } from "../output.js";
import { diagnosticLine } from "./check.js";
import type { Command, HeldArguments, Options } from "./command.js";

/** The commodity comes first, always. */
function tradesArguments(_: Hueke, args: readonly string[]): HeldArguments {
  const [commodity, ...accounts] = args;
  return { ...(commodity !== undefined && { commodity }), accounts };
}

/** The first argument is an account when its first segment starts one; then every one is. */
function holdingsArguments(hueke: Hueke, args: readonly string[]): HeldArguments {
  const root = (id: Id): string => id.split(":")[0] ?? "";
  const [first] = args;
  const account =
    first === undefined ||
    hueke.roots.some((r) => r.name === root(first)) ||
    hueke.accounts.some((a) => root(a.id) === root(first));
  return account ? { accounts: args } : tradesArguments(hueke, args);
}

export const tradesCommand: Command = {
  usage:
    "trades <commodity> [account...] --in <commodity> --file <path> [--period <time>]\n" +
    "  [--convert-costs] [--strict] [--now <time>] [--format table|csv]",
  options: ["in", "period", "convert-costs"],
  held: tradesArguments,
  run(hueke: Hueke, args: readonly string[], options: Options, io: CliIO): number {
    const { commodity, accounts } = tradesArguments(hueke, args);
    if (commodity === undefined) throw new UsageError("trades needs a commodity");
    const quote = quoteOf("trades", options);
    const { rows, diagnostics } = trades(hueke, {
      commodity,
      quote,
      accounts,
      ...(options.period !== undefined && { range: options.period }),
      convertCosts: options["convert-costs"] === true,
    });
    const date = (r: (typeof rows)[number]): string =>
      timeText(r.effective, hueke.settings.timezone);
    if (options.format === "csv")
      io.stdout(
        csv(
          [
            "date",
            "transaction",
            "posting",
            "quantity",
            "commodity",
            "unit_price",
            "total",
            "cost",
            "realized",
            "average_cost",
            "quote",
          ],
          rows.map((r) => [
            date(r),
            r.transaction,
            r.posting,
            r.quantity,
            commodity,
            r.unitPrice ?? "",
            r.total ?? "",
            r.cost ?? "",
            r.realized ?? "",
            r.averageCost ?? "",
            quote,
          ]),
        ),
      );
    else {
      const { amount, perUnit } = figures(hueke, quote);
      const quantity = amountText(hueke);
      io.stdout(
        headed(
          [
            "date",
            "transaction",
            "posting",
            "quantity",
            "unit price",
            "total",
            "cost",
            "realized",
            "average cost",
          ],
          rows.map((r) => [
            date(r),
            r.transaction,
            r.posting,
            quantity({ value: r.quantity, commodity }),
            perUnit(r.unitPrice),
            amount(r.total),
            amount(r.cost),
            amount(r.realized),
            perUnit(r.averageCost),
          ]),
          3,
        ),
      );
    }
    warn(io, diagnostics);
    return 0;
  },
};

export const holdingsCommand: Command = {
  usage:
    "holdings [commodity] [account...] --in <commodity> --at <time> --file <path>\n" +
    "  [--value ledger|cost] [--price <commodity>=<unit price>]... [--convert-costs]\n" +
    "  [--strict] [--now <time>] [--format table|csv]",
  options: ["in", "at", "value", "price", "convert-costs"],
  held: holdingsArguments,
  run(hueke: Hueke, args: readonly string[], options: Options, io: CliIO): number {
    const quote = quoteOf("holdings", options);
    if (options.at === undefined) throw new UsageError("holdings needs --at");
    if (options.value !== undefined && options.price)
      throw new UsageError("--value and --price do not go together");
    const value = options.price ? "ledger" : options.value;
    if (value !== undefined && value !== "ledger" && value !== "cost")
      throw new UsageError(`unknown value "${value}"`);
    const { holdings: rows, diagnostics } = holdings(hueke, {
      ...holdingsArguments(hueke, args),
      quote,
      at: options.at,
      convertCosts: options["convert-costs"] === true,
      ...(value !== undefined && { value }),
      ...(options.price && { override: options.price.map((text) => priceOf(text, quote)) }),
    });
    if (options.format === "csv")
      io.stdout(
        csv(
          [
            "commodity",
            "quantity",
            "cost",
            "average_cost",
            "unit_price",
            "value",
            "unrealized",
            "value_source",
            "quote",
          ],
          rows.map((r) => [
            r.commodity,
            r.quantity,
            r.cost ?? "",
            r.averageCost ?? "",
            r.unitPrice ?? "",
            r.value ?? "",
            r.unrealized ?? "",
            r.valueSource ?? "",
            quote,
          ]),
        ),
      );
    else {
      const { amount, perUnit } = figures(hueke, quote);
      const quantity = amountText(hueke);
      io.stdout(
        headed(
          [
            "quantity",
            "cost",
            "average cost",
            ...(value === undefined ? [] : ["unit price", "value", "unrealized", "source"]),
          ],
          rows.map((r) => [
            quantity({ value: r.quantity, commodity: r.commodity }),
            amount(r.cost),
            perUnit(r.averageCost),
            ...(value === undefined
              ? []
              : [perUnit(r.unitPrice), amount(r.value), amount(r.unrealized), r.valueSource ?? ""]),
          ]),
          0,
        ),
      );
    }
    warn(io, diagnostics);
    return 0;
  },
};

function quoteOf(name: string, options: Options): Id {
  if (!options.in) throw new UsageError(`${name} needs --in`);
  return options.in;
}

/** One `--price`, such as `AAPL=175`. */
function priceOf(text: string, quote: Id): PriceEntry {
  const [, commodity, unitPrice] = /^([^=]+)=(\d+(?:\.\d+)?)$/.exec(text) ?? [];
  if (commodity === undefined || unitPrice === undefined)
    throw new UsageError(`--price ${text}: write <commodity>=<unit price>, such as AAPL=175`);
  return { commodity, quote, unitPrice };
}

/** How a table writes amounts in the quote, and unit prices, which keep more decimal places. */
function figures(
  hueke: Hueke,
  quote: Id,
): Record<"amount" | "perUnit", (value: string | undefined) => string> {
  const text = amountText(hueke);
  const precision = hueke.commodities.find((c) => c.id === quote)?.precision ?? 0;
  const upTo =
    (extra: number) =>
    (value: string | undefined): string =>
      value === undefined
        ? ""
        : text({ value: roundedText(value, precision + extra), commodity: quote });
  return { amount: upTo(2), perUnit: upTo(4) };
}

/** A table under a line of headings, its figures right-aligned from column `first`; empty without rows. */
function headed(
  headings: readonly string[],
  rows: readonly (readonly string[])[],
  first: number,
): string {
  if (rows.length === 0) return "";
  const right = headings.flatMap((h, i) => (i >= first && h !== "source" ? [i] : []));
  return table([headings, ...rows], right);
}

/** The warnings of a result, which have no place in a file. */
function warn(io: CliIO, diagnostics: readonly Diagnostic[]): void {
  for (const d of diagnostics) io.stderr(diagnosticLine(d));
}
