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

## Step 1b: let it suggest the pulls

**Suggest pulls** plays the video at 16× in the page (a 90-minute game takes about 6 minutes; keep the
tab visible, since browsers pause video in hidden tabs) and lists the moments that look like a pull.
Each suggestion shows on the timeline and in the list:

- click its time to jump a couple of seconds before it;
- **Add point** starts a point there (then press `s` at the exact release to fine-tune), or press `n`
  yourself: any point starting within 10 s of a suggestion counts as handling it;
- **✕** dismisses it. Suggestions inside a finished point are labelled as probably a long throw.

The scan result is saved in the browser with your marks, so reopening the video does not rescan.

**Browsers.** The scan needs frames no more than about a third of a second apart in video time. Browsers
differ in how many frames they hand back when playing fast, so on **Auto** the scan watches the spacing
(`src/rate_control.js`):

- It ignores the first 1.5 s after any start, rewind or speed change, when playback is uneven anyway.
- If frames stay too far apart for 2 s, it slows down one step (16× → 8× → 4× → 2× → 1×) and goes back over
  the stretch it missed.
- If frames stay comfortably close for 5 s, it speeds back up one step. A speed that has failed twice is not
  tried again in that scan.
- At the end, any stretch that still could not be checked (a hiccup as playback starts, a stall) is gone back
  over once at 1×: only those stretches, not the whole video. If the scan still checked under 80% of the
  video, the page says so rather than reporting no pulls.

The result names the speeds used and how far apart the frames were at each (for example
"speeds 16× → 8× → 16×; frames every 0.13 s of video at 16×, 0.05 s at 8×"), which shows what a browser
can do. Chrome has scanned at the full 16×; Safari may scan slower.

The **Speed** menu next to the button picks **Auto** (the above) or a fixed 16×, 8×, 4×, 2× or 1×. A note
under it says what the chosen speed does and how long it will take for the open video; the **ⓘ** button
next to it opens a comparison of all the speeds: time, benefits and risks. A fixed
speed never slows down or retries, so it finishes when you expect; while it runs, a warning appears if too
little of the video can be checked. During any scan the time left is estimated from how fast the scan
has actually been moving through the video over the last few seconds.

**How it works.** A camera that follows play (Veo and similar) swings hard sideways to follow a pull's long
flight, a few seconds after the throw, while between points it holds still. The scan measures how fast the
background (the top half of the frame: sky, trees, tents) slides sideways, frame to frame, on 96×54
grayscale thumbnails, and suggests a pull 3 s before each strong, sustained pan. On a 13:46 Veo clip with
5 hand-marked pulls it suggested all 5 (within 4 s, most within 1 s), one unmarked pull at the end of the
clip, and one false alarm: a long throw mid-point. A fixed camera that never pans will get no suggestions
from this; that needs a different signal (planned: players standing still on the goal lines).

Planned next: find a chosen player within each point starting from the pull, then cut per-point clips in
the browser.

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
- `src/pull_detector.js`: camera-pan measurement and pull suggestions. Pure functions, no DOM.
- `src/scanner.js`: plays the video fast and feeds frames to the detector.
- `test/fixtures/veo_pan_16x.json`: per-second pan numbers (no footage) from a real Veo clip, with its
  hand-marked pulls, so the detector is checked against real data.
- `src/app.js`, `index.html`, `src/style.css`: the page. No framework, no build step.
- `test/`: `npm test` (node's built-in test runner; Node 20+).

Run locally: `npm run serve`, then open http://localhost:8000. A plain static server is enough: the video
is a local file, so no Range-capable server is needed.

## Releasing a change

GitHub Pages lets browsers reuse files for up to 10 minutes, so after an update a browser could mix the new
page with old cached scripts. Every file the page loads therefore carries a version (`app.js?v=202612150709`),
set in one place: an import map in `index.html`, between the `release:begin` / `release:end` comments. Before
committing a change to the site, run:

```
npm run release
```

It stamps a new version on the stylesheet and every module in `src/`. `npm test` fails if a module is missing
from the import map or the versions disagree. The page's own imports stay plain (`'./points_model.js'`); the
import map sends each to its versioned address.

## Hosting (GitHub Pages)

The repo is the site. In GitHub: **Settings → Pages → Build and deployment → Deploy from a branch →
`main` / `(root)`**. It is then served at https://bap034.github.io/player-detector/.
