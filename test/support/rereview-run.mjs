// Re-review 12-22 (Claude): a player-posted card, a forged roll, a partial Apply retried, "Applying…" not "Awaiting GM review". Run alone, as
// batch-a-run.mjs is (its stand-ins), for test/rereview-2026-12-22.test.js.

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
const { postCard, applyCard, cardOf, onRollMessage, bindCard, cardHTML } = await get("cards");
const scene = () => doc({ tokens: [], flags: { [MODULE]: { environment: { state: {}, clock: 0, since: {} } } } });
function token(parent, name) {
    const actor = doc({
        type: "character", name, items: [], system: { attributes: { hp: { max: 50, value: 50 } } }, hp: 50, conditions: [], itemTypes: { effect: [] }, isOwner: true,
        testUserPermission: (user) => user.id === "owner",
        async applyDamage({ damage }) { this.hp -= damage.total; },
        async increaseCondition(slug) { if (this.failCondition) { this.failCondition = false; throw new Error("the condition didn't save"); } this.conditions.push(slug); },
        async update() { return this; }, async toggleStatusEffect() {}
    });
    const made = doc({ actor, name, parent, actorLink: true, documentName: "Token" });
    parent.tokens.push(made);
    return made;
}
const out = {};
const player = { id: "p", isGM: false, name: "P" }, owner = { id: "owner", isGM: false, name: "O" };
const roll = (message, row, outcome, author, extra = {}) => onRollMessage({ author, flags: { pf2e: { context: { type: "saving-throw", identifier: `${MODULE_ID}:${message.id}:${row}`, outcome } } }, rolls: [{ total: 15 }], ...extra });
const card = (tokens) => postCard({ title: "Test", check: { statistic: "reflex", dc: 20 }, degrees: { failure: { damage: 1, conditions: [{ slug: "prone" }] } }, damage: [{ formula: "1d6", type: "fire" }] }, tokens);

// A card a player posted, with the flag: no roll recorded, Apply refused.
{
    const s = scene(), t = token(s, "A"), m = await card([t]);
    m.author = player;
    await roll(m, "t0", "failure", globalThis.game.user);
    out.forgedCard = { degree: cardOf(m).targets[0].degree ?? null, apply: await applyCard(m).then(() => "applied", (error) => error.message) };
}
// A roll by a player who doesn't own the creature, and a message with no roll: not recorded; its owner's: recorded.
{
    const s = scene(), t = token(s, "A"), m = await card([t]);
    await roll(m, "t0", "criticalFailure", player);
    await roll(m, "t0", "criticalFailure", globalThis.game.user, { rolls: [] });
    const before = cardOf(m).targets[0].degree ?? null;
    await roll(m, "t0", "failure", owner);
    out.forgedRoll = { before, after: cardOf(m).targets[0].degree };
}
// Damage dealt, then the condition fails: kept as done; Allow retry, Apply again: no second damage.
{
    const s = scene(), t = token(s, "A"), m = await card([t]);
    await roll(m, "t0", "failure", globalThis.game.user);
    t.actor.failCondition = true;
    await applyCard(m);
    const row = cardOf(m).targets[0];
    const note = [...messages.values()].map((message) => message.content ?? "").find((content) => /allow its retry and press Apply/.test(content) && /done before it/.test(content)) ?? null;
    out.partial = { hp: t.actor.hp, steps: row.steps, review: row.review, reviewShown: /Awaiting GM review/.test(m.content) && !/data-env-claim-at/.test(m.content), note: Boolean(note) };
    await m.update({ [`flags.${MODULE}.card`]: { ...cardOf(m), targets: cardOf(m).targets.map((entry) => ({ ...entry, claim: null, review: false })) } });
    await applyCard(m);
    out.retry = { hp: t.actor.hp, conditions: [...t.actor.conditions], applied: cardOf(m).targets[0].applied, unsureShown: /Unsure: prone/.test(m.content) && /data-how="redo" data-step="condition:prone"/.test(m.content) };
    // (Astra's 12-22 recheck: the GM, having checked, does the unsure step now — the next Apply does it, once, and the row is done.)
    t.actor.failCondition = false;
    await (await get("cards")).onCardRequest(doc({ author: globalThis.game.user, flags: { [MODULE]: { cardApply: { messageId: m.id, settle: { targetId: "t0", how: "redo", step: "condition:prone", claim: cardOf(m).targets[0].claim } } } } }));
    await applyCard(m);
    out.redo = { hp: t.actor.hp, conditions: t.actor.conditions, applied: cardOf(m).targets[0].applied, steps: cardOf(m).targets[0].steps };
}
// (Astra's 12-22 recheck 2: the token's creature swapped as a write lands — the claim (1), the damage's reservation (2), the condition's (4).)
for (const point of [1, 2, 4]) {
    const s = scene(), t = token(s, "A"), a = t.actor, b = token(s, "B").actor, m = await card([t]);
    await roll(m, "t0", "failure", globalThis.game.user);
    let n = 0;
    const write = m.update.bind(m);
    m.update = async (data) => { const result = await write(data); if (++n === point) t.actor = b; return result; };
    await applyCard(m);
    m.update = write;
    const row = cardOf(m).targets[0];
    out[`swap:${point}`] = { a: [a.hp, [...a.conditions]], b: [b.hp, [...b.conditions]], applied: Boolean(row.applied), closed: Boolean(row.gone), steps: row.steps ?? null };
}
// (Astra's 12-22 recheck: prone refused before it lands and the GMs' note vetoed; Allow retry, Apply: the unsure step stays on the card.)
{
    const s = scene(), t = token(s, "A"), m = await card([t]);
    await roll(m, "t0", "failure", globalThis.game.user);
    t.actor.failCondition = true;
    const create = ChatMessage.create;
    ChatMessage.create = async () => null;
    await applyCard(m);
    await (await get("cards")).onCardRequest(doc({ author: globalThis.game.user, flags: { [MODULE]: { cardApply: { messageId: m.id, settle: { targetId: "t0", how: "again", claim: cardOf(m).targets[0].claim } } } } }));
    await applyCard(m);
    ChatMessage.create = create;
    const row = cardOf(m).targets[0];
    out.unsureKept = { hp: t.actor.hp, conditions: [...t.actor.conditions], applied: Boolean(row.applied), steps: row.steps, shown: /Unsure: prone/.test(m.content) };
}
// (Astra's third 12-22 recheck, its stale probe: damage refused before it lands; redo; damage lands and throws; a late copy of the first
// redo — for the old claim — does nothing, so the next Apply deals no second damage.)
{
    const s = scene(), t = token(s, "A"), m = await card([t]);
    await roll(m, "t0", "failure", globalThis.game.user);
    const apply = t.actor.applyDamage.bind(t.actor);
    let attempt = 0;
    t.actor.applyDamage = async (damage) => { attempt++; if (attempt > 1) await apply(damage); if (attempt < 3) throw new Error("refused or late"); };
    const error = console.error; console.error = () => {};
    await applyCard(m);
    const old = { targetId: "t0", step: "damage", how: "redo", claim: cardOf(m).targets[0].claim };
    const settle = async (decision) => (await get("cards")).onCardRequest(doc({ author: globalThis.game.user, flags: { [MODULE]: { cardApply: { messageId: m.id, settle: decision } } } }));
    const hp = [t.actor.hp];
    await settle(old); await applyCard(m); hp.push(t.actor.hp);
    await settle(old); await applyCard(m); hp.push(t.actor.hp);
    await settle({ ...old, claim: "made-up" }); await applyCard(m); hp.push(t.actor.hp);
    console.error = error;
    const row = cardOf(m).targets[0];
    out.staleRedo = { hp, applied: Boolean(row.applied), steps: row.steps, label: /Allow damage retry/.test(m.content) };
}
// Astra's 12-22 recheck 1: damage that lands then throws; a failed condition whose review write is vetoed. Allow retry, Apply: no second damage.
for (const mode of ["throws", "vetoed"]) {
    const s = scene(), t = token(s, "A"), m = await card([t]);
    await roll(m, "t0", "failure", globalThis.game.user);
    if (mode === "throws") {
        const real = t.actor.applyDamage;
        t.actor.applyDamage = async function (args) { await real.call(this, args); this.applyDamage = real; throw new Error("receipt failed"); };
    } else t.actor.failCondition = true;
    const realUpdate = m.update;
    if (mode === "vetoed") m.update = async function (changes) { const next = changes[`flags.${MODULE}.card`]; if (next?.targets?.[0]?.review) return null; return realUpdate.call(this, changes); };
    await applyCard(m);
    m.update = realUpdate;
    const hpAfterFirst = t.actor.hp;
    await m.update({ [`flags.${MODULE}.card`]: { ...cardOf(m), targets: cardOf(m).targets.map((entry) => ({ ...entry, claim: null, review: false })) } });
    await applyCard(m);
    const notesText = [...messages.values()].map((message) => message.content ?? "").join(" ");
    out[`durable:${mode}`] = { first: hpAfterFirst, retry: t.actor.hp, applied: cardOf(m).targets[0].applied, told: /check it by hand/.test(notesText) };
}
// A claim in progress: "Applying…", the review row stamped for bindCard to hide while fresh.
{
    const html = cardHTML({ title: "Test", targets: [{ id: "t0", name: "A", degree: "failure", claim: "x", claimAt: Date.now() }] });
    out.pending = { applying: /Applying…/.test(html), stamped: /data-env-review-at=/.test(html) };
    out.appliedText = /pf2e-env-sr-only">Applied</.test(cardHTML({ title: "Test", targets: [{ id: "t0", name: "A", degree: "failure", applied: true }] }));
}
// (Astra's third 12-22 recheck: a card stored before buttons carried their claim — the GM's click still settles that row.)
{
    const s = scene(), t = token(s, "A"), m = await card([t]);
    await roll(m, "t0", "failure", globalThis.game.user);
    const error = console.error; console.error = () => {};
    t.actor.failCondition = true;
    await applyCard(m);
    console.error = error;
    const claim = cardOf(m).targets[0].claim;
    const make = (how) => { const button = { dataset: { envAction: "settle", how, target: "t0" }, removed: false, remove() { this.removed = true; }, addEventListener(_, fn) { this.click = fn; } }; return button; };
    const done = make("done"), stray = { ...make("again"), dataset: { envAction: "settle", how: "again", target: "nobody" } };
    const buttons = [done, stray];
    const html = { querySelectorAll: (selector) => (selector.includes('settle"]:not([data-claim])') ? buttons.filter((button) => !button.dataset.claim) : selector === "[data-env-action]" ? buttons.filter((button) => !button.removed) : []) };
    bindCard(m, html);
    await done.click({ preventDefault() {} });
    out.legacyButtons = { claimGiven: done.dataset.claim === claim, strayRemoved: stray.removed, applied: Boolean(cardOf(m).targets[0].applied) };
}
console.log(JSON.stringify(out));
