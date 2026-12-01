// Every join the labeler could queue (all main voices plus any named), for scoring offline by score_joins.py.
// Usage (repository root): node pipeline/scripts/export_join_candidates.mjs [CHARACTER ...] > data/join-candidates.json
import { readFile } from 'node:fs/promises';
import { buildComposerQueue, catalogTargets, mainVoices } from '../../website/src/review/composer-queue.mjs';

const read = async (path) => JSON.parse(await readFile(new URL(`../../${path}`, import.meta.url)));
const { segments } = await read('website/public/catalog/catalog.json');
const voices = [...new Set([...mainVoices(segments), ...process.argv.slice(2)])];
const targets = catalogTargets(segments, await read('website/review/targets.json'), voices);
const { queue } = buildComposerQueue({ segments, targets, reviews: await read('website/labels/reviews.json'), limit: Infinity });
const clip = ({ videoId, sourceId, text, start, end, srcStart, srcEnd, words }) => ({ videoId, sourceId, text, start, end, srcStart, srcEnd, words });
process.stdout.write(JSON.stringify(queue.map((q) => ({ key: q.key, character: q.character, left: clip(q.left), right: clip(q.right) }))));
