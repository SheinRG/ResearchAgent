"use client";

import { useEffect, useRef } from "react";

/**
 * Living background for the login and home pages: a tilted spiral galaxy, turning
 * slowly behind the content, whose stars fall into orbit around the cursor.
 *
 * Motion is simulated on the CPU (each star is a spring around its place in the
 * galaxy) and drawn as WebGL points. Nothing re-renders in React per frame, and
 * without WebGL the page simply has a plain background.
 *
 *   - pointer: a small black hole; nearby stars circle it and brighten
 *   - no pointer (touch, or idle): the hole wanders on its own
 *   - click / typing: a shockwave travels outward
 *   - `busy`: the galaxy spins up while a request is in flight
 *   - `error`: one hard red shockwave
 *   - prefers-reduced-motion: a single still frame
 *
 * The galaxy is dimmed behind the element matching `cardSelector`, so the text
 * there stays readable.
 *
 * Elements marked `data-glow` receive --glow-x / --glow-y, so their CSS gradient
 * can light up around the same point.
 */

// Indexed by a star's tint: core, inner disc, arms, arm highlights, nebula.
const TINTS = ["#ffbe7a", "#ffe6c7", "#6f9dff", "#cfdcff", "#e0688f"];

const REACH = 240;          // px around the cursor that stars respond to
const ORBIT = 80;           // px radius they settle into
const IDLE_AFTER = 3500;    // ms without movement before the hole wanders
const SPIN = 0.018;         // galaxy rotation, radians per second
const WAVE_SPEED = 0.75;    // px per ms
const WAVE_LIFE = 1100;     // ms
const TEXT_REACH = 250;     // px; matches the gradient radius in .login-glow-text
const CLOUDS = 80;          // large faint sprites that read as nebula

const VERTEX = `
attribute vec3 a_state;   // x, y, heat (negative heat = error red)
attribute vec4 a_look;    // size, alpha, twinkle phase, softness
attribute vec3 a_color;
uniform vec2 u_size;
uniform vec4 u_card;      // centre, radii
uniform float u_dpr, u_time;
varying vec4 v_color;
varying float v_soft;
void main() {
  // Dimmer and calmer behind the form so the text stays readable.
  float inside = length((a_state.xy - u_card.xy) / u_card.zw);
  float clear = smoothstep(0.6, 1.15, inside);
  float heat = abs(a_state.z) * mix(0.25, 1.0, clear);
  vec2 clip = a_state.xy / u_size * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = a_look.x * (1.0 + heat * 0.7) * u_dpr;
  float twinkle = 0.8 + 0.2 * sin(u_time * 1.3 + a_look.z);
  float alpha = min(1.0, a_look.y * twinkle * (1.0 + heat * 1.4));
  alpha *= mix(0.28, 1.0, clear);
  v_color = vec4(a_state.z < 0.0 ? mix(a_color, vec3(0.95, 0.25, 0.2), min(1.0, heat * 2.0)) : a_color, alpha);
  v_soft = a_look.w;
}`;

const FRAGMENT = `
precision highp float;
varying vec4 v_color;
varying float v_soft;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float glow = pow(1.0 - d * d, 3.0);
  float core = smoothstep(0.55, 0.2, d);
  float a = v_color.a * mix(min(1.0, core + glow * 0.5), glow, v_soft);
  // A little noise hides the contour lines faint haze gets at 8 bits.
  a += v_soft * (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 160.0;
  a = max(a, 0.0);
  gl_FragColor = vec4(v_color.rgb * a, a);
}`;

const gaussian = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/**
 * Where each star belongs. Disc stars live in the galaxy's own plane (unit
 * radius); field stars are scattered over the screen (0..1).
 */
function createStars(count) {
  const place = new Float32Array(count * 3);
  const look = new Float32Array(count * 4);
  const tint = new Uint8Array(count);
  const isField = new Uint8Array(count);
  const state = new Float32Array(count * 3);
  const motion = new Float32Array(count * 4); // offset x, y, velocity x, y

  for (let i = 0; i < count; i++) {
    const cloud = i < CLOUDS;
    const roll = cloud ? 1 : Math.random();
    let size = 1.9 + Math.random() ** 4 * 3.4;
    let alpha = 0.35 + Math.random() * 0.6;

    if (roll < 0.1) {
      isField[i] = 1;
      place.set([Math.random(), Math.random(), 0.3 + Math.random() * 0.7], i * 3);
      tint[i] = Math.random() < 0.25 ? 0 : 3;
      alpha *= 0.7;
    } else {
      const bulge = roll < 0.24;
      const r = bulge ? Math.abs(gaussian()) * 0.2 : 0.1 + Math.random() ** 0.8 * 0.95;
      // Two main logarithmic arms and two fainter ones between them.
      const arm = Math.floor(Math.random() * 2) * Math.PI + (!cloud && Math.random() < 0.3 ? Math.PI / 2 : 0);
      const stray = !cloud && Math.random() < 0.2; // haze stays on the arms
      const angle = bulge || stray
        ? Math.random() * Math.PI * 2
        : arm + Math.log(r / 0.08) * 1.55 + gaussian() * (cloud ? 0.3 : 0.5);
      place.set([Math.cos(angle) * r, Math.sin(angle) * r, gaussian() * (bulge ? 0.09 : 0.03)], i * 3);
      if (r < 0.2) tint[i] = 0;
      else if (r < 0.38) tint[i] = Math.random() < 0.6 ? 1 : 3;
      else tint[i] = Math.random() < 0.09 ? 4 : Math.random() < 0.7 ? 2 : 3;
      if (cloud) {
        size = 160 + Math.random() * 160;
        alpha = 0.08;
        tint[i] = r < 0.3 ? 0 : Math.random() < 0.3 ? 4 : 2;
      } else if (Math.random() < 0.005) {
        size = 9 + Math.random() * 6; // the odd bright star
      }
    }
    look.set([size, alpha, Math.random() * Math.PI * 2, cloud ? 1 : 0], i * 4);
  }
  return { count, place, look, tint, isField, state, motion };
}

function createRenderer(canvas) {
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false, depth: false });
  if (!gl) return null;

  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE); // light adds up, so this needs a dark page

  const uniforms = Object.fromEntries(
    ["u_size", "u_card", "u_dpr", "u_time"].map((n) => [n, gl.getUniformLocation(program, n)]),
  );
  const buffers = Object.fromEntries(
    [["a_state", 3], ["a_look", 4], ["a_color", 3]].map(([name, size]) => {
      const buffer = gl.createBuffer();
      const location = gl.getAttribLocation(program, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
      return [name, buffer];
    }),
  );
  const upload = (name, data, usage) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers[name]);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
  };

  return {
    setStars(stars) {
      const rgb = TINTS.map(hexToRgb);
      const colors = new Float32Array(stars.count * 3);
      for (let i = 0; i < stars.count; i++) colors.set(rgb[stars.tint[i]], i * 3);
      upload("a_look", stars.look, gl.STATIC_DRAW);
      upload("a_color", colors, gl.STATIC_DRAW);
    },
    resize(width, height, dpr) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uniforms.u_size, width, height);
      gl.uniform1f(uniforms.u_dpr, dpr);
    },
    draw(stars, card, seconds) {
      upload("a_state", stars.state, gl.DYNAMIC_DRAW);
      gl.uniform4f(uniforms.u_card, card.x, card.y, card.rx, card.ry);
      gl.uniform1f(uniforms.u_time, seconds);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.POINTS, 0, stars.count);
    },
    dispose() {
      Object.values(buffers).forEach((b) => gl.deleteBuffer(b));
      gl.deleteProgram(program);
    },
  };
}

export default function GalaxyField({ busy = false, error = "", cardSelector = ".login-card" }) {
  const canvasRef = useRef(null);
  const busyRef = useRef(busy);
  const waveRef = useRef(null);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    if (error) waveRef.current?.("error");
  }, [error]);

  useEffect(() => {
    const canvas = canvasRef.current;
    let renderer = canvas && createRenderer(canvas);
    if (!renderer) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const pointer = { x: 0, y: 0, movedAt: -Infinity };
    const focus = { x: 0, y: 0 }; // eased point the stars actually orbit
    const lean = { x: 0, y: 0 };  // the galaxy tips slightly toward the pointer

    let width = 0;
    let height = 0;
    let dpr = 1;
    let stars = null;
    let card = { x: 0, y: 0, rx: 1, ry: 1 };
    let cardElement = null;
    let sizeObserver = null;
    let texts = [];
    let waves = [];
    let rotation = 0.6;
    let spin = SPIN;
    let frame = 0;
    let last = 0;
    let settle = 0;
    let measureUntil = 0;

    const measure = () => {
      const origin = canvas.getBoundingClientRect();
      if (!cardElement?.isConnected) {
        // It can arrive after this canvas when navigating between pages.
        cardElement = document.querySelector(cardSelector);
        if (cardElement) sizeObserver?.observe(cardElement); // it grows, e.g. on errors
      }
      const rect = cardElement?.getBoundingClientRect();
      if (rect) {
        card = {
          x: rect.left - origin.left + rect.width / 2,
          y: rect.top - origin.top + rect.height / 2,
          rx: rect.width / 2 + 70,
          ry: rect.height / 2 + 60,
        };
      }
      for (const text of texts) {
        const box = text.el.getBoundingClientRect();
        text.x = box.left - origin.left;
        text.y = box.top - origin.top;
        text.w = box.width;
        text.h = box.height;
      }
    };

    const addWave = (kind, x = card.x, y = card.y) => {
      const strength = kind === "error" ? 1.6 : kind === "type" ? 0.35 : 1;
      waves.push({ x, y, strength, isError: kind === "error", start: performance.now() });
      if (waves.length > 6) waves.shift();
    };

    const lightText = () => {
      for (const text of texts) {
        // Repainting text is the dearest part of a frame: skip it out of reach.
        const x = Math.round(focus.x - text.x);
        const y = Math.round(focus.y - text.y);
        const lit = x > -TEXT_REACH && x < text.w + TEXT_REACH && y > -TEXT_REACH && y < text.h + TEXT_REACH;
        if ((lit || text.lit) && (x !== text.glowX || y !== text.glowY)) {
          text.el.style.setProperty("--glow-x", `${x}px`);
          text.el.style.setProperty("--glow-y", `${y}px`);
          text.glowX = x;
          text.glowY = y;
        }
        text.lit = lit;
      }
    };

    const step = (now, dt) => {
      // Measuring forces layout, so only do it while the form may be moving.
      if (now < measureUntil || !cardElement) measure();

      const t = now / 1000;
      const idle = now - pointer.movedAt > IDLE_AFTER;
      const targetX = idle ? width * (0.5 + 0.38 * Math.sin(t * 0.23)) : pointer.x;
      const targetY = idle ? height * (0.5 + 0.34 * Math.sin(t * 0.37 + 1)) : pointer.y;
      const ease = 1 - Math.pow(idle ? 0.98 : 0.82, dt);
      focus.x += (targetX - focus.x) * ease;
      focus.y += (targetY - focus.y) * ease;
      const slow = 1 - Math.pow(0.97, dt);
      lean.x += (focus.x / width - 0.5 - lean.x) * slow;
      lean.y += (focus.y / height - 0.5 - lean.y) * slow;
      spin += ((busyRef.current ? SPIN * 22 : SPIN) - spin) * slow;
      rotation -= (spin * dt) / 60;
      waves = waves.filter((w) => now - w.start < WAVE_LIFE);

      // Galaxy plane -> screen: spin, tilt away from us, then roll.
      const portrait = height > width;
      const radius = portrait ? height * 0.62 : Math.max(width * 0.6, height * 0.7);
      const tilt = 1.08 + lean.y * 0.3;
      const roll = (portrait ? -1.05 : -0.36) + lean.x * 0.16;
      const cosS = Math.cos(rotation), sinS = Math.sin(rotation);
      const cosT = Math.cos(tilt), sinT = Math.sin(tilt);
      const cosR = Math.cos(roll), sinR = Math.sin(roll);
      const drag = Math.pow(0.9, dt);
      const { count, place, isField, state, motion } = stars;

      for (let i = 0; i < count; i++) {
        const s = i * 3;
        const m = i * 4;
        const px = place[s], py = place[s + 1], pz = place[s + 2];
        let homeX, homeY;
        if (isField[i]) {
          homeX = px * width - lean.x * 46 * pz;
          homeY = py * height - lean.y * 46 * pz;
        } else {
          const gx = (px * cosS - py * sinS) * radius;
          const gy = ((px * sinS + py * cosS) * cosT - pz * sinT) * radius;
          homeX = width / 2 + gx * cosR - gy * sinR;
          homeY = height / 2 + gx * sinR + gy * cosR;
        }

        let heat = 0;
        if (i >= CLOUDS) {
          let vx = motion[m + 2] - motion[m] * 0.007 * dt;
          let vy = motion[m + 3] - motion[m + 1] * 0.007 * dt;
          const x = homeX + motion[m];
          const y = homeY + motion[m + 1];

          // Pull toward the orbit ring, push along its tangent.
          const dx = x - focus.x;
          const dy = y - focus.y;
          const near2 = dx * dx + dy * dy;
          if (near2 < REACH * REACH) {
            const dist = Math.sqrt(near2) || 1;
            const near = 1 - dist / REACH;
            const pull = (ORBIT - dist) * 0.011 * Math.min(1, near * 2.5);
            const push = near * 0.75;
            vx += ((dx / dist) * pull - (dy / dist) * push) * dt;
            vy += ((dy / dist) * pull + (dx / dist) * push) * dt;
            heat = near;
          }

          for (const w of waves) {
            const age = now - w.start;
            const wx = x - w.x;
            const wy = y - w.y;
            const wd = Math.hypot(wx, wy) || 1;
            const edge = Math.abs(wd - age * WAVE_SPEED);
            if (edge < 60) {
              const push = (1 - edge / 60) * (1 - age / WAVE_LIFE) * w.strength;
              vx += (wx / wd) * push * 0.9 * dt;
              vy += (wy / wd) * push * 0.9 * dt;
              heat = w.isError ? -Math.min(1, push) : Math.max(heat, Math.min(1, push));
            }
          }

          vx *= drag;
          vy *= drag;
          motion[m] += vx * dt;
          motion[m + 1] += vy * dt;
          motion[m + 2] = vx;
          motion[m + 3] = vy;
        }
        state[s] = homeX + motion[m];
        state[s + 1] = homeY + motion[m + 1];
        state[s + 2] = heat;
      }
      lightText();
    };

    const tick = (now) => {
      // Normalised to 60fps, capped so a stall doesn't fling stars away.
      const dt = Math.min((now - last) / 16.67, 2.5);
      last = now;
      step(now, dt);
      renderer.draw(stars, card, now / 1000);
      frame = requestAnimationFrame(tick);
    };

    const drawStill = () => {
      measure();
      focus.x = focus.y = -9999; // no hole, no lit text
      stars.motion.fill(0);
      lean.x = lean.y = 0;
      step(0, 0);
      renderer.draw(stars, card, 0);
    };

    const start = () => {
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      if (reducedMotion.matches) {
        drawStill();
        settle = setTimeout(drawStill, 800); // again once the form has slid in
      } else if (!document.hidden) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };

    const resize = () => {
      const box = canvas.getBoundingClientRect();
      width = Math.max(1, box.width);
      height = Math.max(1, box.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.resize(width, height, dpr);
      // Density-based so phones do less work than desktops.
      const count = Math.round(Math.min(14000, Math.max(4500, (width * height) / 75)));
      if (!stars || Math.abs(stars.count - count) > count * 0.25) {
        stars = createStars(count);
        renderer.setStars(stars);
      }
      texts = [...document.querySelectorAll("[data-glow]")].map((el) => ({ el, lit: true }));
      measure();
      measureUntil = performance.now() + 1000;
      if (reducedMotion.matches) drawStill();
    };

    const toLocal = (clientX, clientY) => {
      const box = canvas.getBoundingClientRect();
      return [clientX - box.left, clientY - box.top];
    };
    const onMove = (e) => {
      [pointer.x, pointer.y] = toLocal(e.clientX, e.clientY);
      pointer.movedAt = performance.now();
    };
    const onDown = (e) => {
      onMove(e);
      addWave("click", pointer.x, pointer.y);
    };
    const onInput = (e) => {
      const rect = e.target.getBoundingClientRect();
      addWave("type", ...toLocal(rect.left + rect.width / 2, rect.top + rect.height / 2));
    };
    const onContextLost = (e) => {
      e.preventDefault(); // allows the browser to restore it
      cancelAnimationFrame(frame);
    };
    const onContextRestored = () => {
      const restored = createRenderer(canvas);
      if (!restored) return;
      renderer = restored;
      resize();
      renderer.setStars(stars);
      start();
    };

    sizeObserver = new ResizeObserver(resize);
    resize();
    focus.x = width / 2;
    focus.y = height * 0.2;
    waveRef.current = addWave;

    sizeObserver.observe(canvas);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    document.addEventListener("input", onInput);
    document.addEventListener("visibilitychange", start);
    reducedMotion.addEventListener("change", start);
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);
    start();

    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      waveRef.current = null;
      sizeObserver.disconnect();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      document.removeEventListener("input", onInput);
      document.removeEventListener("visibilitychange", start);
      reducedMotion.removeEventListener("change", start);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      renderer.dispose();
    };
  }, [cardSelector]);

  return <canvas ref={canvasRef} className="galaxy-field" aria-hidden="true" />;
}
