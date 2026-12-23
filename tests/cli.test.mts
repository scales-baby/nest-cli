import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { Nest } from "../dist/api.js";
import { FULL, KEY, MockNest, READ, day } from "./mock-nest.mts";

// Every test runs the built command as its own process, against a local server.
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "nest-cli-"));
const saved = join(home, "nest-cli", "config.json");
after(() => rmSync(home, { recursive: true, force: true }));

let nest: MockNest;
beforeEach(async () => {
  nest = new MockNest();
  await nest.start();
});
afterEach(async () => {
  await nest.stop();
  rmSync(join(home, "nest-cli"), { recursive: true, force: true });
});

type Options = { env?: Record<string, string | undefined>; input?: string };
type Output = { code: number | null; out: string; err: string };

function run(args: string[], { env, input = "" }: Options = {}): Promise<Output> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, APPDATA: home, NEST_API_URL: nest.url, NEST_API_KEY: KEY, ...env },
    });
    let [out, err] = ["", ""];
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      try {
        // True of every run in this file: the key and the sealed key are never shown.
        assert.ok(!(out + err).includes(KEY), "the API key was printed");
        assert.ok(!(out + err).includes("SEALED-KEY"), "the sealed key was printed");
        assert.doesNotMatch(out + err, /\u001b/, "color codes in piped output");
        resolve({ code, out, err });
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** Runs with --json. Standard output must be one JSON value and nothing else. */
async function json(args: string[], options?: Options) {
  const { code, out, err } = await run([...args, "--json"], options);
  assert.equal(err, "", "standard error stays empty with --json");
  return { code, ...JSON.parse(out) };
}

const writes = () => nest.requests.filter((request) => request.method !== "GET");

describe("help and usage", () => {
  test("help lists every command", async () => {
    for (const args of [[], ["--help"], ["-h"], ["help"], ["morning", "--help"]]) {
      const { code, out } = await run(args);
      assert.equal(code, 0);
      for (const word of ["login", "morning", "add", "promise", "focus start", "focus status", "focus done", "focus stop", "done", "logout", "init", "doctor", "handoff", "handoff save", "handoff resume", "--copy", "--dry-run", "--config-path", "--json"]) {
        assert.ok(out.includes(word), word);
      }
    }
  });
  test("help is JSON too when asked", async () => {
    for (const args of [[], ["help"], ["morning", "--help"]]) assert.match((await json(args)).help, /nest morning/);
  });
  test("version matches package.json", async () => {
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    assert.equal((await run(["--version"])).out.trim(), version);
    assert.equal((await json(["--version"])).version, version);
  });
  const mistakes = [
    ["later"], ["morning", "extra"], ["morning", "--loud"], ["add"], ["add", "  "], ["add", "x", "--due"], ["add", "x", "--due", "tomorrow"],
    ["add", "x", "--due", "2027-02-30"], ["add", "x".repeat(501)], ["morning", "--goal"], ["done", "a1b2", "c3d4"], ["done", "not-an-id"],
    ["focus", "pause"], ["focus", "done", "now"], ["focus", "start", "721"], ["focus", "start", "25", "a1b2c3", "d4e5f6"], ["logout", "now"],
    ["init"], ["init", "cursor"], ["init", "--client", "emacs"], ["init", "--client", "toString"], ["init", "--client", "cursor", "--config-path="],
    ["doctor", "now"], ["morning", "--dry-run"], ["doctor", "--client", "cursor"], ["add", "x", "--config-path", "y"],
    ["morning", "--copy"], ["init", "--from", "claude"], ["add", "x", "--task", "y"], ["doctor", "--project", "y"],
  ];
  for (const args of mistakes) {
    test(`refuses: nest ${args.join(" ").slice(0, 40)}`, async () => {
      const plain = await run(args);
      assert.equal(plain.code, 2);
      assert.equal(plain.out, "");
      assert.ok(plain.err.trim());
      const { code, ok, error } = await json([...args.slice(0, args.at(-1) === "--due" ? -1 : undefined), ...(args.at(-1) === "--due" ? ["--due="] : [])]);
      assert.deepEqual([code, ok, error.code], [2, false, "usage"]);
      assert.deepEqual(writes(), [], "nothing was sent");
    });
  }
});

describe("login and logout", () => {
  const noKey = { NEST_API_KEY: undefined };

  test("saves a key that works, for this user only", async () => {
    const { code, out } = await run(["login"], { env: noKey, input: `${KEY}\n` });
    assert.equal(code, 0);
    assert.match(out, /can read, add and finish your tasks/);
    assert.equal(JSON.parse(readFileSync(saved, "utf8")).apiKey, KEY);
    if (process.platform !== "win32") assert.equal(statSync(saved).mode & 0o777, 0o600);
    assert.equal((await run(["morning"], { env: noKey })).code, 0, "the saved key is used");
  });
  test("--json reports access", async () => {
    const result = await json(["login"], { env: noKey, input: KEY });
    assert.deepEqual(result, { code: 0, ok: true, canWrite: true, encrypted: false, scopes: FULL, savedTo: saved });
  });
  test("says when a key is read-only", async () => {
    nest.scopes = READ;
    assert.match((await run(["login"], { env: noKey, input: KEY })).out, /but not change them/);
  });
  test("explains an encrypted account", async () => {
    nest.encrypted = true;
    const { code, out } = await run(["login"], { env: noKey, input: KEY });
    assert.equal(code, 0);
    assert.match(out, /encrypted.*cannot add tasks/s);
  });
  test("checks NEST_API_KEY without saving it", async () => {
    const { code, out } = await run(["login"]);
    assert.equal(code, 0);
    assert.match(out, /Nothing was saved/);
    assert.equal(existsSync(saved), false);
  });
  test("does not save a key Nest refuses", async () => {
    const { code, err } = await run(["login"], { env: noKey, input: "nest_wrongkey_0123456789abcdef" });
    assert.equal(code, 3);
    assert.match(err, /did not accept this API key/);
    assert.equal(existsSync(saved), false);
  });
  test("does not save a key that cannot read tasks", async () => {
    for (const scopes of [["digest:read"], ["crm:read.full"]]) {
      nest.scopes = scopes;
      const { code, error } = await json(["login"], { env: noKey, input: KEY });
      assert.deepEqual([code, error.code], [3, "insufficient_scope"]);
      assert.equal(existsSync(saved), false);
    }
  });
  test("refuses something that is not a key without repeating or sending it", async () => {
    const { code, err } = await run(["login"], { env: noKey, input: "hunter2-hunter2" });
    assert.equal(code, 3);
    assert.doesNotMatch(err, /hunter2/);
    assert.equal(nest.requests.length, 0);
  });
  test("refuses a key on the command line", async () => {
    const { code, err } = await run(["login", KEY], { env: noKey });
    assert.equal(code, 2);
    assert.match(err, /command line/);
    assert.equal(nest.requests.length, 0);
  });
  test("logout deletes the key", async () => {
    await run(["login"], { env: noKey, input: KEY });
    assert.equal((await json(["logout"], { env: noKey })).removed, true);
    assert.equal(existsSync(saved), false);
    assert.equal((await json(["logout"], { env: noKey })).removed, false);
  });
  test("every other command asks for login first", async () => {
    for (const args of [["morning"], ["add", "x"], ["promise", "x"], ["focus"], ["focus", "start"], ["focus", "done"], ["focus", "stop"], ["done"]]) {
      const { code, error } = await json(args, { env: noKey });
      assert.deepEqual([code, error.code], [3, "not_signed_in"], args.join(" "));
    }
    assert.equal(nest.requests.length, 0);
  });
});

describe("morning", () => {
  test("sorts tasks into goals, promises, due and waiting", async () => {
    const goal = nest.add({ title: "Ship pricing", compass: true, dueDate: day(3) });
    const late = nest.add({ title: "Renew domain", dueDate: day(-2) });
    const today = nest.add({ title: "Book flights", dueDate: day(0) });
    const promise = nest.add({ title: "Send Alex deck", direction: "mine", dueDate: day(0), relatedPerson: { _id: "p", name: "Alex" } });
    const undated = nest.add({ title: "Intro for Lee", direction: "mine" });
    const theirs = nest.add({ title: "Contract from Sam", direction: "theirs" });
    nest.add({ title: "Next month", dueDate: day(30) });
    nest.add({ title: "Someday" });
    nest.add({ title: "Finished", compass: true, direction: "mine", dueDate: day(0), status: "done" });
    nest.run(goal._id, 25, 7);

    const result = await json(["morning"]);
    const ids = (list: { id: string }[]) => list.map((task) => task.id);
    assert.deepEqual(ids(result.goals), [goal._id]);
    assert.deepEqual(ids(result.promises), [promise._id, undated._id]);
    assert.deepEqual(ids(result.due), [late._id, today._id]);
    assert.deepEqual(ids(result.waitingOn), [theirs._id]);
    assert.deepEqual(result.due.map((task: any) => task.when), ["overdue", "today"]);
    assert.equal(result.goals[0].when, "later");
    assert.equal(result.goals[0].due, day(3).slice(0, 10));
    assert.equal(result.promises[0].person, "Alex");
    assert.equal(result.focus.title, "Ship pricing");
    assert.equal(result.focus.remainingMinutes, 18);
    assert.equal(result.encrypted, false);
    assert.equal(result.tasks, undefined);

    const { code, out } = await run(["morning"]);
    assert.equal(code, 0);
    assert.match(out, /In focus\n {2}18 min left {2}Ship pricing/);
    assert.match(out, /Goals this week\n.*Ship pricing/);
    assert.match(out, /Promises you owe\n.*today +Send Alex deck \(Alex\)\n.*Intro for Lee/);
    assert.match(out, /Due\n.*overdue, .*Renew domain\n.*today +Book flights/);
    assert.match(out, /Waiting on others\n.*Contract from Sam/);
    assert.ok(out.includes(goal._id.slice(-6)));
    assert.doesNotMatch(out, /Next month|Someday|Finished/);
    assert.deepEqual(writes(), []);
  });
  test("a goal that is also a promise is in both lists", async () => {
    nest.add({ compass: true, direction: "mine" });
    const { goals, promises, due } = await json(["morning"]);
    assert.deepEqual([goals.length, promises.length, due.length], [1, 1, 0]);
  });
  test("an empty day says so", async () => {
    assert.match((await run(["morning"])).out, /Nothing due/);
    assert.deepEqual(await json(["morning"]), { code: 0, ok: true, focus: null, goals: [], promises: [], due: [], waitingOn: [], encrypted: false });
  });
  test("an encrypted account shows sealed titles and why", async () => {
    nest.encrypted = true;
    nest.add({ title: "", enc: { v: 1, ct: "CIPHER" }, compass: true });
    nest.add({ title: "Shared one", tier: "working", compass: true });
    const { out } = await run(["morning"]);
    assert.match(out, /\(encrypted\)/);
    assert.match(out, /Shared one/);
    assert.match(out, /Your Nest account is encrypted/);
    const result = await json(["morning"]);
    assert.equal(result.encrypted, true);
    assert.deepEqual(result.goals.map((task: any) => task.title), [null, "Shared one"]);
    assert.doesNotMatch(JSON.stringify(result), /CIPHER/);
  });
  test("a title cannot send commands to the terminal", async () => {
    nest.add({ title: "\u001b]0;owned\u0007\u001b[2JHi\nthere", compass: true });
    assert.match((await run(["morning"])).out, /Hi there\n$/);
  });
  test("works with a read-only key", async () => {
    nest.scopes = READ;
    assert.equal((await run(["morning"])).code, 0);
  });
});

describe("add and promise", () => {
  test("adds a plain task and sends nothing extra", async () => {
    const { code, out } = await run(["add", "Water", "the", "plants"]);
    assert.equal(code, 0);
    assert.match(out, /^Added task: Water the plants\nID [a-f0-9]{6}\n$/);
    assert.deepEqual(writes()[0]!.body, { title: "Water the plants" });
  });
  test("--goal, --promise and --due", async () => {
    const { task } = await json(["add", "Ship it", "--goal", "--promise", "--due", "2027-01-15"]);
    assert.deepEqual(writes()[0]!.body, { title: "Ship it", compass: true, direction: "mine", dueDate: "2027-01-15" });
    assert.deepEqual([task.goal, task.promise, task.due], [true, "mine", "2027-01-15"]);
    assert.equal(task.shortId, task.id.slice(-6));
  });
  test("promise is a shortcut", async () => {
    assert.match((await run(["promise", "Send Alex deck"])).out, /^Added promise: Send Alex deck/);
    assert.deepEqual(writes()[0]!.body, { title: "Send Alex deck", direction: "mine" });
  });
  test("a title may start with a dash after --, and --json there is part of it", async () => {
    const { out } = await run(["add", "--", "--json", "flag", "docs"]);
    assert.match(out, /^Added task: --json flag docs/);
  });
  test("an encrypted account is told why, and nothing is saved", async () => {
    nest.encrypted = true;
    const plain = await run(["promise", "Send Alex deck"]);
    assert.equal(plain.code, 1);
    assert.match(plain.err, /Nothing was saved. Your Nest account is encrypted/);
    assert.equal((await json(["add", "x"])).error.code, "encrypted_account_needs_ciphertext");
    assert.equal(nest.tasks.length, 0);
  });
  test("a full plan is explained", async () => {
    nest.fail = { on: "POST", status: 402, body: '{"data":null,"error":"plan_limit"}' };
    const { code, error } = await json(["add", "x", "--goal"]);
    assert.deepEqual([code, error.code], [1, "plan_limit"]);
  });
});

describe("focus", () => {
  test("start picks the first goal and says so", async () => {
    nest.add({ title: "Due today", dueDate: day(0) });
    nest.add({ title: "Later goal", compass: true, dueDate: day(5) });
    const first = nest.add({ title: "First goal", compass: true, dueDate: day(1) });
    const { code, out } = await run(["focus", "start"]);
    assert.equal(code, 0);
    assert.match(out, /In focus: First goal \(25 min\)\nPicked your first goal this week/);
    assert.deepEqual(writes()[0]!.body, { taskId: first._id, targetMinutes: 25 });
  });
  test("with no goal it picks a due promise, then a due task", async () => {
    nest.add({ title: "Promise for later", direction: "mine", dueDate: day(9) });
    const due = nest.add({ title: "Due", dueDate: day(-1) });
    assert.equal((await json(["focus", "start"])).focus.taskId, due._id);
    nest.focus = null;
    const promise = nest.add({ title: "Promise for today", direction: "mine", dueDate: day(0) });
    assert.equal((await json(["focus", "start"])).focus.taskId, promise._id);
  });
  test("with nothing to pick it asks for a task", async () => {
    nest.add({ title: "Someday" });
    const { code, error } = await json(["focus", "start"]);
    assert.deepEqual([code, error.code], [1, "nothing_to_focus_on"]);
    assert.deepEqual(writes(), []);
  });
  test("every way to give the time and the task", async () => {
    const task = nest.add({ title: "Deck" });
    const short = task._id.slice(-6);
    const forms: [string[], number][] = [
      [["focus", "start", "45", short], 45], [["focus", "45m", short], 45], [["focus", "1h30m", task._id], 90],
      [["focus", "start", short], 25], [["focus", "start", task._id.toUpperCase()], 25], [["focus", "0", short], 0],
    ];
    for (const [args, minutes] of forms) {
      nest.focus = null;
      const { focus } = await json(args);
      assert.deepEqual([focus.taskId, focus.targetMinutes, focus.title], [task._id, minutes, "Deck"], args.join(" "));
    }
  });
  test("a running session is not replaced by accident", async () => {
    const task = nest.add({ title: "Deck", compass: true });
    nest.run(task._id, 25, 5);
    const { code, err } = await run(["focus", "25m"]);
    assert.equal(code, 1);
    assert.match(err, /Already in focus: Deck \(20 min left\)/);
    assert.equal((await json(["focus", "25m"])).error.code, "already_running");
    assert.deepEqual(writes(), []);
  });
  test("naming another task switches, naming the same one does not", async () => {
    const [a, b] = [nest.add({ title: "A" }), nest.add({ title: "B" })];
    nest.run(a._id, 25, 5);
    const same = await json(["focus", "start", "50", a._id]);
    assert.deepEqual([same.alreadyRunning, same.stoppedPrevious, same.focus.targetMinutes], [true, false, 25]);
    assert.match((await run(["focus", "start", b._id])).out, /In focus: B.*\nYour earlier focus session was stopped/);
    assert.equal(nest.focus!.taskId, b._id);
  });
  test("a finished task cannot be started", async () => {
    const task = nest.add({ status: "done" });
    assert.equal((await json(["focus", "start", task._id])).error.code, "not_found");
  });
  test("status, with and without a session", async () => {
    assert.equal((await run(["focus", "status"])).out, "No focus session is running.\n");
    assert.deepEqual(await json(["focus"]), { code: 0, ok: true, focus: null });
    const task = nest.add({ title: "Deck" });
    const session = nest.run(task._id, 25, 7);
    assert.equal((await run(["focus"])).out, "18 min left  Deck\n");
    const { focus } = await json(["focus", "status"]);
    assert.deepEqual(focus, {
      id: session.id, taskId: task._id, title: "Deck", startedAt: session.startedAt, targetMinutes: 25,
      elapsedMinutes: 7, remainingMinutes: 18, endsAt: new Date(Date.parse(session.startedAt) + 25 * 60_000).toISOString(),
    });
  });
  test("done ends the timer and completes the task", async () => {
    const task = nest.add({ title: "Deck" });
    nest.run(task._id, 25, 20);
    assert.match((await run(["focus", "done"])).out, /^Done: Deck \(20 min of focus\)/);
    assert.deepEqual([nest.focus, nest.outcomes, task.status], [null, ["done"], "done"]);
  });
  test("stop leaves the task open", async () => {
    const task = nest.add({ title: "Deck" });
    nest.run(task._id, 25, 10);
    const { focusMinutes, task: shown } = await json(["focus", "stop"]);
    assert.deepEqual([focusMinutes, shown.status, task.status], [10, "todo", "todo"]);
    nest.run(task._id, 25, 30);
    assert.match((await run(["focus", "stop"])).out, /^Stopped after 30 min. Still open: Deck/);
    assert.deepEqual(nest.outcomes, ["stopped", "progress"]);
  });
  test("done and stop need a running session", async () => {
    for (const action of ["done", "stop"]) {
      const { code, error } = await json(["focus", action]);
      assert.deepEqual([code, error.code], [1, "not_running"]);
    }
  });
  test("if the task cannot be completed, it says the timer ended", async () => {
    const task = nest.add({ title: "Deck" });
    nest.run(task._id, 25, 10);
    nest.fail = { on: "PATCH /api/tasks/", status: 503, body: "{}" };
    const { code, err } = await run(["focus", "done"]);
    assert.equal(code, 1);
    assert.match(err, /ended after 10 min, but Nest did not confirm that the task was completed/);
    nest.run(task._id, 25, 10);
    nest.fail = { on: "PATCH /api/tasks/", status: 409, body: '{"data":null,"error":"record_changed"}' };
    assert.match((await run(["focus", "done"])).err, /but the task was not completed\. Nothing was saved/);
  });
  test("works on a sealed task", async () => {
    nest.encrypted = true;
    const task = nest.add({ title: "", enc: { v: 1 } });
    assert.match((await run(["focus", "start", task._id])).out, /In focus: \(encrypted\)/);
    assert.equal((await json(["focus", "done"])).task.status, "done");
  });
});

describe("done", () => {
  test("completes by short or full ID, once", async () => {
    for (const cut of [-6, 0]) {
      const task = nest.add({ title: "Book flights" });
      assert.equal((await run(["done", task._id.slice(cut)])).out, "Done: Book flights\n");
      assert.equal(task.status, "done");
    }
    const [task] = nest.tasks;
    const before = writes().length;
    assert.equal((await json(["done", task!._id])).alreadyDone, true);
    assert.equal(writes().length, before, "an already finished task is left alone");
  });
  test("a repeating task reports its next date", async () => {
    const task = nest.add({ title: "Review", recurrence: "weekly", dueDate: day(0) });
    const result = await json(["done", task._id]);
    assert.deepEqual([result.task.status, result.nextDue, result.task.repeats], ["todo", day(7).slice(0, 10), "weekly"]);
  });
  test("with no ID it finishes the task in focus", async () => {
    const task = nest.add({ title: "Deck" });
    nest.run(task._id, 25, 3);
    assert.equal((await json(["done"])).focusMinutes, 3);
    assert.equal(task.status, "done");
    assert.equal((await run(["done"])).code, 2);
  });
  test("ends the timer when the task in focus is named", async () => {
    const task = nest.add();
    nest.run(task._id, 25, 3);
    await run(["done", task._id]);
    assert.deepEqual([nest.focus, nest.outcomes], [null, ["done"]]);
  });
  test("leaves the timer alone for another task", async () => {
    const [a, b] = [nest.add(), nest.add()];
    nest.run(a._id);
    await run(["done", b._id]);
    assert.equal(nest.focus!.taskId, a._id);
  });
  test("an ID that fits two tasks changes neither", async () => {
    nest.add({ _id: "68f0c0de0000000000abcdef", title: "One" });
    nest.add({ _id: "68f0c0de1111111111abcdef", title: "Two" });
    const { code, err } = await run(["done", "abcdef"]);
    assert.equal(code, 1);
    assert.match(err, /68f0c0de0000000000abcdef {2}One\n.*68f0c0de1111111111abcdef {2}Two/);
    assert.deepEqual(writes(), []);
  });
  test("an unknown ID", async () => {
    assert.equal((await json(["done", "abcdef"])).error.code, "not_found");
    assert.equal((await json(["done", "68f0c0de0000000000ffffff"])).error.code, "not_found");
  });
  test("a task that changed in the meantime is not touched", async () => {
    const task = nest.add();
    const read = nest.requests;
    nest.fail = null;
    // Someone else saves between this tool's read and its write.
    const push = read.push.bind(read);
    read.push = (...items) => {
      if (items[0]!.path === "/api/focus/") task.updatedAt = "2020-01-01T00:00:00.000Z";
      return push(...items);
    };
    assert.equal((await json(["done", task._id])).error.code, "record_changed");
    assert.equal(task.status, "todo");
  });
});

describe("when Nest says no", () => {
  const changes = [["add", "x"], ["promise", "x"], ["focus", "start"], ["focus", "done"], ["focus", "stop"], ["done"]];

  test("a refused key: exit 3 and how to fix it, on every command", async () => {
    for (const args of [["morning"], ["focus"], ...changes]) {
      const { code, err } = await run(args, { env: { NEST_API_KEY: "nest_revoked0_0123456789abcdef" } });
      assert.equal(code, 3, args.join(" "));
      assert.match(err, /did not accept this API key.*nest login/);
      assert.doesNotMatch(err, /revoked0/);
    }
  });
  test("a read-only key: names the missing permission on every change", async () => {
    nest.scopes = READ;
    for (const args of changes) {
      nest.tasks = [];
      nest.focus = null;
      const task = nest.add({ compass: true });
      if (args[1] !== "start") nest.run(task._id);
      const { code, error } = await json(args);
      assert.deepEqual([code, error.code, error.requiredScope], [3, "insufficient_scope", "tasks:write"], args.join(" "));
      assert.match(error.message, /read-only, so nothing was saved/);
      assert.equal(task.status, "todo");
    }
  });
  test("a key that cannot read tasks", async () => {
    nest.scopes = ["crm:read.full"];
    const { code, error } = await json(["morning"]);
    assert.deepEqual([code, error.requiredScope], [3, "tasks:read"]);
  });
  test("an outage while reading, and while saving", async () => {
    nest.fail = { on: "", status: 503, body: '{"data":null,"error":"unavailable"}' };
    assert.match((await json(["morning"])).error.message, /having trouble \(503\). Try again/);
    assert.match((await json(["add", "x"])).error.message, /may or may not have been saved/);
    assert.equal(writes().length, 1, "a change is never sent twice");
  });
  test("too many requests", async () => {
    nest.fail = { on: "", status: 429, body: "slow down" };
    assert.equal((await json(["morning"])).error.code, "rate_limited");
  });
  test("a page that is not the API", async () => {
    for (const body of ["<html>Sign in to the wifi</html>", "null", "[]", "{}", '{"data":{"nope":1}}', '{"data":null}']) {
      nest.fail = { on: "", status: 200, body };
      assert.equal((await json(["morning"])).error.code, "unexpected_answer", body);
    }
  });
  test("a server without the Nest API", async () => {
    nest.fail = { on: "", status: 404, body: "Not here" };
    for (const args of [["login"], ["morning"], ["focus"], ["add", "x"]]) {
      assert.match((await json(args)).error.message, /Check NEST_API_URL/, args.join(" "));
    }
  });
  test("a redirect is not followed, so the key stays put", async () => {
    const elsewhere = new MockNest();
    await elsewhere.start();
    nest.fail = { on: "", status: 307, body: "", headers: { location: `${elsewhere.url}/api/focus/` } };
    assert.equal((await run(["focus"])).code, 1);
    assert.equal(elsewhere.requests.length, 0);
    await elsewhere.stop();
  });
  test("an unknown refusal is shown safely", async () => {
    nest.fail = { on: "", status: 400, body: JSON.stringify({ data: null, error: "Odd\u001b[31m thing" }) };
    assert.match((await run(["add", "x"])).err, /refused the request \(400\): Odd \[31m thing/);
  });
  test("no connection", async () => {
    const env = { NEST_API_URL: "http://127.0.0.1:1" };
    assert.equal((await json(["morning"], { env })).error.code, "offline");
    assert.match((await json(["add", "x"], { env })).error.message, /may or may not have been saved/);
  });
  test("no answer in time", async () => {
    nest.hang = true;
    const client = new Nest(nest.url, KEY, 50);
    await assert.rejects(client.focus(), { code: "timeout", message: "Nest took too long to answer." });
    await assert.rejects(client.addTask({ title: "x" }), { code: "timeout", message: /may or may not have been saved/ });
  });
  test("an unsafe server address is refused before the key is sent", async () => {
    const { code, error } = await json(["morning"], { env: { NEST_API_URL: "http://nest.example.com" } });
    assert.deepEqual([code, error.code], [2, "bad_api_url"]);
  });
});

test("requests look the way Nest expects", async () => {
  const task = nest.add({ compass: true });
  await run(["morning"]);
  await run(["focus", "25m"]);
  await run(["focus", "done"]);
  await run(["add", "x"]);
  assert.ok(nest.requests.length > 8);
  for (const { path, headers, method } of nest.requests) {
    assert.match(path, /^\/api\/[a-z/0-9]+\/(\?|$)/, "a missing slash would redirect");
    assert.equal(headers.authorization, `Bearer ${KEY}`);
    assert.equal(headers["content-type"], method === "GET" ? undefined : "application/json");
  }
  assert.equal(task.status, "done");
});
