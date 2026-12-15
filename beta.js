(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const DIFFS = ['EASY', 'NORMAL', 'HARD', 'EXPERT', 'MASTER', 'NIGHTMARE'];
  const FILTERS = [
    { key: 'EASY', label: 'EASY' }, { key: 'NORMAL', label: 'NORMAL' },
    { key: 'HARD', label: 'HARD' }, { key: 'EXPERT', label: 'EXPERT' },
    { key: 'MASTER', label: 'MASTER' }, { key: 'OTHER', label: 'その他' }
  ];
  const diffRank = d => { const i = DIFFS.indexOf(d); return i < 0 ? DIFFS.length : i; };
  const isOther = d => !DIFFS.slice(0, 5).includes(d);

  let officialCharts = [];   // {chart, source:'official'}
  let officialErrors = [];   // 公式譜面の読み込み・検証エラー（文字列）
  let userCharts = [];       // {chart, source:'user'}
  let duplicates = [];       // strings
  let groups = [];           // {key,title,artist,entries:Map diff->{chart,source}}
  let visible = [];
  let selectedIndex = 0;
  let selectedDiff = null;
  const activeFilters = new Set();
  let sortMode = 'title';
  let pendingImport = null;
  let pendingDeleteChart = null;
  let pendingRecordKeys = null;
  let failedCoverSrc = null;  // 読み込めなかったジャケット（再試行ループ防止）
  let toastTimer = null;

  const meta = chart => (chart && chart.metadata) || {};
  const titleOf = chart => String(meta(chart).title || '無題の譜面');
  const artistOf = chart => String(meta(chart).artist || '');
  const chartAuthorOf = chart => String(meta(chart).chartAuthor || '');
  const diffOf = chart => String(meta(chart).difficulty || 'NORMAL').trim().toUpperCase() || 'NORMAL';
  const levelOf = chart => {
    const n = Math.round(Number(meta(chart).level));
    return Number.isFinite(n) && n >= 1 ? Math.min(30, n) : 1;
  };
  const songKey = chart => `${titleOf(chart)}\u0000${artistOf(chart)}`;
  // 公式とuserは同じ曲名・作者・難易度でも別グループとして共存させる
  const groupKeyOf = entry => `${entry.source}\u0000${songKey(entry.chart)}`;
  // 記録キー: 公式は従来どおり title|artist|difficulty、userは末尾に |user を付けて分ける。
  // 書き込み側（app.js）も同じ形成にする必要がある（プレイ時に chart.hdtSource を渡す）。
  const recordKey = (title, artist, diff, source) =>
    `${title}|${artist}|${String(diff).trim().toUpperCase()}${source === 'user' ? '|user' : ''}`;
  // 小文字難易度で保存された旧記録も拾えるよう、候補キーを返す
  // 旧スペル時代の記録キーも拾う（タイトル改名で記録を孤児にしない）
  const OLD_TITLE = 'Doll Theat' + 're';
  const recordKeyVariants = (title, artist, diff, source) => [...new Set([
    recordKey(title, artist, diff, source),
    `${title}|${artist}|${String(diff).trim().toLowerCase()}${source === 'user' ? '|user' : ''}`,
    ...(title === 'Doll Theater' ? [recordKey(OLD_TITLE, artist, diff, source),
      `${OLD_TITLE}|${artist}|${String(diff).trim().toLowerCase()}${source === 'user' ? '|user' : ''}`] : [])
  ])];
  // localStorage が使えない環境（プライベートモード等）でも曲読み込みを止めない
  const storageGet = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const storageSet = (key, value) => { try { localStorage.setItem(key, value); return true; } catch { return false; } };
  const clampNum = (value, fallback, min, max) => {
    if (value == null || value === '') return fallback;
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  const clampOffset = value => {
    const n = Math.round(Number(value));
    return Number.isFinite(n) ? Math.max(-500, Math.min(500, n)) : 0;
  };

  /* ---------- 譜面JSONの検証 ---------- */
  const NOTE_TYPES = new Set(['tap', 'long', 'wide', 'offbeat', 'waltz', 'skill', 'wide-waltz', 'wide-long']);
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);
  // 問題があれば理由を、無ければ null を返す。プレイ側（validateChart）が
  // 例外を投げて真っ暗画面になるようなJSONを、取り込み時点で弾く。
  function chartValidationError(chart) {
    if (!isRecord(chart)) return '譜面データの形式が正しくありません。';
    if (chart.format !== 'hakoniwa-chart') return '箱庭の譜面JSONではありません（format が違います）。';
    if (!isRecord(chart.metadata)) return '譜面情報（metadata）がありません。';
    if (!isRecord(chart.initial) || !isFiniteNumber(chart.initial.bpm) || chart.initial.bpm <= 0) {
      return '初期BPM（initial.bpm）が正しくありません。';
    }
    if (!Array.isArray(chart.notes)) return 'ノーツ（notes）がありません。';
    const badNote = chart.notes.findIndex(note =>
      !isRecord(note) ||
      !NOTE_TYPES.has(note.type) ||
      !isFiniteNumber(note.beat) || note.beat < 0 ||
      !Number.isInteger(note.lane) || note.lane < 0 || note.lane > 5 ||
      ((note.type === 'long' || note.type === 'wide-long') &&
        (!isFiniteNumber(note.duration) || note.duration <= 0)) ||
      (note.span != null && (!Number.isInteger(note.span) || note.span < 1 || note.span > 6)));
    if (badNote >= 0) return `${badNote + 1}個目のノーツの内容が正しくありません。`;
    for (const key of ['tempos', 'meters', 'speeds']) {
      if (chart[key] != null && (!Array.isArray(chart[key]) || chart[key].some(e => !isRecord(e)))) {
        return `${key} の内容が正しくありません。`;
      }
    }
    if (chart.media != null && !isRecord(chart.media)) return 'media の内容が正しくありません。';
    if (isRecord(chart.media)) {
      for (const key of ['audioFile', 'coverFile', 'audioData', 'coverData']) {
        if (chart.media[key] != null && typeof chart.media[key] !== 'string') {
          return `media.${key} の内容が正しくありません。`;
        }
      }
    }
    return null;
  }
  // 小文字難易度（"hard" 等）を大文字に寄せ、表示・記録キー・プレイ側で食い違わせない
  function normalizeDifficulty(chart) {
    if (isRecord(chart) && isRecord(chart.metadata)) {
      chart.metadata.difficulty = diffOf(chart);
      // 旧スペルのユーザー曲は新タイトルへ寄せる（公式と共存判定・記録を合わせる）
      if (chart.metadata.title === OLD_TITLE) chart.metadata.title = 'Doll Theater';
      if (isRecord(chart.media)) for (const k of ['audioFile','coverFile','audioName','coverName'])
        if (typeof chart.media[k] === 'string') chart.media[k] = chart.media[k].split(OLD_TITLE).join('Doll Theater');
    }
    return chart;
  }

  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function collapseBrowserBars() {
    // iPhone Safari: ページを少しスクロールさせるとURLバーが隠れる。
    // 画面高さは100lvhなので、バーが隠れればスクロール位置は0に戻って全体が見える。
    try { if (window.matchMedia("(pointer: coarse)").matches) window.scrollTo(0, 90); } catch { /* noop */ }
  }
  function showScreen(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id));
    if (id === 'screen-select' || id === 'screen-title') collapseBrowserBars();
    try { syncPreview(); } catch { /* 初期化前 */ }
  }

  /* ---------- 読み込み ---------- */
  async function fetchJson(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(url);
    return res.json();
  }

  // manifest の preview 指定: [開始秒, 終了秒] または "開始秒-終了秒"（0.1秒単位）
  function parsePreview(value) {
    let start, end;
    if (Array.isArray(value) && value.length >= 2) { start = Number(value[0]); end = Number(value[1]); }
    else if (typeof value === 'string') {
      const m = value.trim().match(/^(\d+(?:\.\d+)?)\s*[-~]\s*(\d+(?:\.\d+)?)$/);
      if (!m) return null;
      start = Number(m[1]); end = Number(m[2]);
    } else return null;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return null;
    return { start, end };
  }

  async function loadOfficial() {
    officialErrors = [];
    const files = new Set();
    const previews = new Map();
    try {
      const res = await fetch('song data/manifest.json', { cache: 'no-store' });
      if (res.ok) {
        let manifest = null;
        try { manifest = await res.json(); }
        catch { officialErrors.push('manifest.json：JSONとして読み込めませんでした。'); }
        const list = Array.isArray(manifest) ? manifest : ((manifest && (manifest.files || manifest.songs)) || []);
        for (const f of list) {
          if (typeof f === 'string' && f.toLowerCase().endsWith('.json')) files.add(f);
          else if (f && typeof f.file === 'string' && f.file.toLowerCase().endsWith('.json')) {
            files.add(f.file);
            const pv = parsePreview(f.preview);
            if (pv) previews.set(f.file, pv);
          }
        }
      }
      // manifest が無い（404等）場合は一覧取得へフォールバックするのでエラーにしない
    } catch { /* manifest が無ければ一覧取得へ */ }
    try {
      const res = await fetch('song data/', { cache: 'no-store' });
      if (res.ok) {
        const html = await res.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('a[href]').forEach(a => {
          const href = decodeURIComponent(a.getAttribute('href') || '');
          const name = href.split('/').pop().split('?')[0];
          if (name.toLowerCase().endsWith('.json') && name.toLowerCase() !== 'manifest.json') files.add(name);
        });
      }
    } catch { /* 静的ホスティングでは一覧が取れない場合がある */ }
    // 公式もuser取り込みと同じ厳しさで検証し、壊れた譜面は黙って消さずエラー画面で知らせる
    const results = await Promise.all([...files].map(async file => {
      let chart;
      try {
        chart = await fetchJson(`song data/${encodeURIComponent(file)}`);
      } catch {
        return { error: `${file}：読み込めませんでした。` };
      }
      const validationError = chartValidationError(chart);
      if (validationError) return { error: `${file}：${validationError}` };
      normalizeDifficulty(chart);
      if (chart.media) {
        if (chart.media.audioFile && !chart.media.audioFile.includes('/')) chart.media.audioFile = `song data/${chart.media.audioFile}`;
        if (chart.media.coverFile && !chart.media.coverFile.includes('/')) chart.media.coverFile = `song data/${chart.media.coverFile}`;
      }
      return { entry: { chart, source: 'official', file, preview: previews.get(file) || null } };
    }));
    const charts = [];
    for (const r of results) {
      if (r.entry) charts.push(r.entry);
      else officialErrors.push(r.error);
    }
    return charts;
  }

  function loadUser() {
    try {
      const raw = JSON.parse(storageGet('hdt-user-songs') || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.filter(c => !chartValidationError(c))
        .map(chart => ({ chart: normalizeDifficulty(chart), source: 'user' }));
    } catch { return []; }
  }

  function saveUser(showError = true) {
    if (storageSet('hdt-user-songs', JSON.stringify(userCharts.map(e => e.chart)))) return true;
    if (showError) toast('保存容量が足りず、user song data を保存できませんでした。');
    return false;
  }

  /* ---------- グループ化 ---------- */
  function rebuild() {
    duplicates = [];
    const seen = new Map();
    for (const entry of officialCharts) {
      const k = `${songKey(entry.chart)}\u0000${diffOf(entry.chart)}`;
      if (seen.has(k)) {
        duplicates.push(`${titleOf(entry.chart)} / ${artistOf(entry.chart) || '作者未設定'} / ${diffOf(entry.chart)}`);
      } else seen.set(k, entry);
    }
    const map = new Map();
    const add = entry => {
      const key = groupKeyOf(entry);
      if (!map.has(key)) {
        map.set(key, { key, source: entry.source, title: titleOf(entry.chart), artist: artistOf(entry.chart), entries: new Map() });
      }
      const g = map.get(key);
      const d = diffOf(entry.chart);
      // 公式とuserは別グループで共存する。同じ出所同士の重複は先勝ち
      //（公式同士はエラー画面で通知、user同士は取り込み時の上書き／番号で防ぐ）
      if (!g.entries.has(d)) g.entries.set(d, entry);
    };
    officialCharts.forEach(add);
    userCharts.forEach(add);
    groups = [...map.values()];
    applyView();
  }

  function preferredRank() {
    return clampNum(storageGet('hdt-last-difficulty-rank'), 1, 0, DIFFS.length);
  }

  // 絞り込み中は、絞り込みに合う難易度の中から選ぶ
  function filteredDiffs(group) {
    const diffs = [...group.entries.keys()];
    if (!activeFilters.size) return diffs;
    const filtered = diffs.filter(d => activeFilters.has(d) || (activeFilters.has('OTHER') && isOther(d)));
    return filtered.length ? filtered : diffs;
  }

  function closestDiff(group) {
    const diffs = filteredDiffs(group).sort((a, b) => diffRank(a) - diffRank(b));
    if (!diffs.length) return null;
    const want = preferredRank();
    let best = diffs[0];
    for (const d of diffs) if (Math.abs(diffRank(d) - want) < Math.abs(diffRank(best) - want)) best = d;
    return best;
  }

  function levelForSort(group) {
    let diff = null;
    if (activeFilters.size) {
      const wanted = [...group.entries.keys()].filter(d =>
        activeFilters.has(d) || (activeFilters.has('OTHER') && isOther(d)));
      if (wanted.length) diff = wanted.sort((a, b) => diffRank(a) - diffRank(b))[0];
    }
    if (!diff) diff = closestDiff(group);
    return diff ? levelOf(group.entries.get(diff).chart) : 0;
  }

  function applyView(keepKey, preferDiff) {
    visible = groups.filter(g => {
      if (!activeFilters.size) return true;
      return [...g.entries.keys()].some(d => activeFilters.has(d) || (activeFilters.has('OTHER') && isOther(d)));
    });
    const cmpText = (a, b) => a.localeCompare(b, 'ja');
    visible.sort((a, b) => {
      let primary = 0;
      if (sortMode === 'artist') primary = cmpText(a.artist, b.artist) || cmpText(a.title, b.title);
      else if (sortMode === 'level') primary = levelForSort(a) - levelForSort(b) || cmpText(a.title, b.title);
      else if (sortMode === 'chartAuthor') {
        const ca = chartAuthorOf(a.entries.get(closestDiff(a))?.chart);
        const cb = chartAuthorOf(b.entries.get(closestDiff(b))?.chart);
        primary = cmpText(ca, cb) || cmpText(a.title, b.title);
      } else primary = cmpText(a.title, b.title) || cmpText(a.artist, b.artist);
      // 同名の公式／userは公式を先に並べる
      return primary || (a.source === b.source ? 0 : a.source === 'official' ? -1 : 1);
    });
    if (keepKey) {
      const i = visible.findIndex(g => g.key === keepKey);
      if (i >= 0) selectedIndex = i;
    }
    selectedIndex = Math.max(0, Math.min(selectedIndex, visible.length - 1));
    const group = visible[selectedIndex];
    if (!group) selectedDiff = null;
    else {
      const candidates = filteredDiffs(group);
      if (preferDiff === 'OTHER' && candidates.some(isOther)) {
        selectedDiff = candidates.filter(isOther).sort((a, b) => diffRank(a) - diffRank(b))[0];
      } else if (preferDiff && candidates.includes(preferDiff)) {
        selectedDiff = preferDiff;
      } else if (!(keepKey === group.key && selectedDiff && candidates.includes(selectedDiff))) {
        selectedDiff = closestDiff(group);
      }
    }
    render();
  }

  /* ---------- 表示 ---------- */
  function records() {
    try {
      const parsed = JSON.parse(storageGet('hdt-records') || '{}');
      return isRecord(parsed) ? parsed : {};
    } catch { return {}; }
  }
  function findRecord(title, artist, diff, source) {
    const all = records();
    let best = null;
    for (const key of recordKeyVariants(title, artist, diff, source)) {
      if (all[key] && (!best || (all[key].score || 0) > (best.score || 0))) best = all[key];
    }
    return best;
  }

  function render() {
    const group = visible[selectedIndex];
    const list = $('song-list');
    list.innerHTML = '';
    if (!visible.length) {
      const li = document.createElement('li');
      li.className = 'empty-message';
      li.textContent = groups.length
        ? '絞り込みに合う曲がありません。'
        : '曲がまだ登録されていません。song data フォルダーに譜面JSONを入れるか、「JSONを開く」から user song data へ追加してください。';
      list.appendChild(li);
    }
    visible.forEach((g, i) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'song-item' + (i === selectedIndex ? ' selected' : '');
      const src = document.createElement('span');
      src.className = 'item-source' + (g.source === 'user' ? ' user' : '');
      src.textContent = g.source === 'user' ? 'USER' : '公式';
      const t = document.createElement('span'); t.className = 'item-title'; t.textContent = g.title;
      const a = document.createElement('span'); a.className = 'item-artist'; a.textContent = g.artist;
      const d = document.createElement('span'); d.className = 'item-diffs';
      d.textContent = [...g.entries.keys()].sort((x, y) => diffRank(x) - diffRank(y))
        .map(x => isOther(x) ? 'その他' : x).join(' ');
      btn.append(src, t, a, d);
      btn.addEventListener('click', () => selectSong(i));
      li.appendChild(btn);
      list.appendChild(li);
    });

    const playBtn = $('play-btn');
    if (!group) {
      $('song-source').textContent = '';
      $('song-title').textContent = '曲がありません';
      $('song-artist').textContent = '';
      $('song-chart-author').textContent = '';
      $('difficulty-row').innerHTML = '';
      $('song-level').textContent = '';
      $('song-record').textContent = '記録はまだありません';
      $('song-cover').classList.add('hidden');
      $('delete-user-song').classList.add('hidden');
      $('reset-record')?.classList.add('hidden');
      playBtn.disabled = true;
      try { syncPreview(); } catch { /* 初期化前 */ }
      return;
    }
    playBtn.disabled = false;
    if (!group.entries.has(selectedDiff)) selectedDiff = closestDiff(group);
    const entry = group.entries.get(selectedDiff);
    $('song-source').textContent = entry.source === 'user' ? 'USER SONG DATA' : 'SONG DATA';
    $('song-title').textContent = group.title;
    $('song-artist').textContent = group.artist || '作者未設定';
    const ca = chartAuthorOf(entry.chart);
    $('song-chart-author').textContent = ca ? `譜面作者：${ca}` : '';
    const row = $('difficulty-row');
    row.innerHTML = '';
    [...group.entries.keys()].sort((a, b) => diffRank(a) - diffRank(b)).forEach(d => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'difficulty-btn' + (d === selectedDiff ? ' selected' : '');
      btn.textContent = isOther(d) && d !== 'NIGHTMARE' ? `${d}（その他）` : d;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(d === selectedDiff));
      btn.addEventListener('click', () => selectDiff(d));
      row.appendChild(btn);
    });
    $('song-level').textContent = `${selectedDiff}　Lv.${levelOf(entry.chart)}`;
    const coverSrc = entry.chart.media && (entry.chart.media.coverData || entry.chart.media.coverFile);
    const coverEl = $('song-cover');
    if (coverSrc && coverSrc !== failedCoverSrc) {
      if (coverEl.getAttribute('src') !== coverSrc) {
        // 読み込めるまでは隠し、壊れた画像アイコンを見せない
        coverEl.classList.add('hidden');
        coverEl.onload = () => { if (coverEl.getAttribute('src') === coverSrc) coverEl.classList.remove('hidden'); };
        coverEl.onerror = () => {
          failedCoverSrc = coverSrc;
          coverEl.classList.add('hidden');
          coverEl.removeAttribute('src');
        };
        coverEl.src = coverSrc;
      } else if (coverEl.complete && coverEl.naturalWidth > 0) {
        coverEl.classList.remove('hidden');
      } else if (coverEl.complete) {
        failedCoverSrc = coverSrc;
        coverEl.classList.add('hidden');
        coverEl.removeAttribute('src');
      }
    } else {
      coverEl.removeAttribute('src');
      coverEl.classList.add('hidden');
    }
    // 削除ボタンはuser版を選んでいる時だけ（公式版では出さない）
    $('delete-user-song').classList.toggle('hidden', entry.source !== 'user');
    const rec = findRecord(group.title, group.artist, selectedDiff, entry.source);
    const recEl = $('song-record');
    $('reset-record')?.classList.toggle('hidden', !(rec && (rec.score != null || rec.rank || rec.tech != null)));
    recEl.innerHTML = '';
    if (rec && (rec.score != null || rec.rank || rec.tech != null)) {
      const label = document.createElement('span'); label.textContent = '最高記録';
      recEl.appendChild(label);
      if (rec.rank) { const r = document.createElement('span'); r.className = 'record-rank'; r.textContent = rec.rank; recEl.appendChild(r); }
      if (rec.score != null) { const s = document.createElement('span'); s.innerHTML = 'SCORE '; const b = document.createElement('b'); b.textContent = String(rec.score); s.appendChild(b); recEl.appendChild(s); }
      if (rec.tech != null) { const s = document.createElement('span'); s.innerHTML = 'TECH '; const b = document.createElement('b'); b.textContent = `${Number(rec.tech).toFixed(2)}%`; s.appendChild(b); recEl.appendChild(s); }
    } else {
      recEl.textContent = '最高記録はまだありません';
    }
    list.querySelector('.song-item.selected')?.scrollIntoView({ block: 'nearest' });
    try { syncPreview(); } catch { /* 初期化前 */ }
  }

  function selectSong(i) {
    if (!visible.length) return;
    selectedIndex = (i + visible.length) % visible.length;
    selectedDiff = closestDiff(visible[selectedIndex]);
    render();
  }

  function selectDiff(d) {
    previewKeepGroup = visible[selectedIndex]?.key ?? null;
    selectedDiff = d;
    storageSet('hdt-last-difficulty-rank', String(diffRank(d)));
    render();
  }

  function moveDiff(step) {
    const group = visible[selectedIndex];
    if (!group) return;
    const diffs = [...group.entries.keys()].sort((a, b) => diffRank(a) - diffRank(b));
    const i = diffs.indexOf(selectedDiff);
    const next = Math.max(0, Math.min(diffs.length - 1, i + step));
    if (diffs[next]) selectDiff(diffs[next]);
  }

  /* ---------- 絞り込み・並び替え ---------- */
  function buildFilters() {
    const wrap = $('filter-chips');
    FILTERS.forEach(f => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip';
      btn.textContent = f.label;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => {
        const turningOn = !activeFilters.has(f.key);
        if (turningOn) activeFilters.add(f.key); else activeFilters.delete(f.key);
        btn.classList.toggle('on', activeFilters.has(f.key));
        btn.setAttribute('aria-pressed', String(activeFilters.has(f.key)));
        // 絞り込んだ難易度をそのまま選択中の難易度にする
        applyView(visible[selectedIndex]?.key, turningOn ? f.key : null);
      });
      wrap.appendChild(btn);
    });
  }

  /* ---------- JSON取り込み ---------- */
  function findUserDuplicate(chart) {
    return userCharts.findIndex(e =>
      songKey(e.chart) === songKey(chart) && diffOf(e.chart) === diffOf(chart));
  }
  function existsOfficial(chart) {
    return officialCharts.some(e =>
      songKey(e.chart) === songKey(chart) && diffOf(e.chart) === diffOf(chart));
  }
  function existsAnywhere(chart) {
    return existsOfficial(chart) || findUserDuplicate(chart) >= 0;
  }

  function addUserChart(chart, mode) {
    const before = userCharts.slice();
    const copy = normalizeDifficulty(JSON.parse(JSON.stringify(chart)));
    if (mode === 'overwrite') {
      const i = findUserDuplicate(copy);
      if (i >= 0) userCharts[i] = { chart: copy, source: 'user' };
      else userCharts.push({ chart: copy, source: 'user' });
    } else if (mode === 'number') {
      let n = 2;
      const base = titleOf(copy);
      copy.metadata = { ...meta(copy) };
      do { copy.metadata.title = `${base} ${n++}`; } while (existsAnywhere(copy));
      userCharts.push({ chart: copy, source: 'user' });
    } else {
      userCharts.push({ chart: copy, source: 'user' });
    }
    if (!saveUser(false)) {
      userCharts = before;
      rebuild();
      toast('保存容量が足りず、追加できませんでした。保存されていません。');
      return;
    }
    toast('user song data に追加しました。');
    rebuild();
    const i = visible.findIndex(g => g.key === `user\u0000${songKey(copy)}`);
    if (i >= 0) {
      selectedIndex = i;
      const d = diffOf(copy);
      selectedDiff = filteredDiffs(visible[i]).includes(d) ? d : closestDiff(visible[i]);
      render();
    }
  }

  async function importFile(file) {
    let chart;
    try {
      chart = JSON.parse(await file.text());
    } catch {
      toast('JSONとして読み込めませんでした。');
      return;
    }
    const validationError = chartValidationError(chart);
    if (validationError) {
      toast(`譜面JSONとして読み込めませんでした：${validationError}`);
      return;
    }
    normalizeDifficulty(chart);
    if (existsAnywhere(chart)) {
      pendingImport = chart;
      const hasUser = findUserDuplicate(chart) >= 0;
      // 公式と重なる場合は上書きではなく共存。user同士の重なりだけ上書きになる
      $('dup-overwrite').textContent = hasUser ? '上書きで追加する' : '公式と共存で追加する';
      $('duplicate-text').textContent =
        `「${titleOf(chart)}」/ ${artistOf(chart) || '作者未設定'} / ${diffOf(chart)} は既に登録されています。` +
        (hasUser
          ? 'user song data の同じ譜面を上書きします。公式譜面がある場合はそのまま残ります。どのように追加しますか。'
          : '公式譜面はそのまま残り、USER SONG DATA として並んで追加されます。どのように追加しますか。');
      $('duplicate-modal').classList.remove('hidden');
    } else {
      addUserChart(chart, 'add');
    }
  }


  /* ---------- 音源・ジャケット・削除 ---------- */
  function selectedEntry() {
    const group = visible[selectedIndex];
    return group && selectedDiff ? group.entries.get(selectedDiff) : null;
  }
  function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }
  // Studioと同じく、ジャケットは最大512pxのJPEGに縮めてから保存する
  async function compressCover(file) {
    let bitmap = null;
    let objectUrl = null;
    try {
      let source = null, width = 0, height = 0;
      if (window.createImageBitmap) {
        try {
          bitmap = await createImageBitmap(file);
          source = bitmap; width = bitmap.width; height = bitmap.height;
        } catch { /* Image要素へフォールバック */ }
      }
      if (!source) {
        objectUrl = URL.createObjectURL(file);
        source = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = objectUrl;
        });
        width = source.naturalWidth; height = source.naturalHeight;
      }
      if (!width || !height) throw new Error('invalid image');
      const scale = Math.min(1, 512 / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.82);
    } finally {
      if (bitmap && bitmap.close) bitmap.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }
  async function attachFile(file, kind) {
    const entry = selectedEntry();
    if (!entry) { toast('先に曲を選んでください。'); return; }
    if (entry.source !== 'user') {
      toast('公式曲には付けられません。「JSONを開く」で user song data に追加した曲を選んでから付けてください。');
      return;
    }
    let dataUrl;
    try {
      dataUrl = kind === 'cover' ? await compressCover(file) : await readAsDataUrl(file);
    } catch {
      toast(kind === 'cover' ? 'ジャケット画像を読み込めませんでした。' : 'ファイルを読み込めませんでした。');
      return;
    }
    const chart = entry.chart;
    const prevMedia = chart.media;
    chart.media = { ...(chart.media || {}) };
    if (kind === 'audio') {
      chart.media.audioData = dataUrl;
      chart.media.audioName = file.name;
      delete chart.media.audioFile;
    } else {
      chart.media.coverData = dataUrl;
      chart.media.coverName = file.name;
      delete chart.media.coverFile;
    }
    if (!saveUser(false)) {
      chart.media = prevMedia;
      render();
      toast(kind === 'audio'
        ? '保存容量が足りず、音源を付けられませんでした。保存されていません。'
        : '保存容量が足りず、ジャケットを付けられませんでした。保存されていません。');
      return;
    }
    const key = visible[selectedIndex].key;
    const diff = selectedDiff;
    rebuild();
    const i = visible.findIndex(g => g.key === key);
    if (i >= 0) { selectedIndex = i; if (visible[i].entries.has(diff)) selectedDiff = diff; render(); }
    toast(kind === 'audio' ? '音源を付けました。' : 'ジャケットを付けました。');
  }
  function requestDelete() {
    const entry = selectedEntry();
    if (!entry || entry.source !== 'user' || findUserDuplicate(entry.chart) < 0) return;
    pendingDeleteChart = entry.chart;
    $('delete-text').textContent =
      `「${titleOf(entry.chart)}」/ ${artistOf(entry.chart) || '作者未設定'} / ${diffOf(entry.chart)} を user song data から削除します。元に戻せません。`;
    $('delete-modal').classList.remove('hidden');
  }
  function confirmDelete() {
    const chart = pendingDeleteChart;
    pendingDeleteChart = null;
    $('delete-modal').classList.add('hidden');
    if (!chart) return;
    const i = findUserDuplicate(chart);
    if (i < 0) return;
    const key = songKey(chart);
    const diff = diffOf(chart);
    const before = userCharts.slice();
    userCharts.splice(i, 1);
    if (!saveUser(false)) {
      userCharts = before;
      rebuild();
      toast('保存容量が足りず、削除できませんでした。保存されていません。');
      return;
    }
    rebuild();
    // user版を消したら、同じ曲の公式版（あれば）を選んだ状態にする
    let idx = visible.findIndex(g => g.key === `user\u0000${key}`);
    if (idx < 0) idx = visible.findIndex(g => g.key === `official\u0000${key}`);
    if (idx >= 0) {
      selectedIndex = idx;
      selectedDiff = visible[idx].entries.has(diff) ? diff : closestDiff(visible[idx]);
      render();
    }
    toast('削除しました。');
  }

  function requestRecordReset() {
    const group = visible[selectedIndex];
    const entry = selectedEntry();
    if (!group || !selectedDiff || !entry) return;
    if (!findRecord(group.title, group.artist, selectedDiff, entry.source)) return;
    pendingRecordKeys = recordKeyVariants(group.title, group.artist, selectedDiff, entry.source);
    $('record-reset-text').textContent =
      `「${group.title}」/ ${group.artist || '作者未設定'} / ${selectedDiff} の最高記録をリセットします。元に戻せません。`;
    $('record-reset-modal').classList.remove('hidden');
  }
  function confirmRecordReset() {
    const keys = pendingRecordKeys;
    pendingRecordKeys = null;
    $('record-reset-modal').classList.add('hidden');
    if (!keys) return;
    const all = records();
    keys.forEach(key => { delete all[key]; });
    storageSet('hdt-records', JSON.stringify(all));
    render();
    toast('最高記録をリセットしました。');
  }

  /* ---------- 音ズレチェッカー（エディタと同じ仕様） ---------- */
  let calibration = null;
  let calibCtx = null;
  const calibBuffers = {};
  async function preloadCalibration() {
    try {
      if (!calibCtx) calibCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (calibCtx.state === 'suspended') await calibCtx.resume();
      for (const name of ['calibration-zun', 'calibration-tan']) {
        if (calibBuffers[name]) continue;
        const res = await fetch(`assets/sfx/${name}.wav`);
        if (!res.ok) throw new Error(name);
        calibBuffers[name] = await calibCtx.decodeAudioData(await res.arrayBuffer());
      }
    } catch { /* Audio要素へフォールバック */ }
  }
  // when（AudioContext時刻）を渡すとその時刻に正確に鳴らす。予約したsourceを返す
  function playCalibSound(name, when) {
    if (calibCtx && calibBuffers[name]) {
      const src = calibCtx.createBufferSource();
      src.buffer = calibBuffers[name];
      const gain = calibCtx.createGain();
      gain.gain.value = 0.9;
      src.connect(gain); gain.connect(calibCtx.destination);
      src.start(when);
      return src;
    }
    const audio = new Audio(`assets/sfx/${name}.wav`);
    audio.volume = 0.9;
    audio.play().catch(() => {});
    return null;
  }
  function openCalibration() {
    stopCalibration();
    $('calibration-modal').classList.remove('hidden');
    $('calibration-apply').classList.add('hidden');
    $('calibration-progress-bar').style.width = '0%';
    $('calibration-readout').innerHTML = '<strong>準備ができたら開始</strong><span>8回の「タン」を計測し、極端なズレを除いて中央値を出します。</span>';
    preloadCalibration();
  }
  let calibToken = 0;
  function stopCalibration() {
    calibToken++;
    if (!calibration) return;
    calibration.timers.forEach(clearTimeout);
    (calibration.sources || []).forEach(src => { try { src.stop(); } catch { /* 再生済み */ } });
    calibration = null;
  }
  async function startCalibration() {
    stopCalibration();
    const token = calibToken;
    // 開始前に効果音を読み込み、AudioContextを再開しておく
    await preloadCalibration();
    if (token !== calibToken) return;  // 読み込み中に閉じた／再開した
    const targetCount = 8, intervalMs = 500, leadMs = 700;
    const useCtx = !!(calibCtx && calibBuffers['calibration-zun'] && calibBuffers['calibration-tan']);
    const startPerf = performance.now() + leadMs;
    const startCtx = useCtx ? calibCtx.currentTime + leadMs / 1000 : 0;
    const targets = [], timers = [], sources = [];
    for (let cycle = 0; cycle < targetCount; cycle++) {
      for (let pulse = 0; pulse < 4; pulse++) {
        const step = cycle * 4 + pulse;
        const atPerf = startPerf + step * intervalMs;
        if (pulse === 3) targets.push(atPerf);
        // 音はAudioContextの時計で予約し、setTimeoutの揺れを持ち込まない
        if (useCtx) {
          const src = playCalibSound(pulse === 3 ? 'calibration-tan' : 'calibration-zun',
            startCtx + step * intervalMs / 1000);
          if (src) sources.push(src);
        }
        timers.push(setTimeout(() => {
          if (!useCtx) playCalibSound(pulse === 3 ? 'calibration-tan' : 'calibration-zun');
          const done = cycle + (pulse + 1) / 4;
          $('calibration-progress-bar').style.width = `${done / targetCount * 100}%`;
          $('calibration-readout').innerHTML = `<strong>${pulse === 3 ? 'タン！' : 'ズン'}</strong><span>${cycle + 1} / ${targetCount} 回目</span>`;
        }, Math.max(0, atPerf - performance.now())));
      }
    }
    calibration = { targets, inputs: [], timers, sources, recommended: null, usedTargets: new Set(), finished: false };
    $('calibration-apply').classList.add('hidden');
    timers.push(setTimeout(finishCalibration,
      startPerf + targetCount * 4 * intervalMs - performance.now() + 350));
  }

  function calibrationInput() {
    if (!calibration || calibration.finished) return;
    const now = performance.now();
    let best = null, bestAbs = Infinity, bestIndex = -1;
    calibration.targets.forEach((target, index) => {
      if (calibration.usedTargets.has(index)) return;
      const err = now - target;
      if (Math.abs(err) < bestAbs) { bestAbs = Math.abs(err); best = err; bestIndex = index; }
    });
    if (best != null && bestAbs <= 180) {
      calibration.usedTargets.add(bestIndex);
      calibration.inputs.push(best);
    }
  }
  function finishCalibration() {
    if (!calibration) return;
    const inputs = [...calibration.inputs].sort((x, y) => x - y);
    if (inputs.length < 3) {
      $('calibration-readout').innerHTML = '<strong>計測できませんでした</strong><span>「タン！」に合わせて、もう一度試してください。</span>';
      calibration = null;
      return;
    }
    const median = inputs.length % 2
      ? inputs[(inputs.length - 1) / 2]
      : (inputs[inputs.length / 2 - 1] + inputs[inputs.length / 2]) / 2;
    const current = clampOffset(loadSettings().audioOffset ?? 0);
    const recommended = clampOffset(current - median);  // ±500msに収める
    calibration.recommended = recommended;
    calibration.finished = true;  // 終了後のタッチ／G・Hキー入力は受け付けない
    $('calibration-progress-bar').style.width = '100%';
    $('calibration-readout').innerHTML = `<strong>あなたに最適な音ズレ設定は ${recommended} ms</strong><span>${inputs.length}回分から算出しました。現在の設定は ${current} ms です。</span>`;
    $('calibration-apply').classList.remove('hidden');
  }


  /* ---------- 曲選択プレビュー再生 ---------- */
  const previewAudio = new Audio();
  previewAudio.preload = 'auto';
  let preview = null;        // {key, group, src, start, end, state}
  let previewToken = 0;
  let previewTick = null;
  let previewRestartTimer = null;
  let previewKeepGroup = null;  // 難易度変更時は同じ曲の再生を止めない

  const selectActive = () => $('screen-select').classList.contains('active');
  function previewTargetVolume() {
    return clampNum(loadSettings().musicVolume, 100, 0, 100) / 100;
  }
  function desiredPreview() {
    const group = visible[selectedIndex];
    if (!group || !selectedDiff) return null;
    const entry = group.entries.get(selectedDiff);
    if (!entry) return null;
    const media = entry.chart.media || {};
    let src = media.audioData || media.audioFile || '';
    if (!src) return null;
    if (!src.startsWith('data:')) src = encodeURI(src);
    const range = entry.preview || null;
    return {
      group: group.key, src,
      start: range ? range.start : 0,
      end: range ? range.end : null,
      key: `${group.key}\u0000${src}\u0000${range ? range.start + '-' + range.end : 'all'}`
    };
  }
  function clearPreviewTimers() {
    if (previewTick) { clearInterval(previewTick); previewTick = null; }
    if (previewRestartTimer) { clearTimeout(previewRestartTimer); previewRestartTimer = null; }
  }
  function stopPreview() {
    previewToken++;
    clearPreviewTimers();
    preview = null;
    try { previewAudio.pause(); } catch { /* noop */ }
  }
  function fadeFactor() {
    if (!preview) return 0;
    const ct = previewAudio.currentTime || 0;
    const dur = previewAudio.duration;
    let end = preview.end;
    if (end == null && Number.isFinite(dur)) end = dur;
    if (end != null && Number.isFinite(dur)) end = Math.min(end, dur);
    const segLen = end != null ? Math.max(0.1, end - preview.start) : 10;
    const fadeIn = Math.min(0.3, segLen / 4);
    const fadeOut = Math.min(1.8, segLen / 2);
    let f = Math.min(1, Math.max(0, (ct - preview.start) / fadeIn)); f = f*f*(3-2*f);
    if (end != null) f = Math.min(f, Math.max(0, (end - ct) / fadeOut));
    return f;
  }
  function applyPreviewVolume() {
    previewAudio.volume = preview && preview.state === 'playing'
      ? previewTargetVolume() * fadeFactor() : 0;
  }
  function schedulePreviewLoop(token) {
    if (!preview || token !== previewToken || preview.state === 'waiting') return;
    preview.state = 'waiting';
    try { previewAudio.pause(); } catch { /* noop */ }
    previewAudio.volume = 0;
    if (previewTick) { clearInterval(previewTick); previewTick = null; }
    previewRestartTimer = setTimeout(() => {
      previewRestartTimer = null;
      if (token !== previewToken || !preview) return;
      if (!selectActive() || document.hidden) { stopPreview(); return; }
      playPreviewSegment(token);
    }, 2000);
  }
  function playPreviewSegment(token) {
    if (!preview || token !== previewToken) return;
    preview.state = 'playing';
    previewAudio.volume = 0;
    const beginPlay = () => {
      if (!preview || token !== previewToken) return;
      previewAudio.volume = 0;
      const p = previewAudio.play();
      if (p && p.catch) p.catch(() => { if (preview) preview.state = 'blocked'; });
    };
    if (Math.abs((previewAudio.currentTime||0) - preview.start) > 0.05) {
      previewAudio.addEventListener('seeked', beginPlay, { once: true });
      try { previewAudio.currentTime = preview.start; } catch { beginPlay(); }
    } else beginPlay();
    if (previewTick) clearInterval(previewTick);
    previewTick = setInterval(() => {
      if (!preview || token !== previewToken) return;
      if (!selectActive() || document.hidden) { stopPreview(); return; }
      const dur = previewAudio.duration;
      let end = preview.end;
      if (end == null && Number.isFinite(dur)) end = dur;
      if (end != null && Number.isFinite(dur)) end = Math.min(end, dur);
      if (end != null && previewAudio.currentTime >= end) { schedulePreviewLoop(token); return; }
      applyPreviewVolume();
    }, 16);
  }
  function startPreview(desired) {
    stopPreview();
    const token = previewToken;
    preview = { ...desired, state: 'loading' };
    previewAudio.volume = 0;
    const begin = () => {
      if (token !== previewToken || !preview) return;
      if (!selectActive() || document.hidden) { stopPreview(); return; }
      const dur = previewAudio.duration;
      if (Number.isFinite(dur) && preview.start >= dur) preview.start = 0;
      playPreviewSegment(token);
    };
    if (previewAudio.src !== new URL(desired.src, location.href).href) {
      previewAudio.src = desired.src;
      previewAudio.load();
    }
    if (previewAudio.readyState >= 1) begin();
    else previewAudio.addEventListener('loadedmetadata', begin, { once: true });
  }
  function syncPreview() {
    if (!selectActive() || document.hidden) { if (preview) stopPreview(); return; }
    const desired = desiredPreview();
    if (!desired) { if (preview) stopPreview(); return; }
    if (preview && preview.key === desired.key) {
      if (preview.state === 'blocked') playPreviewSegment(previewToken);
      return;
    }
    // 公式／userの切替でも音源と範囲が同じなら、再生を止めずに引き継ぐ
    if (preview && preview.src === desired.src && preview.start === desired.start && preview.end === desired.end) {
      preview.key = desired.key;
      preview.group = desired.group;
      previewKeepGroup = null;
      if (preview.state === 'blocked') playPreviewSegment(previewToken);
      return;
    }
    // 難易度変更だけなら、同じ曲のプレビューは止めずに引き継ぐ
    if (preview && previewKeepGroup === desired.group && preview.group === desired.group) {
      preview.key = desired.key;
      previewKeepGroup = null;
      return;
    }
    previewKeepGroup = null;
    startPreview(desired);
  }
  previewAudio.addEventListener('ended', () => {
    if (preview && preview.state === 'playing') schedulePreviewLoop(previewToken);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopPreview();
    else syncPreview();
  });
  // 自動再生が止められた場合、最初の操作で開始する
  ['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => {
    if (preview && preview.state === 'blocked') syncPreview();
  }, true));

  /* ---------- 設定 ---------- */
  function loadSettings() {
    try {
      const parsed = JSON.parse(storageGet('hakoniwa-chart-settings') || '{}');
      return isRecord(parsed) ? parsed : {};
    } catch { return {}; }
  }
  function saveSettings(patch) {
    const next = { ...patch };
    if ('audioOffset' in next) next.audioOffset = clampOffset(next.audioOffset);
    storageSet('hakoniwa-chart-settings', JSON.stringify({ ...loadSettings(), ...next }));
  }
  function refreshSettingsUI() {
    const s = loadSettings();
    $('set-offset').value = clampOffset(s.audioOffset ?? 0);
    const speedRaw = [s.noteSpeed, s.globalSpeed]
      .find(v => v != null && v !== '' && Number.isFinite(Number(v)));
    const speed = Math.round(clampNum(speedRaw, 0, -40, 40));
    $('set-speed').value = speed;
    $('speed-value').textContent = `${speed > 0 ? '+' : ''}${speed}（${Math.pow(2, speed / 20).toFixed(2)}倍）`;
    const mv = Math.round(clampNum(s.musicVolume, 100, 0, 100));
    const sv = Math.round(clampNum(s.sfxVolume, 55, 0, 100));
    $('set-music-volume').value = mv;
    $('music-volume-value').textContent = `${mv}%`;
    $('set-sfx-volume').value = sv;
    $('sfx-volume-value').textContent = `${sv}%`;
  }
  function bindSettings() {
    $('set-offset').addEventListener('change', e => {
      const value = clampOffset(e.target.value);
      e.target.value = value;
      saveSettings({ audioOffset: value });
    });
    $('set-speed').addEventListener('input', e => { saveSettings({ noteSpeed: Number(e.target.value), globalSpeed: Number(e.target.value) }); refreshSettingsUI(); });
    $('set-music-volume').addEventListener('input', e => { saveSettings({ musicVolume: Number(e.target.value) }); refreshSettingsUI(); applyPreviewVolume(); });
    $('set-sfx-volume').addEventListener('input', e => { saveSettings({ sfxVolume: Number(e.target.value) }); refreshSettingsUI(); });
    $('open-calibration').addEventListener('click', openCalibration);
    $('calibration-start').addEventListener('click', startCalibration);
    $('calibration-close').addEventListener('click', () => { stopCalibration(); $('calibration-modal').classList.add('hidden'); });
    $('calibration-apply').addEventListener('click', () => {
      if (!calibration || calibration.recommended == null) return;
      const value = calibration.recommended;
      saveSettings({ audioOffset: value });
      refreshSettingsUI();
      stopCalibration();
      $('calibration-modal').classList.add('hidden');
      toast(`音ズレ設定を ${value} ms にしました。`);
    });
    $('calibration-modal').addEventListener('pointerdown', e => {
      if (calibration && !e.target.closest('button')) calibrationInput();
    });
    document.addEventListener('keydown', e => {
      if (calibration && !$('calibration-modal').classList.contains('hidden') &&
          (e.key === 'g' || e.key === 'G' || e.key === 'h' || e.key === 'H')) calibrationInput();
    });
    const submitCode = () => {
      const code = $('set-code').value.trim();
      if (code === 'zakoguti' || code === 'ざこぐち') {
        location.href = 'studio.html';
      } else {
        $('code-message').textContent = 'コードが違います。';
      }
    };
    $('submit-code').addEventListener('click', submitCode);
    $('set-code').addEventListener('keydown', e => { if (e.key === 'Enter') submitCode(); });
  }

  /* ---------- 初期化 ---------- */
  function bind() {
    const goSelect = () => showScreen('screen-select');
    $('title-tap').addEventListener('click', goSelect);
    $('title-tap').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goSelect(); } });
    $('title-help').addEventListener('click', () => $('help-modal').classList.remove('hidden'));
    $('help-close').addEventListener('click', () => {
      $('help-modal').classList.add('hidden');
      storageSet('hdt-help-seen', '1');
    });
    $('prev-song').addEventListener('click', () => selectSong(selectedIndex - 1));
    $('next-song').addEventListener('click', () => selectSong(selectedIndex + 1));
    $('sort-select').addEventListener('change', e => { sortMode = e.target.value; applyView(visible[selectedIndex]?.key); });
    $('open-settings').addEventListener('click', () => { refreshSettingsUI(); showScreen('screen-settings'); });
    $('open-tutorial').addEventListener('click', () => { stopPreview(); location.href = 'play.html?tutorial=1'; });
    document.querySelectorAll('[data-back]').forEach(b => b.addEventListener('click', goSelect));
    $('error-continue').addEventListener('click', goSelect);
    $('brand-home').addEventListener('click', () => showScreen('screen-title'));
    $('open-json').addEventListener('click', () => $('json-file').click());
    $('open-audio').addEventListener('click', () => $('audio-file').click());
    $('audio-file').addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) attachFile(file, 'audio');
    });
    $('open-cover').addEventListener('click', () => $('cover-file').click());
    $('cover-file').addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) attachFile(file, 'cover');
    });
    $('delete-user-song').addEventListener('click', requestDelete);
    $('delete-confirm').addEventListener('click', confirmDelete);
    $('delete-cancel').addEventListener('click', () => { pendingDeleteChart = null; $('delete-modal').classList.add('hidden'); });
    $('reset-record')?.addEventListener('click', requestRecordReset);
    $('record-reset-confirm')?.addEventListener('click', confirmRecordReset);
    $('record-reset-cancel')?.addEventListener('click', () => { pendingRecordKeys = null; $('record-reset-modal').classList.add('hidden'); });
    $('json-file').addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) importFile(file);
    });
    $('dup-overwrite').addEventListener('click', () => {
      $('duplicate-modal').classList.add('hidden');
      if (pendingImport) addUserChart(pendingImport, 'overwrite');
      pendingImport = null;
    });
    $('dup-number').addEventListener('click', () => {
      $('duplicate-modal').classList.add('hidden');
      if (pendingImport) addUserChart(pendingImport, 'number');
      pendingImport = null;
    });
    $('dup-cancel').addEventListener('click', () => {
      $('duplicate-modal').classList.add('hidden');
      pendingImport = null;
      toast('追加しませんでした。');
    });
    $('play-btn').addEventListener('click', () => {
      const group = visible[selectedIndex];
      if (!group || !selectedDiff) return;
      const entry = group.entries.get(selectedDiff);
      try {
        // 公式／userの別をプレイ側へ渡す（記録キーを分けるため）。
        // 保存済み譜面自体は書き換えず、受け渡し用コピーにだけ付ける
        const playChart = { ...entry.chart, hdtSource: entry.source };
        sessionStorage.setItem('hdt-play-chart', JSON.stringify(playChart));
        sessionStorage.setItem('hdt-play-source', entry.source);
      } catch {
        toast('譜面の受け渡しに失敗しました。');
        return;
      }
      stopPreview();
      location.href = 'play.html?play=1';
    });
    document.addEventListener('keydown', e => {
      if (e.key === ' ' && !e.target.matches('input,select,textarea')) e.preventDefault();
      if (!$('screen-select').classList.contains('active')) return;
      if (document.querySelector('.modal-backdrop:not(.hidden)')) return;
      if (e.target.matches('input,select,textarea')) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); selectSong(selectedIndex - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); selectSong(selectedIndex + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveDiff(-1); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); moveDiff(1); }
    });
  }

  async function init() {
    buildFilters();
    bind();
    bindSettings();
    refreshSettingsUI();
    const wantSelect = new URLSearchParams(location.search).get('screen') === 'select' || location.hash === '#select';
    if (wantSelect) showScreen('screen-select');
    if (storageGet('hdt-help-seen') !== '1') $('help-modal').classList.remove('hidden');
    userCharts = loadUser();
    officialCharts = await loadOfficial();
    rebuild();
    const problems = [...new Set([
      ...officialErrors,
      ...duplicates.map(text => `同じ曲・同じ難易度の公式譜面が複数あります：${text}`)
    ])];
    if (problems.length) {
      const ul = $('error-list');
      ul.innerHTML = '';
      problems.forEach(text => {
        const li = document.createElement('li');
        li.textContent = text;
        ul.appendChild(li);
      });
      showScreen('screen-error');
    }
  }

  init();
})();
