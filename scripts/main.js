// PF2e Automatic Environment Resolution: GM Core's environment rules in play (the user, 2026-10-25: "weather effect toggles for a combat
// automatically … everything from the environment section of the GM Core"). The GM's Environment window sets a scene's weather, its
// ground and its regions' terrain, and sets off natural disasters; the module keeps every creature's Effect in step, rolls the weather's
// flat checks on attacks, and deals its damage each turn and on the world clock (docs/design.md).

import { BREATHING, FLAG, MODULE_ID, isActiveGM, sceneData, sceneState, setSceneState } from "./foundry.js";
import { EnvironmentApp } from "./panel.js";
import { clearActor, syncScene, syncToken } from "./sync.js";
import { onAttackMessage } from "./attacks.js";
import { bindCard, onCardRequest, onPreCreateMessage, onRollMessage, postCard } from "./cards.js";
import { onBreathMessage } from "./breath.js";
import { onTurnEnd, onTurnStart, onWorldTime } from "./ticks.js";
import { clearRegionEffects, migrateRegions, reconcileToken, regionEvent, setRegionFeature, setSceneGround } from "./regions.js";
import { installTerrainCost } from "./terrain-cost.js";
import { windMoveGate } from "./wind.js";
import { onSpellCast, targetFlatCheck } from "./spells.js";
import { syncVisuals, visualsOf } from "./visuals.js";
import { onStructureActor, onStructureRequest, onStructureToken, onStructureWallUpdated, onWallDeleted, placeStructures, postStructureCard, sceneStructures, structureRecord } from "./structures.js";
import { drawStructureIcons, injectWallConfig, installDoorControls, openStructureMenu, refreshStructureIcons, stripUnusedStructure } from "./structure-ui.js";
import { placeStructure, placedStructures, removeStructure } from "./structure-template.js";
import { disasterCard } from "../../pf2e-resolution-core/src/environment/disasters.js";
import { DAMAGE_CATEGORIES, setCategoryDefaults } from "../../pf2e-resolution-core/src/environment/catalog.js";
import { creatureEffect, flatCheckFor, normalizeState } from "../../pf2e-resolution-core/src/environment/weather.js";

const open = (scene = canvas?.scene) => new EnvironmentApp(scene).render(true);

Hooks.once("init", () => {
    game.settings.register(MODULE_ID, "askAfter", {
        name: "Long time skips",
        hint: "When the world clock jumps more than this many seconds at once (a rest, a journey), the weather's damage is posted for the GM to apply instead of applied at once.",
        scope: "world",
        config: true,
        type: Number,
        default: 3600
    });
    game.settings.register(MODULE_ID, "structureIcons", {
        name: "Players see breakable walls",
        hint: "A wall or window the GM made breakable (its Structure section) shows an icon to players who can see it, to Strike it, force it open or climb it. Doors use their own control. Off: only the GM sees the icons.",
        scope: "world",
        config: true,
        type: Boolean,
        default: true,
        onChange: () => refreshStructureIcons()
    });
    for (const [key, category] of Object.entries(DAMAGE_CATEGORIES)) {
        game.settings.register(MODULE_ID, `dice.${key}`, {
            name: `${category.label} environmental damage (d6s)`,
            hint: `GM Core's ${category.label.toLowerCase()} damage is ${category.min}d6–${category.max}d6: the number of d6s the weather and terrain roll, and a disaster's default.`,
            scope: "world",
            config: true,
            type: Number,
            default: category.dice,
            onChange: () => setCategoryDefaults(categoryDefaults())
        });
    }
});

const categoryDefaults = () => Object.fromEntries(Object.keys(DAMAGE_CATEGORIES).map((key) => [key, game.settings.get(MODULE_ID, `dice.${key}`)]));

Hooks.once("ready", () => {
    setCategoryDefaults(categoryDefaults());
    const module = game.modules.get(MODULE_ID);
    if (module) module.api = Object.freeze({
        open,
        weather: (scene = canvas?.scene) => sceneState(scene),
        setWeather: (scene, raw) => setSceneState(scene, raw),
        postDisaster: (key, options = {}, tokens = canvas?.tokens?.controlled ?? []) => postCard(disasterCard(key, options), tokens),
        setRegionFeature,
        setSceneGround,
        regionEvent,
        // (For a spell's targeting: the weather's flat check between two tokens, { dc, why } or null — scripts/spells.js.)
        targetFlatCheck,
        sync: syncScene,
        // (The scene's weather look: { on, looks, shown, before }, and bringing it in step — scripts/visuals.js.)
        visuals: (scene = canvas?.scene) => visualsOf(scene),
        syncVisuals,
        // (Doors, walls and portcullises to target and break, and their checks — scripts/structures.js.)
        placeStructures,
        postStructureCard,
        structures: (scene = canvas?.scene) => sceneStructures(scene),
        structure: structureRecord,
        openStructureMenu,
        // (2026-10-27, for the item module's Warding Escutcheon and Instant Fortress: walls from a template, gone on command —
        // scripts/structure-template.js.)
        placeStructure,
        placedStructures: (scene = canvas?.scene) => placedStructures(scene),
        removeStructure,
        rules: Object.freeze({ creatureEffect, flatCheckFor, normalizeState })
    });
    if (isActiveGM() && canvas?.scene) syncScene(canvas.scene);
    // (Stairs going up, and a creature's own ignoring of a feature — every client measures movement: scripts/terrain-cost.js.)
    installTerrainCost();
    if (isActiveGM()) migrateRegions().catch((error) => console.warn(`${MODULE_ID} | updating regions:`, error));
});

// (A creature fighting the wind to move: its Athletics first — scripts/wind.js.)
Hooks.on("preMoveToken", (token, movement, options) => windMoveGate(token, movement, options));

Hooks.on("canvasReady", (canvas) => {
    if (isActiveGM()) syncScene(canvas.scene);
    drawStructureIcons();
});

// (Breakable walls — scripts/structure-ui.js: their settings' section, their doors' right-click, their own icons; Foundry's other walls
// untouched.)
Hooks.once("setup", () => installDoorControls());
Hooks.on("renderWallConfig", (app, html) => injectWallConfig(app, html));
Hooks.on("preUpdateWall", (wall, change) => stripUnusedStructure(wall, change));
const wallsChanged = (wall) => wall?.parent === canvas?.scene && drawStructureIcons();
Hooks.on("createWall", wallsChanged);
Hooks.on("updateWall", (wall, change) => {
    wallsChanged(wall);
    onStructureWallUpdated(wall, change);
});
Hooks.on("deleteWall", (wall) => {
    wallsChanged(wall);
    onWallDeleted(wall).catch((error) => console.warn(`${MODULE_ID} |`, error));
});
Hooks.on("sightRefresh", () => refreshStructureIcons());

// (The scene's weather or shelter changed: every creature on it. The clock alone moving doesn't count. Its weather's look too:
// scripts/visuals.js, which changes nothing while the look stays.)
const seen = new Map();
Hooks.on("updateScene", (scene, change) => {
    if (!isActiveGM() || !foundry.utils.hasProperty(change, `flags.${MODULE_ID}`)) return;
    syncVisuals(scene);
    if (!foundry.utils.hasProperty(change, `flags.${MODULE_ID}.${FLAG}`)) return;
    const data = sceneData(scene);
    const signature = JSON.stringify([data.state, data.sheltered]);
    if (seen.get(scene.id) === signature) return;
    seen.set(scene.id, signature);
    syncScene(scene);
});

// (A protection put on or taken off — an elixir's Effect, a parka worn: its tokens' weather Effects say so. The damage reads them live.)
// (And what lets it breathe water — a Water Breathing Effect gained, lost or expired: its air looked at again. Suite review 12-20.)
const breathing = (item) => BREATHING.test(String(item?.name ?? "").toLowerCase()) || BREATHING.test(item?.slug ?? item?.system?.slug ?? "");
const protects = (item, change = null) => Boolean(item?.flags?.[MODULE_ID]?.temperature || item?.flags?.[MODULE_ID]?.weatherIgnores) || breathing(item) || (item?.isOfType?.("physical") && (!change || foundry.utils.hasProperty(change, "system.equipped")));
const resyncActor = (actor) => {
    if (!isActiveGM() || !actor) return;
    for (const token of actor.getActiveTokens?.(false, true) ?? []) {
        syncToken(token);
        // (Its ground's Effects too — sure-footed now on ice, or no longer. Suite review 12-20.)
        reconcileToken(token).catch((error) => console.warn(`${MODULE_ID} |`, error));
    }
};
// (Lifting off or landing: its weather — wind on a flier — and its ground's Effects. Suite review 12-20.)
Hooks.on("updateToken", (token, change) => {
    if (!isActiveGM() || !("movementAction" in change || "elevation" in change)) return;
    syncToken(token);
    reconcileToken(token).catch((error) => console.warn(`${MODULE_ID} |`, error));
});
// (A region gone: what its creatures held for it.)
Hooks.on("deleteRegion", (region) => clearRegionEffects(region.parent, [region.uuid]).catch((error) => console.warn(`${MODULE_ID} |`, error)));
Hooks.on("createItem", (item) => protects(item) && resyncActor(item.parent));
Hooks.on("deleteItem", (item) => protects(item) && resyncActor(item.parent));
Hooks.on("updateItem", (item, change) => protects(item, change) && resyncActor(item.parent));
// (An ally's banner or another aura that protects: its reach changes as tokens move — the scene's creatures looked at again once the
// moves settle, when it has a temperature and the item module is there. Unchanged Effects aren't rewritten.)
const resyncing = new Map();
Hooks.on("moveToken", (token) => {
    const scene = token?.parent;
    if (!isActiveGM() || !scene || !game.modules.get("pf2e-automatic-item-resolution")?.active || sceneState(scene).temperature === "normal") return;
    clearTimeout(resyncing.get(scene.id));
    resyncing.set(scene.id, setTimeout(() => {
        resyncing.delete(scene.id);
        syncScene(scene);
    }, 750));
});

// (A structure's Hit Points changed: broken, destroyed or repaired, and its wall with it.)
Hooks.on("updateActor", (actor, change) => onStructureActor(actor, change));

Hooks.on("createToken", (token) => {
    if (isActiveGM()) syncToken(token);
    onStructureToken(token);
});
Hooks.on("deleteToken", (token) => {
    // (A linked actor taken off the scene: its weather goes with it, unless another of its tokens is still out.)
    if (!isActiveGM() || !token.actorLink || !token.actor) return;
    onLinkedTokenGone(token).catch((error) => console.warn(`${MODULE_ID} |`, error));
});
// (In order — the Effects its regions gave it cleared, then its other tokens looked at again —, its others told apart from it by their
// full uuid: the same id on another scene is another token. Suite review 12-20.)
async function onLinkedTokenGone(token) {
    const elsewhere = game.scenes.map((scene) => [...scene.tokens].find((other) => other.uuid !== token.uuid && other.actorId === token.actorId && other.actorLink)).filter(Boolean);
    await clearRegionEffects(token.parent, null, [token]);
    if (!elsewhere.length) return clearActor(token.actor);
    await syncToken(elsewhere.find((other) => other.parent === game.scenes.active) ?? elsewhere[0]);
    for (const other of elsewhere.filter((entry) => entry.parent === token.parent)) await reconcileToken(other);
}

Hooks.on("pf2e.startTurn", (combatant, encounter) => onTurnStart(combatant, encounter));
Hooks.on("pf2e.endTurn", (combatant, encounter) => onTurnEnd(combatant, encounter));
Hooks.on("updateWorldTime", (worldTime) => onWorldTime(worldTime));
Hooks.on("createChatMessage", (message) => {
    onAttackMessage(message).catch((error) => console.error(`${MODULE_ID} |`, error));
    onRollMessage(message).catch((error) => console.error(`${MODULE_ID} |`, error));
    onBreathMessage(message).catch((error) => console.error(`${MODULE_ID} |`, error));
    onSpellCast(message).catch((error) => console.error(`${MODULE_ID} |`, error));
    onStructureRequest(message).catch((error) => console.error(`${MODULE_ID} |`, error));
    // (Another GM's Apply, for the active GM's client — scripts/cards.js.)
    onCardRequest(message).catch((error) => console.error(`${MODULE_ID} |`, error));
});
Hooks.on("renderChatMessageHTML", (message, html) => bindCard(message, html));
// (PF2e's damage message for a creature the GM has hidden, while the module applies it: to the GMs — scripts/cards.js.)
Hooks.on("preCreateChatMessage", (message, data) => onPreCreateMessage(message, data));

// The GM's way in: a button on the combat tracker, and one among the token tools.
Hooks.on("renderCombatTracker", (app, html) => {
    if (!game.user.isGM) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root || root.querySelector(".pf2e-env-open")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pf2e-env-open";
    button.title = "Weather, ground and natural disasters for this scene";
    button.innerHTML = '<i class="fa-solid fa-cloud-sun-rain"></i> Environment';
    button.addEventListener("click", () => open());
    (root.querySelector(".combat-tracker-header, header") ?? root).prepend(button);
});

Hooks.on("getSceneControlButtons", (controls) => {
    if (!game.user.isGM) return;
    const tokens = controls.tokens ?? controls.token ?? (Array.isArray(controls) ? controls.find((control) => control.name === "token") : null);
    if (!tokens) return;
    const tool = { name: "environment", title: "Environment", icon: "fa-solid fa-cloud-sun-rain", button: true, visible: true, order: 99, onChange: () => open(), onClick: () => open() };
    if (Array.isArray(tokens.tools)) tokens.tools.push(tool);
    else tokens.tools.environment = tool;
});
