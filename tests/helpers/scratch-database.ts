import Database from "better-sqlite3";

/** M-5453: a fixture's own throwaway Hub database. Its writes aren't forced to disk. That matters only if the computer itself
 *  stops, and the few hundred small transactions of one test took about 10 s on a disk that needs 9 ms per forced write.
 *  Don't use it for a database whose durability is under test, such as a member's journal. The product opens its databases
 *  in src/hub/db.ts with synchronous=FULL, which hub-sqlite-pragmas-prepared-writes checks. */
export function scratchDatabase(path: string): Database.Database {
  const db = new Database(path); db.pragma("synchronous = OFF"); return db;
}
