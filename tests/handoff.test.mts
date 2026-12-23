import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { askHandoff, clipboards, defaultProject, handoff, HANDOFF_APPS, type HandoffOptions } from "../dist/handoff.js";
import { KEY, MockNest } from "./mock-nest.mts";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const windows = process.platform === "win32";
const SITE = "https://nest.scales.baby";
const LABELS: Record<string, string> = { claude: "Claude", cursor: "Cursor", codex: "Codex", chatgpt: "ChatGPT" };
const TASK = "finish oauth refactor";
// What Nest offers an AI app that signs in. A prompt that names anything else would send the app looking for it.
const TOOLS = ["search_tasks", "create_task", "update_task"];
const LONG_DASH = /[\u2013\u2014]/;

const made: string[] = [];
const folder = (name = "nest-cli-handoff-") => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), name)));
  made.push(path);
  return path;
};
after(() => made.forEach((path) => rmSync(path, { recursive: true, force: true })));

const write = (options: HandoffOptions = {}): { json: any; text: string } => handoff({}, SITE, "/work/shop", options) as any;
const pairs = HANDOFF_APPS.flatMap((from) => HANDOFF_APPS.map((to) => [from, to] as const));

describe("handoff: every pair of apps", () => {
  test("there are four apps", () => assert.deepEqual(HANDOFF_APPS, Object.keys(LABELS)));
  for (const [from, to] of pairs) {
    test(`${from} to ${to}`, () => {
      const { json, text } = write({ from, to, project: "shop", task: TASK });
      assert.deepEqual([json.from, json.to, json.project, json.task, json.copied], [from, to, "shop", TASK, null]);
      assert.equal(json.save.split("\n")[0], "Save current decisions, open files, and next step to Nest under project shop.");
      assert.equal(json.resume.split("\n")[0], "Load my latest Nest handoff for shop and continue from the next step.");
      for (const prompt of [json.save, json.resume]) {
        assert.ok(prompt.includes(`\nTask: ${TASK}\n`));
        assert.ok(text.includes(prompt), "the page holds the same prompts as the JSON");
        for (const [tool] of prompt.matchAll(/\b(?!in_progress)[a-z]+_[a-z_]+\b/g)) assert.ok(TOOLS.includes(tool), tool);
      }
      assert.ok(text.startsWith(`Handoff for shop: ${LABELS[from]} to ${LABELS[to]}\n`));
      assert.ok(text.includes(`Step 1. Paste into ${LABELS[from]}:`));
      assert.ok(text.includes(`Step 2. Paste into a new chat in ${LABELS[to]}:`));
      assert.doesNotMatch(text + JSON.stringify(json), LONG_DASH);
      assert.doesNotMatch(text, /undefined|null|\n\n\n/);
    });
  }
});

describe("handoff: how the task travels", () => {
  test("both apps look for the same title", () => {
    for (const [from, to] of pairs) {
      const { json } = write({ from, to, project: "shop" });
      for (const prompt of [json.save, json.resume]) assert.ok(prompt.includes('search_tasks with limit 100 to find "Handoff [shop]"'));
      assert.ok(json.save.includes("Title: Handoff [shop] and then the next step"));
    }
  });
  test("every app gets the same prompts, and ChatGPT is not asked to copy and paste", () => {
    const { save, resume } = write().json;
    for (const [from, to] of pairs) {
      const { json, text } = write({ from, to });
      assert.deepEqual([json.save, json.resume], [save, resume]);
      assert.doesNotMatch(text, /cannot reach Nest|does not accept|cannot sign in|pasted at the end/);
    }
  });
  test("a sign-in that is new is checked before anyone relies on it", () => {
    const note = (from: string, to: string) => write({ from, to }).json.note;
    assert.equal(note("claude", "codex"), null);
    assert.equal(note("claude", "claude"), null);
    for (const [name, label] of [["cursor", "Cursor"], ["chatgpt", "ChatGPT"]] as const) {
      const expected = `Sign-in to Nest from ${label} is new. Before you rely on it, ask ${label} to search your Nest tasks.`;
      assert.deepEqual([note(name, "claude"), note("codex", name), note(name, name)], [expected, expected, expected]);
    }
    assert.equal(note("cursor", "chatgpt"), "Sign-in to Nest from Cursor and ChatGPT is new. Before you rely on it, ask each app to search your Nest tasks.");
    assert.ok(write({ to: "chatgpt" }).text.includes(`\n\nNote: ${note("claude", "chatgpt")}\n\n`));
  });
  // search_tasks leaves notes out, and no tool that only reads returns them.
  test("the resume prompt says how to read the notes, and what to do without them", () => {
    for (const [from, to] of pairs) {
      const { resume } = write({ from, to }).json;
      assert.match(resume, /search leaves out notes.*update_task with only its id and the status in_progress/);
      assert.match(resume, /refused, use the next step in the title/);
    }
  });
  test("secrets and file contents are left out of every saved handoff", () => {
    for (const [from, to] of pairs) assert.match(write({ from, to }).json.save, /Leave out passwords, keys, personal details and file contents\./);
  });
  test("a handoff about other work is not replaced without asking", () => {
    for (const [from, to] of pairs) assert.match(write({ from, to }).json.save, /clearly about other work, show it to me and ask before you replace it/);
  });
  test("a task is optional", () => {
    const { json, text } = write();
    assert.equal(json.task, null);
    assert.doesNotMatch(text, /Task:/);
  });
});

describe("handoff: how to check and add Nest", () => {
  const { mcp } = write({ from: "claude", to: "cursor" }).json;
  test("Claude", () => {
    assert.equal(mcp.url, `${SITE}/mcp`);
    assert.deepEqual([mcp.from.app, mcp.from.or], ["Claude Code", "For Claude Desktop: nest init --client claude-desktop"]);
    assert.equal(mcp.from.check, "claude mcp get nest");
    assert.equal(mcp.from.add, `claude mcp add --transport http --scope user nest ${SITE}/mcp`);
  });
  test("Cursor and Codex", () => {
    assert.equal(mcp.to.add, "nest init --client cursor");
    const { to } = write({ to: "codex" }).json.mcp;
    assert.deepEqual([to.check, to.add, to.signIn], ["codex mcp get nest", "nest init --client codex", "codex mcp login nest"]);
  });
  test("ChatGPT is added on its website, with the address of this server", () => {
    const { to } = write({ to: "chatgpt" }).json.mcp;
    assert.equal(to.app, "ChatGPT");
    assert.match(to.add, /^at https:\/\/chatgpt\.com\/plugins, .*Add custom MCP server, with OAuth and https:\/\/nest\.scales\.baby\/mcp$/);
    assert.match(to.check, /type @ in a new chat/);
    assert.match(to.or, /cannot add it: ask for the handoff as text/);
  });
  test("both apps are listed, and one app is listed once", () => {
    for (const [from, to] of pairs) {
      const { json, text } = write({ from, to });
      assert.equal(text.match(/ {4}Check {4}/g)?.length, from === to ? 1 : 2);
      assert.ok(text.includes(from === to ? `\n${LABELS[from]} needs Nest:\n` : "\nBoth apps need Nest, signed in to the same account:\n"));
      for (const app of [json.mcp.from, json.mcp.to]) assert.ok(app.app && app.check && app.add && app.signIn);
    }
  });
});

describe("handoff: what is left out", () => {
  const route = (options: HandoffOptions) => {
    const { from, to } = write(options).json;
    return [from, to];
  };
  test("the other app", () => {
    assert.deepEqual(route({}), ["claude", "cursor"]);
    assert.deepEqual(route({ from: "cursor" }), ["cursor", "claude"]);
    assert.deepEqual(route({ from: "codex" }), ["codex", "claude"]);
    assert.deepEqual(route({ to: "claude" }), ["cursor", "claude"]);
    assert.deepEqual(route({ to: "codex" }), ["claude", "codex"]);
  });
  test("other names for Claude, in any case", () => {
    assert.deepEqual(route({ from: "claude-desktop", to: "Claude-Code" }), ["claude", "claude"]);
    assert.deepEqual(route({ from: " ChatGPT ", to: "CODEX" }), ["chatgpt", "codex"]);
  });
  test("the project is the repository's folder, from anywhere inside it", () => {
    const root = folder();
    const inside = join(root, "shop", "src", "pages");
    mkdirSync(inside, { recursive: true });
    assert.equal(defaultProject(inside, root), "pages");
    writeFileSync(join(root, "shop", ".git"), "gitdir: elsewhere\n");
    assert.equal(defaultProject(inside, root), "shop");
    assert.equal(defaultProject(join(root, "shop"), root), "shop");
  });
  test("the home folder's name is never used, even when it is a repository", () => {
    const home = folder("someones-name-");
    mkdirSync(join(home, ".git"));
    mkdirSync(join(home, "notes"));
    assert.equal(defaultProject(home, home), "my-work");
    assert.equal(defaultProject(join(home, "notes"), home), "notes");
  });
  test("nor when the home folder is reached another way", { skip: windows }, () => {
    const home = folder("someones-name-");
    mkdirSync(join(home, ".git"));
    mkdirSync(join(home, "notes"));
    const link = join(folder(), "someone");
    symlinkSync(home, link);
    for (const same of [link, `${home}/`]) {
      assert.equal(defaultProject(home, same), "my-work");
      assert.equal(defaultProject(join(home, "notes"), same), "notes");
    }
  });
  test("a folder name that is empty, long or has brackets still works", () => {
    assert.equal(defaultProject("/"), "my-work");
    assert.equal(defaultProject("/work/[slug]"), "slug");
    assert.equal(defaultProject(`/work/${"x".repeat(200)}`).length, 80);
  });
});

describe("handoff: text that was typed", () => {
  test("stays on one line, without control characters", () => {
    const { json } = write({ project: "my\nshop", task: "one\r\ntwo\u001b[2J\u202e" });
    assert.deepEqual([json.project, json.task], ["my shop", "one two [2J"]);
  });
  test("a name cannot close the marker early", () => assert.equal(write({ project: 'a] "b" [c' }).json.project, "a b c"));
  test("other scripts survive", () => assert.equal(write({ project: "晨報 café" }).json.project, "晨報 café"));
  test("the longest name still fits a Nest search, which takes 200 characters", () => {
    const { save } = write({ project: "x".repeat(80), task: "y".repeat(300) }).json;
    assert.ok(/find "([^"]+)"/.exec(save)![1]!.length <= 200);
  });
  const mistakes: [string, HandoffOptions][] = [
    ["from", { from: "emacs" }], ["to", { to: "toString" }], ["empty from", { from: "" }], ["vscode", { to: "vscode" }],
    ["empty project", { project: " " }], ["project of brackets", { project: "[]" }], ["long project", { project: "x".repeat(81) }],
    ["empty task", { task: "\n" }], ["long task", { task: "x".repeat(301) }], ["step", { step: "load" }],
  ];
  for (const [name, options] of mistakes) test(`refuses: ${name}`, () => assert.throws(() => write(options), { code: "usage", exit: 2 }));
});

describe("handoff: asking in a terminal", () => {
  const answers = (...given: string[]) => {
    const asked: string[] = [];
    return { asked, ask: async (question: string) => (asked.push(question), given.shift() ?? "") };
  };
  test("Enter takes what is in brackets", async () => {
    const { ask, asked } = answers();
    assert.deepEqual(await askHandoff(ask, "shop"), { from: "claude", to: "cursor", project: "shop", task: undefined });
    assert.equal(asked.length, 4);
    assert.ok(asked.every((question) => !LONG_DASH.test(question)));
  });
  test("asks again for an app it does not know", async () => {
    const { ask, asked } = answers("emacs", "cursor", "", "store", " finish it ");
    assert.deepEqual(await askHandoff(ask, "shop"), { from: "cursor", to: "claude", project: "store", task: "finish it" });
    assert.equal(asked.length, 5);
    assert.match(asked[1]!, /^The app must be one of: claude, cursor, codex, chatgpt\.\n/);
  });
  test("asks again for a name or task that is too long, and keeps the other answers", async () => {
    const { ask, asked } = answers("codex", "", "[]", "store", "x".repeat(301), "ship it");
    assert.deepEqual(await askHandoff(ask, "shop"), { from: "codex", to: "claude", project: "store", task: "ship it" });
    assert.match(asked[3]!, /needs a name\.\nProject/);
    assert.match(asked[5]!, /Keep it to 300 characters.*\nTask/);
  });
});

describe("handoff: the command", () => {
  let nest: MockNest;
  let home: string;
  beforeEach(async () => {
    nest = new MockNest();
    await nest.start();
    home = folder();
    mkdirSync(join(home, "shop"));
    mkdirSync(join(home, "bin"));
  });
  afterEach(() => nest.stop());

  function run(args: string[], env: Record<string, string | undefined> = {}): Promise<{ code: number | null; out: string; err: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, "handoff", ...args], {
        cwd: join(home, "shop"),
        // No system folders in PATH, so a test never touches the real clipboard.
        env: { PATH: join(home, "bin"), HOME: home, USERPROFILE: home, NEST_API_URL: nest.url, ...(windows ? { SystemRoot: process.env.SystemRoot } : {}), ...env },
      });
      let [out, err] = ["", ""];
      child.stdout.setEncoding("utf8").on("data", (chunk) => (out += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk) => (err += chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        try {
          assert.deepEqual(nest.requests, [], "nothing is ever sent");
          assert.ok(!(out + err).includes(KEY), "the API key was printed");
          resolve({ code, out, err });
        } catch (error) {
          reject(error);
        }
      });
      child.stdin.end();
    });
  }

  test("prints both steps, needs no key, and writes no file", async () => {
    const { code, out, err } = await run(["--from", "claude", "--to", "cursor", "--task", TASK]);
    assert.deepEqual([code, err], [0, ""]);
    assert.ok(out.startsWith("Handoff for shop: Claude to Cursor\n"));
    assert.deepEqual([readdirSync(home).sort(), readdirSync(join(home, "shop"))], [["bin", "shop"], []]);
  });
  test("with no flags outside a terminal it uses the defaults and does not wait", async () => {
    const { code, out } = await run([]);
    assert.equal(code, 0);
    assert.ok(out.startsWith("Handoff for shop: Claude to Cursor\n"));
  });
  test("--json is one object, and the same every time", async () => {
    const args = ["--from=codex", "--to=claude", "--project", "api", "--task", TASK, "--json"];
    const [first, second] = [await run(args), await run(args)];
    assert.deepEqual([first.code, first.err, first.out], [0, "", second.out]);
    const { ok, from, to, project, task, mcp, ...rest } = JSON.parse(first.out);
    assert.deepEqual([ok, from, to, project, task], [true, "codex", "claude", "api", TASK]);
    assert.deepEqual(Object.keys(rest), ["save", "resume", "note", "copied"]);
    assert.equal(mcp.url, `${nest.url}/mcp`, "NEST_API_URL is followed");
  });
  test("save and resume print one prompt and nothing else", async () => {
    const { save, resume } = JSON.parse((await run(["--json"])).out);
    assert.equal((await run(["save"])).out, `${save}\n`);
    assert.equal((await run(["resume"])).out, `${resume}\n`);
  });

  const mistakes = [
    ["--from", "emacs"], ["--to", "vscode"], ["--from="], ["--project", " "], ["--task", ""], ["load"], ["save", "resume"],
    ["finish", "the", "page"], ["--client", "cursor"], ["--goal"], ["--loud"], ["--copy=yes"],
  ];
  for (const args of mistakes) {
    test(`refuses: nest handoff ${args.join(" ")}`, async () => {
      const plain = await run(args);
      assert.deepEqual([plain.code, plain.out], [2, ""]);
      assert.ok(plain.err.trim());
      assert.doesNotMatch(plain.err, LONG_DASH);
      const { code, out, err } = await run([...args, "--json"]);
      const { ok, error } = JSON.parse(out);
      assert.deepEqual([code, err, ok, error.code], [2, "", false, "usage"]);
    });
  }
  test("an unknown app is answered with the ones there are", async () => {
    assert.equal((await run(["--from", "emacs"])).err, "--from must be one of: claude, cursor, codex, chatgpt.\n");
  });

  describe("--copy", { skip: windows }, () => {
    const program = process.platform === "darwin" ? "pbcopy" : "xclip";
    const clipboard = () => readFileSync(join(home, "clipboard"), "utf8");
    beforeEach(() => writeFileSync(join(home, "bin", program), `#!/bin/sh\n/bin/cat > "$HOME/clipboard"\necho "key:$NEST_API_KEY" > "$HOME/seen"\n`, { mode: 0o755 }));

    test("copies step 1 and still prints both", async () => {
      const { code, out } = await run(["--task", "café", "--copy"], { NEST_API_KEY: KEY });
      assert.equal(code, 0);
      assert.match(out, /Step 1. Paste into Claude \(copied\):/);
      assert.equal(clipboard(), (await run(["save", "--task", "café"])).out.trimEnd());
      assert.equal(readFileSync(join(home, "seen"), "utf8"), "key:\n", "the clipboard program does not get the key");
    });
    test("resume copies step 2", async () => {
      assert.equal((await run(["resume", "--to", "codex", "--copy"])).out, "Copied. Paste it into Codex.\n");
      assert.equal(clipboard(), (await run(["resume", "--to", "codex"])).out.trimEnd());
    });
    test("a sign-in that is new is mentioned after copying, never on the clipboard", async () => {
      assert.match((await run(["resume", "--to", "chatgpt", "--copy"])).out, /^Copied\. Paste it into ChatGPT\.\nSign-in to Nest from ChatGPT is new\. .*\n$/);
      assert.doesNotMatch(clipboard(), /is new/);
    });
    test("--json says what was copied", async () => {
      assert.equal(JSON.parse((await run(["--copy", "--json"])).out).copied, "save");
      assert.equal(JSON.parse((await run(["resume", "--copy", "--json"])).out).copied, "resume");
    });
    test("fails clearly with no clipboard program, or one that fails", async () => {
      writeFileSync(join(home, "bin", program), "#!/bin/sh\nexit 1\n");
      for (const broken of [true, false]) {
        if (!broken) rmSync(join(home, "bin", program));
        const { code, out, err } = await run(["--copy"]);
        assert.deepEqual([code, out], [1, ""]);
        assert.match(err, /^Nothing was copied\. .*without --copy\.\n$/);
        assert.equal(JSON.parse((await run(["--copy", "--json"])).out).error.code, "clipboard_unavailable");
      }
    });
  });
});

describe("handoff: clipboard programs", () => {
  const names = (platform: string, env = {}) => clipboards(platform, env).map(([command]) => command);
  test("one for each system", () => {
    assert.deepEqual(names("darwin"), ["pbcopy"]);
    assert.deepEqual(names("win32"), ["clip"]);
    assert.deepEqual(names("linux"), ["xclip", "xsel"]);
    assert.deepEqual(names("linux", { WAYLAND_DISPLAY: "wayland-0" }), ["wl-copy", "xclip", "xsel"]);
  });
});
