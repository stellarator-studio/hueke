// docs/dsl/formatting.md
import { describe, expect, it } from "vitest";
import {
  parse,
  serialize,
  type Hueke,
  type ItemData,
  type PriceRecord,
  type TransactionData,
} from "../../srcs/index.js";
import { ledger, modules, SHARED } from "./ledger.js";

const PRELUDE = SHARED.replace(
  "commodity NTD\n    precision 0\n",
  "commodity NTD\n    precision 0\n    alias NT$ prefix\n",
);

/** Each record of `text`, serialized with the ledger it loads into. */
function canonical(text: string, prelude = PRELUDE): string[] {
  const h = ledger(text, { prelude });
  return records(h, text).map((r) => serialize(h, r));
}

/** The records of `text` alone, without the prelude. */
function records(h: Hueke, text: string): ItemData[] {
  const own = parse("own.hueke", text).items.length;
  return h.data.get("main.hueke")?.items.slice(-own) ?? [];
}

/** The derived model without source positions and Raw records. */
function meaning(h: Hueke): unknown {
  return JSON.parse(
    JSON.stringify({ t: h.transactions, b: h.balances }, (k, v: unknown) =>
      k === "span" || k === "origin" || k === "source" ? undefined : v,
    ),
  );
}

describe("serialization", () => {
  const BREAKFAST = `2026-10-12   *   "Breakfast"    @person:xx_breakfast  #tag:food
  Expenses:Food 1200 NTD   ;; receipt: 42
      -   Bubble tea  3cups*40
  Assets:Cash   -NT$1200
`;
  const FORMATTED = `2026-10-12 * "Breakfast" @xx_breakfast #food
    Expenses:Food  1,200 NTD  ;; receipt: 42
        - Bubble tea  3 cups * 40
    Assets:Cash   -1,200 NTD
`;

  it("writes the canonical form", () => {
    expect(canonical(BREAKFAST)).toEqual([FORMATTED]);
  });
  it("is a fixed point", () => {
    expect(canonical(FORMATTED)).toEqual([FORMATTED]);
  });
  it("keeps the meaning", () => {
    expect(meaning(ledger(FORMATTED, { prelude: PRELUDE }))).toEqual(
      meaning(ledger(BREAKFAST, { prelude: PRELUDE })),
    );
  });

  it("keeps comments and metadata in place", () => {
    const text = `2026-10-12 "Lunch"  ; paid in cash
;; receipt: 7
; before the postings
Expenses:Food  180 NTD
; under the food
    Assets:Cash
        ;; drawer: 2
`;
    expect(canonical(text)).toEqual([
      `2026-10-12 "Lunch"  ; paid in cash
    ;; receipt: 7
    ; before the postings
    Expenses:Food  180 NTD
        ; under the food
    Assets:Cash
        ;; drawer: 2
`,
    ]);
  });

  it.each([
    ["1500.50 USD", "1,500.50 USD"],
    ["-1234567 NTD", "-1,234,567 NTD"],
    ["0.125 USD", "0.125 USD"],
    ["NT$ 1200", "1,200 NTD"],
  ])("writes %s as %s", (written, expected) => {
    const [text] = canonical(`2026-10-12\n    Expenses:Other  ${written}\n    Assets:Cash\n`);
    expect(text?.split("\n")[1]).toBe(`    Expenses:Other  ${expected}`);
  });
  it("uses the ledger's marks", () => {
    const prelude = "option decimal-mark ,\noption group-mark .\n";
    const [text] = canonical(
      `2026-10-12\n    Expenses:Other  1500,25 EUR\n    Assets:Cash  -1.500,25 EUR\n`,
      prelude,
    );
    expect(text).toBe(
      "2026-10-12\n    Expenses:Other  1.500,25 EUR\n    Assets:Cash    -1.500,25 EUR\n",
    );
    const [none] = canonical(
      "2026-10-12\n    Expenses:Other  1500 EUR\n    Assets:Cash\n",
      "option group-mark none\n",
    );
    expect(none).toBe("2026-10-12\n    Expenses:Other  1500 EUR\n    Assets:Cash\n");
  });

  it("writes postings with prices, costs, times, anchors and tags", () => {
    const text = `2026-10-12=2026-11 ! %buy "Shares" @payer:KEN ^tag:trip #trip:t1
    * Assets:Brokerage  -5 AAPL {150 USD}   @   170 USD [2026-10-14]  %sale  #x
    Bank:USDAccount      850 USD
    Income:Gains   -100 USD
`;
    expect(canonical(text)).toEqual([
      `2026-10-12=2026-11 ! %buy "Shares" @payer:KEN ^trip #trip:t1
    * Assets:Brokerage  -5 AAPL {150 USD} @ 170 USD [2026-10-14] %sale #x
    Bank:USDAccount    850 USD
    Income:Gains      -100 USD
`,
    ]);
  });
  it("writes the shared scope of an anchor and a primary tag, and drops tag:", () => {
    const text = `2026-10-12   %shared:trip   "Trip"

2026-10-13 *  "Hotel"  ^shared:trip   #shared:trip
    Expenses:Lodging  8000 NTD
    Assets:Cash

2026-10-14 *  %tag:lunch  "Lunch"  ^tag:food
    Expenses:Food  100 NTD
    Assets:Cash
`;
    expect(canonical(text)).toEqual([
      '2026-10-12 %shared:trip "Trip"\n',
      '2026-10-13 * "Hotel" ^shared:trip #shared:trip\n    Expenses:Lodging  8,000 NTD\n    Assets:Cash\n',
      '2026-10-14 * %lunch "Lunch" ^food\n    Expenses:Food  100 NTD\n    Assets:Cash\n',
    ]);
  });
  it("writes a total price", () => {
    const text = `2026-10-12 * "Shares"\n    Assets:Brokerage   5 AAPL  @@  850 USD\n    Bank:USDAccount\n`;
    expect(canonical(text)).toEqual([
      `2026-10-12 * "Shares"\n    Assets:Brokerage  5 AAPL @@ 850 USD\n    Bank:USDAccount\n`,
    ]);
  });
  it("writes Balances and declarations", () => {
    const text = `option   pad-account   Expenses:ReconcileDiff
account-root  Card   liability
commodity   MILE  ; airline
    precision   2
    alias  mi  suffix
account   Bank:Savings
  primary   NTD
include   "a;b.hueke"
2026-10-25   balance  Bank:Checking   NT$12345   pad 45 NTD  ->  Expenses:ReconcileDiff
  ;; document: "statements/oct;1.pdf"
`;
    expect(canonical(text)).toEqual([
      "option pad-account Expenses:ReconcileDiff\n",
      "account-root Card liability\n",
      "commodity MILE  ; airline\n    precision 2\n    alias mi suffix\n",
      "account Bank:Savings\n    primary NTD\n",
      'include "a;b.hueke"\n',
      '2026-10-25 balance Bank:Checking 12,345 NTD pad 45 NTD -> Expenses:ReconcileDiff\n    ;; document: "statements/oct;1.pdf"\n',
    ]);
  });
  it.each([
    [
      "without quotes when it needs none",
      'option timezone "Asia/Taipei"\n',
      "option timezone Asia/Taipei\n",
    ],
    [
      "with its inner spacing",
      "option pad-account   Expenses:A  B  \n",
      "option pad-account Expenses:A  B\n",
    ],
    [
      "quoted when it holds a ;",
      'option pad-account "Expenses:A;B"\n',
      'option pad-account "Expenses:A;B"\n',
    ],
  ])("writes an option's value %s", (_, text, written) => {
    expect(canonical(text)).toEqual([written]);
    expect(canonical(written)).toEqual([written]);
  });
  it.each([
    ["a path with a space", 'include "a b.hueke"\n', "a b.hueke"],
    ["a path with brackets", 'include "a[1].hueke"\n', "a[1].hueke"],
    ["a plain path", "include 2026/10.hueke\n", "2026/10.hueke"],
    ["a path with parentheses", 'include "a(b).hueke"\n', "a(b).hueke"],
  ])("writes an include of %s that reads back as the same path", (_, text, path) => {
    const written = canonical(text);
    expect(written).toEqual([text]);
    const again = parse("again.hueke", written.join(""));
    expect(again.diagnostics).toEqual([]);
    expect(again.items.map((i) => (i.kind === "include" ? i.args : []))).toEqual([[path]]);
    expect(canonical(written.join(""))).toEqual(written);
  });
  it("quotes an include path with parentheses written without quotes", () => {
    expect(canonical("include a(b).hueke\n")).toEqual(['include "a(b).hueke"\n']);
  });
  it("writes a Balance's accounting time after its effective time", () => {
    expect(canonical("2026-10-25=2026-10   balance  Assets:Cash  NT$500\n")).toEqual([
      "2026-10-25=2026-10 balance Assets:Cash 500 NTD\n",
    ]);
  });
  it("writes times of day as written", () => {
    const text = `2026-10-12T09:30 "Coffee"
    Expenses:Food  90 NTD [2026-10-12T08:15[Asia/Tokyo]]
    Assets:Cash
`;
    expect(canonical(text)).toEqual([text]);
  });
  it("escapes strings", () => {
    expect(canonical('2026-10-12 "say \\"hi\\" \\\\ bye"\n')).toEqual([
      '2026-10-12 "say \\"hi\\" \\\\ bye"\n',
    ]);
  });

  it("writes breakdown figures with single spaces and codes", () => {
    const text = `2026-10-12 * "Breakfast"
    Expenses:Food  200 NTD
        - Bubble tea  3cups*NT$40=NT$120
        - Toast\t=  1200.5 JPY
        - Apples  2kg
        - Two words  2 × 30
        - Napkins
`;
    expect(canonical(text)).toEqual([
      `2026-10-12 * "Breakfast"
    Expenses:Food  200 NTD
        - Bubble tea  3 cups * 40 NTD = 120 NTD
        - Toast  = 1,200.5 JPY
        - Apples  2 kg
        - Two words  2 * 30
        - Napkins
`,
    ]);
  });
  it("quotes a breakdown name only when it must", () => {
    const text = `2026-10-12 * "Dinner"
    Expenses:Food  200 NTD
        - "Rice; large"  = 50
        - "Two  spaces"
        - "\\"Quoted\\" at the start"
        - "Plain name"  = 10
`;
    expect(canonical(text)).toEqual([
      `2026-10-12 * "Dinner"
    Expenses:Food  200 NTD
        - "Rice; large"  = 50
        - "Two  spaces"
        - "\\"Quoted\\" at the start"
        - Plain name  = 10
`,
    ]);
  });
  it("quotes a breakdown name with a leading or trailing space, which reads back the same", () => {
    const text = `2026-10-12 * "Dinner"
    Expenses:Food  200 NTD
        - " Rice"  = 50
        - "Soup "
        - "Tea\tleaves"
`;
    expect(canonical(text)).toEqual([text]);
    const posting = ledger(text, { prelude: PRELUDE }).transactions[0]?.postings[0];
    expect(posting?.breakdown.map((b) => b.name)).toEqual([" Rice", "Soup ", "Tea\tleaves"]);
  });
  it("puts declaration properties in order, comments moving with the line above", () => {
    const text = `commodity NTD
    alias NT$ prefix
    ; spoken as "kuai"
    ;; title: "\\"New Taiwan dollar\\""
    precision 0
`;
    const FORMATTED = `commodity NTD
    precision 0
    alias NT$ prefix
    ; spoken as "kuai"
    ;; title: "\\"New Taiwan dollar\\""
`;
    const h = ledger(text, { prelude: "" });
    const [record] = records(h, text);
    expect(record && serialize(h, record)).toBe(FORMATTED);
    expect(h.commodities.find((c) => c.id === "NTD")?.meta).toEqual({
      title: '"New Taiwan dollar"',
    });
    const again = ledger(FORMATTED, { prelude: "" });
    const [same] = records(again, FORMATTED);
    expect(same && serialize(again, same)).toBe(FORMATTED);
  });
  it("keeps a comment before the first property first", () => {
    expect(
      canonical("commodity MILE\n    ; frequent flyer\n    alias mi suffix\n    item\n"),
    ).toEqual(["commodity MILE\n    ; frequent flyer\n    item\n    alias mi suffix\n"]);
  });
  it("puts Metadata after the properties and keeps repeated properties in written order", () => {
    const text = `commodity MILE
    ;; source: airline
    alias mi suffix
    item
    alias mile suffix  ; long form
`;
    expect(canonical(text)).toEqual([
      `commodity MILE
    item
    alias mi suffix
    alias mile suffix  ; long form
    ;; source: airline
`,
    ]);
    expect(canonical("account Bank:Savings\n    ;; owner: NAT\n    primary NTD\n")).toEqual([
      "account Bank:Savings\n    primary NTD\n    ;; owner: NAT\n",
    ]);
  });
  it("quotes a value that starts with a quote", () => {
    const text = `2026-10-12 "Book"
    ;; title: "\\"Dune\\" by \\\\ Herbert"
    Expenses:Other  300 NTD
    Assets:Cash
`;
    expect(canonical(text)).toEqual([text]);
    const h = ledger(text, { prelude: PRELUDE });
    expect(h.transactions[0]?.meta).toEqual({ title: '"Dune" by \\ Herbert' });
  });

  it("quotes a value with leading or trailing whitespace", () => {
    const text = `2026-10-12 "Book"
    ;; memo: "  padded  "
    Expenses:Other  300 NTD
    Assets:Cash
`;
    expect(canonical(text)).toEqual([text]);
    expect(ledger(text, { prelude: PRELUDE }).transactions[0]?.meta).toEqual({
      memo: "  padded  ",
    });
  });
  it("writes a breakdown figure it cannot read as written, trimmed", () => {
    const text = `2026-10-12 * "Breakfast"
    Expenses:Food  200 NTD
        - Toast  =  15,00 \t
    Assets:Cash
`;
    expect(canonical(text)).toEqual([
      `2026-10-12 * "Breakfast"
    Expenses:Food  200 NTD
        - Toast  =  15,00
    Assets:Cash
`,
    ]);
  });
  it("throws on an edited record it cannot write", () => {
    // Text cannot hold these, so a parsed record is edited the way a platform edits Raw records.
    const text = `2026-10-12 "Lunch"\n    Expenses:Food  180 NTD  ;; receipt: 7\n        - Rice  = 50\n    Assets:Cash\n`;
    const h = ledger(text, { prelude: PRELUDE });
    const [record] = records(h, text);
    if (record?.kind !== "transaction") throw new Error("fixture");
    const [food, cash] = record.postings;
    if (!food || !cash) throw new Error("fixture");
    const withFood = (posting: typeof food): TransactionData => ({
      ...record,
      postings: [posting, cash],
    });
    expect(serialize(h, withFood(food))).toBe(
      `2026-10-12 "Lunch"\n    Expenses:Food  180 NTD  ;; receipt: 7\n        - Rice  = 50\n    Assets:Cash\n`,
    );
    const multiLine = withFood({
      ...food,
      trailer: { kind: "meta", key: "receipt", value: "7\n8" },
    });
    expect(() => serialize(h, multiLine)).toThrow("cannot serialize");
    const noName = withFood({
      ...food,
      lines: food.lines.map((l) => (l.kind === "breakdown" ? { ...l, name: "" } : l)),
    });
    expect(() => serialize(h, noName)).toThrow("cannot serialize");
  });
  it("throws on syntax not supported yet and on values it cannot read", () => {
    const text = `entity NAT
    type person
account Bank:Savings
    primary NTD
    active 2026-01
account Bank:Travel
    allow NTD, JPY
account Bank:Other
    deny USD
2026-10-18 %trip "Trip"
    share self 1
    share @AMY 1
2026-10-18 %dinners "Dinners"
    share @AMY 1
    into Assets:Receivable
rule %withhold-5 "Income tax withheld"
    active 2026-01-01..
    rate 5%
    Expenses:Tax  -amount
2026-10-12
    Expenses:Food  15,00 NTD
    Assets:Cash
`;
    const h = ledger(text, { prelude: PRELUDE });
    const all = records(h, text);
    expect(all).toHaveLength(8);
    const comma = all.pop();
    for (const r of all) expect(() => serialize(h, r)).toThrow("cannot serialize");
    expect(comma).toBeDefined();
    if (comma) expect(() => serialize(h, comma)).toThrow("15,00");
  });
  it("throws on a time the parser would reject", () => {
    const text = `2026-10-12 "Lunch"\n    Expenses:Food  180 NTD\n    Assets:Cash\n`;
    const h = ledger(text, { prelude: PRELUDE });
    const [record] = records(h, text);
    if (record?.kind !== "transaction") throw new Error("fixture");
    expect(() => serialize(h, { ...record, effective: "not a time" })).toThrow("cannot serialize");
    expect(() => serialize(h, { ...record, accounting: "2026-13" })).toThrow("cannot serialize");
    const [food, cash] = record.postings;
    if (!food || !cash) throw new Error("fixture");
    const edited = { ...record, postings: [{ ...food, effective: "2026-10-12T09:30:15" }, cash] };
    expect(() => serialize(h, edited)).toThrow("cannot serialize");
  });
  it("writes splits and paid-by lines", () => {
    const text = `2026-10-13 * "Dinner"
    Expenses:Food   1200 NTD
        split   @AMY  *2  @BOB  500   NTD   ->  Assets:Receivable:dinner-1013
    Expenses:Drinks  300 NTD
        split @AMY * 2 self ×3 paid-by @BOB
    Expenses:Snacks  100 NTD
        split  trip  paid-by  @AMY  ->  Liabilities:Payable:snacks
    Assets:Cash   -1600 NTD
2026-10-12 * "Lunch, AMY paid"
    Expenses:Food   180 NTD
        paid-by   @AMY   ->   Liabilities:Payable:lunch-1012
    Expenses:Other   20 NTD
        paid-by @payer:BOB
`;
    const FORMATTED = [
      `2026-10-13 * "Dinner"
    Expenses:Food  1,200 NTD
        split @AMY *2 @BOB 500 NTD -> Assets:Receivable:dinner-1013
    Expenses:Drinks  300 NTD
        split @AMY *2 self *3 paid-by @BOB
    Expenses:Snacks  100 NTD
        split trip paid-by @AMY -> Liabilities:Payable:snacks
    Assets:Cash   -1,600 NTD
`,
      `2026-10-12 * "Lunch, AMY paid"
    Expenses:Food  180 NTD
        paid-by @AMY -> Liabilities:Payable:lunch-1012
    Expenses:Other  20 NTD
        paid-by @payer:BOB
`,
    ];
    expect(canonical(text)).toEqual(FORMATTED);
    expect(canonical(FORMATTED.join("\n"))).toEqual(FORMATTED);
  });
  it("writes a member's amount as any amount, with its commodity", () => {
    const text = `2026-10-13 * "Dinner"
    Expenses:Food  12000 NTD
        split @AMY NT$1500 @BOB (1000/3)NTD @CAROL NT$ 2,000 self 100NTD
    Assets:Cash   -12000 NTD
`;
    const written = canonical(text);
    expect(written[0]).toContain(
      "        split @AMY 1,500 NTD @BOB (1000/3) NTD @CAROL 2,000 NTD self 100 NTD\n",
    );
    expect(canonical(written.join("\n"))).toEqual(written);
  });
  it("writes the amounts a schedule changes with single spaces and codes", () => {
    const text = `schedule %rent "Rent"
    from 2026-09-05
    every 1 month
    override   2027-01..   posting  Expenses:Housing   NT$16000
    override n9 posting Expenses:Housing (8000 * 2)NTD
    Expenses:Housing  15000 NTD
    Bank:Checking
`;
    const written = canonical(text);
    expect(written).toEqual([
      `schedule %rent "Rent"
    from 2026-09-05
    every 1 month
    override 2027-01.. posting Expenses:Housing 16,000 NTD
    override n9 posting Expenses:Housing (8000 * 2) NTD
    Expenses:Housing  15,000 NTD
    Bank:Checking
`,
    ]);
    expect(canonical(written.join("\n"))).toEqual(written);
  });
  it("writes a group ledger, which reads back the same", () => {
    const group = `module   shared   "Tokyo trip"
  share  @SUBANG  1
  share  @AMY  2

account-root   Pay   asset

2026-10-19 * %dinner "Dinner"
  Expenses:Food   3000 NTD
      split   @SUBANG   @AMY  *2
  Pay:Cash   -3000 NTD @SUBANG
`;
    const FORMATTED = [
      'module shared "Tokyo trip"\n    share @SUBANG 1\n    share @AMY 2\n',
      "account-root Pay asset\n",
      `2026-10-19 * %dinner "Dinner"
    Expenses:Food  3,000 NTD
        split @SUBANG @AMY *2
    Pay:Cash      -3,000 NTD @SUBANG
`,
    ];
    const written = (text: string): string[] => {
      const main = `option timezone Asia/Taipei
commodity NTD
    precision 0
account-root Shared shared
account Shared:trip
    source trip.hueke as trip
    self @SUBANG
    map Expenses -> Expenses:Travel
    map Pay:Cash -> Assets:Cash
`;
      const h = modules({ "main.hueke": main, "trip.hueke": text });
      return (h.data.get("trip.hueke")?.items ?? []).map((r) => serialize(h, r));
    };
    expect(written(group)).toEqual(FORMATTED);
    expect(written(FORMATTED.join("\n"))).toEqual(FORMATTED);
  });
  it("writes a shared account, which reads back the same", () => {
    const text = `account-root  Shared   shared

account Shared:tokyo-trip
    map  Expenses  ->  Expenses:Travel
    self   @SUBANG
    pad-account Expenses:Rounding
    map  @AMY ->  @AMY_CHEN
    source   "trips/tokyo trip.hueke"   as   ^tokyo-trip
    map  commodity  TWD  ->  NTD
    primary NTD
    display-name Tokyo trip

2026-10-21 * "Hotel, paid by card" #shared:tokyo-trip:hotel
    Shared:tokyo-trip  1000 NTD
    Liabilities:Card
`;
    const FORMATTED = [
      "account-root Shared shared\n",
      `account Shared:tokyo-trip
    display-name Tokyo trip
    pad-account Expenses:Rounding
    primary NTD
    source "trips/tokyo trip.hueke" as ^tokyo-trip
    self @SUBANG
    map Expenses -> Expenses:Travel
    map @AMY -> @AMY_CHEN
    map commodity TWD -> NTD
`,
      `2026-10-21 * "Hotel, paid by card" #shared:tokyo-trip:hotel
    Shared:tokyo-trip  1,000 NTD
    Liabilities:Card
`,
    ];
    expect(canonical(text)).toEqual(FORMATTED);
    expect(canonical(FORMATTED.join("\n"))).toEqual(FORMATTED);
    expect(canonical("account Shared:x\n    source trips/tokyo.hueke as x\n")).toEqual([
      "account Shared:x\n    source trips/tokyo.hueke as x\n",
    ]);
    expect(canonical("account Shared:x\n    source a(b).hueke as x\n")).toEqual([
      'account Shared:x\n    source "a(b).hueke" as x\n',
    ]);
  });
  it("writes references in splits, paid-by, self, share and map without the person role", () => {
    const text = `2026-10-13 * "Dinner"
    Expenses:Food  1200 NTD
        split @person:AMY *2 @BOB
    Assets:Cash  -1200 NTD
        paid-by @person:AMY
`;
    expect(canonical(text)).toEqual([
      `2026-10-13 * "Dinner"
    Expenses:Food  1,200 NTD
        split @AMY *2 @BOB
    Assets:Cash   -1,200 NTD
        paid-by @AMY
`,
    ]);
    // The parser rejects a role in these properties, so parsed records are edited as a platform would.
    const declarations = (prelude: string) => {
      const main = `${prelude}account-root Shared shared
account Shared:trip
    source trip.hueke as trip
    self @SUBANG
    map @AMY -> @AMY_CHEN
`;
      const h = modules({
        "main.hueke": main,
        "trip.hueke": 'module shared "Trip"\n    share @AMY 1\n    share @SUBANG 1\n',
      });
      const edit = (record: ItemData | undefined, values: Record<string, string>): ItemData => {
        if (record?.kind !== "account" && record?.kind !== "module") throw new Error("fixture");
        return {
          ...record,
          lines: record.lines.map((l) =>
            l.kind === "property" && values[l.value] ? { ...l, value: values[l.value] ?? "" } : l,
          ),
        };
      };
      const account = h.data.get("main.hueke")?.items.find((r) => r.kind === "account");
      const module = h.data.get("trip.hueke")?.items[0];
      return [
        serialize(
          h,
          edit(account, {
            "@SUBANG": "@person:SUBANG",
            "@AMY -> @AMY_CHEN": "@AMY -> @person:AMY_CHEN",
          }),
        ),
        serialize(h, edit(module, { "@AMY 1": "@person:AMY 1000" })),
      ];
    };
    expect(declarations("option timezone Asia/Taipei\n")).toEqual([
      "account Shared:trip\n    source trip.hueke as trip\n    self @SUBANG\n    map @AMY -> @AMY_CHEN\n",
      'module shared "Trip"\n    share @AMY 1,000\n    share @SUBANG 1\n',
    ]);
    expect(declarations("option timezone Asia/Taipei\noption group-mark none\n")[1]).toBe(
      'module shared "Trip"\n    share @AMY 1000\n    share @SUBANG 1\n',
    );
  });
  it("writes an empty comment and empty Metadata without a trailing space", () => {
    const text = `2026-10-12 "Lunch"  ;
    ;;   memo:
    ;
    Expenses:Food  180 NTD  ;;  receipt:
    Assets:Cash
`;
    const FORMATTED = `2026-10-12 "Lunch"  ;
    ;; memo:
    ;
    Expenses:Food  180 NTD  ;; receipt:
    Assets:Cash
`;
    expect(canonical(text)).toEqual([FORMATTED]);
    expect(canonical(FORMATTED)).toEqual([FORMATTED]);
  });
  it("throws on a tag with a reserved scope or a period, and on a header anchor's period", () => {
    const text = `2026-10-12 "Phone" #fulfills:phone
    Expenses:Food  2 NTD
    Assets:Cash
2026-10-12 "Trip" #trip/2026-10
    Expenses:Food  2 NTD
    Assets:Cash
2026-11-01 %rent/2026-11 "Rent"
    Expenses:Rent  2 NTD
    Assets:Cash
`;
    const h = ledger(text, { prelude: PRELUDE });
    const all = records(h, text);
    expect(all).toHaveLength(3);
    for (const r of all) expect(() => serialize(h, r)).toThrow("cannot serialize");
  });
});

describe("billing cycles", () => {
  const CARD = `account Liabilities:CreditCard %card
    primary NTD
    statement
        from 2026-01-25
        every 1 month
        due +16 days
`;
  it("writes the lines under statement in canonical order", () => {
    const text = `account Liabilities:CreditCard %card
    statement
        override 2027-01 close 2027-02-02
        due +16 days
        from   2026-07-27
        every 1 month
        until 2027-12-31
        override n1..n3 due next-month 5
        count   24
        from 2026-01-25
        every 1 month
    primary NTD
    display-name Credit card
`;
    const FORMATTED = `account Liabilities:CreditCard %card
    display-name Credit card
    primary NTD
    statement
        from 2026-01-25
        every 1 month
        from 2026-07-27
        every 1 month
        count 24
        until 2027-12-31
        due +16 days
        override 2027-01 close 2027-02-02
        override n1..n3 due next-month 5
`;
    expect(canonical(text)).toEqual([FORMATTED]);
    expect(canonical(FORMATTED)).toEqual([FORMATTED]);
  });
  it("keeps the account's metadata after the statement as the account's", () => {
    const FORMATTED = `${CARD}    ;; note: Main card
`;
    expect(canonical(FORMATTED)).toEqual([FORMATTED]);
    // However deep it is written, metadata is never the statement's.
    expect(canonical(`${CARD}        ;; note: Main card\n`)).toEqual([FORMATTED]);
    const h = ledger(FORMATTED);
    expect(h.accounts.find((a) => a.id === "Liabilities:CreditCard")?.meta).toEqual({
      note: "Main card",
    });
  });
  it("writes the tokens of every, due and override with single spaces", () => {
    const text = `account Liabilities:CreditCard %card
    statement
        from 2026-01-25
        every  2   months
        due\t+16  days
        override  n1  close   2026-01-26
`;
    expect(canonical(text)).toEqual([
      `account Liabilities:CreditCard %card
    statement
        from 2026-01-25
        every 2 months
        due +16 days
        override n1 close 2026-01-26
`,
    ]);
  });
  it("writes period anchors and statement tags with the label, not the number", () => {
    const text = `${CARD}
2026-10-25 %card/n10 "October statement"

2026-11-05 * "Card payment" #statement:card/n10
    Liabilities:CreditCard  2000 NTD  #statement:card/n11
    Bank:Checking          -2000 NTD
`;
    const written = canonical(text);
    expect(written.slice(1)).toEqual([
      '2026-10-25 %card/2026-10 "October statement"\n',
      '2026-11-05 * "Card payment" #statement:card/2026-10\n' +
        "    Liabilities:CreditCard  2,000 NTD #statement:card/2026-11\n" +
        "    Bank:Checking          -2,000 NTD\n",
    ]);
    expect(canonical(written.join("\n")).slice(1)).toEqual(written.slice(1));
  });
  it("writes a later period of a month with its place, and the first without one", () => {
    const text = `account Liabilities:CreditCard %card
    statement
        from 2026-01-25
        every 1 month
        from 2026-03-04
        every 1 week

2026-03-04 %card/2026-03/1 "First"

2026-03-11 %card/n4 "Second" #statement:card/2026-03/1

2026-03-18 %card/2026-03/3 "Third" #statement:card/n4
`;
    const written = canonical(text).slice(1);
    expect(written).toEqual([
      '2026-03-04 %card/2026-03 "First"\n',
      '2026-03-11 %card/2026-03/2 "Second" #statement:card/2026-03\n',
      '2026-03-18 %card/2026-03/3 "Third" #statement:card/2026-03/2\n',
    ]);
  });
  it("keeps a period label as it is", () => {
    const text = `${CARD}\n2026-10-25 %card/2026-10 "October statement"\n`;
    expect(canonical(text)[1]).toBe('2026-10-25 %card/2026-10 "October statement"\n');
  });
  it("throws for a period on an anchor that is not a billing cycle's", () => {
    const text = `account Assets:Wallet %wallet
${CARD}
2026-10-25 %wallet/2026-10 "Wallet"

2026-10-26 "Trip" #trip/2026-10
    Expenses:Food  2 NTD
    Assets:Cash
`;
    const h = ledger(text, { prelude: PRELUDE });
    const [, , wallet, trip] = records(h, text);
    for (const r of [wallet, trip]) expect(() => r && serialize(h, r)).toThrow("cannot serialize");
  });
  it("keeps a period the cycle does not have as written", () => {
    for (const period of ["2025-12", "2025-12/2", "n99999999"]) {
      const text = `${CARD}\n2025-12-25 %card/${period} "Old statement"\n`;
      expect(canonical(text)[1]).toBe(`2025-12-25 %card/${period} "Old statement"\n`);
    }
  });
});

describe("serializing with the root module's declarations", () => {
  const files = {
    "main.hueke": `option decimal-mark ,
option group-mark .
commodity NTD
    precision 0
    alias NT$ prefix
include "sub.hueke"
`,
    "sub.hueke": `option decimal-mark .
option group-mark ,
commodity USD
    precision 2
    alias US$ prefix
2026-10-12
    Expenses:Food  NT$1200
    Assets:Cash  -1200,5 NTD
2026-10-13
    Expenses:Food  US$15
    Assets:Cash
`,
  };
  const h = modules(files);
  const own = h.data.get("sub.hueke")?.items ?? [];
  const [food, dollars] = own.filter((r) => r.kind === "transaction");

  it("reads amounts with the root's marks and aliases, not the included module's", () => {
    expect(food && serialize(h, food)).toBe(
      "2026-10-12\n    Expenses:Food   1.200 NTD\n    Assets:Cash  -1.200,5 NTD\n",
    );
  });
  it("does not know an alias declared only in an included module", () => {
    expect(dollars).toBeDefined();
    if (dollars) expect(() => serialize(h, dollars)).toThrow();
  });
});

describe("serializing arithmetic", () => {
  it("keeps an expression as written and aligns on it", () => {
    expect(
      canonical(`2026-10-12 * "Dinner"
    Expenses:Food  ((100 + 50) * 2)NTD
    Expenses:Drinks  (1000/3) NTD
    Assets:Cash  -1,000.5  NTD
`),
    ).toEqual([
      `2026-10-12 * "Dinner"
    Expenses:Food  ((100 + 50) * 2) NTD
    Expenses:Drinks        (1000/3) NTD
    Assets:Cash            -1,000.5 NTD
`,
    ]);
  });
});

describe("account, entity, metadata key and Balance entity forms", () => {
  it("puts account properties in order: display-name, obligation, pad-account, primary", () => {
    const text = `account Assets:Receivable %receivable
    ;; owner: me
    primary NTD
    pad-account Expenses:WriteOff
    obligation receivable
    display-name Money owed to me
`;
    const FORMATTED = `account Assets:Receivable %receivable
    display-name Money owed to me
    obligation receivable
    pad-account Expenses:WriteOff
    primary NTD
    ;; owner: me
`;
    expect(canonical(text)).toEqual([FORMATTED]);
    expect(canonical(FORMATTED)).toEqual([FORMATTED]);
  });
  it("writes an entity with its display name before its metadata", () => {
    const text = `entity NAT\n    ;; phone: 0912\n    display-name Nat Chen\n`;
    const FORMATTED = `entity NAT\n    display-name Nat Chen\n    ;; phone: 0912\n`;
    expect(canonical(text)).toEqual([FORMATTED]);
    expect(canonical(FORMATTED)).toEqual([FORMATTED]);
  });
  it("puts a metadata key's properties in order: display-name, type, choice", () => {
    const text = `metadata   channel
    ;; note: how it was paid
    choice  Online banking
    choice ATM  ; machine
    type   choice
    display-name Channel
`;
    const FORMATTED = `metadata channel
    display-name Channel
    type choice
    choice Online banking
    choice ATM  ; machine
    ;; note: how it was paid
`;
    expect(canonical(text)).toEqual([FORMATTED]);
    expect(canonical(FORMATTED)).toEqual([FORMATTED]);
  });
  it("writes a Balance's entity after the account, without the person role", () => {
    const text = `2026-10-31   balance  Bank:Checking   @person:acme  52000 NTD
2026-10-20 balance Assets:Receivable:lunch-1011 @NAT 0 NTD pad -50 NTD -> Expenses:Discount
`;
    expect(canonical(text)).toEqual([
      "2026-10-31 balance Bank:Checking @acme 52,000 NTD\n",
      "2026-10-20 balance Assets:Receivable:lunch-1011 @NAT 0 NTD pad -50 NTD -> Expenses:Discount\n",
    ]);
  });
  it("keeps the meaning of what it writes", () => {
    const text = `entity acme
    display-name ACME Corp
account Bank:Checking %main-bank
    primary NTD
    display-name Main checking account

2026-10-05 * "October salary" @acme
    Bank:Checking     52000 NTD
    Income:Salary    -52000 NTD

2026-10-31 balance Bank:Checking @acme 52000 NTD
`;
    const h = ledger(text, { prelude: PRELUDE });
    const again = ledger(canonical(text).join("\n"), { prelude: PRELUDE });
    expect(meaning(again)).toEqual(meaning(h));
    const strip = (x: unknown) =>
      JSON.parse(JSON.stringify(x, (k, v: unknown) => (k === "span" ? undefined : v))) as unknown;
    expect(strip(again.entities)).toEqual(strip(h.entities));
    expect(strip(again.accounts)).toEqual(strip(h.accounts));
  });
});

describe("commodity forms", () => {
  it("puts commodity properties in order: display-name, item, precision, format, alias", () => {
    const text = `commodity TWSE
    ;; market: Taipei
    alias tw suffix
    format {amount} shares ({leaf})
    precision 0
    display-name Taiwan Stock Exchange
`;
    const FORMATTED = `commodity TWSE
    display-name Taiwan Stock Exchange
    precision 0
    format {amount} shares ({leaf})
    alias tw suffix
    ;; market: Taipei
`;
    expect(canonical(text)).toEqual([FORMATTED]);
    expect(canonical(FORMATTED)).toEqual([FORMATTED]);
    expect(canonical("commodity CAM\n    format {amount} x {name}\n    item\n")).toEqual([
      "commodity CAM\n    item\n    format {amount} x {name}\n",
    ]);
  });
  it("quotes a format only when it must be", () => {
    expect(canonical('commodity CELSIUS\n    format "{amount} degrees Celsius"\n')).toEqual([
      "commodity CELSIUS\n    format {amount} degrees Celsius\n",
    ]);
    expect(canonical('commodity CELSIUS\n    format "{amount} C "\n')).toEqual([
      'commodity CELSIUS\n    format "{amount} C "\n',
    ]);
  });
  it("writes a code with segments as it is, and never the format", () => {
    const text = `commodity TWSE
    precision 0
    format {amount} shares ({leaf})

2026-11-03 * "Buy"
    Assets:Broker  1000 TWSE:0050 @ 190 NTD
    Bank:Checking  -190000 NTD
`;
    expect(canonical(text)[1]).toBe(`2026-11-03 * "Buy"
    Assets:Broker     1,000 TWSE:0050 @ 190 NTD
    Bank:Checking  -190,000 NTD
`);
  });
});

describe("price records", () => {
  it("are written with single spaces, the commodity as its code", () => {
    expect(
      canonical(
        "2026-10-15   price   NT$  0.0312 USD   ; from the bank\n    ;; source: rate.bot.com.tw\n",
      ),
    ).toEqual([
      "2026-10-15 price NTD 0.0312 USD  ; from the bank\n    ;; source: rate.bot.com.tw\n",
    ]);
  });
  it("write the ledger's marks and keep an expression", () => {
    const prelude = `${PRELUDE}option decimal-mark ,\noption group-mark .\n`;
    expect(
      canonical("2026-10-15 price AAPL 1234,5 NTD\n2026-10-16 price AAPL (1000/3) NTD\n", prelude),
    ).toEqual(["2026-10-15 price AAPL 1.234,5 NTD\n", "2026-10-16 price AAPL (1000/3) NTD\n"]);
  });
  it("reach a fixed point with the same meaning", () => {
    const text = "2026-10-15T13:30 price AAPL 175.20 USD\n";
    const h = ledger(text);
    const [record] = records(h, text);
    const once = record ? serialize(h, record) : "";
    expect(once).toBe(text);
    const again = ledger(once);
    const placeless = ({ span, origin, ...rest }: PriceRecord) => rest;
    expect(again.prices.map(placeless)).toEqual(h.prices.map(placeless));
  });
});
