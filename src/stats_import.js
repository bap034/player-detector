// Stats import: reads a stats export that the visitor picks and lines its points up with the points
// marked on the video. Pure functions, no DOM.
//
// The export is the visitor's file: the page reads it in the browser and keeps the result in memory only.
// Nothing from it is saved, uploaded or committed.
//
// Formats are read by a reader each, into one plain shape that the rest of this module (and the page) uses:
//   {format, games: [{id, date, tournament, us, opponent, videoLink, timeSource, points}]}
// where each point (one per point, in order) is
//   {number, starting ('O' | 'D', for our team, or null), score: {us, them} before it, scoredBy ('us' |
//    'them' | null), stats_s (its start on the export's video clock, or null), line and opponentLine
//    ([{id, name, number}]), substitutions ([{side, in, out}]), events}.
// events are the point's moments in stats order, each one thing to find in the video:
//   {id (the stats event's own id), kind ('pickup' | 'catch' | 'goal' | 'turnover'), side ('us' | 'them'),
//    text ('Vicki → Harper · goal'), player / receiver / blocker (names, or null)}.
// Readers so far: the stats website's library export ('righttrousers' v1). The stats app's own export is
// expected to carry the same values; it gets its own reader once a sample is in hand.

export const LIBRARY_FORMAT = 'righttrousers';
export const LIBRARY_VERSION = 1;

// Matching marked points to stats points: stats times are typed in by hand, often to the nearest few
// seconds, and may sit on another clock (a trimmed clip): an offset is found first, then each point must
// lie within this of its stats time.
export const MATCH_SECONDS = 30;

/** Reads any supported stats export into the plain shape (see the header). */
export function readStats(data) {
  if (data?.format === LIBRARY_FORMAT) return readLibrary(data);
  throw Error('Not a stats export this page can read yet (expected the stats website\'s library export)');
}

/** Reader: the stats website's library export. */
function readLibrary(data) {
  if (data.version !== LIBRARY_VERSION) throw Error(`Stats export version ${data.version} is not supported (expected ${LIBRARY_VERSION})`);
  if (!Array.isArray(data.games)) throw Error('The stats export has no games');
  return {format: `${LIBRARY_FORMAT} v${LIBRARY_VERSION}`, games: data.games.map(game => libraryGame(data, game))};
}

/** "6:26", "33:51.85", "1:02:03" → seconds; anything else → null. */
export function parseStatsTime(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!/^\d+(:\d{1,2}){1,2}(\.\d+)?$/.test(trimmed)) return null;
  return trimmed.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

function teamName(data, id) {
  return data.teams?.find(team => team.id === id)?.name ?? null;
}

function people(data, game) {
  const byId = new Map();
  for (const team of data.teams ?? []) for (const player of team.players ?? []) byId.set(player.id, player);
  for (const player of game.opponents ?? []) byId.set(player.id, player);
  return id => {
    const player = byId.get(id);
    return {id, name: player?.name ?? 'Unknown player', number: player?.number ?? ''};
  };
}

function isGoal(event) {
  return (event.type === 'pass' && event.outcome === 'goal') || event.type === 'unattributed_goal';
}

function libraryGame(data, game) {
  const person = people(data, game);
  const listed = typeof game.videoTimestamps === 'string' ? game.videoTimestamps.split('\n').map(parseStatsTime) : [];
  const starts = game.events.filter(event => event.type === 'point_start');
  // One clock for the whole game: mixing the two would break the offset.
  const source = starts.some(event => parseStatsTime(event.videoTimestamp) !== null) ? 'videoTimestamp'
    : listed.some(time => time !== null) ? 'videoTimestamps'
    : starts.some(event => typeof event.veoSeconds === 'number') ? 'veoSeconds' : null;
  const points = [];
  const score = {us: 0, them: 0};
  let current = null;
  const finish = () => {
    if (!current) return;
    if (current.scoredBy) score[current.scoredBy]++;
    points.push(current);
  };
  for (const [eventIndex, event] of game.events.entries()) {
    if (event.type === 'point_start') {
      finish();
      const index = points.length;
      const stats_s = source === 'videoTimestamp' ? parseStatsTime(event.videoTimestamp)
        : source === 'videoTimestamps' ? listed[index] ?? null
        : source === 'veoSeconds' && typeof event.veoSeconds === 'number' ? event.veoSeconds : null;
      current = {
        number: index + 1,
        starting: event.starting === 'O' || event.starting === 'D' ? event.starting : null,
        score: {...score},
        scoredBy: null,
        stats_s,
        line: (event.line ?? []).map(person),
        opponentLine: (event.opponentLine ?? []).map(person),
        substitutions: [],
        events: [],
      };
    } else if (current) {
      const moment = libraryMoment(event, person);
      // An event without its own id gets one from its place in the game (stable for the same export).
      if (moment) current.events.push({...moment, id: moment.id ?? `${game.id}#${eventIndex}`});
      if (event.type === 'point_end' && (event.winner === 'us' || event.winner === 'them')) current.scoredBy = event.winner;
      else if (isGoal(event) && !current.scoredBy && (event.side === 'us' || event.side === 'them')) current.scoredBy = event.side;
      else if (event.type === 'substitution') {
        current.substitutions.push({side: event.side, in: person(event.inId), out: person(event.outId)});
      }
    }
  }
  finish();
  return {
    id: game.id, date: game.date ?? null, tournament: game.tournament || null,
    us: teamName(data, game.teamId), opponent: game.opponent ?? null, videoLink: game.videoLink || null,
    timeSource: source, points,
    // The scoreboard's jersey colours ('#rrggbb' or null).
    colors: {us: hexColor(game.scoreboard?.us?.color), them: hexColor(game.scoreboard?.them?.color)},
    // Each team's jerseys from its team record ([{name ('dark', 'light', …), color}]), for picking a colour.
    jerseys: {us: teamJerseys(data, game.teamId), them: teamJerseys(data, game.opponentTeamId)},
    // Where the Veo camera stood, if the website has it: {veo (a Veo's panorama, not a 360° camera), lens, field_yards,
    // cones: {A_back_near: {u, v}, …}} (cones clicked on the panorama), or null.
    camera: veoCamera(game.veoSession),
  };
}

function veoCamera(session) {
  if (!session || typeof session !== 'object') return null;
  const veo = Boolean(session.lens?.cameraMatrices);
  const cones = {};
  for (const [name, at] of Object.entries(session.cones ?? {})) {
    if (at && Number.isFinite(at.u) && Number.isFinite(at.v)) cones[name] = {u: at.u, v: at.v};
  }
  return {veo, lens: veo ? session.lens : null, field_yards: session.field_yards ?? null, cones: veo ? cones : {}};
}

function teamJerseys(data, teamId) {
  const team = (data.teams ?? []).find(candidate => candidate.id === teamId);
  return Object.entries(team?.jerseys ?? {}).map(([name, color]) => ({name, color: hexColor(color)})).filter(jersey => jersey.color);
}

const hexColor = value => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null);

const OUTCOMES = {goal: 'goal', throwaway: 'throwaway', drop: 'drop', stall: 'stall'};

/** A library event as a moment to find in the video, or null (forces, substitutions, point ends). */
function libraryMoment(event, person) {
  const name = id => (id && id !== 'unguarded' ? person(id).name : null);
  const side = event.side === 'us' || event.side === 'them' ? event.side : null;
  if (event.type === 'possession_start') {
    const player = name(event.playerId), puller = name(event.pullerId);
    return {id: event.id, kind: 'pickup', side, player, receiver: null, blocker: null,
      text: `${player ?? 'Someone'} picks up` + (puller ? ` (pull by ${puller})` : '')};
  }
  if (event.type === 'pass') {
    const player = name(event.throwerId), receiver = name(event.receiverId), blocker = name(event.blockerId);
    const outcome = event.outcome === 'block' ? `blocked${blocker ? ` by ${blocker}` : ''}` : OUTCOMES[event.outcome] ?? '';
    const kind = event.outcome === 'goal' ? 'goal' : event.outcome === 'complete' || !event.outcome ? 'catch' : 'turnover';
    const throw_ = event.outcome === 'stall' || !receiver ? (player ?? 'Someone') : `${player ?? 'Someone'} → ${receiver}`;
    return {id: event.id, kind, side, player, receiver, blocker, text: throw_ + (outcome ? ` · ${outcome}` : '')};
  }
  if (event.type === 'turnover') {
    const blocker = name(event.blockerId);
    const why = String(event.reason ?? '').replace(/_/g, ' ');
    return {id: event.id, kind: 'turnover', side, player: null, receiver: null, blocker,
      text: `Turnover${why ? ` · ${why}` : ''}${blocker ? ` · block by ${blocker}` : ''}${event.callahan ? ' · Callahan' : ''}`};
  }
  if (event.type === 'unattributed_goal') {
    return {id: event.id, kind: 'goal', side, player: null, receiver: null, blocker: null, text: 'Goal'};
  }
  return null;
}

// ---- on the plain shape ----

export function findGame(stats, id) {
  const game = stats.games.find(candidate => candidate.id === id);
  if (!game) throw Error(`No game ${id} in the stats export`);
  return game;
}

/** A game's final score. */
export function finalScore(game) {
  const last = game.points.at(-1);
  return last ? {us: last.score.us + (last.scoredBy === 'us'), them: last.score.them + (last.scoredBy === 'them')} : {us: 0, them: 0};
}

/** The games to pick from, newest first. */
export function listGames(stats) {
  return stats.games.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

/** "2026-09-26 · Regionals · Mischief vs Tower · 12–15" */
export function describeGame(game) {
  const score = finalScore(game);
  const final = game.points.length ? ` · ${score.us}–${score.them}` : '';
  return [String(game.date ?? '').slice(0, 10), game.tournament, `${game.us ?? 'Us'} vs ${game.opponent ?? 'them'}`]
    .filter(Boolean).join(' · ') + final;
}

/**
 * Pairs the video's marked point starts (seconds, any order) with a game's stats points.
 * With stats times: finds the clock offset (video = stats + offset) that lines up the most points, then
 * pairs in time order, each within MATCH_SECONDS; points the other side lacks stay unpaired, so a missed or
 * extra point does not shift the rest. Without stats times: pairs in order, and says so.
 * Returns {offset_s, byOrder, pairs: [{marked: index into the sorted starts, stats: index}], unmatchedMarked,
 * unmatchedStats} with indexes into sorted starts and into statsPoints.
 */
export function pairPoints(markedStarts, statsPoints) {
  const marked = markedStarts.slice().sort((a, b) => a - b);
  const timed = statsPoints.map((point, index) => ({index, time: point.stats_s})).filter(item => item.time !== null);
  const result = pairs => {
    const usedMarked = new Set(pairs.map(pair => pair.marked));
    const usedStats = new Set(pairs.map(pair => pair.stats));
    return {
      pairs,
      unmatchedMarked: marked.map((_, index) => index).filter(index => !usedMarked.has(index)),
      unmatchedStats: statsPoints.map((_, index) => index).filter(index => !usedStats.has(index)),
    };
  };
  if (timed.length < 2 || !marked.length) {
    const count = Math.min(marked.length, statsPoints.length);
    return {offset_s: null, byOrder: true, ...result(Array.from({length: count}, (_, index) => ({marked: index, stats: index})))};
  }
  let best = null;
  for (const start of marked) {
    for (const item of timed) {
      const offset = start - item.time;
      const pairs = alignInOrder(marked, timed, offset);
      const error = pairs.reduce((sum, pair) => sum + pair.error, 0);
      if (!best || pairs.length > best.pairs.length || (pairs.length === best.pairs.length && error < best.error)) {
        best = {offset, pairs, error};
      }
    }
  }
  // Refine: the median difference of the pairs found, then pair again with it.
  const differences = best.pairs.map(pair => marked[pair.marked] - timed[pair.timed].time).sort((a, b) => a - b);
  const offset = differences[differences.length >> 1];
  const pairs = alignInOrder(marked, timed, offset).map(pair => ({marked: pair.marked, stats: timed[pair.timed].index}));
  return {offset_s: Math.round(offset * 1000) / 1000, byOrder: false, ...result(pairs)};
}

/** Most pairs (then least total error) in time order with |marked - (stats + offset)| <= MATCH_SECONDS. */
function alignInOrder(marked, timed, offset) {
  // Longest common subsequence over "close enough", by dynamic programming: small inputs (a game's points).
  const rows = marked.length, columns = timed.length;
  const count = Array.from({length: rows + 1}, () => new Array(columns + 1).fill(0));
  const error = Array.from({length: rows + 1}, () => new Array(columns + 1).fill(0));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      let bestCount = count[i + 1][j], bestError = error[i + 1][j];
      if (count[i][j + 1] > bestCount || (count[i][j + 1] === bestCount && error[i][j + 1] < bestError)) {
        bestCount = count[i][j + 1]; bestError = error[i][j + 1];
      }
      const gap = Math.abs(marked[i] - (timed[j].time + offset));
      if (gap <= MATCH_SECONDS) {
        const takeCount = count[i + 1][j + 1] + 1, takeError = error[i + 1][j + 1] + gap;
        if (takeCount > bestCount || (takeCount === bestCount && takeError < bestError)) {
          bestCount = takeCount; bestError = takeError;
        }
      }
      count[i][j] = bestCount;
      error[i][j] = bestError;
    }
  }
  const pairs = [];
  let i = 0, j = 0;
  while (i < rows && j < columns) {
    const gap = Math.abs(marked[i] - (timed[j].time + offset));
    if (gap <= MATCH_SECONDS && count[i][j] === count[i + 1][j + 1] + 1 && error[i][j] === error[i + 1][j + 1] + gap) {
      pairs.push({marked: i, timed: j, error: gap});
      i++; j++;
    } else if (count[i][j] === count[i + 1][j] && error[i][j] === error[i + 1][j]) i++;
    else j++;
  }
  return pairs;
}

/**
 * The game that best fits the marked starts: most points paired by time, needing at least 3 (or all of
 * them, for fewer marks). Null when none fits.
 */
export function suggestGame(stats, markedStarts) {
  let best = null;
  for (const game of stats.games) {
    const points = game.points;
    if (points.filter(point => point.stats_s !== null).length < 2) continue;
    const pairing = pairPoints(markedStarts, points);
    const share = pairing.pairs.length / Math.max(1, Math.min(markedStarts.length, points.length));
    if (!best || pairing.pairs.length > best.count || (pairing.pairs.length === best.count && share > best.share)) {
      best = {id: game.id, count: pairing.pairs.length, share};
    }
  }
  const needed = Math.min(3, markedStarts.length);
  return best && needed > 0 && best.count >= needed && best.share >= 0.6 ? best.id : null;
}

/** "Phellon 5, Vicki 9, …" */
export function describeLine(line) {
  return line.map(player => player.number ? `${player.name} ${player.number}` : player.name).join(', ');
}

/** What a marked point gets from its stats point, for the list and the export. */
export function pointLabel(statsPoint) {
  return {
    stats_point: statsPoint.number,
    starting: statsPoint.starting,
    score_before: `${statsPoint.score.us}-${statsPoint.score.them}`,
    scored_by: statsPoint.scoredBy,
    line: statsPoint.line.map(player => player.name),
    line_numbers: statsPoint.line.map(player => player.number),
    opponent_line: statsPoint.opponentLine.map(player => player.name),
    substitutions: statsPoint.substitutions.map(sub => ({side: sub.side, in: sub.in.name, out: sub.out.name})),
  };
}
