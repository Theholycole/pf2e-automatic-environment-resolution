// Suite review 12-20, batch B (Environment): the clock's damage, travel fatigue, the wind on fliers, breathing. The handlers run against simulated documents in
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
    assert.deepEqual(out.lightningJump, { hp: 50, cards: 1, title: "Severe thunderstorm: lightning strikes (120 times)", applied: false });
});

test("a card whose post fails stays pending with the clock moved on, and goes out at the next tick", () => {
    assert.deepEqual(out.failedPost, { failed: { hp: 50, pending: 1, clock: 60 }, retried: { hp: 40, pending: 0, cards: 1 } });
});

test("travel fatigue once a journey: not again at later ticks, not back once removed; a new journey can", () => {
    assert.deepEqual(out.journey, { first: ["fatigued"], removed: [], newJourney: ["fatigued"], ledger: 1 });
});

test("Astra's hold on 4113169: the GMs' card vetoed, thrown or its record vetoed, then retried — each creature hit once; a token given another creature skipped", () => {
    for (const mode of ["normal", "nullHidden", "throwHidden", "removeVeto"]) assert.deepEqual(out[`retry:${mode}`], { hp: [40, 40], pending: 0, cards: 2 }, mode);
    assert.deepEqual(out["retry:swap"], { hp: [50, 50, 40], pending: 0, cards: 1 });
});

test("lightning with a save: each strike its own card and save, no creature's name left in the scene's flags", () => {
    assert.deepEqual(out.stormSaves, { titles: ["Severe thunderstorm: lightning strikes (1 of 2)", "Severe thunderstorm: lightning strikes (2 of 2)"], rows: [1, 1], applied: [true, false], degrees: ["criticalSuccess", null], pendingNames: false });
});

test("travel fatigue by actor: a linked PC's new token not fatigued again; two unlinked copies each fatigued", () => {
    assert.deepEqual(out.replacedToken.conditions, []);
    assert.equal(out.replacedToken.ledger.length, 1);
    assert.deepEqual(out.replacedToken.unlinked, [["fatigued"], ["fatigued"]]);
});

test("the wind on a flier: blown once — a critical failure by Apply or at the turn's end, a failure at the turn's end after Apply; not on a success, no roll, or immune", () => {
    assert.deepEqual(out.wind.critApply, { card: true, atRoll: 0, afterApply: 1, total: 1 });
    assert.deepEqual(out.wind.critNoApply, { card: true, atRoll: 0, afterApply: 0, total: 1 });
    assert.deepEqual(out.wind.failApply, { card: true, atRoll: 0, afterApply: 0, total: 1 });
    assert.equal(out.wind.success.total, 0);
    assert.equal(out.wind.noRoll.total, 0);
    assert.deepEqual(out.wind.immune, { card: false, pushes: 0 });
});

test("breathing water only from what works on it now; a windstorm's miss on a critical hit costs no air, a real one does", () => {
    assert.deepEqual(out.breathing, { spellKnown: false, potion: false, effect: true, expired: false, airAfterCritical: { windstorm: 4, calm: 3 } });
});

test("a linked actor's weather is its active-scene token's: a token on a clear or underwater scene the GM looks at changes nothing", () => {
    assert.deepEqual(out.linkedScenes, { first: ["Environment: Thick fog"], afterPreview: ["Environment: Thick fog"], activeClear: [] });
});

test("upper floors and ice: a walker with a fly Speed up high isn't flying; ice under a flier gives nothing, under a walker off-guard; sure-footed since, gone; landing, given; region or token gone, cleared", () => {
    assert.deepEqual(out.upperFloor, { walker: false, flier: true, noAction: true });
    assert.deepEqual(out.ice, { painted: { walker: ["terrainOffGuard"], flier: [] }, later: { walker: [], flier: ["terrainOffGuard"] }, removed: { walker: [], flier: [] }, tokenGone: [] });
});

test("Astra's hold on cb50892: hidden before the retry, the card the GMs' at creation; a failed lookup waits; an older pending card set aside for the GM, new ones through", () => {
    assert.deepEqual(out["hold:hide"], { first: { hp: 50, pending: 1 }, hp: 40, pending: 0, atCreation: { whisper: ["gm"], named: true }, oldNote: false });
    assert.deepEqual(out["hold:lookup"], { first: { hp: 50, pending: 1 }, hp: 40, pending: 0, atCreation: { whisper: ["gm"], named: true }, oldNote: false });
    assert.deepEqual(out["hold:legacy"], { first: { hp: 40, pending: 0 }, hp: 40, pending: 0, atCreation: null, oldNote: true });
});

test("Apply and the turn's end at once on a critical failure: blown once; the weather's line failing still makes a windstorm's critical hit a miss for air", () => {
    assert.equal(out.windTogether, 1);
    assert.equal(out.airChatFailed, 4);
});

test("Astra's 12-22 recheck 6 and 8: a player's message with a delivery's tag isn't taken for the card; an older token-id ledger still counts its PC", () => {
    assert.deepEqual(out.forgedDelivery, { had: true, pending: 0, usedForged: false, hp: 40 });
    assert.deepEqual(out.legacyLedger, { conditions: [] });
});
