/**
 * What ends by itself: enchantments at the end of the scene, crafted copies on a long rest,
 * Cosmic Help on any rest, Glimpse dice at the end of the session.
 * Follows the system's own Rest window and the GM's "refresh" menu.
 */
import { MOD, loc } from './constants.mjs';
import { hasWonder, chatCard, escape } from './util.mjs';
import * as Stars from './star-chart.mjs';
import * as Ench from './enchanting.mjs';
import * as Misc from './misc.mjs';

const enabled = () => game.settings.get(MOD, 'autoCleanup');

/**
 * @param {Actor} actor
 * @param {{scene?: boolean, shortRest?: boolean, longRest?: boolean, session?: boolean}} what
 */
export async function endOf(actor, { scene = false, shortRest = false, longRest = false, session = false }) {
    if (!actor?.isOwner || !hasWonder(actor)) return;
    const rest = shortRest || longRest;
    const done = [];

    const records = Ench.enchantmentsOf(actor);
    if ((scene || rest || session) && records.length) {
        for (const r of records) await Ench.endEnchantment(actor, r.id, { silent: true });
        done.push(loc('End.Enchantments', { list: records.map(r => escape(r.objectName)).join(', ') }));
    }
    if (rest && Stars.chartState(actor).cosmicUsed.length) {
        await Stars.setChartFields(actor, { cosmicUsed: [] });
        done.push(loc('End.Cosmic'));
    }
    if (rest && Stars.chartState(actor).armorMarks && !Stars.inForm(actor)) {
        await Stars.setChartFields(actor, { armorMarks: 0 });
        done.push(loc('End.Armor'));
    }
    if (longRest) {
        const copies = await Misc.removeCopies(actor);
        if (copies.length) done.push(loc('End.Copies', { list: copies.map(escape).join(', ') }));
    }
    if (session && Misc.glimpseDice(actor).length) {
        await Misc.discardGlimpse(actor);
        done.push(loc('End.Glimpse'));
    }
    if (!done.length) return;
    const title = longRest ? 'End.LongRest' : shortRest ? 'End.ShortRest' : session ? 'End.Session' : 'End.Scene';
    await chatCard(actor, {
        title: loc(title),
        img: 'icons/magic/time/hourglass-yellow-green.webp',
        body: `<ul>${done.map(d => `<li>${d}</li>`).join('')}</ul>`,
        compact: true
    });
}

/** The system's Rest window closed: only counts when every move was taken (closing it early is not a rest). */
export async function onDowntimeClosed(app) {
    const n = app?.nrChoices;
    if (!enabled() || !(app?.actor instanceof Actor) || !n?.shortRest || !n?.longRest || typeof app.shortRest !== 'boolean') return;
    const finished = ['shortRest', 'longRest'].every(k => n[k].taken >= n[k].max) && n.shortRest.taken + n.longRest.taken > 0;
    if (finished) await endOf(app.actor, app.shortRest ? { shortRest: true } : { longRest: true });
}

/** The GM refreshed features from the Daggerheart menu: the system announces it in chat. */
export async function onRefreshMessage(message) {
    if (!enabled() || !message.isAuthor || !game.user.isGM || !message.content?.includes('refresh-message')) return;
    const html = document.createElement('template');
    html.innerHTML = message.content;
    const shown = (html.content.querySelector('.types')?.textContent ?? '').split(',').map(t => t.trim());
    const types = CONFIG.DH?.GENERAL?.refreshTypes ?? {};
    const what = {};
    for (const [key, t] of Object.entries(types)) if (shown.includes(game.i18n.localize(t.label))) what[key] = true;
    if (!Object.keys(what).length) return;
    // The system removes expired effects at the same moment: let it finish first
    await new Promise(r => setTimeout(r, 500));
    for (const actor of game.actors.filter(a => a.type === 'character')) await endOf(actor, what);
}

/** An enchanted item was deleted: free the enchanter's slot. */
export async function onItemDeleted(item, isResponsible) {
    const mark = item.getFlag(MOD, 'enchantedBy');
    const enchanter = mark?.actor ? fromUuidSync(mark.actor) : null;
    if (enchanter instanceof Actor && isResponsible(enchanter)) await Ench.endEnchantment(enchanter, mark.id, { silent: true });
}
