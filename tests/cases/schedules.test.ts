// docs/core/schedules.md, and docs/dsl/records.md, "Schedules"
import { describe, expect, it } from "vitest";
import {
  addTransaction,
  balance,
  check,
  Hueke,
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
  Period,
  PlannedTransaction,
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

const amounts = (p: PlannedTransaction | undefined): string[] =>
  (p?.transaction.postings ?? []).map(
    (x) => `${x.account} ${x.amount.value} ${x.amount.commodity}`,
  );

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

describe("a defining transaction with a time longer than a day", () => {
  it("dates its period on the last day of that time", () => {
    const h = ledger(`${schedule()}\n2026-11 ! %rent/2026-11 "Some day"\n`);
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
