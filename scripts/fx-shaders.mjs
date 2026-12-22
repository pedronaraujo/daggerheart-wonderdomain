/**
 * Star effects drawn on the graphics card (PIXI 7 meshes with their own shaders).
 * Nothing here knows about Foundry: a quad is given a place, a size and the time.
 *  - starField: what surrounds a token (Orbit, Constellation or Aura), in a back and a front half
 *  - bond: the two strands of starlight between the Stargazer and the Binary Star
 *  - burst: the transformation, and the Binary Star catching light
 *  - comet: the star that travels from one to the other
 */

export const PALETTE = {
    gold: [1.0, 0.76, 0.36],
    violet: [0.62, 0.45, 1.0],
    cyan: [0.36, 0.8, 1.0],
    rose: [0.95, 0.4, 0.5]
};
/** Half the side of a star field, in token radii. */
export const FIELD = 2.7;
export const BURST = 6;
export const MAX_STARS = 9;

const VERTEX = `
precision highp float;
attribute vec2 aVertexPosition;
uniform mat3 translationMatrix;
uniform mat3 projectionMatrix;
varying vec2 vP;
void main() {
    vP = aVertexPosition;
    gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);
}`;

const COMMON = `
precision highp float;
varying vec2 vP;
uniform float uTime;
uniform float uAlpha;
const float TAU = 6.2831853;
float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash2(i), hash2(i + vec2(1, 0)), f.x), mix(hash2(i + vec2(0, 1)), hash2(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { v += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3; a *= 0.5; }
    return v;
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
// a star: a small white core, a soft body and four thin rays
vec3 star(vec2 p, float size, vec3 color, float power) {
    p /= size;
    float d = length(p);
    float core = exp(-d * d * 5.0);
    float body = 0.22 / (1.0 + d * d * 5.0) * smoothstep(5.0, 0.0, d);
    float rays = (exp(-abs(p.x) * 9.0) * exp(-abs(p.y) * 0.9) + exp(-abs(p.y) * 9.0) * exp(-abs(p.x) * 0.9)) * smoothstep(6.0, 0.0, d);
    return (vec3(1.0) * core * 1.3 + color * (body * 1.6 + rays * 0.75)) * power;
}
float segment(vec2 p, vec2 a, vec2 b, out float h) {
    vec2 pa = p - a, ba = b - a;
    h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
    return length(pa - ba * h);
}`;

/* uSide: -1 what passes behind the token, +1 what passes in front of it */
const FIELD_FRAG = `${COMMON}
uniform vec3 uColA;
uniform vec3 uColB;
uniform float uStyle;
uniform float uSide;
uniform float uSeed;
uniform float uBorn;
uniform float uLink;
uniform vec3 uStars[${MAX_STARS}];
uniform vec2 uNext[${MAX_STARS}];
uniform float uCount;

// a tilted orbit with a star and its long tail; only the half on this side is drawn
vec3 orbitRing(vec2 p, float radius, float squash, float angle, float speed, float phase, vec3 color, float size) {
    vec2 q = rot(angle) * p;
    vec2 e = vec2(q.x, q.y / squash);
    float a = atan(e.y, e.x);
    float side = sin(a) >= 0.0 ? 1.0 : -1.0;
    float r = length(e);
    // distance to the ellipse, corrected for the squash
    float d = abs(r - radius) * mix(squash, 1.0, abs(cos(a)));
    float depth = 0.72 + 0.28 * sin(a);
    float head = uTime * speed + phase;
    float behind = fract((head - a) / TAU);
    float tail = exp(-behind * 5.5);
    float width = 0.018 + 0.030 * tail;
    float line = exp(-pow(d / width, 2.0));
    vec3 c = color * line * (0.16 + 1.5 * tail) * depth;
    c += color * exp(-d * 11.0) * tail * 0.5 * depth;
    // dust left along the tail
    float cell = floor(a * 16.0);
    float dust = step(0.72, hash(cell + uSeed)) * exp(-pow((r - radius - 0.10 * (hash(cell + 3.0) - 0.5)) / 0.022, 2.0));
    c += mix(color, vec3(1.0), 0.6) * dust * tail * (0.5 + 0.5 * sin(uTime * 5.0 + cell));
    c *= step(0.0, side * uSide);
    vec2 h = vec2(cos(head), sin(head) * squash) * radius;
    float hs = sin(head) >= 0.0 ? 1.0 : -1.0;
    c += star(rot(-angle) * (q - h), size * (0.82 + 0.25 * sin(head)), color, 1.15) * step(0.0, hs * uSide);
    return c;
}

vec3 orbitLook(vec2 p, float grow) {
    float turn = uTime * 0.10 + uSeed;
    vec3 c = orbitRing(p, 1.72 * grow, 0.36, turn, 1.25, uSeed, uColA, 0.17);
    c += orbitRing(p, 1.46 * grow, 0.42, turn + 1.25, -1.6, uSeed + 2.0, uColB, 0.13);
    c += orbitRing(p, 1.98 * grow, 0.30, turn + 2.35, 0.95, uSeed + 4.0, mix(uColA, vec3(1.0), 0.45), 0.10);
    return c;
}

vec3 constellationLook(vec2 p, float grow) {
    vec2 q = rot(uTime * 0.09) * p;
    vec3 c = vec3(0.0);
    float shownTo = grow * (uCount + 1.0);
    for (int i = 0; i < ${MAX_STARS}; i++) {
        float fi = float(i);
        if (fi >= uCount) break;
        vec2 a = uStars[i].xy;
        float h;
        float d = segment(q, a, uNext[i], h);
        float drawn = clamp(shownTo - fi, 0.0, 1.0);
        float on = step(h, drawn);
        // light that travels along the lines
        float run = fract(uTime * 0.16 * uCount / 6.0) * uCount;
        float pulse = exp(-pow((fi + h - run) * 3.2, 2.0)) + exp(-pow((fi + h - run + uCount) * 3.2, 2.0)) + exp(-pow((fi + h - run - uCount) * 3.2, 2.0));
        vec3 lc = mix(uColA, uColB, 0.5 + 0.5 * sin(fi * 2.1 + uSeed));
        c += lc * on * (exp(-pow(d / 0.014, 2.0)) * (0.55 + 1.6 * pulse) + exp(-d * 15.0) * (0.10 + 0.55 * pulse));
        float tw = 0.72 + 0.28 * sin(uTime * (1.7 + hash(fi + uSeed) * 1.6) + fi * 2.4);
        c += star(rot(-uTime * 0.09) * (q - a), uStars[i].z, lc, tw * smoothstep(0.0, 0.3, drawn));
    }
    // faint stars scattered on the ring
    vec2 g = q * 5.0;
    vec2 id = floor(g);
    vec2 o = fract(g) - 0.5 - 0.6 * (vec2(hash2(id), hash2(id + 9.0)) - 0.5);
    float ring = smoothstep(1.0, 1.3, length(p)) * smoothstep(2.25, 1.7, length(p));
    c += vec3(0.85, 0.9, 1.0) * step(0.62, hash2(id + 4.0)) * exp(-dot(o, o) * 260.0) * ring * (0.4 + 0.6 * sin(uTime * 2.0 + hash2(id) * TAU)) * grow;
    return c * (uSide < 0.0 ? 1.0 : 0.0);
}

vec3 auraLook(vec2 p, float grow) {
    float r = length(p);
    vec2 dir = p / max(r, 1e-3);
    // flames of starlight that rise from the rim (sampled on the direction: no seam)
    float n = fbm(dir * 2.3 + vec2(uSeed, -uTime * 0.16) + p * 0.35);
    float n2 = fbm(dir * 5.0 - vec2(uTime * 0.34, uSeed) + r * vec2(1.1, -2.2));
    float reach = 1.02 + (0.24 + 1.05 * pow(n, 1.6) + 0.42 * n2) * grow * (0.9 + 0.1 * sin(uTime * 1.6));
    float k = clamp((r - 0.9) / max(reach - 0.9, 0.05), 0.0, 1.0);
    float flame = pow(1.0 - k, 1.7) * smoothstep(0.80, 1.0, r);
    vec3 c = mix(vec3(1.0, 0.97, 0.92), uColA, smoothstep(0.0, 0.35, k));
    c = mix(c, uColB, smoothstep(0.35, 0.95, k)) * flame * (0.85 + 0.75 * n2);
    // prominences: thin threads of light
    float thread = 1.0 - smoothstep(0.0, 0.05, abs(n2 - 0.5));
    c += uColA * thread * flame * 0.55;
    c += uColA * exp(-pow((r - 1.03) / 0.035, 2.0)) * 0.9 * grow;
    // sparks that leave the corona
    float ang = atan(p.y, p.x);
    float lane = floor((ang + 3.1416) * 5.0);
    float life = fract(uTime * (0.22 + 0.2 * hash(lane + uSeed)) + hash(lane * 3.7 + uSeed));
    float la = (lane + 0.5 + 0.5 * (hash(lane) - 0.5)) / 5.0 - 3.1416;
    vec2 sp = vec2(cos(la), sin(la)) * (1.05 + 1.1 * life);
    c += star(p - sp, 0.055, mix(uColA, uColB, life), step(0.45, hash(lane + 11.0)) * (1.0 - life) * smoothstep(0.0, 0.15, life)) * grow;
    return c * (uSide < 0.0 ? 1.0 : 0.0);
}

void main() {
    vec2 p = vP * ${FIELD.toFixed(1)};
    float r = length(p);
    float grow = 1.0 - pow(1.0 - clamp(uBorn / 1.1, 0.0, 1.0), 3.0);
    vec3 c = uStyle < 0.5 ? orbitLook(p, grow) : uStyle < 1.5 ? constellationLook(p, grow) : auraLook(p, grow);
    float shade = 0.0;
    if (uSide < 0.0) {
        // every look sits on a thin corona and a little night, so it reads on bright maps too
        float corona = exp(-max(r - 0.95, 0.0) * 5.0) * smoothstep(0.7, 0.98, r);
        float wisps = 0.55 + 0.9 * fbm(p * 1.7 + vec2(uTime * 0.12, -uTime * 0.2) + uSeed);
        c += uColA * corona * wisps * 0.62 * grow;
        shade = 0.36 * smoothstep(2.3, 0.95, r) * grow;
    }
    float edge = smoothstep(${FIELD.toFixed(1)}, ${(FIELD - 0.5).toFixed(1)}, r);
    // out of range: the light goes out, a dim ember stays
    float grey = dot(c, vec3(0.3, 0.5, 0.2));
    c = mix(vec3(0.75, 0.42, 0.5) * grey * 0.45, c, uLink);
    shade *= mix(0.45, 1.0, uLink);
    gl_FragColor = vec4(c * edge, shade * edge) * uAlpha;
}`;

/* The quad is the space between the two tokens: x from 0 to uLen, y across, both in token radii. */
export const BOND_HALF = 1.6;
const BOND_FRAG = `${COMMON}
uniform vec3 uColA;
uniform vec3 uColB;
uniform float uLen;
uniform float uLink;
uniform float uGrow;
uniform vec2 uRadii;

void main() {
    float x = vP.x * uLen, y = vP.y * ${BOND_HALF.toFixed(1)};
    float u = vP.x;
    float inner = max(uLen - uRadii.x - uRadii.y, 0.01);
    // 0 at one rim, 1 at the other
    float s = clamp((x - uRadii.x) / inner, 0.0, 1.0);
    float body = smoothstep(uRadii.x * 0.75, uRadii.x * 1.05, x) * smoothstep(uLen - uRadii.y * 0.75, uLen - uRadii.y * 1.05, x);
    float env = sin(3.14159 * s);
    float wide = min(0.34, 0.10 + inner * 0.05) * (0.35 + 0.65 * env);
    float tear = 1.0 - uLink;
    float jitter = (fbm(vec2(x * 1.6, uTime * 1.4)) - 0.5) * (0.16 + 0.9 * tear) * env;
    float turns = max(1.0, floor(inner / 2.6 + 0.5));
    float w = s * turns * 3.14159;
    // gravity pulls the middle of the bond a little to one side
    float bow = 0.16 * env * sin(uTime * 0.7);
    float a = w * 2.0 - uTime * 1.7;
    float y1 = bow + jitter + wide * sin(a), y2 = bow + jitter - wide * sin(a);
    float z1 = 0.62 + 0.38 * cos(a), z2 = 0.62 - 0.38 * cos(a);
    vec3 near = mix(uColA, uColB, smoothstep(0.1, 0.9, s));
    vec3 c = vec3(0.0);
    // two strands, each flowing its own way
    float f1 = 0.45 + 1.1 * pow(noise(vec2(x * 1.5 - uTime * 3.0, 1.0)), 2.0);
    float f2 = 0.45 + 1.1 * pow(noise(vec2(x * 1.5 + uTime * 3.0, 7.0)), 2.0);
    float t1 = 0.030 * z1 + 0.012, t2 = 0.030 * z2 + 0.012;
    float d1 = abs(y - y1), d2 = abs(y - y2);
    c += mix(uColA, vec3(1.0), 0.25) * (exp(-pow(d1 / t1, 2.0)) * 1.25 + exp(-d1 * 9.0) * 0.30) * f1 * z1;
    c += mix(uColB, vec3(1.0), 0.25) * (exp(-pow(d2 / t2, 2.0)) * 1.25 + exp(-d2 * 9.0) * 0.30) * f2 * z2;
    // mist between them
    c += near * exp(-pow((y - bow) / 0.42, 2.0)) * 0.13 * (0.5 + fbm(vec2(x * 1.2 - uTime * 0.5, y * 3.0)));
    // stars carried by the strands
    for (int k = 0; k < 2; k++) {
        float dirn = k == 0 ? 1.0 : -1.0;
        float cells = x * 0.9 - dirn * uTime * 0.85;
        float id = floor(cells);
        float cx = (id + 0.5 + dirn * uTime * 0.85) / 0.9;
        float cs = clamp((cx - uRadii.x) / inner, 0.0, 1.0);
        float ca = cs * turns * 6.28318 - uTime * 1.7;
        float ce = sin(3.14159 * cs);
        float cw = min(0.34, 0.10 + inner * 0.05) * (0.35 + 0.65 * ce);
        float cy = 0.16 * ce * sin(uTime * 0.7) + dirn * cw * sin(ca);
        float on = step(0.35, hash(id + float(k) * 31.0));
        c += star(vec2(x - cx, y - cy), 0.085 + 0.05 * hash(id), k == 0 ? uColA : uColB, on * ce * uLink * (0.8 + 0.4 * sin(uTime * 6.0 + id)));
    }
    // the centre of mass: where the two stars meet
    float beat = 0.7 + 0.3 * sin(uTime * 2.2);
    c += star(vec2(x - uRadii.x - inner * 0.5, y - bow), 0.17, mix(uColA, uColB, 0.5), beat * uLink * smoothstep(0.8, 2.2, inner));
    // out of range: only frayed ends are left, reaching for each other
    float ends = max(exp(-max(x - uRadii.x, 0.0) * 1.25), exp(-max(uLen - uRadii.y - x, 0.0) * 1.25));
    float broken = ends * (0.4 + 0.6 * noise(vec2(x * 7.0, uTime * 6.0)));
    vec3 lost = vec3(0.95, 0.42, 0.52) * dot(c, vec3(0.4));
    c = mix(lost * broken, c, uLink);
    // it grows from the Stargazer to the Binary Star
    c *= smoothstep(uGrow + 0.02, uGrow - 0.06, s);
    float shade = 0.30 * exp(-pow((y - bow) / 0.5, 2.0)) * mix(ends * 0.5, 1.0, uLink) * step(s, uGrow);
    float side = smoothstep(${BOND_HALF.toFixed(1)}, ${(BOND_HALF - 0.4).toFixed(1)}, abs(y));
    gl_FragColor = vec4(c, shade) * body * side * uAlpha;
}`;

/* uP runs from 0 to 1. Until 0.4 the light falls in; there it catches fire; then it opens. */
const BURST_FRAG = `${COMMON}
uniform vec3 uColA;
uniform vec3 uColB;
uniform float uP;
uniform float uSeed;
void main() {
    vec2 p = vP * ${BURST.toFixed(1)};
    float r = length(p), ang = atan(p.y, p.x);
    vec3 c = vec3(0.0);
    float shade = 0.0;
    float g = clamp(uP / 0.4, 0.0, 1.0);
    float o = clamp((uP - 0.4) / 0.6, 0.0, 1.0);
    if (uP < 0.42) {
        // threads of starlight fall into the token, turning as they go
        float swirl = ang + 0.9 * (1.0 - g) * log(max(r, 0.2)) + g * 1.6;
        for (int k = 0; k < 3; k++) {
            float fk = float(k), n = 26.0 + fk * 13.0;
            float cell = floor((swirl / TAU + 0.5) * n);
            float off = fract((swirl / TAU + 0.5) * n) - 0.5;
            float start = hash(cell + fk * 57.0 + uSeed);
            float at = mix(5.6, 0.7, pow(clamp(g * 1.5 - start * 0.5, 0.0, 1.0), 2.2));
            float len = 0.5 + 2.4 * g;
            float along = pow(smoothstep(at + len, at, r), 2.0) * smoothstep(at - 0.05, at, r);
            float across = off * r * TAU / n;
            float thin = exp(-pow(across / (0.016 + 0.012 * fk), 2.0)) + 0.18 * exp(-abs(across) * 14.0);
            vec3 tint = mix(uColA, uColB, hash(cell + fk));
            c += (tint + 0.25) * along * thin * smoothstep(0.0, 0.25, g) * 1.3;
            c += star(vec2(cos(ang), sin(ang)) * (r - at) + vec2(-sin(ang), cos(ang)) * across, 0.085, tint, step(0.62, hash(cell * 1.7 + fk)) * smoothstep(0.0, 0.2, g));
        }
        float rim = 1.05 + 1.4 * pow(1.0 - g, 2.0);
        c += uColA * exp(-pow((r - rim) / 0.05, 2.0)) * g * 1.2;
        c += uColA * exp(-r * r * 0.9) * g * g * 0.8;
        shade = 0.62 * smoothstep(5.8, 0.6, r) * g;
    }
    if (o > 0.0) {
        float out3 = 1.0 - pow(1.0 - o, 3.0);
        float fade = pow(1.0 - o, 1.6);
        // the flash
        c += vec3(1.0, 0.97, 0.9) * exp(-r * r * (0.55 + 5.0 * o)) * pow(1.0 - o, 3.0) * 2.6;
        float ray = pow(noise(vec2(ang * 5.0 + uSeed, 2.0)) * 0.6 + noise(vec2(ang * 13.0, uSeed)) * 0.4, 2.4);
        c += mix(vec3(1.0), uColA, 0.6) * ray * exp(-r * (0.55 + 1.6 * o)) * fade * 3.0;
        // two rings of light, one chasing the other
        float R = 0.8 + 4.5 * out3;
        float torn = 0.45 + 0.75 * fbm(vec2(ang * 3.0, uSeed + o * 2.0));
        c += uColA * exp(-pow((r - R) / (0.045 + 0.13 * o), 2.0)) * fade * 1.9 * torn;
        c += uColB * exp(-pow((r - R * 0.86) / (0.03 + 0.07 * o), 2.0)) * fade * 1.4;
        c += mix(uColA, uColB, 0.5) * smoothstep(R, R * 0.35, r) * step(r, R) * 0.10 * fade;
        // stars thrown outwards that hang and twinkle
        for (int k = 0; k < 2; k++) {
            float fk = float(k), n = 22.0 + fk * 9.0;
            float cell = floor((ang / TAU + 0.5) * n);
            float off = fract((ang / TAU + 0.5) * n) - 0.5 - 0.5 * (hash(cell + fk * 5.0 + uSeed) - 0.5);
            float at = (1.3 + 3.9 * hash(cell * 2.3 + fk + uSeed)) * out3;
            c += star(vec2(r - at, off * r * TAU / n), 0.09 + 0.09 * hash(cell + 2.0), mix(uColA, uColB, hash(cell + 8.0)), pow(1.0 - o, 0.9) * (0.65 + 0.35 * sin(uTime * 17.0 + cell * 3.0)));
        }
        shade = 0.55 * smoothstep(5.8, 0.6, r) * fade;
    }
    float edge = smoothstep(${BURST.toFixed(1)}, ${(BURST - 0.9).toFixed(1)}, r);
    gl_FragColor = vec4(c, shade) * edge * uAlpha;
}`;

/* Same space as the bond. The star flies on an arc and leaves dust behind. */
const COMET_FRAG = `${COMMON}
uniform vec3 uColA;
uniform vec3 uColB;
uniform float uLen;
uniform float uP;
float arc(float s) { return -0.85 * sin(3.14159 * s) * min(1.0, uLen / 6.0); }
void main() {
    float x = vP.x * uLen, y = vP.y * ${BOND_HALF.toFixed(1)};
    float s = clamp(vP.x, 0.0, 1.0);
    float q = uP * uP * (3.0 - 2.0 * uP);
    vec3 tint = mix(uColA, uColB, q);
    float back = (q - s) * uLen;
    float dy = y - arc(s);
    float on = step(0.0, back);
    float wake = exp(-back * 0.55) * on;
    vec3 c = tint * exp(-pow(dy / (0.03 + 0.06 * exp(-back * 1.5)), 2.0)) * wake * 1.8;
    c += mix(uColA, vec3(1.0), 0.3) * exp(-abs(dy) * 6.0) * wake * 0.5;
    float cell = floor(x * 6.0);
    float drift = (hash(cell) - 0.5) * (0.15 + 0.35 * clamp(back * 0.35, 0.0, 1.0));
    c += star(vec2(x - (cell + 0.5) / 6.0, dy - drift), 0.05 + 0.05 * hash(cell + 3.0), tint, step(0.4, hash(cell + 7.0)) * exp(-back * 0.4) * on * (0.6 + 0.4 * sin(uTime * 14.0 + cell)));
    c += star(vec2(x - q * uLen, y - arc(q)), 0.30, tint, 1.7);
    float side = smoothstep(${BOND_HALF.toFixed(1)}, ${(BOND_HALF - 0.25).toFixed(1)}, abs(y));
    gl_FragColor = vec4(c, 0.0) * side * smoothstep(0.0, 0.08, uP) * smoothstep(1.0, 0.94, uP) * uAlpha;
}`;

/* -------------------------------------------- */

const programs = new Map();
function program(name, frag) {
    if (!programs.has(name)) programs.set(name, PIXI.Program.from(VERTEX, frag, `wonder-${name}-${Math.random().toString(36).slice(2, 7)}`));
    return programs.get(name);
}

const square = () => new PIXI.Geometry().addAttribute('aVertexPosition', [-1, -1, 1, -1, 1, 1, -1, 1], 2).addIndex([0, 1, 2, 0, 2, 3]);
/** x from 0 to 1 (from one token to the other), y from -1 to 1 */
const strip = () => new PIXI.Geometry().addAttribute('aVertexPosition', [0, -1, 1, -1, 1, 1, 0, 1], 2).addIndex([0, 1, 2, 0, 2, 3]);

function mesh(geometry, name, frag, uniforms) {
    const m = new PIXI.Mesh(geometry, new PIXI.Shader(program(name, frag), { uTime: 0, uAlpha: 1, ...uniforms }));
    m.eventMode = 'none';
    return m;
}

const STYLE = { orbit: 0, constellation: 1, aura: 2 };

/** A ring of stars that is always the same for the same seed. */
export function ringStars(seed, count) {
    const rnd = n => { const v = Math.sin((seed + n) * 127.1) * 43758.5453; return v - Math.floor(v); };
    const n = Math.min(MAX_STARS, Math.max(5, count));
    const out = new Float32Array(MAX_STARS * 3);
    for (let i = 0; i < n; i++) {
        const a = ((i + 0.6 * (rnd(i) - 0.5)) / n) * Math.PI * 2, r = 1.42 + 0.62 * rnd(i + 20);
        out.set([Math.cos(a) * r, Math.sin(a) * r, 0.11 + 0.09 * rnd(i + 40)], i * 3);
    }
    // where the line of each star goes: worked out here, a loop inside a loop takes the card long to compile
    const next = new Float32Array(MAX_STARS * 2);
    for (let i = 0; i < n; i++) next.set(out.subarray(((i + 1) % n) * 3, ((i + 1) % n) * 3 + 2), i * 2);
    return { stars: out, next, count: n };
}

/** What surrounds a token: two meshes, one for behind it and one for in front of it. */
export function starField({ style, colorA, colorB, seed = 1, count = 6 }) {
    const ring = ringStars(seed, count);
    const make = side => mesh(square(), 'field', FIELD_FRAG, {
        uColA: colorA, uColB: colorB, uStyle: STYLE[style] ?? 0, uSide: side, uSeed: seed, uBorn: 0, uLink: 1, uStars: ring.stars, uNext: ring.next, uCount: ring.count
    });
    // only the orbits pass in front of the token
    return { back: make(-1), front: style === 'orbit' ? make(1) : null };
}
export const bond = (colorA, colorB) => mesh(strip(), 'bond', BOND_FRAG, { uColA: colorA, uColB: colorB, uLen: 4, uLink: 1, uGrow: 1.1, uRadii: [1, 1] });
export const burst = (colorA, colorB, seed) => mesh(square(), 'burst', BURST_FRAG, { uColA: colorA, uColB: colorB, uP: 0, uSeed: seed });
export const comet = (colorA, colorB) => mesh(strip(), 'comet', COMET_FRAG, { uColA: colorA, uColB: colorB, uLen: 4, uP: 0 });

/** Compile everything now, with a drawing nobody sees, so the first transformation does not stutter. */
export function warmUp(renderer) {
    const box = new PIXI.Container(), { gold, cyan } = PALETTE;
    const field = starField({ style: 'orbit', colorA: gold, colorB: cyan });
    box.addChild(field.back, field.front, bond(gold, cyan), burst(gold, cyan, 1), comet(gold, cyan));
    const target = PIXI.RenderTexture.create({ width: 4, height: 4 });
    renderer.render(box, { renderTexture: target });
    target.destroy(true);
    box.destroy({ children: true });
}

/** Stretch a strip between two points. @param {number} unit pixels of one token radius */
export function between(m, a, b, unit) {
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    m.position.set(a.x, a.y);
    m.rotation = Math.atan2(dy, dx);
    m.scale.set(len, BOND_HALF * unit);
    m.shader.uniforms.uLen = len / unit;
    return len / unit;
}
