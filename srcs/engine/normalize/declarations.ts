// Normalization step 2: ledger settings, account roots, commodities, accounts, entities and
// metadata keys as declared. Only the root module's declarations take effect
// (docs/core/modules.md, "Declarations in included modules"). A commodity, account, account root,
// entity or metadata key declared twice keeps its first declaration (docs/core/ledger.md,
// "Duplicate declarations"). Accounts inside an obligation account inherit its settings
// (docs/core/accounts.md, "Obligation and pad settings"); commodities inherit from the commodities
// above them (docs/core/commodities.md, "Commodity hierarchy").

import type {
  Account,
  AccountRoot,
  AccountType,
  Commodity,
  CommodityAlias,
  Entity,
  Id,
  LedgerSettings,
  MetadataKey,
  MetadataType,
  ObligationKind,
  SharedAccount,
} from "../../data/model/types.js";
import { BUILTIN_KEYS } from "../../data/model/metadata.js";
import { mapOf, sourceOf } from "../../data/raw/include.js";
import { obligationPlaceIn, rootType } from "../../data/model/account.js";
import type { DeclarationData } from "../../data/raw/model.js";
import type { Diagnostic, SourcePath, SourceSpan } from "../../data/source/source.js";
import {
  isSettingName,
  readSetting,
  type SettingName,
  type SettingValues,
} from "../../data/model/settings.js";
import { aliasTableOf, type AliasEntry, type AliasTable } from "../../data/values/number.js";
import { diagnostic } from "../../data/source/diagnostics.js";
import { cycleOf } from "./cycles.js";
import { metaFrom, type SourcedItem } from "./shared.js";

/** A declaration with its module. */
interface Sourced {
  readonly d: DeclarationData;
  readonly source: SourcePath;
}

/** Names a place for messages, such as `main.hueke:3`. */
export type Where = (source: SourcePath, span: SourceSpan | undefined) => string;

export interface Declarations {
  readonly settings: LedgerSettings;
  readonly roots: Map<string, AccountRoot>;
  readonly commodities: Map<Id, Commodity>;
  readonly accounts: Map<Id, Account>;
  readonly entities: Map<Id, Entity>;
  /** The built-in metadata keys, then the declared ones. */
  readonly metadataKeys: ReadonlyMap<string, MetadataKey>;
  readonly aliases: AliasTable;
  /** The module of each declared account, for its diagnostics. */
  readonly accountSources: Map<Id, SourcePath>;
  /** Where `option income-expense` is written, when it took effect. */
  readonly incomeExpenseAt?: { readonly source: SourcePath; readonly span?: SourceSpan };
}

const BUILTIN_ROOTS: readonly [string, AccountType][] = [
  ["Assets", "asset"],
  ["Liabilities", "liability"],
  ["Equity", "equity"],
  ["Income", "income"],
  ["Expenses", "expense"],
];
/** The kinds of declaration this step reads; a group ledger may hold them too. */
export const DECLARATIONS: ReadonlySet<string> = new Set([
  "option",
  "account-root",
  "commodity",
  "account",
  "entity",
  "metadata",
]);

/**
 * The declarations of the module `root` and the modules it includes. For a group ledger,
 * `inherited` holds the referring ledger's settings, which those it does not write take
 * (docs/core/modules.md, "Referenced modules").
 */
export function collectDeclarations(
  items: readonly SourcedItem[],
  root: SourcePath,
  options: { readonly timezone?: string; readonly strict?: boolean },
  where: Where,
  out: Diagnostic[],
  inherited?: LedgerSettings,
): Declarations {
  const report = (code: Parameters<typeof diagnostic>[0], message: string, at: Sourced): void => {
    out.push(diagnostic(code, message, at.source, at.d.span));
  };
  const declarations: Sourced[] = [];
  for (const { item, source } of items) {
    if (
      item.kind === "transaction" ||
      item.kind === "balance" ||
      item.kind === "price" ||
      !DECLARATIONS.has(item.kind)
    )
      continue;
    if (source === root) declarations.push({ d: item, source });
    else
      report(
        "module.ignored-declaration",
        `${item.kind} ${item.args[0] ?? ""} is ignored: only the root module's declarations take effect`,
        { d: item, source },
      );
  }
  const kind = (k: DeclarationData["kind"]): Sourced[] =>
    declarations.filter((x) => x.d.kind === k);
  /**
   * Reads the first declaration of each name of a kind, in order, and returns them by name; a later
   * one of the same name is reported.
   */
  const firsts = (
    k: DeclarationData["kind"],
    read: (name: string, at: Sourced) => void,
  ): Map<string, Sourced> => {
    const declared = new Map<string, Sourced>();
    for (const at of kind(k)) {
      const [name = ""] = at.d.args;
      const first = declared.get(name);
      if (first) {
        report(
          "declaration.duplicate",
          `${k} ${name} is declared again; the first declaration (${where(first.source, first.d.span)}) is used`,
          at,
        );
        continue;
      }
      declared.set(name, at);
      read(name, at);
    }
    return declared;
  };

  // ---- Roots first: the merged root of option income-expense must not name a root ----
  // The parser has checked the shape of each account-root.
  const roots = new Map<string, AccountRoot>(
    BUILTIN_ROOTS.map(([name, type]) => [name, { name, type, builtin: true }]),
  );
  firsts("account-root", (name, at) => {
    const [, type = ""] = at.d.args;
    roots.set(name, { name, type: type as AccountType, builtin: false });
  });

  // ---- Options ----
  const byName = new Map<SettingName, Sourced[]>();
  for (const at of kind("option")) {
    const [name] = at.d.args;
    if (name === undefined || !isSettingName(name)) {
      report("option.unknown", `unknown option "${name ?? ""}"`, at);
      continue;
    }
    const list = byName.get(name);
    if (list) list.push(at);
    else byName.set(name, [at]);
  }
  /** The value written once, read; undefined when not written, written twice or invalid. */
  const read = <N extends SettingName>(
    name: N,
  ): { value: SettingValues[N]; at: Sourced } | undefined => {
    const list = byName.get(name);
    if (!list) return undefined;
    const [first, ...rest] = list;
    if (!first) return undefined;
    // A setting written more than once is dropped, every writing of it, so the result does not
    // depend on their order.
    for (const d of rest) report("option.duplicate", `option ${name} is written more than once`, d);
    if (rest.length > 0) return undefined;
    const text = first.d.args[1] ?? "";
    const valid = readSetting(name, text);
    if (valid) return { value: valid.value, at: first };
    report("option.invalid-value", `"${text}" is not a valid value of option ${name}`, first);
    return undefined;
  };

  let timezone = read("timezone")?.value;
  if (timezone === undefined) {
    if (inherited) timezone = inherited.timezone;
    else if (options.timezone !== undefined) timezone = options.timezone;
    else if (!byName.has("timezone"))
      out.push(diagnostic("option.missing-timezone", "no default time zone: using UTC", root));
  }

  let decimalMark = read("decimal-mark")?.value;
  let groupMark = read("group-mark")?.value;
  if (decimalMark !== undefined && decimalMark === groupMark) {
    const at = byName.get("decimal-mark")?.[0];
    if (at) report("option.invalid-number-format", "decimal-mark and group-mark are the same", at);
    decimalMark = inherited?.decimalMark ?? ".";
    groupMark = inherited?.groupMark ?? ",";
  }
  // When only one mark takes effect, the other's default gives way to it.
  if (inherited && decimalMark === undefined && groupMark === undefined) {
    decimalMark = inherited.decimalMark;
    groupMark = inherited.groupMark;
  }
  if (decimalMark === undefined)
    decimalMark =
      inherited && inherited.decimalMark !== groupMark
        ? inherited.decimalMark
        : groupMark === "."
          ? ","
          : ".";
  if (groupMark === undefined)
    groupMark =
      inherited && inherited.groupMark !== decimalMark
        ? inherited.groupMark
        : decimalMark === ","
          ? "."
          : ",";

  const weekStart = read("week-start")?.value ?? inherited?.weekStart ?? "monday";

  let strict = read("strict")?.value ?? inherited?.strict ?? [];
  if (options.strict) strict = ["account", "commodity", "entity"];

  // `on [<name>]`: income and expense roots are shown under one merged root (docs/core/accounts.md).
  // The name must not be an account root; whether accounts in use take it is checked once they
  // are known.
  const ie = read("income-expense");
  // An inherited merged root gives way to an account root of the same name.
  let incomeExpenseRoot =
    inherited?.incomeExpenseRoot !== undefined && !roots.has(inherited.incomeExpenseRoot)
      ? inherited.incomeExpenseRoot
      : undefined;
  if (ie) {
    if (roots.has(ie.value))
      report("option.invalid-root", `${ie.value} is already an account root`, ie.at);
    else incomeExpenseRoot = ie.value;
  }

  const padAccount = read("pad-account")?.value ?? inherited?.padAccount;
  const settings: LedgerSettings = {
    timezone: timezone ?? "UTC",
    ...(padAccount !== undefined && { padAccount }),
    weekStart,
    strict,
    ...(incomeExpenseRoot !== undefined && { incomeExpenseRoot }),
    decimalMark,
    groupMark,
  };

  const accountSources = new Map<Id, SourcePath>();
  const property = (d: DeclarationData, key: string): string | undefined => {
    const line = d.lines.find((l) => l.kind === "property" && l.key === key);
    return line?.kind === "property" ? line.value : undefined;
  };

  // ---- Commodities and aliases ----
  // The parser has checked each precision and alias line.
  const commodities = new Map<Id, Commodity>();
  const aliasEntries: (AliasEntry & { at: Sourced })[] = [];
  const commodityDeclared = firsts("commodity", (id, at) => {
    let item = false;
    let precision: number | undefined;
    const aliases: CommodityAlias[] = [];
    for (const line of at.d.lines) {
      if (line.kind !== "property") continue;
      if (line.key === "item") item = true;
      else if (line.key === "precision") precision = Number(line.value);
      else if (line.key === "alias") {
        const [text = "", position] = line.value.split(/\s+/);
        const alias: CommodityAlias = { text, position: position as "prefix" | "suffix" };
        aliases.push(alias);
        aliasEntries.push({ ...alias, owner: id, at });
      }
    }
    const displayName = property(at.d, "display-name");
    const format = property(at.d, "format");
    commodities.set(
      id,
      makeCommodity(id, {
        ...(at.d.span && { span: at.d.span }),
        item,
        precision: item ? 0 : (precision ?? 0),
        precisionWritten: item || precision !== undefined,
        aliases,
        ...(displayName !== undefined && { displayName }),
        ...(format !== undefined && { format }),
        meta: metaFrom(at.d.lines, at.d.trailer),
      }),
    );
  });
  // Commodities above come first, so each takes what they have already inherited.
  const own = new Map(commodities);
  for (const c of byDepth(commodities.values()))
    commodities.set(c.id, inheritCommodity(c, commodities));
  for (const [id, at] of commodityDeclared) {
    const c = commodities.get(id);
    const written = own.get(id);
    if (!c || !written) continue;
    if (c.item && !written.item && written.precisionWritten)
      report(
        "commodity.item-precision",
        `${id} is under an item commodity; its precision is not used`,
        at,
      );
  }
  // A conflicting alias is not loaded for any declaration; amounts read as if it were not declared.
  // One equal to a code is reported on every declaration that writes it; one written by several
  // declarations, on each after the first.
  const { table: aliasTable, conflicts } = aliasTableOf(aliasEntries, (t) => commodities.has(t));
  for (const group of conflicts) {
    const isCode = group[0] !== undefined && commodities.has(group[0].text);
    for (const o of isCode ? group : group.slice(1))
      report("commodity.alias-conflict", `alias "${o.text}" of ${o.owner} is already used`, o.at);
  }

  // ---- Accounts ----
  const accounts = new Map<Id, Account>();
  const accountDeclared = firsts("account", (id, at) => {
    const primary = property(at.d, "primary");
    const displayName = property(at.d, "display-name");
    const obligation = property(at.d, "obligation") as ObligationKind | undefined;
    const padAccount = property(at.d, "pad-account");
    const shared = sharedOf(at, rootType(roots, id) === "shared", report);
    const statement = statementOf(at, settings.weekStart, out);
    const account = makeAccount(id, roots, {
      ...(at.d.span && { span: at.d.span }),
      ...(at.d.anchor && { anchor: at.d.anchor.name }),
      ...(displayName !== undefined && { displayName }),
      ...(primary !== undefined && { primaryCommodity: primary }),
      ...(obligation !== undefined && { obligation }),
      ...(padAccount !== undefined && { padAccount }),
      ...(shared && { shared }),
      ...(statement && { statement }),
      meta: metaFrom(at.d.lines, at.d.trailer),
    });
    accounts.set(id, account);
    accountSources.set(id, at.source);
  });

  // An `obligation` inside an obligation account takes no effect; outer accounts come first.
  const effective = new Map<Id, Account>();
  const nested = new Set<Id>();
  for (const a of byDepth([...accounts.values()].filter((a) => a.obligation !== undefined))) {
    const place = obligationPlaceIn(a.id, effective);
    if (place === undefined) {
      effective.set(a.id, a);
      continue;
    }
    const at = accountDeclared.get(a.id);
    nested.add(a.id);
    if (at)
      report(
        "obligation.nested",
        `${a.id} is inside the obligation account ${place.root}; its obligation takes no effect`,
        at,
      );
  }
  // An obligation has no sub-accounts: declaring one is reported, once.
  for (const [id, at] of accountDeclared) {
    const place = obligationPlaceIn(id, effective);
    if (place?.kind === "nested" && !nested.has(id))
      report(
        "obligation.nested",
        `${id} is inside the obligation ${place.obligation}; an obligation has no sub-accounts`,
        at,
      );
  }
  for (const [id, a] of accounts) {
    if (effective.has(id)) continue;
    const { obligation, ...rest } = a;
    accounts.set(id, inherit(rest, effective));
  }

  // ---- Entities ----
  const entities = new Map<Id, Entity>();
  firsts("entity", (id, at) => {
    const displayName = property(at.d, "display-name");
    const entity: Entity = {
      id,
      ...(at.d.span && { span: at.d.span }),
      ...(displayName !== undefined && { displayName }),
      meta: metaFrom(at.d.lines, at.d.trailer),
    };
    entities.set(id, entity);
  });

  // ---- Metadata keys ----
  // The parser has checked each type, and that choices go with the type `choice`.
  const metadataKeys = new Map(BUILTIN_KEYS.map((k) => [k.key, k]));
  firsts("metadata", (key, at) => {
    const type =
      (property(at.d, "type") as MetadataType | undefined) ?? metadataKeys.get(key)?.type;
    const displayName = property(at.d, "display-name");
    const choices = at.d.lines.flatMap((l) =>
      l.kind === "property" && l.key === "choice" ? [l.value] : [],
    );
    metadataKeys.set(key, {
      key,
      ...(at.d.span && { span: at.d.span }),
      ...(type !== undefined && { type }),
      ...(type === "choice" && { choices }),
      ...(displayName !== undefined && { displayName }),
      meta: metaFrom(at.d.lines, at.d.trailer),
    });
  });

  return {
    settings,
    roots,
    commodities,
    accounts,
    entities,
    metadataKeys,
    aliases: aliasTable,
    accountSources,
    ...(ie &&
      incomeExpenseRoot === ie.value && {
        incomeExpenseAt: { source: ie.at.source, ...(ie.at.d.span && { span: ie.at.d.span }) },
      }),
  };
}

/**
 * An account's billing cycle (docs/core/cycles.md, "Billing cycles"): undefined without
 * `statement`, without an anchor (`statement.missing-anchor`), or when the cycle is incomplete.
 */
function statementOf(
  at: Sourced,
  weekStart: LedgerSettings["weekStart"],
  out: Diagnostic[],
): Account["statement"] {
  const line = at.d.lines.find((l) => l.kind === "property" && l.key === "statement");
  if (line?.kind !== "property") return undefined;
  const report = (code: Parameters<typeof diagnostic>[0], message: string, span?: SourceSpan) =>
    out.push(diagnostic(code, message, at.source, span ?? at.d.span));
  if (at.d.anchor === undefined || at.d.anchor.scope !== undefined) {
    report(
      "statement.missing-anchor",
      `${at.d.args[0] ?? ""} has a statement but no anchor; it has no billing cycle`,
    );
    return undefined;
  }
  return cycleOf(line.children ?? [], line.span, weekStart, report);
}

const SHARED_PROPERTIES = new Set(["source", "self", "map"]);

/**
 * What a shared account refers to (docs/core/group-ledgers.md, "Shared accounts"): undefined when
 * `source` or `self` is missing, or when the account is not a shared account, whose `source`,
 * `self` and `map` are ignored. The parser has checked the shape of each line.
 */
function sharedOf(
  at: Sourced,
  isShared: boolean,
  report: (code: Parameters<typeof diagnostic>[0], message: string, at: Sourced) => void,
): SharedAccount | undefined {
  const id = at.d.args[0] ?? "";
  const lines = at.d.lines.filter((l) => l.kind === "property" && SHARED_PROPERTIES.has(l.key));
  if (!isShared) {
    if (lines.length > 0)
      report(
        "shared.wrong-account",
        `${id} is not a shared account; its source, self and map are ignored`,
        at,
      );
    return undefined;
  }
  let source: ReturnType<typeof sourceOf>;
  let self: Id | undefined;
  const accountMap: (readonly [Id, Id])[] = [];
  const entityMap: Record<Id, Id> = {};
  const commodityMap: Record<Id, Id> = {};
  for (const line of lines) {
    if (line.kind !== "property") continue;
    if (line.key === "source") source = sourceOf(line.value);
    else if (line.key === "self") self = line.value.slice(1);
    else {
      const { commodity = false, from = "", to = "" } = mapOf(line.value) ?? {};
      if (commodity) commodityMap[from] ??= to;
      else if (from.startsWith("@")) entityMap[from.slice(1)] ??= to.slice(1);
      else accountMap.push([from, to]);
    }
  }
  if (source === undefined || self === undefined) {
    report(
      "shared.missing-source",
      `shared account ${id} needs both source and self; nothing converts`,
      at,
    );
    return undefined;
  }
  return {
    source: source.path,
    as: source.as,
    ...(source.primary && { primary: true as const }),
    self,
    accountMap,
    entityMap,
    commodityMap,
  };
}

/**
 * An account inside an obligation account takes its `obligation`, and its `pad-account` unless it
 * declares one. `obligations` holds the accounts that may be obligation accounts.
 */
export function inherit(account: Account, obligations: ReadonlyMap<Id, Account>): Account {
  const place = obligationPlaceIn(account.id, obligations);
  const root = place && obligations.get(place.root);
  if (!root?.obligation) return account;
  const padAccount = account.padAccount ?? root.padAccount;
  return {
    ...account,
    obligation: root.obligation,
    ...(padAccount !== undefined && { padAccount }),
  };
}

/** A commodity with its parent; the other fields are as for one used without a declaration. */
function makeCommodity(id: Id, extra: Partial<Commodity> = {}): Commodity {
  const parent = parentOf(id);
  return {
    id,
    ...(parent !== undefined && { parent }),
    item: false,
    precision: 0,
    precisionWritten: false,
    aliases: [],
    meta: {},
    ...extra,
  };
}

/**
 * A commodity as the ledger settles it: as declared, or created as used without a declaration,
 * inheriting from the declared commodities above it; a precision neither declared nor inherited is
 * inferred from `decimals`, the most decimal places among its loaded amounts.
 */
export function settledCommodity(
  id: Id,
  declared: ReadonlyMap<Id, Commodity>,
  decimals: number | undefined,
): Commodity {
  const c = declared.get(id) ?? inheritCommodity(makeCommodity(id), declared);
  return c.precisionWritten ? c : { ...c, precision: decimals ?? 0 };
}

/**
 * `c` with `item`, `precision` and `format` taken from the nearest declared commodity above it
 * when it does not have them (docs/core/commodities.md, "Commodity hierarchy"). `declared` holds
 * the declared commodities, those above `c` already with what they inherit.
 */
function inheritCommodity(c: Commodity, declared: ReadonlyMap<Id, Commodity>): Commodity {
  let above: Commodity | undefined;
  for (let id = c.parent; id !== undefined && !above; id = parentOf(id)) above = declared.get(id);
  if (!above) return c;
  const out: { -readonly [K in keyof Commodity]: Commodity[K] } = { ...c };
  if (above.item) Object.assign(out, { item: true, precision: 0, precisionWritten: true });
  else if (!c.precisionWritten && above.precisionWritten)
    Object.assign(out, { precision: above.precision, precisionWritten: true });
  if (c.format === undefined && above.format !== undefined) out.format = above.format;
  return out;
}

function parentOf(id: Id): Id | undefined {
  const colon = id.lastIndexOf(":");
  return colon > 0 ? id.slice(0, colon) : undefined;
}

/** Commodities or accounts, those with fewer segments first. */
function byDepth<T extends { readonly id: Id }>(items: Iterable<T>): T[] {
  return [...items].sort((a, b) => a.id.split(":").length - b.id.split(":").length);
}

export function makeAccount(
  id: Id,
  roots: ReadonlyMap<string, AccountRoot>,
  extra: Partial<Account> = {},
): Account {
  const parent = parentOf(id);
  const type = rootType(roots, id);
  return {
    id,
    ...(type && { type }),
    ...(parent !== undefined && { parent }),
    meta: {},
    ...extra,
  };
}
