// docs/core/schedules.md, and docs/dsl/records.md, "Schedules"
import { describe, expect, it } from "vitest";
import {
  addTransaction,
  balance,
  check,
  Hueke,
  markStatus,
  parse,
  periodRange,
  periods,
  plannedTransactions,
  query,
  replaceTransaction,
  serialize,
  setOccurrence,
} from "../../srcs/index.js";
import type {
  Hueke as Ledger,
  Diagnostic,
  Period,
  PlannedTransaction,
  TextPatch,
  Transaction,
  TransactionData,
} from "../../srcs/index.js";
import { balanceOf, codes, descriptions, diagnostics, ledger, modules, SHARED } from "./ledger.js";

const TEMPLATE = ["Expenses:Housing   15000 NTD", "Bank:Checking     -15000 NTD"];
const MONTHLY = ["from 2026-09-05", "every 1 month"];

/** A schedule: its header after the keyword, its cycle lines, and its template lines. */
const schedule = (
  cycle: readonly string[] = MONTHLY,
  template: readonly string[] = TEMPLATE,
  header = '%rent "Rent"',
): string => `schedule ${header}\n${[...cycle, ...template].map((l) => `    ${l}\n`).join("")}`;

/** The schedule of the example, with more cycle lines. */
const rent = (extra: readonly string[] = [], template = TEMPLATE): string =>
  schedule(
    [...MONTHLY, "skip 2026-12", "override 2027-01 date 2027-01-08", ...extra],
    template,
    '%rent "Rent" @landlord',
  );

const PAID = `
2026-09-05 * %rent/2026-09 "September rent"
    Expenses:Housing   15000 NTD
    Bank:Checking     -15000 NTD

2026-10-06 * %rent/2026-10 "October rent, with a repair"
    Expenses:Housing   15800 NTD
    Bank:Checking     -15800 NTD
`;

/** A transaction with the header given, of 15500 NTD. */
const paid = (header: string): string =>
  `\n${header}\n    Expenses:Housing   15500 NTD\n    Bank:Checking     -15500 NTD\n`;

const EXAMPLE = `${rent()}${PAID}`;
const RANGE = "2026-11..2027-01";
const AT = "2026-11-20";

/** A period as "n label date realization", with "overdue" when it is. */
const brief = (p: Period): string =>
  `${String(p.n)} ${p.label} ${p.date} ${p.realization}${p.overdue === true ? " overdue" : ""}`;

const listed = (h: Ledger, at = AT, range?: string, cycle = "rent"): string[] =>
  periods(h, { cycle, at, ...(range !== undefined && { range }) }).map(brief);

const periodOf = (h: Ledger, label: string, at = AT): Period | undefined =>
  periods(h, { cycle: "rent", at, range: label.slice(0, 7) }).find((p) => p.label === label);

/** The planned transactions as "id date", with "overdue" when the period is. */
const planned = (h: Ledger, range = RANGE, at = AT, schedules?: readonly string[]): string[] =>
  plannedTransactions(h, { range, at, ...(schedules && { schedules }) }).map(
    ({ period, transaction: t }) =>
      `${t.id} ${t.effective.localDate}${period.overdue === true ? " overdue" : ""}`,
  );

/** The postings of a transaction as "account value commodity". */
const lines = (t: Transaction | undefined): string[] =>
  (t?.postings ?? []).map((x) => `${x.account} ${x.amount.value} ${x.amount.commodity}`);

const amounts = (p: PlannedTransaction | undefined): string[] => lines(p?.transaction);

const byId = (h: Ledger, id: string): Transaction | undefined =>
  h.transactions.find((t) => t.id === id);

/** The IDs of the transactions, those of the schedule's periods first to last. */
const ids = (h: Ledger): string[] => h.transactions.map((t) => t.id);

const tagNames = (x: Pick<Transaction, "tags"> | undefined): string[] =>
  (x?.tags ?? []).map((t) => (t.scope === "tag" ? t.ref.name : `${t.scope}:${t.ref.name}`));

const NEXT = '\n2026-10-12 * "Lunch"\n    Expenses:Food  180 NTD\n    Assets:Cash\n';

describe("the example", () => {
  const h = ledger(EXAMPLE);
  it("has no diagnostics", () => {
    expect(codes(h)).toEqual([]);
  });
  it("lists its periods", () => {
    expect(listed(h, AT, "2026-09..2027-01")).toEqual([
      "1 2026-09 2026-09-05 fulfilled",
      "2 2026-10 2026-10-06 fulfilled",
      "3 2026-11 2026-11-05 planned overdue",
      "4 2026-12 2026-12-05 skipped",
      "5 2027-01 2027-01-08 planned",
    ]);
  });
  it("gives a planned transaction for each planned period in the range", () => {
    const list = plannedTransactions(h, { range: RANGE, at: AT });
    expect(planned(h)).toEqual(["rent/2026-11 2026-11-05 overdue", "rent/2027-01 2027-01-08"]);
    for (const p of list)
      expect(amounts(p)).toEqual(["Expenses:Housing 15000 NTD", "Bank:Checking -15000 NTD"]);
  });
  it("counts no planned period in a balance", () => {
    expect(balanceOf(h, "Expenses:Housing", "2027-12-31")).toBe("30800");
    expect(
      balance(h).find((r) => r.account === "Expenses:Housing" && !r.subtotal)?.amounts,
    ).toEqual([{ value: "30800", commodity: "NTD" }]);
  });
  it("skips a period whose transaction is cancelled", () => {
    const waived = ledger(`${EXAMPLE}\n2026-11-05 # %rent/2026-11 "Waived"\n`);
    expect(codes(waived)).toEqual([]);
    expect(periodOf(waived, "2026-11")?.realization).toBe("skipped");
    expect(planned(waived)).toEqual(["rent/2027-01 2027-01-08"]);
  });
  it("takes a planned transaction in the ledger in place of the template", () => {
    const late = ledger(`${EXAMPLE}${paid('2026-11-25 ! %rent/2026-11 "Paying late"')}`);
    expect(codes(late)).toEqual([]);
    expect(periodOf(late, "2026-11")).toMatchObject({
      date: "2026-11-25",
      realization: "planned",
      overdue: false,
    });
    const [november] = plannedTransactions(late, { range: "2026-11", at: AT });
    expect(november?.transaction.description).toBe("Paying late");
    expect(amounts(november)).toEqual(["Expenses:Housing 15500 NTD", "Bank:Checking -15500 NTD"]);
  });
  it("fulfils a period that skip names, when it happened after all", () => {
    const after = ledger(`${EXAMPLE}${paid('2026-12-05 * %rent/2026-12 "Paid after all"')}`);
    expect(codes(after)).toEqual([]);
    expect(periodOf(after, "2026-12", "2026-12-31")?.realization).toBe("fulfilled");
  });
  it("reports a skip that names a period before from, and every period stays", () => {
    const text = `${schedule([...MONTHLY, "skip 2026-08"])}${PAID}`;
    const early = ledger(text);
    expect(codes(early)).toEqual(["cycle.unknown-period"]);
    expect(listed(early, AT, "2026-08..2026-12")).toEqual([
      "1 2026-09 2026-09-05 fulfilled",
      "2 2026-10 2026-10-06 fulfilled",
      "3 2026-11 2026-11-05 planned overdue",
      "4 2026-12 2026-12-05 planned",
    ]);
  });
  it("reports a template that does not balance once, on the declaration", () => {
    const text = `${rent([], ["Expenses:Housing   15000 NTD", "Bank:Checking     -14000 NTD"])}${PAID}`;
    const off = ledger(text, { prelude: "" });
    const found = diagnostics(off, "txn.unbalanced");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ source: "main.hueke", span: { start: 0 } });
    expect(amounts(plannedTransactions(off, { range: "2026-11", at: AT })[0])).toEqual([
      "Expenses:Housing 15000 NTD",
      "Bank:Checking -14000 NTD",
    ]);
  });
});

describe("the example with now", () => {
  const h = ledger(EXAMPLE, { now: AT });
  it("posts the period up to it, and plans the one after it", () => {
    expect(codes(h)).toEqual([]);
    expect(periodOf(h, "2026-11")).toMatchObject({
      date: "2026-11-05",
      realization: "fulfilled",
      transaction: "rent/2026-11",
      overdue: false,
    });
    expect(byId(h, "rent/2026-11")).toMatchObject({ occurrence: "occurred", status: "none" });
    expect(
      balance(h).find((r) => r.account === "Expenses:Housing" && !r.subtotal)?.amounts,
    ).toEqual([{ value: "45800", commodity: "NTD" }]);
    expect(periodOf(h, "2027-01", "2027-01-31")).toMatchObject({
      realization: "planned",
      overdue: false,
    });
  });
  it("posts nothing of a schedule marked `!`", () => {
    const waiting = ledger(EXAMPLE.replace("%rent", "%rent !"), { now: AT });
    expect(codes(waiting)).toEqual([]);
    expect(ids(waiting)).toEqual(["rent/2026-09", "rent/2026-10"]);
    expect(listed(waiting, AT, "2026-09..2027-01")).toEqual(
      listed(ledger(EXAMPLE), AT, "2026-09..2027-01"),
    );
    expect(periodOf(waiting, "2026-11")).toMatchObject({ realization: "planned", overdue: true });
    expect(planned(waiting)).toEqual(planned(ledger(EXAMPLE)));
  });
});

describe("the examples of other amounts and of a possible duplicate", () => {
  const BOTH = [
    "override 2027-01.. posting Expenses:Housing 16000 NTD",
    "override 2027-01.. posting Bank:Checking -16000 NTD",
  ];
  const housing = (h: Ledger): string[] =>
    plannedTransactions(h, { range: "2026-11..2027-03", at: AT }).map(
      (p) => `${p.transaction.id} ${amounts(p).join(", ")}`,
    );
  const each = (to: number, bank = -to) => [
    "rent/2026-11 Expenses:Housing 15000 NTD, Bank:Checking -15000 NTD",
    ...["01", "02", "03"].map(
      (m) => `rent/2027-${m} Expenses:Housing ${String(to)} NTD, Bank:Checking ${String(bank)} NTD`,
    ),
  ];
  it("a rent increase changes that period and every later one", () => {
    const h = ledger(`${rent(BOTH)}${PAID}`);
    expect(codes(h)).toEqual([]);
    expect(housing(h)).toEqual(each(16000));
  });
  it("one line of the two leaves the template unbalanced, reported once on the declaration", () => {
    const h = ledger(`${rent(BOTH.slice(0, 1))}${PAID}`, { now: "2027-03-31" });
    expect(codes(h)).toEqual(["txn.unbalanced"]);
    expect(diagnostics(h, "txn.unbalanced")[0]?.span).toEqual(h.schedules[0]?.span);
    expect(housing(ledger(`${rent(BOTH.slice(0, 1))}${PAID}`))).toEqual(each(16000, -15000));
  });
  it("an account no template line is on changes nothing", () => {
    const h = ledger(`${rent(["override 2027-01.. posting Assets:Cash 16000 NTD"])}${PAID}`);
    expect(codes(h)).toEqual(["template.unknown-account"]);
    expect(housing(h)).toEqual(each(15000));
  });
  it("a payment of the same amounts that names no period counts besides it", () => {
    const text = `${EXAMPLE}
2026-11-03 "Rent"
    Expenses:Housing   15000 NTD
    Bank:Checking     -15000 NTD
`;
    const h = ledger(text, { now: AT });
    expect(codes(h)).toEqual(["schedule.possible-duplicate"]);
    expect(balanceOf(h, "Expenses:Housing", AT)).toBe("60800");
  });
});

describe("the example of what is written for a period", () => {
  const NOW = "2026-11-21";
  const POWER = schedule(
    ["from 2026-08-20", "every 1 month"],
    ["Expenses:Utilities   1200 NTD", "Bank:Checking"],
    '%power "Electricity" @TAIPOWER',
  );
  const with_ = (text = "") => ledger(`${POWER}\n${text}`, { now: NOW });
  const november = (h: Ledger) => byId(h, "power/2026-11");
  const TAIPOWER = [{ role: "person", entity: "TAIPOWER" }];

  it("nothing: posted by itself, not cleared", () => {
    const h = with_();
    expect(codes(h)).toEqual([]);
    expect(november(h)).toMatchObject({
      status: "none",
      occurrence: "occurred",
      effective: { localDate: "2026-11-20" },
    });
    expect(lines(november(h))).toEqual(["Expenses:Utilities 1200 NTD", "Bank:Checking -1200 NTD"]);
  });
  it("only the header: the template, cleared", () => {
    const h = with_("2026-11-20 * %power/2026-11\n");
    expect(codes(h)).toEqual([]);
    expect(november(h)).toMatchObject({
      status: "cleared",
      description: "Electricity",
      refs: TAIPOWER,
      effective: { localDate: "2026-11-20" },
    });
    expect(lines(november(h))).toEqual(["Expenses:Utilities 1200 NTD", "Bank:Checking -1200 NTD"]);
    expect(november(h)?.postings.map((p) => p.status)).toEqual(["cleared", "cleared"]);
  });
  it("another amount: the balancing line follows it", () => {
    const h = with_("2026-11-20 * %power/2026-11\n    Expenses:Utilities  1320 NTD\n");
    expect(codes(h)).toEqual([]);
    expect(november(h)).toMatchObject({ description: "Electricity", refs: TAIPOWER });
    expect(lines(november(h))).toEqual(["Expenses:Utilities 1320 NTD", "Bank:Checking -1320 NTD"]);
  });
  it("complete postings: nothing is taken from the template", () => {
    const h = with_(
      "2026-11-20 * %power/2026-11\n    Expenses:Utilities  1320 NTD\n    Assets:Cash\n",
    );
    expect(codes(h)).toEqual([]);
    expect(lines(november(h))).toEqual(["Expenses:Utilities 1320 NTD", "Assets:Cash -1320 NTD"]);
    expect(november(h)?.refs).toEqual([]);
    expect(november(h)).not.toHaveProperty("description");
  });
  it("an account the template does not have: as written, and unbalanced", () => {
    const h = with_("2026-11-20 * %power/2026-11\n    Assets:Cash  -1320 NTD\n");
    expect(codes(h)).toEqual(["txn.unbalanced"]);
    expect(lines(november(h))).toEqual(["Assets:Cash -1320 NTD"]);
    expect(november(h)?.refs).toEqual([]);
  });
  it("a planned mark: the period waits, with the template's postings", () => {
    const h = with_("2026-11-20 ! %power/2026-11\n");
    expect(codes(h)).toEqual([]);
    expect(listed(h, NOW, "2026-11", "power")).toEqual(["4 2026-11 2026-11-20 planned overdue"]);
    const [p] = plannedTransactions(h, { range: "2026-11", at: NOW });
    expect(amounts(p)).toEqual(["Expenses:Utilities 1200 NTD", "Bank:Checking -1200 NTD"]);
    expect(balanceOf(h, "Expenses:Utilities", NOW)).toBe("3600");
  });
  it("a cancelled mark: skipped, and nothing is posted or taken", () => {
    const h = with_("2026-11-20 # %power/2026-11\n");
    expect(codes(h)).toEqual([]);
    expect(listed(h, NOW, "2026-11", "power")).toEqual(["4 2026-11 2026-11-20 skipped"]);
    expect(november(h)).toMatchObject({ occurrence: "cancelled", postings: [], refs: [] });
    expect(november(h)).not.toHaveProperty("description");
    expect(balanceOf(h, "Expenses:Utilities", NOW)).toBe("3600");
  });
});

describe("a schedule in the ledger", () => {
  const TRIP = '\n2026-08-01 %home "Moving"\n';
  const text = `schedule %rent "Rent" @landlord ^home #fixed #home
    ;; contract: 2026/lease.pdf
    from 2026-09-05
    every 1 month
    skip 2026-12
    override 2027-01 date 2027-01-08
    Expenses:Housing   15000 NTD  @agent #deductible
        ;; room: 3F
        - Rent  = 14000 NTD
        - Water  = 1000 NTD
    Bank:Checking
${TRIP}`;
  const h = ledger(text);
  const s = h.schedules[0];

  it("holds what is written, with its template", () => {
    expect(codes(h)).toEqual([]);
    expect(h.schedules).toHaveLength(1);
    expect(s).toMatchObject({
      id: "rent",
      source: "main.hueke",
      description: "Rent",
      refs: [{ role: "person", entity: "landlord" }],
      primaryTag: "home",
      primaryTarget: "home",
      meta: { contract: "2026/lease.pdf" },
      cycle: {
        segments: [{ from: "2026-09-05", every: { n: 1, unit: "month" } }],
        overrides: [{ from: "2027-01", param: "date", date: "2027-01-08" }],
        skips: [{ from: "2026-12" }],
      },
    });
    expect(s?.span).toBeDefined();
    expect(s?.cycle).not.toHaveProperty("count");
    expect(s?.cycle).not.toHaveProperty("until");
    expect(s?.tags).toEqual([
      { scope: "tag", ref: { name: "fixed" } },
      { scope: "tag", ref: { name: "home" }, target: "home" },
    ]);
  });
  it("has template postings without an ID, a time or a status", () => {
    expect(s?.postings.map((p) => [p.account, p.amount.value, p.amount.commodity])).toEqual([
      ["Expenses:Housing", "15000", "NTD"],
      ["Bank:Checking", "-15000", "NTD"],
    ]);
    for (const p of s?.postings ?? [])
      for (const key of ["id", "transaction", "effective", "status", "origin"])
        expect(p).not.toHaveProperty(key);
    expect(s?.postings[0]).toMatchObject({
      refs: [{ role: "person", entity: "agent" }],
      meta: { room: "3F" },
      breakdown: [{ name: "Rent" }, { name: "Water" }],
    });
  });
  it("gives each planned transaction its header, not its metadata", () => {
    const [p] = plannedTransactions(h, { range: "2026-11", at: AT });
    expect(p?.period).toStrictEqual({
      cycle: "rent",
      n: 3,
      label: "2026-11",
      nominal: "2026-11-05",
      date: "2026-11-05",
      realization: "planned",
      overdue: true,
    });
    const t = p?.transaction;
    expect(t).toMatchObject({
      id: "rent/2026-11",
      source: "main.hueke",
      span: s?.span,
      description: "Rent",
      occurrence: "planned",
      status: "none",
      primaryTag: "home",
      primaryTarget: "home",
      refs: [{ role: "person", entity: "landlord" }],
      meta: {},
    });
    expect(t?.effective.localDate).toBe("2026-11-05");
    expect(t?.accounting.literal).toBe("2026-11");
    expect(t?.tags).toEqual(s?.tags);
    expect(t).not.toHaveProperty("origin");
  });
  it("gives its planned postings the line's own parts, and the header's tags too", () => {
    const postings =
      plannedTransactions(h, { range: "2026-11", at: AT })[0]?.transaction.postings ?? [];
    expect(postings.map((p) => [p.id, p.transaction, p.effective.localDate])).toEqual([
      ["rent/2026-11.1", "rent/2026-11", "2026-11-05"],
      ["rent/2026-11.2", "rent/2026-11", "2026-11-05"],
    ]);
    expect(postings[0]).toMatchObject({
      refs: [{ role: "person", entity: "agent" }],
      meta: { room: "3F" },
      breakdown: [{ name: "Rent" }, { name: "Water" }],
    });
    expect(postings.map((p) => p.tags.map((t) => t.ref.name).sort())).toEqual([
      ["deductible", "fixed", "home"],
      ["fixed", "home"],
    ]);
  });
  it("leaves out what is not written", () => {
    const plain = ledger(schedule(MONTHLY, TEMPLATE, "%rent"));
    expect(plain.schedules[0]).toMatchObject({ refs: [], tags: [], meta: {} });
    const t = plannedTransactions(plain, { range: "2026-11", at: AT })[0]?.transaction;
    for (const key of ["description", "primaryTag", "primaryTarget"]) {
      expect(plain.schedules[0]).not.toHaveProperty(key);
      expect(t).not.toHaveProperty(key);
    }
    expect(plain.schedules[0]?.cycle).not.toHaveProperty("skips");
  });
  it("stands in source order among the others", () => {
    const two = ledger(
      `${schedule(MONTHLY, TEMPLATE, "%b")}\n${schedule(MONTHLY, TEMPLATE, "%a")}`,
    );
    expect(two.schedules.map((x) => x.id)).toEqual(["b", "a"]);
  });
});

describe("the cycle of a schedule", () => {
  const until = (h: Ledger, at = "2028-12-31"): string[] =>
    periods(h, { cycle: "rent", at }).map((p) => `${String(p.n)} ${p.label} ${p.date}`);

  it("ends after count periods", () => {
    const h = ledger(schedule([...MONTHLY, "count 3"]));
    expect(codes(h)).toEqual([]);
    expect(until(h)).toEqual([
      "1 2026-09 2026-09-05",
      "2 2026-10 2026-10-05",
      "3 2026-11 2026-11-05",
    ]);
    expect(planned(h, "2026-11..2027-12", AT)).toEqual(["rent/2026-11 2026-11-05 overdue"]);
  });
  it("keeps a period on the day of until, and none after it", () => {
    expect(until(ledger(schedule([...MONTHLY, "until 2026-10-05"])))).toEqual([
      "1 2026-09 2026-09-05",
      "2 2026-10 2026-10-05",
    ]);
    expect(until(ledger(schedule([...MONTHLY, "until 2026-10-04"])))).toEqual([
      "1 2026-09 2026-09-05",
    ]);
  });
  it("has no end without count and until", () => {
    const h = ledger(schedule());
    expect(planned(h, "2040-03", AT)).toEqual(["rent/2040-03 2040-03-05"]);
  });
  it("changes its dates with a new segment, and numbers go on", () => {
    const h = ledger(schedule([...MONTHLY, "from 2026-11-20", "every 1 month"]));
    expect(codes(h)).toEqual([]);
    expect(listed(h, "2026-09-01", "2026-10..2026-12")).toEqual([
      "2 2026-10 2026-10-05 planned",
      "3 2026-11 2026-11-20 planned",
      "4 2026-12 2026-12-20 planned",
    ]);
    const [december] = plannedTransactions(h, { range: "2026-12", at: "2026-09-01" });
    expect(amounts(december)).toEqual(["Expenses:Housing 15000 NTD", "Bank:Checking -15000 NTD"]);
  });
  it("labels the later periods of a month with their place", () => {
    const h = ledger(
      `${schedule(["from 2026-11-02", "every 2 weeks"])}${paid('2026-11-17 * %rent/2026-11/2 "Second"')}`,
    );
    expect(codes(h)).toEqual([]);
    expect(listed(h, AT, "2026-11..2026-12")).toEqual([
      "1 2026-11 2026-11-02 planned overdue",
      "2 2026-11/2 2026-11-17 fulfilled",
      "3 2026-11/3 2026-11-30 planned",
      "4 2026-12 2026-12-14 planned",
      "5 2026-12/2 2026-12-28 planned",
    ]);
    const list = plannedTransactions(h, { range: "2026-11", at: AT });
    expect(list.map(({ transaction: t }) => [t.id, t.accounting.literal])).toEqual([
      ["rent/2026-11", "2026-11"],
      ["rent/2026-11/3", "2026-11"],
    ]);
  });
  it("replaces a schedule that ends with another one, with its own anchor", () => {
    const h = ledger(
      `${schedule([...MONTHLY, "until 2026-11-30"])}\n${schedule(
        ["from 2026-12-05", "every 1 month"],
        ["Expenses:Housing  16000 NTD", "Bank:Checking"],
        '%rent-2 "Rent"',
      )}`,
    );
    expect(codes(h)).toEqual([]);
    expect(
      plannedTransactions(h, { range: "2026-11..2026-12", at: AT }).map((p) => [
        p.transaction.id,
        ...amounts(p),
      ]),
    ).toEqual([
      ["rent/2026-11", "Expenses:Housing 15000 NTD", "Bank:Checking -15000 NTD"],
      ["rent-2/2026-12", "Expenses:Housing 16000 NTD", "Bank:Checking -16000 NTD"],
    ]);
  });
  it("skips a range of labels or numbers, both ends included; skip may repeat", () => {
    const h = ledger(
      schedule([...MONTHLY, "skip 2026-10..2026-11", "skip n5..n6", "skip 2027-04"]),
    );
    expect(codes(h)).toEqual([]);
    expect(listed(h, "2026-09-01", "2026-09..2027-04").map((x) => x.split(" ")[3])).toEqual([
      "planned",
      "skipped",
      "skipped",
      "planned",
      "skipped",
      "skipped",
      "planned",
      "skipped",
    ]);
    expect(planned(h, "2026-09..2027-04", "2026-09-01")).toEqual([
      "rent/2026-09 2026-09-05",
      "rent/2026-12 2026-12-05",
      "rent/2027-03 2027-03-05",
    ]);
  });
  it.each(["skip 2026-08..2026-10", "skip n3..n1", "skip n13", "override n13 date 2027-10-01"])(
    "ignores the line %s, naming a period a cycle of 12 lacks",
    (line) => {
      const text = schedule([...MONTHLY, "count 12", line]);
      const h = ledger(text, { prelude: "option timezone Asia/Taipei\n" });
      const found = diagnostics(h, "cycle.unknown-period");
      expect(found).toHaveLength(1);
      expect(h.data.get("main.hueke")?.text.slice(found[0]?.span?.start).startsWith(line)).toBe(
        true,
      );
      expect(planned(h, "2026-09..2027-12", "2026-09-01")).toHaveLength(12);
    },
  );
  it("moves the periods an override selects, by label, number or range; the later line wins", () => {
    const h = ledger(
      schedule([
        ...MONTHLY,
        "override 2026-10 date 2026-10-08",
        "override n3..n4 date 2026-12-10",
        "override 2026-12 date 2026-12-11",
      ]),
    );
    expect(codes(h)).toEqual([]);
    expect(listed(h, "2026-09-01", "2026-09..2027-01")).toEqual([
      "1 2026-09 2026-09-05 planned",
      "2 2026-10 2026-10-08 planned",
      "3 2026-11 2026-12-10 planned",
      "4 2026-12 2026-12-11 planned",
      "5 2027-01 2027-01-05 planned",
    ]);
  });
  it("keeps the label and the accounting time of a period moved to another month", () => {
    const h = ledger(
      schedule([
        ...MONTHLY,
        "override 2026-11 date 2026-12-20",
        "override 2027-02 date 2027-01-28",
      ]),
    );
    expect(codes(h)).toEqual([]);
    expect(planned(h, "2026-11", AT)).toEqual([]);
    expect(planned(h, "2027-02", AT)).toEqual([]);
    expect(planned(h, "2026-12..2027-01", AT)).toEqual([
      "rent/2026-12 2026-12-05",
      "rent/2026-11 2026-12-20",
      "rent/2027-01 2027-01-05",
      "rent/2027-02 2027-01-28",
    ]);
    const moved = plannedTransactions(h, { range: "2026-12-20", at: AT })[0]?.transaction;
    expect(moved?.accounting.literal).toBe("2026-11");
    // `periods` goes by the month of the label, not by the date.
    expect(listed(h, AT, "2026-11")).toEqual(["3 2026-11 2026-12-20 planned"]);
  });
  it("warns about a segment with no period", () => {
    const h = ledger(
      schedule([...MONTHLY, "from 2026-09-20", "every 1 month", "until 2026-12-31"]),
    );
    expect(codes(h)).toEqual(["cycle.empty-segment"]);
    expect(listed(h, "2026-09-01", "2026-09")).toEqual(["1 2026-09 2026-09-20 planned"]);
  });
});

describe("other amounts for some periods", () => {
  const FILLED = ["Expenses:Housing  15000 NTD", "Bank:Checking"];
  const to = (selector: string, amount: string, account = "Expenses:Housing") =>
    `override ${selector} posting ${account} ${amount}`;
  const with_ = (extra: readonly string[], template: readonly string[] = FILLED) =>
    schedule([...MONTHLY, ...extra], template);
  /** The amount of the first line in each period of the range. */
  const firsts = (h: Ledger, range = "2026-09..2027-02"): string[] =>
    plannedTransactions(h, { range, at: "2026-09-01" }).map(
      (p) => p.transaction.postings[0]?.amount.value ?? "",
    );
  /** The changes as "first-last amounts". */
  const changes = (h: Ledger): string[] =>
    (h.schedules[0]?.changes ?? []).map(
      (c) =>
        `${String(c.first)}-${String(c.last ?? "")} ${c.postings.map((p) => p.amount.value).join(" ")}`,
    );
  it.each([
    ["one label", "2026-11", ["15000", "15000", "16000", "15000", "15000", "15000"], "3-3"],
    ["one number", "n3", ["15000", "15000", "16000", "15000", "15000", "15000"], "3-3"],
    [
      "a range of labels",
      "2026-10..2026-12",
      ["15000", "16000", "16000", "16000", "15000", "15000"],
      "2-4",
    ],
    ["a range of numbers", "n2..n4", ["15000", "16000", "16000", "16000", "15000", "15000"], "2-4"],
    ["a label on", "2027-01..", ["15000", "15000", "15000", "15000", "16000", "16000"], "5-"],
    ["a number on", "n5..", ["15000", "15000", "15000", "15000", "16000", "16000"], "5-"],
  ])("selects %s", (_, selector, expected, range) => {
    const h = ledger(with_([to(selector, "16000 NTD")]));
    expect(codes(h)).toEqual([]);
    expect(firsts(h)).toEqual(expected);
    expect(changes(h)).toEqual([`${range} 16000 -16000`]);
    expect(h.schedules[0]?.postings.map((p) => p.amount.value)).toEqual(["15000", "-15000"]);
  });
  it("goes on to the end of a cycle that has one, and beyond every range without one", () => {
    const ends = ledger(with_(["count 6", to("n5..", "16000 NTD")]));
    expect(codes(ends)).toEqual([]);
    expect(firsts(ends, "2026-09..2027-12")).toEqual([
      ...Array<string>(4).fill("15000"),
      ...Array<string>(2).fill("16000"),
    ]);
    expect(firsts(ledger(with_([to("n5..", "16000 NTD")])), "2040-01")).toEqual(["16000"]);
  });
  it("takes the later line where two name one account for a period", () => {
    const wide = to("2026-10..", "16000 NTD");
    const narrow = to("2026-12", "17000 NTD");
    const later = ledger(with_([wide, narrow]));
    expect(codes(later)).toEqual([]);
    expect(changes(later)).toEqual(["2-3 16000 -16000", "4-4 17000 -17000", "5- 16000 -16000"]);
    expect(firsts(later)).toEqual(["15000", "16000", "16000", "17000", "16000", "16000"]);
    const earlier = ledger(with_([narrow, wide]));
    expect(codes(earlier)).toEqual([]);
    expect(firsts(earlier)).toEqual(["15000", ...Array<string>(5).fill("16000")]);
  });
  it("puts lines on several accounts together, period by period", () => {
    const parts = ["Expenses:Housing  14000 NTD", "Expenses:Water  1000 NTD", "Bank:Checking"];
    const h = ledger(
      with_([to("n4..", "1200 NTD", "Expenses:Water"), to("n2..n5", "14500 NTD")], parts),
    );
    expect(codes(h)).toEqual([]);
    expect(changes(h)).toEqual([
      "2-3 14500 1000 -15500",
      "4-5 14500 1200 -15700",
      "6- 14000 1200 -15200",
    ]);
  });
  it("keeps the rest of the line, with its tags resolved, in the whole template", () => {
    const text = `${with_(
      [to("n2..", "16000 NTD")],
      ["Expenses:Housing  15000 NTD  @agent #home", "    ;; room: 3F", "Bank:Checking"],
    )}\n2026-08-01 %home "Moving"\n`;
    const h = ledger(text);
    expect(codes(h)).toEqual([]);
    const [s] = h.schedules;
    expect(s?.changes).toHaveLength(1);
    expect(s?.changes?.[0]).not.toHaveProperty("last");
    const [line] = s?.changes?.[0]?.postings ?? [];
    expect(line).toMatchObject({
      account: "Expenses:Housing",
      amount: { value: "16000", commodity: "NTD" },
      refs: [{ role: "person", entity: "agent" }],
      tags: [{ scope: "tag", ref: { name: "home" }, target: "home" }],
      meta: { room: "3F" },
    });
    expect(line?.tags).toEqual(s?.postings[0]?.tags);
    for (const key of ["id", "transaction", "effective", "status", "origin"])
      expect(line).not.toHaveProperty(key);
  });
  /** The line a diagnostic stands on, trimmed. */
  const lineOf = (h: Ledger, d: Diagnostic | undefined): string | undefined =>
    h.data.get("main.hueke")?.text.slice(d?.span?.start).split("\n")[0]?.trim();
  it("reports what is wrong only with the changed amounts", () => {
    const text = (extra: readonly string[]) =>
      with_(extra, [
        "Expenses:Housing   15000 NTD",
        "    - Rent  = 15000 NTD",
        "Bank:Checking     -15000 NTD",
      ]);
    expect(codes(ledger(text([])))).toEqual([]);
    const h = ledger(text([to("n3..", "500 USD"), to("n3..", "-500 USD", "Bank:Checking")]));
    expect(codes(h)).toEqual(["breakdown.commodity-mismatch"]);
    expect(changes(h)).toEqual(["3- 500 -500"]);
  });
  it("reports what is wrong whatever the amounts once, not again for each change", () => {
    const h = ledger(
      with_(
        [to("n2", "16000 NTD"), to("n4", "17000 NTD"), to("n6..", "18000 NTD")],
        ["Expenses:Housing  15000 NTD", "    - Rent  = 500 USD", "Bank:Checking"],
      ),
    );
    expect(h.schedules[0]?.changes).toHaveLength(3);
    expect(codes(h)).toEqual(["breakdown.commodity-mismatch"]);
  });
  it.each([
    [false, "name.inferred-commodity"],
    [true, "strict.undeclared"],
  ])("reports a commodity only it names on its own line (strict: %s)", (strict, code) => {
    const line = to("n2..", "500 PTS");
    const h = ledger(with_([line]), { strict });
    const found = diagnostics(h, code).filter((d) => d.message.includes("PTS"));
    expect(found.map((d) => lineOf(h, d))).toEqual([line]);
    const [s] = h.schedules;
    expect(s?.changes?.[0]?.postings[0]?.amount).toEqual({ value: "500", commodity: "PTS" });
    // The postings of the change are still the template's lines.
    expect(s?.postings[0]?.span).toBeDefined();
    expect(s?.changes?.[0]?.postings.map((p) => p.span)).toEqual(s?.postings.map((p) => p.span));
  });
  it("leaves changes out when there are none", () => {
    for (const extra of [[], ["override n2 date 2026-10-08"], [to("n2", "5 NTD", "Assets:Cash")]])
      expect(ledger(with_(extra)).schedules[0]).not.toHaveProperty("changes");
  });
  it("reads an expression and an alias", () => {
    const h = ledger(
      `commodity NTD\n    precision 0\n    alias NT$ prefix\n\n${with_([
        to("n2", "(15000 + 500) NTD"),
        to("n3", "NT$ 16,000"),
      ])}`,
    );
    expect(codes(h)).toEqual([]);
    expect(changes(h)).toEqual(["2-2 15500 -15500", "3-3 16000 -16000"]);
  });
  it("goes for the periods posted by themselves", () => {
    const h = ledger(with_([to("2026-10..", "16000 NTD")]), { now: AT });
    expect(codes(h)).toEqual([]);
    expect(h.transactions.map((t) => `${t.id} ${lines(t).join(", ")}`)).toEqual([
      "rent/2026-09 Expenses:Housing 15000 NTD, Bank:Checking -15000 NTD",
      "rent/2026-10 Expenses:Housing 16000 NTD, Bank:Checking -16000 NTD",
      "rent/2026-11 Expenses:Housing 16000 NTD, Bank:Checking -16000 NTD",
    ]);
    expect(balanceOf(h, "Expenses:Housing", AT)).toBe("47000");
  });
  it("goes together with a date for the same period", () => {
    const h = ledger(with_(["override n2 date 2026-10-08", to("n2", "16000 NTD")]));
    expect(codes(h)).toEqual([]);
    expect(planned(h, "2026-10", "2026-09-01")).toEqual(["rent/2026-10 2026-10-08"]);
    expect(firsts(h, "2026-10")).toEqual(["16000"]);
  });
  it("reports a change that does not balance once, however many there are and are posted", () => {
    const h = ledger(with_([to("n2", "16000 NTD"), to("n4..", "17000 NTD")], TEMPLATE), {
      now: "2027-03-31",
    });
    expect(codes(h)).toEqual(["txn.unbalanced"]);
  });
  it.each([
    ["no template line", ["Expenses:Housing  15000 NTD", "Bank:Checking"], "Assets:Cash"],
    [
      "more than one",
      ["Expenses:Housing  14000 NTD", "Expenses:Housing  1000 NTD", "Bank:Checking"],
      "Expenses:Housing",
    ],
  ])("ignores a line whose account %s is on", (_, template, account) => {
    const line = to("n2..", "16000 NTD", account);
    const h = ledger(with_([line, to("n3", "-9 NTD", "Bank:Checking")], template));
    const found = diagnostics(h, "template.unknown-account");
    expect(found).toHaveLength(1);
    expect(found[0]?.severity).toBe("error");
    expect(h.data.get("main.hueke")?.text.slice(found[0]?.span?.start).startsWith(line)).toBe(true);
    // The other line still counts.
    expect(h.schedules[0]?.changes?.map((c) => [c.first, c.last])).toEqual([[3, 3]]);
  });
  it.each(["n13", "n13..", "2026-08..", "2026-08..2026-10", "n3..n1"])(
    "ignores a line for %s, which a cycle of 12 lacks",
    (selector) => {
      const h = ledger(with_(["count 12", to(selector, "16000 NTD")]));
      expect(codes(h)).toEqual(["cycle.unknown-period"]);
      expect(h.schedules[0]).not.toHaveProperty("changes");
      expect(firsts(h)).toEqual(Array<string>(6).fill("15000"));
    },
  );
  it.each(["1,00 NTD", "(1/0) NTD", "16000"])("does not load with the amount %s", (amount) => {
    const line = to("n2..", amount);
    const h = ledger(`${with_([line])}${NEXT}`, { now: AT });
    expect(codes(h)).toEqual(["parse.invalid-number"]);
    const at = diagnostics(h, "parse.invalid-number")[0]?.span?.start;
    expect(h.data.get("main.hueke")?.text.slice(at).startsWith(line)).toBe(true);
    expect(h.schedules).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["Lunch"]);
  });
  it("checks an amount's decimal places on its own line", () => {
    const line = to("n2..", "16000.5 NTD");
    const h = ledger(with_([line]), { now: AT });
    const found = diagnostics(h, "posting.excess-precision");
    expect(codes(h)).toEqual(["posting.excess-precision"]);
    expect(h.data.get("main.hueke")?.text.slice(found[0]?.span?.start).startsWith(line)).toBe(true);
  });
  it("is what a transaction that writes only what differs takes", () => {
    const parts = [
      "Expenses:Housing  14000 NTD  #flat",
      "Expenses:Water  1000 NTD",
      "Bank:Checking",
    ];
    const text = `${schedule([...MONTHLY, to("n3..", "14500 NTD")], parts, '%rent "Rent" #fixed')}
2026-10-05 * %rent/2026-10
    Expenses:Water  1300 NTD

2026-11-05 * %rent/2026-11
    Expenses:Water  1300 NTD

2026-12-05 * %rent/2026-12
`;
    const h = ledger(text);
    expect(codes(h)).toEqual([]);
    expect(lines(byId(h, "rent/2026-10"))).toEqual([
      "Expenses:Housing 14000 NTD",
      "Expenses:Water 1300 NTD",
      "Bank:Checking -15300 NTD",
    ]);
    const november = byId(h, "rent/2026-11");
    expect(lines(november)).toEqual([
      "Expenses:Housing 14500 NTD",
      "Expenses:Water 1300 NTD",
      "Bank:Checking -15800 NTD",
    ]);
    expect(tagNames(november)).toEqual(["fixed"]);
    expect(november?.postings.map(tagNames)).toEqual([["flat", "fixed"], ["fixed"], ["fixed"]]);
    const december = byId(h, "rent/2026-12");
    expect(lines(december)[0]).toBe("Expenses:Housing 14500 NTD");
    expect(december?.postings.map(tagNames)).toEqual([["flat", "fixed"], ["fixed"], ["fixed"]]);
  });
});

describe("a schedule that does not load", () => {
  it.each([
    ["without from", ["count 3"]],
    ["with a segment without every", [...MONTHLY, "from 2027-01-05"]],
  ])("%s has no periods, and its anchor still names a schedule", (_, cycle) => {
    const h = ledger(`${schedule(cycle)}${paid('2026-11-05 * %rent/2026-11 "Paid"')}`);
    expect(codes(h).sort()).toEqual(["cycle.incomplete", "cycle.unknown-period"]);
    expect(h.schedules).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["Paid"]);
    expect(() => periods(h, { cycle: "rent", at: AT })).toThrow();
    expect(plannedTransactions(h, { range: RANGE, at: AT })).toEqual([]);
  });
  it.each([
    ["two lines omit their amount", ["Expenses:Housing", "Bank:Checking"]],
    [
      "the other lines are in two commodities",
      ["Expenses:Housing  100 NTD", "Expenses:Other  1 USD", "Bank:Checking"],
    ],
    ["the only line omits it", ["Bank:Checking"]],
  ])("when %s", (_, template) => {
    const h = ledger(`${schedule(MONTHLY, template)}${paid('2026-11-05 * %rent/2026-11 "Paid"')}`);
    expect(diagnostics(h, "txn.amount-not-inferable")).toHaveLength(1);
    expect(codes(h)).not.toContain("syntax.unsupported");
    expect(h.schedules).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["Paid"]);
  });
  it("when its anchor is defined by two schedules, in either order", () => {
    const early = schedule(["from 2026-01-05", "every 1 month"]);
    const late = schedule();
    const outcomes = [
      [early, late],
      [late, early],
    ].map((both) => {
      // The period is one only the earlier cycle has.
      const h = ledger(
        `${both.join("\n")}${paid('2026-02-05 * %rent/2026-02 "Paid"')}${paid('2026-11-06 * "Tagged" #rent')}`,
      );
      expect(codes(h).sort()).toEqual(["anchor.duplicate", "cycle.unknown-period"]);
      expect(h.schedules).toEqual([]);
      expect(() => periods(h, { cycle: "rent", at: AT })).toThrow();
      expect(plannedTransactions(h, { range: RANGE, at: AT })).toEqual([]);
      return h.transactions.map((t) => [t.id, t.description, t.accounting.literal, t.tags]);
    });
    expect(outcomes[0]?.map((t) => t[1])).toEqual(["Paid", "Tagged"]);
    expect(outcomes[0]?.[1]?.[3]).toEqual([{ scope: "tag", ref: { name: "rent" } }]);
    expect(outcomes[1]).toEqual(outcomes[0]);
  });
  it("when an account with a billing cycle has its anchor, in either order", () => {
    const account =
      "account Liabilities:Card %rent\n    statement\n        from 2026-01-25\n        every 1 month\n";
    const outcomes = [
      [account, schedule()],
      [schedule(), account],
    ].map((both) => {
      // One period only the billing cycle has, and one both have.
      const h = ledger(
        `${both.join("\n")}${paid('2026-02-25 * %rent/2026-02 "One"')}${paid('2026-11-05 * %rent/2026-11 "Both"')}`,
      );
      expect(codes(h).sort()).toEqual([
        "anchor.duplicate",
        "cycle.unknown-period",
        "cycle.unknown-period",
      ]);
      expect(h.schedules).toEqual([]);
      expect(h.accounts.find((a) => a.id === "Liabilities:Card")).not.toHaveProperty("anchor");
      expect(() => periods(h, { cycle: "rent", at: AT })).toThrow();
      return h.transactions.map((t) => [t.id, t.description, t.accounting.literal]);
    });
    expect(outcomes[0]?.map((t) => t[1])).toEqual(["One", "Both"]);
    expect(outcomes[1]).toEqual(outcomes[0]);
  });
  it("when a transaction or an account has its anchor too", () => {
    const both = ledger(`${schedule()}${paid('2026-11-05 * %rent "Paid"')}`);
    expect(codes(both)).toEqual(["anchor.duplicate"]);
    expect(both.schedules).toEqual([]);
    expect(both.transactions.map((t) => t.id)).toEqual(["~1"]);
    const account = ledger(`${schedule()}\naccount Bank:Checking %rent\n`);
    expect(codes(account)).toEqual(["anchor.duplicate"]);
    expect(account.schedules).toEqual([]);
    expect(account.accounts.find((a) => a.id === "Bank:Checking")).not.toHaveProperty("anchor");
  });
  it("in an included module, with a warning", () => {
    const h = modules({
      "main.hueke": `${SHARED}include home.hueke\n${paid('2026-11-05 * %rent/2026-11 "Paid"')}`,
      "home.hueke": schedule(),
    });
    expect(codes(h).sort()).toEqual(["module.ignored-declaration", "syntax.unsupported"]);
    expect(diagnostics(h, "module.ignored-declaration")[0]).toMatchObject({
      source: "home.hueke",
      severity: "warning",
    });
    expect(h.schedules).toEqual([]);
    expect(h.transactions).toEqual([]);
  });
  it("in a group ledger", () => {
    const group = `module shared "Trip"
    share @ME 1

option timezone Asia/Taipei
account-root Pay asset
commodity NTD
    precision 0

2026-10-15 * %hotel "Hotel"
    Expenses:Lodging   1000 NTD
    Pay:Card          -1000 NTD @ME

${schedule()}`;
    const h = modules({
      "main.hueke": `option timezone Asia/Taipei
account-root Shared shared
commodity NTD
    precision 0
account Shared:trip
    source trip.hueke as trip
    self @ME
    map Expenses -> Expenses:Travel
    map Pay:Card -> Liabilities:Card
`,
      "trip.hueke": group,
    });
    expect(codes(h)).toEqual(["module.forbidden-record"]);
    expect(diagnostics(h, "module.forbidden-record")[0]?.source).toBe("trip.hueke");
    expect(h.schedules).toEqual([]);
    expect(h.transactions).toHaveLength(1);
    const alone = modules({ "trip.hueke": group }, "trip.hueke");
    expect(codes(alone)).toEqual(["module.forbidden-record"]);
    expect(alone.schedules).toEqual([]);
  });
  it("with follows, which is reserved", () => {
    const h = ledger(`${schedule([...MONTHLY, "follows card"])}${NEXT}`);
    expect(codes(h)).toEqual(["syntax.unsupported"]);
    expect(h.schedules).toEqual([]);
    expect(h.transactions).toHaveLength(1);
  });
});

describe("parse errors", () => {
  const cycle = (...lines: string[]) => schedule([...MONTHLY, ...lines]);
  const line = (text: string) => schedule(MONTHLY, [text, "Bank:Checking"]);
  it.each([
    ["no anchor", schedule(MONTHLY, TEMPLATE, '"Rent"')],
    ["a cleared mark on the header", schedule(MONTHLY, TEMPLATE, '* %rent "Rent"')],
    ["a planned mark on the header", schedule(MONTHLY, TEMPLATE, '! %rent "Rent"')],
    ["a cancelled mark on the header", schedule(MONTHLY, TEMPLATE, '# %rent "Rent"')],
    ["a time on the header", schedule(MONTHLY, TEMPLATE, '2026-09-05 %rent "Rent"')],
    ["no template lines", schedule(MONTHLY, [])],
    ["override close", cycle("override 2026-10 close 2026-10-08")],
    ["override due", cycle("override 2026-10 due +3 days")],
    ["override without a value", cycle("override 2026-10 date")],
    ["override without a parameter", cycle("override 2026-10 2026-10-08")],
    [
      "override with a range mixing a label and a number",
      cycle("override 2026-10..n3 date 2026-10-08"),
    ],
    ["override date with a range without an end", cycle("override 2026-10.. date 2026-10-08")],
    ["override date from a number on", cycle("override n2.. date 2026-10-08")],
    [
      "override posting with a range and no end after it",
      cycle("override 2026-11..2026-12.. posting Expenses:Housing 16000 NTD"),
    ],
    [
      "override posting with a range of numbers and no end after it",
      cycle("override n3..n4.. posting Expenses:Housing 16000 NTD"),
    ],
    [
      "override posting with a range of nothing",
      cycle("override .. posting Expenses:Housing 16000 NTD"),
    ],
    ["override posting without an account", cycle("override n2 posting 16000 NTD")],
    ["override posting without an amount", cycle("override n2 posting Expenses:Housing")],
    [
      "override posting with a range without a start",
      cycle("override ..n2 posting Expenses:Housing 16000 NTD"),
    ],
    [
      "override posting under a statement",
      "account Liabilities:Card %card\n    statement\n        from 2026-01-25\n        every 1 month\n" +
        "        override 2026-10.. posting Liabilities:Card 5 NTD\n",
    ],
    [
      "override posting on an installment plan",
      "installment %phone\n    principal 36000 NTD\n    count 12\n    method zero-rate\n" +
        "    from 2026-10-25\n    every 1 month\n    override n2 posting Bank:Checking -5 NTD\n" +
        "    Liabilities:Installments  amount\n    Bank:Checking\n",
    ],
    ["skip with no selector", cycle("skip")],
    ["skip with two selectors", cycle("skip 2026-10 2026-11")],
    ["skip with a word", cycle("skip december")],
    ["skip with a range without an end", cycle("skip 2026-10..")],
    ["skip with a range of three", cycle("skip 2026-10..2026-11..2026-12")],
    ["skip with a range mixing a label and a number", cycle("skip 2026-10..n3")],
    ["every before from", schedule(["every 1 month", "from 2026-09-05"])],
    ["every twice in one segment", cycle("every 2 months")],
    ["every 0 months", schedule(["from 2026-09-05", "every 0 months"])],
    ["count 0", cycle("count 0")],
    ["a cost on a template line", line("Assets:Stock  10 AAPL {150 USD}")],
    ["a time on a template line", line("Expenses:Housing  15000 NTD [2026-09-06]")],
    ["a mark on a template line", line("* Expenses:Housing  15000 NTD")],
    ["a cleared mark after the anchor", schedule(MONTHLY, TEMPLATE, '%rent * "Rent"')],
    ["a cancelled mark after the anchor", schedule(MONTHLY, TEMPLATE, '%rent # "Rent"')],
    ["a planned mark on a rule", 'rule %fee ! "Fee"\n    from 2026-09-05\n'],
    ["an anchor on a template line", line("Expenses:Housing  15000 NTD %deposit")],
  ])("%s is parse.syntax, and the block is not loaded", (_, text) => {
    const h = ledger(`${text}${NEXT}`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.schedules).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["Lunch"]);
  });
  it.each([
    ["due", "parse.unexpected-property", cycle("due +3 days")],
    [
      "a cycle property after a template line",
      "parse.unexpected-property",
      schedule(MONTHLY, [...TEMPLATE, "count 3"]),
    ],
    [
      "split under a template line",
      "parse.unexpected-property",
      schedule(MONTHLY, ["Expenses:Housing  15000 NTD", "    split @NAT @AMY", "Bank:Checking"]),
    ],
    [
      "paid-by under a template line",
      "parse.unexpected-property",
      schedule(MONTHLY, ["Expenses:Housing  15000 NTD", "    paid-by @NAT", "Bank:Checking"]),
    ],
    ["count twice", "parse.duplicate-property", cycle("count 3", "count 4")],
    ["until twice", "parse.duplicate-property", cycle("until 2027-01-01", "until 2027-02-01")],
    [
      "a from that names no day",
      "parse.invalid-time",
      schedule(["from 2026-02-30", "every 1 month"]),
    ],
    [
      "an override date that names no day",
      "parse.invalid-time",
      cycle("override n2 date 2026-02-30"),
    ],
    ["the slot amount", "template.unknown-slot", line("Expenses:Housing  amount")],
    ["the slot interest", "template.unknown-slot", line("Expenses:Housing  interest")],
    ["a negated slot", "template.unknown-slot", line("Expenses:Housing  -fee")],
  ])("%s is %s, and the block is not loaded", (_, code, text) => {
    const h = ledger(`${text}${NEXT}`);
    expect(codes(h)).toEqual([code]);
    expect(h.schedules).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["Lunch"]);
  });
});

describe("the mark of a schedule", () => {
  it("is `!` after the anchor, and says that it posts nothing by itself", () => {
    const automatic = (header: string) => {
      const h = ledger(schedule(MONTHLY, TEMPLATE, header));
      expect(codes(h)).toEqual([]);
      return h.schedules[0]?.automatic;
    };
    expect(automatic('%rent "Rent"')).toBe(true);
    expect(automatic('%rent ! "Rent" @landlord #fixed')).toBe(false);
    expect(automatic("%rent !")).toBe(false);
  });
  it.each(['%rent ! ! "Rent"', '%rent "Rent" !'])(
    "is written once, before the description: %s is not loaded",
    (header) => {
      const h = ledger(`${schedule(MONTHLY, TEMPLATE, header)}${NEXT}`, { now: AT });
      expect(codes(h)).toEqual(["parse.token-order"]);
      expect(h.schedules).toEqual([]);
      expect(descriptions(h.transactions)).toEqual(["Lunch"]);
    },
  );
});

describe("templates", () => {
  const first = (h: Ledger) => plannedTransactions(h, { range: "2026-11", at: AT })[0];
  it("fill in one omitted amount", () => {
    const h = ledger(
      schedule(
        ["from 2026-08-20", "every 1 month"],
        ["Expenses:Utilities   1200 NTD", "Bank:Checking"],
        '%power "Electricity" @TAIPOWER',
      ),
    );
    expect(codes(h)).toEqual([]);
    expect(first(h)?.transaction.id).toBe("power/2026-11");
    expect(amounts(first(h))).toEqual(["Expenses:Utilities 1200 NTD", "Bank:Checking -1200 NTD"]);
  });
  it("fill it in from a price", () => {
    const h = ledger(schedule(MONTHLY, ["Assets:Dollars  100 USD @ 32 NTD", "Bank:Checking"]));
    expect(codes(h)).toEqual([]);
    expect(amounts(first(h))).toEqual(["Assets:Dollars 100 USD", "Bank:Checking -3200 NTD"]);
    expect(first(h)?.transaction.postings[0]?.price).toEqual({ value: "3200", commodity: "NTD" });
  });
  it("are checked for decimal places and whole items, once each", () => {
    const decimals = ledger(schedule(MONTHLY, ["Expenses:Housing  100.5 NTD", "Bank:Checking"]));
    expect(codes(decimals)).toEqual(["posting.excess-precision"]);
    expect(amounts(first(decimals))[0]).toBe("Expenses:Housing 100.5 NTD");
    const items = ledger(
      schedule(MONTHLY, ["Assets:Gear  1.5 camera-01 @@ 100 NTD", "Bank:Checking  -100 NTD"]),
    );
    expect(codes(items)).toEqual(["item.fractional"]);
    expect(items.schedules).toHaveLength(1);
  });
  it("are checked for postings outside an obligation, once each", () => {
    const receivable = "account Assets:Receivable\n    obligation receivable\n\n";
    for (const [account, code] of [
      ["Assets:Receivable", "obligation.root-posting"],
      ["Assets:Receivable:NAT:rent", "obligation.nested"],
    ] as const)
      for (const now of [undefined, "2026-12-31"]) {
        const h = ledger(
          `${receivable}${schedule(MONTHLY, [`${account}  100 NTD @NAT`, "Bank:Checking"])}`,
          now === undefined ? {} : { now },
        );
        expect(codes(h)).toEqual([code]);
        expect(diagnostics(h, code)[0]?.span?.start).toBeGreaterThanOrEqual(
          h.schedules[0]?.span?.start ?? Infinity,
        );
        expect(h.schedules).toHaveLength(1);
      }
  });
  it.each([
    ["Assets:Receivable", "obligation.root-posting"],
    ["Assets:Receivable:NAT:rent", "obligation.nested"],
  ])("report a posting on %s once, though a transaction takes it from them", (account, code) => {
    const h = ledger(
      `account Assets:Receivable\n    obligation receivable\n\n${schedule(MONTHLY, [
        `${account}  100 NTD @NAT`,
        "Bank:Checking",
      ])}\n2026-09-05 * %rent/2026-09\n`,
    );
    expect(codes(h)).toEqual([code]);
  });
  it("use their accounts, commodities and entities", () => {
    const text = schedule(
      MONTHLY,
      ["Assets:Points  12.50 PTS @@ 100 TOKEN @agent", "Assets:Tokens  -100 TOKEN"],
      '%points "Points" @landlord',
    );
    const h = ledger(text);
    expect(h.accounts.map((a) => a.id)).toEqual(
      expect.arrayContaining(["Assets:Points", "Assets:Tokens"]),
    );
    expect(h.commodities.find((c) => c.id === "PTS")?.precision).toBe(2);
    expect(h.commodities.map((c) => c.id)).toContain("TOKEN");
    expect(h.entities.map((e) => e.id)).toEqual(["landlord", "agent"]);
    expect(codes(h, true)).toEqual(["name.inferred-commodity", "name.inferred-commodity"]);
    const strict = ledger(`option strict account, commodity, entity\n\n${text}`);
    const messages = diagnostics(strict, "strict.undeclared").map((d) => d.message);
    for (const name of ["Assets:Points", "Assets:Tokens", "PTS", "TOKEN", "landlord", "agent"])
      expect(messages.filter((m) => m.includes(name))).toHaveLength(1);
    expect(messages).toHaveLength(6);
    expect(strict.schedules).toHaveLength(1);
  });
  it("count for a commodity's inferred precision, unless the schedule does not load", () => {
    const text = (template: readonly string[]) =>
      `${schedule(MONTHLY, template)}\n2026-10-12 * "Points"\n    Assets:Points  1.5 PTS\n    Assets:Other  -1.5 PTS\n`;
    const precision = (template: readonly string[]) =>
      ledger(text(template)).commodities.find((c) => c.id === "PTS")?.precision;
    expect(precision(["Assets:Points  1.125 PTS", "Assets:Other"])).toBe(3);
    expect(precision(["Assets:Points  1.125 PTS", "Assets:Other", "Assets:More"])).toBe(1);
  });
  it("report an account whose root is unknown", () => {
    const h = ledger(schedule(MONTHLY, ["Spending:Housing  100 NTD", "Bank:Checking"]));
    expect(codes(h, true)).toEqual(["name.unknown-root"]);
  });
  it("use undeclared names in the order of the source, in the place of the declaration", () => {
    const h = ledger(
      `2026-10-01 * "Before" @first\n    Expenses:First  100 AAA\n    Assets:Cash\n\n${schedule(
        MONTHLY,
        ["Expenses:Second  100 BBB", "Assets:Cash"],
        "%rent @second",
      )}\n2026-10-02 * "After" @third\n    Expenses:Third  100 CCC\n    Assets:Cash\n`,
    );
    expect(h.accounts.map((a) => a.id).filter((id) => id.startsWith("Expenses:"))).toEqual([
      "Expenses:First",
      "Expenses:Second",
      "Expenses:Third",
    ]);
    expect(h.entities.map((e) => e.id)).toEqual(["first", "second", "third"]);
    expect(h.commodities.map((c) => c.id).slice(-3)).toEqual(["AAA", "BBB", "CCC"]);
  });
});

describe("fulfilling a period", () => {
  const base = schedule();
  const with_ = (text: string) => ledger(`${base}${text}`);
  it("counts the transaction with its own date, accounts and amounts, and reports nothing", () => {
    const h = with_(`
2026-11-09 * %rent/2026-11 "By card"
    Expenses:Other      9000 NTD
    Liabilities:Card   -9000 NTD
`);
    expect(codes(h, true)).toEqual([]);
    expect(periodOf(h, "2026-11")).toStrictEqual({
      cycle: "rent",
      n: 3,
      label: "2026-11",
      nominal: "2026-11-05",
      date: "2026-11-09",
      realization: "fulfilled",
      transaction: "rent/2026-11",
      overdue: false,
    });
    expect(balanceOf(h, "Expenses:Other", "2026-11-30")).toBe("9000");
  });
  it("counts an occurred transaction from its date on", () => {
    const h = with_(paid('2026-11-09 * %rent/2026-11 "Paid"'));
    expect(periodOf(h, "2026-11", "2026-11-05")).toStrictEqual({
      cycle: "rent",
      n: 3,
      label: "2026-11",
      nominal: "2026-11-05",
      date: "2026-11-05",
      realization: "planned",
      overdue: false,
    });
    expect(planned(h, "2026-11", "2026-11-08")).toEqual(["rent/2026-11 2026-11-05 overdue"]);
    expect(periodOf(h, "2026-11", "2026-11-09")?.realization).toBe("fulfilled");
    expect(planned(h, "2026-11", "2026-11-09")).toEqual([]);
  });
  it("leaves a skipped period skipped until its transaction occurs", () => {
    const h = ledger(
      `${schedule([...MONTHLY, "skip 2026-11"])}${paid('2026-11-09 * %rent/2026-11 "Paid"')}`,
    );
    expect(periodOf(h, "2026-11", "2026-11-08")).toMatchObject({
      date: "2026-11-05",
      realization: "skipped",
      overdue: false,
    });
    expect(periodOf(h, "2026-11", "2026-11-09")?.realization).toBe("fulfilled");
  });
  it("plans a skipped period again with a planned transaction", () => {
    const h = ledger(
      `${schedule([...MONTHLY, "skip 2026-11"])}${paid('2026-11-25 ! %rent/2026-11 "Planned"')}`,
    );
    expect(periodOf(h, "2026-11")).toMatchObject({
      date: "2026-11-25",
      realization: "planned",
      transaction: "rent/2026-11",
    });
  });
  it("names the cancelled transaction, and is never overdue once skipped", () => {
    const h = with_('\n2026-11-03 # %rent/2026-11 "Waived"\n');
    expect(periodOf(h, "2026-11", "2027-06-30")).toMatchObject({
      date: "2026-11-03",
      realization: "skipped",
      transaction: "rent/2026-11",
      overdue: false,
    });
  });
  it("uses the transaction's date over an override, without a warning", () => {
    const h = ledger(
      `${schedule([...MONTHLY, "override 2026-11 date 2026-11-08"])}${paid('2026-11-09 * %rent/2026-11 "Paid"')}`,
    );
    expect(codes(h, true)).toEqual([]);
    expect(periodOf(h, "2026-11", "2026-11-08")?.date).toBe("2026-11-08");
    expect(periodOf(h, "2026-11", "2026-11-09")?.date).toBe("2026-11-09");
  });
  it("takes a number in place of the label, and the label is the ID", () => {
    const h = with_(paid('2026-11-05 * %rent/n3 "Paid"'));
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.id).toBe("rent/2026-11");
    expect(periodOf(h, "2026-11")).toMatchObject({
      realization: "fulfilled",
      transaction: "rent/2026-11",
    });
  });
  it("gives the transaction the month of its period as accounting time", () => {
    const h = with_(paid('2026-12-02 * %rent/2026-11 "Late"'));
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.accounting.literal).toBe("2026-11");
  });
  it("reports an accounting time written on it, and keeps the period's", () => {
    const h = with_(paid('2026-11-05=2026-12 * %rent/2026-11 "Paid"'));
    expect(codes(h)).toEqual(["cycle.period-accounting-time"]);
    expect(h.transactions[0]?.accounting.literal).toBe("2026-11");
    expect(periodOf(h, "2026-11")?.realization).toBe("fulfilled");
  });
  it("matches a period only by its anchor, never by amount, date or tag", () => {
    const h = with_(
      '\n2026-11-05 * "Rent" #rent\n    Expenses:Housing   15000 NTD\n    Bank:Checking     -15000 NTD\n',
    );
    expect(periodOf(h, "2026-11")).toMatchObject({ realization: "planned", overdue: true });
  });
  it("is done by neither of two transactions for one period", () => {
    const h = with_(
      `${paid('2026-11-05 * %rent/2026-11 "One"')}${paid('2026-11-06 * %rent/n3 "Two"')}`,
    );
    expect(codes(h)).toEqual(["anchor.duplicate"]);
    expect(h.transactions.map((t) => t.id)).toEqual(["~1", "~2"]);
    expect(periodOf(h, "2026-11")).toMatchObject({ date: "2026-11-05", realization: "planned" });
    expect(periodOf(h, "2026-11")).not.toHaveProperty("transaction");
  });
  it.each(["2026-08", "2026-09/2", "n99999"])(
    "reports the period %s, which the cycle lacks, and the transaction loads",
    (label) => {
      const h = with_(paid(`2026-11-05 * %rent/${label} "Paid"`));
      expect(codes(h)).toEqual(["cycle.unknown-period"]);
      expect(h.transactions).toHaveLength(1);
      expect(periodOf(h, "2026-11")?.realization).toBe("planned");
    },
  );
  it("is done by a transaction in an included module", () => {
    const h = modules({
      "main.hueke": `${SHARED}include 2026.hueke\n\n${base}`,
      "2026.hueke": paid('2026-11-05 * %rent/2026-11 "Paid"'),
    });
    expect(codes(h)).toEqual([]);
    expect(periodOf(h, "2026-11")?.realization).toBe("fulfilled");
  });
  it("is overdue from the day after its date", () => {
    const h = ledger(base);
    expect(periodOf(h, "2026-11", "2026-11-05")?.overdue).toBe(false);
    expect(periodOf(h, "2026-11", "2026-11-06")?.overdue).toBe(true);
  });
  it("goes by the local date of a transaction in another time zone", () => {
    const h = with_(paid('2026-11-06T00:30[Asia/Tokyo] * %rent/2026-11 "Paid"'));
    expect(codes(h)).toEqual([]);
    expect(periodOf(h, "2026-11")?.date).toBe("2026-11-06");
  });
});

describe("automatic posting", () => {
  const FROM_AUGUST = ["from 2026-08-05", "every 1 month"];
  it("gives each period up to today a transaction of its own", () => {
    const text = `schedule %rent "Rent" @landlord ^home #fixed
    ;; contract: 2026/lease.pdf
    from 2026-09-05
    every 1 month
    Expenses:Housing   15000 NTD  @agent #deductible
        ;; room: 3F
    Bank:Checking

2026-08-01 %home "Moving"
`;
    const h = ledger(text, { now: "2026-10-05" });
    expect(codes(h)).toEqual([]);
    expect(ids(h)).toEqual(["home", "rent/2026-09", "rent/2026-10"]);
    const t = byId(h, "rent/2026-10");
    expect(t).toMatchObject({
      source: "main.hueke",
      span: h.schedules[0]?.span,
      description: "Rent",
      occurrence: "occurred",
      status: "none",
      primaryTag: "home",
      primaryTarget: "home",
      refs: [{ role: "person", entity: "landlord" }],
      meta: {},
      effective: { localDate: "2026-10-05" },
      accounting: { literal: "2026-10" },
    });
    expect(t).not.toHaveProperty("origin");
    expect(tagNames(t)).toEqual(["fixed", "system:schedule"]);
    expect(t?.postings.map((p) => [p.id, p.transaction, p.status, p.effective.localDate])).toEqual([
      ["rent/2026-10.1", "rent/2026-10", "none", "2026-10-05"],
      ["rent/2026-10.2", "rent/2026-10", "none", "2026-10-05"],
    ]);
    expect(t?.postings[0]).toMatchObject({
      refs: [{ role: "person", entity: "agent" }],
      meta: { room: "3F" },
    });
    expect(t?.postings.map(tagNames)).toEqual([
      ["deductible", "fixed", "system:schedule"],
      ["fixed", "system:schedule"],
    ]);
    for (const p of t?.postings ?? []) expect(p).not.toHaveProperty("origin");
  });
  it("goes by the day now is in the ledger's time zone", () => {
    const posted = (now: string, zone: string) =>
      ids(ledger(schedule(), { now, prelude: SHARED.replace("Asia/Taipei", zone) }));
    expect(posted("2026-09-04T16:00:00Z", "Asia/Taipei")).toEqual(["rent/2026-09"]);
    expect(posted("2026-09-04T15:59:59Z", "Asia/Taipei")).toEqual([]);
    expect(posted("2026-09-05T09:00:00+08:00", "America/New_York")).toEqual([]);
    expect(posted("2026-09-05", "America/New_York")).toEqual(["rent/2026-09"]);
    const bare = SHARED.replace("option timezone Asia/Taipei\n", "");
    const options = { now: "2026-09-04T16:00:00Z", prelude: bare };
    expect(ids(ledger(schedule(), { ...options, timezone: "Asia/Taipei" }))).toHaveLength(1);
    expect(ids(ledger(schedule(), options))).toEqual([]);
  });
  it("is nothing without now, and every period not written is planned", () => {
    const h = ledger(schedule());
    expect(ids(h)).toEqual([]);
    expect(listed(h, "2026-10-05")).toEqual([
      "1 2026-09 2026-09-05 planned overdue",
      "2 2026-10 2026-10-05 planned",
      "3 2026-11 2026-11-05 planned",
    ]);
  });
  it("leaves out a period that skip names", () => {
    const h = ledger(schedule([...MONTHLY, "skip 2026-10"]), { now: AT });
    expect(ids(h)).toEqual(["rent/2026-09", "rent/2026-11"]);
    expect(periodOf(h, "2026-10")?.realization).toBe("skipped");
  });
  it("goes by the date an override gives", () => {
    const h = ledger(
      schedule([
        ...MONTHLY,
        "override 2026-10 date 2026-11-21",
        "override 2026-12 date 2026-11-20",
      ]),
      { now: AT },
    );
    expect(ids(h)).toEqual(["rent/2026-09", "rent/2026-11", "rent/2026-12"]);
    expect(byId(h, "rent/2026-12")).toMatchObject({
      effective: { localDate: "2026-11-20" },
      accounting: { literal: "2026-12" },
    });
    expect(periodOf(h, "2026-10", "2026-12-31")).toMatchObject({
      date: "2026-11-21",
      realization: "planned",
      overdue: false,
    });
  });
  it.each([
    ["dated after today", paid('2026-12-01 * %rent/2026-11 "Late"'), []],
    ["planned", paid('2026-11-05 ! %rent/2026-11 "Late"'), []],
    ["cancelled", '\n2026-11-05 # %rent/2026-11 "Waived"\n', []],
    ["named by its number", paid('2026-11-05 * %rent/n3 "Paid"'), []],
    [
      "that does not load",
      '\n2026-11-05 * %rent/2026-11 "Paid"\n    Expenses:Housing\n    Bank:Checking\n',
      ["txn.amount-not-inferable"],
    ],
    [
      "whose period another one defines too",
      `${paid('2026-11-05 * %rent/2026-11 "One"')}${paid('2026-11-06 * %rent/n3 "Two"')}`,
      ["anchor.duplicate"],
    ],
  ])("leaves a period to a written transaction %s", (_, text, found) => {
    const h = ledger(`${schedule()}${text}`, { now: AT });
    expect(codes(h)).toEqual(found);
    const posted = h.transactions.filter((t) => tagNames(t).includes("system:schedule"));
    expect(posted.map((t) => t.id)).toEqual(["rent/2026-09", "rent/2026-10"]);
  });
  it("is not kept from a period by text that cannot be parsed", () => {
    const h = ledger(`${schedule()}${paid('2026-11-05 * ! %rent/2026-11 "Paid"')}`, { now: AT });
    expect(codes(h)).toEqual(["parse.token-order"]);
    expect(ids(h)).toEqual(["rent/2026-09", "rent/2026-10", "rent/2026-11"]);
  });
  it("leaves a period after today overdue when a planned transaction is written for it", () => {
    const h = ledger(`${schedule()}${paid('2026-12-05 ! %rent/2026-12 "By hand"')}`, { now: AT });
    expect(periodOf(h, "2026-12", "2026-12-05")?.overdue).toBe(false);
    expect(periodOf(h, "2026-12", "2026-12-06")?.overdue).toBe(true);
  });
  it("plans a period until the date of a transaction written after today", () => {
    const h = ledger(`${schedule()}${paid('2026-12-01 * %rent/2026-11 "Late"')}`, { now: AT });
    expect(periodOf(h, "2026-11", "2026-11-30")?.realization).toBe("planned");
    expect(periodOf(h, "2026-11", "2026-12-01")?.realization).toBe("fulfilled");
  });
  it("does not tell a transaction that names no period from another one", () => {
    const h = ledger(`${schedule()}${paid('2026-09-05 * "Rent" #rent')}`, { now: "2026-09-05" });
    expect(codes(h)).toEqual([]);
    expect(balanceOf(h, "Expenses:Housing", "2026-09-05")).toBe("30500");
  });
  describe("beside a transaction that names no period", () => {
    const CODE = "schedule.possible-duplicate";
    const same = (header: string, value = "15000", from = "Bank:Checking"): string =>
      `\n${header}\n    ${from}  -${value} NTD\n    Expenses:Housing  ${value} NTD\n`;
    /** The dates of the transactions reported, each with the period its message names. */
    const reported = (h: Ledger): string[] =>
      diagnostics(h, CODE).map((d) => {
        const t = h.transactions.find((x) => x.origin && x.span === d.span);
        return `${t?.effective.localDate ?? "?"} ${/rent\/\d{4}-\d{2}/.exec(d.message)?.[0] ?? "?"}`;
      });
    const beside = (text: string) => ledger(`${schedule()}${text}`, { now: AT });
    it("warns on it, and both count", () => {
      const h = beside(same('2026-11-03 "Rent"'));
      expect(codes(h)).toEqual([CODE]);
      expect(diagnostics(h, CODE)[0]?.severity).toBe("warning");
      expect(reported(h)).toEqual(["2026-11-03 rent/2026-11"]);
      expect(balanceOf(h, "Expenses:Housing", AT)).toBe("60000");
    });
    it.each([
      ["seven days before", "2026-10-29", 1],
      ["seven days after", "2026-11-12", 1],
      ["eight days before", "2026-10-28", 0],
      ["eight days after", "2026-11-13", 0],
    ])("goes by the days between them: %s", (_, day, count) => {
      expect(reported(beside(same(`${day} * "Rent"`)))).toHaveLength(count);
    });
    it.each([
      ["with its own anchor", same('2026-11-03 %rent-extra "Second payment"')],
      ["that names the period", same("2026-11-03 * %rent/2026-11")],
      ["that is planned", same('2026-11-03 ! "Rent"')],
      ["that is cancelled", same('2026-11-03 # "Rent"')],
      ["of another amount", same('2026-11-03 "Rent"', "15001")],
      ["from another account", same('2026-11-03 "Rent"', "15000", "Assets:Cash")],
      ["near a period not posted yet", same('2026-12-05 "Rent"')],
    ])("says nothing of one %s", (_, text) => {
      expect(codes(beside(text))).toEqual([]);
    });
    it("says nothing without now, when nothing is posted by itself", () => {
      expect(codes(ledger(`${schedule()}${same('2026-11-03 "Rent"')}`))).toEqual([]);
    });
    it("matches the nearest first, and each period once", () => {
      const h = beside(`${same('2026-11-02 "One"')}${same('2026-11-06 "Two"')}`);
      expect(reported(h)).toEqual(["2026-11-06 rent/2026-11"]);
    });
    it("matches each transaction once, with the nearest period", () => {
      const weekly = schedule(["from 2026-11-02", "every 1 week"]);
      const h = ledger(`${weekly}${same('2026-11-08 "Rent"')}`, { now: "2026-11-10" });
      const found = diagnostics(h, CODE);
      expect(found).toHaveLength(1);
      expect(found[0]?.message).toContain("rent/2026-11/2");
    });
    it("gives a second transaction the next period, when the nearest is taken", () => {
      const weekly = schedule(["from 2026-11-02", "every 1 week"]);
      const text = `${weekly}${same('2026-11-07 "Early"')}${same('2026-11-09 "On the day"')}`;
      const messages = diagnostics(ledger(text, { now: "2026-11-10" }), CODE).map((d) => d.message);
      expect(messages).toHaveLength(2);
      expect(messages[0]).toMatch(/rent\/2026-11(?!\/)/);
      expect(messages[1]).toContain("rent/2026-11/2");
    });
    it("goes by the amounts an override gives the period", () => {
      const raised = schedule(
        [...MONTHLY, "override 2026-11.. posting Expenses:Housing 16000 NTD"],
        ["Expenses:Housing  15000 NTD", "Bank:Checking"],
      );
      const near = (value: string) =>
        reported(ledger(`${raised}${same('2026-11-03 "Rent"', value)}`, { now: AT }));
      expect(near("16000")).toEqual(["2026-11-03 rent/2026-11"]);
      expect(near("15000")).toEqual([]);
    });
  });
  it("fulfils a period from its date on, and plans it before", () => {
    const h = ledger(schedule(), { now: AT });
    const at = (day: string) => [periodOf(h, "2026-11", day), planned(h, "2026-11", day)];
    expect(at("2026-11-04")).toMatchObject([
      { realization: "planned", overdue: false },
      ["rent/2026-11 2026-11-05"],
    ]);
    expect(at("2026-11-05")).toMatchObject([{ realization: "fulfilled", overdue: false }, []]);
    expect(at("2026-12-31")).toMatchObject([{ realization: "fulfilled", overdue: false }, []]);
  });
  it("never leaves a period after today overdue, whatever at is", () => {
    const h = ledger(schedule(), { now: AT });
    expect(listed(h, "2027-01-31", "2026-11..2027-01")).toEqual([
      "3 2026-11 2026-11-05 fulfilled",
      "4 2026-12 2026-12-05 planned",
      "5 2027-01 2027-01-05 planned",
    ]);
    expect(planned(h, "2026-11..2027-01", "2027-01-31")).toEqual([
      "rent/2026-12 2026-12-05",
      "rent/2027-01 2027-01-05",
    ]);
    const waiting = ledger(schedule(MONTHLY, TEMPLATE, "%rent !"), { now: AT });
    expect(periodOf(waiting, "2026-12", "2027-01-31")?.overdue).toBe(true);
  });
  it("posts on the day itself, not the day before", () => {
    expect(ids(ledger(schedule(), { now: "2026-09-04" }))).toEqual([]);
    expect(ids(ledger(schedule(), { now: "2026-09-05" }))).toEqual(["rent/2026-09"]);
  });
  it("is counted by queries, hard Balances and pads", () => {
    const h = ledger(
      `${schedule(FROM_AUGUST)}
2026-09-30 balance Bank:Checking -30000 NTD

2026-10-31 balance Bank:Checking -44000 NTD pad -> Equity:Adjustments
`,
      { now: AT },
    );
    expect(codes(h)).toEqual([]);
    expect(balanceOf(h, "Bank:Checking", "2026-10-31")).toBe("-44000");
    expect(balanceOf(h, "Equity:Adjustments", "2026-10-31")).toBe("-1000");
    expect(query(h).accounts("Expenses:Housing").postings()).toHaveLength(4);
    expect([...query(h).tags("system:schedule")]).toHaveLength(4);
  });
  it("cannot be marked: it stands nowhere in the files", () => {
    const h = ledger(schedule(), { now: AT });
    for (const id of ["rent/2026-11", "rent/2026-11.1"])
      expect(() => markStatus(h, { ids: [id], status: "cleared" })).toThrow();
  });
  it("counts on accounts and commodities only the template names", () => {
    const text = schedule(MONTHLY, ["Expenses:Points  12.50 PTS", "Assets:Points"]);
    const h = ledger(text, { now: AT });
    expect(codes(h)).toEqual([]);
    expect(h.accounts.map((a) => a.id)).toEqual(
      expect.arrayContaining(["Expenses:Points", "Assets:Points"]),
    );
    expect(h.commodities.find((c) => c.id === "PTS")?.precision).toBe(2);
    expect(Number(balanceOf(h, "Assets:Points", AT, "PTS"))).toBe(-37.5);
    const strict = ledger(text, { now: AT, strict: true });
    expect(diagnostics(strict, "strict.undeclared")).toHaveLength(3);
  });
});

describe("writing only what differs", () => {
  /** Three lines, all but the balancing one with an amount. */
  const PARTS = [
    "Expenses:Housing   14000 NTD  @agent #deductible",
    "    ;; room: 3F",
    "    - Rent  = 14000 NTD",
    "Expenses:Water      1000 NTD",
    "Bank:Checking",
  ];
  const HEADER = '%rent "Rent" @landlord ^home #fixed';
  const HOME = '\n2026-08-01 %home "Moving"\n';
  const base = `${schedule(MONTHLY, PARTS, HEADER)}${HOME}`;
  const with_ = (text: string, before = base) => ledger(`${before}\n${text}`);
  const written = (h: Ledger) => byId(h, "rent/2026-11");
  const CHANGED = "2026-11-06 * %rent/2026-11\n    Expenses:Water  1300 NTD\n";

  it("puts each written line in the place of the template's, and fills in the amount", () => {
    const h = with_(CHANGED);
    expect(codes(h)).toEqual([]);
    expect(lines(written(h))).toEqual([
      "Expenses:Housing 14000 NTD",
      "Expenses:Water 1300 NTD",
      "Bank:Checking -15300 NTD",
    ]);
    expect(written(h)).toMatchObject({
      status: "cleared",
      description: "Rent",
      primaryTag: "home",
      primaryTarget: "home",
      refs: [{ role: "person", entity: "landlord" }],
    });
    expect(tagNames(written(h))).toEqual(["fixed"]);
  });
  it("gives the lines of the template the transaction's status and time, and no origin", () => {
    const [housing, water, bank] = written(with_(CHANGED))?.postings ?? [];
    expect(water).toHaveProperty("origin");
    expect(water).toHaveProperty("span");
    for (const p of [housing, bank]) {
      expect(p).not.toHaveProperty("origin");
      expect(p).not.toHaveProperty("span");
      expect(p).toMatchObject({ status: "cleared", effective: { localDate: "2026-11-06" } });
    }
    expect(housing).toMatchObject({
      refs: [{ role: "person", entity: "agent" }],
      meta: { room: "3F" },
      breakdown: [{ name: "Rent" }],
    });
    expect(tagNames(housing)).toEqual(["deductible", "fixed"]);
  });
  it.each([
    ["description", '2026-11-05 %rent/2026-11 "Less"', ["Less", ["landlord"], "home", ["fixed"]]],
    ["references", "2026-11-05 %rent/2026-11 @NAT", ["Rent", ["NAT"], "home", ["fixed"]]],
    ["primary tag", "2026-11-05 %rent/2026-11 ^trip", ["Rent", ["landlord"], "trip", ["fixed"]]],
    ["tags", "2026-11-05 %rent/2026-11 #once", ["Rent", ["landlord"], "home", ["once"]]],
  ])("keeps the %s it writes, and takes the others", (_, header, expected) => {
    const h = with_(`2026-10-20 %trip "Trip"\n\n${header}\n`);
    expect(codes(h)).toEqual([]);
    const t = written(h);
    expect([t?.description, t?.refs.map((x) => x.entity), t?.primaryTag, tagNames(t)]).toEqual(
      expected,
    );
    expect(t?.primaryTarget).toBe(t?.primaryTag);
    // A posting has its own tags, then those the transaction ends up with.
    expect(tagNames(t?.postings[0])).toEqual(["deductible", ...tagNames(t)]);
    expect(tagNames(t?.postings[2])).toEqual(tagNames(t));
  });
  it("replaces a line whole, with its references, tags, metadata and breakdowns", () => {
    const h = with_(
      "2026-11-05 %rent/2026-11\n    Expenses:Housing  14500 NTD #late\n        ;; paid: cash\n",
    );
    expect(codes(h)).toEqual([]);
    const [housing] = written(h)?.postings ?? [];
    expect(housing).toMatchObject({ refs: [], meta: { paid: "cash" }, breakdown: [] });
    expect(housing?.meta).not.toHaveProperty("room");
    expect(tagNames(housing)).toEqual(["late", "fixed"]);
    expect(lines(written(h)).at(-1)).toBe("Bank:Checking -15500 NTD");
  });
  it("replaces a line with its price", () => {
    const dollars = schedule(MONTHLY, ["Assets:Dollars  100 USD @ 32 NTD", "Bank:Checking"]);
    const line = (text: string) =>
      written(with_(`2026-11-05 %rent/2026-11\n    ${text}\n`, dollars));
    expect(lines(line("Assets:Dollars  100 USD @ 33 NTD"))).toEqual([
      "Assets:Dollars 100 USD",
      "Bank:Checking -3300 NTD",
    ]);
    const plain = line("Assets:Dollars  90 USD");
    expect(lines(plain)).toEqual(["Assets:Dollars 90 USD", "Bank:Checking -90 USD"]);
    expect(plain?.postings[0]).not.toHaveProperty("price");
  });
  it("takes one line without an amount in place of the template's balancing line", () => {
    const h = with_("2026-11-05 %rent/2026-11\n    Bank:Checking @NAT\n");
    expect(codes(h)).toEqual([]);
    expect(lines(written(h)).at(-1)).toBe("Bank:Checking -15000 NTD");
    expect(written(h)?.postings.at(-1)?.refs).toEqual([{ role: "person", entity: "NAT" }]);
  });
  it.each([
    ["two or more lines that balance", "Expenses:Water  900 NTD", "Assets:Cash  -900 NTD"],
    ["a line that omits its amount", "Expenses:Water  900 NTD", "Bank:Checking"],
  ])("takes nothing with %s", (_, ...postings) => {
    const h = with_(`2026-11-05 %rent/2026-11\n    ${postings.join("\n    ")}\n`);
    expect(codes(h)).toEqual([]);
    expect(written(h)?.postings.map((p) => p.amount.value)).toEqual(["900", "-900"]);
    expect(written(h)).toMatchObject({ refs: [], tags: [] });
    for (const key of ["description", "primaryTag", "primaryTarget"])
      expect(written(h)).not.toHaveProperty(key);
  });
  it.each([
    [
      "one account written twice",
      PARTS,
      ["Expenses:Water  900 NTD", "Expenses:Water  300 NTD"],
      ["Expenses:Water 900 NTD", "Expenses:Water 300 NTD"],
    ],
    [
      "one account on two template lines",
      ["Expenses:Water  900 NTD", "Expenses:Water  300 NTD", "Bank:Checking"],
      ["Expenses:Water  1000 NTD"],
      ["Expenses:Water 1000 NTD"],
    ],
    [
      "one line of several on no template line",
      PARTS,
      ["Expenses:Water  900 NTD", "Expenses:Gas  300 NTD"],
      ["Expenses:Water 900 NTD", "Expenses:Gas 300 NTD"],
    ],
  ])("stays as written, and is checked so, with %s", (_, template, postings, expected) => {
    const h = with_(
      `2026-11-05 %rent/2026-11\n    ${postings.join("\n    ")}\n`,
      schedule(MONTHLY, template),
    );
    expect(codes(h)).toEqual(["txn.unbalanced"]);
    expect(lines(written(h))).toEqual(expected);
    expect(written(h)).not.toHaveProperty("description");
  });
  it("replaces another line of a template with two lines on one account", () => {
    const h = with_(
      "2026-11-05 %rent/2026-11\n    Expenses:Gas  500 NTD\n",
      schedule(MONTHLY, [
        "Expenses:Water  900 NTD",
        "Expenses:Water  300 NTD",
        "Expenses:Gas  400 NTD",
        "Bank:Checking",
      ]),
    );
    expect(codes(h)).toEqual([]);
    expect(lines(written(h)).at(-1)).toBe("Bank:Checking -1700 NTD");
  });
  it("does not balance with one changed amount when every template line has one", () => {
    const h = with_("2026-11-05 %rent/2026-11\n    Expenses:Housing  15500 NTD\n", schedule());
    expect(codes(h)).toEqual(["txn.unbalanced"]);
    expect(diagnostics(h, "txn.unbalanced")[0]?.span).toEqual(written(h)?.span);
    expect(lines(written(h))).toEqual(["Expenses:Housing 15500 NTD", "Bank:Checking -15000 NTD"]);
  });
  it("goes for a planned transaction", () => {
    const h = with_("2026-11-25 ! %rent/2026-11\n    Expenses:Water  1300 NTD\n");
    expect(codes(h)).toEqual([]);
    const [p] = plannedTransactions(h, { range: "2026-11", at: AT });
    expect(p?.transaction.description).toBe("Rent");
    expect(amounts(p).at(-1)).toBe("Bank:Checking -15300 NTD");
  });
  it("goes for a cancelled one with postings, which counts nowhere", () => {
    const h = ledger(`${base}\n2026-11-05 # %rent/2026-11\n    Expenses:Water  1300 NTD\n`, {
      now: AT,
    });
    expect(codes(h)).toEqual([]);
    expect(written(h)).toMatchObject({ occurrence: "cancelled", description: "Rent" });
    expect(lines(written(h)).at(-1)).toBe("Bank:Checking -15300 NTD");
    expect(balanceOf(h, "Bank:Checking", AT)).toBe("-30000");
    expect(periodOf(h, "2026-11")?.realization).toBe("skipped");
    expect(planned(h, "2026-11")).toEqual([]);
  });
  it("takes nothing for a cancelled one without postings", () => {
    const h = with_("2026-11-05 # %rent/2026-11\n");
    expect(codes(h)).toEqual([]);
    expect(written(h)).toMatchObject({ postings: [], refs: [], tags: [] });
    for (const key of ["description", "primaryTag"]) expect(written(h)).not.toHaveProperty(key);
  });
  it("takes nothing when written lines take the place of every template line", () => {
    const h = ledger(
      `${rent()}\n2026-11-05 %rent/2026-11\n    Expenses:Housing  15000 NTD\n    Bank:Checking  -14000 NTD\n`,
    );
    expect(codes(h)).toEqual(["txn.unbalanced"]);
    expect(lines(written(h))).toEqual(["Expenses:Housing 15000 NTD", "Bank:Checking -14000 NTD"]);
    expect(written(h)?.refs).toEqual([]);
    expect(written(h)).not.toHaveProperty("description");
  });
  it("counts as the period's transaction, and Balances see its lines", () => {
    const h = ledger(`${base}\n${CHANGED}\n2026-11-30 balance Bank:Checking -45300 NTD\n`, {
      now: AT,
    });
    expect(codes(h)).toEqual([]);
    expect(periodOf(h, "2026-11")).toMatchObject({ date: "2026-11-06", realization: "fulfilled" });
    expect(tagNames(written(h))).toEqual(["fixed"]);
  });
  it("tells whether lines in an undeclared commodity balance by its inferred precision", () => {
    const points = [
      "Expenses:Points  100.00 PTS",
      "Expenses:Fees      0.50 PTS",
      "Assets:Points  -100.50 PTS",
    ];
    // 0.40 PTS off, which would balance at a precision of 0.
    const h = with_(
      "2026-11-05 %rent/2026-11\n    Expenses:Points  99.60 PTS\n    Assets:Points  -100.10 PTS\n",
      schedule(MONTHLY, points),
    );
    expect(codes(h)).toEqual([]);
    expect(h.commodities.find((c) => c.id === "PTS")?.precision).toBe(2);
    expect(written(h)?.postings.map((p) => [p.account, Number(p.amount.value)])).toEqual([
      ["Expenses:Points", 99.6],
      ["Expenses:Fees", 0.5],
      ["Assets:Points", -100.1],
    ]);
  });
  it.each([
    [
      "posting.excess-precision",
      ["Expenses:Housing  100.5 NTD", "Expenses:Water  10 NTD", "Bank:Checking"],
    ],
    [
      "item.fractional",
      ["Assets:Gear  1.5 camera-01 @@ 100 NTD", "Expenses:Water  10 NTD", "Bank:Checking"],
    ],
    [
      "tag.wrong-target",
      ["Expenses:Housing  100 NTD #installment:nothing", "Expenses:Water  10 NTD", "Bank:Checking"],
    ],
    [
      "name.unknown-role",
      ["Expenses:Housing  100 NTD @nobody:NAT", "Expenses:Water  10 NTD", "Bank:Checking"],
    ],
    [
      "breakdown.commodity-mismatch",
      [
        "Expenses:Housing  100 NTD",
        "    - Rent  = 10 USD",
        "Expenses:Water  10 NTD",
        "Bank:Checking",
      ],
    ],
    [
      "posting.signed-price",
      ["Assets:Dollars  1 USD @@ -30 NTD", "Expenses:Water  10 NTD", "Bank:Checking"],
    ],
  ])("reports %s of a template line on the declaration only", (code, template) => {
    const text = `${schedule(MONTHLY, template)}
2026-10-05 %rent/2026-10

2026-11-05 %rent/2026-11
    Expenses:Water  20 NTD
`;
    // Two periods written and one posted by itself.
    const h = ledger(text, { now: AT });
    expect(ids(h)).toHaveLength(3);
    expect(codes(h)).toEqual([code]);
    const at = diagnostics(h, code)[0]?.span?.start ?? -1;
    const whole = h.data.get("main.hueke")?.text ?? "";
    expect(at).toBeGreaterThanOrEqual(whole.indexOf("schedule %rent"));
    expect(at).toBeLessThan(whole.indexOf("2026-10-05 %rent"));
  });
  const OFF = schedule(MONTHLY, ["Expenses:Housing  15000 NTD", "Bank:Checking  -14000 NTD"]);
  it("reports a template that does not balance once, however many periods it posts", () => {
    const h = ledger(OFF, { now: "2026-12-31" });
    expect(ids(h)).toHaveLength(4);
    expect(codes(h)).toEqual(["txn.unbalanced"]);
    expect(diagnostics(h, "txn.unbalanced")[0]?.span).toEqual(h.schedules[0]?.span);
  });
  it("reports it once with a transaction that writes no postings, too", () => {
    const h = with_("2026-11-05 * %rent/2026-11\n", OFF);
    expect(codes(h)).toEqual(["txn.unbalanced"]);
  });
  /** Whether a diagnostic stands in the block that begins with `start`. */
  const standsIn = (h: Ledger, d: Diagnostic | undefined, start: string): boolean => {
    const text = h.data.get("main.hueke")?.text ?? "";
    const from = text.indexOf(start);
    const end = text.indexOf("\n\n", from);
    const at = d?.span?.start ?? -1;
    return from >= 0 && at >= from && (end < 0 || at < end);
  };
  it("reports undeclared names of the template on the declaration, wherever it stands", () => {
    const points = schedule(MONTHLY, ["Spending:Points  12.50 PTS @agent", "Assets:Points"]);
    const bare = "2026-11-05 * %rent/2026-11\n";
    for (const text of [`${points}\n${bare}`, `${bare}\n${points}`])
      for (const strict of [false, true]) {
        const h = ledger(text, { now: AT, strict });
        const found = check(h).filter((d) => /^(name|strict)\./.test(d.code));
        expect(found.map((d) => d.code).sort()).toEqual(
          strict
            ? Array<string>(4).fill("strict.undeclared")
            : ["name.inferred-commodity", "name.unknown-root"],
        );
        for (const d of found) expect(standsIn(h, d, "schedule %rent")).toBe(true);
      }
  });
  it.each([
    ["obligation.missing-entity", "Assets:Receivable:NAT  100 NTD"],
    ["item.invalid-balance", "Assets:Gear  -1 camera-01 @@ 100 NTD"],
  ])("reports %s, first met on a line of the template, on the transaction", (code, line) => {
    const h = ledger(
      `account Assets:Receivable\n    obligation receivable\n\n${schedule(MONTHLY, [line, "Bank:Checking"])}\n2026-09-05 * %rent/2026-09\n`,
    );
    expect(codes(h)).toEqual([code]);
    expect(standsIn(h, diagnostics(h, code)[0], "2026-09-05 * %rent")).toBe(true);
  });
  it("reports what is wrong with a written line on the transaction", () => {
    const h = with_("2026-11-05 %rent/2026-11\n    Expenses:Water  1300.5 NTD @nobody:NAT\n");
    expect(codes(h).sort()).toEqual(["name.unknown-role", "posting.excess-precision"]);
    for (const d of check(h).filter((x) => x.severity !== "info"))
      expect(d.span?.start).toBeGreaterThanOrEqual(written(h)?.span?.start ?? Infinity);
  });

  const applied = (h: Ledger, patches: readonly TextPatch[]): string =>
    patches.reduceRight(
      (text, p) => text.slice(0, p.start) + p.text + text.slice(p.end),
      h.data.get("main.hueke")?.text ?? "",
    );
  const marked = (h: Ledger, id: string, status: "cleared" | "none"): string =>
    applied(h, markStatus(h, { ids: [id], status }));
  it("is cancelled without an error", () => {
    const h = with_(CHANGED);
    const patches = setOccurrence(h, { id: "rent/2026-11", occurrence: "cancelled" });
    const again = ledger(applied(h, patches), { prelude: "" });
    expect(codes(again)).toEqual([]);
    expect(written(again)?.occurrence).toBe("cancelled");
    expect(periodOf(again, "2026-11")?.realization).toBe("skipped");
  });
  it("is marked as a whole in its header", () => {
    const h = with_(CHANGED);
    const text = h.data.get("main.hueke")?.text ?? "";
    const plain = text.replace("2026-11-06 * %rent", "2026-11-06 %rent");
    expect(marked(h, "rent/2026-11", "none")).toBe(plain);
    const again = ledger(plain, { prelude: "" });
    expect(marked(again, "rent/2026-11", "cleared")).toBe(text);
    // A period with only a header is marked the same way.
    const bare = with_("2026-11-06 %rent/2026-11\n");
    expect(marked(bare, "rent/2026-11", "cleared")).toContain("2026-11-06 * %rent/2026-11\n");
  });
  it("has a written posting marked, but not unmarked when the header clears it", () => {
    expect(() => markStatus(with_(CHANGED), { ids: ["rent/2026-11.2"], status: "none" })).toThrow();
    const plain = with_(CHANGED.replace(" *", ""));
    expect(marked(plain, "rent/2026-11.2", "cleared")).toContain("    * Expenses:Water  1300 NTD");
    // A line of the template stands nowhere in the transaction.
    expect(() => markStatus(plain, { ids: ["rent/2026-11.1"], status: "cleared" })).toThrow();
  });
});

describe("a defining transaction with a time longer than a day", () => {
  it("dates its period on the last day of that time", () => {
    // Under such a time, postings need a day of their own.
    const h = ledger(`${schedule()}
2026-11 ! %rent/2026-11 "Some day"
    Assets:Deposit   15000 NTD [2026-11-30]
    Bank:Checking   -15000 NTD [2026-11-30]
`);
    expect(codes(h)).toEqual([]);
    expect(periodOf(h, "2026-11", "2026-11-30")).toMatchObject({
      date: "2026-11-30",
      realization: "planned",
      overdue: false,
    });
    expect(periodOf(h, "2026-11", "2026-12-01")?.overdue).toBe(true);
    const ids = (range: string) =>
      plannedTransactions(h, { range, at: AT }).map((p) => p.transaction.id);
    expect(ids("2026-11-30")).toEqual(["rent/2026-11"]);
    expect(ids("2026-11-01..2026-11-29")).toEqual([]);
  });
  it("does not load when its postings are the template's, which have no day of their own", () => {
    const h = ledger(`${schedule()}\n2026-11 ! %rent/2026-11 "Some day"\n`);
    expect(new Set(codes(h))).toEqual(new Set(["posting.invalid-effective"]));
    expect(h.transactions).toEqual([]);
  });
});

describe("writing a transaction that defines a period", () => {
  const PLAIN = paid('2026-10-06 * %rent/n2 "October rent"').trimStart();
  const WRITTEN = `2026-10-06 * %rent/2026-10 "October rent"
    Expenses:Housing  15,500 NTD
    Bank:Checking    -15,500 NTD`;
  const raw = (text: string): TransactionData => {
    const [item] = parse("new.hueke", text).items;
    if (item?.kind !== "transaction") throw new Error("a transaction expected");
    return item;
  };
  it("gives its period anchor with the label, not the number", () => {
    const h = ledger(schedule());
    expect(serialize(h, raw(PLAIN))).toBe(`${WRITTEN}\n`);
    expect(addTransaction(h, { source: "main.hueke", transaction: raw(PLAIN) }).text).toBe(
      `\n${WRITTEN}\n`,
    );
    const own = ledger(`${schedule()}\n${PLAIN}`);
    expect(
      replaceTransaction(own, { id: "rent/2026-10", transaction: raw(PLAIN) }).text.trimEnd(),
    ).toBe(WRITTEN);
  });
  it("keeps a period the cycle does not have as written", () => {
    const text = '2026-08-05 %rent/2026-08 "Before"\n';
    expect(serialize(ledger(schedule()), raw(text))).toBe(text);
  });
});

describe("tags naming a schedule", () => {
  it("are anchored to it, as is a primary tag", () => {
    const h = ledger(
      `${schedule()}${paid('2026-11-05 * "Tagged" ^rent #tag:rent')}${paid('2026-11-06 * "Short" #rent')}`,
    );
    expect(codes(h)).toEqual([]);
    const [tagged, short] = h.transactions;
    expect(tagged).toMatchObject({ primaryTag: "rent", primaryTarget: "rent" });
    for (const t of [tagged, short])
      expect(t?.tags).toEqual([{ scope: "tag", ref: { name: "rent" }, target: "rent" }]);
    expect(descriptions(query(h).primaryTag("rent"))).toEqual(["Tagged"]);
  });
  it.each(["#statement:rent/2026-11", "#refund:rent"])(
    "%s is a wrong target, and the transaction loads",
    (tag) => {
      const h = ledger(`${schedule()}${paid(`2026-11-05 * "Paid" ${tag}`)}`);
      expect(codes(h)).toEqual(["tag.wrong-target"]);
      expect(h.transactions).toHaveLength(1);
      expect(h.transactions[0]?.tags).toEqual([]);
    },
  );
  it.each([
    ["a tag on its header", schedule(MONTHLY, TEMPLATE, '%rent "Rent" #rent #home')],
    ["a primary tag", schedule(MONTHLY, TEMPLATE, '%rent "Rent" ^rent #home')],
    [
      "a tag on a template line",
      schedule(MONTHLY, ["Expenses:Housing  15000 NTD #rent", "Bank:Checking"], "%rent #home"),
    ],
  ])("written as %s of the schedule itself is a self-reference, and is skipped", (_, text) => {
    const h = ledger(text);
    expect(codes(h)).toEqual(["tag.self-reference"]);
    const [s] = h.schedules;
    const home = [{ scope: "tag", ref: { name: "home" } }];
    expect(s?.tags).toEqual(home);
    expect(s).not.toHaveProperty("primaryTag");
    expect(s).not.toHaveProperty("primaryTarget");
    const t = plannedTransactions(h, { range: "2026-11", at: AT })[0]?.transaction;
    expect(t?.tags).toEqual(home);
    expect(t).not.toHaveProperty("primaryTag");
    for (const p of t?.postings ?? []) expect(p.tags).toEqual(home);
  });
});

describe("planned transactions", () => {
  it("are in no list, query, balance or check of the ledger", () => {
    const h = ledger(EXAMPLE);
    const before = check(h);
    expect(plannedTransactions(h, { range: "2026-09..2030-12", at: AT }).length).toBeGreaterThan(1);
    expect(h.transactions.map((t) => t.id)).toEqual(["rent/2026-09", "rent/2026-10"]);
    expect([...query(h)]).toHaveLength(2);
    expect([...query(h).occurrence("planned")]).toEqual([]);
    expect(query(h).accounts("Bank:Checking").postings()).toHaveLength(2);
    expect(balanceOf(h, "Bank:Checking", "2030-12-31")).toBe("-30800");
    expect(check(h)).toEqual(before);
  });
  it("written in the ledger are ordinary records, and stand for their periods", () => {
    const h = ledger(
      `${EXAMPLE}${paid('2026-11-25 ! %rent/2026-11 "Late"')}${paid('2026-11-26 ! "Other"')}`,
    );
    const own = [...query(h).occurrence("planned")];
    expect(descriptions(own)).toEqual(["Late", "Other"]);
    const list = plannedTransactions(h, { range: "2026-11", at: AT });
    expect(list.map((p) => p.transaction)).toEqual([own[0]]);
  });
  it("are those whose date is in the range, both ends included", () => {
    const h = ledger(schedule());
    expect(planned(h, "2026-11-05", AT)).toHaveLength(1);
    expect(planned(h, "2026-10-05..2026-11-05", AT)).toHaveLength(2);
    expect(planned(h, "2026-10-06..2026-11-04", AT)).toEqual([]);
    expect(planned(h, "2026-08", AT)).toEqual([]);
  });
  it("include one whose transaction moves it into the range, and leave one it moves out", () => {
    const h = ledger(`${schedule()}${paid('2027-03-01 ! %rent/2026-11 "Much later"')}`);
    expect(planned(h, "2026-11", AT)).toEqual([]);
    expect(planned(h, "2027-03", AT)).toEqual([
      "rent/2026-11 2027-03-01",
      "rent/2027-03 2027-03-05",
    ]);
  });
  const RENT_AND_POWER = `${schedule()}\n${schedule(
    [...MONTHLY, "override 2026-12 date 2026-12-01"],
    ["Expenses:Utilities  1200 NTD", "Bank:Checking"],
    '%power "Electricity"',
  )}`;
  it("are sorted by time, then by schedule in the order declared", () => {
    const h = ledger(RENT_AND_POWER);
    const expected = [
      "rent/2026-11 2026-11-05 overdue",
      "power/2026-11 2026-11-05 overdue",
      "power/2026-12 2026-12-01",
      "rent/2026-12 2026-12-05",
    ];
    expect(planned(h, "2026-11..2026-12")).toEqual(expected);
    // The order of the anchors asked for does not matter.
    expect(planned(h, "2026-11..2026-12", AT, ["power", "rent"])).toEqual(expected);
  });
  it("of one schedule on one day are sorted by number, one with a time of day first", () => {
    const h = ledger(schedule([...MONTHLY, "override 2026-11..2026-12 date 2026-12-28"]));
    expect(planned(h, "2026-12")).toEqual(["rent/2026-11 2026-12-28", "rent/2026-12 2026-12-28"]);
    const timed = ledger(`${RENT_AND_POWER}${paid('2026-11-05T09:00 ! %power/2026-11 "Morning"')}`);
    expect(planned(timed, "2026-11").map((x) => x.split(" ")[0])).toEqual([
      "power/2026-11",
      "rent/2026-11",
    ]);
  });
  it("keep the schedules asked for; an empty list is no list", () => {
    const h = ledger(RENT_AND_POWER);
    expect(planned(h, "2026-11", AT, ["power"])).toEqual(["power/2026-11 2026-11-05 overdue"]);
    expect(planned(h, "2026-11", AT, [])).toHaveLength(2);
  });
  it("are none in a ledger without schedules", () => {
    expect(planned(ledger(NEXT))).toEqual([]);
  });
});

describe("periods of a schedule", () => {
  it("without a range end with the first one dated after at", () => {
    const h = ledger(EXAMPLE);
    expect(listed(h)).toEqual([
      "1 2026-09 2026-09-05 fulfilled",
      "2 2026-10 2026-10-06 fulfilled",
      "3 2026-11 2026-11-05 planned overdue",
      "4 2026-12 2026-12-05 skipped",
    ]);
    expect(listed(h, "2026-10-31")).toHaveLength(3);
    // A period dated on at is up to it.
    expect(listed(h, "2026-11-05").at(-1)).toBe("4 2026-12 2026-12-05 skipped");
    expect(listed(h, "2026-01-01")).toEqual(["1 2026-09 2026-09-05 planned"]);
  });
  it("end with the last one of a cycle that ends", () => {
    expect(listed(ledger(schedule([...MONTHLY, "count 2"])), "2030-01-01")).toHaveLength(2);
  });
  it("with a range are those whose month overlaps it", () => {
    const h = ledger(EXAMPLE);
    expect(listed(h, AT, "2026-11-20..2026-12-01")).toEqual([
      "3 2026-11 2026-11-05 planned overdue",
      "4 2026-12 2026-12-05 skipped",
    ]);
    expect(listed(h, AT, "2026-08")).toEqual([]);
  });
});

describe("errors the API throws", () => {
  const h = ledger(
    `account Liabilities:Card %card\n    statement\n        from 2026-01-25\n        every 1 month\n\n${EXAMPLE}`,
  );
  it("plannedTransactions: before init, a bad time, a time of day, an unknown schedule", () => {
    expect(() => plannedTransactions(new Hueke(), { range: RANGE, at: AT })).toThrow();
    for (const [range, at] of [
      ["2026-13", AT],
      [RANGE, "2026-13"],
    ] as const)
      expect(() => plannedTransactions(h, { range, at })).toThrow(/parse\.invalid-time/);
    for (const [range, at] of [
      ["2026-11-20T12:00", AT],
      [RANGE, "2026-11-20T12:00"],
    ] as const)
      expect(() => plannedTransactions(h, { range, at })).toThrow(/query\.time-of-day/);
    for (const anchor of ["nothing", "card", "rent/2026-11"])
      expect(() =>
        plannedTransactions(h, { range: RANGE, at: AT, schedules: ["rent", anchor] }),
      ).toThrow();
  });
  it("periods: a bad time and a time of day", () => {
    expect(() => periods(h, { cycle: "rent", at: "2026-13" })).toThrow(/parse\.invalid-time/);
    expect(() => periods(h, { cycle: "rent", at: AT, range: "2026-11-20T12:00" })).toThrow(
      /query\.time-of-day/,
    );
  });
  it("periodRange: a schedule's period", () => {
    for (const anchor of ["rent/2026-09", "rent/2026-11", "rent/n3"])
      expect(() => periodRange(h, { anchor, at: AT })).toThrow();
    expect(periodRange(h, { anchor: "card/2026-10", at: AT }).until).toBe("2026-10-25");
  });
});
