import nodemailer from "nodemailer";
import type { Mail, Message } from "./mail";

const DEDUPE_MS = 24 * 60 * 60 * 1000;

/** Docker only. `url` is like smtps://user:pass@smtp.example.org:465 */
export function smtpMail(
  url: string,
  from: string,
  transport: { sendMail(o: object): Promise<unknown> } = nodemailer.createTransport(url),
  log: (line: Record<string, unknown>) => void = () => {},
): Mail {
  // ponytail: in-process dedupe; restarts forget it. Resend dedupes server-side.
  const sent = new Map<string, { at: number; p: Promise<boolean> }>();
  const deliver = async (m: Message): Promise<boolean> => {
    try {
      await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text, html: m.html, replyTo: m.replyTo });
      // nodemailer builds multipart/alternative (text first, then html) with its own boundaries when both are set.
      return true;
    } catch (err) {
      log({ mail: "smtp", error: err instanceof Error ? err.name : "unknown" });
      return false;
    }
  };
  return {
    async send(m) {
      const key = m.idempotencyKey;
      if (!key) return deliver(m);
      const hit = sent.get(key);
      if (hit && Date.now() - hit.at < DEDUPE_MS) return hit.p;
      if (sent.size > 10_000) {
        const cutoff = Date.now() - DEDUPE_MS;
        for (const [k, v] of sent) if (v.at < cutoff) sent.delete(k);
        if (sent.size > 10_000) sent.clear();
      }
      const p = deliver(m);
      sent.set(key, { at: Date.now(), p });
      const ok = await p;
      if (!ok) sent.delete(key);
      return ok;
    },
  };
}
