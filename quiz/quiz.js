// The quiz: a map that stays on screen, with the camera gliding from country to country. A run covers every country or one
// continent; the countries outside it are greyed out.
// A wrong answer stays on the country; Skip sends it to the back of the line without counting a wrong answer. "Don't know" fills in
// the name and fails the country: it stays on screen for a moment, then the next one is asked, and it is not asked again.
const [LEFT, TOP, RIGHT, BOTTOM] = window.BOUNDS;
const RATIO = (BOTTOM - TOP) / (RIGHT - LEFT);
// Camera framing: how many times the country's own size is shown around it, and the closest it ever gets (in map units).
// A narrow screen is framed more tightly, so that countries are not too small to make out.
const FRAMING = {
	wide: { context: 3.2, closest: 130 },
	narrow: { context: 2.2, closest: 90 },
};
const REVEAL_MS = 1000; // how long a filled-in name is shown
const FLASH_MS = 1100; // how long a right answer flashes before the next country; matches #flash in style.css
const DOT = 4; // radius, in screen pixels, of the marker on a country too small to see (larger when it is the one asked)
const REACH = 3; // the view is at least this many times the distance to the nearest sizeable land
const WHOLE = {
	x: (LEFT + RIGHT) / 2,
	y: (TOP + BOTTOM) / 2,
	w: (RIGHT - LEFT) * 1.04,
};

const $ = (id) => document.getElementById(id);
const svg = $("map");
const guess = $("guess");

const make = (tag, attributes) => {
	const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
	for (const [key, value] of Object.entries(attributes))
		el.setAttribute(key, value);
	return el;
};
// Each place is a group: its outline and, for a tiny country, a dot that stays the same size on screen.
const dots = make("g", {});
const shapes = window.SHAPES.map((s) => {
	const el = make("g", {});
	el.append(make("path", { d: s.d }));
	if (!s.quiz) el.classList.add("other");
	if (s.dot) el.append(make("circle", { cx: s.dot[0], cy: s.dot[1] }));
	(s.dot ? dots : svg).append(el);
	return { ...s, el };
});
svg.append(dots); // above every outline
const circles = [...dots.querySelectorAll("circle")];
const countries = shapes.filter((s) => s.quiz);
let mode = ""; // the continent being played, or '' for all of them
let states = countries; // the countries asked in this mode
// Accents, spaces and punctuation do not matter: "sao tome and principe" is São Tomé and Príncipe.
const letters = (text) =>
	text
		.normalize("NFD")
		.toLowerCase()
		.replace(/[^a-z]/g, "");
const byName = new Map(countries.map((s) => [letters(s.name), s])); // any country is an answer, in any mode

// ---- Suggestions: the list above the answer box ----
const list = $("suggestions");
let matches = [];
let active = -1; // the highlighted suggestion, which Enter answers

// Names that start with what was typed, then names with a later word that does ("korea"), each group alphabetical.
const suggest = (typed) => {
	const q = letters(typed);
	if (!q) return [];
	const rank = (name) => {
		const words = name.split(/[ -]/);
		const at = words.findIndex((_, i) =>
			letters(words.slice(i).join("")).startsWith(q),
		);
		return at < 0 ? -1 : Math.min(at, 1);
	};
	return states
		.map((s) => ({ name: s.name, rank: rank(s.name) }))
		.filter((m) => m.rank >= 0)
		.sort((a, z) => a.rank - z.rank || a.name.localeCompare(z.name))
		.map((m) => m.name);
};

const highlight = (index) => {
	active = index;
	[...list.children].forEach((item, i) =>
		item.setAttribute("aria-selected", i === index),
	);
	const item = list.children[index];
	if (item) {
		guess.setAttribute("aria-activedescendant", item.id);
		item.scrollIntoView({ block: "nearest" });
	} else guess.removeAttribute("aria-activedescendant");
};

const showSuggestions = (names) => {
	matches = names;
	list.replaceChildren(
		...names.map((name, i) => {
			const item = document.createElement("li");
			item.id = `suggestion-${i}`;
			item.setAttribute("role", "option");
			item.textContent = name;
			return item;
		}),
	);
	list.hidden = !names.length;
	guess.setAttribute("aria-expanded", names.length > 0);
	list.scrollTop = 0;
	highlight(names.length ? 0 : -1);
};

const closeSuggestions = () => showSuggestions([]);

// A filled-in name is only there to be read.
guess.addEventListener("beforeinput", (event) => {
	if (guess.classList.contains("revealed")) event.preventDefault();
});
guess.addEventListener("input", () => {
	if (!guess.classList.contains("revealed"))
		showSuggestions(suggest(guess.value));
});
guess.addEventListener("blur", closeSuggestions);
guess.addEventListener("keydown", (event) => {
	if (!matches.length) return;
	const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
	if (move) highlight((active + move + matches.length) % matches.length);
	else if (event.key === "Tab" && !event.shiftKey) {
		guess.value = matches[active]; // fill it in without answering
		closeSuggestions();
	} else if (event.key === "Escape") closeSuggestions();
	else return;
	event.preventDefault();
});
// Pressing on the list must not take focus from the box, which would close the list (and a phone's keyboard).
list.addEventListener("mousedown", (event) => event.preventDefault());
list.addEventListener("click", (event) => {
	const item = event.target.closest("li");
	if (!item) return;
	guess.value = item.textContent;
	closeSuggestions();
	$("answer").requestSubmit();
});

// ---- Camera ----
let view = { ...WHOLE }; // center and the width of map that must fit on screen
let frame = 0;

// "w" is a width in map units; the viewBox is widened or heightened to the window's shape so that w x w*RATIO always fits.
const draw = () => {
	const aspect = svg.clientWidth / svg.clientHeight || 1 / RATIO;
	const width = Math.max(view.w, view.w * RATIO * aspect);
	const height = width / aspect;
	svg.setAttribute(
		"viewBox",
		`${view.x - width / 2} ${view.y - height / 2} ${width} ${height}`,
	);
	const radius = (DOT * width) / (svg.clientWidth || width);
	for (const circle of circles)
		circle.setAttribute(
			"r",
			circle.parentNode.classList.contains("target") ? radius * 1.7 : radius,
		);
};

// Smooth zoom-and-pan (van Wijk and Nuij): far moves pull back, travel, then close in again.
const flight = (from, to) => {
	const rho = 1.3,
		rho2 = rho * rho,
		rho4 = rho2 * rho2;
	const dx = to.x - from.x,
		dy = to.y - from.y,
		d2 = dx * dx + dy * dy;
	if (d2 < 1e-6) {
		const S = Math.log(to.w / from.w) / rho;
		return {
			length: Math.abs(S),
			at: (t) => ({
				x: from.x + t * dx,
				y: from.y + t * dy,
				w: from.w * Math.exp(rho * t * S),
			}),
		};
	}
	const d = Math.sqrt(d2);
	const b0 = (to.w ** 2 - from.w ** 2 + rho4 * d2) / (2 * from.w * rho2 * d);
	const b1 = (to.w ** 2 - from.w ** 2 - rho4 * d2) / (2 * to.w * rho2 * d);
	const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
	const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
	const S = (r1 - r0) / rho;
	return {
		length: Math.abs(S),
		at: (t) => {
			const s = t * S;
			const u =
				(from.w / (rho2 * d)) *
				(Math.cosh(r0) * Math.tanh(rho * s + r0) - Math.sinh(r0));
			return {
				x: from.x + u * dx,
				y: from.y + u * dy,
				w: (from.w * Math.cosh(r0)) / Math.cosh(rho * s + r0),
			};
		},
	};
};

const flyTo = (to) => {
	cancelAnimationFrame(frame);
	const path = flight({ ...view }, to);
	const duration = Math.min(1700, Math.max(600, path.length * 800));
	let start;
	const step = (now) => {
		start ??= now;
		const t = Math.min(1, (now - start) / duration);
		view =
			t < 1
				? path.at(t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)
				: { ...to };
		draw();
		if (t < 1) frame = requestAnimationFrame(step);
	};
	frame = requestAnimationFrame(step);
};

const framing = ({ center: [x, y], size: [w, h], reach }) => {
	const { context, closest } =
		svg.clientWidth < 600 ? FRAMING.narrow : FRAMING.wide;
	const width = Math.min(
		WHOLE.w,
		Math.max(closest, REACH * reach, context * Math.max(w, h / RATIO)),
	);
	// Keep the camera over the map rather than past its edge.
	const clamp = (v, half, min, max) =>
		half * 2 >= max - min
			? (min + max) / 2
			: Math.min(max - half + 40, Math.max(min + half - 40, v));
	return {
		x: clamp(x, width / 2, LEFT, RIGHT),
		y: clamp(y, (width * RATIO) / 2, TOP, BOTTOM),
		w: width,
	};
};

// The whole map, or the continent being played.
const home = () => {
	if (!mode) return { ...WHOLE };
	const [left, top, right, bottom] = window.VIEWS[mode];
	return {
		x: (left + right) / 2,
		y: (top + bottom) / 2,
		w: Math.max(right - left, (bottom - top) / RATIO),
	};
};

new ResizeObserver(draw).observe(svg);

// Keep the page to the part of the screen that can be seen. Some phone browsers (iOS Safari among them) lay the on-screen
// keyboard over the page instead of resizing it, which would hide the answer box or scroll the map away.
const viewport = window.visualViewport;
const fitPage = () => {
	if (viewport.scale > 1.01) return; // pinch-zoomed: leave the page alone
	document.body.style.height = `${viewport.height}px`;
	document.body.style.transform = viewport.offsetTop
		? `translateY(${viewport.offsetTop}px)`
		: "";
};
if (viewport) {
	viewport.addEventListener("resize", fitPage);
	viewport.addEventListener("scroll", fitPage);
}

// ---- Game ----
let queue = []; // countries still to be asked; queue[0] is the current one
let tally = new Map(); // country -> { wrong, skips }, for countries not named straight away
let failed = new Set(); // given up on
let busy = false; // an answer is being shown, and the next country has not been asked yet
let pause = 0; // the timer that ends that
let wrong = 0;
let started = 0;
let timer = 0;

const shuffle = (list) => {
	const out = [...list];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
};

const clock = () => {
	const s = Math.floor((Date.now() - started) / 1000);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const say = (text, tone = "") => {
	$("feedback").textContent = text;
	$("feedback").className = tone;
};

const flash = (text) => {
	const el = $("flash");
	el.classList.remove("show");
	el.textContent = text;
	void el.offsetWidth; // restarts the animation
	el.classList.add("show");
};

const stats = () => {
	$("done").textContent = states.length - queue.length;
	$("total").textContent = states.length;
	$("wrong").textContent = wrong;
	$("time").textContent = clock();
};

// While an answer is on show, nothing can be done until the next country comes.
const setBusy = (on) => {
	busy = on;
	$("submit").disabled = on;
	$("giveup").disabled = on;
	$("skip").disabled = on || queue.length < 2;
};

const ask = () => {
	const state = queue[0];
	setBusy(false);
	guess.classList.remove("revealed");
	state.el.classList.remove("skipped");
	state.el.classList.add("target");
	// Drawn after the others of its kind, so its outline is on top; the dots stay above every outline.
	if (state.dot) dots.append(state.el);
	else svg.insertBefore(state.el, dots);
	flyTo(framing(state));
};

const skip = () => {
	if (busy || queue.length < 2) return;
	count(queue[0], "skips");
	queue[0].el.classList.replace("target", "skipped");
	queue.push(queue.shift()); // to the back of the line
	guess.value = "";
	closeSuggestions();
	say("Skipped. This one will come back.");
	ask();
	guess.focus();
};

const giveUp = () => {
	const state = queue[0];
	if (!state || busy) return;
	failed.add(state);
	closeSuggestions();
	guess.value = state.name;
	setBusy(true);
	guess.classList.add("revealed");
	say(`It’s ${state.name}.`);
	guess.focus();
	pause = setTimeout(() => {
		say("");
		guess.value = "";
		settle("failed");
		next();
	}, REVEAL_MS);
};

const count = (state, key) => {
	const entry = tally.get(state) ?? { wrong: 0, skips: 0 };
	entry[key]++;
	tally.set(state, entry);
};

// Takes the current country, which has been named or failed, out of the line and colors it in.
const settle = (outcome) => {
	queue.shift().el.classList.replace("target", outcome);
	stats();
};

const next = () => {
	if (queue.length) ask();
	else finish();
};

const reset = () => {
	clearInterval(timer);
	clearTimeout(pause);
	$("flash").classList.remove("show");
	for (const s of countries)
		s.el.classList.remove("target", "found", "failed", "skipped");
	say("");
	guess.value = "";
	closeSuggestions();
	setBusy(false);
	guess.classList.remove("revealed");
};

// Switches to a continent ('' for all): the countries outside it are drawn like other land.
const setMode = (continent) => {
	mode = continent;
	states = mode ? countries.filter((s) => s.continent === mode) : countries;
	for (const s of countries)
		s.el.classList.toggle("other", Boolean(mode) && s.continent !== mode);
	$("title").textContent = mode
		? `Name the Countries · ${mode}`
		: "Name the Countries";
};

const start = () => {
	reset();
	queue = shuffle(states);
	tally = new Map();
	failed = new Set();
	wrong = 0;
	started = Date.now();
	timer = setInterval(stats, 500);
	$("menu").hidden = $("results").hidden = true;
	$("stats").hidden = $("answer").hidden = false;
	stats();
	ask();
	guess.focus();
};

const showMenu = () => {
	reset();
	setMode("");
	$("stats").hidden = $("answer").hidden = $("results").hidden = true;
	$("menu").hidden = false;
	flyTo(home());
};

const cell = (text) => {
	const td = document.createElement("td");
	td.textContent = text;
	return td;
};

// One row for each country that was failed or took more than one go: failures first, then the most wrong answers and skips.
const troubleRows = () =>
	states
		.filter((s) => failed.has(s) || tally.has(s))
		.map((s) => ({
			name: s.name,
			gaveUp: failed.has(s),
			wrong: 0,
			skips: 0,
			...tally.get(s),
		}))
		.sort(
			(a, z) =>
				z.gaveUp - a.gaveUp ||
				z.wrong - a.wrong ||
				z.skips - a.skips ||
				a.name.localeCompare(z.name),
		)
		.map((entry) => {
			const row = document.createElement("tr");
			const tag = document.createElement("span");
			tag.className = `tag ${entry.gaveUp ? "failed" : "found"}`;
			tag.textContent = entry.gaveUp ? "Didn’t know" : "Named";
			const result = cell("");
			result.append(tag);
			row.append(
				cell(entry.name),
				cell(entry.wrong || "–"),
				cell(entry.skips || "–"),
				result,
			);
			return row;
		});

const finish = () => {
	clearInterval(timer);
	$("answer").hidden = true;
	$("results").hidden = false;
	const rows = troubleRows();
	//  $('r-title').textContent = `All ${states.length} done`;
	$("r-named").textContent = `${states.length - failed.size}/${states.length}`;
	$("r-first").textContent = states.length - rows.length;
	$("r-wrong").textContent = wrong;
	$("r-time").textContent = clock();
	$("rows").replaceChildren(...rows);
	$("trouble").hidden = !rows.length;
	$("perfect").hidden = rows.length > 0;
	$("trouble").scrollTop = 0;
	flyTo(home());
	$("again").focus();
};

const submit = (event) => {
	event.preventDefault();
	const state = queue[0];
	if (busy) return; // anything typed ahead stays in the box for the next country
	// With the list open, the answer is the highlighted suggestion.
	const typed = letters(matches[active] ?? guess.value);
	if (!state || !typed) return;
	closeSuggestions();
	const named = byName.get(typed);
	guess.classList.remove("shake");
	void guess.offsetWidth; // restarts the animation
	// A typo is not counted: only the name of some country is treated as an answer.
	if (!named) {
		guess.classList.add("shake");
		say("That isn’t a country name. Check the spelling.", "bad");
		guess.select();
		return;
	}
	guess.value = "";
	if (named !== state) {
		wrong++;
		count(state, "wrong");
		guess.classList.add("shake");
		say(`Not ${named.name}. Try again.`, "bad");
		stats();
		return;
	}
	say(`Yes, ${state.name}.`, "good");
	flash(state.name);
	settle("found");
	setBusy(true);
	pause = setTimeout(next, FLASH_MS);
};

$("answer").addEventListener("submit", submit);
// Pressing these or the map must not take focus from the answer box, which would close a phone's keyboard.
for (const el of [$("submit"), $("skip"), $("giveup"), svg])
	el.addEventListener("mousedown", (event) => event.preventDefault());
$("skip").addEventListener("click", skip);
$("giveup").addEventListener("click", giveUp);
for (const button of document.querySelectorAll("[data-mode]")) {
	const continent = button.dataset.mode;
	button.querySelector("small").textContent = countries.filter(
		(s) => !continent || s.continent === continent,
	).length;
	button.addEventListener("click", () => {
		setMode(continent);
		start();
	});
}
$("change").addEventListener("click", showMenu);
$("quit").addEventListener("click", showMenu);
$("again").addEventListener("click", start);
draw();
