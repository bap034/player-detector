# player-detector

Tools for finding players in ultimate frisbee footage, in the browser. **The video never leaves your
computer**: it is opened as a local file and read in place. Nothing is uploaded, and no footage is stored.

## Step 1: mark the points

Open the page, drop in a game video (or use *Open video…*), and mark each point:

| Key | Action |
| --- | --- |
| `space` | play / pause |
| `n` | **pull**: start a point at the playhead |
| `g` | **goal**: end the current point at the playhead |
| `s` / `e` | move the selected point's start / end to the playhead |
| `[` / `]` | previous / next point |
| `Delete` | delete the selected point |
| `←` `→` | back / forward 1 s (`⇧` 10 s) |
| `j` `l` | back / forward 5 s |
| `,` `.` | back / forward one frame (assumes 30 fps) |
| `-` `=` | slower / faster |
| `z` / `⇧Z` | undo / redo |

Rules: points never overlap; a pull inside a finished point is refused; a goal after a point that already
ended is refused (it almost always means a missed pull). A point can stay open (no goal yet).

Click a point's start or end time in the list to jump to it; click elsewhere on the row to jump to its start.

Marks autosave in the browser (localStorage, keyed by file name and size), so reopening the same file
resumes. **Export JSON** / **Export CSV** to keep or share them.

**Import points…** loads a JSON export back. The export names the video it was marked on (name, size and
length), since the video itself is never saved:

- Imported before any video is open, the points are held and listed, and the page says which file to open.
  Opening that file attaches them (replacing anything this browser had saved for it; `z` brings that back).
- If the open video's name or size differs from the one the points were marked on, the page asks before
  using them.

Planned next: suggest pulls automatically (both lines standing still on their goal lines), then find a
chosen player within each point starting from the pull, then cut per-point clips in the browser.

## Export format (`player-detector/points` v1)

```json
{
  "format": "player-detector/points",
  "version": 1,
  "exportedAt": "2026-12-14T21:00:00.000Z",
  "video": {"name": "game.mp4", "size": 123456789, "duration_s": 5400.0},
  "clock": {"offset_s": 132.971, "note": "trimmed from Veo.mp4", "meaning": "ref_s = video_s + offset_s"},
  "points": [
    {"number": 1, "id": "p1", "start_s": 60, "end_s": 150.25, "duration_s": 90.25,
     "start_ref_s": 192.971, "end_ref_s": 283.221, "note": ""}
  ]
}
```

- `*_s` are seconds on the video file's own clock, to the millisecond. `end_s` is `null` for an open point.
- `*_ref_s` add the **clock offset**. For a clip trimmed from a longer recording, set the offset to the
  source time of the clip's first frame, and the `*_ref_s` times land on the source recording's clock. This
  is how results line up with other tools that time events against the full game video (for example a
  stats export whose `main_time_s` is on the original Veo clock).
- CSV has the same columns plus `start` / `end` as `m:ss` text.

## Code

- `src/points_model.js`: the document model. Pure functions, no DOM, so other tools and node can import it.
- `src/app.js`, `index.html`, `src/style.css`: the page. No framework, no build step.
- `test/`: `npm test` (node's built-in test runner; Node 20+).

Run locally: `npm run serve`, then open http://localhost:8000. A plain static server is enough: the video
is a local file, so no Range-capable server is needed.

## Hosting (GitHub Pages)

The repo is the site. In GitHub: **Settings → Pages → Build and deployment → Deploy from a branch →
`main` / `(root)`**. It is then served at https://bap034.github.io/player-detector/.
