// `hueke planned`: the planned transactions of schedules, one row per posting (docs/cli.md,
// "`planned`").

import {
  plannedTransactions,
  timeText,
  type Amount,
  type Hueke,
  type TimeValue,
} from "../../index.js";
import { UsageError, type CliIO } from "../io.js";
import { amountText, csv, table } from "../output.js";
import type { Command, Options } from "./command.js";

const COLUMNS = ["date", "id", "description", "account", "amount", "commodity", "overdue"];

export const plannedCommand: Command = {
  usage:
    "planned [schedule...] --period <time> --at <time> --file <path> [--strict]\n" +
    "  [--format table|csv]",
  options: ["at", "period"],
  run(hueke: Hueke, args: readonly string[], options: Options, io: CliIO): number {
    if (options.period === undefined) throw new UsageError("planned needs --period");
    if (options.at === undefined) throw new UsageError("planned needs --at");
    const csvFormat = options.format === "csv";
    const planned = plannedTransactions(hueke, {
      range: options.period,
      at: options.at,
      schedules: args,
    });
    const text = amountText(hueke);
    const amount = (a: Amount): string[] => (csvFormat ? [a.value, a.commodity] : [text(a)]);
    const rows = planned.flatMap(({ period, transaction: t }) => {
      const row = (time: TimeValue, cells: readonly string[]): string[] => [
        timeText(time, hueke.settings.timezone),
        t.id,
        t.description ?? "",
        ...cells,
        csvFormat ? String(period.overdue === true) : period.overdue === true ? "overdue" : "",
      ];
      // A transaction written without postings still shows that its period is due.
      if (t.postings.length === 0) return [row(t.effective, csvFormat ? ["", "", ""] : ["", ""])];
      return t.postings.map((p) => row(p.effective, [p.account, ...amount(p.amount)]));
    });
    io.stdout(csvFormat ? csv(COLUMNS, rows) : table(rows, [4]));
    return 0;
  },
};
