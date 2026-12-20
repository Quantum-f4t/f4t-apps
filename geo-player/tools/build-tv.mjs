// Builds geo-player/tv.json: the curated channel list of GEO Player's TV mode, from the public iptv-org API
// (https://github.com/iptv-org/iptv: links to publicly available streams; iptv-org hosts no video).
// Selection: mostly American channels + a few big English-language international news channels, with a logo,
// in useful categories, English names only, no local stations, no duplicates, top 300 by a simple score
// (category, known brand, national streaming service). Always out: adult (nsfw / xxx), closed, iptv-org's blocklist
// (DMCA + nsfw), http-only streams, streams needing a special user agent / referrer, "Geo-blocked" / "Not 24/7".
//
// Steps (Node 18+, curl), from the apps/ folder, with DIR = an empty scratch folder:
//   1. download:  for f in channels streams logos blocklist; do curl -s -o DIR/$f.json https://iptv-org.github.io/api/$f.json; done
//   2. candidates: node geo-player/tools/build-tv.mjs DIR            -> DIR/cand.json, DIR/cand-urls.txt
//   3. check each stream plays from GitHub Pages (status 200 + CORS header):
//      cat DIR/cand-urls.txt | xargs -P 48 -I{} sh -c 'r=$(curl -s -m 8 -o /dev/null -D - -H "Origin: https://quantum-f4t.github.io" -w "CODE:%{http_code}" -L "{}"); echo "{}	$(echo "$r" | grep -o "CODE:[0-9]*")	$(echo "$r" | grep -ic "^access-control-allow-origin")"' > DIR/check.tsv
//   4. final:     node geo-player/tools/build-tv.mjs DIR --final     -> geo-player/tv.json
//      options: --max=20 (keep the top N), --us-only (no international channels)
//   5. play-test the result in the player (some servers pass step 3 but refuse the video pieces) and drop failures.
// Then bump the tv.json ?v= in tv.js.
// Output: { v: date, cats: [...], ch: [[name, category, logo url, [stream urls]], ...] }
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';

const dir = process.argv[2], final = process.argv.includes('--final');
const MAX = +((process.argv.find(a => a.startsWith('--max=')) || '').split('=')[1] || 300);   // --max=20: the top 20
const usOnly = process.argv.includes('--us-only');                                           // American channels only
if (!dir) { console.error('usage: node build-tv.mjs DIR [--final]'); process.exit(1); }
const read = f => JSON.parse(readFileSync(join(dir, f), 'utf8'));

const INTL = ['BBCNews.uk', 'AlJazeeraEnglish.qa', 'France24English.fr', 'DWEnglish.de', 'SkyNews.uk', 'EuronewsEnglish.fr',
  'CNAInternational.sg', 'NHKWorldJapan.jp', 'TRTWorld.tr', 'BloombergTV.us', 'CGTN.cn', 'i24NEWSEnglish.il', 'WION.in',
  'ABCAustralia.au', 'CBCNews.ca', 'GBNews.uk', 'RedBullTV.at', 'FashionTV.fr'];

if (!final) {
  const ch = read('channels.json'), st = read('streams.json'), lg = read('logos.json');
  const bl = new Set(read('blocklist.json').map(b => b.channel));
  const BAD = new Set(['religious', 'shop', 'legislative', 'interactive', 'xxx', 'auto']);
  const ok = new Map();
  for (const c of ch) {
    if (c.is_nsfw || c.closed || bl.has(c.id) || (c.categories || []).some(x => BAD.has(x))) continue;
    if (c.country === 'US' || INTL.includes(c.id)) ok.set(c.id, c);
  }
  const logo = new Map();
  for (const l of lg) {
    if (!l.in_use || l.feed || !ok.has(l.channel) || !/^https:/.test(l.url)) continue;
    const c = logo.get(l.channel); if (!c || (l.width || 0) > (c.width || 0)) logo.set(l.channel, l);
  }
  const urls = new Map();
  for (const s of st) {
    if (!s.channel || !ok.has(s.channel) || s.user_agent || s.referrer || !/^https:\/\//.test(s.url) || (s.labels || []).length) continue;
    const q = parseInt(s.quality) || 0; if (q && q < 480) continue;
    const a = urls.get(s.channel) || []; a.push(s.url); urls.set(s.channel, a);
  }
  const cand = [...urls.keys()].filter(id => logo.has(id))
    .map(id => ({ id, n: ok.get(id).name, k: ok.get(id).categories, l: logo.get(id).url, u: urls.get(id).slice(0, 3) }));
  writeFileSync(join(dir, 'cand.json'), JSON.stringify(cand));
  writeFileSync(join(dir, 'cand-urls.txt'), cand.flatMap(c => c.u).join('\n'));
  console.log(`${cand.length} candidates, ${cand.reduce((n, c) => n + c.u.length, 0)} stream links to check (step 3)`);
  process.exit(0);
}

const good = new Set(readFileSync(join(dir, 'check.tsv'), 'utf8').split('\n')
  .filter(l => { const p = l.split('\t'); return p[1] === 'CODE:200' && +p[2] > 0; }).map(l => l.split('\t')[0]));
const cand = read('cand.json');
const BRAND = /\b(CNN|ABC|CBS|NBC|Fox|FOX|Bloomberg|PBS|Weather|NASA|Red Bull|Reuters|Newsmax|Scripps|Court TV|Law ?& ?Crime|MLB|NFL|NBA|NHL|PGA|Pluto|BBC|Sky|Euronews|NHK|TRT|CGTN|WION|CNA|GB News|Al Jazeera|DW|France 24|USA Today|Yahoo|Cheddar|Newsy|TMZ|Vevo|MTV|Comedy Central|Nickelodeon|Nick|Paramount|AMC|IFC|BET|CMT|Hallmark|Lifetime|A&E|History|Crime|Bob Ross|Baywatch|Star Trek|Mystery Science|Top Gear|Tastemade|Food|HGTV|Discovery|Nat ?Geo|Outside|Stories|Wipeout|Fear Factor|Shark Tank|Antiques|Unsolved|Forensic|Dateline|48 Hours|Cops|Judge|Kitchen|Hell's|Gordon|Fail|Funny|America's|Love|Classic|Western|Action|Horror|Sci-Fi|Anime|Cartoon|Kids|Garfield|Pokémon|Pokemon|Sonic|Power Rangers|Transformers|LEGO|Mr\. Bean|Doctor Who|Pawn|Storage|Bar Rescue|Survivor|Big Brother|Jeopardy|Game Show|Family Feud|Deal or No Deal|Buzzr|Biography|Grit|Charge|Comet|Cozi|Laff|Bounce|Ion|ION|Fuse|Revolt|Stingray|Fight|UFC|Boxing|WWE|Golf|Tennis|Surf|Fishing|Motor|Racing|Monster Jam|Dog|Pet|Animal|Wild|Nature|Science|Space|Tech|Gaming|IGN)\b/i;
const LOCAL = /^[KW][A-Z]{2,3}(-| |$)|^[KW][A-Z]{2,3}[0-9]|\bLocal\b/;
const FOREIGN = /espa[nñ]ol|latino|latin america|cl[aá]sico|classico|deportes|esportes|desenhos|animais|investiga[cç]|naturaleza|neg[oó]cio|policial|a[cç][aã]o\b|brasil|mexicana|jornada|por stingray|puto tv|series retro|\bfilmes\b|\bnovelas?\b|\bcine\b|\bpel[ií]culas\b|\bmisterio\b|\bterror\b|\bcomedia\b|\bvidas\b|\bcocina\b|\bciencia\b|en vivo|\bmundo\b|\binfantil\b|^pluto tv (a |los |las |el |la |o |os )|cozinha|estilo de vida|viagens|mist[eé]rios|natureza|vida real|competencias|documentales|con mi|\b(de|el|y|com|la|le|des)\b|novelescas|l.eponge|fran[cç]ais|acci[oó]n|fic[cç][aã]o|cient[ií]fica|netmovies|maxcine|adrenalina|aventura|coreanos|minuto|criminais|latinas|esponja|quadrada|canal uol|record news|estrella|spanish|\blives\b|jovens/i;
const REGION = /\b(alaska|hawaii|mountain|pacific|eastern\/central|east|west)\b/i;
const CATPRI = { news: 10, sports: 8, movies: 8, series: 7, comedy: 7, kids: 7, animation: 6, music: 7, documentary: 6, entertainment: 6,
  classic: 5, science: 5, travel: 4, cooking: 4, outdoor: 4, lifestyle: 3, education: 3, weather: 5, business: 5, culture: 3, family: 4, general: 1, relax: 2 };
const GROUP = { news: 'News', business: 'News', weather: 'News', sports: 'Sports', movies: 'Movies', series: 'Series', classic: 'Series',
  comedy: 'Comedy', kids: 'Kids', animation: 'Kids', education: 'Kids', music: 'Music', documentary: 'Documentary', science: 'Documentary',
  entertainment: 'Entertainment', general: 'Entertainment', lifestyle: 'Lifestyle', cooking: 'Lifestyle', travel: 'Lifestyle',
  outdoor: 'Lifestyle', family: 'Lifestyle', culture: 'Lifestyle', relax: 'Lifestyle' };
const ORDER = ['News', 'Sports', 'Movies', 'Series', 'Comedy', 'Kids', 'Music', 'Documentary', 'Entertainment', 'Lifestyle'];

const seen = new Set(), rows = [];
for (const c of cand) {
  const u = c.u.filter(x => good.has(x));
  if (!u.length || !GROUP[c.k[0]]) continue;
  if (usOnly && INTL.includes(c.id)) continue;
  if ((LOCAL.test(c.n) && !BRAND.test(c.n)) || FOREIGN.test(c.n)) continue;
  if (/^CBS News (?!24)/.test(c.n)) continue;   // local CBS News cities
  if (GROUP[c.k[0]] === 'News' && !BRAND.test(c.n) && !INTL.includes(c.id)) continue;   // news: known names only
  const key = c.n.toLowerCase().replace(REGION, '').replace(/\s*\d+$/, '').replace(/pluto tv|\(.*?\)|[^a-z0-9]/g, '');
  if (seen.has(key)) continue; seen.add(key);
  let s = Math.max(0, ...c.k.map(k => CATPRI[k] || 0));
  if (BRAND.test(c.n)) s += 8;
  if (INTL.includes(c.id)) s += 6;
  if (c.k.includes('general') && c.k.length === 1 && !BRAND.test(c.n)) s -= 4;
  if (/jmp2\.uk|samsung|plex|roku|amagi|wurl|xumo|tubi|stirr|vizio/i.test(u[0])) s += 2;   // national streaming services
  rows.push({ ...c, u, s });
}
rows.sort((a, b) => b.s - a.s || a.n.localeCompare(b.n));
const per = {}, pick = [];
for (const r of rows) {
  const k = r.k[0]; per[k] = (per[k] || 0) + 1; if (per[k] > 45) continue;
  pick.push(r); if (pick.length >= MAX) break;
}
const ch = pick.map(r => [r.n.slice(0, 60), GROUP[r.k[0]], r.l, r.u]);
const out = { v: new Date().toISOString().slice(0, 10), cats: ORDER.filter(c => ch.some(x => x[1] === c)), ch };
writeFileSync(fileURLToPath(new URL('../tv.json', import.meta.url)), JSON.stringify(out));
console.log(`tv.json: ${ch.length} channels · ` + out.cats.map(c => `${c} ${ch.filter(x => x[1] === c).length}`).join(' · '));
