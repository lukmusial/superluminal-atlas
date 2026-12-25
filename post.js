// From the scene to the screen, where Unreal does it on the desktop: pictures taken a part of a pixel beside each other are put
// together into a sharper one, what is very bright spreads a glow, and the light is brought into the range of a screen by a curve
// like that of film. Written for this program.

const COMMON = `
struct Finish {
	toLast0 : vec4<f32>, toLast1 : vec4<f32>, toLast2 : vec4<f32>,
	tan : vec2<f32>, lastTan : vec2<f32>,
	jitter : vec2<f32>, size : vec2<f32>,
	fade : f32, gain : f32, cut : f32, frame : f32,
	inSize : vec2<f32>, bloom : f32, unused : f32,
};
@group(0) @binding(0) var<uniform> U : Finish;
@vertex fn vs(@builtin(vertex_index) i : u32) -> @builtin(position) vec4<f32> { return vec4<f32>(f32((i << 1u) & 2u) * 2.0 - 1.0, 1.0 - f32(i & 2u) * 2.0, 0.0, 1.0); }
fn luma(c : vec3<f32>) -> f32 { return dot(c, vec3<f32>(0.25, 0.5, 0.25)); }
`;

const GATHER = `${COMMON}
@group(0) @binding(1) var Scene : texture_2d<f32>;
@group(0) @binding(2) var Depth : texture_2d<f32>;
@group(0) @binding(3) var Motion : texture_2d<f32>;
@group(0) @binding(4) var Last : texture_2d<f32>;
@group(0) @binding(5) var Smooth : sampler;

// Differences are weighed as they will look: a single very bright pixel must not outweigh all others.
fn squeeze(c : vec3<f32>) -> vec3<f32> { return c / (1.0 + max(c.r, max(c.g, c.b)) * U.gain); }
fn unsqueeze(c : vec3<f32>) -> vec3<f32> { return c / max(1.0 - max(c.r, max(c.g, c.b)) * U.gain, 1e-3); }
fn toYcc(c : vec3<f32>) -> vec3<f32> { return vec3<f32>(dot(c, vec3<f32>(0.25, 0.5, 0.25)), dot(c, vec3<f32>(0.5, 0.0, -0.5)), dot(c, vec3<f32>(-0.25, 0.5, -0.25))); }
fn toRgb(c : vec3<f32>) -> vec3<f32> { let t = c.x - c.z; return vec3<f32>(t + c.y, c.x + c.z, t - c.y); }

/** The picture before, by a curve through 16 of its pixels, so that it does not blur a little each time; in five looks. */
fn lastAt(uv : vec2<f32>) -> vec4<f32> {
	let p = uv * U.size;
	let c = floor(p - 0.5) + 0.5;
	let f = p - c;
	let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
	let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
	let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
	let w3 = f * f * (-0.5 + 0.5 * f);
	let m = w1 + w2;
	let a = (c - 1.0) / U.size;
	let b = (c + w2 / m) / U.size;
	let d = (c + 2.0) / U.size;
	var sum = textureSampleLevel(Last, Smooth, b, 0.0) * m.x * m.y;
	var all = m.x * m.y;
	sum += textureSampleLevel(Last, Smooth, vec2<f32>(a.x, b.y), 0.0) * w0.x * m.y; all += w0.x * m.y;
	sum += textureSampleLevel(Last, Smooth, vec2<f32>(d.x, b.y), 0.0) * w3.x * m.y; all += w3.x * m.y;
	sum += textureSampleLevel(Last, Smooth, vec2<f32>(b.x, a.y), 0.0) * m.x * w0.y; all += m.x * w0.y;
	sum += textureSampleLevel(Last, Smooth, vec2<f32>(b.x, d.y), 0.0) * m.x * w3.y; all += m.x * w3.y;
	return max(sum / all, vec4<f32>(0.0));
}

@fragment fn gather(@builtin(position) at : vec4<f32>) -> @location(0) vec4<f32> {
	let scale = U.inSize / U.size;
	let uv = at.xy / U.size;
	let p = at.xy * scale + U.jitter;      // where this place lies in the picture just drawn
	let middle = vec2<i32>(floor(p));
	let most = vec2<i32>(U.inSize) - 1;
	var sum = vec3<f32>(0.0); var all = 0.0; var best = 0.0;
	var mean = vec3<f32>(0.0); var square = vec3<f32>(0.0);
	var low = vec3<f32>(1e9); var high = vec3<f32>(-1e9);
	var nearest = -1.0; var front = middle;
	// The kernel is as wide as a pixel of the screen, or of the picture where that is coarser and nothing is there from before.
	for (var y = -1; y <= 1; y++) {
		for (var x = -1; x <= 1; x++) {
			let q = clamp(middle + vec2<i32>(x, y), vec2<i32>(0), most);
			let c = toYcc(squeeze(max(textureLoad(Scene, q, 0).rgb, vec3<f32>(0.0))));
			let d = (vec2<f32>(middle + vec2<i32>(x, y)) + 0.5 - p) / scale;
			let w = exp(-2.2 * dot(d, d));
			sum += c * w; all += w; best = max(best, w);
			mean += c; square += c * c;
			low = min(low, c); high = max(high, c);
			let z = textureLoad(Depth, q, 0).r;
			if (z > nearest) { nearest = z; front = q; }
		}
	}
	mean /= 9.0;
	let now = sum / max(all, 1e-4);
	let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
	let motion = textureLoad(Motion, clamp(front, vec2<i32>(0), most), 0);
	var before = ndc - motion.xy;
	if (motion.w < 0.5) {
		let d = vec3<f32>(ndc * U.tan, 1.0);
		let l = vec3<f32>(dot(U.toLast0.xyz, d), dot(U.toLast1.xyz, d), dot(U.toLast2.xyz, d));
		before = l.xy / max(l.z, 1e-4) / U.lastTan;
	}
	let place = vec2<f32>(before.x * 0.5 + 0.5, 0.5 - before.y * 0.5);
	if (U.cut > 0.5 || any(place < vec2<f32>(0.0)) || any(place > vec2<f32>(1.0))) { return vec4<f32>(unsqueeze(toRgb(now)), max(best, 0.05)); }
	let old = lastAt(place);
	// What was seen before counts as far as it is like what is seen around here now.
	let spread = sqrt(max(square / 9.0 - mean * mean, vec3<f32>(0.0)));
	let shifted = length((place - uv) * U.size);
	let still = clamp(1.0 - shifted * 0.5, 0.0, 1.0);
	let room = spread * mix(1.25, 2.5, still) + 0.002;
	let a = max(mean - room, low - room * still);
	let b = min(mean + room, high + room * still);
	let was = toYcc(squeeze(old.rgb));
	let held = clamp(was, a, b);
	let changed = clamp(length(was - held) / (length(spread) + 0.01), 0.0, 1.0);
	let weight = min(old.a * (1.0 - 0.6 * changed), mix(7.0, 16.0, still));
	let part = max(best, 0.02);
	return vec4<f32>(unsqueeze(toRgb(mix(held, now, part / (weight + part)))), weight + part);
}`;

// A bell curve over 15 pixels in eight looks: one look between two pixels sees both, weighed by where between them it is.
const BELL = (() => {
	const w = i => i > 7 ? 0 : Math.exp(-i * i / 14), pairs = [-7, -5, -3, -1, 1, 3, 5, 7].map(i => [i + w(i + 1) / (w(i) + w(i + 1)), w(i) + w(i + 1)]);
	const all = pairs.reduce((sum, [, weight]) => sum + weight, 0);
	return pairs.map(([at, weight]) => [at, weight / all]);
})();

const GLOW = `
struct Way { step : vec2<f32>, add : f32, first : f32, tint : vec4<f32> };
@group(0) @binding(0) var<uniform> W : Way;
@group(0) @binding(1) var From : texture_2d<f32>;
@group(0) @binding(2) var Wider : texture_2d<f32>;
@group(0) @binding(3) var Smooth : sampler;
@vertex fn vs(@builtin(vertex_index) i : u32) -> @builtin(position) vec4<f32> { return vec4<f32>(f32((i << 1u) & 2u) * 2.0 - 1.0, 1.0 - f32(i & 2u) * 2.0, 0.0, 1.0); }
/** Half as large, from 16 pixels around each. */
@fragment fn half(@builtin(position) at : vec4<f32>) -> @location(0) vec4<f32> {
	let s = 1.0 / vec2<f32>(textureDimensions(From));
	let uv = at.xy * 2.0 * s;
	let c = textureSampleLevel(From, Smooth, uv + s * vec2<f32>(-1.0, -1.0), 0.0) + textureSampleLevel(From, Smooth, uv + s * vec2<f32>(1.0, -1.0), 0.0)
		+ textureSampleLevel(From, Smooth, uv + s * vec2<f32>(-1.0, 1.0), 0.0) + textureSampleLevel(From, Smooth, uv + s * vec2<f32>(1.0, 1.0), 0.0);
	return min(c * 0.25, vec4<f32>(60000.0));
}
/** A bell curve along one direction, and what the wider ones have brought. */
@fragment fn blur(@builtin(position) at : vec4<f32>) -> @location(0) vec4<f32> {
	let size = vec2<f32>(textureDimensions(From));
	var sum = vec4<f32>(0.0);
	${BELL.map(([place, weight]) => `sum += textureSampleLevel(From, Smooth, (at.xy + W.step * ${place.toFixed(6)}) / size, 0.0) * ${weight.toFixed(8)};`).join("\n\t")}
	sum *= W.tint;
	if (W.add > 0.0) { sum += W.add * textureSampleLevel(Wider, Smooth, at.xy / size, 0.0); }
	return sum;
}`;

const SHOW = `${COMMON}
@group(0) @binding(1) var Picture : texture_2d<f32>;
@group(0) @binding(2) var Glow : texture_2d<f32>;
@group(0) @binding(3) var Smooth : sampler;

// ACES' wide primaries, white at D60: from and to those of a screen.
const TO_WIDE = mat3x3<f32>(vec3<f32>(0.6131, 0.0702, 0.0206), vec3<f32>(0.3395, 0.9164, 0.1096), vec3<f32>(0.0474, 0.0134, 0.8698));
const FROM_WIDE = mat3x3<f32>(vec3<f32>(1.7050, -0.1302, -0.0240), vec3<f32>(-0.6217, 1.1408, -0.1290), vec3<f32>(-0.0833, -0.0106, 1.1530));
const SLOPE = 0.88; const TOE = 0.55; const SHOULDER = 0.26; const WHITE = 0.04;

/** Film: straight in the middle over the logarithm of light, bent at the dark and the bright end. */
fn film(c : vec3<f32>) -> vec3<f32> {
	let toe = 1.0 - TOE; let shoulder = 1.0 + WHITE - SHOULDER;
	let grey = log2(0.18) / log2(10.0);
	let toeAt = grey + 0.5 * log((2.0 * toe - 0.18) / 0.18) * toe / SLOPE;   // where the bend at the dark end gives grey back as it was
	let straight = (1.0 - TOE) / SLOPE - toeAt;
	let shoulderAt = SHOULDER / SLOPE - straight;
	let x = log2(max(c, vec3<f32>(1e-10))) / log2(10.0);
	let line = SLOPE * (x + straight);
	let dark = 2.0 * toe / (1.0 + exp(-2.0 * SLOPE / toe * (x - toeAt)));
	let bright = 1.0 + WHITE - 2.0 * shoulder / (1.0 + exp(2.0 * SLOPE / shoulder * (x - shoulderAt)));
	let a = select(line, dark, x < vec3<f32>(toeAt));
	let b = select(line, bright, x > vec3<f32>(shoulderAt));
	// The two ends reach over each other in the middle, and are blended there.
	let t = clamp((x - shoulderAt) / (toeAt - shoulderAt), vec3<f32>(0.0), vec3<f32>(1.0));
	return mix(a, b, (3.0 - 2.0 * t) * t * t);
}
fn encode(c : vec3<f32>) -> vec3<f32> { return select(1.055 * pow(max(c, vec3<f32>(1e-6)), vec3<f32>(1.0 / 2.4)) - 0.055, c * 12.92, c < vec3<f32>(0.0031308)); }

@fragment fn show(@builtin(position) at : vec4<f32>) -> @location(0) vec4<f32> {
	let uv = at.xy / U.size;
	var c = textureLoad(Picture, vec2<i32>(at.xy), 0).rgb + textureSampleLevel(Glow, Smooth, uv, 0.0).rgb * U.bloom;
	var w = TO_WIDE * max(c * U.gain, vec3<f32>(0.0));
	w = mix(vec3<f32>(dot(w, vec3<f32>(0.2722, 0.6741, 0.0537))), w, 0.96);
	w = film(w);
	w = mix(vec3<f32>(dot(w, vec3<f32>(0.2722, 0.6741, 0.0537))), w, 0.93);
	let s = encode(clamp(FROM_WIDE * w, vec3<f32>(0.0), vec3<f32>(1.0))) * 255.0;
	// The desktop's darkest steps are a little brighter than film's: measured from its pictures (Web/tools/pictures.mjs).
	c = (s + (2.5 + 6.2 * (1.0 - exp(-0.5 * s))) * exp(-pow(s / 48.0, vec3<f32>(1.6)))) / 255.0 * (1.0 - U.fade);
	// Less than a step of the screen, so that dark slopes show no edges.
	let n = fract(52.9829189 * fract(dot(at.xy + U.frame * 5.588238, vec2<f32>(0.06711056, 0.00583715))));
	return vec4<f32>(c + (n - 0.5) / 255.0, 1.0);
}`;

// The width of each glow, in pictures halved so often, and how much of the light goes there: near it most, far off a little.
const GLOWS = [0.3465, 0.138, 0.1176, 0.066, 0.066, 0.061];
const HDR = "rgba16float";

export function makePost(device, screenFormat) {
	const settings = { gain: 1.0, bloom: 0.1125 };
	const module = code => device.createShaderModule({ code });
	const pipeline = (m, entryPoint, format) => device.createRenderPipeline({ label: entryPoint, layout: "auto", vertex: { module: m, entryPoint: "vs" }, fragment: { module: m, entryPoint, targets: [{ format }] } });
	const glow = module(GLOW), gather = pipeline(module(GATHER), "gather", HDR), half = pipeline(glow, "half", HDR), blur = pipeline(glow, "blur", HDR), show = pipeline(module(SHOW), "show", screenFormat);
	const smooth = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
	const uniforms = device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const black = device.createTexture({ size: [1, 1], format: HDR, usage: GPUTextureUsage.TEXTURE_BINDING }).createView();
	const U = new Float32Array(32);
	let size = "", history = [], steps = [], turn = 0, fresh = true, all = [];

	function resize(wide, high) {
		if (size === `${wide}x${high}`) return;
		size = `${wide}x${high}`;
		for (const t of all) t.destroy();
		all = [];
		const make = (w, h, label) => {
			const t = device.createTexture({ label, size: [Math.max(w, 1), Math.max(h, 1)], format: HDR, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
			all.push(t);
			return t.createView();
		};
		history = [make(wide, high, "history"), make(wide, high, "history")];
		steps = [];
		let w = wide, h = high;
		for (let i = 0; i < GLOWS.length; ++i) {
			w = Math.ceil(w / 2); h = Math.ceil(h / 2);
			const step = { small: make(w, h, "glow"), across: make(w, h, "glow"), out: make(w, h, "glow") };
			for (const [name, way] of [["first", [1, 0]], ["second", [0, 1]]]) {
				step[name] = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
				const tint = name === "second" ? GLOWS[i] : 1;
				device.queue.writeBuffer(step[name], 0, new Float32Array([...way, name === "second" && i + 1 < GLOWS.length ? 1 : 0, 0, tint, tint, tint, 1]));
				all.push(step[name]);
			}
			steps.push(step);
		}
		// The bind groups that stay the same.
		steps.forEach((step, i) => {
			step.halve = from => device.createBindGroup({ layout: half.getBindGroupLayout(0), entries: [{ binding: 1, resource: from }, { binding: 3, resource: smooth }] });
			const wider = steps[i + 1]?.out ?? black;
			const group = (buffer, from) => device.createBindGroup({ layout: blur.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }, { binding: 1, resource: from }, { binding: 2, resource: wider }, { binding: 3, resource: smooth }] });
			step.groups = [group(step.first, step.small), group(step.second, step.across)];
		});
		fresh = true;
	}
	function draw(encoder, numbers, scene, color, depth, motion, screen) {
		resize(screen.width, screen.height);
		// As FFinish in src/main.cpp gives them.
		U.set(numbers.subarray(0, 3), 0); U.set(numbers.subarray(3, 6), 4); U.set(numbers.subarray(6, 9), 8);
		U.set(numbers.subarray(9, 17), 12);
		U[20] = numbers[17]; U[21] = settings.gain; U[22] = fresh ? 1 : numbers[19]; U[23] = numbers[20];
		U[24] = scene.width; U[25] = scene.height; U[26] = settings.bloom;
		fresh = false;
		device.queue.writeBuffer(uniforms, 0, U);
		const to = (view, p, group) => {
			const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });
			pass.setPipeline(p); pass.setBindGroup(0, group); pass.draw(3); pass.end();
		};
		const entries = list => list.map((resource, binding) => ({ binding, resource }));
		const last = history[turn], now = history[turn ^= 1];
		to(now, gather, device.createBindGroup({ layout: gather.getBindGroupLayout(0), entries: entries([{ buffer: uniforms }, color, depth, motion, last, smooth]) }));
		let from = now;
		for (const step of steps) { to(step.small, half, step.halve(from)); from = step.small; }
		for (const step of [...steps].reverse()) { to(step.across, blur, step.groups[0]); to(step.out, blur, step.groups[1]); }
		to(screen.createView(), show, device.createBindGroup({ layout: show.getBindGroupLayout(0), entries: entries([{ buffer: uniforms }, now, steps[0].out, smooth]) }));
	}
	return { draw, settings };
}
