import type { Nest, NestFocus, NestTask } from "./api.js";
import { EXIT, NestError, usage } from "./errors.js";
import { clockText, dayText, minutesText, titleText, toFocus, toTask, type Focus, type Task } from "./format.js";

/** What a command prints: `json` with --json, `text` without. */
export type Result = { json: object; text: string };

export type Style = { bold(text: string): string; dim(text: string): string };

type When = "overdue" | "today" | "later" | null;
type DatedTask = Task & { when: When };

const FULL_ID = /^[a-f0-9]{24}$/;
const SHORT_ID = /^[a-f0-9]{4,23}$/;
const DEFAULT_MINUTES = 25;
const MAX_MINUTES = 720;

const isOpen = (task: NestTask) => task.status !== "done";

const SEALED_NOTE =
  "Your Nest account is encrypted. This tool cannot read private titles, so they show as (encrypted). Items you share in Nest as Working show in full.";

// ---------- morning ----------

type Brief = { goals: DatedTask[]; promises: DatedTask[]; due: DatedTask[]; waitingOn: DatedTask[]; tasks: NestTask[] };

/** Nest decides what is overdue or due today, so the answer follows the time zone saved there. */
async function readBrief(nest: Nest): Promise<Brief> {
  const [tasks, overdue, today] = await Promise.all([nest.tasks(), nest.tasks("overdue"), nest.tasks("today")]);
  const late = new Set(overdue.map((task) => task._id));
  const now = new Set(today.map((task) => task._id));
  const open = tasks
    .filter(isOpen)
    .map((raw): DatedTask => {
      const task = toTask(raw);
      const when = late.has(task.id) ? "overdue" : now.has(task.id) ? "today" : task.due ? "later" : null;
      return { ...task, when };
    })
    .sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.id.localeCompare(b.id));
  return {
    tasks,
    goals: open.filter((task) => task.goal),
    promises: open.filter((task) => task.promise === "mine"),
    due: open.filter((task) => !task.goal && !task.promise && (task.when === "overdue" || task.when === "today")),
    waitingOn: open.filter((task) => task.promise === "theirs"),
  };
}

function whenText(task: DatedTask): string {
  if (task.when === "today") return task.due!.length > 10 ? dayText(task.due!) : "today";
  if (!task.due) return "";
  return task.when === "overdue" ? `overdue, ${dayText(task.due)}` : dayText(task.due);
}

function section(heading: string, tasks: DatedTask[], style: Style): string {
  const width = Math.max(...tasks.map((task) => whenText(task).length));
  const rows = tasks.map((task) => {
    const when = width ? whenText(task).padEnd(width) + "  " : "";
    const person = task.person ? style.dim(` (${titleText(task.person)})`) : "";
    return `  ${style.dim(task.shortId)}  ${when}${titleText(task.title)}${person}`;
  });
  return [style.bold(heading), ...rows].join("\n");
}

export async function morning(nest: Nest, style: Style): Promise<Result> {
  const [{ tasks, ...lists }, running] = await Promise.all([readBrief(nest), nest.focus()]);
  const focus = running && toFocus(running, tasks.find((task) => task._id === running.taskId));
  const encrypted = tasks.some((task) => task.enc);
  const sections = [
    focus && `${style.bold("In focus")}\n  ${clockText(focus)}  ${titleText(focus.title)}`,
    lists.goals.length && section("Goals this week", lists.goals, style),
    lists.promises.length && section("Promises you owe", lists.promises, style),
    lists.due.length && section("Due", lists.due, style),
    lists.waitingOn.length && section("Waiting on others", lists.waitingOn, style),
  ].filter(Boolean);
  if (!sections.length) sections.push('Nothing due and no promises open.\nSet a goal: nest add "Ship the pricing page" --goal');
  if (encrypted) sections.push(style.dim(SEALED_NOTE));
  return { json: { focus, ...lists, encrypted }, text: sections.join("\n\n") };
}

// ---------- add ----------

function checkDay(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) {
    throw usage("--due needs a real date, like 2027-01-15.");
  }
  return day;
}

export async function add(
  nest: Nest,
  words: string[],
  options: { goal: boolean; promise: boolean; due: string | undefined },
): Promise<Result> {
  const title = words.join(" ").trim();
  if (!title) throw usage('Say what to add, like: nest add "Send Alex deck"');
  if (title.length > 500) throw usage("That title is too long. Nest allows 500 characters.");
  const created = await nest.addTask({
    title,
    ...(options.goal ? { compass: true } : {}),
    ...(options.promise ? { direction: "mine" } : {}),
    ...(options.due === undefined ? {} : { dueDate: checkDay(options.due) }),
  });
  const task = toTask(created);
  const kind = task.goal ? (task.promise ? "goal and promise" : "goal") : task.promise ? "promise" : "task";
  const due = task.due ? `, due ${dayText(task.due)}` : "";
  return { json: { task }, text: `Added ${kind}${due}: ${titleText(task.title)}\nID ${task.shortId}` };
}

// ---------- finding a task ----------

/** Accepts the full ID, or the end of it as printed by nest morning. */
async function findTask(nest: Nest, given: string): Promise<NestTask> {
  const id = given.toLowerCase();
  if (FULL_ID.test(id)) return nest.task(id);
  if (!SHORT_ID.test(id)) throw usage("That is not a task ID. Run nest morning to see them.");
  const matches = (await nest.tasks()).filter((task) => isOpen(task) && task._id.endsWith(id));
  if (matches.length > 1) {
    const list = matches.map((task) => `  ${task._id}  ${titleText(toTask(task).title)}`).join("\n");
    throw new NestError("ambiguous_id", `More than one open task ends in ${id}. Use the full ID:\n${list}`);
  }
  if (!matches[0]) throw new NestError("not_found", `No open task ends in ${id}. Run nest morning to see them.`);
  return matches[0];
}

// ---------- done ----------

type Ended = { taskId: string; minutes: number };

async function complete(nest: Nest, before: NestTask, ended: Ended | null): Promise<Result> {
  let after: NestTask;
  try {
    after = await nest.completeTask(before);
  } catch (error) {
    if (!ended || !(error instanceof NestError)) throw error;
    // Completing a repeating task twice skips a date, so do not claim more than is known.
    const unknown = ["timeout", "offline", "unavailable", "unexpected_answer"].includes(error.code);
    const outcome = unknown ? "Nest did not confirm that the task was completed" : "the task was not completed";
    throw new NestError(error.code, `The focus session ended after ${minutesText(ended.minutes)}, but ${outcome}. ${error.message}`, error.exit, error.requiredScope);
  }
  const task = toTask(after);
  const repeated = after.status !== "done";
  const time = ended ? ` (${minutesText(ended.minutes)} of focus)` : "";
  const next = repeated && task.due ? `\nIt repeats. Next one is ${dayText(task.due)}.` : "";
  return {
    json: { task, alreadyDone: false, nextDue: repeated ? task.due : null, focusMinutes: ended?.minutes ?? null },
    text: `Done: ${titleText(task.title)}${time}${next}`,
  };
}

export async function done(nest: Nest, given: string | undefined): Promise<Result> {
  if (given === undefined) {
    const running = await nest.focus();
    if (!running) throw usage("Which task? Run nest morning to see the IDs, then: nest done <task-id>");
    return finishRunning(nest, running);
  }
  const task = await findTask(nest, given);
  if (!isOpen(task)) {
    const already = toTask(task);
    return {
      json: { task: already, alreadyDone: true, nextDue: null, focusMinutes: null },
      text: `Already done: ${titleText(already.title)}`,
    };
  }
  const running = await nest.focus();
  return running?.taskId === task._id ? finishRunning(nest, running, task) : complete(nest, task, null);
}

/** Ends the timer first, so its minutes are right, then completes the task. Claude does the same. */
async function finishRunning(nest: Nest, running: NestFocus, known?: NestTask): Promise<Result> {
  const task = known ?? (await nest.task(running.taskId));
  return complete(nest, task, await nest.endFocus(running.id, "done"));
}

// ---------- focus ----------

/** Reads 25, 25m, 1h or 1h30m. Null when it is not a length of time. */
export function parseMinutes(text: string): number | null {
  const match = /^(?:(\d{1,2})h)?(?:(\d{1,3})m?)?$/i.exec(text);
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  return Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
}

async function pickTask(nest: Nest): Promise<{ task: NestTask; why: string }> {
  const brief = await readBrief(nest);
  const pressing = (task: DatedTask) => task.when === "overdue" || task.when === "today";
  const [pick, why] = brief.goals[0]
    ? [brief.goals[0], "your first goal this week"]
    : brief.promises.some(pressing)
      ? [brief.promises.find(pressing), "a promise that is due"]
      : [brief.due[0], "your first task that is due"];
  const task = pick && brief.tasks.find((candidate) => candidate._id === pick.id);
  if (!task) {
    throw new NestError("nothing_to_focus_on", 'No goal or due task to focus on. Add one with nest add "..." --goal, or pass a task ID.');
  }
  return { task, why };
}

export async function focusStart(nest: Nest, args: string[]): Promise<Result> {
  const minutes = args[0] === undefined ? null : parseMinutes(args[0]);
  const rest = minutes === null ? args : args.slice(1);
  if (rest.length > 1) throw usage("Use: nest focus start [minutes] [task-id]");
  const target = minutes ?? DEFAULT_MINUTES;
  if (target > MAX_MINUTES) throw usage(`A focus session can last up to ${MAX_MINUTES} minutes.`);

  const before = await nest.focus();
  if (before && rest[0] === undefined) {
    const title = toFocus(before, await nest.task(before.taskId)).title;
    throw new NestError(
      "already_running",
      `Already in focus: ${titleText(title)} (${clockText(before)}). End it with nest focus done or nest focus stop, or pass a task ID to switch.`,
    );
  }
  const { task, why } = rest[0] === undefined ? await pickTask(nest) : { task: await findTask(nest, rest[0]), why: "" };
  const focus = toFocus(await nest.startFocus(task._id, target), task);
  const alreadyRunning = before?.id === focus.id;
  const json = { focus, alreadyRunning, stoppedPrevious: !!before && !alreadyRunning };
  if (alreadyRunning) return { json, text: `Already in focus: ${titleText(focus.title)} (${clockText(focus)})` };
  return {
    json,
    text: [
      `In focus: ${titleText(focus.title)} (${target ? minutesText(target) : "stopwatch"})`,
      why && `Picked ${why}. Choose another with nest focus start ${target} <task-id>`,
      before && "Your earlier focus session was stopped.",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

async function readFocus(nest: Nest): Promise<Focus | null> {
  const running = await nest.focus();
  return running && toFocus(running, await nest.task(running.taskId));
}

export async function focusStatus(nest: Nest): Promise<Result> {
  const focus = await readFocus(nest);
  return { json: { focus }, text: focus ? `${clockText(focus)}  ${titleText(focus.title)}` : "No focus session is running." };
}

async function mustBeRunning(nest: Nest): Promise<NestFocus> {
  const running = await nest.focus();
  if (!running) throw new NestError("not_running", "No focus session is running.");
  return running;
}

export async function focusDone(nest: Nest): Promise<Result> {
  return finishRunning(nest, await mustBeRunning(nest));
}

/** Ends the timer and leaves the task open. Running out the clock counts as progress, as it does in Nest. */
export async function focusStop(nest: Nest): Promise<Result> {
  const running = await mustBeRunning(nest);
  const task = toTask(await nest.task(running.taskId));
  const ended = await nest.endFocus(running.id, running.remainingMinutes === 0 ? "progress" : "stopped");
  return {
    json: { task, focusMinutes: ended.minutes },
    text: `Stopped after ${minutesText(ended.minutes)}. Still open: ${titleText(task.title)}`,
  };
}

// ---------- login ----------

export async function checkAccess(nest: Nest): Promise<{ canWrite: boolean; encrypted: boolean; scopes: string[]; text: string }> {
  const { encState, scopes } = await nest.access();
  if (!scopes.includes("tasks:read")) {
    throw new NestError("insufficient_scope", "This API key cannot read your tasks, so nothing was saved.", EXIT.access, "tasks:read");
  }
  const canWrite = scopes.includes("tasks:write");
  const encrypted = encState !== "unencrypted";
  const text = [
    `Connected to Nest. This key can read${canWrite ? ", add and finish" : ""} your tasks${canWrite ? "." : ", but not change them."}`,
    encrypted && `${SEALED_NOTE} It also cannot add tasks. Finishing tasks and the focus timer work.`,
  ]
    .filter(Boolean)
    .join("\n");
  return { canWrite, encrypted, scopes, text };
}
