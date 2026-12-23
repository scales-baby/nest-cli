import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createHttp } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { init } from "../dist/clients.js";
import { diffText } from "../dist/diff.js";
import { checkNode, doctor } from "../dist/doctor.js";
import { parseJson } from "../dist/json.js";
import { parseToml } from "../dist/toml.js";
import { KEY, MockNest, READ } from "./mock-nest.mts";

// nest init and nest doctor. Every run gets an empty home folder, so no real app's file is ever opened.
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const windows = process.platform === "win32";
const SECRET = "ghp_SomeoneElsesSecret";
const URL_ = "https://nest.scales.baby/mcp";
// A stand-in for npm, so the result does not depend on the computer. Windows uses the real one.
const tools = mkdtempSync(join(tmpdir(), "nest-cli-tools-"));
const npm = (script: string) => writeFileSync(join(tools, "npm"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
npm("echo 12.1.0");
const PATH = windows ? process.env.PATH : `${tools}:/usr/bin:/bin`;
const CLIENTS = ["claude-desktop", "cursor", "codex", "vscode"];
const plainStyle = { bold: (text: string) => text, dim: (text: string) => text };

let home: string;
let file: string;
const made: string[] = [tools];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nest-cli-setup-"));
  made.push(home);
  file = join(home, "app", "config");
  mkdirSync(dirname(file));
});
after(() => made.forEach((path) => rmSync(path, { recursive: true, force: true })));

type Env = Record<string, string | undefined>;

function run(args: string[], env: Env = {}): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: home,
      env: { PATH, HOME: home, USERPROFILE: home, ...(windows ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT } : {}), ...env },
    });
    let [out, err] = ["", ""];
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      try {
        // True of every run in this file.
        for (const secret of [KEY, SECRET, "SEALED-KEY"]) assert.ok(!(out + err).includes(secret), "a secret was printed");
        resolve({ code, out, err });
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end();
  });
}

async function json(args: string[], env?: Env) {
  const { code, out, err } = await run([...args, "--json"], env);
  assert.equal(err, "");
  return { code, ...JSON.parse(out) };
}

const connect = (client: string, ...more: string[]) => ["init", "--client", client, "--config-path", file, ...more];
const put = (text: string | Buffer) => writeFileSync(file, text);
const now = () => readFileSync(file, "utf8");
const folder = () => readdirSync(dirname(file)).sort();
const read = (client: string, text: string): any => (client === "codex" ? parseToml(text) : JSON.parse(text));

const BUSY = {
  json: `{
  "theme": "dark",
  "mcpServers": {
    "github": {
      "command": "gh-mcp",
      "env": { "GITHUB_TOKEN": "${SECRET}" }
    },
    "files": { "command": "files", "args": ["${SECRET}"] }
  },
  "last": "${SECRET}"
}
`,
  toml: `# my settings
model = "big" # ${SECRET}

[mcp_servers.github]
url = "https://example.com/mcp"
http_headers = { Authorization = "Bearer ${SECRET}" }

[mcp_servers.files]
command = "files"

[[profiles.list]]
name = "last"
`,
};
const busy = (client: string) => (client === "codex" ? BUSY.toml : BUSY.json);
const holder = (client: string) => (client === "codex" ? "mcp_servers" : "mcpServers");

describe("init: where each app keeps its servers", () => {
  const support = process.platform === "darwin" ? "Library/Application Support" : windows ? "AppData/Roaming" : ".config";
  const cases: [string, string, object][] = [
    ["claude-desktop", `${support}/Claude/claude_desktop_config.json`, { mcpServers: { nest: { command: "npx", args: ["-y", "mcp-remote@0.19.0", URL_] } } }],
    ["cursor", ".cursor/mcp.json", { mcpServers: { nest: { url: URL_ } } }],
    ["codex", ".codex/config.toml", { mcp_servers: { nest: { url: URL_ } } }],
    ["vscode", ".copilot/mcp-config.json", { mcpServers: { nest: { type: "http", url: URL_, tools: ["*"] } } }],
  ];
  for (const [client, path, content] of cases) {
    test(client, async () => {
      const real = join(home, ...path.split("/"));
      const preview = await json(["init", "--client", client, "--dry-run"]);
      assert.deepEqual([preview.path, preview.dryRun, preview.changed, preview.backup], [real, true, false, null]);
      assert.equal(existsSync(dirname(real)), false, "a dry run makes no folder either");

      const { code, ...result } = await json(["init", "--client", client]);
      assert.deepEqual([code, result.path, result.changed, result.created, result.backup], [0, real, true, true, null]);
      assert.deepEqual(read(client, readFileSync(real, "utf8")), content);
      assert.equal(result.diff, preview.diff, "the preview is what was done");
      if (!windows) assert.equal(statSync(real).mode & 0o777, 0o600);
    });
  }
  test("CODEX_HOME, COPILOT_HOME and a relative one", async () => {
    const elsewhere = join(home, "elsewhere");
    assert.equal((await json(["init", "--client", "codex"], { CODEX_HOME: elsewhere })).path, join(elsewhere, "config.toml"));
    assert.equal((await json(["init", "--client", "vscode"], { COPILOT_HOME: elsewhere })).path, join(elsewhere, "mcp-config.json"));
    assert.equal((await json(["init", "--client", "codex", "--dry-run"], { CODEX_HOME: "here" })).path, join(home, ".codex", "config.toml"));
  });
  test("VS Code's older mcp.json has its own layout", async () => {
    file = join(dirname(file), "mcp.json");
    put('{ "servers": {} }\n');
    await json(connect("vscode"));
    assert.deepEqual(JSON.parse(now()), { servers: { nest: { type: "http", url: URL_ } } });
  });
  test("a path can be relative or start with ~", async () => {
    assert.equal((await json(["init", "--client", "cursor", "--dry-run", "--config-path=~/x.json"])).path, join(home, "x.json"));
    assert.ok((await json(["init", "--client", "cursor", "--dry-run", "--config-path", "x.json"])).path.endsWith("x.json"));
  });
  test("NEST_API_URL changes the server, and an unsafe one is refused", async () => {
    await json(connect("cursor"), { NEST_API_URL: "https://nest.example.com" });
    assert.equal(JSON.parse(now()).mcpServers.nest.url, "https://nest.example.com/mcp");
    assert.equal((await json(connect("codex"), { NEST_API_URL: "http://nest.example.com" })).error.code, "bad_api_url");
  });
  test("a Nest key is neither needed nor written", async () => {
    await run(connect("cursor"), { NEST_API_KEY: KEY });
    assert.ok(!now().includes(KEY));
  });
});

describe("init: a file with other servers in it", () => {
  for (const client of CLIENTS) {
    test(`${client}: a dry run changes nothing and hides the rest of the file`, async () => {
      put(busy(client));
      const { code, out } = await run(connect(client, "--dry-run"));
      assert.equal(code, 0);
      assert.match(out, /^Dry run. Nothing was changed.\n\n--- .*\n\+\+\+ .*\n@@ -\d+(,\d+)? \+\d+(,\d+)? @@\n/);
      assert.ok(out.includes(URL_));
      assert.equal(now(), busy(client));
      assert.deepEqual(folder(), ["config"]);
    });
    test(`${client}: keeps every server and setting, and backs up the old file`, async () => {
      put(busy(client));
      if (!windows) chmodSync(file, 0o640);
      const before = read(client, busy(client));
      const result = await json(connect(client));
      assert.deepEqual([result.code, result.changed, result.created, result.otherServers], [0, true, false, 2]);

      const { nest, ...others } = read(client, now())[holder(client)];
      assert.ok(JSON.stringify(nest).includes(URL_));
      assert.deepEqual(others, before[holder(client)]);
      assert.deepEqual({ ...read(client, now()), [holder(client)]: null }, { ...before, [holder(client)]: null });

      assert.match(result.backup, /config\.\d{8}T\d{9}Z\.bak$/);
      assert.equal(readFileSync(result.backup, "utf8"), busy(client));
      assert.equal(folder().length, 2, "no temporary file is left");
      if (!windows) {
        assert.equal(statSync(file).mode & 0o777, 0o640, "the file keeps its permissions");
        assert.equal(statSync(result.backup).mode & 0o777, 0o600, "the backup is private");
      }
    });
    test(`${client}: a second run changes nothing and makes no backup`, async () => {
      put(busy(client));
      await run(connect(client));
      const [text, files] = [now(), folder()];
      const again = await json(connect(client));
      assert.deepEqual([again.code, again.changed, again.backup, again.name], [0, false, null, "nest"]);
      assert.match((await run(connect(client))).out, /already set up/);
      assert.deepEqual([now(), folder()], [text, files]);
    });
  }
  test("the summary names the file, the backup and the next step", async () => {
    put(BUSY.toml);
    const { out } = await run(connect("codex"));
    assert.match(out, /^Added Nest to Codex\.\nFile: .*config\nBackup: .*\.bak\nYour 2 other servers stay as they are\.\n/);
    assert.match(out, /Next: When Codex uses this file, sign in with: codex mcp login nest\n$/);
  });
  test("a preview shows exactly what is added", async () => {
    put(BUSY.json);
    const { diff } = await json(connect("cursor", "--dry-run"));
    assert.deepEqual(diff.split("\n").slice(2), [
      "@@ -8 +8,4 @@",
      "-    [hidden]",
      "+    [hidden],",
      '+    "nest": {',
      `+      "url": "${URL_}"`,
      "+    }",
    ]);
  });
  test("a file on one line stays on one line, and is hidden", async () => {
    put(`{"mcpServers":{"a":{"env":{"K":"${SECRET}"}}},"z":1}`);
    const { diff } = await json(connect("cursor"));
    assert.equal(now(), `{"mcpServers":{"a":{"env":{"K":"${SECRET}"}},"nest":{"url":"${URL_}"}},"z":1}`);
    assert.match(diff, /\n-\[hidden\]\n\+\[hidden\],"nest":\{"url":"[^"]+"\}\[hidden\]$/);
  });
  test("comments, tabs, a trailing comma, a byte order mark and Windows line ends survive", async () => {
    const text = `\ufeff{\r\n\t// "mcpServers": {}\r\n\t"mcpServers": {\r\n\t\t"a": { "url": "https://a.example//}" }, // }\r\n\t},\r\n}\r\n`;
    put(text);
    await json(connect("cursor"));
    const added = `\r\n\t\t"nest": {\r\n\t\t\t"url": "${URL_}"\r\n\t\t}`;
    assert.equal(now(), text.replace("// }\r\n", `// }${added}\r\n`));
  });
  test("an object with no servers yet, an empty file and an empty object", async () => {
    for (const text of ['{\n  "theme": "dark"\n}\n', "", "\n", "{}", "{\n}\n", '{"mcpServers": {}}', '{\n  "mcpServers": {\n  }\n}']) {
      put(text);
      await json(connect("cursor"));
      const { theme, mcpServers } = JSON.parse(now());
      assert.deepEqual([theme, mcpServers], [text.includes("dark") ? "dark" : undefined, { nest: { url: URL_ } }], text);
    }
    for (const text of ["", "a = 1", "a = 1\r\n", "[mcp_servers]\n", "mcp_servers.a.url = 'x'\n"]) {
      put(text);
      assert.equal((await json(connect("codex"))).changed, true, text);
      assert.deepEqual((parseToml(now()) as any).mcp_servers.nest, { url: URL_ });
    }
  });
  test("Nest under another name, or at the address with every tool, counts as set up", async () => {
    const entries = [{ url: "https://nest.scales.baby/api/mcp/" }, { command: "npx", args: ["mcp-remote", URL_, "--header", `Authorization: Bearer ${KEY}`] }, { serverUrl: URL_ }];
    for (const entry of entries) {
      put(JSON.stringify({ mcpServers: { "My \u001b[2JNest": entry } }));
      const { out } = await run(connect("cursor"));
      assert.match(out, /already set up in Cursor, as My \[2JNest\. Nothing was changed/);
      assert.equal(folder().length, 1);
    }
  });
  test("a different server called nest is left alone", async () => {
    put(`{"mcpServers":{"nest":{"command":"nestjs-mcp","env":{"K":"${SECRET}"}}}}`);
    const before = now();
    const { code, error } = await json(connect("cursor"));
    assert.deepEqual([code, error.code, now(), folder().length], [1, "name_taken", before, 1]);
  });
  test("a linked file stays a link, and the backup goes beside it", { skip: windows }, async () => {
    const real = join(home, "dotfiles.json");
    writeFileSync(real, BUSY.json);
    symlinkSync(real, file);
    const { backup } = await json(connect("cursor"));
    assert.ok(lstatSync(file).isSymbolicLink());
    assert.ok(JSON.parse(readFileSync(real, "utf8")).mcpServers.nest);
    assert.equal(dirname(backup), dirname(file));
    assert.ok(!readdirSync(home).some((name) => name.includes(".bak") || name.includes(".tmp")));
  });
});

describe("init: a file it cannot use is left as it was", () => {
  const cases: [string, string, string | Buffer, string][] = [
    ["a missing comma", "cursor", `{\n  "a": "${SECRET}"\n  "b": 1\n}`, "client_config_damaged"],
    ["half a file", "cursor", `{"mcpServers": {"a": {"env": {"K": "${SECRET}`, "client_config_damaged"],
    ["a merge conflict", "vscode", `<<<<<<< HEAD\n{"a": "${SECRET}"}\n`, "client_config_damaged"],
    ["comments where Claude Desktop allows none", "claude-desktop", `{\n  // ${SECRET}\n}`, "client_config_damaged"],
    ["a trailing comma where Claude Desktop allows none", "claude-desktop", `{"a": "${SECRET}",}`, "client_config_damaged"],
    ["not UTF-8", "cursor", Buffer.from('{"a": "caf\u00e9"}', "latin1"), "client_config_damaged"],
    ["unquoted TOML", "codex", `token = ${SECRET}\n`, "client_config_damaged"],
    ["the same TOML table twice", "codex", `[a]\nk = "${SECRET}"\n[a]\n`, "client_config_damaged"],
    ["a list at the top", "cursor", `["${SECRET}"]`, "client_config_unexpected"],
    ["servers that are a list", "cursor", `{"mcpServers": ["${SECRET}"]}`, "client_config_unexpected"],
    ["servers that are null", "cursor", `{"mcpServers": null, "a": "${SECRET}"}`, "client_config_unexpected"],
    ["servers that are text", "codex", `mcp_servers = "${SECRET}"\n`, "client_config_unexpected"],
    ["servers in an inline table", "codex", `mcp_servers = { a = { url = "${SECRET}" } }\n`, "client_config_unexpected"],
  ];
  for (const [name, client, content, code] of cases) {
    test(name, async () => {
      put(content);
      for (const more of [[], ["--dry-run"]]) {
        const result = await json(connect(client, ...more));
        assert.deepEqual([result.code, result.ok, result.error.code], [1, false, code]);
        assert.match(result.error.message, /^Nothing was changed\./);
      }
      assert.deepEqual(readFileSync(file), Buffer.from(content));
      assert.deepEqual(folder(), ["config"]);
    });
  }
  test("it says where the damage is, and works once that is fixed", async () => {
    put('{\n  "a": 1\n  "b": 2\n}\n');
    assert.match((await run(connect("cursor"))).err, /line 3, column 3\. Fix it there, then run this again\./);
    put('{\n  "a": 1,\n  "b": 2\n}\n');
    assert.equal((await run(connect("cursor"))).code, 0);
  });
  test("it points to the newest backup, which can be put back", async () => {
    put(BUSY.json);
    const { backup } = await json(connect("cursor"));
    writeFileSync(`${file}.20200101T000000000Z.bak`, "older");
    writeFileSync(`${file}.zzz.bak`, "not ours");
    put("{");
    const { error } = await json(connect("cursor"));
    assert.ok(error.message.endsWith(`An earlier copy is in ${backup}`));
    put(readFileSync(backup));
    assert.equal((await json(connect("cursor"))).changed, true);
  });
  test("a folder in place of the file, and a folder that cannot be written", { skip: windows || process.getuid?.() === 0 }, async () => {
    mkdirSync(file);
    assert.equal((await json(connect("cursor"))).error.code, "client_config_unreadable");
    rmSync(file, { recursive: true });
    put(BUSY.json);
    chmodSync(dirname(file), 0o500);
    try {
      assert.equal((await json(connect("cursor"))).error.code, "client_config_unwritable");
      assert.equal(now(), BUSY.json);
    } finally {
      chmodSync(dirname(file), 0o700);
    }
  });
  test("a link to a file that is not there stays a link", { skip: windows }, async () => {
    symlinkSync(join(home, "unmounted", "mcp.json"), file);
    for (const more of [[], ["--dry-run"]]) {
      const { error } = await json(connect("cursor", ...more));
      assert.equal(error.code, "client_config_unreadable");
      assert.match(error.message, /is a link to a file that is not there/);
    }
    assert.ok(lstatSync(file).isSymbolicLink());
    assert.deepEqual(folder(), ["config"]);
  });
  test("a file the app saves at the same moment is not overwritten", () => {
    put(BUSY.json);
    // The time is read just before the last check, so this stands in for the app.
    const at = new Date();
    at.toISOString = () => {
      put('{"saved": "by the app"}');
      return "2026-12-23T09:00:00.000Z";
    };
    assert.throws(() => init({}, "https://nest.scales.baby", { client: "cursor", configPath: file, dryRun: false }, at), { code: "client_config_changed" });
    assert.deepEqual([now(), folder()], ['{"saved": "by the app"}', ["config"]]);
  });
  test("advice for Codex fits the file that was named", async () => {
    put("mcp_servers = { a = { command = 'x' } }\n");
    assert.match((await run(connect("codex"))).err, /by hand: nest = \{ url = "https:\/\/nest\.scales\.baby\/mcp" \}/);
    assert.match((await run(["init", "--client", "codex"], { CODEX_HOME: dirname(file) })).out, /Next: Sign in with: codex mcp login nest/);
    writeFileSync(join(dirname(file), "config.toml"), now());
    assert.match((await run(["init", "--client", "codex"], { CODEX_HOME: dirname(file) })).err, /codex mcp add nest --url/);
  });
  test("a folder name cannot send commands to the terminal", { skip: windows }, async () => {
    file = join(home, "a  b\u001b[31m\u009b\u202e", "config");
    const shown = join(home, "a  b?[31m??", "config");
    mkdirSync(dirname(file));
    const raw = /(?!\n)[\p{Cc}\p{Bidi_Control}]/u;
    const preview = await run(connect("cursor", "--dry-run", "--json"));
    assert.doesNotMatch(preview.out, raw);
    assert.equal(JSON.parse(preview.out).path, file, "the value itself is whole");
    const { out } = await run(connect("cursor"));
    assert.doesNotMatch(out, raw);
    assert.ok(out.includes(`File: ${shown}\n`));
    put("{");
    const { err } = await run(connect("cursor"));
    assert.doesNotMatch(err, raw);
  });
  test("an existing backup is never overwritten", () => {
    put(BUSY.json);
    const at = new Date("2026-12-23T09:00:00.000Z");
    const taken = `${file}.20261223T090000000Z.bak`;
    writeFileSync(taken, "keep me");
    assert.throws(() => init({}, "https://nest.scales.baby", { client: "cursor", configPath: file, dryRun: false }, at), { code: "client_config_unwritable" });
    assert.deepEqual([now(), readFileSync(taken, "utf8"), folder().length], [BUSY.json, "keep me", 2]);
  });
});

describe("reading config files", () => {
  test("strict JSON is the JSON Node reads", () => {
    for (const text of ['{"a":[1,-2.5e3,true,null,"\\u00e9\\n"],"__proto__":{"b":1}}', " [] ", '"x"', "0"]) {
      assert.deepEqual(parseJson(text, false).value, JSON.parse(text));
    }
    for (const text of ["", "{", "[1,]", "{'a':1}", "01", "1.", "tru", "truefalse", '"\t"', '"\\x"', "{} {}", "// x\n1"]) {
      assert.throws(() => JSON.parse(text));
      assert.throws(() => parseJson(text, false), { message: "syntax" }, text);
    }
  });
  test("TOML", () => {
    const text = `a.b = 1_000\n"q k" = 'raw\\n'\nd = 2026-12-23 09:00:00Z\nf = -1.5e3\nh = 0xff\nm = """\nx \\\n   y"""\nl = [1, # c\n 2,]\n[t.u]\nv = {w = {}, "x" = "\\u00e9"}\n[[r]]\n[r.s]\nn = 1\n[[r]]\n[t]\no = true\n`;
    const { d, ...rest } = parseToml(text) as any;
    assert.equal(d.text, "2026-12-23 09:00:00Z");
    assert.deepEqual(rest, {
      a: { b: 1000n }, "q k": "raw\\n", f: -1500, h: 255n, m: "x y", l: [1n, 2n],
      t: { u: { v: { w: {}, x: "\u00e9" } }, o: true }, r: [{ s: { n: 1n } }, {}],
    });
  });
  const broken = [
    "a", "a =", "a = 1 b = 2", "a = 1\na = 2", "a = 01", "a = 1__0", "a = 2026-02-30", "a = 25:00:00", 'a = "x', 'a = "\\q"', 'a = "\\ud800"',
    "[a", "[a]\n[a]", "[a]\n[[a]]", "[[a]]\n[a]", "a = {}\n[a.b]", "a = []\n[[a]]", "a.b = 1\n[a]", "[a.b]\n[a]\nb.c = 1", "a = 1\ra = 2", "= 1",
  ];
  for (const text of broken) test(`refuses TOML: ${JSON.stringify(text)}`, () => assert.throws(() => parseToml(text), { message: "syntax" }));
  test("a diff never shows text that was already in the file", () => {
    const before = `{\n  "mcpServers": {},\n  "k": "${SECRET}"}`;
    const shown = diffText("f", before, [{ at: before.length - 1, text: ',"n":1' }]);
    assert.deepEqual(shown.split("\n").slice(3), ["-  [hidden]", '+  [hidden],"n":1}']);
  });
});

describe("doctor", () => {
  let nest: MockNest;
  beforeEach(async () => {
    nest = new MockNest();
    await nest.start();
  });
  afterEach(() => nest.stop());

  const saved = () => join(home, windows ? "AppData/Roaming" : ".config", "nest-cli", "config.json");
  const save = (text: string, mode = 0o600) => {
    mkdirSync(dirname(saved()), { recursive: true });
    writeFileSync(saved(), text, { mode });
    if (!windows) chmodSync(saved(), mode);
  };
  const env = (more: Env = {}): Env => ({ NEST_API_URL: nest.url, ...(windows ? { APPDATA: join(home, "AppData", "Roaming") } : {}), ...more });
  const by = (result: any, name: string) => result.checks.find((check: any) => check.name === name);
  const warnings = (result: any) => result.checks.filter((check: any) => check.status === "warn").map((check: any) => check.name);

  test("everything passes", async () => {
    save(JSON.stringify({ apiKey: KEY }));
    const { code, out, err } = await run(["doctor"], env());
    assert.deepEqual([code, err], [0, ""]);
    assert.match(out, /^ {2}pass {2}Node \d+\./);
    assert.match(out, /\n\nEverything works\.\n$/);
    assert.doesNotMatch(out, /warn|Fix:/);
    const result = await json(["doctor"], env());
    assert.equal(result.healthy, true);
    assert.deepEqual(result.checks.map((check: any) => check.name), ["node", "npm", "address", "oauth", "mcp", "key", "access"]);
    assert.match(by(result, "key").detail, /^Key \(hidden\) from /);
  });
  test("only looks: every request is a GET, no file changes, and the key goes to one address", async () => {
    save(JSON.stringify({ apiKey: KEY }), 0o644);
    const before = readFileSync(saved(), "utf8");
    const result = await json(["doctor"], env());
    assert.deepEqual([...new Set(nest.requests.map((request) => request.method))], ["GET"]);
    assert.deepEqual(nest.requests.filter((request) => request.headers.authorization).map((request) => request.path), ["/api/keys/bridge-wrap/"]);
    assert.equal(readFileSync(saved(), "utf8"), before);
    if (windows) return;
    assert.equal(statSync(saved()).mode & 0o777, 0o644, "it says how to fix the file and does not do it");
    assert.deepEqual(warnings(result), ["key"]);
    assert.equal(by(result, "key").fix, `chmod 600 '${saved()}'`);
  });
  test("no key yet", async () => {
    const { code, out } = await run(["doctor"], env());
    assert.equal(code, 0);
    assert.match(out, /warn {2}No Nest key on this computer.*\n {8}Fix: nest login\n\n1 thing to look at\.\n$/);
  });
  test("a key that is damaged, refused, read-only or too narrow", async () => {
    save(`{"apiKey": "${SECRET}`);
    assert.deepEqual([by(await json(["doctor"], env()), "key").fix], ["nest login"]);
    const refused = await json(["doctor"], env({ NEST_API_KEY: "nest_revoked0_0123456789abcdef" }));
    assert.deepEqual(warnings(refused), ["access"]);
    assert.equal(by(refused, "access").fix, "unset NEST_API_KEY && nest login");
    assert.doesNotMatch(JSON.stringify(refused), /revoked0/);
    assert.deepEqual(warnings(await json(["doctor"], env({ NEST_API_KEY: SECRET }))), ["key"]);
    nest.scopes = READ;
    assert.match(by(await json(["doctor"], env({ NEST_API_KEY: KEY })), "access").detail, /read-only/);
    nest.scopes = ["digest:read"];
    assert.deepEqual(warnings(await json(["doctor"], env({ NEST_API_KEY: KEY }))), ["access"]);
  });
  test("offline", async () => {
    const result = await json(["doctor"], env({ NEST_API_URL: "http://127.0.0.1:1", NEST_API_KEY: KEY }));
    assert.deepEqual([result.code, result.ok, result.healthy], [0, true, false]);
    assert.deepEqual(warnings(result), ["oauth", "mcp", "access"]);
    for (const name of warnings(result)) assert.match(by(result, name).fix, /Check your connection, VPN or proxy, then run: nest doctor/);
    assert.match(by(result, "mcp").detail, /could not be reached/);
  });
  test("a server that never answers", async () => {
    nest.hang = true;
    const started = Date.now();
    const env_ = { ...env({ NEST_API_KEY: KEY }), PATH, XDG_CONFIG_HOME: home };
    const result = (await doctor(env_, plainStyle, 1_000)).json as any;
    assert.ok(Date.now() - started < 10_000);
    assert.match(by(result, "oauth").detail, /did not answer in 1 second/);
    assert.match(by(result, "mcp").detail, /did not answer in 1 second/);
    assert.match(by(result, "access").detail, /could not be checked/);
  });
  test("gives up after 5 seconds, and then really ends", async () => {
    // Accepts the connection and never says a word, like a firewall that drops traffic.
    const silent = createServer(() => {});
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const started = Date.now();
    const url = `https://127.0.0.1:${(silent.address() as AddressInfo).port}`;
    const { code, out } = await run(["doctor"], env({ NEST_API_URL: url, NEST_API_KEY: KEY }));
    const took = Date.now() - started;
    silent.close();
    assert.equal(code, 0);
    assert.match(out, /\/mcp did not answer in 5 seconds/);
    assert.ok(took > 4_500 && took < 9_000, `took ${took} ms`);
  });
  test("an answer that stops half way, and one that is far too long", async () => {
    const headers = { "content-type": "application/json" };
    let endless = false;
    const odd = createHttp((_request, response) => {
      response.writeHead(200, headers);
      response.write(endless ? `{"a":"${"x".repeat(200_000)}` : '{"a":');
    });
    await new Promise<void>((resolve) => odd.listen(0, "127.0.0.1", resolve));
    const env_ = { ...env({ NEST_API_URL: `http://127.0.0.1:${(odd.address() as AddressInfo).port}` }), PATH, XDG_CONFIG_HOME: home };
    assert.match(by((await doctor(env_, plainStyle, 1_000)).json, "oauth").detail, /did not answer in 1 second/);
    endless = true;
    assert.match(by((await doctor(env_, plainStyle, 1_000)).json, "oauth").detail, /unexpected answer \(200\)/);
    odd.closeAllConnections();
    odd.close();
  });
  test("an outage, a wifi sign-in page and a redirect are not a pass", async () => {
    const answers: { status: number; body: string; headers?: Record<string, string> }[] = [
      { status: 503, body: "down" },
      { status: 200, body: "<html>Sign in to the wifi</html>" },
      { status: 200, body: "null", headers: { "content-type": "application/json" } },
      { status: 200, body: '{"resource":"https://evil.example/mcp","authorization_servers":["x"]}', headers: { "content-type": "application/json" } },
      { status: 302, body: "", headers: { location: "https://example.com/" } },
      { status: 401, body: "no" },
    ];
    for (const answer of answers) {
      nest.fail = { on: "", ...answer };
      assert.deepEqual(warnings(await json(["doctor"], env({ NEST_API_KEY: KEY }))), ["oauth", "mcp", "access"], answer.body);
    }
  });
  test("a bad NEST_API_URL is reported, not repeated, and nothing is sent", async () => {
    const result = await json(["doctor"], env({ NEST_API_URL: `https://me:${SECRET}@nest.example.com`, NEST_API_KEY: KEY }));
    assert.equal(result.code, 0);
    assert.deepEqual(warnings(result), ["address"]);
    assert.equal(by(result, "address").fix, "unset NEST_API_URL");
  });
  test("npm that is missing, slow or broken", { skip: windows }, async () => {
    const missing = await json(["doctor"], env({ PATH: home, NEST_API_KEY: KEY }));
    assert.deepEqual(warnings(missing), ["npm"]);
    assert.match(by(missing, "npm").detail, /not found/);
    try {
      npm("trap '' TERM; while :; do sleep 1; done");
      const slow = (await doctor({ ...env({ NEST_API_KEY: KEY }), PATH }, plainStyle, 1_000)).json;
      assert.match(by(slow, "npm").detail, /did not answer in 1 second/);
      npm('echo "${NEST_API_KEY:-12.1.0}"');
      assert.equal(by(await json(["doctor"], env({ NEST_API_KEY: KEY, HOME: join(home, "missing") })), "npm").detail, "npm 12.1.0", "npm is not given the key");
      npm(`echo "${SECRET}"`);
      assert.deepEqual(warnings(await json(["doctor"], env({ NEST_API_KEY: KEY }))), ["npm"]);
    } finally {
      npm("echo 12.1.0");
    }
  });
  test("an old Node", () => {
    assert.equal(checkNode("22.0.0").status, "pass");
    assert.deepEqual([checkNode("20.19.0").status, checkNode("20.19.0").fix], ["warn", "Install Node 22 or later from https://nodejs.org"]);
  });
});
