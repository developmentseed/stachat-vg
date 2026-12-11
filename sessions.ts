import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import PQueue from "p-queue";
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
const updateFile = (session: string) => path.join(DATA_DIR, `.update-${session}.json`);
const seenFile = (session: string) => path.join(DATA_DIR, `.seen-${session}.txt`);
const filesOf = (session: string) => [sessionFile(session), selectionFile(session), updateFile(session), seenFile(session)];
const lastUsed = (file: string) =>
  fs.stat(file).then(
    (stat) => stat.mtimeMs,
    () => 0,
  );
const isExpired = async (file: string) => Date.now() - (await lastUsed(file)) > SESSION_IDLE_MS;

export const NO_SESSION =
  "Unknown or expired session. A session id is 20 characters, 0-9 and a-f. Copy it exactly from the open_view result in this chat and call this tool again. If that id fails too, call open_view without a session.";

async function makeRoom(maxSessions: number) {
  const sessions = (await fs.readdir(DATA_DIR)).flatMap((name) => name.match(/^\.session-(.+)\.json$/)?.[1] ?? []);
  const used = await Promise.all(sessions.map(async (session) => ({ session, at: await lastUsed(sessionFile(session)) })));
  const dropped = used
    .sort((a, b) => b.at - a.at)
    .filter(({ at }, newer) => newer >= maxSessions - 1 || Date.now() - at > SESSION_IDLE_MS);
  await Promise.all(dropped.flatMap(({ session }) => filesOf(session).map((file) => fs.rm(file, { force: true }))));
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

type Updates = { version: number; updates: { version: number; update: unknown }[] };

const MAX_UPDATES = 20;

export const readUpdates = (session: string): Promise<Updates> =>
  fs
    .readFile(updateFile(session), "utf-8")
    .then(JSON.parse)
    .catch(() => ({ version: 0, updates: [] }));

const writes = new PQueue({ concurrency: 1 });

const changeUpdates = (session: string, change: (saved: Updates) => Updates): Promise<number> =>
  writes.add(async () => {
    const next = change(await readUpdates(session));
    await replaceFile(updateFile(session), JSON.stringify(next));
    return next.version;
  });

export const saveUpdate = (session: string, update: unknown) =>
  changeUpdates(session, ({ version, updates }) => ({
    version: version + 1,
    updates: [...updates, { version: version + 1, update }].slice(-MAX_UPDATES),
  }));

export const dropUpdate = (session: string, dropped: number) =>
  changeUpdates(session, ({ version, updates }) => ({ version, updates: updates.filter((u) => u.version !== dropped) }));

type Seen = { version: number; away: boolean };

export const saveSeen = (session: string, seen: Seen) => replaceFile(seenFile(session), JSON.stringify(seen));

const readSeen = (session: string): Promise<Seen | null> =>
  fs
    .readFile(seenFile(session), "utf-8")
    .then(JSON.parse)
    .then((seen) => (typeof seen === "object" ? seen : null))
    .catch(() => null);

export async function clearAway(session: string) {
  const seen = await readSeen(session);
  if (seen?.away) await saveSeen(session, { ...seen, away: false });
}

const VIEW_ANSWER_MS = 6_000;

export async function seenBy(session: string, version: number): Promise<Seen | null> {
  const until = Date.now() + VIEW_ANSWER_MS;
  for (;;) {
    const seen = await readSeen(session);
    if (seen?.away || (seen?.version ?? 0) >= version || Date.now() >= until) return seen;
    await sleep(750);
  }
}
