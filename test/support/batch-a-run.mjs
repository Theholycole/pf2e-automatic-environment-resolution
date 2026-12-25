// Suite review 12-20, batch A: the module's handlers against simulated documents (after Astra's replay), run in a process of its own so
// its Foundry stand-ins don't meet the other test file's. Prints one JSON line of results for test/batch-a-2026-12-20.test.js.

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
    ChatMessage: { getWhisperRecipients: () => [], async create(data) { const made = doc({ whisper: [], author: globalThis.game?.user, ...data }); messages.set(made.id, made); return made; } }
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
        uses: [], async applyDamage({ damage, effectUse }) { this.uses.push(effectUse); if (this.fails) { this.fails = false; throw new Error("deliberate"); } this.hp -= damage.total; },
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
const fire = (tokens) => postCard({ title: "Fire", damage: [{ formula: "2d6", type: "fire" }], automatic: { damage: 1 } }, tokens);
const roll = (message, row, outcome) => onRollMessage({ author: globalThis.game.user, flags: { pf2e: { context: { type: "saving-throw", identifier: `${MODULE_ID}:${message.id}:${row}`, outcome } } }, rolls: [{ total: 15 }] });

// Standards 2: one GM, two GM clients, a vetoed claim then retry, a receipt that didn't land.
for (const mode of ["one", "two", "veto", "receipt"]) {
    const s = scene(), t = token(s, "Kyra"), m = await fire([t]);
    if (mode === "veto") {
        const real = m.update; m.update = async () => null;
        await applyCard(m); m.update = real;
    }
    if (mode === "receipt") {
        const real = m.update; let n = 0;
        // (Astra's 12-22 recheck: writes are the claim, the damage step's reservation and its result, then the receipt — the 4th.)
        m.update = async function (changes) { n++; return n === 4 ? null : real.call(this, changes); };
        await applyCard(m); m.update = real;
    }
    await Promise.all([applyCard(m), mode === "two" ? second.applyCard(m) : null]);
    const row = cardOf(m).targets[0];
    out[`apply:${mode}`] = { hp: t.actor.hp, applied: row.applied, claimed: Boolean(row.claim), uncertainButtons: /data-env-action="settle"/.test(m.content) && /Mark done.*Allow retry/s.test(m.content) && m.content.includes("then press Apply") };
}
// Standards 3: deleted, replaced, two linked tokens, two unlinked copies.
for (const mode of ["deleted", "replaced", "linked", "unlinked"]) {
    const s = scene(), t = token(s, "Kyra", { linked: mode !== "unlinked" }), other = token(s, "Other", { linked: mode !== "unlinked" });
    if (mode === "linked") other.actor = t.actor;
    const m = await fire(mode === "linked" || mode === "unlinked" ? [t, other] : [t]);
    if (mode === "deleted") docs.delete(t.uuid);
    if (mode === "replaced") t.actor = token(s, "Stranger").actor;
    await applyCard(m);
    out[`stale:${mode}`] = { rows: cardOf(m).targets.length, hp: [t.actor.hp, other.actor.hp], gone: cardOf(m).targets.map((row) => row.gone ?? null) };
}
// Simultaneous saves; a late roll.
{
    const s = scene(), a = token(s, "A"), b = token(s, "B");
    const m = await postCard({ title: "Test", check: { statistic: "reflex", dc: 20 }, degrees: { success: {}, failure: { damage: 1 } }, damage: [{ formula: "1d6", type: "fire" }] }, [a, b]);
    await Promise.all([roll(m, "t0", "success"), roll(m, "t1", "failure")]);
    out.parallel = cardOf(m).targets.map((row) => row.degree);
    await applyCard(m);
    await roll(m, "t1", "criticalSuccess");
    out.late = { degree: cardOf(m).targets[1].degree, note: [...messages.values()].some((message) => /came after its row/.test(message.content ?? "")) };
}
// Suffocation: breathes again before the roll (refused), and a roll made while suffocating applied after (stands).
for (const mode of ["before", "after"]) {
    const s = scene(), diver = token(s, "Diver");
    const suffocating = doc({ flags: { [MODULE]: { suffocating: { saves: 0 } } } });
    diver.actor.itemTypes.effect.push(suffocating);
    await breathTurnEnd(diver);
    const card = [...messages.values()].filter((message) => cardOf(message)).at(-1);
    if (mode === "before") diver.actor.itemTypes.effect = [];
    await roll(card, "t0", "criticalFailure");
    if (mode === "after") diver.actor.itemTypes.effect = [];
    await applyCard(card);
    out[`suffocation:${mode}`] = { hp: diver.actor.hp, dying: diver.actor.conditions.includes("dying"), gone: cardOf(card).targets[0].gone ?? null };
}
// Spec 1: a hidden creature's card, one hidden later, a private attack, a hidden spell target, weather damage, PF2e's damage message.
{
    const s = scene(), seen = token(s, "Seen"), secret = token(s, "Secret");
    secret.hidden = true;
    const m = await fire([seen, secret]);
    const all = [...messages.values()].filter((message) => cardOf(message)?.title === "Fire").slice(-2);
    out.hiddenSplit = all.map((message) => ({ whisper: message.whisper, names: cardOf(message).targets.map((row) => row.name), secretInPublic: !message.whisper.length && /Secret/.test(message.content + JSON.stringify(message.flags)) }));
    const later = token(s, "Later"), m2 = await fire([seen, later]);
    later.hidden = true;
    await applyCard(m2);
    out.hiddenLater = { whisper: m2.whisper, secret: cardOf(m2).secret ?? false, names: cardOf(m2).targets.map((row) => row.name), hp: [seen.actor.hp, later.actor.hp] };
    void m;
}
{
    const storm = scene({ wind: { level: "windstorm" } }), attacker = token(storm, "Archer"), target = token(storm, "Hidden foe");
    target.hidden = true;
    await onAttackMessage({ actor: attacker.actor, token: attacker, whisper: [], flags: { pf2e: { context: { type: "attack-roll", outcome: "success", options: ["item:ranged"], target: { token: target.uuid, actor: target.actor.uuid } } } } });
    out.attackHidden = [...messages.values()].at(-1).whisper;
    target.hidden = false;
    await onAttackMessage({ actor: attacker.actor, token: attacker, whisper: ["gm"], flags: { pf2e: { context: { type: "attack-roll", outcome: "success", options: ["item:ranged"], target: { token: target.uuid, actor: target.actor.uuid } } } } });
    out.attackPrivate = [...messages.values()].at(-1).whisper;
    await onAttackMessage({ actor: attacker.actor, token: attacker, whisper: [], flags: { pf2e: { context: { type: "attack-roll", outcome: "success", options: ["item:ranged"], target: { token: target.uuid, actor: target.actor.uuid } } } } });
    out.attackPublic = [...messages.values()].at(-1).whisper;
}
{
    const mist = scene({ fog: { level: "moderate" } }), mage = token(mist, "Mage"), seen = token(mist, "Seen target"), hidden = token(mist, "Hidden target");
    mage.distanceTo = () => 40; hidden.hidden = true;
    const before = messages.size;
    await onSpellCast({ id: "cast", whisper: [], token: mage, actor: mage.actor, item: { name: "Spell", system: { target: { value: "2 creatures" } } }, author: { targets: [seen, hidden] }, flags: { pf2e: { casting: {}, origin: { type: "spell" } } } });
    out.spellSplit = [...messages.values()].slice(before).map((message) => ({ whisper: message.whisper, seen: /Seen target/.test(message.content), hidden: /Hidden target/.test(message.content) }));
}
{
    const s = scene(), hidden = token(s, "Lurker");
    hidden.hidden = true;
    await dealDamage(hidden, "1d6", "cold", { label: "Snow" });
    out.weatherRoll = rolls.at(-1);
}
{
    const s = scene(), hidden = token(s, "Lurker");
    hidden.hidden = true;
    const { privately } = await get("foundry");
    let whispered = null;
    await privately(hidden, false, async () => {
        const message = { speaker: { token: hidden.id }, updateSource(change) { whispered = change.whisper; } };
        onPreCreateMessage(message, { speaker: { token: hidden.id } });
    });
    const outside = { speaker: { token: hidden.id }, updateSource() { whispered = "outside"; } };
    const inside = whispered;
    onPreCreateMessage(outside, { speaker: { token: hidden.id } });
    out.damageMessage = { inside, outside: whispered === "outside" ? "changed" : "left" };
}
// Astra's edges on 42781c1: a token's actor swapped while its row is claimed; a creature hidden after posting, with the hidden write
// vetoed (null) either way; a whispered source with a hidden target; one short clock tick on a visible and a hidden creature.
{
    const s = scene(), t = token(s), old = t.actor, other = token(s, "B"), m = await fire([t]), update = m.update.bind(m);
    m.update = async (changes) => { t.actor = other.actor; return update(changes); };
    await applyCard(m);
    m.update = update;
    out.swap = { original: old.hp, replacement: other.actor.hp, gone: cardOf(m).targets[0].gone ?? null, applied: cardOf(m).targets[0].applied };
}
for (const mode of ["normal", "nullCreate", "nullUpdate"]) {
    const s = scene(), a = token(s), b = token(s, "B"), m = await fire([a, b]), update = m.update, create = ChatMessage.create;
    b.hidden = true;
    if (mode === "nullCreate") ChatMessage.create = async () => null;
    if (mode === "nullUpdate") m.update = async () => null;
    await applyCard(m);
    ChatMessage.create = create; m.update = update;
    b.hidden = false;
    await applyCard(m);
    out[`hide:${mode}`] = { hp: [a.actor.hp, b.actor.hp], cards: [...messages.values()].filter((message) => cardOf(message)?.targets.some((row) => row.tokenUuid === b.uuid)).length };
}
{
    const mist = scene({ fog: { level: "moderate" } }), mage = token(mist, "Mage"), seen = token(mist, "Seen target"), hidden = token(mist, "Hidden target");
    mage.distanceTo = () => 40; hidden.hidden = true;
    const before = messages.size;
    await onSpellCast({ id: "cast2", whisper: ["p"], token: mage, actor: mage.actor, item: { name: "Spell", system: { target: { value: "2 creatures" } } }, author: { targets: [seen, hidden] }, flags: { pf2e: { casting: {}, origin: { type: "spell" } } } });
    out.spellWhispered = [...messages.values()].slice(before).map((message) => ({ whisper: message.whisper, seen: /Seen target/.test(message.content), hidden: /Hidden target/.test(message.content) }));
}
{
    const s = scene({ ash: { level: "light", chance: 1000 } }), a = token(s), b = token(s, "Secret");
    b.hidden = true;
    const { tickScene } = await get("ticks");
    await tickScene(s, 60);
    out.mixedTick = { hp: [a.actor.hp, b.actor.hp], whispers: [...messages.values()].filter((message) => cardOf(message)?.key === "clock").map((message) => message.whisper) };
}
// A stand and its user, one hidden: the two cards of one roll name the same use, in either order and on a retry; the next card its own.
for (const order of ["public", "secret"]) {
    const s = scene(), user = token(s, "User"), stand = token(s, "Stand");
    stand.hidden = true;
    const cards = async () => { await fire([user, stand]); const both = [...messages.values()].slice(-2); return order === "public" ? both : both.reverse(); };
    const [one, two] = await cards(), warn = console.warn, error = console.error;
    await applyCard(one);
    const late = order === "public" ? stand.actor : user.actor;
    late.fails = true;
    console.warn = console.error = () => {};
    await applyCard(two).catch(() => null);
    console.warn = warn; console.error = error;
    const row = cardOf(two).targets[0];
    await two.update({ [`flags.${MODULE}.card`]: { ...cardOf(two), targets: [{ ...row, claim: null, review: false, steps: null }] } });
    await applyCard(two);
    for (const message of await cards()) await applyCard(message);
    out[`split:${order}`] = { user: user.actor.uses, stand: stand.actor.uses };
}
// The clock's: the same use on both cards, the one posted only at a later tick (from the scene's stored entry) too; the next delivery its own.
{
    const s = scene({ ash: { level: "light", chance: 1000 } }), user = token(s, "User"), stand = token(s, "Stand"), create = ChatMessage.create, warn = console.warn;
    stand.hidden = true;
    const { tickScene } = await get("ticks");
    let refused = 0;
    ChatMessage.create = async (data) => { if (data.flags?.[MODULE]?.card?.secret && !refused++) throw new Error("deliberate"); return create(data); };
    console.warn = () => {};
    await tickScene(s, 60);
    console.warn = warn;
    s.flags[MODULE] = JSON.parse(JSON.stringify(s.flags[MODULE]));
    await tickScene(s, 60);
    ChatMessage.create = create;
    await tickScene(s, 120);
    out["split:clock"] = { refused, user: user.actor.uses, stand: stand.actor.uses };
}
// Standards 1: a door destroyed while its chat line fails, read back as stored (a reload), then repaired; replaced while destroyed.
for (const fail of [false, true, "partial"]) {
    const room = scene(), door = doc({ parent: room, documentName: "Wall", door: 1, ds: 2, sight: 20, light: 20, move: 20, sound: 20, flags: { [MODULE]: { structure: { on: true, kind: "door-wood", condition: "intact" } } } });
    room.walls = new Map([[door.id, door]]);
    const z = token(room, "Door");
    z.flags[MODULE].structure = { wall: door.id };
    z.actor.token = z; z.actor.system.attributes.hp.value = 0;
    const create = ChatMessage.create, warn = console.warn;
    if (fail === true) {
        ChatMessage.create = async () => { throw new Error("deliberate chat failure"); };
        console.warn = () => {};
    }
    onStructureActor(z.actor, {});
    await new Promise((resolve) => setTimeout(resolve, 60));
    ChatMessage.create = create;
    console.warn = warn;
    const stored = JSON.parse(JSON.stringify(door.flags[MODULE].structure));
    const destroyed = { move: door.move, door: door.door, saved: stored.saved };
    // ("partial": back to 1 Hit Point instead — broken, its saved fields back but the lock no longer holding.)
    if (fail === "partial") {
        z.actor.system.attributes.hp.value = 1;
        onStructureActor(z.actor, {});
        await new Promise((resolve) => setTimeout(resolve, 60));
        out["door:partial"] = { condition: door.flags[MODULE].structure.condition, move: door.move, door: door.door, ds: door.ds };
        continue;
    }
    await repairStructure(door);
    z.actor.system.attributes.hp.value = 1000;
    onStructureActor(z.actor, {});
    await new Promise((resolve) => setTimeout(resolve, 60));
    out[`door:${fail ? "chat failed" : "control"}`] = { destroyed, repaired: { move: door.move, door: door.door, ds: door.ds } };
}
{
    const room = scene(), door = doc({ parent: room, documentName: "Wall", door: 0, ds: 0, sight: 0, light: 0, move: 0, sound: 0, flags: { [MODULE]: { structure: { on: true, kind: "wall-masonry", condition: "destroyed", saved: { move: 20, sight: 20, light: 20, sound: 20, door: 0, ds: 0 } } } } });
    room.walls = new Map([[door.id, door]]);
    globalThis.canvas = { scene: room, walls: { controlled: [{ document: door }] }, stage: { pivot: { x: 0, y: 0 } } };
    room.createEmbeddedDocuments = async () => [];
    game.actors = { find: () => ({ async getTokenDocument() { return { toObject: () => ({}) }; } }) };
    door.c = [0, 0, 100, 0];
    await placeStructures(room, "wall-masonry").catch((error) => { out.placeError = error.message; });
    out.replaced = { move: door.move, sight: door.sight, saved: door.flags[MODULE].structure.saved ?? null, condition: door.flags[MODULE].structure.condition };
    void structureRecord;
}
console.log(JSON.stringify(out));
