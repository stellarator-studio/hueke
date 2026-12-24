// docs/core/installments.md, and docs/dsl/records.md, "Installments"
import { describe, expect, it } from "vitest";
import {
  addTransaction,
  Hueke,
  installments,
  parse,
  periodRange,
  periods,
  plannedTransactions,
  query,
  replaceTransaction,
  serialize,
} from "../../srcs/index.js";
import type {
  Hueke as Ledger,
  InstallmentProgress,
  Period,
  PlannedTransaction,
  Transaction,
  TransactionData,
} from "../../srcs/index.js";
import { balanceOf, codes, descriptions, diagnostics, ledger, modules, SHARED } from "./ledger.js";

const indented = (lines: readonly string[]): string => lines.map((l) => `    ${l}\n`).join("");

/** A card that closes on the 25th, with more lines under its statement. */
const card = (extra: readonly string[] = []): string =>
  `account Liabilities:CreditCard %card\n    statement\n${indented(
    ["from 2026-01-25", "every 1 month", ...extra].map((l) => `    ${l}`),
  )}\n`;

const TEMPLATE = ["Liabilities:Installments  amount", "Liabilities:CreditCard"];
const ZERO_RATE = ["principal 36000 NTD", "count 12", "method zero-rate"];

/** A phone in 12 periods on the card, with more properties and its template lines. */
const phone = (
  extra: readonly string[] = [],
  template: readonly string[] = TEMPLATE,
  header = '%phone "Phone"',
): string =>
  `installment ${header}\n${indented([...ZERO_RATE, "follows card", ...extra, ...template])}\n`;

/** The purchase, by its date, the tags of its header and what follows its posting on the debt. */
const bought = (
  date = "2026-10-12",
  header = "",
  posting = "#installment:phone",
  value = "36000",
) =>
  `${date} "Phone, 12 installments" ${header}
    Assets:Equipment             ${value} NTD
    Liabilities:Installments    -${value} NTD  ${posting}\n\n`;

/** A transaction that repays the debt from the card. */
const repaid = (header: string, value = "3000"): string =>
  `${header}\n    Liabilities:Installments   ${value} NTD\n    Liabilities:CreditCard    -${value} NTD\n\n`;

const FIRST = repaid('2026-10-25 * %phone/n1 "Phone, period 1"');
const EXAMPLE = `${card()}${bought()}${phone()}${FIRST}`;
const AT = "2026-10-25";

const LOAN_TEMPLATE = ["Liabilities:Loan  amount", "Expenses:Interest  interest", "Bank:Checking"];
const LOAN_TERMS = ["principal 12000 NTD", "count 12", "method amortized", "rate 12%"];
const MONTHLY = ["from 2026-11-05", "every 1 month"];

/** A loan with its own cycle: its terms, more properties, and its template lines. */
const loan = (
  extra: readonly string[] = [],
  terms: readonly string[] = LOAN_TERMS,
  template: readonly string[] = LOAN_TEMPLATE,
  header = '%loan "Loan"',
): string => `installment ${header}\n${indented([...terms, ...MONTHLY, ...extra, ...template])}\n`;

const zeroRate = (principal: string, count: number, extra: readonly string[] = []): string =>
  loan(
    extra,
    [`principal ${principal}`, `count ${String(count)}`, "method zero-rate"],
    ["Liabilities:Loan  amount", "Bank:Checking"],
  );

const amortized = (principal: string, count: number, rate: string, extra: readonly string[] = []) =>
  loan(extra, [
    `principal ${principal}`,
    `count ${String(count)}`,
    "method amortized",
    `rate ${rate}`,
  ]);

/** The principal, interest or fee of every period, separated by spaces. */
const figures = (h: Ledger, key: "amount" | "interest" | "fee" = "amount", plan = 0): string =>
  (h.installments[plan]?.periods ?? []).map((p) => p[key].value).join(" ");

const total = (text: string): number => text.split(" ").reduce((sum, x) => sum + Number(x), 0);

/** The periods as "n label date", as judged at `at`. */
const dates = (h: Ledger, at = "2026-10-12", plan = "phone"): string[] =>
  (installments(h, { at, installments: [plan] })[0]?.periods ?? []).map(
    (p) => `${String(p.n)} ${p.label} ${p.date}`,
  );

const progress = (p: InstallmentProgress | undefined): string =>
  p
    ? `${p.installment} ${p.original.value} ${p.repaid.value} ${p.remaining.value} ${String(p.fulfilled)}/${String(p.count)}${p.settled ? " settled" : ""}`
    : "none";

/** The progress of the phone, asked for by name. */
const phoneAt = (h: Ledger, at: string): string =>
  progress(installments(h, { at, installments: ["phone"] })[0]);

/** A period as "n label date realization", with "overdue" when it is. */
const brief = (p: Period): string =>
  `${String(p.n)} ${p.label} ${p.date} ${p.realization}${p.overdue === true ? " overdue" : ""}`;

const periodOf = (h: Ledger, n: number, at = AT, plan = "phone") =>
  installments(h, { at, installments: [plan] })[0]?.periods[n - 1];

const planned = (h: Ledger, range: string, at = AT, schedules?: readonly string[]): string[] =>
  plannedTransactions(h, { range, at, ...(schedules && { schedules }) }).map(
    ({ transaction: t }) => `${t.id} ${t.effective.localDate}`,
  );

/** The postings of a transaction as "account value commodity". */
const lines = (t: Transaction | undefined): string[] =>
  (t?.postings ?? []).map((x) => `${x.account} ${x.amount.value} ${x.amount.commodity}`);

const amounts = (p: PlannedTransaction | undefined): string[] => lines(p?.transaction);

const byId = (h: Ledger, id: string): Transaction | undefined =>
  h.transactions.find((t) => t.id === id);

const NEXT = '2026-10-12 * "Lunch"\n    Expenses:Food  180 NTD\n    Assets:Cash\n';

describe("the example", () => {
  const h = ledger(EXAMPLE);
  it("has no diagnostics", () => {
    expect(codes(h)).toEqual([]);
  });
  it("shows what was borrowed, repaid and is left", () => {
    expect(installments(h, { at: AT }).map(progress)).toEqual(["phone 36000 3000 33000 1/12"]);
    expect(installments(h, { at: AT })[0]?.original).toEqual({ value: "36000", commodity: "NTD" });
  });
  it("plans the next period from the card to the debt", () => {
    const list = plannedTransactions(h, { range: "2026-11", at: AT });
    expect(planned(h, "2026-11")).toEqual(["phone/n2 2026-11-25"]);
    expect(amounts(list[0])).toEqual([
      "Liabilities:Installments 3000 NTD",
      "Liabilities:CreditCard -3000 NTD",
    ]);
  });
  it("moves a period with an override of the card's closing day, and keeps 12 periods", () => {
    const moved = ledger(
      `${card(["override 2027-01 close 2027-02-02"])}${bought()}${phone()}${FIRST}`,
    );
    expect(codes(moved)).toEqual([]);
    expect(dates(moved)[3]).toBe("4 2027-01 2027-02-02");
    expect(dates(moved)).toHaveLength(12);
    expect(dates(moved)[4]).toBe("5 2027-02 2027-02-25");
    expect(planned(moved, "2027-02")).toEqual(["phone/n4 2027-02-02", "phone/n5 2027-02-25"]);
  });
  it("is settled by an early repayment, with the periods left skipped", () => {
    const early = ledger(
      card() +
        bought() +
        phone(["skip n4..n12"]) +
        FIRST +
        repaid('2026-11-25 * %phone/n2 "Period 2"') +
        repaid('2026-12-25 * %phone/n3 "Period 3"') +
        repaid('2027-01-15 * "Paid off" #installment:phone', "27000"),
    );
    expect(codes(early)).toEqual([]);
    expect(phoneAt(early, "2027-01-14")).toBe("phone 36000 9000 27000 3/12");
    expect(phoneAt(early, "2027-01-15")).toBe("phone 36000 36000 0 3/12 settled");
    expect(planned(early, "2026-10..2028-12", "2027-01-15")).toEqual([]);
  });
  it("starts on the day of the purchase", () => {
    expect(h.installments[0]?.follows).toEqual({ anchor: "card", from: "2026-10-12", first: 10 });
    const closing = ledger(`${card()}${bought("2026-10-25")}${phone()}`);
    expect(dates(closing)[0]).toBe("1 2026-11 2026-11-25");
    expect(closing.installments[0]?.follows).toEqual({
      anchor: "card",
      from: "2026-10-25",
      first: 11,
    });
  });
  it("gives the difference of 10000 in 3 to the last or the first period", () => {
    expect(figures(ledger(zeroRate("10000 NTD", 3)))).toBe("3333 3333 3334");
    expect(figures(ledger(zeroRate("10000 NTD", 3, ["absorb last"])))).toBe("3333 3333 3334");
    expect(figures(ledger(zeroRate("10000 NTD", 3, ["absorb first"])))).toBe("3334 3333 3333");
  });
  it("loads as the loan of the syntax document, with its change of rate", () => {
    const scooter = ledger(`installment %scooter "Scooter loan"
    principal 12000 NTD
    count 12
    method amortized
    rate 12%
    from 2026-11-05
    every 1 month
    override n7..n12 rate 6%
    Liabilities:Installments   amount
    Expenses:Interest          interest
    Bank:Checking
`);
    expect(codes(scooter)).toEqual([]);
    expect(amounts(plannedTransactions(scooter, { range: "2027-05", at: AT })[0])).toEqual([
      "Liabilities:Installments 1017 NTD",
      "Expenses:Interest 31 NTD",
      "Bank:Checking -1048 NTD",
    ]);
  });
});

describe("the example with now", () => {
  it("posts the period of November, from the card to the debt", () => {
    const h = ledger(EXAMPLE, { now: "2026-12-01" });
    expect(codes(h)).toEqual([]);
    const n2 = byId(h, "phone/n2");
    expect(n2).toMatchObject({
      status: "none",
      occurrence: "occurred",
      effective: { localDate: "2026-11-25" },
    });
    expect(lines(n2)).toEqual([
      "Liabilities:Installments 3000 NTD",
      "Liabilities:CreditCard -3000 NTD",
    ]);
    expect(phoneAt(h, "2026-12-01")).toBe("phone 36000 6000 30000 2/12");
    expect(planned(h, "2026-11..2026-12", "2026-12-01")).toEqual(["phone/n3 2026-12-25"]);
  });
  it("dates period 4 on the day the card closes, and posts it then", () => {
    const text = `${card(["override 2027-01 close 2027-02-02"])}${bought()}${phone()}`;
    const last = (now: string) => ledger(text, { now }).transactions.at(-1)?.id;
    expect(last("2027-02-01")).toBe("phone/n3");
    expect(last("2027-02-02")).toBe("phone/n4");
  });
  it("posts nothing more once paid off early with the periods left skipped", () => {
    const text = (skip: readonly string[]) =>
      `${card()}${bought()}${phone(skip)}${repaid('2027-01-15 * "Paid off" #installment:phone', "27000")}`;
    const h = ledger(text(["skip n4..n12"]), { now: "2028-12-31" });
    expect(codes(h)).toEqual([]);
    expect(phoneAt(h, "2028-12-31")).toBe("phone 36000 36000 0 3/12 settled");
    // Without the skip, they are still posted on their dates.
    const more = ledger(text([]), { now: "2028-12-31" });
    expect(phoneAt(more, "2028-12-31")).toBe("phone 36000 63000 -27000 12/12");
  });
});

describe("a plan in the ledger", () => {
  const text = `installment %loan "Loan" @lender ^home #fixed #home
    ;; contract: 2026/loan.pdf
    principal 12000 NTD
    count 12
    method amortized
    rate 12%
    periodic-rate nominal
    rounding half-even
    absorb first
    fee 30 NTD
    from 2026-11-05
    every 1 month
    skip n12
    override 2027-01 date 2027-01-08
    override n2 rate 6%
    Liabilities:Loan   amount  @agent #deductible
        ;; room: 3F
    Expenses:Interest  interest
    Expenses:Fees      fee
    Bank:Checking

2026-08-01 %home "Moving"
`;
  const h = ledger(text);
  const plan = h.installments[0];
  it("holds what is written", () => {
    expect(codes(h)).toEqual([]);
    expect(h.installments).toHaveLength(1);
    expect(plan).toMatchObject({
      id: "loan",
      source: "main.hueke",
      principal: { value: "12000", commodity: "NTD" },
      count: 12,
      method: "amortized",
      rate: "0.12",
      periodicRate: "nominal",
      rounding: "half-even",
      absorb: "first",
      fee: { value: "30", commodity: "NTD" },
      cycle: { segments: [{ from: "2026-11-05", every: { n: 1, unit: "month" } }] },
      liability: "Liabilities:Loan",
      description: "Loan",
      refs: [{ role: "person", entity: "lender" }],
      primaryTag: "home",
      primaryTarget: "home",
      meta: { contract: "2026/loan.pdf" },
    });
    expect(plan?.span).toBeDefined();
    expect(plan).not.toHaveProperty("follows");
    expect(plan?.tags).toEqual([
      { scope: "tag", ref: { name: "fixed" } },
      { scope: "tag", ref: { name: "home" }, target: "home" },
    ]);
  });
  it("holds its periods, a date and a skip only where written", () => {
    expect(plan?.periods.map((p) => `${String(p.n)} ${p.label} ${p.nominal}`)).toEqual([
      "1 2026-11 2026-11-05",
      "2 2026-12 2026-12-05",
      "3 2027-01 2027-01-05",
      "4 2027-02 2027-02-05",
      "5 2027-03 2027-03-05",
      "6 2027-04 2027-04-05",
      "7 2027-05 2027-05-05",
      "8 2027-06 2027-06-05",
      "9 2027-07 2027-07-05",
      "10 2027-08 2027-08-05",
      "11 2027-09 2027-09-05",
      "12 2027-10 2027-10-05",
    ]);
    expect(plan?.periods[2]?.date).toBe("2027-01-08");
    expect(plan?.periods[1]).not.toHaveProperty("date");
    expect(plan?.periods[11]?.skipped).toBe(true);
    expect(plan?.periods[10]).not.toHaveProperty("skipped");
    expect(plan?.periods.map((p) => p.rate).slice(0, 3)).toEqual(["0.12", "0.06", "0.12"]);
  });
  it("gives its template lines their own parts in every period", () => {
    for (const p of plan?.periods ?? []) {
      expect(p.postings.map((x) => x.account)).toEqual([
        "Liabilities:Loan",
        "Expenses:Interest",
        "Expenses:Fees",
        "Bank:Checking",
      ]);
      expect(p.postings[0]).toMatchObject({
        refs: [{ role: "person", entity: "agent" }],
        meta: { room: "3F" },
      });
      for (const x of p.postings)
        for (const key of ["id", "transaction", "effective", "status", "origin"])
          expect(x).not.toHaveProperty(key);
    }
  });
  it("gives a planned transaction its header, not its metadata", () => {
    const [p] = plannedTransactions(h, { range: "2027-01", at: "2026-10-01" });
    expect(p?.period).toStrictEqual({
      cycle: "loan",
      n: 3,
      label: "2027-01",
      nominal: "2027-01-05",
      date: "2027-01-08",
      realization: "planned",
      overdue: false,
    });
    const t = p?.transaction;
    expect(t).toMatchObject({
      id: "loan/n3",
      source: "main.hueke",
      span: plan?.span,
      description: "Loan",
      occurrence: "planned",
      primaryTag: "home",
      primaryTarget: "home",
      refs: [{ role: "person", entity: "lender" }],
      meta: {},
    });
    expect(t?.accounting.literal).toBe("2027-01");
    expect(t).not.toHaveProperty("origin");
    expect(t?.postings.map((x) => x.id)).toEqual([
      "loan/n3.1",
      "loan/n3.2",
      "loan/n3.3",
      "loan/n3.4",
    ]);
    expect(t?.postings[0]?.tags.map((x) => x.ref.name).sort()).toEqual([
      "deductible",
      "fixed",
      "home",
    ]);
  });
  it("leaves out what is not written, and takes the defaults", () => {
    const plain = ledger(
      `${card()}${bought()}${phone([], TEMPLATE, "%phone")}${loan([], LOAN_TERMS, LOAN_TEMPLATE, "%loan")}`,
    );
    const [own, other] = plain.installments;
    expect(own).toMatchObject({
      rounding: "half-up",
      absorb: "last",
      refs: [],
      tags: [],
      meta: {},
    });
    for (const key of ["rate", "periodicRate", "fee", "cycle", "description", "primaryTag"])
      expect(own).not.toHaveProperty(key);
    expect(own?.periods[0]).not.toHaveProperty("rate");
    expect(other?.periodicRate).toBe("nominal");
  });
  it("has no fee when the fee written is zero", () => {
    const zero = ledger(loan(["fee 0 NTD"]));
    expect(codes(zero)).toEqual([]);
    expect(zero.installments[0]).not.toHaveProperty("fee");
  });
  it("stands in source order among the others", () => {
    const two = ledger(
      loan([], LOAN_TERMS, LOAN_TEMPLATE, "%b") + loan([], LOAN_TERMS, LOAN_TEMPLATE, "%a"),
    );
    expect(two.installments.map((p) => p.id)).toEqual(["b", "a"]);
    expect(installments(two, { at: AT }).map((p) => p.installment)).toEqual(["b", "a"]);
    expect(
      installments(two, { at: AT, installments: ["a", "b"] }).map((p) => p.installment),
    ).toEqual(["b", "a"]);
  });
  it("changes no balance", () => {
    const own = ledger(EXAMPLE);
    expect(own.transactions).toHaveLength(2);
    expect([...query(own).occurrence("planned")]).toEqual([]);
    expect(balanceOf(own, "Liabilities:Installments", "2030-12-31")).toBe("-33000");
    expect(balanceOf(own, "Liabilities:CreditCard", "2030-12-31")).toBe("-3000");
    expect(balanceOf(ledger(loan()), "Liabilities:Loan", "2030-12-31")).toBe("0");
  });
});

describe("the day a plan that follows a card starts", () => {
  const start = (text: string, extra: readonly string[] = [], cycle: readonly string[] = []) => {
    const h = ledger(`${card(cycle)}${text}${phone(extra)}`);
    expect(codes(h)).toEqual([]);
    return [h.installments[0]?.follows?.from, dates(h)[0]];
  };
  const OCTOBER = "1 2026-10 2026-10-25";
  const NOVEMBER = "1 2026-11 2026-11-25";
  it("is that of the posting tagged with the plan, or of the transaction tagged with it", () => {
    expect(start(bought())).toEqual(["2026-10-12", OCTOBER]);
    expect(start(bought("2026-10-12", "#installment:phone", ""))).toEqual(["2026-10-12", OCTOBER]);
  });
  it("is the day before a closing day at the latest for that statement", () => {
    expect(start(bought("2026-10-24"))).toEqual(["2026-10-24", OCTOBER]);
    expect(start(bought("2026-10-25"))).toEqual(["2026-10-25", NOVEMBER]);
    expect(start(bought("2026-10-26"))).toEqual(["2026-10-26", NOVEMBER]);
  });
  it("goes by the posting's own time", () => {
    expect(start(bought("2026-10-12", "", "[2026-10-27] #installment:phone"))).toEqual([
      "2026-10-27",
      NOVEMBER,
    ]);
    // Of the postings that carry the header's tag, the earliest one counts.
    expect(start(bought("2026-10-27", "#installment:phone", "[2026-10-20]"))).toEqual([
      "2026-10-20",
      OCTOBER,
    ]);
  });
  it("is the earliest of several, in whatever order they are written", () => {
    const [late, early] = [
      bought("2026-11-03", "", "#installment:phone", "20000"),
      bought("2026-10-14", "", "#installment:phone", "16000"),
    ];
    expect(start(`${late}${early}`)).toEqual(["2026-10-14", OCTOBER]);
    expect(start(`${early}${late}`)).toEqual(["2026-10-14", OCTOBER]);
  });
  it("does not count a cancelled purchase", () => {
    const cancelled = bought("2026-09-12").replace("2026-09-12", "2026-09-12 #");
    expect(start(`${cancelled}${bought("2026-10-26")}`)).toEqual(["2026-10-26", NOVEMBER]);
    const alone = ledger(`${card()}${cancelled}${phone()}`);
    expect(codes(alone)).toContain("installment.unknown-start");
    expect(alone.installments).toEqual([]);
  });
  it("does not count a posting tagged with the anchor in the default scope, or with another plan", () => {
    const other = phone(["from 2026-10-01"], TEMPLATE, '%tablet "Tablet"');
    const h = ledger(
      `${card()}${bought("2026-10-12", "#phone", "")}${bought("2026-10-13", "", "#installment:tablet")}${phone()}${other}`,
    );
    expect(codes(h)).toEqual(["installment.unknown-start"]);
    expect(h.installments.map((p) => p.id)).toEqual(["tablet"]);
  });
  it("counts a planned purchase", () => {
    const own = bought("2026-10-26").replace("2026-10-26", "2026-10-26 !");
    expect(start(own)).toEqual(["2026-10-26", NOVEMBER]);
  });
  it("comes only from postings on the account of the debt", () => {
    const early = `2026-10-27 "Phone" #installment:phone
    Assets:Equipment             36000 NTD  [2026-10-02]
    Liabilities:Installments    -36000 NTD\n\n`;
    expect(start(early)).toEqual(["2026-10-27", NOVEMBER]);
    const elsewhere = `2026-10-12 "Phone"
    Assets:Equipment             36000 NTD  #installment:phone
    Liabilities:Installments    -36000 NTD\n\n`;
    const h = ledger(`${card()}${elsewhere}${phone()}`);
    expect(codes(h)).toEqual(["installment.unknown-start"]);
    expect(h.installments).toEqual([]);
  });
  it("is found in an included module", () => {
    const h = modules({
      "main.hueke": `${SHARED}include 2026.hueke\n\n${card()}${phone()}`,
      "2026.hueke": bought("2026-10-26"),
    });
    expect(codes(h)).toEqual([]);
    expect(dates(h)[0]).toBe(NOVEMBER);
    expect(phoneAt(h, "2026-10-26")).toBe("phone 36000 0 36000 0/12");
  });
  it("is the one written with from, whatever the purchase says", () => {
    expect(start(bought(), ["from 2026-12-01"])).toEqual(["2026-12-01", "1 2026-12 2026-12-25"]);
    expect(start(bought(), ["from 2026-12-25"])).toEqual(["2026-12-25", "1 2027-01 2027-01-25"]);
    expect(start("", ["from 2026-10-12"])).toEqual(["2026-10-12", OCTOBER]);
  });
  it("is needed: without from and a tagged posting, the plan is not loaded", () => {
    const h = ledger(`${card()}${phone()}${FIRST}${NEXT}`);
    expect(codes(h).sort()).toEqual(["cycle.unknown-period", "installment.unknown-start"]);
    expect(diagnostics(h, "installment.unknown-start")[0]).toMatchObject({
      severity: "error",
      source: "main.hueke",
    });
    expect(h.installments).toEqual([]);
    expect(h.transactions).toHaveLength(2);
    expect(() => installments(h, { at: AT, installments: ["phone"] })).toThrow();
    expect(() => periods(h, { cycle: "phone", at: AT })).toThrow();
    expect(plannedTransactions(h, { range: "2026-10..2028-01", at: AT })).toEqual([]);
  });
  it("is compared with a closing day moved by an override", () => {
    expect(start(bought("2026-10-26"), [], ["override 2026-10 close 2026-10-28"])).toEqual([
      "2026-10-26",
      "1 2026-10 2026-10-28",
    ]);
    expect(start(bought("2026-10-22"), [], ["override 2026-10 close 2026-10-20"])).toEqual([
      "2026-10-22",
      NOVEMBER,
    ]);
  });
});

describe("the dates of a plan that follows a card", () => {
  const closed = (date: string, period = "2026-10") => `${date} * %card/${period} "Statement"\n\n`;
  it("are the days the statements actually close, and the numbers stay", () => {
    const late = ledger(`${card()}${bought()}${phone()}${closed("2026-10-27")}`);
    expect(codes(late)).toEqual([]);
    expect(dates(late, "2026-10-27").slice(0, 2)).toEqual([
      "1 2026-10 2026-10-27",
      "2 2026-11 2026-11-25",
    ]);
    // Bought after the nominal closing day and before the actual one: still not that statement.
    const between = ledger(`${card()}${bought("2026-10-26")}${phone()}${closed("2026-10-27")}`);
    expect(dates(between, "2026-10-27")[0]).toBe("1 2026-11 2026-11-25");
    const early = ledger(`${card()}${bought("2026-10-24")}${phone()}${closed("2026-10-23")}`);
    expect(dates(early, "2026-10-24")[0]).toBe("1 2026-10 2026-10-23");
    expect(planned(late, "2026-10", "2026-10-27")).toEqual(["phone/n1 2026-10-27"]);
    expect(periods(late, { cycle: "phone", at: "2026-10-27" }).map(brief)).toEqual([
      "1 2026-10 2026-10-27 planned",
      "2 2026-11 2026-11-25 planned",
    ]);
  });
  it("follow a changed closing day, and the number of periods stays", () => {
    const h = ledger(`${card(["from 2027-01-27", "every 1 month"])}${bought()}${phone()}`);
    expect(codes(h)).toEqual([]);
    expect(dates(h)).toEqual([
      "1 2026-10 2026-10-25",
      "2 2026-11 2026-11-25",
      "3 2026-12 2026-12-25",
      "4 2027-01 2027-01-27",
      "5 2027-02 2027-02-27",
      "6 2027-03 2027-03-27",
      "7 2027-04 2027-04-27",
      "8 2027-05 2027-05-27",
      "9 2027-06 2027-06-27",
      "10 2027-07 2027-07-27",
      "11 2027-08 2027-08-27",
      "12 2027-09 2027-09-27",
    ]);
    expect(figures(h)).toBe("3000 3000 3000 3000 3000 3000 3000 3000 3000 3000 3000 3000");
  });
  it("need a statement for every period", () => {
    // From 2026-01, the twelfth period of a plan that begins in October is statement 21.
    const enough = ledger(`${card(["count 21"])}${bought()}${phone()}`);
    expect(codes(enough)).toEqual([]);
    expect(dates(enough)).toHaveLength(12);
    const short = ledger(`${card(["count 20"])}${bought()}${phone()}`);
    expect(codes(short)).toContain("installment.too-few-periods");
    expect(diagnostics(short, "installment.too-few-periods")[0]?.severity).toBe("error");
    expect(short.installments).toEqual([]);
    const over = ledger(`${card(["until 2026-10-01"])}${bought()}${phone()}`);
    expect(codes(over)).toContain("installment.too-few-periods");
  });
  it.each([
    ["an anchor nothing defines", ""],
    ["an account without a billing cycle", "account Liabilities:CreditCard %card\n\n"],
    [
      "a schedule",
      "schedule %card\n    from 2026-01-25\n    every 1 month\n    Expenses:Other  1 NTD\n    Assets:Cash\n\n",
    ],
    ["a transaction", '2026-10-01 * %card "Card"\n\n'],
  ])("need a billing cycle, not %s", (_, before) => {
    const h = ledger(`${before}${phone(["from 2026-10-12"])}${FIRST}`);
    expect(codes(h).sort()).toEqual(["cycle.unknown-period", "installment.unknown-cycle"]);
    expect(diagnostics(h, "installment.unknown-cycle")[0]?.severity).toBe("error");
    expect(h.installments).toEqual([]);
    expect(descriptions(h.transactions)).toContain("Phone, period 1");
  });
});

describe("a plan that follows an anchor defined more than once", () => {
  it.each(["before", "after"])("is not loaded, with a transaction %s the account", (place) => {
    const other = '2026-10-01 * %card "Card"\n\n';
    const both = place === "before" ? `${other}${card()}` : `${card()}${other}`;
    const h = ledger(`${both}${phone(["from 2026-10-12"])}`);
    expect(codes(h).sort()).toEqual(["anchor.duplicate", "installment.unknown-cycle"]);
    expect(h.installments).toEqual([]);
  });
});

describe("the dates of a plan with its own cycle", () => {
  it("begin on from, and count ends them", () => {
    const h = ledger(zeroRate("9000 NTD", 3));
    expect(codes(h)).toEqual([]);
    expect(dates(h, AT, "loan")).toEqual([
      "1 2026-11 2026-11-05",
      "2 2026-12 2026-12-05",
      "3 2027-01 2027-01-05",
    ]);
  });
  it("change with a new segment", () => {
    const h = ledger(zeroRate("12000 NTD", 4, ["from 2027-01-20", "every 1 month"]));
    expect(codes(h)).toEqual([]);
    expect(dates(h, AT, "loan")).toEqual([
      "1 2026-11 2026-11-05",
      "2 2026-12 2026-12-05",
      "3 2027-01 2027-01-20",
      "4 2027-02 2027-02-20",
    ]);
  });
  it("cannot go past the last date of the ledger", () => {
    const h = ledger(zeroRate("12000 NTD", 12).replace("2026-11-05", "9998-06-05"));
    expect(codes(h)).toEqual(["installment.too-few-periods"]);
    expect(h.installments).toEqual([]);
  });
  it.each([
    ["from and every", [...MONTHLY, "x"]],
    ["every", ["every 1 month"]],
  ])("need %s", (_, without) => {
    let text = `${loan()}${repaid('2026-11-05 * %loan/n1 "Paid"')}`;
    for (const line of without) text = text.replace(`    ${line}\n`, "");
    const h = ledger(text);
    expect(codes(h).sort()).toEqual(["cycle.incomplete", "cycle.unknown-period"]);
    expect(h.installments).toEqual([]);
    expect(h.transactions).toHaveLength(1);
  });
  it("move with override date, by number, label or range", () => {
    const h = ledger(
      zeroRate("12000 NTD", 4, [
        "override n1 date 2026-11-09",
        "override 2026-12..2027-01 date 2027-01-10",
        "override n3 date 2027-01-11",
      ]),
    );
    expect(codes(h)).toEqual([]);
    expect(dates(h, AT, "loan")).toEqual([
      "1 2026-11 2026-11-09",
      "2 2026-12 2027-01-10",
      "3 2027-01 2027-01-11",
      "4 2027-02 2027-02-05",
    ]);
  });
  it("leave out a skipped period, and no other amount changes", () => {
    const h = ledger(zeroRate("10000 NTD", 3, ["skip n2"]));
    expect(codes(h)).toEqual([]);
    expect(figures(h)).toBe("3333 3333 3334");
    expect(planned(h, "2026-11..2027-12")).toEqual(["loan/n1 2026-11-05", "loan/n3 2027-01-05"]);
    const last = ledger(zeroRate("10000 NTD", 3, ["skip 2027-01"]));
    expect(figures(last)).toBe("3333 3333 3334");
    expect(planned(last, "2026-11..2027-12")).toEqual(["loan/n1 2026-11-05", "loan/n2 2026-12-05"]);
  });
  it.each([
    "skip n13",
    "skip 2026-10",
    "skip n3..n1",
    "override n12..n13 rate 6%",
    "override n13 amount 1 NTD",
    "override 2026-10 date 2026-10-08",
  ])("ignore the line %s, naming a period the plan lacks", (line) => {
    const h = ledger(loan([line]));
    expect(codes(h)).toEqual(["cycle.unknown-period"]);
    expect(figures(h)).toBe("946 955 965 975 984 994 1004 1014 1024 1035 1045 1059");
    expect(planned(h, "2026-11..2027-12")).toHaveLength(12);
  });
});

describe("the amounts of a zero-rate plan", () => {
  it.each([
    // half-up rounds a half up, half-even to an even figure, down never up.
    ["half-up", "1001 NTD", 2, "501 500"],
    ["half-even", "1001 NTD", 2, "500 501"],
    ["down", "1001 NTD", 2, "500 501"],
    ["half-up", "1003 NTD", 2, "502 501"],
    ["half-even", "1003 NTD", 2, "502 501"],
    ["down", "1003 NTD", 2, "501 502"],
    ["half-up", "20000 NTD", 3, "6667 6667 6666"],
    ["half-even", "20000 NTD", 3, "6667 6667 6666"],
    ["down", "20000 NTD", 3, "6666 6666 6668"],
  ])("rounded %s: %s in %i", (rounding, principal, count, expected) => {
    const h = ledger(zeroRate(principal, count, [`rounding ${rounding}`]));
    expect(codes(h)).toEqual([]);
    expect(figures(h)).toBe(expected);
  });
  it("are rounded half up unless written", () => {
    expect(figures(ledger(zeroRate("1001 NTD", 2)))).toBe("501 500");
  });
  it("have the decimal places of the commodity", () => {
    expect(figures(ledger(zeroRate("100 USD", 3)))).toBe("33.33 33.33 33.34");
    // Undeclared: as many as the ledger writes.
    expect(figures(ledger(zeroRate("100.00 PTS", 3)))).toBe("33.33 33.33 33.34");
  });
  it("have no interest, and no rate", () => {
    const h = ledger(zeroRate("10000 NTD", 3));
    expect(figures(h, "interest")).toBe("0 0 0");
    for (const p of h.installments[0]?.periods ?? []) expect(p).not.toHaveProperty("rate");
  });
});

describe("the amounts of an amortized plan", () => {
  const PRINCIPAL = "946 955 965 975 984 994 1004 1014 1024 1035 1045 1059";
  const INTEREST = "120 111 101 91 82 72 62 52 42 31 21 11";
  it("pay the same total every period, and the last takes the difference", () => {
    const h = ledger(loan());
    expect(codes(h)).toEqual([]);
    expect(figures(h)).toBe(PRINCIPAL);
    expect(figures(h, "interest")).toBe(INTEREST);
    expect(total(PRINCIPAL)).toBe(12000);
    expect(total(INTEREST)).toBe(796);
    expect(h.installments[0]?.periods.map((p) => p.rate)).toEqual(Array(12).fill("0.12"));
  });
  it("change only in the first period with absorb first", () => {
    const h = ledger(loan(["absorb first"]));
    expect(figures(h)).toBe("950 955 965 975 984 994 1004 1014 1024 1035 1045 1055");
    expect(figures(h, "interest")).toBe(INTEREST);
  });
  it.each([
    ["half-up", "1633 1650 1666 1683 1700 1718", "101 84 68 51 34 17"],
    ["half-even", "1634 1650 1666 1683 1700 1717", "100 84 68 51 34 17"],
    ["down", "1634 1650 1667 1684 1700 1715", "100 84 67 50 34 17"],
  ])("rounded %s: a first interest of 100.5", (rounding, principal, interest) => {
    const h = ledger(amortized("10050 NTD", 6, "12%", [`rounding ${rounding}`]));
    expect(codes(h)).toEqual([]);
    expect(figures(h)).toBe(principal);
    expect(figures(h, "interest")).toBe(interest);
    expect(total(principal)).toBe(10050);
  });
  it("have the decimal places of the commodity", () => {
    const last = ledger(amortized("1000 USD", 6, "18%"));
    expect(figures(last)).toBe("160.53 162.94 165.38 167.86 170.38 172.91");
    expect(figures(last, "interest")).toBe("15 12.59 10.15 7.67 5.15 2.59");
    const first = ledger(amortized("1000 USD", 6, "18%", ["absorb first"]));
    expect(figures(first)).toBe("160.5 162.94 165.38 167.86 170.38 172.94");
  });
  it("take the 12th root of the annual rate with periodic-rate effective", () => {
    const h = ledger(loan(["periodic-rate effective"]));
    expect(codes(h)).toEqual([]);
    expect(h.installments[0]?.periodicRate).toBe("effective");
    expect(figures(h)).toBe("949 958 967 976 986 995 1004 1014 1024 1033 1043 1051");
    expect(figures(h, "interest")).toBe("114 105 96 87 77 68 59 49 39 30 20 10");
    // A high rate shows the difference.
    const high = ledger(amortized("12000 NTD", 6, "50%", ["periodic-rate effective"]));
    expect(figures(high)).toBe("1835 1898 1963 2030 2100 2174");
    expect(figures(high, "interest")).toBe("412 349 284 217 147 75");
    const nominal = ledger(amortized("12000 NTD", 6, "50%", ["periodic-rate nominal"]));
    expect(figures(nominal)).toBe("1802 1877 1955 2037 2122 2207");
    expect(figures(nominal, "interest")).toBe("500 425 347 265 180 92");
  });
  it("have a period rate of a month, whatever the step of the cycle", () => {
    const h = ledger(loan().replace("every 1 month", "every 2 weeks"));
    expect(codes(h)).toEqual([]);
    expect(figures(h, "interest")).toBe(INTEREST);
  });
  it("are those of zero-rate with a rate of 0", () => {
    const h = ledger(amortized("10000 NTD", 3, "0%"));
    expect(codes(h)).toEqual([]);
    expect(figures(h)).toBe("3333 3333 3334");
    expect(figures(h, "interest")).toBe("0 0 0");
    expect(h.installments[0]).toMatchObject({ method: "amortized", rate: "0" });
  });
  it("read a rate with decimals, with the ledger's decimal mark", () => {
    const text = amortized("12000 NTD", 4, "3.5%");
    const expected = "2987 2996 3004 3013";
    const point = ledger(text);
    expect(figures(point)).toBe(expected);
    expect(figures(point, "interest")).toBe("35 26 18 9");
    expect(point.installments[0]?.rate).toBe("0.035");
    const comma = ledger(`option decimal-mark ,\n\n${text.replace("3.5%", "3,5%")}`);
    expect(codes(comma)).toEqual([]);
    expect(figures(comma)).toBe(expected);
  });
});

describe("a change of rate", () => {
  it.each([
    [
      "once, to the end",
      "12%",
      "override n7..n12 rate 6%",
      "946 955 965 975 984 994 1017 1022 1027 1032 1038 1045",
      "120 111 101 91 82 72 31 26 21 16 10 5",
      686,
    ],
    [
      "for some periods in the middle, and back",
      "12%",
      "override n4..n6 rate 6%",
      "946 955 965 994 999 1004 998 1008 1018 1028 1038 1047",
      "120 111 101 46 41 36 61 51 41 31 21 10",
      670,
    ],
    [
      "from 0% to a rate",
      "0%",
      "override n4..n12 rate 12%",
      "1000 1000 1000 961 971 980 990 1000 1010 1020 1030 1038",
      "0 0 0 90 80 71 61 51 41 31 21 10",
      456,
    ],
    [
      "from a rate to 0%",
      "12%",
      "override n7..n12 rate 0%",
      "946 955 965 975 984 994 1030 1030 1030 1030 1030 1031",
      "120 111 101 91 82 72 0 0 0 0 0 0",
      577,
    ],
    [
      "to the same rate, which is no change",
      "12%",
      "override n4..n6 rate 12%",
      "946 955 965 975 984 994 1004 1014 1024 1035 1045 1059",
      "120 111 101 91 82 72 62 52 42 31 21 11",
      796,
    ],
  ])("%s", (_, rate, line, principal, interest, sum) => {
    const h = ledger(amortized("12000 NTD", 12, rate, [line]));
    expect(codes(h)).toEqual([]);
    expect(figures(h)).toBe(principal);
    expect(figures(h, "interest")).toBe(interest);
    expect(total(principal)).toBe(12000);
    expect(total(interest)).toBe(sum);
  });
  it("shows in the rate of each period", () => {
    const h = ledger(loan(["override 2027-05..2027-10 rate 6%"]));
    const rates = [...Array<string>(6).fill("0.12"), ...Array<string>(6).fill("0.06")];
    expect(h.installments[0]?.periods.map((p) => p.rate)).toEqual(rates);
    expect(installments(h, { at: AT })[0]?.periods.map((p) => p.rate)).toEqual(rates);
    expect(h.installments[0]?.rate).toBe("0.12");
  });
});

describe("a fee and the figures written for a period", () => {
  const FEE = [...LOAN_TEMPLATE.slice(0, 2), "Expenses:Fees  fee", "Bank:Checking"];
  it("a fee is added to every period, and is no principal", () => {
    const h = ledger(loan(["fee 50 NTD"], LOAN_TERMS, FEE));
    expect(codes(h)).toEqual([]);
    expect(figures(h)).toBe("946 955 965 975 984 994 1004 1014 1024 1035 1045 1059");
    expect(figures(h, "fee")).toBe(Array(12).fill("50").join(" "));
    expect(amounts(plannedTransactions(h, { range: "2026-11", at: AT })[0])).toEqual([
      "Liabilities:Loan 946 NTD",
      "Expenses:Interest 120 NTD",
      "Expenses:Fees 50 NTD",
      "Bank:Checking -1116 NTD",
    ]);
  });
  it("a fee or an interest written for a period changes that figure only", () => {
    const h = ledger(
      loan(
        [
          "fee 50 NTD",
          "override n1 fee 300 NTD",
          "override n2 fee 0 NTD",
          "override n1 interest 96 NTD",
        ],
        LOAN_TERMS,
        FEE,
      ),
    );
    expect(codes(h)).toEqual([]);
    expect(figures(h)).toBe("946 955 965 975 984 994 1004 1014 1024 1035 1045 1059");
    expect(figures(h, "interest")).toBe("96 111 101 91 82 72 62 52 42 31 21 11");
    expect(figures(h, "fee")).toBe("300 0 50 50 50 50 50 50 50 50 50 50");
    expect(amounts(plannedTransactions(h, { range: "2026-12", at: AT })[0])).toEqual([
      "Liabilities:Loan 955 NTD",
      "Expenses:Interest 111 NTD",
      "Bank:Checking -1066 NTD",
    ]);
  });
  it("a principal written for a period changes only the period that takes the difference", () => {
    expect(figures(ledger(zeroRate("12000 NTD", 4, ["override n2 amount 5000 NTD"])))).toBe(
      "3000 5000 3000 1000",
    );
    expect(
      figures(ledger(zeroRate("12000 NTD", 4, ["override n2 amount 2500 NTD", "absorb first"]))),
    ).toBe("3500 2500 3000 3000");
    const h = ledger(loan(["override n2 amount 1500 NTD"]));
    expect(figures(h)).toBe("946 1500 965 975 984 994 1004 1014 1024 1035 1045 514");
    expect(figures(h, "interest")).toBe("120 111 101 91 82 72 62 52 42 31 21 11");
  });
  it("a principal written for the period that takes the difference stays as written", () => {
    const h = ledger(zeroRate("12000 NTD", 4, ["override n4 amount 5000 NTD"]));
    expect(codes(h)).toEqual([]);
    expect(figures(h)).toBe("3000 3000 3000 5000");
  });
  it("may be written for a range, and the later line wins", () => {
    const h = ledger(
      zeroRate("12000 NTD", 4, ["override n1..n3 amount 2000 NTD", "override n2 amount 4000 NTD"]),
    );
    expect(figures(h)).toBe("2000 4000 2000 4000");
  });
  it("a zero-rate plan takes an interest too, when a line holds it", () => {
    const h = ledger(
      loan(["override n2 interest 25 NTD"], ["principal 9000 NTD", "count 3", "method zero-rate"]),
    );
    expect(codes(h)).toEqual([]);
    expect(figures(h, "interest")).toBe("0 25 0");
    expect(h.installments[0]?.periods.map((p) => p.postings.length)).toEqual([2, 3, 2]);
  });
});

describe("figures that cannot be", () => {
  const terms = (principal: string) => [
    `principal ${principal}`,
    "count 12",
    "method amortized",
    "rate 12%",
  ];
  const FEE = [...LOAN_TEMPLATE.slice(0, 2), "Expenses:Fees  fee", "Bank:Checking"];
  it.each([
    ["a principal of zero", loan([], terms("0 NTD"))],
    ["a negative principal", loan([], terms("-12000 NTD"))],
    ["a negative fee", loan(["fee -50 NTD"], LOAN_TERMS, FEE)],
    ["a fee in another commodity", loan(["fee 5 USD"], LOAN_TERMS, FEE)],
    ["a negative principal of a period", loan(["override n2 amount -1 NTD"])],
    ["a negative interest of a period", loan(["override n2 interest -1 NTD"])],
    ["a negative fee of a period", loan(["override n2 fee -1 NTD"], LOAN_TERMS, FEE)],
    ["a principal of a period in another commodity", loan(["override n2 amount 1 USD"])],
    ["an interest of a period in another commodity", loan(["override n2 interest 1 USD"])],
    ["a fee of a period in another commodity", loan(["override n2 fee 1 USD"], LOAN_TERMS, FEE)],
    // The last period would repay 12000 − 10 × 1000 − 2500.
    ["a last principal below zero", zeroRate("12000 NTD", 12, ["override n1 amount 2500 NTD"])],
  ])("%s is installment.invalid-amount, and the plan is not loaded", (_, text) => {
    const h = ledger(`${text}${NEXT}`);
    expect(codes(h)).toEqual(["installment.invalid-amount"]);
    expect(diagnostics(h, "installment.invalid-amount")[0]?.severity).toBe("error");
    expect(h.installments).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["Lunch"]);
    expect(installments(h, { at: AT, all: true })).toEqual([]);
    expect(planned(h, "2026-10..2028-01")).toEqual([]);
  });
  it("a last principal of exactly zero is allowed", () => {
    const h = ledger(zeroRate("12000 NTD", 12, ["override n1 amount 2000 NTD"]));
    expect(codes(h)).toEqual([]);
    expect(figures(h).split(" ").at(-1)).toBe("0");
  });
});

describe("templates", () => {
  const first = (h: Ledger, range = "2026-11") => plannedTransactions(h, { range, at: AT })[0];
  const ZERO = ["principal 9000 NTD", "count 3", "method zero-rate"];
  it("take a negated slot", () => {
    const h = ledger(
      loan([], LOAN_TERMS, [
        "Liabilities:Loan  amount",
        "Bank:Checking  -amount",
        "Expenses:Interest  interest",
        "Bank:Savings  -interest",
      ]),
    );
    expect(codes(h)).toEqual([]);
    expect(h.installments[0]?.liability).toBe("Liabilities:Loan");
    expect(amounts(first(h))).toEqual([
      "Liabilities:Loan 946 NTD",
      "Bank:Checking -946 NTD",
      "Expenses:Interest 120 NTD",
      "Bank:Savings -120 NTD",
    ]);
  });
  it("leave out a line whose interest or fee is zero in the period", () => {
    const h = ledger(
      loan(["override n2 interest 0 NTD", "override n3 fee 20 NTD"], LOAN_TERMS, [
        "Liabilities:Loan  amount",
        "Expenses:Interest  interest",
        "Expenses:Fees  fee",
        "Bank:Checking",
      ]),
    );
    expect(codes(h)).toEqual([]);
    const accounts = (range: string) => amounts(first(h, range));
    expect(accounts("2026-11")).toEqual([
      "Liabilities:Loan 946 NTD",
      "Expenses:Interest 120 NTD",
      "Bank:Checking -1066 NTD",
    ]);
    expect(accounts("2026-12")).toEqual(["Liabilities:Loan 955 NTD", "Bank:Checking -955 NTD"]);
    expect(accounts("2027-01")).toEqual([
      "Liabilities:Loan 965 NTD",
      "Expenses:Interest 101 NTD",
      "Expenses:Fees 20 NTD",
      "Bank:Checking -1086 NTD",
    ]);
  });
  it.each([
    ["no line holds amount", loan([], ZERO, ["Liabilities:Loan  3000 NTD", "Bank:Checking"])],
    ["amount is only negated", loan([], ZERO, ["Liabilities:Loan", "Bank:Checking  -amount"])],
    [
      "there is interest, and no line for it",
      loan([], LOAN_TERMS, ["Liabilities:Loan  amount", "Bank:Checking"]),
    ],
    [
      "one period has an interest, and no line for it",
      zeroRate("9000 NTD", 3, ["override n2 interest 5 NTD"]),
    ],
    ["there is a fee, and no line for it", zeroRate("9000 NTD", 3, ["fee 5 NTD"])],
    [
      "one period has a fee, and no line for it",
      zeroRate("9000 NTD", 3, ["override n2 fee 5 NTD"]),
    ],
  ])("are template.missing-slot when %s", (_, text) => {
    const h = ledger(`${text}${NEXT}`);
    expect(codes(h)).toEqual(["template.missing-slot"]);
    expect(h.installments).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["Lunch"]);
  });
  it("that do not balance are reported once for the plan", () => {
    const fixed = (principal: string) =>
      loan(
        [],
        [`principal ${principal}`, "count 3", "method zero-rate"],
        ["Liabilities:Loan  amount", "Bank:Checking  -3000 NTD"],
      );
    expect(codes(ledger(fixed("9000 NTD")))).toEqual([]);
    const all = ledger(fixed("12000 NTD"), { prelude: "" });
    expect(diagnostics(all, "txn.unbalanced")).toHaveLength(1);
    expect(diagnostics(all, "txn.unbalanced")[0]).toMatchObject({
      source: "main.hueke",
      span: { start: 0 },
    });
    expect(codes(ledger(fixed("9001 NTD")))).toEqual(["txn.unbalanced"]);
  });
  it("omit one amount at most", () => {
    const h = ledger(loan([], ZERO, ["Liabilities:Loan  amount", "Bank:Checking", "Bank:Other"]));
    expect(codes(h)).toEqual(["txn.amount-not-inferable"]);
    expect(h.installments).toEqual([]);
  });
  it("are checked for decimal places, once", () => {
    const h = ledger(
      loan([], ZERO, ["Liabilities:Loan  amount", "Expenses:Fees  10.5 NTD", "Bank:Checking"]),
    );
    expect(codes(h)).toEqual(["posting.excess-precision"]);
    expect(h.installments).toHaveLength(1);
  });
  it.each([
    ["principal 9000.5 NTD", "posting.excess-precision", "3000 3000 3000.5"],
    ["fee 1.5 NTD", "posting.excess-precision", "3000 3000 3000"],
    ["override n1..n2 amount 100.5 NTD", "posting.excess-precision", "100.5 100.5 8799"],
    ["override n2 interest 1.5 NTD", "posting.excess-precision", "3000 3000 3000"],
    ["override n2 fee 1.5 NTD", "posting.excess-precision", "3000 3000 3000"],
    ["principal 6.5 camera-01", "item.fractional", "2 2 2.5"],
  ])("and the amount of %s is checked, at its line, and kept", (line, code, principal) => {
    const own = line.startsWith("principal");
    const h = ledger(
      loan(
        own ? [] : [line],
        [own ? line : "principal 9000 NTD", ...ZERO.slice(1)],
        [
          "Liabilities:Loan  amount",
          "Expenses:Interest  interest",
          "Expenses:Fees  fee",
          "Bank:Checking",
        ],
      ),
    );
    expect(codes(h)).toEqual([code]);
    const [d] = diagnostics(h, code);
    const text = h.data.get("main.hueke")?.text.slice(d?.span?.start) ?? "";
    expect(text.trimStart().startsWith(line)).toBe(true);
    expect(figures(h)).toBe(principal);
    const [first, second] = h.installments[0]?.periods ?? [];
    if (line.startsWith("fee")) expect(first?.fee.value).toBe("1.5");
    if (line.includes(" interest ")) expect(second?.interest.value).toBe("1.5");
    if (line.includes(" fee ")) expect(second?.fee.value).toBe("1.5");
    if (own) expect(h.installments[0]?.principal.value).toBe(line.split(" ")[1]);
  });
  it("use their accounts, commodities and entities", () => {
    const text = loan(
      [],
      ["principal 100.00 TOKEN", "count 2", "method zero-rate"],
      ["Liabilities:Loan  amount  @agent", "Assets:Tokens"],
      '%loan "Loan" @lender',
    );
    const h = ledger(text);
    expect(h.accounts.map((a) => a.id)).toEqual(
      expect.arrayContaining(["Liabilities:Loan", "Assets:Tokens"]),
    );
    expect(h.entities.map((e) => e.id)).toEqual(["lender", "agent"]);
    expect(h.commodities.find((c) => c.id === "TOKEN")?.precision).toBe(2);
    expect(codes(h, true)).toEqual(["name.inferred-commodity"]);
    const strict = ledger(`option strict account, commodity, entity\n\n${text}`);
    const messages = diagnostics(strict, "strict.undeclared").map((d) => d.message);
    for (const name of ["Liabilities:Loan", "Assets:Tokens", "TOKEN", "lender", "agent"])
      expect(messages.filter((m) => m.includes(name))).toHaveLength(1);
    expect(messages).toHaveLength(5);
    expect(strict.installments).toHaveLength(1);
  });
});

describe("template lines on accounts named like a keyword", () => {
  it.each([
    ["Account  amount", "Account"],
    ["Rules  -amount", "Rules"],
    ["Entity  amount", "Entity"],
    ["rules  amount", "rules"],
  ])("reads %s as a template line, not as a misspelled declaration", (line, account) => {
    const h = ledger(
      `account-root ${account} liability\n\n${loan(
        [],
        ["principal 12000 NTD", "count 12", "method zero-rate"],
        line.includes("-")
          ? ["Bank:Checking  amount", `${account}  -amount`]
          : [line, "Bank:Checking"],
      )}`,
    );
    expect(codes(h)).toEqual([]);
    expect(h.installments).toHaveLength(1);
    const [first] = plannedTransactions(h, { range: "2026-11", at: AT });
    expect(first?.transaction.postings.map((p) => p.account)).toContain(account);
  });
  it("reads one with the slots interest and fee", () => {
    const h = ledger(
      `account-root Rules expense\naccount-root Entity expense\n\n${loan(
        ["fee 10 NTD"],
        LOAN_TERMS,
        ["Liabilities:Loan  amount", "Rules  interest", "Entity  fee", "Bank:Checking"],
      )}`,
    );
    expect(codes(h)).toEqual([]);
    const [first] = plannedTransactions(h, { range: "2026-11", at: AT });
    expect(first?.transaction.postings.map((p) => p.account)).toEqual([
      "Liabilities:Loan",
      "Rules",
      "Entity",
      "Bank:Checking",
    ]);
  });
});

describe("a plan that does not load", () => {
  it("in an included module, with a warning", () => {
    const h = modules({
      "main.hueke": `${SHARED}include home.hueke\n`,
      "home.hueke": loan(),
    });
    expect(codes(h)).toEqual(["module.ignored-declaration"]);
    expect(diagnostics(h, "module.ignored-declaration")[0]).toMatchObject({
      source: "home.hueke",
      severity: "warning",
    });
    expect(h.installments).toEqual([]);
  });
  it("in a group ledger", () => {
    const group = `module shared "Trip"
    share @ME 1

option timezone Asia/Taipei
account-root Bank asset
commodity NTD
    precision 0

2026-10-15 * %hotel "Hotel"
    Expenses:Lodging   1000 NTD
    Bank:Card         -1000 NTD @ME

${loan()}`;
    const h = modules({
      "main.hueke": `option timezone Asia/Taipei
account-root Shared shared
commodity NTD
    precision 0
account Shared:trip
    source trip.hueke as trip
    self @ME
    map Expenses -> Expenses:Travel
    map Bank:Card -> Liabilities:Card
`,
      "trip.hueke": group,
    });
    expect(codes(h)).toEqual(["module.forbidden-record"]);
    expect(diagnostics(h, "module.forbidden-record")[0]?.source).toBe("trip.hueke");
    expect(h.installments).toEqual([]);
    expect(h.transactions).toHaveLength(1);
    const alone = modules({ "trip.hueke": group }, "trip.hueke");
    expect(codes(alone)).toEqual(["module.forbidden-record"]);
    expect(alone.installments).toEqual([]);
  });
  const SCHEDULE =
    "schedule %loan\n    from 2026-01-05\n    every 1 month\n    Expenses:Other  1 NTD\n    Assets:Cash\n\n";
  it.each([
    ["another plan", loan(["skip n1"])],
    ["a schedule", SCHEDULE],
    ["an account", "account Bank:Checking %loan\n\n"],
    ["a transaction", '2026-10-01 * %loan "Borrowed"\n\n'],
  ])("when %s has its anchor, in either order", (_, other) => {
    for (const text of [`${loan()}${other}`, `${other}${loan()}`]) {
      const h = ledger(text);
      expect(codes(h)).toEqual(["anchor.duplicate"]);
      expect(h.installments).toEqual([]);
      expect(h.schedules).toEqual([]);
      expect(() => periods(h, { cycle: "loan", at: AT })).toThrow();
      expect(planned(h, "2026-10..2028-01")).toEqual([]);
    }
  });
  it("when two plans have one anchor, its periods are those of neither", () => {
    const h = ledger(`${loan()}${loan()}${repaid('2026-11-05 * %loan/n1 "Paid"')}`);
    expect(codes(h).sort()).toEqual(["anchor.duplicate", "cycle.unknown-period"]);
    expect(h.transactions).toHaveLength(1);
  });
  const REST = ["principal 9000 NTD", "count 3", "method zero-rate"];
  const MISSING_FEE = zeroRate("9000 NTD", 3, ["fee 5 NTD"]);
  it.each([
    ["template.missing-slot", MISSING_FEE, true],
    ["installment.invalid-amount", zeroRate("0 NTD", 3), true],
    ["installment.invalid-amount", zeroRate("9000 NTD", 3, ["override n1 amount 8000 NTD"]), true],
    [
      "installment.unknown-cycle",
      zeroRate("9000 NTD", 3).replace("every 1 month", "follows nothing"),
      false,
    ],
    ["cycle.incomplete", zeroRate("9000 NTD", 3).replace("    every 1 month\n", ""), false],
    ["installment.too-few-periods", loan([], REST).replace("2026-11-05", "9998-11-05"), false],
  ])("for %s still has a name", (code, text, dated) => {
    const h = ledger(
      `${text}${repaid('2026-11-05 * %loan/n1 "Paid"')}${repaid('2026-11-06 * "Tagged" ^loan #installment:loan')}`,
    );
    expect(codes(h).sort()).toEqual([code, ...(dated ? [] : ["cycle.unknown-period"])].sort());
    expect(h.installments).toEqual([]);
    expect(installments(h, { at: "2026-12-31", all: true })).toEqual([]);
    const [paid, tagged] = h.transactions;
    if (dated) expect(paid?.id).toBe("loan/n1");
    expect(tagged?.tags).toEqual([{ scope: "installment", ref: { name: "loan" } }]);
    for (const p of tagged?.postings ?? []) expect(p.tags).toEqual(tagged?.tags);
    expect(tagged?.primaryTag).toBe("loan");
    expect(tagged).not.toHaveProperty("primaryTarget");
    // A period of a plan that is not loaded has no canonical form.
    const [item] = parse("new.hueke", '2026-11-05 %loan/n1 "Paid"\n').items;
    if (item?.kind !== "transaction") throw new Error("a transaction expected");
    expect(() => serialize(h, item)).toThrow("cannot serialize");
  });
  it.each(["whole", "daily"])("with first-period %s, which is reserved", (value) => {
    const h = ledger(`${loan([`first-period ${value}`])}${NEXT}`);
    expect(codes(h)).toEqual(["syntax.unsupported"]);
    expect(h.installments).toEqual([]);
    expect(h.transactions).toHaveLength(1);
  });
});

describe("parse errors", () => {
  const ZERO = ["principal 9000 NTD", "count 3", "method zero-rate"];
  const without = (key: string) =>
    loan(
      [],
      LOAN_TERMS.filter((l) => !l.startsWith(key)),
    );
  const terms = (...lines: string[]) =>
    loan(
      [],
      [
        ...LOAN_TERMS.filter((l) => !lines.some((x) => x.split(" ")[0] === l.split(" ")[0])),
        ...lines,
      ],
    );
  const header = (text: string) => loan([], LOAN_TERMS, LOAN_TEMPLATE, text);
  const line = (text: string) =>
    loan([], ZERO, ["Liabilities:Loan  amount", text, "Bank:Checking"]);
  it.each([
    ["no anchor", header('"Loan"')],
    ["a cleared mark on the header", header('* %loan "Loan"')],
    ["a planned mark on the header", header('! %loan "Loan"')],
    ["a cancelled mark on the header", header('# %loan "Loan"')],
    ["a time on the header", header('2026-11-05 %loan "Loan"')],
    ["a cleared mark after the anchor", header('%loan * "Loan"')],
    ["a cancelled mark after the anchor", header('%loan # "Loan"')],
    ["no principal", without("principal")],
    ["no count", without("count")],
    ["no method", without("method")],
    ["amortized without a rate", without("rate")],
    ["a principal without an amount", terms("principal")],
    ["a fee without an amount", loan(["fee"])],
    ["count 0", terms("count 0")],
    ["a count that is no whole number", terms("count 2.5")],
    ["a method there is not", terms("method interest-only")],
    ["a rate without a percent sign", terms("rate 12")],
    ["a rate with a sign", terms("rate -3%")],
    ["override rate with a sign", loan(["override n7..n12 rate -3%"])],
    ["a percent sign apart from its number", terms("rate 12 %")],
    ["a percent sign without a number", terms("rate %")],
    ["a rate without a value", terms("rate")],
    ["a periodic-rate there is not", loan(["periodic-rate monthly"])],
    ["a rounding there is not", loan(["rounding up"])],
    ["an absorb there is not", loan(["absorb middle"])],
    ["a first-period there is not", loan(["first-period half"])],
    ["follows with every", phone(["from 2026-10-12", "every 1 month"])],
    ["follows with a second from", phone(["from 2026-10-12", "from 2026-11-12"])],
    [
      "every before from",
      loan()
        .replace("    from 2026-11-05\n", "")
        .replace("every 1 month", "every 1 month\n    from 2026-11-05"),
    ],
    ["every twice in one segment", loan(["every 2 months"])],
    ["override rate with zero-rate", zeroRate("9000 NTD", 3, ["override n2 rate 6%"])],
    ["override rate without a percent sign", loan(["override n2 rate 6"])],
    ["override close", loan(["override n2 close 2026-12-08"])],
    ["override due", loan(["override n2 due +3 days"])],
    ["override principal", loan(["override n2 principal 1 NTD"])],
    ["override without a parameter", loan(["override n2 2026-12-08"])],
    ["override amount without a value", loan(["override n2 amount"])],
    ["override with a range mixing a label and a number", loan(["override 2026-12..n3 rate 6%"])],
    ["skip without a selector", loan(["skip"])],
    ["skip with two selectors", loan(["skip n1 n2"])],
    ["skip with a range mixing a label and a number", loan(["skip n1..2027-01"])],
    ["amount on two template lines", line("Assets:Other  amount")],
    ["a cost on a template line", line("Assets:Stock  10 AAPL {150 USD}")],
    ["a time on a template line", line("Expenses:Fees  10 NTD [2026-11-06]")],
    ["a mark on a template line", line("* Expenses:Fees  10 NTD")],
    ["an anchor on a template line", line("Expenses:Fees  10 NTD %fee")],
  ])("%s is parse.syntax, and the block is not loaded", (_, text) => {
    const h = ledger(`${text}${NEXT}`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.installments).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["Lunch"]);
  });
  it.each([
    ["until", "parse.unexpected-property", loan(["until 2027-10-05"])],
    ["due", "parse.unexpected-property", loan(["due +3 days"])],
    ["rate with zero-rate", "parse.unexpected-property", loan([], [...ZERO, "rate 12%"])],
    ["rate before method zero-rate", "parse.unexpected-property", loan([], ["rate 12%", ...ZERO])],
    [
      "periodic-rate with zero-rate",
      "parse.unexpected-property",
      loan([], [...ZERO, "periodic-rate nominal"]),
    ],
    [
      "a property after a template line",
      "parse.unexpected-property",
      loan([], ZERO, ["Liabilities:Loan  amount", "Bank:Checking", "fee 5 NTD"]),
    ],
    [
      "split under a template line",
      "parse.unexpected-property",
      loan([], ZERO, ["Liabilities:Loan  amount", "    split @NAT @AMY", "Bank:Checking"]),
    ],
    ["a from that names no day", "parse.invalid-time", loan().replace("2026-11-05", "2026-02-30")],
    [
      "an override date that names no day",
      "parse.invalid-time",
      loan(["override n2 date 2026-02-30"]),
    ],
    ["a principal without a commodity", "parse.invalid-number", terms("principal 12000")],
    [
      "override interest without a commodity",
      "parse.invalid-number",
      loan(["override n2 interest 100"]),
    ],
    ...[
      "principal 1 NTD",
      "count 3",
      "method amortized",
      "rate 6%",
      "periodic-rate nominal",
      "rounding down",
      "absorb last",
      "fee 0 NTD",
    ].map((l): [string, string, string] => {
      const key = l.split(" ")[0] ?? "";
      return [
        `${key} twice`,
        "parse.duplicate-property",
        loan(LOAN_TERMS.some((t) => t.startsWith(`${key} `)) ? [l] : [l, l]),
      ];
    }),
    ["follows twice", "parse.duplicate-property", phone(["follows card"])],
  ])("%s is %s, and the block is not loaded", (_, code, text) => {
    const h = ledger(`${text}${NEXT}`);
    expect(codes(h)).toEqual([code]);
    expect(h.installments).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["Lunch"]);
  });
  it.each(["follows", "follows %card"])("%s, without a plain anchor, does not load", (line) => {
    const h = ledger(`${phone(["from 2026-10-12"]).replace("follows card", line)}${NEXT}`);
    expect(codes(h)).toHaveLength(1);
    expect(h.installments).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["Lunch"]);
  });
});

describe("the transaction of a period", () => {
  const base = `${card()}${bought()}${phone()}`;
  const with_ = (text: string) => ledger(`${base}${text}`);
  it("names it with a number or a label, and the number is the ID", () => {
    for (const written of ["n3", "2026-12", "2026-12/1"]) {
      const h = with_(repaid(`2026-12-25 * %phone/${written} "Period 3"`));
      expect(codes(h)).toEqual([]);
      const t = h.transactions.find((x) => x.description === "Period 3");
      expect(t?.id).toBe("phone/n3");
      expect(t?.postings.map((p) => p.id)).toEqual(["phone/n3.1", "phone/n3.2"]);
      expect(periodOf(h, 3, "2026-12-25")).toMatchObject({
        label: "2026-12",
        realization: "fulfilled",
        transaction: "phone/n3",
      });
    }
  });
  it("names a later period of a month with its place", () => {
    const h = ledger(
      loan().replace("2026-11-05", "2026-11-02").replace("every 1 month", "every 2 weeks") +
        `2026-11-30 * %loan/2026-11/3 "Paid"\n    Liabilities:Loan  1066 NTD\n    Bank:Checking\n`,
    );
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.id).toBe("loan/n3");
    expect(periodOf(h, 3, "2026-11-30", "loan")?.realization).toBe("fulfilled");
  });
  it("is one transaction, whichever way two of them name the period", () => {
    const h = with_(
      `${repaid('2026-12-25 * %phone/n3 "One"')}${repaid('2026-12-26 * %phone/2026-12 "Two"')}`,
    );
    expect(codes(h)).toEqual(["anchor.duplicate"]);
    expect(h.transactions.map((t) => t.id)).toEqual(["~1", "~2", "~3"]);
    expect(periodOf(h, 3, "2026-12-26")?.realization).toBe("planned");
    // Neither defines the period, so neither is a repayment of the plan.
    expect(phoneAt(h, "2026-12-31")).toBe("phone 36000 0 36000 0/12");
  });
  it.each(["n13", "2026-09", "2026-12/2", "2027-10"])(
    "reports the period %s, which the plan lacks, and loads",
    (period) => {
      const h = with_(repaid(`2026-12-25 * %phone/${period} "Paid"`));
      expect(codes(h)).toEqual(["cycle.unknown-period"]);
      expect(h.transactions).toHaveLength(2);
      expect(phoneAt(h, "2026-12-31")).toBe("phone 36000 0 36000 0/12");
    },
  );
  it("counts a transaction of a period the plan lacks when it is tagged", () => {
    const h = with_(repaid('2026-12-25 * %phone/n13 "Paid" #installment:phone'));
    expect(codes(h)).toEqual(["cycle.unknown-period"]);
    expect(phoneAt(h, "2026-12-31")).toBe("phone 36000 3000 33000 0/12");
  });
  it("has the month of the period as accounting time, and cannot write another", () => {
    const late = with_(repaid('2027-01-04 * %phone/n3 "Late"'));
    expect(codes(late)).toEqual([]);
    expect(late.transactions[1]?.accounting.literal).toBe("2026-12");
    const written = with_(repaid('2026-12-25=2027-01 * %phone/n3 "Paid"'));
    expect(codes(written)).toEqual(["cycle.period-accounting-time"]);
    expect(written.transactions[1]?.accounting.literal).toBe("2026-12");
    expect(periodOf(written, 3, "2026-12-25")?.realization).toBe("fulfilled");
  });
  it("counts with its own date and amounts", () => {
    const h = with_(repaid('2026-10-28 * %phone/n1 "More"', "3500"));
    expect(codes(h)).toEqual([]);
    expect(periodOf(h, 1, "2026-10-28")).toMatchObject({
      date: "2026-10-28",
      realization: "fulfilled",
      amount: { value: "3000", commodity: "NTD" },
    });
    expect(phoneAt(h, "2026-10-28")).toBe("phone 36000 3500 32500 1/12");
  });
  it("skips the period when cancelled, and stands for it when planned", () => {
    const h = with_(
      `2026-10-25 # %phone/n1 "Waived"\n\n${repaid('2026-12-02 ! %phone/n2 "Paying late"', "3100")}`,
    );
    expect(codes(h)).toEqual([]);
    expect(periodOf(h, 1)).toMatchObject({ realization: "skipped", transaction: "phone/n1" });
    expect(periodOf(h, 2)).toMatchObject({ realization: "planned", date: "2026-12-02" });
    expect(planned(h, "2026-10..2026-12")).toEqual(["phone/n2 2026-12-02", "phone/n3 2026-12-25"]);
    const [late] = plannedTransactions(h, { range: "2026-12-02", at: AT });
    expect(late?.transaction.description).toBe("Paying late");
    expect(amounts(late)[0]).toBe("Liabilities:Installments 3100 NTD");
    // What is only planned or cancelled repays nothing.
    expect(phoneAt(h, "2026-12-31")).toBe("phone 36000 0 36000 0/12");
  });
  it("fulfils a period that skip names, and wins over an override of its date", () => {
    const h = ledger(
      `${card()}${bought()}${phone(["skip n1", "override n2 date 2026-11-30"])}${FIRST}${repaid('2026-11-27 * %phone/n2 "Paid"')}`,
    );
    expect(codes(h)).toEqual([]);
    expect(periodOf(h, 1, "2026-10-24")?.realization).toBe("skipped");
    expect(periodOf(h, 1, "2026-10-25")?.realization).toBe("fulfilled");
    expect(periodOf(h, 2, "2026-11-26")?.date).toBe("2026-11-30");
    expect(periodOf(h, 2, "2026-11-27")?.date).toBe("2026-11-27");
  });
  it("is missing for an overdue period, from the day after its date", () => {
    const h = with_("");
    expect(periodOf(h, 1, "2026-10-25")?.overdue).toBe(false);
    expect(periodOf(h, 1, "2026-10-26")?.overdue).toBe(true);
    const [p] = plannedTransactions(h, { range: "2026-10", at: "2026-10-26" });
    expect(p?.period.overdue).toBe(true);
  });
  it("may stand in an included module", () => {
    const h = modules({
      "main.hueke": `${SHARED}include 2026.hueke\n\n${base}`,
      "2026.hueke": FIRST,
    });
    expect(codes(h)).toEqual([]);
    expect(phoneAt(h, AT)).toBe("phone 36000 3000 33000 1/12");
  });
  const raw = (text: string): TransactionData => {
    const [item] = parse("new.hueke", text).items;
    if (item?.kind !== "transaction") throw new Error("a transaction expected");
    return item;
  };
  const PLAIN =
    '2026-12-25 * %phone/2026-12 "Period 3"\n    Assets:Cash  1 NTD\n    Bank:Checking\n';
  const WRITTEN = '2026-12-25 * %phone/n3 "Period 3"\n    Assets:Cash  1 NTD\n    Bank:Checking';
  it("is written with the number, however it was named", () => {
    const h = with_("");
    expect(serialize(h, raw(PLAIN))).toBe(`${WRITTEN}\n`);
    expect(serialize(h, raw(WRITTEN))).toBe(`${WRITTEN}\n`);
    expect(addTransaction(h, { source: "main.hueke", transaction: raw(PLAIN) }).text.trim()).toBe(
      WRITTEN,
    );
    const own = with_(PLAIN);
    expect(
      replaceTransaction(own, { id: "phone/n3", transaction: raw(PLAIN) }).text.trimEnd(),
    ).toBe(WRITTEN);
  });
  it("keeps a period the plan does not have as written", () => {
    const text = '2026-09-25 %phone/2026-09 "Before"\n';
    expect(serialize(with_(""), raw(text))).toBe(text);
  });
  it("and the purchase keep the tag when written", () => {
    const text =
      '2026-10-12 "Phone" #installment:phone\n    Assets:Cash  1 NTD\n    Bank:Checking\n';
    expect(serialize(with_(""), raw(text))).toBe(text);
  });
});

describe("the mark of a plan", () => {
  const header = (text: string, now?: string) =>
    ledger(loan([], LOAN_TERMS, LOAN_TEMPLATE, text), now === undefined ? {} : { now });
  it("is `!` after the anchor, and leaves its periods to be written", () => {
    const h = header('%loan ! "Loan" @lender', "2026-12-31");
    expect(codes(h)).toEqual([]);
    expect(h.installments[0]?.automatic).toBe(false);
    expect(h.transactions).toEqual([]);
    expect(periodOf(h, 1, "2026-12-31", "loan")).toMatchObject({
      realization: "planned",
      overdue: true,
    });
    expect(header('%loan "Loan"').installments[0]?.automatic).toBe(true);
  });
  it.each(['%loan ! ! "Loan"', '%loan "Loan" !'])(
    "is written once, before the description: %s is not loaded",
    (text) => {
      const h = header(text);
      expect(codes(h)).toEqual(["parse.token-order"]);
      expect(h.installments).toEqual([]);
    },
  );
});

describe("automatic posting", () => {
  it("gives a period its figures, its number and the tag of a plan", () => {
    const h = ledger(loan([], LOAN_TERMS, LOAN_TEMPLATE, '%loan "Loan" @lender #fixed'), {
      now: "2026-12-05",
    });
    expect(codes(h)).toEqual([]);
    expect(h.transactions.map((t) => t.id)).toEqual(["loan/n1", "loan/n2"]);
    const t = byId(h, "loan/n2");
    expect(lines(t)).toEqual([
      "Liabilities:Loan 955 NTD",
      "Expenses:Interest 111 NTD",
      "Bank:Checking -1066 NTD",
    ]);
    expect(t).toMatchObject({
      source: "main.hueke",
      span: h.installments[0]?.span,
      description: "Loan",
      refs: [{ role: "person", entity: "lender" }],
      occurrence: "occurred",
      status: "none",
      effective: { localDate: "2026-12-05" },
      accounting: { literal: "2026-12" },
      tags: [
        { scope: "tag", ref: { name: "fixed" } },
        { scope: "system", ref: { name: "installment" } },
      ],
    });
    expect(t).not.toHaveProperty("origin");
  });
  it("counts in the progress of the plan from each date on", () => {
    const h = ledger(`${card()}${bought()}${phone()}`, { now: "2026-11-25" });
    expect(phoneAt(h, "2026-10-24")).toBe("phone 36000 0 36000 0/12");
    expect(phoneAt(h, "2026-10-25")).toBe("phone 36000 3000 33000 1/12");
    expect(phoneAt(h, "2026-11-24")).toBe("phone 36000 3000 33000 1/12");
    expect(phoneAt(h, "2026-11-25")).toBe("phone 36000 6000 30000 2/12");
    // After today nothing more is posted, and nothing is overdue.
    expect(phoneAt(h, "2027-01-31")).toBe("phone 36000 6000 30000 2/12");
    expect(periodOf(h, 3, "2027-01-31")).toMatchObject({
      date: "2026-12-25",
      realization: "planned",
      overdue: false,
    });
  });
  it("leaves out what skip names or a transaction stands for", () => {
    const h = ledger(
      `${loan(["skip n2", "override n4 date 2027-01-31"])}2026-11-05 ! %loan/2026-11\n`,
      { now: "2027-01-31" },
    );
    expect(codes(h)).toEqual([]);
    const posted = h.transactions.filter((t) => t.occurrence === "occurred");
    expect(posted.map((t) => `${t.id} ${t.effective.localDate}`)).toEqual([
      "loan/n3 2027-01-05",
      "loan/n4 2027-01-31",
    ]);
  });

  const closed = (date: string, now?: string) =>
    ledger(
      `${card()}${bought()}${phone()}${date} * %card/2026-11 "Closed"\n`,
      now === undefined ? {} : { now },
    );
  it("goes by the day the card closed, once that is known", () => {
    const n2 = (h: Ledger) => byId(h, "phone/n2")?.effective.localDate;
    const early = closed("2026-11-23", "2026-11-23");
    expect(codes(early)).toEqual([]);
    expect(n2(early)).toBe("2026-11-23");
    expect(n2(closed("2026-11-27", "2026-11-27"))).toBe("2026-11-27");
    expect(phoneAt(closed("2026-11-27", "2026-11-27"), "2026-11-27")).toBe(
      "phone 36000 6000 30000 2/12",
    );
  });
  it("does not count a closing transaction dated after today", () => {
    const h = closed("2026-11-27", "2026-11-26");
    expect(codes(h)).toEqual([]);
    expect(byId(h, "phone/n2")?.effective.localDate).toBe("2026-11-25");
    expect(periodOf(h, 2, "2026-11-27")).toMatchObject({
      date: "2026-11-25",
      realization: "fulfilled",
    });
    expect(byId(closed("2026-11-23", "2026-11-22"), "phone/n2")).toBeUndefined();
  });
  it("reports a repayment that names no period beside the one posted by itself", () => {
    const text = `${card()}${bought()}${phone()}`;
    const h = ledger(`${text}${repaid('2026-10-27 * "Phone"')}`, { now: "2026-10-31" });
    expect(codes(h)).toEqual(["schedule.possible-duplicate"]);
    expect(diagnostics(h, "schedule.possible-duplicate")[0]).toMatchObject({
      severity: "warning",
      span: h.transactions.find((t) => t.effective.localDate === "2026-10-27")?.span,
    });
    expect(diagnostics(h, "schedule.possible-duplicate")[0]?.message).toContain("phone/n1");
    expect(balanceOf(h, "Liabilities:Installments", "2026-10-31")).toBe("-30000");
    expect(codes(ledger(`${text}${repaid('2026-10-27 * "Phone"')}`))).toEqual([]);
  });
  it("does not report a repayment tagged with the plan the period belongs to", () => {
    const again = (header: string, tag = "") =>
      codes(
        ledger(
          `${card()}${bought()}${phone()}${header}
    Liabilities:Installments   3000 NTD  ${tag}
    Liabilities:CreditCard    -3000 NTD\n`,
          { now: "2026-10-31" },
        ),
      ).filter((c) => c === "schedule.possible-duplicate");
    expect(again('2026-10-27 * "Early" #installment:phone')).toEqual([]);
    expect(again('2026-10-27 * "Early"', "#installment:phone")).toEqual([]);
    expect(again('2026-10-27 * "Early" #phone')).toHaveLength(1);
  });
  it("uses accounts only the template names", () => {
    const text = loan([], LOAN_TERMS, [
      "Liabilities:Scooter  amount",
      "Expenses:Interest  interest",
      "Assets:Wallet",
    ]);
    const h = ledger(text, { now: "2026-11-05" });
    expect(codes(h)).toEqual([]);
    expect(balanceOf(h, "Assets:Wallet", "2026-11-05")).toBe("-1066");
    const strict = ledger(text, { now: "2026-12-05", strict: true });
    expect(diagnostics(strict, "strict.undeclared")).toHaveLength(3);
  });
  it("reports a period that does not balance once for the plan", () => {
    const off = loan([], LOAN_TERMS, [
      "Liabilities:Loan  amount",
      "Expenses:Interest  interest",
      "Bank:Checking  -1000 NTD",
    ]);
    const h = ledger(off, { now: "2026-12-31" });
    expect(h.transactions).toHaveLength(2);
    expect(codes(h)).toEqual(["txn.unbalanced"]);
  });
});

describe("a period's transaction that writes only what differs", () => {
  const with_ = (text: string, extra: readonly string[] = []) => ledger(`${loan(extra)}${text}`);
  const n1 = (h: Ledger) => lines(byId(h, "loan/n1"));
  it("takes the period's own figures", () => {
    const h = with_("2026-12-07 * %loan/n2\n");
    expect(codes(h)).toEqual([]);
    expect(byId(h, "loan/n2")).toMatchObject({ description: "Loan", status: "cleared" });
    expect(lines(byId(h, "loan/n2"))).toEqual([
      "Liabilities:Loan 955 NTD",
      "Expenses:Interest 111 NTD",
      "Bank:Checking -1066 NTD",
    ]);
    // A label names the same period.
    expect(lines(byId(with_("2026-12-07 * %loan/2026-12\n"), "loan/n2"))).toEqual(
      lines(byId(h, "loan/n2")),
    );
  });
  it("replaces the line that differs", () => {
    const h = with_("2026-11-05 * %loan/n1\n    Expenses:Interest  125 NTD\n");
    expect(codes(h)).toEqual([]);
    expect(n1(h)).toEqual([
      "Liabilities:Loan 946 NTD",
      "Expenses:Interest 125 NTD",
      "Bank:Checking -1071 NTD",
    ]);
  });
  it("leaves out the line of an interest that is zero", () => {
    const h = with_("2026-11-05 * %loan/n1\n", ["override n1 interest 0 NTD"]);
    expect(codes(h)).toEqual([]);
    expect(n1(h)).toEqual(["Liabilities:Loan 946 NTD", "Bank:Checking -946 NTD"]);
    // The template of that period has no line to replace.
    const written = with_("2026-11-05 * %loan/n1\n    Expenses:Interest  5 NTD\n", [
      "override n1 interest 0 NTD",
    ]);
    expect(codes(written)).toEqual(["txn.unbalanced"]);
    expect(n1(written)).toEqual(["Expenses:Interest 5 NTD"]);
  });
  it.each(["Bank:Checking  -1066 NTD", "Bank:Checking"])(
    "gets no interest when it balances without, with %s",
    (bank) => {
      const h = with_(`2026-11-05 * %loan/n1\n    Liabilities:Loan  1066 NTD\n    ${bank}\n`);
      expect(codes(h)).toEqual([]);
      expect(n1(h)).toEqual(["Liabilities:Loan 1066 NTD", "Bank:Checking -1066 NTD"]);
      expect(byId(h, "loan/n1")).not.toHaveProperty("description");
    },
  );
  it("counts in the progress of the plan", () => {
    const h = ledger(`${card()}${bought()}${phone()}2026-10-25 * %phone/n1\n`);
    expect(phoneAt(h, AT)).toBe("phone 36000 3000 33000 1/12");
  });
});

describe("progress", () => {
  const base = `${card()}${bought()}${phone()}`;
  const with_ = (text: string) => {
    const h = ledger(`${base}${text}`);
    expect(codes(h)).toEqual([]);
    return h;
  };
  it("counts the transaction of a period with and without the tag, once", () => {
    const tagged = repaid('2026-10-25 * %phone/n1 "Period 1" #installment:phone');
    const posting = FIRST.replace("3000 NTD\n", "3000 NTD  #installment:phone\n");
    for (const text of [FIRST, tagged, posting])
      expect(phoneAt(with_(text), AT)).toBe("phone 36000 3000 33000 1/12");
  });
  it("counts a tagged repayment and a refund, but no other posting on the account", () => {
    const h = with_(
      FIRST +
        repaid('2026-10-28 * "Some more" #installment:phone', "5000") +
        '2026-10-29 * "Discount"\n    Liabilities:Installments  1000 NTD  #installment:phone\n    Assets:Equipment  -1000 NTD\n\n' +
        repaid('2026-10-30 * "Another debt"', "700"),
    );
    expect(phoneAt(h, "2026-10-31")).toBe("phone 36000 9000 27000 1/12");
  });
  it("counts postings up to at only", () => {
    const h = with_(`${FIRST}${repaid('2026-11-25 * %phone/n2 "Period 2"')}`);
    expect(phoneAt(h, "2026-10-11")).toBe("phone 0 0 0 0/12");
    expect(phoneAt(h, "2026-10-12")).toBe("phone 36000 0 36000 0/12");
    expect(phoneAt(h, "2026-10-25")).toBe("phone 36000 3000 33000 1/12");
    expect(phoneAt(h, "2026-11-24")).toBe("phone 36000 3000 33000 1/12");
    expect(phoneAt(h, "2026-11")).toBe("phone 36000 6000 30000 2/12");
  });
  it("counts occurred postings only, in the commodity of the principal", () => {
    const h = with_(
      repaid('2026-10-20 ! "Planned" #installment:phone') +
        repaid('2026-10-20 # "Cancelled" #installment:phone') +
        '2026-10-20 * "Dollars" #installment:phone\n    Liabilities:Installments  100 USD\n    Assets:Dollars  -100 USD\n\n' +
        '2026-10-21 * "Dollars borrowed" #installment:phone\n    Liabilities:Installments  -50 USD\n    Assets:Dollars  50 USD\n',
    );
    expect(phoneAt(h, "2026-12-31")).toBe("phone 36000 0 36000 0/12");
  });
  const PAID = repaid('2026-11-02 * "Paid off" #installment:phone', "36000");
  it("leaves out settled plans, unless all is true or they are named", () => {
    const h = ledger(`${base}${PAID}${loan()}`);
    expect(codes(h)).toEqual([]);
    const at = "2026-11-02";
    const settled = "phone 36000 36000 0 0/12 settled";
    const open = "loan 0 0 0 0/12";
    expect(installments(h, { at: "2026-11-01" }).map(progress)).toEqual([
      "phone 36000 0 36000 0/12",
      open,
    ]);
    // A plan whose debt is not written yet is not settled.
    expect(installments(h, { at }).map(progress)).toEqual([open]);
    expect(installments(h, { at, all: false }).map(progress)).toEqual([open]);
    expect(installments(h, { at, all: true }).map(progress)).toEqual([settled, open]);
    expect(installments(h, { at, installments: ["phone"] }).map(progress)).toEqual([settled]);
  });
  it("gives each period with its figures in the plan", () => {
    const h = ledger(loan());
    expect(installments(h, { at: "2026-11-06" })[0]?.periods[0]).toStrictEqual({
      cycle: "loan",
      n: 1,
      label: "2026-11",
      nominal: "2026-11-05",
      date: "2026-11-05",
      realization: "planned",
      overdue: true,
      rate: "0.12",
      amount: { value: "946", commodity: "NTD" },
      interest: { value: "120", commodity: "NTD" },
      fee: { value: "0", commodity: "NTD" },
    });
    expect(periodOf(ledger(EXAMPLE), 1)).not.toHaveProperty("rate");
  });
  it("reports a debt that is not the principal, over the whole ledger", () => {
    const h = ledger(
      `${card()}${bought("2026-10-12", "", "#installment:phone", "35000")}${phone()}`,
    );
    expect(codes(h)).toEqual(["installment.principal-mismatch"]);
    const [d] = diagnostics(h, "installment.principal-mismatch");
    expect(d).toMatchObject({ severity: "warning", source: "main.hueke" });
    expect(d?.span).toEqual(h.installments[0]?.span);
    expect(d?.message).toContain("35000");
    expect(d?.message).toContain("36000");
    expect(phoneAt(h, AT)).toBe("phone 35000 0 35000 0/12");
    const later = ledger(`${base}${bought("2030-01-01", "", "#installment:phone", "1000")}`);
    expect(codes(later)).toEqual(["installment.principal-mismatch"]);
  });
  it("reports no difference for a debt in several parts, with decimals, or not written", () => {
    const parts = ledger(
      `${card()}${bought("2026-10-12", "", "#installment:phone", "20000")}${bought("2026-10-13", "", "#installment:phone", "16000")}${phone()}`,
    );
    expect(codes(parts)).toEqual([]);
    const decimals = ledger(
      `${zeroRate("1000.50 USD", 2)}2026-10-12 * "Borrowed" #installment:loan\n    Bank:Checking  1000.50 USD\n    Liabilities:Loan  -1000.50 USD\n`,
    );
    expect(codes(decimals)).toEqual([]);
    expect(codes(ledger(loan()))).toEqual([]);
  });
});

describe("tags naming a plan", () => {
  const base = `${card()}${bought()}${phone()}`;
  it("have the plan as their target", () => {
    const h = ledger(`${base}${repaid('2026-10-20 * "Tagged" ^phone #phone #installment:phone')}`);
    expect(codes(h)).toEqual([]);
    const t = h.transactions[1];
    expect(t).toMatchObject({ primaryTag: "phone", primaryTarget: "phone" });
    expect(t?.tags).toEqual([
      { scope: "tag", ref: { name: "phone" }, target: "phone" },
      { scope: "installment", ref: { name: "phone" }, target: "phone" },
    ]);
    expect(descriptions(query(h).tags("installment:phone"))).toEqual([
      "Phone, 12 installments",
      "Tagged",
    ]);
  });
  it.each([
    ["nothing", "nothing"],
    ["an account", "card"],
    ["a schedule", "rent"],
    ["a transaction", "t_book"],
  ])("with the scope installment, naming %s, are a wrong target", (_, name) => {
    const others =
      "schedule %rent\n    from 2026-01-05\n    every 1 month\n    Expenses:Other  1 NTD\n    Assets:Cash\n\n" +
      '2026-10-01 * %t_book "Book"\n    Expenses:Other  1 NTD\n    Assets:Cash\n\n';
    for (const text of [
      repaid(`2026-10-20 * "Tagged" #installment:${name}`),
      repaid('2026-10-20 * "Tagged"').replace("3000 NTD\n", `3000 NTD  #installment:${name}\n`),
    ]) {
      const h = ledger(`${base}${others}${text}`);
      expect(codes(h)).toEqual(["tag.wrong-target"]);
      const t = h.transactions.find((x) => x.description === "Tagged");
      expect(t?.tags).toEqual([]);
      expect(t?.postings.flatMap((p) => p.tags)).toEqual([]);
      expect(phoneAt(h, AT)).toBe("phone 36000 0 36000 0/12");
    }
  });
  it("with a period are reserved", () => {
    const h = ledger(`${base}${repaid('2026-10-20 * "Tagged" #installment:phone/n1')}`);
    expect(codes(h)).toEqual(["syntax.unsupported"]);
    expect(h.transactions).toHaveLength(1);
  });
  it.each([
    ["on its header", phone([], TEMPLATE, '%phone "Phone" #phone')],
    ["with the scope installment on its header", phone([], TEMPLATE, "%phone #installment:phone")],
    ["as its primary tag", phone([], TEMPLATE, "%phone ^phone")],
    [
      "on a template line",
      phone([], ["Liabilities:Installments  amount #phone", TEMPLATE[1] ?? ""]),
    ],
  ])("written on the plan itself, %s, are self-references", (_, text) => {
    const h = ledger(`${card()}${bought()}${text}`);
    expect(codes(h)).toEqual(["tag.self-reference"]);
    const [plan] = h.installments;
    expect(plan?.tags).toEqual([]);
    expect(plan).not.toHaveProperty("primaryTag");
    expect(plan?.periods[0]?.postings.flatMap((p) => p.tags)).toEqual([]);
  });
});

describe("planned transactions of schedules and plans", () => {
  const rent = (from: string) =>
    `schedule %rent "Rent"\n    from ${from}\n    every 1 month\n    Expenses:Housing  15000 NTD\n    Bank:Checking\n\n`;
  it("are sorted by time, then schedules before plans, whichever is declared first", () => {
    const h = ledger(`${loan()}${rent("2026-11-05")}`);
    const expected = [
      "rent/2026-11 2026-11-05",
      "loan/n1 2026-11-05",
      "rent/2026-12 2026-12-05",
      "loan/n2 2026-12-05",
    ];
    expect(planned(h, "2026-11..2026-12")).toEqual(expected);
    expect(planned(h, "2026-11..2026-12", AT, ["loan", "rent"])).toEqual(expected);
    const later = ledger(`${loan()}${rent("2026-11-06")}`);
    expect(planned(later, "2026-11")).toEqual(["loan/n1 2026-11-05", "rent/2026-11 2026-11-06"]);
  });
  it("of plans on one day are sorted by the order declared, then by number", () => {
    const h = ledger(
      loan(["override n1..n2 date 2026-12-05"], LOAN_TERMS, LOAN_TEMPLATE, "%b") +
        loan([], LOAN_TERMS, LOAN_TEMPLATE, "%a"),
    );
    expect(planned(h, "2026-12")).toEqual([
      "b/n1 2026-12-05",
      "b/n2 2026-12-05",
      "a/n2 2026-12-05",
    ]);
  });
  it("keep those asked for", () => {
    const h = ledger(`${loan()}${rent("2026-11-05")}`);
    expect(planned(h, "2026-11", AT, ["loan"])).toEqual(["loan/n1 2026-11-05"]);
    expect(planned(h, "2026-11", AT, ["rent"])).toEqual(["rent/2026-11 2026-11-05"]);
    expect(planned(h, "2026-11", AT, [])).toHaveLength(2);
  });
  it("keep the accounting month of a period moved to another one", () => {
    const h = ledger(loan(["override n2 date 2027-01-03"]));
    expect(planned(h, "2026-12")).toEqual([]);
    const [p] = plannedTransactions(h, { range: "2027-01-03", at: AT });
    expect(p?.transaction.id).toBe("loan/n2");
    expect(p?.transaction.accounting.literal).toBe("2026-12");
  });
});

describe("periods of a plan", () => {
  it("without a range end with the first one dated after at, and with one are its months", () => {
    const h = ledger(EXAMPLE);
    expect(periods(h, { cycle: "phone", at: "2026-11-26" }).map(brief)).toEqual([
      "1 2026-10 2026-10-25 fulfilled",
      "2 2026-11 2026-11-25 planned overdue",
      "3 2026-12 2026-12-25 planned",
    ]);
    expect(periods(h, { cycle: "phone", at: AT, range: "2027-08..2028-12" }).map(brief)).toEqual([
      "11 2027-08 2027-08-25 planned",
      "12 2027-09 2027-09-25 planned",
    ]);
    expect(periods(h, { cycle: "phone", at: "2030-01-01" })).toHaveLength(12);
  });
});

describe("errors the API throws", () => {
  const h = ledger(EXAMPLE);
  it("installments: before init, a bad time, a time of day, an anchor that names no plan", () => {
    expect(() => installments(new Hueke(), { at: AT })).toThrow();
    expect(() => installments(h, { at: "2026-13" })).toThrow(/parse\.invalid-time/);
    expect(() => installments(h, { at: "2026-10-25T12:00" })).toThrow(/query\.time-of-day/);
    for (const anchor of ["nothing", "card", "phone/n1"])
      expect(() => installments(h, { at: AT, installments: ["phone", anchor] })).toThrow();
  });
  it("plannedTransactions: a period of a plan, and a billing cycle", () => {
    for (const anchor of ["phone/n1", "card"])
      expect(() =>
        plannedTransactions(h, { range: "2026-11", at: AT, schedules: [anchor] }),
      ).toThrow();
  });
  it("periodRange: a plan's period", () => {
    for (const anchor of ["phone/n1", "phone/2026-11"])
      expect(() => periodRange(h, { anchor, at: AT })).toThrow();
  });
});
