import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { dirname } from "node:path";
import { Nest } from "./api.js";
import type { Result, Style } from "./commands.js";
import { apiUrl, configPath, readKey, type Env, type SavedKey } from "./config.js";
import { NestError } from "./errors.js";
import { visible } from "./format.js";

type Check = { name: string; status: "pass" | "warn"; detail: string; fix: string | null };

const OLDEST_NODE = 22;
const LONGEST_ANSWER = 64 * 1024;
const AGAIN = "Check your connection, VPN or proxy, then run: nest doctor";
const LATER = "Nest may be having trouble. In a few minutes, run: nest doctor";

const seconds = (timeout: number) => `${timeout / 1000} second${timeout === 1_000 ? "" : "s"}`;
const pass = (name: string, detail: string): Check => ({ name, status: "pass", detail, fix: null });
const warn = (name: string, detail: string, fix: string): Check => ({ name, status: "warn", detail, fix });

export function checkNode(version: string): Check {
  return Number.parseInt(version, 10) >= OLDEST_NODE
    ? pass("node", `Node ${version}`)
    : warn("node", `Node ${version} is too old. nest-cli needs ${OLDEST_NODE} or later.`, `Install Node ${OLDEST_NODE} or later from https://nodejs.org`);
}

/** npm has no use for the key, so it does not get it. */
function checkNpm({ NEST_API_KEY: _key, ...env }: Env, timeout: number): Promise<Check> {
  return new Promise((resolve) => {
    // On Windows npm is a script, which only a shell can start. Nothing here comes from the user.
    const options = { env, timeout, killSignal: "SIGKILL" as const, cwd: dirname(process.execPath), shell: process.platform === "win32", windowsHide: true };
    execFile("npm", ["--version"], options, (error, out) => {
      const version = /^\d+\.\d+\.\d+[\w.-]*$/.exec(String(out).trim())?.[0];
      if (!error && version) resolve(pass("npm", `npm ${version}`));
      else if (error?.killed) resolve(warn("npm", `npm did not answer in ${seconds(timeout)}. It is only needed to install and update.`, "See what it says to: npm --version"));
      else resolve(warn("npm", "npm was not found. It is only needed to install and update.", "Install Node with npm from https://nodejs.org"));
    });
  });
}

type Answer = { status: number; body: any; signIn: string } | { problem: string };

/** Null when it is not JSON, or longer than a real answer could be. */
async function readJson(response: Response): Promise<any> {
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const part of response.body ?? []) {
    length += part.length;
    if (length > LONGEST_ANSWER) return null;
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    return null;
  }
}

/** Asks without the key. Redirects are not followed. */
async function ask(url: string, timeout: number): Promise<Answer> {
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json, text/event-stream", "User-Agent": "nest-cli" },
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
    });
    const { status } = response;
    const signIn = response.headers.get("www-authenticate") ?? "";
    if (status !== 200 || !response.headers.get("content-type")?.includes("json")) {
      await response.body?.cancel();
      return { status, body: null, signIn };
    }
    return { status, body: await readJson(response), signIn };
  } catch (error) {
    return { problem: (error as Error).name === "TimeoutError" ? `did not answer in ${seconds(timeout)}` : "could not be reached" };
  }
}

async function checkDiscovery(server: string, timeout: number): Promise<Check> {
  const url = `${server}/.well-known/oauth-protected-resource`;
  const answer = await ask(url, timeout);
  if ("problem" in answer) return warn("oauth", `${url} ${answer.problem}.`, AGAIN);
  const { resource, authorization_servers: signInAt } = answer.body ?? {};
  if (typeof resource === "string" && resource.startsWith(`${server}/`) && Array.isArray(signInAt) && signInAt.length) {
    return pass("oauth", `Sign-in details: ${url}`);
  }
  return warn("oauth", `${url} gave an unexpected answer (${answer.status}).`, LATER);
}

async function checkMcp(server: string, timeout: number): Promise<Check> {
  const url = `${server}/mcp`;
  const answer = await ask(url, timeout);
  if ("problem" in answer) return warn("mcp", `${url} ${answer.problem}.`, AGAIN);
  // Asking for a sign-in is the right answer, because nothing was sent to sign in with.
  if (answer.status === 401 && /^bearer\b/i.test(answer.signIn)) return pass("mcp", `MCP server: ${url}`);
  return warn("mcp", `${url} gave an unexpected answer (${answer.status}).`, LATER);
}

/** Says where the key is and never any part of it. */
async function checkKeys(env: Env, server: string | null, timeout: number): Promise<Check[]> {
  const path = configPath(env);
  const inEnvironment = !!env.NEST_API_KEY?.trim();
  let saved: SavedKey | null;
  try {
    saved = readKey(env, { repair: false });
  } catch (error) {
    if (!(error instanceof NestError)) throw error;
    return [
      inEnvironment
        ? warn("key", "NEST_API_KEY is set, but it is not a Nest API key.", "unset NEST_API_KEY && nest login")
        : warn("key", `${path} is damaged or cannot be read.`, "nest login"),
    ];
  }
  if (!saved) return [warn("key", "No Nest key on this computer. AI apps do not need one, but nest morning and the other commands do.", "nest login")];

  const checks: Check[] = [];
  const open = saved.from === "file" && process.platform !== "win32" && (statSync(path).mode & 0o077) !== 0;
  if (open) checks.push(warn("key", `Other users of this computer can read ${path}.`, `chmod 600 '${path.replaceAll("'", "'\\''")}'`));
  else checks.push(pass("key", `Key (hidden) from ${saved.from === "file" ? path : "NEST_API_KEY"}`));
  if (!server) return checks;

  try {
    const { scopes } = await new Nest(server, saved.key, timeout).access();
    if (!scopes.includes("tasks:read")) checks.push(warn("access", "Nest accepts the key, but it cannot read your tasks.", "nest login"));
    else checks.push(pass("access", `Nest accepts the key (${scopes.includes("tasks:write") ? "read and change" : "read-only"})`));
  } catch (error) {
    if (!(error instanceof NestError)) throw error;
    const refused = error.code === "key_refused" || error.code === "insufficient_scope";
    const fix = saved.from === "file" ? "nest login" : "unset NEST_API_KEY && nest login";
    if (refused) checks.push(warn("access", "Nest did not accept the key. It may have been disconnected.", fix));
    else checks.push(warn("access", "The key could not be checked with Nest.", error.code === "offline" || error.code === "timeout" ? AGAIN : LATER));
  }
  return checks;
}

/** Looks and reports. It changes nothing on this computer or in Nest. */
export async function doctor(env: Env, style: Style, timeout = 5_000): Promise<Result> {
  let server: string | null = null;
  const address: Check[] = [];
  try {
    server = apiUrl(env);
    if (env.NEST_API_URL?.trim()) address.push(pass("address", `Using NEST_API_URL: ${server}`));
  } catch {
    address.push(warn("address", "NEST_API_URL must be an https address.", "unset NEST_API_URL"));
  }
  const [npm, keys, ...remote] = await Promise.all([
    checkNpm(env, timeout),
    checkKeys(env, server, timeout),
    ...(server ? [checkDiscovery(server, timeout), checkMcp(server, timeout)] : []),
  ]);
  const checks = [checkNode(process.versions.node), npm, ...address, ...remote, ...keys];
  const problems = checks.filter((check) => check.status === "warn").length;
  const rows = checks.map(({ status, detail, fix }) =>
    [`  ${status === "warn" ? style.bold(status) : style.dim(status)}  ${visible(detail)}`, fix && `        Fix: ${visible(fix)}`].filter(Boolean).join("\n"),
  );
  const verdict = problems ? `${problems} ${problems === 1 ? "thing" : "things"} to look at.` : "Everything works.";
  return { json: { healthy: !problems, checks }, text: `${rows.join("\n")}\n\n${verdict}` };
}
