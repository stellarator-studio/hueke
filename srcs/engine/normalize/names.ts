// What anchors name: the periods of billing cycles, schedules and installment plans go by their
// labels or numbers, and an anchor defined more than once defines nothing (docs/core/anchors.md).

import type { AnchorRef } from "../../data/raw/model.js";
import type { Diagnostic } from "../../data/source/source.js";
import { duplicateAnchors } from "./anchors.js";
import { periodNames, type PeriodNames } from "./cycles.js";
import type { Declarations, Where } from "./declarations.js";
import { planDates, type PlanDates } from "./installments.js";
import type { Modules } from "./modules.js";
import { scheduleCycles, type ScheduleCycle } from "./schedules.js";

export interface Names {
  /** The schedules and plans whose periods are dated; their templates are not read yet. */
  readonly schedules: readonly ScheduleCycle[];
  readonly plans: readonly PlanDates[];
  readonly periods: PeriodNames;
  /** The keys of the anchors defined more than once. */
  readonly duplicated: ReadonlySet<string>;
  /** Whether an anchor defines its record. */
  readonly defines: (ref: AnchorRef) => boolean;
}

/** Reads the names; a declared account whose anchor is defined more than once loses it. */
export function readNames(
  modules: Modules,
  declared: Declarations,
  where: Where,
  out: Diagnostic[],
): Names {
  const { accounts, settings } = declared;
  const schedules = scheduleCycles(modules.items, settings.weekStart, out);
  const plans = planDates(modules.items, accounts, settings, out);
  const periods = periodNames(
    modules.items,
    accounts,
    modules,
    schedules,
    plans,
    settings.weekStart,
    out,
  );
  const duplicated = duplicateAnchors(modules.items, accounts, where, out, periods.key);
  for (const [id, a] of accounts)
    if (a.anchor !== undefined && duplicated.has(a.anchor)) {
      const { anchor, ...rest } = a;
      accounts.set(id, rest);
    }
  return {
    schedules,
    plans,
    periods,
    duplicated,
    defines: (ref) => !duplicated.has(periods.key(ref)),
  };
}
