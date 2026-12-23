import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Result } from "./commands.js";
import { realPath, SITE, type Env } from "./config.js";
import { diffText } from "./diff.js";
import { NestError, usage } from "./errors.js";
import { clean, visible } from "./format.js";
import { addMember, parseJson, SyntaxProblem, type Edit } from "./json.js";
import { parseToml } from "./toml.js";

const NAME = "nest";

/**
 * Claude Desktop's file only takes servers that run on the computer, so this small program
 * passes messages on and does the browser sign-in. The version is fixed, so a later release
 * of someone else's package never runs without a change here.
 */
const BRIDGE = "mcp-remote@0.19.0";

type Client = {
  label: string;
  format: "json" | "toml";
  /** The client itself refuses comments in this file. */
  strict?: true;
  file(env: Env): string;
  /** The setting that holds the servers. */
  container(path: string): string;
  entry(url: string, path: string): Record<string, unknown>;
  next: string;
};

const fromEnv = (value: string | undefined, otherwise: string) => (value && isAbsolute(value) ? value : otherwise);
const inHome = (...parts: string[]) => join(homedir(), ...parts);

/** VS Code's older mcp.json files, in a profile or a .vscode folder, name things differently. */
const isEditorFile = (path: string) => basename(path) === "mcp.json";

const CLIENTS: Record<string, Client> = {
  "claude-desktop": {
    label: "Claude Desktop",
    format: "json",
    strict: true,
    file(env) {
      const root =
        process.platform === "darwin"
          ? inHome("Library", "Application Support")
          : process.platform === "win32"
            ? fromEnv(env.APPDATA, inHome("AppData", "Roaming"))
            : fromEnv(env.XDG_CONFIG_HOME, inHome(".config"));
      return join(root, "Claude", "claude_desktop_config.json");
    },
    container: () => "mcpServers",
    entry: (url) => ({ command: "npx", args: ["-y", BRIDGE, url] }),
    next: "Quit Claude Desktop and open it again. Your browser opens so you can sign in to Nest.",
  },
  cursor: {
    label: "Cursor",
    format: "json",
    file: () => inHome(".cursor", "mcp.json"),
    container: () => "mcpServers",
    entry: (url) => ({ url }),
    next: "Restart Cursor, open its MCP settings and sign in next to nest.",
  },
  codex: {
    label: "Codex",
    format: "toml",
    file: (env) => join(fromEnv(env.CODEX_HOME, inHome(".codex")), "config.toml"),
    container: () => "mcp_servers",
    entry: (url) => ({ url }),
    next: `Sign in with: codex mcp login ${NAME}`,
  },
  vscode: {
    label: "VS Code",
    format: "json",
    file: (env) => join(fromEnv(env.COPILOT_HOME, inHome(".copilot")), "mcp-config.json"),
    container: (path) => (isEditorFile(path) ? "servers" : "mcpServers"),
    entry: (url, path) => ({ type: "http", url, ...(isEditorFile(path) ? {} : { tools: ["*"] }) }),
    next: 'In VS Code, run "Chat: Open Customizations", choose MCP Servers and sign in next to nest.',
  },
};

export const CLIENT_NAMES = Object.keys(CLIENTS);

const isTable = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** True for either Nest address, however the entry reaches it. */
function reachesNest(entry: unknown, server: string): boolean {
  if (!isTable(entry)) return false;
  const places = [entry.url, entry.serverUrl, ...(Array.isArray(entry.args) ? entry.args : [])];
  return places.some((place) => typeof place === "string" && [`${server}/mcp`, `${server}/api/mcp`].includes(place.replace(/\/+$/, "")));
}

type Plan = { edits: Edit[]; others: number; already: string | null };

function plan(text: string, client: Client, path: string, server: string, usual: boolean): Plan {
  const container = client.container(path);
  const entry = client.entry(`${server}/mcp`, path);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const json = client.format === "json";
  const read = (source: string) => (json ? parseJson(source, !client.strict).value : parseToml(source));
  const empty = json && !text.trim();

  const before = empty ? {} : read(text);
  const servers = isTable(before) ? (Object.hasOwn(before, container) ? before[container] : {}) : null;
  if (!isTable(before) || !isTable(servers)) {
    throw new NestError("client_config_unexpected", `Nothing was changed. ${path} is not laid out the way ${client.label} expects: ${container} should be a list of named servers.`);
  }
  const names = Object.keys(servers);
  const already = names.find((name) => reachesNest(servers[name], server));
  if (already !== undefined) return { edits: [], others: names.length - 1, already };
  if (Object.hasOwn(servers, NAME)) {
    throw new NestError("name_taken", `Nothing was changed. ${client.label} already has a different server called ${NAME}. Rename that one in ${path}, then run this again.`);
  }

  let edits: Edit[];
  if (empty) {
    edits = [{ at: text.length, text: `${JSON.stringify({ [container]: { [NAME]: entry } }, null, 2)}\n` }];
  } else if (json) {
    const root = parseJson(text, !client.strict);
    const holder = root.members!.findLast((member) => member.key === container)?.value;
    edits = holder ? addMember(text, root, holder, NAME, entry) : addMember(text, root, root, container, { [NAME]: entry });
  } else {
    const gap = !text.trim() ? "" : text.endsWith("\n") ? eol : eol + eol;
    const lines = Object.entries(entry).map(([key, value]) => `${key} = ${JSON.stringify(value)}${eol}`);
    edits = [{ at: text.length, text: `${gap}[${container}.${NAME}]${eol}${lines.join("")}` }];
  }

  // Read the result back. It has to be what was there plus this one server, and nothing else.
  const wanted = { ...before, [container]: { ...servers, [NAME]: entry } };
  let after: unknown;
  try {
    after = read(apply(text, edits));
  } catch (error) {
    if (!(error instanceof SyntaxProblem)) throw error;
  }
  if (!isDeepStrictEqual(after, wanted)) {
    const other = json
      ? `Add it by hand: ${JSON.stringify({ [NAME]: entry })}`
      : usual
        ? `Let Codex add it: codex mcp add ${NAME} --url ${server}/mcp`
        : `Add it to ${container} by hand: ${NAME} = { url = "${server}/mcp" }`;
    throw new NestError("client_config_unexpected", `Nothing was changed. ${path} is written in a way this tool cannot add to safely. ${other}`);
  }
  return { edits, others: names.length, already: null };
}

function apply(text: string, edits: Edit[]): string {
  return edits.reduceRight((so, { at, text: added }) => so.slice(0, at) + added + so.slice(at), text);
}

const isLink = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink();

/** Null when there is no file yet. */
function readConfig(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" && isLink(path)) {
      throw new NestError("client_config_unreadable", `Nothing was changed. ${path} is a link to a file that is not there. Put that file back or delete the link, then run this again.`);
    }
    if (code === "ENOENT") return null;
    throw new NestError("client_config_unreadable", `Nothing was changed. Could not read ${path} (${code ?? "unknown error"}).`);
  }
}

const isBackup = (file: string, of: string) => file.startsWith(`${of}.`) && /^\d{8}T\d{9}Z\.bak$/.test(file.slice(of.length + 1));

function lastBackup(path: string): string | null {
  try {
    const found = readdirSync(dirname(path)).filter((file) => isBackup(file, basename(path))).sort().at(-1);
    return found ? join(dirname(path), found) : null;
  } catch {
    return null;
  }
}

function damaged(path: string, label: string, problem: SyntaxProblem | null): NestError {
  const where = problem ? ` It stops making sense at line ${problem.line}, column ${problem.column}.` : " It is not UTF-8 text.";
  const backup = lastBackup(path);
  return new NestError(
    "client_config_damaged",
    `Nothing was changed. ${path} is damaged, so ${label} may not be able to read it either.${where} Fix it there, then run this again.` +
      (backup ? ` An earlier copy is in ${backup}` : ""),
  );
}

/** Copies the old file next to itself, then swaps the new one in with a rename, so it is never half written. */
function write(path: string, old: Buffer | null, text: string, now: Date): string | null {
  const target = realPath(path);
  const temporary = `${target}.${process.pid}.tmp`;
  const backup = old && `${path}.${now.toISOString().replace(/[-:.]/g, "")}.bak`;
  let copied = false;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // These files often hold other servers' keys, so both copies start out private.
    writeFileSync(temporary, text, { mode: 0o600, flag: "wx" });
    if (old) chmodSync(temporary, statSync(target).mode & 0o777);
    if (backup) {
      const copy = openSync(backup, "wx", 0o600);
      copied = true;
      try {
        writeFileSync(copy, old);
      } finally {
        closeSync(copy);
      }
    }
    const current = readConfig(path);
    if (old ? !current?.equals(old) : current) {
      throw new NestError("client_config_changed", `Nothing was changed. Something else just saved ${path}. Run this again.`);
    }
    renameSync(temporary, target);
    return backup;
  } catch (error) {
    rmSync(temporary, { force: true });
    if (copied) rmSync(backup!, { force: true });
    if (error instanceof NestError) throw error;
    throw new NestError("client_config_unwritable", `Nothing was changed. Could not save ${path} (${(error as NodeJS.ErrnoException).code ?? "unknown error"}).`);
  }
}

export type InitOptions = { client: string | undefined; configPath: string | undefined; dryRun: boolean };

/** Adds the Nest MCP server to an AI app. The app signs in with OAuth, so no key is read or written here. */
export function init(env: Env, server: string, options: InitOptions, now = new Date()): Result {
  const { client: name, configPath, dryRun } = options;
  if (name === undefined) throw usage(`Say which app to connect: nest init --client ${CLIENT_NAMES.join("|")}`);
  if (!Object.hasOwn(CLIENTS, name)) throw usage(`--client must be one of: ${CLIENT_NAMES.join(", ")}.`);
  // An unset shell variable must not turn into the real file.
  if (configPath !== undefined && !configPath.trim()) throw usage("--config-path needs a file.");
  const client = CLIENTS[name]!;
  const path = configPath === undefined ? client.file(env) : resolve(configPath.replace(/^~(?=[/\\])/, homedir()));

  const usual = path === client.file(env);
  const next = name === "codex" && !usual ? `When Codex uses this file, sign in with: codex mcp login ${NAME}` : client.next;

  const old = readConfig(path);
  const text = old?.toString("utf8") ?? "";
  if (old && !Buffer.from(text).equals(old)) throw damaged(path, client.label, null);
  let planned: Plan;
  try {
    planned = plan(text, client, path, server, usual);
  } catch (error) {
    throw error instanceof SyntaxProblem ? damaged(path, client.label, error) : error;
  }

  const { edits, others, already } = planned;
  const report = { client: name, path, url: `${server}/mcp`, dryRun, otherServers: others };
  if (already !== null) {
    return {
      json: { ...report, name: already, changed: false, created: false, backup: null, diff: "" },
      text: visible(`Nest is already set up in ${client.label}, as ${clean(already)}. Nothing was changed.\n${path}\n\nNext: ${next}`),
    };
  }
  const diff = diffText(path, old ? text : null, edits);
  const backup = dryRun ? null : write(path, old, apply(text, edits), now);
  const kept = others === 1 ? "Your other server stays as it is." : others ? `Your ${others} other servers stay as they are.` : "";
  const lines = dryRun
    ? [`Dry run. Nothing was changed.`, "", diff, "", kept, `To do it: run the same command without --dry-run`]
    : [
        `Added Nest to ${client.label}.`,
        `File: ${path}`,
        backup && `Backup: ${backup}`,
        kept,
        "",
        diff,
        "",
        `Next: ${next}`,
        name === "claude-desktop" && server === SITE
          ? `This runs ${BRIDGE} from npm on this computer. To connect without it, see ${SITE}/docs/`
          : null,
      ];
  return {
    json: { ...report, name: NAME, changed: !dryRun, created: !dryRun && !old, backup, diff },
    text: visible(lines.filter((line, index) => line || (line === "" && lines[index - 1] !== "")).join("\n")),
  };
}
