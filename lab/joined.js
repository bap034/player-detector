// Veo's panorama as one picture: its two lenses' halves joined, drawn by the graphics chip as each frame is
// shown. Nothing is saved, and everything else keeps to the panorama's own pixels (u, v).
//
// The joined picture is the view all round from the camera, level with the field: across is the direction along
// the field, down is below the horizon (a Mercator projection, so nobody is stretched however far they are to the
// side: straight lines bend instead). Its units are about a panorama pixel in the middle of a lens. The lenses
// are 7 cm apart; each place is looked up where it is on the ground, so the halves meet there to about a pixel.
import * as F from '../src/field_calibration.js';

export const PER_RADIAN = 1200;
const FAR = 300;   // yards: anything not on the ground nearer than this is taken to be this far off

const turn = (r, [x, y, z]) => r.map(row => row[0] * x + row[1] * y + row[2] * z);

/** A panorama pixel → where it is in the joined picture. */
export function pixelToView(fit, u, v) {
  const {origin, direction} = F.pixelToRay(fit.lens, u, v);
  const from = turn(fit.rotation, origin), ray = turn(fit.rotation, direction);   // from the camera, turned as the field is
  const n = Math.hypot(...ray);
  const down = -ray[2] / n, height = fit.centre[2] + from[2];
  const t = down > height / FAR ? height / down : FAR;
  const [x, y, z] = ray.map((d, i) => from[i] + d / n * t);
  return {x: Math.atan2(x, y) * PER_RADIAN, y: -Math.asinh(z / Math.hypot(x, y)) * PER_RADIAN};
}

/** A place in the joined picture → its panorama pixels, one for each lens that sees it: [{u, v, lens}]. */
export function viewToPixels(fit, x, y) {
  const a = x / PER_RADIAN, m = -y / PER_RADIAN, c = 1 / Math.cosh(m);
  const d = [Math.sin(a) * c, Math.cos(a) * c, Math.tanh(m)];
  const t = -d[2] > fit.centre[2] / FAR ? fit.centre[2] / -d[2] : FAR;
  const [p, q, r] = d.map(k => k * t), R = fit.rotation;
  return F.rigPointToPixels(fit.lens, [0, 1, 2].map(i => R[0][i] * p + R[1][i] * q + R[2][i] * r));
}

/** …and the one that's drawn there, or null outside the picture. */
export function viewToPixel(fit, x, y) {
  const seen = viewToPixels(fit, x, y);
  if (seen.length < 2) return seen[0] ?? null;
  const [left, right] = seen;
  return F.PANORAMA - left.u >= right.u ? left : right;
}

/** Where the ground x, y yards from below the camera (along the field, and across) is in the joined picture. */
export const onGround = (x, y, height) => ({x: Math.atan2(x, y) * PER_RADIAN, y: Math.asinh(height / Math.hypot(x, y)) * PER_RADIAN});

/** The joined picture's part with the field in it: {x, y, w, h}. */
export function fieldInView(fit, {length, width}) {
  const at = [];
  for (let k = 0; k <= 40; k++) for (const [x, y] of [[length * k / 40, 0], [length * k / 40, width], [0, width * k / 40], [length, width * k / 40]]) {
    at.push(onGround(x - fit.centre[0], y - fit.centre[1], fit.centre[2]));
  }
  const xs = at.map(p => p.x), ys = at.map(p => p.y), x = Math.min(...xs), y = Math.min(...ys);
  return {x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y};
}

const VERTEX = `#version 300 es
in vec2 at; out vec2 pos;
void main() { pos = at * 0.5 + 0.5; gl_Position = vec4(at, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 pos; out vec4 color;
uniform sampler2D frame;
uniform vec4 part;          // x, y, width, height of the joined picture
uniform float height;       // yards above the ground
uniform mat3 toRig;         // field's axes → the camera rig's
uniform mat3 toLens[2]; uniform vec3 lensAt[2];
uniform vec4 matrix[2];     // fx, fy, cx, cy
uniform float bend[16];     // k1..k3, k4..k6 of each lens
uniform vec4 rows;          // knee row, scale above it, scale below it, horizontal scale

vec3 look(int l, vec3 point) {          // panorama pixel, and 1 if this lens sees it
  vec3 p = toLens[l] * (point - lensAt[l]);
  if (p.z <= 0.0) return vec3(0.0);
  vec2 q = p.xy / p.z;
  float r = dot(q, q); int o = l * 8;
  float f = (1.0 + r * (bend[o] + r * (bend[o + 1] + r * bend[o + 2]))) / (1.0 + r * (bend[o + 3] + r * (bend[o + 4] + r * bend[o + 5])));
  float u = (matrix[l].x * q.x * f + matrix[l].z) / rows.w;
  float native = matrix[l].y * q.y * f + matrix[l].w, knee = rows.x * rows.y;
  float v = native <= knee ? native / rows.y : rows.x + (native - knee) / rows.z;
  return vec3(u, v, u >= 0.0 && u < 2048.0 && v >= 0.0 && v < 1024.0 ? 1.0 : 0.0);
}
vec3 pick(int l, vec3 s, vec2 dx, vec2 dy) {
  vec2 at = vec2(s.x, clamp(s.y, 1.5, 1022.5) + float(l) * 1024.0) / 2048.0;
  return textureGrad(frame, at, dx, dy).rgb;
}
void main() {
  vec2 at = part.xy + vec2(pos.x, 1.0 - pos.y) * part.zw;
  float a = at.x / ${PER_RADIAN}.0, m = -at.y / ${PER_RADIAN}.0, c = 1.0 / cosh(m);
  vec3 d = vec3(sin(a) * c, cos(a) * c, tanh(m));
  float t = -d.z > height / ${FAR}.0 ? height / -d.z : ${FAR}.0;
  vec3 point = toRig * (d * t);
  vec3 l = look(0, point), r = look(1, point);
  vec2 lx = dFdx(l.xy) / 2048.0, ly = dFdy(l.xy) / 2048.0, rx = dFdx(r.xy) / 2048.0, ry = dFdy(r.xy) / 2048.0;
  if (l.z + r.z < 0.5) { color = vec4(0.043, 0.051, 0.063, 1.0); return; }
  // from one lens to the other over the middle of where both see
  float share = l.z < 0.5 ? 1.0 : r.z < 0.5 ? 0.0 : smoothstep(0.35, 0.65, r.x / (2048.0 - l.x + r.x));
  color = vec4(mix(pick(0, l, lx, ly), pick(1, r, rx, ry), share), 1.0);
}`;

/** Draws the joined picture: {canvas, frame(source), draw(fit, part, width, height)}; null without WebGL 2. */
export function createJoiner() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', {alpha: false, antialias: false, preserveDrawingBuffer: true});
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(program, 'at');
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  const where = name => gl.getUniformLocation(program, name);
  let set = null;
  function use(fit) {
    if (set === fit) return;
    set = fit;
    const {cameraMatrices: k, distortions: d, lensToRig: to, horizontalScale, verticalMapping: v} = fit.lens;
    gl.uniform1f(where('height'), fit.centre[2]);
    gl.uniformMatrix3fv(where('toRig'), false, fit.rotation.flat());                       // R's transpose, by columns
    gl.uniformMatrix3fv(where('toLens'), false, to.flatMap(m => m.slice(0, 3).flatMap(row => row.slice(0, 3))));   // and each lens's
    gl.uniform3fv(where('lensAt'), to.flatMap(m => m.slice(0, 3).map(row => row[3])));
    gl.uniform4fv(where('matrix'), k.flatMap(m => [m[0][0], m[1][1], m[0][2], m[1][2]]));
    gl.uniform1fv(where('bend'), d.flatMap(c => [c[0], c[1], c[4], c[5], c[6], c[7], 0, 0]));
    gl.uniform4f(where('rows'), v.knee_row, v.top_scale, v.bottom_scale, horizontalScale);
  }
  return {
    canvas,
    frame(source) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
    },
    draw(fit, part, width, height) {
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, {width, height});
      gl.viewport(0, 0, width, height);
      use(fit);
      gl.uniform4f(where('part'), part.x, part.y, part.w, part.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    close() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
  };
}
