/**
 * Window to choose a Binary Star (and the look of the Constellation) when the Stargazer embodies their form.
 * Resolves to { binary: uuid|null, fx: style } or null when cancelled.
 */
import { path, loc } from './constants.mjs';
import { hasFlag, spellcast, escape } from './util.mjs';
import * as Stars from './star-chart.mjs';
import * as Auto from './automation.mjs';
import { FX, FX_STYLES, styleOf } from './constellation-fx.mjs';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const BAND_ORDER = ['melee', 'veryClose', 'close', 'far', 'veryFar'];

export class BinaryStarPicker extends HandlebarsApplicationMixin(ApplicationV2) {
    /**
     * @param {Actor} actor  the Stargazer
     * @param {{mode?: 'enter'|'change', binaryStars?: boolean}} opts
     */
    static pick(actor, opts = {}) {
        const id = `wonder-binary-${actor.id}`;
        foundry.applications.instances.get(id)?.close();
        return new Promise(resolve => {
            const app = new BinaryStarPicker(actor, { ...opts, resolve });
            app.render({ force: true });
        });
    }

    constructor(actor, { mode = 'enter', binaryStars = true, resolve } = {}) {
        // Open beside the sidebar so the map (and the range rings) stay visible
        const sidebar = ui.sidebar?.element?.offsetWidth ?? 320;
        super({ id: `wonder-binary-${actor.id}`, position: { left: Math.max(20, window.innerWidth - 420 - sidebar - 40), top: 70 } });
        this.actor = actor;
        this.mode = mode;
        this.binaryStars = binaryStars;
        this.resolve = resolve;
        const st = Stars.chartState(actor);
        this.fx = styleOf(actor);
        this.selected = null;
        if (binaryStars && st.binary) {
            const current = this.#candidates().find(c => c.uuid === st.binary);
            if (current?.eligible) this.selected = st.binary;
        }
    }

    static DEFAULT_OPTIONS = {
        classes: ['wonder-app', 'wonder-binary-picker'],
        window: { icon: 'fa-solid fa-star', resizable: false },
        position: { width: 420, height: 'auto' },
        actions: {
            pick: BinaryStarPicker.#onPick,
            none: BinaryStarPicker.#onNone,
            fx: BinaryStarPicker.#onFx,
            confirm: BinaryStarPicker.#onConfirm,
            cancel: BinaryStarPicker.#onCancel
        }
    };

    static PARTS = { main: { template: path('templates/binary-picker.hbs') } };

    get title() {
        return this.binaryStars ? loc('Binary.Title') : loc('Binary.LookTitle');
    }

    #candidates() {
        const units = canvas.scene?.grid?.units ?? '';
        return game.actors
            .filter(a => a.type === 'character' && a.id !== this.actor.id && (a.hasPlayerOwner || Auto.tokenOf(a)))
            .map(a => {
                const band = Auto.rangeBand(this.actor, a);
                const dist = Auto.distanceBetween(this.actor, a);
                const eligible = band !== 'veryFar';
                const cls = a.items.find(i => i.type === 'class')?.name ?? '';
                return {
                    uuid: a.uuid,
                    actor: a,
                    tok: Auto.tokenOf(a),
                    name: a.name,
                    img: a.img,
                    band,
                    dist,
                    eligible,
                    detail: [cls, dist === null ? loc('Binary.NoToken') : `${Math.round(dist)} ${units}`.trim()].filter(Boolean).join(' · '),
                    bandLabel: !eligible ? loc('Binary.OutOfRange') : band ? loc(`Range.${band}`) : '—',
                    bandClass: !eligible ? 'out' : band === 'far' ? 'far' : band ? 'near' : 'unknown'
                };
            })
            .sort((x, y) => (x.dist ?? 1e9) - (y.dist ?? 1e9) || x.name.localeCompare(y.name));
    }

    async _prepareContext() {
        const candidates = this.binaryStars ? this.#candidates() : [];
        this.candidates = candidates;
        const range = Auto.binaryRange(this.actor) === 'far' ? loc('Range.far') : loc('Range.close');
        return {
            binaryStars: this.binaryStars,
            intro: loc('Binary.Intro', { range: `<b>${escape(range)}</b>`, far: `<b>${escape(loc('Range.far'))}</b>` }),
            candidates: candidates.map(c => ({ ...c, selected: c.uuid === this.selected })),
            noneSelected: this.selected === null,
            styles: FX_STYLES.map(s => ({ ...s, label: loc(`Fx.${s.id}`), on: s.id === this.fx })),
            entering: this.mode === 'enter',
            costText: loc('Binary.Cost', { n: Math.max(1, spellcast(this.actor)) }),
            confirmLabel: this.mode === 'enter' ? loc('Binary.Transform') : loc('Binary.Confirm')
        };
    }

    _onRender(context, options) {
        super._onRender?.(context, options);
        if (!this.binaryStars) return;
        const sg = Auto.tokenOf(this.actor);
        if (!sg) return FX.clearPicker();
        if (FX.picker?.sgTok !== sg) {
            FX.showPicker(sg, this.candidates.filter(c => c.tok), uuid => {
                this.selected = uuid;
                this.render();
            });
        } else FX.picker.candidates = this.candidates.filter(c => c.tok);
        FX.setPickerSelection(this.selected);
    }

    async _onClose(options) {
        FX.clearPicker();
        this.resolve?.(this.result ?? null);
        this.resolve = null;
        return super._onClose?.(options);
    }

    static #onPick(_event, target) {
        this.selected = target.dataset.uuid;
        this.render();
    }

    static #onNone() {
        this.selected = null;
        this.render();
    }

    static #onFx(_event, target) {
        this.fx = target.dataset.style;
        this.render();
    }

    static #onConfirm() {
        this.result = { binary: this.binaryStars ? this.selected : undefined, fx: this.fx };
        this.close();
    }

    static #onCancel() {
        this.result = null;
        this.close();
    }
}

export const pickBinaryStar = (actor, opts) => BinaryStarPicker.pick(actor, { binaryStars: hasFlag(actor, 'binaryStars'), ...opts });
export { BAND_ORDER };
