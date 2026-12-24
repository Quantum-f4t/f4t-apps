// ---- Tour (⚙ Take the tour): a step-by-step walk through GEO Player's features ----
// Each step lights up one part of the player (a hole in a dark veil) with a card beside it: Back / Next / Skip,
// arrows and Escape work too. Steps whose part isn't on screen right now (TV mode, phones, hidden buttons) are skipped.
// Nothing is sent to the room: the tour is only on this person's screen.
const TOUR_MUSIC = [
  { title: 'Welcome to GEO Player', text: 'Watch YouTube together: everyone hears the same song at the same moment. This short tour shows you around.' },
  { el: '#addBar', title: 'Add music', text: 'Search with words or paste a YouTube link (Shorts too). You and your DJs add songs; everyone else sends suggestions that you accept or dismiss.' },
  { el: '#list', alt: '#emptyList', title: 'The queue', text: 'Hover a song: Play next, Skip (passed over when its turn comes) or ✕ to remove it. Drag a song up or down to change the order (a playlist goes back to YouTube\'s order when reopened). A ˅ means the video has chapters: open it to jump to a part. "Clear queue" shows with 2 songs or more.' },
  { el: '#video', hover: true, title: 'The video', text: 'Everyone stays in sync. Hover it for the channel and views (top left), Undo and Copy link (top right). Each person taps the video once for sound.' },
  { el: '.panel-player', hover: true, title: 'Controls', text: 'Play and skip, the timeline (hover it for the time), like or dislike the song (hover to see who), your own volume, subtitles (CC) and Big video.' },
  { el: '#people', title: 'Who\'s here', text: 'Click someone\'s avatar to make them DJ: DJs can add, skip and reorder songs like you. The small icon shows if they\'re on a phone or a computer.' },
  { el: '#modeBtn', title: 'Jam Session & playlists', text: 'Jam Session: everyone brings songs. Or play one of your saved YouTube playlists, or Trending music: the top 20 music videos worldwide this week.' },
  { el: '#tvBtn', title: 'TV Mode', text: 'Switch the whole room to live TV: news, sports and more, watched together. Save your own stream links under MyTV.' },
  { el: '#setBtn', title: 'Settings', text: 'Fair queue (everyone\'s songs take turns), keep your DJs for good, Refresh player, and this tour whenever you want it again.' },
  { title: 'Keyboard shortcuts', keys: [['Space', 'Play / pause'], ['← →', 'Jump 5 seconds'], ['↑ ↓', 'Your volume'], ['Ctrl+Z', 'Undo'], ['Esc', 'Leave big video']], text: 'That\'s it. Have fun!' },
];
const TOUR_TV = [
  { title: 'Welcome to TV Mode', text: 'Everyone here watches the same live channel. This short tour shows you around.' },
  { el: '#tvDir', title: 'Channels', text: 'Search or pick a category. ★ stars your favourites (hold one and drag it to reorder them); the host\'s picks show for everyone. Under MyTV, paste a stream link to save your own channels.' },
  { el: '#video', title: 'The picture', text: 'Tap it for sound: volume is yours alone. Hide the sidebar with the arrow (or H) to make the picture bigger.' },
  { el: '.panel-player', hover: true, title: 'Volume & subtitles', text: 'Your own volume, and subtitles (CC) when the channel has them: change their look and size.' },
  { el: '#tvExit', title: 'Back to the music', text: 'Exit TV brings everyone back to the music player (Escape does it too).' },
  { el: '#setBtn', title: 'Settings', text: 'Fair queue, keep your DJs for good, Refresh player, and this tour whenever you want it again.' },
];
let tourSteps = [], tourAt = 0, tourBox = null, tourSideBack = false;
const tourEl = s => {
  for (const sel of [s.el, s.alt]) {
    const e = sel && document.querySelector(sel);
    if (e && e.getClientRects().length) { const r = e.getBoundingClientRect(); if (r.width > 4 && r.height > 4) return e; }
  }
  return null;
};
function startTour() {
  if (tourBox) return;
  // TV with the sidebar hidden: show it during the tour (channels, Exit TV), hide it again at the end
  tourSideBack = document.body.classList.contains('tv') && sideOff;   // tv.js's switch (the saved choice stays)
  if (tourSideBack) { sideOff = false; applySide(); dispatchEvent(new Event('resize')); }
  tourSteps = (document.body.classList.contains('tv') ? TOUR_TV : TOUR_MUSIC).filter(s => !s.el || tourEl(s));
  tourAt = 0;
  tourBox = document.createElement('div'); tourBox.className = 'tour';
  tourBox.innerHTML = '<div class="tour-hole"></div><div class="tour-card" role="dialog" aria-live="polite"></div>';
  document.body.append(tourBox);
  tourShow();
}
function endTour() {
  if (!tourBox) return;
  tourBox.remove(); tourBox = null;
  document.body.classList.remove('tour-hover');
  if (tourSideBack) { sideOff = true; applySide(); dispatchEvent(new Event('resize')); }
  tourSideBack = false;
}
function tourShow() {
  const s = tourSteps[tourAt]; if (!s) return endTour();
  const n = tourSteps.length, card = tourBox.querySelector('.tour-card');
  document.body.classList.toggle('tour-hover', !!s.hover);
  card.textContent = '';
  const h = document.createElement('div'); h.className = 'tour-title'; h.textContent = s.title;
  const p = document.createElement('p'); p.className = 'tour-text'; p.textContent = s.text;
  card.append(h);
  if (s.keys) {
    const ul = document.createElement('ul'); ul.className = 'tour-keys';
    for (const [k, what] of s.keys) { const li = document.createElement('li'); const kb = document.createElement('kbd'); kb.textContent = k; li.append(kb, what); ul.append(li); }
    card.append(ul);
  }
  card.append(p);
  const foot = document.createElement('div'); foot.className = 'tour-foot';
  const dots = document.createElement('span'); dots.className = 'tour-dots';
  for (let i = 0; i < n; i++) { const d = document.createElement('i'); if (i === tourAt) d.className = 'on'; dots.append(d); }
  const btn = (txt, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = txt; b.addEventListener('click', fn); return b; };
  const last = tourAt === n - 1;
  foot.append(dots);
  if (!last) foot.append(btn('Skip', 'tour-skip', endTour));
  if (tourAt > 0) foot.append(btn('Back', 'tour-back', () => { tourAt--; tourShow(); }));
  foot.append(btn(last ? 'Done' : 'Next', 'tour-next', () => { tourAt++; tourShow(); }));
  card.append(foot);
  tourPlace();
  card.querySelector('.tour-next').focus({ preventScroll: true });
}
function tourPlace() {
  if (!tourBox) return;
  const s = tourSteps[tourAt], hole = tourBox.querySelector('.tour-hole'), card = tourBox.querySelector('.tour-card');
  const W = innerWidth, H = innerHeight, e = s.el ? tourEl(s) : null, pad = 6, gap = 12;
  const cw = card.offsetWidth, ch = card.offsetHeight;
  if (!e) {   // no part to show: the whole page dims, card in the middle
    Object.assign(hole.style, { left: W / 2 + 'px', top: H / 2 + 'px', width: '0px', height: '0px' });
    Object.assign(card.style, { left: Math.max(8, (W - cw) / 2) + 'px', top: Math.max(8, (H - ch) / 2) + 'px' });
    return;
  }
  const r = e.getBoundingClientRect();
  const x = Math.max(2, r.left - pad), y = Math.max(2, r.top - pad);
  const w = Math.min(W - 2, r.right + pad) - x, hh = Math.min(H - 2, r.bottom + pad) - y;
  Object.assign(hole.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: hh + 'px' });
  // the card goes where there's room: below, above, right, left, else over the part
  let cx, cy;
  if (H - (y + hh) >= ch + gap + 8) { cy = y + hh + gap; cx = x + w / 2 - cw / 2; }
  else if (y >= ch + gap + 8) { cy = y - gap - ch; cx = x + w / 2 - cw / 2; }
  else if (W - (x + w) >= cw + gap + 8) { cx = x + w + gap; cy = y + hh / 2 - ch / 2; }
  else if (x >= cw + gap + 8) { cx = x - gap - cw; cy = y + hh / 2 - ch / 2; }
  else { cx = x + w / 2 - cw / 2; cy = y + hh / 2 - ch / 2; }
  card.style.left = Math.min(Math.max(8, cx), W - cw - 8) + 'px';
  card.style.top = Math.min(Math.max(8, cy), H - ch - 8) + 'px';
}
addEventListener('resize', () => tourPlace());
// while the tour is open its keys come first (capture phase): Escape ends it, arrows / Enter move through it
addEventListener('keydown', e => {
  if (!tourBox) return;
  if (e.key === 'Escape') endTour();
  else if (e.key === 'ArrowRight') { tourAt++; tourShow(); }
  else if (e.key === 'ArrowLeft') { if (tourAt > 0) { tourAt--; tourShow(); } }
  else if (e.key === 'Enter' && !(e.target && e.target.closest && e.target.closest('.tour-card button'))) { tourAt++; tourShow(); }
  else { e.stopPropagation(); return; }   // the player's own shortcuts wait until the tour ends
  e.preventDefault(); e.stopPropagation();
}, true);
