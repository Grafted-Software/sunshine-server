/** `html` goes out alongside `text` as multipart/alternative; every builder in emails.ts sets both. */
export type Message = { to: string; subject: string; text: string; html?: string; replyTo?: string; idempotencyKey?: string };
export type Mail = { send(m: Message): Promise<boolean> };

export function resendMail(
  apiKey: string,
  from: string,
  fetchFn: typeof fetch = ((i, init) => fetch(i, init)) as typeof fetch,
  log: (line: Record<string, unknown>) => void = () => {},
): Mail {
  return {
    async send(m) {
      const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
      if (m.idempotencyKey) headers["Idempotency-Key"] = m.idempotencyKey;
      try {
        const r = await fetchFn("https://api.resend.com/emails", {
          method: "POST",
          headers,
          body: JSON.stringify({ from, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}), ...(m.replyTo ? { reply_to: m.replyTo } : {}) }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!r.ok) log({ mail: "resend", status: r.status });
        // 409 means a request with this Idempotency-Key was already accepted, i.e. the mail is delivered.
        return r.ok || r.status === 409;
      } catch (err) {
        log({ mail: "resend", error: err instanceof Error ? err.name : "unknown" });
        return false;
      }
    },
  };
}

/** `Name <address>` or a bare address, as MAIL_FROM is written. */
export function parseFrom(from: string): { name?: string; email: string } {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from);
  return m ? { ...(m[1] ? { name: m[1].replace(/^"|"$/g, "") } : {}), email: m[2].trim() } : { email: from.trim() };
}

/** The Workers `send_email` binding (Cloudflare Email Sending). */
export type SendEmailBinding = {
  send(m: {
    from: string | { email: string; name: string };
    to: string;
    subject: string;
    text: string;
    html?: string;
    replyTo?: string;
  }): Promise<{ messageId: string }>;
};

/**
 * Cloudflare Email Sending, the managed service's mail since Dec 14: no open pixel, no link rewriting. It has no idempotency
 * key, so a queue retry after a send that threw can deliver twice; the key is ignored here. Message previews are off on the
 * sending domain (they would keep report text in the dashboard).
 */
export function cloudflareMail(binding: SendEmailBinding, from: string, log: (line: Record<string, unknown>) => void = () => {}): Mail {
  const f = parseFrom(from);
  const sender = f.name ? { email: f.email, name: f.name } : f.email;
  return {
    async send(m) {
      try {
        await binding.send({ from: sender, to: m.to, subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}), ...(m.replyTo ? { replyTo: m.replyTo } : {}) });
        return true;
      } catch (err) {
        const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : err instanceof Error ? err.name : "unknown";
        log({ mail: "cloudflare", error: code });
        return false;
      }
    },
  };
}
