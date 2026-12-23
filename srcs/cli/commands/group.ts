// `hueke group`: an anchor's record, then the members of the group of a tag or a primary tag
// (docs/core/anchors.md, "Groups").

import {
  anchorKey,
  query,
  timeText,
  type AnchorRef,
  type Hueke,
  type Query,
  type TimeValue,
} from "../../index.js";
import { UsageError, type CliIO } from "../io.js";
import { csv, table } from "../output.js";
import type { Command, Options } from "./command.js";

/** One line of the output. */
type Line = [role: string, date: string, kind: string, id: string, description: string];

export const groupCommand: Command = {
  usage:
    "group <#scope:anchor | ^anchor | ^shared:name> --file <path> [--strict] [--now <time>] [--format table|csv]",
  options: [],
  run(hueke: Hueke, args: readonly string[], options: Options, io: CliIO): number {
    const [written, ...extra] = args;
    if (written === undefined || extra.length > 0)
      throw new UsageError("group takes exactly one tag or primary tag");
    let anchor: string;
    let members: Query;
    if (written.startsWith("^")) {
      anchor = anchorKey(refOf(written.slice(1)));
      members = query(hueke).primaryTag(anchor);
    } else if (written.startsWith("#")) {
      const colon = written.indexOf(":");
      if (colon < 0)
        throw new UsageError(`${written} has no scope: write #tag:${written.slice(1)}`);
      // Only `shared` names a module; another scope says what the tag means, not where it points.
      const shared = written.startsWith("#shared:");
      anchor = anchorKey(shared ? refOf(written.slice(1)) : { name: written.slice(colon + 1) });
      members = query(hueke).tags(written);
    } else
      throw new UsageError(`${written} is not a tag (#scope:anchor) or a primary tag (^anchor)`);

    const time = (t: TimeValue): string => timeText(t, hueke.settings.timezone);
    const lines: Line[] = [];
    const record = anchorRecord(hueke, anchor, time);
    if (record) lines.push(record);
    for (const t of members)
      lines.push(["member", time(t.effective), "transaction", t.id, t.description ?? ""]);
    io.stdout(
      options.format === "csv"
        ? csv(["role", "date", "kind", "id", "description"], lines)
        : table(lines),
    );
    return 0;
  },
};

/**
 * The anchor written after `^` or `#`, without the scope `tag`: `x`, `tag:x`, `shared:<name>` or
 * `shared:<name>:<anchor>`.
 */
function refOf(text: string): AnchorRef {
  const [scope, name = "", anchor] = text.split(":");
  if (scope === "shared")
    return anchor === undefined
      ? { scope: "shared", name }
      : { scope: "shared", module: name, name: anchor };
  return { name: scope === "tag" ? name : text };
}

/** The record that defines the anchor: occurred first, then planned or cancelled, then accounts and schedules. */
function anchorRecord(
  hueke: Hueke,
  anchor: string,
  time: (t: TimeValue) => string,
): Line | undefined {
  for (const q of [query(hueke).ids(anchor), query(hueke).ids(anchor).occurrence()]) {
    const [posting] = q.postings();
    if (posting?.id === anchor) {
      const t = hueke.transactions.find((x) => x.id === posting.transaction);
      return ["anchor", time(posting.effective), "posting", anchor, t?.description ?? ""];
    }
    const [t] = q;
    if (t?.id === anchor)
      return ["anchor", time(t.effective), "transaction", anchor, t.description ?? ""];
  }
  const account = hueke.accounts.find((a) => a.anchor === anchor);
  if (account) return ["anchor", "", "account", account.id, ""];
  const schedule = hueke.schedules.find((s) => s.id === anchor);
  if (schedule) return ["anchor", "", "schedule", schedule.id, schedule.description ?? ""];
  const plan = hueke.installments.find((p) => p.id === anchor);
  return plan && ["anchor", "", "installment", plan.id, plan.description ?? ""];
}
