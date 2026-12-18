import { test } from "node:test";
import assert from "node:assert/strict";
import { FULL_RING_S, GRACE_MS, newestMissedTs, RingEnd, RingTracker } from "./ringOutcome.js";

/** A tracker on a fake clock; `tick(ms)` moves time and runs due timers. */
function rig() {
  let now = 1_797_631_000_000;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  const out: RingEnd[] = [];
  const tr = new RingTracker((e) => out.push(e), {
    now: () => now,
    setTimer: (fn, ms) => {
      const id = next++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const tick = (ms: number) => {
    now += ms;
    for (;;) {
      const i = timers.findIndex((t) => t.at <= now);
      if (i < 0) break;
      timers.splice(i, 1)[0].fn();
    }
  };
  return { tr, out, tick, secs: () => now / 1000 };
}

const ring = (id: string) => ({ callId: id, placeId: "p" });

test("a ring answered in the app ('Call completed elsewhere') is answered at once", () => {
  const { tr, out, tick } = rig();
  tr.ringStarted(ring("a"));
  tick(4000);
  tr.ringEnded("a", 'SIP;cause=200;text="Call completed elsewhere"');
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].outcome, { kind: "answered", via: "other_device" });
  assert.equal(out[0].durationS, 4);
});

test("an unanswered ring is missed when the station lists it", () => {
  const { tr, out, tick, secs } = rig();
  tr.ringStarted(ring("a"));
  tick(59_000);
  tr.ringEnded("a");
  tick(1000);
  tr.missedCalls(Math.floor(secs()) - 1);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].outcome, { kind: "missed", via: "station_log" });
});

test("the list can also arrive just before the CANCEL is seen", () => {
  const { tr, out, tick, secs } = rig();
  tr.ringStarted(ring("a"));
  tick(30_000);
  tr.missedCalls(Math.floor(secs()));
  assert.equal(out.length, 0, "still ringing from our side");
  tr.ringEnded("a");
  assert.deepEqual(out[0].outcome, { kind: "missed", via: "station_log" });
});

test("a ring that ended early with no list is answered at the station", () => {
  const { tr, out, tick } = rig();
  tr.ringStarted(ring("a"));
  tick(16_000);
  tr.ringEnded("a");
  assert.equal(out.length, 0, "waits for a list first");
  tick(GRACE_MS);
  assert.deepEqual(out[0].outcome, { kind: "answered", via: "station" });
  assert.equal(out[0].durationS, 16);
});

test("a ring that ran its full length with no list is missed", () => {
  const { tr, out, tick } = rig();
  tr.ringStarted(ring("a"));
  tick(FULL_RING_S * 1000 + 3000);
  tr.ringEnded("a");
  tick(GRACE_MS);
  assert.deepEqual(out[0].outcome, { kind: "missed", via: "timeout" });
});

test("a list from an earlier ring does not turn the next, answered ring into a missed one", () => {
  const { tr, out, tick, secs } = rig();
  tr.ringStarted(ring("a"));
  tick(59_000);
  tr.ringEnded("a");
  const aEnd = Math.floor(secs());
  tick(500);
  tr.ringStarted(ring("b")); // the next ring starts before A's list arrives
  tick(500);
  tr.missedCalls(aEnd); // A's list: belongs to A
  assert.equal(out.length, 1);
  assert.equal(out[0].ring.callId, "a");
  assert.deepEqual(out[0].outcome, { kind: "missed", via: "station_log" });
  tick(6000);
  tr.ringEnded("b");
  tick(GRACE_MS);
  assert.equal(out.length, 2);
  assert.deepEqual(out[1].outcome, { kind: "answered", via: "station" });
});

test("a list with no ring in flight, or an old one, is ignored", () => {
  const { tr, out, tick, secs } = rig();
  tr.missedCalls(Math.floor(secs()));
  tr.ringStarted(ring("a"));
  tick(10_000);
  tr.missedCalls(Math.floor(secs()) - 3600); // an hour old
  tr.ringEnded("a");
  tick(GRACE_MS);
  assert.deepEqual(out[0].outcome, { kind: "answered", via: "station" });
});

test("a call that never started, or ended twice, produces nothing more", () => {
  const { tr, out, tick } = rig();
  tr.ringEnded("zzz");
  tr.ringStarted(ring("a"));
  tick(1000);
  tr.ringEnded("a", "Call completed elsewhere");
  tr.ringEnded("a");
  tick(GRACE_MS * 2);
  assert.equal(out.length, 1);
});

test("newestMissedTs reads the newest entry of get_missed_calls_resp only", () => {
  assert.equal(
    newestMissedTs({ type: "get_missed_calls_resp", missed_calls: [{ ts: 5 }, { ts: 9 }, { ts: 7 }, { caller: "x" }] }),
    9,
  );
  assert.equal(newestMissedTs({ type: "get_missed_calls_resp", missed_calls: [] }), undefined);
  assert.equal(newestMissedTs({ type: "other", missed_calls: [{ ts: 1 }] }), undefined);
  assert.equal(newestMissedTs(null), undefined);
});
