// `hueke installments`: the installment plans with what is left to repay (docs/cli.md,
// "`installments`").

import { installments, valueText, type Amount, type Hueke } from "../../index.js";
import { UsageError, type CliIO } from "../io.js";
import { amountText, csv, table } from "../output.js";
import type { Command, Options } from "./command.js";

const COLUMNS = [
  "id",
  "description",
  "original",
  "repaid",
  "remaining",
  "commodity",
  "fulfilled",
  "count",
  "settled",
];

export const installmentsCommand: Command = {
  usage:
    "installments [installment...] --at <time> --file <path> [--all] [--strict] [--now <time>]\n" +
    "  [--format table|csv]",
  options: ["at", "all"],
  run(hueke: Hueke, args: readonly string[], options: Options, io: CliIO): number {
    if (options.at === undefined) throw new UsageError("installments needs --at");
    const list = installments(hueke, {
      at: options.at,
      installments: args,
      all: options.all === true,
    });
    const described = new Map(hueke.installments.map((p) => [p.id, p.description ?? ""]));
    if (options.format === "csv") {
      const rows = list.map((p) => [
        p.installment,
        described.get(p.installment) ?? "",
        p.original.value,
        p.repaid.value,
        p.remaining.value,
        p.original.commodity,
        String(p.fulfilled),
        String(p.count),
        String(p.settled),
      ]);
      io.stdout(csv(COLUMNS, rows));
      return 0;
    }
    const value = valueText(hueke);
    const amount: (a: Amount) => string = amountText(hueke);
    io.stdout(
      table(
        list.map((p) => [
          p.installment,
          described.get(p.installment) ?? "",
          value(p.original),
          value(p.repaid),
          amount(p.remaining),
          `${String(p.fulfilled)}/${String(p.count)}`,
          p.settled ? "settled" : "",
        ]),
        [2, 3, 4, 5],
      ),
    );
    return 0;
  },
};
