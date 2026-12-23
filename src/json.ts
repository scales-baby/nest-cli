/** A place in a file that does not parse. Never quotes the file, which may hold someone's keys. */
export class SyntaxProblem extends Error {
  readonly line: number;
  readonly column: number;

  constructor(text: string, at: number) {
    super("syntax");
    const before = text.slice(0, at).split("\n");
    this.line = before.length;
    this.column = before.at(-1)!.length + 1;
  }
}

/** Text to add at a position. Edits only ever add, so everything already in the file stays as it was. */
export type Edit = { at: number; text: string };

export type JsonNode = { value: unknown; start: number; end: number; members: JsonMember[] | null; trailingComma: boolean };
type JsonMember = { key: string; start: number; value: JsonNode };

const STRING = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"/y;
const PLAIN = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.+-])|(?:true|false|null)(?!\w)/y;
const SPACE = /[ \t\r\n]+/y;
const COMMENT = /\/\/[^\n]*|\/\*[^]*?\*\//y;

/** Reads JSON and remembers where everything is. `relaxed` also allows comments and trailing commas. */
export function parseJson(text: string, relaxed: boolean): JsonNode {
  let at = text.startsWith("﻿") ? 1 : 0;

  const fail = (): never => {
    throw new SyntaxProblem(text, at);
  };
  const take = (pattern: RegExp): string | null => {
    pattern.lastIndex = at;
    const found = pattern.exec(text)?.[0] ?? null;
    if (found !== null) at += found.length;
    return found;
  };
  const skip = () => {
    while (take(SPACE) !== null || (relaxed && take(COMMENT) !== null));
  };
  const string = (): string => JSON.parse(take(STRING) ?? fail());

  function list(close: string, item: () => void): boolean {
    at++;
    skip();
    let comma = false;
    while (text[at] !== close) {
      item();
      skip();
      comma = text[at] === ",";
      if (comma) at++;
      else if (text[at] !== close) fail();
      skip();
      if (comma && text[at] === close && !relaxed) fail();
    }
    at++;
    return comma;
  }

  function value(): JsonNode {
    const start = at;
    if (text[at] === "{") {
      const members: JsonMember[] = [];
      const trailingComma = list("}", () => {
        const from = at;
        const key = string();
        skip();
        if (text[at] !== ":") fail();
        at++;
        skip();
        members.push({ key, start: from, value: value() });
      });
      return { value: Object.fromEntries(members.map((member) => [member.key, member.value.value])), start, end: at, members, trailingComma };
    }
    if (text[at] === "[") {
      const items: unknown[] = [];
      const trailingComma = list("]", () => items.push(value().value));
      return { value: items, start, end: at, members: null, trailingComma };
    }
    const plain = text[at] === '"' ? string() : JSON.parse(take(PLAIN) ?? fail());
    return { value: plain, start, end: at, members: null, trailingComma: false };
  }

  skip();
  const root = value();
  skip();
  if (at < text.length) fail();
  return root;
}

const lineIndent = (text: string, at: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1))![0];
const startsLine = (text: string, at: number) => /^[ \t]*$/.test(text.slice(text.lastIndexOf("\n", at - 1) + 1, at));

/** The edits that add one member at the end of an object, in the style the file already uses. */
export function addMember(text: string, root: JsonNode, object: JsonNode, key: string, value: unknown): Edit[] {
  const members = object.members!;
  const last = members.at(-1);
  const comma: Edit[] = last && !object.trailingComma ? [{ at: last.value.end, text: "," }] : [];
  // After any comment, and before the space that leads to the closing brace.
  const inside = text.slice(object.start + 1, object.end - 1);
  const at = object.start + 1 + inside.trimEnd().length;

  if (root.members!.length && !text.trim().includes("\n")) {
    return [...comma, { at, text: `${JSON.stringify(key)}:${JSON.stringify(value)}` }];
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const top = root.members![0];
  const unit = (top && startsLine(text, top.start) && lineIndent(text, top.start)) || "  ";
  const outer = lineIndent(text, object.start);
  const indent = members[0] && startsLine(text, members[0].start) ? lineIndent(text, members[0].start) : outer + unit;
  const body = `${JSON.stringify(key)}: ${JSON.stringify(value, null, unit)}`.replaceAll("\n", eol + indent);
  const closing = text.slice(at, object.end - 1).includes("\n") ? "" : eol + outer;
  return [...comma, { at, text: eol + indent + body + closing }];
}
