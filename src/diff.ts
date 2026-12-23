import type { Edit } from "./json.js";

type Piece = { text: string; ours: boolean };

/** Brackets and the names this tool looks for are safe to show. Anything else in the file could be a key. */
const STRUCTURE = /^(?:[\s{}[\],]|"(?:mcpServers|servers)"\s*:)*$/;

function show({ text, ours }: Piece): string {
  if (ours || STRUCTURE.test(text)) return text;
  return `${/^\s*/.exec(text)![0]}[hidden]`;
}

/** What the edits change, line by line. Only added text is shown: the rest of the file is replaced by [hidden]. */
export function diffText(path: string, before: string | null, edits: Edit[]): string {
  const pieces: Piece[] = [];
  let from = 0;
  for (const { at, text } of edits) {
    pieces.push({ text: before?.slice(from, at) ?? "", ours: false }, { text, ours: true });
    from = at;
  }
  pieces.push({ text: before?.slice(from) ?? "", ours: false });

  const after: Piece[][] = [[]];
  for (const { text, ours } of pieces) {
    text.split("\n").forEach((part, index) => {
      if (index) after.push([]);
      if (part) after.at(-1)!.push({ text: part.replace(/\r$/, ""), ours });
    });
  }
  const old = before ? before.split("\n").map((line) => line.replace(/\r$/, "")) : [];
  const now = after.map((line) => line.map((piece) => piece.text).join(""));
  // The end of a file is not a line of its own.
  if (old.at(-1) === "") old.pop();
  if (now.at(-1) === "") now.pop();

  let head = 0;
  while (head < old.length && old[head] === now[head]) head++;
  // Stops at the last added line, so an added server is shown whole.
  const rest = now.length - 1 - after.findLastIndex((line) => line.some((piece) => piece.ours));
  let tail = 0;
  while (tail < Math.min(old.length - head, rest) && old.at(-1 - tail) === now.at(-1 - tail)) tail++;
  const removed = old.slice(head, old.length - tail).map((line) => `-${show({ text: line, ours: false })}`);
  const added = after.slice(head, now.length - tail).map((line) => `+${line.map(show).join("")}`);
  const range = (count: number) => `${count ? head + 1 : head}${count === 1 ? "" : `,${count}`}`;
  return [
    before === null ? "--- /dev/null" : `--- ${path}`,
    `+++ ${path}`,
    `@@ -${range(removed.length)} +${range(added.length)} @@`,
    ...removed,
    ...added,
  ].join("\n");
}
