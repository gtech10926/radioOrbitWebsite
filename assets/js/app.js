(() => {
  const $ = id => document.getElementById(id);
  const api = window.RadioAPI;
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SMALL = matchMedia('(max-width: 640px)').matches;
  const PAGE = 20;          // stations shown at first and per "Show more"
  const FETCH = 30;         // asked per request; some are dropped (offline, duplicates, http on https)

  /* ---------------- links into the app ---------------- */
  const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.radioorbit.app';
  // Same referrer as the app's own share links (StationLink.stationIdFromReferrer): after installing, the app opens this station.
  const appLink = uuid => uuid
    ? `${PLAY_URL}&referrer=${encodeURIComponent(`utm_source=app_share&utm_medium=station&utm_campaign=website&utm_content=${uuid}`)}`
    : PLAY_URL;

  /* ---------------- helpers ---------------- */
  const flag = cc => /^[A-Z]{2}$/i.test(cc || '') ? String.fromCodePoint(...[...cc.toUpperCase()].map(c => 0x1F1A5 + c.charCodeAt(0))) : '🌍';
  const GRADS = [['#8F7BFF', '#4A2FD6'], ['#FF8A3D', '#FFB13D'], ['#1FA2FF', '#00B8A9'], ['#00A88A', '#1F7BFF'],
    ['#FF5A4E', '#FF8A3D'], ['#7CC243', '#0E9F6E'], ['#3D7BFE', '#00B8D4'], ['#00A35C', '#00A3A3']];
  const hash = s => [...(s || '')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0);
  const SHORT = { 'united states of america': 'United States', 'the united states of america': 'United States',
    'united kingdom of great britain and northern ireland': 'United Kingdom', 'the united kingdom of great britain and northern ireland': 'United Kingdom',
    'russian federation': 'Russia', 'the russian federation': 'Russia', 'korea, republic of': 'South Korea', 'republic of korea': 'South Korea',
    'the republic of korea': 'South Korea', 'iran, islamic republic of': 'Iran', 'the islamic republic of iran': 'Iran', 'the netherlands': 'Netherlands',
    'viet nam': 'Vietnam', 'the philippines': 'Philippines', 'bolivarian republic of venezuela': 'Venezuela', 'the united arab emirates': 'UAE', 'united arab emirates': 'UAE' };
  const countryName = n => SHORT[(n || '').toLowerCase()] || (n || '').replace(/^The /, '').replace(/\bOf\b/g, 'of').replace(/\bAnd\b/g, 'and');
  const tagsOf = s => [...new Set((s.tags || '').split(',').map(t => t.trim().toLowerCase()))].filter(t => t && t.length <= 16).slice(0, 2);
  const fmt = n => n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(n || 0);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const name = s => (s.name || 'Live radio').trim();
  const where = s => s.country ? `${flag(s.countrycode)} ${countryName(s.country)}` : '🌍 Worldwide';
  const iconUrl = u => /^https:\/\//i.test(u || '') || (!api.httpsPage && /^http:\/\//i.test(u || '')) ? u : '';
  const ic = (n, size) => `<svg class="i"${size ? ` style="width:${size}px;height:${size}px"` : ''}><use href="#i-${n}"/></svg>`;

  // First letter or digit of the name (skips ".", "#", "_"…); a radio when there is none.
  const initial = s => (name(s).match(/[\p{L}\p{N}]/u) || ['📻'])[0].toUpperCase();
  function artwork(s, cls = 'art') {
    const a = document.createElement('div');
    a.className = cls;
    const [c1, c2] = GRADS[Math.abs(hash(s.name)) % GRADS.length];
    a.style.setProperty('--c1', c1); a.style.setProperty('--c2', c2);
    a.append(Object.assign(document.createElement('span'), { className: 'ini', textContent: initial(s) }));
    const src = iconUrl(s.favicon);
    if (src) {
      // Attached right away: a lazy image that is not in the page yet never starts loading.
      const img = new Image(); img.alt = ''; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
      img.onload = () => { if (img.naturalWidth > 8) a.classList.add('has-img'); else img.remove(); };
      img.onerror = () => img.remove();
      img.src = src;
      a.append(img);
    }
    return a;
  }

  let toastTimer;
  function toast(msg, withApp) {
    const t = $('toast');
    t.textContent = msg;
    if (withApp) {
      const a = document.createElement('a');
      a.href = appLink(cur?.stationuuid); a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Get the app';
      t.append(a);
    }
    t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3600);
  }

  /* ---------------- state ---------------- */
  let favs = []; try { favs = JSON.parse(localStorage.getItem('ro.favs') || '[]'); } catch { }
  const isFav = s => !!s && favs.some(f => f.stationuuid === s.stationuuid);
  const slim = s => ({ stationuuid: s.stationuuid, name: s.name, favicon: s.favicon, country: s.country, countrycode: s.countrycode, tags: s.tags,
    url: s.url, url_resolved: s.url_resolved, hls: s.hls, bitrate: s.bitrate, clickcount: s.clickcount, geo_lat: s.geo_lat, geo_long: s.geo_long });
  let cur = null, wanted = false, queue = [];
  let countries = [], globeStations = [];
  // The visitor's country, without asking: the device's time zone says where they are (Asia/Kolkata → India),
  // which is more reliable than the browser language (many people in India use en-US). Language region is the fallback.
  const region = (() => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const cc = (window.TZ_COUNTRY || {})[tz];
      if (cc) return cc;
    } catch { }
    const locs = [...(navigator.languages || []), navigator.language, Intl.DateTimeFormat().resolvedOptions().locale];
    for (const l of locs) { const m = /[-_]([A-Z]{2})\b/i.exec(l || ''); if (m) return m[1].toUpperCase(); }
    return '';
  })();
  const regionName = () => countries.find(c => c.iso_3166_1 === region)?.label || countryName(globeStations.find(s => s.countrycode === region)?.country) || 'your country';
  let mood = region ? 'near' : 'top', country = '', query = '', offset = 0, list = [], buffer = [], exhausted = false, loadToken = 0;

  /* ---------------- stats ---------------- */
  api.stats().then(st => {
    if (st.clicks_last_hour) $('live').textContent = st.clicks_last_hour.toLocaleString();
  }).catch(() => { });

  /* ---------------- player ---------------- */
  const audio = new Audio();
  audio.preload = 'none';
  audio.volume = Number(localStorage.getItem('ro.vol') || 0.8);
  $('vol').value = audio.volume;
  let hls = null, hlsLib = null, watchdog = null, skips = 0;

  function loadHlsLib() {
    return hlsLib ||= new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';
      s.onload = () => res(window.Hls); s.onerror = rej;
      document.head.append(s);
    });
  }

  function updatePlayer(status) {
    $('pName').textContent = cur ? name(cur) : 'Pick a station';
    $('pMeta').textContent = status || (cur ? `${where(cur)}${tagsOf(cur)[0] ? ' · ' + tagsOf(cur)[0] : ''}` : 'Spin the globe or press Play a random station');
    $('pp').innerHTML = ic(wanted ? 'pause' : 'play', 24);
    $('pp').setAttribute('aria-label', wanted ? 'Pause' : 'Play');
    const link = appLink(cur?.stationuuid);
    $('openApp').href = link; $('nYes').href = link; $('storeBtn').href = link;
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = wanted ? 'playing' : 'paused';
    markPlaying();
  }
  function setOn(on) { document.querySelector('.player').classList.toggle('on', on); document.documentElement.classList.toggle('is-playing', on); wave.set(on); }

  // The app's WaveVisualizer (ui/player/PlayerVisuals.kt): three layered sine waves, two in the station's
  // colours (lifted so they show on the violet bar) and a white one. They flow on a 2.4 s cycle while playing,
  // fade at both ends, and settle into a flat line over 0.7 s when paused.
  const wave = (() => {
    const cv = $('wave'), g = cv.getContext('2d');
    let amp = .06, from = .06, to = .06, t0 = 0, raf = 0, colors = ['#E9DDFF', '#C8FF3D'];
    const lift = hex => { const n = parseInt(hex.slice(1), 16), f = .35;
      return `rgb(${[n >> 16, n >> 8 & 255, n & 255].map(v => Math.round(v + (255 - v) * f)).join(',')})`; };
    function frame(now) {
      const w = cv.clientWidth, h = cv.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
      if (!w) { raf = 0; return; }
      if (cv.width !== w * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
      const k = Math.min(1, (now - t0) / 700); amp = from + (to - from) * k;
      const phase = RM ? 0 : (now % 2400) / 2400 * Math.PI * 2, mid = h / 2;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); g.lineCap = 'round';
      [[colors[0], 1, 0], [colors[1], .7, 1.7], ['#fff', .45, 3.4]].forEach(([c, scale, off], i) => {
        g.beginPath();
        for (let s = 0; s <= 80; s++) {
          const x = w * s / 80, edge = Math.sin(Math.PI * s / 80);
          const y = mid + Math.sin(s / 80 * 4 * Math.PI + phase * (1 + i * .35) + off) * mid * .85 * scale * amp * edge;
          s ? g.lineTo(x, y) : g.moveTo(x, y);
        }
        g.strokeStyle = c; g.globalAlpha = i === 2 ? .85 : .9; g.lineWidth = i === 2 ? 1.6 : 2.6; g.stroke();
      });
      g.globalAlpha = 1;
      raf = (to > .5 && !RM) || k < 1 ? requestAnimationFrame(frame) : 0;
    }
    const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
    addEventListener('resize', kick);
    return {
      set(on) { const target = on ? 1 : .06; if (target === to) return kick(); from = amp; to = target; t0 = performance.now(); kick(); },
      color(s) { const [c1, c2] = GRADS[Math.abs(hash(s.name)) % GRADS.length]; colors = [lift(c1), lift(c2)]; kick(); },
    };
  })();

  // The website plays up to 10 different stations per visit; the app is unlimited.
  const LIMIT = 10;
  const played = new Set((() => { try { return JSON.parse(sessionStorage.getItem('ro.played') || '[]'); } catch { return []; } })());
  const canPlay = s => played.has(s.stationuuid) || played.size < LIMIT;
  function showLimit() {
    $('limitApp').href = appLink(cur?.stationuuid);
    const d = $('limit'); if (!d.open) d.showModal();
  }
  $('limitNo').onclick = () => $('limit').close();
  $('limit').addEventListener('click', e => { if (e.target === $('limit')) $('limit').close(); });
  function countPlay(s) {
    if (!s || played.has(s.stationuuid)) return;
    played.add(s.stationuuid);
    try { sessionStorage.setItem('ro.played', JSON.stringify([...played])); } catch { }
    const left = LIMIT - played.size;
    if (left > 0 && left <= 3) toast(`${left} free station${left > 1 ? 's' : ''} left on the website. The app is unlimited.`, true);
  }

  async function play(s, from, opts = {}) {
    if (!canPlay(s)) { showLimit(); return; }
    if (!opts.auto) skips = 0;
    clearTimeout(watchdog);
    cur = s; wanted = true;
    queue = from && from.length ? from : [s];
    const art = artwork(s, 'part art'); art.id = 'pArt'; art.setAttribute('aria-hidden', 'true');
    $('pArt').replaceWith(art);
    wave.color(s); setOn(false);
    updatePlayer('Connecting…');
    document.title = `▶ ${name(s)} · Radio Orbit`; updateQR(); focusGlobe(s);
    api.click(s.stationuuid);
    // A stream that never starts would sit on "Connecting…" forever: give it 12 s.
    watchdog = setTimeout(() => { if (cur === s && wanted && (audio.paused || audio.readyState < 3)) failed(s, 'timeout'); }, 12000);

    if (hls) { hls.destroy(); hls = null; }
    const url = s.url_resolved || s.url;
    try {
      if ((s.hls == 1 || /\.m3u8(\?|$)/i.test(url)) && !audio.canPlayType('application/vnd.apple.mpegurl')) {
        const Hls = await loadHlsLib();
        if (cur !== s) return;
        hls = new Hls();
        hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal && cur === s && wanted) failed(s, 'hls ' + d.details); });
        hls.loadSource(url); hls.attachMedia(audio);
      } else {
        audio.src = url;
      }
      await audio.play();
    } catch (e) {
      if (cur === s && wanted && e?.name !== 'AbortError') failed(s, e?.name || String(e));
    }
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: name(s), artist: `${countryName(s.country) || 'Live radio'} · Radio Orbit`,
        artwork: [{ src: iconUrl(s.favicon) || new URL('assets/img/logo.svg', location.href).href, sizes: '512x512' }] });
    }
  }

  function failed(s, reason) {
    if (s !== cur) return;
    clearTimeout(watchdog);
    console.warn('[Radio Orbit] could not play', name(s), s.url_resolved || s.url, reason);
    if (reason === 'NotAllowedError') {
      wanted = false; updatePlayer('Press play to start');
      toast('🔈 Your browser blocked the sound. Press play once more.');
      return;
    }
    audio.pause(); audio.removeAttribute('src'); audio.load();
    if (hls) { hls.destroy(); hls = null; }
    // Live stations drop out all the time: quietly move on to another one, up to 3 times.
    const pool = queue.filter(x => x.stationuuid !== s.stationuuid);
    if (skips < 3 && pool.length) {
      skips++;
      toast(`📡 ${name(s)} is off air. Trying another station…`);
      return play(pool[Math.floor(Math.random() * Math.min(pool.length, 12))], pool, { auto: true });
    }
    wanted = false; updatePlayer('Off air right now. Try another station');
    toast('😕 These stations are not playing in the browser right now. Try another, or open it in the app.', true);
  }

  function pause() { wanted = false; clearTimeout(watchdog); audio.pause(); setOn(false); updatePlayer('Paused'); }
  function toggle() { if (!cur) return randomStation(); wanted ? pause() : play(cur, queue); }

  audio.addEventListener('playing', () => { if (wanted) { clearTimeout(watchdog); setOn(true); updatePlayer(); countPlay(cur); } });
  audio.addEventListener('waiting', () => { if (wanted) { setOn(false); updatePlayer('Buffering…'); } });
  audio.addEventListener('error', () => { if (wanted && !hls && audio.getAttribute('src')) failed(cur, 'media error ' + (audio.error?.code || '')); });
  $('pp').onclick = toggle;
  $('vol').oninput = e => { audio.volume = e.target.value; localStorage.setItem('ro.vol', e.target.value); };
  if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', () => { if (!wanted) toggle(); });
    navigator.mediaSession.setActionHandler('pause', () => { if (wanted) pause(); });
  }
  document.addEventListener('keydown', e => {
    if (e.code === 'Space' && cur && !/^(INPUT|TEXTAREA|BUTTON|SELECT|A)$/.test(document.activeElement.tagName)) { e.preventDefault(); toggle(); }
  });

  // Loaded ahead of time so the click itself starts the sound (browsers only allow audio right after a click).
  let randomPool = [];
  const refillRandom = () => api.random().then(l => { randomPool = l; }).catch(() => { });
  refillRandom();
  async function randomStation() {
    if (!randomPool.length) { toast('🎲 Spinning the globe…'); await refillRandom(); }
    if (!randomPool.length) return toast('The radio directory is not answering. Try again in a moment.');
    const pick = randomPool.filter(s => s !== cur);
    play(pick[Math.floor(Math.random() * pick.length)], randomPool);
    refillRandom();
  }
  $('rand').onclick = randomStation;

  /* ---------------- app nudge after a few minutes of listening ---------------- */
  let listened = 0, nudged = sessionStorage.getItem('ro.nudged') === '1';
  setInterval(() => {
    if (!wanted || audio.paused) return;
    if (++listened >= 120 && !nudged) {
      nudged = true; sessionStorage.setItem('ro.nudged', '1');
      $('nudgeT').textContent = `Enjoying ${name(cur)}?`;
      $('nudge').classList.add('show');
    }
  }, 1000);
  $('nNo').onclick = () => $('nudge').classList.remove('show');
  $('nYes').addEventListener('click', () => $('nudge').classList.remove('show'));

  /* ---------------- favorites ---------------- */
  function toggleFav(s) {
    if (isFav(s)) { favs = favs.filter(f => f.stationuuid !== s.stationuuid); toast('Removed from favorites'); }
    else { favs.unshift(slim(s)); toast(`♥ Saved ${name(s)}. Take your favorites everywhere:`, true); }
    try { localStorage.setItem('ro.favs', JSON.stringify(favs)); } catch { }
    renderChips(); updatePlayer();
    if (mood === 'fav') load(true); else markPlaying();
  }

  /* ---------------- hero: popular near you ---------------- */
  function renderNear(items, title) {
    $('nearT').textContent = title;
    const ul = $('near'); ul.replaceChildren();
    items.slice(0, 4).forEach(s => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.dataset.uuid = s.stationuuid;
      b.append(artwork(s));
      const t = document.createElement('span');
      t.innerHTML = `<b>${esc(name(s))}</b><small>${esc(where(s))} · ${fmt(s.clickcount)} plays today</small>`;
      b.append(t);
      b.onclick = () => (cur === s && wanted) ? pause() : play(s, items);
      li.append(b); ul.append(li);
    });
  }
  (async () => {
    try {
      let items = region ? await api.byCountry(region) : [];
      if (items.length >= 4) return renderNear(items, `Popular in ${countryName(countries.find(c => c.iso_3166_1 === region)?.name) || flag(region) + ' your country'}`);
      renderNear(await api.trending(), 'Popular right now');
    } catch { $('near').replaceChildren(); }
  })();

  /* ---------------- browse ---------------- */
  const MOODS = [['top', '🔥 Trending'], ['chillout', '😌 Chill'], ['lofi', '🎧 Lo-fi'], ['dance', '🪩 Party'], ['pop', '💃 Pop'], ['hip hop', '🎤 Hip hop'],
    ['rock', '🎸 Rock'], ['jazz', '🎷 Jazz'], ['bollywood', '🎬 Bollywood'], ['classical', '🎻 Classical'], ['80s', '📼 80s'], ['ambient', '🌙 Ambient'],
    ['news', '📰 News and talk'], ['fav', '♥ Favorites']];
  if (region) MOODS.unshift(['near', `📍 Near you ${flag(region)}`]);
  MOODS[MOODS.findIndex(m => m[0] === 'top')][1] = '🌍 Trending worldwide';
  function renderChips() {
    $('chips').innerHTML = MOODS.map(([k, l]) =>
      `<button class="chip" data-mood="${esc(k)}" aria-pressed="${mood === k && !query}">${l}${k === 'fav' ? ` (${favs.length})` : ''}</button>`).join('');
  }
  $('chips').onclick = e => {
    const b = e.target.closest('[data-mood]'); if (!b) return;
    mood = b.dataset.mood; query = ''; $('q').value = '';
    renderChips(); load(true);
  };
  $('searchForm').onsubmit = e => {
    e.preventDefault();
    query = $('q').value.trim();
    renderChips(); load(true);
  };
  $('q').addEventListener('search', () => { if (!$('q').value && query) { query = ''; renderChips(); load(true); } });

  async function fetchStations(off) {
    if (mood === 'near' && !query) {
      const got = await api.search({ countrycode: country || region, order: 'clickcount', offset: off, limit: FETCH });
      if (off || got.length >= 4) return got;
      mood = 'top'; renderChips(); pageMeta();          // hardly any stations there: show the world instead
    }
    const cc = country || undefined;
    if (query) return api.search({ name: query, countrycode: cc, offset: off, limit: FETCH });
    if (mood === 'fav') return Promise.resolve(off ? [] : favs.filter(f => !country || f.countrycode === country));
    if (mood === 'top') return api.search({ order: cc ? 'clickcount' : 'clicktrend', countrycode: cc, offset: off, limit: FETCH });
    return api.search({ tag: mood, countrycode: cc, offset: off, limit: FETCH });
  }

  let listMax = 1;
  // A flowing wave along the bottom of each cover: the app's three layered sines, drawn as two periods
  // side by side so sliding them left by one period loops seamlessly.
  const WAVE_PATHS = [[1, 0], [.7, 1.7], [.45, 3.4]].map(([a, off]) => {
    let d = '';
    for (let x = 0; x <= 400; x += 4) d += `${x ? 'L' : 'M'}${x} ${(15 + Math.sin(x / 100 * 2 * Math.PI + off) * 11 * a).toFixed(2)}`;
    return d;
  });
  const COVER_WAVE = `<svg class="cwave" viewBox="0 0 200 30" preserveAspectRatio="none" aria-hidden="true">${WAVE_PATHS.map((d, k) => `<path class="w${k}" d="${d}"/>`).join('')}</svg>`;

  // Every card shows the same rows: two chips here, from the genre tags, or else the stream format and language.
  function cardTags(s, tags) {
    const t = tags.map(x => x.replace(/^#+/, '')).filter(Boolean).slice(0, 2);
    if (t.length < 2 && s.codec && s.codec !== 'UNKNOWN' && !t.includes(s.codec)) t.push(s.codec);
    const lang = (s.language || '').split(',')[0].trim();
    if (t.length < 2 && lang) t.push(lang);
    if (t.length < 2) t.push('Live radio');
    return t.slice(0, 2);
  }

  function card(s, i) {
    const c = document.createElement('article');
    c.className = 'card'; c.dataset.uuid = s.stationuuid;
    c.style.animationDelay = `${Math.min(i % PAGE, 16) * 30}ms`;
    const [c1, c2] = GRADS[Math.abs(hash(s.name)) % GRADS.length];
    c.style.setProperty('--c1', c1); c.style.setProperty('--c2', c2);
    const cover = document.createElement('div');
    cover.className = 'cover';
    const art = artwork(s, 'art big');
    const tags = tagsOf(s);
    cover.innerHTML = `<span class="live-badge"><i></i>LIVE</span>${(mood === 'top' && !country || mood === 'near') && !query && i < 3 ? `<span class="hot-badge">🔥 #${i + 1}</span>` : ''}
      <span class="eqs" aria-hidden="true"><i></i><i></i><i></i><i></i></span>${COVER_WAVE}`;
    cover.prepend(art);
    const h = document.createElement('button');
    h.className = 'hrt'; h.innerHTML = ic('heart', 20);
    const pl = document.createElement('button');
    pl.className = 'pl';
    cover.append(h, pl);
    const meta = document.createElement('div');
    meta.className = 'meta';
    const pct = Math.max(6, Math.round((s.clickcount || 0) / listMax * 100));
    meta.innerHTML = `<h3 title="${esc(name(s))}">${esc(name(s))}</h3>
      <p class="where">${esc(where(s))} <span class="kbps">${s.bitrate ? `${s.bitrate} kbps` : esc(s.codec || 'Live')}</span></p>
      <div class="ctags">${cardTags(s, tags).map(t => `<span>${esc(t)}</span>`).join('')}</div>
      <div class="pop" title="${fmt(s.clickcount)} plays today"><i style="width:${pct}%"></i><span>${fmt(s.clickcount)} plays today</span></div>`;
    c.append(cover, meta);
    const toggle = () => (cur?.stationuuid === s.stationuuid && wanted) ? pause() : play(s, list);
    pl.onclick = e => { e.stopPropagation(); toggle(); };
    cover.onclick = toggle;
    h.onclick = e => { e.stopPropagation(); toggleFav(s); };
    return c;
  }

  function markPlaying() {
    document.querySelectorAll('.card').forEach(c => {
      const on = !!cur && wanted && c.dataset.uuid === cur.stationuuid;
      const s = list.find(x => x.stationuuid === c.dataset.uuid);
      c.classList.toggle('on', on);
      const pl = c.querySelector('.pl');
      pl.innerHTML = ic(on ? 'pause' : 'play', 24);
      pl.setAttribute('aria-label', `${on ? 'Pause' : 'Play'} ${s ? name(s) : ''}`);
      const h = c.querySelector('.hrt'), fav = isFav(s);
      h.setAttribute('aria-pressed', String(fav));
      h.setAttribute('aria-label', `${fav ? 'Remove' : 'Save'} ${s ? name(s) : ''}`);
    });
    document.querySelectorAll('[data-live-uuid]').forEach(el => el.classList.toggle('on', !!cur && wanted && el.dataset.liveUuid === cur.stationuuid));
    document.querySelectorAll('#near button').forEach(b => {
      const on = !!cur && wanted && b.dataset.uuid === cur.stationuuid;
      b.style.background = on ? 'var(--s2)' : '';
    });
  }

  async function load(reset) {
    const token = ++loadToken;
    const grid = $('grid');
    if (reset) { offset = 0; list = []; buffer = []; exhausted = false; grid.scrollLeft = 0; grid.replaceChildren(...Array.from({ length: SMALL ? 4 : 9 }, () => Object.assign(document.createElement('div'), { className: 'sk-card' }))); }
    busy = true;
    try {
      // Fill a buffer until there are PAGE stations to show; the rest wait for the next "Show more".
      while (buffer.length < PAGE && !exhausted) {
        const got = await fetchStations(offset);
        if (token !== loadToken) return;
        offset += FETCH;
        if (mood === 'fav' && !query || got.length < FETCH / 2) exhausted = true;
        buffer.push(...got.filter(s => !list.some(x => x.stationuuid === s.stationuuid) && !buffer.some(x => x.stationuuid === s.stationuuid)));
      }
      const fresh = buffer.splice(0, PAGE);
      if (reset) listMax = Math.max(1, ...fresh.map(x => x.clickcount || 0));
      const start = list.length;
      list = list.concat(fresh);
      if (reset) grid.replaceChildren();
      if (!list.length) {
        grid.innerHTML = `<p class="empty">${mood === 'fav' && !query ? 'No favorites yet. Tap the heart on any station to keep it here.' : 'No stations match. Try another mood, word or country.'}</p>`;
      } else fresh.forEach((s, i) => grid.append(card(s, start + i)));
      markPlaying();
      hasMore = !(!buffer.length && exhausted);
      busy = false;
    } catch {
      busy = false;
      if (token === loadToken && reset) grid.innerHTML = '<p class="empty">The radio directory is not answering right now. Give it a second and try again.</p>';
    }
  }
  // The list is a two-row rail that scrolls sideways; more stations load as you reach its end.
  let busy = false, hasMore = false;
  const rail = $('grid');
  rail.addEventListener('scroll', () => {
    if (!busy && hasMore && rail.scrollLeft + rail.clientWidth > rail.scrollWidth - 700) load(false);
  }, { passive: true });
  const railStep = () => Math.max(240, rail.clientWidth * .8);
  $('railPrev').onclick = () => rail.scrollBy({ left: -railStep(), behavior: RM ? 'auto' : 'smooth' });
  $('railNext').onclick = () => rail.scrollBy({ left: railStep(), behavior: RM ? 'auto' : 'smooth' });

  /* ---------------- countries ---------------- */
  function setCountry(cc, scroll) {
    country = cc;
    $('country').value = cc; $('country2').value = cc;
    if (mood === 'fav' || mood === 'near') mood = 'top';
    renderChips(); load(true);
    const s = globeStations.find(x => x.countrycode === cc);
    if (s) focusGlobe(s);
    if (scroll && cc) $('browse').scrollIntoView({ behavior: RM ? 'auto' : 'smooth' });
  }
  $('country').onchange = e => setCountry(e.target.value, true);
  $('country2').onchange = e => setCountry(e.target.value, false);
  $('navCountries').onclick = () => setTimeout(() => $('country2').focus(), 400);
  api.countries().then(all => {
    countries = all.filter(c => /^[A-Z]{2}$/.test(c.iso_3166_1 || '') && c.stationcount >= 15)
      .map(c => ({ ...c, label: countryName(c.name) })).sort((a, b) => a.label.localeCompare(b.label));
    const opts = countries.map(c => `<option value="${c.iso_3166_1}">${flag(c.iso_3166_1)} ${esc(c.label)}</option>`).join('');
    $('country').insertAdjacentHTML('beforeend', opts);
    $('country2').insertAdjacentHTML('beforeend', opts);
    const mine = countries.find(c => c.iso_3166_1 === region);
    if (mine && /your country/.test($('nearT').textContent)) $('nearT').textContent = `Popular in ${mine.label}`;
    if (country) { $('country').value = country; $('country2').value = country; }
    if (country || mood === 'near') pageMeta();
  }).catch(() => { });

  $('gameApp').href = `${PLAY_URL}&referrer=${encodeURIComponent('utm_source=app_share&utm_medium=game&utm_campaign=website&utm_content=game')}`;

  /* ---------------- QR code ---------------- */
  let qr = null;
  function updateQR() {
    const s = cur;
    const url = appLink(s?.stationuuid);
    $('qrText').textContent = s ? `It opens ${name(s)} in the app.` : 'Opens Radio Orbit on Google Play.';
    if (typeof QRCode === 'undefined') return;
    if (!qr) qr = new QRCode($('qr'), { text: url, width: 170, height: 170, colorDark: '#14102B', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.M });
    else { qr.clear(); qr.makeCode(url); }
  }
  window.addEventListener('load', updateQR);

  /* ---------------- globe ---------------- */
  const LAND = [
    [[-168,66],[-140,70],[-95,72],[-80,63],[-60,55],[-53,47],[-70,42],[-76,35],[-81,25],[-90,29],[-97,26],[-97,18],[-88,15],[-83,9],[-78,8],[-92,14],[-105,20],[-112,30],[-117,33],[-124,40],[-124,48],[-135,57],[-150,60],[-165,60]],
    [[-55,60],[-43,60],[-20,70],[-20,80],[-60,82],[-70,77],[-55,68]],
    [[-78,8],[-60,10],[-50,0],[-35,-6],[-40,-22],[-48,-28],[-58,-38],[-65,-55],[-72,-50],[-73,-40],[-71,-18],[-81,-5],[-80,1]],
    [[-10,36],[-9,43],[-2,44],[-5,48],[2,51],[8,54],[8,57],[5,62],[15,69],[28,71],[40,67],[40,45],[28,41],[26,36],[20,40],[12,44],[15,38],[8,44],[3,43]],
    [[-17,15],[-17,21],[-10,30],[-6,35],[10,37],[20,31],[32,31],[34,28],[43,12],[51,11],[40,-3],[40,-15],[33,-26],[20,-35],[17,-29],[12,-18],[13,-5],[9,4],[-8,4],[-14,10]],
    [[28,41],[36,36],[35,32],[43,12],[52,16],[58,22],[56,26],[62,25],[67,24],[73,20],[77,8],[80,15],[88,22],[92,22],[98,16],[100,6],[104,1],[104,10],[109,12],[107,21],[118,24],[122,31],[120,38],[122,40],[127,35],[129,42],[140,48],[142,58],[160,60],[170,65],[180,68],[180,72],[140,73],[110,77],[80,73],[60,70],[40,67],[40,45]],
    [[130,31],[136,34],[141,36],[142,41],[145,44],[141,45],[139,40],[133,34]],
    [[114,-22],[122,-18],[130,-12],[137,-12],[142,-11],[146,-19],[153,-26],[150,-37],[141,-38],[135,-35],[129,-32],[115,-34]],
    [[109,1],[117,7],[119,1],[116,-4],[110,-3]], [[95,5],[106,-6],[104,-5],[98,2]], [[-5,50],[1,51],[-2,56],[-5,58],[-6,55]],
    [[172,-34],[178,-38],[174,-41],[167,-46],[172,-41]], [[44,-25],[47,-25],[50,-15],[49,-12],[44,-17]], [[-25,64],[-14,64],[-14,66],[-22,66.5]]
  ];
  const pip = (x, y, p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const [xi, yi] = p[i], [xj, yj] = p[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
  const DOTS = [];
  for (let la = -56; la <= 80; la += 2.6) { const st = 2.6 / Math.cos(la * Math.PI / 180); for (let lo = -180; lo < 180; lo += st) if (LAND.some(p => pip(lo, la, p))) DOTS.push([la, lo]); }
  const cv = $('globe'), g = cv.getContext('2d'), rad = Math.PI / 180;
  let W = 0, H = 0, dpr = 1, rot = { lon: 40, lat: 18 }, target = null, drag = null, hover = null, tick = 0;
  new ResizeObserver(() => { dpr = Math.min(devicePixelRatio || 1, 2); W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr; }).observe(cv);
  const lat = s => +s.geo_lat, lon = s => +s.geo_long;
  function focusGlobe(s) { if (Number.isFinite(lat(s)) && Number.isFinite(lon(s)) && (s.geo_lat != null)) target = { lat: lat(s), lon: lon(s) }; }
  function proj(la, lo, R, cx, cy) {
    const p = la * rad, l = (lo - rot.lon) * rad, p0 = rot.lat * rad;
    const z = Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l);
    return { x: cx + R * Math.cos(p) * Math.sin(l), y: cy - R * (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(l)), z };
  }
  function label(x, y, txt, sub, hot) {
    g.font = '700 13px Poppins, sans-serif';
    const tw = g.measureText(txt).width; g.font = '500 12px Poppins, sans-serif';
    const w = Math.min(Math.max(tw, sub ? g.measureText(sub).width : 0) + 22, W - 8), h = sub ? 44 : 30;
    const bx = Math.min(Math.max(x - w / 2, 4), W - w - 4); let by = y - h - 14; if (by < 4) by = y + 14;
    if (hot) { const gr = g.createLinearGradient(bx + w, by, bx, by + h); gr.addColorStop(0, '#A855FF'); gr.addColorStop(1, '#4A1FD0'); g.fillStyle = gr; }
    else g.fillStyle = '#F3F2F8';
    g.beginPath(); g.roundRect ? g.roundRect(bx, by, w, h, 12) : g.rect(bx, by, w, h); g.fill();
    g.save(); g.beginPath(); g.rect(bx, by, w - 8, h); g.clip();
    g.fillStyle = hot ? '#fff' : '#14102B'; g.font = '700 13px Poppins, sans-serif'; g.fillText(txt, bx + 11, by + 20);
    if (sub) { g.font = '500 12px Poppins, sans-serif'; g.fillStyle = hot ? 'rgba(255,255,255,.85)' : '#5F5878'; g.fillText(sub, bx + 11, by + 36); }
    g.restore();
  }
  // The orbit ring reaches 1.3 × R (tilted, ≈1.26 × R across), plus the moon: keep all of it inside the canvas.
  const globeR = () => Math.min(W, H) * .37;
  function draw() {
    tick++;
    if (!drag) {
      if (target) {
        const d = ((target.lon - rot.lon + 540) % 360) - 180, dl = Math.max(-50, Math.min(50, target.lat)) - rot.lat;
        rot.lon += d * .06; rot.lat += dl * .06;
        if (Math.abs(d) < .2 && Math.abs(dl) < .2) target = null;
      } else if (!RM) rot.lon += .05;
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const cx = W / 2, cy = H / 2, R = globeR();
    // The logo's orbit around the globe. The back half is drawn before the globe, so the globe hides it;
    // the front half after, over it. Two moons with glowing tails race round so the motion reads at a glance.
    const ORX = R * 1.3, ORY = R * .34, TILT = -.26;
    const orb = front => {
      g.save(); g.translate(cx, cy); g.rotate(TILT);
      const ring = document.documentElement.dataset.theme === 'light' ? '106,31,232' : '255,255,255';
      g.strokeStyle = `rgba(${ring},${front ? .85 : .28})`; g.lineWidth = front ? 2.6 : 1.6;
      g.beginPath(); g.ellipse(0, 0, ORX, ORY, 0, front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2); g.stroke();
      const base = tick * (RM ? 0 : .014);
      [[0, '200,255,61'], [Math.PI, '163,123,255']].forEach(([off, rgb]) => {
        const a0 = base + off;
        for (let k = 18; k >= 0; k--) {               // the tail: fading dots behind the moon
          const a = a0 - k * .045, inFront = Math.sin(a) > 0;
          if (inFront !== front) continue;
          const depth = (Math.sin(a) + 1) / 2;         // 0 at the back, 1 at the front
          const r = (k ? 4.2 * (1 - k / 19) : 6.5) * (.65 + .55 * depth);
          g.fillStyle = `rgba(${rgb},${k ? .55 * (1 - k / 19) : 1})`;
          g.shadowColor = `rgb(${rgb})`; g.shadowBlur = k ? 0 : 16;
          g.beginPath(); g.arc(Math.cos(a) * ORX, Math.sin(a) * ORY, r, 0, 7); g.fill();
        }
      });
      g.restore();
    };
    orb(false);
    const gr = g.createRadialGradient(cx - R * .35, cy - R * .4, R * .1, cx, cy, R); gr.addColorStop(0, '#3A1F8F'); gr.addColorStop(1, '#0E0A22');
    g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.fill();
    // The logo's orbit: back half behind the globe, front half over it, with a lime moon.
    g.strokeStyle = 'rgba(243,242,248,.07)'; g.lineWidth = 1;
    for (let lo = -180; lo < 180; lo += 30) { g.beginPath(); let pen = false; for (let la = -90; la <= 90; la += 4) { const p = proj(la, lo, R, cx, cy); if (p.z > 0) { pen ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y); pen = true; } else pen = false; } g.stroke(); }
    for (let la = -60; la <= 60; la += 30) { g.beginPath(); let pen = false; for (let lo = -180; lo <= 180; lo += 4) { const p = proj(la, lo, R, cx, cy); if (p.z > 0) { pen ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y); pen = true; } else pen = false; } g.stroke(); }
    const ds = Math.max(1.1, R / 190);
    for (const [la, lo] of DOTS) { const p = proj(la, lo, R, cx, cy); if (p.z > 0) { g.fillStyle = `rgba(190,160,255,${.15 + .6 * p.z})`; g.fillRect(p.x - ds / 2, p.y - ds / 2, ds * 1.3, ds * 1.3); } }
    const vis = [];
    const showCur = cur;
    for (const s of globeStations) {
      const p = proj(lat(s), lon(s), R, cx, cy); if (p.z <= .05) continue; vis.push([s, p]);
      const on = showCur && showCur.stationuuid === s.stationuuid, hv = hover === s;
      if (on && wanted && !RM) { const k = (tick % 90) / 90; g.strokeStyle = `rgba(200,255,61,${1 - k})`; g.lineWidth = 2; g.beginPath(); g.arc(p.x, p.y, 6 + k * 18, 0, 7); g.stroke(); }
      g.fillStyle = 'rgba(200,255,61,.18)'; g.beginPath(); g.arc(p.x, p.y, on || hv ? 10 : 6, 0, 7); g.fill();
      g.fillStyle = on ? '#fff' : '#C8FF3D'; g.beginPath(); g.arc(p.x, p.y, on || hv ? 4.6 : 2.6, 0, 7); g.fill();
    }
    orb(true);
    for (const [s, p] of vis) if (hover === s && (!showCur || showCur.stationuuid !== s.stationuuid)) label(p.x, p.y, name(s).slice(0, 34), `${where(s)}${tagsOf(s)[0] ? ' · ' + tagsOf(s)[0] : ''}`);
    for (const [s, p] of vis) if (showCur && showCur.stationuuid === s.stationuuid) label(p.x, p.y, name(s).slice(0, 34), wanted ? `On air · ${countryName(s.country)}` : countryName(s.country), true);
    requestAnimationFrame(draw);
  }
  function hit(e) {
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, R = globeR();
    let best = null, bd = 16;
    for (const s of globeStations) { const p = proj(lat(s), lon(s), R, W / 2, H / 2); if (p.z <= .05) continue; const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = s; } }
    return best;
  }
  cv.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, m: 0 }; cv.setPointerCapture(e.pointerId); cv.classList.add('drag'); });
  cv.addEventListener('pointermove', e => {
    if (drag) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.m += Math.abs(dx) + Math.abs(dy); drag.x = e.clientX; drag.y = e.clientY; rot.lon -= dx * .35; rot.lat = Math.max(-60, Math.min(60, rot.lat + dy * .35)); target = null; }
    else { hover = hit(e); cv.style.cursor = hover ? 'pointer' : 'grab'; }
  });
  cv.addEventListener('pointerup', e => {
    const m = drag ? drag.m : 99; drag = null; cv.classList.remove('drag');
    if (m < 6) { const s = hit(e); if (s) play(s, globeStations); }
  });
  cv.addEventListener('pointerleave', () => { hover = null; });

  // Real stations with a location, spread out so one city doesn't cover the rest.
  api.search({ has_geo_info: true, order: 'clickcount', limit: SMALL ? 200 : 400 }).then(all => {
    const cells = new Set();
    globeStations = all.filter(s => {
      if (!Number.isFinite(+s.geo_lat) || !Number.isFinite(+s.geo_long) || (+s.geo_lat === 0 && +s.geo_long === 0)) return false;
      const key = `${Math.round(+s.geo_lat / 1.5)}:${Math.round(+s.geo_long / 1.5)}`;
      if (cells.has(key)) return false;
      cells.add(key); return true;
    });
    const home = globeStations.find(s => s.countrycode === region);
    if (home) focusGlobe(home);
  }).catch(() => { });

  /* ---------------- Android TV / Android Auto slideshows ---------------- */
  document.querySelectorAll('[data-slides]').forEach(box => {
    const imgs = [...box.querySelectorAll('img')];
    const tabs = [...box.closest('.dev-art').querySelectorAll('.slide-tabs button')];
    let i = 0, timer = null, visible = false;
    const show = n => {
      i = (n + imgs.length) % imgs.length;
      imgs.forEach((im, k) => im.classList.toggle('on', k === i));
      tabs.forEach((t, k) => t.setAttribute('aria-pressed', String(k === i)));
    };
    const start = () => { clearInterval(timer); if (!RM && visible) timer = setInterval(() => show(i + 1), 4000); };
    tabs.forEach((t, k) => t.onclick = () => { show(k); start(); });
    box.addEventListener('mouseenter', () => clearInterval(timer));
    box.addEventListener('mouseleave', start);
    // Only cycle while the device is on screen.
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; visible ? start() : clearInterval(timer); }, { threshold: .3 }).observe(box);
  });

  /* ---------------- trending ticker ---------------- */
  function tickerItem(s, pool) {
    const b = document.createElement('button');
    b.className = 'tick'; b.dataset.liveUuid = s.stationuuid;
    b.append(artwork(s, 'art tiny'));
    b.append(Object.assign(document.createElement('span'), { textContent: `${name(s)} · ${flag(s.countrycode)}` }));
    b.onclick = () => (cur?.stationuuid === s.stationuuid && wanted) ? pause() : play(s, pool);
    return b;
  }
  api.trending().then(l => {
    const pool = l.slice(0, 24);
    if (!pool.length) return;
    const t = $('ticker');
    t.replaceChildren(...pool.map(s => tickerItem(s, pool)));
    markPlaying();
  }).catch(() => { });

  $('tPrev').onclick = () => $('ticker').scrollBy({ left: -$('ticker').clientWidth * .8, behavior: RM ? 'auto' : 'smooth' });
  $('tNext').onclick = () => $('ticker').scrollBy({ left: $('ticker').clientWidth * .8, behavior: RM ? 'auto' : 'smooth' });

  /* ---------------- "someone just tuned in" live feed ---------------- */
  let feed = [], feedI = 0;
  const refreshFeed = () => api.lastClick(20).then(l => { if (l.length) feed = l; }).catch(() => { });
  function showFeed() {
    if (!feed.length) return;
    const s = feed[feedI++ % feed.length], el = $('tunein');
    el.hidden = false; el.classList.remove('pop-in'); void el.offsetWidth; el.classList.add('pop-in');
    $('tuneinText').innerHTML = `Someone just tuned in to <b>${esc(name(s).slice(0, 40))}</b> ${flag(s.countrycode)}`;
    el.onclick = () => play(s, feed);
  }
  refreshFeed().then(showFeed);
  setInterval(showFeed, 4000);
  setInterval(refreshFeed, 30000);

  /* ---------------- Global Top 8 ---------------- */
  api.top().then(l => {
    const top = l.slice(0, 8);
    if (!top.length) return;
    const medal = ['🥇', '🥈', '🥉'];
    const pod = $('podium'); pod.replaceChildren();
    [1, 0, 2].forEach(k => {     // silver, gold, bronze, like a real podium
      const s = top[k]; if (!s) return;
      const b = document.createElement('button');
      b.className = `pod p${k + 1}`; b.dataset.liveUuid = s.stationuuid;
      b.append(artwork(s, 'art big'));
      b.insertAdjacentHTML('beforeend', `<span class="medal">${medal[k]}</span><b>${esc(name(s))}</b><small>${esc(where(s))}</small><span class="votes">${fmt(s.votes)} votes</span><span class="step">${k + 1}</span>`);
      b.onclick = () => (cur?.stationuuid === s.stationuuid && wanted) ? pause() : play(s, top);
      pod.append(b);
    });
    const max = top[3]?.votes || 1;
    $('ranks').replaceChildren(...top.slice(3).map((s, i) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.className = 'rank-row'; b.dataset.liveUuid = s.stationuuid;
      b.innerHTML = `<span class="rn">${i + 4}</span>`;
      b.append(artwork(s));
      b.insertAdjacentHTML('beforeend', `<span class="rt"><b>${esc(name(s))}</b><small>${esc(where(s))}${tagsOf(s)[0] ? ' · ' + esc(tagsOf(s)[0]) : ''}</small></span>
        <span class="rbar"><i style="width:${Math.max(8, s.votes / max * 100)}%"></i></span><span class="rv">${fmt(s.votes)} votes</span>${ic('play', 20)}`);
      b.onclick = () => (cur?.stationuuid === s.stationuuid && wanted) ? pause() : play(s, top);
      li.append(b); return li;
    }));
    markPlaying();
  }).catch(() => { });

  /* ---------------- share the playing station ---------------- */
  // The link opens the website on this station (?play=<id>); the phone's share sheet where there is one,
  // otherwise the link is copied.
  $('pShare').onclick = async () => {
    if (!cur) return toast('Play a station first, then share it.');
    const url = `${location.origin}${location.pathname}?play=${cur.stationuuid}`;
    const text = `Listening to ${name(cur)} live on Radio Orbit 📻`;
    try {
      if (navigator.share) await navigator.share({ title: name(cur), text, url });
      else { await navigator.clipboard.writeText(`${text} ${url}`); toast('🔗 Link copied. Send it to a friend!'); }
    } catch { }
  };

  /* ---------------- links like ?country=IN, ?genre=jazz, ?q=bbc, ?play=<id> ---------------- */
  const MOOD_KEYS = new Set(MOODS.map(m => m[0]));
  function pageMeta() {
    const cn = country && (countries.find(c => c.iso_3166_1 === country)?.label || country);
    const g = !['top', 'fav', 'near'].includes(mood) ? (MOODS.find(m => m[0] === mood)?.[1].replace(/^\S+\s/, '') || mood) : '';
    let title = 'Radio Orbit: FM Radio Online';
    let h = 'Browse live radio by mood';
    if (query) { title = `${query} radio: listen live online free · Radio Orbit`; h = `Stations for “${query}”`; }
    else if (mood === 'near' && !country) h = `${flag(region)} Popular near you in ${regionName()}`;
    else if (cn && g) { title = `${g} radio stations in ${cn}: listen live free · Radio Orbit`; h = `${flag(country)} ${g} radio in ${cn}`; }
    else if (cn) { title = `${cn} radio stations: listen to live ${cn} FM online free · Radio Orbit`; h = `${flag(country)} Live radio from ${cn}`; }
    else if (g) { title = `${g} radio: listen to live ${g.toLowerCase()} stations online free · Radio Orbit`; h = `${g} radio stations`; }
    document.title = cur && wanted ? `▶ ${name(cur)} · Radio Orbit` : title;
    $('browseTitle').textContent = h;
    const params = new URLSearchParams();
    if (country) params.set('country', country);
    if (g) params.set('genre', mood);
    if (query) params.set('q', query);
    const qs = params.toString();
    history.replaceState(null, '', qs ? `?${qs}${location.hash}` : location.pathname + location.hash);
    let can = document.querySelector('link[rel=canonical]');
    if (!can) { can = document.createElement('link'); can.rel = 'canonical'; document.head.append(can); }
    can.href = `${location.origin}${location.pathname}${qs ? '?' + qs : ''}`;
  }
  // Re-run after every list change.
  const loadBase = load;
  load = function (reset) { if (reset) pageMeta(); return loadBase(reset); };
  document.querySelectorAll('[data-country]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault(); query = ''; $('q').value = ''; setCountry(a.dataset.country, true);
  }));
  document.querySelectorAll('[data-genre]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault(); query = ''; $('q').value = ''; country = ''; $('country').value = ''; $('country2').value = '';
    mood = a.dataset.genre; renderChips(); load(true);
    $('browse').scrollIntoView({ behavior: RM ? 'auto' : 'smooth' });
  }));
  (() => {
    const p = new URLSearchParams(location.search);
    const cc = (p.get('country') || '').toUpperCase(), gq = (p.get('genre') || p.get('mood') || '').toLowerCase(), q = p.get('q') || '';
    if (/^[A-Z]{2}$/.test(cc)) { country = cc; $('country').value = cc; $('country2').value = cc; }
    if (gq) mood = gq;                       // any Radio Browser tag works, even if it has no chip
    if (q) { query = q; $('q').value = q; }
    const id = p.get('play');
    if (/^[0-9a-f-]{36}$/i.test(id || '')) api.byUuids([id]).then(([s]) => {
      if (!s) return;
      cur = s; queue = [s];
      const art = artwork(s, 'part art'); art.id = 'pArt'; $('pArt').replaceWith(art);
      updatePlayer('Press play to listen'); updateQR(); focusGlobe(s);
      toast(`📻 ${name(s)} is ready. Press play!`);
    }).catch(() => { });
    if (country || gq || q) setTimeout(() => $('browse').scrollIntoView(), 300);
  })();
  // A chip for a tag without one (from a ?genre= link)
  const renderChipsBase = renderChips;
  renderChips = function () {
    renderChipsBase();
    if (!MOOD_KEYS.has(mood) && !query) $('chips').insertAdjacentHTML('afterbegin', `<button class="chip" data-mood="${esc(mood)}" aria-pressed="true">🎵 ${esc(mood)}</button>`);
  };

  /* ---------------- scroll reveal ---------------- */
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: .12 });
  document.querySelectorAll('.reveal:not(.in)').forEach(el => io.observe(el));
  $('year').textContent = new Date().getFullYear();

  /* ---------------- quotes: the welcome screen and the quote card ---------------- */
  // Famous lines only where the source is well known; the rest are Radio Orbit's own.
  const QUOTES = [
    { t: 'Without music, life would be a mistake.', a: 'Friedrich Nietzsche', tag: 'jazz', b: 'Play some jazz' },
    { t: 'Every country has a soundtrack. Find yours.', a: 'Radio Orbit', tag: 'near', b: 'Play what’s popular near you' },
    { t: 'One good thing about music, when it hits you, you feel no pain.', a: 'Bob Marley, “Trenchtown Rock”', tag: 'reggae', b: 'Play some reggae' },
    { t: 'Close your eyes. Press play. Land somewhere new.', a: 'Radio Orbit', tag: 'random', b: 'Take me anywhere' },
    { t: 'If music be the food of love, play on.', a: 'William Shakespeare, Twelfth Night', tag: 'love songs', b: 'Play love songs' },
    { t: 'Somewhere in the world, someone is playing your next favourite song.', a: 'Radio Orbit', tag: 'top', b: 'Find it in what’s trending' },
    { t: 'Music expresses that which cannot be said and on which it is impossible to be silent.', a: 'Victor Hugo', tag: 'classical', b: 'Play classical' },
    { t: 'Travel the world without leaving your room.', a: 'Radio Orbit', tag: 'random', b: 'Spin the globe' },
    { t: 'After silence, that which comes nearest to expressing the inexpressible is music.', a: 'Aldous Huxley', tag: 'ambient', b: 'Play something calm' },
    { t: 'Music is the universal language of mankind.', a: 'Henry Wadsworth Longfellow', tag: 'world music', b: 'Play world music' },
    { t: 'Where words fail, music speaks.', a: 'Hans Christian Andersen', tag: 'instrumental', b: 'Play instrumental' },
    { t: 'The radio is on. The world is listening. Join in.', a: 'Radio Orbit', tag: 'top', b: 'Join the world' },
  ];
  async function playQuote(q) {
    if (q.tag === 'random') return randomStation();
    if (q.tag === 'near' && region) { const l = await api.byCountry(region).catch(() => []); if (l.length) return play(l[Math.floor(Math.random() * Math.min(8, l.length))], l); }
    if (q.tag === 'top' || q.tag === 'near') { const l = await api.trending().catch(() => []); if (l.length) return play(l[Math.floor(Math.random() * Math.min(10, l.length))], l); }
    const l = await api.search({ tag: q.tag, order: 'clickcount', limit: 20 }).catch(() => []);
    if (l.length) play(l[Math.floor(Math.random() * Math.min(10, l.length))], l); else randomStation();
  }
  // Quote card: a new quote every 8 s, paused while the pointer is on it.
  let qi = Math.floor(Math.random() * QUOTES.length), qTimer = null;
  const qCard = document.querySelector('.quote-card');
  $('qDots').innerHTML = QUOTES.map((_, i) => `<button aria-label="Quote ${i + 1}"></button>`).join('');
  function showQuote(i) {
    qi = (i + QUOTES.length) % QUOTES.length;
    const q = QUOTES[qi];
    qCard.classList.remove('swap'); void qCard.offsetWidth; qCard.classList.add('swap');
    $('qText').textContent = q.t; $('qBy').textContent = q.a; $('qPlayT').textContent = q.b;
    [...$('qDots').children].forEach((d, k) => d.setAttribute('aria-pressed', String(k === qi)));
  }
  const qStart = () => { clearInterval(qTimer); if (!RM) qTimer = setInterval(() => showQuote(qi + 1), 8000); };
  [...$('qDots').children].forEach((d, k) => d.onclick = () => { showQuote(k); qStart(); });
  qCard.addEventListener('mouseenter', () => clearInterval(qTimer));
  qCard.addEventListener('mouseleave', qStart);
  $('qPlay').onclick = () => playQuote(QUOTES[qi]);
  showQuote(qi); qStart();

  // Welcome screen: once per visit, a greeting for the visitor's time of day and a quote, then it fades away.
  (() => {
    const w = $('welcome');
    if (!w.classList.contains('show')) { w.remove(); return; }
    try { sessionStorage.setItem('ro.welcomed', '1'); } catch { }
    const h = new Date().getHours();
    const hello = h < 5 ? 'Late-night vibes 🌌' : h < 12 ? 'Good morning ☀️' : h < 17 ? 'Good afternoon 🌤️' : h < 21 ? 'Good evening 🌆' : 'Good night 🌙';
    const q = QUOTES[Math.floor(Math.random() * QUOTES.length)];
    $('wHello').textContent = hello;
    $('wQuote').textContent = `“${q.t}”`;
    $('wBy').textContent = q.a === 'Radio Orbit' ? '' : `— ${q.a}`;
    let gone = false;
    const close = () => { if (gone) return; gone = true; w.classList.add('out'); setTimeout(() => w.remove(), 700); };
    setTimeout(close, RM ? 1800 : 2800);
    w.addEventListener('click', close);
    addEventListener('keydown', close, { once: true });
    addEventListener('wheel', close, { once: true, passive: true });
  })();

  /* ---------------- light / dark ---------------- */
  function setTheme(t, save) {
    document.documentElement.dataset.theme = t;
    $('themeBtn').setAttribute('aria-label', t === 'light' ? 'Switch to dark mode' : 'Switch to light mode');
    document.querySelector('meta[name=theme-color]').content = t === 'light' ? '#F6F3FF' : '#0B0816';
    if (save) try { localStorage.setItem('ro.theme', t); } catch { }
  }
  setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  $('themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light', true);
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', e => { try { if (!localStorage.getItem('ro.theme')) setTheme(e.matches ? 'light' : 'dark'); } catch { } });

  /* ---------------- boot ---------------- */
  renderChips();
  load(true);
  updatePlayer();
  requestAnimationFrame(draw);
})();
