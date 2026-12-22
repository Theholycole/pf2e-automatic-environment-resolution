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
    assert.deepEqual(out.retry, { hp: 40, conditions: [], applied: true });
});

test("Astra's 12-22 recheck 1: damage that lands then throws, or a review write vetoed after a later failure — a retry deals no second damage", () => {
    for (const mode of ["throws", "vetoed"]) assert.deepEqual(out[`durable:${mode}`], { first: 40, retry: 40, applied: true, told: true }, mode);
});

test("a row being applied reads 'Applying…' (its review stamped for bindCard to hide while fresh); the applied tick has words", () => {
    assert.deepEqual(out.pending, { applying: true, stamped: true });
    assert.equal(out.appliedText, true);
});
