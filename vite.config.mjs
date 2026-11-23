import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Explicitly ship browser data only. Audio, model outputs and work files stay local.
export const browserData = [
  'dataset/catalog.json',
  ...['homero-moe', 'marge', 'negocio'].map(name => `dataset/${name}.simpsons.json`),
  ...['custom', 'pilot', 'church', 'shop'].map(name => `dataset/JCt2T4Tzlms/${name}.simpsons.json`),
  ...['catalog-before-gy', 'catalog-original'].map(name => `dataset/alignment-full/${name}.json`),
  ...['9H84VjihqSQ', 'GyHdttZ_rIQ', 'JCt2T4Tzlms', 'JUnc7onjqYI', 'Rza5kk9RuLk', 'kyIDbgCbYJo'].map(id => `dataset/waveforms/${id}.bin`),
];
export default defineConfig({
  base: './',
  publicDir: false,
  build: { target: 'es2022', sourcemap: false },
  plugins: [{
    name: 'browser-catalog',
    generateBundle() {
      for (const fileName of browserData) {
        const data = readFileSync(fileURLToPath(new URL(fileName, import.meta.url)));
        this.emitFile({ type: 'asset', fileName, source: fileName.endsWith('.json') ? JSON.stringify(JSON.parse(data)) : data });
      }
      this.emitFile({ type: 'asset', fileName: '.nojekyll', source: '' });
    },
  }],
});
