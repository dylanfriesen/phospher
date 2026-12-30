# Phosphor — oscilloscope for Spotify

A web page that draws your music the way an XY oscilloscope does: the left
channel moves the beam sideways, the right channel moves it up and down, and
album covers are traced as single beam paths. A phosphor-style renderer adds
glow, persistence, a graticule and CRT curvature.

## How it works

- **Audio:** Spotify does not let web pages read its audio, and its
  audio-analysis endpoints return 403 for apps created after November 2024
  (checked 2026-12-29). So the page captures audio itself, with
  `getDisplayMedia` on its own tab, another tab or the whole screen, or with
  `getUserMedia` on a loopback or line-in device. On Windows the small helper in
  `helper/windows` can hand over what Chrome or the Spotify app plays, with no share
  dialog. An AudioWorklet
  (`web/js/tap-worklet.js`) streams every stereo sample into a ring buffer
  (`audio.js`). Nothing leaves the browser.
- **Spotify:** PKCE login in the browser (`auth.js`), using only the public
  client ID in `web/config.js`. The client secret stays in `.env` and is never
  served. The Web Playback SDK makes the tab a Spotify Connect device (this
  needs Premium). Otherwise the page controls and follows whatever device is
  active (`player.js`). The library panel (`library.js`) covers playlists,
  Liked Songs, Recent, search, and album and playlist pages.
- **Modes** (`scope.js`):
  - **XY** (optional mid/side goniometer)
  - **Phase:** the signal plotted against itself a moment later, which makes
    shapes even from mono
  - **Sweep:** a triggered waveform, with optional dual trace
  - **Polar:** the waveform wrapped around a circle, with symmetry
  - **Spectrum:** bass to treble as bars, a line or a ring (`spectrum.js`)
  - **Tunnel:** the waveform as rings flying towards you (`tunnel.js`)
  - **Cover:** the album art drawn by the beam, with audio wobble and a beat
    pulse
- **Tracing** (`trace.js`): Canny-style edges, chained into strokes,
  simplified, ordered by nearest neighbour, then resampled to exactly 4096
  points so any two images can morph point for point (`cover.js`). Title cards
  trace rendered text the same way.
- **Renderer** (`renderer.js`): WebGL2. Each segment is an analytically
  integrated Gaussian line, so a fast beam is dim and a slow one burns bright.
  Then come a decay pass, two-level bloom and a tonemap.

## Extras

- **Lyrics (Y)** below the scope or drawn by the beam, from lrclib.net. Off by default;
  when on, LRCLIB sees which songs are looked up.
- **Auto show (T)** moves through starred templates on drops, big beats and new songs. A
  template can also be tied to a song, playlist or album.
- **Clips (V)** save the last 15 seconds as an MP4. Everything stays on the computer.
- **Phone remote** pairs by QR code. **Account** (optional) carries templates and dials
  between devices. Both need the `accounts` container and are only offered on the private
  address; see the notes in `compose.yaml` and `server/Caddyfile`.
- **Windows helper:** `powershell -ExecutionPolicy Bypass -File helper/windows/install.ps1`
  builds it, starts it and adds it to sign-in. `-Remove` takes it off again. Add your own
  page's address to `Allowed` in `PhosphorHear.cs` if you host Phosphor elsewhere.

## Running it

```sh
./tools/write-config.sh       # web/config.js from .env (client ID only)
docker compose up -d          # caddy:2-alpine on 127.0.0.1:8462 + the `web` network as `phosphor`
```

Code is bind-mounted read-only, so edits under `web/` are live after a browser
reload. No rebuild is needed.

The page needs a secure origin (for crypto.subtle, screen capture and the
SDK). It also needs a redirect URI registered in the Spotify dashboard
(Settings → Redirect URIs):

- `https://kanto.tail4f3755.ts.net:8462/callback` (tailnet only, via `tailscale serve --https=8462`)
- `https://scope.dylanime.com/callback` (public, behind the edge Caddy)
- `http://127.0.0.1:8000/callback`, for local testing through an SSH tunnel:
  `ssh -L 8000:127.0.0.1:8462 kanto`, then open http://127.0.0.1:8000.
  Spotify rejects `localhost`, so the page redirects to 127.0.0.1.

A development-mode Spotify app only lets accounts listed under
**User Management** log in.

Headless check: open `/?debug` to get `window.__phosphor`. The CDP scripts
used during development drove the `nerv-debug` container. At 1440×900 its
software GPU can drop the WebGL context, so test at about 1100×700.

Unit checks for the signal, settings and API code (no browser needed):

```sh
node --test tests/*.test.mjs
```

SwiftShader hides some GPU driver differences, so check shader changes on a real
Windows GPU too.

## Library

Tabs for Playlists, Liked, Recent and Queue, with one search box above them. Search
matches your own playlists first, then Spotify; Enter plays the top song. Point at a
song for its album and "add to queue" buttons, and use "Find in playlist" to narrow a
long list. Covers are drawn in the phosphor colour until you point at them.

Keys in the panel: ↑ ↓ move · Enter play or open · Q add to queue · Backspace or Esc back.

## Picking an audio source

| Setup | Source |
|---|---|
| Playing in this tab (Premium, Chrome/Edge) | **This tab** (leave “share tab audio” on) |
| open.spotify.com in another tab | **Another tab** |
| Spotify desktop app on Windows | **Whole screen** + “Also share system audio” |
| Desktop app on macOS / Linux | **Audio input** with BlackHole / a PipeWire monitor |
| Firefox / Safari | **Audio input** only (no tab audio capture) |

## Keys

Space play/pause · Shift ←/→ previous/next · 1–5 modes · L library · / search ·
K controls · A audio source · F fullscreen · H hide interface · S screenshot · ? help

## Terminal miniplayer and herdr dock

`mini/` is `phosphor-mini`, a Node terminal miniplayer. It shows now playing,
has keyboard controls, and draws a braille-dot scope that traces the current
cover with the same `trace.js`. `herdr/phosphor-dock` docks it as a strip at
the bottom of a herdr tab. Both are linked into `~/.local/bin`.

```sh
phosphor-mini login       # once: PKCE; paste back the 127.0.0.1:8000/callback address you land on
phosphor-dock             # dock it under the tab you run this from (--rows N, --tab "Space / Tab")
phosphor-dock --status    # where it is
phosphor-dock --undock    # close it and give the rows back
phosphor-mini now | toggle | next | prev | vol 40   # one-shot commands for scripts and agents
```

The dock edits the herdr-app layout doc over the core socket. Each write is
version-checked, and the whole doc is backed up first to `herdr/backups/`
(gitignored).

In the strip: space plays/pauses, n/p skip, ←/→ seek, +/- change volume, s
toggles shuffle, r cycles repeat and q quits.
