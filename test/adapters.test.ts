import { expect, test } from "bun:test";
import nodemailer from "nodemailer";
import { cfLimiter, memoryLimiter } from "../src/limiter";
import { brevoMail, parseFrom, resendMail } from "../src/mail";
import { smtpMail } from "../src/mail-smtp";

test("resendMail posts the Resend payload with idempotency key and reply_to", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const mail = resendMail("re_key", "Sunshine <r@sun.test>", (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return Response.json({ id: "1" });
  }) as unknown as typeof fetch);
  expect(await mail.send({ to: "p@example.com", subject: "s", text: "t", replyTo: "a@example.com", idempotencyKey: "k1" })).toBe(true);
  expect(seen!.url).toBe("https://api.resend.com/emails");
  const h = seen!.init.headers as Record<string, string>;
  expect(h.Authorization).toBe("Bearer re_key");
  expect(h["Idempotency-Key"]).toBe("k1");
  expect(JSON.parse(String(seen!.init.body))).toEqual({ from: "Sunshine <r@sun.test>", to: ["p@example.com"], subject: "s", text: "t", reply_to: "a@example.com" });
});

test("resendMail returns false on HTTP error or network failure", async () => {
  expect(await resendMail("k", "f", (async () => new Response("", { status: 500 })) as unknown as typeof fetch).send({ to: "a", subject: "s", text: "t" })).toBe(false);
  expect(await resendMail("k", "f", (async () => { throw new Error("down"); }) as unknown as typeof fetch).send({ to: "a", subject: "s", text: "t" })).toBe(false);
});

test("brevoMail posts the Brevo payload with the sender split and replyTo", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const mail = brevoMail("xkeysib", "Sunshine Accountability <reports@sun.test>", (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return Response.json({ messageId: "1" }, { status: 201 });
  }) as unknown as typeof fetch);
  expect(await mail.send({ to: "p@example.com", subject: "s", text: "t", html: "<p>t</p>", replyTo: "a@example.com", idempotencyKey: "k1" })).toBe(true);
  expect(seen!.url).toBe("https://api.brevo.com/v3/smtp/email");
  expect((seen!.init.headers as Record<string, string>)["api-key"]).toBe("xkeysib");
  expect(JSON.parse(String(seen!.init.body))).toEqual({
    sender: { name: "Sunshine Accountability", email: "reports@sun.test" },
    to: [{ email: "p@example.com" }],
    subject: "s",
    textContent: "t",
    htmlContent: "<p>t</p>",
    replyTo: { email: "a@example.com" },
  });
});

test("brevoMail returns false and logs only the status on failure", async () => {
  const lines: Record<string, unknown>[] = [];
  const mail = brevoMail("k", "f@x.test", (async () => new Response("", { status: 400 })) as unknown as typeof fetch, (l) => lines.push(l));
  expect(await mail.send({ to: "secret@example.com", subject: "private", text: "body" })).toBe(false);
  expect(lines).toEqual([{ mail: "brevo", status: 400 }]);
  expect(await brevoMail("k", "f", (async () => { throw new Error("down"); }) as unknown as typeof fetch).send({ to: "a", subject: "s", text: "t" })).toBe(false);
});

test("parseFrom splits a display name from the address", () => {
  expect(parseFrom("Sunshine <r@x.test>")).toEqual({ name: "Sunshine", email: "r@x.test" });
  expect(parseFrom("r@x.test")).toEqual({ email: "r@x.test" });
});

test("memoryLimiter allows N per window per key", async () => {
  let t = 0;
  const l = memoryLimiter(2, 60_000, () => t);
  expect([await l.limit("a"), await l.limit("a"), await l.limit("a"), await l.limit("b")]).toEqual([true, true, false, true]);
  t = 60_000;
  expect(await l.limit("a")).toBe(true);
});

test("memoryLimiter evicts expired keys before clearing live ones", async () => {
  let t = 0;
  const l = memoryLimiter(2, 60_000, () => t);
  for (let i = 0; i < 10_000; i++) await l.limit(`old${i}`); // all start at t=0
  t = 30_000;
  expect(await l.limit("live")).toBe(true); // size reaches 10_001 without eviction
  expect(await l.limit("live")).toBe(true); // n=2
  t = 60_000; // old keys expired, live still in its window
  expect(await l.limit("fresh")).toBe(true); // over cap: evicts expired keys only
  expect(await l.limit("live")).toBe(false); // count survived: n=3 > 2
});

test("resendMail logs non-OK status without content", async () => {
  const lines: Record<string, unknown>[] = [];
  const mail = resendMail("k", "f", (async () => new Response("", { status: 422 })) as unknown as typeof fetch, (l) => lines.push(l));
  expect(await mail.send({ to: "secret@example.com", subject: "private", text: "body" })).toBe(false);
  expect(lines).toEqual([{ mail: "resend", status: 422 }]);
});

test("cfLimiter maps success", async () => {
  expect(await cfLimiter({ limit: async () => ({ success: false }) }).limit("x")).toBe(false);
});

function fakeTransport(failFirst = 0) {
  const calls: object[] = [];
  let fails = failFirst;
  return {
    calls,
    transport: {
      async sendMail(o: object) {
        calls.push(o);
        if (fails > 0) { fails--; throw new Error("smtp down"); }
        return {};
      },
    },
  };
}

test("smtpMail dedupes a repeated idempotency key", async () => {
  const { calls, transport } = fakeTransport();
  const mail = smtpMail("smtp://unused", "f@sun.test", transport);
  expect(await mail.send({ to: "a", subject: "s", text: "t", idempotencyKey: "k" })).toBe(true);
  expect(await mail.send({ to: "a", subject: "s", text: "t", idempotencyKey: "k" })).toBe(true);
  expect(calls.length).toBe(1);
});

test("smtpMail retries a keyed send after a failure", async () => {
  const { calls, transport } = fakeTransport(1);
  const mail = smtpMail("smtp://unused", "f@sun.test", transport);
  expect(await mail.send({ to: "a", subject: "s", text: "t", idempotencyKey: "k" })).toBe(false);
  expect(await mail.send({ to: "a", subject: "s", text: "t", idempotencyKey: "k" })).toBe(true);
  expect(calls.length).toBe(2);
});

test("smtpMail sends every message without a key", async () => {
  const { calls, transport } = fakeTransport();
  const mail = smtpMail("smtp://unused", "f@sun.test", transport);
  await mail.send({ to: "a", subject: "s", text: "t" });
  await mail.send({ to: "a", subject: "s", text: "t" });
  expect(calls.length).toBe(2);
});

test("smtpMail sends once for concurrent sends with the same key", async () => {
  const { calls, transport } = fakeTransport();
  const mail = smtpMail("smtp://unused", "f@sun.test", transport);
  const m = { to: "a", subject: "s", text: "t", idempotencyKey: "k" };
  expect(await Promise.all([mail.send(m), mail.send(m)])).toEqual([true, true]);
  expect(calls.length).toBe(1);
});

test("smtpMail shares an in-flight failure with a concurrent duplicate, then retries", async () => {
  const { calls, transport } = fakeTransport(1);
  const mail = smtpMail("smtp://unused", "f@sun.test", transport);
  const m = { to: "a", subject: "s", text: "t", idempotencyKey: "k" };
  expect(await Promise.all([mail.send(m), mail.send(m)])).toEqual([false, false]);
  expect(calls.length).toBe(1);
  expect(await mail.send(m)).toBe(true);
  expect(calls.length).toBe(2);
});

test("resendMail treats 409 (idempotency key already accepted) as delivered", async () => {
  const lines: Record<string, unknown>[] = [];
  const mail = resendMail("k", "f", (async () => new Response("", { status: 409 })) as unknown as typeof fetch, (l) => lines.push(l));
  expect(await mail.send({ to: "a", subject: "s", text: "t", idempotencyKey: "k1" })).toBe(true);
  expect(lines).toEqual([{ mail: "resend", status: 409 }]);
});

test("resendMail passes an abort signal to fetch", async () => {
  let signal: AbortSignal | null | undefined;
  await resendMail("k", "f", (async (_u: string, init: RequestInit) => { signal = init.signal; return Response.json({}); }) as unknown as typeof fetch)
    .send({ to: "a", subject: "s", text: "t" });
  expect(signal).toBeInstanceOf(AbortSignal);
});

test("resendMail sends html alongside text", async () => {
  let body: Record<string, unknown> = {};
  const mail = resendMail("k", "f", (async (_u: string, init: RequestInit) => { body = JSON.parse(String(init.body)); return Response.json({}); }) as unknown as typeof fetch);
  await mail.send({ to: "a", subject: "s", text: "t", html: "<p>h</p>" });
  expect(body.text).toBe("t");
  expect(body.html).toBe("<p>h</p>");
});

test("smtpMail sends text + html as multipart/alternative and still dedupes", async () => {
  const real = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  const raws: string[] = [];
  const transport = { async sendMail(o: object) { const info = await real.sendMail(o); raws.push(String((info as { message: Buffer }).message)); return info; } };
  const mail = smtpMail("smtp://unused", "f@sun.test", transport);
  const m = { to: "a@b.test", subject: "s", text: "plain body", html: "<p>html body</p>", idempotencyKey: "k" };
  expect(await mail.send(m)).toBe(true);
  expect(await mail.send(m)).toBe(true);
  expect(raws).toHaveLength(1);
  const raw = raws[0]!;
  const boundary = /Content-Type: multipart\/alternative;\s*boundary="([^"]+)"/.exec(raw)![1]!;
  const parts = raw.split(`--${boundary}`);
  expect(parts).toHaveLength(4); // preamble, text, html, closing "--"
  expect(parts[1]).toContain("Content-Type: text/plain; charset=utf-8");
  expect(parts[1]).toContain("plain body");
  expect(parts[2]).toContain("Content-Type: text/html; charset=utf-8");
  expect(parts[2]).toContain("<p>html body</p>");
  expect(parts[3]!.startsWith("--")).toBe(true);
});
