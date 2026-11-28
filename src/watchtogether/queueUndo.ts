// Undo for a shuffle or clear of the whole queue, from the site. The room keeps
// the queue as it was before the latest one, for a short while; only that one
// can be taken back.
import { type Actor, refusal } from "./rights.js";
import { emitAction, type LastAction, notifySessionChange, type Session, type Track } from "./session.js";

/** How long a shuffle or clear can be taken back (as long as a removed track). */
export const QUEUE_UNDO_MS = 30_000;

let nextId = 1;

/** Call just before shuffling or clearing `session.queue`; returns the snapshot's id. */
export function rememberQueue(session: Session, kind: "clear" | "shuffle"): number {
  const id = nextId++;
  session.queueUndo = { id, kind, before: [...session.queue], atMs: Date.now() };
  return id;
}

/**
 * Takes back snapshot `id`: a clear puts the cleared tracks back ahead of
 * anything queued since; a shuffle puts the tracks still queued back in their
 * old order, with anything added since after them. False once it's too late,
 * or when a later shuffle or clear replaced it.
 */
export function undoQueue(session: Session, id: number, opts: { by?: string; actor?: Actor } = {}): boolean {
  if (refusal(session, { kind: "undoQueue" }, opts.actor)) return false;
  const snap = session.queueUndo;
  if (!snap || snap.id !== id || Date.now() - snap.atMs > QUEUE_UNDO_MS) return false;
  delete session.queueUndo;
  const { queue } = session;
  let count: number;
  if (snap.kind === "clear") {
    queue.unshift(...snap.before);
    count = snap.before.length;
  } else {
    // Track objects keep their identity through a shuffle; ones queued since (or
    // put back after a removal as a copy) have no old place and go last.
    const oldAt = new Map<Track, number>();
    snap.before.forEach((t, i) => oldAt.set(t, i));
    const kept = queue.filter((t) => oldAt.has(t)).sort((a, b) => oldAt.get(a)! - oldAt.get(b)!);
    const added = queue.filter((t) => !oldAt.has(t));
    queue.splice(0, queue.length, ...kept, ...added);
    count = kept.length;
  }
  notifySessionChange(session);
  const note: LastAction = { kind: "undo", undid: snap.kind, count, ...(opts.by ? { by: opts.by } : {}) };
  emitAction(session, note);
  return true;
}
