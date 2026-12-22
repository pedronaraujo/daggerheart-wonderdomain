/**
 * Help an Ally, with everything the Wonder material hangs on it:
 *  - Shared Dreams: two advantage dice, keep the highest, when you shared a dream with the ally
 *  - Cosmic Help: in Constellation form, the next Empyrean Call costs 1 less Hope (once per rest for each ally)
 *  - Twist of Fate: if the ally rolls with Fear, spend an Astral token to make it a roll with Hope
 */
import { MOD, loc } from './constants.mjs';
import { hasFlag, availableItems, resolveActor, pay, gain, chatCard, roll, asOwner, escape } from './util.mjs';
import { hopeFearAutomated, changeFear } from './compat.mjs';
import * as Stars from './star-chart.mjs';
import * as Auto from './automation.mjs';

const HELP_IMG = 'icons/magic/light/explosion-star-small-blue-yellow.webp';

/** Items already on a sheet are not refreshed from the compendium, so older copies are found by name. */
export const hasTwistOfFate = actor =>
    hasFlag(actor, 'twistOfFate') || availableItems(actor).some(i => i.name === 'Twist of Fate');

const sharesDream = (actor, ally) => actor.effects.some(e => !e.disabled && e.getFlag(MOD, 'sharedDream')?.includes(ally.uuid));
export const cosmicReady = (actor, ally) =>
    Stars.inForm(actor) && hasFlag(actor, 'cosmicHelp') && !Stars.chartState(actor).cosmicUsed.includes(ally.uuid);

function allies(actor) {
    return game.actors
        .filter(a => a.type === 'character' && a !== actor && (a.hasPlayerOwner || Auto.tokenOf(a)))
        .sort((a, b) => a.name.localeCompare(b.name));
}

async function pickAlly(actor) {
    const list = allies(actor);
    if (!list.length) return void ui.notifications.warn(loc('Binary.Empty'));
    const targeted = [...(game.user.targets ?? [])].map(t => t.actor);
    const binary = Auto.binaryOf(actor);
    const first = list.find(a => targeted.includes(a)) ?? list.find(a => a === binary) ?? list[0];
    const rows = list.map(a => {
        const notes = [sharesDream(actor, a) && loc('Help.TwoDice'), cosmicReady(actor, a) && 'Cosmic Help'].filter(Boolean);
        return `<label class="wonder-help-row"><input type="radio" name="ally" value="${a.uuid}" ${a === first ? 'checked' : ''}>
            <img src="${a.img}" alt=""><span>${escape(a.name)}</span>
            ${notes.map(n => `<em>${n}</em>`).join('')}</label>`;
    });
    const uuid = await foundry.applications.api.DialogV2.prompt({
        window: { title: loc('Help.Title'), icon: 'fa-solid fa-hand-holding-heart' },
        classes: ['wonder-help-dialog'],
        position: { width: 400 },
        content: `<p>${loc('Help.Intro')}</p><div class="wonder-help-list">${rows.join('')}</div>`,
        ok: { label: loc('Help.Confirm'), callback: (_e, button) => button.form.elements.ally.value },
        rejectClose: false
    });
    return uuid ? fromUuidSync(uuid) : null;
}

export async function helpAlly(actor) {
    actor = resolveActor(actor);
    if (!actor) return ui.notifications.warn(loc('Notify.NoActor'));
    const ally = await pickAlly(actor);
    if (!ally || !(await pay(actor, { hope: 1 }))) return;

    const two = sharesDream(actor, ally);
    const r = await roll(two ? '2d6kh' : '1d6');
    const notes = [];
    if (two) notes.push(loc('Help.SharedDream'));
    if (cosmicReady(actor, ally)) {
        await Stars.setChartFields(actor, { cosmicHelp: true, cosmicUsed: [...Stars.chartState(actor).cosmicUsed, ally.uuid] });
        notes.push(loc('Help.Cosmic'));
    }
    const twist = Stars.inForm(actor) && hasTwistOfFate(actor);
    if (twist) notes.push(loc('Help.TwistReady'));

    // Several helpers: only the highest die counts
    const previous = ally.effects.filter(e => e.getFlag(MOD, 'nextRoll')?.help);
    const best = Math.max(0, ...previous.map(e => Number(e.getFlag(MOD, 'nextRoll').help)));
    const counts = r.total > best;
    if (counts) {
        if (previous.length) await asOwner(ally, 'delete', { type: 'ActiveEffect', ids: previous.map(e => e.id) });
        await Auto.grantNextRoll(ally, {
            name: loc('Help.Effect', { name: actor.name, n: r.total }),
            img: HELP_IMG,
            bonus: r.total,
            help: r.total,
            twist,
            source: actor.uuid
        });
    }
    await chatCard(actor, {
        title: loc('Help.Title'),
        img: HELP_IMG,
        body: `<p class="wonder-big">+${r.total}</p>
               <p>${loc(counts ? 'Help.Body' : 'Help.Lower', { name: escape(ally.name), n: r.total, best })}</p>
               ${notes.map(n => `<p>✦ ${n}</p>`).join('')}`,
        rolls: [r]
    });
}

/** The helped ally rolled with Fear: offer the Stargazer the chance to turn it. */
export async function offerTwist(helperUuid, ally) {
    const helper = helperUuid ? fromUuidSync(helperUuid) : null;
    if (!(helper instanceof Actor) || Stars.astral(helper) < 1) return;
    await chatCard(helper, {
        title: 'Twist of Fate',
        img: 'icons/magic/symbols/runes-star-orange-purple.webp',
        body: `<p>${loc('Help.TwistOffer', { name: escape(ally.name) })}</p>`,
        footer: `<button type="button" data-wonder-action="twistOfFate" data-actor="${helper.uuid}" data-target="${ally.uuid}">
                 <i class="fa-solid fa-star"></i> ${loc('Help.TwistButton')}</button>`,
        compact: true
    });
}

/** @returns {Promise<boolean>} whether the twist happened */
export async function twistOfFate(helper, ally) {
    if (!(ally instanceof Actor)) return false;
    if (Stars.astral(helper) < 1) {
        ui.notifications.warn(loc('Auto.GravityNoTokens'));
        return false;
    }
    await Stars.adjustAstral(helper, -1);
    const auto = hopeFearAutomated();
    if (auto) {
        await gain(ally, { hope: 1 });
        await changeFear(-1);
    }
    await chatCard(helper, {
        title: 'Twist of Fate',
        img: 'icons/magic/symbols/runes-star-orange-purple.webp',
        body: `<p>${loc(auto ? 'Help.TwistDone' : 'Help.TwistDoneManual', { name: escape(ally.name) })}</p>`
    });
    return true;
}
