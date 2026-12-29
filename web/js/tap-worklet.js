// AudioWorklet: copies every stereo sample to the main thread in small blocks,
// so the scope draws the continuous signal rather than snapshots of it.

class ScopeTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 256;
    this.l = new Float32Array(this.size);
    this.r = new Float32Array(this.size);
    this.i = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const L = input[0];
    const R = input[1] || input[0];
    for (let k = 0; k < L.length; k++) {
      this.l[this.i] = L[k];
      this.r[this.i] = R[k];
      if (++this.i === this.size) {
        this.port.postMessage({ l: this.l, r: this.r }, [this.l.buffer, this.r.buffer]);
        this.l = new Float32Array(this.size);
        this.r = new Float32Array(this.size);
        this.i = 0;
      }
    }
    return true;
  }
}

registerProcessor('scope-tap', ScopeTap);
