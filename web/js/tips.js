// What each control does, in plain words: shown at the foot of the controls panel.
// `modes`: the modes a control works in, when that isn't all of them.

const TURNS = ['xy', 'phase', 'polar', 'cover', 'spectrum', 'tunnel'];

export const TIPS = {
  // display
  intensity: { text: 'How bright the beam is. Turn it up if the trace looks faint, down if it burns to white.' },
  beam: { text: 'How thick the line is. Low is thin and sharp, high is wide and soft.' },
  persistence: { text: 'How long the trail stays on the screen. Low is crisp, high leaves long, smoky trails.' },
  bloom: { text: 'The soft halo of light around the line. At 0% you see only the line.' },
  afterglow: { text: 'Adds a blue-white flash where the beam has just been, on top of the slower trail.' },
  velocity: { text: 'Dims the line where the beam moves fast, like a real tube. At 0% it is evenly bright.' },
  smooth: { text: 'Draws extra points between samples, so curves look round instead of jagged.', modes: ['xy', 'phase'] },
  tint: { text: 'The colour of the screen and the interface. The last one follows the album art.' },
  graticule: { text: 'How bright the grid behind the trace is.' },
  gratStyle: { text: 'The lines behind the trace: a full grid, a centre cross, just the edge, or nothing.' },
  readout: { text: 'Shows the small numbers on the screen, like gain, time and frequency.' },
  curve: { text: 'Bends the picture slightly, like the glass of an old tube.' },
  ultraLayout: { text: 'For very wide windows: one wide grid, three scopes side by side, or the normal layout.' },

  // channels
  ch1Gain: { text: 'Makes the left channel bigger or smaller.', modes: ['xy', 'phase', 'sweep', 'polar', 'tunnel'] },
  ch2Gain: { text: 'Makes the right channel bigger or smaller.', modes: ['xy', 'phase', 'sweep', 'polar', 'tunnel'] },
  ch1Pos: { text: 'Moves the picture left or right. In Sweep it moves the trace up or down.' },
  ch2Pos: { text: 'Moves the picture up or down. In Sweep it moves the second trace, with Dual trace on.' },
  ch1Inv: { text: 'Flips the left channel. In XY this mirrors the picture left to right.', modes: ['xy', 'phase', 'sweep', 'polar', 'tunnel'] },
  ch2Inv: { text: 'Flips the right channel. In XY this turns the picture upside down.', modes: ['xy', 'phase', 'sweep', 'polar', 'tunnel'] },
  gain: { text: 'How strongly the music moves the beam. Turn it up for bigger waves.' },
  delay: { text: 'Holds the picture back if it runs ahead of the sound. Bluetooth speakers often need 150 to 250 ms.' },
  lowpass: { text: 'Removes sounds above this pitch. Turn it down for smoother shapes that follow the bass.' },
  coupling: { text: 'AC keeps the trace centred by removing any constant offset. DC shows the signal as it is.' },
  autoGain: { text: 'Keeps the picture about the same size in quiet and loud songs.' },
  swapXY: { text: 'Swaps the channels, so left moves the beam up and down and right moves it sideways.', modes: ['xy'] },
  rotation: { text: 'Turns the whole picture. Not used by Sweep or flat spectrum bars.', modes: TURNS },
  spin: { text: 'Keeps the picture turning by itself. The middle is still, either side turns that way.', modes: TURNS },
  zoom: { text: 'Makes the whole picture bigger or smaller. In Sweep it makes the waves taller.' },

  // timebase and trigger
  timeDiv: { text: 'How much time you see at once. Low zooms in on a few waves, high packs in more of the music.', modes: ['sweep', 'polar', 'tunnel'] },
  hPos: { text: 'Slides the wave sideways. To the right shows what came just before the trigger.', modes: ['sweep'] },
  mag10: { text: 'Zooms in on time, so waves look ten times wider.', modes: ['sweep'] },
  dual: { text: 'Draws left and right as two separate waves, one above the other.', modes: ['sweep'] },
  trigLevel: { text: 'The height the wave must cross to start a drawing. If the wave jitters, try moving this.', modes: ['sweep'] },
  trigSource: { text: 'Which signal holds the picture steady: both channels mixed, left, or right.', modes: ['sweep', 'polar'] },
  trigSlope: { text: 'Starts each drawing where the wave is going up, or where it is going down.', modes: ['sweep', 'polar'] },
  trigMode: { text: 'Auto always draws. Normal waits for the wave to cross the level, so silence stays blank.', modes: ['sweep'] },

  // modes
  rotate: { text: 'Turns XY by 45°, so mono is an upright line and wide stereo spreads sideways.', modes: ['xy'] },
  tau: { text: 'How far back the signal is compared with itself. Low is a thin shape, high opens into loops.', modes: ['phase'] },
  symmetry: { text: 'Repeats the wave around the circle. 1× is a plain ring, higher makes flowers. With Drop up, only in drops.', modes: ['polar'] },
  speed: { text: 'How fast the lines move, in every Polar template. Low glides slowly, 100% follows every tiny wave.', modes: ['polar'] },
  echo: { text: 'Adds rings that spread out from the circle and fade. Higher adds more, and they last longer.', modes: ['polar'] },
  reach: { text: 'How far the echo rings travel. Higher clears more space around the main shape. Needs Echo up.', modes: ['polar'] },
  echoMode: { text: 'On hits sends a ring outward on each big beat. Steady keeps older waves as fixed rings. Needs Echo up.', modes: ['polar'] },
  hitSense: { text: 'How easily a beat sends out a ring. Turn it down if there are too many. Needs Echo up, on hits.', modes: ['polar'] },
  drop: { text: 'Keeps the circle calm in quiet parts, tightens it in build-ups and lets it go wild on the drop.', modes: ['polar'] },
  dropColor: { text: 'Changes the colour of the beam while a drop is playing. Needs Drop turned up.', modes: ['polar'] },
  specStyle: { text: 'How the spectrum is drawn: bars, one line across, or wrapped into a ring.', modes: ['spectrum'] },
  specBars: { text: 'How many bands the sound is split into. Few is chunky, many shows more detail.', modes: ['spectrum'] },
  specFall: { text: 'How fast the bars drop back down after a sound.', modes: ['spectrum'] },
  specPeaks: { text: 'Leaves a small mark at the highest point each bar just reached.', modes: ['spectrum'] },
  tunSpeed: { text: 'How fast you fly. Bass, hits and drops push you along on top of this.', modes: ['tunnel'] },
  tunRings: { text: 'How many rings are in the tunnel at once.', modes: ['tunnel'] },
  tunTwist: { text: 'Turns the rings as they come. The middle is straight, either side twists that way.', modes: ['tunnel'] },
  coverStyle: { text: 'Draws the album art as outlines, or as one long spiral.', modes: ['cover'] },
  detail: { text: 'How much of the album art is drawn. Low keeps the main shapes, high adds the fine parts.', modes: ['cover'] },
  wobble: { text: 'How much the music shakes the album art.', modes: ['cover'] },
  pulse: { text: 'How much the album art swells and flashes with the beat.', modes: ['cover'] },
  titleCards: { text: 'Writes the song title on the screen when a new song starts.', modes: ['cover'] },
  autoPick: { text: 'Picks XY or Phase for each new song by how wide its stereo sound is.' },
};
