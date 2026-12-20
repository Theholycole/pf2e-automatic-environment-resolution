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

test("Astra's hold on 5406e5f: a new token made before the old one goes, each step checked and the GMs told when one fails; a Broken Threshold alone; destroyed iron made glass", () => {
    const base = { condition: "intact", bt: 18, broken: false, dead: false, saved: false };
    assert.deepEqual(out["walls:normal"], { tokens: 1, kind: "window|iron", hp: 34, ...base, note: false });
    assert.deepEqual(out["walls:createVeto"], { tokens: 1, kind: "window|glass", hp: 2, ...base, note: true });
    assert.deepEqual(out["walls:writeVeto"], { tokens: 1, kind: "window|iron", hp: 34, ...base, note: false });
    assert.deepEqual(out["walls:deleteVeto"], { tokens: 2, kind: "window|iron", hp: 34, ...base, note: true });
    assert.deepEqual(out["walls:bt"], { tokens: 1, kind: "window|glass", hp: 3, condition: "broken", bt: 3, broken: true, dead: false, saved: false, note: false });
    assert.deepEqual(out["walls:destroyed"], { tokens: 1, kind: "window|glass", hp: 0, condition: "destroyed", bt: 2, broken: true, dead: true, saved: true, note: false });
});

test("a linked twin deleted: the ice's Effect kept while either other token is on it, whatever their order; gone when none is", () => {
    assert.deepEqual(out["survivors:offFirst"], { before: 1, after: 1 });
    assert.deepEqual(out["survivors:onFirst"], { before: 1, after: 1 });
    assert.deepEqual(out["survivors:noneOn"], { before: 1, after: 0 });
});

test("the panel: the level's numbers as placeholders (light fog then severe: severe's 0); an explicit 0 and 45 kept; the 41st creature's shelter kept and paged to", () => {
    assert.deepEqual(out.panel, { lightField: { value: "", placeholder: "60" }, severe: 0, zero: 0, custom: 45, keptThroughEdit: true, pageTwo: { pc41: true, pc1: false, header: "1" }, turned: { afterNext: { page: 1, shown: 1, label: "Page 2 of 2" }, afterPrevious: { page: 0, shown: 40 }, typed: "45" }, sheltered: 2 });
});

test("a weather picked by hand stays through a sync and the module's ending; an explicit edit lets the module's look back, and its ending restores the scene's own", () => {
    assert.deepEqual(out.manualWeather, { shown: "fog", afterSync: "rain", afterEdit: "fog", ended: "snow" });
});

test("Astra's close on 937b24d: a destroyed iron window whose token lost its actor made glass stays destroyed, saved kept, the GMs asked to check; a linked twin leaving the ice leaves the Effect until the last goes", () => {
    assert.deepEqual(out["walls:orphan"], { tokens: 1, kind: "window|glass", hp: 0, condition: "destroyed", bt: 2, broken: true, dead: true, saved: true, note: true });
    assert.deepEqual(out.exit, { before: 1, oneLeft: 1, noneLeft: 0 });
});
