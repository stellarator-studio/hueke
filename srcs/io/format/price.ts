// addPrice(ledger, …): the text patch that appends one price record to a module of the ledger
// (docs/core/valuation.md, "Writing a price record"). Reads the initialized ledger as plain data;
// never writes files.

import { markedNumber } from "../../data/model/display.js";
import type { NoteLine, ModuleData, PriceRecordData } from "../../data/raw/model.js";
import type { SourcePath, TextPatch } from "../../data/source/source.js";
import { isOneDayOrMoment, parseTime, TimeError } from "../../data/time/time.js";
import type { TimeValue } from "../../data/time/types.js";
import type { Decimal, Id } from "../../data/values/types.js";
import { compareValues } from "../../data/values/decimal.js";
import { parse } from "../parser/parse.js";
import { serialize, type SerializeLedger } from "./serialize.js";

/** What addPrice reads from an initialized ledger. */
interface PriceLedger extends SerializeLedger {
  readonly modules: readonly SourcePath[];
  readonly data: ReadonlyMap<SourcePath, ModuleData>;
}

export interface AddPriceOptions {
  /** One of the ledger's modules: the root or a module it includes. */
  readonly source: SourcePath;
  /** One day or one moment, as ledger text: `2026-11-27`, `2026-11-27T13:30`. */
  readonly at: string;
  readonly commodity: Id;
  readonly quote: Id;
  readonly unitPrice: Decimal;
  readonly meta?: readonly (readonly [string, string])[];
}

/** The patch that appends the price record at the end of `source`, after one blank line. */
export function addPrice(ledger: PriceLedger, options: AddPriceOptions): TextPatch {
  const { source, at, commodity, quote, unitPrice, meta = [] } = options;
  const module = ledger.modules.includes(source) ? ledger.data.get(source) : undefined;
  if (!module) throw new Error(`addPrice() needs an initialized ledger and one of its modules`);
  let time: TimeValue;
  try {
    time = parseTime(at, {
      timezone: ledger.settings.timezone,
      weekStart: ledger.settings.weekStart,
    });
  } catch (e) {
    if (e instanceof TimeError)
      throw new Error(`addPrice(): ${e.code}: ${e.message}`, { cause: e });
    throw e;
  }
  if (!isOneDayOrMoment(time)) throw new Error(`addPrice(): ${at} is not one day or one moment`);
  if (commodity === quote) throw new Error(`addPrice(): ${commodity} is priced in itself`);
  let positive: boolean;
  try {
    positive = compareValues(unitPrice, "0") > 0;
  } catch {
    positive = false;
  }
  if (!positive) throw new Error(`addPrice(): "${unitPrice}" is not a positive value`);
  // A key written twice would read back with only its later value.
  if (new Set(meta.map(([key]) => key)).size < meta.length)
    throw new Error(`addPrice(): a metadata key is given twice`);

  const fraction = unitPrice.split(".")[1] ?? "";
  const number = unitPrice.includes("/")
    ? `(${unitPrice})`
    : markedNumber(unitPrice, fraction.length, ledger.settings);
  const lines: NoteLine[] = meta.map(([key, value]) => ({
    kind: "note",
    note: { kind: "meta", key, value },
  }));
  const record: PriceRecordData = {
    kind: "price",
    time: at,
    commodity,
    amount: `${number} ${quote}`,
    lines,
  };
  const written = serialize(ledger, record);
  // It must read back as the same record: a code or a key that cannot be written does not.
  const back = parse(source, written);
  const [item] = back.items;
  const same =
    back.diagnostics.length === 0 &&
    back.items.length === 1 &&
    item?.kind === "price" &&
    item.commodity === commodity &&
    item.amount.endsWith(` ${quote}`) &&
    item.lines.length === meta.length &&
    item.lines.every((l, i) => {
      const [key, value] = meta[i] ?? [];
      return l.note.kind === "meta" && l.note.key === key && l.note.value === value;
    });
  if (!same) throw new Error(`addPrice(): the price record cannot be written as given`);

  const text = module.text;
  // Lines written follow the file's own line break.
  const eol = /\r\n/.test(text) && !/(^|[^\r])\n/.test(text) ? "\r\n" : "\n";
  const lead =
    text === "" || text.endsWith(`${eol}${eol}`) ? "" : text.endsWith(eol) ? eol : eol + eol;
  return {
    source,
    start: text.length,
    end: text.length,
    text: lead + written.replaceAll("\n", eol),
    expect: "",
  };
}
