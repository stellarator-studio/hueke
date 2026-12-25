// docs/core/metadata.md
import { describe, expect, it } from "vitest";
import { check, position, query } from "../../srcs/index.js";
import type { Hueke, Transaction } from "../../srcs/index.js";
import { balanceOf, codes, diagnostics, ledger, modules } from "./ledger.js";

const DECLARED = `metadata invoice_date
    display-name Invoice date
    type date
metadata channel
    type choice
    choice ATM
    choice Online banking
`;
const EXAMPLE = `${DECLARED}
2026-10-12 * "Lunch"
    ;; invoice_date: 2026-10-13
    ;; channel: ATM
    ;; document: receipts/1012.pdf
    Expenses:Food     180 NTD
    Assets:Cash      -180 NTD
`;

/** Where each invalid value is reported: the module, when not the main one, and the line, trimmed. */
const invalid = (h: Hueke): string[] =>
  diagnostics(h, "metadata.invalid-value").map((d) => {
    const source = d.source ?? "";
    const data = h.data.get(source);
    if (!data || !d.span) return "nowhere";
    const line = data.text.split("\n")[position(data, d.span.start).line - 1]?.trim() ?? "";
    return source === "main.hueke" ? line : `${source}: ${line}`;
  });

/** A transaction with metadata lines of its own. */
const noted = (...notes: readonly string[]): string =>
  `2026-10-12 * "Lunch"\n${notes.map((n) => `    ;; ${n}\n`).join("")}    Expenses:Food  180 NTD\n    Assets:Cash  -180 NTD\n`;

const keyNames = (h: Hueke): string[] => h.metadataKeys.map((k) => k.key);
const find = (h: Hueke, id: string): Transaction | undefined =>
  h.transactions.find((t) => t.id === id);

describe("the example", () => {
  it("has no diagnostics, and lists the built-in key, then the declared ones", () => {
    const h = ledger(EXAMPLE);
    expect(codes(h, true)).toEqual([]);
    const span = expect.anything() as unknown;
    // Strictly equal: a field that does not apply is left out, not undefined.
    expect(h.metadataKeys).toStrictEqual([
      { key: "document", type: "file", meta: {} },
      { key: "invoice_date", span, type: "date", displayName: "Invoice date", meta: {} },
      { key: "channel", span, type: "choice", choices: ["ATM", "Online banking"], meta: {} },
    ]);
    expect(h.transactions[0]?.meta).toEqual({
      invoice_date: "2026-10-13",
      channel: "ATM",
      document: "receipts/1012.pdf",
    });
  });
  it.each([
    [";; invoice_date: 2026-10-13", ";; invoice_date: not issued yet"],
    [";; channel: ATM", ";; channel: atm"],
    [";; document: receipts/1012.pdf", ";; document: receipts/"],
  ])("with %s changed to %s, warns on that line and keeps the value", (before, after) => {
    const h = ledger(EXAMPLE.replace(before, after));
    expect(check(h).map((d) => [d.code, d.severity])).toEqual([
      ["metadata.invalid-value", "warning"],
    ]);
    expect(invalid(h)).toEqual([after]);
    const [, key = "", value] = /^;; (\w+): (.*)$/.exec(after) ?? [];
    expect(h.transactions[0]?.meta[key]).toBe(value);
    expect(balanceOf(h, "Assets:Cash", "2026-10-12")).toBe("-180");
  });
});

describe("values of each type", () => {
  const typed = (type: string, value: string, options = ""): Hueke =>
    ledger(`${options}metadata k\n    type ${type}\n${noted(`k: ${value}`)}`);

  it.each([
    ["date", "2026-10-13"],
    ["date", "2026-10"],
    ["date", "2026-Q4"],
    ["date", "2026-10-13T09:30"],
    ["date", "2026-10-13T09:30[Asia/Tokyo]"],
    ["date", "2026-10-13..2026-10-15"],
    ["date", "9999-12-31"],
    ["number", "1,500.25"],
    ["number", "-1500"],
    ["number", "(1000/3)"],
    ["file", "receipts/1012.pdf"],
    ["file", "./my receipts/1012.pdf"],
    ["file", "/receipts/1012.pdf"],
    ["file", "http://example.com/1012"],
    ["file", "https://example.com/1012"],
    ["url", "http://example.com"],
    ["url", "https://example.com/a?b=1#c"],
    ["choice\n    choice Online banking", "Online banking"],
  ])("%s takes %s", (type, value) => {
    const h = typed(type, value);
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.meta).toEqual({ k: value });
  });

  it.each([
    ["date", "2026-13"],
    ["date", "2026-02-30"],
    ["date", "10/13/2026"],
    ["date", "2026-10-13 09:30"],
    ["date", "2026-10-13T09:30:15"],
    ["date", "2026-10-13T09:30[Asia/Nowhere]"],
    ["number", "1500 NTD"],
    ["number", "15,00"],
    ["number", "+5"],
    ["number", "(1/0)"],
    ["number", "many"],
    ["file", "receipts/.."],
    ["file", "../1012.pdf"],
    ["file", "file:///receipts/1012.pdf"],
    ["file", "C:/receipts/1012.pdf"],
    ["file", "https://example.com/my receipt"],
    ["url", "example.com"],
    ["url", "ftp://example.com"],
    ["url", "https://"],
    ["url", "https://example.com/my receipt"],
    ["choice\n    choice Online banking", "Online"],
    ["choice\n    choice Online banking", "Online  banking"],
  ])("%s does not take %s", (type, value) => {
    const h = typed(type, value);
    expect(codes(h)).toEqual(["metadata.invalid-value"]);
    expect(h.transactions[0]?.meta).toEqual({ k: value });
  });

  it.each(["date", "number", "file", "url", "choice\n    choice ATM"])(
    "%s takes an empty value",
    (type) => {
      const h = typed(type, "");
      expect(codes(h)).toEqual([]);
      expect(h.transactions[0]?.meta).toEqual({ k: "" });
    },
  );

  it.each([
    ["1.500,25", []],
    ["1,500.25", ["metadata.invalid-value"]],
  ])("reads the number %s in the ledger's marks", (value, expected) => {
    expect(codes(typed("number", value, "option decimal-mark ,\n"))).toEqual(expected);
  });

  it.each([
    ["2026-03-08T02:30", ["metadata.invalid-value"]],
    ["2026-03-08T02:30[Asia/Taipei]", []],
  ])(
    "reads the time %s in the ledger's time zone, where 02:30 does not exist",
    (value, expected) => {
      const text = `option timezone America/New_York\nmetadata k\n    type date\n${noted(`k: ${value}`)}`;
      expect(codes(ledger(text, { prelude: "" }))).toEqual(expected);
    },
  );

  it("reads a file from the folder of the module that writes it", () => {
    const h = modules({
      "main.hueke": `include 2026/10.hueke\n${noted("document: ../1012.pdf")}`,
      "2026/10.hueke": noted("document: ../1012.pdf", "document: ../../1012.pdf"),
    });
    expect(invalid(h).sort()).toEqual([
      "2026/10.hueke: ;; document: ../../1012.pdf",
      ";; document: ../1012.pdf",
    ]);
  });
});

describe("where a value is checked", () => {
  const KEY = "metadata n\n    type number\n";

  it.each([
    [
      "a transaction and its postings",
      `2026-10-12 * "Lunch"  ;; n: a
    ;; n: b
    Expenses:Food  180 NTD  ;; n: c
        ;; n: d
    Assets:Cash  -180 NTD
`,
      ['2026-10-12 * "Lunch"  ;; n: a', ";; n: b", "Expenses:Food  180 NTD  ;; n: c", ";; n: d"],
    ],
    [
      "a Balance",
      "2026-10-12 balance Assets:Cash 0 NTD  ;; n: a\n    ;; n: b\n",
      ["2026-10-12 balance Assets:Cash 0 NTD  ;; n: a", ";; n: b"],
    ],
    [
      "a price record",
      "2026-10-12 price USD 32 NTD  ;; n: a\n    ;; n: b\n",
      ["2026-10-12 price USD 32 NTD  ;; n: a", ";; n: b"],
    ],
    [
      "a declaration and its properties",
      "entity NAT  ;; n: a\n    display-name Nat  ;; n: b\n    ;; n: c\n",
      ["entity NAT  ;; n: a", "display-name Nat  ;; n: b", ";; n: c"],
    ],
    ["the declaration of a key", "metadata note\n    ;; n: a\n", [";; n: a"]],
    [
      "option and account-root lines, which take none",
      "option week-start sunday  ;; n: a\naccount-root Wallet asset  ;; n: b\n",
      [],
    ],
  ])("in %s, on the line that writes it", (_, text, expected) => {
    const h = ledger(`${KEY}\n${text}`);
    expect(codes(h)).toEqual(expected.map(() => "metadata.invalid-value"));
    expect(invalid(h)).toEqual(expected);
  });

  it("with the record's span at the end of its first line, and the line's below it", () => {
    const lunch = noted("n: b").replace('"Lunch"', '"Lunch"  ;; n: a').trimEnd();
    const h = ledger(`${KEY}\n${lunch}\n`);
    const text = h.data.get("main.hueke")?.text;
    const spans = diagnostics(h, "metadata.invalid-value").map((d) =>
      text?.slice(d.span?.start, d.span?.end),
    );
    expect(spans).toEqual([lunch, ";; n: b"]);
  });

  it("under statement, whose lines give their metadata to the account", () => {
    const h = ledger(`${KEY}metadata m
    type number

account Liabilities:Card %card
    statement
        from 2026-01-05  ;; n: a
        every 1 month  ;; m: b
`);
    expect(codes(h)).toEqual(Array(2).fill("metadata.invalid-value"));
    expect(invalid(h)).toEqual(["from 2026-01-05  ;; n: a", "every 1 month  ;; m: b"]);
    expect(h.accounts.find((a) => a.id === "Liabilities:Card")?.meta).toEqual({ n: "a", m: "b" });
  });

  it("in a declaration that repeats an earlier one", () => {
    const h = ledger(`${KEY}\nentity NAT\nentity NAT\n    ;; n: a\n`);
    expect(codes(h).sort()).toEqual(["declaration.duplicate", "metadata.invalid-value"]);
    expect(invalid(h)).toEqual([";; n: a"]);
  });

  it.each([
    ["through a shared account", "main.hueke"],
    ["as the root", "trip.hueke"],
  ])("on the module declaration of a group ledger read %s", (_, root) => {
    const h = modules(
      {
        "main.hueke": `option timezone Asia/Taipei
account-root Shared shared
account Shared:trip
    source trip.hueke as trip
    self @NAT
`,
        "trip.hueke": `module shared "Trip"  ;; n: a
    share @NAT 1  ;; n: b
    ;; n: c
option timezone Asia/Taipei
${KEY}`,
      },
      root,
    );
    expect(codes(h)).toEqual(Array(3).fill("metadata.invalid-value"));
    expect(invalid(h)).toEqual([
      'trip.hueke: module shared "Trip"  ;; n: a',
      "trip.hueke: share @NAT 1  ;; n: b",
      "trip.hueke: ;; n: c",
    ]);
  });

  it("also when a later one of the same key replaces it", () => {
    const h = ledger(`${KEY}\n${noted("n: a", "n: 5")}`);
    expect(invalid(h)).toEqual([";; n: a"]);
    expect(h.transactions[0]?.meta).toEqual({ n: "5" });
  });

  it("once in a schedule, though its periods take the value", () => {
    const h = ledger(
      `${KEY}
schedule %rent "Rent"
    from 2026-09-05
    every 1 month
    Expenses:Housing  15000 NTD  ;; n: a
    Bank:Checking    -15000 NTD

2026-10-05 * %rent/2026-10
`,
      { now: "2026-11-30" },
    );
    expect(codes(h)).toEqual(["metadata.invalid-value"]);
    expect(invalid(h)).toEqual(["Expenses:Housing  15000 NTD  ;; n: a"]);
    for (const id of ["rent/2026-09", "rent/2026-10", "rent/2026-11"])
      expect(find(h, id)?.postings[0]?.meta).toEqual({ n: "a" });
  });
});

describe("keys without a type", () => {
  it.each([
    ["not declared", ""],
    ["not declared, in strict mode", "option strict account, commodity, entity\n"],
    ["declared without a type", "metadata memo\n"],
  ])("take any text: %s", (_, text) => {
    const h = ledger(`${text}account Expenses:Food\n${noted("memo: 1 https://x ../ 2026-13")}`);
    expect(codes(h)).toEqual([]);
    expect(h.transactions[0]?.meta).toEqual({ memo: "1 https://x ../ 2026-13" });
  });
});

describe("declarations of keys", () => {
  it("keep the display name and the metadata, and leave out what is not written", () => {
    const h = ledger(
      "metadata memo\nmetadata phone\n    display-name Phone number\n    ;; note: with area code\n",
    );
    expect(codes(h)).toEqual([]);
    const span = expect.anything() as unknown;
    expect(h.metadataKeys.slice(1)).toStrictEqual([
      { key: "memo", span, meta: {} },
      { key: "phone", span, displayName: "Phone number", meta: { note: "with area code" } },
    ]);
  });

  it.each([
    ["without a type, which stays file", "", "file", [";; document: receipts/"]],
    [
      "with a type of its own",
      "    type choice\n    choice receipts/\n",
      "choice",
      [";; document: 1012.pdf"],
    ],
  ])("may declare document again %s, in its place in the list", (_, line, type, expected) => {
    const h = ledger(
      `metadata memo\nmetadata document\n    display-name Receipt\n${line}${noted("document: receipts/", "document: 1012.pdf")}`,
    );
    expect(codes(h)).toEqual(["metadata.invalid-value"]);
    expect(invalid(h)).toEqual(expected);
    expect(keyNames(h)).toEqual(["document", "memo"]);
    expect(h.metadataKeys[0]).toMatchObject({ type, displayName: "Receipt" });
    expect(h.metadataKeys[0]?.span).toBeDefined();
  });

  it("written twice are declaration.duplicate on the second, and the first is used", () => {
    const h = ledger(`${EXAMPLE}\nmetadata channel\n    type number\n`);
    expect(codes(h)).toEqual(["declaration.duplicate"]);
    const [d] = diagnostics(h, "declaration.duplicate");
    const text = h.data.get("main.hueke")?.text ?? "";
    expect(d?.span?.start).toBe(text.lastIndexOf("metadata channel"));
    const first = text.slice(0, text.indexOf("metadata channel")).split("\n").length;
    expect(d?.message).toContain(`main.hueke:${String(first)}`);
    expect(keyNames(h)).toEqual(["document", "invoice_date", "channel"]);
    expect(h.metadataKeys[2]?.type).toBe("choice");
  });

  it("take effect only in the root module, whose keys hold in every module", () => {
    const h = modules({
      "main.hueke": "option timezone Asia/Taipei\ninclude a.hueke\nmetadata n\n    type number\n",
      "a.hueke": `metadata n\n    type url\n    ;; n: x\nmetadata m\n    type number\n${noted("n: y", "m: z")}`,
    });
    expect(codes(h).sort()).toEqual([
      "metadata.invalid-value",
      "module.ignored-declaration",
      "module.ignored-declaration",
    ]);
    expect(invalid(h)).toEqual(["a.hueke: ;; n: y"]);
    expect(h.metadataKeys.map((k) => [k.key, k.type])).toEqual([
      ["document", "file"],
      ["n", "number"],
    ]);
  });

  it("of a group ledger hold for its own records only", () => {
    const h = modules({
      "main.hueke": `option timezone Asia/Taipei
commodity NTD
    precision 0
account-root Shared shared
metadata mine
    type number
account Shared:trip
    source trip.hueke as trip
    self @NAT
    map Expenses -> Expenses:Travel
    map Pay:Cash -> Assets:Cash

${noted("mine: a", "theirs: b")}`,
      "trip.hueke": `module shared "Trip"
    share @NAT 1
    share @AMY 1
option timezone Asia/Taipei
commodity NTD
    precision 0
account-root Pay asset
metadata theirs
    type number

2026-10-18 * %hotel "Hotel"
    ;; mine: c
    ;; theirs: d
    Expenses:Lodging  1000 NTD  ;; theirs: e
    Pay:Cash         -1000 NTD @NAT
`,
    });
    expect(codes(h)).toEqual(Array(3).fill("metadata.invalid-value"));
    // Once each, though the converted transaction has the values as well.
    expect(invalid(h).sort()).toEqual([
      ";; mine: a",
      "trip.hueke: ;; theirs: d",
      "trip.hueke: Expenses:Lodging  1000 NTD  ;; theirs: e",
    ]);
    const hotel = find(h, "shared:trip:hotel");
    expect(hotel?.meta).toEqual({ mine: "c", theirs: "d" });
    expect(hotel?.postings[0]?.meta).toEqual({ theirs: "e" });
    expect(keyNames(h)).toEqual(["document", "mine"]);
  });
});

describe("declarations that cannot be read", () => {
  it.each([
    ["a type that does not exist", "metadata k\n    type boolean\n"],
    ["a type without a value", "metadata k\n    type\n"],
    ["type choice without a choice", "metadata k\n    type choice\n"],
    ["a choice without a type", "metadata k\n    choice ATM\n"],
    ["a choice with another type", "metadata k\n    choice ATM\n    type number\n"],
    ["a choice without a text", "metadata k\n    type choice\n    choice\n"],
    [
      "a choice written twice",
      "metadata k\n    type choice\n    choice ATM\n    choice Bank\n    choice ATM\n",
    ],
    ["a display name without a text", "metadata k\n    display-name\n"],
    ["no key", "metadata\n"],
    ["two keys", "metadata k l\n"],
    ["a key that starts with a digit", "metadata 1k\n"],
    ["a key with a dot", "metadata k.l\n"],
  ])("are parse.syntax and not loaded: %s", (_, text) => {
    const h = ledger(`${text}\n${noted("k: any text")}`);
    expect(codes(h)).toEqual(["parse.syntax"]);
    expect(keyNames(h)).toEqual(["document"]);
    expect(query(h).postings()).toHaveLength(2);
  });
  it.each([
    ["type number", "parse.duplicate-property"],
    ["display-name K", "parse.duplicate-property"],
    ["precision 0", "parse.unexpected-property"],
  ])("are not loaded with %s after the same properties: %s", (line, code) => {
    const h = ledger(`metadata k\n    type number\n    display-name K\n    ${line}\n`);
    expect(codes(h)).toEqual([code]);
    expect(keyNames(h)).toEqual(["document"]);
  });
});
