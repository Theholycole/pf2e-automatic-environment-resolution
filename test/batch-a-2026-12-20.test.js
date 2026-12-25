// Suite review 12-20, batch A (Environment): door restoration, card settlement, stale recipients and suffocation, hidden creatures. The
// handlers run against simulated documents in test/support/batch-a-run.mjs, a process of its own; these read what it found.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const out = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./support/batch-a-run.mjs", import.meta.url))], { encoding: "utf8" }).trim().split("\n").at(-1));

test("a destroyed door keeps what it blocked though its chat line fails, and is restored on repair; placed again while destroyed, restored", () => {
    for (const key of ["door:control", "door:chat failed"]) {
        assert.deepEqual(out[key].destroyed, { move: 0, door: 0, saved: { move: 20, sight: 20, light: 20, sound: 20, door: 1, ds: 2 } }, key);
        assert.deepEqual(out[key].repaired, { move: 20, door: 1, ds: 2 }, key);
    }
    assert.deepEqual(out["door:partial"], { condition: "broken", move: 20, door: 1, ds: 0 });
    assert.equal(out.placeError, undefined);
    assert.deepEqual(out.replaced, { move: 20, sight: 20, saved: null, condition: "intact" });
});

test("a card applies each creature once: two GM copies, a claim that didn't save then Apply again; a receipt that didn't land is left to check", () => {
    for (const mode of ["one", "two", "veto"]) assert.deepEqual(out[`apply:${mode}`], { hp: 40, applied: true, claimed: false, uncertainButtons: false }, mode);
    assert.deepEqual(out["apply:receipt"], { hp: 40, applied: false, claimed: true, uncertainButtons: true });
});

test("stale recipients: a removed token or one carrying another creature closed with the reason; a linked actor's two tokens one row; two unlinked copies two", () => {
    assert.deepEqual(out["stale:deleted"], { rows: 1, hp: [50, 50], gone: ["its token was removed"] });
    assert.deepEqual(out["stale:replaced"], { rows: 1, hp: [50, 50], gone: ["its token now carries another creature"] });
    assert.deepEqual(out["stale:linked"], { rows: 1, hp: [40, 40], gone: [null] });
    assert.deepEqual(out["stale:unlinked"], { rows: 2, hp: [40, 40], gone: [null, null] });
});

test("two saves at once both recorded; a roll after Apply not recorded, the GM told", () => {
    assert.deepEqual(out.parallel, ["success", "failure"]);
    assert.deepEqual(out.late, { degree: "failure", note: true });
});

test("suffocation: breathing again before its roll ends the card; a critical failure rolled while suffocating stands", () => {
    assert.deepEqual(out["suffocation:before"], { hp: 50, dying: false, gone: "it can breathe again" });
    assert.deepEqual(out["suffocation:after"], { hp: 0, dying: true, gone: null });
});

test("hidden creatures: their own card for the GMs, a row moved there when hidden later; private and hidden attacks and spells; weather damage", () => {
    assert.deepEqual(out.hiddenSplit, [{ whisper: [], names: ["Seen"], secretInPublic: false }, { whisper: ["gm"], names: ["Secret"], secretInPublic: false }]);
    assert.deepEqual(out.hiddenLater, { whisper: ["gm"], secret: true, names: ["Seen", "Later"], hp: [40, 40] });
    assert.deepEqual([out.attackHidden, out.attackPrivate, out.attackPublic], [["gm"], ["gm"], []]);
    assert.deepEqual(out.spellSplit, [{ whisper: [], seen: true, hidden: false }, { whisper: ["gm"], seen: false, hidden: true }]);
    assert.equal(out.weatherRoll.rollMode, "gmroll");
    assert.deepEqual(out.damageMessage, { inside: ["gm"], outside: "left" });
});

test("Astra's edges on 42781c1: a swapped actor closed after its claim; hiding after posting under vetoed writes; hidden before a whispered source; a mixed short tick", () => {
    assert.deepEqual(out.swap, { original: 50, replacement: 50, gone: "its token now carries another creature", applied: false });
    for (const mode of ["normal", "nullCreate", "nullUpdate"]) assert.deepEqual(out[`hide:${mode}`].hp, [40, 40], mode);
    for (const mode of ["normal", "nullCreate", "nullUpdate"]) assert.equal(out[`hide:${mode}`].cards, 1, mode);
    assert.deepEqual(out.spellWhispered, [{ whisper: ["p", "gm"], seen: true, hidden: false }, { whisper: ["gm"], seen: false, hidden: true }]);
    assert.deepEqual(out.mixedTick, { hp: [40, 40], whispers: [[], ["gm"]] });
});

test("a stand and its user, one of them hidden: one roll is one use on both cards, the next roll another", () => {
    for (const order of ["public", "secret"]) {
        const { user, stand } = out[`split:${order}`], [once, retried] = order === "public" ? [user, stand] : [stand, user];
        assert.match(once[0], /^environment:.+:damage$/);
        assert.deepEqual(retried, [once[0], once[0], once[1]], order);
        assert.equal(once.length, 2);
        assert.notEqual(once[0], once[1]);
    }
    const { refused, user, stand } = out["split:clock"];
    assert.ok(refused > 0);
    assert.equal(user.length, 2);
    assert.deepEqual(stand, user);
    assert.notEqual(user[0], user[1]);
});
