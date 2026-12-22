/**
 * Play panel: a small bar over the map with what a Stargazer in Constellation form or an Enchanter with
 * active enchantments uses every turn. It appears and leaves by itself.
 */
import { MOD, path, loc } from './constants.mjs';
import { hopeValue, spellcast } from './util.mjs';
import * as Stars from './star-chart.mjs';
import * as Ench from './enchanting.mjs';
import * as Auto from './automation.mjs';

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const api = () => game.modules.get(MOD).api;

const relevant = a => a?.type === 'character' && (Stars.inForm(a) || Ench.enchantmentsOf(a).length > 0);

/** Whose panel to show: the selected token, else (players) the assigned character or any other of theirs. */
function currentActor() {
    const selected = canvas?.tokens?.controlled?.[0]?.actor;
    if (selected?.isOwner && relevant(selected)) return selected;
    if (game.user.isGM) return null;
    if (relevant(game.user.character)) return game.user.character;
    return game.actors.find(a => a.isOwner && relevant(a)) ?? null;
}

const layout = () => game.settings.get(MOD, 'hudLayout') ?? {};

export class WonderHud extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: 'wonder-hud',
        classes: ['wonder-app', 'wonder-hud'],
        window: { frame: false, positioned: false },
        actions: {
            attack: WonderHud.#onAttack,
            ability: WonderHud.#onAbility,
            astral: WonderHud.#onAstral,
            empyrean: WonderHud.#onEmpyrean,
            help: WonderHud.#onHelp,
            chart: WonderHud.#onChart,
            leave: WonderHud.#onLeave,
            boom: WonderHud.#onBoom,
            workshop: WonderHud.#onWorkshop,
            collapse: WonderHud.#onCollapse
        }
    };

    static PARTS = { main: { template: path('templates/hud.hbs') } };

    actor = null;

    async _prepareContext() {
        const actor = this.actor;
        const form = Stars.formItem(actor);
        const st = Stars.chartState(actor);
        const tokens = Stars.astral(actor);
        const stats = Stars.constellationStats(st.marked);
        const binary = Auto.binaryOf(actor);
        const cost = st.cosmicHelp ? 2 : 3;
        return {
            actor,
            collapsed: Boolean(layout().collapsed),
            form: form && {
                name: st.name || loc('Stars.DefaultName'),
                tokens,
                pips: Array.from({ length: 6 }, (_, i) => ({ on: i < tokens })),
                fading: Stars.isFading(actor),
                attack: `${stats.rangeLabel} · ${stats.display}`,
                spellcast: spellcast(actor),
                abilities: Stars.formAbilities(stats).map(a => ({ ...a, disabled: tokens < a.cost })),
                cost,
                canCall: hopeValue(actor) >= cost && tokens < 6,
                binary: binary && { name: binary.name, near: Auto.binaryInRange(actor) }
            },
            enchantments: Ench.enchantmentsOf(actor),
            explosion: actor.getFlag(MOD, 'explosion'),
            hope: hopeValue(actor)
        };
    }

    _onRender(context, options) {
        super._onRender?.(context, options);
        const { x, y } = layout();
        if (Number.isFinite(x) && Number.isFinite(y)) this.#place(x, y);
        const grip = this.element.querySelector('.grip');
        grip?.addEventListener('pointerdown', ev => {
            ev.preventDefault();
            const box = this.element.getBoundingClientRect();
            const dx = ev.clientX - box.left, dy = ev.clientY - box.top;
            let at = null;
            grip.setPointerCapture(ev.pointerId);
            const move = e => (at = this.#place(e.clientX - dx, e.clientY - dy));
            const up = () => {
                grip.removeEventListener('pointermove', move);
                if (at) game.settings.set(MOD, 'hudLayout', { ...layout(), ...at });
            };
            grip.addEventListener('pointermove', move);
            grip.addEventListener('pointerup', up, { once: true });
            grip.addEventListener('pointercancel', up, { once: true });
        });
    }

    /** Keep the panel inside the window, also after the window was resized. */
    #place(x, y) {
        const el = this.element;
        const px = Math.min(Math.max(4, x), Math.max(4, window.innerWidth - el.offsetWidth - 4));
        const py = Math.min(Math.max(4, y), Math.max(4, window.innerHeight - el.offsetHeight - 4));
        Object.assign(el.style, { left: `${px}px`, top: `${py}px`, bottom: 'auto', transform: 'none' });
        return { x: px, y: py };
    }

    static #onAttack(event) {
        return this.actor.system.attack?.use(event);
    }
    static #onAbility(event, target) {
        return Stars.useFormAbility(this.actor, target.dataset.id, event);
    }
    static #onAstral(_event, target) {
        return Stars.adjustAstral(this.actor, Number(target.dataset.delta));
    }
    static #onEmpyrean() {
        return Stars.empyreanCall(this.actor);
    }
    static #onHelp() {
        return api().helpAlly(this.actor);
    }
    static #onChart() {
        return Stars.openStarChart(this.actor);
    }
    static async #onLeave() {
        const actor = this.actor;
        const tokens = Stars.astral(actor);
        const ok = !tokens || (await DialogV2.confirm({
            window: { title: loc('Stars.Leave') },
            content: `<p>${loc('Hud.LeaveConfirm', { n: tokens })}</p>`,
            rejectClose: false
        }));
        if (ok) await Stars.leaveForm(actor);
    }
    static #onBoom(_event, target) {
        return Ench.changeExplosion(this.actor, Number(target.dataset.delta), { hope: true });
    }
    static #onWorkshop() {
        return Ench.openWorkshop(this.actor);
    }
    static async #onCollapse() {
        await game.settings.set(MOD, 'hudLayout', { ...layout(), collapsed: !layout().collapsed });
        this.render();
    }
}

let hud = null;
let timer = null;

/** Show, refresh or hide the panel according to the current state (debounced). */
export function syncHud() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
        const actor = game.settings.get(MOD, 'hud') ? currentActor() : null;
        if (!actor) {
            if (hud?.rendered) await hud.close({ animate: false });
            return;
        }
        hud ??= new WonderHud();
        hud.actor = actor;
        hud.render({ force: true });
    }, 80);
}

export async function closeHud() {
    clearTimeout(timer);
    if (hud?.rendered) await hud.close({ animate: false });
    hud = null;
}
