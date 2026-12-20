// Suite review 12-20, batch C (Environment): structures edited in a wall's settings. The handlers run against simulated documents in
// test/support/batch-c-run.mjs, a process of its own; these read what it found.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const out = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./support/batch-c-run.mjs", import.meta.url))], { encoding: "utf8" }).trim().split("\n").at(-1));

test("a struck glass window made iron: its token remade for iron, the 2 damage carried over, intact; a custom AC on its token", () => {
    assert.deepEqual(out.material, { tokens: 1, kind: "window|iron", hp: 34, max: 36, condition: "intact", oldGone: true });
    assert.deepEqual(out.ac, { ac: 15, tokens: 1 });
});

test("Breakable turned off on a destroyed wall: its token gone, what it blocked back; the wall deleted takes any token of it; an ordinary wall untouched", () => {
    assert.deepEqual(out.off, { destroyed: { move: 0, condition: "destroyed" }, tokens: 0, move: 20, sight: 30, saved: null });
    assert.equal(out.deleted, 0);
    assert.deepEqual(out.unrelated, { touched: [] });
});
