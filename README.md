# simpsons.wtf

**Make the Simpsons say anything.** Type a line, pick a character, and hear it stitched together from real Latin American Spanish dub clips.

**Try it at [simpsons.wtf](https://simpsons.wtf)**

## How it works

1. You write dialogue and choose who says it.
2. The editor finds each word in a catalog of timestamped clips from YouTube.
3. It plays the clips back to back, straight from YouTube, as one scene.
4. You can share the scene as a single link. No account and no server needed.

The interface is in English. The dialogue keeps the original Spanish dub audio.

## Features

- **Takes:** shuffle between every clip of the same word until it sounds right.
- **Pacing:** add pauses and visual actions between lines.
- **Trim:** fine-tune any cut on a waveform timeline.
- **Stories:** start from a library of curated scenes.
- **Share links:** the whole scene is compressed into the URL, and old links keep working.

## Limitations

- Only words that appear in the catalog can be used.
- Character labels are inferred automatically and can be wrong.
- Very short words or fast speech may not cut cleanly.
- YouTube buffering means playback is never perfectly sample-accurate.

## Development

Requires Node.js 22 or later.

```sh
git clone https://github.com/apresmoi/simpsons.wtf.git
cd simpsons.wtf
npm ci
npm run dev
```

The dev server runs at http://127.0.0.1:8873.

To test and build from a fresh checkout:

```sh
git clone https://github.com/apresmoi/simpsons.wtf.git
cd simpsons.wtf
npm ci
npm test
npm run test:pipeline
npm run build
npm run preview
```

## Project layout

```text
website/              The editor (React, TypeScript, Vite)
  src/
    components/       Views and avatars
    editor/           Composition, takes, pacing and state
    playback/         YouTube transport and clip monitoring
    timeline/         Waveform editor and range selection
    catalog/          Word lookup and labels
    sharing/          Story format and URL encoding
  public/
    catalog/          Word catalog, plus snapshots that keep old links working
    stories/          Curated scenes
    waveforms/        Waveform peaks only, no playable audio
  tests/              Unit and headless browser tests
pipeline/             Offline transcription, alignment and catalog building
  scripts/            Processing scripts
  notebooks/          Generated Colab notebook
  tests/              Processing tests
  experiments/        Playback experiments
docs/                 Alignment research notes
data/                 Local audio, transcripts and checkpoints (not in git)
```

The site is fully static. Playback uses three reusable YouTube players, and the playback clock is kept separate from editing so the script does not rerender on every tick. The pipeline turns source videos into the word catalog; see [pipeline/README.md](pipeline/README.md) for that workflow.

## Deployment

Every push to `main` runs the tests, type checks, builds, and deploys to GitHub Pages at [simpsons.wtf](https://simpsons.wtf). Pull requests only run the checks.

Only the catalog, stories and waveform peaks are published. No downloaded audio or video ever ships with the site.
