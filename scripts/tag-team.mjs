/**
 * Tag Team Rolls for the Constellation form.
 *  - the form's standard attack can be chosen in the system's Tag Team window, whatever weapon is equipped
 *  - the form's abilities can be picked beside it
 *  - Astral tokens, abilities and "next roll" effects are settled once, when the Tag Team is finished:
 *    cancelling it or rolling again costs nothing
 *  - Binary Stars (1 Hope less) and Cosmic Help
 */
import { MOD, loc } from './constants.mjs';
import { broadcastFx, escape } from './util.mjs';
import { rollOutcome } from './compat.mjs';
import * as Stars from './star-chart.mjs';
import * as Auto from './automation.mjs';
import { cosmicReady } from './help.mjs';

const dialogClass = () => game.system.api?.applications?.dialogs?.TagTeamDialog;

/** Characters rolling inside the Tag Team window right now, on this client. */
const rolling = new Set();
/** A roll of the Tag Team window: nothing is spent yet. */
export const isTagTeamRoll = config => rolling.has(config?.actor?.id);

/* -------------------------------------------- */
/*  Choices                                     */
/* -------------------------------------------- */

const chosen = actor => actor.getFlag(MOD, 'tagTeam')?.abilities ?? [];
const setChosen = (actor, abilities) => actor.update({ [`flags.${MOD}.tagTeam.abilities`]: abilities });

/** Put the form's standard attack at the top of the damage options. */
export function addAttackOption(actor, member) {
    const attack = actor?.system?.attack;
    if (!member?.damageRollOptions || !attack || !Stars.inForm(actor)) return;
    const others = member.damageRollOptions.filter(o => o.value !== attack.uuid);
    member.damageRollOptions = [
        {
            value: attack.uuid,
            label: loc('Stars.StandardAttack'),
            group: `✦ ${Stars.chartState(actor).name || loc('Stars.DefaultName')}`,
            baseAction: attack
        },
        ...others
    ];
}

/**
 * What the character pays in Astral tokens when the Tag Team ends.
 * @param {Actor} actor
 * @param {string|null} choice  uuid of the chosen action, or a trait
 * @param {string[]} picked     ids of the chosen abilities
 */
export function plan(actor, choice, picked) {
    const attack = Boolean(choice) && choice === actor.system.attack?.uuid;
    const tokens = Stars.astral(actor);
    const free = attack && Auto.binaryInRange(actor);
    const roll = free || !game.settings.get(MOD, 'autoAstral') ? 0 : 1;
    let left = tokens - roll;
    const abilities = Stars.formAbilities(Stars.constellationStats(Stars.chartState(actor).marked)).map(a => {
        const allowed = attack || !a.withAttack;
        const on = picked.includes(a.id) && allowed && a.cost <= left;
        if (on) left -= a.cost;
        return { ...a, on, allowed };
    });
    for (const a of abilities) a.disabled = !a.on && (!a.allowed || a.cost > left);
    return { attack, tokens, free, roll, abilities, cost: roll + abilities.reduce((n, a) => n + (a.on ? a.cost : 0), 0) };
}

function panel(actor, member) {
    const p = plan(actor, member.rollChoice, chosen(actor));
    const canEdit = actor.isOwner;
    const buttons = p.abilities.map(a => `
        <button type="button" data-wonder-ability="${a.id}" class="${a.on ? 'on' : ''}" aria-pressed="${a.on}" ${!canEdit || a.disabled ? 'disabled' : ''}
            data-tooltip="${escape(a.allowed ? a.text : loc('TagTeam.NeedsAttack'))}">
            <i class="${a.icon}"></i> ${escape(a.short)} <span>${a.cost} ✦</span></button>`);
    const div = document.createElement('div');
    div.className = 'wonder-tagteam';
    div.innerHTML = `
        <div class="head"><i class="fa-solid fa-star"></i> ${loc('TagTeam.Title')}<span>${p.tokens} ✦</span></div>
        ${buttons.length ? `<div class="abilities">${buttons.join('')}</div>` : ''}
        <p>${p.free ? `${loc('TagTeam.Free')} ` : ''}${loc('TagTeam.Cost', { n: p.cost })}</p>`;
    div.addEventListener('click', async ev => {
        const btn = ev.target.closest('[data-wonder-ability]');
        if (!btn) return;
        ev.preventDefault();
        ev.stopPropagation();
        const now = p.abilities.filter(a => a.on).map(a => a.id);
        const id = btn.dataset.wonderAbility;
        await setChosen(actor, now.includes(id) ? now.filter(x => x !== id) : [...now, id]);
    });
    return div;
}

/** Add the form's panel to each member in Constellation form. */
export function onRender(app, element) {
    const root = element instanceof HTMLElement ? element : element?.[0];
    if (!root) return;
    for (const box of root.querySelectorAll('.team-member-container[data-member-key]')) {
        box.querySelector('.wonder-tagteam')?.remove();
        const actor = game.actors.get(box.dataset.memberKey);
        const member = app.party?.system.tagTeam?.members?.[box.dataset.memberKey];
        if (!actor || !member || !Stars.inForm(actor)) continue;
        (box.querySelector('.data-container') ?? box).append(panel(actor, member));
    }
    root.querySelector('.wonder-tagteam-note')?.remove();
    if (app._wonderPair) {
        const note = document.createElement('p');
        note.className = 'wonder-tagteam-note';
        note.textContent = `✦ ${loc('TagTeam.PairCost')}`;
        root.querySelector('.initiator-container')?.after(note);
    }
}

/** The choices or the Astral tokens changed: draw the open Tag Team window again. */
export function refresh(actor) {
    const cls = dialogClass();
    if (!cls || !actor) return;
    for (const app of foundry.applications.instances.values())
        if (app instanceof cls && app.rendered && app.party?.system.tagTeam?.members?.[actor.id]) app.render({ parts: [actor.id] });
}

/* -------------------------------------------- */
/*  Binary Stars: 1 Hope less                   */
/* -------------------------------------------- */

/** Is one of the two the other's Binary Star, close enough for the feature? */
export function areBinaryPair(a, b) {
    const linked = (s, o) => Boolean(s && o) && Stars.inForm(s) && Auto.binaryOf(s) === o && Auto.binaryInRange(s);
    return linked(a, b) || linked(b, a);
}

/** Change the suggested cost only when the pair changes, so a value typed by hand stays. */
function pairCost(app) {
    const [a, b, more] = app.partyMembers.filter(m => m.selected).map(m => game.actors.get(m.id));
    const pair = !more && areBinaryPair(a, b);
    if (pair === Boolean(app._wonderPair) || !app.initiator || app.usesTagTeamHopeCost === false) return;
    const initial = app.party.system.schema.fields.tagTeam.fields.initiator.fields.cost.initial;
    app._wonderPair = pair;
    if (pair && (app.initiator.cost ?? initial) === initial) app.initiator.cost = initial - 1;
    else if (!pair && app.initiator.cost === initial - 1) app.initiator.cost = initial;
}

/* -------------------------------------------- */
/*  End of the Tag Team                         */
/* -------------------------------------------- */

/** What every client needs to settle its own characters, taken before the system clears the Tag Team. */
export function snapshot(party) {
    const data = party.system.tagTeam;
    const members = Object.entries(data.members);
    // The same choice the system makes: the selected roll, else the first one
    const main = members.find(([, m]) => m.selected)?.[1] ?? members[0]?.[1];
    const options = main?.rollData?.options ?? {};
    const outcome = rollOutcome({ evaluated: main?.roll, targets: options.targets, roll: options.roll });
    return {
        fx: 'tagTeamDone',
        outcome,
        initiator: data.initiator?.memberId ?? null,
        members: members.map(([id, m]) => ({ id, choice: m.rollChoice, action: m.actionUuid ?? null }))
    };
}

/** Each client settles the characters it is responsible for. */
export async function settle(msg, isResponsible) {
    const r = msg.outcome;
    for (const m of msg.members) {
        const actor = game.actors.get(m.id);
        if (!actor || !isResponsible(actor)) continue;
        const partner = game.actors.get(msg.members.find(x => x.id !== m.id)?.id);
        if (msg.initiator === m.id && partner && cosmicReady(actor, partner))
            await Stars.setChartFields(actor, { cosmicHelp: true, cosmicUsed: [...Stars.chartState(actor).cosmicUsed, partner.uuid] });

        const isAttack = Boolean(m.choice) && m.choice === actor.system.attack?.uuid;
        const action = isAttack ? actor.system.attack : m.action ? await fromUuid(m.action) : null;
        const config = { actor, action, actionType: 'action', outcome: r, damageDone: true };
        if (Stars.inForm(actor)) {
            const picked = plan(actor, m.choice, chosen(actor)).abilities.filter(a => a.on);
            // Shift: straight to chat, without one more dialog for each
            for (const a of picked) await Stars.useFormAbility(actor, a.id, new MouseEvent('click', { shiftKey: true }));
            if (game.settings.get(MOD, 'autoAstral') && Stars.inForm(actor))
                await Stars.onDualityRoll(config, { binaryFree: Auto.skipAstralForBinary(actor, config) });
        }
        await Auto.fearless(config);
        await Auto.consumeNextRoll(config);
        if (chosen(actor).length) await setChosen(actor, []);
    }
}

/* -------------------------------------------- */
/*  Hooking into the system's window            */
/* -------------------------------------------- */

/** The window has no hooks for its content: wrap the few methods involved, once, keeping the originals. */
export function install(isResponsible, report) {
    const cls = dialogClass();
    if (!cls?.DEFAULT_OPTIONS?.actions?.finishRoll || !cls.prototype._preparePartContext) return false;
    const proto = cls.prototype;
    const original = (cls._wonderOriginal ??= {
        prepare: proto._preparePartContext,
        trait: proto.makeTraitRoll,
        ability: proto.makeAbilityRoll,
        finish: cls.DEFAULT_OPTIONS.actions.finishRoll
    });

    proto._preparePartContext = async function (partId, context, options) {
        try {
            if (partId === 'initialization') pairCost(this);
        } catch (err) { report(err); }
        const out = await original.prepare.call(this, partId, context, options);
        try {
            addAttackOption(game.actors.get(partId), out?.members?.[partId]);
        } catch (err) { report(err); }
        return out;
    };

    for (const [name, fn] of [['makeTraitRoll', original.trait], ['makeAbilityRoll', original.ability]]) {
        if (!fn) continue;
        proto[name] = async function (event, memberKey) {
            rolling.add(memberKey);
            try {
                const result = await fn.call(this, event, memberKey);
                // A standard attack has no item to write its uses on: the system would fail when it settles them
                if (result?.uses && result.action && !result.action.item?.uuid && !result.action.uses?.max) result.uses = { ...result.uses, enabled: false };
                return result;
            } finally {
                rolling.delete(memberKey);
            }
        };
    }

    cls.DEFAULT_OPTIONS.actions.finishRoll = async function (...args) {
        let msg = null;
        try { msg = snapshot(this.party); } catch (err) { report(err); }
        const refused = await original.finish.apply(this, args);
        if (refused || !msg) return refused;
        broadcastFx(msg);
        await settle(msg, isResponsible).catch(report);
    };
    return true;
}
