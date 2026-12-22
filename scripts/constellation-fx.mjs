/**
 * Animated Constellation form effects on the canvas. The looks themselves are shaders (fx-shaders.mjs).
 *  - a persistent effect around the Stargazer and their Binary Star (Orbit, Constellation or Aura)
 *  - two strands of starlight between them, that break when the Binary Star is out of range
 *  - the transformation, broadcast to every client: light falls in, bursts, and a star flies to the Binary Star
 *  - range rings and click-to-pick while the Binary Star window is open
 */
import { MOD, loc } from './constants.mjs';
import { hasFlag, broadcastFx, wonderClasses } from './util.mjs';
import * as Stars from './star-chart.mjs';
import * as Auto from './automation.mjs';
import { PALETTE, FIELD, BURST, starField, bond, burst, comet, between, warmUp } from './fx-shaders.mjs';

export const FX_STYLES = [
    { id: 'orbit', icon: 'fa-solid fa-atom' },
    { id: 'constellation', icon: 'fa-solid fa-circle-nodes' },
    { id: 'aura', icon: 'fa-solid fa-sun' }
];
export const DEFAULT_STYLE = 'orbit';

const VIOLET = 0xc9b8ff, CYAN = 0x7fd8ff, GOLD = 0xf3c969, ROSE = 0xd86a7c;
const TAU = Math.PI * 2;
/** Transformation, in seconds: the Stargazer's burst (it catches fire at 40%), the star's flight, the Binary Star's burst. */
const T = { burst: 2.6, flash: 1.04, fly: 1.3, flight: 0.85, answer: 1.6 };
const TRANSFORM_MS = (T.fly + T.flight) * 1000;

const enabled = () => {
    try { return game.settings.get(MOD, 'constellationFx'); } catch { return true; }
};
export const styleOf = actor => {
    const s = Stars.chartState(actor).fx;
    return FX_STYLES.some(x => x.id === s) ? s : DEFAULT_STYLE;
};
/** Pixels per "simulation pixel": the effects were designed on a 48 px grid. */
const unit = () => (canvas.grid?.size ?? 100) / 48;
const ease = x => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
const wave = (t, period, delay = 0) => 0.5 + 0.5 * Math.sin(((t + delay) / period) * TAU);

/* -------------------------------------------- */
/*  Drawing helpers                             */
/* -------------------------------------------- */

function dashedCircle(g, r, { color, alpha, width, segments = 40, fill = 0.55 }) {
    const step = TAU / segments;
    g.lineStyle({ width, color, alpha });
    for (let i = 0; i < segments; i++) {
        const a0 = i * step;
        g.moveTo(Math.cos(a0) * r, Math.sin(a0) * r);
        g.arc(0, 0, r, a0, a0 + step * fill);
    }
    g.lineStyle(0);
}

function makeChip(text, inRange, u) {
    const PreciseText = foundry.canvas?.containers?.PreciseText ?? PIXI.Text;
    const label = new PreciseText(text, {
        fontFamily: 'Signika, Inter, sans-serif',
        fontSize: Math.round(11 * u),
        fontWeight: '700',
        fill: inRange ? 0xe4dcff : 0xf0a3b0
    });
    label.anchor.set(0.5);
    const padX = 8 * u, padY = 3 * u;
    const bg = new PIXI.Graphics();
    bg.beginFill(inRange ? 0x2a1f52 : 0x2a1520, 0.92);
    bg.lineStyle({ width: Math.max(1, u * 0.8), color: inRange ? VIOLET : ROSE, alpha: 0.8 });
    bg.drawRoundedRect(-label.width / 2 - padX, -label.height / 2 - padY, label.width + padX * 2, label.height + padY * 2, (label.height + padY * 2) / 2);
    bg.endFill();
    const chip = new PIXI.Container();
    chip.addChild(bg, label);
    return chip;
}

/* -------------------------------------------- */
/*  Manager                                     */
/* -------------------------------------------- */

/** A stable number for a token, so its sky never changes. */
const seedOf = id => [...String(id)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7) / 100;
const radiusOf = tok => Math.max(tok.w, tok.h) / 2;

class ConstellationFX {
    /** behind the tokens */
    layer = null;
    /** in front of the tokens: orbits and bursts */
    top = null;
    entries = new Map();
    hold = new Map();
    bursts = [];
    picker = null;
    #start = performance.now();
    #tick = null;
    #syncTimer = null;
    #warm = null;
    #last = 0;

    get now() { return (performance.now() - this.#start) / 1000; }

    attach() {
        this.detach();
        if (!canvas?.ready) return;
        const make = () => {
            const c = new PIXI.Container();
            c.eventMode = 'none';
            c.sortableChildren = true;
            return c;
        };
        this.layer = make();
        this.top = make();
        // Inside the primary group, just beneath and just above the tokens; fall back to the interface group
        const primary = canvas.primary;
        const SORT = primary?.constructor?.SORT_LAYERS;
        const place = (c, sortLayer) => {
            if (primary && SORT?.TOKENS !== undefined) {
                Object.assign(c, { elevation: 0, sortLayer, sort: 0, zIndex: 0 });
                primary.addChild(c);
            } else canvas.interface.addChild(c);
        };
        place(this.layer, (SORT?.TOKENS ?? 0) - 1);
        place(this.top, (SORT?.TOKENS ?? 0) + 1);
        // The time in the shaders stays small, or their noise loses precision
        this.#start = performance.now();
        this.#last = 0;
        this.#tick = () => this.#update();
        canvas.app.ticker.add(this.#tick);
        this.sync();
        // Once per page, a moment after the scene is up, and only where a Stargazer plays
        clearTimeout(this.#warm);
        this.#warm = setTimeout(() => {
            if (this.warm || !this.layer || !enabled() || !canvas.tokens.placeables.some(t => t.actor && wonderClasses(t.actor).has('stargazer'))) return;
            this.warm = true;
            try { warmUp(canvas.app.renderer); } catch (err) { console.warn(`${MOD} |`, err); }
        }, 1200);
    }

    detach() {
        if (this.#tick) canvas.app?.ticker?.remove(this.#tick);
        this.#tick = null;
        clearTimeout(this.#warm);
        this.clearPicker();
        for (const e of this.entries.values()) this.#destroyEntry(e);
        this.entries.clear();
        for (const b of this.bursts) this.#kill(b.m);
        this.bursts = [];
        for (const l of [this.layer, this.top]) if (l && !l.destroyed) l.destroy({ children: true });
        this.layer = this.top = null;
    }

    #kill(o) {
        if (o && !o.destroyed) o.destroy({ children: true });
    }

    /** Debounced rebuild from the current documents. */
    sync(delay = 30) {
        clearTimeout(this.#syncTimer);
        this.#syncTimer = setTimeout(() => this.#sync(), delay);
    }

    #sync() {
        if (!this.layer || this.layer.destroyed) return;
        const want = new Map();
        if (enabled()) {
            for (const tok of canvas.tokens.placeables) {
                const actor = tok.actor;
                if (!actor || actor.type !== 'character' || !Stars.inForm(actor)) continue;
                if ((this.hold.get(actor.id) ?? 0) > Date.now()) continue;
                const binary = hasFlag(actor, 'binaryStars') ? Auto.binaryOf(actor) : null;
                const btok = binary && binary !== actor ? Auto.tokenOf(binary) : null;
                const inRange = btok ? Auto.binaryInRange(actor) : true;
                const style = styleOf(actor);
                // The ring of stars of the "Constellation" look has as many stars as the character marked
                const count = Stars.chartState(actor).marked.length;
                want.set(tok.id, { tok, btok, inRange, style, count, sig: `${style}|${btok?.id ?? ''}|${count}|${tok.w}|${btok?.w ?? ''}` });
            }
        }
        for (const [id, e] of this.entries) {
            const w = want.get(id);
            if (!w || w.sig !== e.sig || w.tok !== e.tok || w.btok !== e.btok) {
                this.#destroyEntry(e);
                this.entries.delete(id);
            }
        }
        for (const [id, w] of want) {
            const e = this.entries.get(id);
            if (!e) this.entries.set(id, this.#build(w));
            else if (e.inRange !== w.inRange) {
                // The light goes out (or comes back) little by little, see #update
                e.inRange = w.inRange;
                this.#chip(e);
            }
        }
        // Tokens in flight are drawn above elevation 0: the front layer follows the highest one
        if (this.top && 'elevation' in this.top) {
            const up = Math.max(0, ...[...want.values()].flatMap(w => [w.tok, w.btok]).filter(Boolean).map(t => t.document.elevation ?? 0));
            if (this.top.elevation !== up) {
                this.top.elevation = up;
                if (canvas.primary) canvas.primary.sortDirty = true;
            }
        }
    }

    #build(w) {
        const e = { ...w, born: this.now, link: w.inRange ? 1 : 0, parts: [] };
        if (w.btok) {
            e.bond = bond(PALETTE.gold, PALETTE.cyan);
            e.bond.zIndex = 0;
            this.layer.addChild(e.bond);
        }
        for (const [tok, color] of [[w.tok, PALETTE.gold], [w.btok, PALETTE.cyan]]) {
            if (!tok) continue;
            const f = starField({ style: w.style, colorA: color, colorB: PALETTE.violet, seed: seedOf(tok.id), count: w.count });
            f.back.zIndex = 1;
            this.layer.addChild(f.back);
            if (f.front) this.top.addChild(f.front);
            e.parts.push({ tok, meshes: [f.back, f.front].filter(Boolean) });
        }
        this.#chip(e);
        return e;
    }

    #chip(e) {
        this.#kill(e.chip);
        e.chip = null;
        if (!e.btok) return;
        e.chip = makeChip(loc(e.inRange ? 'Fx.InRange' : 'Fx.OutRange'), e.inRange, unit());
        e.chip.zIndex = 2;
        this.top.addChild(e.chip);
    }

    #destroyEntry(e) {
        for (const p of e.parts) p.meshes.forEach(m => this.#kill(m));
        this.#kill(e.bond);
        this.#kill(e.chip);
    }

    #visible(tok) {
        if (!tok || tok.destroyed || !tok.document) return false;
        if (tok.document.hidden && !game.user.isGM) return false;
        return tok.isVisible ?? tok.visible ?? true;
    }

    #update() {
        if (!this.layer || this.layer.destroyed) return;
        const t = this.now, dt = Math.min(0.1, t - this.#last);
        this.#last = t;
        let stale = false;
        for (const e of this.entries.values()) {
            if (e.parts.some(p => p.tok.destroyed)) { stale = true; continue; }
            const age = t - e.born;
            e.link += ((e.inRange ? 1 : 0) - e.link) * (1 - Math.exp(-dt * 3.2));
            const shown = e.parts.map(p => this.#visible(p.tok));
            e.parts.forEach(({ tok, meshes }, i) => {
                const c = tok.center, r = radiusOf(tok);
                for (const m of meshes) {
                    m.position.set(c.x, c.y);
                    m.scale.set(r * FIELD);
                    m.visible = shown[i];
                    Object.assign(m.shader.uniforms, { uTime: t, uBorn: age, uLink: i ? e.link : 1 });
                }
            });
            if (e.bond) {
                const [a, b] = e.parts.map(p => p.tok);
                const u = Math.min(radiusOf(a), radiusOf(b));
                between(e.bond, a.center, b.center, u);
                e.bond.visible = shown[0] && shown[1];
                Object.assign(e.bond.shader.uniforms, {
                    uTime: t, uLink: e.link, uGrow: 1.1 * ease(age / 0.9), uRadii: [radiusOf(a) / u, radiusOf(b) / u]
                });
                e.chip.position.set(b.center.x, b.center.y - b.h / 2 - 16 * unit());
                e.chip.visible = shown[1];
                e.chip.alpha = ease((age - 0.5) / 0.6);
            }
        }
        if (stale) this.sync();
        this.#updateBursts(t);
        this.#updatePicker(t);
    }

    /* ---------------- Transformation ---------------- */

    /** Play the transformation for a Stargazer token (and its Binary Star token) on this client. */
    playTransform(sgTokenId, binTokenId) {
        if (!this.top || !enabled()) return;
        const sg = canvas.tokens.get(sgTokenId);
        if (!sg) return;
        const bin = binTokenId ? canvas.tokens.get(binTokenId) : null;
        const t = this.now, wait = bin ? TRANSFORM_MS : T.flash * 1000;
        if (sg.actor) this.hold.set(sg.actor.id, Date.now() + wait);
        const add = (m, data) => {
            m.zIndex = 3;
            m.visible = false;
            this.top.addChild(m);
            this.bursts.push({ m, from: 0, ...data });
        };
        add(burst(PALETTE.gold, PALETTE.violet, seedOf(sg.id)), { tok: sg, size: BURST, start: t, duration: T.burst });
        if (bin) {
            add(comet(PALETTE.gold, PALETTE.cyan), { tok: sg, to: bin, start: t + T.fly, duration: T.flight });
            // The Binary Star only answers: its burst starts already alight
            add(burst(PALETTE.cyan, PALETTE.violet, seedOf(bin.id)), { tok: bin, size: BURST * 0.72, start: t + T.fly + T.flight - 0.05, duration: T.answer, from: 0.4 });
        }
        setTimeout(() => this.sync(0), wait + 20);
    }

    #updateBursts(t) {
        this.bursts = this.bursts.filter(b => {
            const p = (t - b.start) / b.duration;
            if (p >= 1 || b.m.destroyed || b.tok.destroyed || b.to?.destroyed) {
                this.#kill(b.m);
                return false;
            }
            if (p < 0) return true;
            const u = b.m.shader.uniforms;
            u.uTime = t;
            u.uP = b.from + (1 - b.from) * p;
            if (b.to) {
                between(b.m, b.tok.center, b.to.center, radiusOf(b.tok));
                b.m.visible = this.#visible(b.tok) && this.#visible(b.to);
            } else {
                b.m.position.set(b.tok.center.x, b.tok.center.y);
                b.m.scale.set(radiusOf(b.tok) * b.size);
                b.m.visible = this.#visible(b.tok);
            }
            return true;
        });
    }

    /* ---------------- Picking a Binary Star ---------------- */

    /**
     * Show the Close and Far rings around the Stargazer's token and let the user click a candidate token.
     * @param {Token} sgTok
     * @param {{uuid: string, tok: Token, eligible: boolean}[]} candidates
     * @param {(uuid: string) => void} onPick
     */
    showPicker(sgTok, candidates, onPick) {
        this.clearPicker();
        if (!this.top || !sgTok) return;
        const u = unit();
        const g = new PIXI.Graphics();
        g.zIndex = 4;
        const px = units => (units / canvas.dimensions.distance) * canvas.dimensions.size;
        const pad = (Math.max(sgTok.document.width, sgTok.document.height) * canvas.dimensions.size) / 2;
        const rings = [
            { r: px(Auto.rangeLimit('close')) + pad, color: CYAN, label: loc('Range.close') },
            { r: px(Auto.rangeLimit('far')) + pad, color: GOLD, label: loc('Range.far') }
        ];
        const labels = [];
        for (const ring of rings) {
            g.beginFill(ring.color, ring.color === CYAN ? 0.05 : 0);
            g.drawCircle(0, 0, ring.r);
            g.endFill();
            dashedCircle(g, ring.r, { color: ring.color, alpha: 0.7, width: 2 * u, segments: Math.max(24, Math.round(ring.r / (14 * u))) });
            const label = makeChip(ring.label, true, u);
            label.position.set(0, -ring.r);
            g.addChild(label);
            labels.push(label);
        }
        const marks = new PIXI.Graphics();
        marks.zIndex = 4;
        this.top.addChild(g, marks);
        const handler = event => {
            const pos = event.getLocalPosition?.(canvas.stage) ?? event.data?.getLocalPosition?.(canvas.stage);
            if (!pos) return;
            const hit = candidates.find(c => c.eligible && c.tok && !c.tok.destroyed && c.tok.bounds?.contains(pos.x, pos.y));
            if (hit) onPick(hit.uuid);
        };
        canvas.stage.on('pointerdown', handler);
        this.picker = { g, marks, sgTok, candidates, selected: null, handler };
    }

    setPickerSelection(uuid) {
        if (this.picker) this.picker.selected = uuid;
    }

    clearPicker() {
        if (!this.picker) return;
        canvas.stage?.off?.('pointerdown', this.picker.handler);
        for (const g of [this.picker.g, this.picker.marks]) if (!g.destroyed) g.destroy({ children: true });
        this.picker = null;
    }

    #updatePicker(t) {
        const pk = this.picker;
        if (!pk || pk.g.destroyed) return;
        const c = pk.sgTok.center;
        pk.g.position.set(c.x, c.y);
        const u = unit(), m = pk.marks;
        m.clear();
        for (const cand of pk.candidates) {
            const tok = cand.tok;
            if (!tok || tok.destroyed || !this.#visible(tok)) continue;
            const p = tok.center, r = (Math.max(tok.w, tok.h) / 2) + 4 * u;
            if (cand.uuid === pk.selected) {
                m.lineStyle({ width: 10 * u, color: VIOLET, alpha: 0.25 }); m.drawCircle(p.x, p.y, r + 2 * u);
                m.lineStyle({ width: 3 * u, color: VIOLET, alpha: 1 }); m.drawCircle(p.x, p.y, r);
            } else if (cand.eligible) {
                const k = wave(t, 1.6);
                m.lineStyle({ width: (2 + 4 * k) * u, color: GOLD, alpha: 0.25 + 0.35 * (1 - k) }); m.drawCircle(p.x, p.y, r + 4 * k * u);
            }
        }
        m.lineStyle(0);
    }
}

export const FX = new ConstellationFX();

/** Play the transformation on every client. */
export function announceTransform(actor) {
    const sg = Auto.tokenOf(actor);
    if (!sg) return;
    const binary = hasFlag(actor, 'binaryStars') ? Auto.binaryOf(actor) : null;
    const bin = binary && binary !== actor ? Auto.tokenOf(binary) : null;
    const msg = { fx: 'transform', scene: canvas.scene.id, sg: sg.id, bin: bin?.id ?? null };
    FX.playTransform(msg.sg, msg.bin);
    broadcastFx(msg);
}

/** Socket handler (other clients). */
export function onFxMessage(msg) {
    if (msg?.fx === 'transform' && msg.scene === canvas.scene?.id) FX.playTransform(msg.sg, msg.bin);
}
