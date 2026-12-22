import { MOD, FORM_ITEM_ID, SPECIAL, path, loc } from './constants.mjs';
import { rollOutcome, isReaction } from './compat.mjs';
import { pickBinaryStar } from './binary-picker.mjs';
import { announceTransform, FX_STYLES } from './constellation-fx.mjs';
import { SkyEditor, skyLayout } from './sky-editor.mjs';
import {
    DATA, flagValues, hasFlag, spellcast, level, pay, chatCard, roll, resolveActor, hopeValue, escape, queue
} from './util.mjs';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/* -------------------------------------------- */
/*  State                                       */
/* -------------------------------------------- */

export function chartState(actor) {
    const s = actor.getFlag(MOD, 'stars') ?? {};
    return {
        marked: Array.isArray(s.marked) ? s.marked : [],
        name: s.name ?? '',
        extra: Number(s.extra ?? 0),
        binary: s.binary ?? null,
        cosmicHelp: Boolean(s.cosmicHelp),
        cosmicUsed: Array.isArray(s.cosmicUsed) ? s.cosmicUsed : [],
        armorMarks: Number(s.armorMarks ?? 0),
        fx: s.fx ?? null,
        sky: s.sky ?? null,
        formToken: s.formToken ?? null
    };
}

export function starBudget(actor) {
    const blessings = flagValues(actor, 'extraStars').reduce((a, b) => a + Number(b || 0), 0);
    const st = chartState(actor);
    return { level: level(actor), blessings, extra: st.extra, total: level(actor) + blessings + st.extra };
}

function adjacency() {
    const adj = {};
    for (const [a, b] of DATA.starChart.edges) {
        (adj[a] ??= new Set()).add(b);
        (adj[b] ??= new Set()).add(a);
    }
    return adj;
}

/** Stars that may be marked next (connected to the start or a marked star). */
export function availableStars(marked) {
    const adj = adjacency();
    const lit = new Set([DATA.starChart.start, ...marked]);
    const out = new Set();
    for (const id of lit) for (const n of adj[id] ?? []) if (!lit.has(n)) out.add(n);
    return out;
}

/** Whether every marked star stays connected to the start without `removed`. */
function staysConnected(marked, removed) {
    const adj = adjacency();
    const keep = new Set(marked.filter(m => m !== removed));
    const seen = new Set([DATA.starChart.start]);
    const queue = [DATA.starChart.start];
    while (queue.length) {
        const cur = queue.shift();
        for (const n of adj[cur] ?? []) {
            if (keep.has(n) && !seen.has(n)) {
                seen.add(n);
                queue.push(n);
            }
        }
    }
    return [...keep].every(k => seen.has(k));
}

/** Shortest chain of unmarked stars that leads to `id` (including it), or [] if it is already lit. */
export function pathTo(marked, id) {
    const adj = adjacency();
    const lit = new Set([DATA.starChart.start, ...marked]);
    if (lit.has(id)) return [];
    const from = new Map([...lit].map(l => [l, null]));
    const line = [...lit];
    while (line.length) {
        const cur = line.shift();
        if (cur === id) break;
        for (const n of adj[cur] ?? []) {
            if (from.has(n)) continue;
            from.set(n, cur);
            line.push(n);
        }
    }
    const out = [];
    for (let cur = id; cur && !lit.has(cur); cur = from.get(cur)) out.unshift(cur);
    return out;
}

/** What marking this star would change, in one line. */
function starPreview(node, marked) {
    const now = constellationStats(marked);
    const then = constellationStats([...marked, node.id]);
    if (node.type === 'rangeUp') {
        if (now.range === then.range) return loc('Stars.AlreadyMax', { value: now.rangeLabel });
        return loc('Stars.PreviewRange', { from: now.rangeLabel, to: then.rangeLabel });
    }
    if (node.type === 'dieUp' && now.die === then.die) return loc('Stars.AlreadyMax', { value: now.die });
    if (node.type === 'dieUp' || node.type === 'dmg2') return loc('Stars.PreviewDamage', { from: now.display, to: then.display });
    return DATA.starChart.types[node.type].text;
}

/** Aggregate the bonuses granted by the marked stars. */
export function constellationStats(marked) {
    const nodes = Object.fromEntries(DATA.starChart.nodes.map(n => [n.id, n]));
    const count = t => marked.filter(m => nodes[m]?.type === t).length;
    const { range, die } = DATA.starChart.steps;
    const stats = {
        range: range[Math.min(count('rangeUp'), range.length - 1)],
        die: die[Math.min(count('dieUp'), die.length - 1)],
        damageBonus: 2 * count('dmg2'),
        evasion: count('evasion'),
        armor: count('armor'),
        hope: count('hope'),
        reliable: count('reliable') > 0,
        fly: count('fly') > 0,
        magicRes: count('magicRes') > 0,
        healAlly: count('healAlly') > 0,
        teleport: count('teleport') > 0,
        extraTarget: count('extraTarget') > 0,
        vulnerable: count('vulnerable') > 0
    };
    stats.rangeLabel = loc(`Range.${stats.range}`);
    stats.formula = `@prof${stats.die}${stats.damageBonus ? ` + ${stats.damageBonus}` : ''}`;
    stats.display = `${stats.die}${stats.damageBonus ? `+${stats.damageBonus}` : ''}`;
    return stats;
}

export const formItem = actor => actor?.items.get(FORM_ITEM_ID) ?? null;
export const inForm = actor => Boolean(formItem(actor));
export const astral = actor => formItem(actor)?.system.resource?.value ?? 0;

/* -------------------------------------------- */
/*  Mutations                                   */
/* -------------------------------------------- */

const formKey = actor => `form:${actor.uuid}`;

export function toggleStar(actor, id) {
    return queue(formKey(actor), async () => {
        const { marked: before } = chartState(actor);
        if (id === DATA.starChart.start) return;
        let marked;
        if (before.includes(id)) {
            if (!staysConnected(before, id)) return void ui.notifications.warn(loc('Stars.WouldDisconnect'));
            marked = before.filter(m => m !== id);
        } else {
            if (!availableStars(before).has(id)) return void ui.notifications.warn(loc('Stars.NotConnected'));
            const budget = starBudget(actor);
            if (before.length >= budget.total && !game.user.isGM)
                return void ui.notifications.warn(loc('Stars.NoBudget', { n: budget.total }));
            marked = [...before, id];
        }
        await setChartFields(actor, { marked });
        await rebuildForm(actor);
    });
}

/** Write only the fields given: two changes at the same time never undo each other. */
export async function setChartFields(actor, values) {
    await actor.update(Object.fromEntries(Object.entries(values).map(([k, v]) => [`flags.${MOD}.stars.${k}`, v])));
}

export async function setChartField(actor, key, value) {
    await setChartFields(actor, { [key]: value });
    if (key === 'name') await refreshForm(actor);
}

function buildFormItem(actor, astralValue) {
    const st = chartState(actor);
    const stats = constellationStats(st.marked);
    const name = st.name?.trim() || loc('Stars.DefaultName');
    const img = 'icons/magic/light/explosion-star-glow-blue-purple.webp';
    const vulnId = 'wndFormVulnerab1';

    const changes = [
        {
            type: 'standardAttack',
            priority: 0,
            phase: 'initial',
            value: {
                name: `${name} — ${loc('Stars.StandardAttack')}`,
                img: 'icons/magic/light/projectiles-star-purple.webp',
                trait: 'spellcast',
                damageTypes: ['magical'],
                attackRange: stats.range,
                damageFormula: stats.formula
            }
        }
    ];
    const add = (key, value, type = 'add') => changes.push({ key, type, value, priority: 30, phase: 'initial' });
    if (stats.evasion) add('system.evasion', stats.evasion);
    if (stats.hope) add('system.resources.hope.max', stats.hope);
    if (stats.magicRes) add('system.resistance.magical.resistance', 1, 'override');
    if (stats.reliable) add('system.attack.roll.bonus', 1, 'override');
    if (stats.armor)
        changes.push({
            type: 'armor',
            priority: 20,
            phase: 'initial',
            // Armor slots stay marked after the form ends, so they come back marked
            value: { current: Math.min(st.armorMarks, stats.armor), max: String(stats.armor), damageThresholds: null, interaction: 'none' }
        });

    const effect = {
        _id: 'wndFormEffect001',
        name: loc('Stars.FormEffect', { name }),
        img,
        type: 'base',
        transfer: true,
        disabled: false,
        statuses: stats.fly ? ['fly'] : [],
        description: `<p>${loc('Stars.FormEffectHint')}</p>`,
        system: { changes, duration: { description: '', type: '' }, conditionals: [] },
        flags: { [MOD]: { constellation: true } }
    };
    const vulnEffect = {
        _id: vulnId,
        name: 'Vulnerable (Starbreak)',
        img: 'icons/magic/light/explosion-star-small-teal.webp',
        type: 'base',
        transfer: false,
        statuses: ['vulnerable'],
        system: { changes: [], duration: { description: '', type: 'temporary' }, conditionals: [] }
    };

    const baseAction = (id, name, type, extra = {}) => ({
        _id: id,
        type,
        name,
        systemPath: 'actions',
        description: '',
        chatDisplay: true,
        actionType: 'action',
        cost: [],
        uses: { value: null, max: '', recovery: null, consumeOnSuccess: false },
        img: 'icons/magic/symbols/star-yellow.webp',
        range: '',
        target: { type: 'self', amount: null },
        effects: [],
        triggers: [],
        areas: [],
        baseAction: false,
        originItem: { type: 'itemCollection' },
        ...extra
    });
    const astralCost = n => [{ key: 'resource', itemId: FORM_ITEM_ID, value: n, scalable: false, step: null, consumeOnSuccess: false }];
    const actions = {};
    actions[SPECIAL.empyrean] = baseAction(SPECIAL.empyrean, 'Empyrean Call', 'effect', {
        img: 'icons/magic/light/explosion-star-large-blue-yellow.webp',
        description: '<p>Spend 3 Hope to gain 1d4 Astral tokens.</p>'
    });
    actions[SPECIAL.starChart] = baseAction(SPECIAL.starChart, loc('Stars.OpenChart'), 'effect', {
        img: 'icons/magic/symbols/runes-star-pentagon-blue.webp',
        chatDisplay: false
    });
    actions[SPECIAL.constellation] = baseAction(SPECIAL.constellation, loc('Stars.Leave'), 'effect', {
        img: 'icons/magic/light/explosion-star-small-blue-yellow.webp',
        chatDisplay: false
    });
    if (stats.healAlly)
        actions.wndFormAstrlMend = baseAction('wndFormAstrlMend', 'Astral Mend', 'healing', {
            img: 'icons/magic/life/heart-hand-gold-green-light.webp',
            description: `<p>${DATA.starChart.types.healAlly.text}</p>`,
            cost: astralCost(2),
            range: 'veryClose',
            target: { type: 'friendly', amount: 1 },
            roll: { type: null, trait: null, difficulty: null, bonus: null, advState: 'neutral', diceRolling: { multiplier: 'prof', flatMultiplier: 1, dice: 'd6', compare: null, treshold: null }, useDefault: false },
            damage: {
                main: null,
                resources: {
                    hitPoints: {
                        value: { custom: { enabled: true, formula: '1' }, multiplier: 'flat', flatMultiplier: 1, dice: 'd6', bonus: null },
                        applyTo: 'hitPoints', base: false, resultBased: false, valueAlt: null, fullRestore: false, itemId: null
                    }
                }
            }
        });
    if (stats.teleport)
        actions.wndFormStarStep1 = baseAction('wndFormStarStep1', 'Star Step', 'effect', {
            img: 'icons/magic/control/buff-flight-wings-runes-blue-white.webp',
            description: `<p>${DATA.starChart.types.teleport.text}</p>`,
            cost: astralCost(1),
            range: 'far'
        });
    if (stats.extraTarget)
        actions.wndFormTwinStrik = baseAction('wndFormTwinStrik', 'Twin Strike', 'effect', {
            img: 'icons/magic/light/projectiles-trio-pink.webp',
            description: `<p>${DATA.starChart.types.extraTarget.text}</p>`,
            cost: astralCost(1),
            target: { type: 'hostile', amount: 1 }
        });
    if (stats.vulnerable)
        actions.wndFormStarbreak = baseAction('wndFormStarbreak', 'Starbreak', 'effect', {
            img: 'icons/magic/light/explosion-star-small-teal.webp',
            description: `<p>${DATA.starChart.types.vulnerable.text}</p>`,
            cost: astralCost(1),
            target: { type: 'hostile', amount: 1 },
            effects: [{ _id: vulnId, onSave: false }]
        });

    const features = st.marked
        .map(id => DATA.starChart.nodes.find(n => n.id === id))
        .filter(Boolean)
        .map(n => `<li>${DATA.starChart.types[n.type].text}</li>`)
        .join('');

    return {
        _id: FORM_ITEM_ID,
        name: `✦ ${name}`,
        type: 'feature',
        img,
        system: {
            description:
                `<p><strong>${loc('Stars.StandardAttack')}:</strong> ${stats.rangeLabel} · Spellcast · ${stats.display} magic (Proficiency)` +
                `${stats.reliable ? ' · Reliable' : ''}</p><ul>${features}</ul>` +
                `<p><em>${loc('Stars.AstralHint')}</em></p>`,
            featureForm: 'action',
            resource: {
                type: 'simple',
                value: Math.max(0, Math.min(6, astralValue)),
                max: '6',
                icon: 'fa-solid fa-star',
                recovery: null,
                progression: 'increasing',
                diceStates: {},
                dieFaces: 'd4'
            },
            actions,
            attribution: { source: 'Wonder Domain' },
            granter: null,
            actorResources: []
        },
        effects: [effect, vulnEffect],
        flags: { [MOD]: { constellationForm: true } }
    };
}

const entering = new Set();

export async function enterForm(actor) {
    if (inForm(actor) || entering.has(actor.uuid)) return;
    entering.add(actor.uuid);
    try {
        await embody(actor);
    } finally {
        entering.delete(actor.uuid);
    }
}

async function embody(actor) {
    // Binary Stars: choose the ally (and the look of the form) before paying the cost
    let choice = null;
    if (hasFlag(actor, 'binaryStars')) {
        choice = await pickBinaryStar(actor, { mode: 'enter' });
        if (!choice) return;
    }
    if (!(await pay(actor, { stress: 1 }))) return;
    if (choice) await setChartFields(actor, { binary: choice.binary ?? null, fx: choice.fx });
    const tokens = Math.max(1, spellcast(actor));
    announceTransform(actor);
    await queue(formKey(actor), async () => {
        if (!inForm(actor)) await actor.createEmbeddedDocuments('Item', [buildFormItem(actor, tokens)], { keepId: true });
    });
    const st = chartState(actor);
    const stats = constellationStats(st.marked);
    const binary = choice?.binary ? fromUuidSync(choice.binary) : null;
    await chatCard(actor, {
        title: loc('Stars.EnterTitle', { name: escape(st.name || loc('Stars.DefaultName')) }),
        img: 'icons/magic/light/explosion-star-glow-blue-purple.webp',
        body: `<p>${loc('Stars.EnterBody', { n: tokens })}</p>
               ${binary ? `<p><i class="fa-solid fa-circle-nodes"></i> ${loc('Binary.Chosen', { name: escape(binary.name) })}</p>` : ''}
               <p class="wonder-chip-row"><span class="wonder-chip">${stats.rangeLabel}</span>
               <span class="wonder-chip">${stats.display}</span>
               ${stats.evasion ? `<span class="wonder-chip">+${stats.evasion} ${loc('Chip.Evasion')}</span>` : ''}
               ${stats.fly ? `<span class="wonder-chip">${loc('Chip.Flight')}</span>` : ''}
               ${stats.magicRes ? `<span class="wonder-chip">${loc('Chip.MagicRes')}</span>` : ''}</p>`
    });
}

export async function leaveForm(actor, reason = '') {
    // Two triggers (last token and last Hit Point, a double click) must not delete the form twice
    const left = await queue(formKey(actor), async () => {
        const item = formItem(actor);
        if (!item) return false;
        const marks = armorMarks(item);
        if (marks !== chartState(actor).armorMarks) await setChartFields(actor, { armorMarks: marks });
        await item.delete();
        // Hope slots granted by the Star Chart are lost with the form
        const hope = actor.system.resources?.hope;
        if (hope && hope.value > hope.max) await actor.update({ 'system.resources.hope.value': hope.max });
        return true;
    });
    if (!left) return;
    await chatCard(actor, {
        title: loc('Stars.LeaveTitle'),
        img: 'icons/magic/light/explosion-star-small-blue-yellow.webp',
        body: `<p>${reason || loc('Stars.LeaveBody')}</p>`,
        compact: true
    });
}

/* -------------------------------------------- */
/*  Form token                                  */
/* -------------------------------------------- */

const TOKENIZER = 'vtta-tokenizer';
export const tokenizerActive = () => Boolean(game.modules.get(TOKENIZER)?.active);

/** Tokens of this actor in every scene. */
function tokensOf(actor) {
    return game.scenes.contents.flatMap(sc => sc.tokens.filter(t => t.actor === actor || (t.actorLink && t.actorId === actor.id)));
}

/** Put the form image on a token, or give it back its own. Works with and without the dynamic token ring. */
export async function swapToken(tok, actor, on) {
    if (!tok.isOwner) return;
    const img = chartState(actor).formToken;
    const raw = tok.getFlag(MOD, 'formOriginal');
    const saved = typeof raw === 'string' ? { src: raw } : raw; // up to 1.3 only the path was kept
    if (on && img) {
        if (tok.texture.src === img) return;
        const original = saved ?? { src: tok.texture.src, ring: tok.ring?.subject?.texture ?? null };
        const update = { 'texture.src': img, [`flags.${MOD}.formOriginal`]: original };
        if (tok.ring?.enabled) update['ring.subject.texture'] = img;
        await tok.update(update);
    } else if (!on && saved?.src) {
        const update = { 'texture.src': saved.src };
        if ('ring' in saved) update['ring.subject.texture'] = saved.ring;
        await tok.update(update);
        await tok.unsetFlag(MOD, 'formOriginal');
    }
}

export async function applyFormToken(actor, on) {
    for (const tok of tokensOf(actor)) {
        try {
            await swapToken(tok, actor, on);
        } catch (err) {
            console.warn(`${MOD} | form token`, err);
        }
    }
}

/** Choose the form token image; with Tokenizer installed, build it there. */
export async function chooseFormToken(actor) {
    const FP = foundry.applications.apps?.FilePicker?.implementation ?? FilePicker;
    const src = await new Promise(resolve => {
        const fp = new FP({ type: 'image', current: chartState(actor).formToken ?? '', callback: resolve });
        fp.render(true);
    });
    if (!src) return;
    let img = src;
    if (tokenizerActive()) {
        const api = game.modules.get(TOKENIZER).api ?? window.Tokenizer;
        img = await new Promise(resolve => {
            try {
                api.launch({ name: actor.name, type: 'pc', avatarFilename: src, nameSuffix: '-constellation' }, res => resolve(res?.tokenFilename ?? null));
            } catch (err) {
                console.warn(`${MOD} | Tokenizer`, err);
                resolve(src);
            }
        });
        if (!img) return;
    }
    await setChartFields(actor, { formToken: img });
    if (inForm(actor)) await applyFormToken(actor, true);
}

export async function clearFormToken(actor) {
    if (inForm(actor)) await applyFormToken(actor, false);
    await setChartFields(actor, { formToken: null });
}

export async function toggleConstellation(actor) {
    actor = resolveActor(actor);
    if (!actor) return;
    return inForm(actor) ? leaveForm(actor) : enterForm(actor);
}

export const refreshForm = actor => queue(formKey(actor), () => rebuildForm(actor));

/** Armor slots of the Constellation that are marked right now. */
const armorMarks = item =>
    item.effects.get('wndFormEffect001')?.toObject().system.changes.find(c => c.type === 'armor')?.value?.current ?? 0;

/** Bring the active form up to date with the Star Chart, in place: tokens and marked Armor slots are kept. */
async function rebuildForm(actor) {
    const item = formItem(actor);
    if (!item) return;
    const next = buildFormItem(actor, astral(actor));
    const current = item.toObject();

    const actions = {};
    for (const [id, data] of Object.entries(next.system.actions)) if (!current.system.actions?.[id]) actions[id] = data;
    for (const id of Object.keys(current.system.actions ?? {})) if (!next.system.actions[id]) actions[id] = _del;
    const update = { name: next.name, 'system.description': next.system.description };
    if (Object.keys(actions).length) update['system.actions'] = actions;
    await item.update(update);

    const [formEffect, vulnerable] = next.effects;
    const effect = item.effects.get(formEffect._id);
    if (effect) {
        const marks = armorMarks(item);
        const armor = formEffect.system.changes.find(c => c.type === 'armor');
        if (armor) armor.value.current = Math.min(marks, Number(armor.value.max));
        await effect.update({ name: formEffect.name, statuses: formEffect.statuses, 'system.changes': formEffect.system.changes });
    } else await item.createEmbeddedDocuments('ActiveEffect', [formEffect], { keepId: true });
    if (!item.effects.has(vulnerable._id)) await item.createEmbeddedDocuments('ActiveEffect', [vulnerable], { keepId: true });
}

export function adjustAstral(actor, delta, extra = {}) {
    return queue(formKey(actor), async () => {
        const item = formItem(actor);
        if (!item) return 0;
        const value = Math.max(0, Math.min(6, astral(actor) + delta));
        await item.update({ 'system.resource.value': value, ...extra });
        return value;
    });
}

export async function empyreanCall(actor) {
    actor = resolveActor(actor);
    if (!inForm(actor)) {
        ui.notifications.warn(loc('Stars.NeedForm'));
        return;
    }
    const st = chartState(actor);
    const cost = st.cosmicHelp ? 2 : 3;
    if (!(await pay(actor, { hope: cost }))) return;
    const r = await roll('1d4');
    const before = astral(actor);
    const after = await adjustAstral(actor, r.total);
    if (st.cosmicHelp) await setChartField(actor, 'cosmicHelp', false);
    await chatCard(actor, {
        title: 'Empyrean Call',
        img: 'icons/magic/light/explosion-star-large-blue-yellow.webp',
        body: `<p>${loc('Stars.EmpyreanBody', { cost, roll: r.total, before, after })}</p>`,
        rolls: [r]
    });
}

async function chooseBinaryStar(actor) {
    const before = chartState(actor).binary;
    const choice = await pickBinaryStar(actor, { mode: 'change' });
    if (!choice) return;
    await setChartFields(actor, choice.binary === undefined ? { fx: choice.fx } : { binary: choice.binary ?? null, fx: choice.fx });
    if (inForm(actor) && choice.binary && choice.binary !== before) announceTransform(actor);
}

export async function setFxStyle(actor, style) {
    if (!FX_STYLES.some(s => s.id === style)) return;
    await setChartFields(actor, { fx: style });
}

/* -------------------------------------------- */
/*  Automation                                  */
/* -------------------------------------------- */

const isStandardAttack = action =>
    Boolean(action) && (action.id ?? action._id) === (CONFIG.DH?.ACTOR?.standardAttackId ?? '000BASEATTACK000');

/** Characters whose standard attack hit (or may have) and still has damage to roll, on this client. */
const damagePending = new Set();

/** Spend an Astral token for each action roll made in Constellation form. */
export async function onDualityRoll(config, { binaryFree = false } = {}) {
    const actor = config?.actor;
    if (!actor?.isOwner || !inForm(actor) || config.companion || isReaction(config)) return;
    if (isFading(actor)) return leaveForm(actor, loc('Stars.OutOfTokens'));

    const { success, withHope } = rollOutcome(config);
    // A finished Tag Team Roll already has its damage
    const awaitsDamage = isStandardAttack(config.action) && success !== false && !config.damageDone;
    if (awaitsDamage) damagePending.add(actor.uuid);
    else damagePending.delete(actor.uuid);
    const oddsApply = withHope && hasFlag(actor, 'againstTheOdds');

    if (binaryFree)
        return chatCard(actor, {
            title: 'Binary Stars',
            img: 'icons/magic/light/projectiles-star-purple.webp',
            body: `<p>${loc('Stars.BinaryFree')}</p>`,
            compact: true
        });
    if (oddsApply && success === false)
        return chatCard(actor, {
            title: 'Against the Odds',
            img: 'icons/magic/symbols/question-stone-yellow.webp',
            body: `<p>${loc('Stars.AgainstOdds')}</p>`,
            compact: true
        });

    // The last token of a standard attack that may still roll damage: the form stays until that damage is rolled,
    // otherwise the damage button in chat would use the character's unarmed attack.
    const fading = astral(actor) === 1 && awaitsDamage;
    const left = await adjustAstral(actor, -1, fading ? { [`flags.${MOD}.fading`]: true } : {});
    const refund = oddsApply && success === null ? 'Stars.OddsRefund' : 'Stars.Refund';
    await chatCard(actor, {
        title: loc('Stars.TokenSpentTitle'),
        img: 'icons/magic/symbols/star-yellow.webp',
        body: `<p>${loc(fading ? 'Stars.Fading' : 'Stars.TokenSpent', { n: left })}</p>`,
        footer: `<button type="button" data-wonder-action="refundAstral" data-actor="${actor.uuid}">
                 <i class="fa-solid fa-rotate-left"></i> ${loc(refund)}</button>`,
        compact: true
    });
}

/** The form has no tokens left and is only waiting for the damage of its last attack. */
export const isFading = actor => Boolean(formItem(actor)?.getFlag(MOD, 'fading')) && astral(actor) === 0;

/** After the damage of the last attack is rolled, the Constellation goes out. */
export async function onDamageRolled(config) {
    const actor = config?.actor;
    if (!actor?.isOwner || !isStandardAttack(config.action)) return;
    damagePending.delete(actor.uuid);
    if (isFading(actor)) await leaveForm(actor, loc('Stars.OutOfTokens'));
}

/** Leave the form when the Astral tokens run out (however they were spent). */
export async function onItemUpdate(item, changes) {
    if (item.id !== FORM_ITEM_ID || !(item.parent instanceof Actor)) return;
    const value = foundry.utils.getProperty(changes, 'system.resource.value');
    if (value === undefined || game.user !== firstOwner(item.parent)) return;
    if (value > 0) {
        if (item.getFlag(MOD, 'fading')) await item.unsetFlag(MOD, 'fading');
        return;
    }
    if (item.getFlag(MOD, 'fading')) return;
    // Twin Strike or Starbreak took the last token between the attack and its damage
    if (damagePending.has(item.parent.uuid)) await item.setFlag(MOD, 'fading', true);
    else await leaveForm(item.parent, loc('Stars.OutOfTokens'));
}

/** Drop out of the form when the last Hit Point is marked. */
export async function onActorUpdate(actor, changes) {
    if (!inForm(actor) || game.user !== firstOwner(actor)) return;
    const hp = foundry.utils.getProperty(changes, 'system.resources.hitPoints.value');
    if (hp === undefined) return;
    const max = actor.system.resources?.hitPoints?.max;
    if (max && hp >= max) await leaveForm(actor, loc('Stars.LastHitPoint'));
}

export function firstOwner(actor) {
    const active = game.users.filter(u => u.active && !u.isGM && actor.testUserPermission(u, 'OWNER'));
    return active[0] ?? game.users.activeGM ?? game.user;
}

/* -------------------------------------------- */
/*  Application                                 */
/* -------------------------------------------- */

/** Abilities the marked stars give to the form, with their Astral cost. */
export function formAbilities(stats) {
    const t = DATA.starChart.types;
    return [
        stats.healAlly && { id: 'wndFormAstrlMend', ...t.healAlly, cost: 2 },
        stats.teleport && { id: 'wndFormStarStep1', ...t.teleport, cost: 1 },
        stats.extraTarget && { id: 'wndFormTwinStrik', ...t.extraTarget, cost: 1, withAttack: true },
        stats.vulnerable && { id: 'wndFormStarbreak', ...t.vulnerable, cost: 1, withAttack: true }
    ].filter(Boolean);
}

export async function useFormAbility(actor, id, event) {
    const action = formItem(actor)?.system.actions.get(id);
    if (!action) return ui.notifications.warn(loc('Stars.NeedForm'));
    return action.use(event);
}

export class StarChartApp extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(actor, options = {}) {
        super({ id: `wonder-starchart-${actor.id}`, ...options });
        this.actor = actor;
    }

    static DEFAULT_OPTIONS = {
        classes: ['wonder-app', 'wonder-starchart'],
        window: { icon: 'fa-solid fa-star', resizable: true },
        position: { width: 860, height: 'auto' },
        actions: {
            star: StarChartApp.#onStar,
            form: StarChartApp.#onForm,
            empyrean: StarChartApp.#onEmpyrean,
            astral: StarChartApp.#onAstral,
            attack: StarChartApp.#onAttack,
            binary: StarChartApp.#onBinary,
            help: StarChartApp.#onHelp,
            cosmic: StarChartApp.#onCosmic,
            extra: StarChartApp.#onExtra,
            ability: StarChartApp.#onAbility,
            fxStyle: StarChartApp.#onFxStyle,
            customSky: StarChartApp.#onCustomSky,
            formToken: StarChartApp.#onFormToken,
            formTokenClear: StarChartApp.#onFormTokenClear
        }
    };

    static PARTS = { main: { template: path('templates/star-chart.hbs') } };

    get title() {
        return `${loc('Stars.Title')} — ${this.actor.name}`;
    }

    async _prepareContext() {
        const actor = this.actor;
        const st = chartState(actor);
        const avail = availableStars(st.marked);
        const lit = new Set([DATA.starChart.start, ...st.marked]);
        const sky = skyLayout(actor);
        const nodes = DATA.starChart.nodes.map(base => {
            const [x, y] = sky ? sky.at(base.id) : [base.x, base.y];
            const n = { ...base, x, y };
            const type = DATA.starChart.types[n.type];
            const state = n.id === DATA.starChart.start ? 'start' : lit.has(n.id) ? 'marked' : avail.has(n.id) ? 'available' : 'locked';
            const labelLeft = n.x > 260;
            const steps = state === 'locked' ? pathTo(st.marked, n.id).length : 0;
            return {
                ...n,
                state,
                title: n.type === 'start' ? loc('Stars.Start') : type.short,
                info: state === 'locked' || state === 'available' ? starPreview(n, st.marked) : type.text,
                hint: state === 'start' ? '' : state === 'locked' ? loc('Stars.HintLocked', { n: steps }) : loc(`Stars.Hint.${state}`),
                icon: type.icon,
                short: type.short,
                text: type.text,
                lx: labelLeft ? n.x - 14 : n.x + 14,
                anchor: labelLeft ? 'end' : 'start'
            };
        });
        const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
        const edges = DATA.starChart.edges.map(([a, b]) => {
            const A = byId[a], B = byId[b];
            const state = lit.has(a) && lit.has(b) ? 'lit' : lit.has(a) || lit.has(b) ? 'reach' : 'dim';
            return { a, b, x1: A.x, y1: A.y, x2: B.x, y2: B.y, state };
        });
        const stats = constellationStats(st.marked);
        const budget = starBudget(actor);
        const form = formItem(actor);
        const tokens = form?.system.resource?.value ?? 0;
        const binaryActor = st.binary ? fromUuidSync(st.binary) : null;
        return {
            actor,
            editable: actor.isOwner,
            isGM: game.user.isGM,
            nodes,
            edges,
            sky,
            viewBox: sky ? `0 0 ${sky.W} ${sky.H}` : '-40 -24 520 640',
            showLabels: sky ? sky.labels : true,
            formTokenHint: loc(tokenizerActive() ? 'FormToken.HintTokenizer' : 'FormToken.Hint'),
            st,
            stats,
            budget,
            used: st.marked.length,
            remaining: Math.max(0, budget.total - st.marked.length),
            over: st.marked.length > budget.total,
            inForm: Boolean(form),
            fading: isFading(actor),
            customOpen: this.customOpen,
            pips: Array.from({ length: 6 }, (_, i) => ({ i, on: i < tokens })),
            tokens,
            hope: hopeValue(actor),
            spellcast: spellcast(actor),
            startTokens: Math.max(1, spellcast(actor)),
            hasBinary: hasFlag(actor, 'binaryStars'),
            binaryName: binaryActor?.name ?? null,
            hasCosmicHelp: hasFlag(actor, 'cosmicHelp'),
            fxStyles: FX_STYLES.map(x => ({ ...x, label: loc(`Fx.${x.id}`), on: x.id === (FX_STYLES.some(y => y.id === st.fx) ? st.fx : FX_STYLES[0].id) })),
            empyreanCost: st.cosmicHelp ? 2 : 3,
            abilities: formAbilities(stats)
        };
    }

    _onRender(context, options) {
        super._onRender?.(context, options);
        const html = this.element;
        const info = html.querySelector('.wonder-star-info');
        const idle = info?.innerHTML ?? '';
        const stars = [...html.querySelectorAll('.wonder-star')];
        const edges = [...html.querySelectorAll('.wonder-edge')];

        const show = el => {
            info.innerHTML = `<strong>${escape(el.dataset.title)}</strong><span>${escape(el.dataset.info)}</span><small>${escape(el.dataset.hint)}</small>`;
            const { marked } = chartState(this.actor);
            const path = pathTo(marked, el.dataset.id);
            const lit = new Set([DATA.starChart.start, ...marked]);
            for (const s of stars) s.classList.toggle('on-path', path.includes(s.dataset.id));
            // one line per step: from the lit star that starts the path to each next star
            const steps = new Set();
            path.forEach((id, i) => {
                const prev = i ? path[i - 1] : [...adjacency()[id]].find(n => lit.has(n));
                steps.add(`${prev}|${id}`).add(`${id}|${prev}`);
            });
            for (const e of edges) e.classList.toggle('on-path', steps.has(`${e.dataset.a}|${e.dataset.b}`));
        };
        const clear = () => {
            info.innerHTML = idle;
            for (const el of [...stars, ...edges]) el.classList.remove('on-path');
        };
        const unmark = el => {
            if (this.actor.isOwner && chartState(this.actor).marked.includes(el.dataset.id)) toggleStar(this.actor, el.dataset.id);
        };
        for (const el of stars) {
            el.addEventListener('pointerenter', () => show(el));
            el.addEventListener('pointerleave', clear);
            el.addEventListener('focus', () => show(el));
            el.addEventListener('blur', clear);
            el.addEventListener('contextmenu', ev => { ev.preventDefault(); unmark(el); });
            el.addEventListener('keydown', ev => {
                if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
                if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); ev.stopPropagation(); unmark(el); }
            });
        }
        // The window is drawn again after each star: keep the keyboard where it was
        if (this.focusStar) stars.find(el => el.dataset.id === this.focusStar)?.focus({ preventScroll: true });
        this.focusStar = null;
        html.querySelector('input[name="constellationName"]')?.addEventListener('change', ev =>
            setChartField(this.actor, 'name', ev.target.value)
        );
        html.querySelector('details.wonder-custom')?.addEventListener('toggle', ev => (this.customOpen = ev.target.open));
    }

    /** Runs before the old content is removed: afterwards the browser has already dropped the focus. */
    _preSyncPartState(partId, newElement, priorElement, state) {
        super._preSyncPartState(partId, newElement, priorElement, state);
        this.focusStar = priorElement.querySelector('.wonder-star:focus')?.dataset.id ?? null;
    }

    static async #onStar(_event, target) {
        if (!this.actor.isOwner) return;
        const id = target.dataset.id;
        if (chartState(this.actor).marked.includes(id)) return; // right-click to unmark
        await toggleStar(this.actor, id);
    }

    static async #onForm() {
        await toggleConstellation(this.actor);
    }

    static async #onEmpyrean() {
        await empyreanCall(this.actor);
    }

    static async #onAstral(_event, target) {
        await adjustAstral(this.actor, Number(target.dataset.delta));
    }

    static async #onAttack(event) {
        const attack = this.actor.system.attack;
        if (!attack) return;
        await attack.use(event);
    }

    static async #onBinary() {
        await chooseBinaryStar(this.actor);
    }

    static async #onHelp() {
        await game.modules.get(MOD).api.helpAlly(this.actor);
    }

    static async #onCosmic() {
        await setChartField(this.actor, 'cosmicHelp', !chartState(this.actor).cosmicHelp);
    }

    static async #onAbility(event, target) {
        await useFormAbility(this.actor, target.dataset.id, event);
    }

    static async #onFormToken() {
        if (this.actor.isOwner) await chooseFormToken(this.actor);
    }

    static async #onFormTokenClear() {
        if (this.actor.isOwner) await clearFormToken(this.actor);
    }

    static #onCustomSky() {
        if (this.actor.isOwner) SkyEditor.open(this.actor);
    }

    static async #onFxStyle(_event, target) {
        if (!this.actor.isOwner) return;
        await setFxStyle(this.actor, target.dataset.style);
    }

    static async #onExtra(_event, target) {
        if (!game.user.isGM) return;
        const st = chartState(this.actor);
        await setChartField(this.actor, 'extra', st.extra + Number(target.dataset.delta));
    }
}

export function openStarChart(actor) {
    actor = resolveActor(actor);
    if (!actor) return ui.notifications.warn(loc('Notify.NoActor'));
    const app = foundry.applications.instances.get(`wonder-starchart-${actor.id}`) ?? new StarChartApp(actor);
    return app.render({ force: true });
}
