// Foundry and PF2e glue: the module's ids, the scene's environment state, a creature as the rules see it (the core's src/environment/weather.js), and
// damage rolled and applied through PF2e.

import { normalizeState } from "../../pf2e-resolution-core/src/environment/weather.js";
import { WEATHER } from "../../pf2e-resolution-core/src/environment/catalog.js";

export const MODULE_ID = "pf2e-automatic-environment-resolution";
export const FLAG = "environment";

export const isActiveGM = () => game.users.activeGM?.isSelf ?? game.user.isGM;
export const escapeHTML = (text) => String(text ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

// The scene's environment: { state (the GM's toggles, raw), since: { toggle: worldTime it started }, clock (the world time last ticked),
// sheltered: [token ids], fatigued: [token ids fatigued this journey], pending: [the clock's cards not yet posted] }.
export function sceneData(scene) {
    const data = scene?.getFlag?.(MODULE_ID, FLAG) ?? {};
    return { state: data.state ?? {}, since: data.since ?? {}, clock: Number.isFinite(data.clock) ? data.clock : null, sheltered: data.sheltered ?? [], fatigued: data.fatigued ?? [], pending: data.pending ?? [] };
}
export const sceneState = (scene) => normalizeState(sceneData(scene).state);

// Every key a toggle can hold: written out, null where the GM left it empty, so Foundry's merge of the flag drops what the GM took away.
const TOGGLE_KEYS = ["level", "kind", "beyond", "hiddenBeyond", "direction", "flightDC", "groundDC", "blownFeet", "feet", "chance", "dc", "unbreathable", "heat", "harm"];
const SINCE_KEYS = ["temperature", "ash", "thunderstorm", "smoke", "sandstorm"];
export function fullState(raw = {}) {
    const state = { temperature: raw.temperature ?? "normal", travel: raw.travel?.on ? { on: true, since: Number(raw.travel.since) || 0 } : null };
    for (const toggle of Object.keys(WEATHER)) state[toggle] = raw[toggle]?.level ? Object.fromEntries(TOGGLE_KEYS.map((key) => [key, raw[toggle][key] ?? null])) : null;
    return state;
}

// The GM's new toggles: what started now gets its start time (temperature, ash and storms count their intervals from it).
export async function setSceneState(scene, raw) {
    const before = sceneData(scene);
    const state = fullState(raw);
    const next = normalizeState(state);
    const now = game.time.worldTime;
    const since = {};
    for (const key of SINCE_KEYS) {
        const on = key === "temperature" ? next.temperature !== "normal" : Boolean(next[key]);
        since[key] = on ? before.since[key] ?? now : null;
    }
    // (The clock from now: the module ticks it as the world's moves, so nothing is lost; an old one would count weather that wasn't there.)
    // (Travel fatigue's ledger — each PC once a journey — kept for the same journey, cleared for a new one or none. Suite review 12-20.)
    const journey = state.travel?.on && before.state.travel?.on && Number(before.state.travel.since) === state.travel.since;
    const written = await scene.setFlag(MODULE_ID, FLAG, { ...before, state, since, clock: now, fatigued: journey ? before.fatigued : [] });
    // (An explicit weather edit: the module's look may take over again from one the GM picked by hand — scripts/visuals.js.)
    await scene.update({ [`flags.${MODULE_ID}.visuals.resume`]: true });
    return written;
}

export async function setSheltered(scene, tokenIds) {
    return scene.setFlag(MODULE_ID, FLAG, { ...sceneData(scene), sheltered: [...new Set(tokenIds)] });
}

// Its Speeds (PF2e 8.6: system.movement.speeds; attributes.speed.otherSpeeds before).
export function speedOf(actor, type) {
    const moved = Number(actor?.system?.movement?.speeds?.[type]?.value) || 0;
    if (moved > 0) return moved;
    const speeds = actor?.attributes?.speed?.otherSpeeds ?? actor?.system?.attributes?.speed?.otherSpeeds ?? [];
    const found = speeds.find((speed) => speed?.type === type && (Number(speed.total ?? speed.value) || 0) > 0);
    return found ? Number(found.total ?? found.value) : 0;
}

function sensesOf(actor) {
    const held = actor?.perception?.senses ?? actor?.system?.perception?.senses ?? [];
    const list = Array.isArray(held) ? held : typeof held.values === "function" ? [...held.values()] : Array.isArray(held.contents) ? held.contents : [];
    return list.map((sense) => (typeof sense === "string" ? { type: sense } : { type: sense?.type, acuity: sense?.acuity ?? null, range: Number.isFinite(Number(sense?.range)) ? Number(sense.range) : null })).filter((sense) => sense.type);
}

// (Its own abilities' names: Snow Vision, Water Breathing and the like are actions or features on NPCs, effects on PCs.)
const namesOf = (actor) => [...(actor?.items ?? [])].map((item) => String(item.name ?? "").toLowerCase());
const slugsOf = (actor) => [...(actor?.items ?? [])].map((item) => item.slug ?? item.system?.slug ?? "");
// (What it breathes by, from what's working on it now: its features, actions and feats, its unexpired Effects and conditions, its worn
// gear — not a spell it knows or a potion it carries. Suite review 12-20.)
const DORMANT = new Set(["spell", "spellcastingEntry", "consumable", "treasure", "backpack", "ammo"]);
const workingItems = (actor) => [...(actor?.items ?? [])].filter((item) => {
    if (DORMANT.has(item.type)) return false;
    if (item.type === "effect" || item.type === "condition") return !(item.isExpired ?? item.system?.expired);
    if (item.isOfType?.("physical") || ["equipment", "weapon", "armor", "shield"].includes(item.type)) return Boolean(item.isEquipped ?? item.system?.equipped?.inSlot) && item.isInvested !== false;
    return true;
});
export const BREATHING = /water breathing|water-breathing|amphibious/;
const breathesWaterBy = (actor) => workingItems(actor).some((item) => BREATHING.test(String(item.name ?? "").toLowerCase()) || BREATHING.test(item.slug ?? item.system?.slug ?? ""));

// (2026-10-25, with the item module's session, on the user's word to it: items that protect from the temperature.) Its protections, in
// the core's shape [{ counts: { felt key: the key it counts as }, fatigueHours?, source }]: from its Effects that haven't run out (a
// Cooling Elixir's, a Rime Jar's — flags[MODULE_ID].temperature), and from the item module's api for what it wears, invests or holds.
const ITEM_ID = "pf2e-automatic-item-resolution";
// (2026-10-31, with the feat module's session: its feats and heritages answer the same three asks, Climate Adaptation, Murksight, Cat Fall.)
const FEAT_ID = "pf2e-automatic-feat-resolution";
// What each of the item and feat modules' api[name](actor, ...args) gives, kept: the entries that pass keep.
function fromSuite(name, actor, args, keep, what) {
    const out = [];
    for (const id of [ITEM_ID, FEAT_ID]) {
        const api = game.modules.get(id)?.active ? game.modules.get(id)?.api : null;
        if (typeof api?.[name] !== "function") continue;
        try {
            const read = api[name](actor, ...args);
            if (Array.isArray(read)) out.push(...read.filter(keep));
        } catch (error) {
            console.warn(`${MODULE_ID} | ${id}'s ${what} for ${actor?.name}:`, error);
        }
    }
    return out;
}
export function protectionsOf(actor, { temperature = null } = {}) {
    const fromEffects = (actor?.itemTypes?.effect ?? []).filter((effect) => !(effect.isExpired ?? effect.system?.expired)).map((effect) => effect.flags?.[MODULE_ID]?.temperature).filter((entry) => entry?.counts);
    return [...fromEffects, ...fromSuite("temperatureProtections", actor, [temperature ? { temperature } : {}], (entry) => entry?.counts, "temperature protections")];
}

// (2026-10-26, with the item module's session.) What of the weather it ignores (the core's weather.js ignoresWeather): [{ ignores: [keys],
// source, weapon?, windUpTo? }], from its Effects that haven't run out with flags[MODULE_ID].weatherIgnores (Ixamè's Eye's minute) — not
// "weather", the module's own Effects' mark —, and from the item module's api.weatherIgnores(actor) for what it wears or wields (a Cape of
// the Open Sky, Wintershot).
export function weatherIgnoresOf(actor) {
    const fromEffects = (actor?.itemTypes?.effect ?? []).filter((effect) => !(effect.isExpired ?? effect.system?.expired)).map((effect) => effect.flags?.[MODULE_ID]?.weatherIgnores).filter((entry) => Array.isArray(entry?.ignores));
    return [...fromEffects, ...fromSuite("weatherIgnores", actor, [], (entry) => Array.isArray(entry?.ignores), "weather ignores")];
}

// (2026-10-25/26, with the item module's session.) What eases its falls: [{ shorter?: feet, noDamage?: true, landsOnFeet?: true, source }],
// from its Effects that haven't run out with flags[MODULE_ID].fall (a Tumbler's Belt's reaction, a Dragonaut's Wingsuit's minute), and from
// the item module's api.fallEases(actor) for what it wears or invests (Gliding Membranes, Soft-Landing).
// (2026-10-27: halved, a Parachute Mail deployed low — half the damage left, the core's easedFall.)
// (2026-10-29: nonlethal and landCheck, Impact Jelly's square — the core's easedFall.)
const eases = (entry) => entry && (entry.noDamage || entry.landsOnFeet || entry.halved || entry.nonlethal || entry.landCheck || Number(entry.shorter) > 0 || Number(entry.reduceBy) > 0);
export function fallEasesOf(actor) {
    const fromEffects = (actor?.itemTypes?.effect ?? []).filter((effect) => !(effect.isExpired ?? effect.system?.expired)).map((effect) => effect.flags?.[MODULE_ID]?.fall).filter(eases);
    return [...fromEffects, ...fromSuite("fallEases", actor, [], eases, "fall eases")];
}

// The creature as the rules see it.
export function creatureOf(token, scene = token?.parent) {
    const actor = token?.actor;
    if (!actor) return null;
    const traits = [...(actor.system?.traits?.value ?? [])];
    const names = namesOf(actor);
    const slugs = slugsOf(actor);
    const worn = (actor.itemTypes?.equipment ?? []).filter((item) => item.isEquipped ?? item.system?.equipped?.inSlot);
    return {
        name: token.name ?? actor.name,
        size: actor.size ?? actor.system?.traits?.size?.value ?? "med",
        traits,
        senses: sensesOf(actor),
        speeds: { fly: speedOf(actor, "fly"), swim: speedOf(actor, "swim"), burrow: speedOf(actor, "burrow"), climb: speedOf(actor, "climb") },
        // (Foundry 14: a flier's movement action is "fly" — a walker on an upper floor is high up but on its ground. Elevation only where
        // there's no movement action to read. Suite review 12-20.)
        flying: speedOf(actor, "fly") > 0 && (typeof (token.document ?? token).movementAction === "string" ? (token.document ?? token).movementAction === "fly" : Number((token.document ?? token).elevation) > 0),
        breathesWater: traits.includes("aquatic") || traits.includes("amphibious") || breathesWaterBy(actor),
        noBreath: names.some((name) => /doesn't need to breathe|does not breathe|no breath/.test(name)) || (traits.includes("construct") && !traits.includes("eidolon")) || traits.includes("undead"),
        snowVision: names.some((name) => /snow vision/.test(name)),
        gear: {
            coldWeather: worn.some((item) => (item.slug ?? item.system?.slug) === "clothing-cold-weather" || /cold-weather|winter clothing/i.test(item.name)),
            endurance: slugs.some((slug) => /environmental-endurance/.test(slug)) || names.some((name) => /environmental endurance/.test(name))
        },
        protections: protectionsOf(actor, { temperature: sceneState(scene).temperature }),
        weatherIgnores: weatherIgnoresOf(actor),
        sheltered: sceneData(scene).sheltered.includes(token.id),
        buriedAirless: (actor.itemTypes?.effect ?? []).some((effect) => effect.flags?.[MODULE_ID]?.buried?.airless)
    };
}

// The DamageRoll class PF2e registers.
export const damageRollClass = () => (CONFIG.Dice?.rolls ?? []).find((roll) => roll?.name === "DamageRoll");

// PF2e's damage message for a creature the GM has hidden (or a private card's): to the GMs. (Suite review 12-20.)
const PRIVATE = (globalThis[Symbol.for(`${MODULE_ID}.privateDamage`)] ??= new Set());
export async function privately(token, secret, task) {
    const doc = token?.document ?? token;
    const quiet = Boolean(secret || Boolean(doc?.hidden));
    if (!quiet || !doc?.id) return task();
    PRIVATE.add(doc.id);
    try {
        return await task();
    } finally {
        PRIVATE.delete(doc.id);
    }
}
export function onPreCreateMessage(message, data) {
    const tokenId = data?.speaker?.token ?? message?.speaker?.token;
    if (!tokenId || !PRIVATE.has(tokenId) || (data?.whisper ?? []).length) return;
    message.updateSource?.({ whisper: game.users.filter((user) => user.isGM).map((user) => user.id) });
}

// Damage of one type rolled and applied through PF2e (its resistances, weaknesses and immunities): the roll.
export async function dealDamage(token, formula, type, { label = "Environment", persistent = false, effectUse } = {}) {
    const actor = token?.actor;
    if (!actor || !formula) return null;
    const DamageRoll = damageRollClass();
    const roll = await new DamageRoll(`(${formula})[${persistent ? `persistent,${type}` : type}]`).evaluate();
    // (A creature the GM has hidden: its roll and PF2e's damage message the GMs' — suite review 12-20.)
    const hidden = Boolean((token.document ?? token)?.hidden);
    await roll.toMessage({ speaker: { alias: label }, flavor: `<strong>${escapeHTML(label)}</strong>: ${escapeHTML(token.name)}` }, hidden ? { rollMode: "gmroll" } : {});
    await privately(token, false, () => actor.applyDamage({ damage: roll, token: token.document ?? token, ...(effectUse ? { effectUse } : {}) }));
    return roll;
}

// A persistent damage condition on the creature: PF2e's own, from a persistent damage roll applied (as the ability module's cards give it).
export async function persistentDamage(actor, formula, type, token = null, effectUse = null) {
    const DamageRoll = damageRollClass();
    if (!actor || !DamageRoll || !formula) return;
    const roll = await new DamageRoll(`(${formula})[persistent,${type}]`).evaluate();
    await actor.applyDamage({ damage: roll, token: token?.document ?? token ?? undefined, ...(effectUse ? { effectUse } : {}) });
}

// (2026-10-29, the item module's Impact Jelly.) Nonlethal damage: PF2e's own applied, then, when it's what drops it to 0 Hit Points,
// knocked out instead of dying (Player Core): unconscious, and no dying, dead mark or defeat PF2e gave it. → true when knocked out.
export async function nonlethalDamage(actor, formula, token = null, effectUse = null) {
    const DamageRoll = damageRollClass();
    if (!actor || !DamageRoll || !formula) return false;
    const hp = () => Number(actor.hitPoints?.value ?? actor.system?.attributes?.hp?.value);
    const before = hp();
    const doc = token?.document ?? token ?? null;
    const defeated = Boolean(doc?.combatant?.isDefeated);
    const roll = await new DamageRoll(formula).evaluate();
    await actor.applyDamage({ damage: roll, token: doc ?? undefined, rollOptions: new Set(["nonlethal", "damage:trait:nonlethal"]), ...(effectUse ? { effectUse } : {}) });
    if (!(before > 0) || hp() > 0) return false;
    for (const condition of (actor.itemTypes?.condition ?? []).filter((entry) => entry.slug === "dying")) await condition.delete().catch(() => null);
    if (!defeated && doc?.combatant?.isDefeated) await doc.combatant.update({ defeated: false });
    if (actor.statuses?.has?.("dead")) await actor.toggleStatusEffect?.("dead", { active: false, overlay: true }).catch(() => null);
    if (!actor.hasCondition?.("unconscious")) await actor.increaseCondition?.("unconscious");
    return true;
}

// (2026-10-29, Impact Jelly.) A check to land standing after a fall that hurt: the creature's best of the statistics against the DC, PF2e's
// roll and message (on the GM's client — it has nothing to lose by it). → true on a success.
export async function landStanding(actor, check) {
    const best = (check?.statistics ?? []).map((slug) => actor?.getStatistic?.(slug)).filter(Boolean).reduce((most, statistic) => (!most || Number(statistic.mod) > Number(most.mod) ? statistic : most), null);
    if (!best || !Number.isFinite(Number(check.dc))) return false;
    const roll = await best.roll({ dc: { value: Number(check.dc), label: `${check.source ?? "Falling"}: land standing` }, skipDialog: true, extraRollOptions: ["environment", "environment:land-standing"] });
    return Number(roll?.degreeOfSuccess) >= 2;
}

// (2026-10-25: creatures only — PF2e's loot actors can't hold an Effect, and the weather has nothing for a trap.)
const CREATURES = new Set(["character", "npc", "familiar"]);
export const isCreature = (actor) => CREATURES.has(actor?.type);

// Creatures on a scene with hit points (the dead and defeated left out).
export function livingTokens(scene) {
    return [...(scene?.tokens ?? [])].filter((token) => isCreature(token.actor) && Number(token.actor.system?.attributes?.hp?.max) > 0 && !token.combatant?.defeated && !token.actor.isDead);
}

// The distance between two tokens, PF2e's way (feet).
export function distanceBetween(a, b) {
    const from = a?.object ?? a;
    const to = b?.object ?? b;
    if (typeof from?.distanceTo === "function" && to) return from.distanceTo(to);
    return Infinity;
}

// A whisper to the GMs.
export async function noteToGM(content, { title = "Environment" } = {}) {
    return ChatMessage.create({ content: `<div class="pf2e-env-card"><header><strong>${escapeHTML(title)}</strong></header>${content}</div>`, speaker: { alias: title }, whisper: game.users.filter((user) => user.isGM).map((user) => user.id) });
}
