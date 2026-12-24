// parse(path, text): one file's DSL text → ModuleData (the Raw model).
//
// The generated parser only classifies lines; the builder reads each line's tokens and checks
// order, repetition and ownership. Errors stay within a block: a broken block yields diagnostics
// and no item, and parsing continues at the next top-level line.

import {
  BaseErrorListener,
  CommonTokenStream,
  ParserRuleContext,
  PredictionMode,
  type Recognizer,
  type ATNSimulator,
  Token,
} from "antlr4ng";
import {
  BalanceTailContext,
  PriceTailContext,
  BreakdownLineContext,
  DateLineContext,
  DeclLineContext,
  HuekeParser as P,
  OptionDeclContext,
  RootDeclContext,
  CommodityDeclContext,
  AccountDeclContext,
  EntityDeclContext,
  GeneratorDeclContext,
  ModuleDeclContext,
  IncludeDeclContext,
  PaidByLineContext,
  PostingLineContext,
  PropertyLineContext,
  SplitLineContext,
} from "./generated/HuekeParser.js";
import { HandLexer, NOTE_CHANNEL } from "./lexer.js";
import { LineRecovery } from "./recovery.js";
import {
  accountError,
  aliasError,
  amountError,
  anchorError,
  commodityError,
  templateError,
  entityError,
  KEYWORDS,
  referenceError,
  rootError,
  scopeError,
} from "./identifiers.js";
import { diagnostic, type Code } from "../../data/source/diagnostics.js";
import { mapOf, sourceOf, unquote } from "../../data/raw/include.js";
import { timeTextError } from "../../data/time/text.js";
import type {
  AnchorRef,
  BalanceData,
  BreakdownLine,
  CommentNote,
  DeclarationData,
  DeclarationKind,
  HeaderTailData,
  ItemChild,
  ItemData,
  ModuleData,
  Note,
  NoteLine,
  PaidByLine,
  PostingChild,
  PostingData,
  PriceData,
  PriceRecordData,
  PropertyLine,
  SplitLine,
  SplitMemberData,
  TagData,
  TransactionData,
} from "../../data/raw/model.js";
import {
  position,
  type Diagnostic,
  type SourcePath,
  type SourceSpan,
} from "../../data/source/source.js";

// ---------- Ownership (docs/dsl/lexical.md) ----------

const CYCLE = ["from", "every", "count", "until", "follows", "skip"];
const ACCEPTS: Partial<Record<DeclarationKind | "transaction", readonly string[]>> = {
  transaction: ["share", "into"],
  commodity: ["display-name", "item", "precision", "format", "alias"],
  account: [
    "display-name",
    "active",
    "obligation",
    "pad-account",
    "primary",
    "allow",
    "deny",
    "statement",
    "source",
    "self",
    "map",
  ],
  entity: ["display-name", "type"],
  module: ["share"],
  schedule: [...CYCLE, "override"],
  installment: [
    ...CYCLE.filter((k) => k !== "until"),
    "override",
    "principal",
    "method",
    "rate",
    "periodic-rate",
    "first-period",
    "rounding",
    "absorb",
    "fee",
  ],
  rule: ["active", "rate", "fixed", "follows", "every", "cap", "minimum", "rounding", "cap-group"],
};
const STATEMENT = [...CYCLE, "due", "override"];
/** Properties that may repeat in a record; any other property is written at most once. */
const REPEATABLE: Partial<Record<DeclarationKind | "transaction", readonly string[]>> = {
  transaction: ["share"],
  commodity: ["alias"],
  account: ["map"],
  module: ["share"],
  schedule: ["from", "every", "override", "skip"],
  installment: ["from", "every", "override", "skip"],
  rule: ["active", "cap", "minimum"],
};
/** `active` opens a new segment of a rule; these properties are once per segment. */
const RULE_SEGMENT = ["rate", "fixed", "rounding"];
/** Records whose blocks accept whole-line Metadata. */
const TAKES_META = new Set<string>([
  "transaction",
  "balance",
  "price",
  "commodity",
  "account",
  "entity",
  "module",
  "schedule",
  "installment",
  "rule",
]);
const TEMPLATE = new Set<string>(["schedule", "installment", "rule"]);

// Header token order: status, anchor, description, entities, primary tag, tags.
const HEADER_ORDER = new Map<number, number>([
  [P.STAR, 0],
  [P.BANG, 0],
  [P.HASH, 0],
  [P.ANCHOR, 1],
  [P.STRING, 2],
  [P.ENTITY, 3],
  [P.PRIMARY, 4],
  [P.TAG, 5],
]);
const REPEATED_IN_HEADER = new Set([3, 5]);

class BlockError extends Error {
  constructor(
    readonly code: Code,
    message: string,
  ) {
    super(message);
  }
}

/** Throws parse.syntax when an identifier breaks its rule. */
function identifier(error: string | undefined): void {
  if (error !== undefined) throw new BlockError("parse.syntax", error);
}

const ROOT_TYPES = ["asset", "liability", "equity", "income", "expense", "shared"];

// ---------- Entry point ----------

export function parse(path: SourcePath, text: string): ModuleData {
  const diagnostics: Diagnostic[] = [];
  const lineErrors = new Map<number, Diagnostic[]>();
  const lineStarts = computeLineStarts(text);
  const report = (offset: number, end: number, message: string, code: Code = "parse.syntax") => {
    const d = diagnostic(code, message, path, { start: offset, end });
    const { line } = position({ lineStarts }, offset);
    const list = lineErrors.get(line);
    if (list) list.push(d);
    else lineErrors.set(line, [d]);
  };

  const lexer = new HandLexer(text, (offset, message) => {
    report(offset, offset + 1, message);
  });
  const tokens = new CommonTokenStream(lexer);
  const parser = new P(tokens);
  parser.interpreter.predictionMode = PredictionMode.SLL;
  parser.removeErrorListeners();
  parser.addErrorListener(
    new (class extends BaseErrorListener {
      // The signature is the base class's.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
      override syntaxError<S extends Token, T extends ATNSimulator>(
        _recognizer: Recognizer<T>,
        symbol: S | null,
        _line: number,
        _column: number,
        message: string,
      ): void {
        const start = symbol?.start ?? 0;
        const unterminated = symbol?.type === P.BAD_STRING;
        report(
          start,
          (symbol?.stop ?? start) + 1,
          unterminated ? "the string is not closed" : message,
          unterminated ? "parse.unterminated-string" : "parse.syntax",
        );
      }
    })(),
  );
  parser.errorHandler = new LineRecovery();

  const tree = parser.file();
  const builder = new Builder(path, text, tokens, lineStarts, lineErrors, diagnostics);
  builder.build(tree);
  diagnostics.sort((a, b) => (a.span?.start ?? 0) - (b.span?.start ?? 0));
  return { comments: builder.comments, items: builder.items, text, lineStarts, diagnostics };
}

function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

// ---------- Builder ----------

type Kind = ItemData["kind"];

interface Block {
  item: ItemData;
  kind: Kind;
  span: { start: number; end: number };
  lines: ItemChild[];
  postings?: PostingData[];
  posting?: { lines: PostingChild[]; span: { start: number; end: number } };
  statement?: CycleState & {
    children: ItemChild[];
    span: { start: number; end: number };
  };
  /** Keys seen in the record; for a rule, segment keys only since the last `active`. */
  seen: Set<string>;
  /** Only on a schedule: its cycle. */
  cycle?: CycleState;
}

class Builder {
  readonly items: ItemData[] = [];
  readonly comments: (NoteLine & { readonly note: CommentNote })[] = [];
  private block: Block | undefined;
  private broken = false;
  private started = false;

  constructor(
    private readonly path: SourcePath,
    private readonly src: string,
    private readonly tokens: CommonTokenStream,
    private readonly lineStarts: readonly number[],
    private readonly lineErrors: Map<number, Diagnostic[]>,
    private readonly diagnostics: Diagnostic[],
  ) {}

  build(file: ParserRuleContext): void {
    // Line contents are children of `file`; comments and Metadata are on NOTE_CHANNEL.
    const contents = new Map<number, ParserRuleContext>();
    for (const child of file.children)
      if (child instanceof ParserRuleContext && child.start) contents.set(child.start.line, child);
    const notes = new Map<number, Token>();
    for (const t of this.tokens.getTokens()) if (t.channel === NOTE_CHANNEL) notes.set(t.line, t);

    for (let line = 1; line <= this.lineStarts.length; line++) {
      const content = contents.get(line);
      const note = notes.get(line);
      const errors = this.lineErrors.get(line);
      if (content) this.line(content, note, errors);
      else if (errors) this.errorLine(errors);
      else if (note) {
        const more = this.continuation(note, (l) =>
          contents.has(l) || this.lineErrors.has(l) ? undefined : notes.get(l),
        );
        this.wholeLine(note, more);
        line += more.length;
      }
    }
    this.closeBlock();
  }

  /**
   * The continuation lines of a whole-line Metadata: the `;;` lines right after it whose text
   * starts further right than its key. A line with no text ends it.
   */
  private continuation(note: Token, noteAt: (line: number) => Token | undefined): Token[] {
    if (note.type !== P.META) return [];
    // The text before the key: `;;` and the spaces after it.
    const beforeKey = META_KEY.exec(this.text(note).trimEnd())?.[1];
    if (beforeKey === undefined) return [];
    const more: Token[] = [];
    for (let line = note.line + 1; ; line++) {
      const next = noteAt(line);
      if (next?.type !== P.META) return more;
      const text = this.text(next);
      const lead = /^;;\s*/.exec(text)?.[0].length ?? 0;
      if (text.slice(lead).trim() === "" || next.column + lead <= note.column + beforeKey.length)
        return more;
      more.push(next);
    }
  }

  // ---- Lines ----

  private line(ctx: ParserRuleContext, note: Token | undefined, errors?: Diagnostic[]): void {
    const top = ctx instanceof DateLineContext || ctx instanceof DeclLineContext;
    if (top) {
      this.closeBlock();
      this.started = true;
    }
    if (errors) {
      // A header whose order is wrong reads as an extra token to the grammar; report the order.
      if (ctx instanceof DateLineContext && !ctx.balanceTail() && !ctx.priceTail()) {
        try {
          const toks = this.lineTokensOf(ctx);
          this.header(toks.slice(this.afterTime(toks)));
        } catch (e) {
          if (e instanceof BlockError && e.code === "parse.token-order") {
            this.fail(e.code, e.message, this.span(ctx));
            return;
          }
        }
      }
      this.errorLine(errors);
      return;
    }
    if (this.broken) return;
    try {
      if (top) this.openBlock(ctx, note);
      else this.child(ctx, note);
    } catch (e) {
      if (!(e instanceof BlockError)) throw e;
      this.fail(e.code, e.message, this.span(ctx));
    }
  }

  private errorLine(errors: Diagnostic[]): void {
    this.diagnostics.push(...errors);
    this.broken = true;
  }

  private fail(code: Code, message: string, span: SourceSpan): void {
    this.diagnostics.push(diagnostic(code, message, this.path, span));
    this.broken = true;
  }

  private wholeLine(token: Token, more: Token[]): void {
    const last = more.at(-1);
    const span = { start: token.start, end: (last ?? token).stop + 1 };
    if (!this.started) {
      if (token.type === P.META) {
        this.orphan(span, "Metadata before the first record has no owner");
        return;
      }
      this.comments.push({ kind: "note", span, note: this.comment(token) });
      return;
    }
    const block = this.block;
    if (this.broken || !block) return;
    let note: Note;
    try {
      note = token.type === P.META ? this.meta(token, more) : this.comment(token);
    } catch (e) {
      if (!(e instanceof BlockError)) throw e;
      this.fail(e.code, e.message, span);
      return;
    }
    if (note.kind === "meta" && !TAKES_META.has(block.kind)) {
      this.orphan(span, `${block.kind} does not take Metadata`);
      return;
    }
    const line: NoteLine = { kind: "note", span, note };
    if (block.posting) {
      if (note.kind === "meta" && block.posting.lines.some((l) => l.kind === "breakdown"))
        this.metadataAfterBreakdown(span);
      block.posting.lines.push(line);
      block.posting.span.end = span.end;
    } else if (block.statement && note.kind !== "meta") {
      block.statement.children.push(line);
      block.statement.span.end = span.end;
    } else {
      // `statement` takes no metadata: metadata after it is the account's, and ends it
      // (docs/dsl/lexical.md, "Ownership").
      delete block.statement;
      block.lines.push(line);
    }
    block.span.end = span.end;
  }

  private orphan(span: SourceSpan, message: string): void {
    this.diagnostics.push(diagnostic("parse.orphan-line", message, this.path, span));
  }

  /** A warning only: the Metadata still belongs to the posting. */
  private metadataAfterBreakdown(span: SourceSpan): void {
    this.diagnostics.push(
      diagnostic(
        "parse.metadata-after-breakdown",
        "a posting's Metadata should stand before its breakdown lines",
        this.path,
        span,
      ),
    );
  }

  // ---- Blocks ----

  private openBlock(ctx: ParserRuleContext, note: Token | undefined): void {
    const trailer = note ? this.note(note) : undefined;
    const span = this.lineSpan(ctx, note);
    let lines: ItemChild[] = [];
    let item: ItemData;
    let postings: PostingData[] | undefined;
    if (ctx instanceof DateLineContext) {
      const balance = ctx.balanceTail();
      const price = ctx.priceTail();
      if (balance) {
        // A balance takes only notes; the parser never puts a property under it.
        const notes: NoteLine[] = [];
        item = this.balance(ctx, balance, span, trailer, notes);
        lines = notes;
      } else if (price) {
        const notes: NoteLine[] = [];
        item = this.priceRecord(ctx, price, span, trailer, notes);
        lines = notes;
      } else {
        postings = [];
        item = this.transaction(ctx, span, trailer, lines, postings);
      }
    } else {
      postings = [];
      item = this.declaration(ctx, span, trailer, lines, postings);
    }
    this.block = {
      item,
      kind: item.kind,
      span,
      lines,
      ...(postings && { postings }),
      seen: new Set(),
    };
  }

  private closeBlock(): void {
    const { block } = this;
    if (block && !this.broken) {
      try {
        complete(block);
        this.items.push(block.item);
      } catch (e) {
        if (!(e instanceof BlockError)) throw e;
        this.fail(e.code, e.message, block.span);
      }
    }
    this.block = undefined;
    this.broken = false;
  }

  // ---- Top-level lines ----

  private transaction(
    ctx: DateLineContext,
    span: SourceSpan,
    trailer: Note | undefined,
    lines: ItemChild[],
    postings: PostingData[],
  ): TransactionData {
    const toks = this.lineTokensOf(ctx);
    const [first] = toks;
    if (!first) throw new BlockError("parse.syntax", "a date line needs a time");
    const { time: effective, accounting } = this.dateTime(ctx);
    const { mark, anchor, tail } = this.header(toks.slice(this.afterTime(toks)));
    return {
      kind: "transaction",
      span,
      ...(trailer && { trailer }),
      effective,
      ...(accounting !== undefined && { accounting }),
      ...(mark && { mark }),
      ...(anchor && { anchor }),
      ...tail,
      lines,
      postings,
    };
  }

  private balance(
    ctx: DateLineContext,
    b: BalanceTailContext,
    span: SourceSpan,
    trailer: Note | undefined,
    lines: NoteLine[],
  ): BalanceData {
    const pad = b.padClause();
    const padAmount = pad?.amount();
    const padPrice = pad?.price();
    const padAccount = pad?.WORD();
    const entity = b.ENTITY();
    identifier(accountError(this.text(b.WORD().symbol)));
    if (padAccount) identifier(accountError(this.text(padAccount.symbol)));
    if (entity) identifier(referenceError(this.text(entity.symbol).slice(1)));
    return {
      kind: "balance",
      span,
      ...(trailer && { trailer }),
      ...this.dateTime(ctx),
      account: this.text(b.WORD().symbol),
      ...(entity && { entity: this.text(entity.symbol).slice(1) }),
      amount: this.amountText(this.ctxText(b.amount())),
      ...(pad && {
        pad: {
          ...(padAmount && { amount: this.amountText(this.ctxText(padAmount)) }),
          ...(padPrice && { price: this.price(this.lineTokensOf(padPrice)) }),
          ...(padAccount && { account: this.text(padAccount.symbol) }),
        },
      }),
      lines,
    };
  }

  private priceRecord(
    ctx: DateLineContext,
    p: PriceTailContext,
    span: SourceSpan,
    trailer: Note | undefined,
    lines: NoteLine[],
  ): PriceRecordData {
    const { time, accounting } = this.dateTime(ctx);
    if (accounting !== undefined)
      throw new BlockError("parse.syntax", "a price record has one time, without `=`");
    const [, commodityToken] = this.lineTokensOf(p);
    if (!commodityToken) throw new BlockError("parse.syntax", "price needs a commodity");
    const commodity = this.text(commodityToken);
    // A code or an alias, written alone.
    identifier(commodityError(commodity) && aliasError(commodity));
    return {
      kind: "price",
      span,
      ...(trailer && { trailer }),
      time,
      commodity,
      amount: this.amountText(this.ctxText(p.amount())),
      lines,
    };
  }

  /** A date line's effective time, and the accounting time after `=` if any. */
  private dateTime(ctx: DateLineContext): { time: string; accounting?: string } {
    const [time, accounting] = this.timeOf(ctx.timeSpec()).split("=") as [
      string,
      string | undefined,
    ];
    return { time, ...(accounting !== undefined && { accounting }) };
  }

  private declaration(
    ctx: DeclLineContext,
    span: SourceSpan,
    trailer: Note | undefined,
    lines: ItemChild[],
    postings: PostingData[],
  ): DeclarationData {
    const toks = this.lineTokensOf(ctx);
    const words = toks.slice(1);
    const base = { span, ...(trailer && { trailer }), lines, postings };
    const args = (kind: DeclarationKind, values: string[], extra: Partial<DeclarationData> = {}) =>
      ({ kind, args: values, ...base, ...extra }) as DeclarationData;

    if (ctx instanceof OptionDeclContext) {
      // The name, then the value: the rest of the line, as a property's (docs/dsl/lexical.md).
      const [, name] = toks;
      return args("option", name ? [this.text(name), this.propertyValue(toks, 2)] : []);
    }
    if (ctx instanceof RootDeclContext) {
      const values = words.map((t) => this.text(t));
      const [name, type, ...extra] = values;
      if (
        name === undefined ||
        type === undefined ||
        extra.length > 0 ||
        !ROOT_TYPES.includes(type)
      )
        throw new BlockError(
          "parse.syntax",
          `account-root needs a name and one of ${ROOT_TYPES.join(", ")}`,
        );
      identifier(rootError(name));
      return args("account-root", values);
    }
    if (ctx instanceof IncludeDeclContext) {
      // The path is one token; a path with whitespace or ";" is quoted.
      const [, path, extra] = toks;
      if (!path) throw new BlockError("parse.syntax", "include needs a path");
      if (extra)
        throw new BlockError("parse.syntax", "include takes one path; quote a path with spaces");
      const text = this.text(path);
      if (path.type !== P.STRING && /\s/.test(text))
        throw new BlockError("parse.syntax", "quote an include path that contains spaces");
      return args("include", [path.type === P.STRING ? unquote(text) : text]);
    }
    if (ctx instanceof CommodityDeclContext || ctx instanceof EntityDeclContext) {
      const values = words.map((t) => this.text(t));
      if (ctx instanceof CommodityDeclContext) identifier(commodityError(values[0] ?? ""));
      else identifier(entityError(values[0] ?? ""));
      return args(ctx instanceof CommodityDeclContext ? "commodity" : "entity", values);
    }
    if (ctx instanceof AccountDeclContext) {
      const anchor = ctx.ANCHOR();
      const name = this.text(ctx.WORD().symbol);
      identifier(accountError(name));
      return args("account", [name], {
        ...(anchor && { anchor: definedAnchor(this.text(anchor.symbol), false) }),
      });
    }
    if (ctx instanceof GeneratorDeclContext) {
      const [keyword, anchorToken] = toks;
      if (!keyword || !anchorToken)
        throw new BlockError("parse.syntax", "a definition needs %anchor");
      const kind = this.text(keyword) as DeclarationKind;
      const rest = toks.slice(2);
      // Marks and an anchor stand before the description; a definition has neither, but for the `!`
      // of a schedule or an installment plan that does not post its periods.
      const posts = kind !== "rule";
      const bad = rest.find(
        (t) => (HEADER_ORDER.get(t.type) ?? Infinity) <= 1 && !(posts && t.type === P.BANG),
      );
      if (bad) throw new BlockError("parse.syntax", `${kind} cannot have "${this.text(bad)}"`);
      return args(kind, [], {
        anchor: definedAnchor(this.text(anchorToken), false),
        ...(rest.some((t) => t.type === P.BANG) && { mark: "!" as const }),
        tail: this.header(rest).tail,
      });
    }
    const m = ctx as ModuleDeclContext;
    const description = m.STRING();
    const kind = this.text(m.WORD().symbol);
    if (kind !== "shared")
      throw new BlockError("parse.syntax", `"${kind}" is not a kind of module`);
    return args(
      "module",
      [kind],
      description ? { description: unquote(this.text(description.symbol)) } : {},
    );
  }

  /** Reads header tokens (after the time, or after a definition's anchor). */
  private header(toks: Token[]): {
    mark?: "*" | "!" | "#";
    anchor?: AnchorRef;
    tail: HeaderTailData;
  } {
    const refs: string[] = [];
    const tags: TagData[] = [];
    let mark: "*" | "!" | "#" | undefined;
    let anchor: AnchorRef | undefined;
    let description: string | undefined;
    let primaryTag: TagData | undefined;
    let last = -1;
    for (const tok of toks) {
      const order = HEADER_ORDER.get(tok.type);
      if (order === undefined) continue;
      const t = this.text(tok);
      if (tok.type === P.PRIMARY && primaryTag)
        throw new BlockError(
          "txn.multiple-primary-tag",
          `"${t}": a transaction has one primary tag`,
        );
      if (order < last || (order === last && !REPEATED_IN_HEADER.has(order)))
        throw new BlockError("parse.token-order", `"${t}" is out of order`);
      last = order;
      switch (tok.type) {
        case P.STAR:
        case P.BANG:
        case P.HASH:
          mark = t as "*" | "!" | "#";
          break;
        case P.ANCHOR:
          anchor = definedAnchor(t, true, true);
          break;
        case P.STRING:
          description = unquote(t);
          break;
        case P.ENTITY:
          identifier(referenceError(t.slice(1)));
          refs.push(t.slice(1));
          break;
        case P.PRIMARY:
          primaryTag = primary(t);
          break;
        case P.TAG:
          tags.push(tag(t));
          break;
      }
    }
    return {
      ...(mark && { mark }),
      ...(anchor && { anchor }),
      tail: {
        ...(description !== undefined && { description }),
        refs,
        ...(primaryTag && { primaryTag }),
        tags,
      },
    };
  }

  // ---- Child lines ----

  private child(ctx: ParserRuleContext, note: Token | undefined): void {
    const block = this.block;
    const span = this.lineSpan(ctx, note);
    if (!block) {
      this.orphan(span, "the line belongs to no record");
      return;
    }
    const trailer = note ? this.note(note) : undefined;
    const extend = (end: number): void => {
      block.span.end = end;
    };

    if (ctx instanceof PostingLineContext) {
      if (!block.postings || (block.kind !== "transaction" && !TEMPLATE.has(block.kind)))
        throw new BlockError("parse.unexpected-property", `${block.kind} cannot have postings`);
      const lines: PostingChild[] = [];
      const posting = this.posting(ctx, span, trailer, lines, TEMPLATE.has(block.kind));
      if (TEMPLATE.has(block.kind)) templateLine(block.kind, posting);
      block.postings.push(posting);
      block.posting = { lines, span };
      delete block.statement;
      extend(span.end);
      return;
    }

    if (ctx instanceof SplitLineContext || ctx instanceof PaidByLineContext) {
      const posting = block.posting;
      if (!posting || block.kind !== "transaction")
        throw new BlockError(
          "parse.unexpected-property",
          "split and paid-by belong under a transaction's posting",
        );
      if (posting.lines.some((l) => l.kind === "split" || l.kind === "paid-by"))
        throw new BlockError(
          "parse.duplicate-property",
          "a posting has at most one split or paid-by",
        );
      posting.lines.push(
        ctx instanceof SplitLineContext
          ? this.split(ctx, span, trailer)
          : this.paidBy(ctx, span, trailer),
      );
      posting.span.end = span.end;
      extend(span.end);
      return;
    }

    if (ctx instanceof BreakdownLineContext) {
      const posting = block.posting;
      if (!posting) throw new BlockError("parse.orphan-line", "a breakdown line needs a posting");
      posting.lines.push(this.breakdown(ctx, span, trailer));
      posting.span.end = span.end;
      extend(span.end);
      return;
    }

    const prop = ctx as PropertyLineContext;
    const toks = this.lineTokensOf(prop);
    const [keyToken] = toks;
    if (!keyToken) throw new BlockError("parse.syntax", "empty property");
    const key = this.text(keyToken);
    const line: PropertyLine = {
      kind: "property",
      span,
      ...(trailer && { trailer }),
      key,
      value: this.propertyValue(toks),
    };
    if (block.kind === "account" && block.statement && STATEMENT.includes(key)) {
      statementProperty(block.statement, line);
      block.statement.children.push(line);
      block.statement.span.end = span.end;
      extend(span.end);
      return;
    }
    if (block.posting)
      throw new BlockError("parse.unexpected-property", `"${key}" cannot come after postings`);
    const accepted = ACCEPTS[block.kind as DeclarationKind | "transaction"] ?? [];
    if (!accepted.includes(key))
      throw new BlockError("parse.unexpected-property", `${block.kind} does not take "${key}"`);
    if (block.kind === "rule" && key === "active")
      for (const k of RULE_SEGMENT) block.seen.delete(k);
    const repeatable = REPEATABLE[block.kind as DeclarationKind | "transaction"] ?? [];
    if (!repeatable.includes(key) && block.seen.has(key))
      throw new BlockError("parse.duplicate-property", `"${key}" is written twice`);
    block.seen.add(key);
    // `follows` is reserved: a schedule that writes it is reported as a whole.
    if (block.kind === "schedule" && key !== "follows")
      cycleProperty((block.cycle ??= { seen: block.seen }), line, ["date"]);
    if (block.kind === "installment") {
      cycleProperty((block.cycle ??= { seen: block.seen }), line, PLAN_OVERRIDES);
      planProperty(line);
    }
    if (block.kind === "commodity") {
      if (block.seen.has("item") && block.seen.has("precision"))
        throw new BlockError("parse.unexpected-property", "an item commodity has no precision");
      if (key === "precision" && !/^\d+$/.test(line.value))
        throw new BlockError("parse.syntax", `precision must be a whole number: "${line.value}"`);
      if (key === "alias") {
        const m = /^(\S+)\s+(prefix|suffix)$/.exec(line.value);
        if (!m?.[1])
          throw new BlockError(
            "parse.syntax",
            `alias needs a text and prefix or suffix: "${line.value}"`,
          );
        identifier(aliasError(m[1]));
      }
      if (key === "format") {
        identifier(templateError(line.value));
      }
    }
    if (block.kind === "account" && key === "primary") identifier(commodityError(line.value));
    if (block.kind === "module" && key === "share") {
      const member = `share ${moduleShare(line.value)}`;
      if (block.seen.has(member))
        throw new BlockError("parse.syntax", `${member.slice(6)} is already a member`);
      block.seen.add(member);
    }
    if (block.kind === "account" && key === "source") {
      const source = sourceOf(line.value);
      if (!source)
        throw new BlockError(
          "parse.syntax",
          `source takes a path, then "as <name>" or "as ^<name>": "${line.value}"`,
        );
      identifier(anchorError(source.as));
    }
    if (block.kind === "account" && key === "self") {
      if (!line.value.startsWith("@") || /\s/.test(line.value))
        throw new BlockError("parse.syntax", `self takes one entity: "${line.value}"`);
      identifier(entityError(line.value.slice(1)));
    }
    if (block.kind === "account" && key === "map") mapping(line.value);
    if (key === "display-name" && line.value === "")
      throw new BlockError("parse.syntax", "display-name needs a text");
    if (key === "obligation" && line.value !== "receivable" && line.value !== "payable")
      throw new BlockError(
        "parse.syntax",
        `obligation is receivable or payable, not "${line.value}"`,
      );
    if (key === "pad-account") {
      if (line.value === "" || /\s/.test(line.value))
        throw new BlockError("parse.syntax", "pad-account takes one account");
      identifier(accountError(line.value));
    }
    if (key === "statement") {
      if (line.value !== "") throw new BlockError("parse.syntax", "statement takes no value");
      const children: ItemChild[] = [];
      block.lines.push({ ...line, children });
      block.statement = { children, span, seen: new Set() };
    } else {
      delete block.statement;
      block.lines.push(line);
    }
    extend(span.end);
  }

  private posting(
    ctx: PostingLineContext,
    span: SourceSpan,
    trailer: Note | undefined,
    lines: PostingChild[],
    template: boolean,
  ): PostingData {
    const toks = this.lineTokensOf(ctx);
    let i = 0;
    const cleared = toks[0]?.type === P.STAR;
    if (cleared) i++;
    const accountToken = toks[i++];
    if (!accountToken) throw new BlockError("parse.syntax", "a posting needs an account");
    identifier(accountError(this.text(accountToken)));

    // Up to two word tokens after the account are the amount.
    const amountStart = i;
    while (i < toks.length && i < amountStart + 2 && isWordLike(toks[i])) i++;
    const amountText = i > amountStart ? this.range(toks, amountStart, i) : undefined;

    let cost: PriceData | undefined;
    if (toks[i]?.type === P.LBRACE) {
      const close = toks.findIndex((t, k) => k > i && t.type === P.RBRACE);
      let end = close;
      while (toks[end + 1]?.type === P.RBRACE) end++;
      const open = toks[i + 1]?.type === P.LBRACE ? 2 : 1;
      const closing = end - close + 1;
      if (close < 0 || open !== closing)
        throw new BlockError("parse.syntax", "the braces of a cost do not match");
      const amount = this.amountText(this.range(toks, i + open, close));
      cost = { kind: open === 2 ? "total" : "unit", amount };
      i = end + 1;
    }
    let price: PriceData | undefined;
    if (toks[i]?.type === P.AT || toks[i]?.type === P.AT2) {
      let end = i + 1;
      while (end < toks.length && end < i + 3 && isWordLike(toks[end])) end++;
      price = this.price(toks.slice(i, end));
      i = end;
    }

    let effective: string | undefined;
    let anchor: AnchorRef | undefined;
    const refs: string[] = [];
    const tags: TagData[] = [];
    let last = -1;
    while (i < toks.length) {
      const tok = toks[i];
      if (!tok) break;
      let order: number;
      if (tok.type === P.LBRACK) order = 0;
      else if (tok.type === P.ANCHOR) order = 1;
      else if (tok.type === P.ENTITY) order = 2;
      else if (tok.type === P.TAG) order = 3;
      else throw new BlockError("parse.syntax", `unexpected "${this.text(tok)}"`);
      if (order < last || (order <= 1 && order === last))
        throw new BlockError("parse.token-order", `"${this.text(tok)}" is out of order`);
      last = order;
      if (order === 0) {
        let depth = 0;
        let end = i;
        for (; end < toks.length; end++) {
          const type = toks[end]?.type;
          if (type === P.LBRACK) depth++;
          else if (type === P.RBRACK && --depth === 0) break;
        }
        const time = this.adjacentText(toks, i + 1, end);
        const error = timeTextError(time, false);
        if (error) throw new BlockError("parse.invalid-time", error);
        effective = time;
        i = end + 1;
        continue;
      }
      const t = this.text(tok);
      if (order === 1) {
        if (template)
          throw new BlockError("parse.syntax", "a template posting cannot define an anchor");
        anchor = definedAnchor(t, false);
      } else if (order === 2) {
        identifier(referenceError(t.slice(1)));
        refs.push(t.slice(1));
      } else tags.push(tag(t));
      i++;
    }

    const slot = template && amountText !== undefined ? slotOf(amountText) : undefined;
    return {
      span,
      ...(trailer && { trailer }),
      cleared,
      account: this.text(accountToken),
      ...(amountText !== undefined && !slot && { amount: this.amountText(amountText) }),
      ...(cost && { cost }),
      ...(price && { price }),
      ...(effective !== undefined && { effective }),
      ...(slot && { slot }),
      ...(anchor && { anchor }),
      refs,
      tags,
      lines,
    };
  }

  private price(toks: Token[]): PriceData {
    const [at, ...amount] = toks;
    const next = at && this.tokens.get(at.tokenIndex + 1);
    if (!at || !next || next.channel !== Token.HIDDEN_CHANNEL)
      throw new BlockError("parse.syntax", "a price needs a space after @");
    if (amount.length === 0) throw new BlockError("parse.syntax", "a price needs an amount");
    return {
      kind: at.type === P.AT2 ? "total" : "unit",
      amount: this.amountText(this.range(amount, 0, amount.length)),
    };
  }

  /** An amount as written, once checked for keywords (docs/dsl/lexical.md, "Identifiers"). */
  private amountText(text: string): string {
    identifier(amountError(text));
    return text;
  }

  private split(ctx: SplitLineContext, span: SourceSpan, trailer: Note | undefined): SplitLine {
    const toks = this.lineTokensOf(ctx).slice(1);
    const members: SplitMemberData[] = [];
    let table: AnchorRef | undefined;
    let paidBy: string | undefined;
    let into: string | undefined;
    for (let i = 0; i < toks.length; i++) {
      const tok = toks[i];
      if (!tok) break;
      if (tok.type === P.KW_PAID_BY) {
        const entity = toks[++i];
        if (entity) paidBy = this.text(entity).slice(1);
      } else if (tok.type === P.ARROW) {
        const account = toks[++i];
        if (account) into = this.text(account);
      } else if (tok.type === P.ENTITY || tok.type === P.KW_SELF) {
        const who = tok.type === P.KW_SELF ? "self" : this.text(tok).slice(1);
        let times = false;
        let weight: string | undefined;
        const next = toks[i + 1];
        if (next?.type === P.TIMES || next?.type === P.STAR) {
          times = true;
          i++;
        }
        if (toks[i + 1]?.type === P.NUMWORD) {
          const w = toks[++i];
          if (w) weight = this.text(w);
        }
        members.push({ who, ...(weight !== undefined && { weight }), times });
      } else if (tok.type === P.WORD && members.length === 0 && !table) {
        table = { name: this.text(tok) };
      }
    }
    return {
      kind: "split",
      span,
      ...(trailer && { trailer }),
      members,
      ...(table && { table }),
      ...(paidBy !== undefined && { paidBy }),
      ...(into !== undefined && { into }),
    };
  }

  private paidBy(ctx: PaidByLineContext, span: SourceSpan, trailer: Note | undefined): PaidByLine {
    const into = ctx.WORD();
    return {
      kind: "paid-by",
      span,
      ...(trailer && { trailer }),
      entity: this.text(ctx.ENTITY().symbol).slice(1),
      ...(into && { into: this.text(into.symbol) }),
    };
  }

  private breakdown(
    ctx: BreakdownLineContext,
    span: SourceSpan,
    trailer: Note | undefined,
  ): BreakdownLine {
    if (trailer?.kind === "meta") this.metadataAfterBreakdown(span);
    // The name may contain single spaces; two or more spaces or a tab separate the figure.
    // A quoted name ends at its closing quote.
    const toks = this.lineTokensOf(ctx);
    const [dash, first] = toks;
    // Only a quoted name may follow `-` directly.
    if (dash && first && first.start === dash.stop + 1 && first.type !== P.STRING)
      throw new BlockError("parse.syntax", "a breakdown line needs whitespace after -");
    const body = this.rest(toks);
    const base = { kind: "breakdown" as const, span, ...(trailer && { trailer }) };
    if (body.startsWith('"')) {
      const q = /^("(?:[^"\\]|\\.)*")(?:\s+(\S.*))?$/.exec(body);
      if (!q?.[1]) throw new BlockError("parse.syntax", `"${body}" is not a breakdown line`);
      const name = unquote(q[1]);
      if (name === "") throw new BlockError("parse.syntax", "a breakdown line needs a name");
      return { ...base, name, ...(q[2] !== undefined && { figure: q[2] }) };
    }
    if (body === "") throw new BlockError("parse.syntax", "a breakdown line needs a name");
    const m = /^(.*?)(?: {2,}|\t)\s*(\S.*)$/.exec(body);
    return m?.[1] !== undefined && m[2] !== undefined
      ? { ...base, name: m[1], figure: m[2] }
      : { ...base, name: body };
  }

  // ---- Notes ----

  private note(token: Token): Note {
    return token.type === P.META ? this.meta(token) : this.comment(token);
  }

  private comment(token: Token): CommentNote {
    const raw = this.text(token).slice(1);
    return { kind: "comment", text: raw.startsWith(" ") ? raw.slice(1) : raw };
  }

  /** `;; key: value`, then its continuation lines, if any, joined with line breaks. */
  private meta(token: Token, more: Token[] = []): Note {
    const text = this.text(token);
    const m = META_KEY.exec(text.trimEnd());
    if (!m?.[2]) throw new BlockError("parse.syntax", `"${text}" is not Metadata`);
    const first = m[3] === undefined ? undefined : metaValue(m[3].trim());
    const lines = more.map((t) => {
      const body = this.text(t).slice(2).trimEnd();
      const lead = body.length - body.trimStart().length;
      return { indent: t.column + 2 + lead, value: metaValue(body.slice(lead)) };
    });
    const least = Math.min(...lines.map((l) => l.indent));
    const rest = lines.map((l) => " ".repeat(l.indent - least) + l.value);
    const all = first === undefined && rest.length > 0 ? rest : [first ?? "", ...rest];
    return { kind: "meta", key: m[2], value: all.join("\n") };
  }

  // ---- Helpers ----

  private timeOf(ctx: ParserRuleContext): string {
    const text = this.ctxText(ctx);
    // A line starting with "-" and a digit, or with "(", is a date line too (docs/dsl/lexical.md).
    if (!/^\d/.test(text)) {
      const word = ctx.start ? this.text(ctx.start) : text;
      throw new BlockError(
        "parse.syntax",
        `"${word}" is not a time: a line starting with "-" and a number, or with "(", is read as a date line`,
      );
    }
    if (/\s/.test(text)) throw new BlockError("parse.syntax", `"${text}" cannot contain spaces`);
    const error = timeTextError(text, true);
    if (error) throw new BlockError("parse.invalid-time", error);
    return text;
  }

  /** Index of the first header token after the time. */
  private afterTime(toks: Token[]): number {
    let i = 0;
    let depth = 0;
    for (; i < toks.length; i++) {
      const type = toks[i]?.type;
      if (type === P.LBRACK) depth++;
      else if (type === P.RBRACK) depth--;
      else if (depth === 0 && type !== P.NUMWORD && type !== P.WORD) break;
    }
    return i;
  }

  /** Default-channel tokens of a context. */
  private lineTokensOf(ctx: ParserRuleContext): Token[] {
    const start = ctx.start;
    const stop = ctx.stop;
    if (!start || !stop) return [];
    const out: Token[] = [];
    for (let i = start.tokenIndex; i <= stop.tokenIndex; i++) {
      const t = this.tokens.get(i);
      if (t.channel === Token.DEFAULT_CHANNEL && t.type !== P.NL && t.type !== Token.EOF)
        out.push(t);
    }
    return out;
  }

  private text(token: Token): string {
    return this.src.slice(token.start, token.stop + 1);
  }

  /** Source text from toks[from] to toks[to - 1], spaces included. */
  private range(toks: Token[], from: number, to: number): string {
    const a = toks[from];
    const b = toks[to - 1];
    return a && b ? this.src.slice(a.start, b.stop + 1) : "";
  }

  /** Like range, but the tokens must touch each other. */
  private adjacentText(toks: Token[], from: number, to: number): string {
    const text = this.range(toks, from, to);
    if (/\s/.test(text)) throw new BlockError("parse.syntax", `"${text}" cannot contain spaces`);
    return text;
  }

  private ctxText(ctx: ParserRuleContext): string {
    const start = ctx.start;
    const stop = ctx.stop;
    return start && stop ? this.src.slice(start.start, stop.stop + 1) : "";
  }

  /** Text from toks[from] to the end of the line, trimmed. */
  private rest(toks: Token[], from = 1): string {
    return toks.length > from ? this.range(toks, from, toks.length).trim() : "";
  }

  /** A property's or option's value: the rest of the line, unquoted when quoted as a whole. */
  private propertyValue(toks: Token[], from = 1): string {
    const value = this.rest(toks, from);
    return value.length > 1 && value.startsWith('"') && value.endsWith('"')
      ? unquote(value)
      : value;
  }

  private span(ctx: ParserRuleContext): SourceSpan {
    const start = ctx.start?.start ?? 0;
    const stop = ctx.stop ?? ctx.start;
    return { start, end: (stop?.stop ?? start - 1) + 1 };
  }

  /** The line's content plus its trailer. */
  private lineSpan(ctx: ParserRuleContext, note: Token | undefined): SourceSpan {
    const span = this.span(ctx);
    return note ? { start: span.start, end: note.stop + 1 } : span;
  }
}

// ---------- Token text → Raw parts ----------

/** A word, number or keyword: a keyword in an amount is then reported by `amountError`. */
function isWordLike(token: Token | undefined): boolean {
  if (!token) return false;
  return token.type === P.WORD || token.type === P.NUMWORD || KEYWORD_TYPES.has(token.type);
}

const KEYWORD_TYPES: ReadonlySet<number> = new Set(KEYWORDS.values());

function slotOf(text: string): PostingData["slot"] {
  const m = /^(-?)(amount|interest|fee)$/.exec(text);
  return m?.[2]
    ? { name: m[2] as "amount" | "interest" | "fee", negated: m[1] === "-" }
    : undefined;
}

/** Checks what a template line does not take (docs/dsl/records.md, "Rules" and "Schedules"). */
function templateLine(kind: Kind, p: PostingData): void {
  const extra = p.cleared
    ? "a mark"
    : p.cost
      ? "a cost"
      : p.effective !== undefined
        ? "a time"
        : undefined;
  if (extra !== undefined)
    throw new BlockError("parse.syntax", `a template posting cannot have ${extra}`);
  if (kind === "schedule" && p.slot)
    throw new BlockError(
      "template.unknown-slot",
      `a schedule has no slot "${p.slot.name}": write an amount`,
    );
}

/**
 * `%name` or `%name/period`, with or without `tag:`; `%shared:<name>` where `shared` is true, on a
 * transaction header (docs/core/anchors.md, "Scoped anchors").
 */
function definedAnchor(text: string, allowPeriod: boolean, shared = false): AnchorRef {
  let body = text.slice(1);
  const colon = body.indexOf(":");
  if (colon >= 0) {
    const scope = body.slice(0, colon);
    body = body.slice(colon + 1);
    if (scope === "shared") {
      if (!shared)
        throw new BlockError("parse.syntax", `only a transaction header may define "${text}"`);
      return sharedName(text, body);
    }
    if (scope !== "tag")
      throw new BlockError(
        "parse.syntax",
        `the scope of an anchor must be tag or shared: "${text}"`,
      );
  }
  const slash = body.indexOf("/");
  if (slash < 0) return { name: anchorName(body) };
  if (!allowPeriod) throw new BlockError("parse.syntax", `"${text}" cannot have a period`);
  return { name: anchorName(body.slice(0, slash)), period: period(body.slice(slash + 1)) };
}

function anchorName(name: string): string {
  const error = anchorError(name);
  if (error !== undefined) throw new BlockError("anchor.invalid-name", error);
  return name;
}

/** A label, a month and a place in it (`2026-11`, `2026-11/2`), or a period number (`n3`). */
function period(text: string): string {
  if (text === "") throw new BlockError("parse.syntax", "an anchor's period cannot be empty");
  if (/^n[1-9]\d*$/.test(text)) return text;
  const month = /^(\d{4}-\d{2})(?:\/[1-9]\d*)?$/.exec(text)?.[1];
  if (month === undefined)
    throw new BlockError("parse.syntax", `"${text}" is not a period label or a period number`);
  // The month is checked as a time: `2026-13` is an invalid time wherever it stands.
  const error = timeTextError(month, false);
  if (error) throw new BlockError("parse.invalid-time", error);
  return text;
}

/** `#x`, `#scope:x`, `#scope:x/period`, `#shared:module:x`, `#shared:module:x/period`. */
function tag(text: string): TagData {
  const body = text.slice(1);
  if (body.startsWith("#")) throw new BlockError("parse.syntax", `"${text}" is not a tag`);
  const colon = body.indexOf(":");
  const scope = colon < 0 ? undefined : body.slice(0, colon);
  if (scope !== undefined) identifier(scopeError(scope));
  const written = colon < 0 ? body : body.slice(colon + 1);
  // Only `#shared:` names a module; anchors cannot contain `:`, so the second `:` ends it.
  const moduleColon = scope === "shared" ? written.indexOf(":") : -1;
  const module = moduleColon < 0 ? undefined : anchorName(written.slice(0, moduleColon));
  const ref = written.slice(moduleColon + 1);
  const slash = ref.indexOf("/");
  const name = anchorName(slash < 0 ? ref : ref.slice(0, slash));
  return {
    ...(scope !== undefined && { scope }),
    ref: {
      ...(scope === "shared" && { scope }),
      ...(module !== undefined && { module }),
      name,
      ...(slash >= 0 && { period: period(ref.slice(slash + 1)) }),
    },
  };
}

/** `^x`, `^tag:x` or `^shared:<name>`. */
function primary(text: string): TagData {
  const body = text.slice(1);
  if (body.includes("/"))
    throw new BlockError("parse.syntax", `"${text}": a primary tag has no period`);
  const colon = body.indexOf(":");
  if (colon < 0) return { ref: { name: anchorName(body) } };
  const scope = body.slice(0, colon);
  if (scope === "shared") return { scope, ref: sharedName(text, body.slice(colon + 1)) };
  if (scope !== "tag")
    throw new BlockError(
      "parse.syntax",
      `the scope of a primary tag must be tag or shared: "${text}"`,
    );
  return { scope, ref: { name: anchorName(body.slice(colon + 1)) } };
}

/**
 * The group ledger name of `%shared:<name>` or `^shared:<name>`. An anchor of a group transaction,
 * `shared:<name>:<anchor>`, is only ever defined by conversion, and the name takes no period.
 */
function sharedName(text: string, name: string): AnchorRef {
  if (name.includes(":"))
    throw new BlockError(
      "parse.syntax",
      `"${text}" names a group transaction; only #shared: may name one`,
    );
  if (name.includes("/")) throw new BlockError("parse.syntax", `"${text}" cannot have a period`);
  return { scope: "shared", name: anchorName(name) };
}

/** `;; key: value`: 1 is everything up to the key, 2 the key, 3 the value. */
const META_KEY = /^(;;\s*)(\p{L}[\p{L}\p{Nd}_-]*):(?:\s+(.*))?$/u;

/** A Metadata value, or one line of it: unquoted when quoted; an unquoted `;` is an error. */
function metaValue(text: string): string {
  if (text.length > 1 && text.startsWith('"') && text.endsWith('"')) return unquote(text);
  if (text.includes(";"))
    throw new BlockError("parse.syntax", "a Metadata value with ; must be quoted");
  return text;
}

/**
 * `share @<entity> <ratio>` in a `module` declaration, returning `@<entity>`; the ratio is read
 * during normalization.
 */
function moduleShare(value: string): string {
  const m = /^@(\S+)\s+(\S+)$/.exec(value);
  if (!m) throw new BlockError("parse.syntax", `share takes @<entity> and a ratio: "${value}"`);
  identifier(entityError(m[1] ?? ""));
  if ((m[2] ?? "").startsWith("-"))
    throw new BlockError("parse.syntax", `a ratio cannot be negative: "${m[2] ?? ""}"`);
  return `@${m[1] ?? ""}`;
}

/** `map <account> -> <account>`, `map @<entity> -> @<entity>`, `map commodity <code> -> <code>`. */
function mapping(value: string): void {
  const m = mapOf(value);
  if (!m) throw new BlockError("parse.syntax", `map takes a name, "->" and a name: "${value}"`);
  const { from, to } = m;
  if (m.commodity) {
    identifier(commodityError(from));
    identifier(commodityError(to));
  } else if (from.startsWith("@") || to.startsWith("@")) {
    if (!from.startsWith("@") || !to.startsWith("@"))
      throw new BlockError("parse.syntax", `map an entity to an entity: "${value}"`);
    identifier(entityError(from.slice(1)));
    identifier(entityError(to.slice(1)));
  } else {
    identifier(accountError(from));
    identifier(accountError(to));
  }
}

// ---- Billing cycles (docs/dsl/records.md, "Billing cycles") ----

const UNITS = /^([1-9]\d*) (day|week|month|quarter|year)s?$/;
const DUE = /^(?:\+(\d+) days?|next-month ([1-9]|[12]\d|3[01]))$/;

// ---- Schedules and installment plans (docs/dsl/records.md, "Schedules" and "Installments") ----

const PLAN_OVERRIDES = ["date", "amount", "interest", "fee", "rate"] as const;
/** The properties of a plan that take one of a few words. */
const PLAN_WORDS: Readonly<Record<string, readonly string[]>> = {
  method: ["zero-rate", "amortized"],
  "periodic-rate": ["nominal", "effective"],
  "first-period": ["whole", "daily"],
  rounding: ["half-up", "half-even", "down"],
  absorb: ["last", "first"],
};

/** Checks one property of an installment plan that is not its cycle's. */
function planProperty(line: PropertyLine): void {
  const { key } = line;
  const value = tokensOf(line.value);
  const words = PLAN_WORDS[key];
  if (words && !words.includes(value))
    throw new BlockError("parse.syntax", `${key} is ${words.join(" or ")}, not "${value}"`);
  if (key === "rate") rateText(value);
  if (key === "principal" || key === "fee") moneyText(key, value);
  if (key === "follows") anchorName(value);
}

/** `3.5%`; the number is read during normalization. */
function rateText(value: string): void {
  if (!/^[^\s-]\S*%$/.test(value))
    throw new BlockError("parse.syntax", `a rate is a number and "%": "${value}"`);
}

/** An amount, as the value of a property. */
function moneyText(what: string, value: string): void {
  if (value === "") throw new BlockError("parse.syntax", `${what} needs an amount`);
  identifier(amountError(value));
}

/** Checks a record that has all its lines. */
function complete(block: Block): void {
  const { kind, seen, postings = [] } = block;
  if (kind !== "schedule" && kind !== "installment") return;
  if (postings.length === 0)
    throw new BlockError(
      "parse.syntax",
      `${kind === "schedule" ? "a schedule" : "an installment plan"} needs template lines`,
    );
  if (kind === "schedule") return;
  for (const key of ["principal", "count", "method"])
    if (!seen.has(key)) throw new BlockError("parse.syntax", `an installment plan needs ${key}`);
  const written = (key: string): PropertyLine[] =>
    block.lines.filter((l): l is PropertyLine => l.kind === "property" && l.key === key);
  const amortized = tokensOf(written("method")[0]?.value ?? "") === "amortized";
  if (amortized && !seen.has("rate"))
    throw new BlockError("parse.syntax", "method amortized needs a rate");
  for (const key of ["rate", "periodic-rate"])
    if (!amortized && seen.has(key))
      throw new BlockError("parse.unexpected-property", `method zero-rate does not take "${key}"`);
  if (!amortized && written("override").some((l) => tokensOf(l.value).split(" ")[1] === "rate"))
    throw new BlockError("parse.syntax", "method zero-rate has no rate to override");
  if (seen.has("follows") && (written("from").length > 1 || seen.has("every")))
    throw new BlockError("parse.syntax", "follows takes at most one from, and no every");
  const amounts = postings.filter((p) => p.slot?.name === "amount" && !p.slot.negated);
  if (amounts.length === 0)
    throw new BlockError("template.missing-slot", "a template line must hold amount");
  if (amounts.length > 1)
    throw new BlockError("parse.syntax", "one template line holds amount, not more");
}

type OverrideParam = "close" | "due" | (typeof PLAN_OVERRIDES)[number];

/** What the properties of a cycle written so far say about the next one. */
interface CycleState {
  readonly seen: Set<string>;
  /** Whether the current segment has its `every`; undefined before the first `from`. */
  every?: boolean;
}

/** Checks one property under `statement`, in the order written. */
function statementProperty(statement: CycleState, line: PropertyLine): void {
  const { key } = line;
  if (key === "follows" || key === "skip")
    throw new BlockError("parse.unexpected-property", `statement does not take "${key}"`);
  if (key !== "from" && key !== "every" && key !== "override") {
    if (statement.seen.has(key))
      throw new BlockError("parse.duplicate-property", `"${key}" is written twice`);
    statement.seen.add(key);
  }
  cycleProperty(statement, line, ["close", "due"]);
}

/**
 * Checks one property of a cycle, in the order written: under `statement`, on a schedule or on a plan.
 * `params` are the parameters its overrides take.
 */
function cycleProperty(
  cycle: CycleState,
  line: PropertyLine,
  params: readonly OverrideParam[],
): void {
  const { key } = line;
  // Tokens are separated by any run of spaces and tabs (docs/dsl/lexical.md, "Whitespace").
  const value = tokensOf(line.value);
  if (key === "from") {
    cycle.every = false;
    date(value, "from");
  } else if (key === "every") {
    if (cycle.every !== false)
      throw new BlockError(
        "parse.syntax",
        cycle.every === undefined
          ? "every comes after a from"
          : "a segment has one every; start another with from",
      );
    cycle.every = true;
    if (!UNITS.test(value))
      throw new BlockError("parse.syntax", `every takes a whole number and a unit: "${value}"`);
  } else if (key === "override") override(value, params);
  else if (key === "skip") selector(value);
  else if (key === "count" && !/^[1-9]\d*$/.test(value))
    throw new BlockError("parse.syntax", `count takes a whole number from 1: "${value}"`);
  else if (key === "until") date(value, "until");
  else if (key === "due" && !DUE.test(value))
    throw new BlockError("parse.syntax", `due is "+<n> days" or "next-month <day>": "${value}"`);
}

/** The tokens of a value, joined by single spaces. */
function tokensOf(text: string): string {
  return text.trim().split(/\s+/).join(" ");
}

/** A local date: `2026-01-25`. */
function date(text: string, what: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text))
    throw new BlockError("parse.syntax", `${what} takes a date: "${text}"`);
  const error = timeTextError(text, false);
  if (error) throw new BlockError("parse.invalid-time", error);
}

/** `override <selector> <parameter> <value>`: `close` and `date` take a date, `due` a due,
 * and the figures of a plan an amount. */
function override(text: string, params: readonly OverrideParam[]): void {
  const [periods = "", param = "", ...rest] = text.split(" ");
  const value = rest.join(" ");
  if (!(params as readonly string[]).includes(param) || value === "")
    throw new BlockError(
      "parse.syntax",
      `override takes periods, ${params.join(" or ")}, and a value: "${text}"`,
    );
  selector(periods);
  if (param === "close" || param === "date") date(value, param);
  else if (param === "rate") rateText(value);
  else if (param !== "due") moneyText(param, value);
  else if (!DUE.test(value))
    throw new BlockError("parse.syntax", `due is "+<n> days" or "next-month <day>": "${value}"`);
}

/** The periods a line selects: a label or a period number, or a range of either. */
function selector(text: string): void {
  const ends = text.split("..");
  if (ends.length > 2 || ends.some((e) => e === "") || /\s/.test(text))
    throw new BlockError("parse.syntax", `"${text}" is not a period or a range of periods`);
  const kinds = ends.map((e) => (period(e).startsWith("n") ? "n" : "label"));
  if (kinds.length === 2 && kinds[0] !== kinds[1])
    throw new BlockError("parse.syntax", `"${text}" mixes a label and a period number`);
}
