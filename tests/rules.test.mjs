import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeActor, actors, chat } from './stubs.mjs';

const { DATA, queue } = await import('../scripts/util.mjs');
DATA.starChart = JSON.parse(readFileSync(new URL('../data/star-chart.json', import.meta.url)));
const compat = await import('../scripts/compat.mjs');
const Stars = await import('../scripts/star-chart.mjs');
const Auto = await import('../scripts/automation.mjs');

const roll = (total, { hope = 7, fear = 3, crit = false } = {}) => ({
    total, isCritical: crit, withHope: !crit && hope > fear, withFear: !crit && fear > hope, dHope: { total: hope }, dFear: { total: fear }
});
const adversary = new FakeActor({ uuid: 'Actor.adv', name: 'Bandit', system: { difficulty: 13 } });
actors.push(adversary);
/** The three shapes the system used for a target at the moment the roll hooks run. */
const shapes = {
    '2.12/2.13 plain data': { actorId: 'Actor.adv', difficulty: 13 },
    '2.14 Token': { actor: adversary },
    '2.14 Token document': { document: { actor: adversary } }
};

for (const [name, target] of Object.entries(shapes)) {
    test(`hit and miss are read from the target (${name})`, () => {
        assert.equal(compat.targetActor(target), adversary);
        assert.equal(compat.rollOutcome({ evaluated: roll(13), targets: [target] }).success, true);
        assert.equal(compat.rollOutcome({ evaluated: roll(12), targets: [target] }).success, false);
        assert.equal(compat.rollOutcome({ evaluated: roll(2, { crit: true }), targets: [target] }).success, true);
    });
}
test('without target or Difficulty only the GM knows', () => {
    assert.equal(compat.rollOutcome({ evaluated: roll(20), targets: [] }).success, null);
    assert.equal(compat.rollOutcome({ evaluated: roll(15), roll: { difficulty: 16 } }).success, false);
});

function stargazer(tokens, { odds = false } = {}) {
    const flags = {};
    const form = {
        id: 'wonderConstForm1', name: 'form', type: 'feature', flags,
        system: { resource: { value: tokens } },
        getFlag: (_s, k) => flags[k],
        async update(d) {
            if ('system.resource.value' in d) this.system.resource.value = d['system.resource.value'];
            if ('flags.daggerheart-wonderdomain.fading' in d) flags.fading = true;
        }
    };
    const items = [form];
    if (odds) items.push({ id: 'odds', type: 'feature', system: {}, getFlag: (_s, k) => (k === 'againstTheOdds' ? true : undefined) });
    return new FakeActor({ uuid: 'Actor.star', system: {}, items });
}
const attack = (actor, r) => ({ actor, evaluated: r, targets: [shapes['2.12/2.13 plain data']], action: { id: 'ATTACK' }, actionType: 'action' });

test('Against the Odds: a hit with Hope still spends the token', async () => {
    const a = stargazer(3, { odds: true });
    await Stars.onDualityRoll(attack(a, roll(18)));
    assert.equal(Stars.astral(a), 2);
});
test('Against the Odds: a failure with Hope keeps it, a failure with Fear does not', async () => {
    const a = stargazer(3, { odds: true });
    await Stars.onDualityRoll(attack(a, roll(9)));
    assert.equal(Stars.astral(a), 3);
    await Stars.onDualityRoll(attack(a, roll(9, { hope: 2, fear: 7 })));
    assert.equal(Stars.astral(a), 2);
});
test('last token on a hit: the form waits for the damage; on a miss it does not', async () => {
    const hit = stargazer(1);
    await Stars.onDualityRoll(attack(hit, roll(18)));
    assert.equal(Stars.isFading(hit), true);
    const miss = stargazer(1);
    await Stars.onDualityRoll(attack(miss, roll(5)));
    assert.equal(Stars.astral(miss), 0);
    assert.equal(Stars.isFading(miss), false);
});
test('reaction rolls and companion rolls spend nothing', async () => {
    const a = stargazer(3);
    await Stars.onDualityRoll({ ...attack(a, roll(18)), actionType: 'reaction' });
    await Stars.onDualityRoll({ ...attack(a, roll(18)), companion: {} });
    assert.equal(Stars.astral(a), 3);
});

test('path to a locked star is connected and starts next to a lit one', () => {
    const linked = (a, b) => DATA.starChart.edges.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
    for (const { id } of DATA.starChart.nodes) {
        if (id === 's0') continue;
        const path = Stars.pathTo(['a'], id);
        if (id === 'a') { assert.deepEqual(path, []); continue; }
        assert.equal(path.at(-1), id);
        assert.ok(linked('s0', path[0]) || linked('a', path[0]));
        path.slice(1).forEach((n, i) => assert.ok(linked(path[i], n)));
    }
});
test('marking stars quickly loses none of them', async () => {
    const a = new FakeActor({ uuid: 'Actor.fast', system: { levelData: { level: { current: 5 } } } });
    await Promise.all(['a', 'c', 'g'].map(id => Stars.toggleStar(a, id)));
    assert.deepEqual(Stars.chartState(a).marked, ['a', 'c', 'g']);
});
test('a star that holds others cannot be unmarked', async () => {
    const a = new FakeActor({ uuid: 'Actor.hold', system: { levelData: { level: { current: 5 } } }, flags: { stars: { marked: ['a', 'e'] } } });
    await Stars.toggleStar(a, 'a');
    assert.deepEqual(Stars.chartState(a).marked, ['a', 'e']);
    await Stars.toggleStar(a, 'e');
    assert.deepEqual(Stars.chartState(a).marked, ['a']);
});
test('the queue goes on after a job fails', async () => {
    const seen = [];
    const bad = queue('k', async () => { throw new Error('x'); });
    const good = queue('k', async () => seen.push(1));
    await assert.rejects(bad);
    await good;
    assert.deepEqual(seen, [1]);
});

test('Dream Signal on Fear joins the resources of the roll itself, before any await', () => {
    const effect = { id: 'e', name: 'Dream', img: '', getFlag: () => ({ onHope: 'clearStress', onFear: 'gmFear' }) };
    const a = new FakeActor({ uuid: 'Actor.dream', effects: [effect] });
    const added = [];
    Auto.consumeNextRoll({ actor: a, evaluated: roll(9, { hope: 1, fear: 5 }), resourceUpdates: { addResources: l => added.push(...l) } });
    assert.deepEqual(added, [{ key: 'fear', value: 1, enabled: true }]);
});
test('Fidgety Bolt leaps for half of the damage that was rolled', async () => {
    chat.length = 0;
    const a = new FakeActor();
    const item = { name: 'Fidgety Bolt', img: '', getFlag: () => true };
    await Auto.fidgetyLeaps({ actor: a, item, evaluated: roll(15, { hope: 9, fear: 8 }), damage: { main: { total: 27 } }, source: { message: 'm1' } });
    assert.equal(chat.length, 1);
    assert.match(chat[0].content, /wonder-big">13</);
});

/* ---------------- v2.1: dice thrown once, Tag Team Rolls ---------------- */
const TT = await import('../scripts/tag-team.mjs');
const { chatCard, roll: throwDice } = await import('../scripts/util.mjs');

test('dice already thrown on the table are not thrown again by the chat card', async () => {
    let shown = 0;
    globalThis.Roll = class { constructor(f) { this.formula = f; } async evaluate() { this.total = 3; return this; } };
    game.dice3d = { showForRoll: async () => { shown++; } };
    const r = await throwDice('1d4');
    chat.length = 0;
    await chatCard(new FakeActor(), { title: 'Empyrean Call', rolls: [r] });
    assert.equal(shown, 1);
    assert.equal(chat[0].flags['dice-so-nice'].skip, true);
    await chatCard(new FakeActor(), { title: 'Other', rolls: [{ total: 6 }] });
    assert.equal(chat[1].flags['dice-so-nice'], undefined);
    game.dice3d = undefined;
});

const formActor = (uuid, tokens, marked = ['a', 'c', 'h', 'k']) => {
    const form = {
        id: 'wonderConstForm1', type: 'feature', flags: {}, getFlag: () => undefined,
        system: { resource: { value: tokens }, actions: new Map([['wndFormTwinStrik', { use: async () => { form.used.push('twin'); form.system.resource.value -= 1; } }]]) },
        used: [], async update(d) { if ('system.resource.value' in d) form.system.resource.value = d['system.resource.value']; }
    };
    const a = new FakeActor({
        uuid, name: uuid, flags: { stars: { marked, name: 'O Farol' } }, items: [form],
        system: { attack: { id: 'ATTACK', uuid: `${uuid}.attack`, name: 'Standard' }, levelData: { level: { current: 5 } }, resources: { hope: { value: 3 } } }
    });
    return { a, form };
};

test('Tag Team: the standard attack of the form comes first, once, even with a weapon in hand', () => {
    const { a } = formActor('Actor.tt1', 3);
    const member = { damageRollOptions: [{ value: 'sword', label: 'Sword', group: 'Sword' }, { value: 'Actor.tt1.attack', label: 'Unarmed', group: 'x' }] };
    TT.addAttackOption(a, member);
    assert.deepEqual(member.damageRollOptions.map(o => o.value), ['Actor.tt1.attack', 'sword']);
    assert.match(member.damageRollOptions[0].group, /O Farol/);
    const out = new FakeActor({ uuid: 'Actor.no', system: { attack: { uuid: 'z' } } }), same = { damageRollOptions: [] };
    TT.addAttackOption(out, same);
    assert.equal(same.damageRollOptions.length, 0);
});

test('Tag Team: abilities keep a token for the roll and need the standard attack', () => {
    const { a } = formActor('Actor.tt2', 2);
    const twin = p => p.abilities.find(x => x.id === 'wndFormTwinStrik');
    let p = TT.plan(a, 'Actor.tt2.attack', ['wndFormTwinStrik']);
    assert.equal(twin(p).on, true);
    assert.equal(p.cost, 2);
    p = TT.plan(a, 'agility', ['wndFormTwinStrik']);
    assert.equal(twin(p).on, false);
    assert.equal(twin(p).disabled, true);
    assert.equal(p.cost, 1);
    const poor = formActor('Actor.tt3', 1);
    p = TT.plan(poor.a, 'Actor.tt3.attack', ['wndFormTwinStrik']);
    assert.equal(twin(p).on, false);
});

test('Tag Team: nothing is spent while rolling; the end settles each character once', async () => {
    const { a, form } = formActor('Actor.tt4', 3);
    a.flags.tagTeam = { abilities: ['wndFormTwinStrik'] };
    const b = new FakeActor({ uuid: 'Actor.tt5', name: 'B', system: { attack: { uuid: 'b' } } });
    actors.push(a, b);
    actors.get = id => actors.find(x => x.id === id);
    let during = null, finished = 0, cancelled = 0;
    class Dialog {
        static DEFAULT_OPTIONS = { actions: { async finishRoll() { if (this.poor) return 'refused'; finished++; this.party.system.tagTeam = { members: {} }; } } };
        async _preparePartContext(_id, ctx) { return ctx; }
        async makeTraitRoll(_e, key) { during = TT.isTagTeamRoll({ actor: actors.get(key) }); return 1; }
        async makeAbilityRoll() { cancelled++; }
        party = { system: { tagTeam: { initiator: { memberId: a.id }, members: {
            [a.id]: { rollChoice: 'Actor.tt4.attack', selected: true, roll: roll(18, { hope: 9, fear: 4 }), rollData: { options: { targets: [{ difficulty: 12 }], roll: {} } } },
            [b.id]: { rollChoice: 'agility', roll: roll(9, { hope: 2, fear: 6 }), rollData: { options: {} } }
        } } } };
    }
    game.system.api = { applications: { dialogs: { TagTeamDialog: Dialog } } };
    globalThis.MouseEvent ??= class { constructor(_t, o) { Object.assign(this, o); } };
    const sent = [];
    game.socket = { emit: (_c, m) => sent.push(m) };
    const errors = [];
    assert.equal(TT.install(() => true, e => errors.push(e)), true);
    TT.install(() => true, e => errors.push(e)); // twice (development reload): still wrapped once
    const app = new Dialog();
    await app.makeTraitRoll({}, a.id);
    assert.equal(during, true);
    assert.equal(TT.isTagTeamRoll({ actor: a }), false);
    app.poor = true;
    await Dialog.DEFAULT_OPTIONS.actions.finishRoll.call(app);
    assert.equal(form.system.resource.value, 3);
    app.poor = false;
    await Dialog.DEFAULT_OPTIONS.actions.finishRoll.call(app);
    assert.deepEqual(errors, []);
    assert.equal(finished, 1);
    assert.deepEqual(form.used, ['twin']);
    assert.equal(form.system.resource.value, 1); // Twin Strike 1 + the roll 1
    assert.equal(sent.length, 1);
    assert.equal(sent[0].outcome.success, true);
    assert.deepEqual(a.flags.tagTeam.abilities, []);
});
