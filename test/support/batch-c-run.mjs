// Suite review 12-20, batch C: the module's handlers against simulated documents, in a process of its own (as batch-a-run.mjs). Prints
// one JSON line of results for test/batch-c-2026-12-20.test.js.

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
        async applyDamage({ damage }) { this.hp -= damage.total; },
        async increaseCondition(slug) { this.conditions.push(slug); },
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
// Standards 4: a breakable wall's settings edited after it was Struck — glass to iron (its token remade, the damage carried over, its
// condition read against the new threshold), a custom AC, Breakable turned off (its token gone, what it blocked back) then the wall
// deleted, and a wall never breakable.
const { onStructureWallUpdated, onWallDeleted, structureRecord: recordOf } = await get("structures");
globalThis.CONST = { TOKEN_DISPLAY_MODES: { HOVER: 30 }, TOKEN_DISPOSITIONS: { NEUTRAL: 0 } };
globalThis.canvas = { scene: null };
function structureActor(key, stats, hp) {
    return doc({ type: "hazard", flags: { [MODULE]: { structureKind: key } }, system: { attributes: { hp: { value: hp, max: stats.hp }, hardness: stats.hardness, ac: { value: 10 } } },
        hasCondition: () => false, async increaseCondition() {}, async decreaseCondition() {}, async toggleStatusEffect() {},
        async update(changes) { await wait(); for (const [path, value] of Object.entries(changes)) { let at = this; const parts = path.split("."); const last = parts.pop(); for (const part of parts) at = at[part] ??= {}; at[last] = value; } return this; } });
}
const { structureStats } = await import(new URL("../pf2e-resolution-core/src/environment/structures.js", new URL("../../", import.meta.url)));
function room() {
    const s = doc({ tokens: [], walls: new Map(), grid: { size: 100 } });
    s.createEmbeddedDocuments = async (type, list) => list.map((data) => {
        const flag = data.flags[MODULE].structure;
        const wall = s.walls.get(flag.wall);
        const record = wall.flags[MODULE].structure;
        const stats = structureStats({ kind: record.kind, material: record.material || null });
        const actor = structureActor(`${record.kind}|${record.material ?? ""}`, stats, data.delta?.system?.attributes?.hp?.value ?? stats.hp);
        if (data.delta?.system?.attributes?.ac) actor.system.attributes.ac.value = data.delta.system.attributes.ac.value;
        const made = doc({ ...data, actor, parent: s, documentName: "Token", name: stats.label });
        actor.token = made;
        s.tokens.push(made);
        return made;
    });
    s.deleteEmbeddedDocuments = async (type, ids) => { s.tokens = s.tokens.filter((t) => !ids.includes(t.id)); };
    game.actors = { find: () => ({ async getTokenDocument() { return { toObject: () => ({ flags: {} }) }; } }) };
    return s;
}
const settleWait = () => new Promise((resolve) => setTimeout(resolve, 120));
{
    const s = room();
    const wall = doc({ parent: s, documentName: "Wall", door: 0, ds: 0, c: [0, 0, 100, 0], move: 20, sight: 30, light: 30, sound: 20, flags: { [MODULE]: { structure: { on: true, kind: "window", material: "glass", condition: "intact" } } } });
    s.walls.set(wall.id, wall);
    const { ensureToken } = await get("structures");
    const first = await ensureToken(recordOf(wall));
    first.actor.system.attributes.hp.value = 2;
    wall.flags[MODULE].structure.material = "iron";
    onStructureWallUpdated(wall, { flags: { [MODULE]: { structure: { material: "iron" } } } });
    await settleWait();
    const now = recordOf(wall);
    out.material = { tokens: s.tokens.length, kind: now.token.actor.flags[MODULE].structureKind, hp: now.token.actor.system.attributes.hp.value, max: now.token.actor.system.attributes.hp.max, condition: now.data.condition, oldGone: !s.tokens.includes(first) };
    wall.flags[MODULE].structure.ac = 15;
    onStructureWallUpdated(wall, { flags: { [MODULE]: { structure: { ac: 15 } } } });
    await settleWait();
    out.ac = { ac: recordOf(wall).token.actor.system.attributes.ac.value, tokens: s.tokens.length };
    // (Destroyed, then made ordinary: what it blocked back, its token gone; deleted after, nothing left.)
    recordOf(wall).token.actor.system.attributes.hp.value = 0;
    const { onStructureActor } = await get("structures");
    onStructureActor(recordOf(wall).token.actor, { system: { attributes: { hp: { value: 0 } } } });
    await settleWait();
    const destroyed = { move: wall.move, condition: wall.flags[MODULE].structure.condition };
    wall.flags[MODULE].structure.on = false;
    onStructureWallUpdated(wall, { flags: { [MODULE]: { structure: { on: false } } } });
    await settleWait();
    out.off = { destroyed, tokens: s.tokens.length, move: wall.move, sight: wall.sight, saved: wall.flags[MODULE].structure.saved ?? null };
    // (A stray token of it — Breakable off before this fix —: the wall's deletion takes it.)
    s.tokens.push(doc({ parent: s, documentName: "Token", flags: { [MODULE]: { structure: { wall: wall.id } } } }));
    await onWallDeleted(wall);
    out.deleted = s.tokens.length;
}
{
    const s = room();
    const plain = doc({ parent: s, documentName: "Wall", move: 20, flags: { [MODULE]: {} } });
    const touched = [];
    s.deleteEmbeddedDocuments = async () => touched.push("delete");
    plain.update = async () => touched.push("update");
    const queued = onStructureWallUpdated(plain, { move: 0 });
    await settleWait();
    void queued;
    out.unrelated = { touched };
}
console.log(JSON.stringify(out));
