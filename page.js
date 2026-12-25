// The page around the atlas: brings what it needs to start, hands on keys and mouse, fetches what the program asks for, and
// writes its text over the picture.
import { getDevice, makeGpu } from "./gpu.js";

const $ = id => document.getElementById(id);
const asked = new URLSearchParams(location.search);
const picture = $("picture"), writing = $("writing"), ink = writing.getContext("2d");
const marks = { begin: performance.now() };
const mark = name => { marks[name] ??= Math.round(performance.now() - marks.begin); };
const DATA = "data/";
/** A phone gets less of everything (GVNLight): ?light and ?light=0 choose. */
const light = asked.has("light") ? asked.get("light") !== "0" : matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 600;
const small = matchMedia("(max-width: 640px), (pointer: coarse) and (max-height: 640px)");

function tell(text, share) { $("says").textContent = text; if (share !== undefined) $("share").value = share; }
function fail(error) {
	console.error(error);
	tell(`${error.message ?? error} It needs a recent Chrome, Edge or Safari on a computer with a graphics processor.`);
	$("share").hidden = true;
	$("start").classList.remove("over");
}

/** Threads share memory only in a page that is closed off; where the host does not see to that, sw.js does, after one reload. */
async function closeOff() {
	if (crossOriginIsolated) return;
	if (!("serviceWorker" in navigator)) throw new Error("This browser keeps the page from using threads.");
	await navigator.serviceWorker.register("sw.js");
	await navigator.serviceWorker.ready;
	if (sessionStorage.closed) throw new Error("This browser keeps the page from using threads.");
	sessionStorage.closed = 1;
	location.reload();
	await new Promise(() => {});
}

// ---- text over the picture: drawn again only when it has changed
const images = new Map();
let lines = [], drawn = "";
const colour = c => `rgba(${c & 255},${c >> 8 & 255},${c >> 16 & 255},${(c >>> 24) / 255})`;
const font = size => `${(size * 15.5).toFixed(1)}px "Avenir Next", "Segoe UI", "Helvetica Neue", system-ui, sans-serif`;
function write() {
	const now = JSON.stringify(lines);
	if (now !== drawn) {
		drawn = now;
		ink.clearRect(0, 0, writing.width, writing.height);
		ink.textBaseline = "top";
		ink.shadowColor = "#000"; ink.shadowBlur = 5;
		for (const [kind, ...a] of lines) {
			if (kind === "t") { ink.font = font(a[3]); ink.fillStyle = colour(a[4]); ink.fillText(a[0], a[1], a[2]); ink.fillText(a[0], a[1], a[2]); }   // twice: legible before a bright sky too
			else if (kind === "r") { ink.fillStyle = colour(a[4]); ink.fillRect(a[0], a[1], a[2], a[3]); }
			else ink.drawImage(images.get(a[0]), a[1], a[2], a[3], a[4]);
		}
	}
	lines = [];
}

async function main() {
	await closeOff();
	tell("Looking at the graphics processor", 0.03);
	const [device, manifest, shaders, create] = await Promise.all([
		getDevice(),
		fetch(`${DATA}manifest.json`).then(r => { if (!r.ok) throw new Error("The atlas's data is missing."); return r.json(); }),
		fetch("shaders.json").then(r => r.json()),
		import("./atlas.js"),
	]);
	mark("files");
	device.lost.then(l => { if (l.reason !== "destroyed") fail(new Error(`The graphics processor gave up: ${l.message}`)); });
	const problems = [];
	device.onuncapturederror = e => { if (problems.push(e.error.message) < 20) console.error(e.error.message); };
	const start = fetch(DATA + manifest.start[0]).then(r => new Response(r.body.pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
	const stars = fetch(DATA + manifest.assets["MilkyWay/stars"].files[0][0]).then(r => r.arrayBuffer());

	const context = picture.getContext("webgpu"), format = navigator.gpu.getPreferredCanvasFormat();
	context.configure({ device, format, alphaMode: "opaque", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
	let program = null;
	const memory = () => program.wasmMemory.buffer;
	const gpu = makeGpu(device, context, format, shaders, memory);
	for (const name of ["gain", "bloom"]) if (asked.has(name)) gpu.post.settings[name] = +asked.get(name);

	// ---- downloads: which and when, the program decides (src/Stream.cpp)
	const running = new Map();
	async function vnFetch(request, file, at, size, urgent) {
		const stop = new AbortController(), url = DATA + program.UTF8ToString(file);
		running.set(request, stop);
		let bytes = null;
		try {
			const r = await fetch(url, { headers: { Range: `bytes=${at}-${at + size - 1}` }, signal: stop.signal, priority: urgent ? "high" : "low" });
			if (r.ok) { bytes = new Uint8Array(await r.arrayBuffer()); if (r.status === 200 && bytes.length > size) bytes = bytes.subarray(at, at + size); }
		} catch (e) { if (e.name === "AbortError") return; }
		finally { running.delete(request); }
		const to = bytes ? program._malloc(bytes.length) : 0;
		if (bytes) new Uint8Array(memory()).set(bytes, to);
		program._vnArrived(request, to, bytes?.length ?? 0);
		if (to) program._free(to);
	}
	const vnAbort = request => { running.get(request)?.abort(); running.delete(request); };

	const string = p => program.UTF8ToString(p);
	const calls = {
		...gpu.calls, vnFetch, vnAbort,
		vnText(text, x, y, size, c) { lines.push(["t", string(text), Math.round(x), Math.round(y), size, c]); },
		vnTextWidth(text, size) { ink.font = font(size); return ink.measureText(string(text)).width; },
		vnRect(x, y, w, h, c) { lines.push(["r", x, y, w, h, c]); },
		vnPicture(pixels, wide, high, x, y, w, h) {
			if (!images.has(pixels)) {
				const from = new Uint8Array(memory(), pixels, wide * high * 4), to = new ImageData(wide, high);
				for (let i = 0; i < from.length; i += 4) { to.data[i] = from[i + 2]; to.data[i + 1] = from[i + 1]; to.data[i + 2] = from[i]; to.data[i + 3] = 255; }
				const canvas = new OffscreenCanvas(wide, high);
				canvas.getContext("2d").putImageData(to, 0, 0);
				images.set(pixels, canvas);
			}
			lines.push(["p", pixels, x, y, w, h]);
		},
	};
	tell("Making the shaders ready", 0.08);
	const shadersReady = gpu.prepare(share => tell("Making the shaders ready", 0.08 + 0.8 * share)).then(() => mark("shaders"));
	shadersReady.catch(() => {});   // told of below, where they are waited for
	program = await create.default({ web: calls });
	mark("program");
	const pack = new Uint8Array(await start), sky = new Uint8Array(await stars);
	const list = Object.entries(manifest.assets).flatMap(([name, a]) => a.files.map(([file, size]) => `${name}\t${file} ${size}\n`)).join("");
	const at = program._malloc(pack.length), up = program._malloc(sky.length), text = program.stringToNewUTF8(list);
	new Uint8Array(memory()).set(pack, at);
	new Uint8Array(memory()).set(sky, up);
	if (light) program._vnLight();
	program._vnStart(text, at, pack.length, up, sky.length);
	// Browsers open six connections to a host, and only newer HTTP sends many requests through one.
	if (performance.getEntriesByType("resource").some(e => e.name.includes("manifest.json") && e.nextHopProtocol === "http/1.1")) program._vnLanes(6);
	if (asked.has("blind") || navigator.connection?.saveData) program._vnForesee(0);   // to measure what looking ahead brings, and for whoever saves data
	program._free(at); program._free(up); program._free(text);
	mark("started");
	await shadersReady;
	tell("Bringing the first world", 0.95);

	// ---- the list of things to see
	const box = $("list");
	const doors = $("groups");
	let group = -1, index = 0;
	for (const line of string(program._vnSights()).split("\n")) {
		if (line[0] === "G") {
			++group; index = 0;
			box.append(Object.assign(document.createElement("h3"), { textContent: line.slice(1) }));
			const door = document.createElement("button"), here = group;
			door.append(line.slice(1), document.createElement("small"));
			door.onclick = () => enter(here);
			doors.append(door);
		}
		if (line[0] !== "S") continue;
		const [name, about] = line.slice(1).split("\t"), button = document.createElement("button"), [g, i] = [group, index++];
		button.group = g;
		button.append(name, Object.assign(document.createElement("small"), { textContent: about }));
		// Whoever points at something is likely to go there: it is fetched from then on.
		button.onpointerenter = button.onfocus = () => program._vnExpect(g, i);
		button.onpointerleave = button.onblur = () => program._vnExpect(-1, -1);
		button.onclick = () => { program._vnGo(g, i); open(null); };
		box.append(button);
	}
	for (const [i, door] of [...doors.children].entries()) door.lastChild.textContent = `${[...box.querySelectorAll("button")].filter(b => b.group === i).length} to see`;
	// On a small screen one chooses a group first; words to search for look through all of them.
	let inside = -1;
	function sift() {
		const words = $("find").value.toLowerCase().split(/\s+/).filter(Boolean), closed = small.matches && !words.length;
		let title = null, any = false;
		for (const one of box.children) {
			if (one.tagName === "H3") { if (title) title.hidden = !any; title = one; any = false; continue; }
			one.hidden = closed ? one.group !== inside : !words.every(w => one.textContent.toLowerCase().includes(w));
			any ||= !one.hidden;
		}
		if (title) title.hidden = !any;
		const choosing = closed && inside < 0;
		doors.hidden = !choosing;
		box.hidden = choosing;
		$("back").hidden = !closed || choosing;
		$("where").textContent = closed && !choosing ? doors.children[inside].firstChild.textContent : "Things to see";
		box.classList.toggle("one", closed);
	}
	function enter(which) {
		const from = inside;
		inside = which;
		sift();
		box.scrollTop = 0;
		if (which < 0) doors.children[from]?.focus(); else $("back").focus();
	}
	$("find").oninput = sift;
	$("back").onclick = () => enter(-1);
	small.onchange = sift;
	sift();
	$("credits").textContent = "Maps and pictures: NASA, USGS, NOAA, ESA and their missions. Stars: HYG catalogue, CC BY-SA 4.0. Giant planets: Hubble OPAL, CC BY 4.0.";

	// ---- keys and mouse
	const key = (name, down) => { const p = program.stringToNewUTF8(name); program._vnKey(p, down); program._free(p); };
	const press = name => { key(name, 1); requestAnimationFrame(() => requestAnimationFrame(() => key(name, 0))); };
	const NAMES = { Escape: "Escape", Space: "SpaceBar", Tab: "Tab", Backspace: "BackSpace", Enter: "Enter", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", ShiftLeft: "LeftShift", ShiftRight: "RightShift",
		Period: "Period", Comma: "Comma", Equal: "Equals", Minus: "Hyphen", BracketLeft: "LeftBracket", BracketRight: "RightBracket" };
	const DIGITS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
	const nameOf = e => /^Key[A-Z]$/.test(e.code) ? e.code[3] : /^(Digit|Numpad)\d$/.test(e.code) ? DIGITS[e.code.at(-1)] : NAMES[e.code];
	function open(which) {
		for (const id of ["sights", "keys"]) {
			$(id).hidden = id !== which;
			document.querySelector(`[data-panel=${id}]`).setAttribute("aria-expanded", id === which);
		}
		// Not on a touch screen: its keyboard would cover the list.
		if (which !== "sights") picture.focus(); else if (matchMedia("(pointer: coarse)").matches) $("sights").focus(); else $("find").focus();
	}
	const isOpen = () => !$("sights").hidden || !$("keys").hidden;
	addEventListener("keydown", e => {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.code === "Escape" && isOpen()) { open(null); return; }
		if (e.target !== picture && e.target !== document.body) return;
		const name = nameOf(e);
		if (!name) return;
		e.preventDefault();
		if (name === "I") { if (!e.repeat) open(isOpen() ? null : "sights"); return; }
		if (!e.repeat) key(name, 1);
	});
	addEventListener("keyup", e => { const name = nameOf(e); if (name) key(name, 0); });
	addEventListener("blur", () => program._vnRelease_All());
	const BUTTONS = ["LeftMouseButton", "MiddleMouseButton", "RightMouseButton"];
	const fingers = new Map();
	let apart = 0;
	picture.oncontextmenu = e => e.preventDefault();
	picture.onpointerdown = e => {
		picture.focus();
		picture.setPointerCapture(e.pointerId);
		fingers.set(e.pointerId, [e.clientX, e.clientY]);
		if (fingers.size === 1) key(BUTTONS[e.button] ?? BUTTONS[0], 1); else { key(BUTTONS[0], 0); apart = 0; }
	};
	picture.onpointermove = e => {
		const was = fingers.get(e.pointerId);
		if (!was) return;
		fingers.set(e.pointerId, [e.clientX, e.clientY]);
		if (fingers.size === 1) program._vnMouse(e.clientX - was[0], e.clientY - was[1]);
		else if (fingers.size === 2) {
			const [a, b] = [...fingers.values()], now = Math.hypot(a[0] - b[0], a[1] - b[1]);
			if (apart && Math.abs(now - apart) > 24) { key(now > apart ? "MouseScrollUp" : "MouseScrollDown", 2); apart = now; }
			apart ||= now;
		}
	};
	picture.onpointerup = picture.onpointercancel = e => { fingers.delete(e.pointerId); for (const b of BUTTONS) key(b, 0); };
	let rolled = 0;
	picture.addEventListener("wheel", e => {
		e.preventDefault();
		rolled += e.deltaMode ? e.deltaY * 40 : e.deltaY;
		if (Math.abs(rolled) > 30) { key(rolled < 0 ? "MouseScrollUp" : "MouseScrollDown", 2); rolled = 0; }
	}, { passive: false });
	for (const button of document.querySelectorAll("[data-key]")) button.onclick = () => { press(button.dataset.key); picture.focus(); };
	for (const button of document.querySelectorAll("[data-panel]")) button.onclick = () => open($(button.dataset.panel).hidden ? button.dataset.panel : null);
	for (const button of document.querySelectorAll("[data-close]")) button.onclick = () => open(null);
	$("full").onclick = () => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); picture.focus(); };

	// ---- pictures
	let state = null;
	const MOST = light ? 1.3e6 : 2560 * 1600;   // finer than this costs more than it shows
	function fit() {
		const dots = Math.min(devicePixelRatio, Math.sqrt(MOST / (innerWidth * innerHeight)));
		const wide = Math.max(Math.round(innerWidth * dots), 64), high = Math.max(Math.round(innerHeight * dots), 64);
		if (picture.width !== wide || picture.height !== high) { picture.width = writing.width = wide; picture.height = writing.height = high; drawn = ""; }
	}
	let before = performance.now();
	function frame(now) {
		fit();
		const seconds = asked.has("hurry") && state?.travelling ? 0.1 : Math.min(Math.max((now - before) / 1000, 0.001), 0.1);   // hurry: journeys pass quickly, for checks
		before = now;
		program._vnFrame(seconds, picture.width, picture.height, gpu.pictureMs(), asked.has("whole") ? 1 : 0);
		write();
		mark("picture");
		if (program.frames++ % 10 === 0) show();
	}
	program.frames = 0;
	function show() {
		state = JSON.parse(string(program._vnState()));
		if (!state.veiled && !marks.complete) { mark("complete"); marks.completeBytes = state.bytes; $("start").classList.add("over"); $("bar").hidden = false; picture.focus();
			if (!asked.has("cold")) fetch("drawn.json").then(r => r.json()).then(gpu.warm).then(() => mark("warm")).catch(e => console.warn(e));
		}
		if (state.lacking === 0 && marks.complete) mark("nothingLacking");
		const net = $("net");
		net.textContent = `${(state.bytes / 1e6).toFixed(1)} MB`;
		net.className = state.urgent ? "busy" : "";
		net.title = `Downloaded so far; ${(state.rate / 1e6).toFixed(1)} MB a second, ${state.requests} requests`;
		$("pause").textContent = state.paused ? "Go on" : "Pause";
	}
	const loop = now => { frame(now); if (!hold) requestAnimationFrame(loop); };
	let hold = false;
	requestAnimationFrame(loop);

	/** What is on the screen, with or without the text. In the same go as a picture is drawn: afterwards the browser has taken it away. */
	const taken = (type, text) => new Promise(done => requestAnimationFrame(now => {
		frame(now);
		const both = new OffscreenCanvas(picture.width, picture.height), pen = both.getContext("2d");
		pen.drawImage(picture, 0, 0);
		if (text) pen.drawImage(writing, 0, 0);
		both.convertToBlob({ type, quality: 0.95 }).then(b => { const r = new FileReader(); r.onload = () => done(r.result.split(",")[1]); r.readAsDataURL(b); });
	}));

	// For the checks in tools/.
	globalThis.atlas = {
		light, marks, problems, gpu, program, device, picture, press, key, taken,
		sights: () => [...box.querySelectorAll("h3")].map(h => { const all = []; for (let b = h.nextElementSibling; b?.tagName === "BUTTON"; b = b.nextElementSibling) all.push(b.firstChild.textContent); return [h.textContent, all]; }),
		text: () => JSON.parse(drawn || "[]").filter(l => l[0] === "t").map(l => l[1]),
		state: () => JSON.parse(string(program._vnState())),
		go: (g, i) => program._vnGo(g, i), expect: (g, i) => program._vnExpect(g, i),
		shot(about) { const p = program.stringToNewUTF8(JSON.stringify(about)), ok = program._vnShot(p); program._free(p); return ok; },
		hold(on) { const was = hold; hold = on; if (was && !on) requestAnimationFrame(loop); },
	};
}
main().catch(fail);
