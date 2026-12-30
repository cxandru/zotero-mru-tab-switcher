# MRU Tab Switcher for Zotero

A Zotero plugin that changes <kbd>Ctrl</kbd>+<kbd>Tab</kbd> to switch tabs in
**most-recently-used order**, the way Firefox does when
[*Ctrl+Tab cycles through tabs in recently used order*](https://support.mozilla.org/en-US/kb/tab-preferences-and-settings)
is enabled — instead of Zotero's default left-to-right positional switching.

Hold <kbd>Ctrl</kbd> and tap <kbd>Tab</kbd> to walk back through your recently
used tabs; a compact overlay lists the tabs by title. Release <kbd>Ctrl</kbd> to
commit to the highlighted tab.

![The switcher overlay open over a PDF, showing recent tabs by title](docs/demo.png)

*The overlay in action: <kbd>Ctrl</kbd> is held while cycling through the
most-recently-used tab list over an open PDF.*

## Features

- **MRU cycling** — <kbd>Ctrl</kbd>+<kbd>Tab</kbd> steps backwards through tabs
  in the order you last used them. The order is *frozen* when a cycle begins, so
  repeatedly tapping <kbd>Tab</kbd> walks through history instead of flipping
  between the same two tabs.
- **Titles-only overlay** — a lightweight popup lists the candidate tabs by
  title (no thumbnails).
- **Full held-<kbd>Ctrl</kbd> cycle**, like Firefox:
  - <kbd>Tab</kbd> — move forward through the list
  - <kbd>Shift</kbd>+<kbd>Tab</kbd> — move backward
  - <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>←</kbd> / <kbd>→</kbd> — move the highlight
  - **Click** a title to jump straight to it
  - <kbd>Esc</kbd> — cancel without switching
  - Release <kbd>Ctrl</kbd> (or press <kbd>Enter</kbd>) — commit
- **Persists across restarts** — the recency order is saved and rebuilt when
  Zotero restores your session, keyed by item rather than by transient tab id.
- **Scoped to <kbd>Ctrl</kbd>+<kbd>Tab</kbd>** — Zotero's other tab shortcuts
  (<kbd>Ctrl</kbd>+<kbd>PgUp</kbd>/<kbd>PgDn</kbd>, and on macOS
  <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>[</kbd>/<kbd>]</kbd>) keep their original
  positional behaviour.

## Requirements

- Zotero 7 or Zotero 8.

## Installation

1. Download the latest `.xpi` from the
   [**Releases**](../../releases/latest) page.
   (In Firefox, right-click the link and choose *Save Link As…* so the browser
   doesn't try to install it itself.)
2. In Zotero, open **Tools → Plugins**.
3. Click the gear icon, then **Install Plugin From File…**, and select the
   downloaded `.xpi`.

No restart is required; the plugin attaches to the open window immediately.

## Building from source

The `.xpi` is just a zip of `manifest.json` and `bootstrap.js` with the files at
the archive root. To build it yourself:

```sh
./build.sh
```

This writes `dist/mru-tab-switcher-<version>.xpi`.

## How it works

- The <kbd>Ctrl</kbd>+<kbd>Tab</kbd> keystroke is intercepted with a
  capture-phase listener on the chrome window, which runs ahead of Zotero's own
  handler so the default positional switch never fires.
- Tab recency is tracked by wrapping the window's `Zotero_Tabs.select` method
  (restored cleanly on unload).
- Because Zotero's saved session assigns fresh ids to reader tabs on restore,
  the recency order is persisted to a preference keyed by each tab's *stable*
  identity (its item id, or `library` for the main pane) and re-matched to the
  restored tabs at startup.

## Status

This is a working prototype. The most useful thing to test on your own setup is
pressing <kbd>Ctrl</kbd>+<kbd>Tab</kbd> while focus is inside the PDF/EPUB reader
and confirming it still commits when you release <kbd>Ctrl</kbd>.

## License

MIT
