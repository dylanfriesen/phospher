# phosphor-mini: terminal miniplayer for Spotify (build spec)

Build a terminal miniplayer in `~/scope/mini/` (this directory). It runs inside a
herdr terminal pane (a Ghostty-based terminal with truecolor). **Only create or
edit files inside `~/scope/mini/`.** Do not touch `~/scope/web`, `~/scope/.env`,
the Docker setup or anything else.

## Stack
- Node 20, ES modules (`"type": "module"` in package.json). One runtime
  dependency is allowed: `jpeg-js` (pure-JS JPEG decode). Album art also comes as
  PNG in rare cases: if decoding fails, fall back to the idle figure. No other
  deps (no blessed or ink): write raw ANSI.
- Entry: `mini/bin/phosphor-mini` (executable, `#!/usr/bin/env node`) importing
  `mini/src/*.js`.
- Reuse the browser's image tracer: `import { tracePath } from '../../web/js/trace.js'`.
  `tracePath(img, { detail, points, ... })` takes `{ width, height, data }`
  (RGBA Uint8ClampedArray or Uint8Array) and returns a `Float32Array` of exactly
  `points` XY pairs in [-1.2, 1.2] (y up). Its module has no top-level DOM use,
  so it imports fine in Node. Do NOT copy or modify it. Use `points: 1500`,
  `detail: 0.45`, and decode the art at its native 640px, then downscale to
  160×160 yourself (box filter) before tracing.

## Auth (PKCE, no secret)
- Client ID: read `SPOTIFY_CLIENT_ID` from `~/scope/.env` (KEY=value lines).
  Never read or print `SPOTIFY_CLIENT_SECRET`.
- Token file: `~/.config/phosphor-mini/token.json`, created with mode 0600
  (dir 0700): `{ access, refresh, expires }`.
- `phosphor-mini login`:
  1. Generate a PKCE verifier/challenge (S256) and a state.
  2. Print the authorize URL. Use
     `redirect_uri=http://127.0.0.1:8000/callback` (it's already registered in
     the Spotify dashboard) and scopes
     `user-read-playback-state user-modify-playback-state user-read-currently-playing`.
  3. Tell the user: "Open this, approve, and the browser will land on a page
     that fails to load. Copy that whole address and paste it here."
  4. Read a line from stdin. Accept the full URL or a bare code, and check state
     when present. Exchange at `https://accounts.spotify.com/api/token`
     (grant_type=authorization_code, code, redirect_uri, client_id,
     code_verifier) and save the token.
- Refresh with grant_type=refresh_token + client_id when the token is within
  60 s of expiry. Keep a rotated refresh_token if one is returned. If the refresh
  fails with invalid_grant, say "run: phosphor-mini login".
- If there is no token file, the TUI shows a centred message
  "not logged in: run `phosphor-mini login`" and still runs the idle animation.

## Spotify Web API (https://api.spotify.com/v1)
- State: `GET /me/player`. 204 or empty means no active device. Poll every
  2 s while visible and playing, 5 s otherwise, and right after any command
  (about 400 ms later). Between polls, interpolate progress locally.
- Controls:
  - `PUT /me/player/play`, `PUT /me/player/pause`
  - `POST /me/player/next`, `POST /me/player/previous`
  - `PUT /me/player/seek?position_ms=`
  - `PUT /me/player/volume?volume_percent=`
  - `PUT /me/player/shuffle?state=`, `PUT /me/player/repeat?state=off|context|track`
- Errors:
  - 401: refresh once and retry.
  - 429: honour Retry-After across runs (kept in `~/.cache/phosphor-mini`); over 10 s is an error, not a wait. `json` reuses an answer up to 5 s old (8 s when idle), and the last one while rate limited.
  - 403 with reason PREMIUM_REQUIRED: status message "needs Spotify Premium".
  - 404 NO_ACTIVE_DEVICE: "no active device: start Spotify somewhere".
  - Network failures: a status message, then retry on the next poll.
  - Never crash.

## TUI
- Use the alternate screen and hide the cursor, raw-mode stdin and SIGWINCH
  re-layout. ALWAYS restore the terminal (show the cursor, leave the alternate
  screen, cooked mode) on q, Ctrl+C, SIGTERM, SIGHUP and uncaught errors.
- Render about 24 fps with a single write per frame (build one string; use
  cursor-home rather than clearing, to avoid flicker). Only repaint when
  something changed or the scope is animating (it always is while playing).
- Layout must work from 3 rows × 40 cols up to full screen. It's designed for a
  thin strip of 5–8 rows:
  - **Left: the scope.** A braille canvas of `rows` cells high and
    `min(cols*0.4, rows*2.2)` cells wide. Braille cell = 2×4 dots, and a
    terminal cell is about 1:2, so the dots are square.
  - **Right, with a 2-col gap:**
    - line 1: the title in bold, truncated with …
    - line 2: artist · album, dim
    - line 3: progress bar `1:23 ━━━━━━━●────── 3:45` filling the width,
      in phosphor green
    - line 4: `▶`/`⏸`, device name, `vol 60%`, shuffle `⤮` and repeat `↻`/`↻1`
      highlighted when on, then a status/error message if any
    - last line (only when rows ≥ 6): key hints, dim
  - With fewer rows, drop lines from the bottom up but keep title and progress.
- Colours: truecolor. Phosphor green. Scope dot colour scales with intensity,
  from dark green (20,90,45) to bright (120,255,170), with the beam head
  near-white (220,255,230). Background stays the terminal default.

### Scope rendering (this is the point, make it look great)
- Keep an intensity buffer at dot resolution (2W × 4H floats). Each frame,
  multiply it by a persistence factor (about 0.80).
- The **beam** walks the current path: each frame it advances
  `path.length / (1.1 s × fps)` points from where it left off, wrapping. It
  draws every segment it passed with line rasterization (DDA at dot
  resolution), adding intensity. Dim segments longer than 0.25 units to 15%;
  those are the jumps between strokes, faint like a real scope's.
- Map path coords [-1.2, 1.2] to the canvas, preserving aspect (square), with
  y up.
- Per cell: set braille bits for dots with intensity > 0.12, and colour the
  cell by its max dot intensity. Use U+2800 + bits (dot order 1,2,3,7 down the
  left column; 4,5,6,8 down the right).
- **Track change:** load and trace the new art (cache by URL, max 30). Morph
  from the old path to the new over 0.9 s with smoothstep, point by point. Both
  paths have exactly 1500 points.
- **No track or not logged in:** an idle Lissajous (x = sin(3t+φ), y = sin(2t),
  φ drifting slowly) as the path, 1500 points.
- **Paused:** the beam stops advancing. Keep the whole path faintly lit (about
  0.35 intensity) so the art stays visible.

## Keys
- space: play/pause
- n: next; p: previous
- ← / →: seek ∓10 s
- + / =: volume +5; - / _: volume −5
- s: shuffle; r: cycle repeat
- q / Ctrl+C: quit

Apply the change optimistically in the UI, then confirm with a poll.

## CLI subcommands (non-interactive, for scripts and agents)
- `phosphor-mini now`: one line, `▶ Title — Artist  1:23/3:45  (Device)`, or
  `nothing playing`. Exit 0.
- `phosphor-mini json`: the raw /me/player JSON (or `{}`).
- `play`, `pause`, `toggle`, `next`, `prev`, `vol <0-100>`: do it, print a
  short confirmation, and exit non-zero on failure with the reason.
- `login` as above. `--help` lists everything.

## Test hooks (required, so it can be verified headlessly)
- `--demo <image.jpg>`: no network or Spotify. Uses that image as the "current
  track" art, with fake title "Demo Track", artist "Phosphor", 3:30 long, 0:42
  in and playing.
- `--frames N`: render N frames as fast as possible, then exit cleanly
  (restoring the terminal), so `script`/pty capture can verify output.
- `--size COLSxROWS`: force a size when stdout is not a TTY.

## Deliverables
1. `mini/package.json` and `npm install` run (jpeg-js in node_modules).
2. `mini/bin/phosphor-mini` and `mini/src/` (split sensibly: auth, api, scope
   renderer, tui, cli).
3. `mini/README.md` with usage.
4. Self-test before finishing:
   - `node mini/bin/phosphor-mini --demo /tmp/claude-1000/s/025381158025/scratchpad/art.jpg --frames 40 --size 80x7 > /tmp/claude-1000/s/025381158025/scratchpad/mini-demo.txt`
     must exit 0 and contain braille characters (U+2800–U+28FF).
   - `node mini/bin/phosphor-mini --help` must work.
   - `node mini/bin/phosphor-mini now` without a token must print a clear
     "not logged in" message (exit non-zero is fine).
5. Final report: the files created, how each self-test went, and any
   deviations from this spec, with reasons.
