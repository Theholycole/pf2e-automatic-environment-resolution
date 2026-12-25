// The module's cards: a disaster's (the core's src/environment/disasters.js) or a terrain check's, posted for the creatures the GM picked. Its damage is
// rolled once as it's posted; each creature rolls its own save or check from the card (its owner or the GM; the result comes back through
// PF2e's roll message, matched by its identifier); the GM's Apply does what each degree says. State in the message's flags.

import { MODULE_ID, dealDamage, escapeHTML, fallEasesOf, isActiveGM, landStanding, nonlethalDamage, noteToGM, persistentDamage, privately } from "./foundry.js";
export { onPreCreateMessage } from "./foundry.js";
import { easedFall } from "../../pf2e-resolution-core/src/environment/disasters.js";
import { pushToken } from "./movement.js";
import { buryCreature, freeCreature } from "./burial.js";
import { partRegion } from "./regions.js";
import { applyStructure } from "./structures.js";

const CARD = "card";
const DEGREES = { criticalSuccess: "Critical success", success: "Success", failure: "Failure", criticalFailure: "Critical failure" };
const STATISTICS = { fortitude: "Fortitude", reflex: "Reflex", will: "Will", athletics: "Athletics", acrobatics: "Acrobatics", diplomacy: "Diplomacy", intimidation: "Intimidation", performance: "Performance", thievery: "Thievery" };

export const cardOf = (message) => message?.getFlag?.(MODULE_ID, CARD) ?? null;
// (Re-review 12-22: a card counts only when a GM posted it — every card is the GM's client's —, so a player's own message carrying the flag
// gets no buttons, records no roll and applies nothing.)
export const trustedCard = (message) => (message?.author?.isGM ? cardOf(message) : null);
const identifierOf = (messageId, targetId) => `${MODULE_ID}:${messageId}:${targetId}`;
const gmIds = () => (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
const hiddenOf = (token) => Boolean((token?.document ?? token)?.hidden);

// (Suite review 12-20: one card's changes one at a time — a roll recorded, an Apply —, each reading the card fresh. Shared by every copy of
// this script loaded in one page; across clients only the active GM writes, another GM's Apply asked of it in chat.)
const QUEUES = (globalThis[Symbol.for(`${MODULE_ID}.cardQueues`)] ??= new Map());
function serially(key, task) {
    const next = (QUEUES.get(key) ?? Promise.resolve()).then(task);
    QUEUES.set(key, next.catch(() => {}));
    return next;
}
const fresh = (message) => game.messages?.get?.(message?.id) ?? message;

// Post a card: { title, check, damage, degrees, automatic, notes, bind }, for these tokens. options.whisper: the card the GMs' (its source
// was private). bind: what each creature must still be for its save to stand — { suffocating: effect id } (scripts/breath.js).
// (Suite review 12-20: a creature the GM has hidden goes on a card of its own, whispered to the GMs; a linked actor's second token is the
// same creature and gets no second row; each row keeps its token, scene and actor, checked again at its roll and at Apply.)
export async function postCard(card, tokens, { speaker = "Environment", whisper = false } = {}) {
    const { shown, secret } = cardRecipients(tokens, whisper);
    const rolled = await rollCardDamage(card);
    // (One roll, one use, on both cards: a stand and its user take it once, one of them hidden or not.)
    card = { ...card, effectUse: foundry.utils.randomID() };
    let made = null;
    if (shown.length || !secret.length) made = await postDelivery(card, shown, rolled, { speaker });
    if (secret.length) {
        const quiet = await postDelivery(card, secret, rolled, { speaker, secret: true });
        made ??= quiet;
    }
    return made;
}

// The creatures a card is for: a linked actor's second token left out; those the GM has hidden on a card of their own for the GMs.
export function cardRecipients(tokens, whisper = false) {
    const seen = new Set();
    const creatures = tokens.filter((token) => {
        const doc = token?.document ?? token;
        if (!token?.actor) return false;
        const linked = doc?.actorLink ?? token.actor?.prototypeToken?.actorLink ?? false;
        if (!linked) return true;
        if (seen.has(token.actor.uuid)) return false;
        seen.add(token.actor.uuid);
        return true;
    });
    return { secret: whisper ? creatures : creatures.filter(hiddenOf), shown: whisper ? [] : creatures.filter((token) => !hiddenOf(token)) };
}

// Its damage, rolled once — the same on the public card and the GMs'.
export async function rollCardDamage(card) {
    const rolled = [];
    for (const part of card.damage ?? []) {
        const roll = await new Roll(part.formula).evaluate();
        rolled.push({ formula: part.formula, type: part.type, total: roll.total, dice: roll.dice.flatMap((die) => die.results.map((result) => result.result)) });
    }
    return rolled;
}

// One card's message. secret: the GMs' only. delivery: an id the clock finds it by again (scripts/ticks.js).
export async function postDelivery(card, tokens, rolled, { speaker = "Environment", secret = false, delivery = null } = {}) {
    const whisper = secret ? gmIds() : null;
    const state = {
        ...card,
        rolled,
        ...(whisper ? { secret: true } : {}),
        targets: tokens.map((token, index) => {
            const doc = token.document ?? token;
            return { id: `t${index}`, tokenUuid: doc.uuid, actorUuid: token.actor.uuid, sceneId: doc.parent?.id ?? null, name: token.name ?? doc.name, degree: card.check ? null : "automatic", total: null, applied: false };
        })
    };
    return ChatMessage.create({ content: cardHTML(state), speaker: { alias: speaker }, ...(whisper ? { whisper } : {}), flags: { [MODULE_ID]: { [CARD]: state, ...(delivery ? { delivery } : {}) } } });
}

export function cardHTML(state) {
    const check = state.check ? `<p class="pf2e-env-check">${state.check.basic ? "Basic " : ""}${STATISTICS[state.check.statistic] ?? state.check.statistic} ${["fortitude", "reflex", "will"].includes(state.check.statistic) ? "save" : "check"}, DC ${state.check.dc}</p>` : "";
    const damage = (state.rolled ?? []).length ? `<p class="pf2e-env-damage">Damage: ${state.rolled.map((part) => `<strong>${part.total}</strong> ${escapeHTML(part.type)} (${escapeHTML(part.formula)})`).join(" + ")}</p>` : "";
    const rows = state.targets.map((target) => {
        const degree = target.gone ? `— (${escapeHTML(target.gone)})`
            : target.degree === "automatic" ? "—"
            : target.degree ? `${DEGREES[target.degree]}${Number.isFinite(target.total) ? ` (${target.total})` : ""}`
            : `<button type="button" data-env-action="roll" data-target="${target.id}"><i class="fa-solid fa-dice-d20"></i> Roll</button>`;
        // (Claimed and not marked done: an Apply that may or may not have landed — the GM checks, then marks it done or lets Apply try again.)
        // (Re-review 12-22: a row being applied right now reads "Applying…", not "Awaiting GM review" — the review only once Apply reported
        // a failure, or the claim has stood a minute (an Apply cut off): bindCard decides that from claimAt when it's shown. The applied tick
        // has words for a screen reader.)
        const review = target.claim && !target.applied && (target.review || !target.claimAt);
        const unsure = Object.keys(target.steps ?? {}).filter((name) => target.steps[name] === PENDING);
        const stamp = target.claim && !target.applied && !review ? ` data-env-claim-at="${Number(target.claimAt)}"` : "";
        const mark = target.applied ? '<i class="fa-solid fa-check" aria-hidden="true"></i><span class="pf2e-env-sr-only">Applied</span>'
            : target.claim ? `<span class="pf2e-env-uncertain">Awaiting GM review</span>${unsure.length ? ` <span class="pf2e-env-unsure">Unsure: ${unsure.map((name) => escapeHTML(stepWords(name))).join(", ")} — may or may not have happened. Check by hand: if it happened, mark the row done; if not, allow its retry, then press Apply.</span> ${unsure.map((name) => `<button type="button" data-env-action="settle" data-how="redo" data-step="${escapeHTML(name)}" data-claim="${escapeHTML(target.claim)}" data-target="${target.id}">Allow ${escapeHTML(stepWords(name))} retry</button>`).join(" ")}` : ""}<button type="button" data-env-action="settle" data-how="done" data-claim="${escapeHTML(target.claim)}" data-target="${target.id}">Mark done</button> <button type="button" data-env-action="settle" data-how="again" data-claim="${escapeHTML(target.claim)}" data-target="${target.id}">${unsure.length ? "Retry the rest" : "Allow retry"}</button>`
            : "";
        const uncertain = target.claim && !target.applied;
        const applying = stamp ? `<span class="pf2e-env-applying"${stamp}>Applying…</span>` : "";
        return `<tr class="${target.applied ? "applied" : ""}"><td>${escapeHTML(target.name)}</td><td>${degree}</td><td>${uncertain ? applying : mark}</td></tr>` +
            (uncertain ? `<tr${stamp ? ` data-env-review-at="${Number(target.claimAt)}"` : ""}><td colspan="3" class="pf2e-env-review">${mark}</td></tr>` : "");
    }).join("");
    const open = state.targets.some((target) => !target.applied && !target.claim && !target.gone && target.degree);
    const notes = (state.notes ?? []).map((note) => `<p class="pf2e-env-note">${escapeHTML(note)}</p>`).join("");
    return `<div class="pf2e-env-card" data-env-card>
        <header><strong>${escapeHTML(state.title)}</strong></header>
        ${check}${damage}
        <table class="pf2e-env-targets"><tbody>${rows}</tbody></table>
        ${state.targets.some(row => row.claim && !row.applied) ? `<p class="pf2e-env-note" data-env-settle-help${state.targets.some(row => row.claim && !row.applied && (row.review || !row.claimAt)) ? "" : ` data-env-review-at="${Math.min(...state.targets.filter(row => row.claim && !row.applied).map(row => Number(row.claimAt)))}"`}>Check HP and effects first. If the change happened, mark it done. Otherwise allow a retry (or retry the rest), then press Apply.</p>` : ""}
        ${open ? '<button type="button" data-env-action="apply" class="pf2e-env-apply"><i class="fa-solid fa-check-double"></i> Apply (GM)</button>' : ""}
        ${notes}
    </div>`;
}

// The card's buttons (renderChatMessageHTML).
const CLAIM_STALE_MS = 60000;
export function bindCard(message, html) {
    const state = trustedCard(message);
    if (!state) return;
    // (A claim under a minute old: "Applying…"; older, its review and buttons.)
    for (const element of html.querySelectorAll?.("[data-env-claim-at]") ?? []) if (Date.now() - Number(element.dataset.envClaimAt) >= CLAIM_STALE_MS) element.remove();
    for (const element of html.querySelectorAll?.("[data-env-review-at]") ?? []) if (Date.now() - Number(element.dataset.envReviewAt) < CLAIM_STALE_MS) element.remove();
    // (A player sees the Roll buttons of the creatures they own, and no Apply.)
    if (!game.user.isGM) {
        html.querySelectorAll('[data-env-action="apply"], [data-env-action="settle"], [data-env-settle-help]').forEach((button) => button.remove());
        for (const button of html.querySelectorAll('[data-env-action="roll"]')) {
            const target = state.targets.find((entry) => entry.id === button.dataset.target);
            const actor = target ? fromUuidSync(target.actorUuid) : null;
            if (!actor?.isOwner) button.replaceWith(document.createTextNode("…"));
        }
    }
    // (Astra's third 12-22 recheck: a card stored before decisions carried their claim — its buttons without data-claim — gets it from the
    // card's own state as it's shown, so the GM's decision still counts; a row with no claim now has nothing to settle.)
    for (const button of html.querySelectorAll('[data-env-action="settle"]:not([data-claim])') ?? []) {
        const claim = state.targets.find((entry) => entry.id === button.dataset.target)?.claim;
        if (claim) button.dataset.claim = claim;
        else button.remove();
    }
    html.querySelectorAll("[data-env-action]").forEach((button) => button.addEventListener("click", async (event) => {
        event.preventDefault();
        button.disabled = true;
        try {
            if (button.dataset.envAction === "roll") await rollTarget(message, button.dataset.target);
            else if (button.dataset.envAction === "apply") await requestApply(message);
            else if (button.dataset.envAction === "settle") await requestApply(message, { settle: { targetId: button.dataset.target, how: button.dataset.how, step: button.dataset.step ?? null, claim: button.dataset.claim ?? null } });
        } catch (error) {
            ui.notifications.error(error.message);
            console.error(`${MODULE_ID} |`, error);
        } finally {
            button.disabled = false;
        }
    }));
}

// A row's creature as it is now: { token, actor } or { gone: why }. (Suite review 12-20: its token removed, its token now carrying another
// creature, or the reason the card was for over — a suffocation once it breathes again.)
async function creatureNow(state, target) {
    const token = await fromUuid(target.tokenUuid).catch(() => null);
    if (!token) return { gone: "its token was removed" };
    const actor = token.actor;
    if (!actor || actor.uuid !== target.actorUuid) return { gone: "its token now carries another creature" };
    const suffocating = state.bind?.suffocating;
    if (suffocating && !(actor.itemTypes?.effect ?? []).some((effect) => effect.id === suffocating)) return { gone: "it can breathe again", over: true, token, actor };
    return { token, actor };
}

async function rollTarget(message, targetId) {
    const state = cardOf(message);
    const target = state.targets.find((entry) => entry.id === targetId);
    if (!target) throw new Error("That creature isn't on the card.");
    if (target.applied || target.claim || target.gone) throw new Error(`${target.name}'s row is already settled.`);
    const now = await creatureNow(state, target);
    if (now.gone) throw new Error(`${target.name}: ${now.gone}; its roll is over.`);
    const actor = now.actor;
    if (!actor.isOwner) throw new Error(`Only ${target.name}'s owner or the GM rolls for it.`);
    const statistic = actor.getStatistic?.(state.check.statistic);
    if (!statistic) throw new Error(`${target.name} has no ${STATISTICS[state.check.statistic] ?? state.check.statistic}.`);
    // (Its own penalty on the check: a Small creature's −1 against the wind, a Tiny one's −2.)
    // (And one on every creature's: a jammed door's −2 to Force it Open.)
    const penalties = [state.check.penalties?.[targetId], state.check.penalty].filter(Boolean);
    const modifiers = game.pf2e?.Modifier ? penalties.map((penalty) => new game.pf2e.Modifier({ label: penalty.label, modifier: penalty.value, type: "circumstance" })) : [];
    // (A hidden creature's, or a private card's: the GMs' roll.)
    const secret = state.secret || hiddenOf(now.token);
    // (The action's own roll options too — a crowbar's bonus to Force Open.)
    await statistic.roll({ dc: { value: state.check.dc, label: `${state.title} DC` }, identifier: identifierOf(message.id, targetId), skipDialog: true, ...(secret ? { rollMode: "gmroll" } : {}), extraRollOptions: ["environment", `environment:${state.key ?? "check"}`, ...(state.rolled?.length ? ["damaging-effect"] : []), ...(state.rollOptions ?? [])], ...(modifiers.length ? { modifiers } : {}) });
}

// A roll's message from a card's button (any client posts it; the active GM records it on the card, one change at a time).
export async function onRollMessage(message) {
    if (!isActiveGM()) return;
    const identifier = message.flags?.pf2e?.context?.identifier;
    if (typeof identifier !== "string" || !identifier.startsWith(`${MODULE_ID}:`)) return;
    const [, messageId, targetId] = identifier.split(":");
    const card = game.messages.get(messageId);
    if (!trustedCard(card)) return;
    // (Re-review 12-22: a real check — PF2e's roll on the message — by a GM or an owner of the row's creature; anyone else's message with
    // the identifier isn't recorded.)
    if (!message.rolls?.length || !["skill-check", "saving-throw", "perception-check", "check", "flat-check"].includes(message.flags?.pf2e?.context?.type)) return;
    const row = cardOf(card).targets?.find((entry) => entry.id === targetId);
    const roller = message.author;
    if (!roller) return;
    if (!roller.isGM) {
        const rowActor = row?.actorUuid ? await fromUuid(row.actorUuid).catch(() => null) : null;
        if (!rowActor?.testUserPermission?.(roller, "OWNER")) return;
    }
    const outcome = message.flags.pf2e.context.outcome;
    const total = message.rolls?.[0]?.total ?? null;
    let fell = null;
    await serially(messageId, async () => {
        const state = cardOf(fresh(card));
        const target = state?.targets.find((entry) => entry.id === targetId);
        if (!target || !outcome) return;
        // (A roll after its row was applied, claimed or closed: not recorded — the GM reopens it to use it. Suite review 12-20.)
        if (target.applied || target.claim || target.gone) {
            await noteToGM(`<p>${escapeHTML(target.name)}'s ${escapeHTML(DEGREES[outcome] ?? outcome)} came after its row on ${escapeHTML(state.title)} was settled: not recorded.</p>`, { title: state.title }).catch(() => null);
            return;
        }
        const now = await creatureNow(state, target);
        const next = { ...state, targets: state.targets.map((entry) => (entry.id === targetId ? (now.gone ? { ...entry, gone: now.gone } : { ...entry, degree: outcome, total }) : entry)) };
        await writeCard(fresh(card), next);
        if (now.gone) return;
        // (A degree that drops it: the fall's hook before the GM's Apply, for what answers a fall — the item module's Tumbler's Belt, a Fall
        // Gently. { token, feet, message, targetId }.)
        const row = next.degrees?.[outcome];
        const feet = row?.falls?.feet ?? row?.pickedUp?.falling ?? null;
        if (feet) fell = { token: now.token, feet };
    });
    if (fell) Hooks.callAll(`${MODULE_ID}.falling`, { token: fell.token, feet: fell.feet, message: card, targetId });
}

// The card written: its rows whose creatures the GM has since hidden moved off a card the players see, to one of the GMs' own.
async function writeCard(message, next) {
    let state = next;
    let whisper = null;
    // (A creature on a public card hidden since: the whole card the GMs', in the same update — its rows as they were, nothing split off
    // that a failed write could lose or double. Suite review 12-20.)
    if (!message.whisper?.length && !state.secret) {
        for (const target of state.targets) {
            if (target.applied || target.gone) continue;
            const token = await fromUuid(target.tokenUuid).catch(() => null);
            if (hiddenOf(token)) {
                state = { ...state, secret: true };
                whisper = gmIds();
                break;
            }
        }
    }
    const written = await message.update({ content: cardHTML(state), [`flags.${MODULE_ID}.${CARD}`]: state, ...(whisper ? { whisper } : {}) });
    return written ? state : null;
}

// A change to a card from elsewhere in the module (the wind's push at a turn's end), in the card's queue on its fresh state: mutate(state)
// gives the next state, or null to leave it.
export function changeCard(message, mutate) {
    return serially(message.id, async () => {
        const state = cardOf(fresh(message));
        const next = state ? mutate(state) : null;
        return next ? writeCard(fresh(message), next) : null;
    });
}

// Apply on the active GM's client: asked of it in chat from another GM's. { settle: { targetId, how } }: an uncertain row marked done, or
// let Apply try it again.
async function requestApply(message, options = {}) {
    if (!game.user.isGM) throw new Error("Only the GM applies the card.");
    if (isActiveGM()) return options.settle ? settleRow(message, options.settle) : applyCard(message);
    if (!game.users.activeGM) throw new Error("No active GM to apply it.");
    await ChatMessage.create({ content: `<p>${escapeHTML(game.user.name)} applies ${escapeHTML(cardOf(message)?.title ?? "a card")}.</p>`, speaker: { alias: "Environment" }, whisper: [game.users.activeGM.id], flags: { [MODULE_ID]: { cardApply: { messageId: message.id, ...(options.settle ? { settle: options.settle } : {}) } } } });
}

// The active GM's client: another GM's Apply.
export async function onCardRequest(message) {
    const request = message.flags?.[MODULE_ID]?.cardApply;
    if (!request || !isActiveGM() || !message.author?.isGM) return;
    const card = game.messages.get(request.messageId);
    try {
        if (card && request.settle) await settleRow(card, request.settle);
        else if (card) await applyCard(card);
    } finally {
        await message.delete().catch(() => null);
    }
}

async function settleRow(message, { targetId, how, step = null, claim = null }) {
    if (!game.user.isGM) throw new Error("Only the GM settles a row.");
    return serially(message.id, async () => {
        const state = cardOf(fresh(message));
        const target = state?.targets.find((entry) => entry.id === targetId);
        // (Astra's third 12-22 recheck: a decision counts only for the claim the GM was shown — a late or repeated one about an earlier
        // attempt does nothing. Checked in the card's queue, the same as Apply.)
        if (!target?.claim || target.applied || !claim || claim !== target.claim) return;
        // ("redo": the GM, having checked, says an unsure step didn't happen — its reservation dropped, so the next Apply does it.)
        const redo = (steps) => (how === "redo" && steps?.[step] === PENDING ? Object.fromEntries(Object.entries(steps).filter(([key]) => key !== step)) : steps);
        if (how === "redo" && target.steps?.[step] !== PENDING) return;
        const next = { ...state, targets: state.targets.map((entry) => (entry.id === targetId ? (how === "done" ? { ...entry, applied: true, claim: null, review: false, steps: null } : { ...entry, claim: null, review: false, steps: redo(entry.steps) ?? null }) : entry)) };
        await writeCard(fresh(message), next);
    });
}

// Apply: each creature that has its degree and isn't done yet. (Suite review 12-20: each row claimed on the card first — a claim that didn't
// stick applies nothing —, then applied, then marked done; a receipt that didn't land leaves the row claimed, for the GM to check by hand,
// never applied twice.) Exported for the weather's own cards with no check, applied at once.
export async function applyCard(message) {
    if (!game.user.isGM) throw new Error("Only the GM applies the card.");
    if (!trustedCard(message)) throw new Error("That card wasn't posted by a GM; nothing was applied.");
    return serially(message.id, async () => {
        const uncertain = [];
        for (const { id } of cardOf(fresh(message)).targets) {
            const state = cardOf(fresh(message));
            const target = state.targets.find((entry) => entry.id === id);
            if (!target || target.applied || target.claim || target.gone || !target.degree) continue;
            const now = await creatureNow(state, target);
            // (Its creature gone, or the reason for the card over before it rolled: closed with the reason, nothing applied. A degree it rolled
            // while it still suffocated stands.)
            if (now.gone && !now.over) {
                await writeCard(fresh(message), { ...state, targets: state.targets.map((entry) => (entry.id === id ? { ...entry, gone: now.gone } : entry)) });
                continue;
            }
            const claim = foundry.utils?.randomID?.() ?? Math.random().toString(36).slice(2);
            const claimed = await writeCard(fresh(message), { ...state, targets: state.targets.map((entry) => (entry.id === id ? { ...entry, claim, claimAt: Date.now(), review: false } : entry)) }).catch(() => null);
            if (!claimed || cardOf(fresh(message))?.targets.find((entry) => entry.id === id)?.claim !== claim) {
                uncertain.push(`${target.name}: its claim didn't save, so nothing was applied`);
                continue;
            }
            // (Its creature looked at again once claimed, right before anything is done: one gone meanwhile closed, nothing written to
            // whatever stands there now.)
            const then = await creatureNow(state, target);
            if (then.gone && !then.over) {
                const latest = cardOf(fresh(message));
                const closed = await writeCard(fresh(message), { ...latest, targets: latest.targets.map((entry) => (entry.id === id ? { ...entry, gone: then.gone, claim: null } : entry)) }).catch(() => null);
                if (!closed) uncertain.push(`${target.name}: ${then.gone}, and the card couldn't close its row`);
                continue;
            }
            const row = target.degree === "automatic" ? state.automatic : state.degrees?.[target.degree];
            // (Rolled while it still suffocated, applied after it breathes again: that degree stands — the GMs told.)
            if (now.over) await noteToGM(`<p>${escapeHTML(target.name)}: ${escapeHTML(DEGREES[target.degree] ?? target.degree)} rolled on ${escapeHTML(state.title)} before ${escapeHTML(now.gone)}; applied as rolled.</p>`, { title: state.title }).catch(() => null);
            const steps = { ...(target.steps ?? {}) };
            // (Astra's 12-22 recheck 1: each step reserved on the card — "pending", read back — before it runs, and its result written and
            // read back after; a step whose write didn't land, or that threw part-way, stays "pending" on the card. A retry never runs a
            // pending step again — it may have landed — but names it for the GM to check by hand.)
            const unknown = [];
            const persist = async (name, value) => {
                const latest = cardOf(fresh(message));
                const without = (steps) => Object.fromEntries(Object.entries(steps ?? {}).filter(([key]) => key !== name));
                const next = { ...latest, targets: latest.targets.map((entry) => (entry.id === id ? { ...entry, steps: value === undefined ? without(entry.steps) : { ...(entry.steps ?? {}), [name]: value } } : entry)) };
                const written = await writeCard(fresh(message), next).catch(() => null);
                const kept = cardOf(fresh(message))?.targets.find((entry) => entry.id === id)?.steps?.[name];
                if (!written || JSON.stringify(kept) !== JSON.stringify(value)) throw new Error(`couldn't record ${stepWords(name)} on the card, so it stopped there`);
            };
            // (Astra's 12-22 recheck 2: the creature looked at again after each reservation, right before the step — a token that now carries
            // another creature, or is gone, stops the row there: what was done kept on it, nothing done to whoever stands there now.)
            const guard = async () => {
                const still = await creatureNow(state, target);
                if ((still.gone && !still.over) || still.token !== then.token || still.actor !== then.actor) throw Object.assign(new Error(still.gone ?? "its token now carries another creature"), { stale: still.gone ?? "its token now carries another creature" });
            };
            try {
                if (row) await privately(then.token, state.secret, () => applyRow(then.token, row, state, steps, { persist, unknown, guard, use: `environment:${state.effectUse ?? message.id}` }));
            } catch (error) {
                if (error.stale) {
                    const done = Object.keys(steps).filter((name) => steps[name] !== PENDING);
                    const latest = cardOf(fresh(message));
                    const closed = await writeCard(fresh(message), { ...latest, targets: latest.targets.map((entry) => (entry.id === id ? { ...entry, gone: error.stale, claim: null } : entry)) }).catch(() => null);
                    uncertain.push(`${target.name}: ${error.stale}, so it stopped there${done.length ? ` (done before it: ${done.map(stepWords).join(", ")})` : ""}${closed ? "" : "; the card couldn't close its row"}`);
                    continue;
                }
                console.error(`${MODULE_ID} | ${state.title} on ${target.name}:`, error);
                const finished = Object.keys(steps).filter((name) => steps[name] !== PENDING && !(name in (target.steps ?? {})));
                const pending = Object.keys(steps).filter((name) => steps[name] === PENDING);
                const latest = cardOf(fresh(message));
                await writeCard(fresh(message), { ...latest, targets: latest.targets.map((entry) => (entry.id === id ? { ...entry, review: true } : entry)) }).catch(() => null);
                uncertain.push(`${target.name}: ${error.message}${finished.length ? ` (done before it: ${finished.map(stepWords).join(", ")})` : ""}${pending.length ? ` (may or may not have happened, so a retry won't do it again: ${pending.map(stepWords).join(", ")} — check it by hand)` : ""}${finished.length || pending.length ? "; a retry does only the rest" : " (nothing was done)"}`);
                continue;
            }
            // (Astra's 12-22 recheck: a step still unsure keeps the row open for review — shown on the card, with a button to do it now —
            // until the GM marks the row done or does the step; never marked applied over it.)
            if (unknown.length) {
                uncertain.push(`${target.name}: skipped ${unknown.map(stepWords).join(", ")}, which may or may not have happened on an earlier Apply — check it by hand`);
                const latest = cardOf(fresh(message));
                const kept = await writeCard(fresh(message), { ...latest, targets: latest.targets.map((entry) => (entry.id === id ? { ...entry, review: true } : entry)) }).catch(() => null);
                if (!kept) uncertain.push(`${target.name}: the card couldn't keep its row for review`);
                continue;
            }
            const after = cardOf(fresh(message));
            const done = await writeCard(fresh(message), { ...after, targets: after.targets.map((entry) => (entry.id === id ? { ...entry, applied: true, claim: null, steps: null } : entry)) }).catch(() => null);
            if (!done) uncertain.push(`${target.name}: applied, but the card couldn't mark it`);
        }
        // (The settling words only when a row is left to settle — a closed row has no buttons.)
        const open = cardOf(fresh(message))?.targets.some((entry) => entry.claim && !entry.applied && !entry.gone);
        if (uncertain.length) await noteToGM(`<p>${escapeHTML(cardOf(fresh(message))?.title ?? "A card")}: ${uncertain.map(escapeHTML).join("; ")}.${open ? " On the card, check HP and effects for each row awaiting review, then mark it done, or allow its retry and press Apply." : ""}</p>`).catch(() => null);
    });
}


// (Re-review 12-22: each part of a row recorded in steps as it finishes — { name: result } —, so after a failure part-way "Allow retry" does
// only what's left: the damage isn't dealt twice. A part's result another needs — knocked out — kept with it.)
const stepWords = (name) => /^damage\d*$/.test(name) ? "damage" : name.startsWith("condition:") ? name.slice(10) : ({ fallNote: "the fall's note", nonlethal: "nonlethal damage", persistent: "persistent damage", landCheck: "the landing check", fellHook: "the fall's hand-off", returnTo: "moved back", free: "freed", dies: "dead" })[name] ?? name;
const PENDING = "pending";
async function applyRow(token, row, state, steps = {}, { persist = async () => {}, unknown = [], guard = async () => {}, use = null } = {}) {
    const actor = token.actor;
    // (A stand and its user on the same card take each part of it once: the Stand module knows it by this, the same on a retry.)
    const effectUse = (part) => (use ? { effectUse: `${use}:${part}` } : {});
    const step = async (name, run) => {
        if (name in steps) {
            if (steps[name] !== PENDING) return steps[name];
            unknown.push(name);
            return true;
        }
        steps[name] = PENDING;
        await persist(name, PENDING).catch((error) => { delete steps[name]; throw error; });
        try { await guard(); } catch (error) {
            // (Not run: its reservation taken back — left "pending" only if that write too fails.)
            await persist(name, undefined).then(() => { delete steps[name]; }).catch(() => null);
            throw error;
        }
        const result = await run();
        // (Only plain results kept — they're written to the card's flags —, a document or a roll as just "done".)
        const value = result && typeof result === "object" && Object.getPrototypeOf(result) === Object.prototype ? result : true;
        await persist(name, value);
        steps[name] = value;
        return result;
    };
    const parts = [];
    if (row.damage) for (const part of state.rolled ?? []) {
        const amount = Math.floor(part.total * row.damage);
        if (amount > 0) parts.push(`${amount}[${part.type}]`);
    }
    // (A fall, eased by what the creature has on it — the item module's Effects: a Tumbler's Belt's feet off, a wingsuit's no damage.)
    const fallFeet = row.falls?.feet ?? row.pickedUp?.falling ?? null;
    const fall = fallFeet === null ? null : easedFall(fallFeet, fallEasesOf(actor));
    // (2026-10-29, Impact Jelly: a nonlethal fall's damage on its own, after the rest — knocked out, not dying, when it's what drops it.)
    if (fall?.damage && !fall.nonlethal) parts.push(`${fall.damage}[bludgeoning]`);
    if (fall?.by) await step("fallNote", async () => {
        const reduced = [...fall.reductions.map((entry) => `${entry.amount} less from ${escapeHTML(entry.source ?? "an item")}`), ...(fall.halved ? [`halved by ${escapeHTML(fall.halved)}`] : []), ...(fall.nonlethal ? [`nonlethal by ${escapeHTML(fall.nonlethal)}`] : []), ...(fall.landCheck ? [`a DC ${fall.landCheck.dc} check to land standing`] : [])].join(", ");
        await noteToGM(`<p>${escapeHTML(token.name)}'s fall: ${fallFeet} feet, ${fall.damage ? `${fall.feet === fallFeet ? "" : `as if ${fall.feet}, `}${fall.damage} damage` : "no damage"}${reduced ? ` (${reduced})` : ""} (${escapeHTML(fall.by)}).</p>`, { title: "Falling" });
    });
    const live = parts.filter((part) => !part.startsWith("0["));
    const DamageRoll = (CONFIG.Dice?.rolls ?? []).find((roll) => roll?.name === "DamageRoll");
    // (The clock's hits, several on one card: each applied on its own, its resistance with it — suite review 12-20.)
    if (state.perHit) for (const [index, part] of live.entries()) await step(`damage${index}`, async () => actor.applyDamage({ damage: await new DamageRoll(part).evaluate(), token, ...effectUse(`damage${index}`) }));
    else if (live.length) await step("damage", async () => {
        const roll = await new DamageRoll(live.length === 1 ? live[0] : `{${live.join(",")}}`).evaluate();
        await actor.applyDamage({ damage: roll, token, ...effectUse("damage") });
    });
    const knockedOut = fall?.damage > 0 && fall.nonlethal ? (await step("nonlethal", async () => ({ knockedOut: Boolean(await nonlethalDamage(actor, `${fall.damage}[bludgeoning]`, token, use && `${use}:nonlethal`)) }))).knockedOut : false;
    if (row.persistent) await step("persistent", () => persistentDamage(actor, row.persistent.formula, row.persistent.type, token, use && `${use}:persistent`));
    for (const condition of row.conditions ?? []) await step(`condition:${condition.slug}`, () => actor.increaseCondition?.(condition.slug));
    // (Its check to land standing, Impact Jelly's: rolled when the fall would leave it prone and it's still awake; standing on a success.)
    const standing = fall?.prone && fall.landCheck && !knockedOut ? (await step("landCheck", async () => ({ standing: Boolean(await landStanding(actor, fall.landCheck)) }))).standing : false;
    if (fall?.prone && !standing) await step("prone", () => actor.increaseCondition?.("prone"));
    // (A structure's card: what the degree does to it — opened, broken open, jammed, a success toward its lock. scripts/structures.js.)
    if (row.structure && state.structure) await step("structure", () => applyStructure(state.structure, row.structure));
    // (2026-10-26, for the item module: the fall done — an Impact Foam Chassis used up, its foam around the creature.)
    // (2026-10-29: and nonlethal, its source or null; knockedOut; standing — landed standing on its check.)
    if (fall) await step("fellHook", () => Hooks.callAll(`${MODULE_ID}.fell`, { token, feet: fallFeet, damage: fall.before, applied: fall.damage, reductions: fall.reductions, halved: fall.halved ?? null, nonlethal: fall.nonlethal ?? null, knockedOut, standing }));
    if (row.buried) await step("buried", () => buryCreature(token, { snow: row.buried.snow, title: state.title, dc: state.check?.dc ?? 20, airless: Boolean(state.airless) }));
    // (A failed Balance: back where its move started.)
    if (row.returnTo) await step("returnTo", () => (token.document ?? token).update({ x: row.returnTo.x, y: row.returnTo.y, elevation: row.returnTo.elevation }, { teleport: true, animate: false, [MODULE_ID]: { forced: true } }));
    if (row.carried) await step("carried", () => pushToken(token, row.carried.feet, row.carried.direction));
    if (row.pushed) await step("pushed", () => pushToken(token, row.pushed.feet, row.pushed.direction));
    if (row.part) await step("part", () => partRegion(row.part));
    // (Dug out: the buried creature the card is for. Dead of suffocation: no Hit Points left, dying at its most for a character.)
    if (row.free) await step("free", async () => {
        const buried = await fromUuid(row.free).catch(() => null);
        if (buried?.actor) await freeCreature(buried.actor);
    });
    if (row.dies) await step("dies", async () => {
        await actor.update({ "system.attributes.hp.value": 0 });
        if (actor.type === "character") await actor.increaseCondition?.("dying", { value: Number(actor.system?.attributes?.dying?.max) || 4 });
        if (token.combatant) await token.combatant.update({ defeated: true });
        // (PF2e's dead marker on the token, a character's too.)
        try {
            await actor.toggleStatusEffect?.("dead", { active: true, overlay: true });
        } catch (error) {
            console.warn(`${MODULE_ID} | the dead marker on ${actor.name}:`, error);
        }
    });
}

// Damage with no check, applied at once (the weather's ticks): one roll a creature, PF2e's damage message for each.
export async function hitTokens(tokens, { formula, type, label, persistent = false }) {
    // (One call, one use: a stand and its user in the same storm take a tick once.)
    const effectUse = `environment:${foundry.utils.randomID()}`;
    for (const token of tokens) {
        try {
            await dealDamage(token, formula, type, { label, persistent, effectUse });
        } catch (error) {
            console.warn(`${MODULE_ID} | ${label} on ${token.name}:`, error);
        }
    }
}
