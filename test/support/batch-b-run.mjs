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
// (Astra's 12-22 recheck 6 and 8, its replay: a player's message carrying a pending delivery's tag isn't taken for the card; an older
// version's ledger of token ids still counts its PCs as fatigued.)
{
    const s = scene({ ash: { level: "light", chance: 1000 } }), a = token(s);
    const create = ChatMessage.create, warn = console.warn;
    ChatMessage.create = async () => { throw new Error("chat down"); };
    console.warn = () => {};
    await tickScene(s, 60);
    ChatMessage.create = create; console.warn = warn;
    const entry = sceneData(s).pending[0];
    const forged = entry ? await ChatMessage.create({ author: { isGM: false }, flags: { [MODULE]: { delivery: `${entry.id}:${entry.parts[0].key}` } } }) : null;
    const error = console.error; console.error = () => {};
    await tickScene(s, 66);
    console.error = error;
    out.forgedDelivery = { had: Boolean(entry), pending: sceneData(s).pending.length, usedForged: sceneData(s).pending[0]?.parts?.[0]?.messageId === forged?.id, hp: a.actor.hp };
    const j = scene({ temperature: "normal", travel: { on: true, since: 0 } }), p = token(j, "PC");
    j.flags[MODULE].environment.fatigued = [p.id];
    await tickScene(j, 36006);
    out.legacyLedger = { conditions: [...p.actor.conditions] };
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

// Astra's hold on 4113169 (fix/test/support/retry.mjs): the hidden creature's card vetoed or thrown, the record of a post vetoed, a token
// given another creature before the retry; two lightning strikes with a save; a PC's token replaced on the same journey.
{
    const roll = (m, id, outcome) => onRollMessage({ author: globalThis.game.user, flags: { pf2e: { context: { type: "saving-throw", identifier: `${MODULE}:${m.id}:${id}`, outcome } } }, rolls: [{ total: 40 }] });
    const random = Math.random;
    Math.random = () => 0.9;
    for (const mode of ["normal", "nullHidden", "throwHidden", "removeVeto", "swap"]) {
        const s = scene({ ash: { level: "light", chance: 1000 } }), a = token(s), b = token(s, "B"), create = ChatMessage.create, save = s.setFlag, warn = console.warn;
        b.hidden = true;
        let writes = 0;
        s.setFlag = async function (...args) { if (++writes === 2 && mode === "removeVeto") return null; return save.apply(this, args); };
        ChatMessage.create = async function (data) {
            if (mode === "swap" || (mode === "nullHidden" && data.whisper?.length)) return null;
            if (mode === "throwHidden" && data.whisper?.length) throw Error("blocked");
            return create(data);
        };
        console.warn = () => {};
        await tickScene(s, 60);
        ChatMessage.create = create; s.setFlag = save; console.warn = warn;
        const original = a.actor;
        if (mode === "swap") a.actor = token(scene(), "Replacement").actor;
        await tickScene(s, 66);
        for (const m of clockCards(s)) await applyCard(m);
        out[`retry:${mode}`] = { hp: mode === "swap" ? [original.hp, a.actor.hp, b.actor.hp] : [a.actor.hp, b.actor.hp], pending: sceneData(s).pending.length, cards: clockCards(s).length };
    }
    {
        const s = scene({ thunderstorm: { level: "severe", chance: 1, dc: 24 } }), a = token(s);
        await tickScene(s, 120);
        const cards = [...messages.values()].filter((m) => cardOf(m)?.targets.some((row) => row.tokenUuid === a.uuid));
        await roll(cards[0], "t0", "criticalSuccess");
        for (const m of cards) await applyCard(m);
        out.stormSaves = { titles: cards.map((m) => cardOf(m).title), rows: cards.map((m) => cardOf(m).targets.length), applied: cards.map((m) => cardOf(m).targets[0].applied), degrees: cards.map((m) => cardOf(m).targets[0].degree), pendingNames: JSON.stringify(s.flags).includes('"A"') };
    }
    Math.random = random;
    {
        const s = scene({ temperature: "normal", travel: { on: true, since: 0 } }), a = token(s);
        await tickScene(s, 36000);
        await a.actor.decreaseCondition("fatigued");
        s.tokens = [];
        token(s).actor = a.actor;
        await tickScene(s, 36006);
        const twin = scene({ temperature: "normal", travel: { on: true, since: 0 } }), u1 = token(twin, "Copy", { linked: false }), u2 = token(twin, "Copy", { linked: false });
        await tickScene(twin, 36000);
        out.replacedToken = { conditions: a.actor.conditions, ledger: sceneData(s).fatigued, unlinked: [u1.actor.conditions, u2.actor.conditions] };
    }
}
// Spec 3: the wind on a flier — a critical failure blown by Apply and not again at the turn's end, or at the turn's end without Apply; a
// failure at the turn's end even after Apply; a success, no roll and a creature the wind doesn't touch not blown.
{
    const { onTurnStart, onTurnEnd } = await get("ticks");
    Object.defineProperty(messages, "contents", { get: () => [...messages.values()], configurable: true });
    let pushes = 0;
    game.modules.set("pf2e-resolution-core", { active: true, api: { forcedMovement: { forcedMove: async () => { pushes++; return { moved: true }; } } } });
    const run = async (outcome, { apply = false, immune = false } = {}) => {
        const storm = scene({ wind: { level: "windstorm" } });
        storm.grid = { size: 100, distance: 5 };
        const flier = token(storm, "Flier");
        flier.movementAction = "fly"; flier.actor.system.movement = { speeds: { fly: { value: 20 } } }; flier._source = { x: 500, y: 200 }; flier.width = flier.height = 1;
        if (immune) flier.actor.itemTypes.effect.push({ type: "effect", name: "Wind immune", flags: { [MODULE]: { weatherIgnores: { ignores: ["wind-movement"] } } } });
        const turn = { id: `turn-${outcome}-${apply}-${immune}`, token: flier }, combat = { round: 1 };
        const before = pushes, count = messages.size;
        await onTurnStart(turn, combat);
        const card = [...messages.values()].slice(count).find((m) => cardOf(m)?.wind);
        if (!card) return { card: false, pushes: pushes - before };
        if (outcome) await roll(card, "t0", outcome);
        const atRoll = pushes - before;
        if (apply) await applyCard(card);
        const afterApply = pushes - before;
        await onTurnEnd(turn, combat);
        return { card: true, atRoll, afterApply, total: pushes - before };
    };
    const roll = (m, id, outcome) => onRollMessage({ author: globalThis.game.user, flags: { pf2e: { context: { type: "saving-throw", identifier: `${MODULE}:${m.id}:${id}`, outcome } } }, rolls: [{ total: 10 }] });
    out.wind = {
        critApply: await run("criticalFailure", { apply: true }),
        critNoApply: await run("criticalFailure"),
        failApply: await run("failure", { apply: true }),
        success: await run("success", { apply: true }),
        noRoll: await run(null),
        immune: await run("criticalFailure", { immune: true })
    };
}
// Spec 4: a known spell or a carried potion doesn't let it breathe water; an unexpired Effect does, an expired one doesn't. A windstorm's
// "miss" on a critical hit costs no air; a genuine critical hit does.
{
    const { creatureOf } = await get("foundry");
    const { onBreathMessage } = await get("breath");
    const under = scene({ underwater: { level: "clear" } }), u = token(under);
    const breathes = (items) => { u.actor.items = items; return creatureOf(u).breathesWater; };
    out.breathing = {
        spellKnown: breathes([{ type: "spell", name: "Water Breathing", slug: "water-breathing" }]),
        potion: breathes([{ type: "consumable", name: "Potion of Water Breathing", slug: "potion-of-water-breathing" }]),
        effect: breathes([{ type: "effect", name: "Spell Effect: Water Breathing", slug: "spell-effect-water-breathing" }]),
        expired: breathes([{ type: "effect", name: "Spell Effect: Water Breathing", slug: "spell-effect-water-breathing", isExpired: true }])
    };
    const air = {};
    for (const [mode, level] of [["windstorm", "windstorm"], ["calm", null]]) {
        const storm = scene(level ? { wind: { level } } : {}), att = token(storm, "Archer"), tar = token(storm, "Diver");
        const effect = doc({ flags: { [MODULE]: { air: true } }, system: { badge: { value: 4 } } });
        tar.actor.itemTypes.effect.push(effect);
        const attack = { actor: att.actor, token: att, whisper: [], flags: { pf2e: { context: { type: "attack-roll", outcome: "criticalSuccess", options: ["item:ranged"], target: { token: tar.uuid, actor: tar.actor.uuid } } } } };
        await Promise.all([onAttackMessage(attack), onBreathMessage(attack)]);
        air[mode] = effect.system.badge.value;
    }
    out.breathing.airAfterCritical = air;
}

// Spec 5: a linked actor's weather is its token's in the active scene (or the fight's): another token of it synced on a scene the GM only
// looks at, clear or underwater, changes nothing; the active scene's weather back once that one syncs.
{
    const { syncToken } = await get("sync");
    const fog = scene({ fog: { level: "thick" } }), clear = scene({}), deep = scene({ underwater: { level: "clear" } });
    const main = token(fog, "Kyra"), seen = token(clear, "Kyra"), under = token(deep, "Kyra");
    seen.actor = main.actor; under.actor = main.actor;
    game.scenes = { active: fog };
    await syncToken(main);
    const first = main.actor.itemTypes.effect.map((effect) => effect.name);
    await syncToken(seen);
    await syncToken(under);
    const after = main.actor.itemTypes.effect.map((effect) => effect.name);
    game.scenes = { active: clear };
    await syncToken(under);
    const moved = main.actor.itemTypes.effect.map((effect) => effect.name);
    delete game.scenes;
    out.linkedScenes = { first, afterPreview: after, activeClear: moved };
}
// Spec 6: a walker with a fly Speed on an upper floor isn't flying; ice painted under a flier gives it nothing, under a walker off-guard;
// sure-footed since, the Effect goes; the flier landing gets it; a region removed, or a linked creature taken off, leaves nothing.
{
    const { creatureOf } = await get("foundry");
    const { setRegionFeature, reconcileToken, clearRegionEffects } = await get("regions");
    const floor = scene({});
    const walker = token(floor, "Walker"), flier = token(floor, "Flier");
    for (const t of [walker, flier]) t.actor.system.movement = { speeds: { fly: { value: 30 } } };
    walker.elevation = 15; walker.movementAction = "walk";
    flier.elevation = 15; flier.movementAction = "fly";
    const legacy = token(floor, "Old"); legacy.actor.system.movement = { speeds: { fly: { value: 30 } } }; legacy.elevation = 15;
    out.upperFloor = { walker: creatureOf(walker).flying, flier: creatureOf(flier).flying, noAction: creatureOf(legacy).flying };
    const region = doc({ parent: floor, behaviors: [], tokens: [walker, flier] });
    region.uuid = `${floor.uuid}.Region.${region.id}`;
    region.createEmbeddedDocuments = async (_, list) => { region.behaviors.push(...list.map(doc)); };
    region.deleteEmbeddedDocuments = async (_, ids) => { region.behaviors = region.behaviors.filter((b) => !ids.includes(b.id)); };
    region.unsetFlag = async (scope, key) => { delete region.flags[scope][key]; };
    floor.regions = [region];
    const held = (t) => t.actor.itemTypes.effect.filter((effect) => effect.flags?.[MODULE]?.region === region.uuid).map((effect) => (effect.system.rules ?? []).map((rule) => rule.flag ?? rule.key).sort().join(","));
    await setRegionFeature(region, "ice");
    const painted = { walker: held(walker), flier: held(flier) };
    walker.actor.system.movement.terrain = { difficult: { ignored: [{ environment: "arctic", feature: "ice" }] }, greater: { ignored: [] } };
    await reconcileToken(walker);
    flier.movementAction = "walk"; flier.elevation = 15;
    await reconcileToken(flier);
    const later = { walker: held(walker), flier: held(flier) };
    await clearRegionEffects(floor, [region.uuid]);
    const removed = { walker: held(walker), flier: held(flier) };
    await reconcileToken(flier);
    await clearRegionEffects(floor, null, [flier]);
    out.ice = { painted, later, removed, tokenGone: held(flier) };
}

// Astra's hold on cb50892: hidden between a failed post and the retry; a lookup that throws; a pending card from 4113169; Apply and a
// turn's end at once on a critical failure; the weather's line failing on a windstorm's critical hit.
{
    const random = Math.random;
    Math.random = () => 0.9;
    for (const mode of ["hide", "lookup", "legacy"]) {
        const s = scene({ ash: { level: "light", chance: 1000 } }), a = token(s, "Secret"), create = ChatMessage.create, resolve = globalThis.fromUuid, warn = console.warn;
        if (mode === "legacy") s.flags[MODULE].environment.pending = [{ card: { title: "old" }, tokens: [a.uuid], apply: true }];
        if (mode === "hide") ChatMessage.create = async () => null;
        if (mode === "lookup") globalThis.fromUuid = async () => { throw Error("temporary"); };
        console.warn = () => {};
        await tickScene(s, 60);
        const first = { hp: a.actor.hp, pending: sceneData(s).pending.length };
        let atCreation = null;
        ChatMessage.create = async (data) => { if (data.flags?.[MODULE]?.delivery) atCreation ??= { whisper: data.whisper ?? null, named: data.content.includes("Secret") }; return create(data); };
        globalThis.fromUuid = resolve;
        a.hidden = true;
        await tickScene(s, 66);
        ChatMessage.create = create; console.warn = warn;
        out[`hold:${mode}`] = { first, hp: a.actor.hp, pending: sceneData(s).pending.length, atCreation, oldNote: [...messages.values()].some((m) => /from an older version/.test(m.content ?? "")) };
    }
    Math.random = random;
}
{
    const { onTurnStart, onTurnEnd } = await get("ticks");
    let pushes = 0;
    game.modules.set("pf2e-resolution-core", { active: true, api: { forcedMovement: { forcedMove: async () => { pushes++; return { moved: true }; } } } });
    const storm = scene({ wind: { level: "windstorm" } });
    storm.grid = { size: 100, distance: 5 };
    const flier = token(storm, "Flier");
    flier.movementAction = "fly"; flier.actor.system.movement = { speeds: { fly: { value: 20 } } }; flier._source = { x: 500, y: 200 }; flier.width = flier.height = 1;
    const turn = { id: "turn-together", token: flier }, combat = { round: 1 }, count = messages.size;
    await onTurnStart(turn, combat);
    const card = [...messages.values()].slice(count).find((m) => cardOf(m)?.wind);
    await onRollMessage({ author: globalThis.game.user, flags: { pf2e: { context: { type: "saving-throw", identifier: `${MODULE}:${card.id}:t0`, outcome: "criticalFailure" } } }, rolls: [{ total: 10 }] });
    await Promise.all([applyCard(card), onTurnEnd(turn, combat)]);
    await onTurnEnd(turn, combat);
    out.windTogether = pushes;
}
{
    const { onBreathMessage } = await get("breath");
    const storm = scene({ wind: { level: "windstorm" } }), att = token(storm, "Archer"), tar = token(storm, "Diver");
    const effect = doc({ flags: { [MODULE]: { air: true } }, system: { badge: { value: 4 } } });
    tar.actor.itemTypes.effect.push(effect);
    const attack = { actor: att.actor, token: att, whisper: [], flags: { pf2e: { context: { type: "attack-roll", outcome: "criticalSuccess", options: ["item:ranged"], target: { token: tar.uuid, actor: tar.actor.uuid } } } } };
    const create = ChatMessage.create, warn = console.warn;
    ChatMessage.create = async () => { throw Error("post"); };
    console.warn = () => {};
    await Promise.allSettled([onAttackMessage(attack), onBreathMessage(attack)]);
    ChatMessage.create = create; console.warn = warn;
    out.airChatFailed = effect.system.badge.value;
}
console.log(JSON.stringify(out));
