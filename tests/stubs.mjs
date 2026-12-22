/** Just enough of Foundry to load the module's scripts in Node and run the rules. */
import { readFileSync } from 'node:fs';

class Base { static DEFAULT_OPTIONS = {}; }
export class FakeActor {
    constructor({ uuid = 'Actor.a', name = 'A', system = {}, flags = {}, items = [], effects = [] } = {}) {
        Object.assign(this, { uuid, id: uuid.split('.')[1], name, system, flags, type: 'character', isOwner: true, img: '' });
        this.items = Object.assign(items, { get: id => items.find(i => i.id === id) });
        this.effects = Object.assign(effects, { has: id => effects.some(e => e.id === id) });
        this.log = [];
    }
    getFlag(_scope, key) { return this.flags[key]; }
    async update(data) {
        this.log.push(data);
        for (const [k, v] of Object.entries(data)) {
            const parts = k.split('.');
            if (parts[0] === 'flags') { (this.flags[parts[2]] ??= {})[parts[3]] = v; continue; }
            let at = this;
            for (const p of parts.slice(0, -1)) at = at[p] ??= {};
            at[parts.at(-1)] = v;
        }
    }
    async deleteEmbeddedDocuments(_type, ids) {
        for (const id of ids) this.effects.splice(this.effects.findIndex(e => e.id === id), 1);
    }
}
export const actors = [];
export const chat = [];
const en = JSON.parse(readFileSync(new URL('../lang/en.json', import.meta.url)));
const lookup = key => key.split('.').reduce((o, k) => o?.[k], en) ?? en[key] ?? key;

Object.assign(globalThis, {
    Actor: FakeActor,
    Hooks: { on: () => 1, once: () => {}, off() {}, events: {} },
    CONFIG: { DH: { ACTOR: { standardAttackId: 'ATTACK' } } },
    canvas: { ready: false },
    ui: { notifications: { warn() {}, info() {} }, resources: { currentFear: 2, updateFear: n => (ui.resources.currentFear = n) } },
    ChatMessage: { implementation: { create: d => (chat.push(d), d), getSpeaker: () => ({}) } },
    fromUuidSync: u => actors.find(a => a.uuid === u) ?? null,
    foundry: {
        applications: { api: { ApplicationV2: Base, HandlebarsApplicationMixin: C => class extends C {}, DialogV2: {} } },
        utils: { deepClone: structuredClone, escapeHTML: s => s, randomID: () => 'x'.repeat(16) }
    },
    game: {
        user: { id: 'u', isGM: false },
        users: [],
        actors,
        i18n: {
            localize: lookup,
            format: (k, d) => lookup(k).replace(/\{(\w+)\}/g, (_, n) => d[n])
        },
        settings: { get: () => true },
        system: { settings: { automation: { hopeFear: { players: true } } } },
        modules: { get: () => null }
    }
});
