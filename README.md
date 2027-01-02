# player-detector

Tools for finding players in ultimate frisbee footage, in the browser. **The video never leaves your
computer**: it is opened as a local file and read in place. Nothing is uploaded, and no footage is stored.

## Setup

The page opens on **Set up a game**, alone, until the game video is open and you press **Start** (later, the **Setup** button brings it back over the page, with ✕ to close it and **New**, which asks first,
then clears the open video, stats and panorama and starts the setup again; what you marked stays saved). Drop each file on its box, or use
its upload button. A box turns green once it's done (amber when it needs something); the points inside the video step just get a green checkmark:

1. **Game video** (required): the video you watch, mark and cut clips from (Veo's follow-cam, or any MP4).
   - **Points** (optional), inside it: existing point timestamps, a file from Export JSON (see Step 1). The
     page keeps your marks for each video in this browser, so reopening a video restores its points (the box
     says so, with when they were saved).
2. **Stats** (recommended): the stats website's export for the game. See Step 2.
3. **Panorama** (optional): Veo's panorama of the same game, which should be the same length as the game
   video (the page checks it). It is remembered by name, size and length so the page can ask for it again.
   - **Field**: with the panorama open, **Mark the field** shows a frame of it; click the field's corners
     (where each end zone's back line and goal line meet the sidelines; at least 4, all 8 is best), with a
     map of the field lighting the one to click next. Scroll to zoom, drag to move, arrow keys nudge the
     selected corner, and the time bar picks another moment when players hide a corner. As you click, the
     page works out where the camera stood and draws the field's lines back over the picture; each corner
     shows how far off it is (green within 1 yd, amber, red past 2.5 yd: likely the wrong corner). If the
     stats export has corners clicked on the website for this game, they fill in on their own. The camera
     lets players be placed on the field (see Step 2b).
4. **Team colours**: each team's jersey colour, to tell the teams' players apart. Click a swatch for a
   palette: the stats' colours for that team (its scoreboard colour and its jerseys), common jersey colours,
   and a hex entry. The scoreboard colours fill in until you pick your own (yours are never replaced).

The steps after the game video stay dimmed until it is open (and Field until the panorama is); a step
already filled in stays lit so it can be adjusted.

Videos and the stats export are read on this computer only; the points, colours, field corners, placed lines and the
panorama's name are saved in this browser with the points.

## Step 1: mark the points

Once the game video is open, mark each point. Under the picture are the usual media controls (play/pause,
back and forward 5 s, mute and volume, full screen) and these keys:

| Key | Action |
| --- | --- |
| `space` / `k` | play / pause |
| `⇧M` | mute / unmute (`m` marks a moment) |
| `f` | full screen |
| `v` | switch between the game video and the panorama (see "Watching the panorama" in Step 2b) |
| `w` | **points only**: play just the marked points, skipping the time between them (stops after the last) |
| `n` | **pull**: start a point at the playhead |
| `m` | **moment**: the highlighted stats event happens at the playhead (with stats loaded; see Step 2) |
| `g` | **goal**: end the selected point at the playhead, earlier or later than its end so far: anywhere after its start, up to the next point's start. With no point selected, the latest point starting before the playhead |
| `s` / `e` | move the selected point's start / end to the playhead |
| `[` / `]` | previous / next point |
| `Delete` | delete the selected point |
| `←` `→` | back / forward 1 s (`⇧` 10 s) |
| `j` `l` | back / forward 5 s |
| `,` `.` | back / forward one frame (assumes 30 fps) |
| `-` `=` | slower / faster |
| `z` / `⇧Z` | undo / redo |

Rules: points never overlap; a pull inside a point whose goal is marked is refused (inside an estimated
end, the end gives way); a goal can't go past the next point's start. A point can stay open (no goal yet).

Click a point's start or end time in the list to jump to it; click elsewhere on the row to jump to its start.

Marks autosave in the browser (localStorage, keyed by file name and size), so reopening the same file
resumes. **Export JSON** to keep or share them.

**Import points…** (in Setup) loads a JSON export back. The export names the video it was marked on (name, size and
length), since the video itself is never saved:

- Imported before any video is open, the points are held and listed, and the page says which file to open.
  Opening that file attaches them (replacing anything this browser had saved for it; `z` brings that back).
- If the open video's name or size differs from the one the points were marked on, the page asks before
  using them.

## Step 1b: let it suggest the pulls

**Suggest pulls** reads the video's frames on this computer and lists the moments that look like a pull.
It decodes the frames directly in a background worker (WebCodecs) instead of playing the video, so it is
fast and keeps going if you switch tabs. Measured on a 13:46 Veo clip (1080p, H.264), visible and hidden:

| Browser | Tab visible | Tab hidden | 90-min game |
| --- | --- | --- | --- |
| Chrome | 31× real time | 30× | ~3 min |
| Safari | 14× | ~5× (Safari slows background tabs) | ~6½ min visible, ~17 min hidden |

Each suggestion shows on the timeline and in the list:

- click its time to jump a couple of seconds before it. The row you're at is highlighted, from its
  time until the next suggestion's (likewise the points list highlights the point you're at, from its
  start until the next point's);
- **Add point** starts a point there and goes on to the next open suggestion, so trusting the
  suggestions loads a game's points in a few clicks (fine-tune one later: `[` / `]` to it, then `s`),
  with an
  *estimated* end, shown as `~6:24`: 35 s after the camera last followed play before the next pull
  (the next suggestion or the next point, whichever comes first), and never past that pull. On the
  test game's 5 hand-marked points this landed 7-34 s after the real goal, never before it (ending at
  the next pull overshot by 62-87 s). It follows along as you add points or dismiss suggestions
  and gives way if you move the next pull earlier. A dismissed suggestion ends the point before it
  when the camera sat still for a while first (dead time: a real pull you don't want), but play runs
  through it when the camera was following play just before (a long throw). Press
  `g` at the goal to set the real end. Or press `n`
  yourself: any point starting within 10 s of a suggestion counts as handling it;
- **✕** dismisses it and goes on to the next open suggestion; **↺** on a dismissed one restores it. Suggestions inside a point whose goal is marked are labelled as probably a long throw.

The scan result is saved in the browser with your marks, so reopening the video does not rescan.

**If the video can't be decoded directly** (not a plain MP4/MOV with H.264 or H.265 video, or a browser
without WebCodecs), the scan says why and plays the video fast instead. That fallback has to keep the tab
visible, since browsers stop drawing video in hidden tabs, and it is capped by playback speed: 16× in
Chrome, about 2× in Safari. It adapts to the browser (`src/rate_control.js`):

- It ignores the first 1.5 s after any start, rewind or speed change, when playback is uneven anyway.
- If frames stay too far apart for 2 s, it slows down one step (16× → 8× → 4× → 2× → 1×) and goes back over
  the stretch it missed.
- If frames stay comfortably close for 5 s, it speeds back up one step. A speed that has failed twice is not
  tried again in that scan.
- At the end, any stretch that still could not be checked is gone back over once at 1×. If the scan still
  checked under 80% of the video, the page says so rather than reporting no pulls.

The result names the speeds used and how far apart the frames were at each.

`lab/decode-scan.html` runs the decode scan on its own with a detailed log (browser, codec, speed while
visible and hidden), for checking a new browser or file.

**How it works.** A camera that follows play (Veo and similar) swings hard sideways to follow a pull's long
flight, a few seconds after the throw, while between points it holds still. The scan measures how fast the
background (the top half of the frame: sky, trees, tents) slides sideways, frame to frame, on 96×54
grayscale thumbnails, and suggests a pull 3 s before each strong, sustained pan. On a 13:46 Veo clip with
5 hand-marked pulls it suggested all 5 (within 4 s, most within 1 s), one unmarked pull at the end of the
clip, and one false alarm: a long throw mid-point. A fixed camera that never pans will get no suggestions
from this; that needs a different signal (planned: players standing still on the goal lines).

## Step 2: load the stats

**Load stats…** (in Setup) reads a stats export and labels each marked point with what the stats recorded: our line
(and theirs, where recorded), whether we started on O or D, the score going in and who scored. Like the
video, the export is **your file, read on this computer**: the page keeps the one game it needs in memory,
saves none of it, and forgets it when you leave or press ✕ in the Stats box. Nothing from it is uploaded or
committed anywhere.

- The page picks the game whose point times fit the points you've marked (they are typed by hand in the
  stats, so a few seconds off). It finds the offset between the two clocks too, so a clip that starts
  partway into the game still lines up. Pick another game in the Stats box if it chose wrong, or if you
  load the stats before marking anything.
- Each point in the list gets a line under it (`D · 1–1 · names…`); hover it for numbers, their line and
  substitutions. The Stats box lists the game's points: which marked point each one paired with, which are
  **not marked** yet (click its time to go a few seconds before it, then mark the pull), and which start
  after this video ends.
- Pairing goes by time, so a missed or extra point doesn't shift the rest. A game with no point times is
  paired in order, and the Stats box says so.
- **Export JSON** then carries each point's stats (see below), so you choose whether names leave the
  page.

### Moments: when each stat happened

With stats loaded, the **Moments** box lists the stats' events for the point the playhead is in, in the
order they were recorded: the pick-up after the pull (or a turnover), each pass (`Vicki → Harper`, with
`goal`, `throwaway`, `drop`, `blocked by …` or `stall` when it ended that way) and other turnovers. The stats
know what happened and in what order, but not when; this is where you add the when:

- Play the point and press `m` (or **Mark**) when the highlighted event happens: the catch for a pass, the
  pick-up, the turnover. The next one is highlighted.
- Click a row to mark that one next instead (to skip one, or to redo a mark: marking again replaces the
  time). A mark out of the stats' order is kept but flagged. ✕ clears a mark; `z` undoes.
- Marks show as small ticks on the timeline; click a marked time to go to just before it.
- Marks are saved in the browser with your points, as the stats event's id and a time only. The names stay
  in the stats export, so the page needs it loaded again to show them.

This is the manual first step; later, tracking can suggest the moments for you to confirm.

Read so far: the stats website's library export (`"format": "righttrousers"`, version 1). The stats app's
own export is expected to carry the same values; it gets its own reader in `src/stats_import.js` once a
sample is in hand.

## Step 2b: place each point's line on the field

With the stats, the panorama and the field's corners in, each point's row under the points list has a
**Place…** button (it says why when something is missing). It opens **Place the line** at the point's pull:

- The page finds the people in the panorama on this computer (YOLOX-s, run in the browser with WebGPU where
  there is one; the first time it loads about 65 MB, which the browser keeps). Only the field and a few yards
  around it are searched, and people whose feet fall off the field are left out, using the camera from the
  field's corners. The two lenses' halves overlap at midfield, so someone seen in both counts once.
- Each team is told apart by jersey colour, compared along the line between the two team colours, so a white
  jersey in shade still reads as white. Where the line between the teams falls is learned over the point,
  for each lens, rather than from one look at a time (a look of mostly one team, or one end in sun, would
  put it somewhere else each time); a jersey too near it is left without a team. Each person is also read over
  their last few looks, not just this one: a dark jersey caught in the sun, or a white one in shade, can read
  like the other team for a moment (on the test game's point 1 this cut the reads that flip team from one
  look to the next from 8% to 2%). Your team's players are outlined in its colour; the others are grey.
- The point's line comes from the stats. Pick a player in the list (the first is picked for you), then click
  them in the picture: on their box, or where their feet are if no box found them. The next player is picked
  for you. A player you can't see can be left out. The map shows where everyone stands. Keys: `1`–`9` pick a
  player, `Delete` takes the picked one off.
- **Follow** (`F`) then carries them through the point on its own, to the point's end. It looks four times
  a second, so players move only a yard or two between looks, the way multi-person trackers (ByteTrack and
  the like) work:
  - each player goes to the nearest box where they're expected, compared in the picture rather than on the
    field (a few pixels on the far side is a yard or more of depth), for everyone at once;
  - a player with no sure box gets a less sure one close by; two players standing together can share one
    box; a player is never put on the other team's box: one hidden behind the player marking them carries
    on unseen until they come out;
  - a player not seen keeps going along their path, and is picked up again near it, for up to 4 s;
  - nobody is matched further from where they were last seen than anyone could run (10 yd a second, plus
    3 yd for where the feet are read to be), so a player can't jump to the sideline or an observer, nor onto
    anyone more than 1.5 yd past the field's lines (the benches, the observers).

  It keeps a moment every half second (playback moves the names smoothly between them), and takes about a
  second per second of play on a computer with WebGPU. It **stops to ask** when it has lost someone for 2 s,
  or isn't sure who's who: two players close together who could as well have swapped boxes (the same two at
  most once every 3 s, but straight away again once you've put one of them right), or two who shared one box,
  or were put on one spot, and now have one each. Those players read **lost** or **check** in the list, in
  orange, and the first is picked: click each where they are, then Follow again to carry on (with nothing
  changed, it carries on where it was). Clicking a player, or Stop, stops it. Who's who in a tight pack can't
  be told from where people stand alone: that's what it asks about. - You can also **step by hand** with `←` /
  `→` (or **−1 s / +1 s**; the time bar jumps further). At each new moment every player is carried on to
  whoever is found nearest where they were heading (from their last one or two moments, at up to 10 yd a
  second), never to the other team. The matching is made for everyone at once, so two players side by side
  aren't swapped by picking each one's nearest. A carried player is a guess: their tag is dashed with a `?`
  until you accept it. Click them to accept one, or pick the right player and click the box (whoever had it
  comes off); `Enter` accepts every guess at this moment. A player nobody is near enough to reads **not
  found**: click them where they are. Changing a moment makes the guesses after it stale, and they're carried
  on again when you step back to them. Carrying reaches 3 s at most, so step a second at a time. - **Save**
  keeps every moment worked on: where each player's feet were and the stats' id for them, with the guesses
  marked. The button then reads `7 of 7 placed, 9 s` (players at the first moment, seconds followed).

Telling who's who is by hand at the pull for now: suggestions (who's who from the last point, jersey
numbers) come next.

### The tracking lab

`lab/` is a separate page for trying Follow on a point, not part of the site (nothing links to it): at
https://bap034.github.io/player-detector/lab/, or http://localhost:8000/lab/ with `npm run serve`. Open the
files with the buttons or drop them anywhere on the page, several at once (each is told apart by what's in
it). In Chrome and Edge the lab remembers which files they were (a reference to each, kept in the browser,
not the file) and opens them again next time: at once, or with one click on **Reopen** when the browser
asks again; **Forget files** stops that. Open the panorama, mark the field and find the points
(or open a points export from the site; the stats are optional, for the camera's lens, jersey colours and
players' names), pick a point and **Record the point**: it runs the player finder four times a second through
the point, as Follow does, and keeps what it found (where each person stood, their box, jersey colour), not
the picture. **Save recording** keeps that as a file, so next time it opens in a moment, without the footage; in
Chrome and Edge it saves over the recording it came from, marks and all, once it has one.

Then the tracker runs over the recording again whenever something changes, in well under a second:

- the picture with every box (white: your colour, blue: theirs, orange: neither; dashed: less sure) and
  each player's tag on whoever the tracker has them on (a dashed tag where they're carried on unseen);
- the field from above, with each player's path over the last 4 s;
- the events: every stop (lost, who's who), every jump further than anyone can run, every look a player
  spends outside the field; click one to go there (`a` and `d`, or ⇤ ⇥, go to the previous or next stop);
- **marks**: click someone in the picture or on the map and pick who they really are from the list that pops
  up there (1–9, or ↑ ↓ and Enter; the tracker's guess is labelled; picking a name marked there already takes
  the mark off). Each mark
  scores the tracker (right within 1.5 yd, on someone else, or not placed) and, as a fix after a stop does,
  puts them right from there (or only scores, with the box unticked). A mark fixes the time before it too
  (ticked by default): the tracker also runs backward from it, and each look back to halfway to the mark
  before takes that run for the players the mark placed (their tags show ↶). A point whose line was placed in the
  site starts from it, and its moments placed by hand become marks;
- **Follow**: which team's players to track, ours to begin with. A point without a placed line starts from
  the team's players at the first look, at most seven (a line), those on the field before anyone past its
  lines, all from one end. The list always has seven: one not found at the start (two standing as one box)
  waits to be placed by a mark, and two players can be marked on one box; switching team keeps each side's marks;
- **settings**: every tracking setting (`edge` is how far past the field's lines a player can still be
  matched, to try keeping the sideline out), from `TRACKING` in `src/line_placement.js`, with the score beside the
  defaults' so a change shows at once whether it's better; **Copy changed** copies them.

**New jersey reading** (ticked by default, lab only for now; off reads them as the site does) changes how
players are split into teams (`lab/jerseys.js`): grass and skin are left out of the patch a jersey is read
from (unless a team wears yellow, orange, green or red), the line between the teams is where half of everyone
seen on the field so far falls on each side, as it's always seven and seven, and a jersey is remembered from
look to look only for someone standing alone. Recordings made before it have only the old readings: with their
panorama open, **Reread players** adds the new ones (and what each player looks like, below) and keeps the
marks; then save the recording.

**Work out the whole point at once** (ticked by default, lab only for now; `lab/solver.js`): Follow's tracker
decides at each look and can't take it back; this uses everything seen in the point, before and after. It finds
each player's cheapest path through the people found: smooth, in their colour, through every place they were
marked, with players bargaining over a person two of them want. It also learns what each player looks like
from the paths (`lab/looks.js`: 16 average colours per person, kept in the recording, not a picture) and works
it out again with that as a hint. Tags with ? are where it and the look-by-look tracker disagree; `a` and `d`
step through those.

It learns a player's look only within 6 seconds of their marks (`looksFor`): further off the path may be on someone
else, whose look it would then learn as theirs. Wrong players to put right over the first 10 checks, six recorded
points replayed, by seconds learned from either side of a mark:

| whole point (before) | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 10 | 12 |
|---|---|---|---|---|---|---|---|---|---|---|
| 107 | 104 | 90 | 79 | 73 | 87 | 75 | 78 | 76 | 87 | 85 |

4 to 8 are as good as each other. Tried and left out, as they saved no more on top of this: finer colours from both
videos with a general picture description, looks learned in earlier points, and reading shirt numbers.

The quickest way to a good result is a few checks: **Next check** (`c`) goes to the middle of the longest
stretch without one; put anyone wrong right, then **Everyone's right** (`e`) marks the rest where they're shown.
On the first marked point, simulated from its answers (right/wrong, share of player-looks), with the new
jersey reading in both:

| a check every | look by look, with fill | whole point at once |
|---|---|---|
| 5 s | 83 / 12 | 91 / 5 |
| 10 s | 79 / 16 | 90 / 6 |
| 20 s | 70 / 25 | 86 / 9 |
| 30 s | 64 / 31 | 85 / 11 |

Two players in line with the camera are often found as one tall box, from the front one's feet to the back one's
head. A box 1.2 times a person's height or more (about 3% of them) may hold two: the second stands where the
top of the box puts a head, and a mark on the box can mean either. Before this the one behind was taken to be yards
nearer the camera, so a fix lasted a look. On the third marked point, scored on the user's later marks: 73 → 93%
right after 11 checks, and 18 → 6 more moments to fix; the other two points hardly change.

Marks are only drawn at first; the paths are worked out once for all of them, on **Everyone's right** or on moving to
another look. Until then, whoever was shown on the person just marked as someone else has no tag, so
Everyone's right can't fix them in the wrong place.
That happens beside the page (`lab/solver_worker.js`), so it can be looked through meanwhile: **Working out the paths…**
shows over the picture, the tags from before are faded, and a click on someone waits for the result. Where the browser
can't, it's done in the page.

Two players marked on one person are listed under the checks as worth a second look: often right, so it's only a
note. Boxes tall enough for two are left out, orange means someone in our colour within 10 yd has no name, and ✓
takes one off the list.

The colours picked for the teams are what the shirts are in good light; in a shaded panorama a red one can read
nearly black and a white one dark grey, too far from both to be told apart. When over a third of the people on
the field read as neither colour, the lab goes by your marks instead (`learnShirts` in `lab/jerseys.js`): the shirts
of those marked are ours, the others on the field at the same looks are theirs, learned again as marks are added (a
whole line at one look is enough to start). And someone standing about at a sideline for 12 s (`watching` in
`lab/solver.js`) is taken for an observer or a sub, and costs more to follow; not someone who came
there from the field or goes back onto it (a player waiting out a stoppage), nor, for that player, someone marked
there, for as long as they stand there. On the first point of a second game
(red against white, observers in orange), scored on the user's later marks: 69 → 87% right after the 9 checks to
"Enough", 50 → 85% after 3; the first game's points are unchanged. An observer may also keep up with play along the
line: someone who stays within 2 yd of it for 8 s and gets 4 yd along it at no more than a stroll (`strolling`) costs
the same, wherever they came from. On that game's second point: 75 → 90% right after 5 checks, the same from 7 on;
the other points unchanged, and none of our players was taken for one at any look. Tried and left out: learning from marks always
(better on one point, worse on another), and being stricter about how far past the lines a player can be.

Observers in orange read as a red team, and a player lost near one was often taken up on them. So the lab learns
strangers' shirts from the marks as well (`learnStrangers` in `lab/jerseys.js`): at a look with the whole line marked,
anyone else in our colour is not ours, and people in shirts like theirs cost more to follow (`stranger`). No colour is
built in, so it works for others too. Wrong players to put right over 10 checks, six recorded points, replayed three
times with the checks at slightly different moments: 197 → 171, and 92.8 → 93.7% right meanwhile.

A mark is believed over the jersey: whatever colour the person marked was read as costs that player nothing for up
to 20 s either side, for as long as they stand within a yard of the mark (once they move off, the jersey counts
again: followed further, it was often on somebody else), and a path carries on through a mark at the speed it
came in with. Before this, a teammate standing still but misread as an opponent was handed to whoever stood next
to them between any two marks. On a second take of the third point, scored on the user's later marks: 74 → 99% right
after 11 checks, and 16 → 1 more moments to fix; the other recordings stay within about a point. Tried and left
out: counting a jersey less when the person hasn't moved.

**Find the points** (lab only; `lab/point_finder.js` the rules, `lab/player_scan.js` the looks, `lab/find_view.js` the
panel) finds each point's start *and* end from where everyone stands, instead of marking each one in the site. It
needs only the panorama: **Mark the field…** opens the site's own dialog for its corners. What's marked and found is kept in
this browser for that panorama, and a points export from the site can be opened instead. Jersey colours come from the
stats, or are picked there; they're only for recording a point. A 90-minute game takes about
four minutes in Chrome on a recent Mac. Only how many people stood where is kept, in this browser.

- **Start**: both teams stand on their goal lines with nobody in between, then run. A point starts about 4 s before.
- **End**: the sidelines come onto the field after a goal, so about 20 people become 40. The point ends 2 s before
  they arrive, close to the goal, so the tracker isn't left following players through the crowd.
- **A crowd that play goes on after** (32 s or more) was a stoppage, such as an injury or a timeout: the point ends at
  the next one.
- **Check the end** shows when it took more than 100 s to line up again, or nobody did: a stoppage, halftime, or the
  last point. Each time is a moment people came on: click it to see it, or **Goal** to end the point there.
- **Review**: beside the list, both lenses joined in one picture (scroll to zoom, drag to move). Each point plays up to its end
  and stops there; `←` `→` step ¼ s (with `⇧` 1 s), `J` `L` 5 s, `space` plays, `X` ends the point at the moment on screen,
  `enter` confirms it and goes on to the next one's goal, `S` plays the pull. **✕ Not a point** leaves it out. What's been checked is
  kept, so it can be done in parts. A second or two too late does no harm to the tracking (measured on 3 points, with ends up to
  25 s late); too early loses the score.
- **Add to the points** puts them in step 2's list, leaving points already in the file as they are. **Save points
  file** downloads a new file with them, to open here again or to import in the site.

Checked on a full game (27 points): every pull, no false ones, every start within 1.5 s and every end from 0.3 s
before the marked goal to 3.5 s after. On a second full game,
which the rules weren't set on (27 points): every pull, one false one (fixed since: nobody stood at the other line), every start
kept as suggested, and every end 0.8 to 3.8 s after where it was then marked.

**Earlier points** (lab only; `lab/earlier.js`, worked out beside the page by `lab/earlier_worker.js`): points of the same
game you've checked say how the next one starts. Open their recordings with **Earlier points…**, or drop several at
once: the last point is the one to check, those before it are learned from. A point you check is learned from too when
you go on to another, without opening anything. It takes the same field and team colours, and three looks with the
whole line marked. Two things come of it, for a point nobody has marked yet:

- **your seven**: the ones at one end whose shirts read most like yours did, whatever colour was picked for the team;
- **names**: with the stats open, those of the line seen before are told apart by their looks over the first 2.5 s, and
  given a name only when no other way to share out the names comes close. The others are tagged **?**: click them and
  pick who it is. With fewer than three of the line seen before it names nobody.

Tried on eight recorded points in two games, each going by those before it: all seven found on the six points that
weren't a game's first (the colours picked found them on one), and 10 names given, all right, of 21 on the three points
with at least two players seen before. The settings were chosen on these same points. With only 3 to 5 checks in
the earlier points about 19 in 20 names were right; with checks confirmed without looking, half were wrong. Another
game's looks don't carry over (light, camera, clothes): half right, so they aren't used. None of it is stored: earlier
points are kept while the page is open.

**The follow video** (lab only; `lab/follow.js`, beside the page in `lab/follow_worker.js`): open Veo's moving picture of the
same game as well, and **Read the follow video** (or record a point with it open) reads how each of our players looks in it,
where they're bigger than in the panorama. At each look `lab/follow_view.js` finds where it was pointing by matching the two
pictures, and so who in it is who in the panorama; a person matcher (`lab/matcher.js`, `models/README.md`) turns each of our
players' pictures into 768 numbers that come out alike for one person. The recording keeps those numbers (`seen`, about 1 kB a
player a look: a point's recording about doubles in size), never a picture. The solver cuts the paths wherever two of ours come within 2 yards, and compares each stretch
as a whole with the stretches marked here and with the checked points of the same game (**Earlier points**);
`lab/recognise.js`. On ten points of two games, with five checks each: 52 of 53 crossings of two teammates told right, and
about a quarter fewer players to put right; the two longest points gained nothing. It needs a browser with WebGPU (Chrome, Edge),
and takes about as long as the point, or less. Without the follow video everything works as before.

**The picture** (`lab/joined.js`, `lab/joined_stage.js`): Veo's panorama stacks its two lenses; the lab shows them as
one picture, joined by the graphics chip (WebGL 2) as each frame is shown, with nothing processed ahead or saved.
Each spot is looked up where it is on the ground, and the lenses are 7 cm apart, so they meet to about a pixel;
one fades into the other at midfield. It's a view all round from the camera, so straight lines bend, but people
aren't stretched. At each jump (`C`, `D`, the time bar…) it zooms to our players: those tracked, those marked, and
where those lost were last seen; stepping and playing, it moves only when one is leaving it, and not at all once you've
zoomed or dragged, until the next jump. `F` or **Your players** brings them back, **Whole field** shows it all.
Recordings, clicks and the player finder still go by the panorama's own pixels. Without WebGL 2 it's the two halves,
as on the site.

**Substitutions** during the point, after an injury say (`lab/subs.js`): click the player and **Sub off**, or use
**sub off** in the players' list. They're followed no further, any later marks of them are set aside, and their spot
stays empty while people walk off and on. Once the new player is in play, click them and **Add player…**: the team's
roster, those the stats have coming on in this point first (the stats don't say when); a name that isn't there can
be typed. They're followed from there on, never back into the crowd they came out of. Several spots can be empty at
once. Play is stopped until the spot is taken, so `C` and `D` never stop in between, and it doesn't count as time
without a check; the next check is as play goes on. The Substitutions row lists them: click a name there to change who it was, keeping the time and the marks; ×
removes one that never happened. Kept in the recording (`subs`, `names`). When the stats have no line for the point,
or not all seven, the places left (P1, P2…) are named with **Add player…** too.

Someone the player finder misses (down hurt, or hidden behind others) can be marked without a box: click where they
touch the ground, then **Not this box: mark this exact spot** (`0`) and their name. The mark is kept with
`loose: true`, only that player can be there, and marked twice within 2 yd with no box at one of them, they're held
there in between (`lying` in `lab/solver.js`), on a low box if one was found. So mark them as they go down and again
just before they get up.

A player who runs outside the lines isn't followed there: the finder keeps nobody over 3 yd past them, and that's where
the subs and observers stand. Marked once while out there (on their box or on the spot), they're kept at the line until
they come back on, for up to 15 s, and are picked up again by themselves; the boxes just past the line are then theirs
to use, and nobody else's. Without that mark they'd be looked for on the field.

When to stop (`lab/checks.js`): each check keeps how many players were shown wrong before it. It says **Enough**
once no stretch is longer than a fifth of the point (at least 8 s, at most 17) and at most 2 players were wrong in
the last two checks; until then, at least how many more. It stays so while more are made, as those go where
something looks wrong, unless one finds four or more players wrong. (Checks from before wrong ones were counted go by time
alone: 8 s apart.) Replayed on five recordings, in the order the checks were made: with a flat 17 s two short points
stopped too early (58% right after 2 checks in 19 s, 68% after 5 in 58 s; now 86% after 7 and after 6), and three
longer ones stop where they did (87-99%). A share of the length alone leaves long points too thin (28 s without a
check in one of 141 s) and asks too much of short ones. Against answers the checks didn't use, on two points of one game:

| checks | point of 94 s: right / wrong | point of 27 s: right / wrong |
|---|---|---|
| 1 | 43 / 52 | 70 / 24 |
| 2 | 68 / 27 | 73 / 21 |
| 3 | 80 / 16 | 95 / 0 |
| 4 | 89 / 7 | 95 / 0 |
| 7 | 91 / 4 | |
| 15 | 92 / 4 | |

It stops after 6-9 checks on the first (90-92% right) and 5 on the second (94-95%). The second was scored on
the user's own other checks, about 80 player-looks.

Each player has a colour and a badge (their number, else their initials) used everywhere (`lab/labels.js`): a
mark is that badge in a green ring at their feet, players sharing a box share one tag with a piece for each, and
the list under the map says who shares with whom and who's missing. The keys are listed under the picture
(`?` hides or shows them).

**Point ends here** (`x`) marks the look on screen as the end of the point (`lab/point_end.js`): nobody is
tracked, scored or suggested as a check after it, when both teams walk on. Later looks and marks stay in the
recording, so **Undo end** brings them back. The end is kept in the recording (save it); **Update points file**
also puts it in the points export you opened, as an end you marked rather than an estimate. The site keeps its
own copy of the points in the browser, so it takes the new end only when that file is imported there (Import
points, which replaces the points it has). An end already marked in the points file is used by itself.

Tried on the same point and left out, as they didn't help: following all 14 players, 8 looks a second instead of 4,
and checks placed where the tracking looked doubtful instead of evenly.

The marks' score counts, at each mark, the players it had right, on someone else, or nowhere, and of those
wrong how many it never stopped to ask about since the mark before: those are the mistakes nobody would
catch. **Hidden marks right** scores the tracking between marks: each mark hidden in turn, how many of its
players the tracker had right there running forward from the mark before, and then with the fill back from
the mark after (on the first marked point: 63 → 73 of 116), and again with the whole point worked out at once
(95 of 116).

`npm run replay -- recording.json [--log] [--score-only] [--no-fill] [--old-jerseys] [--until seconds]
[--set name=value]` does the same from the command line (`scripts/replay.mjs`, over `lab/replay.js`);
`--no-fill` leaves the time before each mark as the tracker had it; `--old-jerseys` reads the jerseys as the
site does; `--until` stops at that time in the video, for a point really scored before its
marked end.

### Watching the panorama

With the panorama open, the player's controls have a **Game video / Panorama** switch (`v`) and three
overlays, each shown or hidden by its own button (the choice is kept in this browser):

- **Panorama** plays the panorama in step with the game video, which stays the clock and the sound.
  Scroll to zoom, drag to move, click to play or pause.
- **Field lines** and **Names** are drawn over the panorama only. Veo's follow-cam pans and zooms in ways
  the page can't measure, so nothing can be placed on it; the panorama's camera is solved from the field's
  corners. Names come from the point's placed line, moving smoothly between the moments placed (a straight
  line between moments up to 3 s apart); between placed moments further apart, or outside them, there are
  none. Players aren't found again while it plays, so there are no live boxes.
- **Map** shows the field from above with the placed players, over either view.

## Step 3: export clips

**Export clips…** cuts each point and each marked moment out of the open video, on this computer:

- **Points** run from a little before the pull to a little after the end; **moments** from a few seconds
  before (to see the throw that led to a catch) to a moment after. The seconds are yours to set, and are
  remembered in this browser.
- Every point and moment is ticked to start with. The **›** before Points or Moments opens a list of each one (with
  its times, the stats' O/D and score or what happened, and its size) to tick just the ones you want; **All**
  and **None** are in the list. The Points / Moments box itself ticks all of that kind, or none when all are
  ticked. Choices last until you leave the page; points and moments marked later start ticked.
- No re-encoding: the clips copy the video's own frames, so they keep the full quality and a whole game's
  clips take seconds. Each clip still starts exactly at its time (it carries the frames from the keyframe
  before and tells players to start showing at the right one).
- **Download .zip** gives one zip holding a folder of the clips and `clips.json` (`<video> clips.zip`; open it
  to unzip). The clips are stored as they are, not compressed (video doesn't shrink), so the zip is the clips'
  size; making it reads each clip once for its checksum, a few seconds a GB. Zips over 4 GB use the ZIP64
  extension, which macOS, Windows and `unzip` read.
- Names say where they belong: `p03.mp4` for point 3, `p03-m05-goal-robyn-fennig-sean-treacy-goal.mp4` for
  its fifth moment (the stats' words, when the stats are loaded), `at-3m20s.mp4` for a moment between points.
- `clips.json` goes with them (`player-detector/clips` v1): per clip, `file`, `kind` (`point` / `moment`),
  `point`, `start_s` / `end_s` (and `*_ref_s` on the reference clock); for moments also `event_id` (the
  stats export's id), `moment_s`, `moment_in_clip_s` (where in the clip it happens) and, with stats loaded,
  `stats` (`kind`, `side`, `text`, `player`, `receiver`, `blocker`, `stats_point`). With that and the clips,
  another tool (such as the stats website) can show each stat with its clip.

Clips need an MP4 or MOV with H.264 or H.265 video (what phones and Veo record).

Planned next: following each placed player through the point on the panorama, with suggestions for who's
who, and tying the stats' moments to where they happened.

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
     "start_ref_s": 192.971, "end_ref_s": 283.221, "end_estimated": false, "note": ""}
  ]
}
```

- `*_s` are seconds on the video file's own clock, to the millisecond. `end_s` is `null` for an open point.
- `teams`: `{us: {color, from}, them: {color, from}}`, each `color` `#rrggbb` or `null`, `from` `stats` (the
  scoreboard's colour) or `you`. `panorama`: `{name, size, duration_s}` of the panorama video, or `null`.
  Importing a file without them keeps the ones this browser has.
- `field`: the field's corners on the panorama, or `null`: `{corners: {A_back_near: {u, v}, …}, frame_s, size:
  {length, width, endzone}, from}`. `u, v` are pixels of the 2048×2048 panorama frame (left lens on top); end
  zone A is the end on the camera's left; `from` is `stats` or `you`. Export JSON adds `field.camera`, solved
  from the corners: the field frame is in yards (x from A's back line, y from the near sideline, z up), and
  `rotation`·p + `centre` takes a point p from the camera rig's frame to the field (`lens` says whose lens
  numbers were used: `default` Veo's, or `stats` the export's), with each corner's miss in yards.
- A point's `line` (or `null`): where its players stood, moment by moment,
  `{frames: [{time_s, players: [{player_id, u, v, guess?}]}]}`, earliest first. `u, v` are the player's feet
  in the panorama frame, `player_id` the stats export's id for them, and `guess: true` a place carried on
  from a nearby moment that wasn't checked. An older single-moment `{time_s, players}` reads as one frame. With the field's
  camera, Export JSON adds `x_yd, y_yd` (their place on the field), and with the stats loaded `name` and
  `number`. Importing brings the line back.
- `end_estimated` is `true` when the end is only the next pull (from a suggestion), not a marked goal.
- `*_ref_s` add the **clock offset**. For a clip trimmed from a longer recording, set the offset to the
  source time of the clip's first frame, and the `*_ref_s` times land on the source recording's clock. This
  is how results line up with other tools that time events against the full game video (for example a
  stats export whose `main_time_s` is on the original Veo clock).
- With stats loaded, the JSON adds a top-level `stats` (`game`, `read_from`, `paired_by`: `time` or
  `order`, `offset_s`: stats time + offset = video time, and a note that the names came from the loaded
  export), and each point a `stats` object (`null` if it paired with none): `stats_point`, `starting` (`O` /
  `D`, ours), `score_before` (`"1-1"`, us first), `scored_by` (`us` / `them`), `line`, `line_numbers`,
  `opponent_line`, `substitutions`. Importing such a file brings back the points only; load the stats again
  for the labels.
- `moments`: `[{event_id, time_s, time_ref_s}]`, sorted by time, always (marks are kept without the stats).
  `event_id` is the stats export's own id for the event, so another tool holding the same stats (such as the
  stats website) can join each moment to its stat directly. With stats loaded, each moment adds `stats`:
  `stats_point`, `kind` (`pickup` / `catch` / `goal` / `turnover`), `side` (`us` / `them`), `text`, and
  `player`, `receiver`, `blocker` (names or `null`). Importing a file brings the moments back.

## Code

- `src/points_model.js`: the document model. Pure functions, no DOM, so other tools and node can import it.
- `src/stats_import.js`: stats exports. A reader per format into one plain shape (games, points, lines),
  then pairing with the marked points by time. Pure functions, no DOM. Its tests use a small made-up export.
- `src/mp4_clip.js`: cuts a clip out of an MP4 without re-encoding (copies the samples, writes new headers
  with an edit list for the exact start). Pure: it returns header bytes and byte ranges of the source, which
  the page turns into a Blob of file slices. `src/clips.js`: which clips to cut, their names and `clips.json`.
  `src/zip.js`: a stored (uncompressed) zip around the clips' Blobs, ZIP64 when needed, and CRC-32.
- `src/field_calibration.js`: Veo's lens (panorama pixel ↔ ray) and the camera solved from the field's corners
  (pixel ↔ field yards). `src/field_dialog.js`: the Mark the field dialog. `src/panorama_stage.js`: the
  panorama picture both dialogs share (a frame at a time, zoom, drag, clicks, the magnifier).
- `src/detection.js` (pure: tiles, reading the model's output) and `src/person_detector.js` (runs YOLOX-s,
  `models/yolox_s.onnx`, with ONNX Runtime Web from jsDelivr). `src/line_placement.js` (pure: who stands on the
  field, where in yards, which team, who followed whom to the next moment) and `src/line_dialog.js`: the Place the line dialog. `models/README.md`
  says where the model comes from and its licence (Apache-2.0).
- `src/pull_detector.js`: camera-pan measurement, pull suggestions and estimated ends. Pure functions, no DOM.
- `src/decode_scanner.js` + `src/decode_scan_worker.js`: the scan. Reads the MP4's frame table
  (`src/mp4_demux.js`, pure), decodes every frame with WebCodecs in a worker and analyzes one every 0.1 s.
- `src/scanner.js` + `src/rate_control.js`: the playback fallback. Plays the video fast and feeds frames to the
  detector, adjusting the speed to what the browser can deliver.
- `test/fixtures/veo_pan_16x.json`: per-second pan numbers (no footage) from a real Veo clip, with its
  hand-marked pulls, so the detector is checked against real data.
- `src/game_view.js`: the player's picture and controls: media controls, the game video / panorama switch,
  and the overlays.
- `src/app.js`, `index.html`, `src/style.css`: the page. No framework, no build step.
- `lab/`: the tracking lab (see The tracking lab): `lab/replay.js` runs the tracker over a recording and
  scores it (pure), `lab/lab.js` is the page. `scripts/replay.mjs` is the same from the command line.
- `test/`: `npm test` (node's built-in test runner; Node 20+). The clip tests cut a made-up movie (a sample
  table over fake bytes), so no footage is needed.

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

It stamps a new version on the stylesheet and every module in `src/`, in `index.html` and in the tracking
lab's `lab/index.html` (which also stamps its own script, stylesheet and modules). `npm test` fails if a module is missing
from the import map or the versions disagree. The page's own imports stay plain (`'./points_model.js'`); the
import map sends each to its versioned address.

## Hosting (GitHub Pages)

The repo is the site. In GitHub: **Settings → Pages → Build and deployment → Deploy from a branch →
`main` / `(root)`**. It is then served at https://bap034.github.io/player-detector/.
