// Reading the price tables a call is given; apart from `valuation.ts`, whose exports are public.

import { compareText } from "../data/model/order.js";
import type { Id } from "../data/model/types.js";
import { compareValues, rational, type Rational } from "../data/values/decimal.js";
import type { PriceEntry } from "./valuation.js";

/**
 * The entries of a price table, checked (docs/core/valuation.md, "Price tables").
 */
export function tableOf(
  name: string,
  table: readonly PriceEntry[] | undefined,
): { a: Id; b: Id; price: Rational }[] {
  const pairs = new Set<string>();
  return (table ?? []).map((e) => {
    if (e.commodity === e.quote) throw new Error(`${name}: ${e.commodity} is priced in itself`);
    if (compareValues(e.unitPrice, "0") <= 0)
      throw new Error(`${name}: the price of ${e.commodity} must be positive`);
    const pair = [e.commodity, e.quote].sort(compareText).join(" ");
    if (pairs.has(pair))
      throw new Error(`${name}: ${e.commodity} and ${e.quote} have more than one entry`);
    pairs.add(pair);
    return { a: e.commodity, b: e.quote, price: rational(e.unitPrice) };
  });
}
