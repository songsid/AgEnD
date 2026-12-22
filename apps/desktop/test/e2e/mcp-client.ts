/**
 * The smallest MCP client the agent-browser test needs: it starts Playwright MCP as an agent's CLI would, as a child
 * process speaking JSON-RPC on standard input and output, one message per line, and calls its tools.
 *
 * The child is given a path to its config file and nothing else: the secret is in that file, never in the command
 * line or the environment built here.
 */
import { spawn, type ChildProcess } from "node:child_process";

export interface ToolResult {
  isError: boolean;
  /** All text parts of the tool's answer, joined. */
  text: string;
}

export class McpClient {
  readonly #child: ChildProcess;
  readonly #pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  #nextId = 1;
  #buffer = "";
  #stderr = "";
  #exited = false;

  private constructor(child: ChildProcess) {
    this.#child = child;
    child.stdout!.on("data", (chunk: Buffer) => this.#take(chunk.toString("utf-8")));
    child.stderr!.on("data", (chunk: Buffer) => { this.#stderr = (this.#stderr + chunk.toString("utf-8")).slice(-4000); });
    child.once("exit", () => {
      this.#exited = true;
      for (const { reject } of this.#pending.values()) reject(new Error("the MCP server exited"));
      this.#pending.clear();
    });
  }

  /**
   * `node <playwright-mcp cli> --config <configPath>`, with an environment that holds no secret. `cwd` is where the
   * server keeps whatever it writes by itself; the test gives it a folder that the secret scan covers.
   */
  static async start(node: string, cli: string, configPath: string, env: Record<string, string>, cwd: string): Promise<McpClient> {
    const child = spawn(node, [cli, "--config", configPath], { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
    const client = new McpClient(child);
    await client.#request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "agend-desktop-e2e", version: "0" } }, 30_000);
    client.#notify("notifications/initialized", {});
    return client;
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  /** The last of what the server wrote to its standard error, for a failed run's report. */
  get stderrTail(): string {
    return this.#stderr;
  }

  #take(text: string): void {
    this.#buffer += text;
    for (;;) {
      const end = this.#buffer.indexOf("\n");
      if (end === -1) return;
      const line = this.#buffer.slice(0, end).trim();
      this.#buffer = this.#buffer.slice(end + 1);
      if (line === "") continue;
      let message: { id?: unknown; result?: unknown; error?: { message?: unknown } };
      try { message = JSON.parse(line) as typeof message; } catch { continue; }
      if (typeof message.id !== "number") continue;
      const waiting = this.#pending.get(message.id);
      if (waiting === undefined) continue;
      this.#pending.delete(message.id);
      if (message.error !== undefined) waiting.reject(new Error(String(message.error.message ?? "MCP error")));
      else waiting.resolve(message.result);
    }
  }

  #notify(method: string, params: unknown): void {
    this.#child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  #request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.#exited) return Promise.reject(new Error("the MCP server exited"));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`no answer to ${method} in ${timeoutMs} ms`)); }, timeoutMs);
      this.#pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: err => { clearTimeout(timer); reject(err); } });
      this.#child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async toolNames(): Promise<string[]> {
    const result = await this.#request("tools/list", {}, 30_000) as { tools?: Array<{ name: string }> };
    return (result.tools ?? []).map(tool => tool.name).sort();
  }

  /** Calls a tool. A tool that reports an error is an answer (`isError`), not an exception. */
  async call(name: string, args: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<ToolResult> {
    try {
      const result = await this.#request("tools/call", { name, arguments: args }, timeoutMs) as { isError?: boolean; content?: Array<{ type: string; text?: string }> };
      return { isError: result.isError === true, text: (result.content ?? []).map(part => part.text ?? "").join("\n") };
    } catch (err) {
      return { isError: true, text: `MCP: ${(err as Error).message}` };
    }
  }

  async stop(): Promise<void> {
    if (this.#exited) return;
    const gone = new Promise<void>(resolve => this.#child.once("exit", () => resolve()));
    this.#child.stdin!.end();
    const timer = setTimeout(() => this.#child.kill("SIGKILL"), 5000);
    await gone;
    clearTimeout(timer);
  }
}
