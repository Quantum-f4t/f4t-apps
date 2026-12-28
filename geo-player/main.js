// GEO Player for Free4Talk: a shared YouTube queue everyone in the app hears together.
// The OWNER's browser holds the queue and the timeline (which song, playing or paused, at what second).
// Guests send actions to the owner; the owner applies them and broadcasts STATE.
// Every copy (owner included) keeps its own YouTube player aligned with that timeline.
// Volume and mute are local to each person.

const f4t = window.Free4Talk();

const S = {
  me: { id: '', role: '' },
  participants: [],
  displayMode: 'NORMAL',
  ready: false,
  // Shared state. `pos` is the song position (seconds) at the moment this state was made.
  // djs = participant ids the host allowed to change the music (the host always can).
  // suggestions = songs proposed by people who aren't DJs, waiting for the host or a DJ: [{ k, id, title, by }]
  game: { queue: [], cur: null, playing: false, pos: 0, seq: 1, djs: [], suggestions: [], version: 0 },
};
// Local anchor for the shared timeline: position `pos` was true at performance.now() === `at`.
let tl = { pos: 0, at: performance.now() };

const $ = sel => document.querySelector(sel);
const isOwner = () => S.me.role === 'OWNER';
const ownerId = () => {
  const o = S.participants.find(p => p.role === 'OWNER');
  return o ? o.id : isOwner() ? S.me.id : null;
};
const everyone = () => {
  const list = S.participants.filter(p => p.id !== S.me.id);
  return S.me.id ? [S.me, ...list] : list;
};
const others = () => everyone().map(p => p.id).filter(id => id !== S.me.id);
const hostGone = () => S.ready && !isOwner() && !ownerId();

// game.hold = a song's key while the room waits for it to start (see START HOLD): the clock stays where it is
const expected = () => (S.game.playing && S.game.hold == null ? tl.pos + (performance.now() - tl.at) / 1000 : tl.pos);
const curIndex = () => S.game.queue.findIndex(t => t.k === S.game.cur);
const curItem = () => S.game.queue[curIndex()] || null;

// ---- phone or computer (the small grey icon by each name, like Discord) ----------------------------------------
// Each copy knows only its own device: it tells the host's copy ('DEVICE'), which shares them all as game.devs
// { participantId: 'm' (phone / tablet) | 'd' (computer) }. Nothing else about the device is sent.
const MY_DEV = (() => {
  const n = navigator, ua = n.userAgent || '';
  if (n.userAgentData && typeof n.userAgentData.mobile === 'boolean' && n.userAgentData.mobile) return 'm';
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua)) return 'm';
  if (/Macintosh/.test(ua) && n.maxTouchPoints > 1) return 'm';   // iPad asking for the desktop site
  return 'd';
})();
function setDevice(id, d) {
  if (!isOwner() || !id || (d !== 'm' && d !== 'd')) return;
  const g = S.game, here = new Set(everyone().map(p => p.id));
  const devs = {};
  Object.entries(g.devs && typeof g.devs === 'object' ? g.devs : {}).forEach(([k, v]) => { if (here.has(k)) devs[k] = v; });
  if (g.devs && g.devs[id] === d && Object.keys(devs).length === Object.keys(g.devs).length) return;
  devs[id] = d; g.devs = devs;
  g.version += 1; broadcastState(); render();
}

// ---- sending ----------------------------------------------------------------
function sendTo(ids, data, protocol = 'TCP') {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(id => id && id !== S.me.id);
  if (list.length) f4t.sendMessage(list, data, { protocol });
}
const snapshot = () => ({ ...S.game, pos: expected() });
const broadcastState = () => sendTo(others(), { type: 'STATE', game: snapshot() });

// ---- owner: apply actions ---------------------------------------------------
const YT_ID = /^[\w-]{11}$/;
function setTimeline(pos) { S.game.pos = Math.max(0, pos); tl = { pos: S.game.pos, at: performance.now() }; }
function goTo(index) {
  const t = S.game.queue[index];
  if (!t) return false;
  S.game.cur = t.k;
  setTimeline(0);
  return true;
}
// Songs marked Skip (t.sk) are passed over when their turn comes (they can still be picked by hand).
const nextPlayable = from => { const q = S.game.queue; for (let i = from + 1; i < q.length; i++) if (!q[i].sk) return i; return -1; };
const prevPlayable = from => { const q = S.game.queue; for (let i = from - 1; i >= 0; i--) if (!q[i].sk) return i; return -1; };
function goNext() {                          // the next song not marked Skip; at the end a playlist starts over
  const i = nextPlayable(curIndex());
  return i >= 0 ? goTo(i) : wrapPlaylist();
}
function advance() {                       // next song; at the end a playlist starts over, a Jam Session stops
  if (!goNext()) { S.game.playing = false; setTimeline(0); }
}
// End of a playlist: back to its first song (a new random order when shuffle is on). False when not a playlist.
function wrapPlaylist() {
  if (!plMode() || !S.game.queue.some(t => !t.sk)) return false;   // (every song marked Skip: stop)
  const p = S.game.pl && plById(S.game.pl.lid);
  if (p && p.shuffle) { rememberPl(); S.game.queue = plQueue(p); }
  return goTo(nextPlayable(-1));
}

// Who may change the music: the host and the people the host made DJ.
const CONTROL = new Set(['ADD', 'REMOVE', 'CLEAR', 'MOVE_NEXT', 'MOVE', 'SKIPMARK', 'PLAY_KEY', 'PLAY', 'PAUSE', 'SEEK', 'NEXT', 'PREV', 'ACCEPT', 'UNDO']);
const suggs = () => (Array.isArray(S.game.suggestions) ? S.game.suggestions : []);
const djs = () => (Array.isArray(S.game.djs) ? S.game.djs : []);
// Playlist mode: the host plays one of their saved YouTube playlists; everyone else only listens (and likes).
// Jam Session (mode 'jam' or unset) = the open mode: DJs add and change songs, everyone else suggests.
const plMode = () => S.game.mode === 'pl';
// In TV mode a DJ is called a co-host (they pick the channel); back in the music player they're DJs again.
const djWord = () => (S.game.tv ? 'co‑host' : 'DJ');
// DJs control the Jam Session and Trending music; the host's own playlists stay host-only
const trendOn = () => plMode() && !!S.game.pl && S.game.pl.lid === TREND_LID;
const djTurn = () => !plMode() || trendOn();
// DJs control the music in EVERY mode, the host's playlists too (pick, play next, reorder, skip; adding and removing
// stay refused there by the actions themselves). djTurn() only decides who gets the mode menu (Trending music).
const mayControl = id => (id === S.me.id && isOwner()) || djs().includes(id);
const iCanControl = () => S.ready && !!ownerId() && !hostGone() && (isOwner() || djs().includes(S.me.id));
const iAmDj = () => S.ready && !isOwner() && !!ownerId() && !hostGone() && djs().includes(S.me.id);

// Who did the last thing (shown under the title and as a short notice over the video): action -> code
const ACT_LAST = { PLAY: 'play', PAUSE: 'pause', NEXT: 'next', PREV: 'prev', PLAY_KEY: 'pick', SEEK: 'seek', ADD: 'add',
                   REMOVE: 'remove', CLEAR: 'clear', MOVE_NEXT: 'upnext', MOVE: 'move', ACCEPT: 'accept', ENDED: 'ended' };
function setLast(by, code, title = '', pos, chapter) {
  S.game.last = { by: by || '', a: code, t: (title || '').slice(0, 80), at: Date.now(), ...(pos !== undefined ? { p: Math.round(pos) } : {}),
                  ...(chapter ? { c: String(chapter).slice(0, 90) } : {}) };
}
// Undo (host/DJ, up to 3 steps, kept by the owner in S.game.undo so everyone's button knows):
//  { u: 't', k, pos }                     = the timeline before a jump / skip: back to that song and second
//  { u: 'r', items: [{ i, t }], k?, pos?, playing? } = songs removed (one, or the whole queue): put back where they were
//  { u: 'm', k, i }                       = a song dragged to another place: back to position i
const undoList = () => (Array.isArray(S.game.undo) ? S.game.undo : []);
function makeUndo(a) {
  const g = S.game, cur = curItem();
  const here = cur ? { k: cur.k, pos: Math.round(expected() * 10) / 10, playing: !!g.playing } : null;
  const copy = o => JSON.parse(JSON.stringify(o));
  switch (a.type) {
    case 'SEEK': case 'NEXT': case 'PREV': case 'PLAY_KEY': return here && { u: 't', k: here.k, pos: here.pos };
    case 'REMOVE': {
      const i = g.queue.findIndex(t => t.k === a.k);
      if (i < 0) return null;
      return { u: 'r', items: [{ i, t: copy(g.queue[i]) }], ...(here && here.k === a.k ? here : {}) };
    }
    case 'MOVE': { const i = g.queue.findIndex(t => t.k === a.k); return i < 0 ? null : { u: 'm', k: a.k, i }; }
    case 'CLEAR': return g.queue.length ? { u: 'r', items: g.queue.map((t, i) => ({ i, t: copy(t) })), ...(here || {}) } : null;
  }
  return null;
}
function pushUndo(step) {
  const u = undoList().slice(), top = u[u.length - 1], now = Date.now();
  // quick repeated jumps on the same song (arrow keys, dragging around) are ONE step: the first position is kept
  if (step.u === 't' && top && top.u === 't' && top.k === step.k && now - top.at < 2500) { top.at = now; S.game.undo = u; return; }
  step.at = now; u.push(step);
  S.game.undo = u.slice(-3);
}
function applyUndo(fromId) {
  const g = S.game, u = undoList().slice(), s = u.pop();
  if (!s) return false;
  g.undo = u;
  const n = (g.flash && g.flash.n) || 0;
  if (s.u === 't') {
    const t = g.queue.find(x => x.k === s.k);
    if (!t) return true;                     // that song is gone: the step is just dropped
    g.cur = s.k; setTimeline(s.pos);
    g.flash = { n: n + 1, ks: [] };
    setLast(fromId, 'undot', titleOf(t), s.pos);
    return true;
  }
  if (s.u === 'm') {                         // a drag: the song goes back where it was
    const j = g.queue.findIndex(x => x.k === s.k);
    if (j < 0) return true;
    const [t] = g.queue.splice(j, 1);
    g.queue.splice(Math.min(s.i, g.queue.length), 0, t);
    g.flash = { n: n + 1, ks: [t.k] };
    setLast(fromId, 'undom', titleOf(t));
    return true;
  }
  if (plMode()) return true;
  const back = [];
  s.items.slice().sort((x, y) => x.i - y.i).forEach(({ i, t }) => {
    if (!t || !YT_ID.test(t.id) || g.queue.some(x => x.k === t.k) || g.queue.length >= 200) return;
    g.queue.splice(Math.min(i, g.queue.length), 0, t);
    back.push(t.k);
  });
  if (s.k !== undefined && back.includes(s.k)) { g.cur = s.k; setTimeline(s.pos || 0); g.playing = !!s.playing; }
  else if (g.cur === null && g.queue.length) { g.cur = g.queue[0].k; setTimeline(0); g.playing = false; }
  g.flash = { n: n + 1, ks: back };
  if (back.length === 1) setLast(fromId, 'undor', titleOf(g.queue.find(x => x.k === back[0])));
  else if (back.length) setLast(fromId, 'undorn', '', back.length);
  return true;
}
// Fair queue (host setting, game.fair): a new song goes in by turns, so the coming songs alternate between the
// people who added them (A1 B1 C1 A2 B2 A3...) instead of one person's ten songs playing in a row.
// Only new songs are placed this way; the playing song and what's before it never move.
function queueAdd(item) {
  const g = S.game, c = curIndex();
  if (!g.fair || plMode() || c < 0) { g.queue.push(item); return; }
  const who = t => t.by || ('?' + t.k);
  const up = g.queue.slice(c + 1), mine = up.filter(t => who(t) === who(item)).length, seen = {};
  // before the first coming song that is its adder's (mine + 2)th: the new song plays in round mine + 1
  let at = up.findIndex(t => (seen[who(t)] = (seen[who(t)] || 0) + 1) > mine + 1);
  if (at < 0) at = up.length;
  g.queue.splice(c + 1 + at, 0, item);
}
function applyAction(a, fromId) {
  const g = S.game;
  if (CONTROL.has(a.type) && !mayControl(fromId)) return;   // the owner checks every request
  const undoStep = makeUndo(a);
  const was = { k: g.cur, playing: g.playing, pos: expected() };   // (for the start hold)
  const target = a.k !== undefined ? (g.queue.find(t => t.k === a.k) || suggs().find(t => t.k === a.k)) : null;   // (before it changes)
  switch (a.type) {
    case 'SUGGEST': {                        // anyone: ONE waiting per person at a time, no duplicates
      if (plMode()) return;                  // a playlist can't be changed
      const list = suggs();
      if (!YT_ID.test(a.id) || list.length >= 30 || list.some(x => x.by === fromId)) return;
      if (list.some(x => x.id === a.id) || g.queue.some(x => x.id === a.id)) return;
      const title = typeof a.title === 'string' ? a.title.trim().slice(0, 150) : '';
      g.suggestions = [...list, { k: g.seq++, id: a.id, title, by: fromId, ...(a.sh ? { sh: 1 } : {}) }];
      break;
    }
    case 'ACCEPT': {                         // host or DJ: the suggestion joins the queue
      const sg = suggs().find(x => x.k === a.k);
      if (!sg || plMode()) return;
      g.suggestions = suggs().filter(x => x.k !== a.k);
      queueAdd({ k: sg.k, id: sg.id, title: sg.title, by: sg.by, ...(sg.sh ? { sh: 1 } : {}) });
      if (g.cur === null) { g.cur = sg.k; g.playing = true; setTimeline(0); }
      break;
    }
    case 'DISMISS': {                        // host, DJ, or the person who suggested it
      const sg = suggs().find(x => x.k === a.k);
      if (!sg || !(mayControl(fromId) || sg.by === fromId)) return;
      g.suggestions = suggs().filter(x => x.k !== a.k);
      break;
    }
    case 'SET_DJ': {                         // host only: let someone change the music, or stop them
      if (fromId !== S.me.id || typeof a.id !== 'string' || a.id === S.me.id) return;
      const list = djs().filter(x => x !== a.id);
      if (a.on) list.push(a.id);
      g.djs = list;
      saveDjs();
      if (a.on) givePass(a.id); else dropPass(a.id);
      break;
    }
    case 'ADD': {
      if (!YT_ID.test(a.id) || g.queue.length >= 200 || plMode()) return;
      const title = typeof a.title === 'string' ? a.title.trim().slice(0, 150) : '';
      // sh: a YouTube Short (vertical); by: who added it (participant id, shown on hover while they're here)
      const item = { k: g.seq++, id: a.id, title, by: fromId, ...(a.sh ? { sh: 1 } : {}) };
      queueAdd(item);
      if (g.cur === null) { g.cur = item.k; g.playing = true; setTimeline(0); }
      break;
    }
    case 'REMOVE': {
      const i = g.queue.findIndex(t => t.k === a.k);
      if (i < 0 || plMode()) return;
      const wasCur = g.queue[i].k === g.cur;
      g.queue.splice(i, 1);
      if (wasCur && !goTo(i)) { g.cur = null; g.playing = false; setTimeline(0); }
      break;
    }
    case 'CLEAR': {                          // HOST only: empty the whole queue (suggestions stay); DJs can't
      if (fromId !== S.me.id || plMode() || !g.queue.length) return;
      g.queue = []; g.cur = null; g.playing = false; setTimeline(0);
      break;
    }
    case 'MOVE_NEXT': {                      // host or DJ: this song plays right after the current one
      const i = g.queue.findIndex(t => t.k === a.k), c = curIndex();
      if (i < 0 || i === c || i === c + 1) return;   // (playlists too: it only changes the order)
      const [t] = g.queue.splice(i, 1);
      delete t.sk;                           // wanted next: no longer skipped
      g.queue.splice(curIndex() + 1, 0, t);   // (no song playing: it goes first)
      break;
    }
    case 'SKIPMARK': {                       // host or DJ (playlists: host): pass over this song when its turn comes
      const t = g.queue.find(x => x.k === a.k);
      if (!t || !!t.sk === !!a.on) return;
      if (a.on) t.sk = 1; else delete t.sk;
      setLast(fromId, a.on ? 'skon' : 'skoff', titleOf(t));
      if (plMode()) rememberPl();
      break;
    }
    case 'MOVE': {                           // host or DJ dragged a song to another place (to = its new position)
      const i = g.queue.findIndex(t => t.k === a.k), to = Math.round(Number(a.to));
      if (i < 0 || !Number.isFinite(to) || to < 0 || to >= g.queue.length || to === i) return;
      const [t] = g.queue.splice(i, 1);
      g.queue.splice(to, 0, t);
      break;
    }
    case 'PLAY_KEY': {
      const i = g.queue.findIndex(t => t.k === a.k);
      if (i < 0) return;
      goTo(i); g.playing = true;
      // from a chapter: start at that time
      if (a.pos !== undefined && Number.isFinite(Number(a.pos)) && Number(a.pos) >= 0) setTimeline(Number(a.pos));
      break;
    }
    case 'PLAY': {
      if (g.cur === null && !goTo(0)) return;
      if (g.playing) return;
      setTimeline(tl.pos); g.playing = true;
      break;
    }
    case 'PAUSE': {
      if (!g.playing) return;
      setTimeline(expected()); g.playing = false;
      break;
    }
    case 'SEEK': {
      const p = Number(a.pos);
      if (g.cur === null || !Number.isFinite(p) || p < 0) return;
      setTimeline(p);
      break;
    }
    case 'NEXT': if (!goNext()) return; break;
    case 'PREV': {
      const j = prevPlayable(curIndex());
      if (expected() > 5 || j < 0) setTimeline(0);
      else goTo(j);
      break;
    }
    case 'ENDED': {                          // someone's player reached the end of this song
      if (a.k !== g.cur || (!a.bad && expected() < 3)) return;
      advance();
      break;
    }
    case 'VOTE': {                           // anyone: like (1), dislike (-1) or take back (0) a song in the queue
      const t = g.queue.find(x => x.k === a.k), v = a.v;
      if (!t || ![1, -1, 0].includes(v)) return;
      const votes = t.v && typeof t.v === 'object' ? t.v : (t.v = {});
      if ((votes[fromId] || 0) === v) return;
      if (v) votes[fromId] = v; else delete votes[fromId];
      if (v) { burst(v); sendTo(others(), { type: 'REACT', v }); }   // the animation, for everyone
      break;
    }
    case 'TV': case 'CHANNEL': {             // TV mode (tv.js): host switches it on/off; host or DJ picks the channel
      if (!tvAction(a, fromId)) return;
      break;
    }
    case 'UNDO': if (!applyUndo(fromId)) return; break;
    case 'TITLE': {                          // owner fills a missing title from its own player
      const t = g.queue.find(x => x.k === a.k);
      if (fromId !== S.me.id || !t || t.title || typeof a.title !== 'string') return;
      t.title = a.title.slice(0, 150);
      break;
    }
    default: return;
  }
  if (ACT_LAST[a.type]) {
    const song = ['REMOVE', 'MOVE_NEXT', 'MOVE', 'ACCEPT'].includes(a.type) ? target : a.type === 'ADD' ? g.queue[g.queue.length - 1] : curItem();
    setLast(a.type === 'ENDED' ? '' : fromId, ACT_LAST[a.type], song ? titleOf(song) : '', a.type === 'SEEK' ? Number(a.pos) || 0 : undefined,
            (a.type === 'SEEK' || a.type === 'PLAY_KEY') && typeof a.ch === 'string' ? a.ch : '');
  }
  if (undoStep) pushUndo(undoStep);
  // a song starts from its beginning (new song, or play from 0:00): hold the clock until the players have started
  const startNow = g.playing && g.cur !== null && expected() < 0.5 && a.type !== 'SEEK'
    && (g.cur !== was.k || !was.playing || was.pos > 1.5);
  if (startNow) startHold();
  else if (g.hold != null && (g.cur !== g.hold || !g.playing || a.type === 'SEEK' || a.type === 'UNDO')) { setTimeline(expected()); g.hold = null; }
  g.version += 1;
  render();
  syncPlayer(a.type === 'SEEK' || a.type === 'UNDO');
  broadcastState();
  saveQueue();
}

// ---- START HOLD: every song starts from 0:00, right away ----
// When a song starts, the room's clock used to run from the click, so the players (still loading) started at 0:03-0:05.
// Now the owner holds the clock at 0:00 (game.hold = the song's key) only until the FIRST player has really started it
// (STARTED, or the owner's own player): then the clock runs from there. Nobody waits for a slow connection: a player
// still loading starts later and joins where the room is (the normal drift catch-up). 10 s at most, in case no player
// ever reports (broken players).
const HOLD_MAX = 10000;
let holdAt = 0, holdReady = new Set(), startedSent = null;
function startHold() {
  S.game.hold = S.game.cur; S.game.holdN = (S.game.holdN || 0) + 1;   // holdN: the same song can be restarted again
  holdAt = performance.now(); holdReady = new Set();
}
function holdTick() {
  const g = S.game;
  if (!isOwner() || g.hold == null) return;
  const item = curItem();
  if (!item || item.k !== g.hold || !g.playing || holdReady.size || performance.now() - holdAt > HOLD_MAX) {
    const st = ytState();
    const mine = item && loadedId === item.id && st === YS.PLAYING ? yt.getCurrentTime() : tl.pos;
    g.hold = null; setTimeline(Math.max(0, Math.min(mine, 8)));
    g.version += 1; render(); broadcastState(); saveQueue(); syncPlayer();
  }
}
function heldStarted(k) {   // this copy's YouTube is playing the held song from its start
  const n = S.game.holdN || 0, tag = k + ':' + n;
  if (startedSent === tag) return;
  startedSent = tag;
  if (isOwner()) { holdReady.add(S.me.id); holdTick(); }
  else if (ownerId()) sendTo(ownerId(), { type: 'STARTED', k, n });
}

function act(action) {
  if (!S.ready) return;
  if (isOwner()) applyAction(action, S.me.id);
  else if (ownerId()) sendTo(ownerId(), action);
}

// ---- Free4Talk events -------------------------------------------------------
addEventListener('free4talk:me', e => { S.me = e.detail.data || S.me; render(); });

let knownOwner = null;
addEventListener('free4talk:participant-list', e => {
  const prev = new Set(S.participants.map(p => p.id));
  S.participants = e.detail.data || [];
  // A new or reopened host starts its own version count: accept its next STATE whatever its number.
  if (!isOwner() && ownerId() !== knownOwner) { knownOwner = ownerId(); S.game.version = -1; }
  if (isOwner() && S.ready) {
    const joined = S.participants.map(p => p.id).filter(id => id !== S.me.id && !prev.has(id));
    if (joined.length) sendTo(joined, { type: 'STATE', game: snapshot() });
  }
  render();
  syncPlayer();
});

addEventListener('free4talk:display-mode', e => { S.displayMode = e.detail.data; applyVolume(); render(); });

addEventListener('free4talk:ready', () => {
  if (!S.ready) myPlayer = isOwner();   // decided once, when the player opens
  S.ready = true;
  if (isOwner()) {
    // Just refreshed (⚙ Refresh player): the room carries on exactly where it was, music playing if it was
    const resume = myPlayer ? takeResume() : null;
    if (resume) {
      const r = resume.game, gone = (Date.now() - resume.at) / 1000;
      Object.assign(S.game, r, { version: Math.max(Number(r.version) || 0, S.game.version) + 1 });
      setTimeline((Number(r.pos) || 0) + (r.playing ? gone : 0));
      jamStash = resume.jam || null; trendPl = resume.trend || null;
      syncPlayer(true);
    } else {
    // Host: bring back this browser's own playlist (the last one it hosted), paused where it was (no surprise sound)
    const saved = loadQueue();
    if (saved && !S.game.queue.length) {
      Object.assign(S.game, saved, { playing: false, djs: [], suggestions: [], version: S.game.version + 1 });
      tl = { pos: saved.pos, at: performance.now() };
      syncPlayer();
    }
    // the host left while a playlist was on: open it again (paused), with the Jam Session kept aside
    const lastPl = store.get(MODE_KEY);
    if (myPlayer && lastPl === TREND_LID) loadTrending({ play: false });
    else if (myPlayer && lastPl && plById(lastPl)) enterPlaylist(lastPl, { play: false });
    }
    setDevice(S.me.id, MY_DEV);
    if (myPlayer && store.get(FAIR_KEY) === '1') S.game.fair = true;   // this host's Fair queue choice
    // the DJs this host picked earlier (today, or for good)
    if (myPlayer && !djs().length) S.game.djs = loadDjs();
    broadcastState();
    // ask everyone here for DJ passes this browser gave earlier
    if (others().length) sendTo(others(), { type: 'ASK_PASS' });   // (also asks for their device: phone or computer)
  }
  else if (ownerId()) { sendTo(ownerId(), { type: 'SYNC_REQUEST' }); sendPasses(); sendTo(ownerId(), { type: 'DEVICE', d: MY_DEV }); }
  render();
});

addEventListener('free4talk:message', e => {
  const { from, data } = e.detail;
  if (!data || typeof data !== 'object') return;
  if (isOwner()) {
    if (data.type === 'SYNC_REQUEST') sendTo(from, { type: 'STATE', game: snapshot() });
    else if (data.type === 'DJ_PASSES') checkPasses(from, data.passes);
    else if (data.type === 'DEVICE') setDevice(from, data.d);
    else if (data.type === 'TREND') {   // a DJ starts Trending music or picks its country
      if (djs().includes(from) && !S.game.tv && (typeof data.rg !== 'string' || TREND_CHARTS.some(c => c[0] === data.rg)))
        loadTrending({ play: trendOn() ? S.game.playing : true, region: typeof data.rg === 'string' ? data.rg : undefined, by: from });
    }
    else if (data.type === 'STARTED') { if (S.game.hold != null && data.k === S.game.hold && data.n === S.game.holdN) { holdReady.add(from); holdTick(); } }
    else applyAction(data, from);
    return;
  }
  if (data.type === 'ASK_PASS' && from === ownerId()) { sendPasses(); sendTo(from, { type: 'DEVICE', d: MY_DEV }); return; }
  if (data.type === 'DJ_PASS' && from === ownerId() && /^[0-9a-f]{32}$/.test(data.pass)) {
    store.set(MY_PASS_KEY, JSON.stringify([...myPasses().filter(p => p !== data.pass), data.pass].slice(-20))); return;
  }
  if (data.type === 'REACT' && from === ownerId()) { burst(data.v === -1 ? -1 : 1); return; }
  if (data.type === 'STATE' && from === ownerId() && data.game && data.game.version >= S.game.version) {
    const wasDj = djs().includes(S.me.id), before = expected(), sameSong = data.game.cur === S.game.cur;
    S.game = data.game;
    tl = { pos: Number(data.game.pos) || 0, at: performance.now() };
    const isDj = djs().includes(S.me.id);
    if (isDj !== wasDj) status(S.game.tv ? (isDj ? 'You\'re a co‑host now: you can change the channel.' : 'You\'re no longer a co‑host.')
      : isDj ? 'You\'re a DJ now: you can add, remove and change songs.' : 'You\'re no longer a DJ.');
    render();
    syncPlayer(sameSong && Math.abs(expected() - before) > 1.5);
    saveQueue();
  }
});

// Owner re-anchors everyone now and then (keeps late drift and lost messages in check).
setInterval(() => { if (isOwner() && S.ready && S.game.playing) broadcastState(); }, 15000);

// ---- YouTube player ---------------------------------------------------------
// soundLocked: Free4Talk gives apps no autoplay permission, so the browser refuses sound until this person taps the
// YouTube video once. Meanwhile we play it muted (allowed) so it stays in sync, and ask for that one tap.
let soundLocked = false, unlockTried = null, waitSince = 0, bufSince = 0;
// joined: this person clicked into the YouTube player at least once (what browsers require before sound).
let joined = false, joinedAt = 0, prevSt = -1;
function markJoined() {
  // also runs on every later tap while the browser has muted it again (a new song, Brave re-blocking): unlock each time
  if (joined && !soundLocked) return;
  joined = true; joinedAt = performance.now(); soundLocked = false;
  applyVolume();
  if (ytReady && curItem() && S.game.playing && !hostGone()) cmd(() => { yt.seekTo(expected(), true); yt.playVideo(); });
  render();
}
// A click into the cross-origin YouTube frame moves focus out of our page: that's how we know it happened.
addEventListener('blur', () => setTimeout(() => {
  const a = document.activeElement;
  if (a && a.id === 'ytFrame') markJoined();
}, 0));
// ---- Playlists (host only; saved in the host's browser) ---------------------
// A playlist is a YouTube playlist (public or unlisted): the host edits it on YouTube; here it's read-only.
// Stored: [{ lid, name, tracks: [{ id, title, v }], shuffle, cur (video id), pos }]
const PL_KEY = 'geoPlayerF4T.playlists', MODE_KEY = 'geoPlayerF4T.mode';
function loadPls() {
  try {
    const a = JSON.parse(localStorage.getItem(PL_KEY) || '[]');
    return Array.isArray(a) ? a.filter(p => p && typeof p.lid === 'string' && typeof p.name === 'string' && Array.isArray(p.tracks)).slice(0, 30) : [];
  } catch (e) { return []; }
}
let myPls = loadPls();
const savePls = () => { try { localStorage.setItem(PL_KEY, JSON.stringify(myPls)); } catch (e) { /* full or blocked */ } };
// Trending music: YouTube's weekly global chart (ytdata.js), top 20, played like a playlist but never saved:
// fetched fresh every time the host opens it, so the host's own playlists and Jam Session stay as they were.
const TREND_LID = 'trend';
let trendPl = null;
const plById = lid => (lid === TREND_LID ? trendPl : myPls.find(p => p.lid === lid));
// The chart: Worldwide (default) or one country, the host's choice (kept in this browser), from the drop-down above
// the songs (#trendSel). Shared with the room as game.pl.rg.
const TREND_RG_KEY = 'geoPlayerF4T.trendRegion';
const trendChart = name => TREND_CHARTS.find(c => c[0] === name) || TREND_CHARTS[0];
async function loadTrending({ play = true, region, by } = {}) {
  if (!isOwner()) return;
  const [rg, list] = trendChart(region !== undefined ? region : store.get(TREND_RG_KEY));
  store.set(TREND_RG_KEY, rg);
  const where = rg === 'Worldwide' ? 'worldwide' : 'in ' + rg;
  status(`Loading the top songs ${where}…`);
  const songs = await YTD.trending(20, list);
  if (!isOwner()) return;
  if (!songs || !songs.length) { status('Couldn\'t load trending music from YouTube. Try again in a moment.', true); renderTrendBar(); return; }
  trendPl = { lid: TREND_LID, name: 'Trending music', rg, tracks: songs.map(t => ({ id: t.id, title: t.title, v: {} })),
              shuffle: !!(trendPl && trendPl.shuffle), cur: null, pos: 0 };
  enterPlaylist(TREND_LID, { resume: false, play, by });
  status(play ? `Trending music: the top 20 songs ${where} this week.` : '', false, 6000);
}
// the drop-down: the host picks; everyone else sees which chart is on
function renderTrendBar() {
  const g = S.game, on = plMode() && g.pl && g.pl.lid === TREND_LID, bar = $('#trendBar');
  bar.hidden = !on || !!g.tv;
  if (!on) return;
  const sel = $('#trendSel'), rg = (g.pl && g.pl.rg) || 'Worldwide';
  if (!sel.options.length) for (const [n] of TREND_CHARTS) { const o = document.createElement('option'); o.value = o.textContent = n; sel.append(o); }
  if (document.activeElement !== sel) sel.value = rg;
  sel.disabled = !iCanControl();
  bar.title = iCanControl() ? '' : 'The host and DJs pick the chart';
}
$('#trendSel').addEventListener('change', e => {
  if (isOwner()) loadTrending({ play: S.game.playing, region: e.target.value });
  else if (iCanControl()) { sendTo(ownerId(), { type: 'TREND', rg: e.target.value }); status('Loading the chart…', false, 4000); }
  e.target.blur();
});
let jamStash = null;       // the Jam Session (queue, place, suggestions) kept aside while a playlist plays
function hostCommit(jumped = true) { S.game.version += 1; render(); syncPlayer(jumped); broadcastState(); saveQueue(); }
function parsePlaylistLink(text) {
  const s = text.trim(), m = s.match(/[?&]list=([\w-]{10,64})/);
  if (m) return m[1];
  return /^(PL|OL|UU|FL|RD|LL)[\w-]{8,62}$/.test(s) ? s : null;
}
function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// the queue for a playlist: YouTube's order, or a random order with `firstId` first
function plQueue(p, firstId) {
  let tracks = p.tracks.slice(0, 200);
  if (p.shuffle) { const f = tracks.find(t => t.id === firstId); tracks = f ? [f, ...shuffled(tracks.filter(t => t !== f))] : shuffled(tracks); }
  return tracks.map(t => ({ k: S.game.seq++, id: t.id, title: t.title || '', v: cleanVotes(t.v), ...(t.sh ? { sh: 1 } : {}), ...(t.sk ? { sk: 1 } : {}) }));
}
// write the playing playlist's place and likes back into its saved copy
function rememberPl() {
  const g = S.game, p = g.pl && plById(g.pl.lid);
  if (!p) return;
  const it = curItem();
  p.cur = it ? it.id : null; p.pos = Math.round(expected());
  const byId = new Map(g.queue.map(t => [t.id, t]));
  p.tracks.forEach(t => { const q = byId.get(t.id); if (q) { t.v = cleanVotes(q.v); if (q.sk) t.sk = 1; else delete t.sk; if (q.title && !t.title) t.title = q.title; } });
  savePls();
}
function enterPlaylist(lid, { resume = true, play = true, by } = {}) {
  const p = plById(lid), g = S.game;
  if (!p || !p.tracks.length || !isOwner()) return;
  status('');
  if (!plMode()) jamStash = { queue: g.queue, cur: g.cur, seq: g.seq, pos: expected(), suggestions: suggs(), playing: g.playing };
  else rememberPl();
  const startId = resume && p.cur && p.tracks.some(t => t.id === p.cur) ? p.cur : null;
  g.queue = plQueue(p, startId);
  const start = g.queue.find(t => t.id === startId) || g.queue[0];
  g.mode = 'pl'; g.pl = { lid: p.lid, name: p.name, shuffle: !!p.shuffle, ...(p.rg ? { rg: p.rg } : {}) };
  g.suggestions = []; g.undo = [];
  g.cur = start.k; setTimeline(startId ? Math.max(0, Number(p.pos) || 0) : 0); g.playing = play;
  store.set(MODE_KEY, p.lid);
  setLast(by || S.me.id, 'pl', p.name);
  if (play) startHold();
  hostCommit(true);
}
function enterJam() {
  if (!plMode() || !isOwner()) return;
  status('');
  rememberPl();
  const g = S.game, j = jamStash || loadQueue() || { queue: [], cur: null, seq: 1, pos: 0 };
  g.mode = 'jam'; delete g.pl; g.undo = [];
  g.queue = j.queue; g.cur = j.cur; g.seq = Math.max(g.seq, j.seq || 1); g.suggestions = j.suggestions || [];
  setTimeline(j.pos || 0); g.playing = !!j.playing && j.queue.length > 0;
  jamStash = null; store.set(MODE_KEY, '');
  setLast(S.me.id, 'jam');
  hostCommit(true);
}
function toggleShuffle() {
  if (!plMode() || !isOwner()) return;
  const g = S.game, p = plById(g.pl.lid);
  if (!p) return;
  rememberPl(); p.shuffle = !p.shuffle; savePls(); g.pl.shuffle = p.shuffle;
  setLast(S.me.id, p.shuffle ? 'shon' : 'shoff');
  const it = curItem();
  g.queue = plQueue(p, it && it.id);
  const keep = it && g.queue.find(t => t.id === it.id);
  if (keep) g.cur = keep.k;
  hostCommit(false);
}
function deletePlaylist(lid) {
  if (plMode() && S.game.pl.lid === lid) enterJam();
  myPls = myPls.filter(p => p.lid !== lid); savePls();
}
const mergeTracks = (old, ids) => {
  const m = new Map(old.map(t => [t.id, t]));
  return [...new Set(ids)].filter(id => YT_ID.test(id)).slice(0, 200).map(id => m.get(id) || { id, title: '', v: {} });
};
// The video ids of a YouTube playlist, read with a hidden muted player (no API key needed). [] if it can't be read.
function fetchPlaylistIds(lid) {
  return new Promise(resolve => {
    if (!window.YT || !YT.Player) { resolve([]); return; }
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:-10000px;top:0;width:320px;height:180px;pointer-events:none;';
    const el = document.createElement('div'); box.append(el); document.body.append(box);
    let done = false, pl = null, timer = 0, tries = 0;
    const read = () => { try { const ids = pl && pl.getPlaylist && pl.getPlaylist(); return Array.isArray(ids) ? ids : []; } catch (e) { return []; } };
    const finish = ids => {
      if (done) return;
      done = true; clearInterval(timer);
      try { if (pl && pl.destroy) pl.destroy(); } catch (e) { /* already gone */ }
      box.remove(); resolve(ids || []);
    };
    pl = new YT.Player(el, {
      width: 320, height: 180, host: 'https://www.youtube-nocookie.com',
      playerVars: { listType: 'playlist', list: lid, autoplay: 0, controls: 0, mute: 1 },
      events: {
        onReady: () => {
          // the list arrives a moment after onReady (don't call cuePlaylist: it resets it to empty)
          try { pl.mute(); } catch (e) { /* ignore */ }
          timer = setInterval(() => { const ids = read(); if (ids.length) finish(ids); else if (++tries > 40) finish([]); }, 300);
        },
        onError: () => setTimeout(() => finish(read()), 1500),
      },
    });
    setTimeout(() => finish(read()), 15000);
  });
}
// The playlist's own name on YouTube (oEmbed), used when the host leaves the name empty
async function fetchPlaylistTitle(lid) {
  try {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 3500);
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/playlist?list=' + lid)}`, { signal: ctl.signal });
    clearTimeout(timer);
    if (!r.ok) return '';
    const j = await r.json();
    return typeof j.title === 'string' ? j.title : '';
  } catch (e) { return ''; }
}
// Titles for songs that don't have one yet (oEmbed, 4 at a time); the queue updates as they come in
let titleJob = 0;
async function fillTitles(lid) {
  const job = ++titleJob, p = plById(lid);
  if (!p) return;
  const todo = p.tracks.filter(t => !t.title);
  for (let i = 0; i < todo.length; i += 4) {
    if (job !== titleJob) return;
    const part = todo.slice(i, i + 4), got = await Promise.all(part.map(t => fetchTitle(t.id)));
    part.forEach((t, n) => { if (got[n]) t.title = got[n].slice(0, 150); });
    if (i % 24 === 20 || i + 4 >= todo.length) { savePls(); applyPlTitles(p); }
  }
}
function applyPlTitles(p) {
  if (!plMode() || !S.game.pl || S.game.pl.lid !== p.lid) return;
  const m = new Map(p.tracks.map(t => [t.id, t.title]));
  let changed = false;
  S.game.queue.forEach(q => { if (!q.title && m.get(q.id)) { q.title = m.get(q.id); changed = true; } });
  if (changed) hostCommit(false);
}
// Opening a saved playlist reloads it from YouTube in the background (the host may have edited it there)
async function refreshPl(lid) {
  const ids = await fetchPlaylistIds(lid), p = plById(lid);
  if (!p || !ids.length) { if (p) fillTitles(lid); return; }
  const same = ids.length === p.tracks.length && ids.every((id, i) => p.tracks[i].id === id);
  if (!same) {
    if (plMode() && S.game.pl.lid === lid) rememberPl();
    p.tracks = mergeTracks(p.tracks, ids); savePls();
    if (plMode() && S.game.pl.lid === lid) {
      const g = S.game, it = curItem();
      g.queue = plQueue(p, it && it.id);
      const keep = it && g.queue.find(t => t.id === it.id);
      if (keep) g.cur = keep.k; else { g.cur = g.queue[0] ? g.queue[0].k : null; setTimeline(0); }
      hostCommit(!keep);
    }
  }
  fillTitles(lid);
}
async function addPlaylist(link, name) {
  const lid = parsePlaylistLink(link);
  if (!lid) { menuMsg('That isn\'t a YouTube playlist link (it should contain "list=").', true); return; }
  if (!window.YT || !YT.Player) { menuMsg('YouTube is still loading. Try again in a moment.', true); return; }
  if (!plById(lid) && myPls.length >= 30) { menuMsg('You have 30 playlists. Remove one first.', true); return; }
  menuMsg('Loading the playlist from YouTube…');
  $('#plAdd').disabled = true;
  const ids = await fetchPlaylistIds(lid);
  if ($('#plAdd')) $('#plAdd').disabled = false;
  if (!ids.length) { menuMsg('Couldn\'t load it. Make sure the playlist is Public or Unlisted (YouTube hides private ones).', true); return; }
  const old = plById(lid);
  const title = (name.trim() || (old && old.name) || (await fetchPlaylistTitle(lid)) || `Playlist ${myPls.length + 1}`).slice(0, 60);
  if (old) { old.tracks = mergeTracks(old.tracks, ids); old.name = title; }
  else myPls.push({ lid, name: title, tracks: mergeTracks([], ids), shuffle: false, cur: null, pos: 0 });
  savePls();
  closeMenu();
  enterPlaylist(lid, { resume: false });
  status(`Playlist "${title}" is on: ${Math.min(ids.length, 200)} songs.`, false, 6000);
  fillTitles(lid);
}

let yt = null, ytReady = false, loadedId = null, lastCmd = 0, lastSeek = 0, notPlayingSince = 0, titleAsked = null;
// loadAt: when the current song was handed to YouTube (a loading song must be left alone: re-seeking restarts the load)
// driftGap: wait between catch-up jumps; it grows when jumps keep stalling (slow connection), back to 4 s otherwise
let loadAt = 0, driftGap = 4000, bufGap = 6000;
// ---- Catching up on a slow connection ----
// Jumping to the room's time lands where nothing is downloaded yet: the player loads again, is behind again when it
// plays, jumps again... and on a slow line never plays at all. So:
//  - a little behind (1-10 s): play a bit faster (1.25x / 1.5x) until caught up: no jump, nothing downloaded twice;
//  - far behind: jump AHEAD of the room by the time this player needs to restart after a jump (seekCost, measured on
//    every jump), so it lands in sync once it has loaded;
//  - stuck loading: re-kick it where it is, not further on.
let ytRate = 1, seekCost = 1.5, seekT0 = 0, catchAt = 0;
const seekLead = () => Math.min(8, Math.max(0.5, seekCost * 1.1));
function setRate(r) {   // the closest speed YouTube offers at or under r; false = it can't go faster
  let rates = [1];
  try { rates = (yt.getAvailablePlaybackRates && yt.getAvailablePlaybackRates()) || [1]; } catch {}
  const pick = Math.max(1, ...rates.filter(x => x <= r));
  if (pick !== ytRate) { ytRate = pick; try { yt.setPlaybackRate(pick); } catch {} }
  return pick > 1 || r === 1;
}
function catchSeek(now) {   // jump ahead of the room by this player's restart time
  lastSeek = now; seekT0 = now; catchAt = now; setRate(1);
  const to = expected() + seekLead();
  cmd(() => { yt.seekTo(to, true); yt.playVideo(); });
}
const YS = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };

window.onYouTubeIframeAPIReady = () => {
  yt = new YT.Player('ytFrame', {
    width: '100%', height: '100%',
    host: 'https://www.youtube-nocookie.com',
    playerVars: { playsinline: 1, rel: 0, controls: 0, iv_load_policy: 3, disablekb: 1, fs: 0 },
    events: {
      onReady: () => { ytReady = true; fitSig = ''; fitYt(); applyVolume(); syncPlayer(); },
      onStateChange: onYtState,
      onError: onYtError,
    },
  });
};
(() => {
  const sc = document.createElement('script');
  sc.src = 'https://www.youtube.com/iframe_api';
  sc.onerror = () => note('YouTube could not be loaded. Check your connection and reopen the app.', true);
  document.head.appendChild(sc);
})();

// No YouTube branding (same method as the desktop Geo Player): the iframe is much taller than the visible box and
// shifted up, so the 16:9 picture fills the box while YouTube's title bar, logo, "More videos" and link buttons sit
// above and below it, outside the clipped area. Taps on the picture still reach YouTube (needed for the sound tap).
// Video shape. YouTube fits the picture to the iframe's WIDTH (our iframe is extra tall to hide its title bar), so a
// video narrower than the box (4:3, square album art, Shorts) would fill the width and get cropped = zoomed in.
// The box itself takes the video's shape (setShape); when it still can't (big video keeps a minimum width for the
// controls bar), a centred column exactly as wide as the picture (--sl / --sw), the sides = its thumbnail blurred (.narrow).
// The shape comes from the video's "original aspect ratio" thumbnail (i.ytimg.com/vi/ID/oar2.jpg): it has the video's
// real size (a Short = 1080x1920, a square video = 1:1). NOT oEmbed: it says 16:9 for every video, Shorts included.
// Asked by each copy for the song it plays; Shorts = 9:16 until it answers. A missing one = YouTube's 120x90 grey
// placeholder, ignored (unknown = 16:9).
const arCache = {};   // video id -> width / height (0 = asking or unknown)
const arOf = item => (item ? arCache[item.id] || (item.sh ? 9 / 16 : 0) : 0);
function askShape(id) {
  if (id in arCache) return;
  arCache[id] = 0;
  const img = new Image();
  img.onload = () => {
    const w = img.naturalWidth, h = img.naturalHeight;
    if (w > 0 && h > 0 && !(w === 120 && h === 90)) { arCache[id] = w / h; render(); }
  };
  img.src = `https://i.ytimg.com/vi/${id}/oar2.jpg`;
}
// The video box takes the video's own shape (--ar, used by style.css): 16:9, Shorts 9:16, square album art 1:1...
// Kept between 9:16 and 2.4:1 so an odd video can't break the layout; TV and "nothing playing" = 16:9.
function setShape(item) {
  const a = S.game.tv ? 0 : arOf(item), ar = a ? Math.min(2.4, Math.max(9 / 16, a)) : 16 / 9;
  document.documentElement.style.setProperty('--ar', ar.toFixed(4));
}
let fitSig = '';
function fitYt() {
  const box = $('#video'), f = $('#ytFrame');
  if (!f || f.tagName !== 'IFRAME') return;
  const W = box.clientWidth, H = box.clientHeight, ar = arOf(curItem());
  const pad = ccOpen ? 0 : H + 160;   // subtitles showing: the whole frame (YouTube draws them at its bottom)
  // narrower than the box by more than a few %: a column of the picture's own shape in the middle
  const w = ar && H * ar < W * 0.97 ? Math.round(H * ar) : W, left = Math.round((W - w) / 2);
  const sig = [W, H, w, pad].join();
  if (sig === fitSig) return;
  fitSig = sig;
  box.classList.toggle('narrow', w < W);
  box.style.setProperty('--sl', left + 'px'); box.style.setProperty('--sw', w + 'px');
  Object.assign(f.style, { left: left + 'px', right: 'auto', bottom: 'auto', top: -pad + 'px', width: w + 'px', height: H + 2 * pad + 'px' });
}
new ResizeObserver(fitYt).observe(document.querySelector('#video'));

const ytState = () => (ytReady && yt.getPlayerState ? yt.getPlayerState() : YS.UNSTARTED);
function cmd(fn) { lastCmd = performance.now(); fn(); }

// jumped = the shared timeline just moved on purpose (a seek): apply it now, skipping the anti-jitter wait.
function syncPlayer(jumped = false) {
  if (!ytReady) return;
  // TV mode: YouTube stays quiet (the music is paused for everyone and the TV picture covers it)
  if (S.game.tv) { const s = ytState(); if (s === YS.PLAYING || s === YS.BUFFERING) cmd(() => yt.pauseVideo()); return; }
  const item = curItem();
  const playing = S.game.playing && !hostGone();
  if (!item) {
    if (loadedId) { loadedId = null; cmd(() => yt.stopVideo()); }
    // safety net: nothing is queued, so YouTube must not play (a leftover video started some other way)
    else if (ytState() === YS.PLAYING || ytState() === YS.BUFFERING) cmd(() => yt.stopVideo());
    return;
  }
  if (item.id !== loadedId) {
    loadedId = item.id; loadAt = performance.now(); driftGap = 4000; bufGap = 6000;
    if (iCanControl()) setTimeout(() => { const it = curItem(); if (it && it.id === item.id) getPreviews(it.id); }, 3000);   // timeline previews
    // joining mid-song: start a little ahead, where the room will be once this player has loaded (songs from the
    // start stay at 0:00)
    const mid = playing && expected() > 3;
    const opts = { videoId: item.id, startSeconds: Math.max(0, expected() + (mid ? seekLead() : 0)) };
    if (mid) seekT0 = performance.now();
    ytRate = 0;   // (the next setRate applies: back to normal speed for the new song)
    cmd(() => (playing ? yt.loadVideoById(opts) : yt.cueVideoById(opts)));
    return;
  }
  const st = ytState(), now = performance.now();
  if (playing) {
    if (jumped && (st === YS.PLAYING || st === YS.BUFFERING || st === YS.PAUSED)) {
      lastSeek = now; setRate(1); cmd(() => yt.seekTo(expected(), true));
    } else if (st === YS.PLAYING && S.game.hold != null && S.game.hold === item.k) {
      // the room waits for everyone to start this song: no catching up now (a song restarted while it was playing
      // goes back to its start first)
      if (yt.getCurrentTime() > 4) { if (now - lastSeek > 1500) { lastSeek = now; cmd(() => yt.seekTo(expected(), true)); } }
      else heldStarted(item.k);
    } else if (st === YS.PLAYING) {
      const diff = expected() - yt.getCurrentTime();   // > 0 = behind the room
      // ahead: back is already downloaded, a jump is cheap (right after a jump ahead that loaded faster than expected:
      // fix it at once, from 1 s ahead)
      const fixAhead = now - catchAt < 15000 && now - lastSeek > 1500 && diff < -1;
      if (fixAhead || (diff < -2 && now - lastSeek > driftGap)) {
        lastSeek = now; setRate(1); cmd(() => yt.seekTo(expected(), true));
      } else if (diff > 1 && diff <= 10 && setRate(diff > 2 ? 1.5 : 1.25)) {
        // a little behind: catching up by playing faster (see above)
      } else if (diff > 2 && now - lastSeek > driftGap) {
        // far behind (or no faster speed): jump ahead. Jumping again soon after = this connection can't keep up:
        // wait longer each time (max 30 s), or every jump restarts the download and the video never plays
        driftGap = now - lastSeek < 20000 ? Math.min(driftGap * 2, 30000) : 4000;
        catchSeek(now);
      } else if (diff < 0.3) setRate(1);
    } else if (st !== YS.BUFFERING && st !== YS.ENDED && now - lastCmd > 1500 && (st !== YS.UNSTARTED || now - loadAt > 4000)) {
      // stopped while the room plays (a new song stays UNSTARTED while it loads: don't kick it during its first 4 s)
      const diff = expected() - (st === YS.UNSTARTED ? 0 : yt.getCurrentTime());
      if (diff > 2) catchSeek(now);
      else cmd(() => { if (diff < -2) yt.seekTo(expected(), true); yt.playVideo(); });
    }
  } else {
    if (ytRate > 1) setRate(1);
    if (st === YS.PLAYING || st === YS.BUFFERING) cmd(() => yt.pauseVideo());
    // seekTo on a cued/unstarted video would start it, so only adjust a paused one
    else if (st === YS.PAUSED && Math.abs(yt.getCurrentTime() - expected()) > 1.5) cmd(() => yt.seekTo(expected(), true));
  }
}

// YouTube's own subtitles, drawn by YouTube's player: the personal CC button (ccOn, shared with TV mode in tv.js).
// Off = unloaded (YouTube may switch them on by itself: the viewer's YouTube setting or the video's default).
// On = fitYt() stops cropping the frame (subtitles sit at the bottom of YouTube's frame, which the crop hides), and
// we pick a track: this browser's language, else English, else the first one (the uploader's or automatic).
const ccWanted = () => typeof ccOn !== 'undefined' && ccOn && !S.game.tv;
// ccOpen: the frame is uncropped right now. Only after 4 s of playing: YouTube shows its title bar when a video
// starts / resumes and while it's paused, and hides it by itself a few seconds into playback. Until then the frame
// stays cropped (no branding) and a "Subtitles on" note sits where the subtitles will appear (#ccNote).
// The note only right after someone turns CC on (ccNoteArm, set by the CC button in tv.js), until their subtitles
// first appear: not after pauses, skips or seeks (the subtitles just come back by themselves).
let ccOpen = false, ytPlayingAt = 0, ccNoteArm = false;
const CC_DELAY = 4000;
let ytCcFor = '', ccTries = 0;
function ytCaptions(force) {
  if (!ytReady || !yt.loadModule) return;
  const on = ccWanted(), item = curItem(), sig = (item ? item.k : '') + '|' + on;
  if (sig === ytCcFor && !force) return;
  ytCcFor = sig; ccTries = 0;
  try {
    if (on) { yt.loadModule('captions'); pickCcTrack(); }
    else { yt.unloadModule('captions'); yt.unloadModule('cc'); }
  } catch (e) {}
  fitSig = ''; fitYt();
}
// the track list arrives a moment after the module loads: try a few times
function pickCcTrack() {
  if (!ccWanted() || !ytReady || !yt.getOption) return;
  let list = [];
  try { list = yt.getOption('captions', 'tracklist') || []; } catch (e) { list = []; }
  if (!list.length) { if (++ccTries < 8) setTimeout(pickCcTrack, 700); return; }
  const want = (navigator.language || 'en').slice(0, 2).toLowerCase();
  const code = t => String(t.languageCode || '').slice(0, 2).toLowerCase();
  const pick = list.find(t => code(t) === want && !t.kind) || list.find(t => code(t) === want)
    || list.find(t => code(t) === 'en' && !t.kind) || list.find(t => code(t) === 'en') || list[0];
  try { yt.setOption('captions', 'track', { languageCode: pick.languageCode }); yt.setOption('captions', 'fontSize', 0); } catch (e) {}
}
// Clear the queue: a second click within 3 s confirms (no confirm() in Free4Talk's sandbox)
let clearArmed = 0;
$('#clearBtn').addEventListener('click', () => {
  const b = $('#clearBtn');
  if (Date.now() - clearArmed > 3000) {
    clearArmed = Date.now(); b.textContent = 'Click again to clear'; b.classList.add('armed');
    setTimeout(() => { if (Date.now() - clearArmed >= 3000) { b.textContent = 'Clear queue'; b.classList.remove('armed'); } }, 3050);
    return;
  }
  clearArmed = 0; b.textContent = 'Clear queue'; b.classList.remove('armed');
  act({ type: 'CLEAR' });
});
function onYtState(e) {
  const st = e.data, item = curItem();
  // The click that unlocks sound lands on YouTube's video, which toggles it (pauses a muted one, starts a stopped one):
  // turn the sound on and carry on playing.
  const prev = prevSt; prevSt = st;
  const fromClick = performance.now() - lastCmd > 800;
  if (S.game.playing && fromClick && ((st === YS.PAUSED && soundLocked) ||
      (st === YS.PLAYING && !joined && !soundLocked && (prev === YS.UNSTARTED || prev === YS.CUED || prev === YS.PAUSED)))) {
    markJoined();
    return;
  }
  if (S.game.playing && st === YS.PAUSED && performance.now() - joinedAt < 1500) { cmd(() => yt.playVideo()); return; }
  // A tap on the video itself (the big ▶ on a song that was only loaded, never started) starts the music for everyone.
  // YouTube reports BUFFERING first: act on it right away, or the next sync sees "paused for everyone" and pauses it
  // again, and the tap is lost (the timeline ▶ always worked, the big one only sometimes).
  if ((st === YS.PLAYING || st === YS.BUFFERING) && !S.game.playing && !hostGone() && !S.game.tv
      && performance.now() - lastCmd > 1000 && iCanControl()) act({ type: 'PLAY' });
  if (st === YS.PLAYING && seekT0) {   // how long this player takes to play again after a jump (for seekLead)
    const c = (performance.now() - seekT0) / 1000; seekT0 = 0;
    if (c < 20) seekCost = seekCost * 0.5 + c * 0.5;
  }
  if (st === YS.PLAYING) {
    if (item && S.game.hold != null && S.game.hold === item.k && yt.getCurrentTime() < 4) heldStarted(item.k);
    ytCaptions();
    if (isOwner() && item && !item.title && titleAsked !== item.k) {
      const t = (yt.getVideoData && yt.getVideoData().title) || '';
      titleAsked = item.k;
      if (t) act({ type: 'TITLE', k: item.k, title: t });
    }
  }
  if (st === YS.ENDED && item) act({ type: 'ENDED', k: item.k });
  render();
}

function onYtError(e) {
  const item = curItem();
  if (!item) return;                         // the empty player (no song yet) also reports an error: ignore it
  const blocked = e.data === 101 || e.data === 150;
  status(blocked ? 'This video\'s owner doesn\'t allow it to play outside YouTube. Skipping…' : 'This YouTube video can\'t be played. Skipping…', true);
  if (item && isOwner()) setTimeout(() => act({ type: 'ENDED', k: item.k, bad: true }), 1500);
}

// ---- local volume -----------------------------------------------------------
const VOL_KEY = 'geoPlayerF4T.vol', MUTE_KEY = 'geoPlayerF4T.muted';
const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
                set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
let volume = Number(store.get(VOL_KEY) ?? 80), muted = store.get(MUTE_KEY) === '1';
if (!Number.isFinite(volume)) volume = 80;

// ---- remembered DJs (host's browser only, like the playlist) ----------------------------------------------
// The host's DJ picks come back when the host reopens the player: until midnight by default, or for good with
// "Keep DJs for good" (settings ⚙). Two ways to recognise a DJ again:
// - participant ids (same room, while the person stays): DJ_KEY
// - a DJ PASS: when the host makes someone DJ, the host's browser sends them a random secret (DJ_PASS), which their
//   browser keeps (MY_PASS_KEY). When they come back (new id, another day), their browser sends its passes
//   (DJ_PASSES) and the host's browser, which keeps the passes it gave (PASS_KEY), makes them DJ again.
//   A pass means something only to the host's browser that made it: no other host knows it. Random, no personal data.
const DJ_KEY = 'geoPlayerF4T.djs', DJ_KEEP_KEY = 'geoPlayerF4T.keepDjs';
const PASS_KEY = 'geoPlayerF4T.djPassesGiven', MY_PASS_KEY = 'geoPlayerF4T.djPasses';
const passById = {};   // host: participant id -> that DJ's pass (this session)
const readJson = (k, d) => { try { const v = JSON.parse(store.get(k) || 'null'); return v && typeof v === 'object' ? v : d; } catch (e) { return d; } };
function givenPasses() {   // host: { pass: day given }, only the still valid ones
  const all = readJson(PASS_KEY, {}), out = {};
  for (const [p, day] of Object.entries(all)) if (/^[0-9a-f]{32}$/.test(p) && (keepDjs() || day === today())) out[p] = day;
  return out;
}
function givePass(id) {
  if (!myPlayer) return;
  const b = new Uint8Array(16); crypto.getRandomValues(b);
  const pass = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  const all = givenPasses(); all[pass] = today();
  store.set(PASS_KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-100))));
  passById[id] = pass;
  sendTo(id, { type: 'DJ_PASS', pass });
}
function dropPass(id) {
  const pass = passById[id]; if (!pass) return;
  delete passById[id];
  const all = givenPasses(); delete all[pass]; store.set(PASS_KEY, JSON.stringify(all));
}
// host: someone showed their passes; one of ours = DJ again (unless a playlist is on: DJs are kept, just paused)
function checkPasses(from, passes) {
  if (!myPlayer || !Array.isArray(passes) || from === S.me.id) return;
  const all = givenPasses(), mine = passes.find(p => typeof p === 'string' && all[p]);
  if (!mine) return;
  passById[from] = mine;
  if (!djs().includes(from)) { S.game.djs = [...djs(), from]; saveDjs(); broadcastState(); render(); }
}
const myPasses = () => { const a = readJson(MY_PASS_KEY, []); return Array.isArray(a) ? a.filter(p => typeof p === 'string').slice(-20) : []; };
const sendPasses = () => { const p = myPasses(); if (p.length && ownerId()) sendTo(ownerId(), { type: 'DJ_PASSES', passes: p }); };
const today = () => new Date().toLocaleDateString('en-CA');   // YYYY-MM-DD, local time
const keepDjs = () => store.get(DJ_KEEP_KEY) === '1';
function saveDjs() {
  if (!myPlayer) return;
  store.set(DJ_KEY, JSON.stringify({ day: today(), ids: djs().slice(-50) }));
}
function loadDjs() {
  try {
    const d = JSON.parse(store.get(DJ_KEY) || 'null');
    if (!d || !Array.isArray(d.ids) || !(keepDjs() || d.day === today())) return [];
    return d.ids.filter(id => typeof id === 'string' && id && id !== S.me.id).slice(-50);
  } catch (e) { return []; }
}

// ---- saved queue: every copy keeps the last queue it saw, so the host gets it back after closing the app ----
// Each person's OWN playlist: saved only while this browser is the HOST (owner), so a playlist you only watched or DJ'd
// in someone else's player never replaces yours. Songs DJs add to your player are part of yours.
// New key (2026-12-19): the old 'geoPlayerF4T.queue' also saved other people's playlists, so it's dropped.
const SAVE_KEY = 'geoPlayerF4T.myPlaylist';
try { localStorage.removeItem('geoPlayerF4T.queue'); } catch (e) { /* storage blocked */ }
let myPlayer = false;   // true when this browser was the host when the player opened
function saveQueue() {
  const g = S.game;
  // only a player this browser opened as host (not one it took over when the host left); an empty queue is saved too
  if (!S.ready || !myPlayer || !isOwner()) return;
  if (plMode()) {                            // playlist: keep its place and likes; the Jam Session waits aside
    rememberPl();
    if (jamStash) store.set(SAVE_KEY, JSON.stringify({ queue: jamStash.queue, cur: jamStash.cur, seq: jamStash.seq, pos: jamStash.pos }));
    return;
  }
  store.set(SAVE_KEY, JSON.stringify({ queue: g.queue, cur: g.cur, seq: g.seq, pos: expected() }));
}
// votes on a song: { participantId: 1 | -1 }, saved with the queue so they are still there next time
function cleanVotes(v) {
  const out = {};
  if (v && typeof v === 'object') Object.entries(v).slice(0, 100).forEach(([id, n]) => { if (n === 1 || n === -1) out[String(id).slice(0, 80)] = n; });
  return out;
}
function loadQueue() {
  try {
    const d = JSON.parse(store.get(SAVE_KEY) || 'null');
    if (!d || !Array.isArray(d.queue)) return null;
    const queue = d.queue.filter(t => t && Number.isInteger(t.k) && YT_ID.test(t.id)).slice(0, 200)
      .map(t => ({ k: t.k, id: t.id, title: typeof t.title === 'string' ? t.title.slice(0, 150) : '', v: cleanVotes(t.v),
                    ...(typeof t.by === 'string' ? { by: t.by.slice(0, 80) } : {}), ...(t.sh ? { sh: 1 } : {}), ...(t.sk ? { sk: 1 } : {}) }));
    if (!queue.length) return null;
    const cur = queue.some(t => t.k === d.cur) ? d.cur : queue[0].k;
    const seq = Math.max(Number(d.seq) || 0, ...queue.map(t => t.k + 1));
    return { queue, cur, seq, pos: Math.max(0, Number(d.pos) || 0) };
  } catch (e) { return null; }
}
setInterval(() => { if (S.game.playing) saveQueue(); }, 5000);   // keep the saved second fresh
function applyVolume() {
  if (typeof tvApplyVolume === 'function') tvApplyVolume();   // TV mode's own player (tv.js)
  $('#volBar').value = volume;
  paintRange($('#volBar'), volume);
  $('#muteBtn').innerHTML = muted || volume === 0 ? ICONS.mute : ICONS.vol;
  if (!ytReady) return;
  yt.setVolume(volume);
  // Free4Talk rule: no sound while the app is minimized.
  if (muted || volume === 0 || S.displayMode === 'MINIMIZED' || soundLocked) yt.mute(); else yt.unMute();
}
// Phones (no hover, or a very narrow window): 1st tap on the sound button opens a vertical slider above it, a 2nd tap
// (while it's open) mutes / unmutes; it closes 2 s after the last change, or on a tap elsewhere.
const volTouch = matchMedia('(hover: none), (max-width: 420px)');
let volTimer = 0;
const volOpen = () => document.body.classList.contains('vol-open');
function volClose() { clearTimeout(volTimer); document.body.classList.remove('vol-open'); }
function volLater(ms = 2000) { clearTimeout(volTimer); volTimer = setTimeout(volClose, ms); }
function syncVolMode() { document.body.classList.toggle('vol-touch', volTouch.matches); if (!volTouch.matches) volClose(); }
volTouch.addEventListener('change', syncVolMode);
syncVolMode();
document.addEventListener('pointerdown', e => { if (volOpen() && !e.target.closest('.controls .left')) volClose(); });
$('#volBar').addEventListener('pointerdown', () => clearTimeout(volTimer));   // never closes under the finger
['pointerup', 'pointercancel'].forEach(ev => $('#volBar').addEventListener(ev, () => { if (volOpen()) volLater(); }));
$('#volBar').addEventListener('input', e => {
  volume = Number(e.target.value); muted = false;
  store.set(VOL_KEY, volume); store.set(MUTE_KEY, '0');
  applyVolume();
  if (volOpen()) volLater();
});
$('#muteBtn').addEventListener('click', () => {
  if (volTouch.matches && !volOpen()) { document.body.classList.add('vol-open'); volLater(3000); return; }
  if (volOpen()) volLater();
  muted = !muted;
  if (!muted && volume === 0) volume = 60;
  store.set(MUTE_KEY, muted ? '1' : '0'); store.set(VOL_KEY, volume);
  applyVolume();
});

// ↑ / ↓ = your own volume, 5 at a time (everyone, TV mode too); a small "Volume 65%" readout shows over the video
let volToastTimer = 0;
addEventListener('keydown', e => {
  if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;   // typing, search results, sliders
  if (!$('#modeMenu').hidden || !$('#setMenu').hidden) return;                            // open menus
  e.preventDefault();
  const from = muted ? 0 : volume;
  volume = Math.max(0, Math.min(100, Math.round((from + (e.key === 'ArrowUp' ? 5 : -5)) / 5) * 5));
  muted = false;
  store.set(VOL_KEY, volume); store.set(MUTE_KEY, '0');
  applyVolume();
  const v = $('#volToast');
  v.innerHTML = (volume === 0 ? ICONS.mute : ICONS.vol) + `<span>${volume}%</span><i style="--v:${volume}%"></i>`;
  v.hidden = false; v.classList.remove('gone');
  clearTimeout(volToastTimer);
  volToastTimer = setTimeout(() => { v.classList.add('gone'); volToastTimer = setTimeout(() => { v.hidden = true; }, 300); }, 1100);
});

// ---- UI actions -------------------------------------------------------------
function parseYt(text) {
  const s = text.trim();
  if (YT_ID.test(s)) return s;
  const m = s.match(/(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}
async function fetchTitle(id) {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3500);
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`, { signal: ctl.signal });
    clearTimeout(timer);
    if (!r.ok) return '';
    const j = await r.json();
    return typeof j.title === 'string' ? j.title : '';
  } catch (e) { return ''; }
}
// a link adds (or suggests) the video; words search YouTube
async function addFromInput() {
  const input = $('#urlInput');
  const text = input.value;
  if (!text.trim()) { input.focus(); status('Type a song or artist, or paste a YouTube link.'); return; }
  const id = parseYt(text);
  if (!id) {
    if (/[?&]list=/.test(text)) { status('Playlist links aren\'t supported. Paste one video link.', true); return; }
    if (/^\s*(https?:\/\/|www\.)/i.test(text)) { status('That doesn\'t look like a YouTube video link.', true); return; }
    runSearch(text);
    return;
  }
  // a Shorts link: shown vertical (9:16) with the Shorts icon
  addVideo(id, { sh: /youtube\.com\/shorts\//i.test(text) });
}
async function addVideo(id, { sh = false, title: knownTitle = '' } = {}) {
  const input = $('#urlInput');
  const suggest = !iCanControl();
  if (S.game.queue.some(t => t.id === id) || suggs().some(t => t.id === id)) {
    status(suggest ? 'That song is already in the queue or suggested.' : 'That song is already in the queue (or suggested: add it from Suggestions).', true);
    return;
  }
  if (suggest && suggs().some(t => t.by === S.me.id)) { status('You already have a song waiting. When the host or a DJ picks it (or you remove it with ✕), you can suggest another.', true); return; }
  const typed = input.value;
  input.value = '';
  syncUrlClear();
  closeSearch();
  $('#addBtn').disabled = true;
  status(suggest ? 'Suggesting…' : 'Adding…');
  // can it play here? (refused before it reaches the queue, instead of failing and being skipped for everyone)
  const [title, ok] = await Promise.all([knownTitle || fetchTitle(id), YTD.playable(id)]);
  if (ok && !ok.ok) {
    $('#addBtn').disabled = false;
    if (!input.value) { input.value = typed; syncUrlClear(); }
    status('Not added: ' + ok.why, true);
    return;
  }
  act({ type: suggest ? 'SUGGEST' : 'ADD', id, title, ...(sh ? { sh: true } : {}) });
  status(suggest ? 'Suggested! The host or a DJ can add it to the queue.' : '');
  render();
}
$('#addBtn').addEventListener('click', addFromInput);
$('#urlInput').addEventListener('keydown', e => {
  if (searchKeys(e)) return;
  if (e.key === 'Enter') { e.preventDefault(); addFromInput(); }
});
// ✕ in the link box: shown only when there's text; clears it (and any "wrong link" message) and keeps the cursor there
const syncUrlClear = () => { $('#urlClear').hidden = !$('#urlInput').value || $('#urlInput').disabled; syncGo(); };
$('#urlInput').addEventListener('input', syncUrlClear);
$('#urlClear').addEventListener('click', () => { $('#urlInput').value = ''; status(''); syncUrlClear(); closeSearch(); $('#urlInput').focus(); });

$('#playBtn').addEventListener('click', () => act({ type: S.game.playing ? 'PAUSE' : 'PLAY' }));
$('#ytShield').addEventListener('click', () => { if (iCanControl()) act({ type: S.game.playing ? 'PAUSE' : 'PLAY' }); });
$('#prevBtn').addEventListener('click', () => act({ type: 'PREV' }));
$('#nextBtn').addEventListener('click', () => act({ type: 'NEXT' }));

let seeking = false;
const seekBar = $('#seekBar');
const duration = () => (ytReady && yt.getDuration ? yt.getDuration() || 0 : 0);
seekBar.addEventListener('input', () => {
  seeking = true;
  const p = seekBar.value / 1000;
  paintRange(seekBar, p * 100);
  $('#cur').textContent = fmt(p * duration());
});
// Hovering the timeline shows the time at the mouse (e.g. 2:13), so you know where a click will jump
const seekTip = $('#seekTip');
// ...plus a little picture of that moment, like on YouTube (only for people who can seek: host / DJs).
// YouTube's player doesn't give these out; the free Piped servers (the ones search uses) list YouTube's preview
// sprite sheets per video: one fetch per song, in the background. No server answering = just the time, as before.
seekTip.innerHTML = '<span class="sp-pic"></span><span class="sp-t"></span>';
const seekPic = seekTip.firstChild, seekTime = seekTip.lastChild;
const prevCache = {};   // video id -> 'loading' | null (none) | { fw, fh, x, y, n, ms, urls }
async function getPreviews(id) {
  if (!id || id in prevCache) return;
  prevCache[id] = 'loading';
  const last = store.get(SEARCH_KEY);
  const hosts = SEARCH_HOSTS.filter(h => h[0] === 'piped').sort((a, b) => (b[1] === last) - (a[1] === last));
  for (const [, base] of hosts) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(`${base}/streams/${id}`, { signal: ctl.signal });
      if (!r.ok) continue;
      const j = await r.json();
      const lv = (Array.isArray(j.previewFrames) ? j.previewFrames : []).filter(p => p && Array.isArray(p.urls) && p.urls.length
        && p.frameWidth > 0 && p.frameWidth <= 200 && p.durationPerFrame > 0 && p.framesPerPageX > 0 && p.framesPerPageY > 0);
      if (!j.title && !lv.length) continue;          // an error page: try the next server
      const p = lv.sort((a, b) => b.frameWidth - a.frameWidth)[0];
      if (!p) { prevCache[id] = null; return; }     // the server answered: this video just has no previews
      // straight from YouTube's image server (the Piped picture proxies are slower and often down)
      const urls = p.urls.map(u => { try { const o = new URL(u); return o.pathname.startsWith('/sb/') ? 'https://i.ytimg.com' + o.pathname + o.search.replace(/([?&])host=[^&]*&?/, '$1').replace(/[?&]$/, '') : u; } catch (e) { return u; } });
      prevCache[id] = { fw: p.frameWidth, fh: p.frameHeight, x: p.framesPerPageX, y: p.framesPerPageY, n: p.totalCount || 1e9, ms: p.durationPerFrame, urls };
      urls.forEach(u => { new Image().src = u; });   // warm the sheets so hovering shows them at once
      return;
    } catch (e) { /* next server */ } finally { clearTimeout(timer); }
  }
  delete prevCache[id];                              // nobody answered: try again on a later hover
}
function showSeekTip(x) {
  const d = duration();
  if (!d || seekBar.disabled) { seekTip.hidden = true; return; }
  const r = seekBar.getBoundingClientRect(), f = Math.max(0, Math.min(1, (x - r.left - 6) / Math.max(1, r.width - 12)));   // 12px thumb
  const t = f * d, item = curItem(), pv = item && prevCache[item.id];
  seekTime.textContent = fmt(t);
  const pic = pv && typeof pv === 'object';
  if (pic) {
    const per = pv.x * pv.y, i = Math.min(pv.n - 1, Math.floor((t * 1000) / pv.ms)), page = Math.min(pv.urls.length - 1, Math.floor(i / per)), k = i - Math.floor(i / per) * per;
    Object.assign(seekPic.style, { width: pv.fw + 'px', height: pv.fh + 'px', backgroundImage: `url("${pv.urls[page]}")`,
      backgroundSize: `${pv.x * pv.fw}px auto`, backgroundPosition: `${-(k % pv.x) * pv.fw}px ${-Math.floor(k / pv.x) * pv.fh}px` });
  }
  seekTip.classList.toggle('has-pic', pic);
  seekTip.hidden = false;
  // keep the card inside the controls bar (the picture is wider than the time alone)
  const box = seekBar.parentElement.getBoundingClientRect(), half = seekTip.offsetWidth / 2;
  seekTip.style.left = Math.max(half, Math.min(box.width - half, x - box.left)) + 'px';
}
seekBar.addEventListener('pointerenter', () => { const it = curItem(); if (it && iCanControl()) getPreviews(it.id); });
seekBar.addEventListener('pointermove', e => showSeekTip(e.clientX));
seekBar.addEventListener('pointerleave', () => { seekTip.hidden = true; });
seekBar.addEventListener('change', () => {
  seeking = false;
  const d = duration();
  if (d) act({ type: 'SEEK', pos: (seekBar.value / 1000) * d });
});
// Keyboard (host/DJ, while GEO Player has the focus): Space = play/pause, ←/→ = 5 s back/forward for everyone.
// YouTube's own keys stay off (disablekb) so nobody changes the music outside the room's control.
let keySeek = null;   // { pos, at }: quick repeated presses add up from the last target, not the lagging player
addEventListener('keydown', e => {
  if (S.game.tv || e.altKey) return;
  const t = e.target;
  const typing = t && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName) || (t.tagName === 'INPUT' && t.id !== 'seekBar'));
  // Ctrl+Z / Cmd+Z = the Undo button (not while typing: there it undoes the text)
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
    if (typing || !iCanControl() || !undoList().length) return;
    e.preventDefault(); act({ type: 'UNDO' }); return;
  }
  if (e.ctrlKey || e.metaKey) return;
  // typing keeps its keys; the volume slider keeps its arrows; the play button already toggles with Space by itself
  if (typing || (t && (t.id === 'playBtn' || t.id === 'volBar'))) return;
  if (!iCanControl() || !curItem()) return;
  if (e.key === ' ' || e.code === 'Space') {
    e.preventDefault();
    act({ type: S.game.playing ? 'PAUSE' : 'PLAY' });
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const d = duration();
    if (!d) return;
    e.preventDefault();
    const now = performance.now();
    const from = keySeek && now - keySeek.at < 1500 ? keySeek.pos : (ytState() === YS.PLAYING || ytState() === YS.PAUSED ? yt.getCurrentTime() : expected());
    const pos = Math.max(0, Math.min(d - 1, from + (e.key === 'ArrowLeft' ? -5 : 5)));
    keySeek = { pos, at: now };
    act({ type: 'SEEK', pos });
  }
});

// "Playing next" card (big video): the host or a DJ clicks it to play that song now
$('#upNext').addEventListener('click', () => {
  const i = curIndex(), next = i >= 0 ? S.game.queue[nextPlayable(i)] : null;
  if (next && iCanControl()) act({ type: 'PLAY_KEY', k: next.k });
});
$('#list').addEventListener('click', e => {
  const li = e.target.closest('li');
  if (!li) return;
  const k = Number(li.dataset.k);
  if (e.target.closest('.ch-btn')) { openChapters(k); return; }   // everyone can look at the chapters
  if (!iCanControl()) return;
  if (e.target.closest('.del')) act({ type: 'REMOVE', k });
  else if (e.target.closest('.pn')) act({ type: 'MOVE_NEXT', k });
  else if (e.target.closest('.sk')) { const t = S.game.queue.find(x => x.k === k); if (t) act({ type: 'SKIPMARK', k, on: !t.sk }); }
  else if (k !== S.game.cur || !S.game.playing) act({ type: 'PLAY_KEY', k });
});

// ---- Drag to reorder (queue songs here, TV favorites in tv.js) ----------------------------------------------------
// Mouse: hold the button 0.35 s, or just start dragging. Touch: hold 0.35 s (a quick swipe still scrolls the list).
// A line shows where it will land; near the top / bottom edge the list scrolls. Escape cancels. While dragging, the
// list isn't rebuilt (sortingNow). o = { row: selector, can(li), rows(li): the rows it may move among,
// drop(li, before): before = the row it lands in front of, or null = after the last of rows(li) }
function dragSort(ul, o) {
  const HOLD = 350;
  let st = null, eatClick = false;
  const line = document.createElement('div'); line.className = 'drop-line';
  const slot = y => { const rs = st.rows.filter(r => r !== st.li); return rs.find(r => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; }) || null; };
  function place() {
    const dy = st.y - st.y0 + (ul.scrollTop - st.sc0);
    st.li.style.transform = `translateY(${dy}px)`;
    const before = slot(st.y), rs = st.rows.filter(r => r !== st.li), last = rs[rs.length - 1];
    st.before = before;
    if (!last) { line.style.display = 'none'; return; }
    line.style.display = '';
    line.style.top = (before ? before.offsetTop : last.offsetTop + last.offsetHeight) - 1 + 'px';
  }
  function tick() {
    if (!st || !st.on) return;
    const r = ul.getBoundingClientRect(), edge = 30;
    if (st.y < r.top + edge) ul.scrollTop -= Math.ceil((r.top + edge - st.y) / 4);
    else if (st.y > r.bottom - edge) ul.scrollTop += Math.ceil((st.y - r.bottom + edge) / 4);
    place();
    st.raf = requestAnimationFrame(tick);
  }
  function begin() {
    if (!st || st.on || !o.can(st.li)) { st = null; return; }
    st.rows = o.rows(st.li);
    if (st.rows.length < 2) { st = null; return; }
    st.on = true; sortingNow = true; st.sc0 = ul.scrollTop;
    st.li.classList.add('dragging'); ul.classList.add('sorting'); ul.append(line);
    try { st.li.setPointerCapture(st.pid); } catch (e) {}
    if (st.touch) try { navigator.vibrate && navigator.vibrate(12); } catch (e) {}
    hideBy();
    tick();
  }
  function end(drop) {
    if (!st) return;
    clearTimeout(st.timer);
    const s = st; st = null;
    if (!s.on) return;
    cancelAnimationFrame(s.raf);
    s.li.classList.remove('dragging'); s.li.style.transform = ''; ul.classList.remove('sorting'); line.remove();
    sortingNow = false;
    eatClick = true; setTimeout(() => { eatClick = false; }, 0);   // the click that ends a drag doesn't play the row
    if (drop) o.drop(s.li, s.before);
    o.after && o.after();
  }
  ul.addEventListener('pointerdown', e => {
    if (e.button !== 0 || st) return;
    const li = e.target.closest(o.row);
    if (!li || !ul.contains(li) || e.target.closest('button, input, a') || !o.can(li)) return;
    st = { li, pid: e.pointerId, x0: e.clientX, y0: e.clientY, y: e.clientY, touch: e.pointerType === 'touch', on: false };
    st.timer = setTimeout(begin, HOLD);
  });
  addEventListener('pointermove', e => {
    if (!st || e.pointerId !== st.pid) return;
    st.y = e.clientY;
    if (st.on) { place(); return; }
    const far = Math.abs(e.clientY - st.y0) + Math.abs(e.clientX - st.x0);
    if (st.touch) { if (far > 10) end(false); }   // the finger is scrolling
    else if (far > 6) { clearTimeout(st.timer); begin(); }
  });
  addEventListener('pointerup', e => { if (st && e.pointerId === st.pid) end(true); });
  addEventListener('pointercancel', e => { if (st && e.pointerId === st.pid) end(false); });
  addEventListener('keydown', e => { if (st && st.on && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false); } }, true);
  ul.addEventListener('touchmove', e => { if (st && st.on) e.preventDefault(); }, { passive: false });   // no scrolling mid-drag
  ul.addEventListener('contextmenu', e => { if (st) e.preventDefault(); });   // the long press
  ul.addEventListener('click', e => { if (eatClick) { e.stopPropagation(); e.preventDefault(); } }, true);
}
// Queue: whoever controls the music (Jam Session + Trending: host / DJ; own playlists: host). In a playlist the new
// order lasts while it plays (it loops in that order); reopening it starts from YouTube's order again.
dragSort($('#list'), {
  row: 'li',
  can: () => iCanControl() && !S.game.tv && S.game.queue.length > 1,
  rows: () => [...$('#list').children].filter(r => r.matches('li')),
  drop(li, before) {
    const q = S.game.queue, k = Number(li.dataset.k), i = q.findIndex(t => t.k === k);
    const b = before ? q.findIndex(t => t.k === Number(before.dataset.k)) : q.length;
    if (i < 0 || b < 0) return;
    const to = b > i ? b - 1 : b;
    if (to !== i) {
      // move it on screen right away (the owner's STATE follows)
      if (before) $('#list').insertBefore(li, before); else $('#list').append(li);
      [...$('#list').children].forEach((r, n) => { const nm = r.querySelector('.num'); if (nm) nm.textContent = n + 1; });
      act({ type: 'MOVE', k, to });
    }
  },
  after() { render(); setTimeout(() => { if (!sortingNow) { listKey = ''; render(); } }, 1500); },   // (re-check against the room's order)
});

// ---- chapters, views, channel (ytdata.js) ------------------------------------------------------------------------
// Only the host's browser asks YouTube: it marks queue songs that have chapters (t.c = how many) and shares the
// playing song's details as game.info { id, c: [[sec, title]], vw, ci, cn, cu, av }. Others read game.info, and ask
// YouTube themselves only to open the chapters of a song that isn't playing (rare: 1 unit).
function packInfo(id) {
  const v = YTD.stale(id);
  if (!v || v.gone) return null;
  const ch = v.ci ? YTD.channel(v.ci) : null;
  return { id, c: v.c, vw: v.vw, ci: v.ci, cn: (ch && ch.n) || v.cn, cu: ch ? channelLink(v.ci, ch) : (v.ci ? channelLink(v.ci) : ''), av: (ch && ch.av) || '' };
}
let infoSig = '';
function infoTick() {
  const g = S.game;
  if (!isOwner() || !S.ready || g.tv) return;
  const it = curItem();
  YTD.need([...(it ? [it.id] : []), ...g.queue.map(t => t.id).filter(id => !YTD.stale(id))]);
  let changed = false;
  g.queue.forEach(t => {
    const v = YTD.stale(t.id);
    if (!v) return;
    const n = v.c.length;
    if ((t.c || 0) !== n) { if (n) t.c = n; else delete t.c; changed = true; }
  });
  const info = it ? packInfo(it.id) : null, sig = JSON.stringify(info);
  if (sig !== infoSig || (!!info !== !!g.info)) { infoSig = sig; if (info) g.info = info; else delete g.info; changed = true; }
  if (changed) { g.version += 1; broadcastState(); render(); }
}
YTD.onUpdate = () => { infoTick(); render(); };
// the chapters of a queue song: the shared info for the playing one, else this browser's own lookup
function chaptersOf(t) {
  if (!t) return null;
  if (S.game.info && S.game.info.id === t.id) return S.game.info.c || [];
  const v = YTD.stale(t.id);
  if (v) return v.c;
  YTD.need([t.id]);
  return null;   // asking
}
const curChapter = (chs, pos) => { let i = -1; (chs || []).forEach((c, n) => { if (c[0] <= pos + 0.25) i = n; }); return i; };
// position of the playing song, as shown on the timeline
const playPos = () => { const st = ytState(); return st === YS.PLAYING || st === YS.PAUSED ? yt.getCurrentTime() : expected(); };

let chapK = null;   // the queue song whose chapters this person is looking at (personal), null = the queue
function openChapters(k) { chapK = k; chapSig = ''; hideBy(); render(); }
function closeChapters() { chapK = null; chapSig = ''; render(); }
// click on a chapter (host / DJ): the playing song jumps there for everyone; another song starts there
function playChapter(t, sec, title) {
  if (!t || !iCanControl()) return;
  const ch = typeof title === 'string' ? title.slice(0, 90) : undefined;   // shown to everyone: "Skipped to chapter: …"
  if (t.k === S.game.cur) act({ type: 'SEEK', pos: sec, ch });
  else act({ type: 'PLAY_KEY', k: t.k, pos: sec, ch });
}
function chapRows(ul, t, chs, can) {
  ul.textContent = '';
  chs.forEach(([sec, title], n) => {
    const li = document.createElement('li'); li.dataset.n = n; li.dataset.s = sec;
    const tm = document.createElement('span'); tm.className = 'ch-time'; tm.textContent = fmt(sec);
    const nm = document.createElement('span'); nm.className = 'ch-name'; nm.textContent = title;
    li.append(tm, nm);
    if (can) li.title = t.k === S.game.cur ? 'Jump here, for everyone' : 'Play this song from here, for everyone';
    ul.append(li);
  });
  ul.classList.toggle('readonly', !can);
}
let chapSig = '', bigSig = '';
function renderChapters(canAct) {
  const g = S.game;
  // queue column
  let t = chapK !== null ? g.queue.find(x => x.k === chapK) : null;
  if (chapK !== null && !t) chapK = null;
  const view = $('#chapView');
  document.querySelector('.panel-queue').classList.toggle('chap-open', !!t);
  view.hidden = !t;
  if (t) {
    const chs = chaptersOf(t), sig = [t.k, t.id, titleOf(t), canAct, g.cur === t.k, chs ? chs.length : -1].join('|');
    if (sig !== chapSig) {
      chapSig = sig;
      $('#chapTitle').textContent = titleOf(t);
      const img = $('#chapImg'), src = `https://i.ytimg.com/vi/${t.id}/mqdefault.jpg`;
      if (img.getAttribute('src') !== src) img.src = src;
      $('#chapCount').textContent = chs && chs.length ? `${chs.length} chapters` : '';
      const ul = $('#chapList');
      if (!chs) { ul.textContent = ''; $('#chapMsg').textContent = 'Loading chapters…'; }
      else { $('#chapMsg').textContent = chs.length ? '' : 'This video has no chapters.'; chapRows(ul, t, chs, canAct); }
      $('#chapMsg').hidden = !$('#chapMsg').textContent;
    }
  }
  // big video: the playing song's chapters, above "Playing next"
  const it = curItem(), bc = it && !g.tv ? chaptersOf(it) : null, big = $('#bigChaps');
  big.hidden = !(bc && bc.length);
  if (bc && bc.length) {
    const sig = [it.k, it.id, bc.length, canAct].join('|');
    if (sig !== bigSig) { bigSig = sig; $('#bigChapsN').textContent = bc.length; chapRows($('#bigChapList'), it, bc, canAct); }
  } else bigSig = '';
  markChapters();
}
// highlight the chapter playing now (in both lists), and keep it in view in the big-video list
let lastMark = '';
function markChapters() {
  const it = curItem();
  const mark = (ul, t) => {
    if (!ul || !t) return;
    const lis = ul.children;
    const i = t.k === S.game.cur ? curChapter([...lis].map(li => [Number(li.dataset.s)]), playPos()) : -1;
    [...lis].forEach((li, n) => li.classList.toggle('on', n === i));
    return i;
  };
  if (chapK !== null) mark($('#chapList'), S.game.queue.find(x => x.k === chapK));
  if (!$('#bigChaps').hidden) {
    const i = mark($('#bigChapList'), it), key = (it ? it.k : '') + ':' + i;
    if (key !== lastMark) {
      lastMark = key;
      const li = $('#bigChapList').children[i], ul = $('#bigChapList');
      if (li && (li.offsetTop < ul.scrollTop || li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight)) ul.scrollTop = li.offsetTop - 4;
    }
  }
}
$('#chapUp').addEventListener('click', closeChapters);
$('#chapList').addEventListener('click', e => {
  const li = e.target.closest('li'); if (!li) return;
  playChapter(S.game.queue.find(x => x.k === chapK), Number(li.dataset.s), li.querySelector('.ch-name').textContent);
});
$('#bigChapList').addEventListener('click', e => {
  const li = e.target.closest('li'); if (!li) return;
  playChapter(curItem(), Number(li.dataset.s), li.querySelector('.ch-name').textContent);
});

// ---- rendering --------------------------------------------------------------
const stroke = (...d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d.map(p => `<path d="${p}"/>`).join('')}</svg>`;
const ICONS = {
  // YouTube Shorts: a vertical red phone-shaped tile with a play arrow
  shorts: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5.5" y="1.5" width="13" height="21" rx="4" fill="#ff2f45"/>' +
          '<rect x="5.5" y="1.5" width="13" height="21" rx="4" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="1"/>' +
          '<path d="M10.2 8.4v7.2l5.6-3.6z" fill="#fff"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.97-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect fill="currentColor" x="6" y="4.5" width="4" height="15" rx="1.2"/><rect fill="currentColor" x="14" y="4.5" width="4" height="15" rx="1.2"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><rect fill="currentColor" x="5" y="5" width="2.2" height="14" rx="1"/><path fill="currentColor" d="M19 6.2v11.6a1 1 0 0 1-1.55.83L9.2 13.2a1.4 1.4 0 0 1 0-2.4l8.25-5.43A1 1 0 0 1 19 6.2z"/></svg>',
  next: '<svg viewBox="0 0 24 24"><rect fill="currentColor" x="16.8" y="5" width="2.2" height="14" rx="1"/><path fill="currentColor" d="M5 6.2v11.6a1 1 0 0 0 1.55.83l8.25-5.43a1.4 1.4 0 0 0 0-2.4L6.55 5.37A1 1 0 0 0 5 6.2z"/></svg>',
  vol: stroke('M11 5 6 9H3v6h3l5 4V5z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M18.5 5.5a9 9 0 0 1 0 13'),
  mute: stroke('M11 5 6 9H3v6h3l5 4V5z', 'M22 9l-6 6', 'M16 9l6 6'),
  x: stroke('M18 6 6 18', 'M6 6l12 12'),
  pen: stroke('M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'),
  search: stroke('M21 21l-4.3-4.3', 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z'),
  plus: stroke('M12 5v14', 'M5 12h14'),
  searchPlus: stroke('M21 21l-4.3-4.3', 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M11 8v6', 'M8 11h6'),
  plus: stroke('M12 5v14', 'M5 12h14'),
  expand: stroke('M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7'),
  // Skip: an outlined play triangle against a bar
  skipOver: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 4.8v14.4L16 12z"/><path d="M18.5 4.5v15"/></svg>',
  playNext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h12M4 11h12M4 16h6"/><path d="M14.5 14v7l5.5-3.5z" fill="currentColor" stroke-linejoin="round"/></svg>',
  shrink: stroke('M4 14h6v6', 'M20 10h-6V4', 'M14 10l7-7', 'M3 21l7-7'),
  // filled (no outline) heart and thumbs down
  heart: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/></svg>',
  thumbDown: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.7a2 2 0 0 0-2 1.7l-1.4 9a2 2 0 0 0 2 2.3z"/><rect fill="currentColor" x="18.3" y="2" width="3.7" height="11" rx="1.5"/></svg>',
  jam: stroke('M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'),
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h13M3 11h13M3 16h8"/><circle cx="16.5" cy="18" r="2.5" fill="currentColor" stroke="none"/><path d="M19 18V9.5l3-1"/></svg>',
  shuffle: stroke('M16 3h5v5', 'M4 20 21 3', 'M21 16v5h-5', 'M15 15l6 6', 'M4 4l5 5'),
  caret: stroke('m6 9 6 6 6-6'),
  backup: stroke('M12 3v12', 'm7 10 5 5 5-5', 'M5 21h14'),
  tour: stroke('M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3', 'M12 17h.01'),
  refresh: stroke('M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'),
  fair: stroke('M16 3l4 4-4 4', 'M20 7H4', 'M8 21l-4-4 4-4', 'M4 17h16'),
  phone: stroke('M8 2.5h8a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5z', 'M11 18.5h2'),
  laptop: stroke('M5 5.5h14a1 1 0 0 1 1 1V16H4V6.5a1 1 0 0 1 1-1z', 'M2 19h20'),
  fire: stroke('M12 22c4 0 7-2.7 7-7 0-4.5-3.5-7.5-5-10-.6 2.6-2 4.3-3.5 5C9.5 8 9 6.5 9 5c-2.5 2-4 5.4-4 9 0 4.3 3 8 7 8z', 'M12 22c-1.7 0-3-1.3-3-3.2 0-1.8 1.5-3 3-4.8 1.5 1.8 3 3 3 4.8 0 1.9-1.3 3.2-3 3.2z'),
  undo: stroke('M9 14L4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'),
  tv: stroke('M4 7h16a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5v-10A1.5 1.5 0 0 1 4 7z', 'M8 3l4 4 4-4', 'M8 23h8'),
  dj: stroke('M3 18v-6a9 9 0 0 1 18 0v6', 'M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3z', 'M3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z'),
  gear: stroke('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'),
};
$('#urlClear').innerHTML = ICONS.x;
// One button beside the link box: its icon follows what's typed. Empty = search + plus (it does both),
// a YouTube link = plus (adds, or suggests for people who aren't DJs), words = magnifier (searches).
function syncGo() {
  const v = $('#urlInput').value, link = !!parseYt(v), add = iCanControl() ? 'Add' : 'Suggest';
  const kind = !v.trim() ? 'both' : link ? 'add' : 'search', b = $('#addBtn');
  if (b.dataset.kind === kind + add) return;
  b.dataset.kind = kind + add;
  b.innerHTML = kind === 'both' ? ICONS.searchPlus : kind === 'add' ? ICONS.plus : ICONS.search;
  const tip = kind === 'both' ? `Search YouTube, or ${add.toLowerCase()} a link` : kind === 'add' ? `${add} this video` : 'Search YouTube';
  b.title = tip; b.setAttribute('aria-label', tip);
}
$('#urlInput').addEventListener('input', syncGo);
$('#shuffleBtn').innerHTML = ICONS.shuffle;
$('#shuffleBtn').addEventListener('click', toggleShuffle);
// "Start here": an empty app makes the link box glow until someone clicks into it or pastes a link
function updStart() {
  const canType = S.ready && !!ownerId() && !hostGone() && !plMode();
  const on = canType && !S.game.queue.length && !$('#urlInput').value && document.activeElement !== $('#urlInput');
  document.body.classList.toggle('start-here', on);
}
['focus', 'blur', 'input'].forEach(ev => $('#urlInput').addEventListener(ev, updStart));

// ---- Mode switch (top right of the queue column): Jam Session or one of the host's playlists ----
function closeMenu() { $('#modeMenu').hidden = true; $('#modeBtn').classList.remove('open'); }
function menuMsg(text, err = false) { const el = $('#plMsg'); if (el) { el.textContent = text; el.classList.toggle('err', err); } }
function buildMenu() {
  const m = $('#modeMenu'), g = S.game;
  m.textContent = '';
  const item = (on, html, onClick) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'mm-item' + (on ? ' on' : '');
    b.innerHTML = html; b.addEventListener('click', onClick); m.append(b); return b;
  };
  if (!isOwner()) {   // a DJ: Trending music only (the Jam Session and playlists are the host's)
    item(trendOn(), `${ICONS.fire}<span class="mm-txt"><b>Trending music</b><small>This week's top 20 songs · worldwide or by country</small></span>`,
         () => { closeMenu(); if (!trendOn()) { sendTo(ownerId(), { type: 'TREND' }); status('Loading trending music…', false, 4000); } });
    const e = document.createElement('div'); e.className = 'mm-empty'; e.textContent = 'The host switches back to the Jam Session or a playlist.'; m.append(e);
    return;
  }
  item(!plMode(), `${ICONS.jam}<span class="mm-txt"><b>Jam Session</b><small>DJs add songs, everyone suggests</small></span>`,
       () => { closeMenu(); enterJam(); });
  item(plMode() && g.pl && g.pl.lid === TREND_LID, `${ICONS.fire}<span class="mm-txt"><b>Trending music</b><small>This week's top 20 songs · worldwide or by country</small></span>`,
       () => { closeMenu(); loadTrending(); });
  const head = document.createElement('div'); head.className = 'mm-head'; head.textContent = 'My playlists'; m.append(head);
  if (!myPls.length) { const e = document.createElement('div'); e.className = 'mm-empty'; e.textContent = 'No playlist yet: add one from YouTube below.'; m.append(e); }
  myPls.forEach(p => {
    const on = plMode() && g.pl.lid === p.lid;
    const b = item(on, `${ICONS.list}<span class="mm-txt"><b></b><small>${p.tracks.length} songs${p.shuffle ? ' · shuffle' : ''}</small></span>` +
                       `<span class="mm-del" title="Remove this playlist from GEO Player">${ICONS.x}</span>`, e => {
      if (e.target.closest('.mm-del')) { deletePlaylist(p.lid); buildMenu(); return; }
      closeMenu();
      if (!(plMode() && S.game.pl.lid === p.lid)) enterPlaylist(p.lid);
      refreshPl(p.lid);
    });
    b.querySelector('b').textContent = p.name;   // the host's own text: never as HTML
  });
  const f = document.createElement('div'); f.className = 'mm-add';
  f.innerHTML = '<div class="mm-head">Add a YouTube playlist</div>' +
    '<input type="text" id="plLink" placeholder="Playlist link (…list=…)" autocomplete="off" spellcheck="false">' +
    '<div class="mm-row"><input type="text" id="plName" placeholder="Name (optional)" maxlength="60" autocomplete="off" spellcheck="false">' +
    '<button type="button" class="btn" id="plAdd">Add</button></div><div class="mm-msg" id="plMsg"></div>' +
    '<div class="mm-tip">Public or Unlisted playlists only. Edit the songs on YouTube: it updates here each time you open it. ' +
    'While a playlist plays, people just listen and like (no DJs, no suggestions).</div>';
  m.append(f);
  const go = () => addPlaylist($('#plLink').value, $('#plName').value);
  $('#plAdd').addEventListener('click', go);
  ['#plLink', '#plName'].forEach(sel => $(sel).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } }));
}
$('#modeBtn').addEventListener('click', () => {
  if (!S.ready || S.game.tv || !(isOwner() || (iAmDj() && djTurn()))) return;
  if (!$('#modeMenu').hidden) { closeMenu(); return; }
  buildMenu(); $('#modeMenu').hidden = false; $('#modeBtn').classList.add('open');
});
document.addEventListener('pointerdown', e => { if (!$('#modeMenu').hidden && !$('#modeBox').contains(e.target)) closeMenu(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modeMenu').hidden) closeMenu(); });
function renderMode() {
  const pl = plMode(), host = isOwner() && S.ready, name = pl && S.game.pl ? S.game.pl.name : 'Jam Session';
  const dj = iAmDj() && djTurn() && !S.game.tv, menu = host || dj;   // DJs: a menu with Trending music
  const b = $('#modeBtn');
  b.innerHTML = (pl ? (S.game.pl && S.game.pl.lid === TREND_LID ? ICONS.fire : ICONS.list) : ICONS.jam) + '<span class="mode-name"></span>' + (menu ? `<span class="mode-caret">${ICONS.caret}</span>` : '');
  b.querySelector('.mode-name').textContent = pl ? name : 'Jam Session';
  b.classList.toggle('ro', !menu); b.classList.toggle('pl', pl);
  $('#tvBtn').hidden = !host;   // TV mode switch (tv.js), host only
  renderUndo();
  b.title = host ? 'Switch between the Jam Session and your playlists'
    : dj ? (trendOn() ? 'Trending music: you can pick and skip songs too' : 'Jam Session · as a DJ you can start Trending music')
    : pl && iAmDj() ? 'The host is playing a playlist: as a DJ you can pick what plays, not remove songs'
    : pl ? 'The host is playing a playlist: just listen and like' : 'Jam Session: DJs add songs, everyone suggests';
  $('#shuffleBtn').hidden = !(pl && host);
  $('#shuffleBtn').classList.toggle('on', !!(pl && S.game.pl && S.game.pl.shuffle));
  $('#shuffleBtn').title = S.game.pl && S.game.pl.shuffle ? 'Shuffle is on (click for the playlist order)' : 'Shuffle';
  if (!menu) closeMenu();
}

// Undo button (left of TV / Jam Session): host and DJs; greyed out with nothing to undo; the dot = steps left (1-3)
function undoTitle(s) {
  if (!s) return 'Nothing to undo';
  if (s.u === 't') { const t = S.game.queue.find(x => x.k === s.k); return t ? `Undo: back to ${fmt(s.pos)} in “${titleOf(t)}”` : 'Undo'; }
  if (s.u === 'm') { const t = S.game.queue.find(x => x.k === s.k); return t ? `Undo: put “${titleOf(t)}” back in its place` : 'Undo'; }
  if (!Array.isArray(s.items)) return 'Undo';
  return s.items.length === 1 ? `Undo: bring back “${titleOf(s.items[0].t)}”` : `Undo: bring back ${s.items.length} songs`;
}
function renderUndo() {
  const b = $('#undoBtn'), u = undoList();
  b.hidden = !iCanControl() || !!S.game.tv || !u.length;   // on the video, on hover, only when there's something to undo
  b.dataset.n = u.length || '';
  b.title = undoTitle(u[u.length - 1]) + (u.length ? ` (${u.length} step${u.length > 1 ? 's' : ''} left, Ctrl+Z)` : '');
}
$('#undoBtn').innerHTML = ICONS.undo + '<span>Undo</span>';
$('#undoBtn').addEventListener('click', e => { e.stopPropagation(); if (iCanControl() && undoList().length) act({ type: 'UNDO' }); });

// ---- Last action: "Skipped to the next song · 12s ago · by [avatar] Bao" + a 4 s notice over the video ----
function lastText(L) {
  const q = L.t ? `“${L.t}”` : 'a song';
  switch (L.a) {
    case 'play': return 'Pressed play';
    case 'pause': return 'Paused';
    case 'next': return 'Skipped to the next song';
    case 'prev': return 'Went back';
    case 'pick': return L.c ? `Skipped to chapter: ${L.c} · in ${q}` : `Played ${q}`;
    case 'seek': return L.c ? `Skipped to chapter: ${L.c}` : `Jumped to ${fmt(L.p || 0)}`;
    case 'add': return `Added ${q}`;
    case 'remove': return `Removed ${q}`;
    case 'clear': return 'Cleared the queue';
    case 'undot': return `Undo: back to ${fmt(L.p || 0)} in ${q}`;
    case 'undor': return `Undo: brought back ${q}`;
    case 'undorn': return `Undo: brought back ${L.p || 0} songs`;
    case 'upnext': return `Moved ${q} up next`;
    case 'move': return `Moved ${q} in the queue`;
    case 'skon': return `Will skip ${q} when its turn comes`;
    case 'skoff': return `Won't skip ${q} anymore`;
    case 'undom': return `Undo: put ${q} back in its place`;
    case 'accept': return `Added the suggestion ${q}`;
    case 'ended': return 'Song ended: the next one started';
    case 'pl': return `Switched to the playlist ${q}`;
    case 'jam': return 'Switched to the Jam Session';
    case 'shon': return 'Turned shuffle on';
    case 'shoff': return 'Turned shuffle off';
    case 'tvon': return 'Switched to TV';
    case 'tvoff': return 'Switched back to music';
    case 'choff': return 'Turned the channel off';
    case 'ch': return `Changed the channel to ${q}`;
    default: return '';
  }
}
const agoText = at => {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return s < 5 ? 'just now' : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : `${Math.floor(s / 3600)} h ago`;
};
// "by [avatar] name" (or "by you"); nothing when that person has left or it happened on its own
function byChip(id) {
  const span = document.createElement('span'); span.className = 'la-by';
  if (!id || !everyone().some(p => p.id === id)) return null;
  span.append('by ');
  if (id === S.me.id) { const y = document.createElement('b'); y.textContent = 'you'; span.append(y); }
  else span.append(avatarFrame(id), nameFrame(id));
  return span;
}
let lastKey = '', lastSeenAt = null, toastTimer = 0;
function renderLast() {
  const L = S.game.last, box = $('#lastAct');
  if (!L || !lastText(L)) { box.hidden = true; lastKey = ''; return; }
  const key = L.at + '|' + L.by + '|' + L.a + '|' + everyone().some(p => p.id === L.by);
  if (key !== lastKey) {
    lastKey = key; box.textContent = '';
    const txt = document.createElement('span'); txt.className = 'la-txt'; txt.textContent = lastText(L); txt.title = lastText(L);
    const ago = document.createElement('span'); ago.className = 'la-ago'; ago.id = 'lastAgo';
    box.append(txt, ago);
    const by = byChip(L.by); if (by) box.append(by);
    box.hidden = false;
    // the notice over the video: only for something new done by someone else (not what was there when you joined)
    if (lastSeenAt !== null && L.at !== lastSeenAt && L.by && L.by !== S.me.id) showToast(L);
    lastSeenAt = L.at;
  }
  if (lastSeenAt === null) lastSeenAt = L.at;
  $('#lastAgo').textContent = '· ' + agoText(L.at);
}
function showToast(L) {
  const t = $('#actToast'); t.textContent = '';
  const txt = document.createElement('span'); txt.className = 'at-txt'; txt.textContent = lastText(L);
  t.append(txt);
  const by = byChip(L.by); if (by) t.append(by);
  t.classList.remove('gone'); t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.add('gone'); toastTimer = setTimeout(() => { t.hidden = true; }, 450); }, 4000);
}

// ---- Hover card: the full title (when it's cut off) + who added / suggested the song (while they're here) ----
// Our own bubble instead of the browser tooltip: it wraps long titles and always stays inside the app window.
const byTip = document.createElement('div'); byTip.className = 'by-tip'; byTip.hidden = true; document.body.append(byTip);
let byTipKey = '', tipAnchor = null;
function hideBy() { byTip.hidden = true; tipAnchor = null; }
// The card goes the moment the mouse is off the thing it describes: gaps between rows, the empty part of the list,
// a row redrawn under the mouse, the mouse leaving the app (before, only leaving the whole list hid it).
document.addEventListener('pointermove', e => {
  if (byTip.hidden || !tipAnchor) return;
  if (!tipAnchor.isConnected || !tipAnchor.contains(e.target)) { if (tipAnchor === $('#upBtn') || tipAnchor === $('#downBtn')) voteHover = 0; hideBy(); }
}, { capture: true, passive: true });
document.documentElement.addEventListener('pointerleave', () => { voteHover = 0; hideBy(); });
addEventListener('blur', () => { voteHover = 0; hideBy(); });
const cutOff = el => !!el && el.scrollWidth > el.clientWidth + 1;
function showTip(anchor, title, id, verb, onIt = false) {
  const who = id && everyone().some(p => p.id === id) ? id : null;
  if (!title && !who) { hideBy(); return; }
  const key = title + '|' + (who || '') + '|' + verb;
  if (byTipKey !== key) {
    byTipKey = key; byTip.textContent = '';
    if (title) { const tt = document.createElement('div'); tt.className = 'tip-title'; tt.textContent = title; byTip.append(tt); }
    if (who) {
      const row = document.createElement('div'); row.className = 'by-row';
      const lab = document.createElement('span'); lab.className = 'by-lab'; lab.textContent = verb; row.append(lab);
      if (who === S.me.id) { const y = document.createElement('b'); y.textContent = 'you'; row.append(y); }
      else row.append(avatarFrame(who), nameFrame(who));
      byTip.append(row);
    }
  }
  placeTip(anchor, 30, onIt);
}
// onIt (song rows): the card goes right under (or above) the hovered row, never over it (see placeTip)
function placeTip(anchor, dx, onIt = false) {
  byTip.hidden = false; tipAnchor = anchor;
  const r = anchor.getBoundingClientRect(), w = byTip.offsetWidth, hh = byTip.offsetHeight;
  // wide things (song rows): a little in from the left edge; small ones (icons, buttons): centred over them
  const x = r.width < 80 ? r.left + r.width / 2 - w / 2 : r.left + dx;
  byTip.style.left = Math.max(6, Math.min(innerWidth - w - 6, x)) + 'px';
  // song rows (onIt): right UNDER the hovered row, touching it (or right above it at the bottom of the window), never
  // over it: the row's own buttons (skip, play next, remove) stay visible and clickable
  const top = onIt ? (r.bottom + 2 + hh <= innerHeight - 4 ? r.bottom + 2 : r.top - hh - 2)
    : r.top - hh - 6 >= 4 ? r.top - hh - 6 : r.bottom + 6;
  byTip.style.top = Math.max(4, Math.min(innerHeight - hh - 4, top)) + 'px';
}
const nameFrame = id => {
  const nm = f4t.createClientIframe('name', id, { fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', fontSize: '12px', fontWeight: '600',
                                                color: '#e5e7eb', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', width: '100%' });
  nm.className = 'by-nm'; nm.setAttribute('scrolling', 'no'); return nm;
};
const avatarFrame = id => { const av = f4t.createClientIframe('avatar', id, { width: '18px', height: '18px' }); av.className = 'by-av'; av.setAttribute('scrolling', 'no'); return av; };
// Hovering the heart / thumbs down: who liked / disliked the playing song (people still here; others as a count)
let voteHover = 0;   // 1 = over the heart, -1 = over the thumbs down, 0 = neither
function showVoters(btn, v) {
  const it = curItem(), votes = (it && it.v) || {};
  const ids = Object.keys(votes).filter(id => votes[id] === v);
  const here = new Set(everyone().map(p => p.id));
  const present = ids.filter(id => here.has(id)).sort((a, b) => (b === S.me.id) - (a === S.me.id)), gone = ids.length - present.length;
  const shown = present.slice(0, 8), more = present.length - shown.length;
  const key = 'v' + v + '|' + shown.join(',') + '|' + more + '|' + gone;
  if (byTipKey !== key) {
    byTipKey = key; byTip.textContent = '';
    const head = document.createElement('div'); head.className = 'tip-head';
    head.textContent = ids.length ? (v > 0 ? 'Liked by' : 'Disliked by') : (v > 0 ? 'No likes yet' : 'No dislikes yet');
    byTip.append(head);
    shown.forEach(id => {
      const row = document.createElement('div'); row.className = 'by-row';
      if (id === S.me.id) { row.append(avatarFrame(id)); const y = document.createElement('b'); y.textContent = 'You'; row.append(y); }
      else row.append(avatarFrame(id), nameFrame(id));
      byTip.append(row);
    });
    const extra = [more ? `+${more} more` : '', gone ? `+${gone} from earlier listeners` : ''].filter(Boolean).join(' · ');
    if (extra) { const x = document.createElement('div'); x.className = 'tip-more'; x.textContent = extra; byTip.append(x); }
  }
  placeTip(btn, -10);
}
[['#upBtn', 1], ['#downBtn', -1]].forEach(([sel, v]) => {
  $(sel).addEventListener('mouseenter', () => { voteHover = v; showVoters($(sel), v); });
  $(sel).addEventListener('mouseleave', () => { voteHover = 0; hideBy(); });
});
const rowTip = (li, t, verb) => { if (sortingNow) return; const nm = li.querySelector('.name'); showTip(li, t && cutOff(nm) ? titleOf(t) : '', t && t.by, verb, true); };
$('#list').addEventListener('mouseover', e => {
  const li = e.target.closest('li'); if (!li) return;
  rowTip(li, S.game.queue.find(x => x.k === Number(li.dataset.k)), 'Added by');
});
$('#suggList').addEventListener('mouseover', e => {
  const li = e.target.closest('li'); if (!li) return;
  rowTip(li, suggs().find(x => x.k === Number(li.dataset.k)), 'Suggested by');
});
$('#title').addEventListener('mouseenter', () => { const it = curItem(); if (it && cutOff($('#title'))) showTip($('#title'), titleOf(it), it.by, 'Added by'); });
$('#upNext').addEventListener('mouseenter', () => {
  const i = curIndex(), nx = i >= 0 ? S.game.queue[nextPlayable(i)] : null;
  if (nx) showTip($('#upNext'), cutOff($('#upNextName')) ? titleOf(nx) : '', nx.by, 'Added by');
});
['#list', '#suggList', '#title', '#upNext'].forEach(sel => $(sel).addEventListener('mouseleave', hideBy));
$('#list').addEventListener('scroll', hideBy, { passive: true });
$('#nowShort').innerHTML = ICONS.shorts + 'Shorts';
$('#shortTag').innerHTML = ICONS.shorts + 'Shorts';
// "Copy link" (shows when hovering the video). Free4Talk's frame has allow="" so navigator.clipboard is usually refused:
// fall back to execCommand('copy') (works on a click), and if even that fails, show the link to copy by hand.
const LINK_ICO = stroke('M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71');
const OK_ICO = stroke('M20 6 9 17l-5-5');
const linkOf = t => (t.sh ? `https://youtube.com/shorts/${t.id}` : `https://youtu.be/${t.id}`);
function copyText(text) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
  document.body.append(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  return ok;
}
let copyTimer = 0;
$('#copyLink').innerHTML = LINK_ICO + '<span>Copy link</span>';
$('#copyLink').addEventListener('click', async e => {
  e.stopPropagation();
  const item = curItem(); if (!item) return;
  const url = linkOf(item);
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch (err) { ok = copyText(url); }
  const b = $('#copyLink');
  if (ok) { b.innerHTML = OK_ICO + '<span>Copied!</span>'; b.classList.add('done'); }
  else status('Copy this link: ' + url);
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { b.innerHTML = LINK_ICO + '<span>Copy link</span>'; b.classList.remove('done'); }, 1800);
});
// Hover on the video: channel avatar + name (click = copy the channel's link: Free4Talk's frame can't open tabs)
// and the view count, from the playing song's shared info (game.info, see infoTick).
$('#chapUp').innerHTML = ICONS.caret;
let vidInfoSig = '', chTimer = 0;
function renderVidInfo() {
  const it = curItem(), inf = S.game.info, box = $('#vidInfo');
  const ok = !!(it && inf && inf.id === it.id && !S.game.tv && (inf.cn || inf.vw));
  box.hidden = !ok;
  if (!ok) { vidInfoSig = ''; return; }
  const sig = [inf.id, inf.cn, inf.av, inf.vw].join('|');
  if (sig === vidInfoSig) return;
  vidInfoSig = sig;
  const av = $('#vidInfoAv');
  if (inf.av && /^https:\/\//.test(inf.av)) { if (av.getAttribute('src') !== inf.av) av.src = inf.av; av.hidden = false; } else av.hidden = true;
  $('#vidInfoName').textContent = inf.cn || '';
  $('#vidInfoCh').hidden = !inf.cn;
  $('#vidInfoCh').title = inf.cu ? 'Copy the channel link' : '';
  $('#vidInfoViews').textContent = inf.vw ? fmtViews(inf.vw) : '';
  $('#vidInfoViews').hidden = !inf.vw;
}
$('#vidInfoCh').addEventListener('click', async e => {
  e.stopPropagation();
  const inf = S.game.info; if (!inf || !inf.cu) return;
  let ok = false;
  try { await navigator.clipboard.writeText(inf.cu); ok = true; } catch (err) { ok = copyText(inf.cu); }
  const b = $('#vidInfoCh');
  if (ok) { b.classList.add('done'); $('#vidInfoName').textContent = 'Channel link copied'; }
  else status('Copy this link: ' + inf.cu);
  clearTimeout(chTimer);
  chTimer = setTimeout(() => { b.classList.remove('done'); $('#vidInfoName').textContent = (S.game.info && S.game.info.cn) || ''; }, 1800);
});
// a small Shorts icon in the corner of a thumbnail
function markShort(th, t) {
  th.classList.toggle('is-short', !!(t && t.sh));
  const old = th.querySelector('.sh-ico'); if (old) old.remove();
  if (t && t.sh) { const b = document.createElement('span'); b.className = 'sh-ico'; b.innerHTML = ICONS.shorts; th.append(b); }
}
$('#upBtn .vi').innerHTML = ICONS.heart;
$('#downBtn .vi').innerHTML = ICONS.thumbDown;
function voteFor(v) {
  const item = curItem();
  if (!item) return;
  const mine = (item.v && item.v[S.me.id]) || 0;
  act({ type: 'VOTE', k: item.k, v: mine === v ? 0 : v });   // clicking your vote again takes it back
}
$('#upBtn').addEventListener('click', () => voteFor(1));
$('#downBtn').addEventListener('click', () => voteFor(-1));
// Floating hearts (or thumbs down) over the video when someone votes
// vivid shades of one colour, picked at random for each floating heart / thumb
const HEART_SHADES = ['#ff2d2d', '#f5222d', '#ff3b30', '#e8212e', '#ff4433', '#ff5233', '#ff3c4c', '#d91f26'];   // reds, a touch of orange
const THUMB_SHADES = ['#7d8fa8', '#6b7d96', '#8c9bb0', '#5f7189', '#9aa8bb', '#74869e', '#56667c', '#8496ad'];   // blue-greys
function burst(v) {
  const fx = $('#fx');
  if (!fx || fx.childElementCount > 60) return;
  fx.style.setProperty('--rise', fx.clientHeight * .85 + 'px');   // rise most of the video's height, whatever its size
  for (let n = 0; n < 9; n++) {
    const el = document.createElement('span');
    el.className = 'float ' + (v > 0 ? 'heart' : 'thumb');
    el.innerHTML = v > 0 ? ICONS.heart : ICONS.thumbDown;
    const size = 22 + Math.random() * 22, shades = v > 0 ? HEART_SHADES : THUMB_SHADES;
    el.style.cssText = `color:${shades[Math.floor(Math.random() * shades.length)]};left:${8 + Math.random() * 84}%;width:${size}px;height:${size}px;` +
      `--dx:${(Math.random() * 80 - 40).toFixed(0)}px;--rot:${(Math.random() * 50 - 25).toFixed(0)}deg;` +
      `animation-duration:${(2.2 + Math.random() * 1.4).toFixed(2)}s;animation-delay:${(Math.random() * .6).toFixed(2)}s`;
    el.addEventListener('animationend', () => el.remove());
    fx.append(el);
  }
}
// Empty video area: the same sharp gear logo as the title (not the 48 px icon, which looks blurry when large)
$('#videoEmpty').innerHTML = `<span class="ev">${document.querySelector('.brand-logo').innerHTML}</span>`;
$('#posterPlay').innerHTML = ICONS.play;
$('#joinIco').innerHTML = ICONS.play;
// Big video: personal view setting, remembered in this browser
const FULL_KEY = 'geoPlayerF4T.full';
// (only on wide windows: big video is off under 641px, where the bar must stay under the video)
const wideMq = matchMedia('(min-width: 641px)');
function placeControls() {
  const pp = document.querySelector('.panel-player'), inside = document.body.classList.contains('full') && wideMq.matches;
  if (inside && pp.parentElement !== $('#video')) $('#video').append(pp);
  else if (!inside && pp.parentElement === $('#video')) $('#video').after(pp);
}
wideMq.addEventListener('change', placeControls);
// A narrow controls bar (square / 4:3 / Short videos: the bar is only as wide as the video, 480px at least) left the
// timeline a few pixels wide, too small to click a spot. Then the timeline gets its own full-width line above the
// buttons (body.seek-stack). Back on one line once there's room for a 300px timeline beside the buttons.
const SEEK_MIN = 240, SEEK_BACK = 300;
function fitSeek() {
  const pp = document.querySelector('.panel-player'), sk = pp && pp.querySelector('.seek');
  if (!pp || !sk || !pp.offsetWidth || !wideMq.matches) { document.body.classList.remove('seek-stack'); return; }
  const stacked = document.body.classList.contains('seek-stack');
  if (!stacked) { if (sk.offsetWidth < SEEK_MIN) document.body.classList.add('seek-stack'); return; }
  const cs = getComputedStyle(pp), gap = parseFloat(cs.columnGap) || 8;
  const kids = [...pp.querySelectorAll(':scope > *, :scope > .controls > *')].filter(el => el !== sk && el.className !== 'controls' && el.offsetWidth);
  const others = kids.reduce((n, el) => n + el.offsetWidth + gap, 0);
  const inner = pp.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  if (inner - others >= SEEK_BACK) document.body.classList.remove('seek-stack');
}
new ResizeObserver(fitSeek).observe(document.querySelector('.panel-player'));
wideMq.addEventListener('change', fitSeek);
function applyFull(on) {
  document.body.classList.toggle('full', on);
  // big video: the controls bar goes inside the video (bottom, shown on hover); back under it in the regular view
  placeControls();
  const b = $('#fullBtn');
  b.innerHTML = on ? ICONS.shrink : ICONS.expand;
  b.classList.toggle('on', on);
  b.title = on ? 'Regular view (only for you)' : 'Big video (only for you)';
}
applyFull(store.get(FULL_KEY) === '1');
// Escape leaves the big video (works while this app has the keyboard focus, not while YouTube's frame has it)
addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.body.classList.contains('full') && !S.game.tv) { store.set(FULL_KEY, '0'); applyFull(false); }
});
$('#fullBtn').addEventListener('click', () => {
  const on = !document.body.classList.contains('full');
  store.set(FULL_KEY, on ? '1' : '0');
  applyFull(on);
});
// the list is always compact (the switch was replaced by the search button)
document.body.classList.add('compact');
$('#prevBtn').innerHTML = ICONS.prev;
$('#nextBtn').innerHTML = ICONS.next;

const fmt = s => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};
const paintRange = (el, pct) => el.style.setProperty('--p', `${Math.max(0, Math.min(100, pct))}%`);
const titleOf = t => t.title || 'YouTube video';

let statusTimer = null;
// errors clear after 5 s; other messages stay, unless `ms` says how long (mode messages: 6 s)
function status(text, err = false, ms = 0) {
  const el = $('#statusMsg');
  el.textContent = text; el.classList.toggle('err', err);
  clearTimeout(statusTimer);
  if (text && (err || ms)) statusTimer = setTimeout(() => { el.textContent = ''; }, ms || 5000);
}
function note(text, warn = false) { const el = $('#note'); el.textContent = text; el.classList.toggle('warn', warn); }

let sortingNow = false, rosterKey = '', listKey = '', plNoteKey = '', plNoteTimer = 0;
let seenFlash = null;   // last undo animation shown (S.game.flash.n)
function render() {
  const g = S.game, item = curItem(), i = curIndex();
  const canAct = iCanControl();
  renderUndo();
  const playing = g.playing && !hostGone();
  if (!g.tv) document.body.classList.toggle('is-playing', playing && ytState() === YS.PLAYING);

  $('#title').textContent = item ? titleOf(item) : 'Nothing playing';
  // YouTube Short: vertical 9:16 picture in the middle of the video box, blurred thumbnail on both sides
  const isShort = !!(item && item.sh);
  $('#nowShort').hidden = !isShort;
  $('#shortTag').hidden = !isShort;
  $('#copyLink').hidden = !item;
  $('#video').classList.toggle('short', isShort);
  // blurred sides for videos narrower than the box (see fitYt)
  const shapeId = item ? item.id : '';
  if ($('#shortBg').dataset.id !== shapeId) {
    $('#shortBg').dataset.id = shapeId;
    if (item) { $('#shortBg').style.backgroundImage = `url("https://i.ytimg.com/vi/${item.id}/hqdefault.jpg")`; askShape(item.id); }
  }
  setShape(item);
  fitYt();
  const pl = plMode();
  $('#sub').textContent = !S.ready ? 'Connecting…'
    : hostGone() ? 'The host closed the app'
    : item ? `Song ${i + 1} of ${g.queue.length}${pl ? ' · Playlist' : ''} · ${playing ? 'Playing for everyone' : 'Paused'}`
    : pl ? 'Loading the playlist…'
    : canAct ? 'Paste a YouTube link below to start' : 'Waiting for the host or a DJ to add a song';
  renderMode();
  if (typeof renderTv === 'function') renderTv();   // TV mode (tv.js)
  // Playlist mode: no link box, no suggestions; a note says why
  $('#addBar').hidden = pl;
  renderTrendBar();
  // the note shows for 6 s when a playlist starts, then fades away
  const nk = pl && g.pl ? g.pl.lid : '';
  if (nk !== plNoteKey) {
    plNoteKey = nk; clearTimeout(plNoteTimer);
    const n = $('#plNote');
    n.classList.remove('gone'); n.hidden = !nk;
    if (nk) plNoteTimer = setTimeout(() => { n.classList.add('gone'); plNoteTimer = setTimeout(() => { n.hidden = true; }, 600); }, 6000);
  }
  if (pl) $('#plNote').textContent = trendOn()
    ? (iCanControl() ? 'Trending music is on: the host and DJs pick songs and the country. Back to the Jam Session: host, at the top.'
                     : 'Trending music is on: just listen and enjoy. Likes still count!')
    : isOwner()
    ? 'Your playlist is on: only you change songs. Edit it on YouTube; switch back to the Jam Session at the top.'
    : iCanControl()
    ? 'The host is playing a playlist: as a DJ you can pick songs, play them next and reorder, but not remove them.'
    : 'The host is playing a playlist: just listen and enjoy. Likes still count!';
  $('#list').classList.toggle('pl', pl);
  $('#playBtn').innerHTML = playing ? ICONS.pause : ICONS.play;
  $('#playBtn').disabled = !canAct || !g.queue.length;
  $('#prevBtn').disabled = !canAct || !item;
  $('#nextBtn').disabled = !canAct || i < 0 || (i >= g.queue.length - 1 && !(pl && g.queue.length > 1));
  const canType = S.ready && !!ownerId() && !hostGone();   // everyone can paste a link: DJs add, others suggest
  $('#addBtn').disabled = !canType;
  syncGo();
  $('#urlInput').disabled = !canType;
  syncUrlClear();
  $('#urlInput').placeholder = !g.queue.length && canAct ? 'Start here: search a song or paste a link…' : canAct ? 'Search a song or paste a YouTube link…' : 'Suggest a song: search or paste a link…';
  if (!canType) closeSearch();
  updStart();
  $('#list').classList.toggle('readonly', !canAct);
  $('#emptyList').textContent = pl ? 'Loading the playlist…' : canAct ? 'Start here: search a song or paste a YouTube link above.' : 'The queue is empty. Suggest a song above.';
  renderSuggestions(canAct);
  $('#videoEmpty').hidden = !!item;
  // No song (e.g. the last one was removed): YouTube's player disappears, so its leftover video can't be clicked and
  // started outside GEO Player's control
  $('#video').classList.toggle('no-song', !item);
  // Votes on the playing song
  const votes = (item && item.v) || {}, vals = Object.values(votes), mine = votes[S.me.id] || 0;
  $('#upN').textContent = vals.filter(n => n === 1).length;
  $('#downN').textContent = vals.filter(n => n === -1).length;
  $('#upBtn').classList.toggle('on', mine === 1);
  $('#downBtn').classList.toggle('on', mine === -1);
  $('#upBtn').disabled = $('#downBtn').disabled = !item || !S.ready || !ownerId() || hostGone();
  if (voteHover) { if (item) showVoters(voteHover > 0 ? $('#upBtn') : $('#downBtn'), voteHover); else hideBy(); }   // live while hovered
  $('#emptyList').hidden = g.queue.length > 0;
  $('#clearBtn').hidden = !canAct || !isOwner() || pl || g.queue.length < 2;   // host only
  { // phones: the fold button's label (song count, waiting suggestions)
    const n = g.queue.length, ns = suggs().length;
    $('#qToggleTxt').textContent = `Queue · ${n} song${n === 1 ? '' : 's'}` + (ns ? ` · ${ns} suggestion${ns === 1 ? '' : 's'}` : '');
  }
  note(hostGone() ? 'The host closed the app. Ask them to reopen it to keep listening together.' : '', true);

  // Queue: rebuild only when it changes
  const lk = g.queue.map(t => t.k + ':' + t.title + (t.sh ? 's' : '') + (t.c ? 'c' + t.c : '') + (t.sk ? 'k' : '')).join('|') + '#' + g.cur;
  if (lk !== listKey && !sortingNow) {
    listKey = lk;
    const ul = $('#list');
    ul.textContent = '';
    g.queue.forEach((t, n) => {
      const li = document.createElement('li');
      li.dataset.k = t.k;
      if (t.k === g.cur) li.className = 'active';
      if (t.sk) li.classList.add('sk-row');
      const num = document.createElement('span'); num.className = 'num'; num.textContent = n + 1;
      const th = document.createElement('span'); th.className = 'thumb';
      const img = document.createElement('img'); img.loading = 'lazy'; img.alt = '';
      img.src = `https://i.ytimg.com/vi/${t.id}/mqdefault.jpg`; th.append(img); markShort(th, t);
      const name = document.createElement('span'); name.className = 'name'; name.textContent = titleOf(t);
      const del = document.createElement('button'); del.className = 'del'; del.title = 'Remove'; del.innerHTML = ICONS.x;
      li.append(num, th, name);
      const ci = g.queue.findIndex(x => x.k === g.cur);
      if (n !== ci && n !== ci + 1) {           // not for the playing song, nor the one already next
        const pn = document.createElement('button'); pn.className = 'pn'; pn.title = 'Play next'; pn.innerHTML = ICONS.playNext;
        li.append(pn);
      }
      // Skip: pass over this song when its turn comes (stays lit while on)
      const sk = document.createElement('button'); sk.className = 'sk' + (t.sk ? ' on' : '');
      sk.title = t.sk ? 'Skipped when its turn comes · click to play it again' : 'Skip it when its turn comes';
      sk.setAttribute('aria-pressed', String(!!t.sk)); sk.innerHTML = ICONS.skipOver;
      li.append(sk, del);
      // chapters: a ˅ that stays visible (anyone can open them)
      if (t.c) { const cb = document.createElement('button'); cb.className = 'ch-btn'; cb.title = `${t.c} chapters`; cb.setAttribute('aria-label', `Show the ${t.c} chapters`); cb.innerHTML = ICONS.caret; li.append(cb); }
      ul.append(li);
    });
    // Keep the playing song visible inside the list only (scrollIntoView would scroll the whole page too)
    const active = ul.querySelector('li.active');
    if (active) {
      const top = active.offsetTop, bottom = top + active.offsetHeight;
      if (top < ul.scrollTop) ul.scrollTop = top;
      else if (bottom > ul.scrollTop + ul.clientHeight) ul.scrollTop = bottom - ul.clientHeight;
    }
  }
  // Undo just happened (g.flash.n changed): the songs brought back slide in with a glow, a timeline jump flashes the bar.
  // Not on the first render (someone opening the app mid-session shouldn't see an old flash).
  const fn = g.flash ? g.flash.n : 0;
  if (fn !== seenFlash) {
    if (seenFlash !== null && g.flash) {
      const pop = el => { el.classList.remove('restored'); void el.offsetWidth; el.classList.add('restored'); };
      if (g.flash.ks && g.flash.ks.length) {
        let first = null;
        g.flash.ks.forEach(k => { const li = $(`#list li[data-k="${Number(k)}"]`); if (li) { pop(li); first = first || li; } });
        if (first) { const ul = $('#list'); if (first.offsetTop < ul.scrollTop || first.offsetTop > ul.scrollTop + ul.clientHeight - 20) ul.scrollTop = first.offsetTop - 8; }
      } else pop($('.seek'));
    }
    seenFlash = fn;
  }

  // Big video view: "Playing next" card
  const next = i >= 0 ? g.queue[nextPlayable(i)] : null;
  $('#upNext').hidden = !next;
  $('#upNext').classList.toggle('can-play', canAct);
  $('#upNext').title = canAct ? 'Play it now' : '';
  if (next) {
    const src = `https://i.ytimg.com/vi/${next.id}/mqdefault.jpg`;
    if ($('#upNextImg').getAttribute('src') !== src) $('#upNextImg').src = src;
    markShort($('#upNextImg').parentElement, next);
    $('#upNextName').textContent = titleOf(next);
  }

  renderPeople();
  renderChapters(canAct);
  renderVidInfo();
  renderLast();
}

// Suggestions box (above the queue). Rebuilt only when it changes.
let suggKey = '', suggSeen = 0;
function renderSuggestions(canAct) {
  const list = suggs();
  $('#sugg').hidden = !list.length;
  $('#suggHead').textContent = `Suggestions · ${list.length}` + (canAct ? '' : ' · the host or a DJ picks');
  // tell the host / DJs when someone suggests a song
  const others = list.filter(x => x.by !== S.me.id).length;
  if (canAct && others > suggSeen) status('New song suggestion: add it with ＋');
  suggSeen = others;
  const key = list.map(x => x.k + ':' + x.title + ':' + x.by).join('|') + '#' + canAct + S.me.id;
  if (key === suggKey) return;
  suggKey = key;
  const ul = $('#suggList');
  ul.textContent = '';
  list.forEach(t => {
    const li = document.createElement('li'); li.dataset.k = t.k;
    const th = document.createElement('span'); th.className = 'thumb';
    const img = document.createElement('img'); img.loading = 'lazy'; img.alt = ''; img.src = `https://i.ytimg.com/vi/${t.id}/mqdefault.jpg`; th.append(img); markShort(th, t);
    const name = document.createElement('span'); name.className = 'name'; name.textContent = titleOf(t);
    li.append(th, name);
    if (t.by === S.me.id) { const me = document.createElement('span'); me.className = 'by-me'; me.textContent = 'yours'; li.append(me); }
    if (canAct) {
      const ok = document.createElement('button'); ok.className = 'sg-ok'; ok.title = 'Add to the queue'; ok.innerHTML = ICONS.plus; li.append(ok);
    }
    if (canAct || t.by === S.me.id) {
      const no = document.createElement('button'); no.className = 'sg-no'; no.title = t.by === S.me.id && !canAct ? 'Take back' : 'Dismiss'; no.innerHTML = ICONS.x; li.append(no);
    }
    ul.append(li);
  });
}
$('#suggList').addEventListener('click', e => {
  const li = e.target.closest('li');
  if (!li) return;
  const k = Number(li.dataset.k);
  if (e.target.closest('.sg-ok')) act({ type: 'ACCEPT', k });
  else if (e.target.closest('.sg-no')) act({ type: 'DISMISS', k });
});

// Who is listening: one chip per person (Free4Talk avatar + name frames, rebuilt only when the roster changes).
// The host clicks a chip to make that person a DJ, or to take it back.
function renderPeople() {
  // Host always first, then you, then everyone else (in the order they joined)
  const hostId = ownerId();
  const people = everyone().slice().sort((a, b) => (b.id === hostId) - (a.id === hostId) || (b.id === S.me.id) - (a.id === S.me.id));
  const rk = people.map(p => p.id + p.role).join(',');
  const row = $('#peopleRow');
  if (rk !== rosterKey) {
    rosterKey = rk;
    row.textContent = '';
    people.forEach(p => {
      const chip = document.createElement('button');
      chip.className = 'person'; chip.dataset.id = p.id;
      const av = document.createElement('span'); av.className = 'av';
      const avf = f4t.createClientIframe('avatar', p.id, { width: '34px', height: '34px' });
      avf.setAttribute('scrolling', 'no'); av.append(avf);
      const badge = document.createElement('span'); badge.className = 'badge'; av.append(badge);
      const nm = document.createElement('span'); nm.className = 'nm';
      nm.append(f4t.createClientIframe('name', p.id, { fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', fontSize: '12.5px', fontWeight: '500', color: '#c5c9d2', whiteSpace: 'nowrap',
                                                         overflow: 'hidden', textOverflow: 'ellipsis', width: '100%' }));
      nm.firstChild.setAttribute('scrolling', 'no');
      // the hover bubble in big video has its own name frame with the name CENTRED (we can't measure the name inside
      // Free4Talk's frame to size the bubble, so it has a fixed width and the name sits in the middle of it)
      const tip = document.createElement('span'); tip.className = 'tipnm';
      tip.append(f4t.createClientIframe('name', p.id, { fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', fontSize: '12.5px', fontWeight: '600', color: '#e8e9ed', whiteSpace: 'nowrap',
                                                        overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'center', width: '100%' }));
      tip.firstChild.setAttribute('scrolling', 'no');
      const dev = document.createElement('span'); dev.className = 'dev';
      chip.append(av, nm, dev, tip);
      // Big video shows avatars only: the name appears in a bubble just above the avatar on hover
      chip.addEventListener('mouseenter', () => {
        if (!document.body.classList.contains('full')) return;
        const r = av.getBoundingClientRect();
        tip.style.left = Math.max(6, Math.min(innerWidth - 136, r.left + r.width / 2 - 65)) + 'px';
        tip.style.top = Math.max(6, r.top - 36) + 'px';
        chip.classList.add('tip');
      });
      chip.addEventListener('mouseleave', () => chip.classList.remove('tip'));
      row.append(chip);
    });
  }
  const host = ownerId(), list = djs(), editable = isOwner() && S.ready;
  $('#people').classList.toggle('can-edit', editable);
  row.querySelectorAll('.person').forEach(chip => {
    const id = chip.dataset.id, isHost = id === host, isDj = !isHost && list.includes(id), me = id === S.me.id;
    chip.classList.toggle('host', isHost); chip.classList.toggle('dj', isDj); chip.classList.toggle('me', me);
    const tv = !!S.game.tv, what = tv ? 'the channel' : 'the music';
    chip.querySelector('.badge').textContent = isHost ? 'HOST' : isDj ? (tv ? 'CO-HOST' : 'DJ') : '';
    chip.classList.toggle('cohost', isDj && tv);
    const d = S.game.devs && S.game.devs[id], dev = chip.querySelector('.dev');
    if (dev.dataset.d !== (d || '')) { dev.dataset.d = d || ''; dev.innerHTML = d === 'm' ? ICONS.phone : d === 'd' ? ICONS.laptop : ''; }
    dev.setAttribute('aria-label', d === 'm' ? 'On Phone' : d === 'd' ? 'On Desktop' : '');
    chip.title = (me ? 'You' : '') + (isHost ? (me ? ' · ' : '') + 'Host' : isDj ? (me ? ' · ' : '') + `${tv ? 'Co‑host' : 'DJ'}: can change ${what}` : '')
      + (editable && !me ? (isDj ? `\nClick to stop them changing ${what}` : `Click to let them change ${what} (${djWord()})`) : '');
  });
  $('#peopleCount').textContent = `${S.game.tv ? 'Watching' : 'Listening'} · ${people.length}`;
  $('#setBox').hidden = !editable;
  if (!editable) closeSettings();
  $('#peopleHint').textContent = !S.ready ? '' : S.game.tv ? (isOwner() ? (people.length > 1 ? 'Click avatar to make them co‑host' : '')
      : list.includes(S.me.id) ? 'You\'re a co‑host' : 'Host & co‑hosts pick the channel')
    : plMode() ? (isOwner() ? 'Playlist on: DJs are paused' : 'Playlist on: just listen')
    : isOwner() ? (people.length > 1 ? 'Click avatar to make them DJ' : '')
    : list.includes(S.me.id) ? 'You\'re a DJ' : 'Host & DJs change the music';
}
// ---- Host settings: ⚙ at the bottom left, only for the host ----
// each setting: a switch row; hovering it explains what it does (our hover card, like song titles)
function settingRow(icon, label, on, tip, onClick) {
  const row = document.createElement('button'); row.type = 'button'; row.className = 'set-row';
  row.setAttribute('role', 'switch'); row.setAttribute('aria-checked', String(on));
  const lab = document.createElement('span'); lab.className = 'set-lab';
  if (icon) { const ic = document.createElement('span'); ic.className = 'set-ico'; ic.innerHTML = icon; lab.append(ic); }
  const b = document.createElement('b'); b.textContent = label; lab.append(b);
  const sw = document.createElement('span'); sw.className = 'switch' + (on ? ' on' : '');
  row.append(lab, sw);
  row.addEventListener('pointerenter', () => showTip(row, tip, null, ''));
  row.addEventListener('pointerleave', hideBy);
  row.addEventListener('click', () => { hideBy(); onClick(); });
  return row;
}
const FAIR_KEY = 'geoPlayerF4T.fairQueue';
// ---- Refresh player (host ⚙): reload GEO Player to get the newest version while the room carries on ----
// The host's browser holds the room: before reloading it keeps the whole state for 2 minutes (sessionStorage), and
// the reloaded player takes it back (takeResume), position moved on by the reload time. Free4Talk's guide says the
// app sends READY once: if Free4Talk doesn't answer the reloaded player, a note asks to close and reopen GEO Player
// (the kept state still applies then, so the music carries on).
const RESUME_KEY = 'geoPlayerF4T.resume', REFRESHING_KEY = 'geoPlayerF4T.refreshing';
const sess = {
  get: k => { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { sessionStorage.setItem(k, v); } catch (e) {} },
  del: k => { try { sessionStorage.removeItem(k); } catch (e) {} },
};
function refreshPlayer() {
  if (isOwner() && S.ready) {
    if (plMode()) rememberPl();
    sess.set(RESUME_KEY, JSON.stringify({ at: Date.now(), game: snapshot(), jam: jamStash, trend: trendPl }));
  }
  sess.set(REFRESHING_KEY, String(Date.now()));
  const u = new URL(location.href);
  u.searchParams.set('r', Date.now().toString(36));   // a new address = the newest files, not a cached copy
  location.replace(u.toString());
}
function takeResume() {
  const raw = sess.get(RESUME_KEY);
  sess.del(RESUME_KEY);
  try { const r = raw && JSON.parse(raw); return r && r.game && Array.isArray(r.game.queue) && Date.now() - r.at < 120000 ? r : null; }
  catch (e) { return null; }
}
(() => {
  const at = Number(sess.get(REFRESHING_KEY)) || 0;
  sess.del(REFRESHING_KEY);
  if (at && Date.now() - at < 30000) setTimeout(() => {
    if (!S.ready) note('GEO Player is updated, but Free4Talk didn\'t reconnect it. Close and reopen GEO Player to finish: the music carries on where it was.', true);
  }, 7000);
})();
// ---- Backup (⚙ Export / Import): everything GEO Player keeps in this browser, as one JSON file ----
// Playlists, MyTV channels and lists, favourites, DJs and DJ passes, settings, volume... (the keys starting with
// geoPlayerF4T.), so clearing browser data or changing computer loses nothing. Caches that refill by themselves
// (video/channel info, the search server) are left out. Import writes the file's keys back (others stay as they
// are) and reloads the player so it reads them; the room carries on (Refresh player).
const BK_PREFIX = 'geoPlayerF4T.', BK_SKIP = ['vinfo', 'chinfo', 'searchHost'];
function exportBackup() {
  const data = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(BK_PREFIX) && !BK_SKIP.includes(k.slice(BK_PREFIX.length))) data[k] = localStorage.getItem(k);
    }
  } catch (e) {}
  const text = JSON.stringify({ app: 'GEO Player', backup: 1, at: new Date().toISOString(), data }, null, 1);
  const name = 'geo-player-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  try {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) {}
  const n = Object.keys(data).length;
  if (!n) { status('Nothing to back up yet.', false, 6000); return 'none'; }
  if (window.top === window) { status(`Backup saved: ${name}`, false, 6000); return 'saved'; }
  // Inside Free4Talk the app's frame may not download files (no allow-downloads), and nothing tells us whether the
  // download above went through: the backup is also copied, ready to paste into a text file.
  const copied = copyText(text);
  if (copied) return 'copied';   // (the Backup row shows how to save it)
  showBackupText(text, name);
  return 'box';
}
// last resort: the backup in a box, already selected, to copy with Ctrl+C (or long-press on a phone)
function showBackupText(text, name) {
  const old = document.querySelector('.bk-out'); if (old) old.remove();
  const box = document.createElement('div'); box.className = 'bk-out';
  const p = document.createElement('p');
  p.textContent = `Copy all of this (Ctrl+C), paste it into Notepad and save it as ${name}`;
  const ta = document.createElement('textarea'); ta.readOnly = true; ta.value = text; ta.spellcheck = false;
  const close = document.createElement('button'); close.type = 'button'; close.className = 'bk-btn'; close.textContent = 'Close';
  close.addEventListener('click', () => box.remove());
  box.append(p, ta, close); document.body.append(box);
  ta.focus(); ta.select();
}
function importBackup(file) {
  if (!file) return;
  if (file.size > 4e6) { status('Not imported: that file is too big to be a GEO Player backup.', true); return; }
  file.text().then(text => {
    let j = null; try { j = JSON.parse(text); } catch (e) {}
    const data = j && j.app === 'GEO Player' && j.data && typeof j.data === 'object' ? j.data : null;
    const keys = data ? Object.keys(data).filter(k => k.startsWith(BK_PREFIX) && typeof data[k] === 'string'
      && !BK_SKIP.includes(k.slice(BK_PREFIX.length))) : [];
    if (!keys.length) { status('Not imported: this isn\'t a GEO Player backup file.', true); return; }
    try { for (const k of keys) localStorage.setItem(k, data[k]); }
    catch (e) { status('Not imported: this browser refused to save it (storage full or blocked).', true); return; }
    status('Backup imported. Reloading the player…');
    setTimeout(refreshPlayer, 900);
  }, () => status('Not imported: the file could not be read.', true));
}
function backupRow() {
  const row = document.createElement('div'); row.className = 'set-row set-bk';
  const lab = document.createElement('span'); lab.className = 'set-lab';
  const ic = document.createElement('span'); ic.className = 'set-ico'; ic.innerHTML = ICONS.backup; lab.append(ic);
  const b = document.createElement('b'); b.textContent = 'Backup'; lab.append(b);
  const btns = document.createElement('span'); btns.className = 'bk-btns';
  const ex = document.createElement('button'); ex.type = 'button'; ex.className = 'bk-btn'; ex.textContent = 'Export';
  const im = document.createElement('button'); im.type = 'button'; im.className = 'bk-btn'; im.textContent = 'Import';
  const file = document.createElement('input'); file.type = 'file'; file.accept = '.json,.txt,application/json,text/plain'; file.hidden = true;
  // under the row: a short line that slides in after Export, then fades away
  const note = document.createElement('span'); note.className = 'bk-note'; note.setAttribute('role', 'status');
  let noteT = 0, btnT = 0;
  ex.addEventListener('click', () => {
    hideBy();
    const r = exportBackup();
    if (r !== 'copied' && r !== 'saved') return;
    // the button: a quick pop, then a green tick (drawn in) for 2 s
    clearTimeout(btnT);
    if (!ex.classList.contains('done')) ex.style.minWidth = ex.offsetWidth + 'px';   // same size: the row doesn't move
    ex.classList.remove('done'); void ex.offsetWidth; ex.classList.add('done');
    ex.innerHTML = OK_ICO; ex.setAttribute('aria-label', r === 'copied' ? 'Copied' : 'Saved');
    btnT = setTimeout(() => { ex.classList.remove('done'); ex.textContent = 'Export'; ex.removeAttribute('aria-label'); ex.style.minWidth = ''; }, 2200);
    const day = new Date().toISOString().slice(0, 10);
    note.innerHTML = r === 'copied'
      ? '<b>Backup copied to the clipboard.</b> Paste it into Notepad and save it as <i>geo-player-backup-' + day + '.json</i>'
      : '<b>Backup saved</b> in your downloads.';
    clearTimeout(noteT);
    note.classList.remove('show'); void note.offsetWidth; note.classList.add('show');
    noteT = setTimeout(() => note.classList.remove('show'), 7000);
  });
  im.addEventListener('click', () => { hideBy(); file.value = ''; file.click(); });
  file.addEventListener('change', () => { closeSettings(); importBackup(file.files && file.files[0]); });
  btns.append(ex, im, file);
  row.append(lab, btns, note);
  const tip = (el, t) => { el.addEventListener('pointerenter', () => showTip(el, t, null, '')); el.addEventListener('pointerleave', hideBy); };
  tip(lab, 'Your playlists, MyTV channels, favourites, DJs and settings are kept only in this browser. Export saves them all in one file; Import brings them back after clearing browser data or on another computer.');
  tip(ex, 'Save everything as a .json file (inside Free4Talk it is copied: paste it into Notepad and save)');
  tip(im, 'Pick a GEO Player backup file to bring everything back');
  return row;
}
// a one-click row in the settings menu (no switch)
function actionRow(icon, label, tip, onClick) {
  const row = document.createElement('button'); row.type = 'button'; row.className = 'set-row set-action';
  const lab = document.createElement('span'); lab.className = 'set-lab';
  const ic = document.createElement('span'); ic.className = 'set-ico'; ic.innerHTML = icon; lab.append(ic);
  const b = document.createElement('b'); b.textContent = label; lab.append(b);
  row.append(lab);
  row.addEventListener('pointerenter', () => showTip(row, tip, null, ''));
  row.addEventListener('pointerleave', hideBy);
  row.addEventListener('click', () => { hideBy(); onClick(); });
  return row;
}
function buildSettings() {
  const m = $('#setMenu'); m.textContent = '';
  const head = document.createElement('div'); head.className = 'set-head'; head.textContent = 'Host settings'; m.append(head);
  m.append(settingRow(ICONS.fair, 'Fair queue', !!S.game.fair,
    'On: new songs take turns between the people who add them (one song each, then the next round), so nobody\'s ' +
    'songs play ten in a row. Songs already in the queue stay where they are. Jam Session only.',
    () => {
      S.game.fair = !S.game.fair; store.set(FAIR_KEY, S.game.fair ? '1' : '0');
      S.game.version += 1; broadcastState(); buildSettings(); render();
      status(S.game.fair ? 'Fair queue on: new songs take turns between the people adding them.' : 'Fair queue off: new songs go to the end.');
    }));
  m.append(settingRow(ICONS.dj, 'Keep DJs for good', keepDjs(),
    'On: the people you make DJ stay DJ, even when they come back another day. Off: they stay DJ until midnight.',
    () => {
      store.set(DJ_KEEP_KEY, keepDjs() ? '0' : '1'); saveDjs(); buildSettings();
      status(keepDjs() ? 'Your DJs stay DJ until you remove them.' : 'Your DJs stay DJ until midnight.');
    }));
  m.append(backupRow());
  m.append(actionRow(ICONS.tour, 'Take the tour',
    'A quick step-by-step look at what GEO Player can do, part by part. Only you see it.',
    () => { closeSettings(); if (typeof startTour === 'function') startTour(); }));
  m.append(actionRow(ICONS.refresh, 'Refresh player',
    'Reloads GEO Player with its newest version. The music carries on for everyone: the queue, the place in the song ' +
    'and the DJs come back as they were. Your own sound needs one tap on the video again after it.',
    () => { closeSettings(); status('Refreshing…'); refreshPlayer(); }));
}
const closeSettings = () => { $('#setMenu').hidden = true; $('#setBtn').classList.remove('open'); };
$('#setBtn').innerHTML = ICONS.gear;
$('#setBtn').addEventListener('click', () => {
  if (!$('#setMenu').hidden) { closeSettings(); return; }
  buildSettings(); $('#setMenu').hidden = false; $('#setBtn').classList.add('open');
});
document.addEventListener('pointerdown', e => { if (!$('#setMenu').hidden && !$('#setBox').contains(e.target)) closeSettings(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#setMenu').hidden) closeSettings(); });

// ---- Phones: fold / unfold the queue (button above it; only shown under 641px wide) ----
const QFOLD_KEY = 'geoPlayerF4T.queueFolded';
function setQueueFold(folded) {
  document.body.classList.toggle('q-folded', folded);
  $('#qToggle').setAttribute('aria-expanded', String(!folded));
  $('#qToggle').title = folded ? 'Show the queue' : 'Hide the queue';
}
$('#qChev').innerHTML = ICONS.caret;
setQueueFold(store.get(QFOLD_KEY) === '1');
$('#qToggle').addEventListener('click', () => {
  const folded = !document.body.classList.contains('q-folded');
  store.set(QFOLD_KEY, folded ? '1' : '0'); setQueueFold(folded);
});

// hovering the phone / computer icon: "On Phone" / "On Desktop" in our hover card
$('#peopleRow').addEventListener('mouseover', e => {
  const dev = e.target.closest('.dev');
  if (dev && dev.dataset.d) showTip(dev, dev.dataset.d === 'm' ? 'On Phone' : 'On Desktop');
});
$('#peopleRow').addEventListener('mouseout', e => { if (e.target.closest('.dev')) hideBy(); });
$('#peopleRow').addEventListener('click', e => {
  const chip = e.target.closest('.person');
  if (!chip || !isOwner() || chip.dataset.id === S.me.id) return;
  act({ type: 'SET_DJ', id: chip.dataset.id, on: !djs().includes(chip.dataset.id) });
});

// Timeline + blocked-autoplay check, twice a second (no per-frame work)
setInterval(() => {
  if (S.game.last && $('#lastAgo')) $('#lastAgo').textContent = '· ' + agoText(S.game.last.at);
  syncPlayer();
  holdTick();
  infoTick();
  markChapters();
  const item = curItem(), d = duration();
  const st = ytState(), now = performance.now();
  if (!seeking) {
    const p = item ? (st === YS.PLAYING || st === YS.PAUSED ? yt.getCurrentTime() : expected()) : 0;
    $('#cur').textContent = fmt(p);
    $('#dur').textContent = fmt(d);
    seekBar.value = d ? Math.round((p / d) * 1000) : 0;
    paintRange(seekBar, d ? (p / d) * 100 : 0);
  }
  seekBar.disabled = !d || !iCanControl();

  // The browser may refuse to start sound until this person taps the video once.
  // Until then the video itself takes taps (no shield) and a hint is shown.
  const shouldPlay = item && S.game.playing && !hostGone();
  if (shouldPlay && st !== YS.PLAYING && st !== YS.BUFFERING) { if (!notPlayingSince) notPlayingSince = now; }
  else notPlayingSince = 0;
  // Refused to start with sound: start it muted instead (browsers allow that), in sync, and ask for one tap.
  // Someone who already tapped has the browser's permission: a song that's slow to start is just loading, so wait
  // much longer before calling it a block (muting + restarting it made every song change slow, with a false message).
  const lockAfter = !joined ? 1500 : st === YS.UNSTARTED ? 7000 : 3000;
  if (!soundLocked && notPlayingSince && now - Math.max(notPlayingSince, joined ? loadAt : 0) > lockAfter && ytReady) {
    soundLocked = true;
    yt.mute();
    cmd(() => { yt.seekTo(expected(), true); yt.playVideo(); });
  }
  // A slow-loading new song looks like a block. Someone who already joined has the browser's permission, so once the
  // muted copy plays, try the sound once per song: if the browser really refuses, it pauses and we lock again (hint stays).
  if (soundLocked && joined && st === YS.PLAYING && unlockTried !== loadedId && now - lastCmd > 800) {
    unlockTried = loadedId; soundLocked = false; applyVolume(); render();
  }
  const blocked = !!notPlayingSince && now - notPlayingSince > lockAfter + 2500;   // even muted play failed
  const askTap = !!item && (soundLocked || blocked);
  // A click into YouTube's player leaves it focused (works even when our page never had focus, unlike 'blur')
  const fe = document.activeElement;
  if (!joined && fe && fe.id === 'ytFrame') markJoined();
  // ...then take the keyboard back (YouTube's keys are off, so Space / arrows would go nowhere). This also makes the
  // next tap into YouTube fire our 'blur' again, so a later "tap for sound" is still noticed.
  if (joined && fe && fe.id === 'ytFrame') { fe.blur(); document.body.focus({ preventScroll: true }); }
  // Browsers that already play with sound (no block) don't need the prompt
  if (!joined && st === YS.PLAYING && !soundLocked && !muted && volume > 0 && S.displayMode !== 'MINIMIZED' && !yt.isMuted()) joined = true;
  // only with a song: the click must land on YouTube's own player (the only way the browser allows sound here),
  // and with an empty queue that player is hidden (.no-song), so the button would do nothing
  $('#joinBox').hidden = joined || !ytReady || !item;
  // The small hint only when the sound is REALLY off: playing muted after the automatic unmute try failed, or not
  // playing at all. A song that's just loading shows the spinner, no message.
  const reallyMuted = soundLocked && st === YS.PLAYING && unlockTried === loadedId && now - lastCmd > 1500;
  $('#tapHint').hidden = !joined || !item || !(reallyMuted || blocked);
  // while waiting for that tap, taps must reach YouTube's video itself (no shield over it)
  $('#ytShield').hidden = !item || !joined || askTap || st === YS.CUED || st === YS.UNSTARTED;
  // Our cover (thumbnail) whenever the video isn't actually playing: hides YouTube's title, "More videos", red button.
  const poster = $('#ytPoster');
  // Loader: the music should be playing but this copy hasn't started yet (new song, seek, slow connection, stuck load).
  // Shown after half a second so short hiccups don't flash; a play button instead once the browser needs a tap.
  if (shouldPlay && st !== YS.PLAYING) { if (!waitSince) waitSince = now; } else waitSince = 0;
  const loading = !!waitSince && now - waitSince > 500 && !blocked;
  // Paused by the host/DJ partway into the song: keep the frozen frame (a chart, lyrics...), not the thumbnail.
  // YouTube's pause extras (title bar, "More videos") sit at the iframe's edges, which fitYt() already clips.
  const frozen = st === YS.PAUSED && !S.game.playing && yt.getCurrentTime() > 0.5;
  poster.hidden = !item || st === YS.PLAYING || frozen || (st === YS.BUFFERING && !loading);
  poster.classList.toggle('loading', loading);
  // YouTube sometimes hangs in "buffering" after a song switch: give it a nudge every 6 s.
  if (st === YS.BUFFERING && shouldPlay) { if (!bufSince) bufSince = now; } else bufSince = 0;
  // the gap doubles each time (6, 12, 24, 30 s) so a slow connection gets the time to load instead of a restart
  if (st === YS.PLAYING) bufGap = 6000;
  if (bufSince && now - bufSince > bufGap && now - lastCmd > bufGap) {
    bufSince = now; bufGap = Math.min(bufGap * 2, 30000);
    // re-kick it where it is (jumping further on would throw away what it has loaded); far behind: jump ahead
    if (expected() - yt.getCurrentTime() > 10) catchSeek(now);
    else { const here = yt.getCurrentTime(); cmd(() => { yt.seekTo(here, true); yt.playVideo(); }); }
  }
  // subtitles: open the frame only once YouTube's title bar has gone (see ccOpen)
  if (st === YS.PLAYING) { if (!ytPlayingAt) ytPlayingAt = now; } else ytPlayingAt = 0;
  const wantCc = ccWanted() && !!item, open = wantCc && !!ytPlayingAt && now - ytPlayingAt > CC_DELAY;
  if (open !== ccOpen) { ccOpen = open; fitSig = ''; fitYt(); }
  if (open || !wantCc) ccNoteArm = false;
  $('#ccNote').hidden = !(ccNoteArm && wantCc && st === YS.PLAYING && !open);
  const narrow = $('#video').classList.contains('narrow');
  if (item && poster.dataset.id !== item.id + narrow) {
    poster.dataset.id = item.id + narrow;
    // narrow videos (Shorts, 4:3, square): the thumbnail in its own shape (oar2 = original aspect ratio) on top of the
    // usual one, which shows if oar2 is missing
    poster.style.backgroundImage = (narrow ? `url("https://i.ytimg.com/vi/${item.id}/oar2.jpg"), ` : '') + `url("https://i.ytimg.com/vi/${item.id}/hqdefault.jpg")`;
  }
  if (!S.game.tv) document.body.classList.toggle('is-playing', !!shouldPlay && st === YS.PLAYING);
}, 500);

applyVolume();
f4t.sendReady();
render();

// ---- YouTube search (free public Piped / Invidious servers, no key) ---------------------------------------------
// They come and go, so we try them in turn and remember the last one that answered.
const SEARCH_HOSTS = [
  ['piped', 'https://api.piped.private.coffee'], ['piped', 'https://pipedapi.ducks.party'], ['piped', 'https://pipedapi.orangenet.cc'],
  ['inv', 'https://invidious.f5.si'], ['inv', 'https://iv.melmac.space'], ['piped', 'https://pipedapi.kavin.rocks'],
];
const SEARCH_KEY = 'geoPlayerF4T.searchHost';
var searchSeq = 0, searchSel = -1, searchItems = [];   // var: render() may close the search before this line runs
async function searchHost([kind, base], q) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const url = kind === 'piped' ? `${base}/search?q=${encodeURIComponent(q)}&filter=videos` : `${base}/api/v1/search?q=${encodeURIComponent(q)}&type=video`;
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) return null;
    const j = await r.json();
    const raw = kind === 'piped' ? (j && j.items) : j;
    if (!Array.isArray(raw)) return null;
    return raw.map(v => kind === 'piped'
      ? { id: (String(v.url || '').match(/v=([\w-]{11})/) || [])[1], title: v.title, by: v.uploaderName, len: v.duration, sh: !!v.isShort }
      : { id: v.videoId, title: v.title, by: v.author, len: v.lengthSeconds, sh: false })
      .filter(v => v.id && YT_ID.test(v.id) && typeof v.title === 'string' && v.len > 0);
  } catch (e) { return null; } finally { clearTimeout(timer); }
}
async function ytSearch(q) {
  const last = store.get(SEARCH_KEY);
  const hosts = [...SEARCH_HOSTS].sort((a, b) => (b[1] === last) - (a[1] === last));
  for (const h of hosts) {
    const res = await searchHost(h, q);
    if (res && res.length) { store.set(SEARCH_KEY, h[1]); return res.slice(0, 8); }
  }
  return null;
}
function closeSearch() { searchSeq++; searchItems = []; searchSel = -1; const d = $('#searchDrop'); d.hidden = true; d.textContent = ''; }
function searchMsg(text) {
  const d = $('#searchDrop'); d.textContent = '';
  const m = document.createElement('div'); m.className = 'sd-msg'; m.textContent = text; d.append(m); d.hidden = false;
}
async function runSearch(q) {
  q = q.trim().slice(0, 120);
  if (!q) return;
  status('');
  const seq = ++searchSeq;
  searchMsg('Searching YouTube…');
  const res = await ytSearch(q);
  if (seq !== searchSeq) return;
  if (!res) { searchMsg('Search isn\'t available right now. Paste a YouTube link instead.'); return; }
  const d = $('#searchDrop'); d.textContent = '';
  searchItems = res; searchSel = -1;
  const suggest = !iCanControl();
  res.forEach((v, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'sd-item'; b.setAttribute('role', 'option');
    const th = document.createElement('span'); th.className = 'sd-thumb';
    const img = document.createElement('img'); img.alt = ''; img.src = `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`; th.append(img);
    const tx = document.createElement('span'); tx.className = 'sd-text';
    const t = document.createElement('span'); t.className = 'sd-title'; t.textContent = v.title;
    const m = document.createElement('span'); m.className = 'sd-meta'; m.textContent = [v.by, fmt(v.len)].filter(Boolean).join(' · ');
    tx.append(t, m);
    const add = document.createElement('span'); add.className = 'sd-add'; add.textContent = suggest ? 'Suggest' : 'Add';
    b.append(th, tx, add);
    b.title = v.title;
    b.addEventListener('mousedown', e => e.preventDefault());   // keep the focus in the box
    b.addEventListener('click', () => pickResult(i));
    d.append(b);
  });
  d.hidden = false;
}
function pickResult(i) {
  const v = searchItems[i]; if (!v) return;
  addVideo(v.id, { sh: v.sh, title: v.title });
}
// arrows move through the results, Enter picks, Escape closes
function searchKeys(e) {
  const d = $('#searchDrop');
  if (d.hidden) return false;
  if (e.key === 'Escape') { e.preventDefault(); closeSearch(); return true; }
  const items = [...d.querySelectorAll('.sd-item')];
  if (!items.length) return false;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    searchSel = (searchSel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((el, k) => el.classList.toggle('sel', k === searchSel));
    items[searchSel].scrollIntoView({ block: 'nearest' });
    return true;
  }
  if (e.key === 'Enter' && searchSel >= 0) { e.preventDefault(); pickResult(searchSel); return true; }
  return false;
}
// typing new words closes old results; clicking outside closes them
$('#urlInput').addEventListener('input', () => { if (!$('#searchDrop').hidden) closeSearch(); });
document.addEventListener('mousedown', e => { if (!e.target.closest('#addBar')) closeSearch(); });
