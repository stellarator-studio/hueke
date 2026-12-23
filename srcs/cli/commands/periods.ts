// `hueke periods`: the periods of one cycle at `--at`; for a billing cycle, one row per period and
// commodity, with the statement's due date, progress and status from `reconcile`; for a schedule
// or an installment plan,
// one row per period (docs/cli.md, "`periods` and statements" and "`planned`").

import {
  installments,
  periods,
  reconcile,
  valueText,
  type Amount,
  type Hueke,
} from "../../index.js";
import { UsageError, type CliIO } from "../io.js";
import { csv, table } from "../output.js";
import type { Command, Options } from "./command.js";

const COLUMNS = [
  "n",
  "label",
  "date",
  "realization",
  "commodity",
  "due",
  "original",
  "repaid",
  "remaining",
  "checked",
  "overdue",
];

export const periodsCommand: Command = {
  usage:
    "periods <anchor> --at <time> --file <path> [--period <time>] [--overdue] [--strict] [--now <time>]\n" +
    "  [--format table|csv]",
  options: ["at", "period", "overdue"],
  run(hueke: Hueke, args: readonly string[], options: Options, io: CliIO): number {
    const [cycle, ...extra] = args;
    if (cycle === undefined || extra.length > 0)
      throw new UsageError("periods takes exactly one anchor");
    if (options.at === undefined) throw new UsageError("periods needs --at");
    const list = periods(hueke, {
      cycle,
      at: options.at,
      ...(options.period !== undefined && { range: options.period }),
    });
    const account = hueke.accounts.find((a) => a.anchor === cycle && a.statement);
    const views = account ? reconcile(hueke, { account: account.id, at: options.at }) : [];
    const csvFormat = options.format === "csv";
    const [plan] = hueke.installments.some((p) => p.id === cycle)
      ? installments(hueke, { installments: [cycle], at: options.at })
      : [];
    if (plan || hueke.schedules.some((s) => s.id === cycle)) {
      const text = csvFormat ? (a: Amount): string => a.value : valueText(hueke);
      // The figures of an installment plan's periods, in one commodity.
      const figures = (n: number): string[] => {
        const own = plan?.periods[n - 1];
        return own
          ? [text(own.amount), text(own.interest), text(own.fee), own.amount.commodity]
          : [];
      };
      const columns = ["n", "label", "date", "realization", "overdue"];
      if (plan) columns.push("amount", "interest", "fee", "commodity");
      const overdue = (p: (typeof list)[number]): string =>
        csvFormat ? String(p.overdue === true) : p.overdue === true ? "overdue" : "";
      const rows = list
        .filter((p) => options.overdue !== true || p.overdue === true)
        .map((p) => [String(p.n), p.label, p.date, p.realization, overdue(p), ...figures(p.n)]);
      io.stdout(csvFormat ? csv(columns, rows) : table(rows, [0, 5, 6, 7]));
      return 0;
    }
    // The commodity has its own column, so values are written without it.
    const value = csvFormat ? (a: Amount): string => a.value : valueText(hueke);
    const flag = (on: boolean | undefined, word: string): string =>
      csvFormat ? String(on === true) : on === true ? word : "";
    const rows = list.flatMap((p) => {
      const head = [String(p.n), p.label, p.date, p.realization];
      const own = views.filter((v) => v.period?.n === p.n);
      if (own.length === 0)
        return options.overdue === true ? [] : [[...head, "", "", "", "", "", "", ""]];
      return own
        .filter((v) => options.overdue !== true || v.overdue === true)
        .map((v) => [
          ...head,
          v.commodity,
          v.due ?? "",
          v.progress ? value(v.progress.original) : "",
          v.progress ? value(v.progress.repaid) : "",
          v.progress ? value(v.progress.remaining) : "",
          flag(v.checked, "checked"),
          flag(v.overdue, "overdue"),
        ]);
    });
    io.stdout(csvFormat ? csv(COLUMNS, rows) : table(rows, [0, 6, 7, 8]));
    return 0;
  },
};
