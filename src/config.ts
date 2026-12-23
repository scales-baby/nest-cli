import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { EXIT, NestError } from "./errors.js";

export const SITE = "https://nest.scales.baby";
export const KEY_PAGE = `${SITE}/settings/?connect=ai`;

export type Env = Record<string, string | undefined>;
export type SavedKey = { key: string; from: "environment" | "file" };

export function configPath(env: Env): string {
  const base = process.platform === "win32" ? env.APPDATA : env.XDG_CONFIG_HOME;
  const root = base && isAbsolute(base) ? base : join(homedir(), ".config");
  return join(root, "nest-cli", "config.json");
}

/** Where requests go. The key travels with them, so plain http is for this machine only. */
export function apiUrl(env: Env): string {
  const raw = env.NEST_API_URL?.trim();
  if (!raw) return SITE;
  const url = URL.canParse(raw) ? new URL(raw) : null;
  const local = !!url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && local))) {
    throw new NestError("bad_api_url", "NEST_API_URL must be an https address.", EXIT.usage);
  }
  return url.origin;
}

/** Returns the key without surrounding space, or throws. Never repeats what was given. */
export function checkKey(raw: string): string {
  const key = raw.trim();
  if (!/^nest_[\w-]{16,200}$/.test(key)) {
    throw new NestError("bad_key", "That does not look like a Nest API key. Keys start with nest_.", EXIT.access);
  }
  return key;
}

/** `repair` closes a file that others can read. nest doctor only looks, so it turns that off. */
export function readKey(env: Env, { repair = true } = {}): SavedKey | null {
  if (env.NEST_API_KEY?.trim()) return { key: checkKey(env.NEST_API_KEY), from: "environment" };
  const path = configPath(env);
  let text: string;
  try {
    // Someone may have loosened the file since it was saved.
    if (repair && process.platform !== "win32" && statSync(path).mode & 0o077) chmodSync(path, 0o600);
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new NestError("config_unreadable", `Could not read ${path}. Run nest login to set it up again.`, EXIT.access);
  }
  try {
    return { key: checkKey(String(JSON.parse(text).apiKey)), from: "file" };
  } catch {
    throw new NestError("config_unreadable", `${path} is damaged. Run nest login to set it up again.`, EXIT.access);
  }
}

/** The file itself when the path is a link, as dotfile managers make. */
export function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Written to a private temporary file first, so the key is never readable by others or half saved. */
export function saveKey(env: Env, key: string): string {
  const path = configPath(env);
  const target = realPath(path);
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    rmSync(temporary, { force: true });
    writeFileSync(temporary, JSON.stringify({ apiKey: key }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    const reason = (error as NodeJS.ErrnoException).code ?? "unknown error";
    throw new NestError("config_unwritable", `Could not save the key to ${path} (${reason}).`);
  }
  return path;
}

export function forgetKey(env: Env): boolean {
  const path = configPath(env);
  try {
    rmSync(realPath(path));
    rmSync(path, { force: true });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new NestError("config_unwritable", `Could not delete ${path}.`);
  }
}
