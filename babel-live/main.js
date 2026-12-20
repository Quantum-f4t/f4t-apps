// Babel Live: talk (or type) and see your words live on the left, translated in real time on the right.
// Works on its own page (the mic works there) and inside Free4Talk (the mic is blocked there, so people type;
// every line is shared with the room and each person reads it in their own language).
// Speech: the browser's Web Speech API (Chrome, Edge, Safari). Translation: Chrome's built-in on-device Translator
// when the browser has it, otherwise Google's free web endpoint, then the free MyMemory service as a backup.

const $ = sel => document.querySelector(sel);
const inF4T = window.parent !== window && typeof window.Free4Talk === 'function';
const f4t = inF4T ? window.Free4Talk() : null;

// ---- languages: [code, name, speech code, MyMemory code] ---------------------------------------------------
const LANGS = [
  ['en', 'English', 'en-US'], ['fr', 'Français', 'fr-FR'], ['es', 'Español', 'es-ES'], ['ar', 'العربية', 'ar-SA'],
  ['vi', 'Tiếng Việt', 'vi-VN'], ['zh', '中文', 'zh-CN', 'zh-CN'], ['ja', '日本語', 'ja-JP'], ['ko', '한국어', 'ko-KR'],
  ['de', 'Deutsch', 'de-DE'], ['it', 'Italiano', 'it-IT'], ['pt', 'Português', 'pt-BR'], ['ru', 'Русский', 'ru-RU'],
  ['tr', 'Türkçe', 'tr-TR'], ['hi', 'हिन्दी', 'hi-IN'], ['id', 'Bahasa Indonesia', 'id-ID'], ['th', 'ไทย', 'th-TH'],
  ['pl', 'Polski', 'pl-PL'], ['nl', 'Nederlands', 'nl-NL'], ['uk', 'Українська', 'uk-UA'], ['fa', 'فارسی', 'fa-IR'],
];
const L = Object.fromEntries(LANGS.map(([c, n, sp, mm]) => [c, { name: n, speech: sp, mm: mm || c }]));
const store = {
  get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* blocked */ } },
};
// from: the language you speak, or 'auto' (each line is detected). to: the language you read.
// alt: in auto mode, the other language of the conversation (the mic listens in it, and a line already
// written in `to` is translated into it).
const sf = store.get('babelLive.from'), st = store.get('babelLive.to'), sa = store.get('babelLive.alt');
let from = sf === 'auto' || L[sf] ? sf : 'en';
let to = L[st] ? st : 'fr';
let alt = L[sa] && sa !== to ? sa : (to === 'en' ? 'fr' : 'en');
const otherOf = t => (t === alt ? (t === 'en' ? 'fr' : 'en') : alt);
const micLang = () => (from === 'auto' ? alt : from);
// the ear: listens to someone else (in `theirs`) and translates into your language
const earTarget = () => (from === 'auto' ? to : from);
const sth = store.get('babelLive.theirs');
let theirs = L[sth] ? sth : (to !== earTarget() ? to : (earTarget() === 'en' ? 'fr' : 'en'));

function fillSelect(sel, value, withAuto) {
  sel.textContent = '';
  if (withAuto) { const o = document.createElement('option'); o.value = 'auto'; o.textContent = '🌐 Auto-detect'; sel.append(o); }
  LANGS.forEach(([c, n]) => { const o = document.createElement('option'); o.value = c; o.textContent = n; sel.append(o); });
  sel.value = value;
}
fillSelect($('#fromLang'), from, true);
fillSelect($('#toLang'), to);
fillSelect($('#earLang'), theirs);

// ---- icons --------------------------------------------------------------------------------------------------
const stroke = (...d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d.map(p => `<path d="${p}"/>`).join('')}</svg>`;
const ICONS = {
  mic: stroke('M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v3'),
  stop: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor"/></svg>',
  micOff: stroke('M2 2l20 20', 'M9 9v3a3 3 0 0 0 5.1 2.1', 'M15 9.3V5a3 3 0 0 0-5.9-.8', 'M17 16.9A7 7 0 0 1 5 12v-2', 'M19 10v2c0 .8-.1 1.5-.4 2.2', 'M12 19v3'),
  send: stroke('M22 2 11 13', 'M22 2l-7 20-4-9-9-4 20-7z'),
  swap: stroke('M7 4 3 8l4 4', 'M3 8h14', 'M17 20l4-4-4-4', 'M21 16H7'),
  copy: stroke('M9 9h11v11H9z', 'M5 15H4V4h11v1'),
  ok: stroke('M20 6 9 17l-5-5'),
  trash: stroke('M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6'),
  speak: stroke('M11 5 6 9H3v6h3l5 4V5z', 'M15.5 8.5a5 5 0 0 1 0 7'),
  ear: stroke('M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0', 'M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4'),
};
$('#micBtn').innerHTML = ICONS.mic;
$('#earBtn').innerHTML = ICONS.ear;
$('#sendBtn').innerHTML = ICONS.send;
$('#swapBtn').innerHTML = ICONS.swap;
$('#copyAll').innerHTML = ICONS.copy;
$('#clearAll').innerHTML = ICONS.trash;

let noteTimer = 0;
function note(text, warn = false, ms = 0) {
  const el = $('#note'); el.textContent = text; el.classList.toggle('warn', warn);
  clearTimeout(noteTimer);
  if (text && ms) noteTimer = setTimeout(() => { el.textContent = ''; }, ms);
}

// ---- translation --------------------------------------------------------------------------------------------
const cache = new Map();
let builtin = { key: '', inst: null, tried: false };
// Chrome's on-device translator (no network, no limit), if this browser has it for the pair
async function builtinFor(a, b) {
  if (!('Translator' in self)) return null;
  const key = a + '>' + b;
  if (builtin.key === key && builtin.tried) return builtin.inst;
  builtin = { key, inst: null, tried: true };
  try {
    const av = await self.Translator.availability({ sourceLanguage: a, targetLanguage: b });
    if (av === 'unavailable') return null;
    // a language pack that still has to download needs a click first
    if (av !== 'available' && !(navigator.userActivation && navigator.userActivation.isActive)) { builtin.tried = false; return null; }
    builtin.inst = await self.Translator.create({ sourceLanguage: a, targetLanguage: b });
  } catch (e) { builtin.inst = null; }
  return builtin.inst;
}
const decode = s => { const t = document.createElement('textarea'); t.innerHTML = s; return t.value; };
function chunks(text, max = 450) {
  if (text.length <= max) return [text];
  const out = []; let cur = '';
  text.split(/(?<=[.!?。！？])\s+/).forEach(s => {
    if ((cur + ' ' + s).length > max && cur) { out.push(cur); cur = ''; }
    cur = cur ? cur + ' ' + s : s;
    while (cur.length > max) { out.push(cur.slice(0, max)); cur = cur.slice(max); }
  });
  if (cur) out.push(cur);
  return out;
}
// Google's free web endpoint: fast, detects the language (a = 'auto'), good quality. Returns { out, lang }.
async function viaGoogle(text, a, b, retry = true) {
  const outs = []; let lang = '';
  for (const p of chunks(text)) {
    const t0 = Date.now();
    try {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 5000);
      const sl = a === 'auto' ? 'auto' : L[a].mm;
      const r = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${L[b].mm}&dt=t&q=${encodeURIComponent(p)}`, { signal: ctl.signal });
      clearTimeout(timer);
      if (!r.ok) return { out: '', lang: '' };
      const j = await r.json();
      outs.push((j[0] || []).map(seg => seg && seg[0] || '').join(''));
      if (!lang) lang = toCode(j[2]);
    } catch (e) {
      // a quick failure (dropped first connection) is worth one more try; a stalled one goes to the backup
      if (retry && Date.now() - t0 < 2500) { await new Promise(r => setTimeout(r, 300)); return viaGoogle(text, a, b, false); }
      return { out: '', lang: '' };
    }
  }
  return { out: outs.join(' ').trim(), lang };
}
let limitWarned = false;
async function viaMyMemory(text, a, b, retry = true) {
  const parts = [];
  for (const p of chunks(text)) {
    try {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 12000);
      const r = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(p)}&langpair=${L[a].mm}|${L[b].mm}`, { signal: ctl.signal });
      clearTimeout(timer);
      const j = await r.json();
      const t = j && j.responseData && j.responseData.translatedText;
      if (!t || Number(j.responseStatus) >= 400 || /MYMEMORY WARNING/i.test(t)) {
        if ((Number(j.responseStatus) === 429 || /MYMEMORY WARNING/i.test(t || '')) && !limitWarned) {
          limitWarned = true; note('The backup translation service reached today\'s limit for this connection.', true);
        }
        return '';
      }
      parts.push(decode(t));
    } catch (e) {
      // slow or dropped connection: one more try after a short pause
      if (retry) { await new Promise(r => setTimeout(r, 800)); return viaMyMemory(text, a, b, false); }
      return '';
    }
  }
  return parts.join(' ');
}
async function translate(text, a, b) {
  text = text.trim();
  if (!text) return '';
  if (a === b) return text;
  const ck = a + '|' + b + '|' + text;
  if (cache.has(ck)) return cache.get(ck);
  let out = '';
  const bi = await builtinFor(a, b);
  if (bi) { try { out = await bi.translate(text); } catch (e) { out = ''; } }
  if (!out) out = (await viaGoogle(text, a, b)).out;
  if (!out) out = await viaMyMemory(text, a, b);
  if (out) { cache.set(ck, out); if (cache.size > 600) cache.delete(cache.keys().next().value); }
  return out;
}

// ---- language detection (auto mode) -------------------------------------------------------------------------
const toCode = d => { d = String(d || '').toLowerCase(); return L[d] ? d : (L[d.slice(0, 2)] ? d.slice(0, 2) : ''); };
let detector = { inst: null, tried: false };
async function detectBuiltin(text) {
  if (!('LanguageDetector' in self)) return '';
  if (!detector.tried) {
    detector.tried = true;
    try {
      const av = await self.LanguageDetector.availability();
      if (av === 'unavailable') return '';
      if (av !== 'available' && !(navigator.userActivation && navigator.userActivation.isActive)) { detector.tried = false; return ''; }
      detector.inst = await self.LanguageDetector.create();
    } catch (e) { detector.inst = null; }
  }
  if (!detector.inst) return '';
  try {
    const best = (await detector.inst.detect(text))[0];
    return best && best.confidence > 0.6 ? toCode(best.detectedLanguage) : '';
  } catch (e) { return ''; }
}
// MyMemory detects and translates in one call
async function detectMyMemory(text, target, retry = true) {
  try {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
    const r = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 450))}&langpair=Autodetect|${L[target].mm}`, { signal: ctl.signal });
    clearTimeout(timer);
    const j = await r.json(), d = (j && j.responseData) || {};
    const t = d.translatedText || '';
    // already in the target language: the service refuses ("two distinct languages") without naming it
    if (/DISTINCT LANGUAGES/i.test(t + ' ' + (j.responseDetails || ''))) return { lang: target, out: '' };
    return { lang: toCode(d.detectedLanguage), out: t && Number(j.responseStatus) < 400 && !/MYMEMORY WARNING/i.test(t) ? decode(t) : '' };
  } catch (e) {
    if (retry) { await new Promise(r => setTimeout(r, 800)); return detectMyMemory(text, target, false); }
    return { lang: '', out: '' };
  }
}
// returns { lang (detected), target (what it was translated into), out }
// flip: when the text is already in the target language, translate it into the other one (your own lines)
async function translateAuto(text, target, flip) {
  text = text.trim();
  let lang = await detectBuiltin(text), out = '';
  if (!lang) {
    const g = await viaGoogle(text, 'auto', target);
    lang = g.lang;
    if (lang && lang !== target && g.out) { out = g.out; cache.set(lang + '|' + target + '|' + text, out); }
  }
  if (!lang) {
    const mm = await detectMyMemory(text, target);
    lang = mm.lang;
    if (lang && lang !== target && mm.out) out = mm.out;
  }
  if (!lang) return { lang: '', target, out: '' };
  const goal = lang === target && flip ? otherOf(target) : target;
  if (!out) out = await translate(text, lang, goal);
  return { lang, target: goal, out };
}

// ---- the feed -----------------------------------------------------------------------------------------------
// lines: { id, by (participant id or 'me'), text, lang, row (element) }
const lines = [];
const feed = $('#feed');
const nearBottom = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
const S = { me: { id: '', role: '' }, participants: [], ready: false };
const everyone = () => [S.me, ...S.participants.filter(p => p.id !== S.me.id)].filter(p => p.id);

function addLine(text, lang, by = 'me', id = Math.random().toString(36).slice(2, 10)) {
  text = text.trim().slice(0, 500);
  if (!text || !(L[lang] || lang === 'auto') || lines.some(l => l.id === id)) return null;
  const stick = nearBottom();
  const row = document.createElement('div'); row.className = 'row fresh ' + (by === 'me' ? 'me' : by === 'ear' ? 'other heard-row' : 'other');
  if (by === 'ear') {
    const who = document.createElement('div'); who.className = 'who heard';
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = '👂 Heard';
    const lg = document.createElement('span'); lg.className = 'lg'; lg.textContent = L[lang].name;
    who.append(nm, lg); row.append(who);
  } else if (by !== 'me' && f4t) {
    const who = document.createElement('div'); who.className = 'who';
    const av = f4t.createClientIframe('avatar', by, { width: '18px', height: '18px' }); av.className = 'av'; av.setAttribute('scrolling', 'no');
    const nm = f4t.createClientIframe('name', by, { fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', fontSize: '12px', fontWeight: '600',
                                                   color: '#c5c9d2', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', width: '100%' });
    nm.className = 'nm'; nm.setAttribute('scrolling', 'no');
    const lg = document.createElement('span'); lg.className = 'lg'; lg.textContent = L[lang] ? L[lang].name : '';
    who.append(av, nm, lg); row.append(who);
  }
  const orig = document.createElement('div'); orig.className = 'cell orig'; orig.dir = 'auto'; orig.textContent = text;
  if (lang === 'auto' && by === 'me') { const dl = document.createElement('span'); dl.className = 'det'; orig.append(dl); }
  const tr = document.createElement('div'); tr.className = 'cell tr pending';
  const tt = document.createElement('span'); tt.className = 'tr-txt'; tt.dir = 'auto'; tt.textContent = '…';
  const sp = document.createElement('button'); sp.type = 'button'; sp.className = 'speak'; sp.title = 'Read it aloud'; sp.innerHTML = ICONS.speak;
  tr.append(tt, sp); row.append(orig, tr);
  feed.append(row);
  const line = { id, by, text, lang, row, out: '', outLang: to, auto: lang === 'auto', target: by === 'ear' ? earTarget() : '' };
  lines.push(line);
  while (lines.length > 300) lines.shift().row.remove();
  $('#empty').hidden = true;
  if (stick) feed.scrollTop = feed.scrollHeight;
  fillTranslation(line);
  return line;
}
let trRound = 0;
async function fillTranslation(line) {
  const round = trRound, tr = line.row.querySelector('.cell.tr'), tt = tr.querySelector('.tr-txt');
  tr.classList.add('pending'); tr.classList.remove('failed'); tt.textContent = '…';
  let out, outLang = line.target || to;
  if (line.auto) {
    const r = await translateAuto(line.text, to, line.by === 'me');
    out = r.out; outLang = r.target;
    if (r.lang) {
      line.lang = r.lang;
      const dl = line.row.querySelector('.det'); if (dl) dl.textContent = L[r.lang].name;
      const lg = line.row.querySelector('.who .lg'); if (lg) lg.textContent = L[r.lang].name;
    }
  } else out = await translate(line.text, line.lang, outLang);
  if (round !== trRound) return;       // the target language changed meanwhile: a newer round fills it
  const stick = nearBottom();
  line.out = out; line.outLang = outLang;
  tr.classList.remove('pending');
  if (out) tt.textContent = out; else { tr.classList.add('failed'); tt.textContent = 'Couldn\'t translate: tap to try again'; }
  if (stick) feed.scrollTop = feed.scrollHeight;
}
// new target language: translate the recent lines again
function retranslateAll() {
  trRound++;
  lines.slice(-40).forEach(fillTranslation);
  lines.slice(0, -40).forEach(l => { const tt = l.row.querySelector('.tr-txt'); tt.textContent = '—'; });
}
feed.addEventListener('click', e => {
  const failed = e.target.closest('.cell.tr.failed');
  if (failed) { const line = lines.find(l => l.row === failed.closest('.row')); if (line) fillTranslation(line); return; }
  const b = e.target.closest('.speak'); if (!b) return;
  const line = lines.find(l => l.row === b.closest('.row'));
  if (line && line.out) speak(line.out, line.outLang || to);
});
function speak(text, lang) {
  if (!('speechSynthesis' in window)) { note('This browser can\'t read text aloud.', true, 4000); return; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text); u.lang = L[lang].speech;
  speechSynthesis.speak(u);
}

// ---- the live line (what you're saying / typing right now) --------------------------------------------------
let liveSeq = 0, liveTimer = 0, micDraft = '';
function setLive(text, spoken) {
  const row = $('#liveRow');
  text = (text || '').trim();
  if (!text) { row.hidden = true; clearTimeout(liveTimer); return; }
  row.hidden = false;
  $('#liveOrig').textContent = text; $('#liveOrig').dir = 'auto';
  clearTimeout(liveTimer);
  const seq = ++liveSeq;
  liveTimer = setTimeout(async () => {
    // spoken words are in the mic's language; typed words in auto mode are detected; the ear hears `theirs`
    const src = spoken ? micLang() : from;
    const out = spoken === 'ear' ? await translate(text, theirs, earTarget())
              : src === 'auto' ? (await translateAuto(text, to, true)).out
              : await translate(text, src, src === to && from === 'auto' ? otherOf(to) : to);
    if (seq === liveSeq && out) { $('#liveTr').textContent = out; $('#liveTr').dir = 'auto'; }
  }, 600);
}
const refreshLive = () => (micDraft ? setLive(micDraft, mode === 'ear' ? 'ear' : true) : setLive($('#typeBox').value));

// ---- sending a line (typed or spoken) -----------------------------------------------------------------------
function commit(text, lang = from) {
  const line = addLine(text, lang);
  if (!line) return;
  // inside Free4Talk: everyone else in the app gets it and reads it in their own language
  if (f4t && S.ready) {
    const ids = everyone().map(p => p.id).filter(id => id !== S.me.id);
    if (ids.length) f4t.sendMessage(ids, { type: 'LINE', id: line.id, text: line.text, lang }, { protocol: 'TCP' });
  }
}
$('#typeBox').addEventListener('input', refreshLive);
$('#typeBox').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); sendTyped(); } });
$('#sendBtn').addEventListener('click', sendTyped);
function sendTyped() {
  const box = $('#typeBox'), text = box.value.trim();
  if (!text) return;
  box.value = '';
  commit(text);
  refreshLive();
  box.focus();
}

// ---- the mic (Web Speech API) -------------------------------------------------------------------------------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
// one recognizer at a time: mode '' (off), 'mic' (you talk) or 'ear' (you listen to someone else)
let rec = null, mode = '';
const recLang = m => (m === 'ear' ? theirs : micLang());
function micUi() {
  const b = $('#micBtn'), e = $('#earBtn');
  b.classList.toggle('on', mode === 'mic');
  b.innerHTML = mode === 'mic' ? ICONS.stop : (SR ? ICONS.mic : ICONS.micOff);
  b.classList.toggle('off-limits', !SR);
  b.title = !SR ? 'Live speech isn\'t available in this browser' : mode === 'mic' ? 'Stop' : `Start talking (${L[micLang()].name})`;
  const ml = $('#micLang'); ml.textContent = micLang().toUpperCase(); ml.title = `The mic listens in ${L[micLang()].name}`; ml.hidden = !SR;
  e.classList.toggle('on', mode === 'ear');
  e.innerHTML = mode === 'ear' ? ICONS.stop : ICONS.ear;
  e.closest('.ear-wrap').hidden = !SR;
  e.title = mode === 'ear' ? 'Stop listening' : `Listen to someone speaking ${L[theirs].name} and read it in ${L[earTarget()].name}`;
  $('#earCode').textContent = theirs.toUpperCase();
  $('#emptyTxt').textContent = mode === 'mic' ? 'Listening… start talking.'
    : mode === 'ear' ? `Listening for ${L[theirs].name}… their words appear here in ${L[earTarget()].name}.`
    : SR ? 'Press the mic and start talking, or type below. 👂 translates what someone else says.' : 'Type below: your words and their translation appear here.';
}
function startRec(m) {
  if (!SR) { note('Live speech needs Chrome, Edge or Safari. You can still type below.', true, 7000); return; }
  if (rec) { const old = rec; rec = null; old.onend = null; old.onresult = null; try { old.abort(); } catch (e) { /* stopped */ } }
  micDraft = ''; refreshLive();
  const r = rec = new SR();
  const land = text => { if (m === 'ear') addLine(text, theirs, 'ear'); else commit(text, micLang()); };
  r.lang = L[recLang(m)].speech; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
  r.onresult = e => {
    if (rec !== r) return;
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) { micDraft = ''; land(res[0].transcript); } else interim += res[0].transcript;
    }
    micDraft = interim;
    refreshLive();
  };
  r.onerror = e => {
    if (rec !== r) return;
    const lang = L[recLang(m)].name;
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      mode = '';
      note(inF4T ? 'Free4Talk doesn\'t let apps use the microphone. Type below, or open Babel Live in its own browser tab to talk: quantum-f4t.github.io/f4t-apps/babel-live'
                 : 'The microphone is blocked. Allow it in the browser (the icon in the address bar), then try again.', true);
    } else if (e.error === 'network') { mode = ''; note('Live speech isn\'t working in this browser (Brave and Firefox don\'t support it). Use Chrome or Edge, or type below.', true); }
    else if (e.error === 'audio-capture') { mode = ''; note('No microphone found.', true); }
    else if (e.error === 'language-not-supported') { mode = ''; note(`Live speech doesn't support ${lang} in this browser.`, true); }
    micUi();
  };
  r.onend = () => {
    if (rec !== r) return;
    if (micDraft) { land(micDraft); micDraft = ''; refreshLive(); }
    if (mode === m) { try { r.start(); return; } catch (e) { mode = ''; } }   // the browser stops after a pause: keep going
    micUi();
  };
  mode = m;
  try { r.start(); note(m === 'ear' ? 'The ear hears through your microphone: use speakers (not headphones) or let the person talk near you.' : '', false, m === 'ear' ? 7000 : 0); } catch (e) { mode = ''; }
  micUi();
}
function stopRec() { mode = ''; if (rec) { try { rec.stop(); } catch (e) { /* already stopped */ } } micUi(); }
const startMic = () => startRec('mic'), stopMic = stopRec;
$('#micBtn').addEventListener('click', () => (mode === 'mic' ? stopRec() : startRec('mic')));
$('#earBtn').addEventListener('click', () => (mode === 'ear' ? stopRec() : startRec('ear')));
$('#earLang').addEventListener('change', e => {
  theirs = e.target.value; store.set('babelLive.theirs', theirs);
  if (mode === 'ear') startRec('ear'); else micUi();
});

// ---- languages ----------------------------------------------------------------------------------------------
function setLangs(f, t, a = alt) {
  const micBefore = micLang(), toChanged = t !== to;
  from = f; to = t; alt = a !== t ? a : otherOf(t);
  $('#fromLang').value = from; $('#toLang').value = to;
  store.set('babelLive.from', from); store.set('babelLive.to', to); store.set('babelLive.alt', alt);
  if (micLang() !== micBefore && mode === 'mic') startRec('mic');   // speech recognition listens for the new language
  if (toChanged) retranslateAll();
  micUi();
  refreshLive();
  $('#swapBtn').title = from === 'auto' ? `Switch: the mic listens in ${L[to].name}, you read ${L[alt].name}` : 'Swap the languages';
}
$('#fromLang').addEventListener('change', e => setLangs(e.target.value, to));
$('#toLang').addEventListener('change', e => setLangs(from, e.target.value));
// auto mode: swap the two languages of the conversation (what the mic listens in, and what you read)
$('#swapBtn').addEventListener('click', () => (from === 'auto' ? setLangs('auto', alt, to) : setLangs(to, from)));

// ---- copy / clear -------------------------------------------------------------------------------------------
function copyText(text) {
  const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
  document.body.append(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove(); return ok;
}
$('#copyAll').addEventListener('click', async () => {
  if (!lines.length) { note('Nothing to copy yet.', false, 2500); return; }
  const text = lines.map(l => `${l.text}\n→ ${l.out || ''}`).join('\n\n');
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (e) { ok = copyText(text); }
  const b = $('#copyAll');
  if (ok) { b.innerHTML = ICONS.ok; b.classList.add('done'); setTimeout(() => { b.innerHTML = ICONS.copy; b.classList.remove('done'); }, 1600); }
  else note('Copying is blocked here.', true, 4000);
});
$('#clearAll').addEventListener('click', () => {
  lines.splice(0).forEach(l => l.row.remove());
  $('#empty').hidden = false;
});

// ---- Free4Talk ----------------------------------------------------------------------------------------------
if (f4t) {
  addEventListener('free4talk:me', e => { S.me = e.detail.data || S.me; });
  addEventListener('free4talk:participant-list', e => { S.participants = e.detail.data || []; });
  addEventListener('free4talk:ready', () => { S.ready = true; });
  addEventListener('free4talk:message', e => {
    const { from: who, data } = e.detail || {};
    if (!data || data.type !== 'LINE' || typeof data.text !== 'string' || !(L[data.lang] || data.lang === 'auto') || typeof data.id !== 'string') return;
    addLine(data.text, data.lang, who, data.id.slice(0, 20));
  });
  f4t.sendReady();
  $('.tag').textContent = 'Type or talk: everyone reads it in their own language.';
}
setLangs(from, to);
// open the connection to the translator early, so the first line doesn't wait for it
fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=fr&dt=t&q=hi').catch(() => {});
