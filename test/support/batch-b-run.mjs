// Suite review 12-20, batch B: the module's handlers against simulated documents, in a process of its own (as batch-a-run.mjs). Prints
// one JSON line of results for test/batch-b-2026-12-20.test.js.

import { pathToFileURL } from "node:url";

const root = new URL("../../", import.meta.url);
const get = (name) => import(new URL(`scripts/${name}.js`, root));
const docs = new Map(), messages = new Map(), wait = () => new Promise((resolve) => setTimeout(resolve, 4));
let next = 0;
const MODULE = "pf2e-automatic-environment-resolution";
function doc(fields) {
    const made = {
        uuid: `D${++next}`, id: String(next), flags: { [MODULE]: {} },
        getFlag(scope, key) { return this.flags[scope]?.[key]; },
        async setFlag(scope, key, value) { await wait(); this.flags[scope][key] = value; return this; },
        async update(changes) {
            await wait();
            for (const [key, value] of Object.entries(changes)) {
                let at = this; const parts = key.split("."); const last = parts.pop();
                for (const part of parts) at = at[part] ??= {};
                at[last] = value;
            }
            return this;
        },
        async delete() { docs.delete(this.uuid); messages.delete(this.id); },
        ...fields
    };
    docs.set(made.uuid, made);
    return made;
}
class DamageRoll {
    constructor(formula) { this.formula = formula; this.total = 10; this.dice = []; }
    async evaluate() { return this; }
    async toMessage(data, options = {}) { rolls.push({ flavor: data.flavor, rollMode: options.rollMode ?? null }); }
}
const rolls = [];
Object.assign(globalThis, {
    Roll: DamageRoll,
    CONFIG: { Dice: { rolls: [DamageRoll] }, weatherEffects: {} },
    foundry: { utils: { hasProperty: () => true, mergeObject: (a, b) => ({ ...a, ...b }), randomID: () => Math.random().toString(36).slice(2) } },
    Hooks: { callAll() {} },
    game: { time: { worldTime: 0 }, settings: { get: () => 3600 }, user: { isGM: true, id: "gm", name: "GM" }, users: { filter: (test) => [{ id: "gm", isGM: true }, { id: "p", isGM: false }].filter(test), activeGM: { isSelf: true, id: "gm" } }, messages, modules: new Map() },
    fromUuid: async (uuid) => docs.get(uuid) ?? null,
    ChatMessage: { getWhisperRecipients: () => [], async create(data) { const made = doc({ whisper: [], ...data }); messages.set(made.id, made); return made; } }
});
const { MODULE_ID } = await get("foundry");
const { postCard, applyCard, cardOf, onRollMessage, onPreCreateMessage } = await get("cards");
const second = await import(new URL("scripts/cards.js?second", root));
const { breathTurnEnd } = await get("breath");
const { onAttackMessage } = await get("attacks");
const { onSpellCast } = await get("spells");
const { dealDamage } = await get("foundry");
const { onStructureActor, repairStructure, placeStructures, structureRecord } = await get("structures");

const scene = (state = {}) => doc({ tokens: [], flags: { [MODULE]: { environment: { state, clock: 0, since: {} } } } });
function token(parent, name = "A", { linked = true } = {}) {
    const actor = doc({
        type: "character", name, items: [], system: { attributes: { hp: { max: 50, value: 50 } } }, hp: 50, conditions: [], itemTypes: { effect: [] }, isOwner: true,
        async applyDamage({ damage }) { this.hp -= Math.max(0, damage.total - (this.resist ?? 0)); this.hits = (this.hits ?? 0) + 1; },
        async increaseCondition(slug) { this.conditions.push(slug); },
        async decreaseCondition(slug) { this.conditions = this.conditions.filter((held) => held !== slug); },
        async createEmbeddedDocuments(_, list) { this.itemTypes.effect.push(...list.map(doc)); },
        async deleteEmbeddedDocuments(_, ids) { this.itemTypes.effect = this.itemTypes.effect.filter((effect) => !ids.includes(effect.id)); },
        async update(changes) { await wait(); if ("system.attributes.hp.value" in changes) this.hp = changes["system.attributes.hp.value"]; return this; },
        async toggleStatusEffect() {}
    });
    const made = doc({ actor, name, parent, actorLink: linked, documentName: "Token" });
    parent.tokens.push(made);
    return made;
}
const out = {};
const { tickScene } = await get("ticks");
const { setSceneState, sceneData } = await get("foundry");
const clockCards = (s) => [...messages.values()].filter((message) => cardOf(message)?.key === "clock" && cardOf(message).targets.some((row) => s.tokens.some((t) => t.uuid === row.tokenUuid)));

// Spec 2: one normal minute; two updates at once; a jump past the GM's hour; a post that fails, then the next tick; resistance per hit.
{
    const s = scene({ ash: { level: "light", chance: 1000 } }), a = token(s);
    await tickScene(s, 60);
    out.minute = { hp: a.actor.hp, cards: clockCards(s).length };
}
{
    const s = scene({ ash: { level: "light", chance: 1000 } }), a = token(s);
    await Promise.all([tickScene(s, 60), tickScene(s, 60)]);
    out.simultaneous = { hp: a.actor.hp, cards: clockCards(s).length };
}
{
    const s = scene({ ash: { level: "light", chance: 1000 } }), a = token(s);
    a.actor.resist = 4;
    await tickScene(s, 300);
    const card = clockCards(s)[0];
    out.perHit = { hp: a.actor.hp, hits: a.actor.hits, title: cardOf(card).title, parts: cardOf(card).rolled.length };
}
{
    const s = scene({ ash: { level: "light", chance: 1000 } }), a = token(s);
    await tickScene(s, 7200);
    const card = clockCards(s)[0];
    out.jump = { hp: a.actor.hp, title: cardOf(card).title, applied: cardOf(card).targets[0].applied, note: cardOf(card).notes.join(" ") };
}
{
    const s = scene({ thunderstorm: { level: "severe", chance: 1 } }), a = token(s);
    await tickScene(s, 7200);
    const strikes = [...messages.values()].filter((message) => /lightning strikes/.test(cardOf(message)?.title ?? "") && cardOf(message).targets[0].tokenUuid === a.uuid);
    out.lightningJump = { hp: a.actor.hp, cards: strikes.length, title: cardOf(strikes[0])?.title ?? null, applied: cardOf(strikes[0])?.targets[0].applied ?? null };
}
{
    const s = scene({ ash: { level: "light", chance: 1000 } }), a = token(s), create = ChatMessage.create, warn = console.warn;
    ChatMessage.create = async () => { throw new Error("deliberate chat failure"); };
    console.warn = () => {};
    await tickScene(s, 60);
    ChatMessage.create = create; console.warn = warn;
    const failed = { hp: a.actor.hp, pending: sceneData(s).pending.length, clock: sceneData(s).clock };
    await tickScene(s, 66);
    out.failedPost = { failed, retried: { hp: a.actor.hp, pending: sceneData(s).pending.length, cards: clockCards(s).length } };
}
// Spec 7: a journey's fatigue once; taken off, it stays off that journey; a new journey can fatigue again.
{
    const s = scene({ temperature: "normal", travel: { on: true, since: 0 } }), p = token(s, "PC");
    game.time.worldTime = 0;
    for (const at of [36000, 36006, 36012]) await tickScene(s, at);
    const first = [...p.actor.conditions];
    await p.actor.decreaseCondition("fatigued");
    await tickScene(s, 36018);
    const removed = [...p.actor.conditions];
    game.time.worldTime = 36018;
    await setSceneState(s, { temperature: "normal", travel: { on: true, since: 36018 } }).catch(() => null);
    await tickScene(s, 36018 + 36000);
    out.journey = { first, removed, newJourney: [...p.actor.conditions], ledger: sceneData(s).fatigued.length };
}
console.log(JSON.stringify(out));
