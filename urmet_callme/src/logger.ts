// Tiny leveled logger. Level set once from config (log_level). Tagged, timestamped.
import { createHash } from "node:crypto";
import { format } from "node:util";

export type Level = "debug" | "info" | "warn" | "error";
const RANK: Record<Level, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};
let threshold = RANK.info;
let redacting = false;

export function setLevel(l?: string): void {
  const k = (l || "").toLowerCase() as Level;
  if (k in RANK) threshold = RANK[k];
}

/** True at `log_level: debug`; the media helpers get their own trace switch from it. */
export function isDebug(): boolean {
  return threshold <= RANK.debug;
}

/** Turn log scrubbing on or off (config `redact_logs`). Off keeps the log exactly as before. */
export function setRedact(on: boolean): void {
  redacting = on;
}

/** A short stable tag for a value: the same value gives the same tag, so lines can still be correlated. */
const tag4 = (v: string): string => createHash("sha256").update(v).digest("hex").slice(0, 4);

const PRIVATE_IP = /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/;

/**
 * Mask what identifies the person or the account in a log line: e-mail addresses, SIP user ids, the
 * place / station / account ids, push tokens, digest credentials, public IP addresses. Private (LAN)
 * addresses stay, they are what makes a log readable. Each masked value becomes `[kind:xxxx]` with a
 * short hash, so the same value is the same tag all through a log. A pure function; always applies.
 */
export function scrub(text: string): string {
  return text
    .replace(/^(Proxy-)?Authorization:.*$/gim, "$1Authorization: [redacted]")
    .replace(/\b(username|response|cnonce)="[^"]*"/g, '$1="[redacted]"')
    .replace(/\b(pn-tok|pn-prid|pn-param|app-id)=[^;>\s,]*/g, "$1=[redacted]")
    .replace(/urn:uuid:[0-9a-fA-F-]{36}/g, "urn:uuid:[redacted]")
    .replace(/\(pw [^)]*\)/g, "(pw ***)")
    .replace(/\bsips?:([^@;>\s"]+)@/g, (_m, u: string) => `sip:[id:${tag4(u)}]@`)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g, (m) => `[email:${tag4(m.toLowerCase())}]`)
    .replace(/(?<![A-Za-z0-9])URM[A-Z][0-9A-Fa-f]{16}(-\d+)?/g, (m) => `[place:${tag4(m)}]`)
    .replace(/(?<![A-Za-z0-9])cfw\d{12}(?![A-Za-z0-9])/g, (m) => `[id:${tag4(m)}]`)
    .replace(/(?<![A-Za-z0-9])[0-9A-F]{14}(?![A-Za-z0-9])/g, (m) => `[id:${tag4(m)}]`)
    .replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (m, a, b, c, d) =>
      [a, b, c, d].some((o) => Number(o) > 255) || PRIVATE_IP.test(m) ? m : `[ip:${tag4(m)}]`,
    );
}

/** Scrub a line only when `redact_logs` is on. For output written outside the logger (helper lines). */
export function scrubIfOn(text: string): string {
  return redacting ? scrub(text) : text;
}

/** Redact a secret for logs: keep first/last 2 chars (nothing at all with `redact_logs`). */
export function redact(s?: string): string {
  if (!s) return "(none)";
  if (redacting) return "***";
  return s.length <= 6 ? "***" : `${s.slice(0, 2)}***${s.slice(-2)}`;
}

function emit(level: Level, tag: string, args: unknown[]): void {
  if (RANK[level] < threshold) return;
  const prefix = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${tag}]`;
  const fn =
    level === "error"
      ? console.error
      : level === "warn"
        ? console.warn
        : console.log;
  if (redacting) fn(prefix, scrub(format(...args)));
  else fn(prefix, ...args);
}

export interface Log {
  debug: (...a: unknown[]) => void;
  info: (...a: unknown[]) => void;
  warn: (...a: unknown[]) => void;
  error: (...a: unknown[]) => void;
}

export function logger(tag: string): Log {
  return {
    debug: (...a) => emit("debug", tag, a),
    info: (...a) => emit("info", tag, a),
    warn: (...a) => emit("warn", tag, a),
    error: (...a) => emit("error", tag, a),
  };
}
