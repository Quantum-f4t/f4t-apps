// GEO Player TV mode: the whole room watches live TV together (loaded after main.js, uses its globals).
// The host turns it on in settings (⚙). The host and DJs pick the channel; everyone else watches.
// Shared state: S.game.tv = null (music) | { ch: null | { n: name, l: logo url, k: category, u: [stream urls] } }.
// The channel list = tv.json (a curated, checked selection of iptv-org's public channels, built by tools/).
// Each copy plays the channel's HLS stream itself (hls.js; Safari plays HLS natively) at the live edge, so everyone
// sees the same thing within a few seconds. Free4Talk's iframe allows no autoplay with sound: the picture starts
// muted and one tap on "Tap for sound" (a click in OUR page) turns the sound on for the rest of the visit.
// Raw MPEG-TS links (.ts, or a link without .m3u8) play with mpegts.js, loaded only when needed.
const HLS_SRC = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.5/dist/hls.min.js';
const TS_SRC = 'https://cdn.jsdelivr.net/npm/mpegts.js@1.8.2/dist/mpegts.min.js';
const tvOn = () => !!S.game.tv;
const tvCh = () => (S.game.tv && S.game.tv.ch) || null;
let tvVid = $('#tvVideo');   // replaced by a fresh <video> on every channel switch (freshVideo)
let tvGuestWas = null;   // (renderTv: guest view of the directory, see body.tv-guest)
let tvSoundOn = false, tvHls = null, tvTs = null, tvTries = [], tvKey = '', tvTry = 0, tvState = 'idle', tvDir = null, tvDirLoading = false, tvCat = 'All';

// ---- owner: TV actions (called from applyAction) ----
const httpsUrl = (u, max = 500) => typeof u === 'string' && u.length <= max && /^https:\/\/[^\s"'<>]+$/.test(u);
function tvAction(a, fromId) {
  const g = S.game;
  if (a.type === 'TV') {                       // host only: switch the room to TV or back to music
    if (fromId !== S.me.id) return false;
    if (a.on) { if (g.tv) return false; setTimeline(expected()); g.tv = { ch: null }; g.playing = false; setLast(fromId, 'tvon'); }
    else { if (!g.tv) return false; g.tv = null; setLast(fromId, 'tvoff'); }
    return true;
  }
  if (a.type === 'CHANNEL') {                  // host or DJ: change the channel
    if (!g.tv || !mayControl(fromId)) return false;
    if (a.off) { if (!g.tv.ch) return false; g.tv = { ch: null }; setLast(fromId, 'choff'); return true; }   // channel removed: empty screen
    const c = a.ch || {};
    const u = Array.isArray(c.u) ? c.u.filter(x => httpsUrl(x)).slice(0, 4) : [];
    if (typeof c.n !== 'string' || !c.n.trim() || !u.length) return false;
    g.tv = { ch: { n: c.n.trim().slice(0, 60), l: httpsUrl(c.l, 400) ? c.l : '', k: typeof c.k === 'string' ? c.k.slice(0, 20) : '', u } };
    setLast(fromId, 'ch', g.tv.ch.n);
    return true;
  }
  return false;
}

// ---- playing the stream (every copy) ----
function loadLib(src, ready) {
  if (ready()) return Promise.resolve();
  return new Promise((ok, fail) => {
    const sc = document.createElement('script'); sc.src = src; sc.onload = ok; sc.onerror = fail; document.head.append(sc);
  });
}
const loadHls = () => loadLib(HLS_SRC, () => window.Hls);
const loadTs = () => loadLib(TS_SRC, () => window.mpegts);
// which player to try for a link: .m3u8 = HLS, .ts = MPEG-TS, anything else = HLS first, then MPEG-TS
function tvKinds(url) {
  let p = url; try { p = new URL(url).pathname; } catch (e) {}
  if (/\.m3u8?$/i.test(p)) return ['hls'];
  if (/\.(ts|mts|m2ts|mpegts)$/i.test(p)) return ['ts'];
  return ['hls', 'ts'];
}
// a link with no telling extension: ask the server what it sends (headers only, then hang up)
async function tvSniff(url) {
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 6000);
  try {
    const r = await fetch(url, { signal: ac.signal, referrerPolicy: 'no-referrer' });
    const type = (r.headers.get('content-type') || '').toLowerCase();
    ac.abort();
    if (/mpegurl/.test(type)) return ['hls'];
    if (/mp2t|mpegts|video\/mpeg|octet-stream/.test(type)) return ['ts', 'hls'];
  } catch (e) {} finally { clearTimeout(timer); }
  return ['hls', 'ts'];
}
function tvDrop() {
  if (tvHls) { try { tvHls.destroy(); } catch (e) {} tvHls = null; }
  if (tvTs) { try { tvTs.destroy(); } catch (e) {} tvTs = null; }
}
function tvStop() {
  tvDrop();
  tvVid.pause(); tvVid.removeAttribute('src'); tvVid.load();
  // a brand-new <video>: captions of the previous channel can't stay on screen (emptying the old tracks wasn't enough)
  freshVideo();
  tvKey = ''; tvState = 'idle';
}
function tvMsg(text) { $('#tvMsg').textContent = text; $('#tvMsg').hidden = !text; }
async function tvPlay(ch) {
  const key = ch.n + '|' + ch.u.join(' ');
  if (key === tvKey) return;
  tvStop(); tvKey = key; tvTry = 0;
  tvState = 'loading'; renderTvBits();
  const kinds = await Promise.all(ch.u.map(url => tvKinds(url).length > 1 ? tvSniff(url) : tvKinds(url)));
  if (key !== tvKey) return;
  tvTries = ch.u.flatMap((url, i) => kinds[i].map(kind => ({ url, kind })));
  tvStart(ch, key);
}
async function tvStart(ch, key) {
  if (key !== tvKey) return;
  const t = tvTries[tvTry];
  if (!t) { tvState = 'error'; tvMsg('This channel isn\'t working right now. Try another one.'); renderTvBits(); return; }
  const url = t.url;
  tvState = 'loading'; tvMsg(''); renderTvBits();
  const next = () => { if (key !== tvKey) return; tvTry++; tvDrop(); tvStart(ch, key); };
  if (t.kind === 'ts') { tvStartTs(url, key, next); return; }
  try { await loadHls(); } catch (e) {}
  if (key !== tvKey) return;
  if (window.Hls && Hls.isSupported()) {
    // subtitles / closed captions: read, drawn by us only when this person turned CC on (showCaptions)
    const h = new Hls({ maxBufferLength: 20, backBufferLength: 30, subtitleDisplay: false });
    tvHls = h;
    let started = false;
    h.on(Hls.Events.ERROR, (_, d) => { if (d && d.fatal && h === tvHls) { if (started && d.type === Hls.ErrorTypes.MEDIA_ERROR) h.recoverMediaError(); else next(); } });
    h.on(Hls.Events.MANIFEST_PARSED, () => { started = true; tvGo(); showCaptions(); });
    h.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, showCaptions);
    h.loadSource(url); h.attachMedia(tvVid);
  } else if (tvVid.canPlayType('application/vnd.apple.mpegurl')) {   // Safari / iPhone: HLS built in
    tvVid.src = url;
    tvVid.onerror = () => next();
    tvGo();
  } else { tvState = 'error'; tvMsg('This browser can\'t play live TV.'); renderTvBits(); }
}
// raw MPEG-TS: mpegts.js turns the stream into something the <video> can play, staying near the live edge
async function tvStartTs(url, key, next) {
  try { await loadTs(); } catch (e) {}
  if (key !== tvKey) return;
  if (!window.mpegts || !mpegts.isSupported()) { next(); return; }   // e.g. older iPhones: no way to play raw TS
  const p = mpegts.createPlayer({ type: 'mpegts', isLive: true, url },
    { enableStashBuffer: false, liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: 8, liveBufferLatencyMinRemain: 2 });
  tvTs = p;
  let started = false;
  p.on(mpegts.Events.ERROR, () => { if (p === tvTs) next(); });
  p.on(mpegts.Events.MEDIA_INFO, () => { if (p === tvTs && !started) { started = true; tvGo(); } });
  // nothing playable after 15 s (wrong format, or a dead stream that never errors): try the next link
  setTimeout(() => { if (p === tvTs && !started) next(); }, 15000);
  p.attachMediaElement(tvVid); p.load();
}
function tvGo() {
  tvApplyVolume();
  const p = tvVid.play();
  if (p && p.catch) p.catch(() => {
    // refused with sound: play muted (always allowed) and ask for the tap
    if (!tvVid.muted) { tvSoundOn = false; tvApplyVolume(); tvVid.play().catch(() => {}); renderTvBits(); }
  });
}
// ---- subtitles: a personal CC switch (off by default, remembered per browser) ----
// We draw them ourselves (#tvCap) instead of the browser: the browser showed roll-up TV captions twice and in a
// plain style. The chosen track stays 'hidden' (its cues are readable, nothing drawn) and each cuechange redraws:
// centred, the 2 newest lines, at the bottom. Style (4 looks) and size (3) are personal and remembered.
// Track choice: the newest English one, else the newest.
const CC_KEY = 'geoPlayerF4T.tvCc', CAP_STYLE_KEY = 'geoPlayerF4T.capStyle', CAP_SIZE_KEY = 'geoPlayerF4T.capSize';
const CAP_STYLES = ['White, shadow', 'Yellow, shadow', 'White on dark', 'Yellow on dark'];
const CAP_SIZES = ['Small', 'Medium', 'Large'], CAP_SCALE = [0.045, 0.058, 0.075];   // share of the picture's height
let ccOn = store.get(CC_KEY) === '1';
let capStyle = Math.min(3, Math.max(0, +store.get(CAP_STYLE_KEY) || 0));
let capSize = store.get(CAP_SIZE_KEY) === null ? 1 : Math.min(2, Math.max(0, +store.get(CAP_SIZE_KEY) || 0));
let capTrack = null;
function showCaptions() {
  const list = [...tvVid.textTracks].filter(t => t.kind === 'captions' || t.kind === 'subtitles');
  const pick = [...list].reverse().find(t => /^en/i.test(t.language || '')) || list[list.length - 1] || null;
  for (const t of tvVid.textTracks) t.mode = ccOn && t === pick ? 'hidden' : 'disabled';
  if (capTrack && capTrack !== pick) capTrack.oncuechange = null;
  capTrack = pick;
  if (pick) pick.oncuechange = renderCues;
  if (tvHls) {
    tvHls.subtitleDisplay = false;   // hls.js must not draw them either
    if (ccOn && tvHls.subtitleTrack === -1 && tvHls.subtitleTracks && tvHls.subtitleTracks.length) {
      const en = tvHls.subtitleTracks.findIndex(t => /^en/i.test(t.lang || ''));
      tvHls.subtitleTrack = en >= 0 ? en : 0;
    }
  }
  const b = $('#ccBtn');
  b.classList.toggle('on', ccOn);
  b.title = ccOn ? 'Subtitles on (only for you). Click to turn them off.' : 'Subtitles off (only for you). Click to turn them on, when available.';
  b.setAttribute('aria-pressed', String(ccOn));
  document.body.classList.toggle('cc-on', ccOn);
  paintCapButtons();
  renderCues();
}
// the 2 newest lines of what's on air now; roll-up captions repeat a line while it grows: keep only its longest form
function renderCues() {
  const box = $('#tvCap');
  const cues = ccOn && capTrack && capTrack.activeCues ? [...capTrack.activeCues].sort((x, y) => x.startTime - y.startTime) : [];
  const lines = [];
  for (const c of cues) {
    for (let ln of String(c.text || '').replace(/<[^>]*>/g, '').split('\n')) {
      ln = ln.replace(/\s+/g, ' ').trim();
      if (!ln) continue;
      const i = lines.findIndex(x => x === ln || ln.startsWith(x) || x.startsWith(ln));
      if (i >= 0) { if (ln.length > lines[i].length) lines[i] = ln; continue; }
      lines.push(ln);
    }
  }
  const show = lines.slice(-2);
  box.textContent = '';
  show.forEach(ln => { const sp = document.createElement('span'); sp.textContent = ln; box.append(sp); });
  box.hidden = !show.length;
}
function paintCapButtons() {
  const box = $('#tvCap');
  box.className = 'tv-cap cap-' + capStyle;
  const st = $('#ccStyleBtn'), sz = $('#ccSizeBtn');
  st.innerHTML = `<span class="cap-sample cap-${capStyle}">A</span>`;
  st.title = `Subtitle style: ${CAP_STYLES[capStyle]} (click for the next one)`;
  sz.title = `Subtitle size: ${CAP_SIZES[capSize]} (click for the next one)`;
  sz.dataset.size = capSize;
  fitCaptions();
}
function fitCaptions() {
  const h = $('#video').clientHeight || 300;
  $('#tvCap').style.fontSize = Math.max(11, Math.round(h * CAP_SCALE[capSize])) + 'px';
}
new ResizeObserver(fitCaptions).observe($('#video'));
$('#ccStyleBtn').addEventListener('click', () => {
  capStyle = (capStyle + 1) % 4; store.set(CAP_STYLE_KEY, String(capStyle)); paintCapButtons();
  status('Subtitles: ' + CAP_STYLES[capStyle].toLowerCase());
});
$('#ccSizeBtn').addEventListener('click', () => {
  capSize = (capSize + 1) % 3; store.set(CAP_SIZE_KEY, String(capSize)); paintCapButtons();
  status('Subtitle size: ' + CAP_SIZES[capSize].toLowerCase());
});
$('#ccBtn').addEventListener('click', () => {
  ccOn = !ccOn; store.set(CC_KEY, ccOn ? '1' : '0'); ccNoteArm = ccOn; showCaptions(); ytCaptions(true);
  status(ccOn ? (S.game.tv ? 'Subtitles on (only for you), when the channel has them.' : 'Subtitles on (only for you), when the video has them.') : 'Subtitles off.');
});
function bindVideo(v) {
  v.textTracks.addEventListener('addtrack', showCaptions);
  v.addEventListener('loadedmetadata', showCaptions);
  v.addEventListener('playing', () => { if (v !== tvVid) return; tvState = 'playing'; tvMsg(''); renderTvBits(); });
  v.addEventListener('waiting', () => { if (v === tvVid && tvState === 'playing') { tvState = 'loading'; renderTvBits(); } });
}
function freshVideo() {
  const v = document.createElement('video');
  v.className = 'tv-video'; v.id = 'tvVideo'; v.playsInline = true; v.setAttribute('playsinline', ''); v.muted = true;
  tvVid.replaceWith(v); tvVid = v; bindVideo(v); tvApplyVolume();
  if (capTrack) capTrack.oncuechange = null; capTrack = null; renderCues();
}
bindVideo(tvVid);
// volume is personal (main.js volume / muted); no sound while the app is minimized (Free4Talk rule)
function tvApplyVolume() {
  tvVid.volume = Math.max(0, Math.min(1, volume / 100));
  tvVid.muted = !tvSoundOn || muted || volume === 0 || S.displayMode === 'MINIMIZED';
}
$('#tvSound').addEventListener('click', () => {
  tvSoundOn = true;
  if (muted) { muted = false; store.set(MUTE_KEY, '0'); }
  applyVolume(); tvVid.play().catch(() => {}); renderTvBits();
});

// ---- channel directory (left column, under Watching) ----
async function loadDir() {
  if (tvDir || tvDirLoading) return;
  tvDirLoading = true;
  try { const r = await fetch('./tv.json?v=20261227a'); tvDir = await r.json(); }
  catch (e) { tvDir = null; $('#tvList').textContent = ''; $('#tvEmpty').textContent = 'The channel list couldn\'t be loaded.'; $('#tvEmpty').hidden = false; }
  tvDirLoading = false;
  buildCats(); buildList();
}
function buildCats() {
  const box = $('#tvCats'), keep = box.scrollLeft; box.textContent = '';   // (rebuilding mustn't jump back to the start)
  if (!tvDir) { catArrows(); return; }
  ['All', ...(iCanControl() ? ['MyTV'] : []), ...tvDir.cats].forEach(c => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'tv-cat' + (c === tvCat ? ' on' : ''); b.textContent = c;
    b.addEventListener('click', () => { tvCat = c; buildCats(); buildList(); });
    box.append(b);
  });
  box.scrollLeft = keep;
  catArrows();
}
// ‹ › on the category row: only the arrow(s) with more categories that way (start: ›, middle: both, end: ‹)
function catArrows() {
  const box = $('#tvCats'), max = box.scrollWidth - box.clientWidth;
  $('#tvCatsL').hidden = !(max > 2 && box.scrollLeft > 2);
  $('#tvCatsR').hidden = !(max > 2 && box.scrollLeft < max - 2);
}
$('#tvCatsL').innerHTML = stroke('m15 18-6-6 6-6');
$('#tvCatsR').innerHTML = stroke('m9 18 6-6-6-6');
[['#tvCatsL', -1], ['#tvCatsR', 1]].forEach(([sel, dir]) => $(sel).addEventListener('click', () => {
  const box = $('#tvCats'); box.scrollBy({ left: dir * Math.max(80, box.clientWidth * 0.7), behavior: 'smooth' });
}));
$('#tvCats').addEventListener('scroll', catArrows, { passive: true });
new ResizeObserver(catArrows).observe($('#tvCats'));
function logoImg(src, name) {
  const w = document.createElement('span'); w.className = 'tv-logo';
  const fb = () => { w.textContent = (name.match(/[A-Za-z0-9]/) || ['?'])[0].toUpperCase(); w.classList.add('fb'); };
  if (!src) { fb(); return w; }
  const img = document.createElement('img'); img.loading = 'lazy'; img.alt = ''; img.referrerPolicy = 'no-referrer'; img.src = src;
  img.onerror = () => { img.remove(); fb(); };
  w.append(img); return w;
}
// ---- MyTV: everyone's own channels (pasted https links, usually .m3u8), saved in this browser only ----
// Shown after "All", before News. Picking one (host / co-host) plays it for everyone like any channel.
const MYTV_KEY = 'geoPlayerF4T.myTv';
const isLink = v => /^https?:\/\/\S+$/i.test(v.trim());
function myTv() {
  try { const a = JSON.parse(store.get(MYTV_KEY) || '[]'); return Array.isArray(a) ? a.filter(c => c && typeof c.n === 'string' && httpsUrl(c.u)).slice(0, 50) : []; }
  catch (e) { return []; }
}
const saveMyTv = list => store.set(MYTV_KEY, JSON.stringify(list.slice(0, 50)));
// ---- MyTV playlists: a pasted M3U list link adds all its channels, shown only under MyTV (not in All).
// Saved in this browser: [{ n: list name, ch: [[name, logo, url]] }], max 5 lists, 1500 channels each.
const MYTV_LISTS_KEY = 'geoPlayerF4T.myTvLists';
function myLists() {
  try { const a = JSON.parse(store.get(MYTV_LISTS_KEY) || '[]'); return Array.isArray(a) ? a.filter(l => l && typeof l.n === 'string' && Array.isArray(l.ch)).slice(0, 5) : []; }
  catch (e) { return []; }
}
function saveLists(lists) {
  try { localStorage.setItem(MYTV_LISTS_KEY, JSON.stringify(lists.slice(0, 5))); return true; }
  catch (e) { return false; }   // browser storage full
}
const toHttps = u => /^http:\/\//i.test(u) ? 'https://' + u.slice(7).replace(/^([^/?#]+):80(?=[/?#]|$)/, '$1') : u;
// A channel list (not one HLS stream): #EXTINF entries and no #EXT-X- stream tags
const isM3uList = t => /^\uFEFF?#EXTM3U/i.test(t.trim()) && /#EXTINF/i.test(t) && !/#EXT-X-(TARGETDURATION|STREAM-INF|MEDIA-SEQUENCE)/i.test(t);
function parseM3u(text) {
  const out = [], seen = new Set();
  let info = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#EXTINF/i.test(line)) { info = line; continue; }
    if (line[0] === '#') continue;
    const url = toHttps(line);
    if (httpsUrl(url) && !seen.has(url)) {
      seen.add(url);
      const name = info ? (info.slice(info.lastIndexOf(',') + 1).trim() || (info.match(/tvg-name="([^"]*)"/i) || [])[1] || '') : '';
      const logo = info ? toHttps((info.match(/tvg-logo="([^"]*)"/i) || [])[1] || '') : '';
      out.push([(name || 'Channel ' + (out.length + 1)).slice(0, 80), httpsUrl(logo) ? logo : '', url]);
      if (out.length >= 1500) break;
    }
    info = null;
  }
  return out;
}
function importList(name, text) {
  const ch = parseM3u(text);
  if (!ch.length) { status('No channels found in that list (only https:// or http:// links are read).', true); return; }
  const lists = myLists().filter(l => l.n !== name);
  lists.unshift({ n: name.slice(0, 60), ch });
  if (!saveLists(lists.slice(0, 5))) { status('That list is too big to save in this browser.', true); return; }
  tvCat = 'MyTV'; $('#tvSearch').value = ''; $('#tvAddName').value = '';
  buildCats(); buildList();
  status(`“${name}”: ${ch.length} channel${ch.length > 1 ? 's' : ''} added to your MyTV (this browser only).` + (lists.length > 5 ? ' Your oldest list was removed (5 at most).' : ''));
}
// a pasted link: is it a whole channel list? (needs the server to allow reading it from another site)
async function fetchList(url) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 10000);
  try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) return null; const t = (await r.text()).slice(0, 5e6); return isM3uList(t) ? t : ''; }
  catch (e) { return null; } finally { clearTimeout(timer); }
}
const looksLikeList = u => /\.m3u(\?|#|$)/i.test(u) || /[?&](type|output)=m3u/i.test(u) || /m3u_plus/i.test(u);
async function addMyTv() {
  let url = $('#tvSearch').value.trim();
  const typedName = $('#tvAddName').value.trim();
  const listUrl = toHttps(url);
  if (httpsUrl(listUrl, 2000) && !/\.(ts|mp4)(\?|$)/i.test(listUrl)) {
    $('#tvAddBtn').disabled = true;
    const t = await fetchList(listUrl);
    $('#tvAddBtn').disabled = false;
    if (t) { let n = typedName; if (!n) { try { n = new URL(listUrl).hostname.replace(/^www\./, ''); } catch (e) { n = 'My list'; } } importList(n, t); return; }
    if (t === null && looksLikeList(listUrl)) {
      status('That list couldn\'t be read from here: its server doesn\'t allow other sites to read it.', true);
      return;
    }
  }
  // http:// can't play inside an https page (the browser blocks it): try the same link as https://
  const wasHttp = /^http:\/\//i.test(url);
  if (wasHttp) url = 'https://' + url.slice(7).replace(/^([^/?#]+):80(?=[/?#]|$)/, '$1');   // :80 is http's port
  if (!httpsUrl(url)) { status('That link can\'t be used here.', true); return; }
  const note = wasHttp ? ' Changed to https:// (browsers block http:// here): if it doesn\'t play, that server has no https.' : '';
  const list = myTv();
  let name = $('#tvAddName').value.trim().slice(0, 60);
  if (!name) { try { name = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { name = 'My channel'; } }
  if (!list.some(c => c.u === url)) list.unshift({ n: name, u: url });
  saveMyTv(list);
  $('#tvSearch').value = ''; $('#tvAddName').value = '';
  tvCat = 'MyTV'; buildCats(); buildList();
  if (iCanControl()) { act({ type: 'CHANNEL', ch: { n: name, k: 'MyTV', l: '', u: [url] } }); status(`“${name}” saved to MyTV and on for everyone.` + note); }
  else status(`“${name}” saved to your MyTV. Only the host and co‑hosts can put it on for everyone.` + note);
}
$('#tvAddBtn').addEventListener('click', addMyTv);
// Reorder your favorites: hold (mouse or finger) on a starred channel and drag it among the other starred ones
dragSort($('#tvList'), {
  row: '.tv-row',
  can: li => li.classList.contains('my-fav') && !document.querySelector('.tv-rename'),
  rows: () => [...$('#tvList').querySelectorAll('.tv-row.my-fav')],
  drop(li, before) {
    const name = li.dataset.n, list = [...myFavs()].filter(n => n !== name);
    // land in front of the row below; at the end = right after the last starred row shown
    const rs = [...$('#tvList').querySelectorAll('.tv-row.my-fav')].filter(r => r !== li);
    let at = before ? list.indexOf(before.dataset.n) : (rs.length ? list.indexOf(rs[rs.length - 1].dataset.n) + 1 : list.length);
    if (at < 0) at = list.length;
    list.splice(at, 0, name);
    store.set(FAV_KEY, JSON.stringify(list.slice(0, 200)));
    publishFavs();
  },
  after() { buildList(); },
});
$('#tvAddName').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addMyTv(); } });
// ---- Favorites: everyone stars channels for themselves (saved in this browser for good); starred ones come first.
// The host's own stars are shared with the room (S.game.tvFav, set only by the host's browser) and shown to guests and
// co-hosts as "Host's pick", also moved up; nobody else can change them.
const FAV_KEY = 'geoPlayerF4T.tvFav';
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z"/></svg>';
function myFavs() {
  try { const a = JSON.parse(store.get(FAV_KEY) || '[]'); return new Set(Array.isArray(a) ? a.filter(x => typeof x === 'string').slice(0, 200) : []); }
  catch (e) { return new Set(); }
}
const hostFavs = () => new Set(Array.isArray(S.game.tvFav) ? S.game.tvFav : []);
function publishFavs() {   // the host's browser shares its stars with the room
  if (!myPlayer || !isOwner() || !S.ready) return;
  const list = [...myFavs()].slice(0, 100);
  if (JSON.stringify(list) === JSON.stringify(S.game.tvFav || [])) return;
  S.game.tvFav = list; S.game.version += 1; broadcastState();
}
addEventListener('free4talk:ready', () => setTimeout(publishFavs, 0));
function toggleFav(name) {
  const f = myFavs(), on = !f.has(name);
  if (on) f.add(name); else f.delete(name);
  store.set(FAV_KEY, JSON.stringify([...f].slice(0, 200)));
  publishFavs(); buildList();
  status(on ? `“${name}” added to your favorites${myPlayer && isOwner() ? ' (everyone here sees your picks)' : ''}.` : `“${name}” removed from your favorites.`);
}
function buildList() {
  if (sortingNow) return;                 // (not mid-drag)
  const ul = $('#tvList'); ul.textContent = '';
  if (!tvDir) return;
  const raw = $('#tvSearch').value.trim(), link = isLink(raw);
  // a pasted link: offer "Add to MyTV" (with a name) instead of searching
  $('#tvAdd').hidden = !link;
  if (link && !$('#tvAddName').value) $('#tvAddName').placeholder = 'Name it (optional)';
  const q = link ? '' : raw.toLowerCase();
  const cur = tvCh();
  const mine = myTv().map(c => [c.n, 'MyTV', '', [c.u], true]);
  // imported M3U lists: only under MyTV (not in All)
  const lists = tvCat === 'MyTV' ? myLists() : [];
  const fromLists = lists.flatMap(l => l.ch.filter(x => Array.isArray(x) && typeof x[0] === 'string' && httpsUrl(x[2], 2000)).map(x => [x[0], 'MyTV', httpsUrl(x[1]) ? x[1] : '', [x[2]], false, l.n]));
  // your own channels live only under MyTV (not in All)
  const pool = tvCat === 'MyTV' ? [...mine, ...fromLists] : tvCat === 'All' ? tvDir.ch : tvDir.ch.filter(c => c[1] === tvCat);
  renderImport(lists);
  // starred first, in the order you starred them (or dragged them); then the host's picks in the host's order
  const fav = myFavs(), hfav = hostFavs(), rank = c => (fav.has(c[0]) ? 0 : hfav.has(c[0]) ? 1 : 2);
  const fi = new Map([...fav].map((n, i) => [n, i])), hi = new Map([...hfav].map((n, i) => [n, i]));
  const within = c => (fav.has(c[0]) ? fi.get(c[0]) : hfav.has(c[0]) ? hi.get(c[0]) : -1);
  const rows = pool.filter(c => !q || c[0].toLowerCase().includes(q)).map((c, i) => [c, i])
    .sort((a, b) => rank(a[0]) - rank(b[0]) || within(a[0]) - within(b[0]) || a[1] - b[1]).map(x => x[0]);
  // big lists: draw the first 300 (search finds the rest)
  const SHOW = 300;
  rows.slice(0, SHOW).forEach(c => {
    const li = document.createElement('li'); li.className = 'tv-row' + (c[4] ? ' mine' : '');
    if (cur && cur.n === c[0] && cur.u[0] === c[3][0]) li.classList.add('on');
    const nm = document.createElement('span'); nm.className = 'tv-name'; nm.textContent = c[0];
    li.title = c[4] ? c[0] + ' · MyTV · ' + c[3][0] : c[0] + ' · ' + c[1];
    li.append(logoImg(c[2], c[0]), nm);
    const mine = fav.has(c[0]);
    if (mine) { li.classList.add('my-fav'); li.dataset.n = c[0]; li.title += ' · hold and drag to reorder your favorites'; }
    if (hfav.has(c[0]) && !(myPlayer && isOwner())) {   // guests / co-hosts: the host's favorite
      const hb = document.createElement('span'); hb.className = 'tv-hostfav'; hb.textContent = 'Host\u2019s pick'; hb.title = 'One of the host\u2019s favorite channels';
      li.append(hb);
    }
    const st = document.createElement('button'); st.type = 'button'; st.className = 'tv-fav' + (mine ? ' on' : ''); st.innerHTML = STAR;
    st.title = mine ? 'Remove from your favorites' : 'Add to your favorites (moves it up, saved in this browser)';
    st.setAttribute('aria-pressed', String(mine));
    st.addEventListener('click', e => { e.stopPropagation(); toggleFav(c[0]); });
    li.append(st);
    if (c[1] === 'MyTV') {   // copy the stream link (the browser clipboard is blocked in Free4Talk: copyText falls back)
      const cp = document.createElement('button'); cp.type = 'button'; cp.className = 'tv-ren tv-copy'; cp.innerHTML = LINK_ICO; cp.title = 'Copy the stream link';
      cp.addEventListener('click', e => {
        e.stopPropagation();
        const url = c[3][0];
        const shown = () => { cp.innerHTML = OK_ICO; cp.classList.add('done'); setTimeout(() => { cp.innerHTML = LINK_ICO; cp.classList.remove('done'); }, 1500); };
        if (copyText(url)) { shown(); status('Stream link copied.'); return; }
        navigator.clipboard.writeText(url).then(() => { shown(); status('Stream link copied.'); }, () => status('Copy this link: ' + url));
      });
      li.append(cp);
    }
    if (c[1] === 'MyTV') {   // rename (your channels and imported ones)
      const ed = document.createElement('button'); ed.type = 'button'; ed.className = 'tv-ren'; ed.innerHTML = ICONS.pen; ed.title = 'Rename';
      ed.addEventListener('click', e => { e.stopPropagation(); startRename(li, nm, c); });
      li.append(ed);
    }
    if (c[4]) {   // remove from MyTV
      const del = document.createElement('button'); del.type = 'button'; del.className = 'tv-del'; del.innerHTML = ICONS.x; del.title = 'Remove from MyTV';
      del.addEventListener('click', e => { e.stopPropagation(); saveMyTv(myTv().filter(x => x.u !== c[3][0]));
        const cur = tvCh();
        // it was on screen: the host / co-host removing it stops it for everyone (empty screen)
        if (cur && cur.u.includes(c[3][0]) && iCanControl()) act({ type: 'CHANNEL', off: true });
        buildList(); });
      li.append(del);
    }
    li.addEventListener('click', () => {
      if (!iCanControl()) { status('Only the host and co‑hosts change the channel.'); return; }
      act({ type: 'CHANNEL', ch: { n: c[0], k: c[1], l: c[2], u: c[3] } });
    });
    ul.append(li);
  });
  if (rows.length > SHOW) {
    const more = document.createElement('li'); more.className = 'tv-more';
    more.textContent = `${SHOW} of ${rows.length} shown · search to find the others`;
    ul.append(more);
  }
  $('#tvEmpty').hidden = rows.length > 0 || link;
  $('#tvEmpty').textContent = q ? `No channel called “${raw}”.`
    : tvCat === 'MyTV' ? 'Paste a live TV link (.m3u8 or MPEG-TS) in the search box to add your own channel.' : 'No channels here.';
}
// Rename a MyTV channel in place (no browser prompt in Free4Talk): Enter / leaving the box saves, Escape cancels
function startRename(li, nm, c) {
  const inp = document.createElement('input'); inp.type = 'text'; inp.className = 'tv-rename'; inp.value = c[0]; inp.maxLength = 80;
  inp.setAttribute('aria-label', 'Channel name');
  nm.replaceWith(inp); li.classList.add('renaming'); inp.focus(); inp.select();
  let done = false;
  const finish = save => {
    if (done) return; done = true;
    const name = inp.value.trim().slice(0, 80);
    if (save && name && name !== c[0]) renameMyTv(c, name); else buildList();
  };
  ['click', 'pointerdown'].forEach(ev => inp.addEventListener(ev, e => e.stopPropagation()));
  inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finish(true); } if (e.key === 'Escape') finish(false); });
  inp.addEventListener('blur', () => finish(true));
}
function renameMyTv(c, name) {
  const url = c[3][0];
  if (c[4]) saveMyTv(myTv().map(x => (x.u === url ? { ...x, n: name } : x)));
  else {
    const lists = myLists();
    lists.forEach(l => { if (l.n === c[5]) l.ch.forEach(x => { if (x[2] === url) x[0] = name; }); });
    saveLists(lists);
  }
  const f = myFavs();   // a star follows the new name
  if (f.has(c[0])) { f.delete(c[0]); f.add(name); store.set(FAV_KEY, JSON.stringify([...f].slice(0, 200))); publishFavs(); }
  buildList(); status(`Renamed to “${name}”.`);
}
// MyTV bar: your imported lists (name · count · ✕)
function renderImport(lists) {
  const bar = $('#tvImport'), box = $('#tvLists');
  bar.hidden = tvCat !== 'MyTV' || !lists.length;   // only when you have imported lists
  if (bar.hidden) return;
  box.textContent = '';
  lists.forEach(l => {
    const chip = document.createElement('span'); chip.className = 'tv-listchip';
    const nm = document.createElement('span'); nm.className = 'tv-listname'; nm.textContent = l.n;
    const ct = document.createElement('span'); ct.className = 'tv-listcount'; ct.textContent = l.ch.length;
    const x = document.createElement('button'); x.type = 'button'; x.innerHTML = ICONS.x; x.title = `Remove the list “${l.n}” from MyTV`;
    x.addEventListener('click', () => {
      const cur = tvCh(), urls = new Set(l.ch.map(c => c[2]));
      saveLists(myLists().filter(o => o.n !== l.n));
      if (cur && cur.u.some(u => urls.has(u)) && iCanControl()) act({ type: 'CHANNEL', off: true });   // it was on screen
      buildList(); status(`The list “${l.n}” was removed from your MyTV.`);
    });
    chip.title = `${l.n} · ${l.ch.length} channels (imported list, this browser only)`;
    chip.append(nm, ct, x); box.append(chip);
  });
}
$('#tvSearch').addEventListener('input', buildList);
$('#tvSearch').addEventListener('keydown', e => {
  if (e.key === 'Escape') { $('#tvSearch').value = ''; buildList(); }
  if (e.key === 'Enter' && isLink($('#tvSearch').value)) { e.preventDefault(); $('#tvAddName').focus(); }
});

// ---- render (called from main.js render) ----
let tvWasOn = false, tvListKey = '';
function renderTv() {
  const on = tvOn();
  document.body.classList.toggle('tv', on);
  if (on !== tvWasOn) {
    tvWasOn = on;
    // TV uses the big-video layout (whatever the personal choice); leaving TV gives the personal choice back
    applyFull(on || store.get(FULL_KEY) === '1');
    if (on) loadDir(); else { tvStop(); tvMsg(''); }
  }
  if (!on) { renderTvBits(); return; }   // (hides the badge, messages, sound button, subtitles)
  const ch = tvCh();
  if (ch) tvPlay(ch); else if (tvKey) tvStop();
  // the list's "playing now" mark
  const lk = (ch ? ch.n + '|' + ch.u[0] : '') + '#' + (Array.isArray(S.game.tvFav) ? S.game.tvFav.join('|') : '');
  if (lk !== tvListKey && !document.querySelector('.tv-rename')) { tvListKey = lk; buildList(); }   // (not mid-rename)
  $('#tvDirHint').textContent = iCanControl() ? '' : 'Host & co‑hosts pick';
  // guests can't change the channel: no search / paste-a-link / MyTV for them (phones: no channel list at all, CSS)
  const guest = !iCanControl();
  if (guest !== tvGuestWas) {
    tvGuestWas = guest; document.body.classList.toggle('tv-guest', guest);
    if (guest) { $('#tvSearch').value = ''; if (tvCat === 'MyTV') tvCat = 'All'; }
    buildCats(); buildList();
  }
  $('#tvExit').hidden = !(isOwner() && S.ready);
  renderTvBits();
}
function renderTvBits() {
  const ch = tvCh(), on = tvOn();
  $('#tvBadge').hidden = !on || !ch;
  if (ch && $('#tvBadge').dataset.n !== ch.n) {
    $('#tvBadge').dataset.n = ch.n;
    const b = $('#tvBadgeLogo'); b.textContent = ''; b.append(logoImg(ch.l, ch.n));
    $('#tvBadgeName').textContent = ch.n;
  }
  $('#tvNone').hidden = !on || !!ch;
  $('#tvNone').textContent = iCanControl() ? 'Pick a channel on the left to start watching together.' : 'Waiting for the host or a co‑host to pick a channel…';
  $('#tvLoad').hidden = !on || !ch || tvState !== 'loading';
  $('#tvSound').hidden = !on || !ch || tvSoundOn || tvState === 'error';
  if (on) document.body.classList.toggle('is-playing', tvState === 'playing');
  if (!on) $('#tvCap').hidden = true;
}

// ---- TV on / off buttons (host): TV icon beside the Jam Session pill; "Exit TV" at the top of the channel list ----
$('#tvBtn').innerHTML = ICONS.tv + '<span>TV Mode</span>';
$('#tvBtn').addEventListener('click', () => { if (isOwner()) { act({ type: 'TV', on: true }); tvAutoStart(); } });
// Turning TV on starts a channel right away: the host's first favorite (in star order) if it still exists, else the
// list's first channel. Waits for the channel list if it isn't loaded yet.
async function tvAutoStart() {
  if (!tvDir) { await loadDir(); for (let i = 0; i < 40 && !tvDir && tvDirLoading; i++) await new Promise(r => setTimeout(r, 100)); }
  const g = S.game;
  if (!tvDir || !g.tv || g.tv.ch || !isOwner()) return;
  const lists = myLists().flatMap(l => l.ch.filter(x => Array.isArray(x) && typeof x[0] === 'string' && httpsUrl(x[2], 2000)).map(x => [x[0], 'MyTV', httpsUrl(x[1]) ? x[1] : '', [x[2]]]));
  const all = [...myTv().map(c => [c.n, 'MyTV', '', [c.u]]), ...lists, ...tvDir.ch];
  let c = null;
  for (const n of myFavs()) { c = all.find(x => x[0] === n); if (c) break; }
  c = c || tvDir.ch[0];
  if (c) act({ type: 'CHANNEL', ch: { n: c[0], k: c[1], l: c[2], u: c[3] } });
}
$('#tvExit').innerHTML = ICONS.jam + '<span>Exit TV</span>';
// ---- Hide sidebar (personal, wide windows): only the TV picture. H toggles it for good. While hidden, the mouse at
// the far left edge slides the sidebar in over the picture (a "peek"); it slides away when the mouse leaves it.
// The button then says "Show sidebar": clicking it (or H) keeps it open.
const SIDE_KEY = 'geoPlayerF4T.tvSide';
let sideOff = store.get(SIDE_KEY) === 'off', sidePeek = false;
const SIDE_HIDE = stroke('m11 17-5-5 5-5', 'm18 17-5-5 5-5'), SIDE_SHOW = stroke('m13 17 5-5-5-5', 'm6 17 5-5-5-5');   // « / »
function applySide() {
  document.body.classList.toggle('side-off', sideOff);
  document.body.classList.toggle('side-peek', sideOff && sidePeek);
  $('#tvSideBtn').innerHTML = sideOff ? SIDE_SHOW : SIDE_HIDE;   // just the arrow; the words are in the tooltip
  $('#tvSideBtn').title = sideOff ? 'Show sidebar (H)' : 'Hide sidebar (H)';
  $('#tvSideBtn').setAttribute('aria-label', sideOff ? 'Show sidebar' : 'Hide sidebar');
  // the peeking panels: the channel list starts right under the Watching box
  if (sideOff && sidePeek) document.documentElement.style.setProperty('--peopleH', $('#people').offsetHeight + 'px');
}
function setSide(off) { sideOff = off; sidePeek = false; store.set(SIDE_KEY, off ? 'off' : ''); applySide(); }
$('#tvSideBtn').addEventListener('click', () => setSide(!sideOff));
$('#sideEdge').addEventListener('pointerenter', () => { if (sideOff && !sidePeek) { sidePeek = true; applySide(); } });
document.addEventListener('pointermove', e => {
  if (!sidePeek) return;
  if (e.target.closest && e.target.closest('#people, #tvDir, #sideEdge, .tipnm')) return;
  sidePeek = false; applySide();
}, { passive: true });
document.documentElement.addEventListener('pointerleave', () => { if (sidePeek) { sidePeek = false; applySide(); } });
addEventListener('keydown', e => {
  if ((e.key !== 'h' && e.key !== 'H') || e.ctrlKey || e.metaKey || e.altKey || !tvOn()) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  e.preventDefault(); setSide(!sideOff);
});
applySide();
$('#tvExit').addEventListener('click', () => { if (isOwner()) act({ type: 'TV', on: false }); });
// Escape = Exit TV (host only: TV is for the whole room). Capture phase, so an open menu, the search box or a rename
// gets its own Escape first (checked before their handlers close them).
addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !tvOn() || !isOwner() || !S.ready) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  if (!$('#setMenu').hidden || !$('#modeMenu').hidden || sidePeek) return;
  act({ type: 'TV', on: false });
}, true);
showCaptions();
