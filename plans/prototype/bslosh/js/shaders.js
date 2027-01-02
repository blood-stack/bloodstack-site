/**
 * GLSL ES 3.00 sources (plans/bslosh.md §6.8, docs/render-spec.md).
 *
 * SSFR plume, six passes:
 * Pass 1 `depth`      half-res front-surface splat: encoded depth + speed + flow direction
 * Pass 2 `thickness`  half-res additive splat: thickness, weight and speed weight
 * Pass 3 `filter`     half-res narrow-range filter, horizontal (uniform `uDir = (1, 0)`)
 * Pass 4 `filter`     half-res narrow-range filter, vertical (`uDir = (0, 1)`)
 * Pass 5 `composite`  full-res fused: normals, AO, thin film, flank band, wash, tone map
 * Pass 6 `bloom`      canvas: one-draw half-res bloom of the composite result
 *
 * Water mode: one heightfield draw (`WATER_VERTEX` / `WATER_FRAGMENT`).
 *
 * Dye field (the default view, card `dye-field`): the advected-dye fluid, `DYE_FIELD_*`. Seven
 * passes into half-float targets (advect velocity, curl, vorticity, divergence, pressure, gradient,
 * advect dye), then one composite to the canvas.
 *
 * This module is data only. `web/src/ssfr.ts` owns the passes and the state.
 *
 * Depth convention: the packed view carries world depth `z <= 0` (a front hemisphere of radius
 * `radius` over each drop). The renderer encodes it as `0.5 + z / (2 * Z_HALF)` so `0.5` is the
 * drop plane and `1.0` is "no surface", which is also the cleared value. Larger = farther, so the
 * depth test is plain `LESS`.
 */
const VERSION = '#version 300 es\n';
/** Fullscreen triangle, no vertex buffer: `gl_VertexID` covers the viewport. */
export const FULLSCREEN_VERTEX = `${VERSION}precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;
/**
 * Shared splat vertex shader: an instanced quad expanded into a velocity-stretched ellipsoid, with
 * the vertex-side `radius <= 0` cull (plans/bslosh.md §6.8).
 */
export const SPLAT_VERTEX = `${VERSION}precision highp float;

layout(location = 0) in vec2 aCorner;   // (-1, -1) .. (1, 1) quad
layout(location = 1) in vec4 aPosVel;   // px, py, vx, vy
layout(location = 2) in vec4 aMeta;     // pz, vz, radius, grp

uniform float uAspect;    // drawing-buffer width / height
uniform float uStretch;   // velocity elongation gain, world units of length per unit speed
uniform float uBodyGain;  // BODY splat size gain over the packed radius
uniform float uSprayGain; // SPRAY splat size gain

out vec2 vEllipse;   // normalized splat coords: the rim is length 1
out float vRadius;
out float vDepthPz;
out float vSpeed;
out vec2 vDir;
out float vGrp;

void main() {
  float grp = aMeta.w;
  float radius = aMeta.z * mix(uBodyGain, uSprayGain, step(0.5, grp));
  if (!(radius > 0.0)) {
    vEllipse = vec2(0.0);
    vRadius = 0.0;
    vDepthPz = 0.0;
    vSpeed = 0.0;
    vDir = vec2(1.0, 0.0);
    vGrp = grp;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 vel = aPosVel.zw;
  float speed = length(vel);
  vec2 dir = speed > 1e-5 ? vel / speed : vec2(0.0, 1.0);
  vec2 perp = vec2(dir.y, -dir.x);
  float halfLen = radius * (1.0 + min(speed * uStretch, 2.5));
  vEllipse = vec2(aCorner.x * (halfLen / radius), aCorner.y);
  vRadius = radius;
  vDepthPz = aMeta.x;
  vSpeed = speed;
  vDir = dir;
  vGrp = grp;
  vec2 offset = dir * (aCorner.x * halfLen) + perp * (aCorner.y * radius);
  gl_Position = vec4(aPosVel.xy + offset * vec2(1.0, uAspect), 0.0, 1.0);
}
`;
/** Pass 1: front-surface depth, speed and flow direction. Writes `gl_FragDepth`. */
export const DEPTH_FRAGMENT = `${VERSION}precision highp float;

in vec2 vEllipse;
in float vRadius;
in float vDepthPz;
in float vSpeed;
in vec2 vDir;

uniform float uDepthInv;    // 1 / (2 * Z_HALF)
uniform float uDepthCurve;  // front-hemisphere sag gain
uniform float uSpeedInv;    // 1 / speed that encodes as full scale

out vec4 fragColor;

void main() {
  float q2 = dot(vEllipse, vEllipse);
  if (q2 > 1.0) {
    discard;
  }
  float z = vDepthPz - sqrt(max(1.0 - q2, 0.0)) * vRadius * uDepthCurve;
  float zEnc = clamp(0.5 + z * uDepthInv, 0.0, 1.0);
  gl_FragDepth = zEnc;
  fragColor = vec4(zEnc, clamp(vSpeed * uSpeedInv, 0.0, 1.0), vDir.x * 0.5 + 0.5, vDir.y * 0.5 + 0.5);
}
`;
/** Pass 2: additive thickness. `R` thickness, `G` weight, `B` weight * speed, `A` weight. */
export const THICKNESS_FRAGMENT = `${VERSION}precision highp float;

in vec2 vEllipse;
in float vRadius;
in float vSpeed;
in float vGrp;

uniform float uThicknessScale;
uniform float uSpeedInv;

out vec4 fragColor;

void main() {
  float q2 = dot(vEllipse, vEllipse);
  if (q2 > 1.0) {
    discard;
  }
  float w = exp(-2.5 * q2);
  float speed = clamp(vSpeed * uSpeedInv, 0.0, 1.0);
  fragColor = vec4(w * vRadius * uThicknessScale, w, w * speed, w);
}
`;
/**
 * Passes 3 and 4: narrow-range filter (§6.8). Taps are kept inside
 * `[z - uDeltaLow, z + uDeltaHigh]`; an out-of-range tap clamps its depth to `z - uMu` and takes
 * the mirrored tap index `k = 2i - j` across the centre (`i = 0`), so a discontinuity never bleeds
 * the neighbouring surface. Output: `R` filtered thickness, `G` filtered depth, `B` speed weight,
 * `A` weight.
 */
export const FILTER_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uZTex;
uniform sampler2D uValueTex;
uniform vec4 uZSelect;      // channel mask picking the encoded depth out of uZTex
uniform vec2 uTexel;        // 1 / source size
uniform vec2 uDir;          // (1, 0) horizontal, (0, 1) vertical
uniform int uTaps;          // half radius, taps are -uTaps .. uTaps
uniform float uSigma;
uniform float uDeltaLow;
uniform float uDeltaHigh;
uniform float uMu;

out vec4 fragColor;

float zAt(vec2 uv) {
  return dot(texture(uZTex, uv), uZSelect);
}

void main() {
  vec2 uv = vUv;
  float zc = zAt(uv);
  vec4 acc = vec4(0.0);
  float zsum = 0.0;
  float wsum = 0.0;
  for (int d = -uTaps; d <= uTaps; d += 1) {
    float k = float(d);
    float w = exp(-(k * k) / (2.0 * uSigma * uSigma));
    float z = zAt(uv + uDir * k * uTexel);
    vec4 v = texture(uValueTex, uv + uDir * k * uTexel);
    if (z < zc - uDeltaLow || z > zc + uDeltaHigh) {
      // Mirrored tap index k = 2i - j (i = 0), and the depth clamped to z - uMu.
      float m = float(2 * 0 - d);
      float wm = exp(-(m * m) / (2.0 * uSigma * uSigma));
      v = texture(uValueTex, uv + uDir * m * uTexel);
      z = zc - uMu;
      w = wm;
    }
    acc += v * w;
    zsum += z * w;
    wsum += w;
  }
  acc /= max(wsum, 1e-6);
  zsum /= max(wsum, 1e-6);
  fragColor = vec4(acc.r, zsum, acc.b, acc.a);
}
`;
/**
 * Pass 5: the fused composite. Finite-difference normals from the smaller side of a depth
 * discontinuity, spherical/thickness AO, zero-texture thin-film Fresnel (Gaussian three-lobe
 * interference, free of any texture), the amber flank band, the crimson/orange wash and the tone
 * map. Colour arrives as palette values already converted to linear light.
 */
export const COMPOSITE_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uFilter;      // R thickness, G depth, B speed weight, A weight
uniform sampler2D uFlow;        // R depth, G speed, B dirX, A dirY (front surface)
uniform vec2 uFilterTexel;      // 1 / filter size
uniform vec3 uGround;
uniform vec3 uIndigo;
uniform vec3 uCobalt;
uniform vec3 uCyan;
uniform vec3 uViolet;
uniform vec3 uMagenta;
uniform vec3 uCrimson;
uniform vec3 uOrange;
uniform vec3 uAmber;
uniform float uQuietLeft;
uniform float uAmberBoost;
uniform float uAoSigma;
uniform float uThicknessScale;
uniform float uNormalScale;
uniform float uFilmMin;
uniform float uFilmMax;
uniform float uFilmN;
uniform float uTime;
uniform float uExposure;
uniform float uGlow;
// Tuned look constants (card look-pass, docs/render-spec.md "Tuned look constants"). Every one
// of them is a plain scalar so the tuning bar can move it without touching the pass structure.
uniform float uGroundGain;   // ground multiplier: the darkest backdrop the field sits on
uniform float uIndigoGlow;   // inner indigo glow over the plume column
uniform float uHaze;         // cobalt-to-violet field amplitude
uniform float uHazeRight;    // extra field toward the right edge
uniform float uWashLeft;     // wash starts here in x (fraction of the image)
uniform float uWashTop;      // wash fades out past this y (the top band only)
uniform float uWashGain;     // crimson wash amplitude
uniform float uWashOrange;   // crimson..orange mix weight of the wash
uniform float uWashBlue;     // violet floor under the wash, so the warm side stays purple
uniform float uWashCorner;   // extra wash heat in the top-right corner
uniform float uWashHot;      // orange hot patch in the top-right corner
uniform float uWashHotSigma; // hot patch radius, image fractions
uniform float uSurfWash;     // wash contribution on the plume surface
uniform float uFlankSigma;   // amber flank streak half-width
uniform float uIriGain;      // thin-film sheen gain

out vec4 fragColor;

// One Gaussian lobe of the reflectance spectrum. The interference cosine at the lobe centre
// carries a coherence falloff for a lobe of width sigma (nm): the analytic Gaussian-weighted
// cosine, so the whole thin-film integral needs no texture and no per-wavelength loop.
float lobe(float opd, float centre, float sigma) {
  float phase = 6.2831853 * opd / centre;
  float spread = 3.14159265 * sigma * opd / (centre * centre);
  float coherence = exp(-2.0 * spread * spread);
  return 0.5 + 0.5 * cos(phase) * coherence;
}

float segmentDistance(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  vec2 ap = p - a;
  float t = clamp(dot(ap, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return length(ap - ab * t);
}

vec3 toneMap(vec3 color) {
  vec3 c = color * uExposure;
  c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
  return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
}

void main() {
  // Image coords from the top-left (plans/bslosh.md §6.7). Every mask below is written in these
  // fractions directly, so the old cx = 2ux - 1 / cy = 1 - 2uy conversions are not needed.
  vec2 uxy = vec2(vUv.x, 1.0 - vUv.y);

  vec4 f = texture(uFilter, vUv);
  float thick = max(f.r, 0.0) * uThicknessScale;
  float zC = f.g;
  float weight = max(f.a, 1.0e-6);
  float speed = clamp(f.b / weight, 0.0, 1.0);
  // The calm left band also calms the plume itself, so the column reading starts at quietLeft
  // instead of ending in a bright left cheek (§6.7: the reference left 35% measures 0.039).
  float quiet = smoothstep(uQuietLeft - 0.05, uQuietLeft + 0.08, uxy.x);

  // Backdrop: a dark ground, one indigo glow over the plume column, then a cobalt-to-violet field
  // that is dim at the left edge and brighter toward the right. Measured against the reference on
  // the look-check grid, the field is what keeps the left band dark while still carrying a band hue.
  vec3 backdrop = uGround * uGroundGain;
  float glowDist = distance(uxy, vec2(0.36, 0.55));
  backdrop += uIndigo * (uIndigoGlow * exp(-glowDist * glowDist * 9.0) * quiet);
  float fieldTint = smoothstep(0.02, 0.55, uxy.x);
  float fieldAmp = uHaze * (0.35 + uHazeRight * uxy.x) * (0.55 + 0.45 * uxy.y);
  backdrop += mix(uCobalt, uViolet, fieldTint) * fieldAmp;

  // Warm wash: crimson/orange in the upper right only, over a violet floor. The previous renderer
  // kept a 0.2 minimum right mask, which painted the whole right third warm; the reference right
  // third is blue-violet with a red top quarter (§6.7, bench/RESULTS.md).
  float rightMask = smoothstep(uWashLeft, 1.0, uxy.x);
  float topMask = 1.0 - smoothstep(uWashTop, 1.0, uxy.y);
  float wash = rightMask * topMask;
  float cornerMask = exp(-pow(distance(uxy, vec2(0.96, 0.03)) / 0.34, 2.0));
  float washCornered = wash * (1.0 + uWashCorner * cornerMask);
  // Amber-family hot patch: the reference's upper-right corner measures 0.116 amber and 0.679 R,
  // so the warm family lives in one hot spot inside the crimson wash, not across the whole side.
  // The violet floor and the blue field both fade inside that patch: a blue floor keeps the corner
  // out of the amber/orange family, whose gate needs b <= 0.45.
  float hotMask = exp(-pow(distance(uxy, vec2(0.94, 0.06)) / uWashHotSigma, 2.0));
  vec3 washColor = mix(uCrimson, uOrange, uWashOrange + 0.10 * sin(7.0 * uxy.y + 4.0 * uxy.x + 1.3));
  backdrop += washColor * (uWashGain * uGlow * washCornered) * quiet;
  backdrop += uViolet * (uWashBlue * uGlow * wash * (1.0 - 0.90 * hotMask)) * quiet;
  backdrop += uOrange * (uWashHot * uGlow * hotMask) * quiet;
  backdrop -= mix(uCobalt, uViolet, fieldTint) * (fieldAmp * 0.85 * hotMask);

  vec3 color = backdrop;
  if (zC < 0.995) {
    float zL = texture(uFilter, vUv - vec2(uFilterTexel.x, 0.0)).g;
    float zR = texture(uFilter, vUv + vec2(uFilterTexel.x, 0.0)).g;
    float zD = texture(uFilter, vUv - vec2(0.0, uFilterTexel.y)).g;
    float zU = texture(uFilter, vUv + vec2(0.0, uFilterTexel.y)).g;
    float dzdx = (abs(zR - zC) <= abs(zL - zC)) ? (zR - zC) : (zC - zL);
    float dzdy = (abs(zU - zC) <= abs(zD - zC)) ? (zU - zC) : (zC - zD);
    vec3 n = normalize(vec3(-dzdx * uNormalScale, -dzdy * uNormalScale, 1.0));
    float cosT = clamp(n.z, 0.0, 1.0);

    float occ = 1.0 - exp(-uAoSigma * thick);
    float ao = mix(1.0, 0.22, clamp(occ, 0.0, 1.0)) * (0.55 + 0.45 * cosT);

    // Zero-texture thin film: d in [uFilmMin, uFilmMax] nm from two procedural sine waves and the
    // front-surface speed; OPD = 2 * n * d * cos(theta); three overlapping Gaussian RGB lobes.
    float phase = 0.5 + 0.25 * sin(37.0 * uxy.x + 11.0 * uxy.y + 0.7 * uTime + 9.0 * speed)
                      + 0.25 * sin(-13.0 * uxy.x + 29.0 * uxy.y - 0.4 * uTime - 5.0 * speed);
    float d = mix(uFilmMin, uFilmMax, clamp(phase, 0.0, 1.0));
    float opd = 2.0 * uFilmN * d * cosT;
    vec3 iri = vec3(lobe(opd, 630.0, 55.0), lobe(opd, 540.0, 45.0), lobe(opd, 460.0, 40.0));
    float fresnel = 0.04 + 0.96 * pow(1.0 - cosT, 5.0);

    // Cobalt/violet/magenta body with a cyan grazing rim. The reference carries almost no cyan
    // area and is cobalt/violet dominant (look-check bands on the reference:
    // cobalt:34851 violet:27380 magenta:15678 cyan:1280), so cyan survives only at grazing angles.
    vec3 body = mix(uCobalt, uViolet, 0.62 * smoothstep(0.15, 0.90, cosT));
    body = mix(body, uViolet, 0.30 * smoothstep(0.15, 0.9, clamp(thick, 0.0, 1.0)));
    body = mix(body, uMagenta, 0.45 * smoothstep(0.55, 1.0, clamp(phase, 0.0, 1.0)));
    body = mix(body, uCyan, 0.18 * (1.0 - smoothstep(0.15, 0.65, cosT)));

    float flank = exp(-pow(segmentDistance(uxy, vec2(0.39, 0.20), vec2(0.73, 0.0)) / uFlankSigma, 2.0));
    body = mix(body, uAmber, clamp(flank * uAmberBoost, 0.0, 1.0));

    vec3 surf = body * (0.30 + 0.70 * ao) * (0.45 + 0.55 * cosT);
    surf += iri * (fresnel * uIriGain) * mix(0.35, 1.0, cosT);
    surf += washColor * (wash * uSurfWash * uGlow);
    surf += uAmber * (flank * uAmberBoost * 0.25 * cosT);
    float alpha = clamp(1.0 - exp(-2.2 * thick), 0.0, 1.0);
    color = mix(backdrop, surf * quiet, alpha);
  }

  fragColor = vec4(toneMap(color), 1.0);
}
`;
/**
 * Water mode (card `water-renderer`): one heightfield mesh draw. The vertex shader transforms the
 * pond surface (world `x`,`z` fixed by the mesh, `y` the stepped height, normals from the height
 * gradient); the fragment shader refracts a procedural pale tiled floor by the surface normal and
 * adds the Fresnel sky rim and one sharp specular. No bloom, no render targets, no textures.
 */
export const WATER_VERTEX = `${VERSION}precision highp float;

layout(location = 0) in vec3 aPosition;   // world x, y (surface height), z
layout(location = 1) in vec3 aNormal;     // height-gradient normal

uniform mat4 uViewProjection;

out vec3 vWorld;
out vec3 vNormal;

void main() {
  vWorld = aPosition;
  vNormal = aNormal;
  gl_Position = uViewProjection * vec4(aPosition, 1.0);
}
`;
/**
 * Water fragment: `pale tile floor, thin grout, refracted by the surface normal`.
 *
 * Colours are written in the same display space the page clears to, so no tone map is needed:
 * tile `(0.84, 0.88, 0.90)`, grout `(0.52, 0.60, 0.66)`, sky `(0.90, 0.95, 1.0)`,
 * light `(0.35, 0.92, 0.28)` (docs/render-spec.md "Water mode").
 */
export const WATER_FRAGMENT = `${VERSION}precision highp float;

in vec3 vWorld;
in vec3 vNormal;

uniform vec3 uCamera;
uniform vec3 uLightDir;
uniform vec3 uTile;
uniform vec3 uGrout;
uniform vec3 uSky;
uniform float uTileSize;    // world units per tile square
uniform float uRefract;     // world-unit refraction scale of n.xz
uniform float uSpecGain;
uniform float uCool;        // 0..1 strength of the cool water tint
uniform float uSpecPower;

out vec4 fragColor;

/// Pale tile floor with thin grout seams, sampled at world xz.
vec3 floorAt(vec2 p) {
  vec2 q = p / uTileSize;
  // Distance to the nearest seam in tile units: 0 at a tile centre, 0.5 on the seam.
  vec2 f = abs(fract(q + 0.5) - 0.5);
  float seam = max(f.x, f.y);
  // A thin line: the last 3% of the half-tile on each side of the seam.
  float grout = smoothstep(0.47, 0.497, seam);
  return mix(uTile, uGrout, grout);
}

void main() {
  vec3 n = normalize(vNormal);
  vec3 toCamera = normalize(uCamera - vWorld);
  // Shallow refraction: displace the floor lookup by the surface slope, in world units.
  vec3 floorColor = floorAt(vWorld.xz - n.xz * uRefract);
  // A slight cool tint over the submerged floor.
  floorColor *= mix(vec3(1.0), vec3(0.84, 0.94, 1.0), uCool);

  float ndv = clamp(dot(n, toCamera), 0.0, 1.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 halfDir = normalize(uLightDir + toCamera);
  float specular = pow(max(dot(n, halfDir), 0.0), uSpecPower) * uSpecGain;

  vec3 color = mix(floorColor, uSky, fresnel) + vec3(1.0) * specular;
  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;
/**
 * Dye field (card `dye-field`): the advected-dye fluid ported from the throwaway spike
 * `/tmp/opencode/bslosh-spike/index.html`, at `docs/render-spec.md` "Dye field".
 *
 * The field is a pair of ping-pong grids in half float: velocity `256 × 256` `RGBA16F` (xy = the
 * velocity in UV per second), dye `512 × 512` `RGBA16F` (rgb = the carried colour), plus `R16F`
 * curl and divergence at velocity resolution and a `R16F` pressure pair. Every pass renders a
 * full-screen triangle into a framebuffer; only the last composite draws to the canvas.
 *
 * Per frame: advect velocity (dissipation `0.995`), curl, vorticity confinement (`32`, velocity
 * clamped to `±1.2`), divergence, `20` Jacobi pressure iterations, subtract the pressure gradient,
 * advect dye (dissipation `0.993`). A splat adds a Gaussian into one ping-pong write target.
 */
/** Advect a source texture by a velocity texture: `uv = vUv - uDt * velocity * uScale`. */
export const DYE_FIELD_ADVECT_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uSrc;
uniform sampler2D uVel;
uniform float uDt;      // fixed 1/60 for both advections
uniform float uDiss;    // velocity 0.995, dye 0.993
uniform float uScale;   // 1.0: the velocity is already UV per second

out vec4 fragColor;

void main() {
  vec2 uv = vUv - uDt * texture(uVel, vUv).xy * uScale;
  fragColor = texture(uSrc, uv) * uDiss;
}
`;
/** Curl of the velocity field (`0.5 * (dv/dx - du/dy)`), the scalar vorticity confinement reads. */
export const DYE_FIELD_CURL_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uVel;
uniform vec2 uTexel;   // 1 / velocity grid size

out vec4 fragColor;

void main() {
  float l = texture(uVel, vUv - vec2(uTexel.x, 0.0)).y;
  float r = texture(uVel, vUv + vec2(uTexel.x, 0.0)).y;
  float t = texture(uVel, vUv + vec2(0.0, uTexel.y)).x;
  float b = texture(uVel, vUv - vec2(0.0, uTexel.y)).x;
  fragColor = vec4(0.5 * (r - l - t + b), 0.0, 0.0, 1.0);
}
`;
/**
 * Vorticity confinement: the gradient of `|curl|` is normalised and scaled by the curl at the
 * centre, so the small vortices a dissipation-heavy grid loses are put back. The velocity is
 * clamped to `±1.2` UV per second, which bounds one frame's advection at `0.02` UV.
 */
export const DYE_FIELD_VORTICITY_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uVel;
uniform sampler2D uCurl;
uniform vec2 uTexel;
uniform float uDt;
uniform float uCurlStrength;   // 32
uniform float uClamp;          // 1.2 UV/s

out vec4 fragColor;

void main() {
  float l = abs(texture(uCurl, vUv - vec2(uTexel.x, 0.0)).x);
  float r = abs(texture(uCurl, vUv + vec2(uTexel.x, 0.0)).x);
  float t = abs(texture(uCurl, vUv + vec2(0.0, uTexel.y)).x);
  float b = abs(texture(uCurl, vUv - vec2(0.0, uTexel.y)).x);
  float c = texture(uCurl, vUv).x;
  vec2 force = 0.5 * vec2(r - l, t - b);
  force = normalize(force + 1e-5) * c;
  vec2 vel = texture(uVel, vUv).xy;
  vel = clamp(vel + force * uCurlStrength * uDt, -uClamp, uClamp);
  fragColor = vec4(vel, 0.0, 1.0);
}
`;
/** Divergence of the velocity field, the right-hand side of the pressure solve. */
export const DYE_FIELD_DIVERGENCE_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uVel;
uniform vec2 uTexel;

out vec4 fragColor;

void main() {
  float l = texture(uVel, vUv - vec2(uTexel.x, 0.0)).x;
  float r = texture(uVel, vUv + vec2(uTexel.x, 0.0)).x;
  float t = texture(uVel, vUv + vec2(0.0, uTexel.y)).y;
  float b = texture(uVel, vUv - vec2(0.0, uTexel.y)).y;
  fragColor = vec4(0.5 * (r - l + t - b), 0.0, 0.0, 1.0);
}
`;
/** One Jacobi iteration `p = (l + r + t + b - div) / 4`; the host runs `20` of them. */
export const DYE_FIELD_PRESSURE_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uPressure;
uniform sampler2D uDivergence;
uniform vec2 uTexel;

out vec4 fragColor;

void main() {
  float l = texture(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float r = texture(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float t = texture(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  float b = texture(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  float d = texture(uDivergence, vUv).x;
  fragColor = vec4((l + r + t + b - d) * 0.25, 0.0, 0.0, 1.0);
}
`;
/** `v -= 0.5 * grad(p)`: the projection that makes the field close to divergence free. */
export const DYE_FIELD_GRADIENT_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uPressure;
uniform sampler2D uVel;
uniform vec2 uTexel;

out vec4 fragColor;

void main() {
  float l = texture(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float r = texture(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float t = texture(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  float b = texture(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  vec2 vel = texture(uVel, vUv).xy;
  vel -= 0.5 * vec2(r - l, t - b);
  fragColor = vec4(vel, 0.0, 1.0);
}
`;
/**
 * The velocity splat: `color * exp(-|d|^2 / uRadius) * uScale` with `d = (vUv - uPoint) * aspect`,
 * drawn into the velocity write target with `blendFunc(ONE, ONE)` so it adds to what is already
 * there. `uColor = (dx, dy, 0)` carries the pointer delta in UV per second.
 */
export const DYE_FIELD_SPLAT_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform vec3 uColor;
uniform vec2 uPoint;    // UV, y up
uniform vec2 uAspect;   // (width / height, 1)
uniform float uRadius;  // 0.004 velocity, 0.02 tap dye, 0.007 drag dye, 0.05 seed
uniform float uScale;

out vec4 fragColor;

void main() {
  vec2 d = (vUv - uPoint) * uAspect;
  float fall = exp(-dot(d, d) / uRadius);
  fragColor = vec4(uColor * fall * uScale, 1.0);
}
`;
/**
 * The dye splat: the same Gaussian, added to the colour already in the dye write target. The
 * ping-pong pair means the shader reads `uTarget` and writes the sum, so a splat needs no
 * blending state and the accumulated dye is never limited to `1`.
 */
export const DYE_FIELD_SPLAT_DYE_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uTarget;
uniform vec3 uColor;
uniform vec2 uPoint;
uniform vec2 uAspect;
uniform float uRadius;
uniform float uScale;

out vec4 fragColor;

void main() {
  vec2 d = (vUv - uPoint) * uAspect;
  float fall = exp(-dot(d, d) / uRadius) * uScale;
  vec4 base = texture(uTarget, vUv);
  fragColor = vec4(base.xyz + uColor * fall, base.a + fall);
}
`;
/**
 * The one canvas pass: `col = dye * 1.55 + ambient * (1 - lum) + floor`, a wet specular
 * `pow(max(lum - 0.45, 0), 2) * 0.7` tinted `(0.82, 0.92, 1.0)`, and the vignette
 * `0.82 + 0.18 * clamp(1 - length(vUv - 0.5) * 1.6, 0, 1)`.
 */
export const DYE_FIELD_RENDER_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uDye;

out vec4 fragColor;

void main() {
  vec3 dye = texture(uDye, vUv).rgb;
  // A wet sheen so the carried colour reads as liquid, not paint.
  float lum = dot(dye, vec3(0.299, 0.587, 0.114));
  vec3 col = dye * 1.55 + vec3(0.03, 0.03, 0.06) * (1.0 - lum) + vec3(0.008, 0.008, 0.015);
  float spec = pow(max(lum - 0.45, 0.0), 2.0) * 0.7;
  col += vec3(0.82, 0.92, 1.0) * spec;
  vec2 v = vUv - 0.5;
  col *= 0.82 + 0.18 * clamp(1.0 - length(v) * 1.6, 0.0, 1.0);
  fragColor = vec4(col, 1.0);
}
`;
/** Pass 6: one-draw bloom of the composite result, straight to the canvas. */
export const BLOOM_FRAGMENT = `${VERSION}precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uGain;
uniform vec3 uTint;

out vec4 fragColor;

vec3 bright(vec2 uv) {
  vec3 c = texture(uSource, uv).rgb;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return c * smoothstep(uThreshold, uThreshold + 0.35, luma);
}

void main() {
  vec2 d = uTexel * 2.5;
  vec3 bloom = bright(vUv) * 0.30;
  bloom += bright(vUv + vec2(d.x, 0.0)) * 0.175;
  bloom += bright(vUv - vec2(d.x, 0.0)) * 0.175;
  bloom += bright(vUv + vec2(0.0, d.y)) * 0.175;
  bloom += bright(vUv - vec2(0.0, d.y)) * 0.175;
  vec3 base = texture(uSource, vUv).rgb;
  fragColor = vec4(clamp(base + bloom * (uGain * uTint), 0.0, 1.0), 1.0);
}
`;
