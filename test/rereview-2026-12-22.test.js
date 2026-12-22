// Re-review 12-22 (Claude): the handlers run in test/support/rereview-run.mjs, a process of its own; these read what it found.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const out = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./support/rereview-run.mjs", import.meta.url))], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").at(-1));

test("a card a player posted with the flag records no roll and isn't applied", () => {
    assert.deepEqual(out.forgedCard, { degree: null, apply: "That card wasn't posted by a GM; nothing was applied." });
});

test("a roll from a player who doesn't own the creature, or with no roll on it, isn't recorded; its owner's is", () => {
    assert.deepEqual(out.forgedRoll, { before: null, after: "failure" });
});

test("a partial Apply keeps what finished; a step that threw stays pending — Allow retry neither repeats the damage nor redoes the unknown step, and says so", () => {
    assert.deepEqual(out.partial, { hp: 40, steps: { damage: true, "condition:prone": "pending" }, review: true, reviewShown: true, note: true });
    assert.deepEqual(out.retry, { hp: 40, conditions: [], applied: false, unsureShown: true });
    assert.deepEqual(out.redo, { hp: 40, conditions: ["prone"], applied: true, steps: null });
});

test("Astra's 12-22 recheck 2: a token whose creature is swapped as a write lands — nothing done to the new one, what was done kept, the row closed", () => {
    assert.deepEqual(out["swap:1"], { a: [50, []], b: [50, []], applied: false, closed: true, steps: null });
    assert.deepEqual(out["swap:2"], { a: [50, []], b: [50, []], applied: false, closed: true, steps: {} });
    assert.deepEqual(out["swap:4"], { a: [40, []], b: [50, []], applied: false, closed: true, steps: { damage: true } });
});

test("Astra's 12-22 recheck: a step refused before it lands, the GMs' note vetoed — after Allow retry and Apply it's still unsure on the card, never marked applied", () => {
    assert.deepEqual(out.unsureKept, { hp: 40, conditions: [], applied: false, steps: { damage: true, "condition:prone": "pending" }, shown: true });
});

test("Astra's 12-22 recheck 1: damage that lands then throws, or a review write vetoed after a later failure — a retry deals no second damage", () => {
    for (const mode of ["throws", "vetoed"]) assert.deepEqual(out[`durable:${mode}`], { first: 40, retry: 40, applied: false, told: true }, mode);
});

test("a row being applied reads 'Applying…' (its review stamped for bindCard to hide while fresh); the applied tick has words", () => {
    assert.deepEqual(out.pending, { applying: true, stamped: true });
    assert.equal(out.appliedText, true);
});

test("Astra's third 12-22 recheck: a late copy of an earlier redo, or one for a claim never shown, doesn't clear a later unsure step", () => {
    assert.deepEqual(out.staleRedo, { hp: [50, 40, 40, 40], applied: false, steps: { damage: "pending" }, label: true });
});

test("Astra's third 12-22 recheck: an older card's review buttons, stored without their claim, get it from the card and still settle the row", () => {
    assert.deepEqual(out.legacyButtons, { claimGiven: true, strayRemoved: true, applied: true });
});
