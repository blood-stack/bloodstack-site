/**
 * WebGL2 mount for a `bsloshcore` wasm module (plans/bslosh.md §6.3, docs/wasm-abi.md).
 *
 * `mount(canvas, options)` fetches `./bslosh.wasm`, winds the arena with exactly one
 * `memory.grow`, drives the §6.3 sequence per frame (`bslosh_step` -> optional `bslosh_project` ->
 * `bslosh_render` -> one `bufferSubData` -> six render passes) for the plume, the §6.6 pond
 * (`bslosh_pond_step` -> one mesh) for the clear-water view, or the `web/src/ssfr.ts` dye field
 * (an advected velocity/dye pair that draws once) for the default view, and exposes the structural
 * `drawCalls` counter the capture and the done-check read.
 *
 * The renderer itself lives in `web/src/ssfr.ts`; the GLSL in `web/src/shaders.ts`.
 */
import { DEFAULT_PALETTE, DYE_FIELD_DRAG_DYE_RADIUS, DYE_FIELD_PALETTE, DYE_FIELD_POINTER_DYE_GAIN, DYE_FIELD_POINTER_GAIN, DYE_FIELD_TAP_DYE_RADIUS, DyeFieldRenderer, POND_CELLS, POND_SPACING, POND_STEP_DT, SsfrRenderer, WaterRenderer, paletteNames, pondToWorld, startLoop, waterCameraRay, } from './ssfr.js';
const ABI_VERSION = 1;
const RENDER_STRIDE_FLOATS = 8;
const RENDER_STRIDE_BYTES = RENDER_STRIDE_FLOATS * 4;
const DEFAULT_COUNT = 864;
const MAX_COUNT = 2048;
const SEED = 12345;
const DPR_CAP = 1.75;
/** A tap is one splash: `radius 0.1`. The card asks `0.006`, but this core turns any splash into a
 * ring ~8× its strength (`docs/render-spec.md`, "Level and wake"), so `0.006` measures a `0.049` peak
 * at 400 ms, outside the card's own `[0.003, 0.02]` band; `0.0018` measures `0.015` inside it, with
 * headroom for the frame count the 400 ms sample lands on. */
const TAP_RADIUS = 0.1;
const TAP_STRENGTH = 0.0018;
/** A drag splashes `radius 0.06`. `0.0084` accumulated along a 3.2-unit stroke and measured `1.75`
 * (a wall across a ±1 pond); `0.0045` keeps one splash a small ring, and `DRAG_PEAK_CAP` with the
 * headroom taper stops the committed wave from piling up (measured `0.24` for the same stroke). */
const DRAG_RADIUS = 0.06;
const DRAG_STRENGTH = 0.0045;
/** The drag's live cap: above it a stroke opens no splash at all, and below it the splash strength
 * fades linearly to zero as the peak arrives (`strength * (1 - peak / cap)`). The fade is what
 * keeps the stroke continuous and stops the wave already committed from carrying it past the cap:
 * measured on the core, `0.0045` with a `0.22` hard skip alone still peaked `0.65`, because the
 * splashes sent while the gate was open amplify about `0.3 s` later, and a `0.14` cap measured
 * `0.30` on a slower run. `0.11` leaves room under the product limit of `0.30`. A tap is never
 * limited. */
const DRAG_PEAK_CAP = 0.11;
/** Consecutive drag splashes sit no further apart than this many world units (`0.02`). */
const DRAG_SPACING_WORLD = 0.02;
/** Ceiling on the splashes one pointer event may send, so a flick cannot flood the pond. */
const DRAG_MAX_SPLASHES = 8;
/** Presets that stand on the floor AABB: `hand_sandbox` and `pour_stream` (§6.7). */
const FLOOR_PRESETS = new Set([1, 2]);
/** The 18 §6.3 params, in the order `bslosh_apply_preset` writes them. */
const PARAM_NAMES = [
    'count', 'h', 'rho0', 'k', 'k_near', 'sigma', 'beta', 'xsph', 'spray_frac',
    'max_disp', 'max_speed', 'gravity_y', 'spine_ax', 'spine_ay', 'spine_bx',
    'spine_by', 'flank_ax', 'flank_ay',
];
/** Clamp one live param write so the engine never traps on a bar value. */
function clampParam(name, value, live) {
    const index = PARAM_NAMES.indexOf(name);
    if (index < 0) {
        return { ok: false, reason: `unknown param "${name}"` };
    }
    if (!Number.isFinite(value)) {
        return { ok: false, reason: `${name} must be finite` };
    }
    switch (name) {
        case 'count':
            return value >= 1 && value <= live
                ? { ok: true, value: Math.round(value) }
                : { ok: false, reason: `count must be 1..${live}` };
        case 'h':
        case 'rho0':
        case 'max_disp':
        case 'max_speed':
            return value > 0 ? { ok: true, value } : { ok: false, reason: `${name} must be > 0` };
        case 'spray_frac':
            return value >= 0 && value <= 1 ? { ok: true, value } : { ok: false, reason: 'spray_frac must be 0..1' };
        case 'k':
        case 'k_near':
        case 'sigma':
        case 'beta':
        case 'xsph':
            return value >= 0 ? { ok: true, value } : { ok: false, reason: `${name} must be >= 0` };
        default:
            return { ok: true, value };
    }
}
const u32 = (value) => value >>> 0;
function queryInt(search, name, fallback) {
    const raw = search.get(name);
    if (raw === null) {
        return fallback;
    }
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) ? value : fallback;
}
/**
 * The advected dye field is the default view. `?mode=water` keeps the clear tiled pond, `?mode=plume`
 * (or any `?preset=…`, numeric or named) keeps the six-pass SSFR plume exactly as it shipped, and
 * an explicit `options.mode` / `options.preset` chooses the same ways.
 */
function resolveMode(options, search) {
    if (options.mode !== undefined) {
        return options.mode;
    }
    if (options.preset !== undefined) {
        return 'plume';
    }
    const requested = search.get('mode');
    if (requested === 'plume') {
        return 'plume';
    }
    if (requested === 'water') {
        return 'water';
    }
    if (requested === 'dye') {
        return 'dye';
    }
    return search.has('preset') ? 'plume' : 'dye';
}
function resolveOptions(options) {
    let search;
    try {
        search = new URLSearchParams(window.location.search);
    }
    catch {
        search = new URLSearchParams();
    }
    const mode = resolveMode(options, search);
    const preset = Math.max(0, Math.min(3, options.preset ?? queryInt(search, 'preset', 0)));
    const count = Math.max(1, Math.min(MAX_COUNT, options.count ?? queryInt(search, 'count', DEFAULT_COUNT)));
    const requested = options.palette ?? search.get('palette') ?? DEFAULT_PALETTE;
    const palette = paletteNames().includes(requested) ? requested : DEFAULT_PALETTE;
    const packed = options.packed ?? search.get('packed') === '1';
    return { preset, count, palette, quietLeft: options.quietLeft, bloom: options.bloom, packed, mode };
}
/** Structural counter: only draws made between `beginFrame` and `endFrame` are counted. */
function createSink(gl) {
    let frameCalls = 0;
    let lastFrame = 0;
    let open = false;
    const sink = {
        beginFrame() {
            frameCalls = 0;
            open = true;
        },
        endFrame() {
            lastFrame = frameCalls;
            open = false;
        },
        drawArrays(mode, first, count) {
            if (open) {
                frameCalls += 1;
            }
            gl.drawArrays(mode, first, count);
        },
        drawArraysInstanced(mode, first, count, instances) {
            if (open) {
                frameCalls += 1;
            }
            gl.drawArraysInstanced(mode, first, count, instances);
        },
        drawElements(mode, count, type, offset) {
            if (open) {
                frameCalls += 1;
            }
            gl.drawElements(mode, count, type, offset);
        },
    };
    return { sink, count: () => lastFrame };
}
/**
 * Winds the §6.6 pond arena: two `3 * cells` f32 blocks in one `memory.grow`, so
 * `bslosh_pond_step` can write the next surface while it reads the current one and the host
 * swaps pointers each frame. `h` is the first `cells` floats of the block (`POND_H = 0`).
 */
function windPond(exports, side, spacing) {
    const reset = exports.bslosh_pond_reset;
    const step = exports.bslosh_pond_step;
    if (typeof reset !== 'function' || typeof step !== 'function') {
        throw new Error('bslosh: this module exports no pond arena (bslosh_pond_reset / bslosh_pond_step); run "node scripts/build.mjs"');
    }
    const memory = exports.memory;
    // §6.3 pond exports take the *total* cell count; the wave reads `sqrt_cells(cells)` columns.
    const cells = side * side;
    const len = 3 * cells;
    const base = memory.buffer.byteLength;
    const pages = Math.ceil((len * 2 * 4) / 65536);
    memory.grow(pages);
    const first = new Float32Array(memory.buffer, base, len);
    const second = new Float32Array(memory.buffer, base + len * 4, len);
    const arena = {
        cells,
        side,
        spacing,
        len,
        blocks: [first, second],
        ptrs: [base, base + len * 4],
        heights: [first.subarray(0, cells), second.subarray(0, cells)],
        index: 0,
    };
    reset(arena.ptrs[0], len, cells, spacing);
    return arena;
}
/** Biggest `|h|` and where it is, in the `[-1, 1]` pond domain `bslosh_pond_splash` takes. */
function peakOf(arena) {
    const heights = arena.heights[arena.index];
    let max = 0;
    let bestX = 0;
    let bestZ = 0;
    for (let i = 0; i < heights.length; i += 1) {
        const magnitude = Math.abs(heights[i]);
        if (magnitude > max) {
            max = magnitude;
            bestX = i % arena.side;
            bestZ = Math.floor(i / arena.side);
        }
    }
    return {
        max,
        x: ((bestX + 0.5) / arena.side) * 2 - 1,
        z: ((bestZ + 0.5) / arena.side) * 2 - 1,
    };
}
/** Mean `h` over the live pond: the level a splash must return, read-only. */
function levelOf(arena) {
    const heights = arena.heights[arena.index];
    let sum = 0;
    for (let i = 0; i < heights.length; i += 1) {
        sum += heights[i];
    }
    return sum / heights.length;
}
/** Bilinear `h` at a pond coordinate `(x, z)` in `[-1, 1]`, so a capture can sample the wake. */
function heightAt(arena, x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
        return 0;
    }
    const heights = arena.heights[arena.index];
    const cols = arena.side;
    const clampIndex = (v) => Math.min(cols - 1, Math.max(0, v));
    const cx = clampIndex(((x + 1) * 0.5) * cols - 0.5);
    const cz = clampIndex(((z + 1) * 0.5) * cols - 0.5);
    const x0 = Math.floor(cx);
    const z0 = Math.floor(cz);
    const x1 = Math.min(cols - 1, x0 + 1);
    const z1 = Math.min(cols - 1, z0 + 1);
    const fx = cx - x0;
    const fz = cz - z0;
    const h00 = heights[z0 * cols + x0];
    const h10 = heights[z0 * cols + x1];
    const h01 = heights[z1 * cols + x0];
    const h11 = heights[z1 * cols + x1];
    return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}
/**
 * Wraps the §6.3 arena. One `memory.grow`, then every view is re-read from the grown
 * `memory.buffer`, offsets are 4-byte element offsets, and every `u32` result goes through `>>> 0`.
 */
function windArena(exports, n, preset) {
    const memory = exports.memory;
    const stateLen = u32(exports.bslosh_state_len(n));
    const cellsLen = u32(exports.bslosh_cells_len(n, preset));
    const paramsLen = u32(exports.bslosh_param_count());
    const viewLen = u32(exports.bslosh_stride()) / 4 * n;
    if (viewLen !== RENDER_STRIDE_FLOATS * n) {
        throw new Error(`bslosh: render view is ${viewLen} floats, expected ${RENDER_STRIDE_FLOATS * n}`);
    }
    if (stateLen === 0 || cellsLen === 0 || paramsLen === 0) {
        throw new Error('bslosh: the module reported an empty arena');
    }
    const base = memory.buffer.byteLength;
    const offsets = {
        state: 0,
        scratch: 0,
        cells: 0,
        params: 0,
        view: 0,
    };
    offsets.scratch = offsets.state + stateLen * 4;
    offsets.cells = offsets.scratch + stateLen * 4;
    offsets.params = offsets.cells + cellsLen * 4;
    offsets.view = offsets.params + paramsLen * 4;
    const needBytes = stateLen * 2 * 4 + cellsLen * 4 + paramsLen * 4 + viewLen * 4;
    const pages = Math.ceil(needBytes / 65536);
    memory.grow(pages);
    const state = new Float32Array(memory.buffer, base + offsets.state, stateLen);
    const scratch = new Float32Array(memory.buffer, base + offsets.scratch, stateLen);
    const cells = new Uint32Array(memory.buffer, base + offsets.cells, cellsLen);
    const params = new Float32Array(memory.buffer, base + offsets.params, paramsLen);
    const view = new Float32Array(memory.buffer, base + offsets.view, viewLen);
    return {
        base,
        state,
        scratch,
        cells,
        params,
        view,
        statePtr: base + offsets.state,
        stateLen,
        scratchPtr: base + offsets.scratch,
        cellsPtr: base + offsets.cells,
        cellsLen,
        paramsPtr: base + offsets.params,
        paramsLen,
        viewPtr: base + offsets.view,
        viewLen,
    };
}
async function boot(canvas, options, stats) {
    const host = resolveOptions(options);
    let response;
    try {
        response = await fetch('./bslosh.wasm');
    }
    catch (error) {
        throw new Error(`bslosh: could not fetch ./bslosh.wasm (${error.message}); run "node scripts/build.mjs"`);
    }
    if (!response.ok) {
        throw new Error(`bslosh: ./bslosh.wasm answered ${response.status}; run "node scripts/build.mjs"`);
    }
    const bytes = await response.arrayBuffer();
    const module = await WebAssembly.instantiate(bytes, {});
    const exports = module.instance.exports;
    exports.__wasm_call_ctors?.();
    if (u32(exports.bslosh_version()) !== ABI_VERSION) {
        throw new Error(`bslosh: ABI revision ${u32(exports.bslosh_version())}, expected ${ABI_VERSION}`);
    }
    if (u32(exports.bslosh_stride()) !== RENDER_STRIDE_BYTES) {
        throw new Error(`bslosh: render stride ${u32(exports.bslosh_stride())}, expected ${RENDER_STRIDE_BYTES}`);
    }
    const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: false,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
    });
    if (!gl) {
        throw new Error('bslosh: WebGL2 is unavailable in this browser');
    }
    const { sink, count: drawCount } = createSink(gl);
    stats.lastDrawCalls = drawCount;
    stats.mode = host.mode;
    if (host.mode === 'plume') {
        startPlume(canvas, gl, exports, sink, stats, host);
        return;
    }
    if (host.mode === 'water') {
        startWater(canvas, gl, exports, sink, stats, host);
        return;
    }
    // The dye field is pure GL: it owns no wasm arena, so the pond is never wound and only one draw
    // reaches the canvas.
    startDyeField(canvas, gl, sink, stats);
}
/** DPR cap 1.75, then the dynamic resolution scale the loop may step down. */
function createResize(canvas, scale) {
    return () => {
        const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
        const factor = scale();
        const cssWidth = Math.max(1, Math.round(canvas.clientWidth || window.innerWidth));
        const cssHeight = Math.max(1, Math.round(canvas.clientHeight || window.innerHeight));
        const width = Math.max(1, Math.round(cssWidth * dpr * factor));
        const height = Math.max(1, Math.round(cssHeight * dpr * factor));
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
    };
}
/** Per-canvas teardown, so a context restore replaces listeners instead of stacking them. */
const modeTeardown = new WeakMap();
/**
 * The clear-water host: the 48×48 tiled pond behind `?mode=water`. It steps the wasm pond arena
 * once per frame, draws one mesh and owns the calibrated tap/drag splash path (tap `0.0018 / 0.1`,
 * drag `0.0045 / 0.06`, the headroom cap at `0.11`). The default dye field is its own host
 * (`startDyeField`) and the plume is `startPlume`; neither shares this arena.
 */
function startWater(canvas, gl, exports, sink, stats, host) {
    modeTeardown.get(canvas)?.();
    const pond = windPond(exports, POND_CELLS, POND_SPACING);
    const water = new WaterRenderer(gl, sink, POND_CELLS);
    const resize = createResize(canvas, () => water.resolutionScale());
    window.addEventListener('resize', resize);
    resize();
    water.uploadHeights(pond.heights[pond.index]);
    let splashes = 0;
    let lastSplash = null;
    const splashAvailable = () => typeof exports.bslosh_pond_splash === 'function';
    stats.splashCount = () => splashes;
    stats.splashAvailable = splashAvailable;
    stats.lastSplash = () => lastSplash;
    const runFrame = () => {
        resize();
        const current = pond.index;
        const next = current === 0 ? 1 : 0;
        // §6.6: `pond_step` writes the next surface (and carries `prev` with it) into `next`.
        exports.bslosh_pond_step(pond.ptrs[current], pond.len, pond.ptrs[next], pond.len, pond.cells, pond.spacing, POND_STEP_DT);
        pond.index = next;
        water.uploadHeights(pond.heights[pond.index]);
        water.draw();
        stats.frames += 1;
    };
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mobile = window.matchMedia('(pointer: coarse)').matches;
    /** One splash goes to the engine; a module without the export gets none (no JS height writes). */
    const splashAt = (point, radius, strength) => {
        // A pointer off the pond sends nothing: clamping would stack a fast drag's splashes on the rim.
        if (point === null || !point.inside) {
            return;
        }
        const x = Math.min(1, Math.max(-1, point.x));
        const z = Math.min(1, Math.max(-1, point.z));
        const sent = splashAvailable();
        lastSplash = { x, z, radius, strength, sent };
        if (!sent) {
            return;
        }
        exports.bslosh_pond_splash(pond.ptrs[pond.index], pond.len, pond.cells, pond.spacing, x, z, radius, strength);
        splashes += 1;
        if (reducedMotion) {
            runFrame();
        }
    };
    /**
     * The drag's per-splash strength at the live peak: full well below `DRAG_PEAK_CAP`, fading
     * linearly to zero as it arrives. The fade keeps the stroke continuous while the wave already
     * committed by earlier splashes cannot push the peak past the cap.
     */
    const dragStrengthNow = () => {
        const peak = peakOf(pond).max;
        if (!(peak < DRAG_PEAK_CAP)) {
            return 0;
        }
        return DRAG_STRENGTH * (1 - peak / DRAG_PEAK_CAP);
    };
    /**
     * A drag splashes along the segment from the pointer's last plane point to the current one,
     * spaced by `DRAG_SPACING_WORLD` world units and capped at `DRAG_MAX_SPLASHES`, so a fast flick
     * still trails one continuous wake instead of a dotted line. Above `DRAG_PEAK_CAP` the stroke
     * opens no splash (a long stroke would pile up a wall), and below it the splash strength fades
     * with the headroom; the next event resumes the stroke from the last plane point, because that
     * point was already recorded.
     */
    const dragTo = (pointerId, point) => {
        if (point === null || !point.inside) {
            lastPoints.set(pointerId, null);
            return;
        }
        const from = lastPoints.get(pointerId) ?? null;
        lastPoints.set(pointerId, point);
        if (from === null) {
            const strength = dragStrengthNow();
            if (strength > 0) {
                splashAt(point, DRAG_RADIUS, strength);
            }
            return;
        }
        const span = Math.hypot(pondToWorld(point.x - from.x), pondToWorld(point.z - from.z));
        if (!(span > 0)) {
            const strength = dragStrengthNow();
            if (strength > 0) {
                splashAt(point, DRAG_RADIUS, strength);
            }
            return;
        }
        const count = Math.min(DRAG_MAX_SPLASHES, Math.max(1, Math.ceil(span / DRAG_SPACING_WORLD)));
        for (let i = 1; i <= count; i += 1) {
            const strength = dragStrengthNow();
            if (!(strength > 0)) {
                break;
            }
            const t = i / count;
            splashAt({ x: from.x + (point.x - from.x) * t, z: from.z + (point.z - from.z) * t, inside: point.inside }, DRAG_RADIUS, strength);
        }
    };
    const pondAt = (clientX, clientY) => {
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
            return null;
        }
        const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
        const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
        const aspect = (canvas.clientWidth || rect.width) / (canvas.clientHeight || rect.height);
        return waterCameraRay(ndcX, ndcY, aspect);
    };
    stats.pointToPond = pondAt;
    stats.peak = () => peakOf(pond);
    stats.level = () => levelOf(pond);
    stats.height = (x, z) => heightAt(pond, x, z);
    // One splash stream per active pointer id: touch and mouse both drive the same path, so two
    // fingers splash two wakes. `lastPoints` holds the plane point each pointer reported last.
    const pointers = new Set();
    const lastPoints = new Map();
    const onDown = (event) => {
        if (pointers.has(event.pointerId)) {
            return;
        }
        pointers.add(event.pointerId);
        event.preventDefault();
        const point = pondAt(event.clientX, event.clientY);
        lastPoints.set(event.pointerId, point);
        splashAt(point, TAP_RADIUS, TAP_STRENGTH);
    };
    const onMove = (event) => {
        if (!pointers.has(event.pointerId)) {
            return;
        }
        // A mouse that released outside the window still reports moves; without a button it is up.
        if (event.pointerType === 'mouse' && event.buttons === 0) {
            pointers.delete(event.pointerId);
            lastPoints.delete(event.pointerId);
            return;
        }
        event.preventDefault();
        dragTo(event.pointerId, pondAt(event.clientX, event.clientY));
    };
    const onUp = (event) => {
        pointers.delete(event.pointerId);
        lastPoints.delete(event.pointerId);
    };
    const onContextMenu = (event) => {
        event.preventDefault();
    };
    canvas.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    canvas.addEventListener('contextmenu', onContextMenu);
    modeTeardown.set(canvas, () => {
        canvas.removeEventListener('pointerdown', onDown);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        canvas.removeEventListener('contextmenu', onContextMenu);
        window.removeEventListener('resize', resize);
        // The renderer's GL objects belong to the context that is being replaced; deleting them on the
        // restored context logs `INVALID_OPERATION: object does not belong to this context`, so the
        // dead renderer is left to the GC like the plume's.
    });
    stats.look = () => ({ ok: false, reason: 'the water mode exposes no plume look knobs' });
    // First frame before `ready` resolves, so a capture never races the loop.
    runFrame();
    if (!reducedMotion) {
        stats.handle = startLoop(canvas, {
            frame: runFrame,
            setResolutionScale: (scale) => {
                water.setResolutionScale(scale);
                resize();
            },
            rebuild: () => {
                // `webglcontextrestored` invalidates every GL object on the old context; `startWater`
                // stops this canvas's listeners and replaces them with a fresh renderer and arena.
                stats.handle?.stop();
                stats.handle = null;
                startWater(canvas, gl, exports, sink, stats, host);
            },
        }, { mobile });
    }
}
/**
 * The default host: the advected dye field (card `dye-field`). The renderer owns every texture and
 * pass; this function owns the canvas size, the pointer splats and the boot seed. One tap adds a
 * dye splat at `radius 0.02` and advances the palette; each move adds velocity `(dx * 26, dy * 26)`
 * (UV per second) and a `0.007` dye splat, so a stroke stretches and folds the colour already in
 * the field. One stream per pointer id, y up, aspect corrected by `width / height` in x.
 */
function startDyeField(canvas, gl, sink, stats) {
    modeTeardown.get(canvas)?.();
    // The field throws when the context has no half-float colour buffer; the message names the
    // views that still work, and `ready` rejects so the page shows it.
    const field = new DyeFieldRenderer(gl, canvas, sink);
    const resize = createResize(canvas, () => 1);
    window.addEventListener('resize', resize);
    resize();
    // The seed grid goes in after the first resize: the splats are aspect corrected, so the canvas
    // has to have its drawing-buffer size before they are placed.
    field.seed();
    const runFrame = () => {
        resize();
        field.draw();
        stats.frames += 1;
    };
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mobile = window.matchMedia('(pointer: coarse)').matches;
    /** Screen point to UV with y up, the space every splat takes; `null` on a zero-size canvas. */
    const uvAt = (clientX, clientY) => {
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
            return null;
        }
        return [(clientX - rect.left) / rect.width, 1 - (clientY - rect.top) / rect.height];
    };
    // The public hook keeps the pond's `[-1, 1]` shape: `x = 2u - 1`, `z = 2v - 1`.
    stats.pointToPond = (clientX, clientY) => {
        const uv = uvAt(clientX, clientY);
        if (uv === null) {
            return null;
        }
        return { x: uv[0] * 2 - 1, z: uv[1] * 2 - 1, inside: uv[0] >= 0 && uv[0] <= 1 && uv[1] >= 0 && uv[1] <= 1 };
    };
    let paletteIndex = 0;
    const pointers = new Map();
    const onDown = (event) => {
        if (pointers.has(event.pointerId)) {
            return;
        }
        event.preventDefault();
        const uv = uvAt(event.clientX, event.clientY);
        if (uv === null) {
            return;
        }
        const u = uv[0];
        const v = uv[1];
        const entry = DYE_FIELD_PALETTE[paletteIndex % DYE_FIELD_PALETTE.length];
        paletteIndex += 1;
        // The dye gain keeps a stroke's fifteen overlapping splats inside the display range.
        const gain = DYE_FIELD_POINTER_DYE_GAIN;
        const colour = [entry[0] * gain, entry[1] * gain, entry[2] * gain];
        pointers.set(event.pointerId, { u, v, colour });
        try {
            canvas.setPointerCapture(event.pointerId);
        }
        catch {
            // A capture can fail for an already-cancelled pointer; the window listeners still track it.
        }
        field.splatDye(u, v, colour, DYE_FIELD_TAP_DYE_RADIUS);
        if (reducedMotion) {
            runFrame();
        }
    };
    const onMove = (event) => {
        const pointer = pointers.get(event.pointerId);
        if (pointer === undefined) {
            return;
        }
        // A mouse that released outside the window still reports moves; without a button it is up.
        if (event.pointerType === 'mouse' && event.buttons === 0) {
            pointers.delete(event.pointerId);
            return;
        }
        event.preventDefault();
        const uv = uvAt(event.clientX, event.clientY);
        if (uv === null) {
            return;
        }
        const u = uv[0];
        const v = uv[1];
        const dx = u - pointer.u;
        const dy = v - pointer.v;
        field.splatVelocity(u, v, dx * DYE_FIELD_POINTER_GAIN, dy * DYE_FIELD_POINTER_GAIN);
        field.splatDye(u, v, pointer.colour, DYE_FIELD_DRAG_DYE_RADIUS);
        pointer.u = u;
        pointer.v = v;
        if (reducedMotion) {
            runFrame();
        }
    };
    const onUp = (event) => {
        pointers.delete(event.pointerId);
    };
    const onContextMenu = (event) => {
        event.preventDefault();
    };
    canvas.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    canvas.addEventListener('contextmenu', onContextMenu);
    modeTeardown.set(canvas, () => {
        canvas.removeEventListener('pointerdown', onDown);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        canvas.removeEventListener('contextmenu', onContextMenu);
        window.removeEventListener('resize', resize);
    });
    stats.look = () => ({ ok: false, reason: 'the dye field exposes no plume look knobs' });
    // First frame before `ready` resolves, so a capture never races the loop.
    runFrame();
    if (!reducedMotion) {
        stats.handle = startLoop(canvas, {
            frame: runFrame,
            // The field grids are fixed at 256² / 512², so the resolution step has nothing to resize.
            setResolutionScale: () => { },
            rebuild: () => {
                // A lost context invalidates every texture and program, so a restore builds a fresh
                // renderer, reseeds and draws again on the live context.
                modeTeardown.get(canvas)?.();
                stats.handle?.stop();
                stats.handle = null;
                startDyeField(canvas, gl, sink, stats);
            },
        }, { mobile });
    }
}
/** The §6.3 drop arena and the six-pass SSFR plume. Unchanged by water mode. */
function startPlume(canvas, gl, exports, sink, stats, host) {
    const n = host.count;
    const arena = windArena(exports, n, host.preset);
    stats.arena = arena;
    stats.live = n;
    exports.bslosh_apply_preset(arena.paramsPtr, arena.paramsLen, host.preset);
    // The host owns the live count: never seed more drops than the arena holds (§6.3).
    const presetCount = arena.params[0];
    if (Number.isFinite(presetCount)) {
        arena.params[0] = Math.min(presetCount, n);
    }
    const seeded = u32(exports.bslosh_reset(arena.statePtr, arena.stateLen, arena.paramsPtr, arena.paramsLen, n, SEED));
    if (seeded !== n) {
        throw new Error(`bslosh: bslosh_reset seeded ${seeded} of ${n} drops`);
    }
    // G3: float targets when `EXT_color_buffer_float` is present, packed RGBA8 otherwise.
    // `?packed=1` forces the fallback so it stays exercised.
    const floatTargets = !host.packed && gl.getExtension('EXT_color_buffer_float') !== null;
    const rendererOptions = {
        count: n,
        floatTargets,
        palette: host.palette,
        quietLeft: host.quietLeft,
        bloom: host.bloom,
    };
    let renderer = new SsfrRenderer(gl, canvas, sink, rendererOptions);
    // DPR cap 1.75, then the dynamic resolution scale the loop may step down.
    const resize = () => {
        const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
        const scale = renderer.resolutionScale();
        const cssWidth = Math.max(1, Math.round(canvas.clientWidth || window.innerWidth));
        const cssHeight = Math.max(1, Math.round(canvas.clientHeight || window.innerHeight));
        const width = Math.max(1, Math.round(cssWidth * dpr * scale));
        const height = Math.max(1, Math.round(cssHeight * dpr * scale));
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
    };
    window.addEventListener('resize', resize);
    resize();
    const runFrame = (dt) => {
        resize();
        exports.bslosh_step(arena.statePtr, arena.stateLen, arena.scratchPtr, arena.stateLen, arena.cellsPtr, arena.cellsLen, arena.paramsPtr, arena.paramsLen, n, dt);
        if (FLOOR_PRESETS.has(host.preset)) {
            exports.bslosh_project(arena.statePtr, arena.stateLen, n, -2, -1, -2, 2, 0.05, 2, 0, 1, 0, 0, 0, 0, 0, 0);
        }
        exports.bslosh_render(arena.statePtr, arena.stateLen, arena.viewPtr, arena.viewLen, n);
        renderer.upload(arena.view);
        renderer.draw(performance.now() / 1000);
        stats.frames += 1;
    };
    // The bar can re-tune the look in place; the renderer is reassigned on a context restore, so
    // the closure reads the live `renderer` binding rather than a captured instance.
    stats.look = (look) => {
        try {
            renderer.setLook(look);
            runFrame(1 / 60);
            return { ok: true, reason: '' };
        }
        catch (error) {
            return { ok: false, reason: `look write failed: ${error.message}` };
        }
    };
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mobile = window.matchMedia('(pointer: coarse)').matches;
    // First frame before `ready` resolves, so a capture never races the loop.
    runFrame(1 / 60);
    if (!reducedMotion) {
        stats.handle = startLoop(canvas, {
            frame: runFrame,
            setResolutionScale: (scale) => {
                renderer.setResolutionScale(scale);
                resize();
            },
            rebuild: () => {
                // A lost context invalidates every GL object, and a restore drops the enabled
                // extensions with it: probe `EXT_color_buffer_float` again before choosing formats.
                // Build a fresh renderer on the live context rather than reusing dead handles.
                renderer = new SsfrRenderer(gl, canvas, sink, {
                    ...rendererOptions,
                    floatTargets: !host.packed && gl.getExtension('EXT_color_buffer_float') !== null,
                });
                resize();
                runFrame(1 / 60);
            },
        }, { mobile });
    }
}
export function mount(canvas, options = {}) {
    const stats = {
        lastDrawCalls: () => 0,
        frames: 0,
        handle: null,
        arena: null,
        live: 0,
        look: null,
        mode: options.mode ?? 'dye',
        splashCount: () => 0,
        splashAvailable: () => false,
        lastSplash: () => null,
        peak: () => null,
        level: () => null,
        height: () => null,
        pointToPond: () => null,
    };
    const ready = boot(canvas, options, stats);
    return {
        ready,
        drawCalls: () => stats.lastDrawCalls(),
        frames: () => stats.frames,
        mode: () => stats.mode,
        get params() {
            return stats.arena?.params;
        },
        pondPeak() {
            return stats.peak();
        },
        pondLevel() {
            return stats.level();
        },
        pondHeight(x, z) {
            return stats.height(x, z);
        },
        pointToPond(clientX, clientY) {
            return stats.pointToPond(clientX, clientY);
        },
        splashCount: () => stats.splashCount(),
        splashAvailable: () => stats.splashAvailable(),
        lastSplash: () => stats.lastSplash(),
        setParams(name, value) {
            const arena = stats.arena;
            if (arena === null) {
                return { ok: false, reason: 'the dye field and the water pond hold no drop params' };
            }
            const clamped = clampParam(name, value, stats.live);
            if (!clamped.ok) {
                return clamped;
            }
            arena.params[PARAM_NAMES.indexOf(name)] = clamped.value;
            return { ok: true, reason: '' };
        },
        setLook(look) {
            if (stats.look === null) {
                return { ok: false, reason: 'the renderer is not ready' };
            }
            return stats.look(look);
        },
        stop() {
            stats.handle?.stop();
            stats.handle = null;
        },
    };
}
