// Second suite review (12-21): holding its breath, a creature loses a round of air for each save against a damaging effect it critically
// fails (Player Core 437), as for each critical hit.
import assert from "node:assert/strict";
import test from "node:test";

const MOD = "pf2e-automatic-environment-resolution";
test("a critically failed save against a damaging effect costs one round of air, once", async () => {
    const gm = { id: "gm", isGM: true, isSelf: true };
    const before = { game: globalThis.game, Hooks: globalThis.Hooks };
    Object.assign(globalThis, { Hooks: globalThis.Hooks ?? { on() {}, once() {}, callAll() {} }, game: { user: gm, users: Object.assign([gm], { activeGM: gm }), modules: new Map(), settings: { get: () => null } } });
    const { onBreathMessage } = await import("../scripts/breath.js?second-review");
    const air = async (context) => {
        const effect = { id: "air", flags: { [MOD]: { air: true } }, system: { badge: { value: 6 } }, async update(change) { this.system.badge.value = change["system.badge.value"]; } };
        const actor = { uuid: "Actor.a", name: "Diver", itemTypes: { effect: [effect] } };
        await onBreathMessage({ actor, flags: { pf2e: { context: { type: "saving-throw", outcome: "criticalFailure", options: ["damaging-effect"], ...context } } } });
        return effect.system.badge.value;
    };
    assert.equal(await air({}), 5);
    assert.equal(await air({ options: ["item:trait:damaging-effect"] }), 5);
    assert.equal(await air({ outcome: "failure" }), 6);
    assert.equal(await air({ options: ["item:trait:fear"] }), 6);
    assert.equal(await air({ isReroll: true }), 6);
    Object.assign(globalThis, before);
});
