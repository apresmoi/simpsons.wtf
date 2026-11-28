import test from 'node:test';
import assert from 'node:assert/strict';
import {relative, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readdir} from 'node:fs/promises';

// Vite copies public verbatim. Processing inputs must never enter that directory.
test('public assets contain only catalog, stories, review metadata and waveform peaks', async () => {
  const root = new URL('../public/', import.meta.url);
  const files = await readdir(root, {recursive: true, withFileTypes: true});
  for (const file of files.filter(entry => entry.isFile())) {
    const path = relative(fileURLToPath(root), join(file.parentPath, file.name));
    assert.match(path, /^(?:\.nojekyll|catalog\/[\w-]+\.json|reviews\/coverage\.json|stories\/[\w-]+\.simpsons\.json|waveforms\/[\w-]+\.bin)$/);
  }
});
