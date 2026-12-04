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
const MAX_SESSIONS = 1000;
const sessionFile = (session: string) => path.join(DATA_DIR, `.session-${session}.json`);
const selectionFile = (session: string) => path.join(DATA_DIR, `.selection-${session}.txt`);
const lastUsed = (file: string) =>
  fs.stat(file).then(
    (stat) => stat.mtimeMs,
    () => 0,
  );
const isExpired = async (file: string) => Date.now() - (await lastUsed(file)) > SESSION_IDLE_MS;

export const sessionExpired = (session: string) => isExpired(sessionFile(session));

export const NO_SESSION =
  "Unknown or expired session. A session id is 20 characters, 0-9 and a-f. Copy it exactly from the open_view result in this chat and call this tool again. If that id fails too, call open_view without a session.";

async function makeRoom(maxSessions: number) {
  const sessions = (await fs.readdir(DATA_DIR)).flatMap((name) => name.match(/^\.session-(.+)\.json$/)?.[1] ?? []);
  const used = await Promise.all(sessions.map(async (session) => ({ session, at: await lastUsed(sessionFile(session)) })));
  const dropped = used
    .sort((a, b) => b.at - a.at)
    .filter(({ at }, newer) => newer >= maxSessions - 1 || Date.now() - at > SESSION_IDLE_MS);
  await Promise.all(dropped.flatMap(({ session }) => [sessionFile(session), selectionFile(session)].map((file) => fs.rm(file, { force: true }))));
}

export async function startSession(catalog: string, maxSessions = MAX_SESSIONS): Promise<string> {
  await makeRoom(maxSessions);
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
