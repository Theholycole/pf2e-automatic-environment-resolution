// The weather on the creatures: each token's Effect (the core's src/environment/weather.js creatureEffect), kept in step with the scene's toggles; PF2e's
// Remaining Air for those who must hold their breath; and the scene-wide region for what the weather does to movement (wind on fliers)
// and the environment types it adds (aquatic underwater). Run on the active GM's client.

import { MODULE_ID, creatureOf, isActiveGM, isCreature, sceneState } from "./foundry.js";
import { REMAINING_AIR, breathlessIn, creatureEffect, effectiveWeather, sceneMovementCosts } from "../../pf2e-resolution-core/src/environment/weather.js";

const ICON = "icons/magic/air/wind-weather-sailing-ship.webp";
const AIR_FLAG = "air";
const WEATHER_FLAG = "weather";
const REGION_FLAG = "weatherRegion";

const ours = (actor, flag) => (actor?.itemTypes?.effect ?? []).filter((effect) => effect.flags?.[MODULE_ID]?.[flag]);

function effectData(effect, sceneId, sceneUuid = null) {
    const signature = JSON.stringify([effect.name, effect.rules, effect.summary]);
    return {
        name: effect.name,
        type: "effect",
        img: ICON,
        system: {
            slug: "environment-weather",
            duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
            rules: effect.rules,
            description: { value: `<ul>${effect.summary.map((line) => `<li>${foundry.utils.escapeHTML?.(line) ?? line}</li>`).join("")}</ul>` }
        },
        flags: { [MODULE_ID]: { [WEATHER_FLAG]: true, scene: sceneId, sceneUuid, signature } }
    };
}

// (One change at a time for each creature, and for each scene's region: a canvas redraw — a new weather look — syncs the scene again while
// the change that caused it is still syncing, and both would delete the same Effects.)
const chains = new Map();
function inTurn(key, task) {
    const next = (chains.get(key) ?? Promise.resolve()).then(task);
    chains.set(key, next.catch(() => {}));
    return next;
}

// A linked actor's weather is one token's: its token in the fight's scene, else in the active scene, else the one whose scene gave it the
// weather it has (while that token is still there), else this one. A scene the GM only looks at changes nothing. Suite review 12-20.
const sameActor = (token, actor) => (token?.actorLink ?? false) && (token.actor === actor || (token.actorId && token.actorId === actor?.id && !token.actor?.isToken));
export async function governingToken(token) {
    const doc = token?.document ?? token;
    const actor = token?.actor;
    if (!doc?.actorLink || !actor) return token;
    const tokensOn = (scene) => [...(scene?.tokens ?? [])].filter((other) => sameActor(other, actor));
    for (const scene of [game.combat?.scene, game.scenes?.active].filter(Boolean)) {
        const found = tokensOn(scene);
        if (found.length) return found.find((other) => other.uuid === doc.uuid) ?? found[0];
    }
    const held = ours(actor, WEATHER_FLAG)[0] ?? ours(actor, AIR_FLAG)[0];
    const sceneUuid = held?.flags?.[MODULE_ID]?.sceneUuid;
    if (sceneUuid && sceneUuid !== doc.parent?.uuid) {
        const found = tokensOn(await fromUuid(sceneUuid).catch(() => null));
        if (found.length) return found[0];
    }
    return token;
}

// One token's weather Effect: made, remade when it changed, removed when the weather does nothing to it (for a linked actor, from the
// token whose weather it is).
export function syncToken(token, state = null) {
    const actor = token?.actor;
    if (!isCreature(actor) || !isActiveGM()) return Promise.resolve();
    return inTurn(actor.uuid, async () => {
        const governing = await governingToken(token);
        const own = (governing?.document ?? governing)?.uuid === (token.document ?? token).uuid && governing?.parent === token.parent;
        return syncTokenNow(own ? token : governing, own ? state ?? sceneState(token.parent) : sceneState(governing.parent));
    });
}

async function syncTokenNow(token, state) {
    const actor = token.actor;
    const creature = creatureOf(token);
    const effect = creatureEffect(state, creature);
    const held = ours(actor, WEATHER_FLAG);
    const data = effect ? effectData(effect, token.parent?.id, token.parent?.uuid ?? null) : null;
    if (data && held.length === 1 && held[0].flags[MODULE_ID].signature === data.flags[MODULE_ID].signature) {
        await syncAir(token, state, creature);
        return;
    }
    if (held.length) await actor.deleteEmbeddedDocuments("Item", held.map((item) => item.id));
    if (data) await actor.createEmbeddedDocuments("Item", [data]);
    await syncAir(token, state, creature);
}

// PF2e's Effect: Remaining Air while it must hold its breath (its counter the module's to lower, scripts/breath.js); gone once it can breathe.
async function syncAir(token, state, creature) {
    const actor = token.actor;
    const held = [...ours(actor, AIR_FLAG), ...(breathlessIn(state, creature).length ? [] : ours(actor, "suffocating"))];
    const breathless = breathlessIn(state, creature).length > 0;
    // (Out of air already: the Suffocating Effect stands in for it, scripts/breath.js.)
    if (breathless && !held.length && !ours(actor, "suffocating").length) {
        const source = (await fromUuid(REMAINING_AIR).catch(() => null))?.toObject?.();
        if (!source) return;
        source.flags = { ...(source.flags ?? {}), [MODULE_ID]: { [AIR_FLAG]: true, sceneUuid: token.parent?.uuid ?? null } };
        await actor.createEmbeddedDocuments("Item", [source]);
    } else if (!breathless && held.length) await actor.deleteEmbeddedDocuments("Item", held.map((item) => item.id));
}

// Every token on the scene, and its region.
export async function syncScene(scene) {
    if (!scene || !isActiveGM()) return;
    const state = sceneState(scene);
    for (const token of [...scene.tokens]) {
        try {
            await syncToken(token, state);
        } catch (error) {
            console.warn(`${MODULE_ID} | ${token.name}'s weather couldn't be set.`, error);
        }
    }
    await inTurn(`region:${scene.uuid}`, () => syncRegion(scene, sceneState(scene)));
}

// A linked actor leaving the scene keeps none of its weather.
export async function clearActor(actor) {
    if (!actor || !isActiveGM()) return;
    const held = [...ours(actor, WEATHER_FLAG), ...ours(actor, AIR_FLAG), ...ours(actor, "suffocating")];
    if (held.length) await actor.deleteEmbeddedDocuments("Item", held.map((item) => item.id));
}

// The scene-wide region: PF2e's movement costs (strong wind on fliers) and environment types (aquatic underwater).
async function syncRegion(scene, state) {
    const costs = sceneMovementCosts(state);
    const weather = effectiveWeather(state);
    const environment = weather.underwater ? ["aquatic"] : [];
    const behaviors = [
        ...(Object.keys(costs).length ? [{ type: "modifyMovementCost", name: "Weather: movement", system: { difficulties: costs } }] : []),
        ...(environment.length ? [{ type: "environment", name: "Weather: environment", system: { environmentTypes: environment, mode: "add" } }] : [])
    ];
    const existing = [...scene.regions].filter((region) => region.flags?.[MODULE_ID]?.[REGION_FLAG]);
    const signature = JSON.stringify(behaviors);
    if (existing.length === 1 && existing[0].flags[MODULE_ID].signature === signature) return;
    if (existing.length) await scene.deleteEmbeddedDocuments("Region", existing.map((region) => region.id));
    if (!behaviors.length) return;
    const { width, height } = scene.dimensions ?? { width: scene.width, height: scene.height };
    await scene.createEmbeddedDocuments("Region", [{
        name: "Environment: weather",
        color: "#6f8fa8",
        shapes: [{ type: "rectangle", x: 0, y: 0, width, height }],
        visibility: 0,
        behaviors,
        flags: { [MODULE_ID]: { [REGION_FLAG]: true, signature } }
    }]);
}
