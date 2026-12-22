/**
 * "Customize sky": use the player's own image as the Star Chart.
 * The image's bright stars are detected; the 22 stars of the official chart are fitted to them
 * automatically (images made from the downloadable template) or placed one by one with snapping.
 */
import { MOD, path, loc } from './constants.mjs';
import { DATA } from './util.mjs';
import { chartState, setChartFields } from './star-chart.mjs';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/* Custom art is busier than the default sky: smaller stars, names and lines */
const DEFAULT_SCALE = 0.62;

/* Default layout frame (same as the Star Chart's viewBox) */
const FRAME = { x: -40, y: -24, w: 520, h: 640 };

/* -------------------------------------------- */
/*  Detection                                   */
/* -------------------------------------------- */

async function loadImage(src) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = src;
    await img.decode();
    return img;
}

/**
 * Find bright star-like points. Returns [{x, y, score}] in natural image pixels, best first.
 */
export function detectStars(img, max = 60) {
    const scale = Math.min(1, 800 / Math.max(img.naturalWidth, img.naturalHeight));
    const W = Math.round(img.naturalWidth * scale), H = Math.round(img.naturalHeight * scale);
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, W, H);
    const px = ctx.getImageData(0, 0, W, H).data; // throws if the image is cross-origin without CORS
    const lum = new Float32Array(W * H);
    for (let i = 0, j = 0; i < lum.length; i++, j += 4) lum[i] = 0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2];
    // Threshold: the brightest ~0.7% of the image, never below 200
    const hist = new Uint32Array(256);
    for (const v of lum) hist[Math.min(255, v | 0)]++;
    let acc = 0, thr = 255;
    for (let v = 255; v >= 0; v--) {
        acc += hist[v];
        if (acc >= lum.length * 0.007) { thr = v; break; }
    }
    thr = Math.max(200, thr);
    // Connected components (8-neighbourhood)
    const label = new Int32Array(W * H).fill(-1);
    const comps = [];
    const stack = new Int32Array(W * H);
    for (let start = 0; start < lum.length; start++) {
        if (lum[start] < thr || label[start] >= 0) continue;
        let sp = 0, sx = 0, sy = 0, sw = 0, area = 0;
        stack[sp++] = start;
        label[start] = comps.length;
        while (sp) {
            const p = stack[--sp], x = p % W, y = (p / W) | 0, w = lum[p];
            sx += x * w; sy += y * w; sw += w; area++;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const xx = x + dx, yy = y + dy;
                if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
                const q = yy * W + xx;
                if (lum[q] >= thr && label[q] < 0) { label[q] = comps.length; stack[sp++] = q; }
            }
        }
        comps.push({ x: sx / sw, y: sy / sw, area });
    }
    // Score = size × surrounding glow
    const r = Math.max(4, Math.round(W * 0.012));
    for (const c of comps) {
        let s = 0, n = 0;
        const cx = Math.round(c.x), cy = Math.round(c.y);
        for (let y = Math.max(0, cy - r); y <= Math.min(H - 1, cy + r); y++)
            for (let x = Math.max(0, cx - r); x <= Math.min(W - 1, cx + r); x++) { s += lum[y * W + x]; n++; }
        c.score = Math.sqrt(c.area) * (s / n);
    }
    comps.sort((a, b) => b.score - a.score);
    // Merge points closer than 2.5% of the width
    const md = W * 0.025, out = [];
    for (const c of comps) {
        if (out.every(o => (o.x - c.x) ** 2 + (o.y - c.y) ** 2 > md * md)) out.push(c);
        if (out.length >= max) break;
    }
    return out.map(c => ({ x: c.x / scale, y: c.y / scale, score: c.score }));
}

/* -------------------------------------------- */
/*  Automatic fit (images made from the template)*/
/* -------------------------------------------- */

function greedyAssign(Q, C) {
    const pairs = [];
    for (let i = 0; i < Q.length; i++) for (let j = 0; j < C.length; j++) pairs.push([(Q[i][0] - C[j][0]) ** 2 + (Q[i][1] - C[j][1]) ** 2, i, j]);
    pairs.sort((a, b) => a[0] - b[0]);
    const m = new Map(), used = new Set();
    for (const [, i, j] of pairs) {
        if (m.has(i) || used.has(j)) continue;
        m.set(i, j); used.add(j);
    }
    return m;
}

/** Least-squares affine map P -> B (2D). */
function fitAffine(P, B) {
    // Solve [x y 1] M = [u v] with normal equations
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bu = [0, 0, 0], bv = [0, 0, 0];
    P.forEach(([x, y], k) => {
        const row = [x, y, 1];
        for (let i = 0; i < 3; i++) {
            for (let j = 0; j < 3; j++) A[i][j] += row[i] * row[j];
            bu[i] += row[i] * B[k][0]; bv[i] += row[i] * B[k][1];
        }
    });
    const solve = b => {
        const M = A.map((r, i) => [...r, b[i]]);
        for (let c = 0; c < 3; c++) {
            let p = c;
            for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
            [M[c], M[p]] = [M[p], M[c]];
            for (let r = 0; r < 3; r++) {
                if (r === c || !M[c][c]) continue;
                const f = M[r][c] / M[c][c];
                for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
            }
        }
        return M.map((r, i) => r[3] / (r[i] || 1));
    };
    const mu = solve(bu), mv = solve(bv);
    return ([x, y]) => [mu[0] * x + mu[1] * y + mu[2], mv[0] * x + mv[1] * y + mv[2]];
}

/**
 * Fit the official layout onto the detected points.
 * @returns {{pos: Object<string, [number, number]>, error: number}} positions in natural pixels and the mean error (fraction of width)
 */
export function autoFit(points, w, h) {
    const nodes = DATA.starChart.nodes;
    const P = nodes.map(n => [n.x, n.y]);
    const C = points.slice(0, Math.max(nodes.length + 8, 30)).map(p => [p.x, p.y]);
    if (C.length < nodes.length) return { pos: null, error: Infinity };
    // Start from the template frame
    let Q = P.map(([x, y]) => [((x - FRAME.x) / FRAME.w) * w, ((y - FRAME.y) / FRAME.h) * h]);
    let m;
    for (let it = 0; it < 12; it++) {
        m = greedyAssign(Q, C);
        const f = fitAffine(P, P.map((_, i) => C[m.get(i)]));
        Q = P.map(f);
    }
    m = greedyAssign(Q, C);
    let err = 0;
    const pos = {};
    nodes.forEach((n, i) => {
        const c = C[m.get(i)];
        err += Math.hypot(c[0] - Q[i][0], c[1] - Q[i][1]);
        pos[n.id] = [c[0], c[1]];
    });
    return { pos, error: err / nodes.length / w };
}

/* -------------------------------------------- */
/*  Template                                    */
/* -------------------------------------------- */

/** Download a PNG with the official star positions, to use as a base for the player's art. */
export async function downloadTemplate() {
    const k = 2, cv = document.createElement('canvas');
    cv.width = FRAME.w * k; cv.height = FRAME.h * k;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#070b1a';
    ctx.fillRect(0, 0, cv.width, cv.height);
    for (const n of DATA.starChart.nodes) {
        const x = (n.x - FRAME.x) * k, y = (n.y - FRAME.y) * k;
        const g = ctx.createRadialGradient(x, y, 0, x, y, 26);
        g.addColorStop(0, 'rgba(255,250,225,1)');
        g.addColorStop(0.25, 'rgba(255,236,170,.75)');
        g.addColorStop(1, 'rgba(255,220,140,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y, 26, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
    }
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'star-chart-template.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* -------------------------------------------- */
/*  Editor                                      */
/* -------------------------------------------- */

/** Order in which the guided mode asks for the stars: breadth-first from the Start. */
function guidedOrder() {
    const { nodes, edges, start } = DATA.starChart;
    const adj = new Map(nodes.map(n => [n.id, []]));
    for (const [a, b] of edges) { adj.get(a).push(b); adj.get(b).push(a); }
    const order = [start], seen = new Set(order);
    for (let i = 0; i < order.length; i++)
        for (const nb of adj.get(order[i]).sort()) if (!seen.has(nb)) { seen.add(nb); order.push(nb); }
    for (const n of nodes) if (!seen.has(n.id)) order.push(n.id);
    return { order, adj };
}

export class SkyEditor extends HandlebarsApplicationMixin(ApplicationV2) {
    static open(actor) {
        const id = `wonder-sky-${actor.id}`;
        const existing = foundry.applications.instances.get(id);
        if (existing) return existing.render({ force: true });
        return new SkyEditor(actor).render({ force: true });
    }

    constructor(actor) {
        super({ id: `wonder-sky-${actor.id}` });
        this.actor = actor;
        const sky = chartState(actor).sky;
        this.img = sky?.img ?? null;
        this.size = sky ? { w: sky.w, h: sky.h } : null;
        this.labels = sky?.labels ?? true;
        this.scale = sky?.scale ?? DEFAULT_SCALE;
        this.pos = {};
        if (sky?.pos) for (const [id, [x, y]] of Object.entries(sky.pos)) this.pos[id] = [x * sky.w, y * sky.h];
        this.points = [];
        this.status = null;
        const { order, adj } = guidedOrder();
        this.order = order;
        this.adj = adj;
        this.current = order.find(id => !this.pos[id]) ?? null;
        if (this.img) this.#analyse(false);
    }

    static DEFAULT_OPTIONS = {
        classes: ['wonder-app', 'wonder-sky-editor'],
        window: { icon: 'fa-solid fa-image', resizable: true },
        position: { width: 1040, height: 760 },
        actions: {
            pickImage: SkyEditor.#onPickImage,
            template: () => downloadTemplate(),
            autofit: SkyEditor.#onAutofit,
            pickStar: SkyEditor.#onPickStar,
            clearAll: SkyEditor.#onClearAll,
            toggleLabels: SkyEditor.#onToggleLabels,
            reset: SkyEditor.#onReset,
            save: SkyEditor.#onSave
        }
    };

    static PARTS = { main: { template: path('templates/sky-editor.hbs') } };

    get title() {
        return `${loc('Sky.Title')} — ${this.actor.name}`;
    }

    async #analyse(fit) {
        try {
            const img = await loadImage(this.img);
            this.size = { w: img.naturalWidth, h: img.naturalHeight };
            this.points = detectStars(img);
            if (fit) {
                const { pos, error } = autoFit(this.points, this.size.w, this.size.h);
                if (pos && error < 0.02) {
                    this.pos = pos;
                    this.status = { kind: 'ok', text: loc('Sky.AutoOk') };
                } else {
                    this.pos = {};
                    this.status = { kind: 'guided', text: loc('Sky.AutoFail') };
                }
                this.current = this.order.find(id => !this.pos[id]) ?? null;
            }
        } catch (err) {
            console.warn(`${MOD} | sky image`, err);
            this.points = [];
            this.status = { kind: 'error', text: loc('Sky.LoadError') };
        }
        this.render();
    }

    async _prepareContext() {
        const types = DATA.starChart.types;
        const nodes = Object.fromEntries(DATA.starChart.nodes.map(n => [n.id, n]));
        const size = this.size ?? { w: 520, h: 640 };
        const u = size.w / 520;
        const placed = this.order.filter(id => this.pos[id]).length;
        const near = new Set(this.current ? this.adj.get(this.current) : []);
        const label = id => (id === DATA.starChart.start ? 'Start' : types[nodes[id].type].short);
        return {
            img: this.img,
            w: size.w,
            h: size.h,
            u,
            // Drawn at the size they will have in the Star Chart
            r: 9 * u * this.scale,
            fontSize: 11.5 * u * this.scale,
            stroke: 2 * u * this.scale,
            labels: this.labels,
            scale: Math.round(this.scale * 100),
            status: this.status,
            placed,
            total: this.order.length,
            complete: placed === this.order.length,
            currentLabel: this.current ? label(this.current) : null,
            points: this.points.slice(0, 40).map(p => ({ x: p.x, y: p.y })),
            stars: this.order.map((id, i) => ({
                id,
                n: i + 1,
                label: label(id),
                placed: Boolean(this.pos[id]),
                current: id === this.current,
                near: near.has(id) && Boolean(this.pos[id]),
                x: this.pos[id]?.[0],
                y: this.pos[id]?.[1],
                anchor: (this.pos[id]?.[0] ?? 0) > size.w / 2 ? 'end' : 'start',
                lx: (this.pos[id]?.[0] ?? 0) > size.w / 2 ? -14 * u * this.scale : 14 * u * this.scale
            })),
            edges: DATA.starChart.edges
                .filter(([a, b]) => this.pos[a] && this.pos[b])
                .map(([a, b]) => ({ x1: this.pos[a][0], y1: this.pos[a][1], x2: this.pos[b][0], y2: this.pos[b][1] }))
        };
    }

    _onRender(context, options) {
        super._onRender?.(context, options);
        this.element.querySelector('input[name="scale"]')?.addEventListener('change', ev => {
            this.scale = Number(ev.target.value) / 100;
            this.render();
        });
        const svg = this.element.querySelector('svg.wonder-sky-canvas');
        if (!svg) return;
        const toSvg = ev => {
            const pt = svg.createSVGPoint();
            pt.x = ev.clientX; pt.y = ev.clientY;
            return pt.matrixTransform(svg.getScreenCTM().inverse());
        };
        const snap = p => {
            const size = this.size ?? { w: 520 };
            let best = null, bd = (size.w * 0.04) ** 2;
            for (const c of this.points) {
                const d = (c.x - p.x) ** 2 + (c.y - p.y) ** 2;
                if (d < bd) { bd = d; best = c; }
            }
            return best ? [best.x, best.y] : [p.x, p.y];
        };
        // Click on the image: place the current star
        svg.addEventListener('click', ev => {
            if (!this.img || !this.current || ev.target.closest('.sky-marker')) return;
            this.pos[this.current] = snap(toSvg(ev));
            this.current = this.order.find(id => !this.pos[id]) ?? null;
            this.status = null;
            this.render();
        });
        // Drag a placed star to adjust it
        svg.querySelectorAll('.sky-marker').forEach(el => {
            el.addEventListener('pointerdown', ev => {
                ev.preventDefault();
                ev.stopPropagation();
                const id = el.dataset.id;
                el.setPointerCapture(ev.pointerId);
                let moved = false;
                const move = e => {
                    moved = true;
                    const p = toSvg(e);
                    el.setAttribute('transform', `translate(${p.x} ${p.y})`);
                };
                const up = e => {
                    el.removeEventListener('pointermove', move);
                    el.removeEventListener('pointerup', up);
                    if (moved) this.pos[id] = snap(toSvg(e));
                    else this.current = id;
                    this.render();
                };
                el.addEventListener('pointermove', move);
                el.addEventListener('pointerup', up);
            });
        });
    }

    static async #onPickImage() {
        const FP = foundry.applications.apps?.FilePicker?.implementation ?? FilePicker.implementation ?? FilePicker;
        new FP({
            type: 'image',
            current: this.img ?? '',
            callback: src => {
                this.img = src;
                this.pos = {};
                this.current = this.order[0];
                this.status = { kind: 'working', text: loc('Sky.Analysing') };
                this.render();
                this.#analyse(true);
            }
        }).render(true);
    }

    static #onAutofit() {
        if (!this.points.length) return;
        const { pos, error } = autoFit(this.points, this.size.w, this.size.h);
        if (pos && error < 0.035) {
            this.pos = pos;
            this.current = null;
            this.status = { kind: 'ok', text: loc('Sky.AutoOk') };
        } else this.status = { kind: 'guided', text: loc('Sky.AutoFail') };
        this.render();
    }

    static #onPickStar(_event, target) {
        this.current = target.dataset.id;
        this.render();
    }

    static #onClearAll() {
        this.pos = {};
        this.current = this.order[0];
        this.render();
    }

    static #onToggleLabels() {
        this.labels = !this.labels;
        this.render();
    }

    static async #onReset() {
        await setChartFields(this.actor, { sky: null });
        ui.notifications.info(loc('Sky.ResetDone'));
        this.close();
    }

    static async #onSave() {
        if (!this.img || this.order.some(id => !this.pos[id])) return ui.notifications.warn(loc('Sky.Incomplete'));
        const { w, h } = this.size;
        const pos = Object.fromEntries(this.order.map(id => [id, [+(this.pos[id][0] / w).toFixed(5), +(this.pos[id][1] / h).toFixed(5)]]));
        await setChartFields(this.actor, { sky: { img: this.img, w, h, labels: this.labels, scale: this.scale, pos } });
        ui.notifications.info(loc('Sky.Saved'));
        this.close();
    }
}

/** Star Chart layout for an actor: the custom sky, or null for the default chart. */
export function skyLayout(actor) {
    const sky = chartState(actor).sky;
    if (!sky?.img || !sky.pos || !sky.w || !sky.h) return null;
    if (DATA.starChart.nodes.some(n => !sky.pos[n.id])) return null;
    const W = 520, H = Math.round((520 * sky.h) / sky.w);
    return {
        img: sky.img,
        W,
        H,
        labels: sky.labels !== false,
        scale: sky.scale ?? DEFAULT_SCALE,
        at: id => [sky.pos[id][0] * W, sky.pos[id][1] * H]
    };
}
