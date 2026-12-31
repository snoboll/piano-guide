# Piano guide

A web app that listens to a real piano through the microphone and shows which
notes to play and whether you hit them. No MIDI cable, no build step, no packages to install.

## Run it on a computer

1. Install Node.js 20 or newer (https://nodejs.org).
2. In this folder, run `node serve.mjs`
3. Open http://localhost:4173 in Chrome or Safari and allow the microphone.

Opening `app/index.html` by double-clicking does not work: browsers block parts of it.
When run this way, recordings you save are put in a `recordings` folder here.

## Run it on a phone

Browsers only allow the microphone on https pages, so a phone can't use the
localhost address. Upload the contents of the `app` folder to any static web
host with https and open that address in Safari or Chrome.

## What is where

- `app/` the whole app
  - `app.js` screens, falling notes, song list
  - `listener.js`, `worklet.js`, `ears.js` microphone and note detection
  - `net.js`, `net.bin` small neural network that recognises notes
  - `engine.js` rule-based detection, used if the network can't load
  - `arrange.js` makes the 5 levels and splits the hands
  - `midi.js`, `make.js` songs from MIDI/MusicXML files, chords or own playing
  - `player.js` plays a song aloud
  - `songs.js`, `library.json` the songs
- `songs/` how the library was built
- `train/`, `tools/` how the network was trained (Python; training data not included)
- `test/` checks. `node test/songs.mjs`, `node test/make.mjs` and `node test/tone.mjs`
  work as they are. Several others need recordings or training data that are not
  included, and some use macOS only.

## Licences

- The network was trained partly on the MAESTRO dataset (Google Magenta),
  CC BY-NC-SA 4.0: https://magenta.tensorflow.org/datasets/maestro
  Non-commercial use only.
- The classical scores come from the Mutopia Project. Most are public domain, some are
  Creative Commons. Each song's licence is in `app/library.json` and `songs/scores.json`.
