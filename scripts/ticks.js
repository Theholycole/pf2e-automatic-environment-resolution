// The weather as time passes (the active GM's client). In a fight: at the start of each turn, the damage that comes each round (a heavy
// sandstorm, a wildfire's heat) and a flier's Maneuver in Flight in the wind; at the end of each turn, its air, the current's push, and a
// flier that found no footing in the wind blown away (a creature on the ground the wind troubles rolls Athletics as it first moves in a
// round: scripts/wind.js). On the world clock (PF2e and Foundry advance it 6 seconds a round): temperature, hot ash, burial, lightning,
// travel fatigue — the user's choice, 2026-10-25.

import { FLAG, MODULE_ID, creatureOf, escapeHTML, isActiveGM, isCreature, livingTokens, noteToGM, sceneData, sceneState } from "./foundry.js";
import { clockDamage, fatigueHours, lightningChances, turnStartDamage } from "../../pf2e-resolution-core/src/environment/ticks.js";
import { categoryDice, levelOf } from "../../pf2e-resolution-core/src/environment/catalog.js";
import { effectiveWeather, ignoresWeather } from "../../pf2e-resolution-core/src/environment/weather.js";
import { disasterCard } from "../../pf2e-resolution-core/src/environment/disasters.js";
import { applyCard, cardOf, cardRecipients, trustedCard, changeCard, hitTokens, postCard, postDelivery, rollCardDamage } from "./cards.js";
import { syncToken } from "./sync.js";
import { breathTurnEnd } from "./breath.js";
import { pushToken } from "./movement.js";
import { burialHits } from "./burial.js";


// PF2e's pf2e.startTurn and pf2e.endTurn (Foundry 14's combatTurnChange gives the new turn as the old one too), one at a time.
// (The round a turn ends in: the one PF2e noted as it started, flags.pf2e.roundOfLastTurn.)
let queue = Promise.resolve();
const serially = (run) => (queue = queue.then(() => safely(run)));
export function onTurnStart(combatant, encounter) {
    if (isActiveGM()) return serially(() => turnStart(encounter, combatant, encounter?.round ?? 0));
}
export function onTurnEnd(combatant, encounter) {
    if (isActiveGM()) return serially(() => turnEnd(encounter, combatant, combatant?.flags?.pf2e?.roundOfLastTurn ?? encounter?.round ?? 0));
}

async function safely(run) {
    try {
        await run();
    } catch (error) {
        console.error(`${MODULE_ID} |`, error);
    }
}

async function turnStart(combat, combatant, round) {
    const token = combatant.token;
    const scene = token?.parent;
    if (!isCreature(token?.actor) || !scene || combatant.defeated) return;
    const state = sceneState(scene);
    await syncToken(token, state);
    const creature = creatureOf(token, scene);
    for (const hit of turnStartDamage(state, creature)) await hitTokens([token], { formula: categoryDice(hit.category), type: hit.type, label: hit.label });

    const weather = effectiveWeather(state);
    const wind = weather.wind ? levelOf("wind", weather.wind.level) : null;
    if (!wind || creature.sheltered) return;
    if (wind.flightDC && creature.flying && !ignoresWeather(creature, "wind-movement")) {
        await postCard({
            key: "wind-flight",
            title: `${wind.label}: Maneuver in Flight`,
            check: { statistic: "acrobatics", dc: weather.wind.flightDC, basic: false },
            damage: [],
            // (A critical failure blown at once, by the GM's Apply; a failure at the turn's end — scripts/ticks.js turnEnd.)
            degrees: { criticalSuccess: {}, success: {}, failure: {}, criticalFailure: { pushed: { feet: weather.wind.blownFeet, direction: weather.wind.direction } } },
            wind: { combatantId: combatant.id, round, feet: weather.wind.blownFeet, direction: weather.wind.direction },
            notes: [`It must succeed at a Maneuver in Flight this turn, or be blown ${weather.wind.blownFeet} feet ${weather.wind.direction} at its end (at once on a critical failure). Flying is ${wind.flying === 3 ? "greater " : ""}difficult terrain.`]
        }, [token]);
    }
    // (On the ground: the wind's Athletics when it first moves in a round — scripts/wind.js.)
}

async function turnEnd(combat, combatant, round) {
    const token = combatant.token;
    const scene = token?.parent;
    if (!isCreature(token?.actor) || !scene) return;
    await breathTurnEnd(token);
    const state = sceneState(scene);
    const weather = effectiveWeather(state);
    const creature = creatureOf(token, scene);
    if (weather.current && !creature.flying) await pushToken(token, weather.current.feet, weather.current.direction);
    // (The wind's card for this turn, still aloft: blown once — a failure now, a critical failure now unless the GM's Apply blew it already.
    // No roll on it: not blown, the GM told. Suite review 12-20.)
    const card = game.messages.contents.findLast((message) => trustedCard(message)?.wind?.combatantId === combatant.id && cardOf(message).wind.round === round);
    const wind = cardOf(card);
    const row = wind?.targets[0];
    if (!wind || wind.wind.blown || !row || !creature.flying || ignoresWeather(creature, "wind-movement")) return;
    if (!row.degree) {
        await noteToGM(`<p>${escapeHTML(token.name)} rolled no Maneuver in Flight this turn, so the wind hasn't moved it; blow it ${wind.wind.feet} feet ${wind.wind.direction} by hand if it failed.</p>`, { title: "Wind" });
        return;
    }
    const blow = row.degree === "failure" || (row.degree === "criticalFailure" && !row.applied);
    if (!blow) return;
    // (Looked at again inside the card's queue, after any Apply running: blown, closed, claimed or a critical failure Apply already did —
    // nothing. A claim is never erased.)
    const claimed = await changeCard(card, (state) => {
        const now = state.targets[0];
        if (state.wind?.blown || !now || now.gone || now.claim) return null;
        if (!(now.degree === "failure" || (now.degree === "criticalFailure" && !now.applied))) return null;
        return { ...state, wind: { ...state.wind, blown: true }, targets: state.targets.map((target, index) => (index === 0 ? { ...target, applied: true } : target)) };
    });
    if (!claimed) return;
    const moved = await pushToken(token, wind.wind.feet, wind.wind.direction);
    await noteToGM(`<p>${escapeHTML(token.name)} ${moved ? `is blown ${wind.wind.feet} feet ${wind.wind.direction}` : `would be blown ${wind.wind.feet} feet ${wind.wind.direction}, but something stops it`}.</p>`, { title: "Wind" });
}

// The world clock moved: each scene in play (the active one, the fight's) with weather or a buried creature ticks from where it last did.
export async function onWorldTime(worldTime) {
    if (!isActiveGM()) return;
    const scenes = new Set([game.scenes.active, game.combat?.scene].filter(Boolean));
    for (const scene of scenes) await tickScene(scene, worldTime);
}

// (Nothing set on a scene and no one buried there: nothing to do, and nothing written to it.)
const quiet = (scene) => !scene.getFlag(MODULE_ID, FLAG) && ![...scene.tokens].some((token) => (token.actor?.itemTypes?.effect ?? []).some((effect) => effect.flags?.[MODULE_ID]?.buried));

// (One tick at a time for each scene, each reading the clock fresh: two world-time updates at once count an interval once. Suite review
// 12-20. Shared by every copy of the script in a page.)
const SCENE_TICKS = (globalThis[Symbol.for(`${MODULE_ID}.sceneTicks`)] ??= new Map());
export function tickScene(scene, now) {
    const key = scene?.uuid ?? scene?.id;
    const next = (SCENE_TICKS.get(key) ?? Promise.resolve()).then(() => safely(() => tickSceneNow(scene, now)));
    SCENE_TICKS.set(key, next);
    return next;
}

// What the clock brought is worked out — its damage rolled, its creatures bound by token and actor, split into the public card and the
// GMs' — and written with the clock in one update as the scene's pending deliveries. Each card goes out under a delivery id, recorded on
// the scene once it's out; one already out (found by that id) isn't posted again, one that failed goes out at the next tick. Applying is
// done once all its cards are out (applying twice does nothing more), then the delivery leaves the list. A jump longer than the GM's
// setting ("askAfter") leaves every card — lightning's too — for the GM to apply. Suite review 12-20.
async function tickSceneNow(scene, now) {
    if (quiet(scene)) return;
    const data = sceneData(scene);
    const from = data.clock ?? now;
    if (now > from) {
        const pending = [...data.pending, ...(await dueDeliveries(scene, data, from, now))];
        await scene.setFlag(MODULE_ID, FLAG, { ...data, clock: now, pending });
        if (sceneData(scene).clock !== now) return;
    }
    await postPending(scene);
    if (now > from) await travelFatigue(scene, sceneState(scene), now);
}

async function dueDeliveries(scene, data, from, now) {
    const state = sceneState(scene);
    const long = now - from > Number(game.settings.get(MODULE_ID, "askAfter") || 3600);
    const notes = long ? [`${Math.round((now - from) / 60)} minutes passed at once: the GM applies it.`] : [];
    // (Hits of a kind grouped: one card each, its damage rolled once for all the creatures it hits — each hit its own roll and its own
    // application, so a resistance counts against every one.)
    const groups = new Map();
    const add = (key, hit, token) => {
        if (!groups.has(key)) groups.set(key, { ...hit, tokens: [] });
        groups.get(key).tokens.push(token);
    };
    const due = [];
    const deliver = async (card, tokens, apply) => {
        const { shown, secret } = cardRecipients(tokens);
        const bind = (list) => list.map((token) => ({ tokenUuid: (token.document ?? token).uuid, actorUuid: token.actor.uuid }));
        const parts = [...(shown.length ? [{ key: "public", recipients: bind(shown), messageId: null }] : []), ...(secret.length ? [{ key: "secret", recipients: bind(secret), messageId: null }] : [])];
        // (Its id: the scene, the clock and its place in this tick — the same for no other delivery.)
        if (parts.length) due.push({ id: `${scene.uuid ?? scene.id}@${now}#${due.length}`, card: { ...card, effectUse: foundry.utils.randomID() }, rolled: await rollCardDamage(card), apply, parts });
    };
    const strikes = [];
    for (const token of livingTokens(scene)) {
        const creature = creatureOf(token, scene);
        for (const hit of clockDamage(state, creature, { from, to: now, since: data.since })) add(`${hit.label}|${hit.category}|${hit.type}|${hit.count}`, hit, token);
        for (const chance of lightningChances(state, creature, { from, to: now, since: data.since })) {
            let count = 0;
            for (let minute = 0; minute < chance.count; minute++) if (Math.floor(Math.random() * chance.chance) === 0) count++;
            if (count) strikes.push({ token, chance, count });
        }
    }
    for (const { token, hits } of burialHits(scene, from, now)) for (const hit of hits) add(`${hit.label}|${hit.category}|${hit.type}|${hit.count}|${token.id}`, hit, token);
    for (const group of groups.values()) await deliver({
        key: "clock",
        title: `${group.label}${group.count > 1 ? ` (${group.count} times)` : ""}`,
        check: null,
        damage: repeat([{ formula: categoryDice(group.category), type: group.type }], group.count),
        perHit: group.count > 1,
        automatic: { damage: 1 },
        notes
    }, group.tokens, !long);
    // (Lightning: with a save, each strike a card of its own, its own save; without, the strikes one card, each hit applied on its own.
    // The title names no creature — the scene's flags hold it until it's out.)
    for (const { token, chance, count } of strikes) {
        const card = disasterCard("lightning", { category: chance.category, ...(chance.dc ? { save: true, dc: chance.dc } : {}) });
        if (card.check) for (let strike = 1; strike <= count; strike++) await deliver({ ...card, title: `${chance.label}: lightning strikes${count > 1 ? ` (${strike} of ${count})` : ""}`, notes: [...(card.notes ?? []), ...notes] }, [token], false);
        else await deliver({ ...card, title: `${chance.label}: lightning strikes${count > 1 ? ` (${count} times)` : ""}`, damage: repeat(card.damage, count), perHit: count > 1, notes: [...(card.notes ?? []), ...notes] }, [token], !long);
    }
    return due;
}
const repeat = (parts, times) => Array.from({ length: Math.max(1, times) }, () => parts).flat();

const deliveryKey = (entry, part) => `${entry.id}:${part.key}`;
// (Astra's 12-22 recheck 6: only a GM-posted card with the tag — a player's message carrying it is no delivery.)
const findDelivery = (key) => [...(game.messages?.values?.() ?? game.messages?.contents ?? [])].find((message) => message?.flags?.[MODULE_ID]?.delivery === key && trustedCard(message)) ?? null;

// (A delivery's part recorded as out — or as having no one left to go to: "none".)
async function recordPart(scene, id, key, messageId) {
    const pending = sceneData(scene).pending.map((entry) => (entry.id === id ? { ...entry, parts: entry.parts.map((part) => (part.key === key ? { ...part, messageId } : part)) } : entry));
    await scene.setFlag(MODULE_ID, FLAG, { ...sceneData(scene), pending });
    return sceneData(scene).pending.find((entry) => entry.id === id)?.parts.find((part) => part.key === key)?.messageId === messageId;
}

// (A pending card written before deliveries had parts — 4113169's: not guessed at, taken off the list and left to the GM, once.)
async function quarantineOld(scene) {
    const pending = sceneData(scene).pending;
    const old = pending.filter((entry) => !Array.isArray(entry?.parts) || !entry.id);
    if (!old.length) return;
    await scene.setFlag(MODULE_ID, FLAG, { ...sceneData(scene), pending: pending.filter((entry) => !old.includes(entry)) });
    await noteToGM(`<p>The weather's clock had ${old.length === 1 ? "a card" : `${old.length} cards`} from an older version waiting: ${old.map((entry) => escapeHTML(entry?.card?.title ?? "a card")).join(", ")}. It wasn't posted — apply it by hand if it's still due.</p>`, { title: "Weather" }).catch(() => null);
}

async function postPending(scene) {
    await quarantineOld(scene);
    for (const { id } of [...sceneData(scene).pending]) {
        let entry = sceneData(scene).pending.find((other) => other.id === id);
        if (!entry) continue;
        for (const part of entry.parts) {
            // (A part recorded on a message that isn't a GM's card — an older version's pick of a player's tagged message —: posted again.)
            const recorded = part.messageId && part.messageId !== "none" ? game.messages.get(part.messageId) : null;
            if (part.messageId && !(recorded && !trustedCard(recorded))) continue;
            let message = findDelivery(deliveryKey(entry, part));
            if (!message) {
                // (Each creature as it was when the clock brought it: a token now carrying another creature, or gone, left out — the GMs told.)
                const tokens = [];
                const stale = [];
                // (A lookup that fails isn't a creature gone: the part waits for the next tick.)
                for (const recipient of part.recipients) {
                    let token;
                    try {
                        token = await fromUuid(recipient.tokenUuid);
                    } catch (error) {
                        console.warn(`${MODULE_ID} | ${entry.card.title}: a creature couldn't be looked up; it goes out at the next tick.`, error);
                        return;
                    }
                    if (token?.actor && token.actor.uuid === recipient.actorUuid) tokens.push(token.object ?? token);
                    else stale.push(token?.name ?? "a creature no longer there");
                }
                if (stale.length) await noteToGM(`<p>${escapeHTML(entry.card.title)}: not for ${stale.map(escapeHTML).join(", ")} — gone or another creature since it came due.</p>`, { title: entry.card.title }).catch(() => null);
                if (tokens.length) {
                    try {
                        // (A creature the GM has hidden since it came due: that whole card the GMs'.)
                        const secret = part.key === "secret" || tokens.some((token) => Boolean((token.document ?? token).hidden));
                        message = await postDelivery(entry.card, tokens, entry.rolled, { secret, delivery: deliveryKey(entry, part) });
                    } catch (error) {
                        console.warn(`${MODULE_ID} | ${entry.card.title} couldn't be posted; it goes out at the next tick.`, error);
                        return;
                    }
                    if (!message) return;
                }
            }
            if (!(await recordPart(scene, id, part.key, message?.id ?? "none"))) return;
        }
        entry = sceneData(scene).pending.find((other) => other.id === id);
        if (entry.apply) for (const part of entry.parts) {
            const message = part.messageId === "none" ? null : game.messages.get(part.messageId);
            if (message && trustedCard(message)) await applyCard(message);
        }
        await scene.setFlag(MODULE_ID, FLAG, { ...sceneData(scene), pending: sceneData(scene).pending.filter((other) => other.id !== id) });
        if (sceneData(scene).pending.some((other) => other.id === id)) return;
    }
}

// On a journey, fatigued after the hours the weather allows (the PCs — characters, however they're owned; once each journey).
async function travelFatigue(scene, state, now) {
    if (!state.travel?.on) return;
    const data = sceneData(scene);
    // (Astra's 12-22 recheck 8: 4113169 kept token ids; each read as its token's actor now, so a PC already fatigued on this journey
    // isn't again.)
    const tokenOf = (id) => scene.tokens?.get?.(id) ?? [...(scene.tokens ?? [])].find((token) => token?.id === id) ?? null;
    const done = new Set((data.fatigued ?? []).map((id) => tokenOf(id)?.actor?.uuid ?? id));
    const hours = (now - state.travel.since) / 3600;
    const fresh = [];
    for (const token of livingTokens(scene)) {
        // (By its actor — a linked PC's new token is still the same PC; unlinked copies each their own. Suite review 12-20.)
        if (token.actor.type !== "character" || done.has(token.actor.uuid)) continue;
        if (hours < fatigueHours(state, creatureOf(token, scene))) continue;
        await token.actor.increaseCondition?.("fatigued");
        fresh.push(token);
        done.add(token.actor.uuid);
    }
    if (!fresh.length) return;
    await scene.setFlag(MODULE_ID, FLAG, { ...sceneData(scene), fatigued: [...done] });
    await noteToGM(`<p>Fatigued from travel: ${fresh.map((token) => escapeHTML(token.name)).join(", ")}.</p>`, { title: "Travel" });
}
