export const EXIT = { ok: 0, failed: 1, usage: 2, access: 3 } as const;

/** Everything the command line reports as a failure. `code` is stable for scripts. */
export class NestError extends Error {
  readonly code: string;
  readonly exit: number;
  readonly requiredScope: string | undefined;

  constructor(code: string, message: string, exit: number = EXIT.failed, requiredScope?: string) {
    super(message);
    this.code = code;
    this.exit = exit;
    this.requiredScope = requiredScope;
  }
}

export const usage = (message: string) => new NestError("usage", message, EXIT.usage);
