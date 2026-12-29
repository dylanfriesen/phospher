# phosphor-mini

A Spotify miniplayer for the terminal: an oscilloscope that traces the album
art in braille, next to the track, progress bar and controls. Designed for a
thin strip of 5–8 rows, and works from 3×40 up to full screen. Needs Node 20 and
a truecolor terminal. Controlling playback needs Spotify Premium.

```sh
cd ~/scope/mini
npm install
./bin/phosphor-mini login     # once
./bin/phosphor-mini
```

It imports the tracer from `../web/js/trace.js`, so it has to stay inside the
`scope` repo.

## Login

PKCE, no client secret. `SPOTIFY_CLIENT_ID` is read from `~/scope/.env`, and
`http://127.0.0.1:8000/callback` must be registered as a redirect URI. `login`
prints a URL; open it, approve, and paste back the address of the page that
fails to load. The token is stored in `~/.config/phosphor-mini/token.json`
(mode 0600).

## Keys

| key | action |
|---|---|
| space | play / pause |
| n / p | next / previous |
| ← / → | seek 10 s |
| `+` `=` / `-` `_` | volume ±5 |
| s | shuffle |
| r | cycle repeat (off, context, track) |
| q, Ctrl+C | quit |

## Scripting

```sh
phosphor-mini now        # ▶ Title — Artist  1:23/3:45  (Device)
phosphor-mini json       # raw /me/player, or {}
phosphor-mini toggle     # also: play pause next prev
phosphor-mini vol 40
```

Failures print the reason to stderr and exit non-zero (2 for usage errors).

## Testing without Spotify

```sh
phosphor-mini --demo cover.jpg
phosphor-mini --demo cover.jpg --frames 40 --size 80x7 > frames.txt
```

Only JPEG art is decoded; anything else shows the idle Lissajous figure.
