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
