// Ranking the labeling queue plans thousands of phrases; keep it off the page's main thread.
import { buildComposerQueue } from './composer-queue.mjs';
self.onmessage = (event) => self.postMessage(buildComposerQueue(event.data));
