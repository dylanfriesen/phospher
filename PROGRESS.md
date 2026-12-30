# Progress

## 2026-12-29 — first build (d25ef59, c01bdfa)

**What:** Phosphor, a static oscilloscope page that follows Spotify. It has five
modes (XY, phase, sweep, polar, cover), a WebGL2 phosphor renderer, tab, screen
and input capture through an AudioWorklet, PKCE login, playback through the Web
Playback SDK or Connect, and a library panel (playlists, liked, recent, search,
album and playlist pages).

**Why audio is captured:** Spotify's audio-analysis and audio-features return
403 for this app (created after November 2024; tested), and the SDK's audio is
protected by DRM. Capturing audio is the only way to get a real signal.

**Verified:** headless Chrome (nerv-debug) screenshots of every mode, album-art
tracing on a real i.scdn.co cover, and the signed-in UI against a mocked Web
API: library, playlist page, devices menu, the play request, and the
expired-session path. A GLM review found 10 issues; 7 were fixed, 1 had already
been fixed, and 2 were skipped (the login-code retry and a speculative SDK
race).

**Not verified:** real playback through the SDK and real tab-audio capture.
Headless Chrome has no Widevine and no audio output. These need a run in a real
browser.

**Cost:** one session, plus one oc:glm review (about 16 minutes).

## 2026-12-29: upgrades, terminal miniplayer, herdr dock

**Phosphor (75d9d16):**
- **Smoother beam:** Lanczos-3 upsampling, 4× by default.
- **Auto mode:** picks XY when stereo correlation is below 0.5 and Phase otherwise. Manual picks are remembered per track and per artist.
- **Remembered audio source:** a permitted input reconnects silently; tab and screen capture take one click.
- **Spiral-scan covers:** brightness comes from beam dwell time, and light-background covers are inverted.

Verified headlessly: auto mode switched to XY on a fake wide-stereo feed, an artist's remembered mode was applied, and spiral scan was screenshotted on two covers. The first spiral version only changed the zig-zag width and was unrecognisable, so it was rewritten to use dwell time.

**Miniplayer (`mini/`):** the spec went to oc:luna first. That job stalled for 20 minutes with no output while another Luna job shared the Go quota, so I stopped it and gave the spec to claude@kanto (Sonnet), which finished in about 4 minutes. Its self-tests pass. I checked its braille output as a dot render, and its token storage is 0700/0600 with a state check. Persistence was raised from 0.8 to 0.9, as the worker suggested.

**herdr dock (`herdr/phosphor-dock`):** a version-checked `doc.set` on the herdr-app doc, with a backup first. The first live run passed `--json` to the miniplayer as an argument, so it exited; I fixed that and added cleanup for a dead miniplayer's strip. It is now docked under Kanto / Claude Code as t40. herdr-app hadn't redrawn that tab yet, so the panes are still at their old size (t3d is 151×47).

**Not verified:** a real Spotify login and playback in the miniplayer, and how it looks inside herdr-app.

## 2026-12-29: reliability pass

**Fixed, each reproduced first:**
- **Graticule missing on Windows:** `fwidth()` inside the screens loop gave nothing under D3D11 (RX 9070), so no grid lines were drawn. SwiftShader draws them, which is why headless checks on kanto never showed it. Line width is now computed from the layout.
- **False hits on fast screens:** the onset detector ran once per frame. In a simulated 30 s mix at 180 Hz it made 24 false hits; at a steady analysis rate it makes 0. Dense, noisy material still gives some (20, was 42).
- **Two tabs signed each other out** when Spotify rotated the refresh token. Tabs now share the token and refresh one at a time.
- **Shared links** could store out-of-range values (symmetry 50000). Numbers are now clamped to their knob's range (`RANGES` in `settings.js`).
- **Rate limits:** `Retry-After` now holds back every request, including polling.
- **Player:** a slow poll no longer flips the play button back. The next song shows within about 0.7 s of the last one ending on another device (was up to 2.5 s).
- **Keyboard:** shortcuts work after using the volume slider, Escape closes help, and Space presses a button reached with Tab.
- **Capture:** a failed start releases the stream. A missing or blocked audio input says so.

**Added:** the display stays awake in fullscreen or with the interface hidden, and `tests/` covers the parts that need no browser.

**Not verified:** a real Spotify login, SDK playback, and real tab capture. These were tested against a mocked API and synthetic audio.

## 2026-12-29: library panel rebuilt

- **Look:** the same tabs, headings and glow as the controls panel. Covers are phosphor-tinted until pointed at or playing; missing covers get a Lissajous figure.
- **New:** Liked and Queue tabs, add to queue, open a song's album, find within a playlist or Liked Songs (loads up to 2,000 songs), search by type with paging, full keyboard control, "Try again" on errors.
- **Navigation:** pages stack, so Back keeps your place and loads nothing again. The account and log out moved into a small menu.
- **Fixed:** Pause sent "play" (and Play sent "pause") when music was on another device, because the optimistic update flipped the state first.
- **Queue limits:** Spotify can't jump within the queue or remove from it, so clicking a queued song skips forward to it.

Verified against a mocked API in Chrome on a real GPU, at desktop and phone widths. Not yet tried with a real Spotify account.

## 2026-12-29: basic scope by default

- **Default:** Polar with no echo or symmetry, a plain circle rippled by the music (was XY).
- **Existing browsers** switch to it once (`startBasic` in `settings.js`). The setup they had is kept as the template "My earlier setup".
- **Links:** setup links now always name their mode. Older ones without a mode still open in XY.

## 2026-12-29: tips for every control

The foot of the controls panel explains the control you point at, focus or touch, and says when it only works in some modes (amber when that isn't the current one). The texts are in `web/js/tips.js`; a test fails if a setting has none.

## 2026-12-29: echo rings travel further

Hit rings now fly out to about twice the distance or more, keep moving while they fade, and live longer (about 1 to 2.4 s). None is cut short by the ring limit at two hits a second. Steady rings are spaced wider too.

## 2026-12-29: Drop, for dubstep and EDM

- **`web/js/drop.js`** hears quiet parts, build-ups and drops from sub-bass, loudness and treble, each compared with the rest of the song. It works at any volume, and learns treble only while there is bass, because build-up noise is often the brightest part.
- **Polar's Drop knob** (off by default): calm, dim ring with no echo rings in quiet parts; shrinks and trembles in a build-up; in the drop it twists, spins with each hit, breathes with the bass and uses the Symmetry setting. The drop lands with three rings. **Drop colour** shifts the beam to pink (blue if it is pink already).
- **Starter "The Drop"** uses it all. Without music, the demo signal runs a pretend 20 s song.
- Checked on synthetic dubstep and house tracks, not real songs. The thresholds are in `update()`.

## 2026-12-29: Polar speed

**Speed** (50% by default) slows Polar down. Below 100%, `glide()` in `scope.js` takes a new slice of music only every so often (about 0.2 s at 50%, 0.5 s at 0%) and moves each point there on a critically damped spring. Rotation and echo rings slow down too. Hits, bass and drops still react at once. 100% is the old live behaviour.

Speed is a preference, like the ultrawide layout: templates and links neither store nor change it, so one dial sets it for every Polar setup.

## 2026-12-29: sync

- **Fixed:** the Speed smoothing also smoothed loudness, so at 50% the ring swelled about 200 ms after the beat. Now only the shape glides, and its size follows the live loudness: about 30 ms at every speed (measured by cross-correlating ring size with the audio).
- **Delay** (Channels tab, Sync): holds picture, beats and hits back 0 to 500 ms for speakers that play late. A preference, so templates don't change it.
- Not measured: the delay inside Chrome's tab capture and real speakers.

## 2026-12-29: echo reach

**Reach** (Polar) sets how far echo rings travel, for both kinds of ring; Echo now only sets how many there are and how long they last. Rings stay faint until they are clear of the main shape, and dim when more than three are out, so busy songs keep a readable centre.

## 2026-12-29: Spotify rate limit

The herdr strip runs `phosphor-mini json` every 2 s while playing. Each run was a new process, so none knew about an earlier 429 and they kept asking. Runs now share the wait time and the last answer (`mini/src/shared.js`): at most one request every 5 s, and none while Spotify says to wait.

The page had the same fault: Spotify's response didn't list Retry-After as readable by browsers, so it assumed 1 s and kept asking. It now waits 5 s, 15 s, 45 s ... up to 15 min, remembers that across reloads and tabs, and polls every 15 s (was 6) while music plays in the browser.

**The herdr strip is switched off** (2026-12-29, on request): while `~/.config/phosphor-mini/strip-off` exists on kanto, `phosphor-mini json` answers `{}` without contacting Spotify, so the strip shows "Nothing playing". Delete the file to bring it back.

- **Rotation** only worked in XY and Phase. It now turns every picture except Sweep and flat spectrum bars, and **Spin** keeps it turning.

## 2026-12-30: Lyrics

Off by default. **Y** or the button beside the device cycles off, below the scope, and drawn by the beam. `lyrics.js` looks a song up once on lrclib.net (exact match first, then a search limited to recordings within 3 s of the same length) and remembers 80 songs, including ones it did not have. LRCLIB sees title, artist, album, length, IP address and the page's origin. The CSP allows it in `server/Caddyfile`, so the container needs a restart when deploying this.

## 2026-12-30: Auto show and templates for songs and playlists

Both live in `show.js` and the Saved tab. **Auto show (T)** moves through the starred templates on a drop, a strong hit once the time is up, or a new song. A template can be tied to the playing song, playlist or album; a song's choice beats its playlist's, and both beat Auto show. The setup you had before is kept (also over a reload) and comes back afterwards.

## 2026-12-30: No more echoes on held notes

Hits came from spectral flux on the analyser's dB bytes, where a shimmer (piano strings beating, vibrato) looks like an onset. A hit now also needs new energy: amplitude above each pitch's own peak over the last 20 analyser frames, or a strong jump after the sound died away (fast drums). Synthetic checks at 60, 120 and 180 Hz: a piano ballad went from about 85 false hits in 30 s to 0 or 1 with every chord caught, vibrato strings from over 100 to 0, and drums in noise from 47 of 56 (20 false) to 56 of 56 (none).

## 2026-12-30: Clips

**V** or the camera button saves the last 15 s as an MP4 (1080p60, H.264 and AAC, under 10 MB, portrait on a portrait screen). `clip.js` encodes all the time with WebCodecs and keeps the last 16 s in memory; `mp4.js` writes the file. The song title, artist and the line of lyrics are drawn in. It can be switched off on the Display tab.

## 2026-12-30: Optional account and phone remote

`server/accounts/server.mjs` (no dependencies, container `phosphor-accounts`) does both. **Only the private Tailscale address gets it**: Caddy's port 8081 has `/api`, and the public edge still uses 8080, the page alone, where the buttons stay hidden. To offer accounts publicly, point the edge at 8081 and add a rate limit there first.

- **Account:** scrypt passwords, hashed session tokens, guesses slowed per name, one JSON file per person in `data/users` (git-ignored). Carries templates, looks, stars, pins and dial settings; per-screen things (Delay, ultrawide layout, clips) stay put. Changes on two devices are merged; dials only change on sign-in, reload or Sync now. No email, so a forgotten password is reset with `docker exec phosphor-accounts node /app/server.mjs reset NAME` and a container restart.
- **Phone remote:** the screen makes a random key and shows it as a QR code (`qr.js`). Screen and phones each hold an event stream; the server passes messages between holders of the same key and stores nothing. The screen checks every command.

## 2026-12-30: "This PC" sound source

`helper/windows`: a 14 kB program that captures what one program plays (Windows process loopback) and hands it to the page on `ws://127.0.0.1:8463`. No share dialog, no banner, reconnects by itself. It accepts only the Phosphor origins listed in the source, listens on this PC only, and captures only while a page is connected. `install.ps1` compiles it with the C# compiler in Windows and starts it at sign-in; `-Remove` takes it off. The page needs no AudioContext for it: `soft-analyser.js` stands in for the browser's analyser.
