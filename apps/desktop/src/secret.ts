/**
 * A value that must never reach a log, an error message or a command line: the fleet's web token and the one-time
 * sign-in code. Holding it in this wrapper means the usual accidents print `[secret]` instead of the value:
 * string concatenation, a template literal, `JSON.stringify`, `console.log` and `util.inspect`.
 * The only way to the value is `reveal()`, so every place that uses it can be found by searching for that word.
 */
const MASK = "[secret]";

export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return MASK;
  }

  toJSON(): string {
    return MASK;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return MASK;
  }
}

/**
 * `text` with every occurrence of each secret replaced. For text that comes from outside this code and may quote
 * what we passed in: Electron's `loadURL` puts the whole URL, fragment included, in its error message.
 */
export function redact(text: string, secrets: readonly Secret[]): string {
  let out = text;
  for (const secret of secrets) {
    const value = secret.reveal();
    if (value.length === 0) continue;
    for (const form of new Set([value, encodeURIComponent(value)])) out = out.split(form).join(MASK);
  }
  return out;
}
