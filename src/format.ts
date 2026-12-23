import type { NestFocus, NestTask } from "./api.js";

/** The task shape every command prints with --json. */
export type Task = {
  id: string;
  shortId: string;
  /** Null when the title is encrypted. */
  title: string | null;
  /** YYYY-MM-DD, or a full timestamp when the task has a time. */
  due: string | null;
  status: string;
  priority: string;
  goal: boolean;
  /** "mine": you owe it. "theirs": they owe you. */
  promise: "mine" | "theirs" | null;
  repeats: string | null;
  person: string | null;
  encrypted: boolean;
};

export type Focus = NestFocus & { title: string | null; endsAt: string | null };

/** Titles come from the network. Control and direction characters could rewrite the terminal. */
export function clean(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const UNSEEN = /(?![\n\t])[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu;

/** For text with file names in it, which can hold the same characters. Spaces, tabs and lines stay as they are. */
export const visible = (text: string) => text.replace(UNSEEN, "?");

/** The same for JSON, where an escape keeps the value whole. */
export const visibleJson = (text: string) => text.replace(UNSEEN, (letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** Midnight UTC is how Nest stores a day with no time. */
export function dueOf(value: string | null | undefined): string | null {
  const at = value ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const iso = at.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
}

export function toTask(raw: NestTask): Task {
  const encrypted = !!raw.enc;
  const person = raw.relatedPerson && typeof raw.relatedPerson === "object" ? raw.relatedPerson.name : "";
  return {
    id: raw._id,
    shortId: raw._id.slice(-6),
    title: encrypted ? null : (raw.title ?? ""),
    due: dueOf(raw.dueDate),
    status: raw.status ?? "todo",
    priority: raw.priority ?? "medium",
    goal: raw.compass === true,
    promise: raw.direction ?? null,
    repeats: raw.recurrence || null,
    person: person || null,
    encrypted,
  };
}

export function toFocus(raw: NestFocus, task: NestTask | undefined): Focus {
  const ends = Date.parse(raw.startedAt) + raw.targetMinutes * 60_000;
  return {
    id: raw.id,
    taskId: raw.taskId,
    title: task && !task.enc ? (task.title ?? "") : null,
    startedAt: raw.startedAt,
    targetMinutes: raw.targetMinutes,
    elapsedMinutes: raw.elapsedMinutes,
    remainingMinutes: raw.remainingMinutes,
    endsAt: raw.targetMinutes ? new Date(ends).toISOString() : null,
  };
}

export const titleText = (title: string | null) => (title === null ? "(encrypted)" : clean(title) || "(untitled)");

export function dayText(due: string, now = new Date()): string {
  const timed = due.length > 10;
  const at = new Date(due);
  const zone = timed ? {} : { timeZone: "UTC" };
  const year = timed ? at.getFullYear() : at.getUTCFullYear();
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    ...(year === now.getFullYear() ? {} : { year: "numeric" }),
    ...(timed ? { hour: "2-digit", minute: "2-digit" } : {}),
    ...zone,
  }).format(at);
}

export function minutesText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} h` : "", rest || !hours ? `${rest} min` : ""].filter(Boolean).join(" ");
}

export function clockText(focus: Pick<NestFocus, "remainingMinutes" | "elapsedMinutes" | "targetMinutes">): string {
  if (focus.remainingMinutes === null) return `${minutesText(focus.elapsedMinutes)} so far`;
  if (focus.remainingMinutes > 0) return `${minutesText(focus.remainingMinutes)} left`;
  const over = focus.elapsedMinutes - focus.targetMinutes;
  return over > 0 ? `time is up, ${minutesText(over)} over` : "time is up";
}
