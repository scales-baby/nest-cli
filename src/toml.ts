import { SyntaxProblem } from "./json.js";

/**
 * Reads TOML 1.0, and the looser inline tables, escapes and times of 1.1. It is here to prove
 * that a Codex config file is sound before and after a table is added to it.
 */
type Value = string | number | bigint | boolean | TomlDate | Value[] | Table | TableList;

/** How a table came to be, which decides who may still add to it. */
type Kind = "implied" | "header" | "dotted" | "inline";

class TomlDate {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

class TableList {
  readonly tables: Table[] = [];
}

class Table {
  kind: Kind;
  readonly items = new Map<string, Value>();
  constructor(kind: Kind) {
    this.kind = kind;
  }
}

const BLANK = /[ \t]+/y;
const COMMENT = /#[^\u0000-\u0008\u000a-\u001f\u007f]*/y;
const NEWLINE = /\r?\n/y;
const BARE_KEY = /[A-Za-z0-9_-]+/y;
const LITERAL = /'[^\u0000-\u0008\u000a-\u001f\u007f']*'/y;
const LITERAL_BLOCK = /'''(?:\r?\n)?((?:'{0,2}(?:[^\u0000-\u0008\u000b-\u001f\u007f'\n]|\r?\n))*'{0,2})'''/y;
const BASIC = /"((?:[^\u0000-\u0008\u000a-\u001f\u007f"\\]|\\[^\r\n])*)"/y;
const BASIC_BLOCK = /"""(?:\r?\n)?((?:"{0,2}(?:[^\u0000-\u0008\u000b-\u001f\u007f"\\\n]|\r?\n|\\(?:[ \t]*\r?\n|[^\r\n])))*"{0,2})"""/y;
const WORD = /[+-]?[A-Za-z0-9_][A-Za-z0-9_.+:-]*/y;
const TIME_AFTER_SPACE = / \d\d:[0-9.:Zz+-]+/y;

const INTEGER = /^[+-]?(?:0|[1-9](?:_?\d)*)$/;
const RADIX = /^0(?:x[\da-fA-F](?:_?[\da-fA-F])*|o[0-7](?:_?[0-7])*|b[01](?:_?[01])*)$/;
const FLOAT = /^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?$/;
const DATE = /^(\d{4})-(\d\d)-(\d\d)(?:[Tt ](.+))?$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d(?::(?:[0-5]\d|60)(?:\.\d+)?)?$/;
const OFFSET = /(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\u001b", '"': '"', "\\": "\\" };

/** Null when an escape is not allowed. */
function unescape(text: string): string | null {
  let bad = false;
  const plain = text.replace(/\\(?:([ \t]*\r?\n)[ \t\r\n]*|u([\da-fA-F]{4})|U([\da-fA-F]{8})|x([\da-fA-F]{2})|([^]))/g, (_all, fold, u, big, x, letter) => {
    if (fold !== undefined) return "";
    const digits = u ?? big ?? x;
    if (digits === undefined) {
      bad ||= !Object.hasOwn(ESCAPES, letter);
      return ESCAPES[letter] ?? "";
    }
    const point = Number.parseInt(digits, 16);
    if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) {
      bad = true;
      return "";
    }
    return String.fromCodePoint(point);
  });
  return bad ? null : plain;
}

/** Numbers, true, false and dates. Null when it is none of them. */
function word(text: string): Value | null {
  if (text === "true" || text === "false") return text === "true";
  if (/^[+-]?inf$/.test(text)) return text.startsWith("-") ? -Infinity : Infinity;
  if (/^[+-]?nan$/.test(text)) return NaN;
  const digits = text.replaceAll("_", "");
  if (INTEGER.test(text)) return BigInt(digits.replace(/^\+/, ""));
  if (RADIX.test(text)) return BigInt(digits);
  if (FLOAT.test(text)) return Number(digits);
  if (TIME.test(text)) return new TomlDate(text);
  const date = DATE.exec(text);
  if (!date) return null;
  const [year, month, day] = date.slice(1, 4).map(Number) as [number, number, number];
  const real = new Date(Date.UTC(2000, month - 1, day));
  real.setUTCFullYear(year, month - 1, day);
  if (real.getUTCMonth() !== month - 1 || real.getUTCDate() !== day) return null;
  return date[4] === undefined || TIME.test(date[4].replace(OFFSET, "")) ? new TomlDate(text) : null;
}

function plain(value: Value): unknown {
  if (value instanceof Table) return Object.fromEntries([...value.items].map(([key, item]) => [key, plain(item)]));
  if (value instanceof TableList) return value.tables.map(plain);
  return Array.isArray(value) ? value.map(plain) : value;
}

export function parseToml(text: string): Record<string, unknown> {
  let at = text.startsWith("﻿") ? 1 : 0;

  const fail = (from = at): never => {
    throw new SyntaxProblem(text, from);
  };
  const match = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    if (found) at += found[0].length;
    return found;
  };
  const eat = (wanted: string): boolean => {
    const here = text.startsWith(wanted, at);
    if (here) at += wanted.length;
    return here;
  };
  const skipLines = () => {
    while (match(BLANK) || match(COMMENT) || match(NEWLINE));
  };
  const endLine = () => {
    match(BLANK);
    match(COMMENT);
    if (at < text.length && !match(NEWLINE)) fail();
  };
  const basic = (pattern: RegExp): string => {
    const from = at;
    const found = match(pattern) ?? fail();
    return unescape(found[1]!) ?? fail(from);
  };

  function path(): string[] {
    const keys: string[] = [];
    do {
      match(BLANK);
      keys.push(text[at] === '"' ? basic(BASIC) : text[at] === "'" ? (match(LITERAL) ?? fail())[0].slice(1, -1) : (match(BARE_KEY) ?? fail())[0]);
      match(BLANK);
    } while (eat("."));
    return keys;
  }

  function assign(table: Table): void {
    const from = at;
    const keys = path();
    if (!eat("=")) fail();
    match(BLANK);
    const name = keys.pop()!;
    let into = table;
    for (const key of keys) {
      const next = into.items.get(key) ?? new Table("dotted");
      if (!(next instanceof Table) || next.kind === "header" || next.kind === "inline") return fail(from);
      next.kind = "dotted";
      into.items.set(key, next);
      into = next;
    }
    if (into.items.has(name)) fail(from);
    into.items.set(name, value());
  }

  /** The inside of [ ] or { }, with commas between and one allowed at the end. */
  function list(close: string, item: () => void): void {
    at++;
    skipLines();
    while (!eat(close)) {
      item();
      skipLines();
      if (!eat(",") && text[at] !== close) fail();
      skipLines();
    }
  }

  function value(): Value {
    if (text.startsWith('"""', at)) return basic(BASIC_BLOCK);
    if (text.startsWith("'''", at)) return (match(LITERAL_BLOCK) ?? fail())[1]!;
    if (text[at] === '"') return basic(BASIC);
    if (text[at] === "'") return (match(LITERAL) ?? fail())[0].slice(1, -1);
    if (text[at] === "[") {
      const items: Value[] = [];
      list("]", () => items.push(value()));
      return items;
    }
    if (text[at] === "{") {
      const table = new Table("header");
      list("}", () => assign(table));
      table.kind = "inline";
      return table;
    }
    const from = at;
    let found = (match(WORD) ?? fail())[0];
    if (/^\d{4}-\d\d-\d\d$/.test(found)) found += match(TIME_AFTER_SPACE)?.[0] ?? "";
    return word(found) ?? fail(from);
  }

  function header(): Table {
    const from = at;
    const many = eat("[[");
    if (!many) at++;
    const keys = path();
    if (!eat(many ? "]]" : "]")) fail();
    const name = keys.pop()!;
    let into = root;
    for (const key of keys) {
      const next = into.items.get(key) ?? new Table("implied");
      if (!into.items.has(key)) into.items.set(key, next);
      if (next instanceof TableList) into = next.tables.at(-1)!;
      else if (next instanceof Table && next.kind !== "inline") into = next;
      else return fail(from);
    }
    const existing = into.items.get(name);
    if (many) {
      const tables = existing ?? new TableList();
      if (!(tables instanceof TableList)) return fail(from);
      into.items.set(name, tables);
      const table = new Table("header");
      tables.tables.push(table);
      return table;
    }
    const table = existing ?? new Table("implied");
    if (!(table instanceof Table) || table.kind !== "implied") return fail(from);
    table.kind = "header";
    into.items.set(name, table);
    return table;
  }

  const root = new Table("header");
  let current = root;
  skipLines();
  while (at < text.length) {
    if (text[at] === "[") current = header();
    else assign(current);
    endLine();
    skipLines();
  }
  return plain(root) as Record<string, unknown>;
}
