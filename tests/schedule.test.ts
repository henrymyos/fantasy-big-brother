import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FINALE_WEEK,
  airTimeForGate,
  autoGate,
  eventStage,
  evictionAirTime,
  maxGate,
  nextRevealAfter,
  revealedAtForGate,
} from "../lib/schedule";

const DAY = 86_400_000;
const firstReveal = Date.UTC(2026, 6, 13, 0) + DAY; // Sun 7/12 8pm ET episode + 1 day

test("autoGate holds every result until a day after its episode airs", () => {
  assert.equal(autoGate(firstReveal - 1), null);
  assert.deepEqual(autoGate(firstReveal), { week: 1, stage: 1 });
  assert.deepEqual(autoGate(Date.UTC(2027, 0, 1)), { week: FINALE_WEEK, stage: 3 });
});

test("every gate round-trips: its reveal moment opens exactly that gate", () => {
  for (let week = 1; week <= FINALE_WEEK; week++) {
    for (let stage = 1; stage <= 3; stage++) {
      const at = revealedAtForGate({ week, stage });
      assert.ok(at !== null);
      assert.deepEqual(autoGate(at), { week, stage });
      assert.notDeepEqual(autoGate(at - 1), { week, stage });
    }
  }
});

test("nextRevealAfter walks forward and stops at the finale", () => {
  assert.deepEqual(nextRevealAfter(null), {
    gate: { week: 1, stage: 1 },
    airsAt: firstReveal - DAY,
    revealsAt: firstReveal,
  });
  assert.deepEqual(nextRevealAfter({ week: 3, stage: 2 })?.gate, { week: 3, stage: 3 });
  assert.equal(nextRevealAfter({ week: FINALE_WEEK, stage: 3 }), null);
});

test("airTimeForGate falls back to the latest episode at or before a manual gate", () => {
  assert.equal(airTimeForGate(null), null);
  assert.equal(airTimeForGate({ week: 1, stage: 0 }), null);
  assert.equal(airTimeForGate({ week: 5, stage: 0 }), airTimeForGate({ week: 4, stage: 3 }));
  assert.equal(revealedAtForGate({ week: 0, stage: 0 }), null);
});

test("evictionAirTime is the Thursday live show; nothing past the finale", () => {
  // Finale: Thu Oct 1 2026, 9pm EDT = Oct 2 01:00 UTC.
  assert.equal(evictionAirTime(FINALE_WEEK), Date.UTC(2026, 9, 2, 1));
  assert.equal(evictionAirTime(FINALE_WEEK + 1), null);
});

test("eventStage keeps unknown comps for the full-week reveal; maxGate prefers the furthest", () => {
  assert.equal(eventStage("r-hoh"), 1);
  assert.equal(eventStage("r-pov"), 2);
  assert.equal(eventStage("r-twist"), 3);
  const a = { week: 2, stage: 3 };
  const b = { week: 3, stage: 1 };
  assert.equal(maxGate(a, b), b);
  assert.equal(maxGate(b, a), b);
  assert.equal(maxGate(null, a), a);
  assert.equal(maxGate(null, null), null);
});
