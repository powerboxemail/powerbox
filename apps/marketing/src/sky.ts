/**
 * The animated night sky behind the hero, drawn by one fragment shader:
 * twinkling stars, a planet's curved horizon with a bright rim, and a violet
 * atmosphere drifting above it. Without WebGL the page keeps its CSS
 * gradient; with reduced motion on, it draws a single still frame.
 */

import { JOINED_EVENT } from './Waitlist'

const vertex = `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }
`

const fragment = `
precision highp float;
uniform vec2 resolution;
uniform float time;
// How far through the light show after someone joins: 0 to 1, or more
// when nothing is playing.
uniform float joined;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbm(vec2 p) {
  float value = 0.0;
  float amplitude = 0.5;
  for (int i = 0; i < 5; i++) {
    value += amplitude * noise(p);
    p = p * 2.03 + 11.7;
    amplitude *= 0.5;
  }
  return value;
}

// One layer of stars: a few cells in a grid hold a star that twinkles.
float stars(vec2 p, float scale, float density) {
  vec2 grid = p * scale;
  vec2 id = floor(grid);
  vec2 local = fract(grid) - 0.5;
  float seed = hash(id);
  if (seed > density) return 0.0;
  vec2 offset = vec2(hash(id + 1.3), hash(id + 7.1)) - 0.5;
  float d = length(local - offset * 0.7);
  float twinkle = 0.45 + 0.55 * sin(time * (0.6 + seed * 2.4) + seed * 60.0);
  return smoothstep(0.09, 0.0, d) * twinkle * (0.4 + 0.6 * hash(id + 3.7));
}

void main() {
  float pulse = joined < 1.0
    ? smoothstep(0.0, 0.1, joined) * (1.0 - joined) * (1.0 - joined)
    : 0.0;
  vec2 p = (gl_FragCoord.xy - 0.5 * resolution) / resolution.y;
  vec3 violet = vec3(0.23, 0.18, 0.94);
  vec3 lilac = vec3(0.66, 0.6, 1.0);
  vec3 color = vec3(0.027, 0.027, 0.043);

  // The planet: a huge circle whose top edge sits low on the screen.
  float horizon = -0.3;
  float radius = 2.2;
  vec2 centre = vec2(0.0, horizon - radius);
  float d = length(p - centre) - radius;
  float middle = exp(-p.x * p.x * 2.5);

  // Stars, drifting slowly, fading out where the atmosphere is bright.
  float sky = smoothstep(0.0, 0.25, d);
  float s = stars(p + vec2(time * 0.003, 0.0), 60.0, 0.12)
    + stars(p + vec2(time * 0.0015, 0.0), 130.0, 0.1) * 0.6;
  color += vec3(0.85, 0.86, 1.0) * s * sky;

  // The atmosphere: violet light rising off the rim, moving like aurora.
  float above = max(d, 0.0);
  float flow = fbm(vec2(p.x * 2.2 - time * 0.04, above * 5.0 - time * 0.07));
  float breathe = (0.88 + 0.12 * sin(time * 0.5)) * (1.0 + 0.9 * pulse);
  float glow = exp(-above * 4.0) * (0.45 + 0.75 * flow) * (0.25 + 0.75 * middle);
  color += mix(violet, lilac, exp(-above * 16.0)) * glow * 0.85 * breathe;
  color += violet * 0.16 * exp(-length(p - vec2(0.0, horizon)) * 2.0) * breathe;

  // The planet's dark side, with a faint violet cast just under the rim.
  if (d < 0.0) {
    color = vec3(0.028, 0.028, 0.042) + violet * 0.07 * exp(d * 10.0) * middle;
  }

  // The rim: a thin white line, brightest in the middle, with a soft halo.
  // When someone joins, a wave of light runs out along the rim.
  float wave = pulse * exp(-pow(abs(p.x) - joined * 1.8, 2.0) * 30.0);
  float rim = exp(-abs(d) * 260.0) * (0.15 + 1.1 * middle + 1.6 * pulse + 2.5 * wave);
  float halo = exp(-abs(d) * 40.0) * (0.2 + 0.6 * middle);
  color += vec3(0.95, 0.94, 1.0) * rim + lilac * halo * 0.4 * breathe;

  // A little grain keeps the gradients from banding.
  color += (hash(gl_FragCoord.xy + fract(time)) - 0.5) / 255.0;
  gl_FragColor = vec4(color, 1.0);
}
`

function compile(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)!
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader failed to compile')
  return shader
}

export function startSky(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', {
    antialias: false,
    alpha: false,
    powerPreference: 'low-power',
  })
  if (!gl) return

  let program: WebGLProgram
  try {
    program = gl.createProgram()!
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertex))
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragment))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(program) ?? 'Shader failed to link')
  } catch (error) {
    console.warn('Sky shader unavailable:', error)
    return
  }
  gl.useProgram(program)

  // One triangle that covers the whole screen.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  )
  const position = gl.getAttribLocation(program, 'position')
  gl.enableVertexAttribArray(position)
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
  const resolution = gl.getUniformLocation(program, 'resolution')
  const time = gl.getUniformLocation(program, 'time')
  const joined = gl.getUniformLocation(program, 'joined')

  const still = matchMedia('(prefers-reduced-motion: reduce)')
  const start = performance.now()
  let frame = 0
  let joinedAt = -Infinity
  const PULSE = 2600

  function resize() {
    // Capped so a large high-density screen doesn't shade millions of pixels.
    const scale = Math.min(devicePixelRatio || 1, 1.5)
    const width = Math.round(canvas.clientWidth * scale)
    const height = Math.round(canvas.clientHeight * scale)
    if (canvas.width === width && canvas.height === height) return
    canvas.width = width
    canvas.height = height
    gl!.viewport(0, 0, width, height)
  }

  function draw(now: number) {
    resize()
    // A fixed moment for reduced motion, a little way in so stars are lit.
    const seconds = still.matches ? 12 : (now - start) / 1000
    gl!.uniform2f(resolution, canvas.width, canvas.height)
    gl!.uniform1f(time, seconds)
    gl!.uniform1f(joined, Math.min(2, Math.max(0, (now - joinedAt) / PULSE)))
    gl!.drawArrays(gl!.TRIANGLES, 0, 3)
    canvas.dataset.ready = ''
    frame = still.matches || document.hidden ? 0 : requestAnimationFrame(draw)
  }

  const restart = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(draw)
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) restart()
  })
  still.addEventListener('change', restart)
  addEventListener(JOINED_EVENT, () => {
    if (still.matches) return
    joinedAt = performance.now()
  })
  addEventListener('resize', () => {
    if (still.matches) restart()
  })
  restart()
}
