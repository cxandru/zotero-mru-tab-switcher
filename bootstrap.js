/* eslint-disable no-undef */
// MRU Tab Switcher for Zotero 7/8 — prototype
//
// Ctrl+Tab / Ctrl+Shift+Tab cycle the window's tabs in most-recently-used order.
// While Ctrl is held: Tab = forward, Shift+Tab = backward, arrows also work,
// a click on any title commits to it, Escape cancels, releasing Ctrl commits.
//
// Design notes:
// - The MRU order is FROZEN when a cycle begins, so repeated Ctrl+Tab walks back
//   through history instead of ping-ponging between two tabs.
// - We win the Ctrl+Tab keystroke by listening in the CAPTURE phase on the
//   chrome window, ahead of Zotero's own document-level capture handler.
// - Recency is tracked by wrapping THIS window's Zotero_Tabs.select (a
//   reversible, window-scoped hook), not the global notifier: the library tab id
//   "zotero-pane" is shared across windows, so a global observer can't attribute
//   a select to the right window.
// - PERSISTENCE: Zotero's saved session drops tab ids (reader tabs are reassigned
//   a fresh id on restore), so the stack is persisted to a pref keyed by STABLE
//   identity — data.itemID for reader/note tabs, "library" for the library tab —
//   and rebuilt on startup.

var Switcher;

function log(msg) {
	try { Zotero.debug("[MRU Tab Switcher] " + msg); } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Bootstrap entry points
// ---------------------------------------------------------------------------

function install() {}
function uninstall() {}

async function startup({ id, version, rootURI }) {
	Switcher = makeSwitcher();
	let wins = Zotero.getMainWindows ? Zotero.getMainWindows() : [];
	for (let win of wins) Switcher.attachWhenReady(win);
	log("started");
}

function onMainWindowLoad({ window }) {
	if (Switcher) Switcher.attachWhenReady(window);
}

function onMainWindowUnload({ window }) {
	if (Switcher) Switcher.detach(window);
}

function shutdown() {
	if (Switcher) Switcher.detachAll();
	Switcher = undefined;
	log("shut down");
}

// ---------------------------------------------------------------------------
// The switcher
// ---------------------------------------------------------------------------

function makeSwitcher() {
	const states = new Map();          // window -> state

	const PANEL_ID = "mru-switcher-panel";
	const STYLE_ID = "mru-switcher-style";
	const PREF_ORDER = "extensions.mru-tab-switcher.order"; // full pref path (global)

	const CSS = `
	#${PANEL_ID} {
		-moz-appearance: none;
		appearance: none;
		background: transparent;
		border: none;
		box-shadow: none;
		margin: 0;
		padding: 0;
	}
	#${PANEL_ID} .mru-list {
		box-sizing: border-box;
		min-width: 260px;
		max-width: 560px;
		max-height: 62vh;
		overflow-y: auto;
		padding: 6px;
		border-radius: 10px;
		border: 1px solid var(--fill-quinary, ButtonBorder);
		background: var(--material-menu, var(--material-background, Canvas));
		color: var(--fill-primary, CanvasText);
		box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
		font: menu;
		font-size: 13px;
	}
	#${PANEL_ID} .mru-heading {
		padding: 2px 10px 8px;
		font-size: 11px;
		opacity: 0.6;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	#${PANEL_ID} .mru-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 6px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		cursor: default;
	}
	#${PANEL_ID} .mru-row .mru-kind {
		flex: 0 0 auto;
		width: 14px;
		text-align: center;
		opacity: 0.55;
		font-size: 11px;
	}
	#${PANEL_ID} .mru-row .mru-label {
		flex: 1 1 auto;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	#${PANEL_ID} .mru-row.selected {
		background: var(--color-accent, Highlight);
		color: var(--accent-white, HighlightText);
	}
	#${PANEL_ID} .mru-row.selected .mru-kind { opacity: 0.85; }
	`;

	// -- attach / detach ----------------------------------------------------

	function attachWhenReady(win, tries = 0) {
		if (!win || win.closed) return;
		if (win.Zotero_Tabs && win.ZoteroPane) { attach(win); return; }
		if (tries > 40) return;
		win.setTimeout(() => attachWhenReady(win, tries + 1), 250);
	}

	function attach(win) {
		if (states.has(win)) return;
		const doc = win.document;
		const ZT = win.Zotero_Tabs;

		const state = {
			win, doc, ZT,
			stack: [],          // live tab ids, most-recent first
			savedOrder: [],     // stable keys restored from the pref
			isOpen: false,
			frozenOrder: [],
			cursor: 0,
			panel: null,
			listEl: null,
			rowEls: [],
			origSelect: null,
			handlers: {},
		};

		initStack(state);
		injectStyle(state);
		buildPanel(state);
		wrapSelect(state);

		state.handlers.keydown = (e) => onKeyDown(state, e);
		state.handlers.keyup = (e) => onKeyUp(state, e);
		state.handlers.blur = () => { if (state.isOpen) cancel(state); };
		win.addEventListener("keydown", state.handlers.keydown, true);
		win.addEventListener("keyup", state.handlers.keyup, true);
		win.addEventListener("blur", state.handlers.blur, true);

		states.set(win, state);
		log("attached to a window");
	}

	function detach(win) {
		const state = states.get(win);
		if (!state) return;
		try {
			win.removeEventListener("keydown", state.handlers.keydown, true);
			win.removeEventListener("keyup", state.handlers.keyup, true);
			win.removeEventListener("blur", state.handlers.blur, true);
			if (state.handlers.outside) {
				state.doc.removeEventListener("mousedown", state.handlers.outside, true);
			}
		} catch (e) { /* window may be gone */ }
		unwrapSelect(state);
		try { if (state.panel) state.panel.remove(); } catch (e) { /* ignore */ }
		try {
			let s = state.doc.getElementById(STYLE_ID);
			if (s) s.remove();
		} catch (e) { /* ignore */ }
		states.delete(win);
		log("detached from a window");
	}

	function detachAll() {
		for (let win of Array.from(states.keys())) detach(win);
	}

	// -- stable identity + persistence -------------------------------------

	function stableKey(state, id) {
		if (id === "zotero-pane") return "library";
		const entry = state.ZT._getTab(id);
		const tab = entry && entry.tab;
		if (!tab) return null;
		if (tab.type === "library") return "library";
		const itemID = tab.data && tab.data.itemID;
		return itemID != null ? ("item:" + itemID) : null;
	}

	function savedRank(state, id) {
		const k = stableKey(state, id);
		if (!k) return Infinity;
		const i = state.savedOrder.indexOf(k);
		return i === -1 ? Infinity : i;
	}

	function persist(state) {
		const keys = [];
		const seen = new Set();
		for (const id of state.stack) {
			const k = stableKey(state, id);
			if (k && !seen.has(k)) { seen.add(k); keys.push(k); }
		}
		state.savedOrder = keys;
		try { Zotero.Prefs.set(PREF_ORDER, JSON.stringify(keys), true); }
		catch (e) { /* ignore */ }
	}

	function loadSavedOrder() {
		try {
			const raw = Zotero.Prefs.get(PREF_ORDER, true);
			if (raw) {
				const arr = JSON.parse(raw);
				if (Array.isArray(arr)) return arr;
			}
		} catch (e) { /* ignore */ }
		return [];
	}

	// -- recency stack ------------------------------------------------------

	function initStack(state) {
		state.savedOrder = loadSavedOrder();

		// Map current live tabs by stable key.
		const keyToId = new Map();
		for (const t of state.ZT._tabs) {
			const k = stableKey(state, t.id);
			if (k && !keyToId.has(k)) keyToId.set(k, t.id);
		}

		// Seed the stack from the saved order (by stable key).
		const stack = [];
		const used = new Set();
		for (const k of state.savedOrder) {
			const id = keyToId.get(k);
			if (id && !used.has(id)) { used.add(id); stack.push(id); }
		}

		// Append any live tabs not covered, most-recently-unselected first
		// (falls back to a sensible order on first run / for new tabs).
		const remaining = state.ZT._tabs
			.filter(t => !used.has(t.id))
			.slice()
			.sort((a, b) => (b.timeUnselected || 0) - (a.timeUnselected || 0))
			.map(t => t.id);

		state.stack = stack.concat(remaining);
	}

	function promote(state, id) {
		if (!id) return;
		const i = state.stack.indexOf(id);
		if (i !== -1) state.stack.splice(i, 1);
		state.stack.unshift(id);
		persist(state);
	}

	function wrapSelect(state) {
		const ZT = state.ZT;
		state.origSelect = ZT.select;
		const orig = state.origSelect;
		ZT.select = function (...args) {
			const r = orig.apply(ZT, args);
			try { promote(state, ZT.selectedID); } catch (e) { /* ignore */ }
			return r;
		};
	}

	function unwrapSelect(state) {
		if (state.origSelect) {
			try { state.ZT.select = state.origSelect; } catch (e) { /* ignore */ }
			state.origSelect = null;
		}
	}

	// Rebuild a clean MRU order from the live tab set, current tab first.
	// Live tabs not yet in the in-memory stack (e.g. restored after attach) are
	// placed by their saved rank, so restart order survives async tab restore.
	function buildOrder(state) {
		const ZT = state.ZT;
		const live = ZT._tabs.map(t => t.id);
		const liveSet = new Set(live);

		let order = state.stack.filter(id => liveSet.has(id));
		const inOrder = new Set(order);

		const missing = live.filter(id => !inOrder.has(id));
		missing.sort((a, b) => savedRank(state, a) - savedRank(state, b));
		order = order.concat(missing);

		const cur = ZT.selectedID;
		order = order.filter(id => id !== cur);
		if (cur) order.unshift(cur);
		return order;
	}

	// -- panel / rendering --------------------------------------------------

	function injectStyle(state) {
		const doc = state.doc;
		if (doc.getElementById(STYLE_ID)) return;
		const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
		style.id = STYLE_ID;
		style.textContent = CSS;
		(doc.documentElement || doc.body).appendChild(style);
	}

	function buildPanel(state) {
		const doc = state.doc;
		const panel = doc.createXULElement("panel");
		panel.id = PANEL_ID;
		panel.setAttribute("noautohide", "true");
		panel.setAttribute("noautofocus", "true");
		panel.setAttribute("level", "top");

		const list = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
		list.className = "mru-list";

		const heading = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
		heading.className = "mru-heading";
		heading.textContent = "Recent tabs";
		list.appendChild(heading);

		panel.appendChild(list);
		doc.documentElement.appendChild(panel);

		state.panel = panel;
		state.listEl = list;

		state.handlers.outside = (e) => {
			if (state.isOpen && !panel.contains(e.target)) cancel(state);
		};
		doc.addEventListener("mousedown", state.handlers.outside, true);
	}

	function kindGlyph(type) {
		switch (type) {
			case "library": return "\u25A4";
			case "reader": return "\u25A7";
			case "note": return "\u270E";
			default: return "\u25A1";
		}
	}

	function tabInfo(state, id) {
		const entry = state.ZT._getTab(id);
		const tab = entry && entry.tab;
		if (!tab) return { label: id, type: "" };
		let label;
		if (tab.type === "library" || id === "zotero-pane") {
			label = tab.title || "My Library";
		}
		else {
			label = tab.title || "Untitled";
		}
		return { label, type: tab.type };
	}

	function render(state) {
		const doc = state.doc;
		const list = state.listEl;
		while (list.childNodes.length > 1) list.removeChild(list.lastChild); // keep heading
		state.rowEls = [];

		state.frozenOrder.forEach((id, i) => {
			const info = tabInfo(state, id);
			const row = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
			row.className = "mru-row";

			const kind = doc.createElementNS("http://www.w3.org/1999/xhtml", "span");
			kind.className = "mru-kind";
			kind.textContent = kindGlyph(info.type);

			const label = doc.createElementNS("http://www.w3.org/1999/xhtml", "span");
			label.className = "mru-label";
			label.textContent = info.label;

			row.appendChild(kind);
			row.appendChild(label);

			row.addEventListener("mousedown", (e) => {
				e.preventDefault();
				e.stopPropagation();
				state.cursor = i;
				commit(state);
			});
			row.addEventListener("mousemove", () => {
				if (state.cursor !== i) { state.cursor = i; updateHighlight(state); }
			});

			list.appendChild(row);
			state.rowEls.push(row);
		});

		updateHighlight(state);
	}

	function updateHighlight(state) {
		state.rowEls.forEach((r, i) => r.classList.toggle("selected", i === state.cursor));
		const sel = state.rowEls[state.cursor];
		if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: "nearest" });
	}

	// Open centered with no visible "settle": the list is kept invisible until
	// after we've measured its width and moved the popup to the centered point.
	function showPanel(state) {
		const win = state.win;
		const panel = state.panel;
		const list = state.listEl;
		const x = win.screenX + Math.round(win.outerWidth / 2);
		const y = win.screenY + Math.round(win.outerHeight / 3);

		list.style.opacity = "0";

		const reveal = () => { list.style.opacity = ""; };

		panel.addEventListener("popupshown", function onShown() {
			panel.removeEventListener("popupshown", onShown);
			let w = 0;
			try { w = panel.getBoundingClientRect().width; } catch (e) { /* ignore */ }
			if (w) panel.moveTo(Math.round(x - w / 2), y);
			// Reveal on the next frame, once the move has taken effect.
			try { win.requestAnimationFrame(reveal); } catch (e) { reveal(); }
		}, { once: true });

		// Safety net in case popupshown is ever missed.
		win.setTimeout(reveal, 250);

		panel.openPopupAtScreen(x, y, false);
	}

	function hidePanel(state) {
		try { state.panel.hidePopup(); } catch (e) { /* ignore */ }
	}

	// -- cycle state machine ------------------------------------------------

	function open(state, dir) {
		const order = buildOrder(state);
		if (order.length < 2) return false;
		state.frozenOrder = order;
		state.cursor = dir >= 0 ? 1 : order.length - 1;
		state.isOpen = true;
		render(state);
		showPanel(state);
		return true;
	}

	function advance(state, dir) {
		const n = state.frozenOrder.length;
		if (!n) return;
		state.cursor = ((state.cursor + dir) % n + n) % n;
		updateHighlight(state);
	}

	function commit(state) {
		if (!state.isOpen) return;
		state.isOpen = false;
		const id = state.frozenOrder[state.cursor];
		hidePanel(state);
		if (id && id !== state.ZT.selectedID) {
			try { state.ZT.select(id); } catch (e) { /* ignore */ }
		}
		else {
			try { promote(state, id); } catch (e) { /* ignore */ }
		}
	}

	function cancel(state) {
		if (!state.isOpen) return;
		state.isOpen = false;
		hidePanel(state);
	}

	// -- key handling -------------------------------------------------------

	function onKeyDown(state, e) {
		if (state.isOpen) {
			// Ctrl released but keyup missed: commit and let the key proceed.
			if (!e.ctrlKey && e.key !== "Control" && e.key !== "Shift") {
				commit(state);
				return;
			}
			if (e.key === "Tab") {
				e.preventDefault(); e.stopImmediatePropagation();
				advance(state, e.shiftKey ? -1 : 1);
				return;
			}
			if (e.key === "ArrowDown" || e.key === "ArrowRight") {
				e.preventDefault(); e.stopImmediatePropagation();
				advance(state, 1);
				return;
			}
			if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
				e.preventDefault(); e.stopImmediatePropagation();
				advance(state, -1);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault(); e.stopImmediatePropagation();
				cancel(state);
				return;
			}
			if (e.key === "Enter" || e.key === "Return" || e.key === " ") {
				e.preventDefault(); e.stopImmediatePropagation();
				commit(state);
				return;
			}
			return;
		}

		if (e.ctrlKey && !e.altKey && !e.metaKey && e.key === "Tab") {
			if (open(state, e.shiftKey ? -1 : 1)) {
				e.preventDefault();
				e.stopImmediatePropagation();
			}
		}
	}

	function onKeyUp(state, e) {
		if (!state.isOpen) return;
		if (e.key === "Control") {
			e.preventDefault();
			e.stopImmediatePropagation();
			commit(state);
		}
	}

	return { attachWhenReady, attach, detach, detachAll };
}
