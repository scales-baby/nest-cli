#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { Nest } from "./api.js";
import { CLIENT_NAMES, init } from "./clients.js";
import { add, checkAccess, done, focusDone, focusStart, focusStatus, focusStop, morning, parseMinutes, type Result, type Style } from "./commands.js";
import { apiUrl, checkKey, configPath, forgetKey, KEY_PAGE, readKey, saveKey } from "./config.js";
import { doctor } from "./doctor.js";
import { EXIT, NestError, usage } from "./errors.js";
import { visible, visibleJson } from "./format.js";
import { askHandoff, defaultProject, handoff, HANDOFF_APPS } from "./handoff.js";

const HELP = `nest: your Nest morning brief, focus timer and promises in the terminal

  nest login                          Connect with a Nest API key
  nest morning                        Goals, promises, tasks due and the focus timer
  nest add <title>                    Add a task
       --goal                           as a goal for this week
       --promise                        as a promise you made
       --due YYYY-MM-DD                 with a due date
  nest promise <title>                Same as nest add --promise
  nest focus start [minutes] [task]   Start the timer (25 minutes by default)
  nest focus 25m                      Same, for short
  nest focus status                   Time left
  nest focus done                     End the timer and complete the task
  nest focus stop                     End the timer and leave the task open
  nest done [task]                    Complete a task, or the one in focus
  nest logout                         Delete the saved key
  nest init --client <app>            Add Nest to an AI app, which then signs in by itself
       --dry-run                        show the change without making it
       --config-path <file>             use this file instead of the app's own
  nest doctor                         Check this computer, Nest and your key
  nest handoff                        Write the prompts that move a task to another AI app
       --from <app> --to <app>          the app you are leaving, and the next one
       --project <name>                 instead of this folder's name
       --task <summary>                 what you are working on
       --copy                           copy the step 1 prompt
  nest handoff save                   Only the step 1 prompt, to print or --copy
  nest handoff resume                 Only the step 2 prompt, to print or --copy

Apps for nest init: ${CLIENT_NAMES.join(", ")}
Apps for nest handoff: ${HANDOFF_APPS.join(", ")}

Add --json to any command for output that scripts can read.
Task IDs are in nest morning. The six characters shown there are enough.

  NEST_API_KEY    Use this key instead of the saved one
  NEST_API_URL    Use another Nest server

https://github.com/scales-baby/nest-cli`;

const LOGIN_STEPS = `Get a Nest API key:

  1. Open ${KEY_PAGE}
  2. Choose "Command line (nest-cli)"
  3. Press "Create key", then "Copy key"

The key starts with nest_ and is shown once.
`;

const OPTIONS = {
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  goal: { type: "boolean" },
  promise: { type: "boolean" },
  due: { type: "string" },
  client: { type: "string" },
  "config-path": { type: "string" },
  "dry-run": { type: "boolean" },
  from: { type: "string" },
  to: { type: "string" },
  project: { type: "string" },
  task: { type: "string" },
  copy: { type: "boolean" },
} as const;

type Flags = {
  json?: boolean;
  help?: boolean;
  version?: boolean;
  goal?: boolean;
  promise?: boolean;
  due?: string;
  client?: string;
  "config-path"?: string;
  "dry-run"?: boolean;
  from?: string;
  to?: string;
  project?: string;
  task?: string;
  copy?: boolean;
};

const env = process.env;

function parse(args: string[]): { flags: Flags; words: string[] } {
  try {
    const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
    return { flags: values, words: positionals };
  } catch (error) {
    // The first sentence names the option. The rest is advice about Node's own parser.
    throw usage(`${(error as Error).message.split(/[.\n]/)[0]}. Run nest --help to see the options.`);
  }
}

function style(): Style {
  const on = !!process.stdout.isTTY && !env.NO_COLOR && env.TERM !== "dumb";
  const wrap = (open: number, close: number) => (text: string) => (on ? `\x1b[${open}m${text}\x1b[${close}m` : text);
  return { bold: wrap(1, 22), dim: wrap(2, 22) };
}

function connect(): Nest {
  const saved = readKey(env);
  if (!saved) throw new NestError("not_signed_in", "Not connected to Nest yet. Run nest login, or set NEST_API_KEY.", EXIT.access);
  return new Nest(apiUrl(env), saved.key);
}

/** Asks without showing what is typed. Piped input is read as it is. */
async function askForKey(): Promise<string> {
  if (!process.stdin.isTTY) {
    let text = "";
    for await (const chunk of process.stdin) {
      text += chunk;
      if (text.length > 10_000) break;
    }
    return text;
  }
  process.stderr.write(`${LOGIN_STEPS}\nPaste it here (it stays hidden): `);
  const hidden = new Writable({ write: (_chunk, _encoding, next) => next() });
  const lines = createInterface({ input: process.stdin, output: hidden, terminal: true });
  try {
    return await new Promise<string>((resolve, reject) => {
      lines.once("line", resolve);
      lines.once("close", () => reject(new NestError("cancelled", "Cancelled. Nothing was saved.")));
    });
  } finally {
    lines.close();
    process.stderr.write("\n");
  }
}

async function login(): Promise<Result> {
  const server = apiUrl(env);
  const fromEnvironment = !!env.NEST_API_KEY?.trim();
  const key = checkKey(fromEnvironment ? env.NEST_API_KEY! : await askForKey());
  const { text, ...access } = await checkAccess(new Nest(server, key));
  const path = fromEnvironment ? null : saveKey(env, key);
  const where = path
    ? `Key saved in ${path}`
    : "Using NEST_API_KEY from your environment. Nothing was saved.";
  return { json: { ...access, savedTo: path }, text: `${text}\n${where}\n\nNext: nest morning` };
}

function logout(): Result {
  const removed = forgetKey(env);
  return {
    json: { removed },
    text: [
      removed ? `Deleted the key saved in ${configPath(env)}` : "No key was saved.",
      `To switch the key off as well, disconnect it at ${KEY_PAGE}`,
      env.NEST_API_KEY?.trim() ? "NEST_API_KEY is still set in your environment." : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

function none(words: string[], command: string): void {
  if (words.length) throw usage(`${command} takes nothing after it. Run nest --help to see the commands.`);
}

async function focus(words: string[]): Promise<Result> {
  const [action = "status", ...rest] = words;
  if (action === "start") return focusStart(connect(), rest);
  if (parseMinutes(action) !== null) return focusStart(connect(), words);
  if (!["status", "done", "stop"].includes(action)) throw usage("Use: nest focus start, status, done or stop.");
  none(rest, `nest focus ${action}`);
  if (action === "done") return focusDone(connect());
  return action === "stop" ? focusStop(connect()) : focusStatus(connect());
}

/** With no flags in a terminal it asks. Anywhere else the defaults are used, so a script never waits. */
async function startHandoff(flags: Flags, words: string[]): Promise<Result> {
  if (words.length > 1) throw usage("Put the task in quotes after --task: nest handoff --task \"finish the sign-in page\"");
  const { from, to, project, task, copy } = flags;
  let options = { from, to, project, task };
  const chosen = words.length || Object.values(options).some((value) => value !== undefined);
  if (!chosen && !flags.json && process.stdin.isTTY && process.stdout.isTTY) {
    const lines = createInterface({ input: process.stdin, output: process.stderr });
    const closed = new Promise<never>((_resolve, reject) => lines.once("close", () => reject(new NestError("cancelled", "Cancelled."))));
    closed.catch(() => {});
    try {
      options = { ...options, ...(await askHandoff((question) => Promise.race([new Promise<string>((resolve) => lines.question(question, resolve)), closed]), defaultProject(process.cwd()))) };
    } finally {
      lines.close();
      process.stderr.write("\n");
    }
  }
  return handoff(env, apiUrl(env), process.cwd(), { ...options, step: words[0], copy });
}

async function run(flags: Flags, words: string[]): Promise<Result> {
  const [command, ...rest] = words;
  if ((flags.goal || flags.promise || flags.due !== undefined) && command !== "add" && command !== "promise") {
    throw usage("--goal, --promise and --due only work with nest add and nest promise.");
  }
  if ((flags.client !== undefined || flags["config-path"] !== undefined || flags["dry-run"]) && command !== "init") {
    throw usage("--client, --config-path and --dry-run only work with nest init.");
  }
  if ([flags.from, flags.to, flags.project, flags.task, flags.copy].some((value) => value !== undefined) && command !== "handoff") {
    throw usage("--from, --to, --project, --task and --copy only work with nest handoff.");
  }
  switch (command) {
    case "login":
      if (rest.length) throw usage("Do not put the key on the command line, where your shell saves it. Run nest login and paste it there.");
      return login();
    case "logout":
      none(rest, "nest logout");
      return logout();
    case "morning":
      none(rest, "nest morning");
      return morning(connect(), style());
    case "add":
    case "promise":
      return add(connect(), rest, { goal: !!flags.goal, promise: !!flags.promise || command === "promise", due: flags.due });
    case "focus":
      return focus(rest);
    case "done":
      if (rest.length > 1) throw usage("Finish one task at a time: nest done <task-id>");
      return done(connect(), rest[0]);
    case "init":
      if (rest.length) throw usage(`Name the app with --client: nest init --client ${CLIENT_NAMES.join("|")}`);
      return init(env, apiUrl(env), { client: flags.client, configPath: flags["config-path"], dryRun: !!flags["dry-run"] });
    case "doctor":
      none(rest, "nest doctor");
      return doctor(env, style());
    case "handoff":
      return startHandoff(flags, rest);
    default:
      throw usage("Unknown command. Run nest --help to see them all.");
  }
}

async function main(args: string[]): Promise<number> {
  // Read before parsing, so a mistake in the command is still reported as JSON.
  const end = args.indexOf("--");
  const json = (end < 0 ? args : args.slice(0, end)).includes("--json");
  try {
    const { flags, words } = parse(args);
    if (flags.version) {
      const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
      console.log(json ? JSON.stringify({ ok: true, version }) : version);
    } else if (flags.help || !words.length || words[0] === "help") {
      console.log(json ? JSON.stringify({ ok: true, help: HELP }) : HELP);
    } else {
      const result = await run(flags, words);
      console.log(json ? visibleJson(JSON.stringify({ ok: true, ...result.json }, null, 2)) : result.text);
    }
    return EXIT.ok;
  } catch (error) {
    const known = error instanceof NestError ? error : new NestError("bug", "Something went wrong in nest-cli itself. Please report it at https://github.com/scales-baby/nest-cli/issues");
    if (json) {
      const { code, message, requiredScope } = known;
      console.log(visibleJson(JSON.stringify({ ok: false, error: { code, message, ...(requiredScope ? { requiredScope } : {}) } }, null, 2)));
    } else {
      console.error(visible(known.message));
    }
    return known.exit;
  }
}

// Piping into head closes the pipe early. That is not an error.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
  process.exit(EXIT.ok);
});

process.exitCode = await main(process.argv.slice(2));
// A connection doctor gave up on would keep the process open for a few more seconds.
if (process.argv.includes("doctor")) process.stdout.write("", () => process.exit());
