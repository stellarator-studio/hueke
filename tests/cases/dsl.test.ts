// Cases for the DSL: line ownership, token order and parse diagnostics.
import { describe, expect, it } from "vitest";
import { balance, check, parse, position, query } from "../../srcs/index.js";
import type { Diagnostic, Hueke } from "../../srcs/index.js";
import { balanceOf, codes, descriptions, diagnostics, ledger, SHARED } from "./ledger.js";

/** The line a case's text begins on, after the shared declarations. */
const FIRST_LINE = SHARED.split("\n").length + 1;
/** What a message ends with when the fault is not on the first line of the case's first record. */
const notLoaded = (kind: string): string =>
  `; the ${kind} on line ${String(FIRST_LINE)} is not loaded`;

/** The text of the line a diagnostic stands on, trimmed. */
const lineOf = (h: Hueke, d: Diagnostic | undefined): string | undefined => {
  const data = h.data.get("main.hueke");
  if (!data || !d?.span) return undefined;
  return data.text.split("\n")[position(data, d.span.start).line - 1]?.trim();
};

describe("a broken block does not affect others", () => {
  it("loads the other blocks", () => {
    // The orphan line has to be the file's first line, so the case is its own file here.
    const h = ledger(
      `    Assets:Cash    -50 NTD

${SHARED}
2026-10-12 * "Lunch"
    Expenses:Food     180 NTD
    Assets:Cash      -180 NTD

2026-10-13 * "Dinner
    Expenses:Food     300 NTD
    Assets:Cash      -300 NTD

2026-10-14 balance Assets:Cash

2026-10-15 * "Breakfast"
    Expenses:Food     80 NTD
    Assets:Cash      -80 NTD
`,
      { prelude: "" },
    );
    expect(codes(h)).toEqual(["parse.orphan-line", "parse.unterminated-string", "parse.syntax"]);
    const data = h.data.get("main.hueke");
    const orphan = check(h)[0]?.span;
    expect(data && orphan && position(data, orphan.start).line).toBe(1);
    expect(balanceOf(h, "Assets:Cash", "2026-10-15")).toBe("-260");
  });
});

describe("a line that cannot be read below the first line of its block", () => {
  const NEXT = '\n2026-10-13 * "Next"\n    Expenses:Food  7 NTD\n    Assets:Cash  -7 NTD\n';
  it.each([
    [
      "transaction",
      "a posting's quote",
      '2026-10-12 * "x"\n    Expenses:Food  5 NTD "a\n    Assets:Cash\n',
      'Expenses:Food  5 NTD "a',
    ],
    ["commodity", "a property", "commodity TWD\n    precision x\n", "precision x"],
    ["account", "a property", "account Assets:Wallet\n    precision 2\n", "precision 2"],
    [
      "schedule",
      "an amount",
      "schedule %rent\n    from 2026-09-05\n    every 1 month\n    Expenses:Housing  5 fixed\n    Assets:Cash\n",
      "Expenses:Housing  5 fixed",
    ],
    [
      "balance",
      "a posting line",
      "2026-10-12 balance Assets:Cash 0 NTD\n    Assets:Cash  5 NTD\n",
      "Assets:Cash  5 NTD",
    ],
  ])("says which %s is not loaded, for %s", (kind, _, text, line) => {
    const h = ledger(`${text}${NEXT}`);
    const [d, ...more] = check(h);
    expect(more).toEqual([]);
    expect(lineOf(h, d)).toBe(line);
    expect(d?.message.endsWith(notLoaded(kind))).toBe(true);
    expect(descriptions(h.transactions)).toEqual(["Next"]);
  });
  it("says it for every fault after the first line of a block", () => {
    const h = ledger(
      `2026-10-12 * "x"\n    Expenses:Food  5 NTD "a\n    Assets:Cash  -5 NTD "b\n    Assets:Cash  "c\n${NEXT}`,
    );
    const found = check(h);
    expect(found.map((d) => lineOf(h, d))).toEqual([
      'Expenses:Food  5 NTD "a',
      'Assets:Cash  -5 NTD "b',
      'Assets:Cash  "c',
    ]);
    for (const d of found) expect(d.message.endsWith(notLoaded("transaction"))).toBe(true);
  });
  it.each([
    ["an open quote", '2026-10-12 * "x\n    Expenses:Food  5 NTD\n    Assets:Cash\n'],
    ["a wrong order", '2026-10-12 "x" *\n    Expenses:Food  5 NTD\n    Assets:Cash\n'],
    ["a keyword as a code", "commodity fixed\n    precision 2\n"],
    ["a word that is no property", "2026-10-12 balance Assets:Cash\n"],
  ])("does not say it for a fault on the first line: %s", (_, text) => {
    const h = ledger(`${text}${NEXT}`);
    const [d, ...more] = check(h);
    expect(more).toEqual([]);
    expect(d?.message).not.toContain("not loaded");
    expect(lineOf(h, d)).toBe(text.split("\n")[0]);
    expect(descriptions(h.transactions)).toEqual(["Next"]);
  });
  it.each([
    ["amount", "parse.invalid-number", "Expenses:Food  1,00 NTD"],
    ["expression", "parse.invalid-number", "Expenses:Food  (1/0) NTD"],
    ["price", "parse.invalid-number", "Expenses:Food  5 USD @ 1,00 NTD"],
    ["time", "parse.invalid-time", "Expenses:Food  5 NTD [2026-02-30]"],
  ])("a posting's %s that cannot be read is reported on its own line", (_, code, line) => {
    const h = ledger(`2026-10-12 * "x"\n    Assets:Cash\n    ${line}\n${NEXT}`);
    expect(codes(h)).toEqual([code]);
    expect(lineOf(h, check(h)[0])).toBe(line);
    expect(descriptions(h.transactions)).toEqual(["Next"]);
  });
});

describe("misspelled declarations", () => {
  const LUNCH = '2026-10-12 * "Lunch"\n    Expenses:Food  180 NTD\n    Assets:Cash  -180 NTD\n';
  const DINNER = '\n2026-10-13 * "Dinner"\n    Expenses:Food  300 NTD\n    Assets:Cash  -300 NTD\n';
  it.each([
    ["include", "inclde a.hueke", ""],
    ["commodity", "commodty TWD", "    precision 2\n"],
    ["commodity", "comodty TWD", "    precision 2\n"],
    ["account", "acount Assets:Wallet", "    primary NTD\n"],
    ["account", "accounts Assets:Wallet", ""],
    ["entity", "entiyt AMY", "    display-name Amy\n"],
    ["metadata", "metdata channel", "    display-name Channel\n"],
    ["metadata", "metdaat channel", ""],
    ["option", "optoin timezone Asia/Tokyo", ""],
    ["module", "modul shared", "    share @AMY 1\n"],
    ["rule", "rul %tax", ""],
    [
      "schedule",
      'schedle %rent "Rent"',
      "    from 2026-09-05\n    every 1 month\n    Expenses:Housing  15000 NTD\n    Assets:Cash\n",
    ],
    ["installment", 'instalment %phone "Phone"', "    count 12\n    Assets:Cash  amount\n"],
  ])("names %s for %j, and the blocks around it load", (keyword, line, below) => {
    for (const blank of ["", "\n"]) {
      const h = ledger(`${LUNCH}${blank}${line}\n${below}${DINNER}`);
      expect(codes(h)).toEqual(["parse.syntax"]);
      const [d] = check(h);
      expect(lineOf(h, d)).toBe(line);
      expect(d?.message).toContain(`"${keyword}"`);
      expect(d?.message).not.toContain("not loaded");
      expect(descriptions(h.transactions)).toEqual(["Lunch", "Dinner"]);
      expect(h.transactions[0]?.postings).toHaveLength(2);
      expect(balanceOf(h, "Assets:Cash", "2026-10-13")).toBe("-480");
      expect(h.schedules).toEqual([]);
    }
  });
  it("is found on the first line of a file", () => {
    const h = ledger(`inclde a.hueke\n\n${LUNCH}`, { prelude: "" });
    expect(diagnostics(h, "parse.syntax")).toHaveLength(1);
    expect(codes(h)).not.toContain("parse.orphan-line");
    expect(descriptions(h.transactions)).toEqual(["Lunch"]);
  });
  it.each([
    ["an amount", "rules  5 NTD"],
    ["a negative amount", "rules  -5 NTD"],
    ["an expression", "rules  (2 + 3) NTD"],
    ["a negative expression", "rules  -(2 + 3) NTD"],
    ["a currency symbol", "rules  NT$5"],
    ["a currency symbol after a minus sign", "rules  -NT$5"],
    ["a time", "rules  [2026-10-14]"],
    ["an entity", "rules  @AMY"],
    ["a tag", "rules  #fixed"],
    ["nothing", "rules"],
    ["a comment", "rules  ; the rest"],
    ["metadata", "rules  ;; note: rest"],
  ])("leaves a posting on an account such as rules alone, followed by %s", (_, line) => {
    const text = `2026-10-12 * "x"\n    ${line}\n    Assets:Cash  -5 NTD\n`;
    const data = parse("main.hueke", text);
    expect(data.diagnostics).toEqual([]);
    const [item] = data.items;
    expect(item?.kind === "transaction" && item.postings.map((p) => p.account)).toEqual([
      "rules",
      "Assets:Cash",
    ]);
  });
  it("leaves a word further from every keyword alone", () => {
    // Two edits count only for the keywords of eight characters or more.
    const h = ledger(`2026-10-12 * "x"\n    modles x\n    Assets:Cash  -5 NTD\n${DINNER}`);
    // It is a posting whose amount cannot be read.
    expect(codes(h)).toEqual(["parse.invalid-number"]);
    expect(descriptions(h.transactions)).toEqual(["Dinner"]);
  });
});

describe("token order", () => {
  it("rejects three blocks", () => {
    const h = ledger(
      `
2026-10-11 * "Lunch" %lunch-1011
    Expenses:Food     600 NTD
    Assets:Cash      -600 NTD

2026-10-12 * "Paid on behalf"
    Expenses:Food                      600 NTD
    Assets:Receivables:lunch-1012      400 NTD  @NAT %lunch-1012
    Assets:Cash                      -1000 NTD

2026-10-21 * "Ramen in Tokyo"
    Expenses:Food             1200 JPY @@ 260 NTD
    Liabilities:CreditCard    -260 NTD #foreign [2026-10-23]
`,
    );
    expect(codes(h)).toEqual(["parse.token-order", "parse.token-order", "parse.token-order"]);
    expect(h.transactions).toEqual([]);
  });
  it("reads a complete posting line", () => {
    const h = ledger(
      `
2026-10-21 * "Ramen in Tokyo"
    Expenses:Food             1200 JPY @@ 260 NTD %ramen-1021 @NAT #foreign
    Liabilities:CreditCard    -260 NTD [2026-10-23T09:00[Asia/Tokyo]] #foreign
`,
    );
    expect(codes(h)).toEqual([]);
    const [food, card] = query(h).postings();
    expect(food).toMatchObject({
      id: "ramen-1021",
      price: { value: "260", commodity: "NTD" },
      refs: [{ role: "person", entity: "NAT" }],
    });
    expect(food?.tags.map((t) => `${t.scope}:${t.ref.name}`)).toEqual(["tag:foreign"]);
    expect(card?.effective).toMatchObject({
      timezone: "Asia/Tokyo",
      start: "2026-10-23T00:00Z",
    });
  });
});

describe("parts out of their place on a posting", () => {
  const posting = (line: string) => ledger(`2026-10-12 * "x"\n    ${line}\n    Assets:Cash\n`);
  it.each([
    ["an anchor before the amount", "Expenses:Food %a 1 NTD"],
    ["a price before the cost", "Assets:Brokerage  -5 AAPL @ 170 USD {150 USD}"],
  ])("%s is parse.syntax", (_, line) => {
    const h = posting(line);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.transactions).toEqual([]);
  });
  it("an anchor after a tag is parse.token-order", () => {
    const h = posting("Expenses:Food  1 NTD #t %a");
    expect(codes(h)).toEqual(["parse.token-order"]);
    expect(h.transactions).toEqual([]);
  });
});

describe("once-only parts and line breaks", () => {
  it.each([
    ["a second anchor", '2026-10-12 * %a %b "Lunch"'],
    ["a second description", '2026-10-12 * "Lunch" "Again"'],
    ["a cancel mark after the description", '2026-10-14 * "Taxi" # travel'],
  ])("%s is out of order", (_, header) => {
    const h = ledger(`${header}\n    Expenses:Food  180 NTD\n    Assets:Cash\n`);
    expect(codes(h)).toEqual(["parse.token-order"]);
    expect(h.transactions).toEqual([]);
  });
  it("rejects unmatched braces", () => {
    const h = ledger(
      '2026-11-20 * "Sold"\n    Assets:Brokerage  -5 AAPL {150 USD}}\n    Bank:USDAccount  750 USD\n',
    );
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.transactions).toEqual([]);
  });
  it("reads \\r\\n line breaks as \\n", () => {
    const text = `2026-10-12 * "Lunch"\n    Expenses:Food  180 NTD\n    Assets:Cash\n`;
    const h = ledger(text.replaceAll("\n", "\r\n"));
    expect(codes(h)).toEqual([]);
    expect(balanceOf(h, "Assets:Cash", "2026-10-12")).toBe("-180");
    expect(h.transactions[0]?.description).toBe("Lunch");
  });
});

describe("account names cannot contain spaces", () => {
  it("drops the block", () => {
    const h = ledger(
      `2026-10-12 * "Coffee"\n    Expenses:Coffee Shop 150 NTD\n    Assets:Cash -150 NTD\n`,
    );
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(balanceOf(h, "Assets:Cash", "2026-10-12")).toBe("0");
  });
  it("one space is enough", () => {
    const h = ledger(`
2026-10-01 * "Opening"
    Bank:Checking 12345 NTD
    Equity:Opening -12345 NTD

2026-10-25 balance Bank:Checking 12345 NTD
`);
    expect(codes(h)).toEqual([]);
  });
  it("a breakdown needs two spaces after its name", () => {
    const h = ledger(`
2026-10-12 * "Breakfast"
    Expenses:Food     200 NTD
        - Bubble tea  3cups * 40
        - Toast 65
    Assets:Cash      -200 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(query(h).accounts("Expenses:Food").postings()[0]?.breakdown).toEqual([
      { name: "Bubble tea", quantity: { value: "3", unit: "cups" }, unitPrice: { value: "40" } },
      { name: "Toast 65" },
    ]);
  });
});

describe("breakdown lines", () => {
  const breakdown = (h: ReturnType<typeof ledger>) =>
    query(h).accounts("Expenses:Food").postings()[0]?.breakdown;

  it("take a quantity, a unit price and a total, each optional", () => {
    const h = ledger(`
2026-10-12 * "Breakfast"
    Expenses:Food     200 NTD
        - Bubble tea  3 cups * 40 NTD = 120 NTD  ; half sugar
        - Toast  = 65 NTD
        - Apples  3kg
        - Napkins
    Assets:Cash      -200 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(breakdown(h)).toEqual([
      {
        name: "Bubble tea",
        quantity: { value: "3", unit: "cups" },
        unitPrice: { value: "40", commodity: "NTD" },
        total: { value: "120", commodity: "NTD" },
      },
      { name: "Toast", total: { value: "65", commodity: "NTD" } },
      { name: "Apples", quantity: { value: "3", unit: "kg" } },
      { name: "Napkins" },
    ]);
  });
  it("need no spaces around * and =, and take ×", () => {
    const h = ledger(`
2026-10-12 * "Breakfast"
    Expenses:Food     200 NTD
        - Bubble tea  3cups*40=120
        - Toast  2 × 30
    Assets:Cash      -200 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(breakdown(h)).toEqual([
      {
        name: "Bubble tea",
        quantity: { value: "3", unit: "cups" },
        unitPrice: { value: "40" },
        total: { value: "120" },
      },
      { name: "Toast", quantity: { value: "2" }, unitPrice: { value: "30" } },
    ]);
  });
  it("quote a name that holds ; or two spaces", () => {
    const h = ledger(`
2026-10-12 * "Dinner"
    Expenses:Food     200 NTD
        - "Rice; large"  = 50
        - "Two  spaces"
    Assets:Cash      -200 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(breakdown(h)).toEqual([
      { name: "Rice; large", total: { value: "50" } },
      { name: "Two  spaces" },
    ]);
  });
  it("need one space after a quoted name, and a quoted name may follow - directly", () => {
    const h = ledger(`
2026-10-12 * "Dinner"
    Expenses:Food     200 NTD
        - "x" = 5
        -"y"  = 5
    Assets:Cash      -200 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(breakdown(h)).toEqual([
      { name: "x", total: { value: "5" } },
      { name: "y", total: { value: "5" } },
    ]);
  });
  it.each(["-", '- ""', '- ""  = 5', "-%x"])("reject %s: a breakdown line needs a name", (line) => {
    const h = ledger(`
2026-10-12 * "Dinner"
    Expenses:Food     200 NTD
        ${line}
    Assets:Cash      -200 NTD

2026-10-13 * "Lunch"
    Expenses:Food     100 NTD
    Assets:Cash      -100 NTD
`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.transactions.map((t) => t.description)).toEqual(["Lunch"]);
  });
  it("need a space after a quoted name", () => {
    const h = ledger(`
2026-10-12 * "Dinner"
    Expenses:Food     200 NTD
        - "x"= 5
    Assets:Cash      -200 NTD
`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.transactions).toEqual([]);
  });
  it("before any posting is an orphan line", () => {
    const h = ledger(`
2026-10-12 * "Dinner"
    - Rice  = 50
    Expenses:Food     200 NTD
    Assets:Cash      -200 NTD
`);
    expect(codes(h)).toEqual(["parse.orphan-line"]);
    expect(h.transactions).toEqual([]);
  });
});

describe("where Metadata belongs", () => {
  const h = ledger(`
2026-10-12 * "Stationery"
    Expenses:Other     320 NTD
    ;; invoice_number: AB-12345678
    Assets:Cash       -320 NTD
`);
  it("goes to the nearest posting after the first one", () => {
    expect(codes(h)).toEqual([]);
    const [t] = h.transactions;
    expect(t?.meta).toEqual({});
    expect(t?.postings.map((p) => p.meta)).toEqual([{ invoice_number: "AB-12345678" }, {}]);
  });
});

describe("properties written twice or in the wrong place", () => {
  it("rejects each block", () => {
    const h = ledger(`
commodity KRW
    precision 0
    precision 2

account Assets:Won
    precision 0

commodity guitar-01
    item
    precision 0
`);
    expect(codes(h)).toEqual([
      "parse.duplicate-property",
      "parse.unexpected-property",
      "parse.unexpected-property",
    ]);
  });
});

describe("lines a declaration does not accept", () => {
  it.each([
    "option week-start sunday",
    "account-root Wallet asset",
    'include "other.hueke"',
    "commodity KRW",
    "account Assets:Won",
    "metadata channel",
  ])("rejects a posting line under %s", (declaration) => {
    const data = parse("main.hueke", `${declaration}\n    Assets:Cash  100 NTD\n`);
    expect(data.diagnostics.map((d) => d.code)).toEqual(["parse.unexpected-property"]);
    expect(data.items).toEqual([]);
  });
  it("skips Metadata under option and keeps the option", () => {
    const h = ledger("option week-start sunday\n    ;; note: start on Sunday\n");
    expect(codes(h)).toEqual(["parse.orphan-line"]);
    expect(h.settings.weekStart).toBe("sunday");
  });
  it("rejects a property under include", () => {
    const data = parse("main.hueke", 'include "other.hueke"\n    precision 0\n');
    expect(data.diagnostics.map((d) => d.code)).toEqual(["parse.unexpected-property"]);
    expect(data.items).toEqual([]);
  });
});

describe("a posting mark", () => {
  it("needs no space before the account", () => {
    const h = ledger(`
2026-10-12 "Lunch"
    *Expenses:Food     180 NTD
    Assets:Cash       -180 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(
      query(h)
        .postings()
        .map((p) => `${p.account} ${p.status}`),
    ).toEqual(["Expenses:Food cleared", "Assets:Cash none"]);
  });
});

describe("lines read as date lines", () => {
  it.each([
    ["a - and a number", "-5 NTD", "-5"],
    ["a parenthesis closed on the line", "(5) NTD", "(5)"],
    ["a - and a parenthesis", "-(5) NTD", "-(5)"],
  ])("rejects a top-level line starting with %s and does not load its block", (_, line, word) => {
    const h = ledger(`
${line}
    Expenses:Food     100 NTD
    Assets:Cash      -100 NTD

2026-10-12 * "Lunch"
    Expenses:Food     180 NTD
    Assets:Cash      -180 NTD
`);
    const found = check(h);
    expect(found.map((d) => d.code)).toEqual(["parse.syntax"]);
    expect(found[0]?.message).toBe(
      `"${word}" is not a time: a line starting with "-" and a number, or with "(", is read as a date line`,
    );
    expect(h.transactions.map((t) => t.description)).toEqual(["Lunch"]);
  });
});

describe("invalid times", () => {
  it("rejects them while parsing", () => {
    const h = ledger(`
2026-02-30 * "A date that does not exist"
    Expenses:Other     100 NTD
    Assets:Cash       -100 NTD

2026-13 * "A month that does not exist"
    Expenses:Other     100 NTD
    Assets:Cash       -100 NTD

2026-10-12T25:00 * "A time that does not exist"
    Expenses:Other     100 NTD
    Assets:Cash       -100 NTD
`);
    expect(codes(h)).toEqual(["parse.invalid-time", "parse.invalid-time", "parse.invalid-time"]);
  });
});

describe("comments and Metadata", () => {
  it("ownership", () => {
    const h = ledger(`
2026-10-12 * "Lunch"
    ;; rule: record the total, then split it
    ; note: this line is only a comment
    Expenses:Food 180 NTD  ;; note: with colleagues
    Assets:Cash -180 NTD
`);
    expect(codes(h)).toEqual([]);
    const [t] = h.transactions;
    expect(t?.meta).toEqual({ rule: "record the total, then split it" });
    expect(t?.postings.map((p) => p.meta)).toEqual([{ note: "with colleagues" }, {}]);
  });
  it("Metadata before the first record", () => {
    const h = ledger(
      `; About this file: a comment that belongs to the file\n;; owner: NAT\n\n${SHARED}\n2026-10-12 * "Lunch"\n    Expenses:Food 180 NTD\n    Assets:Cash -180 NTD\n`,
      {
        prelude: "",
      },
    );
    expect(codes(h)).toEqual(["parse.orphan-line"]);
    expect(balanceOf(h, "Assets:Cash", "2026-10-12")).toBe("-180");
    expect(parse("main.hueke", "; About this file\n").comments).toHaveLength(1);
  });
  it("two Metadata on a line, and a quoted value", () => {
    const h = ledger(`
2026-10-13 * "Dinner"
    Expenses:Food 300 NTD  ;; a: 1 ; b: 2
    Assets:Cash -300 NTD

2026-10-14 * "Breakfast"
    Expenses:Food 80 NTD  ;; memo: "extra egg ; no scallions"
    Assets:Cash -80 NTD
`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(query(h).accounts("Expenses:Food").postings()[0]?.meta).toEqual({
      memo: "extra egg ; no scallions",
    });
    expect(balanceOf(h, "Assets:Cash", "2026-10-14")).toBe("-80");
  });
  it("Metadata after a breakdown line still belongs to the posting, with a warning", () => {
    const h = ledger(`
2026-10-12 * "Lunch"
    Expenses:Food 180 NTD
        - Lunch box  = 120  ;; receipt: R-1
        - Drink  = 60
        ;; invoice: AB-1
    Assets:Cash -180 NTD
`);
    expect(codes(h)).toEqual(["parse.metadata-after-breakdown", "parse.metadata-after-breakdown"]);
    expect(check(h)[0]?.severity).toBe("warning");
    const [t] = h.transactions;
    expect(t?.meta).toEqual({});
    expect(t?.postings[0]?.meta).toEqual({ receipt: "R-1", invoice: "AB-1" });
  });
  it("a comment after a breakdown line is not reported", () => {
    const h = ledger(`
2026-10-12 * "Lunch"
    Expenses:Food 180 NTD
        - Lunch box  = 120  ; with egg
        ; the drink was a treat
    Assets:Cash -180 NTD
`);
    expect(codes(h, true)).toEqual([]);
  });
  it("Metadata at the end of a property line belongs to the declaration", () => {
    const h = ledger(`
commodity KRW
    precision 0  ;; source: bank
`);
    expect(codes(h)).toEqual([]);
    expect(h.commodities.find((c) => c.id === "KRW")?.meta).toEqual({ source: "bank" });
  });
  it("a key written twice keeps the later value", () => {
    const h = ledger(`
2026-10-12 * "Lunch"  ;; receipt: R-0
    ;; receipt: R-1
    ;; document: a.pdf
    ;; document: b.pdf
    Expenses:Food 180 NTD
    Assets:Cash -180 NTD

account Assets:Wallet  ;; owner: NAT
    ;; owner: AMY
`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.meta).toEqual({ receipt: "R-1", document: "b.pdf" });
    expect(h.accounts.find((a) => a.id === "Assets:Wallet")?.meta).toEqual({ owner: "AMY" });
  });
  it("a value in quotes is read as a string, with its escapes", () => {
    const h = ledger(`
2026-10-12 * "Book"
    ;; title: "\\"Dune\\""
    ;; path: "a\\\\b"
    Expenses:Other 300 NTD
    Assets:Cash -300 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.meta).toEqual({ title: '"Dune"', path: "a\\b" });
  });
  it("Metadata may follow ;; without a space", () => {
    const h = ledger(
      `2026-10-12 * "Lunch"\n    ;;receipt: R-1\n    Expenses:Food 180 NTD\n    Assets:Cash\n`,
    );
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.meta).toEqual({ receipt: "R-1" });
  });
  it("a Metadata key starts with a letter", () => {
    const h = ledger(
      `2026-10-12 * "Lunch"\n    ;; 1receipt: R-1\n    Expenses:Food 180 NTD\n    Assets:Cash\n`,
    );
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.transactions).toEqual([]);
  });
  it.each([
    ["a full-width digit", "a２"],
    ["an Arabic-Indic digit", "a٣"],
  ])("a Metadata key takes %s", (_, key) => {
    const h = ledger(`
2026-10-12 * "Lunch"
    ;; ${key}: x
    Expenses:Food 180 NTD  ;; ${key}: y
    Assets:Cash -180 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.meta).toEqual({ [key]: "x" });
    expect(h.transactions[0]?.postings[0]?.meta).toEqual({ [key]: "y" });
  });
  it.each([
    ["on its own line", "\n    ;; a½: y"],
    ["after a posting", "  ;; a½: y"],
  ])("a Metadata key takes no number that is not a decimal digit, %s", (_, note) => {
    const h = ledger(
      `2026-10-12 * "Lunch"\n    Expenses:Food 180 NTD${note}\n    Assets:Cash -180 NTD\n`,
    );
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.transactions).toEqual([]);
  });
  it(";; must be key: value", () => {
    const h = ledger(`
2026-10-15 * "Late snack"
    ;; anything
    Expenses:Food 120 NTD
    Assets:Cash -120 NTD
`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(balance(h, query(h).accounts("Assets:Cash").until("2026-10-15"))).toEqual([]);
  });
});

describe("identifiers", () => {
  const posting = (account: string, extra = "") =>
    `2026-10-12 * "x"${extra}\n    ${account}  1 NTD\n    Assets:Cash  -1 NTD\n`;
  it.each([
    ["an empty segment", posting("Expenses::Food")],
    ["a comma in an account", posting("Expenses:Food,Drink")],
    ["a root not starting with a letter", posting("_Expenses:Food")],
    ["a keyword as a root", "account-root include asset\n"],
    ["a root that is not one segment", "account-root Bank:Sub asset\n"],
    ["a commodity code starting with a digit", "commodity 1X\n"],
    ["a commodity code with a symbol", "commodity N$D\n"],
    ["a primary commodity that is not a code", "account Assets:Bank\n    primary $\n"],
    ["an entity with a dot", posting("Expenses:Food", " @a.b")],
    ["a role with a dot", posting("Expenses:Food", " @r.x:NAT")],
    ["a tag scope with capitals", posting("Expenses:Food", " #Trip:x")],
    ["an alias with a digit", "commodity TWD\n    alias NT1 prefix\n"],
    ["an alias starting with a dot", "commodity TWD\n    alias .x suffix\n"],
  ])("rejects %s", (_, text) => {
    const h = ledger(text);
    expect(codes(h)).toEqual(["parse.syntax"]);
  });
  it.each([
    ["an anchor with a dot", '2026-10-12 * %a.b "x"\n'],
    ["the anchor self", '2026-10-12 * "x"\n    Expenses:Food  1 NTD %self\n    Assets:Cash\n'],
    ["a tag's anchor with a dot", posting("Expenses:Food", " #lunch.1005")],
    ["a scoped tag's anchor with a dot", posting("Expenses:Food", " #refund:lunch.1005")],
    ["a primary tag's anchor with a dot", posting("Expenses:Food", " ^trip.1")],
    ["an account's anchor with a dot", "account Bank:Checking %main.bank\n"],
  ])("rejects %s as an invalid anchor name, and does not load the block", (_, text) => {
    const h = ledger(text);
    expect(codes(h)).toEqual(["anchor.invalid-name"]);
    expect(check(h)[0]?.severity).toBe("error");
    expect(h.transactions).toEqual([]);
    expect(h.accounts.find((a) => a.id === "Bank:Checking")).toBeUndefined();
  });
  it.each([
    ["accounts with letters of any script", posting("支出:餐飲")],
    ["codes with digits, dots and dashes", "commodity BRK.B\ncommodity camera-02\n"],
    [
      "entities, roles, anchors and scopes",
      posting("Expenses:Food", " @xx_breakfast @payer:NAT ^trip #system:balance #旅行"),
    ],
    ["anchors, one with a period", '2026-10-12 * %lunch-1011 "x"\n2026-10-13 * %rent/2026-11\n'],
    ["aliases with symbols", "commodity TWD\n    alias NT$ prefix\n    alias 元 suffix\n"],
    ["an entity and its display name", "entity NAT\n    display-name Nat Chen\n"],
  ])("accepts %s", (_, text) => {
    // The parser accepts them; whether a role or scope is known is checked when loading.
    expect(parse("main.hueke", text).diagnostics).toEqual([]);
  });
});

describe("include lines", () => {
  it("reads the path as one token, quoted when it holds whitespace or ;", () => {
    const data = parse(
      "main.hueke",
      'include 2026/10.hueke\ninclude "a b.hueke"\ninclude "c;d.hueke"\n',
    );
    expect(data.diagnostics).toEqual([]);
    expect(data.items.map((i) => (i.kind === "include" ? i.args : []))).toEqual([
      ["2026/10.hueke"],
      ["a b.hueke"],
      ["c;d.hueke"],
    ]);
  });
  it.each([["../a.hueke"], ["/years/2026.hueke"]])("reads include %s as one path", (path) => {
    const data = parse("main.hueke", `include ${path}\n`);
    expect(data.diagnostics).toEqual([]);
    expect(data.items.map((i) => (i.kind === "include" ? i.args : []))).toEqual([[path]]);
  });
  it.each([
    ["a missing path", "include\n"],
    ["an unquoted path with a space", "include a b.hueke\n"],
    ["an extra token after a quoted path", 'include "a.hueke" b.hueke\n'],
    ["an unquoted path with a space inside a token", "include a(b c).hueke\n"],
  ])("rejects %s and does not load the line", (_, text) => {
    const data = parse("main.hueke", text);
    expect(data.diagnostics.map((d) => d.code)).toEqual(["parse.syntax"]);
    expect(data.items.filter((i) => i.kind === "include")).toEqual([]);
  });
  it("owns no child lines", () => {
    const data = parse("main.hueke", "include a.hueke\n    ;; key: value\n");
    expect(data.diagnostics.map((d) => d.code)).toEqual(["parse.orphan-line"]);
  });
});

describe("times of day", () => {
  it("are written to the minute", () => {
    const h = ledger(`
2026-10-12T14:30 * "Lunch"
    Expenses:Food     180 NTD
    Assets:Cash      -180 NTD
`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.effective).toMatchObject({
      precision: "time",
      start: "2026-10-12T06:30Z",
      end: "2026-10-12T06:30Z",
    });
  });
  it("reject seconds", () => {
    const h = ledger(`
2026-10-12T14:30:15 * "Lunch"
    Expenses:Food     180 NTD
    Assets:Cash      -180 NTD
`);
    expect(codes(h)).toEqual(["parse.invalid-time"]);
    expect(h.transactions).toEqual([]);
  });
});

describe("symbols", () => {
  const LINES = "    Expenses:Food  1 NTD\n    Assets:Cash\n";
  it.each([
    ["a primary tag with a scope other than tag", '2026-10-12 * "x" ^refund:a\n'],
    ["## before a tag", '2026-10-12 * "x" ##a\n'],
    ["@ followed by a digit", '2026-10-12 * "x" @1a\n'],
  ])("rejects %s", (_, header) => {
    const h = ledger(`${header}${LINES}`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.transactions).toEqual([]);
  });
  it.each([["@"], ["@@"]])("rejects %s joined to its price", (at) => {
    const h = ledger(
      `2026-10-12 * "x"\n    Bank:USDAccount  1 USD ${at}32 NTD\n    Bank:Checking\n`,
    );
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.transactions).toEqual([]);
  });
  it("reads ^tag:x as ^x", () => {
    const h = ledger(`2026-10-12 * "x" ^tag:trip\n${LINES}`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.primaryTag).toBe("trip");
  });
});

describe("scoped anchors", () => {
  const LINES = "    Expenses:Food  1 NTD\n    Assets:Cash\n";
  const diagnosed = (text: string): string[] =>
    parse("main.hueke", text).diagnostics.map((d) => d.code);
  it("reads %tag:x as %x", () => {
    const h = ledger(`2026-10-12 * %tag:lunch "x"\n${LINES}`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.id).toBe("lunch");
  });
  it("reads %shared:<name>, ^shared:<name> and #shared:<name> on a transaction header", () => {
    const data = parse(
      "main.hueke",
      `2026-10-12 %shared:trip "Trip"\n\n2026-10-13 * "x" ^shared:trip #shared:trip\n${LINES}`,
    );
    expect(data.diagnostics).toEqual([]);
    const [event, member] = data.items;
    expect(event).toMatchObject({ kind: "transaction", anchor: { scope: "shared", name: "trip" } });
    expect(member).toMatchObject({
      kind: "transaction",
      primaryTag: { scope: "shared", ref: { scope: "shared", name: "trip" } },
      tags: [{ scope: "shared", ref: { scope: "shared", name: "trip" } }],
    });
    expect(member).not.toHaveProperty("primaryTag.ref.module");
  });
  it.each([
    ["an anchor with another scope", `2026-10-12 * %refund:a "x"\n${LINES}`],
    [
      "an anchor with another scope and a name that breaks the rule",
      `2026-10-12 * %refund:a.1 "x"\n${LINES}`,
    ],
    ["a primary tag with another scope", `2026-10-12 * "x" ^refund:a\n${LINES}`],
    [
      "%shared: on a posting",
      `2026-10-12 * "x"\n    Expenses:Food  1 NTD %shared:trip\n    Assets:Cash\n`,
    ],
    ["%shared: on an account", "account Bank:Checking %shared:trip\n"],
    ["%shared: on a rule", "rule %shared:trip\n"],
    ["%shared: naming a group transaction", `2026-10-12 * %shared:trip:hotel "x"\n${LINES}`],
    ["^shared: naming a group transaction", `2026-10-12 * "x" ^shared:trip:hotel\n${LINES}`],
    ["%shared: with a period", `2026-10-12 * %shared:trip/2026 "x"\n${LINES}`],
    ["^shared: with a period", `2026-10-12 * "x" ^shared:trip/2026\n${LINES}`],
  ])("rejects %s", (_, text) => {
    expect(diagnosed(text)).toEqual(["parse.syntax"]);
    expect(parse("main.hueke", text).items).toEqual([]);
  });
  it.each([
    ["%shared:", '2026-10-12 %shared:trip.1 "x"\n'],
    ["^shared:", '2026-10-12 "x" ^shared:trip.1\n'],
  ])("rejects a name after %s that breaks the anchor rule", (_, text) => {
    expect(diagnosed(text)).toEqual(["anchor.invalid-name"]);
  });
});

describe("Balance lines", () => {
  it("take no posting line", () => {
    const h = ledger("2026-10-12 balance Assets:Cash 0 NTD\n    Assets:Cash  1 NTD\n");
    expect(codes(h)).toEqual(["parse.unexpected-property"]);
    expect(h.balances).toEqual([]);
  });
  it("take no tag", () => {
    const h = ledger("2026-10-12 balance Assets:Cash 0 NTD #x\n");
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.balances).toEqual([]);
  });
});

describe("price records", () => {
  it("read a code, or an alias, and a unit price", () => {
    const h = ledger(
      "commodity TWD\n    alias NT$ prefix\n\n2026-10-15 price NT$ 0.031 USD  ;; source: bank\n",
    );
    expect(codes(h)).toEqual([]);
    expect(h.prices).toMatchObject([
      { commodity: "TWD", quote: "USD", unitPrice: "0.031", meta: { source: "bank" } },
    ]);
  });
  it("take metadata on their own lines", () => {
    const h = ledger("2026-10-15 price USD 32 NTD\n    ;; source: bank\n    ; a comment\n");
    expect(codes(h)).toEqual([]);
    expect(h.prices[0]?.meta).toEqual({ source: "bank" });
  });
  it.each([
    ["an accounting time", "2026-10-15=2026-10-16 price USD 32 NTD"],
    ["a tag", "2026-10-15 price USD 32 NTD #x"],
    ["an anchor", "2026-10-15 price USD 32 NTD %x"],
    ["an entity", "2026-10-15 price USD 32 NTD @NAT"],
    ["no unit price", "2026-10-15 price USD"],
    ["no commodity", "2026-10-15 price 32 NTD"],
    ["a keyword as the commodity", "2026-10-15 price rate 32 NTD"],
  ])("are not loaded with %s", (_, line) => {
    const h = ledger(`${line}\n`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.prices).toEqual([]);
  });
  it("take no posting line", () => {
    const h = ledger("2026-10-15 price USD 32 NTD\n    Assets:Cash  1 NTD\n");
    expect(codes(h)).toEqual(["parse.unexpected-property"]);
    expect(h.prices).toEqual([]);
  });
  it("make price a keyword", () => {
    expect(codes(ledger("commodity price\n"))).toEqual(["parse.syntax"]);
    expect(codes(ledger("account-root price asset\n"))).toEqual(["parse.syntax"]);
  });
});

describe("header marks", () => {
  it("set the status or the occurrence", () => {
    const h = ledger(`
2026-10-12 "Unchecked"
2026-10-13 * "Cleared"
2026-10-14 ! "Planned"
2026-10-15 # "Cancelled"
2026-10-16 #travel
`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions.map((t) => [t.status, t.occurrence])).toEqual([
      ["none", "occurred"],
      ["cleared", "occurred"],
      ["none", "planned"],
      ["none", "cancelled"],
      ["none", "occurred"],
    ]);
    expect(h.transactions[4]?.tags.map((t) => t.ref.name)).toEqual(["travel"]);
  });
  it("takes one mark on a header", () => {
    const h = ledger('2026-10-15 * ! "Two marks"\n    Expenses:Other  100 NTD\n    Assets:Cash\n');
    expect(codes(h)).toEqual(["parse.token-order"]);
    expect(h.transactions).toEqual([]);
  });
  it("marks a posting only with *", () => {
    const h = ledger('2026-10-14 "Withdrawal"\n    ! Assets:Cash  1000 NTD\n    Bank:Checking\n');
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.transactions).toEqual([]);
  });
});

describe("Balance times", () => {
  it("takes an accounting time after =", () => {
    const h = ledger(`
2026-10-01 * "Opening"
    Bank:Checking     12345 NTD
    Equity:Opening   -12345 NTD

2026-10-25=2026-10 balance Bank:Checking 12345 NTD
`);
    expect(codes(h)).toEqual([]);
    const [b] = h.balances;
    expect(b?.effective.literal).toBe("2026-10-25");
    expect(b?.accounting?.literal).toBe("2026-10");
    expect(b?.origin).toMatchObject({ time: "2026-10-25", accounting: "2026-10" });
  });
  it("leaves the accounting time out when it is not written", () => {
    const h = ledger(`2026-10-25 balance Bank:Checking 0 NTD\n`);
    expect(codes(h)).toEqual([]);
    const [b] = h.balances;
    expect(b).toBeDefined();
    expect(b).not.toHaveProperty("accounting");
    expect(b?.origin).not.toHaveProperty("accounting");
  });
});

describe("account anchors", () => {
  it("are read after the name, and the declaration is loaded", () => {
    const h = ledger(`
account Bank:Checking %checking
    primary USD
    ;; bank_code: 808
`);
    expect(codes(h)).toEqual([]);
    const account = h.accounts.find((a) => a.id === "Bank:Checking");
    expect(account?.anchor).toBe("checking");
    expect(account?.span).toBeDefined();
    expect(account?.primaryCommodity).toBe("USD");
    expect(account?.meta).toEqual({ bank_code: "808" });
  });
  it("take no period", () => {
    const h = ledger(`account Bank:Checking %checking/2026-10\n`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.accounts.find((a) => a.id === "Bank:Checking")).toBeUndefined();
  });
});

describe("account and entity declarations", () => {
  it("read every account property", () => {
    const h = ledger(`
account Bank:Checking %main-bank
    display-name Main checking account
    primary NTD
    ;; bank_code: 808
account Assets:Receivable
    obligation receivable
    pad-account Expenses:WriteOff

entity NAT
    display-name Nat Chen
`);
    expect(codes(h)).toEqual([]);
    const bank = h.accounts.find((a) => a.id === "Bank:Checking");
    expect(bank?.displayName).toBe("Main checking account");
    expect(bank?.meta).toEqual({ bank_code: "808" });
    const receivable = h.accounts.find((a) => a.id === "Assets:Receivable");
    expect(receivable?.obligation).toBe("receivable");
    expect(receivable?.padAccount).toBe("Expenses:WriteOff");
    expect(h.entities.map((e) => [e.id, e.displayName])).toEqual([["NAT", "Nat Chen"]]);
  });
  it.each([
    ["display-name without text", "account Bank:Checking\n    display-name\n"],
    ["display-name without text on an entity", "entity NAT\n    display-name\n"],
    [
      "an obligation that is neither receivable nor payable",
      "account Bank:Checking\n    obligation card\n",
    ],
    ["an obligation without a value", "account Bank:Checking\n    obligation\n"],
    ["two pad accounts", "account Bank:Checking\n    pad-account Expenses:A Expenses:B\n"],
    [
      "a pad account that is not an account",
      "account Bank:Checking\n    pad-account Expenses::A\n",
    ],
    ["a pad account with a bracket", "account Bank:Checking\n    pad-account Expenses:A[b]\n"],
    ["an entity starting with a digit", "entity 1NAT\n"],
    ["an entity with a dot", "entity N.AT\n"],
    ["an entity without an ID", "entity\n"],
  ])("reject %s, and the block is not loaded", (_, text) => {
    const h = ledger(text);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.accounts.some((a) => a.id === "Bank:Checking")).toBe(false);
    expect(h.entities).toEqual([]);
    expect(h.balances).toEqual([]);
  });
  it.each([
    ["the group account", "map Pay:Card[1] -> Liabilities:Card"],
    ["the account it maps to", "map Pay:Card -> Liabilities:Card[1]"],
  ])(
    "reject a map on a shared account with a bracket in %s, and the block is not loaded",
    (_, line) => {
      const h = ledger(
        `account-root Shared shared\naccount Shared:trip\n    source trip.hueke as trip\n    self @ME\n    ${line}\n`,
      );
      expect(codes(h)).toEqual(["parse.syntax"]);
      expect(h.accounts.some((a) => a.id === "Shared:trip")).toBe(false);
    },
  );
  it.each(["display-name A", "obligation payable", "pad-account Expenses:A"])(
    "reject %s written twice",
    (line) => {
      const h = ledger(`account Bank:Checking\n    ${line}\n    ${line}\n`);
      expect(codes(h)).toEqual(["parse.duplicate-property"]);
      expect(h.accounts.some((a) => a.id === "Bank:Checking")).toBe(false);
    },
  );
  it("an entity takes no account property", () => {
    const h = ledger("entity NAT\n    primary NTD\n");
    expect(codes(h)).toEqual(["parse.unexpected-property"]);
    expect(h.entities).toEqual([]);
  });
  it("a display name runs to the end of the line", () => {
    const h = ledger("entity NAT\n    display-name  Nat  Chen (school)  ; a friend\n");
    expect(codes(h)).toEqual([]);
    expect(h.entities[0]?.displayName).toBe("Nat  Chen (school)");
  });
  it.each(["entity", "metadata", "choice"])(
    "%s is a keyword and cannot be an account root",
    (word) => {
      expect(codes(ledger(`account-root ${word} asset\n`))).toEqual(["parse.syntax"]);
    },
  );
  it("name is not a keyword: it may be an account root", () => {
    const h = ledger("account-root name asset\n");
    expect(codes(h)).toEqual([]);
    expect(h.roots.find((r) => r.name === "name")?.type).toBe("asset");
  });
  it("a Balance reads one entity after the account", () => {
    const h = ledger("2026-10-31 balance Bank:Checking @acme 0 NTD\n");
    expect(codes(h)).toEqual([]);
    expect(h.balances[0]?.entity).toBe("acme");
    expect(h.balances[0]?.origin?.entity).toBe("acme");
  });
});

describe("properties that may repeat", () => {
  it.each([
    ["share on a transaction", '2026-10-12 %x "x"\n    share @NAT 1\n    share @AMY 2\n'],
    [
      "active, cap and minimum on a rule",
      "rule %dining\n    active 2026-01..2026-06\n    cap 300 NTD per month\n" +
        "    cap 1000 NTD per year\n    minimum 10 NTD per posting\n    minimum 100 NTD per month\n" +
        "    active 2026-07..\n",
    ],
    [
      "rate, fixed and rounding once in each segment of a rule",
      "rule %dining\n    active 2026-01..2026-03\n    rate 2%\n    rounding down\n" +
        "    active 2026-04..2026-06\n    rate 3%\n    rounding per month half-up\n" +
        "    active 2026-07..2026-09\n    fixed 5 NTD\n    active 2026-10..\n    fixed 15 NTD\n",
    ],
  ])("accepts %s, as reserved syntax", (_, text) => {
    expect(codes(ledger(text))).toEqual(["syntax.unsupported"]);
  });
  it("accepts from, every, override and skip on an installment", () => {
    const h = ledger(
      'installment %phone "Phone"\n    principal 12000 NTD\n    count 12\n    method zero-rate\n' +
        "    from 2026-01-05\n    every 1 month\n    from 2026-07-08\n    every 1 month\n" +
        "    skip 2026-05\n    skip n6\n    override 2026-02 date 2026-02-08\n" +
        "    override 2026-03 date 2026-03-08\n    Liabilities:Installments  amount\n    Assets:Cash\n",
    );
    expect(codes(h)).toEqual([]);
    const [plan] = h.installments;
    expect(plan?.cycle?.segments).toMatchObject([{ from: "2026-01-05" }, { from: "2026-07-08" }]);
    expect(plan?.periods.filter((p) => p.skipped).map((p) => p.label)).toEqual([
      "2026-05",
      "2026-06",
    ]);
    expect(plan?.periods.filter((p) => p.date !== undefined).map((p) => p.date)).toEqual([
      "2026-02-08",
      "2026-03-08",
    ]);
    expect(plan?.periods[6]?.nominal).toBe("2026-07-08");
  });
  it("accepts from, every, override and skip on a schedule", () => {
    const h = ledger(
      'schedule %rent "Rent"\n    from 2026-01-05\n    every 1 month\n    from 2026-07-08\n' +
        "    every 1 month\n    skip 2026-02\n    skip 2026-04\n    override 2026-03 date 2026-03-08\n" +
        "    override 2026-05 date 2026-05-08\n    Expenses:Housing  15000 NTD\n    Assets:Cash\n",
    );
    expect(codes(h)).toEqual([]);
    expect(h.schedules[0]?.cycle).toMatchObject({
      segments: [{ from: "2026-01-05" }, { from: "2026-07-08" }],
      skips: [{ from: "2026-02" }, { from: "2026-04" }],
      overrides: [{ from: "2026-03" }, { from: "2026-05" }],
    });
  });
  it.each([
    [
      "fixed twice in one segment",
      "rule %dining\n    active 2026..\n    fixed 5 NTD\n    fixed 6 NTD\n",
    ],
    ["follows twice on a rule", "rule %dining\n    follows card\n    follows card\n"],
    [
      "cap-group twice on a rule, even in two segments",
      "rule %dining\n    cap-group a\n    active 2026..\n    cap-group b\n",
    ],
  ])("rejects %s", (_, text) => {
    expect(codes(ledger(text))).toEqual(["parse.duplicate-property"]);
  });
  it("takes fixed and cap-group only on a rule", () => {
    expect(codes(ledger("account Assets:Wallet\n    fixed 5 NTD\n"))).toEqual([
      "parse.unexpected-property",
    ]);
    expect(codes(ledger("account Assets:Wallet\n    cap-group a\n"))).toEqual([
      "parse.unexpected-property",
    ]);
  });
  it("cap-group is not a declaration", () => {
    expect(codes(ledger("cap-group %food 3000 NTD\n"))).toEqual(["parse.unexpected-property"]);
  });
});

describe("keywords as commodity codes and aliases", () => {
  const message = (word: string) =>
    `"${word}" is a keyword and cannot be a commodity code or alias`;
  it("rejects a keyword as a declared code, and the commodity is not declared", () => {
    const h = ledger("commodity fixed\n    precision 2\n");
    expect(check(h).map((d) => [d.code, d.message])).toEqual([["parse.syntax", message("fixed")]]);
    expect(h.commodities.some((c) => c.id === "fixed")).toBe(false);
  });
  it("rejects a keyword as an alias, and the declaration is not loaded", () => {
    const h = ledger("commodity TWD\n    precision 2\n    alias fee suffix\n");
    expect(check(h).map((d) => [d.code, d.message])).toEqual([
      ["parse.syntax", message("fee") + notLoaded("commodity")],
    ]);
    expect(h.commodities.some((c) => c.id === "TWD")).toBe(false);
  });
  it("rejects a keyword as a primary commodity, and the account is not declared", () => {
    const h = ledger("account Bank:Checking\n    primary minimum\n");
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.accounts.some((a) => a.id === "Bank:Checking")).toBe(false);
  });
  it.each(["budget", "spread"])(
    "rejects the reserved word %s as a code and as an alias",
    (word) => {
      const code = ledger(`commodity ${word}\n    precision 2\n`);
      expect(check(code).map((d) => [d.code, d.message])).toEqual([
        ["parse.syntax", message(word)],
      ]);
      expect(code.commodities.some((c) => c.id === word)).toBe(false);
      for (const side of ["prefix", "suffix"]) {
        const alias = ledger(`commodity TWD\n    alias ${word} ${side}\n`);
        expect(codes(alias)).toEqual(["parse.syntax"]);
        expect(alias.commodities.some((c) => c.id === "TWD")).toBe(false);
      }
    },
  );
  const next = '\n2026-10-13 * "Next"\n    Expenses:Food  7 NTD\n    Assets:Cash  -7 NTD\n';
  const posting = (amount: string, extra = "") =>
    `2026-10-12 * "x"\n    Expenses:Food  ${amount}${extra}\n    Assets:Cash  -5 NTD\n${next}`;
  it.each([
    ["fixed", posting("5 fixed")],
    ["cap-group", posting("5 cap-group")],
    ["minimum", posting("5 minimum")],
    ["budget", posting("5 budget")],
    ["spread", posting("5 spread")],
    ["fixed", posting("5fixed")],
    ["fixed", posting("5 NTD", " @ 3 fixed")],
    ["fixed", posting("5 NTD", " {3 fixed}")],
    ["fixed", posting("(100 + 50)fixed")],
    ["fixed", posting("((1 + 2) * 2)fixed")],
  ])("rejects %s in a posting's amount, price or cost: %j", (word, text) => {
    const h = ledger(text);
    expect(check(h).map((d) => [d.code, d.message])).toEqual([
      ["parse.syntax", message(word) + notLoaded("transaction")],
    ]);
    expect(descriptions(h.transactions)).toEqual(["Next"]);
    expect(balanceOf(h, "Assets:Cash", "2026-10-14")).toBe("-7");
  });
  it.each([
    ["a Balance amount", "2026-10-14 balance Assets:Cash 5 fixed\n"],
    ["a padding", "2026-10-14 balance Assets:Cash -7 NTD pad 5 fixed -> Expenses:Other\n"],
    [
      "a padding's price",
      "2026-10-14 balance Assets:Cash -7 NTD pad 5 NTD @ 1 fixed -> Expenses:Other\n",
    ],
  ])("rejects a keyword in %s, and the Balance is not loaded", (_, text) => {
    const h = ledger(`${next}\n${text}\n2026-10-15 balance Assets:Cash -7 NTD\n`);
    expect(check(h).map((d) => [d.code, d.message])).toEqual([["parse.syntax", message("fixed")]]);
    expect(h.balances.map((b) => [b.amount.value, b.mode])).toEqual([["-7", "hard"]]);
    expect(descriptions(h.transactions)).toEqual(["Next"]);
  });
  it.each(["5 fixed-income", "5 items", "5 rate2"])(
    "accepts a code that only contains a keyword: %s",
    (amount) => {
      const h = ledger(posting(amount));
      expect(codes(h).filter((c) => c.startsWith("parse."))).toEqual([]);
      expect(descriptions(h.transactions)).toEqual(["x", "Next"]);
    },
  );
  it.each([
    [
      "a quantity's unit",
      "- Toast  3 fixed",
      [],
      [{ name: "Toast", quantity: { value: "3", unit: "fixed" } }],
    ],
    [
      "a unit price",
      "- Toast  1 * 5 fixed",
      ["breakdown.commodity-mismatch"],
      [{ name: "Toast", quantity: { value: "1" }, unitPrice: { value: "5", commodity: "fixed" } }],
    ],
    [
      "a total",
      "- Toast  = 5 fixed",
      ["breakdown.commodity-mismatch"],
      [{ name: "Toast", total: { value: "5", commodity: "fixed" } }],
    ],
  ])("does not check a keyword in a breakdown line's %s", (_, line, expected, breakdown) => {
    const h = ledger(posting("5 NTD", `\n        ${line}`));
    expect(codes(h)).toEqual(expected);
    expect(descriptions(h.transactions)).toEqual(["x", "Next"]);
    expect(query(h).accounts("Expenses:Food").postings()[0]?.breakdown).toEqual(breakdown);
  });
  it.each(["(5 - - 3) NTD", "(5 -- 3) NTD", "(5--3) NTD"])(
    "does not read a minus sign in an expression as a keyword: %s",
    (amount) => {
      const h = ledger(posting(amount).replace("-5 NTD", "-8 NTD"));
      expect(check(h)).toEqual([]);
      expect(balanceOf(h, "Expenses:Food", "2026-10-12")).toBe("8");
    },
  );
});

describe("hierarchical commodity codes", () => {
  const posting = (amount: string) =>
    `2026-10-12 * "x"\n    Assets:Broker  ${amount}\n    Assets:Cash  -5 NTD\n`;
  it.each([
    [
      "segments after the first starting with a digit",
      "commodity TWSE:0050\ncommodity TWSE:00878\n",
    ],
    ["several segments with dots and dashes", "commodity TWSE:0050:a-1.b\n"],
    ["a code with segments in an amount", posting("5 TWSE:0050")],
    ["a code with segments joined to its number", posting("5TWSE:0050")],
    [
      "a code with segments as a primary commodity",
      "account Assets:Broker\n    primary TWSE:0050\n",
    ],
  ])("accepts %s", (_, text) => {
    expect(parse("main.hueke", text).diagnostics).toEqual([]);
  });
  it.each([
    ["a first segment starting with a digit", "commodity 0050\n"],
    ["a first segment starting with a digit before a segment", "commodity 0050:TWSE\n"],
    ["an empty segment", "commodity TWSE::0050\n"],
    ["an empty last segment", "commodity TWSE:\n"],
    ["an empty first segment", "commodity :0050\n"],
    ["a segment with a symbol", "commodity TWSE:00$0\n"],
  ])("rejects %s", (_, text) => {
    const h = ledger(text);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.commodities.some((c) => c.id.includes("0050") || c.id.startsWith("TWSE"))).toBe(false);
  });
  it.each(["TWSE:fixed", "fee:x", "TWSE:item:x"])(
    "rejects a keyword as any segment of a declared code: %s",
    (code) => {
      const h = ledger(`commodity ${code}\n`);
      expect(codes(h)).toEqual(["parse.syntax"]);
      expect(h.commodities.some((c) => c.id === code)).toBe(false);
    },
  );
  it("rejects a keyword segment in an amount, and the transaction is not loaded", () => {
    const h = ledger(posting("5 TWSE:fixed"));
    expect(check(h).map((d) => [d.code, d.message])).toEqual([
      [
        "parse.syntax",
        `"fixed" is a keyword and cannot be a commodity code or alias${notLoaded("transaction")}`,
      ],
    ]);
    expect(h.transactions).toEqual([]);
  });
  it.each([
    ["fixed", "a posting's first segment", posting("10 fixed:X")],
    ["rate", "a posting's middle segment", posting("10 TW:rate:X")],
    ["rate", "a price", posting("5 NTD @ 5 TW:rate:X")],
  ])("rejects keyword %s in %s, and the transaction is not loaded", (word, _, text) => {
    const h = ledger(text);
    expect(check(h).map((d) => [d.code, d.message])).toEqual([
      [
        "parse.syntax",
        `"${word}" is a keyword and cannot be a commodity code or alias${notLoaded("transaction")}`,
      ],
    ]);
    expect(h.transactions).toEqual([]);
  });
  it("rejects a keyword segment in a Balance amount, and the Balance is not loaded", () => {
    const h = ledger("2026-10-14 balance Assets:Broker 10 TW:rate:X\n");
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.balances).toEqual([]);
  });
  it("accepts a segment that only contains a keyword", () => {
    const h = ledger(posting("10 TWSE:fixed-income"));
    expect(codes(h).filter((c) => c.startsWith("parse."))).toEqual([]);
    expect(descriptions(h.transactions)).toEqual(["x"]);
  });
});

describe("commodity display names and formats", () => {
  it("reads display-name and format", () => {
    const h = ledger(
      "commodity TWSE\n    display-name  Taiwan  Stock Exchange  ; a market\n    format {name}: {amount} ({code}, {leaf}) {name}\n",
    );
    expect(codes(h)).toEqual([]);
    expect(h.commodities.find((c) => c.id === "TWSE")).toMatchObject({
      displayName: "Taiwan  Stock Exchange",
      format: "{name}: {amount} ({code}, {leaf}) {name}",
    });
  });
  it("reads a quoted format, keeping its spaces", () => {
    const h = ledger('commodity TWSE\n    format "  {amount} ; shares "\n');
    expect(codes(h)).toEqual([]);
    expect(h.commodities.find((c) => c.id === "TWSE")?.format).toBe("  {amount} ; shares ");
  });
  it.each([
    [""],
    ["{amount} {}"],
    ["{ amount }"],
    ["{Amount}"],
    ["{amount"],
    ["amount}"],
    ["{ {amount}"],
    ["{{amount}}"],
    ['"{amount} {code"'],
  ])("rejects format %j, and the declaration is not loaded", (template) => {
    const h = ledger(`commodity TWSE\n    precision 0\n    format ${template}\n`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.commodities.some((c) => c.id === "TWSE")).toBe(false);
  });
  it("rejects display-name without text on a commodity", () => {
    const h = ledger("commodity TWSE\n    display-name\n");
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(h.commodities.some((c) => c.id === "TWSE")).toBe(false);
  });
  it.each(["display-name Taiwan Stock Exchange", "format {amount} shares"])(
    "rejects %s written twice",
    (line) => {
      const h = ledger(`commodity TWSE\n    ${line}\n    ${line}\n`);
      expect(codes(h)).toEqual(["parse.duplicate-property"]);
      expect(h.commodities.some((c) => c.id === "TWSE")).toBe(false);
    },
  );
  it("format is taken only by a commodity", () => {
    expect(codes(ledger("account Assets:Broker\n    format {amount}\n"))).toEqual([
      "parse.unexpected-property",
    ]);
    expect(codes(ledger("entity NAT\n    format {amount}\n"))).toEqual([
      "parse.unexpected-property",
    ]);
  });
  it("format is a keyword and cannot be a commodity code", () => {
    expect(codes(ledger("commodity format\n"))).toEqual(["parse.syntax"]);
  });
});

describe("strings", () => {
  it("are unterminated with a backslash before any other character", () => {
    const h = ledger('2026-10-12 "C:\\path"\n    Expenses:Food  1 NTD\n    Assets:Cash\n');
    expect(codes(h)).toEqual(["parse.unterminated-string"]);
    expect(h.transactions).toEqual([]);
  });
});

describe("account roots", () => {
  it("names every type in the error", () => {
    const [d] = parse("main.hueke", "account-root Bank\n").diagnostics;
    expect(d?.code).toBe("parse.syntax");
    for (const type of ["asset", "liability", "equity", "income", "expense", "shared"])
      expect(d?.message).toContain(type);
  });
});

describe("splits", () => {
  it("reads the examples into split and paid-by lines", () => {
    const data = parse(
      "main.hueke",
      `2026-10-13 * "Dinner"
    Expenses:Food   1200 NTD
        split @AMY @BOB -> Assets:Receivable:dinner-1013
    Assets:Cash    -1200 NTD

2026-10-12 * "Lunch, AMY paid"
    Expenses:Food   180 NTD
        paid-by @AMY -> Liabilities:Payable:lunch-1012
`,
    );
    expect(data.diagnostics).toEqual([]);
    const lines = data.items.flatMap((i) =>
      i.kind === "transaction" ? i.postings.flatMap((p) => p.lines) : [],
    );
    expect(lines).toMatchObject([
      {
        kind: "split",
        members: [
          { who: "AMY", times: false },
          { who: "BOB", times: false },
        ],
        into: "Assets:Receivable:dinner-1013",
      },
      { kind: "paid-by", entity: "AMY", into: "Liabilities:Payable:lunch-1012" },
    ]);
    expect(lines[0]).not.toHaveProperty("table");
    expect(lines[0]).not.toHaveProperty("paidBy");
  });
  const dinner = (split: string) =>
    `2026-10-13 * "Dinner"\n    Expenses:Food  1200 NTD\n        ${split}\n    Assets:Cash\n`;
  it.each([
    ["an amount", "@AMY 500 NTD", { weight: "500 NTD", times: false }],
    ["an amount joined to its commodity", "@AMY 500NTD", { weight: "500NTD", times: false }],
    ["an expression", "@AMY (1000 / 3) NTD", { weight: "(1000 / 3) NTD", times: false }],
    ["an alias before the number", "@AMY NT$500", { weight: "NT$500", times: false }],
    ["an alias apart from the number", "@AMY NT$ 500", { weight: "NT$ 500", times: false }],
    ["a ratio", "@AMY *2", { weight: "2", times: true }],
    ["a ratio with spaces and ×", "@AMY × 2", { weight: "2", times: true }],
  ])("read %s of a member", (_, member, expected) => {
    const data = parse("main.hueke", dinner(`split ${member} @BOB`));
    expect(data.diagnostics).toEqual([]);
    const [item] = data.items;
    expect(item?.kind === "transaction" && item.postings[0]?.lines).toMatchObject([
      {
        kind: "split",
        members: [
          { who: "AMY", ...expected },
          { who: "BOB", times: false },
        ],
      },
    ]);
  });
  it.each(["@AMY 500", "@AMY 500 @BOB", "@BOB @AMY 1,000.5", "@AMY (100 + 50)", "self 500 @AMY"])(
    "reject a member's number alone, and the transaction is not loaded: %s",
    (members) => {
      const h = ledger(
        `${dinner(`split ${members}`)}\n2026-10-14 * "Next"\n    Expenses:Food  7 NTD\n    Assets:Cash\n`,
      );
      expect(codes(h)).toEqual(["parse.syntax"]);
      expect(lineOf(h, check(h)[0])).toBe(`split ${members}`);
      expect(descriptions(h.transactions)).toEqual(["Next"]);
    },
  );
});

describe("group ledgers and shared accounts", () => {
  const SHARED_ACCOUNT = "account-root Shared shared\naccount Shared:trip\n";
  it("reads a module declaration and its shares", () => {
    const data = parse(
      "trip.hueke",
      'module shared "Tokyo trip"\n    share @AMY 1\n    share @BOB 0.5\n',
    );
    expect(data.diagnostics).toEqual([]);
    expect(data.items[0]).toMatchObject({
      kind: "module",
      args: ["shared"],
      description: "Tokyo trip",
      lines: [
        { kind: "property", key: "share", value: "@AMY 1" },
        { kind: "property", key: "share", value: "@BOB 0.5" },
      ],
    });
  });
  it("reads a module declaration without a description", () => {
    const data = parse("trip.hueke", "module shared\n    share @AMY 1\n");
    expect(data.diagnostics).toEqual([]);
    expect(data.items[0]).toMatchObject({ kind: "module", args: ["shared"] });
    expect(data.items[0]).not.toHaveProperty("description");
  });
  it.each([
    ["another kind", "module private\n"],
    ["a module with a name", 'module shared tokyo-trip "Tokyo trip"\n'],
    ["a module with a name and no description", "module shared trip\n"],
    ["a module with something after the description", 'module shared "Tokyo trip" trip\n'],
    ["share self", "module shared\n    share self 1\n"],
    ["share without a ratio", "module shared\n    share @AMY\n"],
    ["a negative ratio", "module shared\n    share @AMY -1\n"],
    ["a member twice", "module shared\n    share @AMY 1\n    share @AMY 2\n"],
    ["source without as", `${SHARED_ACCOUNT}    source trip.hueke\n`],
    ["source with as and no name", `${SHARED_ACCOUNT}    source trip.hueke as\n`],
    ["source with as ^ and no name", `${SHARED_ACCOUNT}    source trip.hueke as ^\n`],
    ["source with ^ apart from the name", `${SHARED_ACCOUNT}    source trip.hueke as ^ tokyo\n`],
    [
      "source with as ^ and a name that is not an anchor",
      `${SHARED_ACCOUNT}    source trip.hueke as ^a:b\n`,
    ],
    [
      "source with something else after the path",
      `${SHARED_ACCOUNT}    source trip.hueke for tokyo\n`,
    ],
    ["source with a name that is not an anchor", `${SHARED_ACCOUNT}    source trip.hueke as a:b\n`],
    ["self without @", `${SHARED_ACCOUNT}    self AMY\n`],
    ["self with two entities", `${SHARED_ACCOUNT}    self @AMY @BOB\n`],
    ["map without ->", `${SHARED_ACCOUNT}    map Pay Assets:Cash\n`],
    ["map from an entity to an account", `${SHARED_ACCOUNT}    map @AMY -> Assets:Cash\n`],
    ["map from an account with a bracket", `${SHARED_ACCOUNT}    map Pay[x] -> Assets:Cash\n`],
    [
      "map commodity with a code that is not one",
      `${SHARED_ACCOUNT}    map commodity 1NTD -> NTD\n`,
    ],
  ])("rejects %s", (_, text) => {
    expect(parse("main.hueke", text).diagnostics.map((d) => d.code)).toEqual(["parse.syntax"]);
  });
  it.each([
    ["a path", "source trips/tokyo.hueke as tokyo", { path: "trips/tokyo.hueke", as: "tokyo" }],
    [
      "a name taking a primary tag",
      "source trips/tokyo.hueke as ^tokyo",
      { path: "trips/tokyo.hueke", as: "tokyo", primary: true },
    ],
    [
      "a quoted path",
      'source "trips/tokyo trip.hueke" as tokyo',
      { path: "trips/tokyo trip.hueke", as: "tokyo" },
    ],
  ])("reads source with %s", (_, line, expected) => {
    const h = ledger(`${SHARED_ACCOUNT}    ${line}\n    self @AMY\n`, {
      prelude: "option timezone UTC",
    });
    const shared = h.accounts.find((a) => a.id === "Shared:trip")?.shared;
    expect(shared).toMatchObject({ source: expected.path, as: expected.as });
    if ("primary" in expected) expect(shared?.primary).toBe(true);
    else expect(shared).not.toHaveProperty("primary");
  });
  it("accepts every kind of map, repeated", () => {
    const data = parse(
      "main.hueke",
      `${SHARED_ACCOUNT}    map Pay -> Assets:Cash\n    map Food -> Expenses:Food\n    map @AMY -> @AMY_CHEN\n    map commodity TWD -> NTD\n`,
    );
    expect(data.diagnostics).toEqual([]);
  });
});
