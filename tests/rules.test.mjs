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
