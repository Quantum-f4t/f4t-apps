// ---- YouTube Data API v3 (official) ------------------------------------------------------------------------------
// Chapters (timestamps in the description), views, channel name + avatar, and YouTube's weekly global music chart.
// The key is a browser key: Google only accepts it from this site, and only for the YouTube Data API.
// Quota: 10,000 units a day, free (over it, lookups just stop until midnight Pacific; nothing is ever billed).
// Every call here costs 1 unit and covers up to 50 videos. Only the host's browser looks songs up (main.js infoTick)
// and shares the playing song's details with the room (game.info); answers are kept in this browser (YTD_CACHE).
const YTD_KEY = 'AIzaSyAp1E19MW9xnUNCo6JLJJOVfLnsBtXrnGw';
const YTD_API = 'https://www.googleapis.com/youtube/v3/';
// "Top 100 Music Videos Global", by YouTube Music Global Charts (YouTube's own chart, updated every week)
// Trending: YouTube Music Charts' weekly "Top 100 Songs" (charts.youtube.com/charts/TopSongs/...), one official playlist
// per country from the channel "YouTube Music Global Charts" (UCrKZcyOJVWnJ60zM1XWllNw). First = Worldwide (default).
const TREND_CHARTS = [['Worldwide', 'PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i'],
  ['Argentina', 'PL4fGSI1pDJn4Kd7YEG9LbUqvt64PLs9Fo'], ['Australia', 'PL4fGSI1pDJn7xvYy-bP6UFeG5tITQgScd'],
  ['Austria', 'PL4fGSI1pDJn6fFTVP30alDfSDAkEtHaNr'], ['Belgium', 'PL4fGSI1pDJn64Up8Ds5BXizLBFZ922jHj'],
  ['Bolivia', 'PL4fGSI1pDJn5Vi4RJX33LnETbjMhmPc9V'], ['Brazil', 'PL4fGSI1pDJn7rGBE8kEC0CqTa1nMh9AKB'],
  ['Canada', 'PL4fGSI1pDJn57Q7WbODbmXjyjgXi0BTyD'], ['Chile', 'PL4fGSI1pDJn777t00zYu_BKjXHUdhkXH9'],
  ['Colombia', 'PL4fGSI1pDJn6CW97F1vSZOkoU7k7VsYk9'], ['Costa Rica', 'PL4fGSI1pDJn6U9fUfBkfy3uyXE7Rtvo4b'],
  ['Czechia', 'PL4fGSI1pDJn5wV1AgglmIN_8okwTkz9WT'], ['Denmark', 'PL4fGSI1pDJn51jFsgXEIR7WdKBychJiMU'],
  ['Dominican Republic', 'PL4fGSI1pDJn4C36SQoHh9fII-EXde2i3k'], ['Ecuador', 'PL4fGSI1pDJn7K4bdLZJ5GppzLDAihF58q'],
  ['Egypt', 'PL4fGSI1pDJn510j-1L8bMgKTyeRwPrXWY'], ['El Salvador', 'PL4fGSI1pDJn6ALv-WRypOl0nGaLgtW6nC'],
  ['Estonia', 'PL4fGSI1pDJn7uCBUO9GemJda1xfqmvV7_'], ['Finland', 'PL4fGSI1pDJn4T5TECl_90hfJsPUu1yi2y'],
  ['France', 'PL4fGSI1pDJn7bK3y1Hx-qpHBqfr6cesNs'], ['Germany', 'PL4fGSI1pDJn6KpOXlp0MH8qA9tngXaUJ-'],
  ['Guatemala', 'PL4fGSI1pDJn7NCQ_U0nwlhidgZ8E3uBQw'], ['Honduras', 'PL4fGSI1pDJn5ZVtAKP9-OKnn09CJ-Znpt'],
  ['Hong Kong', 'PL4fGSI1pDJn4jXaIjA8PNyOkIBmMWjNF9'], ['Hungary', 'PL4fGSI1pDJn6K3QY1nHyhOGQqNCBGbMKi'],
  ['Iceland', 'PL4fGSI1pDJn6pwJw_mb31TUqc9C_gpskG'], ['India', 'PL4fGSI1pDJn4pTWyM3t61lOyZ6_4jcNOw'],
  ['Indonesia', 'PL4fGSI1pDJn5ObxTlEPlkkornHXUiKX1z'], ['Ireland', 'PL4fGSI1pDJn5S_UFt83P-RlBC4CR3JYuo'],
  ['Israel', 'PL4fGSI1pDJn4ECcNLNscMAPND-Degbd5N'], ['Italy', 'PL4fGSI1pDJn5JiDypHxveEplQrd7XQMlX'],
  ['Japan', 'PL4fGSI1pDJn4-UIb6RKHdxam-oAUULIGB'], ['Kenya', 'PL4fGSI1pDJn7z-3xqv1Ujjobcy2pjpZAA'],
  ['Luxembourg', 'PL4fGSI1pDJn4ie_xg2ndQYSEeZrFYvkQf'], ['Malaysia', 'PL4fGSI1pDJn75jVGfyUmvCNB21v_Z4-b-'],
  ['Mexico', 'PL4fGSI1pDJn6fko1AmNa_pdGPZr5ROFvd'], ['Netherlands', 'PL4fGSI1pDJn7CXu1B1U0lYQ0qfPB9TVfa'],
  ['New Zealand', 'PL4fGSI1pDJn6SZ8psSiS6j-QgUACJK4gC'], ['Nicaragua', 'PL4fGSI1pDJn7eCAxG3AuCuottnW_D5C5w'],
  ['Nigeria', 'PL4fGSI1pDJn6Au0oeuQPsd1iFyiU8Br9I'], ['Norway', 'PL4fGSI1pDJn7ywehQhyuuPWo3ayrdSOHn'],
  ['Panama', 'PL4fGSI1pDJn4G4B-V4UTrxD7l5mE9cPS-'], ['Paraguay', 'PL4fGSI1pDJn5G0B8V2PSgs7O9EA4gF5m_'],
  ['Peru', 'PL4fGSI1pDJn4k5jOJjYpq8pluME-gNAnh'], ['Philippines', 'PL4fGSI1pDJn4TGgtEDLeFOonvba_jrsdc'],
  ['Poland', 'PL4fGSI1pDJn68fmsRw9f6g-NzU5UA45v1'], ['Portugal', 'PL4fGSI1pDJn7H0X0bZN4C-I6YeldOvPku'],
  ['Romania', 'PL4fGSI1pDJn5G2T6hrqwSS7ajUA7y4S5l'], ['Russia', 'PL4fGSI1pDJn5C8dBiYt0BTREyCHbZ47qc'],
  ['Saudi Arabia', 'PL4fGSI1pDJn7xNK-XdqvCsqa7I8Nx3IyW'], ['Serbia', 'PL4fGSI1pDJn79dpGvfySMY9w43BluD4lI'],
  ['Singapore', 'PL4fGSI1pDJn4o2QztY4I1iUtmlVWVp8Ta'], ['South Africa', 'PL4fGSI1pDJn7xvqMZR_9OgljLcMQpuKXN'],
  ['South Korea', 'PL4fGSI1pDJn6jXS_Tv_N9B8Z0HTRVJE0m'], ['Spain', 'PL4fGSI1pDJn6sMPCoD7PdSlEgyUylgxuT'],
  ['Sweden', 'PL4fGSI1pDJn7S_JFSuBHol2RH9WphaqzS'], ['Switzerland', 'PL4fGSI1pDJn6Nhmcqn4xr769wwoMmS3DI'],
  ['Taiwan', 'PL4fGSI1pDJn68Qgd3kW_hKrqMhxAHz62W'], ['Tanzania', 'PL4fGSI1pDJn4CI0qH2JZYs2qGXo1itpCG'],
  ['Thailand', 'PL4fGSI1pDJn5gHpWhR17s41BbppFJFf08'], ['Turkey', 'PL4fGSI1pDJn5tdVDtIAZArERm_vv4uFCR'],
  ['Uganda', 'PL4fGSI1pDJn56127QXqxGADbedOpL5z5R'], ['Ukraine', 'PL4fGSI1pDJn4E_HoW5HB-w5vFPkYfo3dB'],
  ['United Arab Emirates', 'PL4fGSI1pDJn71VxNxT-PpECxHCVv8T-oX'],
  ['United Kingdom', 'PL4fGSI1pDJn6_f5P3MnzXg9l3GDfnSlXa'], ['United States', 'PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI'],
  ['Uruguay', 'PL4fGSI1pDJn5caN5mlO8NWCPSyuHkQANg'], ['Vietnam', 'PL4fGSI1pDJn4bRKr6tjRWaGlqRg_zY_is'],
  ['Zimbabwe', 'PL4fGSI1pDJn7PWidyUayXX6-josrejRMG']];

const YTD_CACHE = 'geoPlayerF4T.vinfo', YTD_CH_CACHE = 'geoPlayerF4T.chinfo';
const YTD_FRESH = 24 * 3600e3;   // view counts older than a day are asked again

async function ytdGetJson(path, params) {
  const q = new URLSearchParams({ ...params, key: YTD_KEY });
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 9000);
  try {
    const r = await fetch(YTD_API + path + '?' + q, { signal: ctl.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; } finally { clearTimeout(timer); }
}

// Chapters the way YouTube makes them: lines starting (or ending) with a time, the first at 0:00, at least 3,
// in order, each at least 10 s long. -> [[seconds, title], ...] or []
function parseChapters(desc) {
  const out = [];
  for (const raw of String(desc || '').split(/\r?\n/)) {
    const line = raw.trim();
    let m = line.match(/^[\[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*[-–—:|•.)]*\s*(.+)$/);
    if (!m) { const e = line.match(/^(.+?)\s*[-–—:|•(]*\s*[\[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?$/); if (e) m = [e[0], e[2], e[1]]; }
    if (!m) continue;
    const sec = m[1].split(':').reduce((a, n) => a * 60 + Number(n), 0);
    const title = m[2].replace(/^[\s\-–—:|•.]+|[\s\-–—:|•]+$/g, '').slice(0, 90);
    if (!title) continue;
    if (!out.length && sec !== 0) continue;                              // the list starts at 0:00
    if (out.length && sec < out[out.length - 1][0] + 10) continue;       // in order, 10 s or more apart
    out.push([sec, title]);
    if (out.length >= 100) break;
  }
  return out.length >= 3 ? out : [];
}

const YTD = (() => {
  const read = k => { try { const v = JSON.parse(localStorage.getItem(k) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; } };
  const vids = read(YTD_CACHE), chans = read(YTD_CH_CACHE);
  const keep = (k, obj, max) => {
    const ids = Object.keys(obj);
    if (ids.length > max) ids.sort((a, b) => (obj[a].t || 0) - (obj[b].t || 0)).slice(0, ids.length - max).forEach(id => delete obj[id]);
    try { localStorage.setItem(k, JSON.stringify(obj)); } catch (e) { /* full or blocked */ }
  };
  const asked = {};                   // id -> when we last asked (a failed lookup waits a minute before trying again)
  let wantV = new Set(), wantC = new Set(), timer = 0;
  const api = { onUpdate: null };
  const fresh = v => v && Date.now() - (v.t || 0) < YTD_FRESH;
  async function flush() {
    timer = 0;
    const v = [...wantV], c = [...wantC];
    wantV = new Set(); wantC = new Set();
    let got = false;
    for (let i = 0; i < v.length; i += 50) {
      const ids = v.slice(i, i + 50);
      const j = await ytdGetJson('videos', { part: 'snippet,statistics', id: ids.join(','), maxResults: 50,
        fields: 'items(id,snippet(channelId,channelTitle,description),statistics(viewCount))' });
      if (!j) continue;
      const seen = new Set();
      (j.items || []).forEach(it => {
        seen.add(it.id);
        const s = it.snippet || {};
        vids[it.id] = { c: parseChapters(s.description), ci: s.channelId || '', cn: (s.channelTitle || '').slice(0, 80),
                        vw: Number((it.statistics || {}).viewCount) || 0, t: Date.now() };
        if (s.channelId && !chans[s.channelId]) c.push(s.channelId);
      });
      ids.forEach(id => { if (!seen.has(id)) vids[id] = { c: [], ci: '', cn: '', vw: 0, t: Date.now(), gone: 1 }; });   // removed / private
      got = true;
    }
    const cs = [...new Set(c)];
    for (let i = 0; i < cs.length; i += 50) {
      const j = await ytdGetJson('channels', { part: 'snippet', id: cs.slice(i, i + 50).join(','), maxResults: 50,
        fields: 'items(id,snippet(title,customUrl,thumbnails/default/url))' });
      if (!j) continue;
      (j.items || []).forEach(it => {
        const s = it.snippet || {};
        chans[it.id] = { n: (s.title || '').slice(0, 80), u: /^@[\w.\-]+$/.test(s.customUrl || '') ? s.customUrl : '',
                         av: ((s.thumbnails || {}).default || {}).url || '', t: Date.now() };
      });
      got = true;
    }
    if (got) { keep(YTD_CACHE, vids, 600); keep(YTD_CH_CACHE, chans, 300); if (api.onUpdate) api.onUpdate(); }
  }
  const later = () => { if (!timer) timer = setTimeout(flush, 300); };
  Object.assign(api, {
    // known = answered recently (chapters / channel / views); otherwise asks (batched), at most once a minute per id
    get: id => (fresh(vids[id]) ? vids[id] : null),
    stale: id => vids[id] || null,                       // even an old answer (chapters don't change)
    channel: ci => chans[ci] || null,
    need: ids => {
      const now = Date.now();
      ids.forEach(id => { if (!fresh(vids[id]) && YT_RE.test(id) && !(now - (asked[id] || 0) < 60000)) { asked[id] = now; wantV.add(id); } });
      if (wantV.size) later();
    },
    // Before a song is added: can it play inside GEO Player? { ok: true } | { ok: false, why } | null (YouTube didn't
    // answer: let it through, the player's own error handling still skips it). Asked by the person adding (1 unit).
    // Not caught: videos that are embeddable on paper but that a label blocks on some sites (rare).
    async playable(id) {
      if (!YT_RE.test(id)) return null;
      const j = await ytdGetJson('videos', { part: 'status,contentDetails,snippet', id,
        fields: 'items(status(embeddable,privacyStatus),contentDetails(contentRating/ytRating),snippet(liveBroadcastContent))' });
      if (!j) return null;
      const v = (j.items || [])[0];
      if (!v) return { ok: false, why: 'That video is private or was removed from YouTube.' };
      if ((v.status || {}).embeddable === false) return { ok: false, why: 'Its owner only allows it to play on YouTube itself, so it can\'t play here. Try another upload of the song.' };
      if (((v.contentDetails || {}).contentRating || {}).ytRating === 'ytAgeRestricted') return { ok: false, why: 'It\'s age-restricted on YouTube, so it can\'t play here.' };
      if ((v.snippet || {}).liveBroadcastContent === 'upcoming') return { ok: false, why: 'That premiere or live stream hasn\'t started yet.' };
      return { ok: true };
    },
    // the weekly global chart: [{ id, title }] (first `n` playable songs), or null if YouTube didn't answer
    async trending(n = 20, list = TREND_CHARTS[0][1]) {
      const j = await ytdGetJson('playlistItems', { part: 'snippet', playlistId: list, maxResults: Math.min(50, n + 10),
        fields: 'items(snippet(title,resourceId/videoId))' });
      if (!j) return null;
      const out = [];
      (j.items || []).forEach(it => {
        const s = it.snippet || {}, id = (s.resourceId || {}).videoId;
        if (!id || !YT_RE.test(id) || /^(Private|Deleted) video$/.test(s.title || '') || out.some(x => x.id === id)) return;
        out.push({ id, title: (s.title || '').slice(0, 200) });
      });
      return out.slice(0, n);
    },
  });
  return api;
})();
const YT_RE = /^[\w-]{11}$/;
const channelLink = (ci, ch) => (ch && ch.u ? `https://www.youtube.com/${ch.u}` : `https://www.youtube.com/channel/${ci}`);
const fmtViews = n => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0) + ' views';
