// WebGL2 phosphor renderer.
//
// Each frame:
//   1. fade the accumulation buffer (phosphor persistence),
//   2. add every beam segment as an analytically-integrated Gaussian line
//      (a segment the beam crosses quickly spreads the same energy over more
//      pixels, so fast moves are dim and slow ones burn — like a real CRT),
//   3. blur two downsampled copies for glow,
//   4. tonemap to a phosphor colour, draw the graticule, curvature, vignette.

const BREAK = 1e6; // a point at x >= 1e5 breaks the trace (beam blanked)
export { BREAK };

const VS_BEAM = `#version 300 es
precision highp float;
layout(location=0) in vec2 aA;
layout(location=1) in vec2 aB;
uniform vec2 uRes;
uniform vec2 uCenter;
uniform vec2 uScale;
uniform float uSigma;
out vec2 vUV;
out float vLen;
void main() {
  if (abs(aA.x) > 1e5 || abs(aB.x) > 1e5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUV = vec2(0.0); vLen = 0.0;
    return;
  }
  vec2 a = uCenter + aA * uScale;
  vec2 b = uCenter + aB * uScale;
  vec2 d = b - a;
  float L = length(d);
  vec2 dir = L > 1e-4 ? d / L : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float r = uSigma * 3.6;
  int id = gl_VertexID;
  float sx = (id == 0 || id == 2) ? -r : L + r;
  float sy = (id < 2) ? -r : r;
  vec2 p = a + dir * sx + nrm * sy;
  vUV = vec2(sx, sy);
  vLen = L;
  gl_Position = vec4(p / uRes * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS_BEAM = `#version 300 es
precision highp float;
in vec2 vUV;
in float vLen;
uniform float uSigma;
uniform float uIntensity;
uniform float uVel;  // 1: a real beam (brightness ~ 1/speed); 0: even brightness
uniform float uLref; // the frame's typical segment length in px
out vec4 o;
float erf1(float x) {
  float s = sign(x), a = abs(x);
  float t = 1.0 + (0.278393 + (0.230389 + (0.000972 + 0.078108 * a) * a) * a) * a;
  t *= t;
  return s - s / (t * t);
}
void main() {
  float s = uSigma;
  float u = vUV.x, v = vUV.y;
  float val;
  if (vLen < 0.35) {
    val = exp(-(u * u + v * v) / (2.0 * s * s));
  } else {
    float k = 0.70710678 / s;
    val = exp(-v * v / (2.0 * s * s)) * (erf1(u * k) - erf1((u - vLen) * k)) * (1.25331414 * s / vLen);
  }
  val *= pow(clamp(vLen / uLref, 0.05, 3.0), 1.0 - uVel);
  float e = val * uIntensity;
  o = vec4(e, e, 0.0, 1.0);
}`;

const VS_QUAD = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS_DECAY = `#version 300 es
precision highp float;
uniform float uDecay; // the long trail
uniform float uFlash; // the short flash layer
out vec4 o;
void main() { o = vec4(uDecay, uFlash, 1.0, uDecay); }`;

const FS_FLOOR = `#version 300 es
precision highp float;
out vec4 o;
void main() { o = vec4(vec3(1.5 / 255.0), 0.0); }`;

const FS_BLUR = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDir;
out vec4 o;
void main() {
  vec4 c = texture(uTex, vUv) * 0.2270270270;
  c += texture(uTex, vUv + uDir * 1.3846153846) * 0.3162162162;
  c += texture(uTex, vUv - uDir * 1.3846153846) * 0.3162162162;
  c += texture(uTex, vUv + uDir * 3.2307692308) * 0.0702702703;
  c += texture(uTex, vUv - uDir * 3.2307692308) * 0.0702702703;
  o = c;
}`;

const FS_FINAL = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uAccum;
uniform sampler2D uBloom1;
uniform sampler2D uBloom2;
uniform vec2 uRes;
uniform vec4 uRect[3];   // per screen: centre.xy, half-size.xy in pixels
uniform vec2 uDiv[3];    // per screen: divisions across, down
uniform int uRects;
uniform vec3 uTint;
uniform float uExposure;
uniform float uBloom;
uniform float uGrat;
uniform float uCurve;
uniform float uTime;
uniform float uDpr;
uniform float uFlash;
uniform float uAfter;  // flash layer strength (afterglow)
uniform float uGStyle; // 0 full, 1 centre cross, 2 frame, 3 off
out vec4 o;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
// w is how much t changes per pixel. It is passed in, not taken from fwidth(): inside the screens
// loop some Windows drivers return 0 for that, and the whole graticule vanished.
float line(float t, float w) {
  float d = abs(fract(t + 0.5) - 0.5) / w;
  return 1.0 - smoothstep(0.35, 1.25, d);
}

void main() {
  vec2 c = vUv * 2.0 - 1.0;
  float aspect = uRes.x / uRes.y;
  vec2 cc = vec2(c.x * aspect, c.y);
  vec2 uv = vUv;
  if (uCurve > 0.0) {
    float r2 = dot(cc, cc) / (1.0 + aspect * aspect);
    uv = (c * (1.0 + uCurve * 0.045 * r2)) * 0.5 + 0.5;
  }

  float I = texture(uAccum, uv).r;
  float B = texture(uBloom1, uv).r * 0.55 + texture(uBloom2, uv).r * 0.85;
  float E = (I + B * uBloom) * uExposure * (1.0 + uFlash * 0.18);
  vec3 col = 1.0 - exp(-E * uTint * 1.9);
  if (uAfter > 0.0) {
    // The flash layer: a blue-white beam head that dies in a few frames, over the long trail.
    float F = texture(uAccum, uv).g + (texture(uBloom1, uv).g * 0.55 + texture(uBloom2, uv).g * 0.85) * uBloom * 0.6;
    vec3 flash = 1.0 - exp(-F * uExposure * vec3(0.8, 0.95, 1.3) * 1.7);
    col = 1.0 - (1.0 - col) * (1.0 - flash * uAfter);
  }

  // Graticules (one per screen; 10 x 8 normally, wider on ultrawide), minor ticks on the centre axes.
  vec2 px = uv * uRes;
  float grat = 0.0;
  for (int i = 0; i < 3; i++) {
    if (i >= uRects) break;
    vec4 R = uRect[i];
    vec2 rel = (px - R.xy) / R.zw;
    vec2 dv = (rel * 0.5 + 0.5) * uDiv[i];
    vec2 w = 0.5 * uDiv[i] / R.zw;
    float edgeX = 1.0 - smoothstep(1.0, 1.0 + 1.5 / R.z, abs(rel.x));
    float edgeY = 1.0 - smoothstep(1.0, 1.0 + 1.5 / R.w, abs(rel.y));
    float grid = max(line(dv.x, w.x), line(dv.y, w.y)) * edgeX * edgeY;
    float tickH = line(dv.x * 5.0, w.x * 5.0) * (1.0 - smoothstep(3.0 * uDpr, 4.5 * uDpr, abs(px.y - R.y))) * edgeX;
    float tickV = line(dv.y * 5.0, w.y * 5.0) * (1.0 - smoothstep(3.0 * uDpr, 4.5 * uDpr, abs(px.x - R.x))) * edgeY;
    float ticks = max(tickH, tickV) * 0.75;
    float g;
    if (uGStyle < 0.5) {
      g = max(grid * 0.55, ticks);
    } else if (uGStyle < 1.5) {
      float cxl = (1.0 - smoothstep(0.4, 1.4, abs(px.x - R.x) / uDpr)) * edgeY;
      float cyl = (1.0 - smoothstep(0.4, 1.4, abs(px.y - R.y) / uDpr)) * edgeX;
      g = max(max(cxl, cyl) * 0.55, ticks);
    } else if (uGStyle < 2.5) {
      float ex = 1.0 - smoothstep(1.0 + 2.0 / R.z, 1.0 + 4.0 / R.z, abs(rel.x));
      float ey = 1.0 - smoothstep(1.0 + 2.0 / R.w, 1.0 + 4.0 / R.w, abs(rel.y));
      float fx = (1.0 - smoothstep(0.4, 1.4, abs(abs(px.x - R.x) - R.z) / uDpr)) * ey;
      float fy = (1.0 - smoothstep(0.4, 1.4, abs(abs(px.y - R.y) - R.w) / uDpr)) * ex;
      g = max(max(fx, fy) * 0.65, ticks);
    } else {
      g = 0.0;
    }
    grat = max(grat, g);
  }
  grat *= uGrat;
  vec3 gratCol = mix(vec3(0.45, 0.62, 0.55), uTint, 0.35) * 0.16;
  col += gratCol * grat * (1.0 - col);

  // Glass: a faint lift in the middle, vignette at the edges, film grain.
  float r = length(cc) / max(aspect, 1.0);
  vec3 glass = mix(vec3(0.010, 0.016, 0.014), uTint * 0.006, 0.5) * (1.0 - r * 0.6);
  col += glass;
  col *= 1.0 - 0.42 * pow(clamp(r * 0.82, 0.0, 1.0), 2.2);
  col += (hash(gl_FragCoord.xy + fract(uTime * 7.13) * 917.0) - 0.5) * 0.012;

  col = pow(max(col, 0.0), vec3(0.86));
  o = vec4(col, 1.0);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`shader: ${log}`);
  }
  return s;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`link: ${gl.getProgramInfoLog(p)}`);
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    u[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.canvas = canvas;
    this.hdr = !!gl.getExtension('EXT_color_buffer_float');
    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.rect = { cx: 0, cy: 0, hw: 1, hh: 1 };

    this.lost = false;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.targets = null;
      this.capacity = 0;
      this.init();
      this.lost = false;
    });
    this.init();
  }

  init() {
    const gl = this.gl;
    this.hdr = !!gl.getExtension('EXT_color_buffer_float');
    this.beam = program(gl, VS_BEAM, FS_BEAM);
    this.decay = program(gl, VS_QUAD, FS_DECAY);
    this.floor = program(gl, VS_QUAD, FS_FLOOR);
    this.blur = program(gl, VS_QUAD, FS_BLUR);
    this.final = program(gl, VS_QUAD, FS_FINAL);
    this.final.rectLoc = gl.getUniformLocation(this.final.p, 'uRect');
    this.final.divLoc = gl.getUniformLocation(this.final.p, 'uDiv');
    this.final.nLoc = gl.getUniformLocation(this.final.p, 'uRects');

    this.vbo = gl.createBuffer();
    this.capacity = 0;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 8, 8);
    gl.vertexAttribDivisor(1, 1);
    this.quadVao = gl.createVertexArray();
    gl.bindVertexArray(null);

    this.targets = null;
    this.w = 0;
    this.resize();
  }

  target(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.hdr) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fbo, w, h };
  }

  freeTargets() {
    if (!this.targets) return;
    const gl = this.gl;
    for (const t of Object.values(this.targets)) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    this.targets = null;
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(2, Math.round(this.canvas.clientHeight * dpr));
    if (w === this.w && h === this.h && this.targets) return;
    this.dpr = dpr;
    this.w = this.canvas.width = w;
    this.h = this.canvas.height = h;
    this.freeTargets();
    const hw = Math.max(1, w >> 1),
      hh = Math.max(1, h >> 1);
    const qw = Math.max(1, w >> 2),
      qh = Math.max(1, h >> 2);
    this.targets = {
      accum: this.target(w, h),
      a: this.target(hw, hh),
      b: this.target(hw, hh),
      c: this.target(qw, qh),
      d: this.target(qw, qh),
    };
  }

  /**
   * Fit the screens into the area left free by the UI (insets in CSS px).
   * plan: [{}] one 10x8 screen; [{wide:true}] one screen widened with extra divisions;
   * [{side}, {}, {side}] three screens, the middle one full size (ultrawide).
   */
  layout(ins, plan = [{}]) {
    const d = this.dpr;
    const l = ins.left * d, r = ins.right * d, t = ins.top * d, b = ins.bottom * d;
    const aw = Math.max(80, this.w - l - r), ah = Math.max(64, this.h - t - b);
    const cx = l + aw / 2, cy = b + ah / 2;
    let rects;
    if (plan.length === 1 && plan[0].wide) {
      const hh = Math.min(ah * 0.46, (aw * 0.47) / 1.25);
      const cell = hh / 4; // square divisions
      const across = Math.max(10, Math.min(28, 2 * Math.floor((aw * 0.94) / cell / 2)));
      rects = [{ cx, cy, hw: (across / 2) * cell, hh, div: [across, 8] }];
    } else if (plan.length === 3) {
      let hh = ah * 0.46, side = hh * 0.72, gap = hh * 0.2;
      const total = 2 * hh * 1.25 + 4 * side * 1.25 + 2 * gap;
      const k = Math.min(1, (aw * 0.96) / total);
      hh *= k; side *= k; gap *= k;
      const off = hh * 1.25 + gap + side * 1.25;
      const s = { hw: side * 1.25, hh: side, div: [10, 8] };
      rects = [{ cx: cx - off, cy, ...s }, { cx, cy, hw: hh * 1.25, hh, div: [10, 8] }, { cx: cx + off, cy, ...s }];
    } else {
      const hw = Math.min(aw * 0.47, ah * 0.46 * 1.25);
      rects = [{ cx, cy, hw, hh: hw * 0.8, div: [10, 8] }];
    }
    this.rects = rects;
    this.rect = rects[plan.length === 3 ? 1 : 0];
    return rects;
  }

  /** Pixels per scope unit on screen i: square modes use the vertical half-size on both axes. */
  unitPx(square, i = 0) {
    const R = this.rects?.[i] || this.rect;
    return square ? [R.hh, R.hh] : [R.hw, R.hh];
  }

  upload(traces) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const total = traces.reduce((n, tr) => n + tr.count, 0);
    const bytes = total * 8;
    if (bytes > this.capacity) {
      this.capacity = Math.max(bytes, this.capacity * 2, 1 << 16);
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity, gl.DYNAMIC_DRAW);
    }
    let at = 0;
    for (const tr of traces) {
      tr.offset = at;
      if (tr.count) gl.bufferSubData(gl.ARRAY_BUFFER, at * 8, tr.points, 0, tr.count * 2);
      at += tr.count;
    }
  }

  pass(prog, target) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
    gl.viewport(0, 0, target ? target.w : this.w, target ? target.h : this.h);
    gl.useProgram(prog.p);
  }

  blurPass(src, dst, dx, dy) {
    const gl = this.gl;
    this.pass(this.blur, dst);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(this.blur.u.uTex, 0);
    gl.uniform2f(this.blur.u.uDir, dx / src.w, dy / src.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  clear() {
    if (this.lost || !this.targets) return;
    const gl = this.gl;
    for (const t of Object.values(this.targets)) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }

  render(f) {
    if (this.lost) return;
    const gl = this.gl;
    const T = this.targets;
    gl.bindVertexArray(this.quadVao);
    gl.disable(gl.DEPTH_TEST);

    // 1. persistence
    gl.enable(gl.BLEND);
    this.pass(this.decay, T.accum);
    gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
    gl.uniform1f(this.decay.u.uDecay, f.decay);
    gl.uniform1f(this.decay.u.uFlash, f.flashDecay ?? 0.4);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!this.hdr && f.decay < 1) {
      // 8-bit buffers round small values back up forever; knock off one step per frame.
      gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.uniform1f(this.decay.u.uDecay, 0);
      gl.useProgram(this.floor.p);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.blendEquation(gl.FUNC_ADD);
    }

    // 2. beam: every screen's trace, each at its own place and scale
    const traces = (f.traces || []).filter((tr) => tr.count > 1);
    if (traces.length) {
      this.upload(traces);
      gl.bindVertexArray(this.vao);
      this.pass(this.beam, T.accum);
      gl.blendFunc(gl.ONE, gl.ONE);
      const u = this.beam.u;
      gl.uniform2f(u.uRes, this.w, this.h);
      gl.uniform1f(u.uSigma, f.sigma);
      gl.uniform1f(u.uVel, f.velocity ?? 1);
      for (const tr of traces) {
        gl.uniform1f(u.uLref, Math.max(0.05, tr.lref || 1));
        gl.uniform1f(u.uSigma, tr.sigma || f.sigma); // rings soften as they spread
        const R = this.rects?.[tr.screen ?? 0] || this.rect;
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, tr.offset * 8);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 8, tr.offset * 8 + 8);
        gl.uniform2f(u.uCenter, R.cx, R.cy);
        gl.uniform2f(u.uScale, tr.scale[0], tr.scale[1]);
        gl.uniform1f(u.uIntensity, tr.intensity);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, tr.count - 1);
      }
      gl.bindVertexArray(this.quadVao);
    }
    gl.disable(gl.BLEND);

    // 3. glow
    this.blurPass(T.accum, T.a, 1.2, 0);
    this.blurPass(T.a, T.b, 0, 1.2);
    this.blurPass(T.b, T.c, 1.6, 0);
    this.blurPass(T.c, T.d, 0, 1.6);

    // 4. composite
    this.pass(this.final, null);
    const u = this.final.u;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, T.accum.tex);
    gl.uniform1i(u.uAccum, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, T.b.tex);
    gl.uniform1i(u.uBloom1, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, T.d.tex);
    gl.uniform1i(u.uBloom2, 2);
    gl.uniform2f(u.uRes, this.w, this.h);
    const rects = this.rects || [this.rect];
    const rv = new Float32Array(12), dv = new Float32Array(6);
    rects.slice(0, 3).forEach((R, i) => {
      rv.set([R.cx, R.cy, R.hw, R.hh], i * 4);
      dv.set(R.div || [10, 8], i * 2);
    });
    gl.uniform4fv(this.final.rectLoc, rv);
    gl.uniform2fv(this.final.divLoc, dv);
    gl.uniform1i(this.final.nLoc, Math.min(3, rects.length));
    gl.uniform3f(u.uTint, f.tint[0], f.tint[1], f.tint[2]);
    gl.uniform1f(u.uExposure, f.exposure);
    gl.uniform1f(u.uBloom, f.bloom);
    gl.uniform1f(u.uGrat, f.graticule);
    gl.uniform1f(u.uCurve, f.curve ? 1 : 0);
    gl.uniform1f(u.uTime, f.time);
    gl.uniform1f(u.uDpr, this.dpr);
    gl.uniform1f(u.uFlash, f.flash || 0);
    gl.uniform1f(u.uAfter, f.afterglow || 0);
    gl.uniform1f(u.uGStyle, { full: 0, cross: 1, frame: 2, off: 3 }[f.gratStyle] ?? 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
