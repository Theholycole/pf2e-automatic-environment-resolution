// Suite review 12-20, batch B (Environment): the clock's damage and travel fatigue. The handlers run against simulated documents in
// test/support/batch-b-run.mjs, a process of its own; these read what it found.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const out = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./support/batch-b-run.mjs", import.meta.url))], { encoding: "utf8" }).trim().split("\n").at(-1));

test("the clock: one minute of light ash one hit; two updates at once still one; five minutes five hits, each resisted", () => {
    assert.deepEqual(out.minute, { hp: 40, cards: 1 });
    assert.deepEqual(out.simultaneous, { hp: 40, cards: 1 });
    assert.deepEqual(out.perHit, { hp: 20, hits: 5, title: "Hot volcanic ash (5 times)", parts: 5 });
});

test("a jump past the GM's hour: every hit counted and left for the GM, lightning too", () => {
    assert.deepEqual(out.jump, { hp: 50, title: "Hot volcanic ash (120 times)", applied: false, note: "120 minutes passed at once: the GM applies it." });
    assert.deepEqual(out.lightningJump, { hp: 50, cards: 1, title: "Severe thunderstorm: lightning strikes A (120 times)", applied: false });
});

test("a card whose post fails stays pending with the clock moved on, and goes out at the next tick", () => {
    assert.deepEqual(out.failedPost, { failed: { hp: 50, pending: 1, clock: 60 }, retried: { hp: 40, pending: 0, cards: 1 } });
});

test("travel fatigue once a journey: not again at later ticks, not back once removed; a new journey can", () => {
    assert.deepEqual(out.journey, { first: ["fatigued"], removed: [], newJourney: ["fatigued"], ledger: 1 });
});
