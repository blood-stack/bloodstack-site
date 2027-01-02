/**
 * Half-res SSFR plume renderer (plans/bslosh.md §6.8, docs/render-spec.md).
 *
 * Six passes in exactly six draw calls per frame, counted by the host's structural `DrawSink`:
 * depth splats, additive thickness splats, narrow-range filter H, narrow-range filter V, fused
 * composite, bloom. `web/src/wasm.ts` owns the wasm arena and the sink; this file owns every GL
 * object, the palette and the idle / resolution / context-loss policy.
 *
 * Nothing here calls `getError`, `readPixels` or `getParameter` inside the frame: the G3 probe
 * result arrives through the constructor (`floatTargets`), and shader compilation is the only place
 * a failure can surface, once, at mount.
 */
import { BLOOM_FRAGMENT, COMPOSITE_FRAGMENT, DEPTH_FRAGMENT, DYE_FIELD_ADVECT_FRAGMENT, DYE_FIELD_CURL_FRAGMENT, DYE_FIELD_DIVERGENCE_FRAGMENT, DYE_FIELD_GRADIENT_FRAGMENT, DYE_FIELD_PRESSURE_FRAGMENT, DYE_FIELD_RENDER_FRAGMENT, DYE_FIELD_SPLAT_DYE_FRAGMENT, DYE_FIELD_SPLAT_FRAGMENT, DYE_FIELD_VORTICITY_FRAGMENT, FILTER_FRAGMENT, FULLSCREEN_VERTEX, SPLAT_VERTEX, THICKNESS_FRAGMENT, WATER_FRAGMENT, WATER_VERTEX, } from './shaders.js';
const PALETTE_HEX = {
    iridescent_c4d: {
        ground: '#05060c',
        indigo: '#120a2e',
        cobalt: '#1d4ed8',
        cyan: '#22d3ee',
        violet: '#7c3aed',
        magenta: '#e11d8f',
        crimson: '#dc2626',
        orange: '#f97316',
        amber: '#fbbf24',
    },
    // The documented `obsidian_crimson` four (ground, core, highlight, amber) mapped onto the nine
    // slots: core is the dark body, highlight the crimson rim, amber the flank.
    obsidian_crimson: {
        ground: '#0a0507',
        indigo: '#1a070b',
        cobalt: '#3b0a12',
        cyan: '#e11d2e',
        violet: '#3b0a12',
        magenta: '#e11d2e',
        crimson: '#e11d2e',
        orange: '#f59e0b',
        amber: '#f59e0b',
    },
};
export const DEFAULT_PALETTE = 'iridescent_c4d';
export function paletteNames() {
    return Object.keys(PALETTE_HEX);
}
/** sRGB hex to linear light, so the tone map and the sRGB encode round-trip the palette. */
function hexToLinear(hex) {
    const value = Number.parseInt(hex.replace('#', ''), 16);
    const channel = (shift) => {
        const s = ((value >> shift) & 0xff) / 255;
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return [channel(16), channel(8), channel(0)];
}
export function palette(name) {
    const key = PALETTE_HEX[name] ? name : DEFAULT_PALETTE;
    const hex = PALETTE_HEX[key];
    return {
        name: key,
        ground: hexToLinear(hex.ground),
        indigo: hexToLinear(hex.indigo),
        cobalt: hexToLinear(hex.cobalt),
        cyan: hexToLinear(hex.cyan),
        violet: hexToLinear(hex.violet),
        magenta: hexToLinear(hex.magenta),
        crimson: hexToLinear(hex.crimson),
        orange: hexToLinear(hex.orange),
        amber: hexToLinear(hex.amber),
    };
}
const RENDER_STRIDE = 8;
const Z_HALF = 0.3;
const FILTER_TAPS = 4;
const FILTER_SIGMA = 2.6;
const DELTA_LOW = 0.015;
const DELTA_HIGH = 0.03;
const DELTA_MU = 0.008;
const SPEED_FULL_SCALE = 1.2;
const STRETCH_GAIN = 0.8;
const BODY_GAIN = 1.0;
const SPRAY_GAIN = 1.25;
/**
 * Tuned look constants (card `look-pass`). Each one was measured against
 * `docs/look/c4d-gemini.jpeg` through `scripts/look-check`; the reasoning is in
 * `docs/render-spec.md` under "Tuned look constants". They are plain scalars, so `setLook` can move
 * any of them live without changing the six-pass structure.
 */
const GROUND_GAIN = 0.35;
const INDIGO_GLOW = 0.12;
const HAZE = 0.055;
const HAZE_RIGHT = 0.70;
const WASH_LEFT = 0.52;
const WASH_TOP = 0.42;
const WASH_GAIN = 0.34;
const WASH_ORANGE = 0.22;
const WASH_BLUE = 0.10;
const WASH_CORNER = 0.60;
const WASH_HOT = 0.30;
const WASH_HOT_SIGMA = 0.10;
const SURF_WASH = 0.15;
const FLANK_SIGMA = 0.07;
const IRI_GAIN = 1.0;
function compile(gl, type, source, name) {
    const shader = gl.createShader(type);
    if (!shader) {
        throw new Error(`bslosh: could not create the ${name} shader`);
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(`bslosh: ${name} shader failed to compile: ${gl.getShaderInfoLog(shader) ?? 'no log'}`);
    }
    return shader;
}
function link(gl, vertex, fragment, name) {
    const program = gl.createProgram();
    if (!program) {
        throw new Error(`bslosh: could not create the ${name} program`);
    }
    const vs = compile(gl, gl.VERTEX_SHADER, vertex, `${name} vertex`);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragment, `${name} fragment`);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(`bslosh: ${name} program failed to link: ${gl.getProgramInfoLog(program) ?? 'no log'}`);
    }
    return { program };
}
export class SsfrRenderer {
    gl;
    canvas;
    sink;
    floatTargets;
    instanceCount;
    bloomEnabled;
    // Writable only so `setLook` (card `tuner-embed`) can retune them live; the constructor still
    // writes them once from the mount options and nothing else changes them.
    filmMin;
    filmMax;
    exposure;
    glow;
    amberBoost;
    quietLeft;
    flankSigma;
    groundGain;
    indigoGlow;
    haze;
    hazeRight;
    washLeft;
    washTop;
    washGain;
    washOrange;
    washBlue;
    washCorner;
    washHot;
    washHotSigma;
    surfWash;
    iriGain;
    paletteValue;
    depthPass;
    thicknessPass;
    filterPass;
    compositePass;
    bloomPass;
    cornerBuffer;
    viewBuffer;
    splatVao;
    fullscreenVao;
    locations = new Map();
    depthTarget = null;
    thicknessTarget = null;
    filterHTarget = null;
    filterVTarget = null;
    compositeTarget = null;
    scale = 1;
    disposed = false;
    constructor(gl, canvas, sink, options) {
        this.gl = gl;
        this.canvas = canvas;
        this.sink = sink;
        this.floatTargets = options.floatTargets;
        this.instanceCount = Math.max(1, options.count);
        this.bloomEnabled = options.bloom !== false;
        this.filmMin = options.filmMin ?? 180;
        this.filmMax = options.filmMax ?? 520;
        this.exposure = options.exposure ?? 1.35;
        this.glow = options.glow ?? 1.0;
        this.amberBoost = options.amberBoost ?? 1.0;
        this.quietLeft = options.quietLeft ?? 0.36;
        this.flankSigma = FLANK_SIGMA;
        this.groundGain = GROUND_GAIN;
        this.indigoGlow = INDIGO_GLOW;
        this.haze = HAZE;
        this.hazeRight = HAZE_RIGHT;
        this.washLeft = WASH_LEFT;
        this.washTop = WASH_TOP;
        this.washGain = WASH_GAIN;
        this.washOrange = WASH_ORANGE;
        this.washBlue = WASH_BLUE;
        this.washCorner = WASH_CORNER;
        this.washHot = WASH_HOT;
        this.washHotSigma = WASH_HOT_SIGMA;
        this.surfWash = SURF_WASH;
        this.iriGain = IRI_GAIN;
        this.paletteValue = palette(options.palette ?? DEFAULT_PALETTE);
        this.depthPass = link(gl, SPLAT_VERTEX, DEPTH_FRAGMENT, 'depth');
        this.thicknessPass = link(gl, SPLAT_VERTEX, THICKNESS_FRAGMENT, 'thickness');
        this.filterPass = link(gl, FULLSCREEN_VERTEX, FILTER_FRAGMENT, 'filter');
        this.compositePass = link(gl, FULLSCREEN_VERTEX, COMPOSITE_FRAGMENT, 'composite');
        this.bloomPass = link(gl, FULLSCREEN_VERTEX, BLOOM_FRAGMENT, 'bloom');
        const corners = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
        const cornerBuffer = gl.createBuffer();
        const viewBuffer = gl.createBuffer();
        if (!cornerBuffer || !viewBuffer) {
            throw new Error('bslosh: could not create the splat vertex buffers');
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, viewBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.instanceCount * RENDER_STRIDE * 4, gl.DYNAMIC_DRAW);
        const splatVao = gl.createVertexArray();
        const fullscreenVao = gl.createVertexArray();
        if (!splatVao || !fullscreenVao) {
            throw new Error('bslosh: could not create the vertex arrays');
        }
        gl.bindVertexArray(splatVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.vertexAttribDivisor(0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, viewBuffer);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, RENDER_STRIDE * 4, 0);
        gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, RENDER_STRIDE * 4, 16);
        gl.vertexAttribDivisor(2, 1);
        gl.bindVertexArray(null);
        this.cornerBuffer = cornerBuffer;
        this.viewBuffer = viewBuffer;
        this.splatVao = splatVao;
        this.fullscreenVao = fullscreenVao;
    }
    /** The persistent view goes to the GPU once per frame, never reallocated. */
    upload(view) {
        if (this.disposed) {
            return;
        }
        const gl = this.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.viewBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, view, 0, this.instanceCount * RENDER_STRIDE);
    }
    setPalette(name) {
        this.paletteValue = palette(name);
    }
    setQuietLeft(fraction) {
        this.quietLeft = fraction;
    }
    /**
     * Live look knobs (card `tuner-embed`): palette, thin-film range, amber flank and quiet band.
     * Additive: nothing in the constructor or the frame path changes, and a mount that never calls
     * this draws exactly what it drew before. Film values clamp into the §6.8 `180..520` nm window,
     * and a call that would invert the range pushes the maximum up to the minimum.
     */
    setLook(look) {
        if (this.disposed) {
            return;
        }
        if (look.palette !== undefined) {
            this.paletteValue = palette(look.palette);
        }
        if (look.quietLeft !== undefined) {
            this.quietLeft = Math.min(1, Math.max(0, look.quietLeft));
        }
        if (look.amberBoost !== undefined) {
            this.amberBoost = Math.max(0, look.amberBoost);
        }
        if (look.flankSigma !== undefined) {
            this.flankSigma = Math.min(0.5, Math.max(0.005, look.flankSigma));
        }
        if (look.groundGain !== undefined) {
            this.groundGain = Math.min(4, Math.max(0, look.groundGain));
        }
        if (look.indigoGlow !== undefined) {
            this.indigoGlow = Math.min(4, Math.max(0, look.indigoGlow));
        }
        if (look.haze !== undefined) {
            this.haze = Math.min(1, Math.max(0, look.haze));
        }
        if (look.hazeRight !== undefined) {
            this.hazeRight = Math.min(4, Math.max(0, look.hazeRight));
        }
        if (look.washLeft !== undefined) {
            this.washLeft = Math.min(1, Math.max(0, look.washLeft));
        }
        if (look.washTop !== undefined) {
            this.washTop = Math.min(1, Math.max(0, look.washTop));
        }
        if (look.washGain !== undefined) {
            this.washGain = Math.max(0, look.washGain);
        }
        if (look.washOrange !== undefined) {
            this.washOrange = Math.min(1, Math.max(0, look.washOrange));
        }
        if (look.washBlue !== undefined) {
            this.washBlue = Math.max(0, look.washBlue);
        }
        if (look.washCorner !== undefined) {
            this.washCorner = Math.max(0, look.washCorner);
        }
        if (look.washHot !== undefined) {
            this.washHot = Math.max(0, look.washHot);
        }
        if (look.washHotSigma !== undefined) {
            this.washHotSigma = Math.min(1, Math.max(0.01, look.washHotSigma));
        }
        if (look.surfWash !== undefined) {
            this.surfWash = Math.max(0, look.surfWash);
        }
        if (look.iriGain !== undefined) {
            this.iriGain = Math.max(0, look.iriGain);
        }
        if (look.filmMin !== undefined) {
            this.filmMin = Math.min(520, Math.max(180, look.filmMin));
        }
        if (look.filmMax !== undefined) {
            this.filmMax = Math.min(520, Math.max(180, look.filmMax));
        }
        if (this.filmMax < this.filmMin) {
            this.filmMax = this.filmMin;
        }
    }
    resolutionScale() {
        return this.scale;
    }
    /** Dynamic resolution only ever steps down, and rebuilds the half-res and composite targets. */
    setResolutionScale(scale) {
        const next = Math.min(1, Math.max(0.5, scale));
        if (next >= this.scale) {
            return;
        }
        this.scale = next;
        this.releaseTargets();
    }
    location(pass, name) {
        let cache = this.locations.get(pass.program);
        if (!cache) {
            cache = new Map();
            this.locations.set(pass.program, cache);
        }
        if (cache.has(name)) {
            return cache.get(name) ?? null;
        }
        const location = this.gl.getUniformLocation(pass.program, name);
        cache.set(name, location);
        return location;
    }
    u1f(pass, name, value) {
        const location = this.location(pass, name);
        if (location) {
            this.gl.uniform1f(location, value);
        }
    }
    u1i(pass, name, value) {
        const location = this.location(pass, name);
        if (location) {
            this.gl.uniform1i(location, value);
        }
    }
    u2f(pass, name, x, y) {
        const location = this.location(pass, name);
        if (location) {
            this.gl.uniform2f(location, x, y);
        }
    }
    u4f(pass, name, x, y, z, w) {
        const location = this.location(pass, name);
        if (location) {
            this.gl.uniform4f(location, x, y, z, w);
        }
    }
    u3v(pass, name, colour) {
        const location = this.location(pass, name);
        if (location) {
            this.gl.uniform3f(location, colour[0], colour[1], colour[2]);
        }
    }
    createTarget(width, height, colour, withDepth) {
        const gl = this.gl;
        const texture = gl.createTexture();
        const framebuffer = gl.createFramebuffer();
        if (!texture || !framebuffer) {
            throw new Error('bslosh: could not create a render target');
        }
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, colour, width, height);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        let depth = null;
        if (withDepth) {
            depth = gl.createRenderbuffer();
            if (!depth) {
                throw new Error('bslosh: could not create the depth renderbuffer');
            }
            gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
            gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { texture, framebuffer, colour, depth, width, height };
    }
    releaseTargets() {
        const gl = this.gl;
        for (const target of [this.depthTarget, this.thicknessTarget, this.filterHTarget, this.filterVTarget, this.compositeTarget]) {
            if (!target) {
                continue;
            }
            gl.deleteFramebuffer(target.framebuffer);
            gl.deleteTexture(target.texture);
            if (target.depth) {
                gl.deleteRenderbuffer(target.depth);
            }
        }
        this.depthTarget = null;
        this.thicknessTarget = null;
        this.filterHTarget = null;
        this.filterVTarget = null;
        this.compositeTarget = null;
    }
    /** Half-float targets when the G3 probe found a float colour buffer, packed `RGBA8` otherwise. */
    colourFormat() {
        return this.floatTargets ? this.gl.RGBA16F : this.gl.RGBA8;
    }
    /** Canvas-sized targets; recreated only when the drawing buffer or the resolution scale changes. */
    ensureTargets() {
        const gl = this.gl;
        const width = Math.max(1, this.canvas.width);
        const height = Math.max(1, this.canvas.height);
        const halfWidth = Math.max(1, Math.floor(width * 0.5));
        const halfHeight = Math.max(1, Math.floor(height * 0.5));
        const colour = this.colourFormat();
        if (this.depthTarget &&
            this.compositeTarget &&
            this.depthTarget.width === halfWidth &&
            this.depthTarget.height === halfHeight &&
            this.depthTarget.colour === colour &&
            this.compositeTarget.width === width &&
            this.compositeTarget.height === height) {
            return;
        }
        this.releaseTargets();
        this.depthTarget = this.createTarget(halfWidth, halfHeight, colour, true);
        this.thicknessTarget = this.createTarget(halfWidth, halfHeight, colour, false);
        this.filterHTarget = this.createTarget(halfWidth, halfHeight, colour, false);
        this.filterVTarget = this.createTarget(halfWidth, halfHeight, colour, false);
        this.compositeTarget = this.createTarget(width, height, colour, false);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    /** Six passes, six counted draw calls. `timeSeconds` drives the thin-film waves. */
    draw(timeSeconds) {
        if (this.disposed) {
            return;
        }
        this.ensureTargets();
        const gl = this.gl;
        const depth = this.depthTarget;
        const thickness = this.thicknessTarget;
        const filterH = this.filterHTarget;
        const filterV = this.filterVTarget;
        const composite = this.compositeTarget;
        const width = Math.max(1, this.canvas.width);
        const height = Math.max(1, this.canvas.height);
        const halfWidth = depth.width;
        const halfHeight = depth.height;
        const aspect = width / height;
        const amp = this.paletteValue;
        this.sink.beginFrame();
        // --- pass 1: front-surface depth splats, half res ---
        gl.bindFramebuffer(gl.FRAMEBUFFER, depth.framebuffer);
        gl.viewport(0, 0, halfWidth, halfHeight);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.clearColor(1.0, 0.0, 0.0, 0.0);
        gl.clearDepth(1.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(this.depthPass.program);
        gl.bindVertexArray(this.splatVao);
        this.u1f(this.depthPass, 'uAspect', aspect);
        this.u1f(this.depthPass, 'uStretch', STRETCH_GAIN);
        this.u1f(this.depthPass, 'uBodyGain', BODY_GAIN);
        this.u1f(this.depthPass, 'uSprayGain', SPRAY_GAIN);
        this.u1f(this.depthPass, 'uDepthInv', 1 / (2 * Z_HALF));
        this.u1f(this.depthPass, 'uDepthCurve', 1.0);
        this.u1f(this.depthPass, 'uSpeedInv', 1 / SPEED_FULL_SCALE);
        this.sink.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.instanceCount);
        // --- pass 2: additive thickness splats, half res ---
        gl.bindFramebuffer(gl.FRAMEBUFFER, thickness.framebuffer);
        gl.viewport(0, 0, halfWidth, halfHeight);
        gl.disable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.clearColor(0.0, 0.0, 0.0, 0.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(this.thicknessPass.program);
        gl.bindVertexArray(this.splatVao);
        this.u1f(this.thicknessPass, 'uAspect', aspect);
        this.u1f(this.thicknessPass, 'uStretch', STRETCH_GAIN);
        this.u1f(this.thicknessPass, 'uBodyGain', BODY_GAIN);
        this.u1f(this.thicknessPass, 'uSprayGain', SPRAY_GAIN);
        this.u1f(this.thicknessPass, 'uThicknessScale', 1.0);
        this.u1f(this.thicknessPass, 'uSpeedInv', 1 / SPEED_FULL_SCALE);
        this.sink.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.instanceCount);
        // --- passes 3 and 4: separable narrow-range filter, half res ---
        gl.disable(gl.BLEND);
        gl.bindVertexArray(this.fullscreenVao);
        gl.useProgram(this.filterPass.program);
        this.u1i(this.filterPass, 'uZTex', 0);
        this.u1i(this.filterPass, 'uValueTex', 1);
        this.u1i(this.filterPass, 'uTaps', FILTER_TAPS);
        this.u1f(this.filterPass, 'uSigma', FILTER_SIGMA);
        this.u1f(this.filterPass, 'uDeltaLow', DELTA_LOW);
        this.u1f(this.filterPass, 'uDeltaHigh', DELTA_HIGH);
        this.u1f(this.filterPass, 'uMu', DELTA_MU);
        this.u2f(this.filterPass, 'uTexel', 1 / halfWidth, 1 / halfHeight);
        gl.bindFramebuffer(gl.FRAMEBUFFER, filterH.framebuffer);
        gl.viewport(0, 0, halfWidth, halfHeight);
        gl.clearColor(0.0, 0.0, 0.0, 0.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, depth.texture);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, thickness.texture);
        this.u4f(this.filterPass, 'uZSelect', 1.0, 0.0, 0.0, 0.0);
        this.u2f(this.filterPass, 'uDir', 1.0, 0.0);
        this.sink.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, filterV.framebuffer);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, filterH.texture);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, filterH.texture);
        this.u4f(this.filterPass, 'uZSelect', 0.0, 1.0, 0.0, 0.0);
        this.u2f(this.filterPass, 'uDir', 0.0, 1.0);
        this.sink.drawArrays(gl.TRIANGLES, 0, 3);
        // --- pass 5: fused composite, full res ---
        gl.bindFramebuffer(gl.FRAMEBUFFER, composite.framebuffer);
        gl.viewport(0, 0, width, height);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(this.compositePass.program);
        this.u1i(this.compositePass, 'uFilter', 0);
        this.u1i(this.compositePass, 'uFlow', 1);
        this.u2f(this.compositePass, 'uFilterTexel', 1 / halfWidth, 1 / halfHeight);
        this.u3v(this.compositePass, 'uGround', amp.ground);
        this.u3v(this.compositePass, 'uIndigo', amp.indigo);
        this.u3v(this.compositePass, 'uCobalt', amp.cobalt);
        this.u3v(this.compositePass, 'uCyan', amp.cyan);
        this.u3v(this.compositePass, 'uViolet', amp.violet);
        this.u3v(this.compositePass, 'uMagenta', amp.magenta);
        this.u3v(this.compositePass, 'uCrimson', amp.crimson);
        this.u3v(this.compositePass, 'uOrange', amp.orange);
        this.u3v(this.compositePass, 'uAmber', amp.amber);
        this.u1f(this.compositePass, 'uQuietLeft', this.quietLeft);
        this.u1f(this.compositePass, 'uAmberBoost', this.amberBoost);
        this.u1f(this.compositePass, 'uAoSigma', 1.8);
        this.u1f(this.compositePass, 'uThicknessScale', 1.0);
        this.u1f(this.compositePass, 'uNormalScale', 60.0);
        this.u1f(this.compositePass, 'uFilmMin', this.filmMin);
        this.u1f(this.compositePass, 'uFilmMax', this.filmMax);
        this.u1f(this.compositePass, 'uFilmN', 1.45);
        this.u1f(this.compositePass, 'uTime', timeSeconds);
        this.u1f(this.compositePass, 'uExposure', this.exposure);
        this.u1f(this.compositePass, 'uGlow', this.glow);
        this.u1f(this.compositePass, 'uGroundGain', this.groundGain);
        this.u1f(this.compositePass, 'uIndigoGlow', this.indigoGlow);
        this.u1f(this.compositePass, 'uHaze', this.haze);
        this.u1f(this.compositePass, 'uHazeRight', this.hazeRight);
        this.u1f(this.compositePass, 'uWashLeft', this.washLeft);
        this.u1f(this.compositePass, 'uWashTop', this.washTop);
        this.u1f(this.compositePass, 'uWashGain', this.washGain);
        this.u1f(this.compositePass, 'uWashOrange', this.washOrange);
        this.u1f(this.compositePass, 'uWashBlue', this.washBlue);
        this.u1f(this.compositePass, 'uWashCorner', this.washCorner);
        this.u1f(this.compositePass, 'uWashHot', this.washHot);
        this.u1f(this.compositePass, 'uWashHotSigma', this.washHotSigma);
        this.u1f(this.compositePass, 'uSurfWash', this.surfWash);
        this.u1f(this.compositePass, 'uFlankSigma', this.flankSigma);
        this.u1f(this.compositePass, 'uIriGain', this.iriGain);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, filterV.texture);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, depth.texture);
        this.sink.drawArrays(gl.TRIANGLES, 0, 3);
        // --- pass 6: one-draw bloom to the canvas (gain 0 when bloom is off) ---
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, width, height);
        gl.useProgram(this.bloomPass.program);
        this.u1i(this.bloomPass, 'uSource', 0);
        this.u2f(this.bloomPass, 'uTexel', 1 / width, 1 / height);
        this.u1f(this.bloomPass, 'uThreshold', 0.55);
        this.u1f(this.bloomPass, 'uGain', this.bloomEnabled ? 0.55 : 0.0);
        this.u3v(this.bloomPass, 'uTint', mixColour(amp.violet, amp.amber, 0.28));
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, composite.texture);
        this.sink.drawArrays(gl.TRIANGLES, 0, 3);
        this.sink.endFrame();
        gl.bindVertexArray(null);
    }
    dispose() {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        const gl = this.gl;
        this.releaseTargets();
        gl.deleteVertexArray(this.splatVao);
        gl.deleteVertexArray(this.fullscreenVao);
        gl.deleteBuffer(this.cornerBuffer);
        gl.deleteBuffer(this.viewBuffer);
        for (const pass of [this.depthPass, this.thicknessPass, this.filterPass, this.compositePass, this.bloomPass]) {
            gl.deleteProgram(pass.program);
        }
        this.locations.clear();
    }
}
function mixColour(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
/* -------------------------------------------------------------------------------------------------
 * Water mode (card `water-renderer`, docs/render-spec.md "Water mode")
 *
 * The pond arena is 48×48 heights at `spacing = 1/48`, stepped by `bslosh_pond_step` at
 * `dt = 1/60`: `c * dt / spacing = 0.2 * (1/60) / (1/48) = 0.16 <= 0.45` (the card's `0.078`
 * is the same step read with `c = 0.1`; `core/ripples.blood` ships `POND_WAVE_C = 0.2`).
 * One heightfield mesh is drawn once; the fragment refracts a procedural pale tiled floor.
 * ----------------------------------------------------------------------------------------------- */
/** Pond cells per side. `48 * 48 = 2304` cells, `3 * cells` f32 in one arena block. */
export const POND_CELLS = 48;
/** Cell pitch in world units; the pond spans one world unit, `x,z` in `[-0.5, 0.5]`. */
export const POND_SPACING = 1 / POND_CELLS;
/** Fixed pond step, so the wavetable does not change speed with the display refresh. */
export const POND_STEP_DT = 1 / 60;
/** `core/ripples.blood::POND_WAVE_C`, restated here only to print the CFL number. */
const POND_WAVE_C = 0.2;
/** `c * dt / spacing`; must stay at or below `0.45` (plan §6.6). */
export const POND_CFL = POND_WAVE_C * POND_STEP_DT / POND_SPACING;
/** Surface height gain: a `0.03` ripple reads, and the slope clamp keeps every slope <= 45°. */
export const WATER_HEIGHT_SCALE = 0.7;
/** World extent of the pond mesh: `x,z` in `[-0.5, 0.5]`, one world unit across. */
const WATER_HALF = 0.5;
/** Camera: low, close, looking down the pond. Elevation `atan(0.24 / 0.67)` ≈ 19.7°. */
const WATER_CAMERA = [0, 0.24, 0.62];
const WATER_TARGET = [0, 0, -0.05];
/** Fixed *horizontal* field of view, so a wide viewport narrows the vertical cone instead of
 * showing the pond's side edges. `52°` keeps the far corners (x = ±0.49 at z = -0.5) inside the
 * frame; `43°` and `46°` lenses pushed them out (`|ndc.x| 1.104` and `1.025`) and showed the mesh
 * edge as a side cut. Measured: `|ndc.x| = 0.892` at both 1440×900 and 844×390. */
const WATER_FOV_X_DEG = 52;
const WATER_NEAR = 0.01;
const WATER_FAR = 10;
const WATER_TILE_SIZE = 0.25;
const WATER_REFRACT = 0.055;
const WATER_SPEC_POWER = 120;
const WATER_SPEC_GAIN = 0.85;
const WATER_COOL = 0.45;
/** `docs/render-spec.md` "Water mode": the fishbowl-free working set. */
export const WATER_TILE = [0.84, 0.88, 0.9];
export const WATER_GROUT = [0.52, 0.6, 0.66];
const WATER_SKY = [0.9, 0.95, 1.0];
const WATER_LIGHT = [0.35, 0.92, 0.28];
const WATER_LIGHT_UNIT = unitVector(WATER_LIGHT);
const WATER_TAN_HALF_X = Math.tan((WATER_FOV_X_DEG * Math.PI) / 360);
/** Scratch matrices so the frame loop allocates nothing (single-threaded, one mount). */
const PROJECTION_SCRATCH = new Float32Array(16);
const VIEW_SCRATCH = new Float32Array(16);
/** Camera basis, computed once: `forward`, `right`, `up`, all unit length. */
const CAMERA_FORWARD = unitVector([
    WATER_TARGET[0] - WATER_CAMERA[0],
    WATER_TARGET[1] - WATER_CAMERA[1],
    WATER_TARGET[2] - WATER_CAMERA[2],
]);
const CAMERA_RIGHT = unitVector(cross(CAMERA_FORWARD, [0, 1, 0]));
const CAMERA_UP = unitVector(cross(CAMERA_RIGHT, CAMERA_FORWARD));
function unitVector(v) {
    const length = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / length, v[1] / length, v[2] / length];
}
function cross(a, b) {
    return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ];
}
/**
 * Analytic camera ray to the pond plane: no matrices, no inversion (the card forbids matrix
 * inversion for the pointer path). `aspect` is drawing-buffer width / height. Returns `null`
 * when the ray points at or above the horizon.
 */
export function waterCameraRay(ndcX, ndcY, aspect) {
    if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY) || !Number.isFinite(aspect) || aspect <= 0) {
        return null;
    }
    const tanHalfY = WATER_TAN_HALF_X / aspect;
    const dirX = CAMERA_FORWARD[0] + CAMERA_RIGHT[0] * ndcX * WATER_TAN_HALF_X + CAMERA_UP[0] * ndcY * tanHalfY;
    const dirY = CAMERA_FORWARD[1] + CAMERA_RIGHT[1] * ndcX * WATER_TAN_HALF_X + CAMERA_UP[1] * ndcY * tanHalfY;
    const dirZ = CAMERA_FORWARD[2] + CAMERA_RIGHT[2] * ndcX * WATER_TAN_HALF_X + CAMERA_UP[2] * ndcY * tanHalfY;
    if (!(dirY < -1e-6)) {
        return null;
    }
    // Plane `y = 0`: solve `cameraY + dirY * t = 0`.
    const t = -WATER_CAMERA[1] / dirY;
    if (!(t > 0)) {
        return null;
    }
    const hitX = WATER_CAMERA[0] + dirX * t;
    const hitZ = WATER_CAMERA[2] + dirZ * t;
    // World `x,z` in `[-0.5, 0.5]` is pond coordinate `[-1, 1]`; the mesh spans one world unit.
    const pondX = hitX / WATER_HALF;
    const pondZ = hitZ / WATER_HALF;
    return {
        x: pondX,
        z: pondZ,
        inside: Math.abs(pondX) <= 1 && Math.abs(pondZ) <= 1,
    };
}
/** `pond [-1, 1]` to world `x`/`z` on the mesh (`[-0.5, 0.5]`), and back. */
export function pondToWorld(pond) {
    return pond * WATER_HALF;
}
export function worldToPond(world) {
    return world / WATER_HALF;
}
/** Column-major `view * projection` for this fixed camera and the given viewport aspect. */
export function waterViewProjection(aspect, out) {
    const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
    const proj = PROJECTION_SCRATCH;
    const view = VIEW_SCRATCH;
    proj.fill(0);
    view.fill(0);
    const fovY = 2 * Math.atan(WATER_TAN_HALF_X / safeAspect);
    const f = 1 / Math.tan(fovY / 2);
    proj[0] = f / safeAspect;
    proj[5] = f;
    proj[10] = (WATER_FAR + WATER_NEAR) / (WATER_NEAR - WATER_FAR);
    proj[11] = -1;
    proj[14] = (2 * WATER_FAR * WATER_NEAR) / (WATER_NEAR - WATER_FAR);
    const zAxis = unitVector([
        WATER_CAMERA[0] - WATER_TARGET[0],
        WATER_CAMERA[1] - WATER_TARGET[1],
        WATER_CAMERA[2] - WATER_TARGET[2],
    ]);
    const xAxis = unitVector(cross([0, 1, 0], zAxis));
    const yAxis = cross(zAxis, xAxis);
    view[0] = xAxis[0];
    view[1] = yAxis[0];
    view[2] = zAxis[0];
    view[4] = xAxis[1];
    view[5] = yAxis[1];
    view[6] = zAxis[1];
    view[8] = xAxis[2];
    view[9] = yAxis[2];
    view[10] = zAxis[2];
    view[12] = -(xAxis[0] * WATER_CAMERA[0] + xAxis[1] * WATER_CAMERA[1] + xAxis[2] * WATER_CAMERA[2]);
    view[13] = -(yAxis[0] * WATER_CAMERA[0] + yAxis[1] * WATER_CAMERA[1] + yAxis[2] * WATER_CAMERA[2]);
    view[14] = -(zAxis[0] * WATER_CAMERA[0] + zAxis[1] * WATER_CAMERA[1] + zAxis[2] * WATER_CAMERA[2]);
    view[15] = 1;
    for (let column = 0; column < 4; column += 1) {
        for (let row = 0; row < 4; row += 1) {
            // Column-major `projection * view`: `out[c][r] = sum_i proj[i][r] * view[c][i]`.
            out[column * 4 + row] =
                proj[row] * view[column * 4] +
                    proj[4 + row] * view[column * 4 + 1] +
                    proj[8 + row] * view[column * 4 + 2] +
                    proj[12 + row] * view[column * 4 + 3];
        }
    }
    return out;
}
/**
 * One heightfield mesh over the pond (48×48 vertices, 47×47 quads = 4,418 triangles) drawn with a
 * single `drawElements`. Heights and normals are rewritten in place into one persistent vertex
 * array each frame and uploaded with one `bufferSubData`; nothing is allocated per frame.
 */
export class WaterRenderer {
    gl;
    sink;
    cells;
    program;
    vertexBuffer;
    indexBuffer;
    vao;
    vertices;
    indexCount;
    viewProjection = new Float32Array(16);
    locations = new Map();
    scale = 1;
    disposed = false;
    constructor(gl, sink, cells = POND_CELLS) {
        this.gl = gl;
        this.sink = sink;
        this.cells = Math.max(2, Math.round(cells));
        const { program } = link(gl, WATER_VERTEX, WATER_FRAGMENT, 'water');
        this.program = program;
        const side = this.cells;
        this.vertices = new Float32Array(side * side * 6);
        // Static x/z at the cell centres: 48 cells at spacing 1/48 span one world unit.
        for (let iz = 0; iz < side; iz += 1) {
            for (let ix = 0; ix < side; ix += 1) {
                const slot = (iz * side + ix) * 6;
                this.vertices[slot] = (ix + 0.5) * POND_SPACING - WATER_HALF;
                this.vertices[slot + 1] = 0;
                this.vertices[slot + 2] = (iz + 0.5) * POND_SPACING - WATER_HALF;
                this.vertices[slot + 3] = 0;
                this.vertices[slot + 4] = 1;
                this.vertices[slot + 5] = 0;
            }
        }
        const quads = (side - 1) * (side - 1);
        const indices = new Uint16Array(quads * 6);
        let cursor = 0;
        for (let iz = 0; iz < side - 1; iz += 1) {
            for (let ix = 0; ix < side - 1; ix += 1) {
                const a = iz * side + ix;
                const b = a + 1;
                const c = a + side;
                const d = c + 1;
                indices[cursor] = a;
                indices[cursor + 1] = b;
                indices[cursor + 2] = c;
                indices[cursor + 3] = b;
                indices[cursor + 4] = d;
                indices[cursor + 5] = c;
                cursor += 6;
            }
        }
        this.indexCount = indices.length;
        const vertexBuffer = gl.createBuffer();
        const indexBuffer = gl.createBuffer();
        const vao = gl.createVertexArray();
        if (!vertexBuffer || !indexBuffer || !vao) {
            throw new Error('bslosh: could not create the water mesh buffers');
        }
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.vertices, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        this.vertexBuffer = vertexBuffer;
        this.indexBuffer = indexBuffer;
        this.vao = vao;
    }
    /** True when a full `cells * cells` height plane is present. */
    get expectsCells() {
        return this.cells * this.cells;
    }
    resolutionScale() {
        return this.scale;
    }
    setResolutionScale(scale) {
        this.scale = Math.min(1, Math.max(0.5, scale));
    }
    /**
     * Rewrites `y = h * k` and the height-gradient normal for every vertex, then uploads the one
     * interleaved array. The slope is clamped to 45° so a spike cannot make the surface vertical.
     */
    uploadHeights(heights) {
        if (this.disposed) {
            return;
        }
        const side = this.cells;
        if (heights.length < side * side) {
            return;
        }
        const vertices = this.vertices;
        const k = WATER_HEIGHT_SCALE;
        const spacing = POND_SPACING;
        for (let iz = 0; iz < side; iz += 1) {
            for (let ix = 0; ix < side; ix += 1) {
                const cell = iz * side + ix;
                const slot = cell * 6;
                const h = heights[cell];
                const hLeft = ix > 0 ? heights[cell - 1] : h;
                const hRight = ix + 1 < side ? heights[cell + 1] : h;
                const hUp = iz > 0 ? heights[cell - side] : h;
                const hDown = iz + 1 < side ? heights[cell + side] : h;
                // Central difference inside, one-sided at the rim so an edge cell keeps its own slope.
                const stepX = ix > 0 && ix + 1 < side ? 2 * spacing : spacing;
                const stepZ = iz > 0 && iz + 1 < side ? 2 * spacing : spacing;
                let slopeX = k * (hRight - hLeft) / stepX;
                let slopeZ = k * (hDown - hUp) / stepZ;
                const slope = Math.hypot(slopeX, slopeZ);
                if (slope > 1) {
                    slopeX /= slope;
                    slopeZ /= slope;
                }
                const normalLength = Math.hypot(slopeX, 1, slopeZ);
                vertices[slot + 1] = h * k;
                vertices[slot + 3] = -slopeX / normalLength;
                vertices[slot + 4] = 1 / normalLength;
                vertices[slot + 5] = -slopeZ / normalLength;
            }
        }
        const gl = this.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices);
    }
    location(name) {
        if (this.locations.has(name)) {
            return this.locations.get(name) ?? null;
        }
        const location = this.gl.getUniformLocation(this.program, name);
        this.locations.set(name, location);
        return location;
    }
    u1f(name, value) {
        const location = this.location(name);
        if (location) {
            this.gl.uniform1f(location, value);
        }
    }
    u3f(name, colour) {
        const location = this.location(name);
        if (location) {
            this.gl.uniform3f(location, colour[0], colour[1], colour[2]);
        }
    }
    /** One draw call: clear to the sky colour, then the whole heightfield mesh. */
    draw() {
        if (this.disposed) {
            return;
        }
        const gl = this.gl;
        const width = Math.max(1, this.gl.drawingBufferWidth);
        const height = Math.max(1, this.gl.drawingBufferHeight);
        this.sink.beginFrame();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, width, height);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        gl.depthMask(false);
        gl.clearColor(WATER_SKY[0], WATER_SKY[1], WATER_SKY[2], 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(this.program);
        waterViewProjection(width / height, this.viewProjection);
        const matrix = this.location('uViewProjection');
        if (matrix) {
            gl.uniformMatrix4fv(matrix, false, this.viewProjection);
        }
        this.u3f('uCamera', WATER_CAMERA);
        this.u3f('uLightDir', WATER_LIGHT_UNIT);
        this.u3f('uTile', WATER_TILE);
        this.u3f('uGrout', WATER_GROUT);
        this.u3f('uSky', WATER_SKY);
        this.u1f('uTileSize', WATER_TILE_SIZE);
        this.u1f('uRefract', WATER_REFRACT);
        this.u1f('uSpecGain', WATER_SPEC_GAIN);
        this.u1f('uCool', WATER_COOL);
        this.u1f('uSpecPower', WATER_SPEC_POWER);
        gl.bindVertexArray(this.vao);
        this.sink.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
        this.sink.endFrame();
        gl.bindVertexArray(null);
    }
    dispose() {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        const gl = this.gl;
        gl.deleteVertexArray(this.vao);
        gl.deleteBuffer(this.vertexBuffer);
        gl.deleteBuffer(this.indexBuffer);
        gl.deleteProgram(this.program);
        this.locations.clear();
    }
}
/* -------------------------------------------------------------------------------------------------
 * Dye field (card `dye-field`, docs/render-spec.md "Dye field")
 *
 * The advected dye fluid, ported from the throwaway spike: a velocity field carries the dye, so
 * colours stretch, fold and mix instead of sitting in eight soft blobs. Two ping-pong grids hold
 * the state in half float (velocity `256 × 256 RGBA16F`, dye `512 × 512 RGBA16F`) with `R16F`
 * curl, divergence and pressure targets. Every pass draws a full-screen triangle into a
 * framebuffer; only the composite draws to the canvas, so `drawCalls()` reads `1`.
 *
 * The field needs `EXT_color_buffer_float`. A context without it throws at construction, with a
 * message that names the views that still work (`?mode=water`, `?preset=c4d_plume`).
 * ----------------------------------------------------------------------------------------------- */
/** Velocity grid, per side. */
export const DYE_FIELD_SIM = 256;
/** Dye grid, per side: twice the velocity grid, so advection keeps thin filaments. */
export const DYE_FIELD_DYE = 512;
/** Fixed step: the field is pinned to `1/60` whatever the display refresh. */
export const DYE_FIELD_DT = 1 / 60;
/** Velocity kept per advection step. */
export const DYE_FIELD_VELOCITY_DISSIPATION = 0.995;
/** Dye kept per advection step; the colour outlives the splat by design. */
export const DYE_FIELD_DYE_DISSIPATION = 0.993;
/** Vorticity confinement gain: small vortices the dissipation eats are put back. */
export const DYE_FIELD_CURL_STRENGTH = 32;
/** Jacobi iterations the pressure solve runs each frame. */
export const DYE_FIELD_PRESSURE_ITERATIONS = 20;
/** Velocity ceiling, in UV per second (one frame's advection is at most `0.02` UV). */
export const DYE_FIELD_VELOCITY_CLAMP = 1.2;
/** Velocity splat Gaussian radius, in squared UV (`exp(-d² / radius)`). */
export const DYE_FIELD_VELOCITY_SPLAT_RADIUS = 0.004;
/** Dye splat radius on `pointerdown`. */
export const DYE_FIELD_TAP_DYE_RADIUS = 0.02;
/** Dye splat radius on each `pointermove` while down. */
export const DYE_FIELD_DRAG_DYE_RADIUS = 0.007;
/** Dye splat radius for the boot seed grid. */
export const DYE_FIELD_SEED_RADIUS = 0.05;
/**
 * Boot seed gain. The seed's `7 × 5` grid is much denser than the spike's eight splats, so at full
 * strength 35 overlapping Gaussians sum past 1 and the composite clamps to white: measured `54.2%`
 * pure-white pixels and mean `0.859` at 1.2 s. The grid, its radius and the palette cycling are the
 * contract's; the per-splat strength is the one boot knob, and `0.34` keeps the sums inside the
 * display range (docs/render-spec.md "Seed grid").
 */
export const DYE_FIELD_SEED_GAIN = 0.34;
/** Pointer delta to velocity gain: `dx * 26` UV per second. */
export const DYE_FIELD_POINTER_GAIN = 26;
/**
 * Pointer dye gain. A stroke lays about fifteen `0.007` splats (sigma ≈ `0.06` UV) on top of each
 * other, so the strength of one splat decides whether the streak keeps its hue or clamps to white.
 * Measured on the card's eight-stroke stress: `1.0` gives `26.6%` pure-white pixels, `0.3` fades to
 * mean `0.268` with `22%` fine-scale edge density, `0.5` gives mean `0.403`, `3.8%` white and `48%`
 * edges, the most colour variety of the three. The reference the user named dims its pointer colour
 * for the same reason (Pavel's `splatPointer` scales it by ~`0.15` of a `10×`-boosted base).
 */
export const DYE_FIELD_POINTER_DYE_GAIN = 0.5;
/** Boot seed grid: `7` columns × `5` rows, `x = 0.1 + gx * 0.13`, `y = 0.12 + gy * 0.19`. */
export const DYE_FIELD_SEED_COLUMNS = 7;
export const DYE_FIELD_SEED_ROWS = 5;
const DYE_FIELD_SEED_X0 = 0.1;
const DYE_FIELD_SEED_DX = 0.13;
const DYE_FIELD_SEED_Y0 = 0.12;
const DYE_FIELD_SEED_DY = 0.19;
/**
 * The pointer palette, in display space and in cycling order: navy, teal, emerald, amber, crimson,
 * magenta, violet, cream. Each tap advances the index, so a stroke keeps one colour.
 */
export const DYE_FIELD_PALETTE = [
    [0.1, 0.22, 0.55],
    [0.04, 0.56, 0.55],
    [0.06, 0.72, 0.5],
    [0.97, 0.62, 0.04],
    [0.9, 0.1, 0.29],
    [0.85, 0.28, 0.94],
    [0.47, 0.22, 0.94],
    [0.99, 0.89, 0.62],
];
/**
 * The whole dye field: textures, passes, splats and the composite. One instance per mount; a
 * context restore builds a fresh one because every GL object died with the old context.
 */
export class DyeFieldRenderer {
    gl;
    canvas;
    sink;
    velocity;
    dye;
    curl;
    divergence;
    pressure;
    advectPass;
    curlPass;
    vorticityPass;
    divergencePass;
    pressurePass;
    gradientPass;
    splatPass;
    splatDyePass;
    renderPass;
    vao;
    locations = new Map();
    disposed = false;
    constructor(gl, canvas, sink) {
        this.gl = gl;
        this.canvas = canvas;
        this.sink = sink;
        if (gl.getExtension('EXT_color_buffer_float') === null) {
            throw new Error('bslosh: the dye field needs EXT_color_buffer_float (half-float colour buffers), which this '
                + 'browser does not provide; ?mode=water and ?preset=c4d_plume still work');
        }
        this.advectPass = link(gl, FULLSCREEN_VERTEX, DYE_FIELD_ADVECT_FRAGMENT, 'dye-field advect');
        this.curlPass = link(gl, FULLSCREEN_VERTEX, DYE_FIELD_CURL_FRAGMENT, 'dye-field curl');
        this.vorticityPass = link(gl, FULLSCREEN_VERTEX, DYE_FIELD_VORTICITY_FRAGMENT, 'dye-field vorticity');
        this.divergencePass = link(gl, FULLSCREEN_VERTEX, DYE_FIELD_DIVERGENCE_FRAGMENT, 'dye-field divergence');
        this.pressurePass = link(gl, FULLSCREEN_VERTEX, DYE_FIELD_PRESSURE_FRAGMENT, 'dye-field pressure');
        this.gradientPass = link(gl, FULLSCREEN_VERTEX, DYE_FIELD_GRADIENT_FRAGMENT, 'dye-field gradient');
        this.splatPass = link(gl, FULLSCREEN_VERTEX, DYE_FIELD_SPLAT_FRAGMENT, 'dye-field splat');
        this.splatDyePass = link(gl, FULLSCREEN_VERTEX, DYE_FIELD_SPLAT_DYE_FRAGMENT, 'dye-field dye splat');
        this.renderPass = link(gl, FULLSCREEN_VERTEX, DYE_FIELD_RENDER_FRAGMENT, 'dye-field render');
        const vao = gl.createVertexArray();
        if (!vao) {
            throw new Error('bslosh: could not create the dye-field vertex array');
        }
        this.vao = vao;
        this.velocity = this.createPair(DYE_FIELD_SIM, DYE_FIELD_SIM, gl.RGBA16F, gl.LINEAR);
        this.dye = this.createPair(DYE_FIELD_DYE, DYE_FIELD_DYE, gl.RGBA16F, gl.LINEAR);
        this.curl = this.createTarget(DYE_FIELD_SIM, DYE_FIELD_SIM, gl.R16F, gl.NEAREST);
        this.divergence = this.createTarget(DYE_FIELD_SIM, DYE_FIELD_SIM, gl.R16F, gl.NEAREST);
        this.pressure = this.createPair(DYE_FIELD_SIM, DYE_FIELD_SIM, gl.R16F, gl.NEAREST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    createTarget(width, height, internal, filter) {
        const gl = this.gl;
        const texture = gl.createTexture();
        const framebuffer = gl.createFramebuffer();
        if (!texture || !framebuffer) {
            throw new Error('bslosh: could not create a dye-field render target');
        }
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, internal, width, height);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        // Completeness is checked once, here, never inside the frame: a driver that cannot render to a
        // half-float target reads as a message at mount instead of a silently black canvas.
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
            throw new Error(`bslosh: a ${width}×${height} dye-field target is incomplete (0x${status.toString(16)}); `
                + '?mode=water and ?preset=c4d_plume still work');
        }
        gl.viewport(0, 0, width, height);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        return { texture, framebuffer, width, height };
    }
    createPair(width, height, internal, filter) {
        const a = this.createTarget(width, height, internal, filter);
        const b = this.createTarget(width, height, internal, filter);
        const pair = {
            read: a,
            write: b,
            width,
            height,
            swap() {
                const previous = pair.read;
                pair.read = pair.write;
                pair.write = previous;
            },
        };
        return pair;
    }
    location(pass, name) {
        let cache = this.locations.get(pass.program);
        if (!cache) {
            cache = new Map();
            this.locations.set(pass.program, cache);
        }
        if (cache.has(name)) {
            return cache.get(name) ?? null;
        }
        const location = this.gl.getUniformLocation(pass.program, name);
        cache.set(name, location);
        return location;
    }
    u1f(pass, name, value) {
        const location = this.location(pass, name);
        if (location) {
            this.gl.uniform1f(location, value);
        }
    }
    u1i(pass, name, value) {
        const location = this.location(pass, name);
        if (location) {
            this.gl.uniform1i(location, value);
        }
    }
    u2f(pass, name, x, y) {
        const location = this.location(pass, name);
        if (location) {
            this.gl.uniform2f(location, x, y);
        }
    }
    u3f(pass, name, x, y, z) {
        const location = this.location(pass, name);
        if (location) {
            this.gl.uniform3f(location, x, y, z);
        }
    }
    /** The drawing-buffer aspect the splat Gaussians are corrected by (`width / height` in x). */
    aspect() {
        const width = Math.max(1, this.gl.drawingBufferWidth);
        const height = Math.max(1, this.gl.drawingBufferHeight);
        return width / height;
    }
    bindTarget(target) {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.framebuffer : null);
        gl.viewport(0, 0, target ? target.width : Math.max(1, gl.drawingBufferWidth), target ? target.height : Math.max(1, gl.drawingBufferHeight));
    }
    texture(unit, texture) {
        const gl = this.gl;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
    }
    /**
     * `splatVelocity(u, v, dx, dy)`: an additive Gaussian of `(dx, dy)` in the velocity write target,
     * `radius 0.004`, `blendFunc(ONE, ONE)`. UV coordinates, y up, aspect corrected in x.
     */
    splatVelocity(u, v, dx, dy) {
        if (this.disposed) {
            return;
        }
        const gl = this.gl;
        gl.useProgram(this.splatPass.program);
        gl.bindVertexArray(this.vao);
        this.bindTarget(this.velocity.write);
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE);
        this.u3f(this.splatPass, 'uColor', dx, dy, 0);
        this.u2f(this.splatPass, 'uPoint', u, v);
        this.u2f(this.splatPass, 'uAspect', this.aspect(), 1);
        this.u1f(this.splatPass, 'uRadius', DYE_FIELD_VELOCITY_SPLAT_RADIUS);
        this.u1f(this.splatPass, 'uScale', 1);
        // An FBO pass, not a canvas draw: the sink counts only the composite.
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disable(gl.BLEND);
        this.velocity.swap();
    }
    /** `splatDye(u, v, colour, radius)`: adds the Gaussian colour into the dye write target. */
    splatDye(u, v, colour, radius) {
        if (this.disposed) {
            return;
        }
        const gl = this.gl;
        gl.useProgram(this.splatDyePass.program);
        gl.bindVertexArray(this.vao);
        this.bindTarget(this.dye.write);
        gl.disable(gl.BLEND);
        this.texture(0, this.dye.read.texture);
        this.u1i(this.splatDyePass, 'uTarget', 0);
        this.u3f(this.splatDyePass, 'uColor', colour[0], colour[1], colour[2]);
        this.u2f(this.splatDyePass, 'uPoint', u, v);
        this.u2f(this.splatDyePass, 'uAspect', this.aspect(), 1);
        this.u1f(this.splatDyePass, 'uRadius', radius);
        this.u1f(this.splatDyePass, 'uScale', 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        this.dye.swap();
    }
    /**
     * The boot seed: a `7 × 5` grid of dye splats, `x = 0.1 + gx * 0.13`, `y = 0.12 + gy * 0.19`,
     * `radius 0.05`, palette index `(gy * 7 + gx + gx * 3) % 8`, so the first screen is full of
     * colour and the rows overlap heavily.
     */
    seed() {
        const slots = DYE_FIELD_PALETTE.length;
        for (let gy = 0; gy < DYE_FIELD_SEED_ROWS; gy += 1) {
            for (let gx = 0; gx < DYE_FIELD_SEED_COLUMNS; gx += 1) {
                const u = DYE_FIELD_SEED_X0 + gx * DYE_FIELD_SEED_DX;
                const v = DYE_FIELD_SEED_Y0 + gy * DYE_FIELD_SEED_DY;
                const index = (gy * DYE_FIELD_SEED_COLUMNS + gx + gx * 3) % slots;
                const colour = DYE_FIELD_PALETTE[index];
                const gain = DYE_FIELD_SEED_GAIN;
                this.splatDye(u, v, [colour[0] * gain, colour[1] * gain, colour[2] * gain], DYE_FIELD_SEED_RADIUS);
            }
        }
    }
    /**
     * One frame: advect velocity, curl, vorticity confinement, divergence, `20` Jacobi pressure
     * iterations, subtract the gradient, advect dye, then the one canvas composite. The canvas draw
     * is the only call the sink sees.
     */
    draw() {
        if (this.disposed) {
            return;
        }
        const gl = this.gl;
        const sim = DYE_FIELD_SIM;
        const texel = 1 / sim;
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        gl.depthMask(false);
        gl.bindVertexArray(this.vao);
        // --- advect velocity ---
        gl.useProgram(this.advectPass.program);
        this.bindTarget(this.velocity.write);
        this.texture(0, this.velocity.read.texture);
        this.texture(1, this.velocity.read.texture);
        this.u1i(this.advectPass, 'uSrc', 0);
        this.u1i(this.advectPass, 'uVel', 1);
        this.u1f(this.advectPass, 'uDt', DYE_FIELD_DT);
        this.u1f(this.advectPass, 'uDiss', DYE_FIELD_VELOCITY_DISSIPATION);
        this.u1f(this.advectPass, 'uScale', 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        this.velocity.swap();
        // --- curl ---
        gl.useProgram(this.curlPass.program);
        this.bindTarget(this.curl);
        this.texture(0, this.velocity.read.texture);
        this.u1i(this.curlPass, 'uVel', 0);
        this.u2f(this.curlPass, 'uTexel', texel, texel);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        // --- vorticity confinement ---
        gl.useProgram(this.vorticityPass.program);
        this.bindTarget(this.velocity.write);
        this.texture(0, this.velocity.read.texture);
        this.texture(1, this.curl.texture);
        this.u1i(this.vorticityPass, 'uVel', 0);
        this.u1i(this.vorticityPass, 'uCurl', 1);
        this.u2f(this.vorticityPass, 'uTexel', texel, texel);
        this.u1f(this.vorticityPass, 'uDt', DYE_FIELD_DT);
        this.u1f(this.vorticityPass, 'uCurlStrength', DYE_FIELD_CURL_STRENGTH);
        this.u1f(this.vorticityPass, 'uClamp', DYE_FIELD_VELOCITY_CLAMP);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        this.velocity.swap();
        // --- divergence, then the Jacobi pressure solve ---
        gl.useProgram(this.divergencePass.program);
        this.bindTarget(this.divergence);
        this.texture(0, this.velocity.read.texture);
        this.u1i(this.divergencePass, 'uVel', 0);
        this.u2f(this.divergencePass, 'uTexel', texel, texel);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.useProgram(this.pressurePass.program);
        this.u1i(this.pressurePass, 'uPressure', 0);
        this.u1i(this.pressurePass, 'uDivergence', 1);
        this.u2f(this.pressurePass, 'uTexel', texel, texel);
        for (let i = 0; i < DYE_FIELD_PRESSURE_ITERATIONS; i += 1) {
            this.bindTarget(this.pressure.write);
            this.texture(0, this.pressure.read.texture);
            this.texture(1, this.divergence.texture);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            this.pressure.swap();
        }
        // --- subtract the pressure gradient ---
        gl.useProgram(this.gradientPass.program);
        this.bindTarget(this.velocity.write);
        this.texture(0, this.pressure.read.texture);
        this.texture(1, this.velocity.read.texture);
        this.u1i(this.gradientPass, 'uPressure', 0);
        this.u1i(this.gradientPass, 'uVel', 1);
        this.u2f(this.gradientPass, 'uTexel', texel, texel);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        this.velocity.swap();
        // --- advect the dye by the projected velocity ---
        gl.useProgram(this.advectPass.program);
        this.bindTarget(this.dye.write);
        this.texture(0, this.dye.read.texture);
        this.texture(1, this.velocity.read.texture);
        this.u1i(this.advectPass, 'uSrc', 0);
        this.u1i(this.advectPass, 'uVel', 1);
        this.u1f(this.advectPass, 'uDt', DYE_FIELD_DT);
        this.u1f(this.advectPass, 'uDiss', DYE_FIELD_DYE_DISSIPATION);
        this.u1f(this.advectPass, 'uScale', 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        this.dye.swap();
        // --- the one canvas draw ---
        const width = Math.max(1, gl.drawingBufferWidth);
        const height = Math.max(1, gl.drawingBufferHeight);
        this.sink.beginFrame();
        this.bindTarget(null);
        gl.viewport(0, 0, width, height);
        gl.useProgram(this.renderPass.program);
        this.texture(0, this.dye.read.texture);
        this.u1i(this.renderPass, 'uDye', 0);
        this.sink.drawArrays(gl.TRIANGLES, 0, 3);
        this.sink.endFrame();
    }
    dispose() {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        const gl = this.gl;
        for (const target of [
            this.velocity.read,
            this.velocity.write,
            this.dye.read,
            this.dye.write,
            this.curl,
            this.divergence,
            this.pressure.read,
            this.pressure.write,
        ]) {
            gl.deleteFramebuffer(target.framebuffer);
            gl.deleteTexture(target.texture);
        }
        gl.deleteVertexArray(this.vao);
        for (const pass of [
            this.advectPass,
            this.curlPass,
            this.vorticityPass,
            this.divergencePass,
            this.pressurePass,
            this.gradientPass,
            this.splatPass,
            this.splatDyePass,
            this.renderPass,
        ]) {
            gl.deleteProgram(pass.program);
        }
        this.locations.clear();
    }
}
const SCROLL_DEBOUNCE_MS = 120;
const MOBILE_BUDGET_MS = 14;
const DESKTOP_BUDGET_MS = 16.8;
const RESOLUTION_STEPS = [1, 0.75, 0.5];
/**
 * RAF driver: 120 ms scroll debounce, `visibilitychange` pause, scrolled-out pause, a rolling
 * 30-frame budget that steps resolution `1.0 -> 0.75 -> 0.5` and never back up, and
 * `webglcontextlost` / `webglcontextrestored` recovery. `prefers-reduced-motion` is handled by the
 * host, which draws one static frame and never starts this loop.
 */
export function startLoop(canvas, target, options = {}) {
    const sampleWindow = options.sampleWindow ?? 30;
    const budget = options.mobile ? MOBILE_BUDGET_MS : DESKTOP_BUDGET_MS;
    const samples = [];
    let frameCount = 0;
    let stopped = false;
    let lost = false;
    let scrolled = false;
    let stepIndex = 0;
    let handle = 0;
    let last = performance.now();
    let debounce;
    const visible = () => {
        if (document.visibilityState === 'hidden' || scrolled) {
            return false;
        }
        const rect = canvas.getBoundingClientRect();
        const viewport = window.innerHeight || 0;
        return rect.bottom > 0 && rect.top < viewport;
    };
    const measure = (elapsed) => {
        samples.push(elapsed);
        if (samples.length < sampleWindow) {
            return;
        }
        let total = 0;
        for (const value of samples) {
            total += value;
        }
        const average = total / samples.length;
        samples.length = 0;
        if (average <= budget) {
            return;
        }
        const nextIndex = Math.min(stepIndex + 1, RESOLUTION_STEPS.length - 1);
        if (nextIndex > stepIndex) {
            stepIndex = nextIndex;
            target.setResolutionScale(RESOLUTION_STEPS[stepIndex]);
        }
    };
    const schedule = () => {
        if (!stopped && !lost) {
            cancelAnimationFrame(handle);
            handle = requestAnimationFrame(tick);
        }
    };
    const tick = (now) => {
        if (stopped || lost) {
            return;
        }
        handle = requestAnimationFrame(tick);
        if (!visible()) {
            last = now;
            return;
        }
        const elapsed = now - last;
        last = now;
        if (elapsed > 0 && elapsed < 250) {
            measure(elapsed);
        }
        frameCount += 1;
        target.frame(Math.min(Math.max(elapsed / 1000, 1 / 240), 1 / 30));
    };
    const onScroll = () => {
        scrolled = true;
        if (debounce !== undefined) {
            clearTimeout(debounce);
        }
        debounce = setTimeout(() => {
            scrolled = false;
            last = performance.now();
        }, SCROLL_DEBOUNCE_MS);
    };
    const onVisibility = () => {
        last = performance.now();
    };
    const onLost = (event) => {
        event.preventDefault();
        lost = true;
        cancelAnimationFrame(handle);
    };
    const onRestored = () => {
        lost = false;
        target.rebuild();
        last = performance.now();
        schedule();
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    canvas.addEventListener('webglcontextlost', onLost, false);
    canvas.addEventListener('webglcontextrestored', onRestored, false);
    schedule();
    return {
        stop() {
            stopped = true;
            cancelAnimationFrame(handle);
            if (debounce !== undefined) {
                clearTimeout(debounce);
            }
            window.removeEventListener('scroll', onScroll);
            document.removeEventListener('visibilitychange', onVisibility);
            canvas.removeEventListener('webglcontextlost', onLost, false);
            canvas.removeEventListener('webglcontextrestored', onRestored, false);
        },
        frames() {
            return frameCount;
        },
    };
}
