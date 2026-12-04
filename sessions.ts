import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, replaceFile } from "./catalogs.ts";

interface Session {
  catalog: string;
  collection?: string;
}

const SESSION_ID = /^[0-9a-f]{20}$/;
const SESSION_IDLE_MS = 24 * 3_600_000;
const sessionFile = (session: string) => path.join(DATA_DIR, `.session-${session}.json`);
const selectionFile = (session: string) => path.join(DATA_DIR, `.selection-${session}.txt`);
const isExpired = (file: string) =>
  fs.stat(file).then(
    (stat) => Date.now() - stat.mtimeMs > SESSION_IDLE_MS,
    () => true,
  );

export const sessionExpired = (session: string) => isExpired(sessionFile(session));

export const NO_SESSION =
  "Unknown or expired session. A session id is 20 characters, 0-9 and a-f. Copy it exactly from the open_view result in this chat and call this tool again. If that id fails too, call open_view without a session.";

async function removeExpired() {
  const sessions = (await fs.readdir(DATA_DIR)).flatMap((name) => name.match(/^\.session-(.+)\.json$/)?.[1] ?? []);
  for (const session of sessions) {
    if (!(await isExpired(sessionFile(session)))) continue;
    await fs.rm(sessionFile(session), { force: true });
    await fs.rm(selectionFile(session), { force: true });
  }
}

export async function startSession(catalog: string): Promise<string> {
  await removeExpired();
  const session = randomBytes(10).toString("hex");
  await saveSession(session, { catalog });
  return session;
}

export async function readSession(session: string): Promise<Session | null> {
  if (!SESSION_ID.test(session) || (await isExpired(sessionFile(session)))) return null;
  const now = new Date();
  await fs.utimes(sessionFile(session), now, now).catch(() => {});
  return fs.readFile(sessionFile(session), "utf-8").then(JSON.parse, () => null);
}

export const saveSession = (session: string, state: Session) => replaceFile(sessionFile(session), JSON.stringify(state));
export const saveSelection = (session: string, text: string) => replaceFile(selectionFile(session), text);
export const readSelection = (session: string) => fs.readFile(selectionFile(session), "utf-8").catch(() => "");
