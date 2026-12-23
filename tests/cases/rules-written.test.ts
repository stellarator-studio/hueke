// docs/dsl/formatting.md, "Canonical form", and docs/core/ledger.md, "API": schedules and
// installment plans written and replaced.
import { describe, expect, it } from "vitest";
import {
  addRecords,
  check,
  replaceRule,
  serialize,
  type DeclarationData,
  type Hueke,
  type TextPatch,
} from "../../srcs/index.js";
import { ledger, SHARED } from "./ledger.js";

const declared = (h: Hueke, id: string): DeclarationData => {
  const found = h.data
    .get("main.hueke")
    ?.items.find(
      (x): x is DeclarationData =>
        (x.kind === "schedule" || x.kind === "installment") && x.anchor?.name === id,
    );
  if (!found) throw new Error(`no rule ${id}`);
  return found;
};
const written = (text: string, id: string): string => {
  const h = ledger(text);
  return serialize(h, declared(h, id));
};
const applied = (h: Hueke, patch: TextPatch): string => {
  const text = h.data.get(patch.source)?.text ?? "";
  expect(text.slice(patch.start, patch.end)).toBe(patch.expect);
  return text.slice(0, patch.start) + patch.text + text.slice(patch.end);
};
const errors = (h: Hueke): string[] =>
  check(h)
    .filter((d) => d.severity === "error")
    .map((d) => d.code);

const RENT = `schedule %rent ! "Rent" @landlord ^home #fixed ; the flat
    ; paid on the 5th
    from 2026-09-05
    every 1 month
    from 2027-03-10
    every 1 month
    until 2027-12-31
    skip 2026-12
    override 2027-01 date 2027-01-08 ; holiday
    ;; contract: A-12
    Expenses:Housing  15,000 NTD #housing
        ;; note: second floor
        - Room  = 15,000 NTD
    Bank:Checking
`.replaceAll(/(\S) ([;])/g, "$1  $2");

const RENT_LOOSE = `schedule   %rent !  "Rent" @person:landlord ^home #tag:fixed ; the flat
  ; paid on the 5th
  ;; contract: A-12
  override  2027-01  date 2027-01-08  ; holiday
  skip 2026-12
  from 2026-09-05
  every  1  month
  until 2027-12-31
  from 2027-03-10
  every 1 month
  Expenses:Housing 15000 NTD #housing
    ;; note: second floor
    - Room  = 15000 NTD
  Bank:Checking
`;

const SCOOTER = `installment %scooter "Scooter"
    principal 12,000 NTD
    count 12
    method amortized
    rate 12%
    rounding down
    absorb first
    fee 50 NTD
    from 2026-11-05
    every 1 month
    override n7..n12 rate 6%
    override n3 amount 1,000 NTD
    Liabilities:Installments  amount
    Expenses:Interest         interest
    Expenses:Fees             fee
    Bank:Checking
`;

describe("the canonical form of a schedule or an installment plan", () => {
  it("is a fixed point", () => {
    expect(written(RENT, "rent")).toBe(RENT);
    expect(written(SCOOTER, "scooter")).toBe(SCOOTER);
  });

  it("puts the lines in order, each comment with its line", () => {
    expect(written(RENT_LOOSE, "rent")).toBe(RENT);
  });

  it("puts segments in the order of their days, each with its step", () => {
    const text = `schedule %gym
    from 2027-01-10
    every 2 week
    from 2026-09-05
    every 1 month
    Expenses:Gym  100 NTD
    Assets:Cash
`;
    expect(written(text, "gym")).toBe(`schedule %gym
    from 2026-09-05
    every 1 month
    from 2027-01-10
    every 2 week
    Expenses:Gym  100 NTD
    Assets:Cash
`);
  });

  it("keeps a plan's card, with the statement it starts at", () => {
    const card = `account Liabilities:Card %card
    statement
        from 2026-09-25
        every 1 month
`;
    const plan = `installment %phone
    principal 3,000 NTD
    count 3
    method zero-rate
    follows card
    from 2026-10-25
    Liabilities:Installments  amount
    Liabilities:Card
`;
    expect(written(`${card}\n${plan}`, "phone")).toBe(plan);
  });

  it("writes a negated slot", () => {
    const text = SCOOTER.replace("Bank:Checking\n", "Bank:Checking             -amount\n")
      .replace("    fee 50 NTD\n", "")
      .replace(/ {4}Expenses.*\n/g, "");
    const h = ledger(text);
    expect(serialize(h, declared(h, "scooter"))).toContain(
      "    Bank:Checking             -amount\n",
    );
  });

  it("does not exist for what is reserved", () => {
    const h = ledger(SCOOTER);
    const plan = declared(h, "scooter");
    const line = { kind: "property", key: "first-period", value: "daily" } as const;
    expect(() => serialize(h, { ...plan, lines: [...plan.lines, line] })).toThrow("first-period");
  });
});

describe("replaceRule", () => {
  const AROUND = `${RENT}
2026-09-05 * %rent/2026-09
`;

  it("writes the declaration over its block and leaves the rest", () => {
    const h = ledger(AROUND.replace(RENT, RENT_LOOSE));
    const text = applied(h, replaceRule(h, { id: "rent", declaration: declared(h, "rent") }));
    expect(text.endsWith(`\n${AROUND}`)).toBe(true);
  });

  it("changes what is given", () => {
    const h = ledger(SCOOTER);
    const plan = declared(h, "scooter");
    const patch = replaceRule(h, {
      id: "scooter",
      declaration: {
        ...plan,
        lines: [...plan.lines, { kind: "property", key: "override", value: "n9 fee 60 NTD" }],
      },
    });
    const text = applied(h, patch);
    expect(text).toContain("    override n9 fee 60 NTD\n    Liabilities");
    expect(errors(ledger(text.replace(SHARED, "")))).toEqual(errors(h));
  });

  it("leaves the comments before the next record where they are", () => {
    const next = "\n; the scooter\n;   from the shop\n";
    const h = ledger(`${RENT}${next}${SCOOTER}`);
    const text = applied(h, replaceRule(h, { id: "rent", declaration: declared(h, "rent") }));
    expect(text).toContain(`${RENT}${next}${SCOOTER}`);
  });

  it("adds one too, through addRecords", () => {
    const h = ledger(SCOOTER);
    const plan = { ...declared(h, "scooter"), anchor: { name: "scooter-2" } };
    const patch = addRecords(h, { source: "main.hueke", records: [plan] });
    expect(patch.text).toContain("\ninstallment %scooter-2 ");
  });

  it("refuses an unknown anchor, another kind and what cannot be read back", () => {
    const h = ledger(`${RENT}\n${SCOOTER}`);
    const rent = declared(h, "rent");
    expect(() => replaceRule(h, { id: "none", declaration: rent })).toThrow("none");
    expect(() => replaceRule(h, { id: "scooter", declaration: rent })).toThrow("installment");
    expect(() => replaceRule(h, { id: "rent", declaration: { ...rent, postings: [] } })).toThrow();
    const [first] = declared(h, "scooter").postings;
    expect(() =>
      replaceRule(h, { id: "rent", declaration: { ...rent, postings: first ? [first] : [] } }),
    ).toThrow();
  });
});
