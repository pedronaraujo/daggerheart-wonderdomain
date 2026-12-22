/**
 * One place that knows how the Daggerheart system describes a roll.
 * The shape of `config` changed between 2.12, 2.13 and 2.14: targets are plain data in the first two
 * and Token objects in the last, and the per-target result is only filled in after the roll hooks run.
 */

/** Actor behind an entry of config.targets, whatever its shape. */
export function targetActor(target) {
    if (!target) return null;
    if (target instanceof Actor) return target;
    const direct = target.actor ?? target.document?.actor;
    if (direct instanceof Actor) return direct;
    const byUuid = target.actorId ? fromUuidSync(target.actorId) : null;
    return byUuid instanceof Actor ? byUuid : null;
}

/** Number the roll must reach to hit this target, or null when unknown. */
function targetNumber(target) {
    const actor = targetActor(target);
    const n = target.difficulty ?? actor?.system?.difficulty ?? target.evasion ?? actor?.system?.evasion;
    return Number.isFinite(Number(n)) && n !== null && n !== '' ? Number(n) : null;
}

export const isReaction = config => config?.actionType === 'reaction' || config?.roll?.type === 'reaction';

/**
 * Read the outcome of a roll from a system config.
 * `success` is true, false, or null when only the GM knows (no target and no Difficulty).
 */
export function rollOutcome(config, { difficulty = null } = {}) {
    if (config?.outcome) return config.outcome; // worked out before (Tag Team Rolls)
    const r = config?.evaluated ?? null;
    if (!r) return { rolled: false, success: null, withHope: false, withFear: false, isCritical: false, total: null };
    const isCritical = Boolean(r.isCritical);
    const total = Number(r.total);
    const dc = difficulty ?? config.roll?.difficulty ?? null;
    let success = null;
    if (isCritical) success = true;
    else if (dc) success = total >= Number(dc);
    else {
        const numbers = (config.targets ?? []).map(targetNumber).filter(n => n !== null);
        if (numbers.length) success = numbers.some(n => total >= n);
    }
    return { rolled: true, success, withHope: Boolean(r.withHope), withFear: Boolean(r.withFear), isCritical, total };
}

/**
 * Add a resource change to the roll being resolved, so it is merged with what the system itself applies
 * (two separate writes to the same resource would overwrite each other). Call it synchronously in a roll hook.
 * @returns {boolean} false when the system does not offer the map
 */
export function addToRoll(config, key, value) {
    if (typeof config?.resourceUpdates?.addResources !== 'function') return false;
    config.resourceUpdates.addResources([{ key, value, enabled: true }]);
    return true;
}

/** Does the system hand out Hope and Fear by itself for this user's rolls? */
export function hopeFearAutomated() {
    const hf = game.system.settings?.automation?.hopeFear;
    return Boolean(game.user.isGM ? (hf?.gm || hf?.players) : hf?.players);
}

export async function changeFear(delta) {
    await ui.resources?.updateFear?.(Math.max(0, (ui.resources.currentFear ?? 0) + delta));
}
