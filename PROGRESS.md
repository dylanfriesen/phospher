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
