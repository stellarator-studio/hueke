// docs/core/transactions.md
import { describe, expect, it } from "vitest";
import {
  addRecords,
  addTransaction,
  balanceChecks,
  check,
  Hueke,
  markStatus,
  parse,
  query,
  removeTransaction,
  replaceTransaction,
  setOccurrence,
  type BalanceData,
  type DeclarationData,
  type ItemData,
  type PostingData,
  type TextPatch,
  type Transaction,
  type TransactionData,
} from "../../srcs/index.js";
import { balanceOf, codes, ledger, modules } from "./ledger.js";

describe("a plain expense", () => {
  const h = ledger(`
2026-10-12 * "Lunch"
    Expenses:Food     180 NTD
    Assets:Cash      -180 NTD
`);
  it("balances", () => {
    expect(codes(h)).toEqual([]);
    expect(balanceOf(h, "Assets:Cash", "2026-10-12")).toBe("-180");
    expect(balanceOf(h, "Expenses:Food", "2026-10-12")).toBe("180");
  });
});

describe("breakdown", () => {
  const h = ledger(`
2026-10-12 * "Breakfast" @xx_breakfast
    Expenses:Food     200 NTD
        - Bubble tea  3cups * 40 = 120
        - Toast  = 65 NTD
        - Apples  2 kg
        - Discount  = -10
        - Straws
    Assets:Cash      -200 NTD
`);
  it("keeps the breakdown out of the balance", () => {
    expect(codes(h)).toEqual([]);
    expect(balanceOf(h, "Expenses:Food", "2026-10-12")).toBe("200");
  });
  it("keeps only what is written, without the posting's commodity", () => {
    const [posting] = query(h).accounts("Expenses:Food").postings();
    expect(posting?.breakdown).toEqual([
      {
        name: "Bubble tea",
        quantity: { value: "3", unit: "cups" },
        unitPrice: { value: "40" },
        total: { value: "120" },
      },
      { name: "Toast", total: { value: "65", commodity: "NTD" } },
      { name: "Apples", quantity: { value: "2", unit: "kg" } },
      { name: "Discount", total: { value: "-10" } },
      { name: "Straws" },
    ]);
  });

  const line = (breakdown: string, posting = "Expenses:Food     200 NTD") =>
    ledger(`
2026-10-12 * "Meal"
    ${posting}
        ${breakdown}
    Assets:Cash
`);
  const breakdownOf = (g: Hueke) => query(g).accounts("Expenses:Food").postings()[0]?.breakdown;

  it("reports a unit price in another commodity than the posting's amount", () => {
    const g = line("- Ramen  1 * 1200 JPY");
    expect(codes(g)).toEqual(["breakdown.commodity-mismatch"]);
    expect(check(g)[0]?.severity).toBe("error");
    expect(g.transactions).toHaveLength(1);
    expect(breakdownOf(g)).toEqual([
      { name: "Ramen", quantity: { value: "1" }, unitPrice: { value: "1200", commodity: "JPY" } },
    ]);
  });
  const exchanged = "Expenses:Food     1200 JPY @@ 260 NTD";
  it("accepts a line in the commodity of the posting's amount", () => {
    expect(codes(line("- Ramen  = 1200 JPY", exchanged))).toEqual([]);
  });
  it("accepts a line in the commodity of the posting's price", () => {
    expect(codes(line("- Ramen  = 260 NTD", exchanged))).toEqual([]);
    expect(codes(line("- Ramen  1 * 260 NTD", "Expenses:Food     1200 JPY @ 0.2 NTD"))).toEqual([]);
  });
  it("lets each line choose its commodity on its own", () => {
    const g = ledger(`
2026-10-12 * "Meal"
    ${exchanged}
        - Ramen  = 1000 JPY
        - Tea  = 43 NTD
    Assets:Cash
`);
    expect(codes(g)).toEqual([]);
    expect(breakdownOf(g)).toEqual([
      { name: "Ramen", total: { value: "1000", commodity: "JPY" } },
      { name: "Tea", total: { value: "43", commodity: "NTD" } },
    ]);
  });
  it("reports one line holding both commodities of the posting", () => {
    const g = line("- Ramen  1 * 1000 JPY = 217 NTD", exchanged);
    expect(codes(g)).toEqual(["breakdown.commodity-mismatch"]);
    expect(g.transactions).toHaveLength(1);
    expect(breakdownOf(g)).toEqual([
      {
        name: "Ramen",
        quantity: { value: "1" },
        unitPrice: { value: "1000", commodity: "JPY" },
        total: { value: "217", commodity: "NTD" },
      },
    ]);
  });
  it("reports a commodity not written on the posting", () => {
    const g = line("- Ramen  = 260 USD", exchanged);
    expect(codes(g)).toEqual(["breakdown.commodity-mismatch"]);
    expect(breakdownOf(g)).toEqual([{ name: "Ramen", total: { value: "260", commodity: "USD" } }]);
  });
  it("accepts a line in the commodity of the posting's cost", () => {
    const g = ledger(`
2026-10-12 * "Buy shares"
    Assets:Broker     10 AAPL {150 USD}
        - Share  1 * 150 USD = 150 USD
    Bank:USDAccount  -1500 USD
`);
    expect(codes(g)).toEqual([]);
    expect(query(g).accounts("Assets:Broker").postings()[0]?.breakdown).toEqual([
      {
        name: "Share",
        quantity: { value: "1" },
        unitPrice: { value: "150", commodity: "USD" },
        total: { value: "150", commodity: "USD" },
      },
    ]);
  });
  it("reports a unit price and a total in different commodities", () => {
    const g = line("- Toast  1 * 65 NTD = 65 USD");
    expect(codes(g)).toEqual(["breakdown.commodity-mismatch"]);
    expect(breakdownOf(g)).toEqual([
      {
        name: "Toast",
        quantity: { value: "1" },
        unitPrice: { value: "65", commodity: "NTD" },
        total: { value: "65", commodity: "USD" },
      },
    ]);
  });
  it("leaves an omitted posting amount out of the comparison", () => {
    const g = ledger(`
2026-10-12 * "Meal"
    Expenses:Food
        - Ramen  = 1200 JPY
    Assets:Cash     -200 NTD
`);
    expect(codes(g)).toEqual([]);
  });
  it("compares only the line's own two under an omitted posting amount", () => {
    const g = ledger(`
2026-10-12 * "Meal"
    Expenses:Food
        - Ramen  1 * 1200 JPY = 260 NTD
        - Toast  1 * 65 USD = 65 USD
    Assets:Cash     -200 NTD
`);
    expect(codes(g)).toEqual(["breakdown.commodity-mismatch"]);
    expect(check(g)[0]?.message).toContain("Ramen");
  });
  it("drops the figures of an expression and keeps the name", () => {
    const g = line("- Toast  = (130/2)");
    expect(codes(g)).toEqual(["breakdown.invalid-figure"]);
    expect(check(g)[0]?.severity).toBe("warning");
    expect(breakdownOf(g)).toEqual([{ name: "Toast" }]);
  });
  it("drops the figures of parts out of order or a number that does not fit the marks", () => {
    for (const figure of ["= 65 * 2", "1.000,5", "* 40 3cups"]) {
      const g = line(`- Toast  ${figure}`);
      expect(codes(g)).toEqual(["breakdown.invalid-figure"]);
      expect(breakdownOf(g)).toEqual([{ name: "Toast" }]);
    }
  });
  it("creates no commodity and never reports an undeclared one", () => {
    const g = ledger(`
option strict commodity

2026-10-12 * "Meal"
    Expenses:Food
        - Points  = 40 POINT
    Assets:Cash      -200 NTD
`);
    expect(codes(g, true)).toEqual([]);
    expect(g.commodities.map((c) => c.id)).not.toContain("POINT");
    expect(breakdownOf(g)).toEqual([
      { name: "Points", total: { value: "40", commodity: "POINT" } },
    ]);
  });
  it("reads a number alone, after two spaces, as a quantity", () => {
    const g = line("- Toast  65");
    expect(codes(g)).toEqual([]);
    expect(breakdownOf(g)).toEqual([{ name: "Toast", quantity: { value: "65" } }]);
  });
  it("reads an alias as its commodity's code", () => {
    const g = ledger(`
commodity NTD
    precision 0
    alias NT$ prefix

2026-10-12 * "Meal"
    Expenses:Food     200 NTD
        - Toast  = NT$65
    Assets:Cash
`);
    expect(codes(g)).toEqual([]);
    expect(breakdownOf(g)).toEqual([{ name: "Toast", total: { value: "65", commodity: "NTD" } }]);
  });
  it("checks no decimal places and affects no inferred precision", () => {
    const g = ledger(`
2026-10-12 * "Meal"
    Expenses:Food     200 NTD
        - Toast  1 * 65.125 NTD = 65.125 NTD
        - Snack  = 1.5 EUR
    Assets:Cash
`);
    expect(codes(g, true)).toContain("breakdown.commodity-mismatch");
    expect(codes(g, true)).not.toContain("posting.excess-precision");
    expect(g.commodities.map((c) => c.id)).not.toContain("EUR");
  });
});

describe("an omitted amount", () => {
  it("fills it in", () => {
    const h = ledger(`
2026-10-12 * "Lunch"
    Expenses:Food    180 NTD
    Assets:Cash
`);
    expect(codes(h)).toEqual([]);
    expect(balanceOf(h, "Assets:Cash", "2026-10-12")).toBe("-180");
  });
  it("cannot omit two", () => {
    const h = ledger(`
2026-10-12 * "Lunch"
    Expenses:Food    180 NTD
    Assets:Cash
    Bank:Checking
`);
    expect(codes(h)).toEqual(["txn.amount-not-inferable"]);
    expect(h.transactions).toEqual([]);
  });
  it("keeps the filled-in posting's own effective time", () => {
    const h = ledger(`
2026-10-12 * "Transfer"
    Assets:Cash      500 NTD
    Bank:Checking  [2026-10-14]
`);
    expect(codes(h)).toEqual([]);
    expect(balanceOf(h, "Bank:Checking", "2026-10-13")).toBe("0");
    expect(balanceOf(h, "Bank:Checking", "2026-10-14")).toBe("-500");
  });
  it("uses the price's total", () => {
    const h = ledger(`
2026-10-12 * "Bought USD"
    Bank:USDAccount    100 USD @ 32 NTD
    Bank:Checking
`);
    expect(codes(h)).toEqual([]);
    expect(balanceOf(h, "Bank:Checking", "2026-10-12")).toBe("-3200");
  });
  it("cannot choose between two commodities", () => {
    const h = ledger(`
2026-10-12 * "Deposited two foreign currencies from cash"
    Bank:USDAccount     100 USD
    Bank:JPYAccount    3000 JPY
    Assets:Cash
`);
    expect(codes(h)).toEqual(["txn.amount-not-inferable"]);
    expect(h.transactions).toEqual([]);
  });
});

describe("unbalanced", () => {
  it("one commodity", () => {
    const h = ledger(`
2026-10-12 * "Lunch"
    Expenses:Food     180 NTD
    Assets:Cash      -150 NTD
`);
    expect(codes(h)).toEqual(["txn.unbalanced"]);
    expect(checkMessages(h).join()).toContain("30 NTD");
    // The transaction still loads and its postings count.
    expect(balanceOf(h, "Assets:Cash", "2026-10-12")).toBe("-150");
  });
  it.each([
    ["planned", "!"],
    ["cancelled", "#"],
  ])("a %s transaction", (occurrence, mark) => {
    const h = ledger(`
2026-10-12 ${mark} "Lunch"
    Expenses:Food     180 NTD
    Assets:Cash      -150 NTD
`);
    expect(codes(h)).toEqual(["txn.unbalanced"]);
    expect(h.transactions.map((t) => t.occurrence)).toEqual([occurrence]);
  });
  it("two commodities without a price", () => {
    const h = ledger(`
2026-10-12 * "Bought JPY (rate left out)"
    Assets:Cash      1000 JPY
    Bank:Checking    -220 NTD
`);
    expect(codes(h)).toEqual(["txn.unbalanced"]);
    const [message] = checkMessages(h);
    expect(message).toContain("1000 JPY");
    expect(message).toContain("-220 NTD");
  });
});

describe("tolerance", () => {
  const unbalanced = (text: string): string[] => codes(ledger(text));
  it("within tolerance", () => {
    expect(
      unbalanced(
        `2026-10-12 * "Bought USD"\n    Bank:USDAccount  3 USD @ 32.123 NTD\n    Bank:Checking  -96 NTD\n`,
      ),
    ).toEqual([]);
  });
  it("beyond tolerance", () => {
    expect(
      unbalanced(
        `2026-10-12 * "Bought USD"\n    Bank:USDAccount  3 USD @ 32.123 NTD\n    Bank:Checking  -97 NTD\n`,
      ),
    ).toEqual(["txn.unbalanced"]);
  });
  it("precision 0", () => {
    expect(
      unbalanced(`2026-10-21 * "Ramen"\n    Expenses:Food  1000 JPY\n    Assets:Cash  -1001 JPY\n`),
    ).toEqual(["txn.unbalanced"]);
  });
  it("two converted postings", () => {
    expect(
      unbalanced(
        `2026-10-12 * "x"\n    Expenses:Groceries  1 USD @ 32.4 NTD\n    Expenses:Other  1 USD @ 32.4 NTD\n    Bank:Checking  -64 NTD\n`,
      ),
    ).toEqual([]);
  });
  it("one converted posting", () => {
    expect(
      unbalanced(
        `2026-10-12 * "x"\n    Expenses:Groceries  2 USD @ 32.4 NTD\n    Bank:Checking  -64 NTD\n`,
      ),
    ).toEqual(["txn.unbalanced"]);
  });
  it("excess precision is a warning", () => {
    const h = ledger(
      `2026-10-12 * "Lunch"\n    Expenses:Food  180.5 NTD\n    Assets:Cash  -180.5 NTD\n`,
    );
    expect(codes(h)).toEqual(["posting.excess-precision", "posting.excess-precision"]);
    expect(check(h).map((d) => d.severity)).toEqual(["warning", "warning"]);
    expect(balanceOf(h, "Assets:Cash", "2026-10-12")).toBe("-180.5");
  });
  it("checks only amounts written in a commodity with a declared precision", () => {
    const h = ledger(`
2026-10-12 * "Points with an inferred precision"
    Assets:Points       1.125 POINT
    Income:Rewards     -1.125 POINT

2026-10-12 * "An item, prices and a filled-in amount"
    Assets:Equipment    1 camera-01 @@ 300.5 NTD
    Bank:USDAccount     10 USD @ 32.125 NTD
    Bank:Checking
`);
    expect(codes(h, true)).toEqual(["name.inferred-commodity"]);
    expect(balanceOf(h, "Bank:Checking", "2026-10-12")).toBe("-621.75");
  });
});

describe("status marks", () => {
  it("header and posting marks", () => {
    const h = ledger(`
2026-10-12 "Supermarket"
    * Expenses:Groceries     300 NTD
    Assets:Cash             -300 NTD

2026-10-13 * "Bookstore"
    Expenses:Other     200 NTD
    Assets:Cash       -200 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(
      query(h)
        .postings()
        .map((p) => `${p.account} ${p.status}`),
    ).toEqual([
      "Expenses:Groceries cleared",
      "Assets:Cash none",
      "Expenses:Other cleared",
      "Assets:Cash cleared",
    ]);
    expect(balanceOf(h, "Assets:Cash", "2026-10-13")).toBe("-500");
  });

  it("a cleared posting in a planned transaction", () => {
    const h = ledger(`
2026-11-15 ! "Tax due"
    * Expenses:Tax     8000 NTD
    Bank:Checking     -8000 NTD
`);
    expect(codes(h)).toEqual(["txn.cleared-not-occurred"]);
    expect(h.transactions[0]?.postings.map((p) => p.status)).toEqual(["none", "none"]);
  });
});

function checkMessages(h: Hueke): string[] {
  return check(h)
    .filter((d) => d.severity === "error")
    .map((d) => d.message);
}

describe("occurrence and correcting a record", () => {
  const h = ledger(`
2026-10-12 # "Lunch"
    Expenses:Food     180 NTD
    Assets:Cash      -180 NTD

2026-10-12 * "Lunch (corrected to 150)"
    Expenses:Food     150 NTD
    Assets:Cash      -150 NTD

2026-10-20 ! "Book to buy"
    Expenses:Other    1000 NTD
    Assets:Cash      -1000 NTD
`);
  it("counts only occurred transactions", () => {
    expect(codes(h)).toEqual([]);
    expect(h.transactions.map((t) => t.occurrence)).toEqual(["cancelled", "occurred", "planned"]);
    expect(balanceOf(h, "Assets:Cash", "2026-10-31")).toBe("-150");
    expect([...query(h)].map((t) => t.description)).toEqual(["Lunch (corrected to 150)"]);
    const cancelled = [...query(h).accounts("Expenses:Food").occurrence("cancelled")];
    expect(cancelled.map((t) => [t.description, t.postings[0]?.amount.value])).toEqual([
      ["Lunch", "180"],
    ]);
  });
});

describe("system-generated transactions", () => {
  it("take the module of the Balance that generates them, and have no span", () => {
    const h = modules({
      "main.hueke": "option timezone Asia/Taipei\ninclude 2026/10.hueke\n",
      "2026/10.hueke": `2026-10-01 * "Opening"
    Bank:Checking      1000 NTD
    Equity:Opening    -1000 NTD

2026-10-25 balance Bank:Checking 950 NTD pad -> Expenses:ReconcileDiff
`,
    });
    const generated = h.transactions.find((t) => t.id === "~balance.1");
    expect(generated?.source).toBe("2026/10.hueke");
    expect(h.balances[0]?.source).toBe("2026/10.hueke");
    expect(generated).not.toHaveProperty("span");
    expect(generated).not.toHaveProperty("origin");
    expect([...query(h).tags("system:balance")].map((t) => t.id)).toEqual(["~balance.1"]);
  });
});

describe("order of transactions", () => {
  const names = (ts: Iterable<Transaction>): string[] => [...ts].map((t) => t.description ?? t.id);

  describe("a pad on the same day as source transactions", () => {
    const h = ledger(`
2026-10-01 * "Opening"
    Bank:Checking      1000 NTD
    Equity:Opening    -1000 NTD

2026-10-25 balance Bank:Checking 950 NTD pad -> Expenses:ReconcileDiff

2026-10-25 * "Late transfer"
    Expenses:Other      100 NTD
    Bank:Checking      -100 NTD

2026-10-25 * "Same day, written after"
    Expenses:Other        0 NTD
    Assets:Cash           0 NTD
`);
    it("puts generated transactions after source ones at the same time", () => {
      expect(codes(h)).toEqual([]);
      expect(names(h.transactions)).toEqual([
        "Opening",
        "Late transfer",
        "Same day, written after",
        "~balance.1",
      ]);
    });
    it("orders source transactions at the same time by source position", () => {
      expect(names(query(h).within("2026-10-25"))).toEqual([
        "Late transfer",
        "Same day, written after",
        "~balance.1",
      ]);
    });
  });

  describe("a time of day and a date on the same day", () => {
    const h = ledger(`
2026-10-12 * "Dinner, date only"
    Expenses:Food     300 NTD
    Assets:Cash      -300 NTD

2026-10-12T23:59 * "Late snack"
    Expenses:Food      50 NTD
    Assets:Cash       -50 NTD

2026-10-12T08:00 * "Breakfast"
    Expenses:Food      80 NTD
    Assets:Cash       -80 NTD

2026-10-11 * "The day before"
    Expenses:Food     100 NTD
    Assets:Cash      -100 NTD
`);
    it("sorts each time at its end, so times of day come before the date", () => {
      expect(codes(h)).toEqual([]);
      expect(names(h.transactions)).toEqual([
        "The day before",
        "Breakfast",
        "Late snack",
        "Dinner, date only",
      ]);
    });
    it("uses the same order in query results", () => {
      expect(names(query(h))).toEqual([
        "The day before",
        "Breakfast",
        "Late snack",
        "Dinner, date only",
      ]);
      expect(
        query(h)
          .accounts("Expenses:Food")
          .postings()
          .map((p) => p.amount.value),
      ).toEqual(["100", "80", "50", "300"]);
    });
  });

  describe("intervals and points with the same end", () => {
    // In Asia/Taipei, October ends at 2026-11-01T00:00, the moment the point below is written at.
    const h = ledger(`
2026-11-01T00:00 "Point at the end of October"

2026-10 "Month note"

2026-10-31 * "Last day of October"
    Expenses:Food     100 NTD
    Assets:Cash      -100 NTD

2026-10-25..2026-10-31 "Last week of October"
`);
    it("puts intervals before a point at their end, and the shorter interval first", () => {
      expect(codes(h)).toEqual([]);
      expect(names(h.transactions)).toEqual([
        "Last day of October",
        "Last week of October",
        "Month note",
        "Point at the end of October",
      ]);
    });
    it("uses the same order in query results", () => {
      expect(names(query(h).overlaps("2026-10..2026-11"))).toEqual([
        "Last day of October",
        "Last week of October",
        "Month note",
        "Point at the end of October",
      ]);
    });
  });

  describe("equal intervals", () => {
    const h = ledger(`
2026-10-01..2026-10-31 "Written as an interval"

2026-10 "Written as a month"
`);
    it("fall back to source position", () => {
      expect(names(h.transactions)).toEqual(["Written as an interval", "Written as a month"]);
    });
  });

  describe("the effective time decides, not the accounting time", () => {
    const h = ledger(`
2026-10-31=2026-10 * "October building fee"
    Expenses:Housing     2000 NTD
    Bank:Checking       -2000 NTD

2026-10-20 * "Groceries"
    Expenses:Food     300 NTD
    Bank:Checking    -300 NTD
`);
    it("sorts by the effective day", () => {
      expect(codes(h)).toEqual([]);
      expect(names(h.transactions)).toEqual(["Groceries", "October building fee"]);
    });
  });

  describe("records in different time zones", () => {
    // Tokyo 2026-10-21T00:30 is UTC 2026-10-20T15:30; Taipei 2026-10-20T23:45 is UTC 15:45.
    const h = ledger(`
2026-10-20T23:45 * "Taipei, late evening"
    Expenses:Food     100 NTD
    Assets:Cash      -100 NTD

2026-10-21T00:30[Asia/Tokyo] * "Tokyo, after midnight"
    Expenses:Food    1000 JPY
    Assets:Cash     -1000 JPY
`);
    it("sorts by the actual UTC moment", () => {
      expect(codes(h)).toEqual([]);
      expect(names(h.transactions)).toEqual(["Tokyo, after midnight", "Taipei, late evening"]);
    });
    it("keeps that order after filtering by date", () => {
      expect(names(query(h).within("2026-10-20..2026-10-21"))).toEqual([
        "Tokyo, after midnight",
        "Taipei, late evening",
      ]);
      expect(
        query(h)
          .accounts("Assets:Cash")
          .postings()
          .map((p) => p.amount.commodity),
      ).toEqual(["JPY", "NTD"]);
    });
  });

  describe("postings with their own effective times", () => {
    const h = ledger(`
2026-10-12 * "Transfer"
    Assets:Cash          500 NTD
    Bank:Checking       -500 NTD [2026-10-12T10:00]

2026-10-12T09:00 * "Card payment"
    Expenses:Food        200 NTD
    Bank:Checking       -200 NTD

2026-10-11 * "Deposit"
    Bank:Checking       1000 NTD [2026-10-13]
    Assets:Cash        -1000 NTD
`);
    it("sorts postings by their own time on the axis", () => {
      expect(codes(h)).toEqual([]);
      expect(
        query(h)
          .accounts("Bank:Checking")
          .postings()
          .map((p) => p.amount.value),
      ).toEqual(["-200", "-500", "1000"]);
    });
  });
});

describe("tags, references and anchors", () => {
  it("keep what they resolve to, and leave out what is skipped", () => {
    const h = ledger(`
2026-10-18 %trip "Trip"

2026-10-19 * "Hotel" @NAT @payee:KEN ^trip #trip #claim #category:x
    Expenses:Lodging     8000 NTD
    Bank:Checking       -8000 NTD
`);
    expect(codes(h)).toEqual(["name.unknown-role", "tag.unknown-scope"]);
    const hotel = h.transactions.find((t) => t.description === "Hotel");
    expect(hotel?.primaryTag).toBe("trip");
    expect(hotel?.primaryTarget).toBe("trip");
    expect(hotel?.tags).toStrictEqual([
      { scope: "tag", ref: { name: "trip" }, target: "trip" },
      { scope: "tag", ref: { name: "claim" } },
    ]);
    expect(hotel?.refs).toEqual([{ role: "person", entity: "NAT" }]);
    expect(hotel?.origin?.refs).toEqual(["NAT", "payee:KEN"]);
    expect(hotel?.origin?.tags).toStrictEqual([
      { ref: { name: "trip" } },
      { ref: { name: "claim" } },
      { scope: "category", ref: { name: "x" } },
    ]);
  });
  it("give a posting its own tags, then its transaction's", () => {
    const h = ledger(`
2026-10-19 * "Hotel" #trip
    Expenses:Lodging     8000 NTD  #claim
    Bank:Checking       -8000 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.postings.map((p) => p.tags.map((t) => t.ref.name))).toEqual([
      ["claim", "trip"],
      ["trip"],
    ]);
  });
});

// ---- Writing transactions ----

/** The example of "Writing transactions". */
const WRITING = `2026-10-12 * "Lunch"
    Expenses:Food    180 NTD
    Assets:Cash

2026-10-13 "Taxi"
    Expenses:Transport    250 NTD
    * Assets:Cash        -250 NTD

2026-10-14 balance Assets:Cash -500 NTD pad -> Equity:Opening
`;

const FOOD: PostingData = {
  cleared: false,
  account: "Expenses:Food",
  amount: "60 NTD",
  refs: [],
  tags: [],
  lines: [],
};
const CASH: PostingData = { cleared: false, account: "Assets:Cash", refs: [], tags: [], lines: [] };
/** The transaction the examples add. */
const TEA: TransactionData = {
  kind: "transaction",
  effective: "2026-10-15",
  description: "Tea",
  refs: [],
  tags: [],
  lines: [],
  postings: [FOOD, CASH],
};

/**
 * A module's text with the patches that name it applied, from the last to the first. The patches
 * must be sorted by `start`, must not overlap, and must each expect the text they replace.
 */
function applied(h: Hueke, patches: readonly TextPatch[], source = "main.hueke"): string {
  const text = h.data.get(source)?.text ?? "";
  const own = patches.filter((p) => p.source === source);
  for (const [i, p] of own.entries()) {
    expect(p.expect).toBe(text.slice(p.start, p.end));
    expect(p.start).toBeLessThanOrEqual(p.end);
    if (i > 0) expect(p.start).toBeGreaterThanOrEqual(own[i - 1]?.end ?? 0);
  }
  return own.reduceRight((t, p) => t.slice(0, p.start) + p.text + t.slice(p.end), text);
}

/** A new ledger from the same modules with the patches applied. */
function reload(h: Hueke, patches: readonly TextPatch[]): Hueke {
  const again = new Hueke();
  for (const source of h.data.keys())
    again.load(source, parse(source, applied(h, patches, source)));
  again.init(h.root);
  return again;
}

const txn = (h: Hueke, id: string): Transaction | undefined =>
  h.transactions.find((t) => t.id === id);
const statuses = (h: Hueke, id: string): string[] =>
  txn(h, id)?.postings.map((p) => p.status) ?? [];
/** The text of the main module. */
const mainText = (h: Hueke): string => h.data.get("main.hueke")?.text ?? "";

describe("writing transactions: the examples", () => {
  it("marks a transaction cleared: the header gets `*`, the posting's own `*` goes", () => {
    const h = ledger(WRITING);
    const patches = markStatus(h, { ids: ["~2"], status: "cleared" });
    expect(patches).toHaveLength(2);
    expect(applied(h, patches)).toBe(
      mainText(h)
        .replace('2026-10-13 "Taxi"', '2026-10-13 * "Taxi"')
        .replace("    * Assets:Cash        -250 NTD", "    Assets:Cash          -250 NTD"),
    );
    const again = reload(h, patches);
    expect(codes(again)).toEqual([]);
    expect(txn(again, "~2")?.status).toBe("cleared");
    expect(statuses(again, "~2")).toEqual(["cleared", "cleared"]);
    expect(txn(again, "~2")?.postings.map((p) => p.origin?.cleared)).toEqual([false, false]);
  });
  it("marks a posting cleared with `* ` before its account", () => {
    const h = ledger(WRITING);
    const patches = markStatus(h, { ids: ["~2.1"], status: "cleared" });
    expect(patches).toHaveLength(1);
    expect(applied(h, patches)).toBe(
      mainText(h).replace("    Expenses:Transport    250 NTD", "    * Expenses:Transport  250 NTD"),
    );
    const again = reload(h, patches);
    expect(txn(again, "~2")?.status).toBe("none");
    expect(statuses(again, "~2")).toEqual(["cleared", "cleared"]);
  });
  it("marks a posting cleared by its header `none`: the header's `*` goes, the other gets one", () => {
    const h = ledger(WRITING);
    const patches = markStatus(h, { ids: ["~1.1"], status: "none" });
    expect(patches).toHaveLength(2);
    expect(applied(h, patches)).toBe(
      mainText(h)
        .replace('2026-10-12 * "Lunch"', '2026-10-12 "Lunch"')
        .replace("    Assets:Cash\n", "    * Assets:Cash\n"),
    );
    const again = reload(h, patches);
    expect(txn(again, "~1")?.status).toBe("none");
    expect(statuses(again, "~1")).toEqual(["none", "cleared"]);
  });
  it("gives no patch when everything named is cleared already", () => {
    expect(markStatus(ledger(WRITING), { ids: ["~1", "~2.2"], status: "cleared" })).toEqual([]);
  });
  it("refuses the transaction a pad generates", () => {
    const h = ledger(WRITING);
    expect(txn(h, "~balance.1")).toBeDefined();
    expect(() => markStatus(h, { ids: ["~balance.1"], status: "cleared" })).toThrow();
  });
  it("makes a cleared transaction cancelled: its `*` becomes `#`", () => {
    const h = ledger(WRITING);
    const patches = setOccurrence(h, { id: "~1", occurrence: "cancelled" });
    expect(applied(h, patches)).toBe(
      mainText(h).replace('2026-10-12 * "Lunch"', '2026-10-12 # "Lunch"'),
    );
    const again = reload(h, patches);
    expect(txn(again, "~1")?.occurrence).toBe("cancelled");
    expect(txn(again, "~1")?.status).toBe("none");
  });
  it("makes a transaction planned: ` !` after its time, and its postings' `*` go", () => {
    const h = ledger(WRITING);
    const patches = setOccurrence(h, { id: "~2", occurrence: "planned" });
    expect(applied(h, patches)).toBe(
      mainText(h)
        .replace('2026-10-13 "Taxi"', '2026-10-13 ! "Taxi"')
        .replace("    * Assets:Cash        -250 NTD", "    Assets:Cash          -250 NTD"),
    );
    const again = reload(h, patches);
    expect(codes(again)).toEqual([]);
    expect(txn(again, "~2")?.occurrence).toBe("planned");
    expect(statuses(again, "~2")).toEqual(["none", "none"]);
    // A planned transaction cannot be cleared.
    expect(() => markStatus(again, { ids: ["~2"], status: "cleared" })).toThrow();
    expect(() => markStatus(again, { ids: ["~2.1"], status: "cleared" })).toThrow();
  });
  it("removes a transaction with the blank line after it", () => {
    const h = ledger(WRITING);
    const text = mainText(h);
    const patch = removeTransaction(h, { id: "~1" });
    const lunch = text.indexOf('2026-10-12 * "Lunch"');
    const taxi = text.indexOf('2026-10-13 "Taxi"');
    expect(text.slice(lunch - 2, lunch)).toBe("\n\n");
    expect(patch).toStrictEqual({
      source: "main.hueke",
      start: lunch,
      end: taxi,
      text: "",
      expect: text.slice(lunch, taxi),
    });
    expect(applied(h, [patch])).toBe(text.slice(0, lunch) + text.slice(taxi));
    const again = reload(h, [patch]);
    expect(again.transactions.map((t) => t.description)).not.toContain("Lunch");
    expect(txn(again, "~1")?.description).toBe("Taxi");
  });
  it("replaces a transaction with its origin changed", () => {
    const h = ledger(WRITING);
    const origin = txn(h, "~2")?.origin;
    expect(origin).toBeDefined();
    if (!origin) return;
    const [transport, cash] = origin.postings;
    if (!transport || !cash) throw new Error("two postings expected");
    const patch = replaceTransaction(h, {
      id: "~2",
      transaction: {
        ...origin,
        description: "Bus",
        postings: [
          { ...transport, amount: "30 NTD" },
          { ...cash, amount: "-30 NTD" },
        ],
      },
    });
    const text = mainText(h);
    const before =
      '2026-10-13 "Taxi"\n    Expenses:Transport    250 NTD\n    * Assets:Cash        -250 NTD';
    expect(patch.text).toBe(
      '2026-10-13 "Bus"\n    Expenses:Transport  30 NTD\n    * Assets:Cash      -30 NTD',
    );
    expect(applied(h, [patch])).toBe(
      text.replace(
        before,
        '2026-10-13 "Bus"\n    Expenses:Transport  30 NTD\n    * Assets:Cash      -30 NTD',
      ),
    );
    const again = reload(h, [patch]);
    expect(codes(again)).toEqual([]);
    expect(txn(again, "~2")?.description).toBe("Bus");
    expect(txn(again, "~2")?.postings.map((p) => p.amount.value)).toEqual(["30", "-30"]);
    expect(statuses(again, "~2")).toEqual(["none", "cleared"]);
  });
  it("adds a transaction after one blank line", () => {
    const h = ledger(WRITING);
    const patch = addTransaction(h, { source: "main.hueke", transaction: TEA });
    const text = mainText(h);
    expect(patch).toStrictEqual({
      source: "main.hueke",
      start: text.length,
      end: text.length,
      text: '\n2026-10-15 "Tea"\n    Expenses:Food  60 NTD\n    Assets:Cash\n',
      expect: "",
    });
    const again = reload(h, [patch]);
    expect(codes(again)).toEqual([]);
    const tea = again.transactions.find((t) => t.description === "Tea");
    expect(tea?.occurrence).toBe("occurred");
    expect(tea?.status).toBe("none");
    expect(tea?.postings.map((p) => `${p.account} ${p.amount.value}`)).toEqual([
      "Expenses:Food 60",
      "Assets:Cash -60",
    ]);
  });
  it("refuses a description with a line break", () => {
    expect(() =>
      addTransaction(ledger(WRITING), {
        source: "main.hueke",
        transaction: { ...TEA, description: "Tea\nand cake" },
      }),
    ).toThrow();
  });
});

/** Two transactions after a setting, in a module of their own. */
const TWO = `option timezone Asia/Taipei

2026-10-12 * "Lunch"
    Expenses:Food     180 NTD
    Assets:Cash      -180 NTD

2026-10-13 "Taxi"
    Expenses:Transport    250 NTD
    Assets:Cash          -250 NTD
`;
const LUNCH =
  '2026-10-12 * "Lunch"\n    Expenses:Food     180 NTD\n    Assets:Cash      -180 NTD\n';
const TAXI =
  '2026-10-13 "Taxi"\n    Expenses:Transport    250 NTD\n    Assets:Cash          -250 NTD\n';
const one = (text: string): Hueke => modules({ "main.hueke": text });

describe("writing records: removing", () => {
  it("takes out every blank line after the record, up to the next record", () => {
    const h = one(TWO.replace("180 NTD\n\n2026-10-13", "180 NTD\n\n\n\n2026-10-13"));
    const patch = removeTransaction(h, { id: "~1" });
    expect(applied(h, [patch])).toBe(`option timezone Asia/Taipei\n\n${TAXI}`);
  });
  it("takes out the blank lines before the last record, so the module ends after the one before", () => {
    const h = one(TWO);
    const patch = removeTransaction(h, { id: "~2" });
    expect(applied(h, [patch])).toBe(`option timezone Asia/Taipei\n\n${LUNCH}`);
    const again = reload(h, [patch]);
    expect(again.transactions.map((t) => t.description)).toEqual(["Lunch"]);
  });
  it("takes out blank lines after the last record too", () => {
    const h = one(`${TWO}\n\n`);
    expect(applied(h, [removeTransaction(h, { id: "~2" })])).toBe(
      `option timezone Asia/Taipei\n\n${LUNCH}`,
    );
  });
  it("leaves the line before the only record ending with its line break", () => {
    const h = one(`option timezone Asia/Taipei\n\n${LUNCH}`);
    expect(applied(h, [removeTransaction(h, { id: "~1" })])).toBe("option timezone Asia/Taipei\n");
  });
  it("leaves an empty module when the record was all it had", () => {
    const h = one(LUNCH);
    const patch = removeTransaction(h, { id: "~1" });
    expect(applied(h, [patch])).toBe("");
    expect(reload(h, [patch]).transactions).toEqual([]);
  });
  it("names a transaction with an anchor by its anchor", () => {
    const h = one(TWO.replace('* "Lunch"', '* %lunch "Lunch"'));
    expect(txn(h, "lunch")).toBeDefined();
    const again = reload(h, [removeTransaction(h, { id: "lunch" })]);
    expect(again.transactions.map((t) => t.description)).toEqual(["Taxi"]);
  });
  it("changes no other record: a refund of the removed transaction is reported on loading", () => {
    const h = ledger(`2026-10-12 * %book "Book"
    Expenses:Books    500 NTD
    Assets:Cash      -500 NTD

2026-10-20 * "Book returned" #refund:book
    Expenses:Books   -500 NTD
    Assets:Cash       500 NTD
`);
    expect(codes(h)).toEqual([]);
    const patch = removeTransaction(h, { id: "book" });
    const again = reload(h, [patch]);
    expect(again.transactions.map((t) => t.description)).toEqual(["Book returned"]);
    expect(codes(again)).toEqual(["tag.wrong-target"]);
  });
});

describe("writing records: line breaks", () => {
  it("adds in a module's own `\\r\\n`", () => {
    const h = one(TWO.replaceAll("\n", "\r\n"));
    const patch = addTransaction(h, { source: "main.hueke", transaction: TEA });
    expect(patch.text).toBe(
      '\r\n2026-10-15 "Tea"\r\n    Expenses:Food  60 NTD\r\n    Assets:Cash\r\n',
    );
    expect(reload(h, [patch]).transactions.map((t) => t.description)).toEqual([
      "Lunch",
      "Taxi",
      "Tea",
    ]);
  });
  it("adds in `\\n` when a module mixes line breaks", () => {
    const h = one(TWO.replace("\n", "\r\n"));
    expect(addTransaction(h, { source: "main.hueke", transaction: TEA }).text).toBe(
      '\n2026-10-15 "Tea"\n    Expenses:Food  60 NTD\n    Assets:Cash\n',
    );
  });
  it("replaces in a module's own `\\r\\n`", () => {
    const h = one(TWO.replaceAll("\n", "\r\n"));
    const origin = txn(h, "~2")?.origin;
    if (!origin) throw new Error("an origin expected");
    const patch = replaceTransaction(h, {
      id: "~2",
      transaction: { ...origin, description: "Bus" },
    });
    expect(applied(h, [patch])).toBe(
      TWO.replace('"Taxi"', '"Bus"')
        .replace("Expenses:Transport    250", "Expenses:Transport  250")
        .replace("Assets:Cash          -250", "Assets:Cash        -250")
        .replaceAll("\n", "\r\n"),
    );
  });
  it("removes in a module's own `\\r\\n`", () => {
    const h = one(TWO.replaceAll("\n", "\r\n"));
    expect(applied(h, [removeTransaction(h, { id: "~2" })])).toBe(
      `option timezone Asia/Taipei\n\n${LUNCH}`.replaceAll("\n", "\r\n"),
    );
  });
  it("adds the missing line break of a module first", () => {
    const h = one(TWO.slice(0, -1));
    const patch = addTransaction(h, { source: "main.hueke", transaction: TEA });
    expect(patch.text).toBe('\n\n2026-10-15 "Tea"\n    Expenses:Food  60 NTD\n    Assets:Cash\n');
    expect(applied(h, [patch])).toBe(
      `${TWO}\n2026-10-15 "Tea"\n    Expenses:Food  60 NTD\n    Assets:Cash\n`,
    );
  });
  it("adds no blank line to an empty module, and no second one", () => {
    expect(addTransaction(one(""), { source: "main.hueke", transaction: TEA }).text).toBe(
      '2026-10-15 "Tea"\n    Expenses:Food  60 NTD\n    Assets:Cash\n',
    );
    expect(addTransaction(one(`${TWO}\n`), { source: "main.hueke", transaction: TEA }).text).toBe(
      '2026-10-15 "Tea"\n    Expenses:Food  60 NTD\n    Assets:Cash\n',
    );
  });
});

describe("writing records: which modules", () => {
  const INCLUDED = {
    "main.hueke": `option timezone Asia/Taipei
include "a.hueke"
include "b.hueke"

2026-10-01 "Rent"
    Expenses:Rent    9000 NTD
    Assets:Cash     -9000 NTD
`,
    "a.hueke": LUNCH,
    "b.hueke": TAXI,
  };
  it("writes a transaction of an included module in that module", () => {
    const h = modules(INCLUDED);
    const taxi = h.transactions.find((t) => t.description === "Taxi");
    if (!taxi) throw new Error("Taxi expected");
    expect(taxi.source).toBe("b.hueke");
    const removed = removeTransaction(h, { id: taxi.id });
    expect(removed).toMatchObject({ source: "b.hueke", start: 0, end: TAXI.length, text: "" });
    const added = addTransaction(h, { source: "a.hueke", transaction: TEA });
    expect(added).toMatchObject({ source: "a.hueke", start: LUNCH.length });
    const again = reload(h, [removed, added]);
    expect(again.transactions.map((t) => t.description).sort()).toEqual(["Lunch", "Rent", "Tea"]);
    expect(again.transactions.find((t) => t.description === "Tea")?.source).toBe("a.hueke");
  });
  it("sorts the patches of several modules by module order, then by start", () => {
    const h = modules(INCLUDED);
    expect(h.modules).toEqual(["main.hueke", "a.hueke", "b.hueke"]);
    const id = (d: string): string => h.transactions.find((t) => t.description === d)?.id ?? "";
    const patches = markStatus(h, {
      ids: [`${id("Taxi")}.2`, `${id("Taxi")}.1`, `${id("Lunch")}.1`, id("Rent")],
      status: "cleared",
    });
    expect(patches.map((p) => p.source)).toEqual(["main.hueke", "b.hueke", "b.hueke"]);
    const inB = patches.filter((p) => p.source === "b.hueke");
    expect(inB[0]?.start).toBeLessThan(inB[1]?.start ?? 0);
    const again = reload(h, patches);
    for (const t of again.transactions)
      expect(t.postings.map((p) => p.status)).toEqual(["cleared", "cleared"]);
  });
  it("refuses a module that is not one of the ledger's", () => {
    const h = modules({ ...INCLUDED, "other.hueke": "" });
    expect(h.data.has("other.hueke")).toBe(true);
    expect(() => addTransaction(h, { source: "other.hueke", transaction: TEA })).toThrow();
    expect(() => addTransaction(h, { source: "never.hueke", transaction: TEA })).toThrow();
  });
  it("throws before initialization, with nothing named too", () => {
    expect(() => markStatus(new Hueke(), { ids: [], status: "none" })).toThrow("initialized");
  });

  it("throws before initialization", () => {
    const h = new Hueke();
    h.load("main.hueke", parse("main.hueke", TWO));
    expect(() => addTransaction(h, { source: "main.hueke", transaction: TEA })).toThrow();
    expect(() => removeTransaction(h, { id: "~1" })).toThrow();
    expect(() => replaceTransaction(h, { id: "~1", transaction: TEA })).toThrow();
    expect(() => markStatus(h, { ids: ["~1"], status: "none" })).toThrow();
    expect(() => setOccurrence(h, { id: "~1", occurrence: "planned" })).toThrow();
  });
  it("throws on an ID that names nothing", () => {
    const h = one(TWO);
    expect(() => removeTransaction(h, { id: "~9" })).toThrow();
    expect(() => replaceTransaction(h, { id: "nothing", transaction: TEA })).toThrow();
    expect(() => markStatus(h, { ids: ["~1", "~1.9"], status: "none" })).toThrow();
    expect(() => setOccurrence(h, { id: "~9", occurrence: "planned" })).toThrow();
  });
});

describe("writing records: group ledgers", () => {
  const GROUP = `module shared "Trip"
    share @ME 1
    share @AMY 1

option timezone Asia/Taipei
commodity NTD
    precision 0
account-root Pay asset

2026-10-18 * %hotel "Hotel"
    Expenses:Lodging   1000 NTD
    Pay:Card          -1000 NTD @ME
`;
  const MAIN = `option timezone Asia/Taipei
commodity NTD
    precision 0
account-root Shared shared

account Shared:trip
    source trip.hueke as ^trip
    self @ME
    map Expenses -> Expenses:Travel
    map Pay:Card -> Liabilities:Card
`;
  const trip = (): Hueke => modules({ "main.hueke": MAIN, "trip.hueke": GROUP });
  it("refuses a converted transaction and its postings", () => {
    const h = trip();
    const converted = h.transactions.find((t) => t.id.startsWith("shared:"));
    if (!converted) throw new Error("a converted transaction expected");
    const { id } = converted;
    const posting = converted.postings[0]?.id ?? "";
    expect(() => removeTransaction(h, { id })).toThrow();
    expect(() => replaceTransaction(h, { id, transaction: TEA })).toThrow();
    expect(() => markStatus(h, { ids: [id], status: "none" })).toThrow();
    expect(() => markStatus(h, { ids: [posting], status: "none" })).toThrow();
    expect(() => setOccurrence(h, { id, occurrence: "planned" })).toThrow();
  });
  it("adds nothing to a group ledger", () => {
    const h = trip();
    expect(h.data.has("trip.hueke")).toBe(true);
    expect(() => addTransaction(h, { source: "trip.hueke", transaction: TEA })).toThrow();
  });
});

describe("writing records: marks", () => {
  /** TWO with the first posting's own `*`, its amount in the same column. */
  const OWN = TWO.replace("    Expenses:Food     180", "    * Expenses:Food   180");
  it("marks a whole transaction `none`: every `*` goes", () => {
    const h = one(OWN);
    expect(statuses(h, "~1")).toEqual(["cleared", "cleared"]);
    const patches = markStatus(h, { ids: ["~1"], status: "none" });
    expect(applied(h, patches)).toBe(TWO.replace('* "Lunch"', '"Lunch"'));
    expect(statuses(reload(h, patches), "~1")).toEqual(["none", "none"]);
  });
  it("marks a whole transaction cleared: its postings' own `*` go", () => {
    const h = one(OWN.replace('* "Lunch"', '"Lunch"'));
    expect(statuses(h, "~1")).toEqual(["cleared", "none"]);
    const patches = markStatus(h, { ids: ["~1"], status: "cleared" });
    expect(applied(h, patches)).toBe(TWO);
    const again = reload(h, patches);
    expect(statuses(again, "~1")).toEqual(["cleared", "cleared"]);
    expect(txn(again, "~1")?.postings.map((p) => p.origin?.cleared)).toEqual([false, false]);
  });
  it("marks postings of one transaction together", () => {
    const h = ledger(`2026-10-12 * "Dinner"
    Expenses:Food     300 NTD
    Expenses:Drinks   100 NTD
    Assets:Cash      -400 NTD
`);
    const patches = markStatus(h, { ids: ["~1.1", "~1.2"], status: "none" });
    expect(applied(h, patches)).toBe(
      mainText(h)
        .replace('2026-10-12 * "Dinner"', '2026-10-12 "Dinner"')
        .replace("    Assets:Cash      -400", "    * Assets:Cash    -400"),
    );
    expect(statuses(reload(h, patches), "~1")).toEqual(["none", "none", "cleared"]);
  });
  it("gives no patch for a posting its header clears, or one not cleared marked `none`", () => {
    const h = one(TWO);
    expect(markStatus(h, { ids: ["~1.2"], status: "cleared" })).toEqual([]);
    expect(markStatus(h, { ids: ["~2", "~2.1"], status: "none" })).toEqual([]);
    expect(markStatus(h, { ids: [], status: "cleared" })).toEqual([]);
  });
  it("keeps the amount's column while two spaces remain", () => {
    const h = one(`option timezone Asia/Taipei

2026-10-12 "Lunch"
    Expenses:Food  100 NTD
    Expenses:Tip   10 NTD
    Expenses:Tax    5 NTD
    Expenses:Other      1 NTD
    Assets:Cash
`);
    const patches = markStatus(h, {
      ids: ["~1.1", "~1.2", "~1.3", "~1.4", "~1.5"],
      status: "cleared",
    });
    const marked = applied(h, patches);
    expect(marked).toBe(`option timezone Asia/Taipei

2026-10-12 "Lunch"
    * Expenses:Food  100 NTD
    * Expenses:Tip   10 NTD
    * Expenses:Tax  5 NTD
    * Expenses:Other    1 NTD
    * Assets:Cash
`);
    const again = reload(h, patches);
    expect(statuses(again, "~1")).toEqual(["cleared", "cleared", "cleared", "cleared", "cleared"]);
    expect(again.transactions[0]?.postings.map((p) => p.amount.value)).toEqual([
      "100",
      "10",
      "5",
      "1",
      "-116",
    ]);
    // A `*` that goes gives its two spaces back to a gap of two or more.
    const back = markStatus(again, { ids: ["~1.1", "~1.3", "~1.5"], status: "none" });
    expect(applied(again, back)).toBe(`option timezone Asia/Taipei

2026-10-12 "Lunch"
    Expenses:Food    100 NTD
    * Expenses:Tip   10 NTD
    Expenses:Tax    5 NTD
    * Expenses:Other    1 NTD
    Assets:Cash
`);
  });
  it("marks a posting in a `\\r\\n` module", () => {
    const h = one(TWO.replace('* "Lunch"', '"Lunch"').replaceAll("\n", "\r\n"));
    const patches = markStatus(h, { ids: ["~1.2"], status: "cleared" });
    expect(applied(h, patches)).toBe(
      TWO.replace('* "Lunch"', '"Lunch"')
        .replace("    Assets:Cash      -180", "    * Assets:Cash    -180")
        .replaceAll("\n", "\r\n"),
    );
  });
  it("refuses to clear a posting of a transaction that did not occur", () => {
    const h = one(TWO.replace('"Taxi"', '# "Taxi"'));
    expect(txn(h, "~2")?.occurrence).toBe("cancelled");
    expect(() => markStatus(h, { ids: ["~2.1"], status: "cleared" })).toThrow();
    expect(markStatus(h, { ids: ["~2"], status: "none" })).toEqual([]);
  });
});

describe("writing records: occurrence", () => {
  it("makes a planned transaction occurred: its `!` goes, and it is not cleared", () => {
    const h = one(TWO.replace('"Taxi"', '! "Taxi"'));
    const patches = setOccurrence(h, { id: "~2", occurrence: "occurred" });
    expect(applied(h, patches)).toBe(TWO);
    const again = reload(h, patches);
    expect(txn(again, "~2")?.occurrence).toBe("occurred");
    expect(txn(again, "~2")?.status).toBe("none");
  });
  it("makes a cancelled transaction planned", () => {
    const h = one(TWO.replace('"Taxi"', '# "Taxi"'));
    expect(applied(h, setOccurrence(h, { id: "~2", occurrence: "planned" }))).toBe(
      TWO.replace('"Taxi"', '! "Taxi"'),
    );
  });
  it("writes the header mark after the whole time, accounting time included", () => {
    const h = one(TWO.replace('2026-10-13 "Taxi"', '2026-10-13T09:00=2026-11 "Taxi"'));
    const patches = setOccurrence(h, { id: "~2", occurrence: "planned" });
    expect(applied(h, patches)).toBe(
      TWO.replace('2026-10-13 "Taxi"', '2026-10-13T09:00=2026-11 ! "Taxi"'),
    );
    expect(txn(reload(h, patches), "~2")?.occurrence).toBe("planned");
  });
  it("makes a transaction without a description cancelled", () => {
    const h = one(TWO.replace('2026-10-13 "Taxi"', "2026-10-13"));
    const patches = setOccurrence(h, { id: "~2", occurrence: "cancelled" });
    expect(applied(h, patches)).toBe(TWO.replace('2026-10-13 "Taxi"', "2026-10-13 #"));
    expect(txn(reload(h, patches), "~2")?.occurrence).toBe("cancelled");
  });
  it("gives no patch when nothing changes", () => {
    const h = one(TWO.replace('"Taxi"', '! "Taxi"'));
    expect(setOccurrence(h, { id: "~1", occurrence: "occurred" })).toEqual([]);
    expect(setOccurrence(h, { id: "~2", occurrence: "planned" })).toEqual([]);
  });
});

describe("writing records: replacing", () => {
  const BREAKFAST = `option timezone Asia/Taipei

2026-10-12 * "Breakfast" @NAT #food  ; at the station
    ;; receipt: 42
    ; paid in cash
    Expenses:Food  200 NTD  ;; place: corner shop
        ;; note: shared
        - Bubble tea  3 cups * 40 = 120
        - Toast  = 80  ; no butter
    Assets:Cash   -200 NTD

2026-10-13 "Taxi"
    Expenses:Transport    250 NTD
    Assets:Cash          -250 NTD
`;
  it("keeps the origin's metadata, comments and breakdown lines in place", () => {
    const h = one(BREAKFAST);
    expect(codes(h)).toEqual([]);
    const origin = txn(h, "~1")?.origin;
    if (!origin) throw new Error("an origin expected");
    const patch = replaceTransaction(h, {
      id: "~1",
      transaction: { ...origin, description: "Brunch" },
    });
    expect(applied(h, [patch])).toBe(BREAKFAST.replace('"Breakfast"', '"Brunch"'));
    const again = reload(h, [patch]);
    const brunch = txn(again, "~1");
    expect(brunch?.description).toBe("Brunch");
    expect(brunch?.meta).toEqual({ receipt: "42" });
    expect(brunch?.postings[0]?.meta).toEqual({ place: "corner shop", note: "shared" });
    expect(brunch?.postings[0]?.breakdown.map((b) => b.name)).toEqual(["Bubble tea", "Toast"]);
    expect(txn(again, "~2")?.description).toBe("Taxi");
  });
  it("leaves the comments before the next record where they are", () => {
    const text = `${TWO}
; next week

2026-10-20 "Tea"
    Expenses:Food  60 NTD
    Assets:Cash
`;
    const h = one(text);
    const origin = txn(h, "~2")?.origin;
    if (!origin) throw new Error("an origin expected");
    const write = (transaction: TransactionData) =>
      reload(h, [replaceTransaction(h, { id: "~2", transaction })]).data.get("main.hueke")?.text;
    expect(write({ ...origin, description: "Cab" })).toContain("\n\n; next week\n\n2026-10-20");
    const postings = origin.postings.map((p) => ({ ...p, lines: [] }));
    expect(write({ ...origin, postings })).not.toContain("next week");
  });
  it("does not check what loading checks", () => {
    const h = one(TWO);
    const origin = txn(h, "~2")?.origin;
    const cash = origin?.postings[1];
    if (!origin || !cash) throw new Error("an origin expected");
    const patch = replaceTransaction(h, {
      id: "~2",
      transaction: {
        ...origin,
        postings: [origin.postings[0] ?? cash, { ...cash, amount: "-200 NTD" }],
      },
    });
    expect(codes(reload(h, [patch]))).toContain("txn.unbalanced");
  });
});

describe("writing records: refusals", () => {
  const h = one(TWO);
  const add = (change: Partial<TransactionData>) => () =>
    addTransaction(h, { source: "main.hueke", transaction: { ...TEA, ...change } });
  const posting = (change: Partial<PostingData>): Partial<TransactionData> => ({
    postings: [{ ...FOOD, ...change }, CASH],
  });
  it.each([
    ["an account name with a space and an amount", posting({ account: "Expenses:Food 60 NTD" })],
    ["an amount that cannot be read", posting({ amount: "a lot" })],
    ["a time that cannot be read", { effective: "2026-13-01" }],
    ["a description with a line break", { description: "Tea\nand cake" }],
    ["a template posting", posting({ slot: { name: "amount", negated: false } })],
  ])("throws for %s", (_, change) => {
    expect(add(change)).toThrow();
    expect(() => replaceTransaction(h, { id: "~2", transaction: { ...TEA, ...change } })).toThrow();
  });
  it("does not check balancing or undeclared accounts", () => {
    const strict = modules({ "main.hueke": `option strict account\n\n${TWO}` });
    const patch = addTransaction(strict, {
      source: "main.hueke",
      transaction: {
        ...TEA,
        postings: [
          { ...FOOD, account: "Expenses:Snacks" },
          { ...CASH, amount: "-50 NTD" },
        ],
      },
    });
    const found = codes(reload(strict, [patch]));
    expect(found).toContain("txn.unbalanced");
    expect(found).toContain("strict.undeclared");
  });
});

describe("writing records: kinds, places and spaces", () => {
  /** A transaction in canonical form, after a setting. */
  const CANONICAL = `option timezone Asia/Taipei

2026-10-12 * "Lunch"
    Expenses:Food  180 NTD
    Assets:Cash   -180 NTD
`;
  const originOf = (h: Hueke, id: string): TransactionData => {
    const origin = txn(h, id)?.origin;
    if (!origin) throw new Error(`${id} has no origin`);
    return origin;
  };

  it("refuses a record that is not a transaction", () => {
    const h = one(CANONICAL);
    const balance = {
      kind: "balance",
      time: "2026-10-31",
      account: "Assets:Cash",
      amount: "-180 NTD",
      lines: [],
    } satisfies BalanceData;
    const notATransaction = balance as unknown as TransactionData;
    expect(() => addTransaction(h, { source: "main.hueke", transaction: notATransaction })).toThrow(
      /not a/,
    );
    expect(() => replaceTransaction(h, { id: "~1", transaction: notATransaction })).toThrow(
      /not a/,
    );
  });

  it("names only transactions for replace, remove and occurrence, not postings", () => {
    const h = one(CANONICAL);
    expect(() => replaceTransaction(h, { id: "~1.1", transaction: originOf(h, "~1") })).toThrow();
    expect(() => removeTransaction(h, { id: "~1.1" })).toThrow();
    expect(() => setOccurrence(h, { id: "~1.1", occurrence: "planned" })).toThrow();
  });

  it("refuses to replace, remove or change the occurrence of a pad's transaction", () => {
    const h = ledger(WRITING);
    expect(txn(h, "~balance.1")).toBeDefined();
    expect(() => replaceTransaction(h, { id: "~balance.1", transaction: TEA })).toThrow();
    expect(() => removeTransaction(h, { id: "~balance.1" })).toThrow();
    expect(() => setOccurrence(h, { id: "~balance.1", occurrence: "planned" })).toThrow();
    expect(() => markStatus(h, { ids: ["~balance.1.1"], status: "cleared" })).toThrow();
  });

  it("removes a posting's `*` with whatever spaces follow it, and keeps the amount's column", () => {
    const column = (line: string): number => line.indexOf("180");
    for (const marked of ["    *Expenses:Food  180 NTD", "    *   Expenses:Food  180 NTD"]) {
      const h = one(`option timezone Asia/Taipei

2026-10-12 "Lunch"
${marked}
    Assets:Cash
`);
      expect(statuses(h, "~1")).toEqual(["cleared", "none"]);
      const patches = markStatus(h, { ids: ["~1.1"], status: "none" });
      const line = applied(h, patches).split("\n")[3] ?? "";
      expect(line).toMatch(/^ {4}Expenses:Food {2,}180 NTD$/);
      expect(column(line)).toBe(column(marked));
      expect(statuses(reload(h, patches), "~1")).toEqual(["none", "none"]);
    }
  });

  it("replaces an unchanged canonical transaction with one patch that changes nothing", () => {
    const h = one(CANONICAL);
    const patch = replaceTransaction(h, { id: "~1", transaction: originOf(h, "~1") });
    expect(patch.text).toBe(patch.expect);
    expect(patch.text).toBe(
      '2026-10-12 * "Lunch"\n    Expenses:Food  180 NTD\n    Assets:Cash   -180 NTD',
    );
    expect(applied(h, [patch])).toBe(CANONICAL);
  });

  it("removes a transaction with its header comment, metadata and the comment it owns", () => {
    const text = `option timezone Asia/Taipei

2026-10-12 * "Lunch"  ; at the station
    ;; receipt: 42
    ; paid in cash
    Expenses:Food  180 NTD
    Assets:Cash   -180 NTD

; belongs to the posting above

${TAXI}`;
    const h = one(text);
    expect(codes(h)).toEqual([]);
    const patch = removeTransaction(h, { id: "~1" });
    expect(applied(h, [patch])).toBe(`option timezone Asia/Taipei\n\n${TAXI}`);
    // A comment above a transaction belongs to the record before it, and stays.
    const kept = removeTransaction(h, { id: "~2" });
    expect(applied(h, [kept])).toBe(text.slice(0, text.indexOf("\n\n2026-10-13") + 1));
    expect(reload(h, [kept]).transactions.map((t) => t.description)).toEqual(["Lunch"]);
  });

  describe("the last record of a module without a final line break", () => {
    const text = CANONICAL.replace('* "Lunch"', '"Lunch"').slice(0, -1);
    it("removes it", () => {
      const h = one(text);
      expect(applied(h, [removeTransaction(h, { id: "~1" })])).toBe(
        "option timezone Asia/Taipei\n",
      );
    });
    it("replaces it", () => {
      const h = one(text);
      const patch = replaceTransaction(h, {
        id: "~1",
        transaction: { ...originOf(h, "~1"), description: "Brunch" },
      });
      const result = applied(h, [patch]);
      expect(result).toBe(text.replace('"Lunch"', '"Brunch"'));
      expect(txn(reload(h, [patch]), "~1")?.description).toBe("Brunch");
    });
    it("marks its last posting and its header", () => {
      const h = one(text);
      const posting = markStatus(h, { ids: ["~1.2"], status: "cleared" });
      expect(applied(h, posting)).toBe(text.replace("    Assets:Cash", "    * Assets:Cash"));
      expect(statuses(reload(h, posting), "~1")).toEqual(["none", "cleared"]);
      const header = setOccurrence(h, { id: "~1", occurrence: "planned" });
      expect(applied(h, header)).toBe(text.replace('"Lunch"', '! "Lunch"'));
    });
  });

  it("writes header marks after a time with a zone", () => {
    const text = CANONICAL.replace('2026-10-12 * "Lunch"', '2026-10-12T09:00[Asia/Tokyo] "Lunch"');
    const h = one(text);
    expect(codes(h)).toEqual([]);
    const cleared = markStatus(h, { ids: ["~1"], status: "cleared" });
    expect(applied(h, cleared)).toBe(text.replace("[Asia/Tokyo] ", "[Asia/Tokyo] * "));
    expect(txn(reload(h, cleared), "~1")?.status).toBe("cleared");
    const planned = setOccurrence(h, { id: "~1", occurrence: "planned" });
    expect(applied(h, planned)).toBe(text.replace("[Asia/Tokyo] ", "[Asia/Tokyo] ! "));
    const again = reload(h, planned);
    expect(txn(again, "~1")?.occurrence).toBe("planned");
    expect(applied(again, setOccurrence(again, { id: "~1", occurrence: "occurred" }))).toBe(text);
  });

  it("writes header marks in a `\\r\\n` module", () => {
    const text = TWO.replace('2026-10-13 "Taxi"', "2026-10-13").replaceAll("\n", "\r\n");
    const h = one(text);
    const cancelled = setOccurrence(h, { id: "~2", occurrence: "cancelled" });
    expect(applied(h, cancelled)).toBe(text.replace("2026-10-13\r\n", "2026-10-13 #\r\n"));
    const none = markStatus(h, { ids: ["~1"], status: "none" });
    expect(applied(h, none)).toBe(text.replace('2026-10-12 * "Lunch"', '2026-10-12 "Lunch"'));
    const cleared = markStatus(h, { ids: ["~2"], status: "cleared" });
    expect(applied(h, cleared)).toBe(text.replace("2026-10-13\r\n", "2026-10-13 *\r\n"));
    const again = reload(h, cancelled);
    expect(txn(again, "~2")?.occurrence).toBe("cancelled");
    expect(applied(again, setOccurrence(again, { id: "~2", occurrence: "occurred" }))).toBe(text);
  });
});

describe("writing records: marks joined to what follows", () => {
  const ledger = (header: string): Hueke =>
    one(`option timezone Asia/Taipei
commodity NTD
${header}
    Expenses:Food  180 NTD
    Assets:Cash   -180 NTD
`);
  const idOf = (h: Hueke): string => h.transactions[0]?.id ?? "";
  const headerOf = (h: Hueke): string => mainText(h).split("\n")[2] ?? "";

  it.each([
    ['2026-10-13"Taxi"', '2026-10-13 * "Taxi"'],
    ["2026-10-13;note", "2026-10-13 * ;note"],
    ["2026-10-13;; k: v", "2026-10-13 * ;; k: v"],
    ['2026-10-13=2026-11"Taxi"', '2026-10-13=2026-11 * "Taxi"'],
  ])("writes a mark between a time and what is joined to it: %s", (header, cleared) => {
    const h = ledger(header);
    const after = reload(h, markStatus(h, { ids: [idOf(h)], status: "cleared" }));
    expect(headerOf(after)).toBe(cleared);
    expect(check(after)).toEqual([]);
    expect(statuses(after, idOf(after))).toEqual(["cleared", "cleared"]);
  });

  it.each([
    ['2026-10-13 *%lunch "T"', '2026-10-13 %lunch "T"', '2026-10-13 # %lunch "T"'],
    ['2026-10-13 *"T"', '2026-10-13 "T"', '2026-10-13 # "T"'],
    ["2026-10-13 *^trip", "2026-10-13 ^trip", "2026-10-13 # ^trip"],
    ["2026-10-13 *;note", "2026-10-13 ;note", "2026-10-13 # ;note"],
  ])("keeps apart what is joined to the old mark: %s", (header, none, cancelled) => {
    const h = ledger(header);
    const id = idOf(h);
    const unmarked = reload(h, markStatus(h, { ids: [id], status: "none" }));
    expect(headerOf(unmarked)).toBe(none);
    expect(check(unmarked)).toEqual([]);
    expect(statuses(unmarked, id)).toEqual(["none", "none"]);
    const dropped = reload(h, setOccurrence(h, { id, occurrence: "cancelled" }));
    expect(headerOf(dropped)).toBe(cancelled);
    expect(check(dropped)).toEqual([]);
    expect(txn(dropped, id)?.occurrence).toBe("cancelled");
  });

  it("keeps a tag joined to `!` when the transaction occurs", () => {
    const h = ledger("2026-10-13 !#food");
    const after = reload(h, setOccurrence(h, { id: idOf(h), occurrence: "occurred" }));
    expect(headerOf(after)).toBe("2026-10-13 #food");
    expect(after.transactions[0]?.tags.map((x) => x.ref.name)).toEqual(["food"]);
  });
});

describe("writing records: what the canonical form writes its own way", () => {
  const ROOT = `option timezone Asia/Taipei
commodity USD
    alias $ prefix
commodity NTD
`;
  /** The text added for the declaration or record a text has. */
  const added = (text: string): string => {
    const h = one(ROOT);
    const { items } = parse("new.hueke", text);
    return addRecords(h, { source: "main.hueke", records: items }).text.trimStart();
  };

  it("puts an account's properties in order, with metadata after them", () => {
    expect(
      added(`account Assets:Bank
    ;; branch: 12
    primary NTD
    ; the main one
    display-name Bank
`),
    ).toBe(`account Assets:Bank
    display-name Bank
    primary NTD
    ; the main one
    ;; branch: 12
`);
  });

  it("writes the tokens of a property with single spaces, and quotes only where needed", () => {
    expect(added("commodity JPY\n    alias JP¥   prefix\n")).toBe(
      "commodity JPY\n    alias JP¥ prefix\n",
    );
    expect(added('account Shared:trip\n    self @ME\n    source "trip.hueke"   as t\n')).toBe(
      "account Shared:trip\n    source trip.hueke as t\n    self @ME\n",
    );
  });

  it("writes a ratio with the ledger's group mark", () => {
    expect(added('module shared "Trip"\n    share @ME 1000\n')).toBe(
      'module shared "Trip"\n    share @ME 1,000\n',
    );
  });

  it("writes a price record's commodity as its code", () => {
    expect(added("2026-10-12 price $ 32 NTD\n")).toBe("2026-10-12 price USD 32 NTD\n");
  });

  it("replaces a transaction whose origin only has a parse warning", () => {
    const h = one(`option timezone Asia/Taipei

2026-10-12 "Lunch"
    Expenses:Food  180 NTD
        - Toast  = 5
        ;; note: hi
    Assets:Cash   -180 NTD
`);
    expect(h.data.get("main.hueke")?.diagnostics.map((d) => d.code)).toEqual([
      "parse.metadata-after-breakdown",
    ]);
    const origin = h.transactions[0]?.origin;
    if (!origin) throw new Error("no origin");
    const after = reload(h, [
      replaceTransaction(h, { id: "~1", transaction: { ...origin, description: "Brunch" } }),
    ]);
    expect(mainText(after)).toBe(mainText(h).replace("Lunch", "Brunch"));
  });

  it("counts a last line of only spaces as the blank line before a record", () => {
    const h = one(`${ROOT}  \n`);
    const { items } = parse("new.hueke", "2026-10-12 price USD 32 NTD\n");
    expect(addRecords(h, { source: "main.hueke", records: items }).text).toBe(
      "2026-10-12 price USD 32 NTD\n",
    );
  });
});

describe("writing records: adding several", () => {
  /** The root of the "Adding records" examples, and the module it includes. */
  const ROOT = "option timezone Asia/Taipei\ninclude 2026.hueke\n";
  const YEAR = '2026-12-01 "Rent"\n    Expenses:Rent  9,000 NTD\n    Assets:Cash\n';
  const SAVINGS: DeclarationData = {
    kind: "account",
    args: ["Assets:Bank:Savings"],
    lines: [
      { kind: "property", key: "display-name", value: "Savings" },
      { kind: "property", key: "primary", value: "NTD" },
    ],
    postings: [],
  };
  const OPENING: BalanceData = {
    kind: "balance",
    time: "2026-12-15",
    account: "Assets:Bank:Savings",
    amount: "12000 NTD",
    pad: { account: "Equity:Opening" },
    lines: [],
  };
  const PRICE: ItemData = {
    kind: "price",
    time: "2026-12-15",
    commodity: "USD",
    amount: "32 NTD",
    lines: [],
  };
  const files = (main = ROOT, year = YEAR): Hueke =>
    modules({ "main.hueke": main, "2026.hueke": year });
  const WRITTEN =
    "\naccount Assets:Bank:Savings\n    display-name Savings\n    primary NTD\n" +
    "\n2026-12-15 balance Assets:Bank:Savings 12,000 NTD pad -> Equity:Opening\n";

  it("adds an account and its opening Balance to the root module, in one patch", () => {
    const h = files();
    expect(h.modules).toEqual(["main.hueke", "2026.hueke"]);
    const patch = addRecords(h, { source: "main.hueke", records: [SAVINGS, OPENING] });
    expect(patch).toStrictEqual({
      source: "main.hueke",
      start: ROOT.length,
      end: ROOT.length,
      text: WRITTEN,
      expect: "",
    });
    const again = reload(h, [patch]);
    expect(codes(again)).toEqual([]);
    const savings = again.accounts.find((a) => a.id === "Assets:Bank:Savings");
    expect(savings?.displayName).toBe("Savings");
    expect(savings?.primaryCommodity).toBe("NTD");
    expect(savings?.span).toBeDefined();
    expect(again.balances.map((b) => `${b.account} ${b.mode} ${b.amount.value}`)).toEqual([
      "Assets:Bank:Savings pad 12000",
    ]);
    expect(balanceChecks(again).map((c) => c.status)).toEqual(["padded"]);
    expect(balanceOf(again, "Assets:Bank:Savings", "2026-12-15")).toBe("12000");
  });
  it("refuses a declaration to a module that is not the root", () => {
    const h = files();
    expect(() => addRecords(h, { source: "2026.hueke", records: [SAVINGS, OPENING] })).toThrow();
    for (const declaration of [
      SAVINGS,
      { kind: "entity", args: ["acme"], lines: [], postings: [] } satisfies DeclarationData,
      { kind: "commodity", args: ["EUR"], lines: [], postings: [] } satisfies DeclarationData,
    ])
      expect(() => addRecords(h, { source: "2026.hueke", records: [declaration] })).toThrow();
  });
  it("adds the Balance alone to the included module", () => {
    const h = files();
    const patch = addRecords(h, { source: "2026.hueke", records: [OPENING] });
    expect(patch).toStrictEqual({
      source: "2026.hueke",
      start: YEAR.length,
      end: YEAR.length,
      text: "\n2026-12-15 balance Assets:Bank:Savings 12,000 NTD pad -> Equity:Opening\n",
      expect: "",
    });
    expect(reload(h, [patch]).balances.map((b) => b.source)).toEqual(["2026.hueke"]);
  });
  it("adds transactions, Balances and prices to an included module", () => {
    const h = files();
    const patch = addRecords(h, { source: "2026.hueke", records: [TEA, OPENING, PRICE] });
    expect(patch.text).toBe(
      '\n2026-10-15 "Tea"\n    Expenses:Food  60 NTD\n    Assets:Cash\n' +
        "\n2026-12-15 balance Assets:Bank:Savings 12,000 NTD pad -> Equity:Opening\n" +
        "\n2026-12-15 price USD 32 NTD\n",
    );
    const again = reload(h, [patch]);
    expect(again.transactions.find((t) => t.description === "Tea")?.source).toBe("2026.hueke");
    expect(again.balances.map((b) => b.source)).toEqual(["2026.hueke"]);
    expect(again.prices.map((p) => p.source)).toEqual(["2026.hueke"]);
  });
  it("adds several records in the order given, each after one blank line", () => {
    const h = files();
    const patch = addRecords(h, { source: "main.hueke", records: [PRICE, SAVINGS, TEA] });
    expect(patch.text).toBe(
      "\n2026-12-15 price USD 32 NTD\n" +
        "\naccount Assets:Bank:Savings\n    display-name Savings\n    primary NTD\n" +
        '\n2026-10-15 "Tea"\n    Expenses:Food  60 NTD\n    Assets:Cash\n',
    );
  });
  it("throws for an empty list", () => {
    expect(() => addRecords(files(), { source: "main.hueke", records: [] })).toThrow();
  });
  it("writes in a module's own `\\r\\n`", () => {
    const h = files(ROOT.replaceAll("\n", "\r\n"));
    const patch = addRecords(h, { source: "main.hueke", records: [SAVINGS, OPENING] });
    expect(patch.text).toBe(WRITTEN.replaceAll("\n", "\r\n"));
    expect(codes(reload(h, [patch]))).toEqual([]);
  });
  it("adds the missing line break of a module first", () => {
    const h = files(ROOT.slice(0, -1));
    const patch = addRecords(h, { source: "main.hueke", records: [SAVINGS, OPENING] });
    expect(patch.text).toBe(`\n${WRITTEN}`);
    expect(applied(h, [patch])).toBe(ROOT + WRITTEN);
  });
  it("adds nothing when one record is refused", () => {
    const h = files();
    expect(() =>
      addRecords(h, {
        source: "main.hueke",
        records: [SAVINGS, { ...OPENING, amount: "a lot" }],
      }),
    ).toThrow();
    expect(() =>
      addRecords(h, { source: "main.hueke", records: [{ ...TEA, description: "a\nb" }, PRICE] }),
    ).toThrow();
  });
  it("throws before initialization", () => {
    const h = new Hueke();
    h.load("main.hueke", parse("main.hueke", ROOT));
    expect(() => addRecords(h, { source: "main.hueke", records: [OPENING] })).toThrow();
  });
  it("refuses a group ledger's module, and a module not of the ledger", () => {
    const h = modules({
      "main.hueke": `option timezone Asia/Taipei
account-root Shared shared
account Shared:trip
    source trip.hueke as trip
    self @ME
`,
      "trip.hueke": 'module shared "Trip"\n    share @ME 1\n',
      "other.hueke": "",
    });
    expect(h.data.has("trip.hueke")).toBe(true);
    expect(() => addRecords(h, { source: "trip.hueke", records: [PRICE] })).toThrow();
    expect(() => addRecords(h, { source: "other.hueke", records: [PRICE] })).toThrow();
  });
});
