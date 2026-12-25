import { ALERT_RETENTION_DAYS } from "./alerts";
import type { Deps } from "./deps";
import { isDue, sendDigest } from "./digest";
import { checkOff, dueOffChecks } from "./offs";
import { MAX_EMAIL_ATTEMPTS, sendUrgent } from "./urgent";
import { NOT_HELD, type UserRow } from "./users";
import { addMinutes, iso } from "./util";

export const STALE_MINUTES = 30;

type DigestUser = UserRow & { last_end: string | null };
const WITH_PARTNER = `SELECT u.*, (SELECT MAX(period_end) FROM reports r WHERE r.user_id = u.id) AS last_end FROM users u
     WHERE EXISTS (SELECT 1 FROM partners p WHERE p.user_id = u.id AND p.status = 'active') AND ${NOT_HELD}`;

/** A random v4-style UUID in SQL, same shape as `newId()`, for rows inserted by INSERT ... SELECT. */
const SQL_UUID = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
  substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))`;

export async function runScheduler(deps: Deps) {
  const now = deps.now();

  const fail = (step: string, err: unknown) => deps.log({ scheduler: step, error: err instanceof Error ? err.name : "unknown" });
  // One statement for every stale device, so a night when many phones go quiet costs one query, not one per phone
  // (which on Free ran out of the 50 queries per invocation and starved the retries and digests below).
  // A device that signed in and never synced counts from its creation time.
  try {
    await deps.db.run(
      `INSERT INTO gaps (id, device_id, started_at)
       SELECT ${SQL_UUID}, d.id, COALESCE(d.last_sync_at, d.created_at) FROM devices d
       WHERE COALESCE(d.last_sync_at, d.created_at) < ?
       AND NOT EXISTS (SELECT 1 FROM gaps g WHERE g.device_id = d.id AND g.ended_at IS NULL)
       ON CONFLICT DO NOTHING`,
      [iso(addMinutes(now, -STALE_MINUTES))],
    );
  } catch (err) { fail("stale_gap", err); }

  const retry = await deps.db.all<{ id: string }>(
    "SELECT id FROM pending_events WHERE tier = 'urgent' AND emailed_at IS NULL AND email_attempts < ? ORDER BY email_attempts, at LIMIT ?",
    [MAX_EMAIL_ATTEMPTS, deps.schedulerBudget?.urgentRetries ?? 100]);
  for (const e of retry)
    try { await sendUrgent(deps, e.id); } catch (err) { fail("urgent_retry", err); }

  // Backstop for the grace check (offs.ts): a queue message that never arrived, or a Docker restart.
  try {
    for (const o of await dueOffChecks(deps, deps.schedulerBudget?.urgentRetries ?? 100))
      try { await checkOff(deps, o.id); } catch (err) { fail("off_check", err); }
  } catch (err) { fail("off_check", err); }

  // ponytail: scans every user each run; fine into the thousands, add a due-at index past that.
  const users = await deps.db.all<DigestUser>(WITH_PARTNER);
  // Only users with an active partner are selected (others could never be sent one and would hog the budget).
  // Oldest report first; only successful sends count toward the budget, with attempts capped at twice it, so a
  // user whose mail keeps failing can't starve the rest.
  const due = users.filter((u) => {
    try { return isDue(u, u.last_end, now); } catch (err) { fail("digest", err); return false; }
  }).sort((a, b) => (a.last_end ?? a.created_at).localeCompare(b.last_end ?? b.created_at));
  if (deps.digestQueue) {
    // Managed: hand every due user to the queue; its consumer sends them (sendQueuedDigest) with fresh limits per
    // batch, so there's no per-run cap. A user still due next run is queued again; the consumer re-checks, so the
    // extra job sends nothing.
    try { if (due.length) await deps.digestQueue.send(due.map((u) => u.id)); } catch (err) { fail("digest_enqueue", err); }
  } else {
    const budget = deps.schedulerBudget?.digests ?? Infinity;
    let sent = 0, attempts = 0;
    for (const u of due) {
      if (sent >= budget || attempts >= budget * 2) break;
      attempts++;
      try {
        if (await sendDigest(deps, u, u.last_end ?? u.created_at)) sent++;
      } catch (err) { fail("digest", err); }
    }
  }

  await deps.db.run("DELETE FROM reports WHERE sent_at < ?", [iso(addMinutes(now, -deps.reportRetentionDays * 1440))]);
  await deps.db.run("DELETE FROM alerts WHERE reported_at < ?", [iso(addMinutes(now, -ALERT_RETENTION_DAYS * 1440))]);
  await deps.db.run("DELETE FROM login_codes WHERE expires_at < ?", [iso(now)]);
}

/**
 * One queued digest job. Re-checks that the user still has a partner and is still due, so a duplicate or late job
 * sends nothing. Returns false only when the mail failed (the next scheduler run queues the user again).
 */
export async function sendQueuedDigest(deps: Deps, userId: string): Promise<boolean> {
  const u = await deps.db.first<DigestUser>(`${WITH_PARTNER} AND u.id = ?`, [userId]);
  if (!u) return true;
  try {
    if (!isDue(u, u.last_end, deps.now())) return true;
  } catch (err) {
    deps.log({ scheduler: "digest", error: err instanceof Error ? err.name : "unknown" });
    return true;
  }
  return sendDigest(deps, u, u.last_end ?? u.created_at);
}
