// `hueke query`: the matching postings, in query order.

import { pairedPostings, type Hueke } from "../../index.js";
import type { CliIO } from "../io.js";
import { csv } from "../output.js";
import {
  axisOption,
  FILTERS,
  filtered,
  OCCURRENCE,
  shownName,
  type Command,
  type Options,
} from "./command.js";
import { postingRows, postingTable } from "./postings.js";

export const queryCommand: Command = {
  usage:
    "query [account...] --file <path> [--at <time>] [--period <time>] [--overlaps <time>]\n" +
    "  [--covers <time>] [--axis <axis>] [--status <status,...>] [--involves <commodity,...>]\n" +
    "  [--id <id,...>] [--who <entity,...>] [--tag <tag,...>] [--primary <anchor>]\n" +
    "  [--breakdown <name,...>] [--planned] [--cancelled] [--name] [--pairs] [--strict] [--now <time>]\n" +
    "  [--format table|csv]",
  options: [...FILTERS, ...OCCURRENCE, "name", "pairs"],
  accounts: "filter",
  run(hueke: Hueke, args: readonly string[], options: Options, io: CliIO): number {
    const axis = axisOption(options);
    const postings = filtered(hueke, args, options).postings();
    const rows = postingRows(
      hueke,
      options.pairs === true ? pairedPostings(hueke, postings) : postings,
      axis,
      shownName(hueke, options).account,
    );
    if (options.format === "csv")
      io.stdout(
        csv(
          [
            "date",
            "transaction",
            "posting",
            "occurrence",
            "status",
            "account",
            "value",
            "commodity",
            "description",
          ],
          rows.map((r) => [
            r.date,
            r.transaction,
            r.posting,
            r.occurrence,
            r.status,
            r.account,
            r.amount.value,
            r.amount.commodity,
            r.description,
          ]),
        ),
      );
    else io.stdout(postingTable(hueke, rows));
    return 0;
  },
};
