import type { Deps } from "./deps";
import { urgentEmail } from "./emails";
import { activePartners, emailBase, stopUrl } from "./partners";
import { iso } from "./util";

export type EventRow = {
  /** The device's platform (joined), so a Windows PC's alert says Windows. */
  platform?: string | null;
  id: string; user_id: string; device_id: string; at: string; source: string; category: string;
  score: number; tier: string; channel: string; emailed_at: string | null; email_attempts: number;
  /** When the user marked it as a false alarm (migration 0009); null when not. */
  false_alarm_at?: string | null;
} & EventContext;

/** What decided an alert (the contract's `trigger`, stored as `cause`, … `agreement`); null from older apps. */
export type EventContext = {
  cause?: string | null; detail?: string | null; found?: string | null; looks?: number | null; agreement?: string | null;
  /** 1 when Sunshine Shield covered the screens for it (migration 0011). */
  shielded?: number | null;
};

export const MAX_EMAIL_ATTEMPTS = 6;

/** Emails every active partner about one urgent event; a test-mode event goes to the user alone (the owner, Dec 17).
 *  Safe to call repeatedly. */
export async function sendUrgent(deps: Deps, eventId: string) {
  const e = await deps.db.first<EventRow & { name: string; user_email: string | null; tz: string }>(
    `SELECT e.*, u.name, u.email AS user_email, u.tz, d.platform FROM pending_events e JOIN users u ON u.id = e.user_id
     LEFT JOIN devices d ON d.id = e.device_id WHERE e.id = ?`,
    [eventId],
  );
  if (!e || e.emailed_at || e.email_attempts >= MAX_EMAIL_ATTEMPTS) return;
  let ok = true;
  if (e.category === "test") {
    if (e.user_email) {
      const m = urgentEmail({ ...e, stopUrl: "", replyName: null, base: emailBase(deps) });
      ok = await deps.mail.send({ ...m, to: e.user_email, idempotencyKey: `urgent:${e.id}:self` });
    }
  } else {
    for (const p of await activePartners(deps, e.user_id)) {
      const m = urgentEmail({ ...e, stopUrl: stopUrl(deps, p.token), replyName: e.user_email ? e.name : null, base: emailBase(deps) });
      const sent = await deps.mail.send({
        ...m, to: p.email, replyTo: e.user_email ?? undefined, idempotencyKey: `urgent:${e.id}:${p.id}`,
      });
      ok = sent && ok;
    }
  }
  await deps.db.run("UPDATE pending_events SET email_attempts = email_attempts + 1, emailed_at = ? WHERE id = ?", [
    ok ? iso(deps.now()) : null, e.id,
  ]);
}
