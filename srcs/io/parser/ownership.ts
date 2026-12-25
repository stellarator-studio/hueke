// Which lines each record takes (docs/dsl/lexical.md, "Ownership").

import type { DeclarationKind } from "../../data/raw/model.js";

const CYCLE = ["from", "every", "count", "until", "follows", "skip"];
export const ACCEPTS: Partial<Record<DeclarationKind | "transaction", readonly string[]>> = {
  transaction: ["share", "into"],
  commodity: ["display-name", "item", "precision", "format", "alias"],
  account: [
    "display-name",
    "active",
    "obligation",
    "pad-account",
    "primary",
    "allow",
    "deny",
    "statement",
    "source",
    "self",
    "map",
  ],
  entity: ["display-name", "type"],
  metadata: ["display-name", "type", "choice"],
  module: ["share"],
  schedule: [...CYCLE, "override"],
  installment: [
    ...CYCLE.filter((k) => k !== "until"),
    "override",
    "principal",
    "method",
    "rate",
    "periodic-rate",
    "first-period",
    "rounding",
    "absorb",
    "fee",
  ],
  rule: ["active", "rate", "fixed", "follows", "every", "cap", "minimum", "rounding", "cap-group"],
};
export const STATEMENT = [...CYCLE, "due", "override"];
/** Properties that may repeat in a record; any other property is written at most once. */
export const REPEATABLE: Partial<Record<DeclarationKind | "transaction", readonly string[]>> = {
  transaction: ["share"],
  commodity: ["alias"],
  account: ["map"],
  metadata: ["choice"],
  module: ["share"],
  schedule: ["from", "every", "override", "skip"],
  installment: ["from", "every", "override", "skip"],
  rule: ["active", "cap", "minimum"],
};
/** `active` opens a new segment of a rule; these properties are once per segment. */
export const RULE_SEGMENT = ["rate", "fixed", "rounding"];
/** Records whose blocks accept whole-line Metadata. */
export const TAKES_META = new Set<string>([
  "transaction",
  "balance",
  "price",
  "commodity",
  "account",
  "entity",
  "metadata",
  "module",
  "schedule",
  "installment",
  "rule",
]);
export const TEMPLATE = new Set<string>(["schedule", "installment", "rule"]);
