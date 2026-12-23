// docs/core/time.md
import { describe, expect, it } from "vitest";
import {
  balance,
  compareTime,
  Hueke,
  obligations,
  parse,
  query,
  reconcile,
  timeOnAxis,
  timeText,
} from "../../srcs/index.js";
import {
  balanceOf,
  codes,
  descriptions,
  diagnostics,
  ledger,
  modules,
  rows,
  SHARED,
} from "./ledger.js";

const pnl = (h: ReturnType<typeof ledger>, period: string): string[] =>
  rows(balance(h, query(h).axis("accounting").within(period).accounts("Income", "Expenses")));

const LUNCH = (time: string): string =>
  `${time} * "Lunch"\n    Expenses:Food  180 NTD\n    Assets:Cash  -180 NTD\n`;

const at = (time: string): ReturnType<typeof ledger> => ledger(LUNCH(time));

describe("time values", () => {
  it.each([
    ["2026", "year", "2026-01-01", "2026-12-31"],
    ["2026-Q4", "quarter", "2026-10-01", "2026-12-31"],
    ["2026-10", "month", "2026-10-01", "2026-10-31"],
    ["2026-W05", "week", "2026-01-26", "2026-02-01"],
    ["2026-10-12", "day", "2026-10-12", "2026-10-12"],
    ["2026-10-12T09:30", "time", "2026-10-12", "2026-10-12"],
    ["2026-10-10..2026-10-13", "day", "2026-10-10", "2026-10-13"],
    ["2026-10-12T09:00..2026-10-13", "time", "2026-10-12", "2026-10-13"],
  ])("reads %s as precision %s", (written, precision, localDate, localEnd) => {
    const h = ledger(`2026-10-12=${written} * "Note"\n`);
    expect(codes(h)).toEqual([]);
    const accounting = h.transactions[0]?.accounting;
    expect(accounting).toMatchObject({ literal: written, precision, localDate, localEnd });
  });
  it.each([
    ["2026-10-12T09:30:15"],
    ["2026-02-30"],
    ["2026-13"],
    ["2026-10-12T25:00"],
    ["2026-W00"],
    ["2026-W54"],
    ["2026-Q0"],
    ["2026-Q5"],
    ["2026-10-12[Mars/Base]"],
    ["2026-10-14..2026-10-12"],
    ["2026-10-12[+08]"],
    ["2026-10-12T09:00[-0500]"],
    ["2026-10-12[+08:00]"],
    ["2026-10-12[asia/tokyo]"],
  ])("rejects %s in a ledger", (written) => {
    const h = at(written);
    expect(codes(h)).toEqual(["parse.invalid-time"]);
    expect(h.transactions).toEqual([]);
  });
  it.each([["+08:00"], ["asia/tokyo"]])("rejects option timezone %s", (zone) => {
    const h = ledger(LUNCH("2026-10-12"), {
      prelude: SHARED.replace("option timezone Asia/Taipei", `option timezone ${zone}`),
    });
    expect(codes(h)).toEqual(["option.invalid-value"]);
    expect(h.settings.timezone).toBe("UTC");
  });
  it("drops the whole transaction for an error in a posting's time", () => {
    const h = ledger(`
2026-10-12 * "Transfer"
    Bank:Checking  -100 NTD [2026-02-30]
    Assets:Cash     100 NTD
`);
    expect(codes(h)).toEqual(["parse.invalid-time"]);
    expect(h.transactions).toEqual([]);
  });
});

describe("examples of time values", () => {
  const noTimezone = SHARED.replace("option timezone Asia/Taipei\n", "");

  it.each([
    ["2026-10-12", "2026-10-12", "2026-10-11T16:00Z", "2026-10-12T16:00Z"],
    ["2026-10", "2026-10-01", "2026-09-30T16:00Z", "2026-10-31T16:00Z"],
  ])("Asia/Taipei: %s", (written, localDate, start, end) => {
    const h = ledger(`${written} * "Note"\n`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.effective).toMatchObject({ localDate, start, end });
  });
  it("no time zone at all", () => {
    const h = ledger(LUNCH("2026-10-12"), { prelude: noTimezone });
    expect(diagnostics(h, "option.missing-timezone").map((d) => d.severity)).toEqual(["warning"]);
    expect(codes(h)).toEqual(["option.missing-timezone"]);
    expect(h.transactions[0]?.effective).toMatchObject({
      localDate: "2026-10-12",
      timezone: "UTC",
      start: "2026-10-12T00:00Z",
      end: "2026-10-13T00:00Z",
    });
  });
  it("Asia/Tokyo given when creating the ledger", () => {
    const h = ledger(LUNCH("2026-10-12"), { prelude: noTimezone, timezone: "Asia/Tokyo" });
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.effective).toMatchObject({
      localDate: "2026-10-12",
      start: "2026-10-11T15:00Z",
      end: "2026-10-12T15:00Z",
    });
  });
  it("the ledger's setting wins over the option", () => {
    const h = ledger(LUNCH("2026-10-12"), { timezone: "Asia/Tokyo" });
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.effective.start).toBe("2026-10-11T16:00Z");
  });
  it("a repeated timezone uses UTC without reporting a missing one", () => {
    const h = ledger("option timezone Asia/Tokyo\n");
    expect(h.settings.timezone).toBe("UTC");
    expect(codes(h, true)).toEqual(["option.duplicate"]);
  });
  it("a timezone in an included module does not count", () => {
    const h = modules({
      "main.hueke": "include extra.hueke\n",
      "extra.hueke": "option timezone Asia/Tokyo\n",
    });
    expect(h.settings.timezone).toBe("UTC");
    expect(codes(h, true).sort()).toEqual(
      ["module.ignored-declaration", "option.missing-timezone"].sort(),
    );
  });
  it("an unknown zone given when creating the ledger makes times without a zone invalid", () => {
    const h = ledger(LUNCH("2026-10-12"), { prelude: noTimezone, timezone: "Mars/Olympus" });
    expect(codes(h)).toEqual(["parse.invalid-time"]);
    expect(h.transactions).toEqual([]);
    expect(
      codes(
        ledger(LUNCH("2026-10-12[Asia/Tokyo]"), { prelude: noTimezone, timezone: "Mars/Olympus" }),
      ),
    ).toEqual([]);
  });
});

describe("prepaid across periods", () => {
  const h = ledger(`
2026-11-30=2026-12 * "Prepaid December rent"
    Expenses:Housing     15000 NTD
    Bank:Checking       -15000 NTD [2026-12-02]
`);
  it("books by accounting time and moves the bank by its own date", () => {
    expect(codes(h)).toEqual([]);
    expect(pnl(h, "2026-12")).toEqual(["Expenses:Housing 15000 NTD"]);
    expect(pnl(h, "2026-11")).toEqual([]);
    expect(balanceOf(h, "Bank:Checking", "2026-12-01")).toBe("0");
    expect(balanceOf(h, "Bank:Checking", "2026-12-02")).toBe("-15000");
    expect(balanceOf(h, "Expenses:Housing", "2026-11-30")).toBe("15000");
  });
});

describe("across time zones", () => {
  const h = ledger(`
2026-10-21T00:30[Asia/Tokyo] * "Ramen"
    Expenses:Food     1200 JPY
    Assets:Cash      -1200 JPY
`);
  it("keeps the written time", () => {
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.effective).toEqual({
      literal: "2026-10-21T00:30[Asia/Tokyo]",
      precision: "time",
      timezone: "Asia/Tokyo",
      localDate: "2026-10-21",
      localEnd: "2026-10-21",
      start: "2026-10-20T15:30Z",
      end: "2026-10-20T15:30Z",
    });
  });
  it("compares dates by the record's own local date", () => {
    expect(descriptions(query(h).accounts("Expenses:Food").within("2026-10-21"))).toEqual([
      "Ramen",
    ]);
    expect(descriptions(query(h).accounts("Expenses:Food").within("2026-10-20"))).toEqual([]);
    expect(descriptions(query(h).accounts("Expenses:Food").overlaps("2026-10-20"))).toEqual([]);
    expect(balanceOf(h, "Assets:Cash", "2026-10-20", "JPY")).toBe("0");
    expect(balanceOf(h, "Assets:Cash", "2026-10-21", "JPY")).toBe("-1200");
    expect(balanceOf(h, "Assets:Cash", "2026-10-21", "NTD")).toBe("0");
  });
});

describe("an accounting time that is an interval", () => {
  const h = ledger(`
2026-07-01=2026-07..2027-06 * "Yearly insurance premium"
    Expenses:Insurance     12000 NTD
    Bank:Checking         -12000 NTD
`);
  const insurance = () => query(h).axis("accounting").accounts("Expenses:Insurance");

  it("spans several months", () => {
    expect(codes(h)).toEqual([]);
    expect(descriptions(insurance().overlaps("2026-10"))).toEqual(["Yearly insurance premium"]);
    expect(descriptions(insurance().within("2026-10"))).toEqual([]);
    expect(descriptions(insurance().within("2026-07..2027-06"))).toEqual([
      "Yearly insurance premium",
    ]);
    // A period report shows the whole record in every period it overlaps, unlike within in a query.
    expect(pnl(h, "2026-10")).toEqual(["Expenses:Insurance 12000 NTD"]);
    expect(pnl(h, "2026-11")).toEqual(["Expenses:Insurance 12000 NTD"]);
    expect(balanceOf(h, "Bank:Checking", "2026-07-01")).toBe("-12000");
  });
  it("counts in until only once it has ended", () => {
    expect(descriptions(insurance().until("2026-12-31"))).toEqual([]);
    expect(descriptions(insurance().until("2027-06-29"))).toEqual([]);
    expect(descriptions(insurance().until("2027-06-30"))).toEqual(["Yearly insurance premium"]);
    expect(descriptions(insurance().until("2027-06"))).toEqual(["Yearly insurance premium"]);
  });
  it("a quarter in a query is the days it covers", () => {
    const q = ledger(`
2026-10-15=2026-Q4 * "Quarterly fee"
    Expenses:Housing     600 NTD
    Bank:Checking       -600 NTD
`);
    expect(codes(q)).toEqual([]);
    expect(pnl(q, "2026-Q4")).toEqual(["Expenses:Housing 600 NTD"]);
    expect(pnl(q, "2026-12")).toEqual(["Expenses:Housing 600 NTD"]);
    expect(pnl(q, "2027-Q1")).toEqual([]);
    expect(descriptions(insurance().within("2026-Q4"))).toEqual([]);
    expect(descriptions(insurance().overlaps("2026-Q4"))).toEqual(["Yearly insurance premium"]);
    expect(descriptions(insurance().until("2027-Q2"))).toEqual(["Yearly insurance premium"]);
  });
  it("exactly one month", () => {
    const h = ledger(`
2026-11-28=2026-12-01..2026-12-31 * "December building fee"
    Expenses:Housing     2000 NTD
    Bank:Checking       -2000 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(pnl(h, "2026-12")).toEqual(["Expenses:Housing 2000 NTD"]);
    expect(pnl(h, "2026-11")).toEqual([]);
    expect(
      descriptions(query(h).axis("accounting").accounts("Expenses:Housing").overlaps("2026-11")),
    ).toEqual([]);
  });
});

describe("a posting's effective time", () => {
  it("rejects a month inherited from the transaction", () => {
    const h = ledger(`
2026-10 * "October building fee"
    Expenses:Housing     2000 NTD
    Bank:Checking       -2000 NTD
`);
    expect(codes(h)).toEqual(["posting.invalid-effective"]);
    expect(h.transactions).toEqual([]);
  });
  it("reports an inherited time on the transaction and an own time on the posting, saying which", () => {
    const inherited = ledger(
      `2026-10 * "Fee"\n    Expenses:Housing  1 NTD\n    Bank:Checking  -1 NTD\n`,
    );
    const [onTransaction] = diagnostics(inherited, "posting.invalid-effective");
    expect(onTransaction?.span?.start).toBe(
      inherited.data.get("main.hueke")?.items.at(-1)?.span?.start,
    );
    expect(onTransaction?.message).toContain("transaction's time 2026-10");
    const own = ledger(
      `2026-10-12 * "T"\n    Bank:Checking  -1 NTD [2026-10]\n    Assets:Cash  1 NTD\n`,
    );
    const [onPosting] = diagnostics(own, "posting.invalid-effective");
    const item = own.data.get("main.hueke")?.items.at(-1);
    const posting = item?.kind === "transaction" ? item.postings[0] : undefined;
    expect(posting?.span).toBeDefined();
    expect(onPosting?.span?.start).toBe(posting?.span?.start);
    expect(onPosting?.message).toContain("[2026-10]");
    expect(onPosting?.message).not.toContain("transaction's time");
  });
  it("accepts the month as the accounting time", () => {
    const h = ledger(`
2026-10-01=2026-10 * "October building fee"
    Expenses:Housing     2000 NTD
    Bank:Checking       -2000 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["October building fee"]);
    expect(pnl(h, "2026-10")).toEqual(["Expenses:Housing 2000 NTD"]);
  });
  it.each([["2026-10-10..2026-10-12"], ["2026-10-12T09:00..2026-10-12T10:00"], ["2026-10"]])(
    "rejects [%s] written on a posting",
    (written) => {
      const h = ledger(`
2026-10-12 * "Transfer"
    Bank:Checking  -100 NTD [${written}]
    Assets:Cash     100 NTD
`);
      expect(codes(h)).toEqual(["posting.invalid-effective"]);
      expect(h.transactions).toEqual([]);
    },
  );
  it.each([["2026-W42"], ["2026"], ["2026-10-12T09:00..2026-10-12T10:00"]])(
    "rejects %s inherited by a posting",
    (written) => {
      const h = ledger(`
${written} * "Transfer"
    Bank:Checking  -100 NTD
    Assets:Cash     100 NTD
`);
      expect(codes(h)).toEqual(["posting.invalid-effective"]);
      expect(h.transactions).toEqual([]);
    },
  );
  it("lets a period's postings each write their own time", () => {
    const h = ledger(`
2026-10 * "Transfer"
    Bank:Checking  -100 NTD [2026-10-05]
    Assets:Cash     100 NTD [2026-10-06T09:00]
`);
    expect(codes(h)).toEqual([]);
    expect(balanceOf(h, "Bank:Checking", "2026-10-05")).toBe("-100");
    expect(balanceOf(h, "Assets:Cash", "2026-10-05")).toBe("0");
    expect(balanceOf(h, "Assets:Cash", "2026-10-06")).toBe("100");
  });
  it("lets a transaction without postings have any effective time", () => {
    const h = ledger(`2026-10 * "October review"\n`);
    expect(codes(h)).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["October review"]);
  });
});

describe("time axes", () => {
  const h = ledger(`
2026-10-12=2026-10 * "Transfer"
    Bank:Checking  -100 NTD [2026-10-14]
    Assets:Cash     100 NTD
`);
  const [transfer] = h.transactions;
  const literal = (axis: "accounting" | "effective" | "txn-effective") =>
    transfer?.postings.map((p) => timeOnAxis(transfer, p, axis).literal);

  it("gives each posting its time on each axis", () => {
    expect(codes(h)).toEqual([]);
    expect(literal("accounting")).toEqual(["2026-10", "2026-10"]);
    expect(literal("effective")).toEqual(["2026-10-14", "2026-10-12"]);
    expect(literal("txn-effective")).toEqual(["2026-10-12", "2026-10-12"]);
  });
  it("ignores the postings' own times on txn-effective", () => {
    expect(descriptions(query(h).axis("txn-effective").within("2026-10-12"))).toEqual(["Transfer"]);
    expect(descriptions(query(h).axis("txn-effective").within("2026-10-14"))).toEqual([]);
    expect(descriptions(query(h).within("2026-10-14"))).toEqual(["Transfer"]);
  });
  it("ignores the own effective time written on an income or expense posting", () => {
    const g = ledger(`
2026-10-12 * "Lunch"
    Expenses:Food  180 NTD [2026-10-14]
    Assets:Cash
`);
    expect(codes(g)).toEqual(["posting.pnl-effective"]);
    expect(g.transactions[0]?.postings[0]?.effective.literal).toBe("2026-10-12");
    expect(balanceOf(g, "Expenses:Food", "2026-10-12")).toBe("180");
  });
});

describe("writing a time for display", () => {
  const read = (written: string, zone: string): ReturnType<typeof ledger> =>
    ledger(LUNCH(written), { prelude: SHARED.replace("Asia/Taipei", zone) });

  // The accounting time is the one written last.
  it.each([
    ["2025-01-26T20:11", "Asia/Tokyo", "Asia/Taipei", "2025-01-26T20:11[Asia/Tokyo]"],
    ["2025-03-25", "Asia/Tokyo", "Asia/Taipei", "2025-03-25[Asia/Tokyo]"],
    [
      "2025-03-01=2025-03-01..2025-03-31",
      "Asia/Tokyo",
      "Asia/Taipei",
      "2025-03-01[Asia/Tokyo]..2025-03-31[Asia/Tokyo]",
    ],
    ["2025-01-26T19:11", "Asia/Taipei", "Asia/Taipei", "2025-01-26T19:11"],
    ["2025-01-26T19:11[Asia/Taipei]", "Asia/Taipei", "Asia/Tokyo", "2025-01-26T19:11[Asia/Taipei]"],
    ["2025-01-26T20:11[Asia/Tokyo]", "Asia/Taipei", "Asia/Taipei", "2025-01-26T20:11[Asia/Tokyo]"],
  ])("%s, read in %s, given %s, is %s", (written, zone, given, shown) => {
    const h = read(written, zone);
    expect(codes(h)).toEqual([]);
    const tx = h.transactions[0];
    expect(tx && timeText(tx.accounting, given)).toBe(shown);
  });
});

describe("comparing times", () => {
  // Read in Asia/Taipei unless the time names a zone.
  it.each([
    ["a day and the next one", "2026-10-12", "2026-10-13"],
    ["a time of day and the date alone", "2026-10-12T23:59", "2026-10-12"],
    ["a day in the month and the month", "2026-10-12", "2026-10"],
    ["the last day of a month and the month", "2026-10-31", "2026-10"],
    ["a month and a point at its end", "2026-10", "2026-11-01T00:00"],
    ["a later local time in Tokyo", "2026-10-21T00:30[Asia/Tokyo]", "2026-10-20T23:45"],
    ["the same date in Tokyo", "2026-10-12[Asia/Tokyo]", "2026-10-12"],
  ])("%s: %s comes before %s", (_, first, second) => {
    const h = ledger(`${second} "Second"\n\n${first} "First"\n`);
    expect(codes(h)).toEqual([]);
    const time = (description: string) => {
      const found = h.transactions.find((t) => t.description === description);
      if (!found) throw new Error(`no transaction ${description}`);
      return found.effective;
    };
    expect(compareTime(time("First"), time("Second"))).toBeLessThan(0);
    expect(compareTime(time("Second"), time("First"))).toBeGreaterThan(0);
  });
  it.each([
    ["2026-10", "2026-10-01..2026-10-31"],
    ["2026-10-21T00:30[Asia/Tokyo]", "2026-10-20T23:30"],
  ])("does not tell %s and %s apart", (a, b) => {
    const h = ledger(`${a} "A"\n\n${b} "B"\n`);
    expect(codes(h)).toEqual([]);
    const [first, second] = h.transactions;
    expect(first && second && compareTime(first.effective, second.effective)).toBe(0);
    expect(first && second && compareTime(second.effective, first.effective)).toBe(0);
  });
});

describe("daylight saving time", () => {
  const NEW_YORK = `
2026-03-07T12:00[America/New_York] * "Lunch in New York"
    Expenses:Food       20 USD
    Bank:USDAccount    -20 USD

2026-03-09T12:00[America/New_York] * "Lunch in New York"
    Expenses:Food       20 USD
    Bank:USDAccount    -20 USD
`;
  it("converts with the offset of each date", () => {
    const h = ledger(NEW_YORK);
    expect(codes(h)).toEqual([]);
    expect(h.transactions.map((t) => t.effective.start)).toEqual([
      "2026-03-07T17:00Z",
      "2026-03-09T16:00Z",
    ]);
    expect(
      query(h)
        .accounts("Expenses:Food")
        .within("2026-03-09")
        .postings()
        .map((p) => p.effective.localDate),
    ).toEqual(["2026-03-09"]);
  });
  it("rejects missing and repeated local times", () => {
    const h = ledger(`${NEW_YORK}
2026-03-08T02:30[America/New_York] * "A skipped time"
    Expenses:Food       20 USD
    Bank:USDAccount    -20 USD

2026-11-01T01:30[America/New_York] * "A repeated time"
    Expenses:Food       20 USD
    Bank:USDAccount    -20 USD
`);
    expect(codes(h)).toEqual(["time.nonexistent-local-time", "time.ambiguous-local-time"]);
    expect(balanceOf(h, "Bank:USDAccount", "2026-12-31", "USD")).toBe("-40");
  });
  it("converts with the offset of each date in a ledger whose time zone is America/New_York", () => {
    const h = ledger(
      `option timezone America/New_York

2026-03-07T12:00 * "Lunch"
    Expenses:Food       20 USD
    Bank:USDAccount    -20 USD

2026-03-09T12:00 * "Lunch"
    Expenses:Food       20 USD
    Bank:USDAccount    -20 USD
`,
      { prelude: "" },
    );
    expect(codes(h)).toEqual([]);
    expect(h.transactions.map((t) => t.effective.start)).toEqual([
      "2026-03-07T17:00Z",
      "2026-03-09T16:00Z",
    ]);
  });
  it("never affects dates", () => {
    const h = at("2026-03-08[America/New_York]");
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.effective).toMatchObject({
      start: "2026-03-08T05:00Z",
      end: "2026-03-09T04:00Z",
    });
  });
});

describe("weeks and the first day of the week", () => {
  const WEEKS = [
    "2025-12-27 A 100",
    "2025-12-28 B 200",
    "2026-01-03 C 300",
    "2026-01-04 D 400",
    "2026-12-28 E 500",
  ]
    .map((line) => {
      const [date, name, amount] = line.split(" ");
      return `${String(date)} * "${String(name)}"\n    Expenses:Other  ${String(amount)} NTD\n    Assets:Cash  -${String(amount)} NTD\n`;
    })
    .join("\n");
  const week = (h: ReturnType<typeof ledger>, label: string) =>
    descriptions(query(h).within(label));

  it("starts on Sunday", () => {
    const h = ledger(`option week-start sunday\n${WEEKS}`);
    expect(week(h, "2026-W01")).toEqual(["B", "C"]);
    expect(week(h, "2025-W52")).toEqual(["A"]);
    expect(week(h, "2027-W01")).toEqual(["E"]);
  });
  it("starts on Monday by default", () => {
    const h = ledger(WEEKS);
    expect(week(h, "2026-W01")).toEqual(["C", "D"]);
    expect(week(h, "2025-W52")).toEqual(["A", "B"]);
    expect(week(h, "2027-W01")).toEqual(["E"]);
  });
  it("2026 has no week 53", () => {
    const h = ledger(
      `${WEEKS}\n2026-12-30=2026-W53 * "F"\n    Expenses:Other  1 NTD\n    Assets:Cash  -1 NTD\n`,
    );
    expect(codes(h)).toEqual(["time.nonexistent-week"]);
    expect(descriptions(h.transactions)).not.toContain("F");
  });
  it("reads the last week of a 53-week year and week 1 of the next", () => {
    const h = ledger(WEEKS.replace("2026-12-28 *", "2023-12-31=2023-W53 *"));
    expect(codes(h)).toEqual([]);
    expect(h.transactions.find((t) => t.description === "E")?.accounting).toMatchObject({
      precision: "week",
      localDate: "2023-12-25",
      localEnd: "2023-12-31",
    });
    const days = ledger(
      ["2023-12-24", "2023-12-25", "2023-12-31", "2024-01-01"]
        .map((d) => LUNCH(d).replace('"Lunch"', `"${d}"`))
        .join("\n"),
    );
    expect(week(days, "2023-W53")).toEqual(["2023-12-25", "2023-12-31"]);
    expect(week(days, "2024-W01")).toEqual(["2024-01-01"]);
    expect(week(days, "2023-W52")).toEqual(["2023-12-24"]);
  });
  it("has week 53 in a year only under the week starts that give it one", () => {
    const sunday = ledger(`option week-start sunday\n${LUNCH("2022-12-31")}`);
    expect(descriptions(query(sunday).within("2022-W53"))).toEqual(["Lunch"]);
    expect(() => query(ledger(LUNCH("2022-12-31"))).within("2022-W53")).toThrow(
      "time.nonexistent-week",
    );
    expect(() => query(sunday).within("2023-W53")).toThrow("time.nonexistent-week");
  });
});

describe("time predicates", () => {
  const h = ledger(`
2026-10-12T10:00 * "Coffee"
    Expenses:Food     100 NTD
    Assets:Cash      -100 NTD

2026-10-12T18:00=2026-10-12T09:00..2026-10-12T18:00 * "Shift meal allowance"
    Assets:Cash        200 NTD
    Income:Allowance  -200 NTD
`);
  const q = () => query(h).axis("accounting");
  const found = (ts: ReturnType<typeof q>) => descriptions(ts).sort();

  it("loads both", () => {
    expect(codes(h)).toEqual([]);
    expect(
      h.transactions.find((t) => t.description === "Shift meal allowance")?.accounting,
    ).toMatchObject({
      localDate: "2026-10-12",
      localEnd: "2026-10-12",
    });
  });
  it("finds a point and an interval within and overlapping their day", () => {
    expect(found(q().within("2026-10-12"))).toEqual(["Coffee", "Shift meal allowance"]);
    expect(found(q().overlaps("2026-10-12"))).toEqual(["Coffee", "Shift meal allowance"]);
    expect(found(q().within("2026-10-11"))).toEqual([]);
    expect(found(q().overlaps("2026-10-13"))).toEqual([]);
  });
  it("compares local dates for covers, so a point never covers", () => {
    expect(found(q().covers("2026-10-12"))).toEqual(["Shift meal allowance"]);
    expect(found(q().covers("2026-10"))).toEqual([]);
  });
  it("counts both until their day", () => {
    expect(found(q().until("2026-10-12"))).toEqual(["Coffee", "Shift meal allowance"]);
    expect(found(q().until("2026-10-11"))).toEqual([]);
  });
});

describe("times given to the API", () => {
  const h = at("2026-10-12");
  it.each([
    ["2026-13", "parse.invalid-time"],
    ["2026-02-30", "parse.invalid-time"],
    ["2026-10-12T25:00", "parse.invalid-time"],
    ["2026-10-12T09:30:15", "parse.invalid-time"],
    ["2026-10-12[Mars/Base]", "parse.invalid-time"],
    ["2026-W53", "time.nonexistent-week"],
    ["2026-10-12+08:00", "parse.invalid-time"],
    ["2026-Q5", "parse.invalid-time"],
    ["2026-11-01T01:30[America/New_York]", "time.ambiguous-local-time"],
    ["2026-10-12T09:00+09:00", "time.offset-mismatch"],
  ])("rejects %s", (text, code) => {
    expect(() => query(h).within(text)).toThrow(code);
    expect(() => reconcile(h, { account: "Assets:Cash", at: text })).toThrow(code);
  });
  it.each([
    ["2026-10-12T09:00"],
    ["2026-10-12T09:00..2026-10-12T10:00"],
    ["2026-10-12T09:00..2026-10-13"],
    ["2026-10-11..2026-10-12T10:00"],
    ["2026-10-12T09:00+08:00"],
    ["2026-11-01T01:30-04:00[America/New_York]"],
  ])("rejects the time of day in %s", (text) => {
    expect(() => query(h).within(text)).toThrow("query.time-of-day");
    expect(() => query(h).overlaps(text)).toThrow("query.time-of-day");
    expect(() => query(h).covers(text)).toThrow("query.time-of-day");
    expect(() => query(h).until(text)).toThrow("query.time-of-day");
    expect(() => reconcile(h, { account: "Assets:Cash", at: text })).toThrow("query.time-of-day");
    expect(() => obligations(h, { at: text })).toThrow("query.time-of-day");
  });
  it("reads text before checking its time of day", () => {
    const text = "2026-03-08T02:30[America/New_York]";
    expect(() => query(h).within(text)).toThrow("time.nonexistent-local-time");
    expect(() => query(h).within(text)).not.toThrow("query.time-of-day");
  });
  it("tells a zone name with T and a digit from a time of day", () => {
    expect(() => query(h).within("2026-10-12[Etc/GMT0]")).not.toThrow();
    expect(() => query(h).within("2026-10-12T09:00[Etc/GMT0]")).toThrow("query.time-of-day");
  });
  it("rejects a time value with a time of day", () => {
    const coffee = at("2026-10-12T10:00").transactions[0]?.effective;
    expect(coffee).toBeDefined();
    if (coffee) expect(() => query(h).within(coffee)).toThrow("query.time-of-day");
  });
  it("accepts a time value without one", () => {
    const day = h.transactions[0]?.effective;
    expect(day).toBeDefined();
    if (day) expect(descriptions(query(h).within(day))).toEqual(["Lunch"]);
  });
  it("never reports query.time-of-day for a ledger", () => {
    expect(codes(at("2026-10-12T09:00"), true)).not.toContain("query.time-of-day");
  });
  it("reads text with the ledger's time zone", () => {
    expect(query(h).until("2026-10-12").postings()).toHaveLength(2);
    expect(query(h).until("2026-10-11").postings()).toHaveLength(0);
  });
});

describe("today", () => {
  const today = (now: string, zone = "Asia/Taipei"): string | undefined =>
    ledger("", { now, prelude: `option timezone ${zone}\n` }).today;
  it("is the date of an instant in the ledger's time zone, whatever its offset", () => {
    expect(today("2026-11-05T09:00:00+08:00")).toBe("2026-11-05");
    expect(today("2026-11-05T01:00:00Z")).toBe("2026-11-05");
    expect(today("2026-11-04T16:00:00Z")).toBe("2026-11-05");
    expect(today("2026-11-04T15:59:59Z")).toBe("2026-11-04");
    expect(today("2026-11-05T09:00:00+08:00", "America/New_York")).toBe("2026-11-04");
  });
  it("is a day given as such, in any time zone", () => {
    for (const zone of ["Asia/Taipei", "America/New_York", "Pacific/Kiritimati"])
      expect(today("2026-11-05", zone)).toBe("2026-11-05");
  });
  it("goes by the ledger's own zone before the option, and by UTC without either", () => {
    const options = { now: "2026-11-04T20:00:00Z", timezone: "Asia/Taipei" };
    expect(ledger("", { ...options, prelude: "" }).today).toBe("2026-11-05");
    expect(ledger("", { ...options, prelude: "option timezone America/New_York\n" }).today).toBe(
      "2026-11-04",
    );
    expect(ledger("", { now: "2026-11-04T23:59:59Z", prelude: "" }).today).toBe("2026-11-04");
  });
  it("is absent without now", () => {
    expect("today" in ledger("")).toBe(false);
  });
  it.each([
    "2026-11-05T01:00Z",
    "2026-11-05T01:00:30Z",
    "2026-11-05T01:00:30.5Z",
    "2026-11-05T01:00:30.123Z",
    "2026-11-04T20:00-05:00",
  ])("reads %s, with or without seconds and decimals", (now) => {
    expect(today(now)).toBe("2026-11-05");
  });
  it("does not stop a ledger whose time zone is unknown, from the option", () => {
    const h = new Hueke({ timezone: "Nowhere/X", now: "2026-11-20" });
    h.load("main.hueke", parse("main.hueke", "commodity NTD\n    precision 0\n"));
    expect(() => {
      h.init("main.hueke");
    }).not.toThrow();
    expect(h.today).toBe("2026-11-20");
  });
  it.each([
    "",
    "now",
    "2026-11",
    "2026-02-30",
    "2026-11-05T09:00:00",
    "2026-11-05T25:00:00Z",
    "2026-11-05+08:00",
    "2026-11-05..2026-11-06",
    "2026-11-05T09:00:00+08:00[Asia/Taipei]",
    "2026-11-05T01:00:00Z[u-ca=hebrew]",
    "2026-11-05 09:00Z",
    "20261105T010000Z",
    "2026-11-05T09Z",
    "2026-11-05T09:00+08",
    "2026-11-05T09:00+0800",
    "2026-11-05T09:00z",
    "+002026-11-05T01:00:00Z",
  ])('throws on "%s" when the ledger is created', (now) => {
    expect(() => new Hueke({ now })).toThrow();
  });
});

describe("a UTC offset picks a repeated local time", () => {
  const start = (h: ReturnType<typeof ledger>): string | undefined =>
    h.transactions[0]?.effective.start;

  it("chooses the moment with that offset", () => {
    expect(start(at("2026-11-01T01:30-04:00[America/New_York]"))).toBe("2026-11-01T05:30Z");
    expect(start(at("2026-11-01T01:30-05:00[America/New_York]"))).toBe("2026-11-01T06:30Z");
    expect(start(at("2026-10-12T09:00+08:00"))).toBe("2026-10-12T01:00Z");
  });
  it("never changes the zone", () => {
    expect(at("2026-10-12T09:00+08:00").transactions[0]?.effective.timezone).toBe("Asia/Taipei");
  });
  it("is ambiguous without one", () => {
    const h = at("2026-11-01T01:30[America/New_York]");
    expect(codes(h)).toEqual(["time.ambiguous-local-time"]);
  });
  it("rejects an offset the zone does not have then", () => {
    for (const time of ["2026-11-01T01:30-03:00[America/New_York]", "2026-10-12T09:00+09:00"]) {
      const h = at(time);
      expect(codes(h)).toEqual(["time.offset-mismatch"]);
      expect(h.transactions).toEqual([]);
    }
    expect(codes(at("2026-10-12T09:00+24:00"))).toEqual(["parse.invalid-time"]);
    expect(codes(at("2026-10-12+08:00"))).toEqual(["parse.invalid-time"]);
  });
});
