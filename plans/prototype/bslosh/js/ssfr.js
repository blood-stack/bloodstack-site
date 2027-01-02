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
import { BLOOM_FRAGMENT, COMPOSITE_FRAGMENT, DEPTH_FRAGMENT, DYE_FRAGMENT, DYE_VERTEX, FILTER_FRAGMENT, FULLSCREEN_VERTEX, SPLAT_VERTEX, THICKNESS_FRAGMENT, WATER_FRAGMENT, WATER_VERTEX, } from './shaders.js';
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
 * Dye mode (card `dye-renderer`, docs/render-spec.md "Dye mode")
 *
 * The whole canvas is one top-down pond of eight immiscible dyed liquids. The wasm pond is the same
 * `bslosh_pond_reset` / `bslosh_pond_step` arena as water mode at 96×96 cells; the mesh spans the
 * canvas rectangle (`x ∈ [-aspect, aspect]`, `z ∈ [-1, 1]`) and `gl_Position` maps world `x/z`
 * straight to clip space, so there is no camera and no horizon. One `drawElements` paints it all.
 *
 * The core takes one pitch for both axes, so the page passes `dyeSpacing(aspect)` — the finer of
 * the two world pitches — which keeps `c * dt / spacing` under the §6.6 `0.45` bound in portrait
 * and landscape alike.
 * ----------------------------------------------------------------------------------------------- */
/** Dye pond cells per side: `96 × 96 = 9,216` cells, `3 * cells` f32 per arena block. */
export const DYE_CELLS = 96;
/** Cell pitch in `z`; the pond spans `z ∈ [-1, 1]` over `95` gaps. */
export const DYE_Z_SPACING = 2 / (DYE_CELLS - 1);
/** `c * dt / spacing` at the finest pitch: `0.1583` in landscape, `0.343` at a 390×844 phone. */
export const DYE_CFL = POND_WAVE_C * POND_STEP_DT / DYE_Z_SPACING;
/** Surface height gain; a `0.03` ripple reads as `0.0096` world units. */
export const DYE_HEIGHT_SCALE = 0.32;
/** The fixed view point above the pool, for Fresnel and the specular. */
export const DYE_EYE = [0, 2.2, 0];
/** Every liquid's radius, in world units. */
export const DYE_BLOB_RADIUS = 0.46;
/** Initial ring radius of the eight liquids around the pool centre, in world `z` units. */
export const DYE_BLOB_RING = 0.62;
/** Soft repulsion and stir falloff radius, in world units; a tap parts the whole pool. */
export const DYE_STIR_RADIUS = 2.0;
/** Velocity kept per frame (`v *= 0.94`). */
const DYE_DECAY = 0.94;
/**
 * The card's eight immiscible liquids, in display space: navy, teal, emerald, amber, crimson,
 * magenta, violet, cream. Written straight to the fragment output, so no tone map touches them.
 */
export const DYE_COLORS = [
    [0.10, 0.22, 0.55],
    [0.04, 0.56, 0.55],
    [0.06, 0.72, 0.50],
    [0.97, 0.62, 0.04],
    [0.90, 0.10, 0.29],
    [0.85, 0.28, 0.94],
    [0.47, 0.22, 0.94],
    [0.99, 0.89, 0.62],
];
/** World pitch along `x`: `(2 * aspect) / (cells - 1)`, the card's aspect-fitted spacing. */
export function dyeXSpacing(aspect) {
    const safe = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
    return (2 * safe) / (DYE_CELLS - 1);
}
/**
 * The one pitch handed to `bslosh_pond_step`: the finer of the two world pitches, so the CFL
 * number the core checks covers both axes.
 */
export function dyeSpacing(aspect) {
    return Math.min(DYE_Z_SPACING, dyeXSpacing(aspect));
}
/**
 * The eight liquids. They start on a ring around the centre, overlap freely (`min = (r_a + r_b) *
 * 0.35`, a weak core so the edges never collapse onto each other while the bodies interpenetrate
 * and the fragment mixes them), bounce off the pond edges and are stirred by the same pointer
 * events that splash the surface: a tap pushes radially, a drag pushes along the drag direction.
 */
export class DyePool {
    liquids;
    halfX;
    halfZ = 1;
    constructor(aspect = 1.6) {
        this.halfX = Math.max(0.05, Number.isFinite(aspect) && aspect > 0 ? aspect : 1);
        const count = DYE_COLORS.length;
        this.liquids = DYE_COLORS.map((color, index) => {
            const angle = (index / count) * Math.PI * 2;
            return {
                x: Math.cos(angle) * DYE_BLOB_RING * this.halfX,
                z: Math.sin(angle) * DYE_BLOB_RING,
                vx: 0,
                vz: 0,
                r: DYE_BLOB_RADIUS,
                color,
            };
        });
    }
    /** The live liquids; the renderer reads them, nothing else should write them. */
    get blobs() {
        return this.liquids;
    }
    /** Current pond extents: `x ∈ [-halfX, halfX]`, `z ∈ [-halfZ, halfZ]`, in world units. */
    setBounds(halfX, halfZ) {
        if (Number.isFinite(halfX) && halfX > 0) {
            this.halfX = halfX;
        }
        if (Number.isFinite(halfZ) && halfZ > 0) {
            this.halfZ = halfZ;
        }
    }
    /**
     * One push at a world point. A tap passes `dirX = dirZ = 0` and `push = 1.6` (radial); a drag
     * passes its world segment scaled by `60` and `push = 0.35`, so the liquids follow the finger.
     */
    stir(x, z, dirX, dirZ, push, dt) {
        const step = timeStep(dt);
        for (const blob of this.liquids) {
            const dx = blob.x - x;
            const dz = blob.z - z;
            const distance = Math.hypot(dx, dz);
            const fall = Math.max(0, 1 - distance / DYE_STIR_RADIUS);
            if (!(fall > 0)) {
                continue;
            }
            const ux = distance > 1e-6 ? dx / distance : 0;
            const uz = distance > 1e-6 ? dz / distance : 0;
            blob.vx += (dirX * 0.9 + ux * push) * fall * step * 30;
            blob.vz += (dirZ * 0.9 + uz * push) * fall * step * 30;
        }
    }
    /** `x += vx * dt`, `v *= 0.94`, a half-speed bounce at the pond edges, then pairwise separation. */
    step(dt) {
        const step = timeStep(dt);
        const halfX = this.halfX;
        const halfZ = this.halfZ;
        for (const blob of this.liquids) {
            blob.x += blob.vx * step;
            blob.z += blob.vz * step;
            blob.vx *= DYE_DECAY;
            blob.vz *= DYE_DECAY;
            // The centre bounces at the pond rectangle, so a rim liquid hangs half over the edge. The
            // inset form (`half - r`) cannot hold eight liquids at `min = (ra + rb) * 0.9` (the centre
            // rectangle is 2.28 × 1.08 and eight of them need 2.48 × 0.83), so the pool would be jammed:
            // the liquids would stop overlapping but could never respond to a tap. The full rectangle
            // holds them with slack, and the measured settled state has zero overlap.
            const limitX = Math.max(0, halfX);
            const limitZ = Math.max(0, halfZ);
            if (blob.x < -limitX) {
                blob.x = -limitX;
                blob.vx = Math.abs(blob.vx) * 0.5;
            }
            else if (blob.x > limitX) {
                blob.x = limitX;
                blob.vx = -Math.abs(blob.vx) * 0.5;
            }
            if (blob.z < -limitZ) {
                blob.z = -limitZ;
                blob.vz = Math.abs(blob.vz) * 0.5;
            }
            else if (blob.z > limitZ) {
                blob.z = limitZ;
                blob.vz = -Math.abs(blob.vz) * 0.5;
            }
        }
        // Soft core repulsion: a pair closer than `(r_a + r_b) * 0.35` is pushed apart half each. The
        // radius sum is `0.92`, so `0.322` leaves the two bodies deeply interpenetrating: wide mixed
        // zones for the shader's top-3 blend, and no packing jam that would freeze a tap.
        for (let i = 0; i < this.liquids.length; i += 1) {
            for (let j = i + 1; j < this.liquids.length; j += 1) {
                const a = this.liquids[i];
                const b = this.liquids[j];
                const dx = b.x - a.x;
                const dz = b.z - a.z;
                const distance = Math.hypot(dx, dz);
                const min = (a.r + b.r) * 0.35;
                if (distance < min && distance > 1e-6) {
                    const push = (min - distance) * 0.5;
                    const ux = dx / distance;
                    const uz = dz / distance;
                    a.x -= ux * push;
                    a.z -= uz * push;
                    b.x += ux * push;
                    b.z += uz * push;
                }
            }
        }
    }
    /** Copies the eight positions for `bslosh.dyeBlobs()`; a caller can read but never move them. */
    snapshot() {
        return this.liquids.map((blob) => ({ x: blob.x, z: blob.z, r: blob.r, color: blob.color }));
    }
}
/** Clamp a frame delta into the range the sim was calibrated at (`1/240 .. 1/20`). */
function timeStep(dt) {
    if (!Number.isFinite(dt) || dt <= 0) {
        return 1 / 60;
    }
    return Math.min(1 / 20, Math.max(1 / 240, dt));
}
/**
 * One heightfield mesh over the whole canvas, drawn once. `x,z` follow the canvas aspect (so the
 * mesh exactly fills the rectangle), `y` is the stepped pond height, and the normal is the height
 * gradient. Everything is rewritten into one persistent interleaved array and uploaded with one
 * `bufferSubData` per frame.
 */
export class DyeRenderer {
    gl;
    sink;
    cells;
    program;
    vertexBuffer;
    indexBuffer;
    vao;
    vertices;
    indexCount;
    blobData = new Float32Array(DYE_COLORS.length * 3);
    colData = new Float32Array(DYE_COLORS.length * 3);
    locations = new Map();
    halfX = 1;
    halfZ = 1;
    scale = 1;
    disposed = false;
    constructor(gl, sink, cells = DYE_CELLS) {
        this.gl = gl;
        this.sink = sink;
        this.cells = Math.max(2, Math.round(cells));
        const { program } = link(gl, DYE_VERTEX, DYE_FRAGMENT, 'dye');
        this.program = program;
        const side = this.cells;
        this.vertices = new Float32Array(side * side * 6);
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
            throw new Error('bslosh: could not create the dye mesh buffers');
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
    resolutionScale() {
        return this.scale;
    }
    setResolutionScale(scale) {
        this.scale = Math.min(1, Math.max(0.5, scale));
    }
    /** World half extents of the canvas rectangle; the pond fills it exactly. */
    setExtent(halfX, halfZ) {
        if (Number.isFinite(halfX) && halfX > 0) {
            this.halfX = halfX;
        }
        if (Number.isFinite(halfZ) && halfZ > 0) {
            this.halfZ = halfZ;
        }
    }
    /**
     * Rewrites `x,z` to fill the rectangle, `y = h * 0.32` and the height-gradient normal, then
     * uploads the whole interleaved array once. The slope is clamped to 45°, like water mode.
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
        const k = DYE_HEIGHT_SCALE;
        const halfX = this.halfX;
        const halfZ = this.halfZ;
        const pitchX = (2 * halfX) / (side - 1);
        const pitchZ = (2 * halfZ) / (side - 1);
        for (let iz = 0; iz < side; iz += 1) {
            for (let ix = 0; ix < side; ix += 1) {
                const cell = iz * side + ix;
                const slot = cell * 6;
                const h = heights[cell];
                const hLeft = ix > 0 ? heights[cell - 1] : h;
                const hRight = ix + 1 < side ? heights[cell + 1] : h;
                const hUp = iz > 0 ? heights[cell - side] : h;
                const hDown = iz + 1 < side ? heights[cell + side] : h;
                const stepX = ix > 0 && ix + 1 < side ? 2 * pitchX : pitchX;
                const stepZ = iz > 0 && iz + 1 < side ? 2 * pitchZ : pitchZ;
                let slopeX = (k * (hRight - hLeft)) / stepX;
                let slopeZ = (k * (hDown - hUp)) / stepZ;
                const slope = Math.hypot(slopeX, slopeZ);
                if (slope > 1) {
                    slopeX /= slope;
                    slopeZ /= slope;
                }
                const normalLength = Math.hypot(slopeX, 1, slopeZ);
                vertices[slot] = ix * pitchX - halfX;
                vertices[slot + 1] = h * k;
                vertices[slot + 2] = iz * pitchZ - halfZ;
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
    u3v(name, data) {
        const location = this.location(name);
        if (location) {
            this.gl.uniform3fv(location, data);
        }
    }
    /** Packs the eight liquids into `uBlob` (x, z, r) and `uCol` (the fixed palette). */
    packBlobs(blobs) {
        const blobData = this.blobData;
        const colData = this.colData;
        const slots = DYE_COLORS.length;
        const count = Math.min(slots, blobs.length);
        for (let i = 0; i < slots; i += 1) {
            if (i < count) {
                const blob = blobs[i];
                blobData[i * 3] = blob.x;
                blobData[i * 3 + 1] = blob.z;
                blobData[i * 3 + 2] = blob.r;
                colData[i * 3] = blob.color[0];
                colData[i * 3 + 1] = blob.color[1];
                colData[i * 3 + 2] = blob.color[2];
            }
            else {
                // A short list never wins the nearest-blob search: far away, unit radius, black.
                blobData[i * 3] = -99;
                blobData[i * 3 + 1] = -99;
                blobData[i * 3 + 2] = 1;
                colData[i * 3] = 0;
                colData[i * 3 + 1] = 0;
                colData[i * 3 + 2] = 0;
            }
        }
    }
    /** One draw call: clear the canvas to the pool depth, then the whole dyed surface. */
    draw(blobs) {
        if (this.disposed) {
            return;
        }
        const gl = this.gl;
        const width = Math.max(1, gl.drawingBufferWidth);
        const height = Math.max(1, gl.drawingBufferHeight);
        this.sink.beginFrame();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, width, height);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        gl.depthMask(false);
        gl.clearColor(0.04, 0.06, 0.1, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(this.program);
        this.u1f('uHalfX', this.halfX);
        this.u1f('uHalfZ', this.halfZ);
        this.u3f('uEye', DYE_EYE);
        this.packBlobs(blobs);
        this.u3v('uBlob', this.blobData);
        this.u3v('uCol', this.colData);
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
