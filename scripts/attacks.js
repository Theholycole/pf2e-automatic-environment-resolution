// Attacks in the weather (after PF2e's attack roll, on the active GM's client): the flat check against a target the weather conceals or
// hides from the attacker (the core's src/environment/weather.js flatCheckFor), rolled and posted; a physical ranged attack in a windstorm, or a bludgeoning
// or slashing one underwater, that can't hit. PF2e's own roll stands; the card says what the weather made of it.

import { MODULE_ID, creatureOf, distanceBetween, escapeHTML, isActiveGM, sceneState } from "./foundry.js";
import { effectiveWeather, flatCheckFor, rangedInWind } from "../../pf2e-resolution-core/src/environment/weather.js";

const ATTACKS = new Set(["attack-roll", "spell-attack-roll"]);
const gmIds = () => game.users.filter((user) => user.isGM).map((user) => user.id);
// Who may see a line about this message and these tokens: [] for everyone, else the user ids.
// (A creature the GM has hidden comes first: the GMs' only, whoever the source was whispered to.)
export function sourceAudience(message, tokens = []) {
    if (message?.blind || tokens.some((token) => (token?.document ?? token)?.hidden)) return gmIds();
    if (message?.whisper?.length) return [...new Set([...message.whisper, ...gmIds()])];
    return [];
}

// What the weather made of an attack, worked out once ({ missed }): its card here, and whether a critical hit costs its target air
// (scripts/breath.js asks). Shared by every copy of the script in a page. Suite review 12-20.
const VERDICTS = (globalThis[Symbol.for(`${MODULE_ID}.attackVerdicts`)] ??= new WeakMap());
export const attackVerdict = (message) => (message && VERDICTS.get(message)) ?? Promise.resolve({ missed: false });

export function onAttackMessage(message) {
    const verdict = resolveAttack(message);
    if (message && typeof message === "object") VERDICTS.set(message, verdict.catch(() => ({ missed: false })));
    return verdict.then(() => undefined);
}

async function resolveAttack(message) {
    const none = { missed: false };
    if (!isActiveGM()) return none;
    const context = message.flags?.pf2e?.context;
    if (!ATTACKS.has(context?.type) || !context.target?.token) return none;
    const attacker = message.token ?? (context.origin?.token ? await fromUuid(context.origin.token) : null);
    const target = await fromUuid(context.target.token).catch(() => null);
    const scene = attacker?.parent ?? target?.parent;
    if (!attacker || !target || !scene) return none;
    const state = sceneState(scene);
    const weather = effectiveWeather(state);
    const options = new Set(context.options ?? []);
    const domains = new Set(context.domains ?? []);
    const lines = [];
    // (Suite review 12-20: as private as its source — a GM's whispered or blind roll —, and the GMs' when either creature is hidden by the GM.)
    const whisper = sourceAudience(message, [attacker, target]);
    const ranged = domains.has("ranged-strike-attack-roll") || (context.type === "attack-roll" && options.has("item:ranged"));
    const physical = context.type === "attack-roll" && !options.has("item:trait:impulse");

    let autoMiss = false;
    let weatherMiss = false;
    if (ranged && physical && !rangedInWind(state).possible) autoMiss = lines.push(`<p><strong>${escapeHTML(rangedInWind(state).label)}</strong>: physical ranged attacks are impossible. The attack misses.</p>`);
    else if (ranged && physical && weather.underwater && !options.has("item:rune:property:underwater") && ["bludgeoning", "slashing"].some((type) => options.has(`item:damage:type:${type}`))) autoMiss = lines.push("<p><strong>Underwater</strong>: a ranged bludgeoning or slashing attack misses.</p>");
    else {
        // (A target PF2e's concealed condition already marks: the spell module rolls a spell's flat check; a Strike's is rolled here. Its
        // weather's own concealment past a distance: rolled here for both.)
        const concealedByWeather = (target.actor?.itemTypes?.condition ?? []).some((condition) => condition.slug === "concealed" && condition.flags?.pf2e?.grantedBy && target.actor.items.get(condition.flags.pf2e.grantedBy.id)?.flags?.[MODULE_ID]?.weather);
        // (The Strike's weapon: one that ignores some of the weather's concealment — Wintershot.)
        const check = flatCheckFor(state, { attacker: creatureOf(attacker), target: creatureOf(target), distance: distanceBetween(attacker, target), weapon: message.item?.id ?? null });
        const strike = context.type === "attack-roll";
        // (A miss needs no flat check.)
        const missed = ["failure", "criticalFailure"].includes(context.outcome);
        if (check && !missed && (strike || !concealedByWeather || check.dc === 11)) {
            const result = await flatCheckLine(check, attacker, whisper);
            lines.push(result.line);
            weatherMiss = !result.hit;
        }
    }
    const verdict = { missed: Boolean(autoMiss || weatherMiss) };
    if (!lines.length) return verdict;
    // (The card is only telling: it failing doesn't change what the weather made of the attack.)
    await ChatMessage.create({
        content: `<div class="pf2e-env-card"><header><strong>Weather</strong>: ${escapeHTML(attacker.name)} → ${escapeHTML(target.name)}</header>${lines.join("")}</div>`,
        speaker: { alias: "Environment" },
        ...(whisper.length ? { whisper, ...(message.blind ? { blind: true } : {}) } : {}),
        flags: { [MODULE_ID]: { attack: message.id } }
    }).catch((error) => console.warn(`${MODULE_ID} | the weather's line on an attack:`, error));
    return verdict;
}

async function flatCheckLine(check, attacker, whisper = []) {
    const roll = await new Roll("1d20").evaluate();
    if (game.dice3d) await game.dice3d.showForRoll(roll, game.user, true, whisper.length ? whisper : null).catch(() => null);
    const hit = roll.total >= check.dc;
    return { hit, line: `<p>${escapeHTML(check.why)}: flat check DC ${check.dc} — <strong>${roll.total}</strong>. ${hit ? "It can target the creature." : `${escapeHTML(attacker.name)}'s attack misses (the flat check failed).`}</p>` };
}
