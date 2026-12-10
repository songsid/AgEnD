import { randomBytes } from "node:crypto";

/** Shared in-memory deadlines for controls on a message owned by another renderer. */
export class PromptWindow<T extends { deadline: number }> {
  private readonly open = new Map<string, T>();
  private readonly ended = new Map<string, T>();

  constructor(private readonly now: () => number, private readonly recentLimit = 0) {}

  mint(entry: T): string {
    const nonce = randomBytes(16).toString("hex");
    this.add(nonce, entry);
    return nonce;
  }

  add(key: string, entry: T): void {
    this.ended.delete(key);
    this.open.set(key, entry);
  }

  get(key: string): { entry: T; ended: boolean } | undefined {
    const entry = this.open.get(key);
    if (entry && this.now() < entry.deadline) return { entry, ended: false };
    if (entry) this.close(key);
    const recent = this.ended.get(key);
    return recent && { entry: recent, ended: true };
  }

  active(): Iterable<T> {
    this.closeWhere(entry => this.now() >= entry.deadline);
    return this.open.values();
  }

  closeWhere(predicate: (entry: T) => boolean): void {
    for (const [key, entry] of this.open) if (predicate(entry)) this.close(key);
  }

  close(key: string): void {
    const entry = this.open.get(key);
    if (!entry) return;
    this.open.delete(key);
    if (!this.recentLimit) return;
    this.ended.set(key, entry);
    if (this.ended.size > this.recentLimit) this.ended.delete(this.ended.keys().next().value!);
  }

  clear(): void {
    this.open.clear();
    this.ended.clear();
  }
}
