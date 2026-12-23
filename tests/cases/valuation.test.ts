// docs/core/valuation.md
import { describe, expect, it } from "vitest";
import {
  addPrice,
  balance,
  convert,
  Hueke,
  parse,
  position,
  priceAt,
  prices,
  query,
} from "../../srcs/index.js";
import type { PriceQuote, PriceRow, SourceSpan } from "../../srcs/index.js";
import { codes, diagnostics, ledger, modules, rows } from "./ledger.js";

/** The example of "Price records and price tables". */
const EXAMPLE = `2026-10-01 * "Exchange"
    Bank:USD        1000 USD @ 32 NTD
    Bank:Checking  -32000 NTD

2026-10-15 price USD 32.5 NTD
    ;; source: rate.bot.com.tw

2026-10-20 * "Exchange more"
    Bank:USD         500 USD @@ 16100 NTD
    Bank:Checking  -16100 NTD

2026-10-31 price USD 32.3 NTD
`;

/** The line a span of main.hueke starts on. */
const lineOf = (h: Hueke, span: SourceSpan | undefined): number | undefined => {
  const data = h.data.get("main.hueke");
  return data && span ? position(data, span.start).line : undefined;
};

/** A price row as "date unitPrice quote basis where". */
const shownIn =
  (h: Hueke) =>
  (r: PriceRow): string =>
    [
      r.effective.literal,
      r.unitPrice,
      r.quote,
      r.basis,
      r.basis === "posting" ? r.posting : `${r.source ?? ""}:${String(lineOf(h, r.span))}`,
    ].join(" ");

/** A quote's steps as "commodity quote unitPrice basis". */
const steps = (q: PriceQuote | undefined): string[] =>
  q?.steps.map((s) => `${s.commodity} ${s.quote} ${s.unitPrice} ${s.basis}`) ?? [];

describe("price records", () => {
  it("are the ledger's prices, in ledger order, with their metadata", () => {
    const h = ledger(EXAMPLE);
    expect(codes(h)).toEqual([]);
    expect(
      h.prices.map((p) => `${p.effective.literal} ${p.commodity} ${p.unitPrice} ${p.quote}`),
    ).toEqual(["2026-10-15 USD 32.5 NTD", "2026-10-31 USD 32.3 NTD"]);
    expect(h.prices[0]?.meta).toEqual({ source: "rate.bot.com.tw" });
    expect(h.prices[0]?.source).toBe("main.hueke");
    expect(h.prices[1]?.meta).toEqual({});
  });
  it("move nothing", () => {
    const h = ledger(`${EXAMPLE}\n2026-11-01 price JPY 0.2 NTD\n`);
    expect(h.transactions).toHaveLength(2);
    expect(rows(balance(h))).toEqual(["Bank:Checking -48100 NTD", "Bank:USD 1500 USD"]);
    expect(query(h).postings()).toHaveLength(4);
  });
  it("may be at a moment", () => {
    const h = ledger("2026-10-15T13:30 price AAPL 175.20 USD\n");
    expect(codes(h)).toEqual([]);
    expect(h.prices[0]?.effective.precision).toBe("time");
  });
  it.each([
    ["a month", "2026-10 price USD 32 NTD", "price.invalid-time"],
    ["an interval", "2026-10-01..2026-10-02 price USD 32 NTD", "price.invalid-time"],
    ["a zero price", "2026-10-15 price USD 0 NTD", "price.not-positive"],
    ["a negative price", "2026-10-15 price USD -32 NTD", "price.not-positive"],
    ["a price in itself", "2026-10-15 price USD 1 USD", "price.same-commodity"],
    ["a price that cannot be read", "2026-10-15 price USD 3x NTD", "parse.invalid-number"],
  ])("are not loaded with %s", (_, line, code) => {
    const h = ledger(`${line}\n`);
    expect(codes(h)).toEqual([code]);
    expect(h.prices).toEqual([]);
  });
  it("report a second price of one pair at the same time, in either direction, and use it", () => {
    const h = ledger(`${EXAMPLE}\n2026-10-15 price NTD 0.03 USD\n`);
    expect(codes(h)).toEqual(["price.duplicate"]);
    expect(lineOf(h, diagnostics(h, "price.duplicate")[0]?.span)).toBe(34);
    expect(h.prices).toHaveLength(3);
    const q = priceAt(h, { commodity: "USD", quote: "NTD", at: "2026-10-16" });
    expect(q?.unitPrice).toBe("100/3");
  });
  it("are not duplicates at different times of one day", () => {
    const h = ledger(
      "2026-10-15 price USD 32 NTD\n2026-10-15T10:00 price USD 32.1 NTD\n2026-10-15T11:00 price USD 32.2 NTD\n",
    );
    expect(codes(h)).toEqual([]);
  });
  it("create the commodities they use, like any use", () => {
    const h = ledger("2026-10-15 price GOLD 3000 EUR\n");
    expect(codes(h, true)).toEqual(["name.inferred-commodity", "name.inferred-commodity"]);
    expect(h.commodities.slice(-2).map((c) => `${c.id} ${String(c.precision)}`)).toEqual([
      "GOLD 0",
      "EUR 0",
    ]);
  });
  it("must declare their commodities in strict mode", () => {
    const h = ledger("option strict commodity\n2026-10-15 price GOLD 3000 NTD\n");
    expect(codes(h)).toEqual(["strict.undeclared"]);
  });
  it("count in included modules", () => {
    const h = modules({
      "main.hueke": 'option timezone Asia/Taipei\ninclude "prices.hueke"\n',
      "prices.hueke": "2026-10-15 price USD 32 NTD\n",
    });
    expect(h.prices.map((p) => p.source)).toEqual(["prices.hueke"]);
  });
});

describe("prices", () => {
  it("lists the example's history of USD", () => {
    const h = ledger(EXAMPLE);
    expect(prices(h, { commodity: "USD" }).map(shownIn(h))).toEqual([
      "2026-10-01 32 NTD posting ~1.1",
      "2026-10-15 32.5 NTD price main.hueke:25",
      "2026-10-20 32.2 NTD posting ~2.1",
      "2026-10-31 32.3 NTD price main.hueke:32",
    ]);
  });
  it("gives a posting's row its transaction and posting, and a price record's its place", () => {
    const [posting, record] = prices(ledger(EXAMPLE), { commodity: "USD" });
    expect(posting).toStrictEqual({
      commodity: "USD",
      quote: "NTD",
      unitPrice: "32",
      effective: posting?.effective,
      basis: "posting",
      written: true,
      transaction: "~1",
      posting: "~1.1",
    });
    expect(Object.keys(record ?? {}).sort()).toEqual([
      "basis",
      "commodity",
      "effective",
      "quote",
      "source",
      "span",
      "unitPrice",
      "written",
    ]);
  });
  it("turns each price around to read as the commodity asked about, within a range", () => {
    const h = ledger(EXAMPLE);
    expect(
      prices(h, { commodity: "NTD", quote: "USD", range: "2026-10-01..2026-10-15" }).map(
        (r) => r.unitPrice,
      ),
    ).toEqual(["0.03125", "2/65"]);
  });
  it("reads a price written on the other side as its reciprocal", () => {
    const h = ledger(`2026-10-30 * "Changed some back"
    Bank:Checking   1000 NTD @@ 4600 JPY
    Assets:Cash    -4600 JPY
`);
    expect(prices(h, { commodity: "JPY" }).map((r) => `${r.unitPrice} ${r.quote}`)).toEqual([
      "5/23 NTD",
    ]);
    expect(prices(h, { commodity: "NTD" }).map((r) => `${r.unitPrice} ${r.quote}`)).toEqual([
      "4.6 JPY",
    ]);
  });
  it("leaves out a posting whose price or cost is zero", () => {
    const h = ledger(`2026-10-01 * "Gift"
    Assets:Broker    1 AAPL @@ 0 USD
    Equity:Opening
`);
    expect(prices(h, { commodity: "USD" })).toEqual([]);
    expect(priceAt(h, { commodity: "USD", quote: "AAPL", at: "2026-10-01" })).toBeUndefined();
  });
  it("breaks a tie at the same time by source position", () => {
    const h = ledger(`2026-10-01 * %fx-b "Exchange"
    Bank:USD        100 USD @ 32.5 NTD
    Bank:Checking  -3250 NTD

2026-10-01 * %fx-a "Exchange"
    Bank:USD        100 USD @ 32.0 NTD
    Bank:Checking  -3200 NTD
`);
    expect(priceAt(h, { commodity: "USD", quote: "NTD", at: "2026-10-01" })?.unitPrice).toBe("32");
  });
  it("lists only the quote asked for", () => {
    const h = ledger(`${EXAMPLE}\n2026-10-31 price USD 150 JPY\n`);
    expect(prices(h, { commodity: "USD", quote: "JPY" }).map(shownIn(h))).toEqual([
      "2026-10-31 150 JPY price main.hueke:34",
    ]);
    expect(prices(h, { commodity: "USD" })).toHaveLength(5);
  });
  it("reads a cost when there is no price, and the price when there are both", () => {
    const h = ledger(`2026-10-09 * "Buy"
    Assets:Broker    10 AAPL {150 USD}
    Bank:USD       -1500 USD

2026-10-10 * "Sell"
    Assets:Broker    -5 AAPL {150 USD} @ 170 USD
    Bank:USD         850 USD
    Income:Gains    -100 USD
`);
    expect(prices(h, { commodity: "AAPL" }).map((r) => r.unitPrice)).toEqual(["150", "170"]);
  });
  it("leaves out planned and cancelled transactions", () => {
    const h = ledger(`2026-10-01 ! "Planned"
    Bank:USD        1000 USD @ 32 NTD
    Bank:Checking  -32000 NTD

2026-10-02 # "Cancelled"
    Bank:USD        1000 USD @ 33 NTD
    Bank:Checking  -33000 NTD
`);
    expect(prices(h, { commodity: "USD" })).toEqual([]);
  });
  it("puts a price record after the postings of its time", () => {
    const h = ledger(`2026-10-15 price USD 32.5 NTD

2026-10-15 * "Exchange"
    Bank:USD        1000 USD @ 32 NTD
    Bank:Checking  -32000 NTD

2026-10-15T09:00 * "Early"
    Bank:USD        100 USD @ 31 NTD
    Bank:Checking  -3100 NTD
`);
    expect(prices(h, { commodity: "USD" }).map((r) => r.unitPrice)).toEqual(["31", "32", "32.5"]);
    expect(priceAt(h, { commodity: "USD", quote: "NTD", at: "2026-10-15" })?.unitPrice).toBe(
      "32.5",
    );
  });
  it("throws before initialization, without a commodity, and for a rejected time", () => {
    expect(() => prices(new Hueke(), { commodity: "USD" })).toThrow("before init");
    const h = ledger(EXAMPLE);
    expect(() => prices(h, { commodity: "" })).toThrow("commodity");
    expect(() => prices(h, { commodity: "USD", range: "2026-10-15T10:00" })).toThrow(
      "query.time-of-day",
    );
  });
});

describe("priceAt", () => {
  it("gives the latest price at the end of the point", () => {
    const h = ledger(EXAMPLE);
    const at = (day: string) => priceAt(h, { commodity: "USD", quote: "NTD", at: day });
    expect(at("2026-09-30")).toBeUndefined();
    expect(at("2026-10-01")?.unitPrice).toBe("32");
    expect(at("2026-10-16")?.unitPrice).toBe("32.5");
    expect(at("2026-10-20")?.unitPrice).toBe("32.2");
    expect(at("2026-10")?.unitPrice).toBe("32.3");
  });
  it("agrees with the last row of prices on every day", () => {
    const cases: Record<string, [string, readonly (string | undefined)[]]> = {
      // Each list is the price on 2026-10-14, 15, 16, 17 and 18.
      "on and between days": [
        "2026-10-15 price USD 31 NTD\n2026-10-17 price USD 32 NTD\n",
        [undefined, "31", "31", "32", "32"],
      ],
      "several on one day, not in order": [
        "2026-10-15T18:00 price USD 33 NTD\n2026-10-15T09:00 price USD 31 NTD\n" +
          "2026-10-15T12:00 price USD 32 NTD\n",
        [undefined, "33", "33", "33", "33"],
      ],
      "a pair written in both directions": [
        "2026-10-15 price USD 32 NTD\n2026-10-16 price NTD 0.04 USD\n2026-10-18 price USD 33 NTD\n",
        [undefined, "32", "25", "25", "33"],
      ],
      "a record against postings on one day": [
        `2026-10-15 price USD 32.5 NTD

2026-10-15T09:00 * "Early"
    Bank:USD         100 USD @ 31 NTD
    Bank:Checking  -3100 NTD

2026-10-15 * "Exchange"
    Bank:USD         100 USD @ 32 NTD
    Bank:Checking  -3200 NTD

2026-10-17T10:00 price USD 34 NTD

2026-10-17T11:00 * "After the record"
    Bank:USD         100 USD @ 35 NTD
    Bank:Checking  -3500 NTD
`,
        [undefined, "32.5", "32.5", "35", "35"],
      ],
      // New York's 15th at 23:00 comes after Tokyo's 16th at 08:00.
      "local dates and moments in opposite orders": [
        "2026-10-15T23:00[America/New_York] price USD 31 NTD\n" +
          "2026-10-16T08:00[Asia/Tokyo] price USD 32 NTD\n" +
          "2026-10-17T08:00[Asia/Tokyo] price USD 33 NTD\n",
        [undefined, "31", "31", "33", "33"],
      ],
    };
    const days = ["2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"];
    for (const [name, [text, expected]] of Object.entries(cases)) {
      const h = ledger(text);
      expect(codes(h), name).toEqual([]);
      const found = days.map((at) => priceAt(h, { commodity: "USD", quote: "NTD", at })?.unitPrice);
      expect(found, name).toEqual(expected);
      const last = days.map(
        (day) =>
          prices(h, { commodity: "USD", quote: "NTD", range: `2026-01-01..${day}` }).at(-1)
            ?.unitPrice,
      );
      expect(found, name).toEqual(last);
    }
  });
  it("keeps the prices of each pair apart", () => {
    const h = ledger(
      "2026-10-15 price USD 32 NTD\n2026-10-16 price USD 150 JPY\n2026-10-17 price JPY 0.2 NTD\n",
    );
    const at = (commodity: string, quote: string) =>
      priceAt(h, { commodity, quote, at: "2026-10-18" })?.unitPrice;
    expect([at("USD", "NTD"), at("USD", "JPY"), at("JPY", "NTD")]).toEqual(["32", "150", "0.2"]);
  });
  it("gives the step's price row", () => {
    const q = priceAt(ledger(EXAMPLE), { commodity: "USD", quote: "NTD", at: "2026-10-16" });
    expect(q?.basis).toBe("ledger");
    expect(q?.at.literal).toBe("2026-10-16");
    expect(q?.steps).toStrictEqual([
      {
        commodity: "USD",
        quote: "NTD",
        unitPrice: "32.5",
        effective: q?.steps[0]?.effective,
        basis: "price",
        written: true,
        source: "main.hueke",
        span: q?.steps[0]?.span,
      },
    ]);
  });
  it("reads a price the other way round", () => {
    const q = priceAt(ledger(EXAMPLE), { commodity: "NTD", quote: "USD", at: "2026-10-31" });
    expect(q?.unitPrice).toBe("10/323");
    expect(steps(q)).toEqual(["NTD USD 10/323 price"]);
  });
  it("prices a commodity in itself at 1", () => {
    expect(
      priceAt(ledger(EXAMPLE), { commodity: "NTD", quote: "NTD", at: "2026-10-31" }),
    ).toMatchObject({ unitPrice: "1", basis: "ledger", steps: [] });
  });
  it("goes through other commodities, multiplying exactly", () => {
    const h = ledger(`${EXAMPLE}
2026-10-25 * "Buy"
    Assets:Broker    3 AAPL @ 170.10 USD
    Bank:USD      -510.30 USD
`);
    const q = priceAt(h, { commodity: "AAPL", quote: "NTD", at: "2026-10-31" });
    expect(q?.unitPrice).toBe("5494.23");
    expect(steps(q)).toEqual(["AAPL USD 170.1 posting", "USD NTD 32.3 price"]);
  });
  it("takes the path with the fewest steps, then the one whose codes sort first", () => {
    const h = ledger(`2026-10-01 price GOLD 2000 USD
2026-10-01 price GOLD 1800 EUR
2026-10-01 price USD 32 NTD
2026-10-01 price EUR 35 NTD
2026-10-01 price GOLD 70000 JPY
2026-10-01 price JPY 0.2 NTD
2026-10-02 price GOLD 64000 NTD
`);
    const two = priceAt(h, { commodity: "GOLD", quote: "NTD", at: "2026-10-01" });
    expect(steps(two)).toEqual(["GOLD EUR 1800 price", "EUR NTD 35 price"]);
    const one = priceAt(h, { commodity: "GOLD", quote: "NTD", at: "2026-10-02" });
    expect(steps(one)).toEqual(["GOLD NTD 64000 price"]);
  });
  it("has no quote without a path", () => {
    const h = ledger(`2026-10-12 * "Gold"
    Assets:Gold    1.250 GOLD @@ 3250000 KRW
    Bank:KRW      -3250000 KRW
${EXAMPLE}`);
    expect(priceAt(h, { commodity: "GOLD", quote: "KRW", at: "2026-10-31" })?.unitPrice).toBe(
      "2600000",
    );
    expect(priceAt(h, { commodity: "GOLD", quote: "NTD", at: "2026-10-31" })).toBeUndefined();
  });
  it("throws before initialization, without a commodity or quote, and for a time of day", () => {
    expect(() => priceAt(new Hueke(), { commodity: "USD", quote: "NTD", at: "2026-10" })).toThrow(
      "before init",
    );
    const h = ledger(EXAMPLE);
    expect(() => priceAt(h, { commodity: "USD", quote: "", at: "2026-10" })).toThrow("quote");
    expect(() => priceAt(h, { commodity: "USD", quote: "NTD", at: "2026-10-15T10:00" })).toThrow(
      "query.time-of-day",
    );
  });
});

describe("written prices", () => {
  it("are price records, unit prices and unit costs, not totals or prices turned around", () => {
    const h = ledger(`${EXAMPLE}
2026-11-01 * "Buy"
    Assets:Broker    3 AAPL {170.10 USD}
    Bank:USD      -510.30 USD

2026-11-02 * "Buy"
    Assets:Broker    2 AAPL {{341 USD}}
    Bank:USD      -341 USD
`);
    expect(prices(h, { commodity: "USD" }).map((r) => r.written)).toEqual([
      true,
      true,
      false,
      true,
      false,
      false,
    ]);
    expect(
      prices(h, { commodity: "AAPL" }).map((r) => `${r.unitPrice} ${String(r.written)}`),
    ).toEqual(["170.1 true", "170.5 false"]);
    expect(prices(h, { commodity: "NTD" }).every((r) => !r.written)).toBe(true);
  });
  it("are not the prices of postings converted from a group ledger", () => {
    const h = modules({
      "main.hueke": `option timezone Asia/Taipei
account-root Shared shared
account Shared:trip
    source trip.hueke as trip
    self @ME
    map Expenses -> Expenses
    map Pay -> Assets:Cash
`,
      "trip.hueke": `module shared "Trip"
    share @ME 1

2026-10-05 * "Ramen"
    Expenses:Food   1500 JPY @ 0.21 NTD
    Pay:Cash        -315 NTD @ME
`,
    });
    expect(
      prices(h, { commodity: "JPY" }).map((r) => `${r.unitPrice} ${String(r.written)}`),
    ).toEqual(["0.21 false"]);
  });
  it("mark each step of a path, a table's entry as given and not turned around", () => {
    const q = priceAt(ledger(EXAMPLE), {
      commodity: "JPY",
      quote: "NTD",
      at: "2026-10-31",
      fallback: [{ commodity: "JPY", quote: "USD", unitPrice: "0.0067" }],
    });
    expect(q?.steps.map((s) => s.written)).toEqual([true, true]);
    const back = priceAt(ledger(EXAMPLE), {
      commodity: "NTD",
      quote: "JPY",
      at: "2026-10-31",
      fallback: [{ commodity: "JPY", quote: "USD", unitPrice: "0.0067" }],
    });
    expect(back?.steps.map((s) => s.written)).toEqual([false, false]);
  });
});

describe("convert", () => {
  it("adds up the example's amounts in NTD, listing what does not convert", () => {
    const amounts = [
      { value: "100", commodity: "USD" },
      { value: "500", commodity: "NTD" },
      { value: "2", commodity: "GOLD" },
    ];
    expect(convert(ledger(EXAMPLE), { amounts, quote: "NTD", at: "2026-10-31" })).toStrictEqual({
      amount: { value: "3730", commodity: "NTD" },
      unconverted: [{ value: "2", commodity: "GOLD" }],
    });
  });
  it("converts at the end of the point, exactly, with the price tables", () => {
    const h = ledger(EXAMPLE);
    const amounts = [{ value: "-10", commodity: "USD" }];
    expect(convert(h, { amounts, quote: "NTD", at: "2026-10-16" }).amount.value).toBe("-325");
    expect(
      convert(h, { amounts: [{ value: "1", commodity: "NTD" }], quote: "USD", at: "2026-10-31" })
        .amount.value,
    ).toBe("10/323");
    expect(
      convert(h, {
        amounts: [{ value: "1000", commodity: "JPY" }],
        quote: "NTD",
        at: "2026-10-31",
        fallback: [{ commodity: "JPY", quote: "USD", unitPrice: "0.0067" }],
      }).amount.value,
    ).toBe("216.41");
    expect(
      convert(h, {
        amounts,
        quote: "NTD",
        at: "2026-10-31",
        override: [{ commodity: "USD", quote: "NTD", unitPrice: "30" }],
      }).amount.value,
    ).toBe("-300");
  });
  it("gives zero with nothing that converts, and throws as priceAt does", () => {
    const h = ledger(EXAMPLE);
    expect(convert(h, { amounts: [], quote: "NTD", at: "2026-10-31" }).amount).toEqual({
      value: "0",
      commodity: "NTD",
    });
    expect(() => convert(h, { amounts: [], quote: "", at: "2026-10-31" })).toThrow("quote");
    expect(() => convert(new Hueke(), { amounts: [], quote: "NTD", at: "2026-10" })).toThrow(
      "before init",
    );
    expect(() => convert(h, { amounts: [], quote: "NTD", at: "2026-10-31T10:00" })).toThrow(
      "query.time-of-day",
    );
    expect(() =>
      convert(h, {
        amounts: [],
        quote: "NTD",
        at: "2026-10-31",
        fallback: [{ commodity: "USD", quote: "NTD", unitPrice: "0" }],
      }),
    ).toThrow();
  });
});

describe("price tables", () => {
  const h = ledger(EXAMPLE);
  it("override the ledger's price, turned around when written the other way", () => {
    const q = priceAt(h, {
      commodity: "USD",
      quote: "NTD",
      at: "2026-10-31",
      override: [{ commodity: "NTD", quote: "USD", unitPrice: "0.03" }],
    });
    expect(q?.unitPrice).toBe("100/3");
    expect(q?.basis).toBe("override");
    expect(steps(q)).toEqual(["USD NTD 100/3 override"]);
  });
  it("override a step of a path", () => {
    const withAapl = ledger(`${EXAMPLE}
2026-10-25 * "Buy"
    Assets:Broker    3 AAPL @ 170 USD
    Bank:USD      -510 USD
`);
    const q = priceAt(withAapl, {
      commodity: "AAPL",
      quote: "NTD",
      at: "2026-10-31",
      override: [{ commodity: "USD", quote: "NTD", unitPrice: "33" }],
    });
    expect(q?.unitPrice).toBe("5610");
    expect(q?.basis).toBe("override");
    expect(steps(q)).toEqual(["AAPL USD 170 posting", "USD NTD 33 override"]);
  });
  it("fall back only when the ledger has no path, joining the ledger's prices", () => {
    const fallback = [{ commodity: "JPY", quote: "USD", unitPrice: "0.0067" }];
    const q = priceAt(h, { commodity: "JPY", quote: "NTD", at: "2026-10-31", fallback });
    expect(q?.unitPrice).toBe("0.21641");
    expect(q?.basis).toBe("fallback");
    expect(steps(q)).toEqual(["JPY USD 0.0067 fallback", "USD NTD 32.3 price"]);
    expect(priceAt(h, { commodity: "JPY", quote: "NTD", at: "2026-10-31" })).toBeUndefined();
  });
  it("do not fall back when the ledger has a price", () => {
    const q = priceAt(h, {
      commodity: "USD",
      quote: "NTD",
      at: "2026-10-31",
      fallback: [{ commodity: "USD", quote: "NTD", unitPrice: "30" }],
    });
    expect(q?.unitPrice).toBe("32.3");
    expect(q?.basis).toBe("ledger");
  });
  it("fall back before the ledger's first price", () => {
    const q = priceAt(h, {
      commodity: "USD",
      quote: "NTD",
      at: "2026-09-30",
      fallback: [{ commodity: "USD", quote: "NTD", unitPrice: "30" }],
    });
    expect(q?.unitPrice).toBe("30");
    expect(q?.basis).toBe("fallback");
  });
  it("prefer override to fallback for the same pair", () => {
    const q = priceAt(h, {
      commodity: "JPY",
      quote: "NTD",
      at: "2026-10-31",
      override: [{ commodity: "JPY", quote: "NTD", unitPrice: "0.21" }],
      fallback: [{ commodity: "JPY", quote: "NTD", unitPrice: "0.2" }],
    });
    expect(q?.unitPrice).toBe("0.21");
    expect(q?.basis).toBe("override");
  });
  it.each([
    ["an entry in itself", [{ commodity: "USD", quote: "USD", unitPrice: "1" }]],
    ["a zero price", [{ commodity: "USD", quote: "NTD", unitPrice: "0" }]],
    ["a negative price", [{ commodity: "USD", quote: "NTD", unitPrice: "-30" }]],
    ["a price that is not a value", [{ commodity: "USD", quote: "NTD", unitPrice: "30 NTD" }]],
    [
      "two entries for one pair",
      [
        { commodity: "USD", quote: "NTD", unitPrice: "30" },
        { commodity: "NTD", quote: "USD", unitPrice: "0.03" },
      ],
    ],
  ])("throw for %s", (_, table) => {
    expect(() =>
      priceAt(h, { commodity: "USD", quote: "NTD", at: "2026-10-31", override: table }),
    ).toThrow();
    expect(() =>
      priceAt(h, { commodity: "USD", quote: "NTD", at: "2026-10-31", fallback: table }),
    ).toThrow();
  });
});

describe("addPrice", () => {
  const USD = {
    source: "main.hueke",
    at: "2026-11-27",
    commodity: "USD",
    quote: "NTD",
    unitPrice: "32.15",
  };
  /** The module's text with the patch applied. */
  const applied = (h: Hueke, patch: ReturnType<typeof addPrice>): string => {
    const text = h.data.get(patch.source)?.text ?? "";
    return text.slice(0, patch.start) + patch.text + text.slice(patch.end);
  };
  it("appends the example's price record after one blank line", () => {
    const h = ledger(EXAMPLE);
    const patch = addPrice(h, { ...USD, meta: [["source", "rate.bot.com.tw"]] });
    const text = h.data.get("main.hueke")?.text ?? "";
    expect(patch).toStrictEqual({
      source: "main.hueke",
      start: text.length,
      end: text.length,
      text: "\n2026-11-27 price USD 32.15 NTD\n    ;; source: rate.bot.com.tw\n",
      expect: "",
    });
    const again = new Hueke();
    again.load("main.hueke", parse("main.hueke", applied(h, patch)));
    again.init("main.hueke");
    expect(codes(again)).toEqual([]);
    expect(priceAt(again, { commodity: "USD", quote: "NTD", at: "2026-11-27" })?.unitPrice).toBe(
      "32.15",
    );
    expect(again.prices.at(-1)?.meta).toEqual({ source: "rate.bot.com.tw" });
  });
  it("writes a fraction as an expression, and the ledger's marks", () => {
    expect(addPrice(ledger(EXAMPLE), { ...USD, unitPrice: "100/3" }).text).toBe(
      "\n2026-11-27 price USD (100/3) NTD\n",
    );
    const marks = ledger("option decimal-mark ,\noption group-mark .\n");
    expect(addPrice(marks, { ...USD, commodity: "AAPL", unitPrice: "5494.23" }).text).toBe(
      "\n2026-11-27 price AAPL 5.494,23 NTD\n",
    );
  });
  it("writes a moment", () => {
    expect(addPrice(ledger(EXAMPLE), { ...USD, at: "2026-11-27T13:30" }).text).toBe(
      "\n2026-11-27T13:30 price USD 32.15 NTD\n",
    );
  });
  it("adds the missing line break, keeps the file's own, and adds no second blank line", () => {
    const of = (text: string) => {
      const h = modules({ "main.hueke": text });
      return addPrice(h, USD).text;
    };
    expect(of("option timezone UTC")).toBe("\n\n2026-11-27 price USD 32.15 NTD\n");
    expect(of("option timezone UTC\r\n")).toBe("\r\n2026-11-27 price USD 32.15 NTD\r\n");
    expect(of("option timezone UTC\n\n")).toBe("2026-11-27 price USD 32.15 NTD\n");
    expect(of("")).toBe("2026-11-27 price USD 32.15 NTD\n");
  });
  it("writes to an included module", () => {
    const h = modules({
      "main.hueke": 'option timezone Asia/Taipei\ninclude "prices.hueke"\n',
      "prices.hueke": "2026-10-15 price USD 32 NTD\n",
    });
    expect(addPrice(h, { ...USD, source: "prices.hueke" })).toMatchObject({
      source: "prices.hueke",
      start: 28,
      text: "\n2026-11-27 price USD 32.15 NTD\n",
    });
  });
  it.each([
    ["a month", { at: "2026-11" }],
    ["a time that cannot be read", { at: "2026-13-01" }],
    ["a commodity in itself", { quote: "USD" }],
    ["a zero price", { unitPrice: "0" }],
    ["a negative price", { unitPrice: "-32" }],
    ["a price that is not a value", { unitPrice: "32 NTD" }],
    ["a keyword as the commodity", { commodity: "rate" }],
    ["an alias", { commodity: "NT$" }],
    ["a metadata key that cannot be written", { meta: [["9 lives", "x"]] as const }],
    ["a module not of the ledger", { source: "other.hueke" }],
    [
      "a metadata key given twice",
      {
        meta: [
          ["source", "a"],
          ["source", "b"],
        ] as const,
      },
    ],
  ])("throws for %s", (_, change) => {
    expect(() => addPrice(ledger(EXAMPLE), { ...USD, ...change })).toThrow();
  });
  it("writes metadata values that need quotes, in a CRLF file", () => {
    const h = modules({ "main.hueke": "option timezone UTC\r\n" });
    const patch = addPrice(h, {
      ...USD,
      meta: [
        ["note", "a; b"],
        ["where", " padded "],
      ],
    });
    expect(patch.text).toBe(
      '\r\n2026-11-27 price USD 32.15 NTD\r\n    ;; note: "a; b"\r\n    ;; where: " padded "\r\n',
    );
    const again = new Hueke();
    again.load("main.hueke", parse("main.hueke", applied(h, patch)));
    again.init("main.hueke");
    expect(again.prices[0]?.meta).toEqual({ note: "a; b", where: " padded " });
  });
  it("does not write to a group ledger", () => {
    const h = modules({
      "main.hueke": `option timezone Asia/Taipei
account-root Shared shared
account Shared:trip
    source trip.hueke as trip
    self @ME
`,
      "trip.hueke": 'module shared "Trip"\n    share @ME 1\n',
    });
    expect(h.data.has("trip.hueke")).toBe(true);
    expect(() => addPrice(h, { ...USD, source: "trip.hueke" })).toThrow();
  });
  it("throws before initialization", () => {
    expect(() => addPrice(new Hueke(), USD)).toThrow("initialized");
  });
});
