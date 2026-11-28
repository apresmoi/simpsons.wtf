// Labeling queue built from what the editor would actually play: the top takes for each target line,
// one item per unlabeled join. Labels then feed straight back into the same composer.
import { findPlans } from '../editor/variants.mjs';
import { composeScene } from '../editor/scene.mjs';
import { createJoinPolicy } from '../editor/acoustics.mjs';
import { applyLabels } from './labels.mjs';
import { pairId } from './pairs.mjs';

const KEEP = ['type', 'videoId', 'sourceId', 'character', 'text', 'start', 'end', 'srcStart', 'srcEnd', 'srcFrom', 'srcTo', 'words', 'kind'];
const pick = (clip) => Object.fromEntries(KEEP.filter((k) => clip[k] !== undefined).map((k) => [k, clip[k]]));

/**
 * targets: [{character, text}] in priority order. Returns [{id, character, targetText, left, right}].
 * @param {{segments: any[], targets: any[], reviews?: any[], takesPerLine?: number, limit?: number}} options
 */
export function buildComposerQueue({ segments, targets, reviews = [], takesPerLine = 3, limit = 300 }) {
  const labels = applyLabels(segments, reviews), joinPolicy = createJoinPolicy({ labels });
  const queue = [], seen = new Set(), lines = new Set();
  for (const { character, text } of targets) {
    const line = `${character}\0${text}`.toLowerCase();
    if (!character || !text?.trim() || lines.has(line)) continue;
    lines.add(line);
    for (const plan of findPlans(text, character, labels.segments, 'youtube', { limit: takesPerLine, joinPolicy })) {
      const scene = composeScene([{ id: 'q', character, text, take: plan.id }], { segments: labels.segments, kind: 'youtube', joinPolicy });
      const clips = scene.clips.filter((c) => c.type === 'dialogue');
      for (let i = 1; i < clips.length; i++) {
        const left = pick(clips[i - 1]), right = pick(clips[i]);
        const key = `${left.sourceId}#${left.srcFrom}-${left.srcTo}|${right.sourceId}#${right.srcFrom}-${right.srcTo}`;
        if (seen.has(key) || Object.values(labels.pairVerdicts(left, right)).some((v) => v === 'good' || v === 'bad')) continue;
        seen.add(key);
        queue.push({ id: pairId(left, right), character, targetText: text, left: { ...left, type: 'dialogue' }, right: { ...right, type: 'dialogue' } });
        if (queue.length >= limit) return queue;
      }
    }
  }
  return queue;
}
