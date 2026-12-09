/**
 * Animated Constellation form effects on the canvas (PIXI 7):
 *  - a persistent effect around the Stargazer and their Binary Star (Orbit, Constellation or Aura)
 *  - a starlight tether between them, dimmed when the Binary Star is out of range
 *  - the transformation burst, broadcast to every client
 *  - range rings and click-to-pick while the Binary Star window is open
 */
import { MOD, loc } from './constants.mjs';
import { hasFlag, broadcastFx } from './util.mjs';
import * as Stars from './star-chart.mjs';
import * as Auto from './automation.mjs';

export const FX_STYLES = [
    { id: 'orbit', icon: 'fa-solid fa-atom' },
    { id: 'constellation', icon: 'fa-solid fa-circle-nodes' },
    { id: 'aura', icon: 'fa-solid fa-sun' }
];
export const DEFAULT_STYLE = 'orbit';

const VIOLET = 0xc9b8ff, CYAN = 0x7fd8ff, GOLD = 0xf3c969, ROSE = 0xd86a7c, WHITE = 0xffffff;
const TAU = Math.PI * 2;
const TRANSFORM_MS = 1850;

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

function star(g, x, y, r, color, alpha = 1) {
    g.beginFill(color, 0.16 * alpha); g.drawCircle(x, y, r * 2.8); g.endFill();
    g.beginFill(color, 0.38 * alpha); g.drawCircle(x, y, r * 1.6); g.endFill();
    g.beginFill(WHITE, alpha); g.drawCircle(x, y, r); g.endFill();
}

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

/** A soft band of light around radius r. */
function halo(g, r, width, color, alpha) {
    for (let i = 5; i >= 1; i--) {
        g.lineStyle({ width: (width * i) / 5, color, alpha: alpha * 0.22 });
        g.drawCircle(0, 0, r);
    }
    g.lineStyle(0);
}

function dashedLine(g, a, b, { dash, gap, offset = 0, width, color, alpha }) {
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    if (len < 1) return;
    const ux = dx / len, uy = dy / len, period = dash + gap;
    g.lineStyle({ width, color, alpha, cap: 'round' });
    for (let d = -period + (offset % period); d < len; d += period) {
        const s0 = Math.max(0, d), s1 = Math.min(len, d + dash);
        if (s1 <= s0) continue;
        g.moveTo(a.x + ux * s0, a.y + uy * s0);
        g.lineTo(a.x + ux * s1, a.y + uy * s1);
    }
    g.lineStyle(0);
}

/* -------------------------------------------- */
/*  The three looks                             */
/* -------------------------------------------- */

const LOOKS = {
    orbit(u) {
        const c = new PIXI.Container();
        const glow = new PIXI.Graphics();
        halo(glow, 40 * u, 22 * u, VIOLET, 0.6);
        const outer = new PIXI.Container();
        const g1 = new PIXI.Graphics();
        dashedCircle(g1, 46 * u, { color: VIOLET, alpha: 0.8, width: Math.max(1.5, 1.2 * u) });
        [90, 210, 330].forEach((deg, i) => {
            const a = (deg * Math.PI) / 180;
            star(g1, Math.cos(a) * 46 * u, -Math.sin(a) * 46 * u, 3.4 * u, i === 2 ? CYAN : VIOLET);
        });
        outer.addChild(g1);
        const inner = new PIXI.Container();
        const g2 = new PIXI.Graphics();
        g2.lineStyle({ width: Math.max(1, u), color: CYAN, alpha: 0.45 });
        g2.drawCircle(0, 0, 35 * u);
        g2.lineStyle(0);
        star(g2, 0, -35 * u, 2.5 * u, CYAN);
        star(g2, 0, 35 * u, 2.5 * u, GOLD);
        inner.addChild(g2);
        c.addChild(glow, outer, inner);
        return {
            c, tick: t => {
                outer.rotation = (t / 8) * TAU;
                inner.rotation = -(t / 5) * TAU;
            }
        };
    },

    constellation(u) {
        const c = new PIXI.Container();
        const R = 56 * u;
        const P = [[50, 4], [90, 30], [82, 80], [40, 95], [9, 62], [18, 20]].map(([x, y]) => ({ x: ((x - 50) / 50) * R, y: ((y - 50) / 50) * R }));
        const lines = new PIXI.Graphics();
        lines.beginFill(VIOLET, 0.1);
        lines.lineStyle({ width: Math.max(1, u), color: VIOLET, alpha: 0.65 });
        lines.drawPolygon(P.flatMap(p => [p.x, p.y]));
        lines.endFill();
        lines.lineStyle({ width: Math.max(1, 0.8 * u), color: CYAN, alpha: 0.35 });
        lines.moveTo(P[0].x, P[0].y); lines.lineTo(P[3].x, P[3].y);
        lines.moveTo(P[5].x, P[5].y); lines.lineTo(P[2].x, P[2].y);
        lines.lineStyle(0);
        const colors = [WHITE, VIOLET, WHITE, CYAN, WHITE, GOLD];
        const timing = [[1.8, 0], [2.1, 0.3], [1.6, 0.7], [2.3, 0.2], [1.9, 0.9], [2, 0.5]];
        const stars = P.map((p, i) => {
            const g = new PIXI.Graphics();
            star(g, 0, 0, (i % 2 ? 2.6 : 3.2) * u, colors[i]);
            g.position.set(p.x, p.y);
            return g;
        });
        c.addChild(lines, ...stars);
        return {
            c, tick: t => {
                c.rotation = (t / 26) * TAU;
                stars.forEach((s, i) => (s.alpha = 0.3 + 0.7 * wave(t, timing[i][0], timing[i][1])));
            }
        };
    },

    aura(u) {
        const c = new PIXI.Container();
        const ring = new PIXI.Graphics();
        halo(ring, 38 * u, 30 * u, VIOLET, 1);
        halo(ring, 30 * u, 12 * u, CYAN, 0.45);
        ring.lineStyle({ width: Math.max(1, u), color: VIOLET, alpha: 0.55 });
        ring.drawCircle(0, 0, 42 * u);
        ring.lineStyle(0);
        const sparks = [[-20, 2, VIOLET, 2.2, 0], [16, 8, CYAN, 2.6, 0.6], [-4, 14, GOLD, 2, 1.1], [26, -6, VIOLET, 2.4, 1.6]].map(([x, y, col, period, delay]) => {
            const g = new PIXI.Graphics();
            star(g, 0, 0, 2.8 * u, col);
            return { g, x: x * u, y: y * u, period, delay };
        });
        c.addChild(ring, ...sparks.map(s => s.g));
        return {
            c, tick: t => {
                const k = wave(t, 2.4);
                ring.scale.set(0.88 + 0.24 * k);
                ring.alpha = 0.55 + 0.4 * k;
                for (const s of sparks) {
                    const p = (((t + s.delay) % s.period) + s.period) % s.period / s.period;
                    s.g.position.set(s.x, s.y + 6 * u - 40 * u * p);
                    s.g.alpha = p < 0.3 ? p / 0.3 : 1 - (p - 0.3) / 0.7;
                }
            }
        };
    }
};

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

class ConstellationFX {
    layer = null;
    entries = new Map();
    hold = new Map();
    bursts = [];
    picker = null;
    t = performance.now() / 1000;
    #tick = null;
    #syncTimer = null;

    attach() {
        this.detach();
        if (!canvas?.ready) return;
        const layer = new PIXI.Container();
        layer.eventMode = 'none';
        layer.sortableChildren = true;
        // Inside the primary group, just beneath the tokens; fall back to the interface group
        const primary = canvas.primary;
        const SORT = primary?.constructor?.SORT_LAYERS;
        if (primary && SORT?.TOKENS !== undefined) {
            layer.elevation = 0;
            layer.sortLayer = SORT.TOKENS - 1;
            layer.sort = 0;
            layer.zIndex = 0;
            primary.addChild(layer);
        } else canvas.interface.addChild(layer);
        this.layer = layer;
        this.#tick = () => this.#update();
        canvas.app.ticker.add(this.#tick);
        this.sync();
    }

    detach() {
        if (this.#tick) canvas.app?.ticker?.remove(this.#tick);
        this.#tick = null;
        this.clearPicker();
        for (const e of this.entries.values()) this.#destroyEntry(e);
        this.entries.clear();
        for (const b of this.bursts) b.g.destroy();
        this.bursts = [];
        if (this.layer && !this.layer.destroyed) this.layer.destroy({ children: true });
        this.layer = null;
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
                want.set(tok.id, { tok, btok, inRange, style, sig: `${style}|${btok?.id ?? ''}|${inRange}|${tok.w}` });
            }
        }
        for (const [id, e] of this.entries) {
            const w = want.get(id);
            if (!w || w.sig !== e.sig || w.tok !== e.tok || w.btok !== e.btok) {
                this.#destroyEntry(e);
                this.entries.delete(id);
            }
        }
        for (const [id, w] of want) if (!this.entries.has(id)) this.entries.set(id, this.#build(w));
    }

    #build(w) {
        const u = unit();
        const e = { ...w, born: performance.now() / 1000, parts: [] };
        if (w.btok) {
            e.tether = new PIXI.Graphics();
            e.tether.zIndex = 0;
            this.layer.addChild(e.tether);
        }
        for (const [tok, dim] of [[w.tok, false], [w.btok, !w.inRange]]) {
            if (!tok) continue;
            const scale = Math.max(tok.document.width, tok.document.height);
            const look = LOOKS[w.style](u * scale);
            look.c.zIndex = 1;
            if (dim) {
                const desat = new PIXI.ColorMatrixFilter();
                desat.desaturate();
                look.c.filters = [desat];
                look.dim = true;
            }
            this.layer.addChild(look.c);
            e.parts.push({ tok, look });
        }
        if (w.btok) {
            e.chip = makeChip(loc(w.inRange ? 'Fx.InRange' : 'Fx.OutRange'), w.inRange, u);
            e.chip.zIndex = 2;
            this.layer.addChild(e.chip);
        }
        return e;
    }

    #destroyEntry(e) {
        for (const p of e.parts) if (!p.look.c.destroyed) p.look.c.destroy({ children: true });
        if (e.tether && !e.tether.destroyed) e.tether.destroy();
        if (e.chip && !e.chip.destroyed) e.chip.destroy({ children: true });
    }

    #visible(tok) {
        if (!tok || tok.destroyed || !tok.document) return false;
        if (tok.document.hidden && !game.user.isGM) return false;
        return tok.isVisible ?? tok.visible ?? true;
    }

    #update() {
        if (!this.layer || this.layer.destroyed) return;
        this.t = performance.now() / 1000;
        const t = this.t, u = unit();
        let stale = false;
        for (const e of this.entries.values()) {
            const fade = ease((t - e.born) / 0.6);
            const shown = e.parts.map(p => this.#visible(p.tok));
            for (let i = 0; i < e.parts.length; i++) {
                const { tok, look } = e.parts[i];
                if (tok.destroyed) { stale = true; continue; }
                const c = tok.center;
                look.c.position.set(c.x, c.y);
                look.c.visible = shown[i];
                look.c.alpha = fade * (look.dim ? 0.3 : 1);
                look.tick(t);
            }
            if (e.tether && e.parts.length === 2 && !e.parts[1].tok.destroyed && !e.parts[0].tok.destroyed) {
                const a = e.parts[0].tok.center, b = e.parts[1].tok.center;
                const g = e.tether;
                g.clear();
                g.visible = shown[0] && shown[1];
                g.alpha = fade;
                if (e.inRange) {
                    g.lineStyle({ width: 6 * u, color: VIOLET, alpha: 0.14 });
                    g.moveTo(a.x, a.y); g.lineTo(b.x, b.y);
                    g.lineStyle(0);
                    dashedLine(g, a, b, { dash: 10 * u, gap: 6 * u, offset: ((t / 0.6) * 16 * u), width: 2 * u, color: VIOLET, alpha: 0.95 });
                    for (const [phase, col] of [[0, VIOLET], [0.5, CYAN]]) {
                        const p = ((t / 2.4) + phase) % 1;
                        star(g, a.x + (b.x - a.x) * p, a.y + (b.y - a.y) * p, 2.8 * u, col);
                    }
                } else {
                    dashedLine(g, a, b, { dash: 5 * u, gap: 8 * u, width: 2.6 * u, color: ROSE, alpha: 0.85 });
                }
                const bt = e.parts[1].tok;
                e.chip.position.set(b.x, b.y - bt.h / 2 - 14 * u);
                e.chip.visible = shown[1];
                e.chip.alpha = fade;
            }
        }
        if (stale) this.sync();
        this.#updateBursts(t);
        this.#updatePicker(t);
    }

    /* ---------------- Transformation ---------------- */

    /** Play the transformation for a Stargazer token (and its Binary Star token) on this client. */
    playTransform(sgTokenId, binTokenId) {
        if (!this.layer || !enabled()) return;
        const sg = canvas.tokens.get(sgTokenId);
        if (!sg) return;
        const bin = binTokenId ? canvas.tokens.get(binTokenId) : null;
        if (sg.actor) this.hold.set(sg.actor.id, Date.now() + TRANSFORM_MS);
        const u = unit(), t = performance.now() / 1000;
        const ring = (tok, color, delay, duration) => {
            const g = new PIXI.Graphics();
            g.lineStyle({ width: 2.4 * u, color, alpha: 1 });
            g.drawCircle(0, 0, 24 * u * Math.max(tok.document.width, tok.document.height));
            g.zIndex = 3;
            g.visible = false;
            this.layer.addChild(g);
            this.bursts.push({ g, kind: 'ring', tok, start: t + delay, duration });
        };
        ring(sg, GOLD, 0, 1);
        ring(sg, VIOLET, 0.25, 1.2);
        if (bin) {
            const g = new PIXI.Graphics();
            g.zIndex = 3;
            g.visible = false;
            this.layer.addChild(g);
            this.bursts.push({ g, kind: 'comet', from: sg, to: bin, start: t + 0.45, duration: 0.8 });
            ring(bin, VIOLET, 1.2, 1);
        }
        setTimeout(() => this.sync(0), TRANSFORM_MS + 20);
    }

    #updateBursts(t) {
        const u = unit();
        this.bursts = this.bursts.filter(b => {
            const p = (t - b.start) / b.duration;
            if (p >= 1 || b.g.destroyed) {
                if (!b.g.destroyed) b.g.destroy();
                return false;
            }
            if (p < 0) return true;
            b.g.visible = true;
            if (b.kind === 'ring') {
                const c = b.tok.center;
                b.g.position.set(c.x, c.y);
                b.g.scale.set(0.2 + 3.2 * ease(p));
                b.g.alpha = 1 - p;
            } else {
                const a = b.from.center, z = b.to.center, q = p * p;
                const x = a.x + (z.x - a.x) * q, y = a.y + (z.y - a.y) * q;
                b.g.clear();
                b.g.lineStyle({ width: 2 * u, color: VIOLET, alpha: 0.25 });
                b.g.moveTo(a.x, a.y); b.g.lineTo(z.x, z.y);
                b.g.lineStyle({ width: 4 * u, color: VIOLET, alpha: 0.5 });
                b.g.moveTo(a.x + (z.x - a.x) * Math.max(0, q - 0.15), a.y + (z.y - a.y) * Math.max(0, q - 0.15));
                b.g.lineTo(x, y);
                b.g.lineStyle(0);
                star(b.g, x, y, 6 * u, VIOLET);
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
        if (!this.layer || !sgTok) return;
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
        this.layer.addChild(g, marks);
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
