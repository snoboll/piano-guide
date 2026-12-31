// Each step is [notes, beats, fingers]. Notes are MIDI numbers; 60 is middle C.
const C = 60, D = 62, E = 64, F = 65, G = 67;
const finger = { [C]: 1, [D]: 2, [E]: 3, [F]: 4, [G]: 5 };
const line = (pairs) => pairs.map(([n, b]) => [[n], b, [finger[n]]]);

export const SONGS = [
  {
    id: 'five', name: 'Five notes', about: 'Thumb on middle C, one finger per key',
    steps: line([[C, 1], [D, 1], [E, 1], [F, 1], [G, 2], [F, 1], [E, 1], [D, 1], [C, 2]]),
  },
  {
    id: 'ode', name: 'Ode to Joy', about: 'The same five keys, 30 notes',
    steps: line([
      [E, 1], [E, 1], [F, 1], [G, 1], [G, 1], [F, 1], [E, 1], [D, 1], [C, 1], [C, 1], [D, 1], [E, 1], [E, 1.5], [D, 0.5], [D, 2],
      [E, 1], [E, 1], [F, 1], [G, 1], [G, 1], [F, 1], [E, 1], [D, 1], [C, 1], [C, 1], [D, 1], [E, 1], [D, 1.5], [C, 0.5], [C, 2],
    ]),
  },
  {
    id: 'chords', name: 'Three chords', about: 'C, F and G, three keys at once',
    steps: [
      [[60, 64, 67], 2, [1, 3, 5]], [[60, 65, 69], 2, [1, 3, 5]], [[59, 62, 67], 2, [1, 2, 5]], [[60, 64, 67], 2, [1, 3, 5]],
      [[60, 65, 69], 2, [1, 3, 5]], [[60, 64, 67], 2, [1, 3, 5]], [[59, 62, 67], 2, [1, 2, 5]], [[60, 64, 67], 4, [1, 3, 5]],
    ],
  },
  { id: 'record', name: 'Just record', about: 'Play your own thing in C major, no guiding', steps: null, quiet: true, key: 'C major' },
  { id: 'free', name: 'Free play', about: 'Play anything and see what it hears', steps: null },
];

// Chord practices for songs the player asked for: only the chord loops, to
// play along with the recording. The tune itself is not here.
export const CHORD_SONGS = [
  {
    id: 'vermilion-city', name: 'Vermilion City: chords only', by: 'No tune. Play along with the game music', each: 2, tempo: 124,
    chords: 'A A E A x4\nE7 E7 E7 E F#m E Bm E\nA A E A x4\nE7 E7 E7 E F#m E Bm E\nA A',
  },
  {
    id: 'aldrig-ga', name: 'Aldrig g\u00e5: chords only', by: 'No tune. Play along with Lovet\u2019s recording', each: 2, tempo: 128,
    chords: 'Bb F Gm Eb x4\nBb F Eb Eb Gm F Eb Eb x2\nBb F Gm Eb x4\nBb F Eb Eb Gm F Eb Eb x2',
  },
];
