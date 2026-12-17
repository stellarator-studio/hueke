import { describe, expect, it } from "vitest";
import {
  dueDate,
  emptySegments,
  findPeriod,
  labelMonth,
  periodDates,
  selectedPeriods,
} from "../../../srcs/data/model/cycle.js";
import { Hueke, parse } from "../../../srcs/index.js";
import type { BillingCycle, Cycle, Due } from "../../../srcs/index.js";

/** The billing cycle of an account's `statement` of the lines given, read through the parser. */
function billingOf(lines: string): BillingCycle {
  const text =
    "option timezone UTC\naccount Liabilities:Card %card\n    statement\n" +
    lines
      .split("\n")
      .filter(Boolean)
      .map((l) => `        ${l}\n`)
      .join("");
  const h = new Hueke();
  h.load("main.hueke", parse("main.hueke", text));
  h.init("main.hueke");
  const billing = h.accounts.find((a) => a.id === "Liabilities:Card")?.statement;
  if (!billing) throw new Error("the cycle did not load");
  return billing;
}

const cycleOf = (lines: string): Cycle => billingOf(lines).cycle;

/** The `due` of a billing cycle, as written. */
function due(text: string): Due {
  const written = billingOf(`from 2026-01-25\nevery 1 month\ndue ${text}`).due;
  if (!written) throw new Error("the due did not load");
  return written;
}

const first = (cycle: Cycle, n: number) => {
  const out: string[] = [];
  for (const p of periodDates(cycle, "monday")) {
    if (out.length === n) break;
    out.push(`${String(p.n)} ${p.label} ${p.nominal} ${String(p.segment)}`);
  }
  return out;
};

describe("periodDates", () => {
  it("counts every date from from, clamping to the month's last day", () => {
    expect(first(cycleOf("from 2026-01-31\nevery 1 month"), 4)).toEqual([
      "1 2026-01 2026-01-31 0",
      "2 2026-02 2026-02-28 0",
      "3 2026-03 2026-03-31 0",
      "4 2026-04 2026-04-30 0",
    ]);
  });
  it("replaces the earlier segment's period in the month of the later one's from, numbering on", () => {
    expect(
      first(cycleOf("from 2026-01-25\nevery 1 month\nfrom 2026-03-27\nevery 1 month"), 4),
    ).toEqual([
      "1 2026-01 2026-01-25 0",
      "2 2026-02 2026-02-25 0",
      "3 2026-03 2026-03-27 1",
      "4 2026-04 2026-04-27 1",
    ]);
  });
  it("goes forward, with a label of its own for every period, whatever the units", () => {
    // Months and quarters fall on the 5th, so July has a period before the change as well.
    const units = ["day", "week", "month", "quarter", "year"];
    for (const a of units)
      for (const b of units) {
        const cycle = cycleOf(
          `from 2026-01-05\nevery 1 ${a}\nfrom 2026-07-20\nevery 1 ${b}\nuntil 2026-10-31`,
        );
        const list = [...periodDates(cycle, "monday")];
        const dates = list.map((p) => p.nominal);
        expect(dates).toEqual([...new Set(dates)].sort());
        expect(dates).toContain("2026-07-20");
        expect(new Set(list.map((p) => p.label)).size).toBe(list.length);
        expect(list.map((p) => labelMonth(p.label))).toEqual(dates.map((d) => d.slice(0, 7)));
        expect(list.map((p) => findPeriod(cycle, "monday", p.label))).toEqual(list);
      }
  });
  it("stops at count and until", () => {
    expect([
      ...periodDates(cycleOf("from 2026-01-25\nevery 1 month\ncount 2"), "monday"),
    ]).toHaveLength(2);
    expect(
      [...periodDates(cycleOf("from 2026-01-25\nevery 1 month\nuntil 2026-04-24"), "monday")].map(
        (p) => p.label,
      ),
    ).toEqual(["2026-01", "2026-02", "2026-03"]);
  });
});

describe("emptySegments", () => {
  it("lists the segments a later one replaces entirely", () => {
    const cycle = cycleOf(
      "from 2026-01-25\nevery 1 month\nfrom 2026-03-10\nevery 1 month\nfrom 2026-03-20\nevery 1 month",
    );
    expect(emptySegments(cycle, "monday")).toEqual([1]);
    expect(emptySegments(cycleOf("from 2026-01-25\nevery 1 month"), "monday")).toEqual([]);
  });
});

describe("findPeriod and selectedPeriods", () => {
  const cycle = cycleOf("from 2026-01-25\nevery 1 month\ncount 12");
  it("finds a period by label or number", () => {
    expect(findPeriod(cycle, "monday", "2026-10")?.n).toBe(10);
    expect(findPeriod(cycle, "monday", "n10")?.label).toBe("2026-10");
    for (const missing of ["2025-12", "2027-01", "n13", "2026-10-25", "2026-Q4"])
      expect(findPeriod(cycle, "monday", missing)).toBeUndefined();
  });
  it("finds a period by its place in the month", () => {
    expect(findPeriod(cycle, "monday", "2026-10/1")?.label).toBe("2026-10");
    expect(findPeriod(cycle, "monday", "2026-10/2")).toBeUndefined();
    const weekly = cycleOf("from 2026-03-04\nevery 1 week");
    expect(
      ["2026-03", "2026-03/1", "2026-03/4", "2026-04", "2026-04/5"].map(
        (l) => findPeriod(weekly, "monday", l)?.nominal,
      ),
    ).toEqual(["2026-03-04", "2026-03-04", "2026-03-25", "2026-04-01", "2026-04-29"]);
    for (const missing of ["2026-02", "2026-03/5", "2026-03/0"])
      expect(findPeriod(weekly, "monday", missing)).toBeUndefined();
  });
  it("agrees with walking the cycle, far from its start and across a segment change", () => {
    // 2056-01-31 is 10987 days after 2026-01-01.
    const daily = cycleOf("from 2026-01-01\nevery 1 day\nuntil 2056-02-29");
    const far = { n: 10988, label: "2056-01/31", nominal: "2056-01-31", segment: 0 };
    // Days up to 2056-01-09, then weeks from 2056-01-10: the tenth period of the month.
    const changed = cycleOf(
      "from 2026-01-01\nevery 1 day\nfrom 2056-01-10\nevery 1 week\nuntil 2056-02-29",
    );
    const after = { n: 10968, label: "2056-01/11", nominal: "2056-01-17", segment: 1 };
    for (const [cycle, expected] of [
      [daily, far],
      [changed, after],
    ] as const) {
      expect(findPeriod(cycle, "monday", expected.label)).toEqual(expected);
      expect(findPeriod(cycle, "monday", `n${String(expected.n)}`)).toEqual(expected);
      const walked = [...periodDates(cycle, "monday")].slice(-60);
      expect(walked).toContainEqual(expected);
      expect(walked.map((p) => findPeriod(cycle, "monday", `n${String(p.n)}`))).toEqual(walked);
    }
  });
  it("selects a range, both ends included, or nothing when an end is missing", () => {
    expect(selectedPeriods(cycle, "monday", "2026-01", "2026-03")).toEqual([1, 2, 3]);
    expect(selectedPeriods(cycle, "monday", "n10", "n12")).toEqual([10, 11, 12]);
    expect(selectedPeriods(cycle, "monday", "n5", undefined)).toEqual([5]);
    expect(selectedPeriods(cycle, "monday", "n10", "n20")).toBeUndefined();
  });
});

describe("dueDate", () => {
  it("adds days, or takes a day of the next month, clamped to its last day", () => {
    expect(dueDate("2026-10-25", due("+16 days"))).toBe("2026-11-10");
    expect(dueDate("2026-12-25", due("+16 days"))).toBe("2027-01-10");
    expect(dueDate("2026-10-25", due("+0 days"))).toBe("2026-10-25");
    expect(dueDate("2026-01-25", due("next-month 31"))).toBe("2026-02-28");
    expect(dueDate("2028-01-25", due("next-month 30"))).toBe("2028-02-29");
    expect(dueDate("2026-12-25", due("next-month 5"))).toBe("2027-01-05");
    expect(dueDate("2026-03-31", due("next-month 31"))).toBe("2026-04-30");
  });
});
