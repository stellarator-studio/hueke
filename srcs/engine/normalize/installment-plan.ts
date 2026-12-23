// The figures of an installment plan (docs/core/installments.md, "Amounts of the periods"):
// principal and interest of each period, rounded, with the difference given to one period.

import type { Installment } from "../../data/model/types.js";
import {
  add,
  cmp,
  mul,
  rational,
  sub,
  sum,
  ZERO,
  decimal,
  type Rational,
} from "../../data/values/decimal.js";

/** What the figures come from. Amounts are in the commodity of the principal. */
export interface PlanTerms {
  readonly principal: Rational;
  readonly count: number;
  /** The annual rate, 0.12 for 12%; absent with `zero-rate`. */
  readonly rate?: Rational;
  /** The annual rate of single periods, by number, where another one is written. */
  readonly rates: ReadonlyMap<number, Rational>;
  readonly periodicRate: "nominal" | "effective";
  readonly rounding: Installment["rounding"];
  readonly absorb: Installment["absorb"];
  readonly fee: Rational;
  /** The figures written for single periods, by number. */
  readonly written: ReadonlyMap<number, Partial<PlanFigures>>;
  /** Decimal places of the commodity. */
  readonly precision: number;
}

export interface PlanFigures {
  readonly amount: Rational;
  readonly interest: Rational;
  readonly fee: Rational;
}

/** `n / d`, neither negative, to `places` decimal places. */
function round(n: bigint, d: bigint, places: number, mode: Installment["rounding"]): Rational {
  const scale = 10n ** BigInt(places);
  const whole = (n * scale) / d;
  const twice = 2n * ((n * scale) % d);
  const up =
    mode !== "down" && (twice > d || (twice === d && (mode === "half-up" || whole % 2n === 1n)));
  return mul({ n: up ? whole + 1n : whole, d: 1n }, { n: 1n, d: scale });
}

/** Decimal places a period rate that is a root is worked out to, before any amount is rounded. */
const ROOT_PLACES = 40;

/** The rate of one period, from the annual rate. */
function periodRate(rate: Rational, kind: PlanTerms["periodicRate"]): Rational {
  if (kind === "nominal") return mul(rate, { n: 1n, d: 12n });
  // The 12th root of 1 + rate, by Newton's method on whole numbers, from above.
  const one = 10n ** BigInt(ROOT_PLACES);
  const target = ((rate.n + rate.d) * one ** 12n) / rate.d;
  let x = one * ((rate.n + rate.d) / rate.d + 1n);
  for (;;) {
    const next = (11n * x + target / x ** 11n) / 12n;
    if (next >= x) break;
    x = next;
  }
  return mul({ n: x - one, d: 1n }, { n: 1n, d: one });
}

/**
 * The figures of every period, or undefined when one would have a principal below zero. A figure
 * written for a period changes no other period's, except the one that takes the difference.
 */
export function planFigures(terms: PlanTerms): PlanFigures[] | undefined {
  const { principal, count, precision, rounding } = terms;
  const fixed = (r: Rational): Rational => round(r.n, r.d, precision, rounding);
  /** What each of `periods` periods pays to repay `owed` at the period rate `r`. */
  const payment = (owed: Rational, r: Rational, periods: number): Rational => {
    if (owed.n <= 0n) return ZERO;
    if (r.n === 0n) return fixed(mul(owed, { n: 1n, d: BigInt(periods) }));
    // P · r · q / (q − 1), where q = (1 + r)^periods: one division, on whole numbers.
    const x = (r.n + r.d) ** BigInt(periods);
    const y = r.d ** BigInt(periods);
    return round(owed.n * r.n * x, owed.d * r.d * (x - y), precision, rounding);
  };
  const rows: PlanFigures[] = [];
  let left = principal;
  let annual: Rational | undefined;
  let r = ZERO;
  let total = ZERO;
  for (let n = 1; n <= count; n++) {
    // Where the rate changes, what is left is spread anew over the periods that are left.
    const own = terms.rates.get(n) ?? terms.rate ?? ZERO;
    if (annual === undefined || cmp(own, annual) !== 0) {
      annual = own;
      r = periodRate(own, terms.periodicRate);
      total = payment(left, r, count - n + 1);
    }
    // The principal is used up early only by rounding: no interest is due on less than nothing.
    const interest = left.n > 0n ? fixed(mul(left, r)) : ZERO;
    const amount = sub(total, interest);
    left = sub(left, amount);
    const written = terms.written.get(n);
    rows.push({
      amount: written?.amount ?? amount,
      interest: written?.interest ?? interest,
      fee: written?.fee ?? terms.fee,
    });
  }
  const absorbing = terms.absorb === "first" ? 1 : count;
  const row = rows[absorbing - 1];
  if (row && terms.written.get(absorbing)?.amount === undefined) {
    const all = rational(sum(rows.map((x) => decimal(x.amount))));
    rows[absorbing - 1] = { ...row, amount: add(row.amount, sub(principal, all)) };
  }
  return rows.some((x) => x.amount.n < 0n) ? undefined : rows;
}
