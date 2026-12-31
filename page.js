// The page around the atlas: brings what it needs to start, hands on keys and mouse, fetches what the program asks for, and
// writes its text over the picture.
import { getDevice, makeGpu, unpackShaders, Unfit } from "./gpu.js";

const $ = id => document.getElementById(id);
const asked = new URLSearchParams(location.search);
const picture = $("picture"), writing = $("writing"), ink = writing.getContext("2d");
const marks = { begin: performance.now() };
const mark = name => { marks[name] ??= Math.round(performance.now() - marks.begin); };
const DATA = "data/";
/** A phone gets less of everything (GVNLight): ?light and ?light=0 choose. */
const light = asked.has("light") ? asked.get("light") !== "0" : matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 600;
/** Fingers instead of keys and a mouse. */
const touch = matchMedia("(pointer: coarse)");

/** Visits are counted by GoatCounter, without cookies: one for each tab, and one more event once the first picture is there. Only the
 *  published page counts, and not when a check drives it. The code is the account's name there; without one nothing is sent. */
const COUNTER = { host: "lukmusial.github.io", code: "superluminal" };
const counting = COUNTER.code !== "" && location.hostname === COUNTER.host && !navigator.webdriver;
function count(name, about) {
	if (!counting || sessionStorage[`counted ${name}`]) return;   // the page may load again by itself: closeOff, lost
	sessionStorage[`counted ${name}`] = 1;
	navigator.sendBeacon(`https://${COUNTER.code}.goatcounter.com/count?${new URLSearchParams({ p: name, ...about })}`);
}

function tell(text, share) { $("says").textContent = text; if (share !== undefined) $("share").value = share; }
function fail(error) {
	console.error(error);
	const unfit = error instanceof Unfit;
	tell(unfit ? `${error.message} It needs a recent Chrome, Edge or Safari on a computer with a graphics processor.` : error.message ?? String(error));
	$("share").hidden = true;
	$("again").hidden = unfit;
	$("bar").hidden = true;
	$("start").classList.remove("over");
}

/** The browser has lost the graphics processor, mostly because its own graphics process has died. While starting, the page tries once
 *  more by itself, and makes the shaders one at a time then; later it asks, as starting again leads back to Earth. */
function avoided() { try { return JSON.parse(localStorage.died ?? "{}"); } catch { return {}; } }
/** Where one was last sent from the list of sights: [group, number, name]. After a loss on the way there the page goes on to it. */
let aim = null;
/** What was done lately, and when, in ms: shown when the graphics processor is lost, as nothing else tells why. */
const notes = [], jot = text => { if (notes.push(`${Math.round(performance.now() - marks.begin)} ${text.replace(/BODIES_CS1_|USE_/g, "")}`) > 40) notes.shift(); };
let gone = false, chip = "", making = () => ["", 0];   // the shader that is being made, and how long its text is
function lost(reason) {
	if (gone) return;
	gone = true;
	console.error(`The graphics processor was lost: ${reason}`);
	// A shader it dies of twice is not tried again; gpu.js does with less then.
	const [culprit, length] = making(), fails = avoided(), [before, times] = fails[culprit] ?? [];
	if (culprit) localStorage.died = JSON.stringify({ ...fails, [culprit]: [length, before === length ? times + 1 : 1] });
	jot(`lost: ${reason}`);
	const story = (sessionStorage.story ? sessionStorage.story + "\n" : "") + notes.slice(-9).join("; ");
	// Once only: after two losses within minutes Chrome gives the page no graphics processor for a while.
	const tries = +(sessionStorage.tries ?? 0), alone = Date.now() - (sessionStorage.lostAt ?? 0) > 180000;
	sessionStorage.lostAt = Date.now();
	if (marks.complete && culprit && alone) {
		// A driver that dies of a shader now and then is likely to make it, or a smaller one, the next time.
		sessionStorage.gently = 1;
		sessionStorage.story = story;
		if (aim) sessionStorage.aim = JSON.stringify(aim);
		tell(`The browser lost the graphics processor. Starting again${aim ? `, then on to ${aim[2]}` : ""}`, 0);
		$("start").classList.remove("over");
		$("bar").hidden = true;
		setTimeout(() => location.reload(), 1500);
		return;
	}
	if (!marks.complete && (!sessionStorage.gently || culprit) && tries < 1) {
		sessionStorage.gently = 1;
		sessionStorage.tries = tries + 1;
		sessionStorage.story = story;
		tell("The browser lost the graphics processor. Trying once more");
		setTimeout(() => location.reload(), 1500);   // the browser needs a moment to start it again
	} else {
		sessionStorage.gently = 1;
		sessionStorage.tries = 0;
		fail(new Error("The browser lost the graphics processor. Please wait two minutes before you start again."));
		$("detail").textContent = [chip, `${culprit} ${length ?? ""}`, story].join("\n");
		sessionStorage.story = "";
	}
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
	count("/", { t: "Superluminal, the atlas", r: document.referrer, s: [screen.width, screen.height, devicePixelRatio].join() });
	await closeOff();
	tell("Looking at the graphics processor", 0.03);
	const [device, manifest, shaders, create] = await Promise.all([
		getDevice(),
		fetch(`${DATA}manifest.json`).then(r => { if (!r.ok) throw new Error("The atlas's data is missing."); return r.json(); }),
		fetch("shaders.bin").then(r => unpackShaders(r.body)),
		import("./atlas.js"),
	]);
	mark("files");
	device.lost.then(l => { if (l.reason !== "destroyed") lost(l.message); });
	const problems = [];
	device.onuncapturederror = e => { if (problems.push(e.error.message) < 20) console.error(e.error.message); };
	const start = fetch(DATA + manifest.start[0]).then(r => new Response(r.body.pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
	const stars = fetch(DATA + manifest.assets["MilkyWay/stars"].files[0][0]).then(r => r.arrayBuffer());

	const context = picture.getContext("webgpu"), format = navigator.gpu.getPreferredCanvasFormat();
	const configure = () => context.configure({ device, format, alphaMode: "opaque", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
	const gently = !!sessionStorage.gently || light || touch.matches || asked.has("gently");
	let program = null;
	const memory = () => program.wasmMemory.buffer;
	const gpu = makeGpu(device, context, format, shaders, memory, gently, avoided(), jot);
	chip = [device.adapterInfo?.vendor, device.adapterInfo?.architecture].filter(Boolean).join(", ");
	making = () => [gpu.making(), shaders[`${gpu.making()}_VN_LIGHT1`]?.code.length ?? shaders[gpu.making()]?.code.length];
	if (gpu.without.length) $("without").textContent = `Left out or drawn more simply, as this device's graphics driver (${chip}) fails at it: ${gpu.without.join(", ")}.`;
	for (const name of ["gain", "bloom"]) if (asked.has(name)) gpu.post.settings[name] = +asked.get(name);

	// ---- rest: where nothing moves nothing is drawn, which spares a battery
	let stirred = 0;
	const stir = () => { stirred = performance.now(); };
	for (const type of ["pointerdown", "pointerup", "wheel", "keydown", "keyup", "resize", "focus"]) addEventListener(type, stir, { capture: true, passive: true });
	addEventListener("pointermove", e => { if (e.buttons) stir(); }, { capture: true, passive: true });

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
		stir();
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
	// Gently: they alone, without the program's start, the screen or even the bar beside them. An Adreno 8xx lost the graphics processor
	// while they were made beside all that, and made each of them without trouble on a page that did nothing else.
	if (gently) await new Promise(r => setTimeout(r, 300));
	const shadersReady = gpu.prepare(share => { if (!gently) tell("Making the shaders ready", 0.08 + 0.8 * share); }).then(() => mark("shaders"));
	shadersReady.catch(() => {});   // told of below, where they are waited for
	if (gently) await shadersReady;
	jot("shaders ready");
	configure();
	tell("Starting the program", 0.88);
	program = await create.default({ web: calls });
	mark("program");
	jot("program there");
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
	jot("program started");
	await shadersReady;
	tell("Bringing the first world", 0.95);

	// ---- lists to choose from: groups of entries { name, about, of, go, expect }
	function chooser(panel) {
		const at = kind => panel.querySelector(kind), box = at(".list"), doors = at(".groups"), find = at(".find"), title = at("h2").textContent;
		// One chooses a group first; words to search for look through all of them.
		let inside = null;
		function sift() {
			const words = find.value.toLowerCase().split(/\s+/).filter(Boolean), closed = !words.length;
			let head = null, any = false;
			for (const one of box.children) {
				if (one.tagName === "H3") { if (head) head.hidden = !any; head = one; any = false; continue; }
				one.hidden = closed ? one.group !== inside : !words.every(w => one.words.includes(w));
				any ||= !one.hidden;
			}
			if (head) head.hidden = !any;
			const choosing = closed && inside === null;
			doors.hidden = !choosing;
			box.hidden = choosing;
			at(".back").hidden = !closed || choosing;
			at("h2").textContent = closed && !choosing ? inside : title;
			box.classList.toggle("one", closed);
		}
		function enter(which) {
			const from = inside;
			inside = which;
			sift();
			box.scrollTop = 0;
			if (which === null) [...doors.children].find(d => d.group === from)?.focus(); else at(".back").focus();
		}
		/** Many: says how many there are. Also: whether a group's name counts as a word of its entries. */
		function fill(groups, many, also) {
			box.replaceChildren();
			doors.replaceChildren();
			for (const { name: group, entries } of groups) {
				box.append(Object.assign(document.createElement("h3"), { textContent: group }));
				const door = Object.assign(document.createElement("button"), { group, onclick: () => enter(group) });
				door.append(group, Object.assign(document.createElement("small"), { textContent: many(entries.length) }));
				doors.append(door);
				for (const { name, about, of, go, expect } of entries) {
					const words = `${name} ${of ?? ""} ${about} ${also ? group : ""}`.toLowerCase();
					const button = Object.assign(document.createElement("button"), { group, words, onclick() { go(); open(null); } });
					button.append(name, of ? `, ${of}` : "", Object.assign(document.createElement("small"), { textContent: about }));
					// Whoever points at something is likely to go there: it is fetched from then on.
					if (expect) { button.onpointerenter = button.onfocus = () => expect(true); button.onpointerleave = button.onblur = () => expect(false); }
					box.append(button);
				}
			}
			if (!groups.some(g => g.name === inside)) inside = null;
			sift();
		}
		find.oninput = sift;
		at(".back").onclick = () => enter(null);
		return { fill };
	}
	/** Lines "G group" and "S name, tab, more" as the program gives them. */
	function groupsOf(lines, entry) {
		const groups = [];
		for (const line of lines.split("\n")) {
			if (line[0] === "G") groups.push({ name: line.slice(1), entries: [] });
			else if (line[0] === "S") { const { entries } = groups.at(-1); entries.push(entry(line.slice(1).split("\t"), groups.length - 1, entries.length)); }
		}
		return groups;
	}

	const sights = groupsOf(string(program._vnSights()), ([name, about, of], g, i) => ({ name, about, of, go: () => { aim = [g, i, name]; program._vnGo(g, i); }, expect: on => on ? program._vnExpect(g, i) : program._vnExpect(-1, -1) }));
	chooser($("sights")).fill(sights, n => `${n} to see`);

	// The dates are those of the system one is in, counted from the time it is there, so they are looked for whenever the list opens.
	const dates = chooser($("dates")), note = $("dates").querySelector(".note");
	const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
	const written = date => {
		const found = /^(.+)-(\d+)-(\d+) (.+)$/.exec(date);
		if (!found) return date;   // long ago there are no days of the month
		const [, year, month, day, time] = found;
		return `${+day} ${MONTHS[month - 1]} ${+year}, ${time}`;
	};
	let looking = 0;
	function tellDates(text, home = false) { note.hidden = !text; note.firstElementChild.textContent = text; $("home").hidden = !home; }
	function lookForDates() {
		const mine = ++looking;
		tellDates("Looking ahead");
		$("dates").classList.add("busy");
		program._vnLookForDates();
		const ask = () => {
			if (mine !== looking || $("dates").hidden) return;
			const lines = string(program._vnDates());
			if (!lines) { setTimeout(ask, 50); return; }
			const groups = groupsOf(lines, ([name, date, index]) => ({ name, about: written(date), go: () => { aim = null; program._vnShowDate(+index); } }));
			dates.fill(groups, n => n === 1 ? "1 date" : `${n} dates`, true);
			$("dates").classList.remove("busy");
			const system = lines.slice(1, lines.indexOf("\n"));
			if (groups.length) tellDates(""); else tellDates(`No dates are known for ${system}.`, system !== "Solar System");
		};
		ask();
	}
	$("home").onclick = () => { aim = null; press("L"); open(null); };
	for (const one of document.querySelectorAll(".credits")) one.textContent = "Maps and pictures: NASA, USGS, NOAA, ESA and their missions. Stars: HYG catalogue, CC BY-SA 4.0. Giant planets: Hubble OPAL, CC BY 4.0." + (COUNTER.code ? " Visits are counted with GoatCounter, without cookies." : "");

	// ---- keys and mouse
	const key = (name, down) => { stir(); const p = program.stringToNewUTF8(name); program._vnKey(p, down); program._free(p); };
	const press = name => { key(name, 1); requestAnimationFrame(() => requestAnimationFrame(() => key(name, 0))); };
	const NAMES = { Escape: "Escape", Space: "SpaceBar", Tab: "Tab", Backspace: "BackSpace", Enter: "Enter", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", ShiftLeft: "LeftShift", ShiftRight: "RightShift",
		Period: "Period", Comma: "Comma", Equal: "Equals", Minus: "Hyphen", BracketLeft: "LeftBracket", BracketRight: "RightBracket" };
	const DIGITS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
	const nameOf = e => /^Key[A-Z]$/.test(e.code) ? e.code[3] : /^(Digit|Numpad)\d$/.test(e.code) ? DIGITS[e.code.at(-1)] : NAMES[e.code];
	const PANELS = ["sights", "dates", "keys", "more"];
	function open(which) {
		for (const id of PANELS) {
			$(id).hidden = id !== which;
			document.querySelector(`[data-panel=${id}]`).setAttribute("aria-expanded", id === which);
		}
		// Not on a touch screen: its keyboard would cover the list.
		const find = which && $(which).querySelector(".find");
		if (!find) picture.focus(); else if (touch.matches) $(which).focus(); else find.focus();
		if (which === "dates") lookForDates();
	}
	const isOpen = () => PANELS.some(id => !$(id).hidden);
	addEventListener("keydown", e => {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.code === "Escape" && isOpen()) { open(null); return; }
		if (e.target !== picture && e.target !== document.body) return;
		const name = nameOf(e);
		if (!name) return;
		e.preventDefault();
		if (name === "I" || name === "J") { if (!e.repeat) open(isOpen() ? null : name === "I" ? "sights" : "dates"); return; }
		if (!e.repeat) key(name, 1);
	});
	addEventListener("keyup", e => { const name = nameOf(e); if (name) key(name, 0); });
	addEventListener("blur", () => program._vnRelease_All());
	const BUTTONS = ["LeftMouseButton", "MiddleMouseButton", "RightMouseButton"];
	const fingers = new Map();
	let apart = 0, middle = null, pair = "";   // two fingers: how far apart and where between them, and what they are doing
	const between = () => { const [a, b] = [...fingers.values()]; return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, far: Math.hypot(a[0] - b[0], a[1] - b[1]) }; };
	picture.oncontextmenu = e => e.preventDefault();
	picture.onpointerdown = e => {
		picture.focus();
		picture.setPointerCapture(e.pointerId);
		fingers.set(e.pointerId, [e.clientX, e.clientY]);
		if (fingers.size === 1) key(BUTTONS[e.button] ?? BUTTONS[0], 1); else { for (const b of BUTTONS) key(b, 0); pair = ""; middle = between(); apart = middle.far; }
	};
	picture.onpointermove = e => {
		const was = fingers.get(e.pointerId);
		if (!was) return;
		fingers.set(e.pointerId, [e.clientX, e.clientY]);
		if (fingers.size === 1) program._vnMouse(e.clientX - was[0], e.clientY - was[1]);
		else if (fingers.size === 2) {
			const now = between();
			// Whatever they do first, they go on doing: one cannot hold them quite the same way apart while looking around.
			if (!pair && Math.abs(now.far - apart) > 24) pair = "closer";
			if (!pair && Math.hypot(now.x - middle.x, now.y - middle.y) > 24) { pair = "look"; middle = now; key(BUTTONS[2], 1); }
			if (pair === "closer" && Math.abs(now.far - apart) > 24) { key(now.far > apart ? "MouseScrollUp" : "MouseScrollDown", 2); apart = now.far; }
			if (pair === "look") { program._vnMouse(now.x - middle.x, now.y - middle.y); middle = now; }
		}
	};
	picture.onpointerup = picture.onpointercancel = e => { fingers.delete(e.pointerId); for (const b of BUTTONS) key(b, 0); };
	let rolled = 0;
	picture.addEventListener("wheel", e => {
		e.preventDefault();
		rolled += e.deltaMode ? e.deltaY * 40 : e.deltaY;
		if (Math.abs(rolled) > 30) { key(rolled < 0 ? "MouseScrollUp" : "MouseScrollDown", 2); rolled = 0; }
	}, { passive: false });
	for (const button of document.querySelectorAll("[data-key]")) button.onclick = () => { press(button.dataset.key); if ("leave" in button.dataset) open(null); else picture.focus(); };
	for (const button of document.querySelectorAll("[data-hold]")) {
		button.onpointerdown = e => { button.setPointerCapture(e.pointerId); key(button.dataset.hold, 1); };
		button.onpointerup = button.onpointercancel = button.onlostpointercapture = () => key(button.dataset.hold, 0);
	}
	$("more").oncontextmenu = e => e.preventDefault();   // from holding a button
	for (const button of document.querySelectorAll("[data-panel]")) button.onclick = () => open($(button.dataset.panel).hidden ? button.dataset.panel : null);
	for (const button of document.querySelectorAll("[data-close]")) button.onclick = () => open(null);
	for (const button of document.querySelectorAll("[data-full]")) {
		button.hidden = !document.fullscreenEnabled;   // an iPhone gives it to films only
		button.onclick = () => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); picture.focus(); };
	}
	function hands() {
		document.body.classList.toggle("touch", touch.matches);
		program._vnHasKeys(touch.matches ? 0 : 1);
		if (isOpen()) open(null);
	}
	touch.addEventListener("change", hands);
	hands();

	// ---- pictures
	let state = null;
	const MOST = light ? 1.3e6 : 2560 * 1600;   // finer than this costs more than it shows
	function fit() {
		const dots = Math.min(devicePixelRatio, Math.sqrt(MOST / (innerWidth * innerHeight)));
		const wide = Math.max(Math.round(innerWidth * dots), 64), high = Math.max(Math.round(innerHeight * dots), 64);
		if (picture.width !== wide || picture.height !== high) { picture.width = writing.width = wide; picture.height = writing.height = high; drawn = ""; program._vnLeastText(0.75 * dots); }   // some 12 points: a phone held sideways is low
	}
	let before = performance.now();
	function frame(now, resting = 0) {
		fit();
		const passed = (now - before) / 1000;
		const seconds = asked.has("hurry") && state?.travelling ? 0.1 : passed > 0.5 ? 0.016 : Math.min(Math.max(passed, 0.001), 0.1);   // hurry: journeys pass quickly, for checks
		before = now;
		program._vnFrame(seconds, picture.width, picture.height, resting ? 0 : gpu.pictureMs(), asked.has("whole") ? 1 : 0);
		write();
		mark("picture");
		if (program.frames++ % 10 === 0) show();
	}
	program.frames = 0;
	function show() {
		state = JSON.parse(string(program._vnState()));
		if (!state.veiled && !marks.complete) { mark("complete"); marks.completeBytes = state.bytes; jot("first picture"); count("running", { t: "First picture shown", e: true }); $("start").classList.add("over"); $("bar").hidden = false; picture.focus(); gpu.open(); sessionStorage.tries = 0;
			if (sessionStorage.aim) {
				const [group, number, name] = JSON.parse(sessionStorage.aim);
				delete sessionStorage.aim;
				if (sights[group]?.entries[number]?.name === name) sights[group].entries[number].go();
			}
			if (!asked.has("cold") && !gently) fetch("drawn.json").then(r => r.json()).then(gpu.warm).then(() => mark("warm")).catch(e => console.warn(e));
		}
		if (state.lacking === 0 && marks.complete) mark("nothingLacking");
		$("pause").textContent = state.trip ? "Skip" : state.paused ? "Go on" : "Pause";
		for (const button of document.querySelectorAll("[data-state]")) button.setAttribute("aria-pressed", !!state[button.dataset.state]);
		for (const button of document.querySelectorAll("[data-needs]")) button.hidden = !state[button.dataset.needs];
	}
	/** As often as the screen shows pictures; where next to nothing moves 20 times a second, and where nothing does every ten seconds, in case something was missed.
	 *  Only after a second of rest: until then pictures are still being put together into a sharper one. */
	const loop = now => {
		if (gone) return;
		if (!hold) requestAnimationFrame(loop);
		if (gpu.lacking()) { if (marks.complete) $("wait").hidden = false; before = stirred = now; return; }
		if (!$("wait").hidden) $("wait").hidden = true;
		if (++shown % program._vnShowings(display(now))) return;   // the picture there is stays for another showing
		const rests = asked.has("restless") ? 0 : program._vnRest();
		if (!rests) stirred = now;
		const resting = now - stirred > 1000 ? rests : 0;
		if (!resting || now - before > (resting === 2 ? 1e4 : 45)) frame(now, resting);
	};
	let hold = false, shown = 0, last = 0, hz = 0;
	/** How often the display shows a picture, a second: from the shorter ones of the last 120 waits, and the best of five such rounds, as heavy
	 *  views stretch them. 0 until it is known. */
	const waits = [], rounds = [], RATES = [30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 240];
	function display(now) {
		if (now > last && now - last < 100) waits.push(now - last);
		last = now;
		if (waits.length >= 120) {
			waits.sort((a, b) => a - b);
			rounds.push(1000 / waits[30]);
			waits.length = 0;
			if (rounds.length > 5) rounds.shift();
			const found = Math.max(...rounds);
			hz = RATES.find(rate => Math.abs(found / rate - 1) < 0.04) || Math.round(found);
		}
		return hz;
	}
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
		sights: () => sights.map(g => [g.name, g.entries.map(e => e.name)]),
		text: () => JSON.parse(drawn || "[]").filter(l => l[0] === "t").map(l => l[1]),
		sizes: () => JSON.parse(drawn || "[]").filter(l => l[0] === "t").map(l => l[4] * 15.5),
		state: () => JSON.parse(string(program._vnState())),
		go: (g, i) => { stir(); program._vnGo(g, i); }, expect: (g, i) => program._vnExpect(g, i),
		shot(about) { stir(); const p = program.stringToNewUTF8(JSON.stringify(about)), ok = program._vnShot(p); program._free(p); return ok; },
		hold(on) { const was = hold; hold = on; if (was && !on) requestAnimationFrame(loop); },
	};
}
$("again").onclick = () => location.reload();
main().catch(async error => {
	if (error instanceof Unfit && sessionStorage.gently && navigator.gpu) {
		fail(new Error("After losing the graphics processor the browser does not give it to this page for a while. Please wait two minutes, then start again."));
		return;
	}
	// What was under way fails too when the processor is lost, and may do so before the loss itself is told.
	if (!(error instanceof Unfit)) await new Promise(r => setTimeout(r, 300));
	if (gone) return;
	if (error instanceof DOMException && error.name === "OperationError") lost(error.message); else fail(error);
});
