// docs/core/cycles.md, and docs/core/balance.md, "Statements in the reconciliation view"
import { describe, expect, it } from "vitest";
import {
  check,
  Hueke,
  periodRange,
  periods,
  query,
  reconcile,
  sumValues,
} from "../../srcs/index.js";
import type { Hueke as Ledger, Period, ReconcileView, TransactionData } from "../../srcs/index.js";
import { codes, diagnostics, ledger, modules, SHARED } from "./ledger.js";

const ACCOUNT = "Liabilities:CreditCard";

/** The declaration the examples of docs/core/cycles.md load, with more lines under `statement`. */
const card = (extra = "", cycle = "        from 2026-01-25\n        every 1 month\n") =>
  `account ${ACCOUNT} %card\n    primary NTD\n    statement\n${cycle}        due +16 days\n${extra}`;

/** An account with a billing cycle of the lines given, and no `due` unless written. */
const cycleOf = (lines: string) =>
  `account ${ACCOUNT} %card\n    primary NTD\n    statement\n${lines
    .split("\n")
    .filter(Boolean)
    .map((l) => `        ${l}\n`)
    .join("")}`;

const STATEMENT = `
2026-10-03 "Bookstore"
    Expenses:Other            500 NTD
    Liabilities:CreditCard   -500 NTD

2026-10-12 * "Supermarket"
    Expenses:Groceries        2700 NTD
    Liabilities:CreditCard   -2700 NTD

2026-10-25 %card/2026-10 "October statement"
    ;; document: statements/card-2026-10.pdf

2026-10-25 balance Liabilities:CreditCard -3200 NTD

2026-11-05 * "Card payment"
    Liabilities:CreditCard    2000 NTD
    Bank:Checking            -2000 NTD

2026-11-20 "Dinner"
    Expenses:Food             800 NTD
    Liabilities:CreditCard   -800 NTD
`;

/** A purchase early in the cycle, so every statement has a view. */
const EARLY = `
2026-01-10 "Early purchase"
    Expenses:Other            100 NTD
    Liabilities:CreditCard   -100 NTD
`;

/** A period as "n label nominal date realization". */
const brief = (p: Period): string =>
  `${String(p.n)} ${p.label} ${p.nominal} ${p.date} ${p.realization}`;

const listed = (h: Ledger, at: string, range?: string): string[] =>
  periods(h, { cycle: "card", at, ...(range !== undefined && { range }) }).map(brief);

const views = (h: Ledger, at: string, options: { statement?: string; overdue?: boolean } = {}) =>
  reconcile(h, { account: ACCOUNT, at, ...options });

/** A statement as "label commodity realization original/repaid/remaining settled overdue". */
const status = (v: ReconcileView): string =>
  [
    v.period?.label,
    v.commodity,
    v.period?.realization,
    v.progress
      ? `${v.progress.original.value}/${v.progress.repaid.value}/${v.progress.remaining.value}`
      : "-",
    v.progress ? (v.progress.settled ? "settled" : "open") : "-",
    v.overdue === true ? "overdue" : "-",
  ].join(" ");

const statusOf = (h: Ledger, at: string, label: string): string | undefined => {
  const v = views(h, at).find((x) => x.period?.label === label);
  return v && status(v);
};

/** The view of one statement, in NTD. */
const view = (h: Ledger, at: string, label: string): ReconcileView | undefined =>
  views(h, at).find((v) => v.period?.label === label && v.commodity === "NTD");

const dueOf = (h: Ledger, at: string, label: string): string | undefined => view(h, at, label)?.due;

const range = (v: ReconcileView | undefined): string =>
  `${v?.range.after?.literal ?? "start"} .. ${v?.range.until.literal ?? ""}`;

describe("periods", () => {
  it("lists the periods up to the one not closed yet", () => {
    const h = ledger(card());
    expect(codes(h)).toEqual([]);
    const list = periods(h, { cycle: "card", at: "2026-11-12" });
    expect(list.map((p) => p.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(list[9]).toStrictEqual({
      cycle: "card",
      n: 10,
      label: "2026-10",
      nominal: "2026-10-25",
      date: "2026-10-25",
      realization: "planned",
    });
    expect(list[10]).toMatchObject({ n: 11, label: "2026-11", nominal: "2026-11-25" });
  });
  it("moves a period's date with an override, not its label", () => {
    const h = ledger(`${card("        override 2027-01 close 2027-02-02\n")}${EARLY}`);
    expect(codes(h)).toEqual([]);
    const january = periods(h, { cycle: "card", at: "2027-02-28" }).find(
      (p) => p.label === "2027-01",
    );
    expect(january).toMatchObject({ label: "2027-01", nominal: "2027-01-25", date: "2027-02-02" });
    expect(dueOf(h, "2027-02-28", "2027-01")).toBe("2027-02-18");
  });
  it("starts a new segment from its own first period", () => {
    const h = ledger(card("        from 2026-07-27\n        every 1 month\n"));
    expect(codes(h)).toEqual([]);
    expect(listed(h, "2026-08-31").slice(5, 8)).toEqual([
      "6 2026-06 2026-06-25 2026-06-25 planned",
      "7 2026-07 2026-07-27 2026-07-27 planned",
      "8 2026-08 2026-08-27 2026-08-27 planned",
    ]);
  });
  it("has no billing cycle when a segment has no every", () => {
    const h = ledger(card("        from 2026-07-27\n"));
    expect(codes(h)).toEqual(["cycle.incomplete"]);
    expect(h.accounts.find((a) => a.id === ACCOUNT)).not.toHaveProperty("statement");
    expect(() => periods(h, { cycle: "card", at: "2026-11-12" })).toThrow();
  });
  it("ends after count periods", () => {
    const h = ledger(card("        count 12\n"));
    const list = periods(h, { cycle: "card", at: "2027-06-30" });
    expect(list.map((p) => p.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(list.at(-1)?.label).toBe("2026-12");
  });
  it("gives a month's last day to a day it does not have", () => {
    const h = ledger(card("", "        from 2026-01-31\n        every 1 month\n"));
    expect(
      periods(h, { cycle: "card", at: "2026-03-31" }).map((p) => [p.label, p.nominal]),
    ).toEqual([
      ["2026-01", "2026-01-31"],
      ["2026-02", "2026-02-28"],
      ["2026-03", "2026-03-31"],
    ]);
  });
});

describe("a statement, its payment and its status", () => {
  const h = ledger(`${card()}${STATEMENT}`);
  it("has no diagnostics, covers its range, is due and checked", () => {
    expect(codes(h)).toEqual([]);
    const october = view(h, "2026-11-12", "2026-10");
    expect(range(october)).toBe("2026-09-25 .. 2026-10-25");
    expect(october?.due).toBe("2026-11-10");
    expect(october?.checked).toBe(true);
    expect(october?.asserted).toEqual({ value: "-3200", commodity: "NTD" });
    expect(october?.difference).toEqual({ value: "0", commodity: "NTD" });
    const own = query(h).ids(...(october?.postings ?? []));
    expect(own.postings().map((p) => p.amount.value)).toEqual(["-500", "-2700"]);
  });
  it("at 2026-10-20: October planned, without progress; November not listed", () => {
    const list = views(h, "2026-10-20");
    expect(list.map((v) => v.period?.label)).toEqual(["2026-10"]);
    expect(list.map(status)).toEqual(["2026-10 NTD planned - - -"]);
    expect(list[0]).not.toHaveProperty("progress");
    expect(listed(h, "2026-10-20").at(-1)).toBe("10 2026-10 2026-10-25 2026-10-25 planned");
  });
  it("at 2026-11-05: October fulfilled and partly repaid", () => {
    expect(statusOf(h, "2026-11-05", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/2000/1200 open -",
    );
    expect(statusOf(h, "2026-11-05", "2026-11")).toBe("2026-11 NTD planned - - -");
    const october = periods(h, { cycle: "card", at: "2026-11-05" })[9];
    expect(october).toMatchObject({ realization: "fulfilled", transaction: "card/2026-10" });
  });
  it("at 2026-11-12: October overdue", () => {
    expect(statusOf(h, "2026-11-12", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/2000/1200 open overdue",
    );
    expect(statusOf(h, "2026-11-12", "2026-11")).toBe("2026-11 NTD planned - - -");
  });
  it("is not overdue on its due date", () => {
    expect(statusOf(h, "2026-11-10", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/2000/1200 open -",
    );
    expect(statusOf(h, "2026-11-11", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/2000/1200 open overdue",
    );
  });
  it("at 2026-11-30: November holds what October left unpaid", () => {
    expect(statusOf(h, "2026-11-30", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/2000/1200 open overdue",
    );
    const november = view(h, "2026-11-30", "2026-11");
    expect(november && status(november)).toBe("2026-11 NTD planned 2000/0/2000 open -");
    expect(november?.period?.date).toBe("2026-11-25");
    expect(november?.due).toBe("2026-12-11");
    expect(november?.checked).toBe(false);
    expect(statusOf(h, "2026-12-11", "2026-11")).toBe("2026-11 NTD planned 2000/0/2000 open -");
    expect(statusOf(h, "2026-12-12", "2026-11")).toBe(
      "2026-11 NTD planned 2000/0/2000 open overdue",
    );
  });
  it("gives the range of a statement for a query", () => {
    const r = periodRange(h, { anchor: "card/2026-11", at: "2026-11-30" });
    expect(r).toStrictEqual({ axis: "effective", after: "2026-10-25", until: "2026-11-25" });
    expect(periodRange(h, { anchor: "card/n11", at: "2026-11-30" })).toStrictEqual(r);
    const descriptions = query(h)
      .axis("effective")
      .accounts(ACCOUNT)
      .within("2026-10-26..2026-11-25")
      .postings()
      .map((p) => p.amount.value);
    expect(descriptions).toEqual(["2000", "-800"]);
    expect(range(view(h, "2026-11-30", "2026-11"))).toBe("2026-10-25 .. 2026-11-25");
  });
  it("gives the first period's range without after", () => {
    expect(periodRange(h, { anchor: "card/2026-01", at: "2026-11-30" })).toStrictEqual({
      axis: "effective",
      until: "2026-01-25",
    });
  });
  it("keeps one statement, or only the overdue ones", () => {
    expect(views(h, "2026-11-30", { statement: "2026-11" }).map(status)).toEqual([
      "2026-11 NTD planned 2000/0/2000 open -",
    ]);
    expect(views(h, "2026-11-30", { statement: "n10" }).map((v) => v.period?.label)).toEqual([
      "2026-10",
    ]);
    expect(views(h, "2026-11-30", { overdue: true }).map((v) => v.period?.label)).toEqual([
      "2026-10",
    ]);
    expect(views(h, "2026-11-30", { statement: "2027-05" })).toEqual([]);
  });
});

describe("changes to the statement example", () => {
  const PAYMENT = `2026-11-05 * "Card payment"\n`;
  it("a payment tagged for October gives the same rows", () => {
    const tagged = ledger(
      `${card()}${STATEMENT.replace(PAYMENT, `2026-11-05 * "Card payment" #statement:card/2026-10\n`)}`,
    );
    const plain = ledger(`${card()}${STATEMENT}`);
    expect(codes(tagged)).toEqual([]);
    for (const at of ["2026-10-20", "2026-11-05", "2026-11-12", "2026-11-30"])
      expect(views(tagged, at).map(status)).toEqual(views(plain, at).map(status));
  });
  it("a payment tagged for November does not count for October", () => {
    const h = ledger(
      `${card()}${STATEMENT.replace(PAYMENT, `2026-11-05 * "Card payment" #statement:card/2026-11\n`)}`,
    );
    expect(codes(h)).toEqual([]);
    expect(statusOf(h, "2026-11-12", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/0/3200 open overdue",
    );
    expect(statusOf(h, "2026-11-30", "2026-11")).toBe("2026-11 NTD planned 2000/0/2000 open -");
  });
  it("a second payment for October settles it and counts for November", () => {
    const h = ledger(`${card()}${STATEMENT}
2026-11-26 * "Card payment" #statement:card/2026-10
    Liabilities:CreditCard    1200 NTD
    Bank:Checking            -1200 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(statusOf(h, "2026-11-30", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/3200/0 settled -",
    );
    expect(statusOf(h, "2026-11-30", "2026-11")).toBe("2026-11 NTD planned 2000/1200/800 open -");
  });
  it("a closing transaction after the next nominal closing date is out of range", () => {
    const h = ledger(
      `${card()}${STATEMENT.replace("2026-10-25 %card/2026-10", "2026-12-01 %card/2026-10")}`,
    );
    expect(codes(h)).toEqual(["statement.close-out-of-range"]);
    const october = (at: string) => periods(h, { cycle: "card", at })[9];
    expect(october("2026-11-30")).toMatchObject({ date: "2026-10-25", realization: "planned" });
    expect(october("2026-11-30")).not.toHaveProperty("transaction");
    expect(october("2026-12-01")).toMatchObject({
      date: "2026-10-25",
      realization: "fulfilled",
      transaction: "card/2026-10",
    });
  });
  it("a closing transaction with an accounting time keeps the month of its nominal date", () => {
    const h = ledger(
      `${card()}${STATEMENT.replace("2026-10-25 %card/2026-10", "2026-10-25=2026-11 %card/2026-10")}`,
    );
    expect(codes(h)).toEqual(["cycle.period-accounting-time"]);
    const closing = h.transactions.find((t) => t.id === "card/2026-10");
    expect(closing?.accounting.literal).toBe("2026-10");
  });
  it("a second closing transaction is a duplicate, and neither defines the period", () => {
    const h = ledger(`${card()}${STATEMENT}\n2026-10-26 %card/2026-10 "Again"\n`);
    expect(codes(h)).toEqual(["anchor.duplicate"]);
    const [duplicate] = diagnostics(h, "anchor.duplicate");
    const again = h.transactions.find((t) => t.description === "Again");
    expect(duplicate?.span).toEqual(again?.span);
    expect(periods(h, { cycle: "card", at: "2026-11-30" })[9]).toMatchObject({
      date: "2026-10-25",
      realization: "planned",
    });
  });
  it("a closing transaction for a period before from names no period, and loads", () => {
    const h = ledger(
      `${card()}${STATEMENT.replace("2026-10-25 %card/2026-10", "2026-10-25 %card/2025-12")}`,
    );
    expect(codes(h)).toEqual(["cycle.unknown-period"]);
    expect(h.transactions.map((t) => t.description)).toContain("October statement");
    expect(periods(h, { cycle: "card", at: "2026-11-30" })[9]?.realization).toBe("planned");
  });
  it("an account without its anchor has no billing cycle", () => {
    const h = ledger(`${card().replace(" %card", "")}${STATEMENT}`);
    expect(codes(h).sort()).toEqual(["statement.missing-anchor", "syntax.unsupported"]);
    expect(h.accounts.find((a) => a.id === ACCOUNT)).not.toHaveProperty("statement");
    expect(h.transactions.map((t) => t.description)).not.toContain("October statement");
  });
  it("a purchase in another time zone falls on its own local date", () => {
    const h = ledger(`${card()}${STATEMENT}
2026-10-26T00:30[Asia/Tokyo] "Ramen"
    Expenses:Food             300 NTD
    Liabilities:CreditCard   -300 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(statusOf(h, "2026-11-30", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/2000/1200 open overdue",
    );
    const ramen = query(h)
      .postings()
      .find((p) => p.amount.value === "-300");
    expect(view(h, "2026-11-30", "2026-11")?.postings).toContain(ramen?.id);
    expect(view(h, "2026-11-30", "2026-10")?.postings).not.toContain(ramen?.id);
  });
});

describe("segments", () => {
  it("are sorted by from, whatever order they are written in", () => {
    const h = ledger(
      cycleOf("from 2026-07-27\nevery 1 month\nfrom 2026-01-25\nevery 1 month\ndue +16 days"),
    );
    expect(codes(h)).toEqual([]);
    expect(listed(h, "2026-07-27").slice(5)).toEqual([
      "6 2026-06 2026-06-25 2026-06-25 planned",
      "7 2026-07 2026-07-27 2026-07-27 planned",
    ]);
  });
  it("of different units keep every earlier period before the later from", () => {
    const h = ledger(cycleOf("from 2026-01-05\nevery 1 week\nfrom 2026-03-25\nevery 1 month"));
    expect(codes(h)).toEqual([]);
    expect(listed(h, "2026-04-25").slice(7)).toEqual([
      "8 2026-02/4 2026-02-23 2026-02-23 planned",
      "9 2026-03 2026-03-02 2026-03-02 planned",
      "10 2026-03/2 2026-03-09 2026-03-09 planned",
      "11 2026-03/3 2026-03-16 2026-03-16 planned",
      "12 2026-03/4 2026-03-23 2026-03-23 planned",
      "13 2026-03/5 2026-03-25 2026-03-25 planned",
      "14 2026-04 2026-04-25 2026-04-25 planned",
    ]);
  });
  it("from monthly to weekly go on from the last month before the change", () => {
    const h = ledger(card("        from 2026-03-04\n        every 1 week\n"));
    expect(codes(h)).toEqual([]);
    expect(listed(h, "2026-03-12")).toEqual([
      "1 2026-01 2026-01-25 2026-01-25 planned",
      "2 2026-02 2026-02-25 2026-02-25 planned",
      "3 2026-03 2026-03-04 2026-03-04 planned",
      "4 2026-03/2 2026-03-11 2026-03-11 planned",
      "5 2026-03/3 2026-03-18 2026-03-18 planned",
    ]);
  });
  it.each([
    ["quarter", "2026-01-25", "2026-05-10", ["2026-01-25", "2026-05-10", "2026-08-10"]],
    ["year", "2026-03-01", "2028-06-01", ["2026-03-01", "2027-03-01", "2028-06-01"]],
    ["day", "2026-03-01", "2026-03-03", ["2026-03-01", "2026-03-02", "2026-03-03"]],
  ])("of the same unit replace the period in the %s of the later from", (unit, a, b, dates) => {
    const h = ledger(cycleOf(`from ${a}\nevery 1 ${unit}\nfrom ${b}\nevery 1 ${unit}\ncount 3`));
    expect(codes(h)).toEqual([]);
    expect(periods(h, { cycle: "card", at: "2029-12-31" }).map((p) => p.nominal)).toEqual(dates);
  });
  it("of weeks replace the period in the week of the later from, by the ledger's week start", () => {
    // 2026-03-08 is a Sunday, 2026-03-11 the Wednesday after it.
    const text = cycleOf("from 2026-03-01\nevery 1 week\nfrom 2026-03-11\nevery 1 week");
    const dates = (h: Ledger) =>
      periods(h, { cycle: "card", at: "2026-03-18" }).map((p) => p.nominal);
    expect(dates(ledger(text))).toEqual(["2026-03-01", "2026-03-08", "2026-03-11", "2026-03-18"]);
    expect(dates(ledger(`option week-start sunday\n${text}`))).toEqual([
      "2026-03-01",
      "2026-03-11",
      "2026-03-18",
    ]);
  });
  it("with the same from follow the order written: the later one replaces the earlier", () => {
    const segment = (unit: string) => `from 2026-01-05\nevery 1 ${unit}\n`;
    for (const [first, second, dates] of [
      ["week", "month", ["2026-01-05", "2026-02-05", "2026-03-05"]],
      ["month", "week", ["2026-01-05", "2026-01-12", "2026-01-19"]],
    ] as const) {
      const h = ledger(cycleOf(`${segment(first)}${segment(second)}count 3`));
      expect(codes(h)).toEqual(["cycle.empty-segment"]);
      const [d] = diagnostics(h, "cycle.empty-segment");
      expect(mainText(h).slice(d?.span?.start)).toMatch(
        new RegExp(`^from 2026-01-05\\s+every 1 ${first}\\s`),
      );
      expect(periods(h, { cycle: "card", at: "2026-12-31" }).map((p) => p.nominal)).toEqual(dates);
    }
  });
  it("left with no period is a warning, and the cycle is computed as written", () => {
    const h = ledger(
      cycleOf(
        "from 2026-01-25\nevery 1 month\nfrom 2026-03-10\nevery 1 month\nfrom 2026-03-20\nevery 1 month",
      ),
    );
    expect(codes(h)).toEqual(["cycle.empty-segment"]);
    expect(diagnostics(h, "cycle.empty-segment")[0]?.severity).toBe("warning");
    expect(listed(h, "2026-04-20")).toEqual([
      "1 2026-01 2026-01-25 2026-01-25 planned",
      "2 2026-02 2026-02-25 2026-02-25 planned",
      "3 2026-03 2026-03-20 2026-03-20 planned",
      "4 2026-04 2026-04-20 2026-04-20 planned",
    ]);
  });
});

describe("units and labels", () => {
  it("labels days by their place in the month", () => {
    const h = ledger(cycleOf("from 2026-10-01\nevery 2 days"));
    expect(listed(h, "2026-10-06")).toEqual([
      "1 2026-10 2026-10-01 2026-10-01 planned",
      "2 2026-10/2 2026-10-03 2026-10-03 planned",
      "3 2026-10/3 2026-10-05 2026-10-05 planned",
      "4 2026-10/4 2026-10-07 2026-10-07 planned",
    ]);
  });
  it("labels weeks by their place in the month, whatever the week start", () => {
    const text = cycleOf("from 2026-01-04\nevery 2 weeks");
    for (const option of ["", "option week-start sunday\n"])
      expect(listed(ledger(`${option}${text}`), "2026-01-31")).toEqual([
        "1 2026-01 2026-01-04 2026-01-04 planned",
        "2 2026-01/2 2026-01-18 2026-01-18 planned",
        "3 2026-02 2026-02-01 2026-02-01 planned",
      ]);
  });
  it("labels quarters and years with their month, and clamps to a month's last day without drifting", () => {
    expect(
      listed(ledger(cycleOf("from 2026-11-30\nevery 1 quarter")), "2027-05-30").map((p) =>
        p.split(" ").slice(1, 3).join(" "),
      ),
    ).toEqual(["2026-11 2026-11-30", "2027-02 2027-02-28", "2027-05 2027-05-30"]);
    expect(
      listed(ledger(cycleOf("from 2028-02-29\nevery 1 year")), "2030-02-28").map((p) =>
        p.split(" ").slice(1, 3).join(" "),
      ),
    ).toEqual(["2028-02 2028-02-29", "2029-02 2029-02-28", "2030-02 2030-02-28"]);
  });
  it("lists a quarterly cycle up to the quarter not closed yet", () => {
    const h = ledger(card("", "        from 2026-01-25\n        every 1 quarter\n"));
    expect(listed(h, "2026-05-01")).toEqual([
      "1 2026-01 2026-01-25 2026-01-25 planned",
      "2 2026-04 2026-04-25 2026-04-25 planned",
      "3 2026-07 2026-07-25 2026-07-25 planned",
    ]);
  });
  it("lists the next period from the day after a closing date on", () => {
    const h = ledger(`${card()}${EARLY}`);
    expect(listed(h, "2026-10-25").at(-1)).toBe("10 2026-10 2026-10-25 2026-10-25 planned");
    expect(listed(h, "2026-10-26").at(-1)).toBe("11 2026-11 2026-11-25 2026-11-25 planned");
    expect(views(h, "2026-10-25").at(-1)?.period?.label).toBe("2026-10");
    expect(views(h, "2026-10-26").at(-1)?.period?.label).toBe("2026-11");
  });
  it("lists the first period before from, since its range starts with the ledger", () => {
    const h = ledger(`${card()}
2025-06-10 "Old purchase"
    Expenses:Other            100 NTD
    Liabilities:CreditCard   -100 NTD
`);
    expect(listed(h, "2025-06-30")).toEqual(["1 2026-01 2026-01-25 2026-01-25 planned"]);
    expect(views(h, "2025-06-30").map(status)).toEqual(["2026-01 NTD planned - - -"]);
  });
  it("lists a cycle without an end up to the period of at", () => {
    const h = ledger(cycleOf("from 2026-01-25\nevery 1 month"));
    expect(periods(h, { cycle: "card", at: "2028-03-01" })).toHaveLength(27);
    expect(periods(h, { cycle: "card", at: "2026-01-01" }).map(brief)).toEqual([
      "1 2026-01 2026-01-25 2026-01-25 planned",
    ]);
  });
  it("lists the periods whose month overlaps a range", () => {
    const h = ledger(card());
    expect(
      periods(h, { cycle: "card", at: "2026-11-12", range: "2026-03..2026-05" }).map(
        (p) => p.label,
      ),
    ).toEqual(["2026-03", "2026-04", "2026-05"]);
    expect(
      periods(h, { cycle: "card", at: "2026-01-31", range: "2026-12" }).map((p) => p.label),
    ).toEqual(["2026-12"]);
    const weekly = ledger(cycleOf("from 2026-02-25\nevery 1 week"));
    expect(
      periods(weekly, { cycle: "card", at: "2026-02-28", range: "2026-03-10..2026-03-12" }).map(
        (p) => p.label,
      ),
    ).toEqual(["2026-03", "2026-03/2", "2026-03/3", "2026-03/4"]);
  });
});

describe("the end of a cycle", () => {
  it("keeps periods whose nominal date is on or before until", () => {
    const labels = (lines: string) =>
      periods(ledger(cycleOf(lines)), { cycle: "card", at: "2027-12-31" }).map((p) => p.label);
    expect(labels("from 2026-01-25\nevery 1 month\nuntil 2026-03-25")).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
    ]);
    expect(labels("from 2026-01-25\nevery 1 month\nuntil 2026-03-24")).toEqual([
      "2026-01",
      "2026-02",
    ]);
  });
  it("ends at count or until, whichever comes first", () => {
    const labels = (lines: string) =>
      periods(ledger(cycleOf(lines)), { cycle: "card", at: "2027-12-31" }).map((p) => p.label);
    expect(labels("from 2026-01-25\nevery 1 month\ncount 5\nuntil 2026-03-31")).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
    ]);
    expect(labels("from 2026-01-25\nevery 1 month\ncount 2\nuntil 2026-12-31")).toEqual([
      "2026-01",
      "2026-02",
    ]);
  });
  it("counts periods across segments", () => {
    const h = ledger(
      cycleOf("from 2026-01-25\nevery 1 month\nfrom 2026-07-27\nevery 1 month\ncount 8"),
    );
    expect(listed(h, "2027-12-31").slice(6)).toEqual([
      "7 2026-07 2026-07-27 2026-07-27 planned",
      "8 2026-08 2026-08-27 2026-08-27 planned",
    ]);
  });
});

describe("overrides", () => {
  const at = "2026-12-31";
  const dates = (h: Ledger): string[] =>
    periods(h, { cycle: "card", at }).map((p) => `${p.label} ${p.date}`);
  it("select a period by number", () => {
    const h = ledger(card("        override n3 close 2026-03-27\n"));
    expect(codes(h)).toEqual([]);
    expect(dates(h).slice(1, 4)).toEqual([
      "2026-02 2026-02-25",
      "2026-03 2026-03-27",
      "2026-04 2026-04-25",
    ]);
  });
  it("select a range of labels or numbers, both ends included", () => {
    const h = ledger(
      `${card("        override 2026-04..2026-06 due +20 days\n        override n1..n2 due next-month 5\n")}${EARLY}`,
    );
    expect(codes(h)).toEqual([]);
    expect(
      ["2026-01", "2026-02", "2026-03", "2026-04", "2026-06", "2026-07"].map((l) =>
        dueOf(h, at, l),
      ),
    ).toEqual(["2026-02-05", "2026-03-05", "2026-04-10", "2026-05-15", "2026-07-15", "2026-08-10"]);
  });
  it("naming a period the cycle does not have are skipped as a whole", () => {
    const h = ledger(card("        count 12\n        override n10..n20 close 2026-10-27\n"));
    expect(codes(h)).toEqual(["cycle.unknown-period"]);
    expect(dates(h)[9]).toBe("2026-10 2026-10-25");
    const unknown = ledger(card("        override 2025-12 close 2025-12-26\n"));
    expect(codes(unknown)).toEqual(["cycle.unknown-period"]);
  });
  it("on the same periods: the later line wins", () => {
    const later = ledger(
      `${card("        override 2026-03..2026-05 due +5 days\n        override 2026-04 due +10 days\n")}${EARLY}`,
    );
    expect(["2026-03", "2026-04", "2026-05"].map((l) => dueOf(later, at, l))).toEqual([
      "2026-03-30",
      "2026-05-05",
      "2026-05-30",
    ]);
    const earlier = ledger(
      `${card("        override 2026-04 due +10 days\n        override 2026-03..2026-05 due +5 days\n")}${EARLY}`,
    );
    expect(dueOf(earlier, at, "2026-04")).toBe("2026-04-30");
  });
  it("set close and due on one period with two lines", () => {
    const h = ledger(
      `${card("        override 2026-03 close 2026-03-27\n        override 2026-03 due +3 days\n")}${EARLY}`,
    );
    expect(view(h, at, "2026-03")?.period?.date).toBe("2026-03-27");
    expect(dueOf(h, at, "2026-03")).toBe("2026-03-30");
  });
  it("with a close out of range are reported on the line and skipped", () => {
    for (const close of ["2026-04-26", "2026-02-24"]) {
      const h = ledger(card(`        override 2026-03 close ${close}\n`));
      expect(codes(h)).toEqual(["statement.close-out-of-range"]);
      expect(dates(h)[2]).toBe("2026-03 2026-03-25");
      const [d] = diagnostics(h, "statement.close-out-of-range");
      expect(mainText(h).slice(d?.span?.start).startsWith(`override 2026-03 close ${close}`)).toBe(
        true,
      );
    }
  });
  it("in range up to the next nominal closing date are used", () => {
    const h = ledger(card("        override 2026-03 close 2026-04-25\n"));
    expect(codes(h)).toEqual([]);
    expect(dates(h)[2]).toBe("2026-03 2026-04-25");
  });
  it("lose to an occurred closing transaction with another date, with a warning", () => {
    const h = ledger(`${card("        override 2026-10 close 2026-10-27\n")}
2026-10-26 %card/2026-10 "October statement"
`);
    expect(codes(h)).toEqual(["cycle.override-conflict"]);
    expect(diagnostics(h, "cycle.override-conflict")[0]?.severity).toBe("warning");
    expect(dates(h)[9]).toBe("2026-10 2026-10-26");
  });
  it("are no conflict with the same date, a planned or cancelled closing, or one out of range", () => {
    const override = card("        override 2026-10 close 2026-10-27\n");
    const same = ledger(`${override}\n2026-10-27 %card/2026-10 "October statement"\n`);
    expect(codes(same)).toEqual([]);
    expect(dates(same)[9]).toBe("2026-10 2026-10-27");
    for (const mark of ["!", "#"]) {
      const h = ledger(`${override}\n2026-10-26 ${mark} %card/2026-10 "October statement"\n`);
      expect(codes(h)).toEqual([]);
      expect(dates(h)[9]).toBe("2026-10 2026-10-27");
    }
    const outside = ledger(`${override}\n2026-12-01 %card/2026-10 "October statement"\n`);
    expect(codes(outside)).toEqual(["statement.close-out-of-range"]);
    expect(dates(outside)[9]).toBe("2026-10 2026-10-27");
  });
});

/** The text of the main module, as loaded. */
const mainText = (h: Ledger): string => h.data.get("main.hueke")?.text ?? "";

describe("due dates", () => {
  it("next-month takes a day of the month after the closing date's", () => {
    const h = ledger(`${cycleOf("from 2026-01-25\nevery 1 month\ndue next-month 31")}${EARLY}`);
    expect(codes(h)).toEqual([]);
    expect(["2026-01", "2026-02", "2026-03"].map((l) => dueOf(h, "2026-12-31", l))).toEqual([
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
    const december = ledger(`${cycleOf("from 2026-12-25\nevery 1 month\ndue next-month 5")}
2026-12-10 "Gift"
    Expenses:Other            100 NTD
    Liabilities:CreditCard   -100 NTD
`);
    expect(dueOf(december, "2026-12-31", "2026-12")).toBe("2027-01-05");
  });
  it("takes +0 days and one day", () => {
    for (const [due, date] of [
      ["+0 days", "2026-01-25"],
      ["+1 day", "2026-01-26"],
    ] as const) {
      const h = ledger(`${cycleOf(`from 2026-01-25\nevery 1 month\ndue ${due}`)}${EARLY}`);
      expect(codes(h)).toEqual([]);
      expect(dueOf(h, "2026-01-31", "2026-01")).toBe(date);
    }
  });
  it("follows the actual closing date", () => {
    const h = ledger(
      `${card()}${STATEMENT.replace("2026-10-25 %card/2026-10", "2026-10-27 %card/2026-10")}`,
    );
    expect(dueOf(h, "2026-11-30", "2026-10")).toBe("2026-11-12");
    expect(range(view(h, "2026-11-30", "2026-11"))).toBe("2026-10-27 .. 2026-11-25");
  });
  it("are absent without due, and such a statement is never overdue", () => {
    const h = ledger(`${cycleOf("from 2026-01-25\nevery 1 month")}${STATEMENT}`);
    expect(codes(h)).toEqual([]);
    const october = view(h, "2027-06-30", "2026-10");
    expect(october).not.toHaveProperty("due");
    expect(october?.overdue).toBe(false);
    expect(october?.progress?.settled).toBe(false);
    expect(views(h, "2027-06-30", { overdue: true })).toEqual([]);
  });
});

describe("closing transactions", () => {
  it("a planned or cancelled one defines the anchor but does not fulfil the period", () => {
    for (const mark of ["!", "#"]) {
      const h = ledger(`${card()}\n2026-10-25 ${mark} %card/2026-10 "October statement"\n`);
      expect(codes(h)).toEqual([]);
      expect(h.transactions.find((t) => t.description === "October statement")?.id).toBe(
        "card/2026-10",
      );
      const october = periods(h, { cycle: "card", at: "2026-11-30" })[9];
      expect(october?.realization).toBe("planned");
      expect(october).not.toHaveProperty("transaction");
    }
  });
  it("counts only up to at", () => {
    const h = ledger(`${card()}\n2026-10-27 %card/2026-10 "October statement"\n`);
    const october = (at: string) => periods(h, { cycle: "card", at })[9];
    expect(october("2026-10-26")).toMatchObject({ date: "2026-10-25", realization: "planned" });
    expect(october("2026-10-27")).toMatchObject({ date: "2026-10-27", realization: "fulfilled" });
  });
  it("written with a number takes the label as ID and the month of its nominal date as accounting time", () => {
    const h = ledger(`${card()}\n2026-10-25 %card/n10 "October statement"\n`);
    expect(codes(h)).toEqual([]);
    const closing = h.transactions.find((t) => t.description === "October statement");
    expect(closing?.id).toBe("card/2026-10");
    expect(closing?.accounting.literal).toBe("2026-10");
    expect(descriptionsOf(h, "card/2026-10")).toEqual(["October statement"]);
    expect(periods(h, { cycle: "card", at: "2026-11-30" })[9]).toMatchObject({
      realization: "fulfilled",
      transaction: "card/2026-10",
    });
  });
  it("written with a number keeps its Raw record as written", () => {
    const h = ledger(
      `${card()}\n2026-10-25 %card/n10 "October statement"\n\n2026-11-05 "Payment" #statement:card/n10\n`,
    );
    const raw = (h.data.get("main.hueke")?.items ?? []).filter(
      (i): i is TransactionData => i.kind === "transaction",
    );
    expect(raw.map((i) => i.anchor?.period)).toEqual(["n10", undefined]);
    const [closing, payment] = h.transactions;
    expect(closing?.origin?.anchor?.period).toBe("n10");
    expect(payment?.origin?.tags[0]?.ref.period).toBe("n10");
  });
  it("of a quarterly cycle take the month of its nominal date as accounting time", () => {
    for (const anchor of ["%card/2026-10", "%card/n4"]) {
      const h = ledger(
        `${cycleOf("from 2026-01-25\nevery 1 quarter")}\n2026-10-25 ${anchor} "Q4 statement"\n`,
      );
      expect(codes(h)).toEqual([]);
      const closing = h.transactions.find((t) => t.description === "Q4 statement");
      expect(closing?.id).toBe("card/2026-10");
      expect(closing?.accounting).toMatchObject({ literal: "2026-10", precision: "month" });
      expect(periods(h, { cycle: "card", at: "2026-12-31" })[3]).toMatchObject({
        realization: "fulfilled",
        transaction: "card/2026-10",
      });
    }
  });
  it("by label and by number are one period: a duplicate", () => {
    const h = ledger(
      `${card()}\n2026-10-25 %card/2026-10 "October"\n\n2026-10-25 %card/n10 "Again"\n`,
    );
    expect(codes(h)).toEqual(["anchor.duplicate"]);
  });
  it("of an incomplete cycle name an unknown period, not reserved syntax", () => {
    const h = ledger(`${cycleOf("due +16 days")}\n2026-10-25 %card/2026-10 "October statement"\n`);
    expect(codes(h)).toEqual(["cycle.incomplete", "cycle.unknown-period"]);
    expect(h.transactions.map((t) => t.description)).toEqual(["October statement"]);
    const segment = ledger(
      `${card("        from 2026-07-27\n")}\n2026-10-25 %card/2026-10 "October statement"\n`,
    );
    expect(codes(segment)).toEqual(["cycle.incomplete", "cycle.unknown-period"]);
    expect(segment.transactions).toHaveLength(1);
  });
  it("dated before the previous period's actual closing date are out of range", () => {
    const h = ledger(`${card()}\n2026-09-24 %card/2026-10 "October statement"\n`);
    expect(codes(h)).toEqual(["statement.close-out-of-range"]);
    expect(periods(h, { cycle: "card", at: "2026-11-30" })[9]).toMatchObject({
      date: "2026-10-25",
      realization: "fulfilled",
      transaction: "card/2026-10",
    });
    const onPrevious = ledger(`${card()}\n2026-09-25 %card/2026-10 "October statement"\n`);
    expect(codes(onPrevious)).toEqual([]);
    expect(periods(onPrevious, { cycle: "card", at: "2026-11-30" })[9]?.date).toBe("2026-09-25");
  });
  it("in an included module close a billing cycle the root declares", () => {
    const h = modules({
      "main.hueke": `${SHARED}${card()}include 2026.hueke\n`,
      "2026.hueke": '2026-10-27 %card/2026-10 "October statement"\n',
    });
    expect(codes(h)).toEqual([]);
    expect(periods(h, { cycle: "card", at: "2026-11-30" })[9]).toMatchObject({
      date: "2026-10-27",
      realization: "fulfilled",
    });
  });
  it("of a billing cycle declared where declarations do not take effect stay reserved", () => {
    const h = modules({
      "main.hueke": `${SHARED}include accounts.hueke\n\n2026-10-25 %card/2026-10 "October statement"\n`,
      "accounts.hueke": card(),
    });
    expect(codes(h).sort()).toEqual(["module.ignored-declaration", "syntax.unsupported"]);
    expect(h.transactions).toEqual([]);
  });
  it("on an anchor that is not a billing cycle's stay reserved", () => {
    const h = ledger(
      `account Assets:Wallet %wallet\n\n2026-10-25 %wallet/2026-10 "Wallet"\n\n${card()}`,
    );
    expect(codes(h)).toEqual(["syntax.unsupported"]);
    expect(h.transactions).toEqual([]);
  });
});

const descriptionsOf = (h: Ledger, id: string): (string | undefined)[] =>
  [...query(h).ids(id)].map((t) => t.description);

describe("paying a given statement", () => {
  const CLOSED = `${card()}${STATEMENT.replace(
    `2026-11-05 * "Card payment"\n    Liabilities:CreditCard    2000 NTD\n    Bank:Checking            -2000 NTD\n`,
    "",
  )}`;
  const payment = (header: string, posting: string) => `${CLOSED}
2026-11-05 * "Card payment"${header}
    Liabilities:CreditCard    2000 NTD${posting}
    Bank:Checking            -2000 NTD
`;
  it("a tag on a posting counts as one on the transaction", () => {
    const onHeader = ledger(payment(" #statement:card/2026-11", ""));
    const onPosting = ledger(payment("", "  #statement:card/2026-11"));
    expect(codes(onPosting)).toEqual([]);
    for (const h of [onHeader, onPosting])
      expect(statusOf(h, "2026-11-12", "2026-10")).toBe(
        "2026-10 NTD fulfilled 3200/0/3200 open overdue",
      );
  });
  it("a tag on a transaction is a tag of each posting, anchored to the closing transaction", () => {
    const h = ledger(payment(" #statement:card/2026-10", ""));
    const t = h.transactions.find((x) => x.description === "Card payment");
    expect(t?.postings).toHaveLength(2);
    for (const p of t?.postings ?? [])
      expect(p.tags).toContainEqual({
        scope: "statement",
        ref: { name: "card", period: "2026-10" },
        target: "card/2026-10",
      });
  });
  it("a tag keeps its period as written, and targets the period's ID", () => {
    const h = ledger(payment(" #statement:card/n10", ""));
    expect(codes(h)).toEqual([]);
    const [t] = h.transactions.filter((x) => x.description === "Card payment");
    expect(t?.tags).toStrictEqual([
      { scope: "statement", ref: { name: "card", period: "n10" }, target: "card/2026-10" },
    ]);
  });
  it("a tag written with a number counts as one with the label", () => {
    const h = ledger(payment(" #statement:card/n11", ""));
    expect(codes(h)).toEqual([]);
    expect(statusOf(h, "2026-11-12", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/0/3200 open overdue",
    );
  });
  it("a tag naming a statement with no closing transaction yet is plain", () => {
    const h = ledger(payment(" #statement:card/2026-11", ""));
    const [t] = h.transactions.filter((x) => x.description === "Card payment");
    expect(t?.tags).toStrictEqual([
      { scope: "statement", ref: { name: "card", period: "2026-11" } },
    ]);
  });
  it.each([
    ["an anchor that is not a billing cycle's", "#statement:wallet/2026-10"],
    ["an anchor no record defines", "#statement:nothing/2026-10"],
    ["no period", "#statement:card"],
  ])("a tag naming %s is a wrong target, skipped", (_, tag) => {
    for (const [header, posting] of [
      [` ${tag}`, ""],
      ["", `  ${tag}`],
    ] as const) {
      const h = ledger(`account Assets:Wallet %wallet\n${payment(header, posting)}`);
      expect(codes(h)).toEqual(["tag.wrong-target"]);
      const [t] = h.transactions.filter((x) => x.description === "Card payment");
      expect(t?.postings.flatMap((p) => p.tags)).toEqual([]);
      const [d] = diagnostics(h, "tag.wrong-target");
      expect(d?.span).toEqual(posting === "" ? t?.span : t?.postings[0]?.span);
    }
  });
  it("a tag naming a period the cycle does not have is skipped", () => {
    {
      const h = ledger(payment(" #statement:card/2025-12", ""));
      expect(codes(h)).toEqual(["cycle.unknown-period"]);
      const [t] = h.transactions.filter((x) => x.description === "Card payment");
      expect(t?.postings.flatMap((p) => p.tags)).toEqual([]);
      expect(statusOf(h, "2026-11-12", "2026-10")).toBe(
        "2026-10 NTD fulfilled 3200/2000/1200 open overdue",
      );
    }
    const posting = ledger(
      `${card("        count 12\n")}${STATEMENT.replace(
        "    Liabilities:CreditCard    2000 NTD\n",
        "    Liabilities:CreditCard    2000 NTD  #statement:card/n13\n",
      )}`,
    );
    expect(codes(posting)).toEqual(["cycle.unknown-period"]);
    const [d] = diagnostics(posting, "cycle.unknown-period");
    const [t] = posting.transactions.filter((x) => x.description === "Card payment");
    expect(d?.span).toEqual(t?.postings[0]?.span);
  });
  it("a tag on an incomplete cycle names an unknown period", () => {
    const h = ledger(`${cycleOf("due +16 days")}
2026-11-05 * "Card payment" #statement:card/2026-10
    Liabilities:CreditCard    2000 NTD
    Bank:Checking            -2000 NTD
`);
    expect(codes(h)).toEqual(["cycle.incomplete", "cycle.unknown-period"]);
    expect(h.transactions).toHaveLength(1);
  });
  it("a payment made before the named statement closes counts for no statement", () => {
    const h = ledger(
      `${card()}${STATEMENT.replace(
        `2026-11-05 * "Card payment"\n`,
        `2026-11-05 * "Card payment" #statement:card/2026-12\n`,
      )}`,
    );
    expect(statusOf(h, "2026-11-30", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/0/3200 open overdue",
    );
    expect(statusOf(h, "2026-11-30", "2026-11")).toBe("2026-11 NTD planned 2000/0/2000 open -");
  });
});

describe("statement amounts", () => {
  it("count the postings of sub-accounts", () => {
    const h = ledger(`${card()}
2026-10-03 "Bookstore"
    Expenses:Other                      500 NTD
    Liabilities:CreditCard:Supplement  -500 NTD

2026-10-12 "Supermarket"
    Expenses:Groceries                  700 NTD
    Liabilities:CreditCard             -700 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(statusOf(h, "2026-10-31", "2026-10")).toBe("2026-10 NTD planned 1200/0/1200 open -");
    expect(() => periods(h, { cycle: "Supplement", at: "2026-10-31" })).toThrow();
    expect(
      reconcile(h, { account: `${ACCOUNT}:Supplement`, at: "2026-10-31" })[0],
    ).not.toHaveProperty("period");
  });
  it("are 0 when the balance is zero or above", () => {
    const h = ledger(`${card()}
2026-10-03 "Refund"
    Liabilities:CreditCard    300 NTD
    Expenses:Other           -300 NTD
`);
    expect(statusOf(h, "2026-10-31", "2026-10")).toBe("2026-10 NTD planned 0/0/0 settled -");
  });
  it("are one statement per commodity, never converted", () => {
    const h = ledger(`${card()}
2026-10-03 "Bookstore"
    Expenses:Other            500 NTD
    Liabilities:CreditCard   -500 NTD

2026-10-12 "Online shop"
    Expenses:Other            20.00 USD
    Liabilities:CreditCard   -20.00 USD

2026-11-02 "Payment"
    Liabilities:CreditCard    20.00 USD
    Bank:Checking            -20.00 USD
`);
    expect(codes(h)).toEqual([]);
    expect(views(h, "2026-11-30", { statement: "2026-10" }).map(status)).toEqual([
      "2026-10 NTD planned 500/0/500 open overdue",
      "2026-10 USD planned 20/20/0 settled -",
    ]);
  });
  it("are checked by a padded Balance at the closing date, and not by one on another day", () => {
    const padded = ledger(
      `${card()}${STATEMENT.replace(
        "2026-10-25 balance Liabilities:CreditCard -3200 NTD",
        "2026-10-25 balance Liabilities:CreditCard -3300 NTD pad -> Expenses:Other",
      )}`,
    );
    expect(view(padded, "2026-11-12", "2026-10")?.checked).toBe(true);
    const other = ledger(
      `${card()}${STATEMENT.replace(
        "2026-10-25 balance Liabilities:CreditCard -3200 NTD",
        "2026-10-24 balance Liabilities:CreditCard -3200 NTD",
      )}`,
    );
    expect(view(other, "2026-11-12", "2026-10")?.checked).toBe(false);
    const wrong = ledger(
      `${card()}${STATEMENT.replace("-3200 NTD\n\n2026-11-05", "-3000 NTD\n\n2026-11-05")}`,
    );
    expect(codes(wrong)).toEqual(["balance.mismatch"]);
    expect(view(wrong, "2026-11-12", "2026-10")?.checked).toBe(false);
  });
  it("hold fees recorded on the closing transaction, and are checked at the actual closing date", () => {
    const h = ledger(
      `${card()}${STATEMENT.replace(
        `2026-10-25 %card/2026-10 "October statement"\n    ;; document: statements/card-2026-10.pdf\n\n2026-10-25 balance Liabilities:CreditCard -3200 NTD`,
        `2026-10-27 %card/2026-10 "October statement"\n    Expenses:Fees             100 NTD\n    Liabilities:CreditCard   -100 NTD\n\n2026-10-27 balance Liabilities:CreditCard -3300 NTD`,
      )}`,
    );
    expect(codes(h)).toEqual([]);
    const october = view(h, "2026-11-13", "2026-10");
    expect(october && status(october)).toBe("2026-10 NTD fulfilled 3300/2000/1300 open overdue");
    expect(view(h, "2026-11-12", "2026-10")?.overdue).toBe(false);
    expect(october?.checked).toBe(true);
    expect(october?.due).toBe("2026-11-12");
    expect(range(october)).toBe("2026-09-25 .. 2026-10-27");
  });
  it("of the period not closed yet count only postings up to at, in the whole range", () => {
    const h = ledger(`${card()}${STATEMENT}
2026-10-22 "Late purchase"
    Expenses:Other            100 NTD
    Liabilities:CreditCard   -100 NTD
`);
    const october = view(h, "2026-10-20", "2026-10");
    expect(range(october)).toBe("2026-09-25 .. 2026-10-25");
    expect(october?.postings).toHaveLength(2);
    expect(october?.closing).toEqual({ value: "-3200", commodity: "NTD" });
  });
  it("have a view in a commodity only once the account has something in it", () => {
    const h = ledger(`${card()}${STATEMENT}
2026-11-12 "Online shop"
    Expenses:Other            20.00 USD
    Liabilities:CreditCard   -20.00 USD
`);
    expect(views(h, "2026-11-25").map((v) => `${v.period?.label ?? ""} ${v.commodity}`)).toEqual([
      "2026-10 NTD",
      "2026-11 NTD",
      "2026-11 USD",
    ]);
  });
  it("count only occurred postings", () => {
    const h = ledger(`${card()}${STATEMENT}
2026-10-20 ! "Planned purchase"
    Expenses:Other            900 NTD
    Liabilities:CreditCard   -900 NTD
`);
    expect(statusOf(h, "2026-11-05", "2026-10")).toBe(
      "2026-10 NTD fulfilled 3200/2000/1200 open -",
    );
  });
});

describe("errors the API throws", () => {
  const h = ledger(`${card()}${STATEMENT}`);
  it("periods: an unknown cycle, a bad at, a time of day, before init", () => {
    expect(() => periods(h, { cycle: "nothing", at: "2026-11-30" })).toThrow();
    expect(() => periods(h, { cycle: "card", at: "2026-13" })).toThrow(/parse\.invalid-time/);
    expect(() => periods(h, { cycle: "card", at: "2026-11-30T12:00" })).toThrow(
      /query\.time-of-day/,
    );
    expect(() =>
      periods(h, { cycle: "card", at: "2026-11-30", range: "2026-11-30T12:00" }),
    ).toThrow(/query\.time-of-day/);
    expect(() => periods(new Hueke(), { cycle: "card", at: "2026-11-30" })).toThrow();
  });
  it("periods: an anchor with no cycle", () => {
    const plain = ledger(`account Assets:Wallet %wallet\n${card()}`);
    expect(() => periods(plain, { cycle: "wallet", at: "2026-11-30" })).toThrow();
  });
  it("periodRange: an unknown period, a bad at, a time of day, before init", () => {
    for (const anchor of ["card/2025-12", "card/n0", "card", "nothing/2026-10", "card/2026-10-25"])
      expect(() => periodRange(h, { anchor, at: "2026-11-30" })).toThrow();
    expect(() => periodRange(h, { anchor: "card/2026-10", at: "2026-13" })).toThrow(
      /parse\.invalid-time/,
    );
    expect(() => periodRange(h, { anchor: "card/2026-10", at: "2026-11-30T12:00" })).toThrow(
      /query\.time-of-day/,
    );
    expect(() => periodRange(new Hueke(), { anchor: "card/2026-10", at: "2026-11-30" })).toThrow();
  });
  it("periodRange: a cycle that ends", () => {
    const ends = ledger(card("        count 12\n"));
    expect(() => periodRange(ends, { anchor: "card/n13", at: "2027-06-30" })).toThrow();
    expect(periodRange(ends, { anchor: "card/n12", at: "2027-06-30" }).until).toBe("2026-12-25");
  });
  it("reconcile: statement or overdue on an account without a billing cycle, a time of day", () => {
    expect(() =>
      reconcile(h, { account: "Bank:Checking", at: "2026-11-30", statement: "2026-10" }),
    ).toThrow();
    expect(() =>
      reconcile(h, { account: "Bank:Checking", at: "2026-11-30", overdue: true }),
    ).toThrow();
    expect(reconcile(h, { account: "Bank:Checking", at: "2026-11-30" })).toHaveLength(1);
    expect(() => views(h, "2026-11-30T12:00")).toThrow(/query\.time-of-day/);
  });
  it("check reports nothing for the statement example", () => {
    expect(check(h)).toEqual([]);
  });
});

describe("more overrides and due dates", () => {
  const at = "2026-12-31";
  it("an override line out of range leaves the earlier line in effect", () => {
    const text = card(
      "        override 2026-10 close 2026-10-27\n        override 2026-10 close 2026-12-30\n",
    );
    const h = ledger(text);
    expect(codes(h)).toEqual(["statement.close-out-of-range"]);
    const [d] = diagnostics(h, "statement.close-out-of-range");
    expect(mainText(h).slice(d?.span?.start).startsWith("override 2026-10 close 2026-12-30")).toBe(
      true,
    );
    expect(periods(h, { cycle: "card", at })[9]?.date).toBe("2026-10-27");
  });
  it("an override due takes precedence over the cycle's due", () => {
    const h = ledger(`${card("        override 2026-03 due next-month 1\n")}${EARLY}`);
    expect(codes(h)).toEqual([]);
    expect(["2026-02", "2026-03", "2026-04"].map((l) => dueOf(h, at, l))).toEqual([
      "2026-03-13",
      "2026-04-01",
      "2026-05-11",
    ]);
  });
  it("an override due on a cycle without due gives only those periods a due date", () => {
    const h = ledger(
      `${cycleOf("from 2026-01-25\nevery 1 month\noverride 2026-03 due +5 days")}${EARLY}`,
    );
    expect(codes(h)).toEqual([]);
    expect(dueOf(h, at, "2026-03")).toBe("2026-03-30");
    expect(view(h, at, "2026-02")).not.toHaveProperty("due");
    expect(view(h, at, "2026-03")?.overdue).toBe(true);
    expect(view(h, at, "2026-04")?.overdue).toBe(false);
  });
  it("a range whose end comes before its start names an unknown period", () => {
    const h = ledger(card("        override n3..n1 close 2026-03-27\n"));
    expect(codes(h)).toEqual(["cycle.unknown-period"]);
    expect(periods(h, { cycle: "card", at })[2]?.date).toBe("2026-03-25");
    const labels = ledger(card("        override 2026-03..2026-01 due +1 day\n"));
    expect(codes(labels)).toEqual(["cycle.unknown-period"]);
  });
});

describe("settling within the tolerance", () => {
  const USD_CARD = `account ${ACCOUNT} %card
    primary USD
    statement
        from 2026-01-25
        every 1 month
        due +16 days

2026-10-03 "Online shop"
    Expenses:Other            100.00 USD
    Liabilities:CreditCard   -100.00 USD
`;
  const paid = (amount: string) =>
    ledger(`${USD_CARD}
2026-11-05 "Payment"
    Liabilities:CreditCard    ${amount} USD
    Bank:Checking            -${amount} USD
`);
  it("is not settled with 0.4 left at precision 2", () => {
    const v = paid("99.60");
    const october = views(v, "2026-11-30", { statement: "2026-10" })[0];
    expect(october?.progress?.remaining.value).toBe("0.4");
    expect(october?.progress?.settled).toBe(false);
    expect(october?.overdue).toBe(true);
  });
  it("is settled with 0.004 left at precision 2", () => {
    const october = views(paid("99.996"), "2026-11-30", { statement: "2026-10" })[0];
    expect(october?.progress?.remaining.value).toBe("0.004");
    expect(october?.progress?.settled).toBe(true);
    expect(october?.overdue).toBe(false);
  });
  it("is settled with 0.4 left at precision 0, and not with 0.6", () => {
    const at = (amount: string) =>
      ledger(`${card()}
2026-10-03 "Bookstore"
    Expenses:Other            500 NTD
    Liabilities:CreditCard   -500 NTD

2026-11-05 "Payment"
    Liabilities:CreditCard    ${amount} NTD
    Bank:Checking            -${amount} NTD
`);
    expect(view(at("499.6"), "2026-11-30", "2026-10")?.progress?.settled).toBe(true);
    expect(view(at("499.4"), "2026-11-30", "2026-10")?.progress?.settled).toBe(false);
  });
});

describe("choosing statements and periods", () => {
  const h = ledger(`${card()}${STATEMENT}`);
  it("reconcile keeps a statement named by number, and none for a label the cycle lacks", () => {
    expect(views(h, "2026-11-30", { statement: "n10" }).map(status)).toEqual([
      "2026-10 NTD fulfilled 3200/2000/1200 open overdue",
    ]);
    expect(views(h, "2026-11-30", { statement: "2025-12" })).toEqual([]);
    expect(views(h, "2026-11-30", { statement: "2026-10-25" })).toEqual([]);
  });
  it("periods with a range past at lists those periods, judged at at", () => {
    expect(listed(h, "2026-11-30", "2027-01..2027-02")).toEqual([
      "13 2027-01 2027-01-25 2027-01-25 planned",
      "14 2027-02 2027-02-25 2027-02-25 planned",
    ]);
    expect(listed(h, "2026-10-20", "2026-10..2026-11")).toEqual([
      "10 2026-10 2026-10-25 2026-10-25 planned",
      "11 2026-11 2026-11-25 2026-11-25 planned",
    ]);
  });
});

describe("the end of every cycle", () => {
  it("a period past 9998-12-31 names no period, and is found quickly", () => {
    const daily = cycleOf("from 2026-01-01\nevery 1 day");
    const start = Date.now();
    const h = ledger(`${daily}
2026-10-25 %card/n3000000 "Far"

2026-10-26 "Payment" #statement:card/n3000000
    Liabilities:CreditCard    100 NTD
    Bank:Checking            -100 NTD
`);
    expect(codes(h)).toEqual(["cycle.unknown-period", "cycle.unknown-period"]);
    expect(h.transactions).toHaveLength(2);
    expect(() => periodRange(h, { anchor: "card/n3000000", at: "2026-12-31" })).toThrow();
    expect(Date.now() - start).toBeLessThan(2000);
  });
  it("the last period of a daily cycle is 9998-12-31", () => {
    const h = ledger(cycleOf("from 9998-12-30\nevery 1 day"));
    expect(periodRange(h, { anchor: "card/9998-12/2", at: "2026-12-31" })).toStrictEqual({
      axis: "effective",
      after: "9998-12-30",
      until: "9998-12-31",
    });
    expect(() => periodRange(h, { anchor: "card/n3", at: "2026-12-31" })).toThrow();
  });
  it("a label in the year 9999 names no period", () => {
    const h = ledger(
      `${cycleOf("from 2026-01-01\nevery 1 day")}\n2026-10-25 %card/9999-12 "Far"\n`,
    );
    expect(codes(h)).toEqual(["cycle.unknown-period"]);
  });
});

describe("a duplicate declaration", () => {
  it("that writes statement declares no billing cycle", () => {
    const h = ledger(
      `account ${ACCOUNT}\n    primary NTD\n\n${cycleOf("from 2026-01-25\nevery 1 month")}\n` +
        '2026-10-25 %card/2026-10 "October statement"\n',
    );
    expect(codes(h)).toEqual(["syntax.unsupported", "declaration.duplicate"]);
    expect(h.accounts.find((a) => a.id === ACCOUNT)).not.toHaveProperty("statement");
  });
});

describe("a scoped statement tag", () => {
  // Only a shared tag names a module: in a statement tag, the colon is part of the anchor's name.
  it("is an invalid anchor name, and its block is not loaded", () => {
    const h = ledger(`${card()}
2026-11-05 "Payment" #statement:shared:card/2026-10
    Liabilities:CreditCard    100 NTD
    Bank:Checking            -100 NTD
`);
    expect(codes(h)).toEqual(["anchor.invalid-name"]);
    expect(h.transactions).toEqual([]);
  });
});

describe("a segment the end of the cycle cuts off", () => {
  it("is an empty segment", () => {
    const h = ledger(
      cycleOf("from 2026-01-25\nevery 1 month\nfrom 2026-07-27\nevery 1 month\nuntil 2026-06-30"),
    );
    expect(codes(h)).toEqual(["cycle.empty-segment"]);
    expect(listed(h, "2027-12-31").map((p) => p.split(" ")[1])).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
    ]);
    const counted = ledger(
      cycleOf("from 2026-01-25\nevery 1 month\nfrom 2026-07-27\nevery 1 month\ncount 6"),
    );
    expect(codes(counted)).toEqual(["cycle.empty-segment"]);
  });
});

describe("several periods in one month", () => {
  // Periods: 2026-01-25, 2026-02-25, then 2026-03-04, 03-11, 03-18, 03-25, 2026-04-01, 04-08.
  const WEEKLY = "from 2026-01-25\nevery 1 month\nfrom 2026-03-04\nevery 1 week";
  const spent = (date: string, amount: number) =>
    `\n${date} "Purchase"\n    Expenses:Other  ${String(amount)} NTD\n    ${ACCOUNT}  -${String(amount)} NTD\n`;

  it("are closed by transactions naming their place in the month", () => {
    const h = ledger(`${cycleOf(WEEKLY)}
2026-03-04 %card/2026-03/1 "First"
    Expenses:Fees             30 NTD
    Liabilities:CreditCard   -30 NTD

2026-03-12 %card/2026-03/2 "Second"
`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions.map((t) => [t.id, t.accounting.literal])).toEqual([
      ["card/2026-03", "2026-03"],
      ["card/2026-03/2", "2026-03"],
    ]);
    const list = periods(h, { cycle: "card", at: "2026-03-18" });
    expect(list.map((p) => `${brief(p)} ${p.transaction ?? "-"}`).slice(2)).toEqual([
      "3 2026-03 2026-03-04 2026-03-04 fulfilled card/2026-03",
      "4 2026-03/2 2026-03-11 2026-03-12 fulfilled card/2026-03/2",
      "5 2026-03/3 2026-03-18 2026-03-18 planned -",
    ]);
    // The first closing's second posting and the second closing have IDs of their own.
    expect(h.transactions[0]?.postings.map((p) => p.id)).toEqual([
      "card/2026-03.1",
      "card/2026-03.2",
    ]);
    expect(descriptionsOf(h, "card/2026-03.2")).toEqual(["First"]);
    expect(descriptionsOf(h, "card/2026-03/2")).toEqual(["Second"]);
  });
  it("are one period by place, by the month alone and by number: a duplicate", () => {
    for (const [a, b] of [
      ["2026-03", "2026-03/1"],
      ["2026-03/2", "n4"],
    ] as const) {
      const h = ledger(
        `${cycleOf(WEEKLY)}\n2026-03-11 %card/${a} "One"\n\n2026-03-11 %card/${b} "Two"\n`,
      );
      expect(codes(h)).toEqual(["anchor.duplicate"]);
    }
  });
  it("past the last one of the month name no period", () => {
    const h = ledger(
      `${cycleOf(WEEKLY)}\n2026-02-25 %card/2026-02/2 "February"\n\n2026-03-25 %card/2026-03/5 "March"\n`,
    );
    expect(codes(h)).toEqual(["cycle.unknown-period", "cycle.unknown-period"]);
    expect(h.transactions).toHaveLength(2);
  });
  it("take the month, without the place, over an accounting time written", () => {
    const h = ledger(`${cycleOf(WEEKLY)}\n2026-03-11=2026-04 %card/2026-03/2 "Second"\n`);
    expect(codes(h)).toEqual(["cycle.period-accounting-time"]);
    expect(diagnostics(h, "cycle.period-accounting-time")[0]?.message).toContain(
      "its accounting time is 2026-03, not 2026-04",
    );
    expect(h.transactions[0]?.accounting.literal).toBe("2026-03");
  });
  it("are paid with a statement tag naming the place", () => {
    const h = ledger(`${cycleOf(WEEKLY)}${spent("2026-03-02", 500)}
2026-03-11 %card/2026-03/2 "Second"

2026-03-13 "Payment" #statement:card/2026-03/2
    Liabilities:CreditCard    200 NTD
    Bank:Checking            -200 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions.at(-1)?.tags).toStrictEqual([
      { scope: "statement", ref: { name: "card", period: "2026-03/2" }, target: "card/2026-03/2" },
    ]);
    expect(views(h, "2026-03-17").map(status)).toEqual([
      "2026-03 NTD planned 500/0/500 open -",
      "2026-03/2 NTD fulfilled 500/200/300 open -",
      "2026-03/3 NTD planned - - -",
    ]);
  });
  it("are selected by overrides, a range ending with the one period its label names", () => {
    const h = ledger(
      `${cycleOf(
        `${WEEKLY}\noverride 2026-03/2 close 2026-03-12\noverride 2026-03/2..2026-03/4 due +3 days\noverride 2026-04..2026-04 due +1 day`,
      )}${EARLY}`,
    );
    expect(codes(h)).toEqual([]);
    expect(
      views(h, "2026-04-08")
        .slice(2)
        .map((v) => `${v.period?.label ?? ""} ${v.period?.date ?? ""} ${v.due ?? "-"}`),
    ).toEqual([
      "2026-03 2026-03-04 -",
      "2026-03/2 2026-03-12 2026-03-15",
      "2026-03/3 2026-03-18 2026-03-21",
      "2026-03/4 2026-03-25 2026-03-28",
      "2026-04 2026-04-01 2026-04-02",
      "2026-04/2 2026-04-08 -",
    ]);
  });
  it("have ranges and views named by place", () => {
    const h = ledger(`${cycleOf(WEEKLY)}${EARLY}`);
    const at = "2026-03-31";
    expect(periodRange(h, { anchor: "card/2026-03/2", at })).toStrictEqual({
      axis: "effective",
      after: "2026-03-04",
      until: "2026-03-11",
    });
    const first = { axis: "effective", after: "2026-02-25", until: "2026-03-04" };
    for (const anchor of ["card/2026-03", "card/2026-03/1", "card/n3"])
      expect(periodRange(h, { anchor, at })).toStrictEqual(first);
    const chosen = (statement: string) => views(h, at, { statement }).map((v) => v.period?.label);
    expect(chosen("2026-03/2")).toEqual(["2026-03/2"]);
    expect(chosen("2026-03/1")).toEqual(["2026-03"]);
    expect(chosen("2026-03/5")).toEqual([]);
  });
  it("divide the postings between them without a gap when the unit changes", () => {
    const h = ledger(
      `${cycleOf(WEEKLY)}${spent("2026-02-20", 100)}${spent("2026-02-26", 200)}${spent("2026-03-04", 300)}${spent("2026-03-05", 400)}${spent("2026-03-11", 500)}${spent("2026-03-20", 600)}`,
    );
    const list = views(h, "2026-03-31");
    expect(
      list.map((v) => `${v.period?.label ?? ""} ${range(v)} ${v.opening.value} ${v.closing.value}`),
    ).toEqual([
      "2026-02 2026-01-25 .. 2026-02-25 0 -100",
      "2026-03 2026-02-25 .. 2026-03-04 -100 -600",
      "2026-03/2 2026-03-04 .. 2026-03-11 -600 -1500",
      "2026-03/3 2026-03-11 .. 2026-03-18 -1500 -1500",
      "2026-03/4 2026-03-18 .. 2026-03-25 -1500 -2100",
      "2026-04 2026-03-25 .. 2026-04-01 -2100 -2100",
    ]);
    const own = query(h).accounts(ACCOUNT).postings();
    expect(list.flatMap((v) => v.postings)).toEqual(own.map((p) => p.id));
    const amounts = new Map(own.map((p) => [p.id, p.amount.value]));
    for (const v of list)
      expect(sumValues([v.opening.value, ...v.postings.map((id) => amounts.get(id) ?? "0")])).toBe(
        v.closing.value,
      );
  });
});
