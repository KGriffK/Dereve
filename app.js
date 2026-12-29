/* DEREVE: a machine for getting lost.
 * No build step, no framework. Leaflet draws the map, Overpass finds real places.
 * Your question (words, a drawing, or silence) seeds a three-coin I Ching cast.
 * The hexagram chooses a direction, a kind of place and how far you go. Candidates are
 * then ranked for beauty and interest, and kept away from motorways.
 */
(() => {
  'use strict';

  // ---------- constants ----------
  const SPEED_KMH = { foot: 4.8, bike: 15 };
  const DETOUR = 0.7;            // straight-line distance is ~70% of the travelled distance
  const MIN_FRACTION = 0.3;      // never closer than 30% of the maximum
  const OVERPASS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];
  const ELEVATION_API = 'https://api.open-meteo.com/v1/elevation';
  const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const STORE_KEY = 'dereve.journal.v1';
  const SESSION_KEY = 'dereve.session.v1';   // the open result and its draft note, for this tab only
  const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isMobile = () => window.matchMedia('(max-width: 800px)').matches;

  // ---------- seeded randomness ----------
  function xmur3(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    return () => {
      h = Math.imul(h ^ (h >>> 16), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      return (h ^= h >>> 16) >>> 0;
    };
  }
  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rngFrom = (s) => mulberry32(xmur3(s)());
  const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function shuffled(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  // ---------- geo ----------
  const rad = (d) => (d * Math.PI) / 180;
  const deg = (r) => (r * 180) / Math.PI;
  function haversineKm(a, b) {
    const R = 6371, dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function project(p, bearing, km) {
    const R = 6371, d = km / R, f1 = rad(p.lat), l1 = rad(p.lon);
    const f2 = Math.asin(Math.sin(f1) * Math.cos(d) + Math.cos(f1) * Math.sin(d) * Math.cos(bearing));
    const l2 = l1 + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(f1), Math.cos(d) - Math.sin(f1) * Math.sin(f2));
    return { lat: deg(f2), lon: ((deg(l2) + 540) % 360) - 180 };
  }
  function bearingBetween(a, b) {
    const dl = rad(b.lon - a.lon);
    return Math.atan2(
      Math.sin(dl) * Math.cos(rad(b.lat)),
      Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dl)
    );
  }
  const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
  const compassName = (b) => COMPASS[Math.round((((b % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 4)) % 8];

  // Flat local plane in metres around `ref`, good enough for a few kilometres.
  const toXY = (p, ref) => ({ x: rad(p.lon - ref.lon) * 6371000 * Math.cos(rad(ref.lat)), y: rad(p.lat - ref.lat) * 6371000 });
  const ccw = (a, b, c) => (c.y - a.y) * (b.x - a.x) > (b.y - a.y) * (c.x - a.x);
  const segIntersect = (a, b, c, d) => ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
  function pointSegDist(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1) : 0;
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }

  // ---------- I Ching ----------
  // Trigrams in the order used by HEX_TABLE. `key` is the lines bottom to top (1 = unbroken).
  // `dir` is the compass direction in King Wen's "Later Heaven" arrangement.
  const TRIGRAMS = [
    { key: '111', name: 'Heaven',   dir: 315, cats: ['high'] },
    { key: '100', name: 'Thunder',  dir: 90,  cats: ['machine'] },
    { key: '010', name: 'Water',    dir: 0,   cats: ['water'] },
    { key: '001', name: 'Mountain', dir: 45,  cats: ['old'] },
    { key: '000', name: 'Earth',    dir: 225, cats: ['green'] },
    { key: '011', name: 'Wind',     dir: 135, cats: ['threshold'] },
    { key: '101', name: 'Fire',     dir: 180, cats: ['art'] },
    { key: '110', name: 'Lake',     dir: 270, cats: ['food'] },
  ];
  // King Wen numbers. Rows: lower trigram. Columns: upper trigram. Same order as TRIGRAMS.
  const HEX_TABLE = [
    [1, 34, 5, 26, 11, 9, 14, 43],
    [25, 51, 3, 27, 24, 42, 21, 17],
    [6, 40, 29, 4, 7, 59, 64, 47],
    [33, 62, 39, 52, 15, 53, 56, 31],
    [12, 16, 8, 23, 2, 20, 35, 45],
    [44, 32, 48, 18, 46, 57, 50, 28],
    [13, 55, 63, 22, 36, 37, 30, 49],
    [10, 54, 60, 41, 19, 61, 38, 58],
  ];
  // [name, a short original line for walking with]
  const HEX = [
    ['The Creative', 'Begin before you feel ready.'],
    ['The Receptive', 'Let the place come to you.'],
    ['Difficulty at the Beginning', 'It is allowed to be confusing at first.'],
    ['Youthful Folly', 'Be a beginner. Ask the obvious question.'],
    ['Waiting', 'Something is almost ready. Walk slowly.'],
    ['Conflict', 'Notice where you are arguing with yourself.'],
    ['The Army', 'Order helps. Do not let it harden.'],
    ['Holding Together', 'Stay close to what you trust.'],
    ['Small Taming', 'Small gestures. Gentle restraint.'],
    ['Treading', 'Step carefully. The path is narrow and fine.'],
    ['Peace', 'Things are in balance. Enjoy the walk.'],
    ['Standstill', 'Nothing moves yet. Move anyway, quietly.'],
    ['Fellowship', 'Look for kinship in strangers.'],
    ['Great Possession', 'You already carry more than you think.'],
    ['Modesty', 'Go humbly. Notice small things.'],
    ['Enthusiasm', 'Let a little delight lead.'],
    ['Following', 'Follow, and see where being led takes you.'],
    ['Mending', 'Something worn needs tending. Look at what was left behind.'],
    ['Approach', 'Draw near, without hurry.'],
    ['Contemplation', 'Watch more than you act.'],
    ['Biting Through', 'Face the thing you have been chewing around.'],
    ['Grace', 'There is beauty in the plain. Look at surfaces.'],
    ['Falling Away', 'Let what is loosening let go.'],
    ['Return', 'Turn back toward something you left.'],
    ['Innocence', 'Act without calculation.'],
    ['Great Taming', 'Gather strength by holding still a while.'],
    ['Nourishment', 'What are you feeding? What feeds you?'],
    ['Great Excess', 'The load is heavy. Set a piece of it down.'],
    ['The Deep Water', 'Go through the deep place with care, and keep going.'],
    ['The Clinging', 'Attend to whatever you hold on to for light.'],
    ['Influence', 'Allow yourself to be moved.'],
    ['Duration', 'Return to what lasts.'],
    ['Retreat', 'Step back to see more clearly.'],
    ['Great Power', 'Use your strength gently.'],
    ['Progress', 'Light is rising. Walk toward it.'],
    ['The Dimming of the Light', 'Keep your light small and private for now.'],
    ['The Family', 'Think of home, however you define it.'],
    ['Opposition', 'Difference is useful. Walk where you disagree with yourself.'],
    ['Obstruction', 'The way is blocked. Turn, and see what turning shows.'],
    ['Deliverance', 'A knot is loosening.'],
    ['Decrease', 'Give something up. Notice what remains.'],
    ['Increase', 'Be generous with your attention.'],
    ['Breakthrough', 'Say the thing plainly.'],
    ['Coming to Meet', 'Something unexpected approaches. Be polite to it.'],
    ['Gathering Together', 'Go where people gather, or once gathered.'],
    ['Pushing Upward', 'Climb slowly and steadily.'],
    ['Weariness', 'You are tired. Be kind about it.'],
    ['The Well', 'Go deep. The source is old and clear.'],
    ['Revolution', 'Shed an old skin.'],
    ['The Cauldron', 'Something is being transformed.'],
    ['The Arousing', 'A shock, then calm. Stay steady.'],
    ['Keeping Still', 'Stop. Let the mind settle like silt.'],
    ['Gradual Development', 'One step at a time is enough.'],
    ['The Marrying Maiden', 'Look at the promises you are living inside.'],
    ['Abundance', 'A full moment. Do not hoard it.'],
    ['The Wanderer', 'You are a guest here. Be light on the land.'],
    ['The Gentle', 'Gentle persistence works like wind.'],
    ['The Joyous', 'Joy is shared. Smile at something.'],
    ['Dispersion', 'Let what is tight dissolve.'],
    ['Limitation', 'Choose a boundary and respect it.'],
    ['Inner Truth', 'Listen for what you actually believe.'],
    ['Small Excess', 'Stay low. Small things, small steps.'],
    ['After Completion', 'It is done. Keep noticing anyway.'],
    ['Before Completion', 'Almost. Enjoy the unfinished.'],
  ];

  // Three coins per line: heads = 3, tails = 2. 6 and 9 are "moving" lines.
  function castLines(rng) {
    return Array.from({ length: 6 }, () => (rng() < 0.5 ? 2 : 3) + (rng() < 0.5 ? 2 : 3) + (rng() < 0.5 ? 2 : 3));
  }
  const triIndex = (yang) => TRIGRAMS.findIndex((t) => t.key === yang.map((y) => (y ? '1' : '0')).join(''));
  function hexFromYang(yang) {
    const lo = triIndex(yang.slice(0, 3)), up = triIndex(yang.slice(3));
    const n = HEX_TABLE[lo][up];
    return { n, lo, up, name: HEX[n - 1][0], line: HEX[n - 1][1] };
  }

  // ---------- kinds of place ----------
  const CATS = {
    water:    { label: 'somewhere damp',            q: ['["amenity"="fountain"]', '["waterway"~"weir|lock_gate|waterfall|dam"]', '["natural"~"spring|beach"]', '["man_made"~"water_tower|pier|water_well"]'] },
    green:    { label: 'a green interruption',      q: ['["leisure"~"park|garden|nature_reserve|common"]', '["natural"~"wood|heath|grassland"]'] },
    old:      { label: 'something old and quiet',   q: ['["historic"]', '["amenity"="place_of_worship"]', '["landuse"="cemetery"]'] },
    art:      { label: 'something made to be seen', q: ['["tourism"~"artwork|gallery"]', '["historic"~"monument|memorial"]'] },
    high:     { label: 'a high or lonely place',    q: ['["tourism"="viewpoint"]', '["man_made"~"tower|chimney|lighthouse"]', '["natural"="peak"]'] },
    food:     { label: 'a place that feeds',        q: ['["amenity"~"cafe|pub|bar|fast_food"]', '["shop"~"bakery|deli"]'] },
    threshold:{ label: 'a threshold',               q: ['["highway"="steps"]', '["bridge"="yes"]["highway"~"footway|path|cycleway"]', '["tunnel"="yes"]["highway"~"footway|path|cycleway"]', '["railway"="level_crossing"]'] },
    nowhere:  { label: 'the in-between',            q: ['["landuse"~"brownfield|greenfield"]', '["highway"="path"]', '["amenity"="bench"]', '["leisure"="pitch"]'] },
    enclosure:{ label: 'somewhere held and round',  q: ['["place"="square"]', '["highway"~"pedestrian|mini_roundabout"]', '["amenity"="fountain"]', '["leisure"="playground"]'] },
    forgotten:{ label: 'things that were kept',     q: ['["shop"~"second_hand|antiques|books|charity|variety_store"]', '["amenity"="marketplace"]'] },
    machine:  { label: 'infrastructure poetry',     q: ['["power"~"substation|tower"]', '["man_made"~"works|storage_tank|surveillance"]', '["railway"~"station|halt|tram_stop"]'] },
    // fallbacks, used when the hexagram's own kind of place is not there
    interest: { label: 'something of interest',     q: ['["tourism"~"viewpoint|artwork|museum|gallery"]', '["amenity"~"library|fountain|bench"]', '["leisure"~"park|garden|nature_reserve|common"]', '["historic"]', '["natural"~"wood|water|spring|beach|peak"]', '["waterway"~"weir|waterfall|lock_gate"]'] },
    ordinary: { label: 'an ordinary corner',        q: ['["building"~"^(house|residential|detached|terrace|semidetached_house|bungalow)$"]', '["highway"~"^(residential|living_street|footway|path|pedestrian)$"]'] },
  };

  const LEXICON = {
    water: ['water', 'river', 'canal', 'rain', 'wet', 'damp', 'sea', 'lake', 'flow', 'tide', 'spring', 'loss', 'absence', 'release', 'fathom', 'tempest'],
    green: ['green', 'tree', 'grass', 'moss', 'garden', 'park', 'wild', 'quiet', 'leaf', 'forest', 'weed', 'growth', 'grow', 'love', 'calm', 'rose', 'bee'],
    old: ['old', 'ancient', 'history', 'ruin', 'church', 'saint', 'memory', 'past', 'ancestor', 'remember', 'shadow', 'secret', 'ghost', 'grave', 'hermit', 'hermetic', 'alchemy', 'stone'],
    art: ['art', 'paint', 'weird', 'strange', 'dream', 'color', 'colour', 'statue', 'mural', 'surreal', 'joy', 'beauty', 'symbol', 'sigil', 'stage', 'music', 'poet', 'magician'],
    high: ['high', 'up', 'sky', 'tower', 'view', 'cloud', 'bird', 'climb', 'hill', 'lonely', 'hope', 'clarity', 'perspective', 'star', 'above', 'moon'],
    food: ['food', 'hungry', 'hunger', 'eat', 'coffee', 'tea', 'beer', 'cake', 'bread', 'thirst', 'drink', 'comfort', 'warm', 'snack', 'restaurant'],
    threshold: ['door', 'bridge', 'stair', 'step', 'tunnel', 'cross', 'edge', 'border', 'threshold', 'gate', 'under', 'pass', 'change', 'avoid', 'fear', 'afraid', 'decision', 'choose', 'leave', 'permit', 'triplicate', 'form', 'zigzag', 'arch'],
    nowhere: ['nothing', 'empty', 'lost', 'void', 'liminal', 'blank', 'gap', 'waste', 'bench', 'rest', 'wait', 'missing', 'tired', 'stuck', 'pending', 'hold', 'review'],
    enclosure: ['circle', 'round', 'square', 'centre', 'center', 'hub', 'plaza', 'middle', 'child', 'play', 'home', 'belong', 'family', 'safe', 'spiral', 'hexagon', 'ouroboros', 'monad'],
    forgotten: ['second', 'used', 'junk', 'vintage', 'book', 'rust', 'trade', 'market', 'cheap', 'antique', 'keepsake', 'small', 'lost property', 'appendix', 'records'],
    machine: ['machine', 'train', 'wire', 'power', 'electric', 'hum', 'metal', 'concrete', 'noise', 'robot', 'signal', 'iron', 'anger', 'angry', 'work', 'triangle', 'section', 'department'],
  };
  const COMPASS_WORDS = { north: 0, northeast: Math.PI / 4, east: Math.PI / 2, southeast: 3 * Math.PI / 4, south: Math.PI, southwest: 5 * Math.PI / 4, west: 3 * Math.PI / 2, northwest: 7 * Math.PI / 4 };
  const FAR_WORDS = ['far', 'distant', 'away', 'remote'];
  const NEAR_WORDS = ['near', 'close', 'nearby', 'local'];
  // Words that begin like a stem but mean something else: "restaurant" is not "rest", "start" is not "star".
  const NOT_PREFIX = {
    rest: ['restaurant', 'restless'],
    star: ['start', 'starv', 'stare', 'staring', 'stark'],
    past: ['pasta', 'pastr', 'pastur'],
    close: ['closed', 'closet', 'closure'],
    pass: ['passion', 'passiv', 'passeng'],
    form: ['formal', 'format', 'formula'],
    wait: ['waiter', 'waitress'],
    gate: ['gateau'],
  };
  const wordMatch = (tok, stem) => tok === stem ||
    (stem.length >= 4 && tok.startsWith(stem) && !(NOT_PREFIX[stem] || []).some((w) => tok.startsWith(w)));

  // ---------- suggestions (shown one row at a time) ----------
  const SUGGESTIONS = {
    plain: ['what am I avoiding', 'a door I have not opened', 'something I lost', 'home', 'something old', 'water', 'north', 'something small', 'a clear view', 'rest', 'far from here', 'somewhere to sit'],
    shakespeare: ['such stuff as dreams are made on', 'full fathom five', 'all the world\'s a stage', 'a rose by any other name', 'brevity is the soul of wit', 'to thine own self be true', 'there is a tide', 'O brave new world', 'a sea-change', 'double, double toil and trouble', 'if music be the food of love', 'the lunatic, the lover, the poet', 'where the bee sucks', 'something wicked this way comes', 'the quality of mercy'],
    occult: ['as above, so below', 'genius loci', 'the Hermit', 'the Fool', 'the Star', 'ouroboros', 'solve et coagula', 'ley line', 'anima mundi', 'the philosopher\'s stone', 'a small sigil', 'albedo', 'rubedo', 'vesica piscis', 'the Magician', 'coincidentia oppositorum', 'the Moon card', 'hermetic'],
    paperwork: ['form 27B/6', 'pending review', 'please take a number', 'in triplicate', 'see appendix C', 'subject to availability', 'kindly hold', 'change of address', 'a permit for something unspecified', 'pursuant to section 9', 'lost property office', 'approved with reservations', 'department of small joys', 'return to sender', 'terms and conditions apply', 'minutes of the last meeting', 'for your records'],
    shapes: ['a spiral', 'a triangle', 'a circle with a gap', 'a crescent', 'a hexagon', 'a zigzag', 'a Möbius strip', 'a square inside a circle', 'a golden rectangle', 'an arch', 'a lopsided diamond', 'a figure eight'],
    marks: ['¯\\_(ツ)_/¯', '~~~', '<><', '( o )', '/\\/\\/\\', '* * *', '::::', '(•_•)', '>>>', '[ ]', '∴', '⁂', '§', '¶', '◊', '^_^', '=^..^=', '┌─┐'],
  };
  function buildDeck() {
    // round robin across the families, so every row is a mixed bag
    const pools = Object.values(SUGGESTIONS).map(shuffled);
    const out = [];
    for (let i = 0; pools.some((p) => i < p.length); i++) for (const p of shuffled(pools)) if (i < p.length) out.push(p[i]);
    return out;
  }

  // Original one-line prompts in the spirit of lateral-thinking card decks.
  const CARDS = [
    'Turn toward the thing you would normally walk past.',
    'Let the next corner decide, then the one after. Then neither.',
    'Walk as someone who has just forgiven somebody.',
    'Notice what you are avoiding looking at. Look at it briefly.',
    'Slow down until you feel slightly ridiculous.',
    'Follow the quietest street.',
    'Give one colour your full attention for ten minutes.',
    'Take the smaller path, even if it ends.',
    'Walk as if the ground is listening.',
    'Pretend you have been here before, long ago. What changed?',
    'Stop at the first moment you feel a pull. Ask what pulled.',
    'Let a sound you can hear lead you for a while.',
    'See the street from a child\'s height.',
    'Walk one block with an empty head. Then carry a single question.',
    'Look for where the city is mending itself.',
    'Carry one feeling with you. Name it, and let it set your pace.',
    'Allow one detour that has no reason.',
    'Walk toward the light, then away from it.',
    'Be a guest in every doorway you pass.',
    'Walk like a tourist in your own life.',
    'Imagine a friend beside you, delighted. What would you point out?',
    'Choose the unfamiliar over the efficient.',
    'Whisper one true sentence to the air.',
    'At a junction, choose the road that frightens you a little less than the other.',
    'Say hello to one inanimate object. Out loud if you dare.',
    'Walk as if carrying a very full cup of tea.',
    'Hum something that is not a song yet.',
    'Collect three different greens.',
    'Give every corner you turn a silly name.',
    'Find the letters of your first name in the street furniture.',
    'Walk like you have a secret and it is going well.',
    'Wave at the next window with a plant in it.',
  ];
  const ARRIVALS = [
    'Sit. Ask the place a question. Wait for the first answer, however silly.',
    'What does this place want from you? What does it offer?',
    'Notice which feeling came with you, and which one is only now arriving.',
    'Describe this place as a dream you had last night.',
    'If this place were a person in your life, who would they be?',
    'Write three sentences to someone who is not here.',
    'Find the part of the scene that feels most like you. Stay near it.',
    'Notice what you would leave out of a photograph. Why?',
    'Draw the mood you walked in with, and the one you will walk out with.',
    'Stay until your breathing is the slowest thing around.',
    'Choose one detail to carry away in memory only.',
    'What is the oldest thing here? What is the newest? What do they say to each other?',
    'Give this place a nickname. Tell nobody.',
    'What would this place\'s theme tune be?',
    'Name this place after a snack.',
    'Do one small, unnecessary thing here.',
  ];
  const WAITING = ['tossing three small moons…', 'asking a very old book…', 'consulting the pigeons…', 'shaking the dice of heaven…', 'letting it settle…'];

  // ---------- state ----------
  const state = {
    origin: null,        // {lat, lon}
    accuracy: null,      // metres, when the position came from the device
    tab: 'words',
    salt: 0,
    strokes: [],         // arrays of {x,y} normalised 0..1
    last: null,          // last result
    voidSeed: String(Date.now()),
    busy: false,
  };

  // ---------- dom ----------
  const $ = (id) => document.getElementById(id);
  const el = {
    panel: $('panel'), back: $('back'),
    locate: $('locate'), locStatus: $('locStatus'),
    words: $('words'), chips: $('chips'), moreChips: $('moreChips'), pad: $('pad'), undo: $('undo'),
    whatStatus: $('whatStatus'),
    minutes: $('minutes'), minutesOut: $('minutesOut'),
    drift: $('drift'), status: $('status'), rStatus: $('rStatus'),
    figures: $('figures'), rBody: $('rBody'),
    rHexName: $('rHexName'), rHexLine: $('rHexLine'), rBecoming: $('rBecoming'),
    rWhat: $('rWhat'), rDist: $('rDist'), rWhy: $('rWhy'), rCard: $('rCard'), rArrival: $('rArrival'), rReading: $('rReading'),
    withRoute: $('withRoute'), gMaps: $('gMaps'), aMaps: $('aMaps'), oMaps: $('oMaps'),
    copy: $('copy'), share: $('share'), again: $('again'),
    note: $('note'), keep: $('keep'), keepStatus: $('keepStatus'),
    journalCount: $('journalCount'), journal: $('journal'), forgetAll: $('forgetAll'),
    journalStatus: $('journalStatus'), exportJournal: $('exportJournal'), importBtn: $('importBtn'), importJournal: $('importJournal'),
  };
  const getMode = () => document.querySelector('input[name="mode"]:checked').value;
  const currentMaxKm = () => (SPEED_KMH[getMode()] * Number(el.minutes.value) / 60) * DETOUR;

  // ---------- collapsible sections ----------
  const SECTIONS = {
    where: { root: $('step-where'), summary: $('sum-where'), edit: $('edit-where'), inner: $('body-where'), next: 'step-what', focus: () => el.locate },
    what:  { root: $('step-what'), summary: $('sum-what'), edit: $('edit-what'), inner: $('body-what'), next: 'step-how', focus: () => (state.tab === 'words' ? el.words : document.querySelector('.tab[aria-selected="true"]')) },
  };
  function collapseSection(key, text) {
    const s = SECTIONS[key];
    s.summary.textContent = text;
    s.root.dataset.state = 'done';
    s.inner.inert = true;
    s.edit.hidden = false;
  }
  function reopenSection(key, focus) {
    const s = SECTIONS[key];
    clearTimeout(s.timer); clearTimeout(s.scrollTimer);     // a fold still waiting to happen must not undo this
    s.root.dataset.state = 'open';
    s.inner.inert = false;
    s.summary.textContent = '';
    s.edit.hidden = true;
    if (focus) setTimeout(() => s.focus()?.focus({ preventScroll: true }), REDUCED ? 0 : 300);
  }
  // Collapse after a short pause so the change can be seen. On phones, drift the reader down to the next part.
  function finishSection(key, text) {
    const s = SECTIONS[key];
    clearTimeout(s.timer); clearTimeout(s.scrollTimer);
    s.timer = setTimeout(() => {
      collapseSection(key, text);
      if (isMobile()) s.scrollTimer = setTimeout(() => $(s.next).scrollIntoView({ behavior: 'smooth', block: 'start' }), REDUCED ? 0 : 400);
    }, REDUCED ? 0 : 700);
  }
  Object.keys(SECTIONS).forEach((k) => SECTIONS[k].edit.addEventListener('click', () => reopenSection(k, true)));

  // ---------- map ----------
  const map = L.map('map', { zoomControl: false, zoomSnap: 0.5 }).setView([30, 0], 2);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  // OpenStreetMap's own tiles. To try another provider, change TILE_URL (and the attribution) here.
  L.tileLayer(TILE_URL, {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  const layers = L.layerGroup().addTo(map);
  const memoryLayer = L.layerGroup().addTo(map);
  window.addEventListener('resize', () => map.invalidateSize());

  // Map colours live in style.css (the --m-* variables on .map), so the lines drawn here match the legend and pins.
  const mapCss = getComputedStyle($('map'));
  const mapColor = (name, fallback) => mapCss.getPropertyValue(name).trim() || fallback;
  const COLOR = { you: mapColor('--m-you', '#6f9bff'), dest: mapColor('--m-dest', '#ffb870'), bike: mapColor('--m-bike', '#5aaef0'), trail: mapColor('--m-trail', '#6fd08f') };

  // A hint on the map itself, for anyone who sees the map before the panel (phones, mostly). Gone once you are placed.
  const HintControl = L.Control.extend({
    options: { position: 'bottomleft' },
    onAdd() {
      const div = L.DomUtil.create('div', 'map-hint');
      div.textContent = 'Touch the map where you are, or use "find me".';
      return div;
    },
  });
  let hint = new HintControl().addTo(map);
  const removeHint = () => { if (hint) { hint.remove(); hint = null; } };

  const youIcon = L.divIcon({ className: '', html: '<div class="pin-you"></div>', iconSize: [14, 14], iconAnchor: [7, 7] });
  const destIcon = L.divIcon({ className: '', html: '<div class="pin-dest"></div>', iconSize: [22, 22], iconAnchor: [11, 11] });
  const memoryIcon = L.divIcon({ className: '', html: '<div class="pin-memory"></div>', iconSize: [10, 10], iconAnchor: [5, 5] });

  const flyOrSet = (center, zoom) => (REDUCED ? map.setView(center, zoom) : map.flyTo(center, zoom, { duration: 1.6 }));

  // You, and a faint ring showing how far this much time could reach.
  function drawYou() {
    layers.clearLayers();
    if (!state.origin) return;
    const o = state.origin;
    L.circle([o.lat, o.lon], { radius: currentMaxKm() * 1000, color: COLOR.dest, weight: 1.5, opacity: 0.55, dashArray: '2 8', fillColor: COLOR.dest, fillOpacity: 0.04, interactive: false }).addTo(layers);
    if (state.accuracy) L.circle([o.lat, o.lon], { radius: state.accuracy, color: COLOR.you, weight: 1, opacity: 0.5, fillColor: COLOR.you, fillOpacity: 0.12, interactive: false }).addTo(layers);
    L.marker([o.lat, o.lon], { icon: youIcon, keyboard: false }).addTo(layers);
  }

  // ---------- shared places: libraries, parks and other public goods ----------
  const commons = { on: true, key: '', layer: L.layerGroup().addTo(map), timer: null, ctl: null };
  const paths = { on: true, key: '', layer: L.layerGroup().addTo(map) };
  const pathRenderer = L.canvas({ padding: 0.3 });
  const BIKE_STYLE = { color: COLOR.bike, weight: 2, opacity: 0.6, lineCap: 'round', renderer: pathRenderer, interactive: false };
  const TRAIL_STYLE = { color: COLOR.trail, weight: 1.8, opacity: 0.7, dashArray: '1 5', lineCap: 'round', renderer: pathRenderer, interactive: false };
  let bgChain = Promise.resolve();      // background layers load one after another, to be kind to Overpass
  // Background layers cover the longest reach the slider allows for this mode, so moving the slider never queries again.
  const bgReachM = () => SPEED_KMH[getMode()] * Number(el.minutes.max) / 60 * DETOUR * 1000;
  const COMMON_LEGEND = [['lib', 'libraries'], ['green', 'parks and gardens'], ['arts', 'museums and theatres'], ['water', 'fountains and viewpoints'], ['folk', 'community places']];
  const CommonsControl = L.Control.extend({
    options: { position: 'topright' },
    onAdd() {
      const div = L.DomUtil.create('div', 'commons-ctl');
      div.dataset.on = 'true';
      const btn = L.DomUtil.create('button', 'commons-btn', div);
      btn.type = 'button'; btn.setAttribute('aria-pressed', 'true'); btn.textContent = 'shared places';
      btn.title = 'Libraries, parks and other places that belong to everyone';
      const ul = L.DomUtil.create('ul', 'commons-legend', div);
      COMMON_LEGEND.forEach(([cls, text]) => {
        const li = L.DomUtil.create('li', '', ul);
        li.style.setProperty('--c', `var(--m-${cls})`);
        L.DomUtil.create('i', '', li);
        li.appendChild(document.createTextNode(text));
      });
      L.DomEvent.disableClickPropagation(div);
      btn.addEventListener('click', () => {
        commons.on = !commons.on;
        btn.setAttribute('aria-pressed', String(commons.on));
        if (commons.on) { map.addLayer(commons.layer); scheduleCommons(); } else map.removeLayer(commons.layer);
      });

      // bike lanes and walking trails, drawn lightly
      const btn2 = L.DomUtil.create('button', 'commons-btn', div);
      btn2.type = 'button'; btn2.setAttribute('aria-pressed', 'true'); btn2.textContent = 'bike lanes and trails';
      btn2.title = 'Dedicated bike lanes and walking trails, drawn lightly';
      const ul2 = L.DomUtil.create('ul', 'commons-legend', div);
      [['bike', 'bike lanes'], ['trail', 'walking trails']].forEach(([cls, text]) => {
        const li = L.DomUtil.create('li', '', ul2);
        li.style.setProperty('--c', `var(--m-${cls})`);
        L.DomUtil.create('i', 'line line--' + cls, li);
        li.appendChild(document.createTextNode(text));
      });
      btn2.addEventListener('click', () => {
        paths.on = !paths.on;
        btn2.setAttribute('aria-pressed', String(paths.on));
        if (paths.on) { map.addLayer(paths.layer); scheduleCommons(); } else map.removeLayer(paths.layer);
      });
      return div;
    },
  });
  commons.ctl = new CommonsControl().addTo(map);

  function classifyCommon(t) {
    const a = t.amenity || '', l = t.leisure || '', tr = t.tourism || '';
    if (a === 'library') return ['lib', 'library'];
    if (a === 'public_bookcase') return ['lib', 'little free library'];
    if (/^(park|garden|nature_reserve|common)$/.test(l)) return ['green', l.replace('_', ' ')];
    if (/^(museum|gallery)$/.test(tr)) return ['arts', tr];
    if (/^(theatre|arts_centre)$/.test(a)) return ['arts', a.replace('_', ' ')];
    if (tr === 'viewpoint') return ['water', 'viewpoint'];
    if (/^(fountain|drinking_water)$/.test(a)) return ['water', a.replace('_', ' ')];
    if (/^(community_centre|marketplace)$/.test(a)) return ['folk', a.replace('_', ' ')];
    if (l === 'playground') return ['folk', 'playground'];
    return null;
  }
  function scheduleCommons() {
    clearTimeout(commons.timer);
    commons.timer = setTimeout(() => { bgChain = bgChain.then(loadCommons).then(loadPaths).catch(() => {}); }, 600);
  }
  async function loadCommons() {
    if (!commons.on || !state.origin) return;
    const o = state.origin, r = Math.round(clamp(bgReachM(), 1500, 4000));
    const key = `${o.lat.toFixed(3)},${o.lon.toFixed(3)},${r}`;
    if (key === commons.key) return;
    const at = `(around:${r},${o.lat.toFixed(5)},${o.lon.toFixed(5)})`;
    const q = `[out:json][timeout:15];(nwr${at}["amenity"~"^(library|public_bookcase|community_centre|theatre|arts_centre|fountain|drinking_water|marketplace)$"];nwr${at}["leisure"~"^(park|garden|nature_reserve|common|playground)$"];nwr${at}["tourism"~"^(museum|gallery|viewpoint)$"];);out center 400;`;
    let els;
    try { els = await overpass(q); } catch { return; }       // the layer is a bonus: stay quiet on failure
    commons.key = key;
    commons.layer.clearLayers();
    els.forEach((e) => {
      const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon, t = e.tags || {};
      const c = lat == null ? null : classifyCommon(t);
      if (!c) return;
      const icon = L.divIcon({ className: '', html: `<span class="common common--${c[0]}"></span>`, iconSize: [12, 12], iconAnchor: [6, 6] });
      const tip = document.createElement('span');
      tip.textContent = t.name ? `${t.name} · ${c[1]}` : c[1];
      L.marker([lat, lon], { icon, keyboard: false, riseOnHover: true }).bindTooltip(tip, { direction: 'top', offset: [0, -6], className: 'poem-tip' }).addTo(commons.layer);
    });
  }

  // Dedicated bike lanes and walking trails near you. Sidewalks and crossings are left out.
  async function loadPaths() {
    if (!paths.on || !state.origin) return;
    const o = state.origin, r = Math.round(clamp(bgReachM(), 1500, 3500));
    const key = `${o.lat.toFixed(3)},${o.lon.toFixed(3)},${r}`;
    if (key === paths.key) return;
    const at = `(around:${r},${o.lat.toFixed(5)},${o.lon.toFixed(5)})`;
    const notWalkway = '["footway"!~"^(sidewalk|crossing|traffic_island)$"]["access"!~"^(private|no)$"]';
    const q = `[out:json][timeout:20];(way${at}["highway"="cycleway"];way${at}["highway"~"^(path|track|bridleway|footway)$"]${notWalkway};way${at}["cycleway"~"^(lane|track|opposite_lane|opposite_track)$"];way${at}["cycleway:both"~"^(lane|track)$"];way${at}["cycleway:left"~"^(lane|track)$"];way${at}["cycleway:right"~"^(lane|track)$"];);out geom 1500;`;
    let els;
    try { els = await overpass(q); } catch { return; }       // a bonus layer: stay quiet on failure
    paths.key = key;
    paths.layer.clearLayers();
    for (const e of els) {
      const g = e.geometry;
      if (!g || g.length < 2) continue;
      const t = e.tags || {};
      const lane = /^(lane|track)$/;
      const bike = t.highway === 'cycleway' || /^(lane|track|opposite_lane|opposite_track)$/.test(t.cycleway || '') ||
        lane.test(t['cycleway:both'] || '') || lane.test(t['cycleway:left'] || '') || lane.test(t['cycleway:right'] || '') || t.bicycle === 'designated';
      L.polyline(g.map((p) => [p.lat, p.lon]), bike ? BIKE_STYLE : TRAIL_STYLE).addTo(paths.layer);
    }
  }

  function setOrigin(lat, lon, how, accuracy) {
    state.origin = { lat, lon };
    state.accuracy = how === 'gps' && Number.isFinite(accuracy) ? accuracy : null;
    removeHint();
    drawYou();
    flyOrSet([lat, lon], 14);
    const within = state.accuracy && state.accuracy < 1000 ? `Found you, to within about ${Math.max(5, Math.round(state.accuracy / 5) * 5)} m.` : 'Found you, roughly.';
    el.locStatus.textContent = how === 'gps' ? within : 'You are now standing where you touched.';
    state.last = null;
    scheduleCommons();
    finishSection('where', how === 'gps' ? 'found you' : 'where you touched');
  }
  // Touching the map sets your position, but only while choosing. During a result it is for looking.
  map.on('click', (e) => { if (el.panel.dataset.view === 'setup' && !state.busy) setOrigin(e.latlng.lat, e.latlng.lng, 'tap'); });

  el.locate.addEventListener('click', () => {
    if (!navigator.geolocation) { el.locStatus.textContent = 'This browser cannot find you. Touch the map instead.'; return; }
    el.locStatus.textContent = 'Looking for you…';
    navigator.geolocation.getCurrentPosition(
      (pos) => setOrigin(pos.coords.latitude, pos.coords.longitude, 'gps', pos.coords.accuracy),
      (err) => { el.locStatus.textContent = (err.code === 1 ? 'You said no, and that is fine. ' : 'Could not find you. ') + 'Touch the map to say where you are.'; },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
    );
  });

  // ---------- views: setup or result ----------
  function setView(name) {
    el.panel.dataset.view = name;
    el.panel.scrollTop = 0;
    if (name === 'setup') { setupCanvas(); renderChips(false); drawYou(); }
  }
  el.back.addEventListener('click', () => {
    if (state.busy) return;
    clearSession();
    setView('setup');
    if (isMobile()) el.panel.scrollIntoView({ block: 'start' });
  });

  // ---------- tabs ----------
  const tabs = [...document.querySelectorAll('.tab')];
  function selectTab(name) {
    state.tab = name;
    tabs.forEach((t) => {
      const on = t.id === 'tab-' + name;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    });
    el.whatStatus.textContent = '';
    if (name === 'scribble') setupCanvas();
    if (name === 'words') renderChips(false);
  }
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => selectTab(t.id.replace('tab-', '')));
    t.addEventListener('keydown', (e) => {
      let next;
      if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
      else if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
      else if (e.key === 'Home') next = tabs[0];
      else if (e.key === 'End') next = tabs[tabs.length - 1];
      else return;
      e.preventDefault();
      next.focus(); next.click();
    });
  });

  // ---------- suggestion chips: one row, with "others" for a fresh batch ----------
  let deck = [], deckPos = 0, shownChips = 1;
  // A suggestion replaces whatever is in the box, then carries on, so what you see summarised is what was read.
  function useSuggestion(text) {
    el.words.value = text;
    completeWhat();
  }
  function renderChips(advance) {
    if (advance) deckPos += shownChips;
    if (!deck.length || deckPos >= deck.length) { deck = buildDeck(); deckPos = 0; }
    el.chips.textContent = '';
    deck.slice(deckPos, deckPos + 14).forEach((text) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.textContent = text; b.title = text;
      b.addEventListener('click', () => useSuggestion(text));
      el.chips.appendChild(b);
    });
    // keep only what fits on one row (skip when hidden, since nothing can be measured)
    if (el.chips.clientWidth) {
      while (el.chips.children.length > 1 && el.chips.scrollWidth > el.chips.clientWidth + 1) el.chips.lastElementChild.remove();
    }
    shownChips = Math.max(1, el.chips.children.length);
  }
  el.moreChips.addEventListener('click', () => renderChips(true));
  let chipTimer = null;
  window.addEventListener('resize', () => { clearTimeout(chipTimer); chipTimer = setTimeout(() => renderChips(false), 150); });

  // ---------- range and mode ----------
  function onReach() {
    el.minutesOut.textContent = el.minutes.value;
    if (el.panel.dataset.view === 'setup') drawYou();
  }
  el.minutes.addEventListener('input', onReach);
  // Only a change of mode changes what the background layers cover.
  document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => { onReach(); scheduleCommons(); }));

  // ---------- drawing box ----------
  const ctx = el.pad.getContext('2d');
  let drawing = null;
  function setupCanvas() {
    const size = el.pad.clientWidth;
    if (!size) return;                          // tab hidden: try again when shown
    const dpr = window.devicePixelRatio || 1;
    el.pad.width = Math.round(size * dpr);
    el.pad.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redraw();
  }
  function redraw() {
    const size = el.pad.clientWidth || 320;
    ctx.clearRect(0, 0, size, size);
    ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#f4ecdf';
    state.strokes.forEach((s) => {
      ctx.beginPath();
      s.forEach((p, i) => (i ? ctx.lineTo(p.x * size, p.y * size) : ctx.moveTo(p.x * size, p.y * size)));
      if (s.length === 1) ctx.lineTo(s[0].x * size + 0.1, s[0].y * size);
      ctx.stroke();
    });
  }
  function padPoint(e) {
    const r = el.pad.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) };
  }
  el.pad.addEventListener('pointerdown', (e) => {
    el.pad.setPointerCapture(e.pointerId);
    drawing = [padPoint(e)];
    state.strokes.push(drawing);
    redraw();
  });
  el.pad.addEventListener('pointermove', (e) => { if (drawing) { drawing.push(padPoint(e)); redraw(); } });
  const endStroke = () => { drawing = null; };
  el.pad.addEventListener('pointerup', endStroke);
  el.pad.addEventListener('pointercancel', endStroke);
  el.undo.addEventListener('click', () => { state.strokes.pop(); redraw(); });
  window.addEventListener('resize', setupCanvas);

  // ---------- turning input into an "intent" ----------
  function intentFromWords(raw) {
    // Strip accents so "café" reads as "cafe", and join split compass words so "south-west" and "south west" both work.
    const lower = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/\b(north|south)[\s-]+(east|west)\b/g, '$1$2');
    if (!lower.trim()) return null;
    const toks = lower.replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
    const marks = lower.replace(/[a-z\s-]/g, '');              // symbols, ASCII art and accented letters
    const intent = { seed: 'w:' + [...toks].sort().join(' ') + '|' + marks, bearing: null, dist: null, cats: [], reading: [] };
    const phrase = ' ' + toks.join(' ') + ' ';
    for (const t of toks) {
      if (Object.hasOwn(COMPASS_WORDS, t) && intent.bearing === null) {
        intent.bearing = COMPASS_WORDS[t];
        intent.reading.push(`"${t}" turned you toward the ${compassName(intent.bearing)}.`);
      }
      if (FAR_WORDS.some((w) => wordMatch(t, w)) && intent.dist === null) { intent.dist = 1; intent.reading.push(`"${t}" asked for distance.`); }
      if (NEAR_WORDS.some((w) => wordMatch(t, w)) && intent.dist === null) { intent.dist = 0; intent.reading.push(`"${t}" asked for less, within reason.`); }
      for (const [cat, stems] of Object.entries(LEXICON)) {
        if (stems.some((s) => !s.includes(' ') && wordMatch(t, s)) && !intent.cats.includes(cat)) {
          intent.cats.push(cat);
          intent.reading.push(`"${t}" suggested ${CATS[cat].label}.`);
        }
      }
    }
    for (const [cat, stems] of Object.entries(LEXICON)) {       // multi-word entries
      const hit = stems.find((s) => s.includes(' ') && phrase.includes(' ' + s + ' '));
      if (hit && !intent.cats.includes(cat)) { intent.cats.push(cat); intent.reading.push(`"${hit}" suggested ${CATS[cat].label}.`); }
    }
    if (!intent.reading.length) intent.reading.push(toks.length ? 'Your words held no signpost, so the coins chose the direction and kind of place.' : 'Your marks were read as a pattern, and the coins did the rest.');
    return intent;
  }

  function intentFromScribble(strokes) {
    const pts = strokes.flat();
    if (pts.length < 6) return null;
    let sx = 0, sy = 0, minX = 1, minY = 1, maxX = 0, maxY = 0, ink = 0;
    for (const p of pts) { sx += p.x; sy += p.y; minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
    const cx = sx / pts.length, cy = sy / pts.length;
    strokes.forEach((s) => { for (let i = 1; i < s.length; i++) ink += Math.hypot(s[i].x - s[i - 1].x, s[i].y - s[i - 1].y); });

    const intent = { seed: '', bearing: null, dist: clamp(ink / 5, 0, 1), cats: [], reading: [] };
    let vx = cx - 0.5, vy = cy - 0.5;
    if (Math.hypot(vx, vy) < 0.06) {           // balanced drawing: use the direction the pen travelled
      const a = strokes[0][0], b = strokes[strokes.length - 1].slice(-1)[0];
      vx = b.x - a.x; vy = b.y - a.y;
      if (Math.hypot(vx, vy) < 0.15) { vx = 0; vy = 0; }
    }
    if (vx || vy) {
      intent.bearing = Math.atan2(vx, -vy);     // canvas up is north
      intent.reading.push(`Your ink leans ${compassName(intent.bearing)}.`);
    } else {
      intent.reading.push('Your drawing is balanced, so the coins chose the direction.');
      intent.dist = null;
    }
    if (intent.dist !== null) intent.reading.push(ink > 3 ? 'A lot of ink: you asked to go far.' : ink < 1 ? 'A light touch: you asked for something closer.' : 'A medium amount of ink.');

    const first = strokes[0][0], last = strokes[0][strokes[0].length - 1];
    const diag = Math.hypot(maxX - minX, maxY - minY);
    if (strokes.length === 1 && diag > 0.15 && Math.hypot(first.x - last.x, first.y - last.y) < 0.15 * diag) {
      intent.cats = ['enclosure'];
      intent.reading.push('You closed a loop, so the place should feel held and round.');
    }
    const cells = new Set(pts.map((p) => Math.floor(p.x * 12) + ',' + Math.floor(p.y * 12)));
    intent.seed = 's:' + [...cells].sort().join(';');
    return intent;
  }

  function buildIntent() {
    if (state.tab === 'words') {
      const i = intentFromWords(el.words.value);
      return i ? { intent: i } : { error: 'Write a word or two, or choose silence.' };
    }
    if (state.tab === 'scribble') {
      const i = intentFromScribble(state.strokes);
      return i ? { intent: i } : { error: 'The box is empty. Make a mark, or choose silence.' };
    }
    return { intent: { seed: 'v:' + state.voidSeed, bearing: null, dist: null, cats: [], reading: ['You brought no question, and that was accepted.'] } };
  }

  function whatSummary() {
    if (state.tab === 'words') { const w = el.words.value.trim(); return '“' + (w.length > 26 ? w.slice(0, 25) + '…' : w) + '”'; }
    return state.tab === 'scribble' ? 'a drawing' : 'silence';
  }
  function completeWhat() {
    const built = buildIntent();
    if (built.error) { el.whatStatus.textContent = built.error; return; }
    el.whatStatus.textContent = '';
    finishSection('what', whatSummary());
  }
  // Enter, the ">" button, or picking a suggestion all mean "carry on".
  document.querySelectorAll('.go').forEach((b) => b.addEventListener('click', completeWhat));
  el.words.addEventListener('keydown', (e) => { if (e.key === 'Enter') completeWhat(); });

  // ---------- overpass ----------
  function buildQuery(cats, p, r) {
    const parts = [];
    for (const c of cats) for (const q of CATS[c].q) parts.push(`nwr(around:${r},${p.lat.toFixed(5)},${p.lon.toFixed(5)})${q};`);
    return `[out:json][timeout:10];(${parts.join('')});out center 80;`;
  }
  async function overpass(query) {
    let lastErr;
    for (const url of OVERPASS) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 14000);
      try {
        const res = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(query), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return (await res.json()).elements || [];
      } catch (e) { lastErr = e; } finally { clearTimeout(timer); }
    }
    throw lastErr;
  }

  const TAG_KEYS = ['amenity', 'tourism', 'historic', 'leisure', 'natural', 'man_made', 'waterway', 'shop', 'railway', 'landuse', 'power', 'place', 'bridge', 'tunnel', 'highway', 'building'];
  const HW_LABEL = { residential: 'side street', living_street: 'quiet street', footway: 'footpath', path: 'path', steps: 'flight of steps', pedestrian: 'pedestrian street', track: 'track', cycleway: 'cycle path', service: 'service lane', unclassified: 'lane', mini_roundabout: 'mini roundabout', tertiary: 'street' };
  function describe(tags) {
    for (const k of TAG_KEYS) {
      const v = tags[k];
      if (!v) continue;
      if (k === 'highway') return HW_LABEL[v] || v.replace(/_/g, ' ');
      if (k === 'building') return /^(house|detached|semidetached_house|terrace|residential|bungalow)$/.test(v) ? 'house' : 'building';
      return (v === 'yes' ? k : v).replace(/_/g, ' ');
    }
    return 'spot';
  }
  const article = (w) => (/^[aeiou]/i.test(w) ? 'An' : 'A');

  // ---------- choosing a destination: away from motorways, towards interest ----------
  const REJECT_HW = /^(motorway|trunk|primary|secondary)(_link)?$/;
  const SIDE_HW = /^(residential|living_street|footway|path|steps|pedestrian|track|cycleway|service|unclassified)$/;

  // Motorways and trunk roads near you, as polylines in local metres. {ok:false} if the lookup failed.
  async function fetchBarriers(origin, maxKm) {
    const r = Math.round(maxKm * 1000 + 400);
    const q = `[out:json][timeout:15];way["highway"~"^(motorway|trunk)(_link)?$"](around:${r},${origin.lat.toFixed(5)},${origin.lon.toFixed(5)});out geom 400;`;
    try {
      const els = await overpass(q);
      return { ok: true, lines: els.filter((e) => e.geometry && e.geometry.length > 1).map((e) => e.geometry.map((g) => toXY(g, origin))) };
    } catch { return { ok: false, lines: [] }; }
  }
  // True if the destination sits on a motorway or the straight line from you crosses one.
  function blockedByRoad(dest, origin, barriers) {
    const d = toXY(dest, origin), o = { x: 0, y: 0 };
    for (const line of barriers) {
      for (let i = 0; i < line.length - 1; i++) {
        if (segIntersect(o, d, line[i], line[i + 1]) || pointSegDist(d, line[i], line[i + 1]) < 60) return true;
      }
    }
    return false;
  }

  function baseScore(c, radiusM) {
    const t = c.tags;
    let s = 0;
    if (t.historic) s += 2;
    if (t.natural || t.waterway || t.water) s += 2;
    if (/^(park|garden|nature_reserve|common)$/.test(t.leisure || '') || t.amenity === 'fountain') s += 2;
    if (/^(viewpoint|artwork|gallery|museum)$/.test(t.tourism || '')) s += 1.5;
    if (/^(library|place_of_worship|bench)$/.test(t.amenity || '')) s += 1;
    if (SIDE_HW.test(t.highway || '')) s += 1;
    if (t.building && !t.shop && !t.amenity) s += 0.5;
    if (t.shop) s -= 0.3;                       // gentle: shops are allowed, just not favoured
    if (t.name) s += 0.4;
    s -= ((c.fromTarget * 1000) / radiusM) * 0.5;
    return s;
  }
  function reasonsFor(c) {
    const t = c.tags, r = [];
    if (t.historic || t.amenity === 'place_of_worship') r.push('some history');
    if (t.waterway || t.water || t.amenity === 'fountain' || /^(water|spring|beach)$/.test(t.natural || '')) r.push('water');
    else if (/^(park|garden|nature_reserve|common)$/.test(t.leisure || '') || /^(wood|heath|grassland)$/.test(t.natural || '')) r.push('something green');
    if (t.tourism === 'viewpoint' || t.natural === 'peak' || /^(tower|lighthouse)$/.test(t.man_made || '')) r.push('a view');
    if (/^(artwork|gallery|museum)$/.test(t.tourism || '')) r.push('something to look at');
    if (t.amenity === 'library') r.push('a shared place');
    if (SIDE_HW.test(t.highway || '')) r.push('a quieter street');
    if (t.building && !t.shop && !t.amenity) r.push('an ordinary house');
    return [...new Set(r)].slice(0, 3);
  }

  async function fetchElevations(points) {
    const lat = points.map((p) => p.lat.toFixed(5)).join(','), lon = points.map((p) => p.lon.toFixed(5)).join(',');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetch(`${ELEVATION_API}?latitude=${lat}&longitude=${lon}`, { signal: ctl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      return Array.isArray(j.elevation) && j.elevation.length === points.length && j.elevation.every(Number.isFinite) ? j.elevation : null;
    } catch { return null; } finally { clearTimeout(timer); }
  }

  async function searchTier(origin, target, cats, radius, minKm, maxKm, barrierP) {
    const els = await overpass(buildQuery(cats, target, radius));
    const barriers = await barrierP;
    return els.map((e) => {
      const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
      return lat == null ? null : { lat, lon, tags: e.tags || {} };
    }).filter((c) => c && !REJECT_HW.test(c.tags.highway || ''))
      .map((c) => ({ ...c, fromOrigin: haversineKm(origin, c), fromTarget: haversineKm(target, c) }))
      .filter((c) => c.fromOrigin <= maxKm && c.fromOrigin >= minKm)
      .filter((c) => !blockedByRoad(c, origin, barriers.lines));
  }

  async function chooseDestination({ origin, target, cats, minKm, maxKm, rng }) {
    const baseRadius = clamp(Math.round(maxKm * 1000 * 0.2), 250, 700);
    const barrierP = fetchBarriers(origin, maxKm);
    const tiers = [
      { cats, radii: [baseRadius, Math.round(baseRadius * 2.2)], note: '' },
      { cats: ['interest'], radii: [Math.round(baseRadius * 1.5)], note: 'Nothing of that exact kind turned up, so the oracle chose something of interest instead.' },
      { cats: ['ordinary'], radii: [Math.round(baseRadius * 1.5)], note: 'Nothing remarkable turned up, so the oracle chose an ordinary corner of the neighbourhood.' },
    ];
    for (const tier of tiers) {
      for (const radius of tier.radii) {
        let found;
        try { found = await searchTier(origin, target, tier.cats, radius, minKm, maxKm, barrierP); }
        catch { return { place: null, barriersOk: false, note: 'The place directory could not be reached, so this is a bare coordinate. Check it is not a lake.' }; }
        if (!found.length) continue;

        const ranked = found.map((c) => ({ ...c, score: baseScore(c, radius) })).sort((a, b) => b.score - a.score).slice(0, 10);
        const rough = { lat: +origin.lat.toFixed(3), lon: +origin.lon.toFixed(3) };     // heights get a blurred you
        const elev = await fetchElevations([rough, ...ranked]);
        if (elev) ranked.forEach((c, i) => { c.dz = elev[i + 1] - elev[0]; c.score += Math.min(2, Math.abs(c.dz) / 20); });
        ranked.sort((a, b) => b.score - a.score);
        const place = pick(rng, ranked.slice(0, 4));

        const why = reasonsFor(place);
        if (place.dz != null && Math.abs(place.dz) >= 10) why.push(`${place.dz > 0 ? 'a climb' : 'a descent'} of about ${Math.round(Math.abs(place.dz) / 5) * 5} m`);
        const barriers = await barrierP;
        if (barriers.ok) why.push('no motorway in the way');
        return { place, why, note: tier.note, barriersOk: barriers.ok };
      }
    }
    return { place: null, barriersOk: false, note: 'Nothing was found out there, so this is a bare coordinate. Check it is not a lake.' };
  }

  // ---------- hexagram drawing ----------
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svgEl(name, attrs) {
    const n = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  }
  const makeHexSvg = (label) => svgEl('svg', { viewBox: '0 0 124 80', role: 'img', 'aria-label': label });
  // i = 0 is the bottom line. value is 6, 7, 8 or 9 (moving lines get a small mark).
  function addHexLine(svg, i, yang, value) {
    const y = 68 - i * 12;
    const g = svgEl('g', { class: 'ln', fill: 'currentColor' });
    if (yang) g.appendChild(svgEl('rect', { x: 8, y, width: 84, height: 5, rx: 2.5 }));
    else {
      g.appendChild(svgEl('rect', { x: 8, y, width: 36, height: 5, rx: 2.5 }));
      g.appendChild(svgEl('rect', { x: 56, y, width: 36, height: 5, rx: 2.5 }));
    }
    if (value === 9) g.appendChild(svgEl('circle', { cx: 108, cy: y + 2.5, r: 4, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }));
    if (value === 6) g.appendChild(svgEl('path', { d: `M104 ${y - 1.5} l8 8 M112 ${y - 1.5} l-8 8`, stroke: 'currentColor', 'stroke-width': 1.5, fill: 'none' }));
    svg.appendChild(g);
  }

  // ---------- the drift ----------
  async function drift(rerolled) {
    if (state.busy) return;
    if (!state.origin) {
      reopenSection('where', false);
      el.status.textContent = 'Tell the machine where you are first (i).';
      if (isMobile()) SECTIONS.where.root.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const built = buildIntent();
    if (built.error) {
      reopenSection('what', false);
      el.status.textContent = built.error;
      return;
    }
    const intent = built.intent;
    if (!rerolled) state.salt = 0;
    if (state.tab === 'void' && !rerolled) state.voidSeed = String(Date.now()) + Math.random();
    const seed = state.tab === 'void' ? 'v:' + state.voidSeed : intent.seed;

    state.busy = true; setBusy(true);
    const waiting = pick(Math.random, WAITING);
    el.status.textContent = waiting;
    let failed = false;
    try {
      const mode = getMode();
      const minutes = Number(el.minutes.value);
      const maxKm = currentMaxKm();
      const minKm = maxKm * MIN_FRACTION;
      const key = [seed, state.origin.lat.toFixed(3), state.origin.lon.toFixed(3), mode, minutes, state.salt].join('|');
      const rng = rngFrom(key);

      // 1. cast the hexagram
      const lines = castLines(rng);
      const primary = hexFromYang(lines.map((v) => v === 7 || v === 9));
      const moving = lines.filter((v) => v === 6 || v === 9).length;
      const related = moving ? hexFromYang(lines.map((v) => v === 6 || v === 7)) : null;
      const up = TRIGRAMS[primary.up], lo = TRIGRAMS[primary.lo];

      // 2. combine the seeker's own signals with the hexagram's
      const reading = [...intent.reading];
      const baseBearing = intent.bearing ?? rad(up.dir);
      if (intent.bearing == null) reading.push(`The outer sign is ${up.name}, which points ${compassName(rad(up.dir))}.`);
      const bearing = baseBearing + (rng() - 0.5) * 0.7;
      let u;
      if (intent.dist == null) {
        u = clamp(0.15 + moving * 0.12 + rng() * 0.5, 0, 1);
        reading.push(moving ? `${moving} moving ${moving === 1 ? 'line' : 'lines'}. The more that changes, the further you go.` : 'No moving lines. Nothing needs to change a great deal.');
      } else {
        u = clamp(intent.dist + (rng() - 0.5) * 0.25, 0, 1);
      }
      const km = minKm + (maxKm - minKm) * u;
      const target = project(state.origin, bearing, km);
      let cats = intent.cats.slice(0, 3);
      if (!cats.length) {
        cats = [...new Set([...up.cats, ...lo.cats])];
        reading.push(`The signs are ${up.name} over ${lo.name}, so the place should be ${cats.map((c) => CATS[c].label).join(' or ')}.`);
      }

      // 3. the ritual, in parallel with the search for a real place
      const ritual = showCast(lines, primary, related);
      el.rStatus.textContent = waiting;           // the setup view (and its status line) is hidden from here on
      ritual.then(() => { if (state.busy) el.rStatus.textContent = 'Looking for a real place out there…'; });
      const search = chooseDestination({ origin: state.origin, target, cats: [...new Set(cats)], minKm: Math.max(0.15, minKm * 0.5), maxKm, rng });
      const [, chosen] = await Promise.all([ritual, search]);
      if (chosen.note) reading.push(chosen.note);
      const place = chosen.place;
      if (place) {
        reading.push(chosen.barriersOk
          ? 'Candidates were kept away from motorways and ranked for history, water, greenery, quiet streets and changes in height. Shops are allowed, just not favoured.'
          : 'The motorway check could not be reached, so candidates were not screened for motorways. They were ranked for history, water, greenery, quiet streets and changes in height.');
      }

      const dest = place ? { lat: place.lat, lon: place.lon } : target;
      const distKm = haversineKm(state.origin, dest);
      const kind = place ? describe(place.tags) : '';
      state.last = {
        dest, distKm, mode,
        estMin: Math.max(1, Math.round(distKm / DETOUR / SPEED_KMH[mode] * 60)),
        bearing: bearingBetween(state.origin, dest),
        hex: primary, related, lines,
        what: place ? (place.tags.name ? `${place.tags.name} (${kind})` : `${article(kind)} ${kind}`) : 'A point on the map, unverified',
        why: chosen.why && chosen.why.length ? 'Chosen for ' + chosen.why.join(', ') + '.' : '',
        reading, card: pick(rng, CARDS), arrival: pick(rng, ARRIVALS),
        savedId: null,
      };
      render();
    } catch (err) {
      failed = true;
      console.error(err);
    } finally {
      state.busy = false; setBusy(false);
      const msg = failed ? 'Something went wrong while drifting. Try "drift" again, or go back and change something.' : '';
      el.status.textContent = msg;
      el.rStatus.textContent = msg;
    }
  }
  function setBusy(on) {
    el.drift.disabled = on; el.again.disabled = on; el.back.disabled = on;
  }

  // Draws the six lines one at a time (or all at once when restoring). Resolves when the last has appeared.
  async function showCast(lines, primary, related, animate = true) {
    const wait = (ms) => sleep(REDUCED || !animate ? 0 : ms);
    setView('result');
    el.rBody.hidden = true;
    el.figures.textContent = '';
    const main = makeHexSvg('Hexagram ' + primary.n + ', ' + primary.name);
    el.figures.appendChild(main);
    for (let i = 0; i < 6; i++) {
      await wait(750);
      addHexLine(main, i, lines[i] === 7 || lines[i] === 9, lines[i]);
    }
    if (related) {
      await wait(900);
      const arrow = document.createElement('span');
      arrow.className = 'arrow'; arrow.textContent = '→'; arrow.setAttribute('aria-hidden', 'true');
      const wrap = document.createElement('div'); wrap.className = 'related';
      const rs = makeHexSvg('Becoming hexagram ' + related.n + ', ' + related.name);
      lines.forEach((v, i) => addHexLine(rs, i, v === 6 || v === 7, 7));
      wrap.appendChild(rs);
      el.figures.append(arrow, wrap);
    }
    await wait(600);
  }

  // ---------- render ----------
  function render() {
    const r = state.last;
    el.rHexName.textContent = `${r.hex.n} · ${r.hex.name}`;
    el.rHexLine.textContent = r.hex.line;
    if (r.related) {
      el.rBecoming.hidden = false;
      el.rBecoming.textContent = `Becoming ${r.related.n} · ${r.related.name}. ${r.related.line}`;
    } else el.rBecoming.hidden = true;
    el.rWhat.textContent = r.what;
    el.rDist.textContent = `${r.distKm.toFixed(1)} km to the ${compassName(r.bearing)}, about ${r.estMin} minutes ${r.mode === 'bike' ? 'by bike' : 'on foot'}.`;
    el.rWhy.textContent = r.why;
    el.rWhy.hidden = !r.why;
    el.rCard.textContent = r.card;
    el.rArrival.textContent = r.arrival;
    el.rReading.textContent = '';
    r.reading.forEach((t) => { const li = document.createElement('li'); li.textContent = t; el.rReading.appendChild(li); });
    el.note.value = '';
    el.keepStatus.textContent = '';
    el.keep.textContent = 'keep this drift';
    el.rBody.hidden = false;
    el.rBody.style.animation = 'none'; void el.rBody.offsetWidth; el.rBody.style.animation = '';
    updateLinks();
    el.share.hidden = !navigator.share;

    drawYou();
    const o = state.origin, d = r.dest;
    L.polyline([[o.lat, o.lon], [d.lat, d.lon]], { color: COLOR.dest, weight: 2, opacity: 0.9, dashArray: '2 9', lineCap: 'round', className: 'drift-line', interactive: false }).addTo(layers);
    const dest = L.marker([d.lat, d.lon], { icon: destIcon, title: r.hex.name }).addTo(layers);
    const label = document.createElement('span');
    label.textContent = r.what;
    dest.bindTooltip(label, { permanent: true, direction: 'top', offset: [0, -14], className: 'poem-tip dest-tip' });
    const bounds = [[o.lat, o.lon], [d.lat, d.lon]];
    if (REDUCED) map.fitBounds(bounds, { padding: [80, 80], maxZoom: 16 });
    else map.flyToBounds(bounds, { padding: [80, 80], maxZoom: 16, duration: 2 });
    scheduleCommons();
    el.panel.scrollTop = 0;
    if (isMobile()) el.panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.rHexName.focus({ preventScroll: true });
    saveSession();
  }

  // ---------- the open result survives a reload of this tab (sessionStorage, cleared when the tab closes) ----------
  function saveSession() {
    if (!state.last || !state.origin) return;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ origin: state.origin, accuracy: state.accuracy, last: state.last, note: el.note.value })); } catch { /* private mode: no matter */ }
  }
  function clearSession() {
    try { sessionStorage.removeItem(SESSION_KEY); } catch { /* nothing to clear */ }
  }
  const isPoint = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
  async function restoreSession() {
    let s;
    try { s = JSON.parse(sessionStorage.getItem(SESSION_KEY)); } catch { return; }
    const r = s && s.last;
    const valid = r && isPoint(s.origin) && isPoint(r.dest) && Array.isArray(r.lines) && r.lines.length === 6 &&
      r.lines.every((v) => [6, 7, 8, 9].includes(v)) && Array.isArray(r.reading) && Number.isFinite(r.distKm) && Object.hasOwn(SPEED_KMH, r.mode);
    if (!valid) { clearSession(); return; }
    // Rebuild the hexagrams from the lines rather than trusting stored names.
    r.hex = hexFromYang(r.lines.map((v) => v === 7 || v === 9));
    r.related = r.lines.some((v) => v === 6 || v === 9) ? hexFromYang(r.lines.map((v) => v === 6 || v === 7)) : null;
    r.reading = r.reading.map(String);
    ['what', 'why', 'card', 'arrival'].forEach((k) => { r[k] = String(r[k] ?? ''); });
    r.bearing = bearingBetween(s.origin, r.dest);
    r.estMin = Math.max(1, Math.round(r.distKm / DETOUR / SPEED_KMH[r.mode] * 60));
    r.savedId = Number.isFinite(r.savedId) ? r.savedId : null;
    state.origin = { lat: s.origin.lat, lon: s.origin.lon };
    state.accuracy = Number.isFinite(s.accuracy) ? s.accuracy : null;
    state.last = r;
    removeHint();
    collapseSection('where', 'as before');
    await showCast(r.lines, r.hex, r.related, false);
    render();
    el.note.value = typeof s.note === 'string' ? s.note.slice(0, 600) : '';
    saveSession();
  }
  el.note.addEventListener('input', saveSession);

  function links(r, withRoute) {
    const o = state.origin, d = r.dest;
    const dl = `${d.lat.toFixed(6)},${d.lon.toFixed(6)}`, ol = `${o.lat.toFixed(6)},${o.lon.toFixed(6)}`;
    const bike = r.mode === 'bike';
    const label = encodeURIComponent('Dereve: ' + r.hex.name);
    return {
      g: withRoute
        ? `https://www.google.com/maps/dir/?api=1&origin=${ol}&destination=${dl}&travelmode=${bike ? 'bicycling' : 'walking'}&avoid=highways`
        : `https://www.google.com/maps/search/?api=1&query=${dl}`,
      a: withRoute
        ? `https://maps.apple.com/?saddr=${ol}&daddr=${dl}&dirflg=w`
        : `https://maps.apple.com/?ll=${dl}&q=${label}`,
      o: withRoute
        ? `https://www.openstreetmap.org/directions?engine=${bike ? 'fossgis_osrm_bike' : 'fossgis_osrm_foot'}&route=${ol};${dl}`
        : `https://www.openstreetmap.org/?mlat=${d.lat.toFixed(6)}&mlon=${d.lon.toFixed(6)}#map=17/${d.lat.toFixed(6)}/${d.lon.toFixed(6)}`,
    };
  }
  function updateLinks() {
    if (!state.last) return;
    const l = links(state.last, el.withRoute.checked);
    el.gMaps.href = l.g; el.aMaps.href = l.a; el.oMaps.href = l.o;
  }
  el.withRoute.addEventListener('change', updateLinks);

  // ---------- journal (localStorage only) ----------
  // Every entry, whether stored or imported, passes through here: numbers checked, text trimmed to size.
  function cleanEntry(e) {
    if (!e || typeof e !== 'object') return null;
    const p = { lat: Number(e.lat), lon: Number(e.lon) };
    if (!isPoint(p)) return null;
    const ts = Number.isFinite(Number(e.ts)) ? Number(e.ts) : Date.now();
    const id = Number.isFinite(Number(e.id)) ? Number(e.id) : ts;
    return { id, ts, title: String(e.title ?? 'A drift').slice(0, 120), what: String(e.what ?? '').slice(0, 300), lat: p.lat, lon: p.lon, note: String(e.note ?? '').slice(0, 600) };
  }
  function loadJournal() {
    try {
      const a = JSON.parse(localStorage.getItem(STORE_KEY));
      return Array.isArray(a) ? a.map(cleanEntry).filter(Boolean) : [];
    } catch { return []; }
  }
  function saveJournal(list) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); return true; } catch { return false; }
  }

  // Forgetting is immediate, with a short window to take it back.
  let undoTimer = null;
  function journalSay(text) {
    clearTimeout(undoTimer);
    el.journalStatus.textContent = text;
  }
  function offerUndo(message, previous) {
    journalSay(message + ' ');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'linkish'; b.textContent = 'undo';
    b.addEventListener('click', () => {
      if (saveJournal(previous)) { renderJournal(); journalSay('Brought back.'); } else journalSay('This browser would not let me save.');
    });
    el.journalStatus.appendChild(b);
    b.focus({ preventScroll: true });
    undoTimer = setTimeout(() => { el.journalStatus.textContent = ''; }, 10000);
  }

  function renderJournal() {
    const list = loadJournal().sort((a, b) => b.ts - a.ts);
    el.journalCount.textContent = list.length ? `(${list.length})` : '';
    el.forgetAll.hidden = !list.length;
    el.exportJournal.hidden = !list.length;
    el.journal.textContent = '';
    list.forEach((e) => {
      const li = document.createElement('li');
      const t = document.createElement('time');
      t.textContent = new Date(e.ts).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
      const s = document.createElement('strong');
      s.textContent = e.title || 'A drift';
      const w = document.createElement('p');
      w.textContent = e.what;
      li.append(t, s, w);
      if (e.note) { const n = document.createElement('p'); n.className = 'journal__note'; n.textContent = e.note; li.appendChild(n); }
      const row = document.createElement('div'); row.className = 'row';
      const show = document.createElement('button'); show.type = 'button'; show.className = 'btn btn--small'; show.textContent = 'show';
      show.addEventListener('click', () => {
        memoryLayer.clearLayers();
        L.marker([e.lat, e.lon], { icon: memoryIcon, keyboard: false }).addTo(memoryLayer);
        map.setView([e.lat, e.lon], 16);
        if (isMobile()) document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      const del = document.createElement('button'); del.type = 'button'; del.className = 'btn btn--small'; del.textContent = 'forget';
      del.addEventListener('click', () => {
        const before = loadJournal();
        if (!saveJournal(before.filter((x) => x.id !== e.id))) { journalSay('This browser would not let me save.'); return; }
        memoryLayer.clearLayers(); renderJournal();
        offerUndo('Forgotten.', before);
      });
      row.append(show, del);
      li.appendChild(row);
      el.journal.appendChild(li);
    });
  }
  el.keep.addEventListener('click', () => {
    const r = state.last;
    if (!r) return;
    const list = loadJournal();
    const entry = cleanEntry({
      id: r.savedId || Date.now(), ts: r.savedId || Date.now(),
      title: `${r.hex.n} · ${r.hex.name}`, what: r.what,
      lat: r.dest.lat, lon: r.dest.lon, note: el.note.value.trim(),
    });
    const next = list.filter((x) => x.id !== entry.id).concat(entry);
    if (saveJournal(next)) {
      r.savedId = entry.id;
      el.keepStatus.textContent = 'Kept, on this device only.';
      renderJournal();
      saveSession();
    } else el.keepStatus.textContent = 'This browser would not let me save.';
  });
  el.note.addEventListener('input', () => { el.keepStatus.textContent = ''; });
  el.forgetAll.addEventListener('click', () => {
    const before = loadJournal();
    if (!saveJournal([])) { journalSay('This browser would not let me save.'); return; }
    memoryLayer.clearLayers(); renderJournal();
    offerUndo('Every drift is forgotten.', before);
  });

  // Export and import, so a journal can move between browsers. The file is plain JSON.
  el.exportJournal.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(loadJournal(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `dereve-drifts-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    journalSay('Exported. The file holds your notes, so keep it somewhere private.');
  });
  el.importBtn.addEventListener('click', () => el.importJournal.click());
  el.importJournal.addEventListener('change', async () => {
    const file = el.importJournal.files[0];
    el.importJournal.value = '';
    if (!file) return;
    if (file.size > 1000000) { journalSay('That file is too large to be a Dereve journal.'); return; }
    let data;
    try { data = JSON.parse(await file.text()); } catch { journalSay('That file could not be read as a Dereve journal.'); return; }
    const incoming = (Array.isArray(data) ? data : []).slice(0, 2000).map(cleanEntry).filter(Boolean);
    if (!incoming.length) { journalSay('No drifts were found in that file.'); return; }
    const before = loadJournal();
    const ids = new Set(before.map((x) => x.id));
    const added = incoming.filter((x) => !ids.has(x.id) && ids.add(x.id));
    if (!added.length) { journalSay('Those drifts are already here.'); return; }
    if (!saveJournal(before.concat(added))) { journalSay('This browser would not let me save.'); return; }
    renderJournal();
    offerUndo(`Imported ${added.length} ${added.length === 1 ? 'drift' : 'drifts'}.`, before);
  });

  // ---------- actions ----------
  el.drift.addEventListener('click', () => drift(false));
  el.again.addEventListener('click', () => { state.salt += 1; drift(true); });

  el.copy.addEventListener('click', async () => {
    if (!state.last) return;
    const text = `${state.last.dest.lat.toFixed(6)}, ${state.last.dest.lon.toFixed(6)}`;
    try { await navigator.clipboard.writeText(text); el.copy.textContent = 'copied'; }
    catch { el.copy.textContent = text; }
    setTimeout(() => { el.copy.textContent = 'copy coordinates'; }, 2500);
  });
  el.share.addEventListener('click', () => {
    if (!state.last) return;
    navigator.share({ title: 'Dereve: ' + state.last.hex.name, text: state.last.what, url: links(state.last, false).o }).catch(() => {});
  });

  renderChips(false);
  renderJournal();
  restoreSession();
})();
