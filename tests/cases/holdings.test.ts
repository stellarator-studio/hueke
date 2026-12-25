// docs/core/valuation.md
import { describe, expect, it } from "vitest";
import { check, holdings, Hueke, trades } from "../../srcs/index.js";
import type {
  Diagnostic,
  Holding,
  HoldingsOptions,
  TradeRow,
  TradesOptions,
} from "../../srcs/index.js";
import { codes, ledger } from "./ledger.js";

/** One transaction: its header, then its postings, one line each. */
const txn = (header: string, ...postings: string[]): string =>
  `${header}\n${postings.map((p) => `    ${p}\n`).join("")}\n`;

/** Buys AAPL at a price in USD, on `Assets:Broker` unless another account is given. */
const buy = (day: string, quantity: string, price: string, account = "Assets:Broker"): string =>
  txn(`${day} * "Buy"`, `${account}  ${quantity} AAPL @ ${price} USD`, "Bank:USD");

/** Sells AAPL at a price in USD; the quantity is written without its sign. */
const sell = (day: string, quantity: string, price: string, account = "Assets:Broker"): string =>
  buy(day, `-${quantity}`, price, account);

/** A ledger that loads without a warning or an error, so that every transaction counts. */
function loaded(text: string): Hueke {
  const h = ledger(text);
  expect(codes(h)).toEqual([]);
  return h;
}

/** The first example. */
const EXAMPLE = `2026-10-01 * "Buy"
    Assets:Broker    10 AAPL @ 150 USD
    Bank:USD       -1500 USD

2026-10-05 * "Buy more"
    Assets:Broker    10 AAPL @ 170 USD
    Bank:USD       -1700 USD

2026-10-10 * "Sell"
    Assets:Broker    -5 AAPL @ 180 USD
    Bank:USD         900 USD

2026-10-12 * "Exchange"
    Bank:USD        -100 USD @ 32 NTD
    Bank:Checking   3200 NTD
`;

/** A trade row as "quantity unitPrice total cost realized averageCost", "-" for a field left out. */
const shown = (r: TradeRow): string =>
  [r.quantity, r.unitPrice, r.total, r.cost, r.realized, r.averageCost]
    .map((v) => v ?? "-")
    .join(" ");

/** A holding as "quantity commodity cost averageCost", "-" for a field left out. */
const held = (h: Holding): string =>
  [h.quantity, h.commodity, h.cost ?? "-", h.averageCost ?? "-"].join(" ");

/** The value fields of a holding as "unitPrice value unrealized valueSource". */
const valued = (h: Holding | undefined): string =>
  [h?.unitPrice, h?.value, h?.unrealized, h?.valueSource].map((v) => v ?? "-").join(" ");

const codesOf = (r: { readonly diagnostics: readonly Diagnostic[] }): string[] =>
  r.diagnostics.map((d) => d.code).sort();

const AAPL = { commodity: "AAPL", quote: "USD" } as const;

const tradeRows = (h: Hueke, options: TradesOptions = AAPL): string[] =>
  trades(h, options).rows.map(shown);
const heldRows = (h: Hueke, options: HoldingsOptions): string[] =>
  holdings(h, options).holdings.map(held);

describe("trades and holdings: the example", () => {
  const h = loaded(EXAMPLE);
  const broker = { accounts: ["Assets:Broker"] };
  const at = "2026-10-12";
  const inUsd = { ...AAPL, ...broker, at };
  const inNtd = { commodity: "AAPL", quote: "NTD", ...broker, at, value: "ledger" } as const;

  it("lists the trades with their cost, gain and average cost", () => {
    const r = trades(h, { ...AAPL, ...broker });
    expect(r.rows.map(shown)).toEqual([
      "10 150 1500 1500 - 150",
      "10 170 1700 1700 - 160",
      "-5 180 900 800 100 160",
    ]);
    expect(r.diagnostics).toEqual([]);
  });
  it("gives each row its transaction, posting and effective time, and leaves absent fields out", () => {
    const [first, , last] = trades(h, { ...AAPL, ...broker }).rows;
    expect(first).toStrictEqual({
      transaction: "~1",
      posting: "~1.1",
      effective: first?.effective,
      quantity: "10",
      unitPrice: "150",
      total: "1500",
      cost: "1500",
      averageCost: "150",
    });
    expect(first?.effective.literal).toBe("2026-10-01");
    expect(last).toMatchObject({ transaction: "~3", posting: "~3.1" });
  });
  it("gives the holding with no value unless asked", () => {
    const r = holdings(h, inUsd);
    expect(r).toStrictEqual({
      holdings: [
        {
          commodity: "AAPL",
          quote: "USD",
          at: r.holdings[0]?.at,
          quantity: "15",
          cost: "2400",
          averageCost: "160",
        },
      ],
      diagnostics: [],
    });
    expect(r.holdings[0]?.at.literal).toBe("2026-10-12");
  });
  it("values from the ledger, from an override and at cost", () => {
    const value = (options: Partial<HoldingsOptions>): string =>
      valued(holdings(h, { ...inUsd, ...options }).holdings[0]);
    const override = [{ ...AAPL, unitPrice: "175" }];
    expect(value({ value: "ledger" })).toBe("180 2700 300 ledger");
    expect(value({ value: "ledger", override })).toBe("175 2625 225 override");
    expect(value({ value: "cost" })).toBe("160 2400 0 cost");
  });
  it("values through another commodity while the cost is not in the quote", () => {
    const r = holdings(h, inNtd);
    expect(r.holdings.map(held)).toEqual(["15 AAPL - -"]);
    expect(valued(r.holdings[0])).toBe("5760 86400 - ledger");
    expect(codesOf(r)).toEqual(["valuation.incomplete-cost"]);
  });
  it("cannot convert costs from before the first price", () => {
    const r = holdings(h, { ...inNtd, convertCosts: true });
    expect(r.holdings.map(held)).toEqual(["15 AAPL - -"]);
    expect(codesOf(r)).toEqual(["valuation.incomplete-cost"]);
  });
  it("gives no row for the quote", () => {
    expect(holdings(h, { quote: "USD", accounts: ["Bank:USD"], at })).toEqual({
      holdings: [],
      diagnostics: [],
    });
  });
});

describe("trades and holdings: the other examples", () => {
  const YEN = { commodity: "JPY", quote: "NTD" } as const;
  const at = "2026-10-31";
  const bought = buy("2026-10-01", "10", "150");

  it("a move between asset accounts", () => {
    const h = loaded(
      bought + txn('2026-10-02 * "Move"', "Assets:Broker -10 AAPL", "Assets:Other 10 AAPL"),
    );
    expect(tradeRows(h)).toEqual(["10 150 1500 1500 - 150"]);
    expect(heldRows(h, { ...AAPL, at })).toEqual(["10 AAPL 1500 150"]);
  });
  it("a move with a fee in the commodity", () => {
    const h = loaded(
      bought +
        txn(
          '2026-10-02 * "Move"',
          "Assets:Broker -10 AAPL",
          "Assets:Other 9 AAPL",
          "Expenses:Fees 1 AAPL",
        ),
    );
    const { rows, diagnostics } = trades(h, AAPL);
    expect(rows.map(shown)).toEqual(["10 150 1500 1500 - 150", "-1 - - 150 0 150"]);
    expect(rows[1]?.posting).toBe("~2.1");
    expect(diagnostics).toEqual([]);
    expect(heldRows(h, { ...AAPL, at })).toEqual(["9 AAPL 1350 150"]);
  });
  it("spending a commodity", () => {
    const h = loaded(
      txn(
        '2026-10-01 * "Exchange"',
        "Assets:Cash 5000 JPY @@ 1000 NTD",
        "Bank:Checking -1000 NTD",
      ) + txn('2026-10-02 * "Lunch"', "Expenses:Food 500 JPY", "Assets:Cash -500 JPY"),
    );
    expect(trades(h, YEN).diagnostics).toEqual([]);
    expect(tradeRows(h, YEN)).toEqual(["5000 0.2 1000 1000 - 0.2", "-500 - - 100 0 0.2"]);
    expect(heldRows(h, { ...YEN, at })).toEqual(["4500 JPY 900 0.2"]);
  });
  it("a short position", () => {
    const h = loaded(
      buy("2026-10-01", "5", "150") +
        sell("2026-10-02", "8", "180") +
        buy("2026-10-03", "10", "170"),
    );
    const r = trades(h, AAPL);
    expect(r.rows.map(shown)).toEqual([
      "5 150 750 750 - 150",
      "-8 180 1440 - - -",
      "10 170 1700 1190 - 170",
    ]);
    expect(codesOf(r)).toEqual(["valuation.negative-position"]);
    expect(holdings(h, { ...AAPL, at }).diagnostics).toEqual([]);
    expect(heldRows(h, { ...AAPL, at })).toEqual(["7 AAPL 1190 170"]);
  });
  it("a price written on the other side, for a purchase without one", () => {
    const h = loaded(`2026-10-29 * "Got yen"
    Assets:Cash    10000 JPY
    Income:Other  -10000 JPY

2026-10-30 * "Changed some back"
    Bank:Checking   1000 NTD @@ 5000 JPY
    Assets:Cash    -5000 JPY
`);
    const r = holdings(h, { ...YEN, accounts: ["Assets:Cash"], at, value: "ledger" });
    expect(r.holdings.map(held)).toEqual(["5000 JPY - -"]);
    expect(valued(r.holdings[0])).toBe("0.2 1000 - ledger");
    expect(codesOf(r)).toEqual(["valuation.incomplete-cost"]);
  });
  it("two exchanges at the same moment: the one written later gives the price", () => {
    const h = loaded(
      txn('2026-10-01 * %fx-a "Exchange"', "Bank:USD 100 USD @ 32.0 NTD", "Bank:Checking") +
        txn('2026-10-01 * %fx-b "Exchange"', "Bank:USD 100 USD @ 32.5 NTD", "Bank:Checking"),
    );
    const r = holdings(h, { commodity: "USD", quote: "NTD", at, value: "ledger" });
    expect(r.holdings.map(held)).toEqual(["200 USD 6450 32.25"]);
    expect(valued(r.holdings[0])).toBe("32.5 6500 50 ledger");
  });
  it("a commodity with no price path to the quote", () => {
    const h = loaded(
      txn('2026-10-01 * "Gold"', "Assets:Gold 1.250 GOLD @@ 3250000 KRW", "Bank:KRW -3250000 KRW"),
    );
    const options = { commodity: "GOLD", quote: "NTD", at } as const;
    const r = holdings(h, { ...options, value: "ledger" });
    expect(valued(r.holdings[0])).toBe("- - - -");
    expect(codesOf(r)).toEqual(["valuation.incomplete-cost", "valuation.missing-price"]);
    expect(codesOf(holdings(h, options))).toEqual(["valuation.incomplete-cost"]);
  });
});

describe("average cost", () => {
  it("changes with purchases, not with sales", () => {
    const h = loaded(
      buy("2026-10-01", "10", "100") +
        sell("2026-10-02", "4", "120") +
        buy("2026-10-03", "6", "150") +
        sell("2026-10-04", "2", "90"),
    );
    expect(tradeRows(h)).toEqual([
      "10 100 1000 1000 - 100",
      "-4 120 480 400 80 100",
      "6 150 900 900 - 125",
      "-2 90 180 250 -70 125",
    ]);
  });
  it("starts over when the quantity returns to zero", () => {
    const h = loaded(
      buy("2026-10-01", "10", "100") +
        sell("2026-10-02", "10", "120") +
        buy("2026-10-03", "5", "150"),
    );
    expect(tradeRows(h)).toEqual([
      "10 100 1000 1000 - 100",
      "-10 120 1200 1000 200 -",
      "5 150 750 750 - 150",
    ]);
    const empty = holdings(h, { ...AAPL, at: "2026-10-02" });
    expect(empty.holdings.map(held)).toEqual(["0 AAPL 0 -"]);
    expect(empty.diagnostics).toEqual([]);
  });
  it("uses a written cost rather than the price", () => {
    const h = loaded(
      txn('2026-10-01 * "Buy"', "Assets:Broker 10 AAPL {101 USD} @ 100 USD", "Bank:USD -1010 USD") +
        txn('2026-10-02 * "Buy"', "Assets:Broker 10 AAPL {{1050 USD}}", "Bank:USD -1050 USD") +
        txn(
          '2026-10-03 * "Sell"',
          "Assets:Broker -5 AAPL {101 USD} @ 120 USD",
          "Bank:USD 600 USD",
          "Income:Gains -95 USD",
        ),
    );
    // 2060 - 505 = 1555 is left for 15.
    expect(tradeRows(h)).toEqual([
      "10 100 1000 1010 - 101",
      "10 - - 1050 - 103",
      "-5 120 600 505 95 311/3",
    ]);
  });
  it("leaves out fees of the same transaction", () => {
    const h = loaded(
      txn(
        '2026-10-01 * "Buy"',
        "Assets:Broker 10 AAPL @ 100 USD",
        "Expenses:Fees 5 USD",
        "Bank:USD -1005 USD",
      ),
    );
    expect(tradeRows(h)).toEqual(["10 100 1000 1000 - 100"]);
  });
  it("sells at cost without a price", () => {
    const h = loaded(
      buy("2026-10-01", "10", "100") +
        txn('2026-10-02 * "Gift"', "Assets:Broker -3 AAPL", "Expenses:Gifts 3 AAPL"),
    );
    expect(tradeRows(h)[1]).toBe("-3 - - 300 0 100");
  });
  it("keeps the average cost and the value exact", () => {
    const h = loaded(
      txn('2026-10-01 * "Buy"', "Assets:Broker 7 AAPL @@ 100 USD", "Bank:USD -100 USD") +
        "2026-10-02 price USD 3 AAPL\n",
    );
    expect(tradeRows(h)).toEqual(["7 100/7 100 100 - 100/7"]);
    const r = holdings(h, { ...AAPL, at: "2026-10-02", value: "ledger" });
    expect(r.holdings.map(held)).toEqual(["7 AAPL 100 100/7"]);
    expect(valued(r.holdings[0])).toBe("1/3 7/3 -293/3 ledger");
  });
  it("skips postings of quantity zero", () => {
    const h = loaded(
      buy("2026-10-01", "10", "100") +
        txn('2026-10-02 * "Nothing"', "Assets:Broker 0 AAPL", "Expenses:Gifts 0 AAPL"),
    );
    expect(tradeRows(h)).toHaveLength(1);
  });
});

describe("rounding of costs", () => {
  /** Buys a quantity for a total, then sells one unit at a time, without a price. */
  const oneByOne = (quantity: number, total: string, sales: number): string =>
    txn(
      '2026-10-01 * "Buy"',
      `Assets:Broker ${String(quantity)} AAPL @@ ${total} USD`,
      "Bank:USD",
    ) + txn('2026-10-02 * "Gift"', "Assets:Broker -1 AAPL", "Expenses:Gifts 1 AAPL").repeat(sales);
  /** A value with at most 12 decimal places, in units of the last of them. */
  const units = (value: string | undefined): bigint => {
    const [, whole = "", fraction = ""] = /^(\d+)(?:\.(\d{1,12}))?$/.exec(value ?? "") ?? [];
    expect(whole, `${String(value)} has at most 12 decimal places`).not.toBe("");
    return BigInt(whole + fraction.padEnd(12, "0"));
  };

  it("rounds what each sale removes to 12 places, and keeps the average exact", () => {
    const h = loaded(oneByOne(3, "1000", 3));
    expect(tradeRows(h)).toEqual([
      "3 1000/3 1000 1000 - 1000/3",
      "-1 - - 333.333333333333 0 333.3333333333335",
      "-1 - - 333.333333333334 0 333.333333333333",
      "-1 - - 333.333333333333 0 -",
    ]);
  });
  it("leaves held what the sales did not remove", () => {
    const at = "2026-10-31";
    expect(heldRows(loaded(oneByOne(3, "1000", 1)), { ...AAPL, at })).toEqual([
      "2 AAPL 666.666666666667 333.3333333333335",
    ]);
    expect(heldRows(loaded(oneByOne(3, "1000", 3)), { ...AAPL, at })).toEqual(["0 AAPL 0 -"]);
  });
  it("works out the gain from the rounded cost", () => {
    const h = loaded(oneByOne(3, "1000", 0) + sell("2026-10-02", "1", "400"));
    expect(tradeRows(h)[1]).toBe("-1 400 400 333.333333333333 66.666666666667 333.3333333333335");
  });
  it("keeps costs short over hundreds of sales, and loses none", () => {
    const h = loaded(oneByOne(701, "1000", 500));
    const costs = trades(h, AAPL)
      .rows.slice(1)
      .map((r) => units(r.cost));
    expect(costs).toHaveLength(500);
    const [holding] = holdings(h, { ...AAPL, at: "2026-10-31" }).holdings;
    expect(holding?.quantity).toBe("201");
    expect(costs.reduce((a, b) => a + b, units(holding?.cost))).toBe(units("1000"));
  });
  it("rounds the cost of a purchase, half away from zero", () => {
    const bought = (total: string): string | undefined =>
      trades(
        loaded(txn('2026-10-01 * "Buy"', `Assets:Broker 1 AAPL {{${total} USD}}`, "Bank:USD")),
        AAPL,
      ).rows[0]?.cost;
    expect(bought("1.0000000000005")).toBe("1.000000000001");
    expect(bought("1.0000000000004")).toBe("1");
    expect(bought("(2/3)")).toBe("0.666666666667");
  });
  it("rounds the part of a purchase above zero", () => {
    const h = loaded(
      txn('2026-10-01 * "Gift"', "Assets:Broker -1 AAPL", "Expenses:Gifts 1 AAPL") +
        txn('2026-10-02 * "Buy"', "Assets:Broker 3 AAPL @@ 100 USD", "Bank:USD"),
    );
    expect(tradeRows(h)[1]).toBe("3 100/3 100 66.666666666667 - 33.3333333333335");
  });
  it("rounds what convertCosts converts, prices and costs alike", () => {
    // One USD is worth 1/3 NTD.
    const h = loaded(
      "2026-10-01 price NTD 3 USD\n\n" +
        buy("2026-10-01", "2", "50") +
        sell("2026-10-02", "1", "80"),
    );
    expect(tradeRows(h, { commodity: "AAPL", quote: "NTD", convertCosts: true })).toEqual([
      "2 16.6666666666665 33.333333333333 33.333333333333 - 16.6666666666665",
      "-1 26.666666666667 26.666666666667 16.666666666667 10 16.666666666666",
    ]);
  });
});

describe("moves", () => {
  const bought = buy("2026-10-01", "10", "150");
  const at = "2026-10-31";

  it("offset each other whenever each takes effect", () => {
    const h = loaded(
      bought +
        txn(
          '2026-10-05 * "Transfer"',
          "Assets:Broker -10 AAPL",
          "Assets:Other 10 AAPL [2026-10-08]",
        ),
    );
    expect(tradeRows(h)).toHaveLength(1);
    expect(heldRows(h, { ...AAPL, at: "2026-10-06" })).toEqual(["10 AAPL 1500 150"]);
  });
  it("offset the postings written first, in part when one side is larger", () => {
    const h = loaded(
      buy("2026-10-01", "5", "100", "Assets:A") +
        buy("2026-10-01", "5", "100", "Assets:B") +
        txn(
          '2026-10-02 * "Mostly moved"',
          "Assets:A -3 AAPL",
          "Assets:B -3 AAPL",
          "Assets:C 4 AAPL",
          "Expenses:Fees 2 AAPL",
        ),
    );
    const { rows } = trades(h, AAPL);
    expect(rows.slice(2).map((r) => `${r.posting} ${shown(r)}`)).toEqual(["~3.2 -2 - - 200 0 100"]);
  });
  it("keep the matching proportion of the cost of a posting offset in part", () => {
    const h = loaded(
      buy("2026-10-01", "4", "50") +
        txn(
          '2026-10-02 * "Move and more"',
          "Assets:Broker -4 AAPL",
          "Assets:Other 10 AAPL {{1000 USD}}",
          "Equity:Opening 4 AAPL",
          "Equity:Opening -1000 USD",
        ),
    );
    expect(tradeRows(h)).toEqual(["4 50 200 200 - 50", "6 - - 600 - 80"]);
  });
  it("may have a written cost", () => {
    const h = loaded(
      bought +
        txn(
          '2026-10-02 * "Move"',
          "Assets:Broker -10 AAPL {150 USD}",
          "Assets:Other 10 AAPL {150 USD}",
        ),
    );
    expect(tradeRows(h)).toEqual(["10 150 1500 1500 - 150"]);
  });
  it("never offset a posting with a price", () => {
    const h = loaded(
      bought +
        txn(
          '2026-10-02 * "Sold and bought back"',
          "Assets:Broker -5 AAPL @ 180 USD",
          "Assets:Other 5 AAPL @ 180 USD",
        ),
    );
    expect(tradeRows(h).slice(1)).toEqual(["-5 180 900 750 150 150", "5 180 900 900 - 165"]);
  });
  it("offset only across the accounts given", () => {
    const h = loaded(
      bought + txn('2026-10-02 * "Move"', "Assets:Broker -10 AAPL", "Assets:Other 10 AAPL"),
    );
    const out = { ...AAPL, accounts: ["Assets:Broker"] };
    expect(tradeRows(h, out)).toEqual(["10 150 1500 1500 - 150", "-10 - - 1500 0 -"]);
    const into = trades(h, { ...AAPL, accounts: ["Assets:Other"] });
    expect(into.rows.map(shown)).toEqual(["10 - - - - -"]);
    expect(codesOf(into)).toEqual(["valuation.incomplete-cost"]);
    const both = { ...AAPL, accounts: ["Assets:Broker", "Assets:Other"], at };
    expect(heldRows(h, both)).toEqual(["10 AAPL 1500 150"]);
  });
  it("do not offset across transactions", () => {
    const h = loaded(
      bought +
        txn('2026-10-02 * "Out"', "Assets:Broker -10 AAPL", "Equity:Transfer 10 AAPL") +
        txn('2026-10-03 * "In"', "Assets:Other 10 AAPL", "Equity:Transfer -10 AAPL"),
    );
    expect(tradeRows(h)).toHaveLength(3);
  });
});

describe("what trades and holdings read", () => {
  it("every asset account by default, and with an empty list", () => {
    const h = loaded(
      buy("2026-10-01", "1", "100") +
        buy("2026-10-02", "2", "100", "Bank:Vault") +
        buy("2026-10-03", "4", "100", "Expenses:Gifts") +
        buy("2026-10-04", "8", "100", "Liabilities:Loan"),
    );
    const quantities = (options: TradesOptions): string[] =>
      trades(h, options).rows.map((r) => r.quantity);
    expect(quantities(AAPL)).toEqual(["1", "2"]);
    expect(quantities({ ...AAPL, accounts: [] })).toEqual(["1", "2"]);
    expect(quantities({ ...AAPL, accounts: ["Liabilities"] })).toEqual(["8"]);
    const at = "2026-10-31";
    expect(heldRows(h, { ...AAPL, at })).toEqual(["3 AAPL 300 100"]);
    expect(heldRows(h, { ...AAPL, at, accounts: [] })).toEqual(["3 AAPL 300 100"]);
  });
  it("sub-accounts of the accounts given, as one holding", () => {
    const h = loaded(
      buy("2026-10-01", "1", "100") +
        buy("2026-10-02", "1", "200", "Assets:Broker:Sub") +
        buy("2026-10-03", "1", "900", "Assets:Brokerage"),
    );
    expect(tradeRows(h, { ...AAPL, accounts: ["Assets:Broker"] })).toEqual([
      "1 100 100 100 - 100",
      "1 200 200 200 - 150",
    ]);
  });
  it("only occurred transactions", () => {
    const h = loaded(
      buy("2026-10-01", "1", "100") +
        txn('2026-10-02 ! "Planned"', "Assets:Broker 2 AAPL @ 200 USD", "Bank:USD") +
        txn('2026-10-03 # "Cancelled"', "Assets:Broker 4 AAPL @ 300 USD", "Bank:USD"),
    );
    expect(tradeRows(h)).toEqual(["1 100 100 100 - 100"]);
    expect(heldRows(h, { ...AAPL, at: "2026-10-31" })).toEqual(["1 AAPL 100 100"]);
  });
  it("postings in the order of their own effective times", () => {
    const h = loaded(
      txn(
        '2026-10-01 * "Settles late"',
        "Assets:Broker 10 AAPL @ 150 USD [2026-10-10]",
        "Bank:USD",
      ) + buy("2026-10-05", "10", "170"),
    );
    const { rows } = trades(h, AAPL);
    expect(rows.map((r) => `${r.effective.literal} ${shown(r)}`)).toEqual([
      "2026-10-05 10 170 1700 1700 - 170",
      "2026-10-10 10 150 1500 1500 - 160",
    ]);
    expect(heldRows(h, { ...AAPL, at: "2026-10-09" })).toEqual(["10 AAPL 1700 170"]);
  });
  it("a range that limits the rows, not the average cost", () => {
    const h = loaded(EXAMPLE);
    expect(tradeRows(h, { ...AAPL, range: "2026-10-05..2026-10-09" })).toEqual([
      "10 170 1700 1700 - 160",
    ]);
    expect(tradeRows(h, { ...AAPL, range: "2026-10-10" })).toEqual(["-5 180 900 800 100 160"]);
    expect(tradeRows(h, { ...AAPL, range: "2026-11" })).toEqual([]);
  });
  it("the end of a point longer than a day", () => {
    expect(heldRows(loaded(EXAMPLE), { ...AAPL, at: "2026-10" })).toEqual(["15 AAPL 2400 160"]);
  });
});

describe("costs in other commodities", () => {
  const inNtd = { commodity: "AAPL", quote: "NTD" } as const;
  const converted = { ...inNtd, convertCosts: true };
  const at = "2026-10-31";

  it("are not known without convertCosts, and converted at each posting's own day with it", () => {
    const h = loaded(
      "2026-10-01 price USD 30 NTD\n2026-10-05 price USD 32 NTD\n\n" +
        buy("2026-10-01", "10", "100") +
        buy("2026-10-05", "10", "100") +
        sell("2026-10-06", "5", "110"),
    );
    const plain = trades(h, inNtd);
    expect(plain.rows.map(shown)).toEqual(["10 - - - - -", "10 - - - - -", "-5 - - - - -"]);
    expect(codesOf(plain)).toEqual(["valuation.incomplete-cost"]);
    const r = trades(h, converted);
    expect(r.rows.map(shown)).toEqual([
      "10 3000 30000 30000 - 3000",
      "10 3200 32000 32000 - 3100",
      "-5 3520 17600 15500 2100 3100",
    ]);
    expect(r.diagnostics).toEqual([]);
    expect(heldRows(h, { ...converted, at })).toEqual(["15 AAPL 46500 3100"]);
  });
  it("are converted at the end of the day, whatever the posting's time of day", () => {
    const h = loaded(
      "2026-10-01T15:00 price USD 33 NTD\n2026-10-02 price USD 40 NTD\n\n" +
        buy("2026-10-01T09:00", "1", "100"),
    );
    expect(tradeRows(h, converted)).toEqual(["1 3300 3300 3300 - 3300"]);
  });
  it("are what a purchase without a price or cost is worth, with convertCosts", () => {
    const h = loaded(
      txn('2026-10-01 * "Exchange"', "Bank:USD 1000 USD @ 30 NTD", "Bank:Checking") +
        "2026-10-05 price USD 32 NTD\n\n" +
        sell("2026-10-05", "5", "180"),
    );
    const usd = { commodity: "USD", quote: "NTD", accounts: ["Bank:USD"] };
    const plain = trades(h, usd);
    expect(plain.rows.map(shown)).toEqual(["1000 30 30000 30000 - 30", "900 - - - - -"]);
    expect(codesOf(plain)).toEqual(["valuation.incomplete-cost"]);
    expect(tradeRows(h, { ...usd, convertCosts: true })).toEqual([
      "1000 30 30000 30000 - 30",
      "900 - - 28800 - 588/19",
    ]);
  });
  it("leave out only the gain of a sale whose price is not in the quote", () => {
    const h = loaded(
      txn('2026-10-01 * "Buy"', "Assets:Broker 10 AAPL @ 4800 NTD", "Bank:Checking") +
        "2026-10-02 price USD 32 NTD\n\n" +
        sell("2026-10-03", "5", "180"),
    );
    const r = trades(h, inNtd);
    expect(r.rows.map(shown)).toEqual(["10 4800 48000 48000 - 4800", "-5 - - 24000 - 4800"]);
    expect(codesOf(r)).toEqual(["valuation.incomplete-cost"]);
    expect(r.diagnostics[0]?.message).toContain("~2.1");
    const kept = holdings(h, { ...inNtd, at });
    expect(kept.holdings.map(held)).toEqual(["5 AAPL 24000 4800"]);
    expect(kept.diagnostics).toEqual([]);
    expect(tradeRows(h, converted)[1]).toBe("-5 5760 28800 24000 4800 4800");
  });
  it("are not known after a sale whose written cost is not in the quote", () => {
    const h = loaded(
      txn('2026-10-01 * "Buy"', "Assets:Broker 10 AAPL @ 4800 NTD", "Bank:Checking") +
        txn(
          '2026-10-03 * "Sell"',
          "Assets:Broker -5 AAPL {150 USD} @ 5000 NTD",
          "Bank:Checking 25000 NTD",
          "Equity:Trading 750 USD",
          "Equity:Trading -25000 NTD",
        ),
    );
    const r = trades(h, inNtd);
    expect(r.rows.map(shown)[1]).toBe("-5 5000 25000 - - -");
    expect(codesOf(r)).toEqual(["valuation.incomplete-cost"]);
    const kept = holdings(h, { ...inNtd, at });
    expect(kept.holdings.map(held)).toEqual(["5 AAPL - -"]);
    expect(codesOf(kept)).toEqual(["valuation.incomplete-cost"]);
  });
  it("are converted with fallback when the ledger has no price, never with override", () => {
    const h = loaded(buy("2026-10-01", "10", "150"));
    const table = (unitPrice: string) => [{ commodity: "USD", quote: "NTD", unitPrice }];
    const fallback = table("31");
    const options = { ...converted, at, value: "ledger" } as const;
    expect(tradeRows(h, { ...converted, fallback })).toEqual(["10 4650 46500 46500 - 4650"]);
    expect(tradeRows(h, { ...inNtd, fallback })).toEqual(["10 - - - - -"]);

    const over = holdings(h, { ...options, override: table("40") });
    expect(over.holdings.map(held)).toEqual(["10 AAPL - -"]);
    expect(valued(over.holdings[0])).toBe("6000 60000 - override");
    expect(codesOf(over)).toEqual(["valuation.incomplete-cost"]);

    const both = holdings(h, { ...options, override: table("40"), fallback });
    expect(both.holdings.map(held)).toEqual(["10 AAPL 46500 4650"]);
    expect(valued(both.holdings[0])).toBe("6000 60000 13500 override");
    expect(both.diagnostics).toEqual([]);
  });
});

describe("costs that cannot be known", () => {
  /** An opening balance without a price, bought more, all sold, bought again. */
  const h = loaded(
    txn('2026-10-01 * "Opening"', "Assets:Broker 5 AAPL", "Equity:Opening -5 AAPL") +
      buy("2026-10-02", "5", "100") +
      sell("2026-10-03", "10", "120") +
      buy("2026-10-04", "2", "130"),
  );

  it("stay unknown until the quantity returns to zero", () => {
    expect(tradeRows(h)).toEqual([
      "5 - - - - -",
      "5 100 500 500 - -",
      "-10 120 1200 - - -",
      "2 130 260 260 - 130",
    ]);
    expect(heldRows(h, { ...AAPL, at: "2026-10-02" })).toEqual(["10 AAPL - -"]);
    expect(heldRows(h, { ...AAPL, at: "2026-10-04" })).toEqual(["2 AAPL 260 130"]);
  });
  it("are reported once, naming the first posting responsible", () => {
    const { diagnostics } = trades(h, AAPL);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: "valuation.incomplete-cost",
      severity: "warning",
    });
    expect(diagnostics[0]?.message).toContain("~1.1");
    expect(diagnostics[0]).not.toHaveProperty("source");
    expect(diagnostics[0]).not.toHaveProperty("span");
    const later = trades(h, { ...AAPL, range: "2026-10-02" }).diagnostics;
    expect(later.map((d) => d.message)).toEqual([diagnostics[0]?.message]);
    expect(holdings(h, { ...AAPL, at: "2026-10-02" }).diagnostics).toEqual(diagnostics);
  });
  it("are not reported once closed", () => {
    expect(trades(h, { ...AAPL, range: "2026-10-04" }).diagnostics).toEqual([]);
    expect(holdings(h, { ...AAPL, at: "2026-10-03" }).diagnostics).toEqual([]);
    expect(holdings(h, { ...AAPL, at: "2026-10-04" }).diagnostics).toEqual([]);
  });
  it("do not keep a sale with a written cost from having a gain", () => {
    const closed = loaded(
      txn('2026-10-01 * "Opening"', "Assets:Broker 5 AAPL", "Equity:Opening -5 AAPL") +
        txn(
          '2026-10-02 * "Sell"',
          "Assets:Broker -5 AAPL {90 USD} @ 120 USD",
          "Bank:USD 600 USD",
          "Income:Gains -150 USD",
        ),
    );
    const r = trades(closed, { ...AAPL, range: "2026-10-02" });
    expect(r.rows.map(shown)).toEqual(["-5 120 600 450 150 -"]);
    expect(r.diagnostics).toEqual([]);
  });
  it("have no value at cost", () => {
    const r = holdings(h, { ...AAPL, at: "2026-10-02", value: "cost" });
    expect(valued(r.holdings[0])).toBe("- - - -");
    expect(codesOf(r)).toEqual(["valuation.incomplete-cost"]);
  });
});

describe("negative quantities", () => {
  const short = buy("2026-10-01", "5", "100") + sell("2026-10-02", "8", "180");

  it("have no cost or gain while they last", () => {
    const h = loaded(
      short +
        txn('2026-10-03 * "Gift"', "Assets:Broker -1 AAPL", "Expenses:Gifts 1 AAPL") +
        buy("2026-10-04", "2", "170"),
    );
    const r = trades(h, AAPL);
    expect(r.rows.map(shown).slice(1)).toEqual([
      "-8 180 1440 - - -",
      "-1 - - - - -",
      "2 170 340 - - -",
    ]);
    expect(codesOf(r)).toEqual(["valuation.negative-position"]);
    expect(r.diagnostics[0]).toMatchObject({ severity: "warning" });
    expect(r.diagnostics[0]?.message).toContain("~2.1");
  });
  it("are held without a cost, but valued", () => {
    const r = holdings(loaded(short), { ...AAPL, at: "2026-10-31", value: "ledger" });
    expect(r.holdings.map(held)).toEqual(["-3 AAPL - -"]);
    expect(valued(r.holdings[0])).toBe("180 -540 - ledger");
    expect(codesOf(r)).toEqual(["valuation.negative-position"]);
  });
  it("end at exactly zero, and the next purchase starts over", () => {
    const h = loaded(short + buy("2026-10-03", "3", "170") + buy("2026-10-04", "1", "200"));
    expect(tradeRows(h).slice(2)).toEqual(["3 170 510 - - -", "1 200 200 200 - 200"]);
    const closed = holdings(h, { ...AAPL, at: "2026-10-03" });
    expect(closed.holdings.map(held)).toEqual(["0 AAPL 0 -"]);
    expect(closed.diagnostics).toEqual([]);
    expect(trades(h, { ...AAPL, range: "2026-10-04" }).diagnostics).toEqual([]);
  });
  it("take the matching proportion of a written cost when a purchase crosses zero", () => {
    const h = loaded(
      short + txn('2026-10-03 * "Buy"', "Assets:Broker 4 AAPL {{1000 USD}}", "Bank:USD"),
    );
    expect(tradeRows(h)[2]).toBe("4 - - 250 - 250");
  });
  it("and an unknown cost are each reported once", () => {
    const h = loaded(
      short +
        txn('2026-10-03 * "Gift"', "Assets:Broker 4 AAPL", "Income:Gifts -4 AAPL") +
        txn('2026-10-04 * "Gift"', "Assets:Broker 4 AAPL", "Income:Gifts -4 AAPL"),
    );
    const r = trades(h, AAPL);
    expect(codesOf(r)).toEqual(["valuation.incomplete-cost", "valuation.negative-position"]);
    const incomplete = r.diagnostics.find((d) => d.code === "valuation.incomplete-cost");
    expect(incomplete?.message).toContain("~3.1");
    expect(codesOf(holdings(h, { ...AAPL, at: "2026-10-31" }))).toEqual([
      "valuation.incomplete-cost",
    ]);
  });
});

describe("holdings", () => {
  const at = "2026-10-31";
  const SEVERAL =
    txn('2026-10-01 * "Funds"', "Bank:USD 5000 USD @ 32 NTD", "Bank:Checking") +
    txn('2026-10-02 * "Yen"', "Assets:Cash 1000 JPY", "Income:Other -1000 JPY") +
    txn('2026-10-03 * "Fund"', "Assets:Broker 2 VT @ 100 USD", "Bank:USD -200 USD") +
    txn('2026-10-04 * "Gold in"', "Assets:Gold 1 GOLD @ 60000 NTD", "Bank:Checking") +
    txn('2026-10-05 * "Gold out"', "Assets:Gold -1 GOLD @ 61000 NTD", "Bank:Checking") +
    buy("2026-10-06", "10", "150");

  it("lists each commodity held but the quote, sorted, without a commodity", () => {
    const h = loaded(SEVERAL);
    const list = (quote: string) =>
      holdings(h, { quote, at }).holdings.map((r) => `${r.quantity} ${r.commodity}`);
    expect(list("NTD")).toEqual(["10 AAPL", "1000 JPY", "3300 USD", "2 VT"]);
    expect(list("USD")).toEqual(["10 AAPL", "1000 JPY", "-159000 NTD", "2 VT"]);
  });
  it("computes each row as if asked for alone, with a warning per commodity", () => {
    const h = loaded(SEVERAL);
    const options = { quote: "NTD", at, value: "ledger" } as const;
    const all = holdings(h, options);
    const alone = ["AAPL", "JPY", "USD", "VT"].map((commodity) =>
      holdings(h, { ...options, commodity }),
    );
    expect(all.holdings).toEqual(alone.flatMap((r) => r.holdings));
    expect(all.diagnostics).toEqual(alone.flatMap((r) => r.diagnostics));
    expect(codesOf(all)).toEqual([
      "valuation.incomplete-cost",
      "valuation.incomplete-cost",
      "valuation.incomplete-cost",
      "valuation.missing-price",
    ]);
  });
  it("gives one row for a commodity that is not held", () => {
    const h = loaded(EXAMPLE);
    const row = (options: Partial<HoldingsOptions>) =>
      holdings(h, { commodity: "GOLD", quote: "USD", at, ...options });
    expect(row({}).holdings.map(held)).toEqual(["0 GOLD 0 -"]);
    expect(row({}).diagnostics).toEqual([]);
    expect(valued(row({ value: "cost" }).holdings[0])).toBe("- 0 0 cost");
    expect(valued(holdings(h, { ...AAPL, at: "2026-09", value: "ledger" }).holdings[0])).toBe(
      "- - - -",
    );
    expect(codesOf(row({ value: "ledger" }))).toEqual(["valuation.missing-price"]);
  });
  it("uses fallback only when the ledger has no price", () => {
    const h = loaded(EXAMPLE);
    const fallback = [
      { ...AAPL, unitPrice: "1" },
      { commodity: "USD", quote: "JPY", unitPrice: "150" },
    ];
    const value = (quote: string): string =>
      valued(holdings(h, { commodity: "AAPL", quote, at, value: "ledger", fallback }).holdings[0]);
    expect(value("USD")).toBe("180 2700 300 ledger");
    expect(value("JPY")).toBe("27000 405000 - fallback");
  });
  it("values nothing when only given tables", () => {
    const table = [{ ...AAPL, unitPrice: "175" }];
    const r = holdings(loaded(EXAMPLE), { ...AAPL, at, override: table, fallback: table });
    expect(valued(r.holdings[0])).toBe("- - - -");
  });
  it("never warns of a missing price unless valued from the ledger", () => {
    const h = loaded(txn('2026-10-01 * "Got yen"', "Assets:Cash 100 JPY", "Income:Other -100 JPY"));
    const options = { commodity: "JPY", quote: "NTD", at } as const;
    expect(codesOf(holdings(h, options))).toEqual(["valuation.incomplete-cost"]);
    expect(codesOf(holdings(h, { ...options, value: "cost" }))).toEqual([
      "valuation.incomplete-cost",
    ]);
  });
});

describe("trades and holdings reject a misuse", () => {
  const h = loaded(EXAMPLE);
  const at = "2026-10-31";
  const price = { ...AAPL, unitPrice: "175" };
  const tables = [
    ["two entries for a pair", [price, { commodity: "USD", quote: "AAPL", unitPrice: "0.01" }]],
    ["a commodity in itself", [{ commodity: "USD", quote: "USD", unitPrice: "1" }]],
    ["a price of zero", [{ ...price, unitPrice: "0" }]],
    ["a negative price", [{ ...price, unitPrice: "-1" }]],
  ] as const;

  it("before initialization", () => {
    expect(() => trades(new Hueke(), AAPL)).toThrow("before init");
    expect(() => holdings(new Hueke(), { ...AAPL, at })).toThrow("before init");
  });
  it("without a commodity or a quote", () => {
    expect(() => trades(h, { commodity: "", quote: "USD" })).toThrow("commodity");
    expect(() => trades(h, { commodity: "AAPL", quote: "" })).toThrow("quote");
    expect(() => holdings(h, { quote: "", at })).toThrow("quote");
  });
  it("with the commodity as the quote", () => {
    expect(() => trades(h, { commodity: "USD", quote: "USD" })).toThrow("USD");
    expect(() => holdings(h, { commodity: "USD", quote: "USD", at })).toThrow("USD");
  });
  it("without a point", () => {
    // As a caller without type checking would.
    expect(() => holdings(h, { ...AAPL } as unknown as HoldingsOptions)).toThrow();
  });
  it("with a time that is rejected", () => {
    expect(() => trades(h, { ...AAPL, range: "2026-13" })).toThrow("parse.invalid-time");
    expect(() => trades(h, { ...AAPL, range: "2026-10-01T10:00" })).toThrow("query.time-of-day");
    expect(() => holdings(h, { ...AAPL, at: "2026-13" })).toThrow("parse.invalid-time");
    expect(() => holdings(h, { ...AAPL, at: "2026-10-01T10:00" })).toThrow("query.time-of-day");
  });
  it.each(tables)("with a price table with %s, even when it is not used", (_, table) => {
    expect(() => trades(h, { ...AAPL, fallback: table })).toThrow("fallback");
    expect(() => holdings(h, { ...AAPL, at, fallback: table })).toThrow("fallback");
    expect(() => holdings(h, { ...AAPL, at, override: table })).toThrow("override");
  });
  it("with a price table whose price is not a value, even when it is not used", () => {
    const table = [{ ...price, unitPrice: "abc" }];
    expect(() => trades(h, { ...AAPL, fallback: table })).toThrow("abc");
    expect(() => holdings(h, { ...AAPL, at, fallback: table })).toThrow("abc");
    expect(() => holdings(h, { ...AAPL, at, override: table })).toThrow("abc");
  });
});

it("check never returns the warnings of trades and holdings", () => {
  const h = loaded(
    txn('2026-10-01 * "Got yen"', "Assets:Cash 100 JPY", "Income:Other -100 JPY") +
      txn('2026-10-02 * "Lunch"', "Assets:Cash -200 JPY", "Expenses:Food 200 JPY"),
  );
  const options = { commodity: "JPY", quote: "NTD" } as const;
  expect(codesOf(trades(h, options))).toEqual([
    "valuation.incomplete-cost",
    "valuation.negative-position",
  ]);
  expect(codesOf(holdings(h, { ...options, at: "2026-10", value: "ledger" }))).toEqual([
    "valuation.missing-price",
    "valuation.negative-position",
  ]);
  expect(check(h).filter((d) => d.code.startsWith("valuation."))).toEqual([]);
});
