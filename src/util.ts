export const newId = () => crypto.randomUUID();

export const b64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

export const sha256 = async (s: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

export const sha256hex = async (s: string) =>
  [...(await sha256(s))].map((b) => b.toString(16).padStart(2, "0")).join("");

export const iso = (d: Date) => d.toISOString();

export const addMinutes = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);
