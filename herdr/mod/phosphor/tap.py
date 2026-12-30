"""Live audio for the Phosphor strip: what this PC's speakers are playing.

Captures the default output device with WASAPI loopback, keeps the last
~85 ms of stereo samples, and answers GET http://127.0.0.1:47391/frame with
JSON the mod draws as a scope:

  {"age": ms since the last audio, "rms": level,
   "xy": [l0, r0, l1, r1, ...]   (XY / Lissajous, auto-gained, -1..1),
   "mid": [...]                   (mono, last 1024 frames at half rate, for Phase),
   "sweep": [m0, m1, ...],        (triggered mid waveform, -1..1)
   "polar": [...]}                (the sweep window with its end faded into its start)

Nothing is stored or sent anywhere; it listens on 127.0.0.1 only. It exits on
its own after 60 s without a request, so it only runs while the strip shows.
One copy at a time: a second one fails to bind the port and quits.
"""

import json
import sys
import threading
import time
import warnings
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import soundcard as sc

PORT = 47391
RATE = 48000
RING = 4096  # frames kept (~85 ms)
XY_N = 512  # frames used for the XY trace (~10.7 ms)
XY_PTS = 256
SWEEP_N = 960  # frames shown in the sweep (~20 ms, a 50 Hz cycle)
SWEEP_PTS = 240
MID_N = 1024
IDLE_EXIT = 60.0

warnings.filterwarnings("ignore", category=sc.SoundcardRuntimeWarning)

lock = threading.Lock()
ring = np.zeros((RING, 2), dtype=np.float32)
last_audio = 0.0
last_request = time.monotonic()
peak = 0.05  # smoothed peak for auto gain


def capture():
    global ring, last_audio
    while True:
        try:
            spk = sc.default_speaker()
            mic = sc.get_microphone(spk.id, include_loopback=True)
            with mic.recorder(samplerate=RATE, channels=2, blocksize=480) as rec:
                name = spk.id
                checked = time.monotonic()
                while True:
                    data = rec.record(numframes=480)
                    if data.ndim == 1:
                        data = np.stack([data, data], axis=1)
                    data = data[:, :2].astype(np.float32)
                    with lock:
                        ring = np.concatenate([ring[len(data):], data])
                        if np.abs(data).max() > 1e-5:
                            last_audio = time.monotonic()
                    # Follow the default device (headphones plugged in, etc.).
                    if time.monotonic() - checked > 3:
                        checked = time.monotonic()
                        if sc.default_speaker().id != name:
                            break
        except Exception as e:  # device gone, format change: start over
            print("capture:", e, file=sys.stderr)
            time.sleep(1)


def frame():
    global peak
    with lock:
        buf = ring.copy()
        age = (time.monotonic() - last_audio) * 1000 if last_audio else 1e9
    rms = float(np.sqrt(np.mean(buf[-XY_N:] ** 2)))
    p = float(np.abs(buf[-XY_N * 2:]).max())
    peak = max(p, peak * 0.97, 0.02)
    g = 0.92 / peak

    xy = buf[-XY_N:]
    idx = np.linspace(0, XY_N - 1, XY_PTS).astype(int)
    xy = np.clip(xy[idx] * g, -1, 1)

    # Sweep: trigger on a rising zero crossing of the mid signal, like a scope.
    mid = buf.mean(axis=1)
    start = len(mid) - SWEEP_N
    search = mid[: start]
    rising = np.where((search[:-1] <= 0) & (search[1:] > 0))[0]
    if len(rising):
        start = int(rising[-1]) + 1
    seg = mid[start: start + SWEEP_N]
    idx = np.linspace(0, len(seg) - 1, SWEEP_PTS).astype(int)
    sweep = np.clip(seg[idx] * g, -1, 1)

    # Polar loops the same window, so crossfade its last 12% into the samples just before it
    # (as web/js/scope.js does) to close the seam.
    loop = seg.copy()
    W = len(loop)
    fade = max(8, round(W * 0.12))
    if start - W >= 0:
        prev = mid[start - W: start]
        t = np.clip((np.arange(W) - (W - fade)) / fade, 0, 1)
        e = t * t * (3 - 2 * t)
        loop = loop + (prev - loop) * e
    polar = np.clip(loop[idx] * g, -1, 1)

    m = np.clip(mid[-MID_N::2] * g, -1, 1)

    return {
        "age": round(age),
        "rms": round(rms, 5),
        "xy": [round(float(v), 3) for v in xy.reshape(-1)],
        "sweep": [round(float(v), 3) for v in sweep],
        "polar": [round(float(v), 3) for v in polar],
        "mid": [round(float(v), 3) for v in m],
    }


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        global last_request
        last_request = time.monotonic()
        if self.path.startswith("/frame"):
            body = json.dumps(frame(), separators=(",", ":")).encode()
        elif self.path.startswith("/health"):
            body = b'{"ok":true}'
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def main():
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        return  # already running
    threading.Thread(target=capture, daemon=True).start()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    while time.monotonic() - last_request < IDLE_EXIT:
        time.sleep(2)
    server.shutdown()


if __name__ == "__main__":
    main()
