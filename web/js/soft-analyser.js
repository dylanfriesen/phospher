// What the browser's AnalyserNode does, for samples that never pass through Web Audio: a Blackman window,
// a little smoothing, and decibels from -100 to -30 as bytes.

import { fft } from './spectrum.js';

const N = 2048;
const WIN = Float32Array.from({ length: N }, (_, i) => 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / N) + 0.08 * Math.cos((4 * Math.PI * i) / N));

export class SoftAnalyser {
  constructor(smoothing = 0.25) {
    this.fftSize = N;
    this.frequencyBinCount = N / 2;
    this.k = smoothing;
    this.ring = new Float32Array(N);
    this.at = 0;
    this.re = new Float32Array(2 * N);
    this.im = new Float32Array(2 * N);
    this.sm = new Float32Array(N / 2);
  }
  write(l, r) {
    for (let i = 0; i < l.length; i++) this.ring[(this.at + i) % N] = (l[i] + r[i]) / 2;
    this.at = (this.at + l.length) % N;
  }
  getByteFrequencyData(out) {
    const { re, im, sm } = this;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < N; i++) re[i] = this.ring[(this.at + i) % N] * WIN[i];
    fft(re, im); // twice as long as needed, padded with zeros: every second bin is the one we want
    for (let k = 0; k < N / 2; k++) {
      sm[k] = this.k * sm[k] + ((1 - this.k) * Math.hypot(re[2 * k], im[2 * k])) / N;
      out[k] = Math.max(0, Math.min(255, (255 / 70) * (20 * Math.log10(sm[k] + 1e-20) + 100)));
    }
  }
}
