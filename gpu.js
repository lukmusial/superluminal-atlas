// Draws what the program asks for with WebGPU: the renderer's own shaders, translated by tools/build_shaders.py. The program
// describes its parameter structures once (vnStruct), and they are then read where they lie in its memory.
import { makePost } from "./post.js";

// EPixelFormat in unreal/Graph.h. Two choices: the first where the device can write to it, as in tools/build_shaders.py.
const FORMATS = [null, ["bgra8unorm"], ["rgba16float"], ["rgba32float"], ["r32float"], ["r16unorm", "r32float"], ["rg16float", "rgba16float"], ["rgba8unorm"], ["r8unorm", "rgba8unorm"],
	["rg8unorm", "rgba8unorm"], ["rgba16float"], ["rg11b10ufloat", "rgba16float"], ["depth32float"]];
const VALUE = 0, TEXTURE = 1, TEXTURE_VIEW = 2, TEXTURE_WRITE = 3, BUFFER = 4, BUFFER_WRITE = 5, SAMPLER = 6;
const DIMENSIONS = ["2d", "2d-array", "3d"];
const FACTORS = ["zero", "one", "src-alpha"];
const SCREEN = "@vertex fn ScreenVS(@builtin(vertex_index) i : u32) -> @builtin(position) vec4<f32> { return vec4<f32>(f32((i << 1u) & 2u) * 2.0 - 1.0, 1.0 - f32(i & 2u) * 2.0, 0.0, 1.0); }";

/** What this browser or graphics processor cannot do: trying again does not help. */
export class Unfit extends Error {}

/** A device good enough for the renderer, or an error that says what is missing. */
export async function getDevice() {
	if (!navigator.gpu) throw new Unfit("This browser has no WebGPU.");
	const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
	if (!adapter) throw new Unfit("No graphics processor can be used from this browser.");
	const wanted = ["texture-formats-tier1"].filter(f => adapter.features.has(f));
	const limits = {}, need = { maxTextureArrayLayers: 640, maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 27, maxSampledTexturesPerShaderStage: 16, maxComputeInvocationsPerWorkgroup: 512 };
	for (const [name, least] of Object.entries(need)) {
		if (adapter.limits[name] < least) throw new Unfit(`The graphics processor is too small for this: ${name} is ${adapter.limits[name]}, not ${least}.`);
		limits[name] = least;
	}
	return adapter.requestDevice({ requiredFeatures: wanted, requiredLimits: limits });
}

/** The shaders as tools/build_shaders.py has packed them: what was there before is copied from there. */
export async function unpackShaders(body) {
	const from = new Uint8Array(await new Response(body.pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
	const [bytes, kept, count] = new Uint32Array(from.buffer, 0, 3), out = new Uint8Array(bytes), jumps = new Uint32Array(count * 3);
	let next = 12, list = 12 + kept, to = 0;
	for (let i = 0; i < jumps.length; ++i) for (let shift = 0, more = 128; more; shift += 7) { const b = from[list++]; more = b & 128; jumps[i] |= (b & 127) << shift; }
	for (let i = 0; i < count; ++i) {
		const run = jumps[i], back = jumps[count + i], length = jumps[2 * count + i];
		out.set(from.subarray(next, next + run), to);
		next += run; to += run;
		if (back >= length) out.copyWithin(to, to - back, to - back + length); else for (let k = 0; k < length; ++k) out[to + k] = out[to + k - back];
		to += length;
	}
	out.set(from.subarray(next, 12 + kept), to);
	return JSON.parse(new TextDecoder().decode(out));
}

/** Gently: see inLine; then those shaders are taken that have an edition for phones. Avoid: see isAvoided. */
export function makeGpu(device, context, screenFormat, shaders, memory, gently = false, avoid = {}, note = () => {}) {
	const { queue } = device;
	const tier1 = device.features.has("texture-formats-tier1");
	const choose = list => tier1 ? list[0] : list.at(-1);
	const text = p => { const u = new Uint16Array(memory()); let s = ""; for (p >>= 1; u[p]; ++p) s += String.fromCharCode(u[p]); return s; };
	const utf8 = p => { const u = new Uint8Array(memory()); let e = p; while (u[e]) ++e; return new TextDecoder().decode(u.slice(p, e)); };

	// ---- resources, by the program's numbers. What it gives up is used again, but not in the same picture.
	const things = [null], free = [], pool = new Map();
	let released = [];
	const keep = thing => { const at = free.pop() ?? things.length; things[at] = thing; return at; };
	const reuse = key => pool.get(key)?.pop();
	const IDLE = 90;   // pictures: what has not been used again by then is given back, or sizes that never return would pile up
	const stats = { textures: 0, bytes: 0, most: 0, passes: 0 };   // bytes: of these resources, now and at most
	const TEXEL = { rgba32float: 16, rgba16float: 8, rg8unorm: 2, r16unorm: 2, r8unorm: 1 };   // the others: 4
	const made = thing => { stats.bytes += thing.bytes; stats.most = Math.max(stats.most, stats.bytes); return thing; };
	const giveBack = thing => { stats.bytes -= thing.bytes; thing.gpu.destroy(); };

	function vnTexture(x, y, layers, dimension, mips, format, flags, name) {
		const label = text(name);
		const real = choose(FORMATS[format]);
		const key = [x, y, layers, dimension, mips, real, flags].join();
		let thing = reuse(key);
		if (!thing) {
			const usage = GPUTextureUsage.TEXTURE_BINDING | (flags & 2 ? GPUTextureUsage.STORAGE_BINDING : 0) | (flags & 4 ? GPUTextureUsage.RENDER_ATTACHMENT : 0)
				| (format === 12 || flags & 6 ? GPUTextureUsage.COPY_SRC : GPUTextureUsage.COPY_DST) | (dimension === 1 ? GPUTextureUsage.COPY_DST : 0);
			let texels = 0;
			for (let mip = 0; mip < mips; ++mip) texels += Math.max(x >> mip, 1) * Math.max(y >> mip, 1) * (dimension === 2 ? Math.max(layers >> mip, 1) : layers);
			thing = made({ key, bytes: texels * (TEXEL[real] ?? 4), format: real, dimension, views: new Map(), gpu: device.createTexture({ label, size: [x, y, layers], dimension: dimension === 2 ? "3d" : "2d", mipLevelCount: mips, format: real, usage }) });
			++stats.textures;
		}
		return keep(thing);
	}
	function vnBuffer(bytes, name) {
		// In steps, so that one of about the same size can be used again.
		const size = Math.max(256, Math.ceil(2 ** (Math.ceil(Math.log2(Math.max(bytes, 1)) * 4) / 4) / 16) * 16);
		const key = "b" + size;
		return keep(reuse(key) ?? made({ key, bytes: size, gpu: device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }) }));
	}
	function vnBufferData(handle, data, bytes) { queue.writeBuffer(things[handle].gpu, 0, memory(), data, bytes + 3 & ~3); }
	function vnTextureData(handle, mip, x, y, row, data) {
		const { gpu } = things[handle];
		for (let layer = 0; layer < (gpu.dimension === "3d" ? 1 : gpu.depthOrArrayLayers); ++layer)
			queue.writeTexture({ texture: gpu, mipLevel: mip, origin: [0, 0, layer] }, new Uint8Array(memory(), data + layer * row * y, row * y), { bytesPerRow: row }, [x, y, 1]);
	}
	const vnRelease = handle => { released.push(handle); };
	function recycle() {
		for (const handle of released) {
			const thing = things[handle];
			things[handle] = null;
			free.push(handle);
			const same = pool.get(thing.key) ?? pool.set(thing.key, []).get(thing.key);
			thing.since = frame;
			if (same.length < 6 && !thing.outgrown) same.push(thing); else giveBack(thing);
		}
		released = [];
		if (frame % 16 === 0) for (const [key, same] of pool) {
			while (same.length && frame - same[0].since > IDLE) giveBack(same.shift());   // the first has waited longest
			if (!same.length) pool.delete(key);
		}
	}
	function viewOf(handle, mip, dimension) {
		const thing = things[handle], key = mip + dimension;
		let view = thing.views.get(key);
		if (!view) {
			view = thing.gpu.createView({ dimension, aspect: thing.format === "depth32float" ? "depth-only" : "all", ...(mip >= 0 ? { baseMipLevel: mip, mipLevelCount: 1 } : {}) });
			thing.views.set(key, view);
		}
		return view;
	}
	const nothing = {};
	for (const dimension of DIMENSIONS)
		nothing[dimension] = device.createTexture({ size: [1, 1, dimension === "2d-array" ? 6 : 1], dimension: dimension === "3d" ? "3d" : "2d", format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING }).createView({ dimension });
	const noBuffer = device.createBuffer({ size: 256, usage: GPUBufferUsage.STORAGE });
	const samplers = new Map();
	function samplerOf(kind) {
		if (!samplers.has(kind)) {
			const filter = kind >> 1 ? "linear" : "nearest", mode = kind & 1 ? "clamp-to-edge" : "repeat";
			samplers.set(kind, device.createSampler({ magFilter: filter, minFilter: filter, mipmapFilter: kind >> 1 === 2 ? "linear" : "nearest", addressModeU: mode, addressModeV: mode, addressModeW: mode }));
		}
		return samplers.get(kind);
	}
	const GIVEN = { GlobalBilinearClampedSampler: 3, GlobalTrilinearClampedSampler: 5, GlobalTrilinearWrappedSampler: 4 };

	// ---- shaders and pipelines
	const programs = [], structs = [];
	const peek = name => { const p = programs[byName.get(name)]; return Object.fromEntries(Object.entries(p.uniforms).map(([n, [o, s]]) => [n, [...words.subarray((p.at + o) >> 2, (p.at + o + s) >> 2)].map((w, i) => [w, floats[((p.at + o) >> 2) + i]])])); };
	const byName = new Map();
	const moduleOf = p => p.module ??= device.createShaderModule({ label: p.name, code: p.code.replace(/<([\w|]+), write>/g, (_, list) => `<${choose(list.split("|"))}, write>`) });
	function add(name, about) { const p = { name, ...about, plans: new Map(), pipelines: new Map() }; byName.set(name, programs.push(p) - 1); return p; }
	add("ScreenVS", { stage: "vertex", entry: "ScreenVS", code: SCREEN, bindings: {}, uniforms: {}, bytes: 0 });
	const LIGHT = "_VN_LIGHT1", LEAST = "_VN_LIGHT2";
	for (const [name, about] of Object.entries(shaders)) if (!name.endsWith(LIGHT)) add(name, gently && shaders[name + LIGHT] || about);
	const leastOf = p => programs[byName.get(p.name + LEAST)];
	const computes = p => ({ label: p.name, layout: "auto", compute: { module: moduleOf(p), entryPoint: p.entry } });
	/** Those that compute, before the first picture: what they make is made once. Tell: how much is ready, 0 to 1. The Earth, where all begins,
	 *  does without some, which are not waited for: bodies without air or without maps, and the skies of other places. */
	async function prepare(tell) {
		const list = programs.filter(p => p.stage === "compute");
		if (gently) {
			const earth = standIn(list.find(p => /^BodiesCS.*AIR1.*CLOUDS1.*TERRAIN1.*UPHEAVAL0/.test(p.name))), first = list.filter(p => !isBodies(p) || p === earth).sort((a, b) => a.code.length - b.code.length);
			const all = first.reduce((sum, p) => sum + p.code.length, 0);
			let done = 0;
			for (const p of first) { await make(p); tell?.((done += p.code.length) / all); }
			return;
		}
		const later = p => /^BodiesCS(?!.*AIR1.*TERRAIN1.*UPHEAVAL0)|^SkyCS.*STEP[34]/.test(p.name), first = list.filter(p => !later(p));
		let done = 0;
		await Promise.all(first.map(async p => { await make(p); tell?.(++done / first.length); }));
		Promise.all(list.filter(later).map(make)).catch(e => console.error(e));
		for (const p of programs) moduleOf(p);
	}
	// Gently: nothing is drawn while a shader is made, and never are two made at once. An Adreno 8xx loses the graphics processor when a
	// large one is made beside other work, whichever it is, and makes all of them without trouble when it has nothing else to do.
	const isBodies = p => p.name.startsWith("BodiesCS");
	let line = Promise.resolve(), making = "", opened = false;
	function inLine(name, work) {
		const mine = line.then(async () => { await queue.onSubmittedWorkDone(); making = name; note(name); await work(); note("made"); making = ""; });
		line = mine.catch(() => {});
		return mine;
	}
	async function build(p) {
		if (p.pipeline) return;
		const pipeline = await device.createComputePipelineAsync(computes(p));
		p.pipeline ??= pipeline;
		if (gently) p.module = null;
	}
	const make = p => gently ? inLine(p.name, () => build(p)) : build(p);
	/** Once the first picture is there. */
	function open() { opened = true; }

	/** What this device's driver has died of twice before: name to length and times, so that it is tried again once it has changed. Once is
	 *  enough where there is a least edition to take instead. */
	const isAvoided = p => avoid[p.name]?.[0] === p.code.length && avoid[p.name][1] > (leastOf(p) ? 0 : 1), without = programs.filter(isAvoided).map(p => p.name);
	/** In place of bodies that are avoided, the same with less: no upheaval, no clouds, no air, no maps. */
	function standIn(p) {
		for (const part of ["USE_UPHEAVAL", "USE_CLOUDS", "USE_AIR", "USE_TERRAIN"]) {
			if (!isAvoided(p)) break;
			const less = byName.get(p.name.replace(`${part}1`, `${part}0`));
			if (less !== undefined) p = programs[less];
		}
		return p;
	}
	/** Gently, what is not made yet is left out, and the picture is not shown: the last one stays until all is made. */
	const needed = new Set(), failed = new Set();
	function need(key, name, work) {
		if (needed.has(key) || failed.has(key)) return;
		needed.add(key);
		inLine(name, work).catch(e => { failed.add(key); console.error(e); }).finally(() => needed.delete(key));
	}
	function vnShader(name) {
		const id = byName.get(utf8(name));
		if (id === undefined) throw new Error(`no shader ${utf8(name)}`);
		return id;
	}
	function vnStruct(fields, count) {
		const words = new Uint32Array(memory(), fields, count * 4), list = [];
		for (let i = 0; i < count; ++i) list.push({ name: utf8(words[i * 4]), kind: words[i * 4 + 1], offset: words[i * 4 + 2], bytes: words[i * 4 + 3] });
		return structs.push(list) - 1;
	}
	/** Where a shader's bindings and numbers come from in a structure. */
	function planOf(program, struct) {
		let plan = program.plans.get(struct);
		if (plan) return plan;
		const fields = new Map(structs[struct].map(f => [f.name, f]));
		plan = { copies: [], entries: [], bytes: program.bytes };
		for (const [name, [offset, size]] of Object.entries(program.uniforms)) {
			const field = fields.get(name);
			if (field) plan.copies.push([field.offset >> 2, offset >> 2, Math.min(field.bytes, size) >> 2]);
			else if (name !== "View") console.warn(`${program.name}: nothing gives ${name}`);
		}
		for (const [name, [binding, kind, type]] of Object.entries(program.bindings)) {
			const field = fields.get(name);
			if (!field && kind !== "uniform" && !(name in GIVEN)) console.warn(`${program.name}: nothing gives ${name}`);
			plan.entries.push({ binding, kind, dimension: type.startsWith("texture_2d_array") ? "2d-array" : type.startsWith("texture_3d") ? "3d" : "2d", field, given: GIVEN[name] });
		}
		program.plans.set(struct, plan);
		return plan;
	}

	// ---- numbers for the shaders: all of a picture in one buffer, sent before it is drawn
	const UNIFORMS = 1 << 20;
	const uniforms = device.createBuffer({ size: UNIFORMS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const words = new Uint32Array(UNIFORMS / 4), floats = new Float32Array(words.buffer);
	let used = 0, frame = 0;

	function groupOf(program, struct, parameters, layout) {
		const plan = planOf(program, struct), heap = new Uint32Array(memory()), base = parameters >> 2;
		const at = used;
		if (plan.bytes) {
			used += plan.bytes + 255 & ~255;
			program.at = at;
			if (used > UNIFORMS) throw new Error("too many numbers in one picture");
			for (const [from, to, count] of plan.copies) for (let i = 0; i < count; ++i) words[(at >> 2) + to + i] = heap[base + from + i];
			if (program.uniforms.View) { floats[at >> 2] = 1; words[(at >> 2) + 1] = frame & 7; }
		}
		const entries = plan.entries.map(({ binding, kind, dimension, field, given }) => {
			if (kind === "uniform") return { binding, resource: { buffer: uniforms, offset: at, size: plan.bytes } };
			const pointer = field ? heap[base + (field.offset >> 2)] >> 2 : 0;
			if (kind === "sampler") return { binding, resource: samplerOf(given ?? (pointer ? heap[pointer] : 3)) };
			if (kind === "buffer") return { binding, resource: { buffer: pointer ? things[heap[pointer]].gpu : noBuffer } };
			if (!pointer) return { binding, resource: nothing[dimension] };
			const handle = heap[pointer], mip = field.kind === TEXTURE ? -1 : heap[pointer + 1] | 0;
			return { binding, resource: viewOf(handle, mip, kind === "write" ? DIMENSIONS[things[handle].dimension] : dimension) };
		});
		return device.createBindGroup({ layout, entries });
	}

	// ---- passes: those that follow each other and draw to the same textures become one
	let encoder = null, pass = null, passKey = "";
	const commands = () => encoder ??= device.createCommandEncoder();
	function end() { pass?.end(); pass = null; passKey = ""; }
	function vnDispatch(shader, struct, parameters, x, y, z) {
		const program = standIn(programs[shader]);
		if (gently && isBodies(program) && !program.pipeline) {
			if (opened) need(program.name, program.name, () => build(program));   // before, the start screen hides what the Earth looks like without its clouds
			return;
		}
		program.pipeline ??= device.createComputePipeline(computes(program));
		// Each its own: one may read what the one before has written, and WebGPU sees to that only between dispatches, which is enough.
		if (passKey !== "compute") { end(); pass = commands().beginComputePass(); passKey = "compute"; ++stats.passes; }
		pass.setPipeline(program.pipeline);
		pass.setBindGroup(0, groupOf(program, struct, parameters, program.pipeline.getBindGroupLayout(0)));
		pass.dispatchWorkgroups(x, y, z);
	}
	const describe = (vs, ps, formats, depth, write, test, mask, source, dest) => ({
		label: ps.name, layout: "auto", vertex: { module: moduleOf(vs), entryPoint: vs.entry },
		fragment: {
			module: moduleOf(ps), entryPoint: ps.entry, targets: formats.map((format, i) => ({
				format, writeMask: i ? 15 : mask,
				...(i || (source === 1 && dest === 0) ? {} : { blend: { color: { srcFactor: FACTORS[source], dstFactor: FACTORS[dest] }, alpha: { srcFactor: FACTORS[source], dstFactor: FACTORS[dest] } } }),
			})),
		},
		...(depth ? { depthStencil: { format: "depth32float", depthWriteEnabled: !!write, depthCompare: test ? "greater-equal" : "always" } } : {}),
	});
	const drawn = new Set();   // those made when they were needed, for tools/drawn.mjs
	/** Those that draw, one after the other while the atlas is being looked at already: made at first use, each would stop the picture for a moment. */
	async function warm(list) {
		for (const [vertex, pixel, count, ...state] of list) {
			const vs = programs[byName.get(vertex)], ps = programs[byName.get(pixel)];
			if (!vs || !ps) continue;
			const formats = Array(count).fill("rgba16float"), key = [byName.get(vertex), ...formats, ...state].join();
			if (ps.pipelines.has(key)) continue;
			const work = () => buildDrawing(key, vs, ps, formats, state);
			await work();
		}
	}
	async function buildDrawing(key, vs, ps, formats, state) {
		if (ps.pipelines.has(key)) return;
		const made = await device.createRenderPipelineAsync(describe(vs, ps, formats, ...state));
		if (!ps.pipelines.has(key)) ps.pipelines.set(key, made);
	}
	function vnDraw(vertex, pixel, struct, parameters, numbers) {
		const [color0, color1, depth, write, test, mask, source, dest, left, top, wide, high, vertices, instances] = new Int32Array(memory().slice(numbers, numbers + 56));
		const vs = programs[vertex], ps = isAvoided(programs[pixel]) && leastOf(programs[pixel]) || programs[pixel];
		const targets = [color0, color1].filter(h => h >= 0), depthThing = depth >= 0 ? things[depth] : null;
		const formats = targets.map(h => things[h].format), state = [depthThing ? 1 : 0, write, test, mask, source, dest], key = [vertex, ...formats, ...state].join();
		let pipeline = ps.pipelines.get(key);
		if (!pipeline && gently) {
			if (!isAvoided(ps)) need(ps.name + key, ps.name, () => buildDrawing(key, vs, ps, formats, state));
			return;
		}
		if (!pipeline) {
			pipeline = device.createRenderPipeline(describe(vs, ps, formats, ...state));
			drawn.add(JSON.stringify([vs.name, ps.name, formats.length, ...state]));
			ps.pipelines.set(key, pipeline);
		}
		const passNow = ["draw", ...targets, depth, write].join();
		if (passKey !== passNow) {
			end();
			pass = commands().beginRenderPass({
				colorAttachments: targets.map(h => ({ view: viewOf(h, 0, "2d"), loadOp: "load", storeOp: "store" })),
				...(depthThing ? { depthStencilAttachment: { view: viewOf(depth, -1, "2d"), ...(write ? { depthLoadOp: "load", depthStoreOp: "store" } : { depthReadOnly: true }) } } : {}),
			});
			passKey = passNow;
			++stats.passes;
		}
		pass.setPipeline(pipeline);
		pass.setViewport(left, top, wide, high, 0, 1);
		pass.setBindGroup(0, Object.keys(ps.bindings).length ? groupOf(ps, struct, parameters, pipeline.getBindGroupLayout(0)) : null);
		if (Object.keys(vs.bindings).length) pass.setBindGroup(1, groupOf(vs, struct, parameters, pipeline.getBindGroupLayout(1)));
		pass.draw(vertices, instances);
	}
	/** From one array of textures to a larger or smaller one, which takes its place, or within the same one. */
	function vnCopyLayers(from, to, runs, count) {
		end();
		const list = new Int32Array(memory(), runs, count * 3), source = things[from].gpu, destination = things[to].gpu;
		for (let i = 0; i < list.length; i += 3)
			commands().copyTextureToTexture({ texture: source, origin: [0, 0, list[i]] }, { texture: destination, origin: [0, 0, list[i + 1]] }, [source.width, source.height, list[i + 2]]);
		things[from].outgrown = from !== to;
	}
	function vnClearBuffer(handle) { end(); commands().clearBuffer(things[handle].gpu); }

	// ---- a picture
	let post = null;
	const postNow = () => post ??= makePost(device, screenFormat);   // not before it is needed: see prepare in page.js
	let scene = null, done = Promise.resolve();
	let pictureMs = 8;
	function vnBeginPicture(color, depth, velocity, number) {
		frame = number;
		used = 0;
		stats.passes = 0;
		scene = { color, depth, velocity };
		end();
		commands().beginRenderPass({
			colorAttachments: [color, velocity].map(h => ({ view: viewOf(h, 0, "2d"), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] })),
			depthStencilAttachment: { view: viewOf(depth, -1, "2d"), depthLoadOp: "clear", depthClearValue: 0, depthStoreOp: "store" },
		}).end();
	}
	function vnEndPicture(numbers) {
		end();
		const view = h => viewOf(h, -1, "2d");
		if (!needed.size) postNow().draw(commands(), new Float32Array(memory().slice(numbers, numbers + 21 * 4)), things[scene.color].gpu, view(scene.color), view(scene.depth), view(scene.velocity), context.getCurrentTexture());
		queue.writeBuffer(uniforms, 0, words, 0, used >> 2);
		queue.submit([encoder.finish()]);
		encoder = null;
		recycle();
		const before = performance.now();
		done = queue.onSubmittedWorkDone().then(() => { pictureMs += (performance.now() - before - pictureMs) * 0.2; });
	}
	return {
		calls: { vnTexture, vnBuffer, vnBufferData, vnTextureData, vnRelease, vnShader, vnStruct, vnDispatch, vnDraw, vnClearBuffer, vnCopyLayers, vnBeginPicture, vnEndPicture },
		prepare, open, without, making: () => gently ? making : "", lacking: () => needed.size > 0, warm, drawn, stats, get post() { return postNow(); }, peek, pictureMs: () => pictureMs, idle: () => done,
	};
}
