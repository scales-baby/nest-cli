import { KEY_PAGE, SITE } from "./config.js";
import { EXIT, NestError } from "./errors.js";
import { clean } from "./format.js";

/** A task as Nest sends it. Only the fields this tool reads. */
export type NestTask = {
  _id: string;
  title?: string;
  dueDate?: string | null;
  compass?: boolean;
  status?: string;
  priority?: string;
  recurrence?: string;
  direction?: "mine" | "theirs" | null;
  relatedPerson?: string | { name?: string } | null;
  enc?: unknown;
  updatedAt?: string;
};

export type NestFocus = {
  id: string;
  taskId: string;
  startedAt: string;
  targetMinutes: number;
  elapsedMinutes: number;
  /** Null when the session is a stopwatch. */
  remainingMinutes: number | null;
};

export type Access = { encState: string; scopes: string[] };

const isTask = (data: any) => typeof data?._id === "string";
const isFocus = (data: any) => typeof data?.id === "string" && Number.isFinite(Date.parse(data.startedAt));

/** Nest's short error codes in plain words. */
const REFUSALS: Record<string, string> = {
  encrypted_account_needs_ciphertext:
    "Nothing was saved. Your Nest account is encrypted, and this tool never has your encryption password, so it cannot add tasks. " +
    `Add it in Nest: ${SITE}`,
  plan_limit: "Nothing was saved. Your Nest plan has no room for this.",
  record_changed: "Nothing was saved. This task was just changed somewhere else. Check it, then try again.",
  not_running: "That focus session has already ended.",
  busy: "Another device just started a focus session. Try again.",
};

function refusal(status: number, path: string, body: { error?: unknown; requiredScope?: unknown } | null, writing: boolean): NestError {
  const code = typeof body?.error === "string" ? body.error : "";
  if (status === 401) {
    return new NestError(
      "key_refused",
      `Nest did not accept this API key. It may have been disconnected. Get a new one at ${KEY_PAGE} and run nest login.`,
      EXIT.access,
    );
  }
  if (code === "insufficient_scope") {
    const scope = typeof body?.requiredScope === "string" ? clean(body.requiredScope) : undefined;
    const need = writing ? "This API key is read-only, so nothing was saved." : "This API key cannot read your tasks.";
    return new NestError(
      code,
      `${need}${scope ? ` It is missing the ${scope} permission.` : ""} Run nest login to see how to get another one.`,
      EXIT.access,
      scope,
    );
  }
  if (REFUSALS[code]) return new NestError(code, REFUSALS[code]);
  if (status === 404 && (/^\/api\/tasks\/./.test(path) || (writing && path === "/api/focus/")) && !path.includes("?")) {
    return new NestError("not_found", "Nest has no open task with that ID.");
  }
  if (status === 404) return new NestError("unexpected_answer", "That address does not have the Nest API. Check NEST_API_URL.");
  if (status === 429) return new NestError("rate_limited", "Too many requests. Wait a minute, then try again.");
  if (status >= 500) {
    return new NestError("unavailable", `Nest is having trouble (${status}). ${writing ? UNSURE : "Try again in a minute."}`);
  }
  return new NestError("refused", `Nest refused the request (${status})${code ? `: ${clean(code).slice(0, 200)}` : "."}`);
}

const UNSURE = `Your change may or may not have been saved. Check in Nest (${SITE}) before you try again.`;

export class Nest {
  readonly #base: string;
  readonly #key: string;
  readonly #timeout: number;

  constructor(base: string, key: string, timeout = 15_000) {
    this.#base = base;
    this.#key = key;
    this.#timeout = timeout;
  }

  async #call<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    looksRight: (data: any) => boolean,
    body?: object,
    headers?: Record<string, string>,
  ): Promise<T> {
    const writing = method !== "GET";
    let status: number;
    let text: string;
    try {
      const response = await fetch(this.#base + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.#key}`,
          Accept: "application/json",
          "User-Agent": "nest-cli",
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : null,
        // Following a redirect could hand the key to another address.
        redirect: "manual",
        signal: AbortSignal.timeout(this.#timeout),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      const slow = (error as Error).name === "TimeoutError";
      throw new NestError(
        slow ? "timeout" : "offline",
        `${slow ? "Nest took too long to answer." : `Could not reach ${new URL(this.#base).host}. Check your connection.`}${writing ? ` ${UNSURE}` : ""}`,
      );
    }
    let answer: { data?: unknown; error?: unknown; requiredScope?: unknown } | null = null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object") answer = parsed;
    } catch {
      // Not from the Nest API: a proxy, a sign-in page or an outage.
    }
    if (status < 200 || status > 299) throw refusal(status, path, answer, writing);
    if (!answer || !("data" in answer) || !looksRight(answer.data)) {
      throw new NestError("unexpected_answer", `Got an answer that did not come from the Nest API. ${writing ? UNSURE : "Check your connection."}`);
    }
    return answer.data as T;
  }

  /** What this key may do. The answer also holds a sealed encryption key, which is dropped here. */
  async access(): Promise<Access> {
    const { encState, scopes } = await this.#call<Access>("GET", "/api/keys/bridge-wrap/", (data) => Array.isArray(data?.scopes));
    return { encState, scopes };
  }

  /** Every task that is not archived, finished ones included. `within` uses the time zone saved in Nest. */
  tasks(within?: "overdue" | "today"): Promise<NestTask[]> {
    return this.#call("GET", `/api/tasks/${within ? `?dueWithin=${within}` : ""}`, (data) => Array.isArray(data) && data.every(isTask));
  }

  task(id: string): Promise<NestTask> {
    return this.#call("GET", `/api/tasks/${id}/`, isTask);
  }

  addTask(task: { title: string; compass?: true; direction?: "mine"; dueDate?: string }): Promise<NestTask> {
    return this.#call("POST", "/api/tasks/", isTask, task);
  }

  /** Refused if the task changed since it was read, so a repeating task never rolls forward twice. */
  completeTask(task: NestTask): Promise<NestTask> {
    const seen = task.updatedAt ? { "x-nest-expected-update": task.updatedAt } : undefined;
    return this.#call("PATCH", `/api/tasks/${task._id}/`, isTask, { status: "done" }, seen);
  }

  focus(): Promise<NestFocus | null> {
    return this.#call("GET", "/api/focus/", (data) => data === null || isFocus(data));
  }

  startFocus(taskId: string, targetMinutes: number): Promise<NestFocus> {
    return this.#call("POST", "/api/focus/", isFocus, { taskId, targetMinutes });
  }

  endFocus(id: string, outcome: "done" | "progress" | "stopped"): Promise<{ taskId: string; minutes: number }> {
    return this.#call("PATCH", "/api/focus/", (data) => Number.isFinite(data?.minutes), { id, outcome });
  }
}
