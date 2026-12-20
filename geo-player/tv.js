// GEO Player TV mode: the whole room watches live TV together (loaded after main.js, uses its globals).
// The host turns it on in settings (⚙). The host and DJs pick the channel; everyone else watches.
// Shared state: S.game.tv = null (music) | { ch: null | { n: name, l: logo url, k: category, u: [stream urls] } }.
// The channel list = tv.json (a curated, checked selection of iptv-org's public channels, built by tools/).
// Each copy plays the channel's HLS stream itself (hls.js; Safari plays HLS natively) at the live edge, so everyone
// sees the same thing within a few seconds. Free4Talk's iframe allows no autoplay with sound: the picture starts
// muted and one tap on "Tap for sound" (a click in OUR page) turns the sound on for the rest of the visit.
const HLS_SRC = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.5/dist/hls.min.js';
const tvOn = () => !!S.game.tv;
const tvCh = () => (S.game.tv && S.game.tv.ch) || null;
const tvVid = $('#tvVideo');
let tvSoundOn = false, tvHls = null, tvKey = '', tvTry = 0, tvState = 'idle', tvDir = null, tvDirLoading = false, tvCat = 'All';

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
function loadHls() {
  if (window.Hls) return Promise.resolve();
  return new Promise((ok, fail) => {
    const sc = document.createElement('script'); sc.src = HLS_SRC; sc.onload = ok; sc.onerror = fail; document.head.append(sc);
  });
}
function tvStop() {
  if (tvHls) { try { tvHls.destroy(); } catch (e) {} tvHls = null; }
  tvVid.pause(); tvVid.removeAttribute('src'); tvVid.load();
  // captions left by the previous channel would stay on screen: turn every track off and empty it
  for (const t of tvVid.textTracks) { t.mode = 'disabled'; try { while (t.cues && t.cues.length) t.removeCue(t.cues[0]); } catch (e) {} }
  tvKey = ''; tvState = 'idle';
}
function tvMsg(text) { $('#tvMsg').textContent = text; $('#tvMsg').hidden = !text; }
async function tvPlay(ch) {
  const key = ch.n + '|' + ch.u.join(' ');
  if (key === tvKey) return;
  tvStop(); tvKey = key; tvTry = 0;
  tvStart(ch, key);
}
async function tvStart(ch, key) {
  if (key !== tvKey) return;
  const url = ch.u[tvTry];
  if (!url) { tvState = 'error'; tvMsg('This channel isn\'t working right now. Try another one.'); renderTvBits(); return; }
  tvState = 'loading'; tvMsg(''); renderTvBits();
  const next = () => { if (key !== tvKey) return; tvTry++; if (tvHls) { try { tvHls.destroy(); } catch (e) {} tvHls = null; } tvStart(ch, key); };
  try { await loadHls(); } catch (e) {}
  if (key !== tvKey) return;
  if (window.Hls && Hls.isSupported()) {
    // no subtitles / closed captions (some channels send them inside the stream and hls.js shows them by default)
    const h = new Hls({ maxBufferLength: 20, backBufferLength: 30, subtitleDisplay: false, enableCEA708Captions: false, enableWebVTT: false });
    tvHls = h;
    let started = false;
    h.on(Hls.Events.ERROR, (_, d) => { if (d && d.fatal && h === tvHls) { if (started && d.type === Hls.ErrorTypes.MEDIA_ERROR) h.recoverMediaError(); else next(); } });
    h.on(Hls.Events.MANIFEST_PARSED, () => { started = true; tvGo(); });
    h.loadSource(url); h.attachMedia(tvVid);
  } else if (tvVid.canPlayType('application/vnd.apple.mpegurl')) {   // Safari / iPhone: HLS built in
    tvVid.src = url;
    tvVid.onerror = () => next();
    tvGo();
  } else { tvState = 'error'; tvMsg('This browser can\'t play live TV.'); renderTvBits(); }
}
function tvGo() {
  tvApplyVolume();
  const p = tvVid.play();
  if (p && p.catch) p.catch(() => {
    // refused with sound: play muted (always allowed) and ask for the tap
    if (!tvVid.muted) { tvSoundOn = false; tvApplyVolume(); tvVid.play().catch(() => {}); renderTvBits(); }
  });
}
// captions off on every player (also Safari's built-in HLS, which adds caption tracks itself)
const noCaptions = () => { for (const t of tvVid.textTracks) t.mode = 'disabled'; };   // (function hoisting: used by tvStop too)
tvVid.textTracks.addEventListener('addtrack', noCaptions);
tvVid.addEventListener('loadedmetadata', noCaptions);
tvVid.addEventListener('playing', () => { tvState = 'playing'; tvMsg(''); renderTvBits(); });
tvVid.addEventListener('waiting', () => { if (tvState === 'playing') { tvState = 'loading'; renderTvBits(); } });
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
  try { const r = await fetch('./tv.json?v=20261220b'); tvDir = await r.json(); }
  catch (e) { tvDir = null; $('#tvList').textContent = ''; $('#tvEmpty').textContent = 'The channel list couldn\'t be loaded.'; $('#tvEmpty').hidden = false; }
  tvDirLoading = false;
  buildCats(); buildList();
}
function buildCats() {
  const box = $('#tvCats'); box.textContent = '';
  if (!tvDir) return;
  ['All', ...tvDir.cats].forEach(c => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'tv-cat' + (c === tvCat ? ' on' : ''); b.textContent = c;
    b.addEventListener('click', () => { tvCat = c; buildCats(); buildList(); });
    box.append(b);
  });
}
function logoImg(src, name) {
  const w = document.createElement('span'); w.className = 'tv-logo';
  const fb = () => { w.textContent = (name.match(/[A-Za-z0-9]/) || ['?'])[0].toUpperCase(); w.classList.add('fb'); };
  if (!src) { fb(); return w; }
  const img = document.createElement('img'); img.loading = 'lazy'; img.alt = ''; img.referrerPolicy = 'no-referrer'; img.src = src;
  img.onerror = () => { img.remove(); fb(); };
  w.append(img); return w;
}
function buildList() {
  const ul = $('#tvList'); ul.textContent = '';
  if (!tvDir) return;
  const q = $('#tvSearch').value.trim().toLowerCase();
  const cur = tvCh();
  const rows = tvDir.ch.filter(c => (tvCat === 'All' || c[1] === tvCat) && (!q || c[0].toLowerCase().includes(q)));
  rows.forEach(c => {
    const li = document.createElement('li'); li.className = 'tv-row';
    if (cur && cur.n === c[0] && cur.u[0] === c[3][0]) li.classList.add('on');
    const nm = document.createElement('span'); nm.className = 'tv-name'; nm.textContent = c[0];
    const k = document.createElement('span'); k.className = 'tv-k'; k.textContent = c[1];
    const txt = document.createElement('span'); txt.className = 'tv-txt'; txt.append(nm, k);
    li.append(logoImg(c[2], c[0]), txt);
    li.addEventListener('click', () => {
      if (!iCanControl()) { status('Only the host and co‑hosts change the channel.'); return; }
      act({ type: 'CHANNEL', ch: { n: c[0], k: c[1], l: c[2], u: c[3] } });
    });
    ul.append(li);
  });
  $('#tvEmpty').hidden = rows.length > 0;
  $('#tvEmpty').textContent = q ? `No channel called “${$('#tvSearch').value.trim()}”.` : 'No channels here.';
}
$('#tvSearch').addEventListener('input', buildList);
$('#tvSearch').addEventListener('keydown', e => { if (e.key === 'Escape') { $('#tvSearch').value = ''; buildList(); } });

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
  if (!on) return;
  const ch = tvCh();
  if (ch) tvPlay(ch); else if (tvKey) tvStop();
  // the list's "playing now" mark
  const lk = ch ? ch.n + '|' + ch.u[0] : '';
  if (lk !== tvListKey) { tvListKey = lk; buildList(); }
  $('#tvDirHint').textContent = iCanControl() ? 'Pick a channel for everyone' : 'The host and co‑hosts pick the channel';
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
  document.body.classList.toggle('is-playing', on && tvState === 'playing');
}
