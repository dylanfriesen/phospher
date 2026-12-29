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
