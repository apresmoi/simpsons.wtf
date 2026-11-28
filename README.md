# Simpsons WTF

A static scene editor that composes Latin American Spanish dialogue from indexed YouTube clips. The interface is in English; dialogue preserves the source audio.

## Development

Requires Node.js 22 or later.

```sh
git clone https://github.com/apresmoi/simpsons.wtf.git
cd simpsons.wtf
npm ci
npm run dev
```

To validate and build from a fresh checkout:

```sh
git clone https://github.com/apresmoi/simpsons.wtf.git
cd simpsons.wtf
npm ci
npm test
npm run build
npm run preview
```

## Architecture

This repository uses npm workspaces with one root lockfile. The root package coordinates commands; website/package.json owns the web dependencies. Run the commands above from the repository root. The development server uses port 8873.

```text
website/
  src/
    components/     React views and avatars
    editor/         Composition, variants, pacing and state
    playback/       YouTube transport and clip monitoring
    timeline/       Waveform editor and range selection
    catalog/        Word prediction and display labels
    sharing/        Story format and URL encoding
  public/
    catalog/        Current catalog and link compatibility snapshots
    stories/        Curated compositions
    waveforms/      Peaks only, no playable audio
  tests/           Unit tests and headless browser checks
pipeline/
  scripts/         Offline processing and catalog generation
  notebooks/       Generated Colab notebook
  tests/           Processing tests
  experiments/     Playback experiments
  README.md        Processing workflow
data/             Ignored audio, transcripts and checkpoints
.github/workflows/ Build and GitHub Pages deployment
```

The static build is written to website/dist. Processing data is outside the Vite root and is not copied into the build. Public filenames changed, but shared story hashes retain their original contents and catalog identities.

React and TypeScript render the player controls, script rows, curated story library and trim dialog. Vite builds static HTML, CSS and JavaScript. No application server is required.

The editor store handles compilation, persistence and exact share links. Playback uses a separate YouTube transport with three reusable iframe slots. Its clock subscription is separate from document edits, so playback updates do not rerender every script row. The advanced waveform timeline is an imperative canvas component with explicit React mount and cleanup. Matching, alignment metadata, story serialization and clip monitoring remain independently tested modules.

Write dialogue, choose a character, shuffle available takes, add pauses or visual actions, and trim clips in the advanced timeline. The catalog can only supply words that are present. Short clips, inferred character labels and YouTube buffering can still produce imperfect results. Changing the UI framework does not make iframe playback sample-accurate.

Sharing produces a compressed URL containing the selected composition. Existing v1 and v2 links remain supported, including archived catalog references. There is no short-link database or Worker.

## Deployment and processing

Pushes to main run tests, type checking, the Vite build and GitHub Pages deployment. Pull requests only validate the build. The site is served at https://apresmoi.github.io/simpsons.wtf/. A custom domain requires separate DNS and Pages configuration.

Vite serves website/public, which contains only the browser catalog, curated stories and waveform peaks. Downloaded audio, video and processing outputs are excluded. Playback uses YouTube exclusively. Local audio is retained only for transcription and alignment evaluation; see pipeline/README.md for the processing workflow and limitations.
