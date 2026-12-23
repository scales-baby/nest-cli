import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A small stand-in for the Nest API. It copies the parts this tool depends on:
 * the { data, error } envelope, the scope each route asks for, the redirect for
 * a path without its trailing slash, encrypted rows and repeating tasks.
 */
export type Row = Record<string, any> & { _id: string };

export const KEY = "nest_testkey0_" + "a1B2-_".repeat(7);
export const READ = ["crm:read.full", "tasks:read", "digest:read"];
export const FULL = [...READ, "crm:write", "tasks:write"];

const DAY = 86_400_000;
export const day = (offset: number) => new Date(Math.floor(Date.now() / DAY) * DAY + offset * DAY).toISOString();

export class MockNest {
  scopes = FULL;
  encrypted = false;
  tasks: Row[] = [];
  focus: { id: string; taskId: string; startedAt: string; targetMinutes: number } | null = null;
  outcomes: string[] = [];
  requests: { method: string; path: string; headers: IncomingMessage["headers"]; body: any }[] = [];
  /** Answers the next matching request instead of the API. */
  fail: { on: string; status: number; body: string; headers?: Record<string, string> } | null = null;
  /** Never answers. */
  hang = false;
  url = "";
  #next = 1;
  #server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      const [method, path] = [req.method!, req.url!];
      this.requests.push({ method, path, headers: req.headers, body: text ? JSON.parse(text) : null });
      if (this.hang) return;
      if (this.fail && `${method} ${path}`.startsWith(this.fail.on)) {
        res.writeHead(this.fail.status, { "content-type": "text/plain", ...this.fail.headers });
        res.end(this.fail.body);
        return;
      }
      const { status, body, headers } = this.#answer(req, text ? JSON.parse(text) : null);
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    });
  });

  async start() {
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  stop() {
    this.#server.closeAllConnections();
    return new Promise((resolve) => this.#server.close(resolve));
  }

  id() {
    return "68f0c0de" + (this.#next++).toString(16).padStart(16, "0");
  }

  /** Adds a task the way the database holds it. */
  add(fields: Partial<Row> = {}): Row {
    const row: Row = {
      _id: this.id(),
      title: "Task",
      dueDate: null,
      compass: false,
      status: "todo",
      priority: "medium",
      recurrence: "",
      direction: null,
      relatedPerson: null,
      enc: null,
      updatedAt: new Date().toISOString(),
      ...fields,
    };
    this.tasks.push(row);
    return row;
  }

  run(taskId: string, targetMinutes = 25, minutesAgo = 0) {
    this.focus = { id: this.id(), taskId, startedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), targetMinutes };
    return this.focus;
  }

  #view() {
    if (!this.focus) return null;
    const elapsedMinutes = Math.floor((Date.now() - Date.parse(this.focus.startedAt)) / 60_000);
    const { targetMinutes } = this.focus;
    return {
      ...this.focus,
      elapsedMinutes,
      remainingMinutes: targetMinutes ? Math.max(0, targetMinutes - elapsedMinutes) : null,
      serverTime: new Date().toISOString(),
    };
  }

  #answer(req: IncomingMessage, body: any): { status: number; body: unknown; headers?: Record<string, string> } {
    const ok = (data: unknown, status = 200) => ({ status, body: { data, error: null } });
    const no = (error: string, status: number, more = {}) => ({ status, body: { data: null, error, ...more } });
    const url = new URL(req.url!, this.url);
    // The two addresses AI apps use. Neither needs a key to answer.
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      return { status: 200, body: { resource: `${this.url}/mcp`, authorization_servers: [this.url], resource_name: "Nest" } };
    }
    if (url.pathname === "/mcp") {
      const headers = { "www-authenticate": `Bearer error="invalid_token", resource_metadata="${this.url}/.well-known/oauth-protected-resource/mcp"` };
      return { status: 401, body: { error: "invalid_token" }, headers };
    }
    if (!url.pathname.endsWith("/")) {
      return { status: 308, body: null, headers: { location: `${url.pathname}/${url.search}` } };
    }
    if (req.headers.authorization !== `Bearer ${KEY}`) return no("unauthorized", 401);
    const read = req.method === "GET";
    const scope = read ? "tasks:read" : "tasks:write";

    if (url.pathname === "/api/keys/bridge-wrap/") {
      if (!this.scopes.includes("tasks:read") && !this.scopes.includes("crm:read.full")) {
        return no("insufficient_scope", 403, { requiredScope: "crm:read.full or tasks:read" });
      }
      const wrap = { wrappedKey: "SEALED-KEY-MATERIAL", iv: "x", authTag: "x" };
      return ok({ encState: this.encrypted ? "encrypted" : "unencrypted", scopes: this.scopes, hasPasswordWrap: true, wrap });
    }
    if (!this.scopes.includes(scope)) return no("insufficient_scope", 403, { requiredScope: scope });

    if (url.pathname === "/api/focus/") {
      if (read) return ok(this.#view());
      if (req.method === "POST") {
        const task = this.tasks.find((row) => row._id === body.taskId && row.status !== "done");
        if (!task) return no("not_found", 404);
        if (!Number.isInteger(body.targetMinutes) || body.targetMinutes < 0 || body.targetMinutes > 720) return no("invalid_request", 400);
        if (this.focus?.taskId !== task._id) this.run(task._id, body.targetMinutes);
        return ok(this.#view());
      }
      if (!this.focus || this.focus.id !== body.id) return no("not_running", 409);
      const ended = { taskId: this.focus.taskId, minutes: Math.round((Date.now() - Date.parse(this.focus.startedAt)) / 60_000) };
      this.outcomes.push(body.outcome);
      this.focus = null;
      return ok(ended);
    }

    if (url.pathname === "/api/tasks/") {
      if (!read) {
        if (this.encrypted) return no("encrypted_account_needs_ciphertext", 409);
        return ok(this.add(body.dueDate ? { ...body, dueDate: new Date(body.dueDate).toISOString() } : body), 201);
      }
      const within = url.searchParams.get("dueWithin");
      const from = within === "today" ? day(0) : "";
      const to = within === "today" ? day(1) : within === "overdue" ? day(0) : "9999";
      return ok(this.tasks.filter((row) => !within || (row.dueDate && row.dueDate >= from && row.dueDate < to)));
    }

    const row = this.tasks.find((task) => url.pathname === `/api/tasks/${task._id}/`);
    if (!row) return no("Not found", 404);
    if (read) return ok(row);
    const seen = req.headers["x-nest-expected-update"];
    if (seen && seen !== row.updatedAt) return no("record_changed", 409);
    if (row.recurrence === "weekly") row.dueDate = new Date(Date.parse(row.dueDate) + 7 * DAY).toISOString();
    else row.status = body.status;
    row.updatedAt = new Date().toISOString();
    return ok(row);
  }
}
