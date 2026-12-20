/*
 * Radio Browser API client (https://api.radio-browser.info, free, no key).
 * Follows the same rules as the app: no single hard-coded server (mirrors with failover),
 * and a "click" is reported whenever a station is played.
 */
window.RadioAPI = (() => {
  // Known mirrors; the live list from all.api.radio-browser.info is merged in when it answers.
  let hosts = ['de1.api.radio-browser.info', 'de2.api.radio-browser.info', 'fi1.api.radio-browser.info', 'all.api.radio-browser.info'];
  let preferred = null;
  const api_page = () => (matchMedia('(max-width: 640px)').matches ? 24 : 60);

  const shuffle = a => a.map(v => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map(p => p[1]);

  const getJson = async (url, ms = 8000) => {
    const res = await fetch(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined });
    if (!res.ok) throw new Error(res.status);
    return res.json();
  };

  // Refresh the mirror list in the background (cached for a day).
  (async () => {
    try {
      const cached = JSON.parse(localStorage.getItem('ro.hosts') || 'null');
      if (cached && Date.now() - cached.at < 864e5) { hosts = cached.list; return; }
      const list = await getJson('https://all.api.radio-browser.info/json/servers', 5000);
      const names = [...new Set(list.map(s => s.name))].filter(Boolean);
      if (names.length) {
        hosts = shuffle(names);
        localStorage.setItem('ro.hosts', JSON.stringify({ at: Date.now(), list: hosts }));
      }
    } catch { /* keep the defaults */ }
  })();

  /** Asks one mirror; if it fails or hangs for 2.5 s, asks the next one too and takes the first good answer. */
  function request(path) {
    const order = preferred ? [preferred, ...hosts.filter(h => h !== preferred)] : hosts.slice();
    return new Promise((resolve, reject) => {
      let next = 0, failed = 0, done = false;
      const ask = () => {
        if (done || next >= order.length) return;
        const host = order[next++];
        const timer = setTimeout(ask, 2500);
        getJson(`https://${host}/json/${path}`)
          .then(data => { clearTimeout(timer); if (!done) { done = true; preferred = host; resolve(data); } })
          .catch(err => { clearTimeout(timer); if (++failed >= order.length) reject(err); else ask(); });
      };
      ask();
    });
  }

  // On an https page the browser blocks plain-http audio, so only https streams are listed there.
  const httpsPage = location.protocol === 'https:';

  const qs = o => Object.entries(o).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

  /** Cleans a list: drops broken/unplayable stations and duplicate names. */
  function clean(list) {
    const seen = new Set();
    return list.filter(s => {
      const url = s.url_resolved || s.url || '';
      if (!url || s.lastcheckok === 0) return false;
      if (httpsPage && !/^https:/i.test(url)) return false;
      const key = (s.name || '').trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function search(params) {
    const base = { hidebroken: true, limit: api_page(), order: 'clickcount', reverse: true };
    if (httpsPage) base.is_https = true;
    return request(`stations/search?${qs({ ...base, ...params })}`).then(clean);
  }

  return {
    httpsPage,
    stats: () => request('stats'),
    search,
    trending: (offset = 0) => search({ order: 'clicktrend', offset }),
    top: (offset = 0) => search({ order: 'votes', offset }),
    byTag: (tag, offset = 0) => search({ tag, tagExact: false, offset }),
    byCountry: (countrycode, offset = 0) => search({ countrycode, offset }),
    byName: (name, offset = 0) => search({ name, offset }),
    random: () => search({ order: 'random', limit: 30 }),
    /** Stations someone has just started playing, newest first. */
    lastClick: n => request(`stations/lastclick/${n}?hidebroken=true`).then(clean),
    countries: () => request('countries?order=stationcount&reverse=true&hidebroken=true'),
    byUuids: uuids => uuids.length ? request(`stations/byuuid?uuids=${uuids.join(',')}`) : Promise.resolve([]),
    /** Radio Browser asks every player to report plays. */
    click: uuid => request(`url/${uuid}`).catch(() => {}),
  };
})();
