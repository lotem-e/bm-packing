# BM - Burning Man 2026 packing list

A Hebrew, right-to-left packing list for Lotem and Ati's USA / Burning Man trip,
August 2026. Three boards: Lotem, Ati, and Together (shared gear, shopping runs
and pre-flight errands).

## Stack

Deliberately no framework and no build step. Four static files that a browser
loads directly:

| File | Holds |
| --- | --- |
| `index.html` | The page shell and the two dialogs |
| `styles.css` | Design tokens and every component style |
| `data.js` | The packing list content and nothing else |
| `app.js` | All behaviour |

This breaks the workspace default of React + TypeScript + Vite on purpose. The
app is one screen with no routing, no server and no dependencies, and the whole
point is that it keeps working for the ten days there is no signal in the
desert. `data.js` and `app.js` are plain `<script>` tags rather than ES modules
so that opening `index.html` straight off disk still works - modules would be
blocked by CORS on a `file://` origin.

## Running it

```bash
npx --yes serve --listen 5190 "Personal/BM"
```

There is also a `bm-packing` entry in the workspace `.claude/launch.json`.

## Architecture

### State

One object in `localStorage` under `bm-packing-v1`, holding the full list per
person plus the identity, theme and collapsed-section preferences. `normalise()`
rebuilds anything missing or malformed rather than throwing, so a stored blob
from an older version degrades instead of breaking the app.

Default items get an id derived from a hash of their text
(`L.tro.1psv5cj`), not their position. Reordering `data.js` therefore does not
shuffle anyone's saved tick marks. Items added inside the app get a random
`x...` id.

### Sharing

This is the part worth understanding. There is no backend, so a share link
carries state in its URL. Sending the whole list would be roughly 32KB of
base64 - far past what a messaging app will send intact.

Instead the link carries only the **difference from the built-in list**: items
added, items reworded, items deleted, and optionally which boxes are ticked.
Both copies already have `data.js`, so the delta is enough to reconstruct the
sender's list. Real links measure 200 to 500 bytes.

Receiving one shows a banner summarising what would change, and merges rather
than overwrites - your own tick marks survive unless you opt in to taking
theirs. `add` entries are applied as an upsert, so a custom item that was shared
once and reworded later updates in place instead of duplicating.

If the delta ever exceeds `MAX_URL` (8000 chars) the share sheet warns instead
of handing over a link that will be silently truncated.

### Rendering

The DOM is built with `createElement` through a small `h()` helper, never by
concatenating HTML strings. Text typed by either of them can therefore never be
parsed as markup, so there is no escaping step to get wrong.

Ticking a box patches the affected row, section counter and progress bars
directly. Only structural changes (filter, search, edit, merge) rebuild a board.

## Conventions specific to this project

- **Never use `window.confirm` / `alert` / `prompt`.** Embedded browsers - the
  in-app preview pane, and the webviews inside WhatsApp and Instagram - swallow
  them and return false immediately, which makes a confirm-gated button look
  broken. Destructive actions arm on the first click and act on the second, via
  `confirmStep()`.
- **Counts always come from state, never from the DOM.** The DOM is filtered;
  the counts must not be.
- **Logical CSS properties (`inline-start`) for layout, physical (`left`) for
  anything that must not mirror.** The checkmark glyph and the notch insets are
  physical on purpose - both broke when they were logical.
- **Wrap bare number pairs in `.num`.** `0 / 49` inside an RTL page renders as
  `49 / 0` without `direction: ltr; unicode-bidi: isolate`.
- **No em-dashes**, per the workspace writing rule.

## Editing the list

Edit `data.js`. Every section has `groups`, and every group has `items`; a
section without subheadings uses a single group with `title: null`. An item is
`{ t, n?, due? }`. Only set `due` where the source material states a real date -
the chips are not decoration.

Changes to `data.js` reach an existing install only through the "restore the
original list" button, since saved state takes precedence.

## Deploying

Static hosting, no build. For GitHub Pages under the `lotem-e` account:

```bash
cd "Personal/BM" && git init && git add -A && git commit -m "Add packing list app"
```

Then create the repo and enable Pages on the default branch. Share links only
work from a real origin - `location.origin` is `null` on `file://`, and the app
says so rather than handing over a broken link.
