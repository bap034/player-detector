// Finds people in frames of the panorama, off the page's own thread, for player_scan.js.
// In: {id, bitmap, areas}. Out: {type: 'ready', backend}, then {type: 'found', id, boxes} for each, or {type: 'error', message}.

// Load the finder at this worker's own version (?v=...): the page's import map doesn't reach workers.
const finder = import(`../src/person_detector.js${self.location.search}`);

finder.then(({loadDetector}) => loadDetector()).then(
  ({backend}) => self.postMessage({type: 'ready', backend}),
  problem => self.postMessage({type: 'error', message: `the player finder could not load (${problem.message})`}));

self.onmessage = async ({data: {id, bitmap, areas}}) => {
  try {
    const {detectPeople} = await finder;
    self.postMessage({type: 'found', id, boxes: await detectPeople(bitmap, areas)});
  } catch (problem) {
    self.postMessage({type: 'error', message: problem.message});
  } finally {
    bitmap.close();
  }
};
