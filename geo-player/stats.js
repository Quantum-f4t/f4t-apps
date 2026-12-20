// GEO Player: ANONYMOUS usage counts (PostHog). Read this before changing it.
// Free4Talk rules: no personal info, no tracking across rooms, no fingerprinting. So:
// - no cookie, no localStorage: a new random id every time the player opens (one open can't be linked to another)
// - never sent: participant ids, names, avatars, song ids/titles, playlist names, the page URL
// - only numbers and simple labels; no PostHog library (no autocapture, no recordings), just one POST per event
// - IP: "Discard client IP data" must stay ON in the PostHog project settings
// Events: player_opened (every copy: host / dj / listener) · room (host's copy: people, DJs, mode, when it changes,
// and every 10 min while music plays) · player_closed (host's copy: minutes open, most people at once).
(() => {
  const KEY = 'phc_ChKAcXWuJVK78HZQfYjWcqzdzKVxUsFcbuLTY2ZKKCWN';   // public, write-only project token
  const URL_ = 'https://us.i.posthog.com/i/v0/e/';
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);   // local tests never send
  const sid = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());
  const openedAt = Date.now();
  let opened = false, lastSig = '', lastRoom = 0, peak = 0, wasHost = false;

  function send(event, props) {
    if (local) return;
    try {
      fetch(URL_, {
        method: 'POST', keepalive: true, credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: KEY, event, distinct_id: sid,
          properties: Object.assign({ $process_person_profile: false, $geoip_disable: true, app: 'geo-player' }, props),
        }),
      }).catch(() => {});
    } catch (_) {}
  }

  const inRoom = () => new Set(everyone().map(p => p.id));
  function room() {
    const ids = inRoom();
    return {
      people: ids.size,
      djs: djs().filter(id => ids.has(id)).length,
      mode: plMode() ? 'playlist' : 'jam',
      playing: !!S.game.playing,
      queue: S.game.queue.length,
    };
  }

  function check(force) {
    if (!S.ready || !isOwner()) return;
    wasHost = true;
    const r = room();
    peak = Math.max(peak, r.people);
    const sig = [r.people, r.djs, r.mode].join('|');
    const now = Date.now();
    // changes are sent at most once a minute (people joining one by one = one event)
    if ((sig !== lastSig && now - lastRoom > 60000) || (force && r.playing)) {
      lastSig = sig; lastRoom = now;
      send('room', r);
    }
  }

  addEventListener('free4talk:ready', () => {
    if (opened) return;
    opened = true;
    send('player_opened', { as: isOwner() ? 'host' : djs().includes(S.me.id) ? 'dj' : 'listener' });
    setTimeout(() => check(), 20000);   // give guests time to arrive before the first room count
  });
  setInterval(() => check(), 30000);
  setInterval(() => check(true), 600000);

  addEventListener('pagehide', () => {
    if (!wasHost || !opened) return;
    opened = false;
    send('player_closed', { minutes: Math.round((Date.now() - openedAt) / 60000), peak_people: peak });
  });
})();
