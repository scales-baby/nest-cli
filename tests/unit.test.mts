import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync, mkdirSync, symlinkSync, existsSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { parseMinutes } from "../dist/commands.js";
import { apiUrl, checkKey, configPath, forgetKey, readKey, saveKey } from "../dist/config.js";
import { clean, clockText, dayText, dueOf, minutesText, titleText, toFocus, toTask } from "../dist/format.js";
import { KEY } from "./mock-nest.mts";

const root = mkdtempSync(join(tmpdir(), "nest-cli-unit-"));
after(() => rmSync(root, { recursive: true, force: true }));
const windows = process.platform === "win32";

describe("minutes", () => {
  const cases: [string, number | null][] = [
    ["25", 25], ["25m", 25], ["25M", 25], ["1h", 60], ["1h30m", 90], ["1h30", 90], ["0", 0], ["720", 720],
    ["", null], ["m", null], ["h", null], ["-5", null], ["2.5", null], ["1000", null], ["abc123", null], ["25 m", null],
  ];
  for (const [text, minutes] of cases) test(`${JSON.stringify(text)} is ${minutes}`, () => assert.equal(parseMinutes(text), minutes));
});

describe("text from the network", () => {
  test("control characters cannot reach the terminal", () => {
    assert.equal(clean("a\u001b[2Jb\u0007\u009bc"), "a [2Jb c");
    assert.equal(clean("one\r\ntwo\tthree"), "one two three");
  });
  test("direction overrides are removed", () => assert.equal(clean("safe\u202egnp.exe\u2066"), "safe gnp.exe"));
  test("other scripts and joined emoji survive", () => {
    assert.equal(clean("  晨報 café 👩\u200d💻 "), "晨報 café 👩\u200d💻");
  });
  test("a sealed title and an empty one read differently", () => {
    assert.equal(titleText(null), "(encrypted)");
    assert.equal(titleText("  "), "(untitled)");
  });
});

describe("dates", () => {
  test("midnight UTC is a day with no time", () => {
    assert.equal(dueOf("2027-01-15T00:00:00.000Z"), "2027-01-15");
    assert.equal(dueOf("2027-01-15T09:30:00.000Z"), "2027-01-15T09:30:00.000Z");
    assert.equal(dueOf(null), null);
    assert.equal(dueOf("soon"), null);
  });
  test("a day never shifts with the time zone, and shows the year when it differs", () => {
    const now = new Date(2027, 5, 1);
    assert.equal(dayText("2027-01-15", now), "15 Jan");
    assert.equal(dayText("2028-01-01", now), "1 Jan 2028");
  });
  test("a due time is shown", () => assert.match(dayText("2027-01-15T09:30:00.000Z", new Date(2027, 5, 1)), /^1[56] Jan,? (at )?\d\d:\d\d$/));
  test("lengths of time", () => {
    assert.deepEqual([0, 5, 60, 90].map(minutesText), ["0 min", "5 min", "1 h", "1 h 30 min"]);
  });
});

describe("shapes", () => {
  test("a bare task gets safe defaults", () => {
    assert.deepEqual(toTask({ _id: "68f0c0de0000000000abcdef" }), {
      id: "68f0c0de0000000000abcdef", shortId: "abcdef", title: "", due: null, status: "todo", priority: "medium",
      goal: false, promise: null, repeats: null, person: null, encrypted: false,
    });
  });
  test("a sealed task has no title, even if one is sent", () => {
    const task = toTask({ _id: "68f0c0de0000000000abcdef", title: "", enc: { v: 1 } });
    assert.equal(task.title, null);
    assert.equal(task.encrypted, true);
  });
  test("a linked person is a name, never a bare ID", () => {
    assert.equal(toTask({ _id: "a", relatedPerson: { name: "Alex" } }).person, "Alex");
    assert.equal(toTask({ _id: "a", relatedPerson: "68f0c0de0000000000abcdef" }).person, null);
  });
  const session = { id: "s", taskId: "t", startedAt: "2027-01-01T10:00:00.000Z", targetMinutes: 25, elapsedMinutes: 5, remainingMinutes: 20 };
  test("a session knows when it ends", () => assert.equal(toFocus(session, undefined).endsAt, "2027-01-01T10:25:00.000Z"));
  test("a stopwatch never ends", () => {
    const stopwatch = { ...session, targetMinutes: 0, remainingMinutes: null };
    assert.equal(toFocus(stopwatch, undefined).endsAt, null);
    assert.equal(clockText(stopwatch), "5 min so far");
  });
  test("the clock after time is up", () => {
    assert.equal(clockText({ ...session, elapsedMinutes: 25, remainingMinutes: 0 }), "time is up");
    assert.equal(clockText({ ...session, elapsedMinutes: 95, remainingMinutes: 0 }), "time is up, 1 h 10 min over");
  });
});

describe("the server address", () => {
  test("is Nest unless told otherwise", () => assert.equal(apiUrl({}), "https://nest.scales.baby"));
  test("may be https, or http on this machine", () => {
    assert.equal(apiUrl({ NEST_API_URL: "https://nest.example.com/" }), "https://nest.example.com");
    assert.equal(apiUrl({ NEST_API_URL: "http://localhost:3000" }), "http://localhost:3000");
    assert.equal(apiUrl({ NEST_API_URL: "http://[::1]:3000" }), "http://[::1]:3000");
  });
  for (const bad of ["http://nest.example.com", "http://localhost.example.com", "ftp://localhost", "nest.example.com", "https://a:b@nest.example.com"]) {
    test(`refuses ${bad}`, () => assert.throws(() => apiUrl({ NEST_API_URL: bad }), { code: "bad_api_url" }));
  }
});

describe("the key", () => {
  const env = { XDG_CONFIG_HOME: join(root, "config"), APPDATA: join(root, "config") };

  test("is trimmed and checked, and a bad one is never repeated", () => {
    assert.equal(checkKey(` ${KEY}\n`), KEY);
    for (const bad of ["", "sk-secretsecretsecret", "nest_short", `${KEY}\nX-Evil: 1`]) {
      assert.throws(() => checkKey(bad), (error: Error) => !bad || !error.message.includes(bad));
    }
  });
  test("comes from the environment first", () => {
    assert.deepEqual(readKey({ ...env, NEST_API_KEY: KEY }), { key: KEY, from: "environment" });
    assert.equal(readKey({ ...env, NEST_API_KEY: "  " }), null);
  });
  test("is saved for this user only, with nothing left behind", { skip: windows }, () => {
    const path = saveKey(env, KEY);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(dirname(path)), ["config.json"]);
    assert.deepEqual(readKey(env), { key: KEY, from: "file" });
  });
  test("replacing it keeps the file private", { skip: windows }, () => {
    chmodSync(configPath(env), 0o644);
    assert.equal(statSync(saveKey(env, KEY)).mode & 0o777, 0o600);
  });
  test("a file others can read is closed again", { skip: windows }, () => {
    chmodSync(configPath(env), 0o644);
    readKey(env);
    assert.equal(statSync(configPath(env)).mode & 0o777, 0o600);
  });
  test("a damaged file says how to fix it", () => {
    writeFileSync(configPath(env), "{");
    assert.throws(() => readKey(env), { code: "config_unreadable", message: /nest login/ });
  });
  test("can be forgotten, twice", () => {
    assert.equal(forgetKey(env), true);
    assert.equal(forgetKey(env), false);
    assert.equal(readKey(env), null);
  });
  test("follows a linked config file, and forgets the real one", { skip: windows }, () => {
    const real = join(root, "dotfiles.json");
    writeFileSync(real, "{}");
    symlinkSync(real, configPath(env));
    saveKey(env, KEY);
    assert.ok(lstatSync(configPath(env)).isSymbolicLink());
    assert.equal(JSON.parse(readFileSync(real, "utf8")).apiKey, KEY);
    assert.equal(statSync(real).mode & 0o777, 0o600);
    forgetKey(env);
    assert.deepEqual([existsSync(real), readdirSync(dirname(configPath(env)))], [false, []]);
  });
  test("says when it cannot be saved", { skip: windows || process.getuid?.() === 0 }, () => {
    const locked = join(root, "locked");
    mkdirSync(locked, { mode: 0o500 });
    assert.throws(() => saveKey({ XDG_CONFIG_HOME: locked }, KEY), { code: "config_unwritable" });
  });
  test("a relative XDG_CONFIG_HOME is ignored", { skip: windows }, () => {
    assert.doesNotMatch(configPath({ XDG_CONFIG_HOME: "here" }), /^here/);
  });
});

describe("the repository", () => {
  const top = new URL("../", import.meta.url);
  const files = ["README.md", "CHANGELOG.md", "LICENSE", "package.json", ".github/workflows/ci.yml", "src/", "tests/"].flatMap((name) =>
    name.endsWith("/") ? readdirSync(new URL(name, top)).map((file) => name + file) : [name],
  );
  test("has no long dashes", () => {
    for (const file of files) assert.doesNotMatch(readFileSync(new URL(file, top), "utf8"), /[\u2013\u2014]/, file);
  });
  test("has no runtime dependencies", () => {
    assert.deepEqual(JSON.parse(readFileSync(new URL("package.json", top), "utf8")).dependencies, {});
  });
});
