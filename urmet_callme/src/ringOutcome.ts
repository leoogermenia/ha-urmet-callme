// What became of a doorbell ring: someone answered it, or nobody did.
//
// The panel's INVITE reaches the add-on on the place's channel account; it ends with a CANCEL. Measured
// on a 1760/16U (fw 1.4.0-34) with a phone app and the indoor monitor:
//   - answered in the app    : CANCEL with `Reason: SIP;cause=200;text="Call completed elsewhere"`
//   - answered at the monitor: CANCEL without a Reason, after a few seconds, and nothing else follows
//   - not answered (just the door opened from the monitor, or nobody there): CANCEL without a Reason,
//     and the station then sends a `get_missed_calls_resp` MESSAGE with its own missed-call list, whose
//     newest entry (`ts`, seconds) falls inside the ring. An unanswered ring runs about 59 s.
// So the station's own missed-call list is what says "missed"; with no list a ring that ran its full
// length is still missed. A ring that ended early without being listed was answered. Pure logic with
// injectable timers, so it can be tested.

export interface RingInfo {
  callId: string;
  placeId: string;
}

export type RingOutcome =
  | { kind: "answered"; via: "other_device" | "station" }
  | { kind: "missed"; via: "station_log" | "timeout" };

export interface RingEnd<T extends RingInfo = RingInfo> {
  ring: T;
  outcome: RingOutcome;
  durationS: number;
}

interface Timers {
  now: () => number; // ms
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
}

const REAL: Timers = { now: Date.now, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (t) => clearTimeout(t as NodeJS.Timeout) };

/** How long after a ring ended to wait for the station's missed-call list (it came about 1 s later). */
export const GRACE_MS = 4000;
/** An unanswered ring runs about 59 s; one that lasted at least this long, with no list, is missed. */
export const FULL_RING_S = 55;
/** The station's clock and ours differ by a second or two. */
const SKEW_S = 3;

interface Pending<T> {
  ring: T;
  startMs: number;
  endMs?: number;
  missedSeen: boolean;
  timer?: unknown;
}

export class RingTracker<T extends RingInfo = RingInfo> {
  private pending = new Map<string, Pending<T>>();

  constructor(
    private onEnd: (e: RingEnd<T>) => void,
    private t: Timers = REAL,
  ) {}

  ringStarted(ring: T): void {
    this.pending.set(ring.callId, { ring, startMs: this.t.now(), missedSeen: false });
  }

  /** The ring's call ended (CANCEL or BYE). `reason` is the Reason header, if any. */
  ringEnded(callId: string, reason?: string): void {
    const p = this.pending.get(callId);
    if (!p || p.endMs !== undefined) return;
    p.endMs = this.t.now();
    if (reason && /completed elsewhere/i.test(reason)) return this.finish(p, { kind: "answered", via: "other_device" });
    if (p.missedSeen) return this.finish(p, { kind: "missed", via: "station_log" });
    p.timer = this.t.setTimer(() => {
      const dur = ((p.endMs ?? this.t.now()) - p.startMs) / 1000;
      this.finish(p, dur >= FULL_RING_S ? { kind: "missed", via: "timeout" } : { kind: "answered", via: "station" });
    }, GRACE_MS);
  }

  /** The station's missed-call list arrived; `newestTs` is its newest entry (seconds since epoch).
   *  It belongs to the oldest ring whose span it falls in, and only to one. */
  missedCalls(newestTs: number): void {
    const nowS = this.t.now() / 1000;
    const rings = [...this.pending.values()].sort((a, b) => a.startMs - b.startMs);
    for (const p of rings) {
      if (p.missedSeen) continue;
      const startS = p.startMs / 1000;
      const endS = p.endMs !== undefined ? p.endMs / 1000 : nowS;
      if (newestTs < startS - SKEW_S || newestTs > endS + SKEW_S) continue;
      p.missedSeen = true;
      if (p.endMs !== undefined) this.finish(p, { kind: "missed", via: "station_log" });
      return;
    }
  }

  private finish(p: Pending<T>, outcome: RingOutcome): void {
    if (p.timer !== undefined) this.t.clearTimer(p.timer);
    this.pending.delete(p.ring.callId);
    const durationS = Math.round((((p.endMs ?? this.t.now()) - p.startMs) / 1000) * 10) / 10;
    this.onEnd({ ring: p.ring, outcome, durationS });
  }

  /** Forget every ring (the connection was rebuilt). */
  clear(): void {
    for (const p of this.pending.values()) if (p.timer !== undefined) this.t.clearTimer(p.timer);
    this.pending.clear();
  }
}

/** The newest `ts` (seconds) of a `get_missed_calls_resp` body, or undefined. */
export function newestMissedTs(obj: unknown): number | undefined {
  const o = obj as { type?: unknown; missed_calls?: unknown };
  if (!o || o.type !== "get_missed_calls_resp" || !Array.isArray(o.missed_calls)) return undefined;
  let best: number | undefined;
  for (const m of o.missed_calls) {
    const ts = (m as { ts?: unknown })?.ts;
    if (typeof ts === "number" && Number.isFinite(ts) && (best === undefined || ts > best)) best = ts;
  }
  return best;
}
