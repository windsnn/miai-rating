// ==UserScript==
// @name         Miai Riichi 复盘分析增强
// @namespace    https://github.com/windsnn/miai-rating
// @version      1.1.4
// @description  为 riichi.miai.moe 提供基于期望 pt 损失（EV Loss）的复盘分析、多局长期统计与本地失误及以上（≥0.3pt）随机何切练习
// @author       Plana
// @license      MIT
// @icon         https://riichi.miai.moe/media/riichi/favicon.ico
// @match        https://riichi.miai.moe/*
// @run-at       document-start
// @grant        unsafeWindow
// ==/UserScript==

(function () {
  'use strict';

  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const REVIEW_URL_RE = /^\/r\/([0-9a-f]{20})(?:\/|$)/;
  const API_REVIEW_RE = /\/api\/reviews\/([0-9a-f]{20})(?:\?|$)/;
  const SAFE_ID_RE = /^[0-9a-zA-Z_-]{1,64}$/;
  const REWARD_SCALE = 100;
  const BASE_PT_SPAN = 75;
  const MAX_HISTORY = 2000;
  const MAX_REVIEW_CACHE = 24;
  const MAX_MARK_REVIEWS = 120;
  const HISTORY_PAGE_SIZE = 80;

  const KEYS = {
    history: 'miai_ev_tracker_history_v1',
    prefs: 'miai_ev_history_prefs_v1',
    fabPos: 'miai_ev_fab_pos_v1',
    panelPos: 'miai_ev_panel_pos_v1',
    reviewMarks: 'miai_ev_review_marks_v1',
  };

  const QUIZ_DB_NAME = 'miai_ev_quiz_v1';
  const QUIZ_DB_VERSION = 1;
  const QUIZ_STORE_NAME = 'quizzes';
  const MAX_QUIZ_ITEMS = 2000;
  const QUIZ_STAGE_W = 638;
  const QUIZ_STAGE_H = 645;
  const LOSS_THRESHOLDS = { inaccuracy: 0.1, mistake: 0.3, blunder: 0.6, critical: 1.0 };
  const QUIZ_RECENT_MAX = 30;
  const SEAT_ROTATIONS = [0, -90, 180, 90];
  const SUIT_ORDER = 'mps';
  const HONOR_ORDER = ['E', 'S', 'W', 'N', 'P', 'F', 'C'];
  const TILE_FACE_CODES = [
    ...[...SUIT_ORDER].flatMap((s) => ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => `${n}${s}`)),
    '5mr', '5pr', '5sr',
    ...HONOR_ORDER.filter((h) => h !== 'P'),
  ];
  const CALL_ORDER = ['chi', 'pon', 'kan', 'kita', 'riichi', 'ron', 'tsumo', 'hora', 'kyuushu', 'skip'];
  const CALL_LABELS = {
    chi: '吃', pon: '碰', kan: '杠', kita: '拔北', riichi: '立直',
    ron: '荣和', tsumo: '自摸', hora: '和了', kyuushu: '九种', skip: '跳过',
  };
  const CALL_TYPE_MAP = {
    chi: 'chi', pon: 'pon', daiminkan: 'kan', ankan: 'kan', kakan: 'kan',
    kita: 'kita', reach: 'riichi', ryukyoku: 'kyuushu', none: 'skip',
  };
  const KAN_LABELS = { daiminkan: '明杠', ankan: '暗杠', kakan: '加杠' };
  const TILE_SVG_RE = /\/([1-9][mps]r?|[ESWNFC])-[^/?#"']+\.svg(?:[?#][^"']*)?$/;
  const TILE_ASSET_RE = /["'](\/assets\/([1-9][mps]r?|[ESWNFC])-[^"']+\.svg)["']/g;

  const TILE_ZH = {
    E: '东', S: '南', W: '西', N: '北', P: '白', F: '发', C: '中',
    '5mr': '赤5m', '5pr': '赤5p', '5sr': '赤5s',
  };
  const MODEL_RANK = { 'Miai A': 1, 'Miai B': 2, 'Miai C': 3, 'Miai H': 4 };
  const SCOPE_LABELS = { all: '全部决策', dahai: '仅打牌', calls: '副露 / 立直' };
  const TIME_RANGE_LABELS = { all: '全部时间', today: '今天', '7d': '近 7 天', '30d': '近 30 天', custom: '自定义' };
  const STEP_EVENTS = new Set([
    'tsumo', 'reach', 'dahai', 'chi', 'pon', 'daiminkan', 'ankan', 'kakan', 'kita', 'ryukyoku',
  ]);
  const TIER_TAGS = {
    critical: '<span class="mev-tag critical">致命</span>',
    blunder: '<span class="mev-tag blunder">严重</span>',
    mistake: '<span class="mev-tag mistake">失误</span>',
    inaccuracy: '<span class="mev-tag inaccuracy">轻亏</span>',
  };
  const TIER_CARDS = [
    ['critical', '≥1.0', ' t-critical'],
    ['blunder', '0.6~1.0', ' t-blunder'],
    ['mistake', '0.3~0.6', ' t-mistake'],
    ['inaccuracy', '0.1~0.3', ''],
    ['minor', '&lt;0.1', ''],
  ];

  const CHEVRON_SVG = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;
  const CHECK_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>`;
  const CLOSE_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>`;
  const FAB_CHART_ICON = `<svg class="mev-fab-icon" width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect class="mev-bar b1" x="3" y="9.5" width="3.4" height="7.5" rx="1.7"/><rect class="mev-bar b2" x="8.3" y="3.5" width="3.4" height="13.5" rx="1.7"/><rect class="mev-bar b3" x="13.6" y="6.5" width="3.4" height="10.5" rx="1.7"/></svg>`;

  // ========== 工具与持久化 ==========
  const numOrNull = (v, min = -Infinity) => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : null);
  const posNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  const intAtLeast = (v, min = 0, fallback = null) => (Number.isInteger(v) && v >= min ? v : fallback);
  const intInRange = (v, min, max, fallback = null) => (Number.isInteger(v) && v >= min && v <= max ? v : fallback);
  const fmt = (v, digits = 2, suffix = '') => (v === null || v === undefined || Number.isNaN(v) ? '—' : `${v.toFixed(digits)}${suffix}`);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const formatTile = (pai) => (pai ? TILE_ZH[pai] || pai : '?');
  const getPlayerName = (rev) => (rev && rev.names && rev.names[rev.seat]) || `Seat ${rev.seat}`;
  const normFormat = (f) => (f === 3 || f === '3' ? 3 : 4);
  const countUniqueGames = (arr) => new Set(arr.filter(Boolean).map((x) => x.gameKey || x.id)).size;
  const buildProfileKey = (format, bot) => `${normFormat(format)}|${bot || 'Miai'}`;
  const isSameHistoryRecord = (x, id, gameKey, pk) =>
    x.id === id || Boolean(gameKey && x.gameKey === gameKey && buildProfileKey(x.format, x.bot) === pk);
  const modelSortKey = (bot, format) =>
    `${normFormat(format) === 3 ? '1' : '0'}_${String(MODEL_RANK[String(bot || '')] || 99).padStart(2, '0')}_${bot || ''}`;
  const compareModels = (botA, fmtA, botB, fmtB) => modelSortKey(botA, fmtA).localeCompare(modelSortKey(botB, fmtB));
  const isValidDecision = (d) =>
    Boolean(d && d.played != null && d.matched != null && Array.isArray(d.options) && d.options[0] && d.options[d.played]);
  const watchEnteringEnd = (els) => {
    for (const el of els) {
      if (el) el.addEventListener('animationend', () => el.classList.remove('entering'), { once: true });
    }
  };

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeJSON(key, val) {
    try {
      if (val === null || val === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch (_) {
      return false;
    }
  }

  function loadSavedPos(key) {
    const p = readJSON(key, null);
    return p && numOrNull(p.x) !== null && numOrNull(p.y) !== null ? { x: p.x, y: p.y } : null;
  }

  function loadHistoryBotPrefs() {
    const parsed = readJSON(KEYS.prefs, null);
    const res = Object.create(null);
    if (parsed && typeof parsed === 'object') {
      for (const fmtKey of ['3', '4']) {
        if (typeof parsed[fmtKey] === 'string' && parsed[fmtKey]) res[fmtKey] = parsed[fmtKey];
      }
    }
    return res;
  }

  function saveHistoryBotPref(format, bot) {
    if (!bot || typeof bot !== 'string') return;
    historyBotPrefs[String(normFormat(format))] = bot;
    writeJSON(KEYS.prefs, { ...historyBotPrefs });
  }

  function loadReviewMarks() {
    const raw = readJSON(KEYS.reviewMarks, []);
    const map = new Map();
    if (!Array.isArray(raw)) return map;
    for (const item of raw) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !SAFE_ID_RE.test(item.id)) continue;
      const lastAt = intAtLeast(item.lastAt, 0);
      const visited = new Set();
      if (Array.isArray(item.visited)) {
        for (const v of item.visited) {
          if (intAtLeast(v, 0) !== null) visited.add(v);
        }
      }
      if (lastAt !== null) visited.add(lastAt);
      if (lastAt === null && visited.size === 0) continue;
      map.set(item.id, {
        lastAt,
        visited,
        updatedAt: numOrNull(item.updatedAt, 0) ?? 0,
      });
    }
    return map;
  }

  function saveReviewMarks() {
    const list = Array.from(reviewMarks.entries())
      .map(([id, rec]) => ({
        id,
        lastAt: rec.lastAt,
        visited: Array.from(rec.visited),
        updatedAt: rec.updatedAt,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_MARK_REVIEWS);
    if (reviewMarks.size > MAX_MARK_REVIEWS) {
      const keepIds = new Set(list.map((x) => x.id));
      for (const id of reviewMarks.keys()) {
        if (!keepIds.has(id)) reviewMarks.delete(id);
      }
    }
    writeJSON(KEYS.reviewMarks, list);
  }

  function getReviewMark(reviewId) {
    return reviewId ? reviewMarks.get(reviewId) || null : null;
  }

  function markMistakeVisited(reviewId, at) {
    if (!reviewId || intAtLeast(at, 0) === null) return;
    let rec = reviewMarks.get(reviewId);
    if (!rec) {
      rec = { lastAt: null, visited: new Set(), updatedAt: 0 };
      reviewMarks.set(reviewId, rec);
    }
    rec.lastAt = at;
    rec.visited.add(at);
    rec.updatedAt = Date.now();
    saveReviewMarks();
  }

  // ========== 全局状态 ==========
  const reviewCache = new Map();
  const pendingFetchCounts = new Map();
  const historyBotPrefs = loadHistoryBotPrefs();
  const reviewMarks = loadReviewMarks();
  let nativeFetch = null;
  let routeFallbackTimer = null;
  let uiRoot = null;
  let dropdownRegistry = Object.create(null);
  let openDropdown = null;

  const state = {
    routeKey: null,
    selectedReviewId: null,
    panelOpen: false,
    lastRenderedPanelOpen: false,
    activeTab: 'current',
    scope: 'all',
    tierFilter: 'ge03',
    historyPlayer: null,
    historyFormat: null,
    historyProfile: null,
    lastHistoryBot: null,
    timeRange: 'all',
    dateStart: '',
    dateEnd: '',
    historyLimit: HISTORY_PAGE_SIZE,
    showExtra: false,
    fabPos: loadSavedPos(KEYS.fabPos),
    panelPos: loadSavedPos(KEYS.panelPos),
    suppressFabClickUntil: 0,
    lastFabCenter: null,
    savedBodyScroll: null,
  };

  // ========== 1. 复盘数据捕获与缓存 ==========
  const getPageLocation = () => pageWin.location || location;
  const getRouteReviewId = () => (getPageLocation().pathname.match(REVIEW_URL_RE) || [])[1] || null;
  const isHomeRoute = () => {
    const p = getPageLocation().pathname || '';
    return p === '' || p === '/';
  };
  const getRouteKey = () => {
    const rid = getRouteReviewId();
    return rid ? `review:${rid}` : isHomeRoute() ? 'home' : 'other';
  };

  const isFetchPending = (id) => (pendingFetchCounts.get(id) || 0) > 0;
  function adjustFetchPending(id, delta) {
    const next = (pendingFetchCounts.get(id) || 0) + delta;
    if (next <= 0) pendingFetchCounts.delete(id);
    else pendingFetchCounts.set(id, next);
  }

  const isSameGameEntry = (a, b) => Boolean(a && b && (a.gameKey && b.gameKey ? a.gameKey === b.gameKey : a.id === b.id));
  const getSameGameEntries = (entry) =>
    entry ? Array.from(reviewCache.values()).filter((c) => c && c.review && isSameGameEntry(c, entry)) : [];

  function cacheReviewEntry(entry) {
    reviewCache.delete(entry.id);
    reviewCache.set(entry.id, entry);
    if (reviewCache.size <= MAX_REVIEW_CACHE) return;
    const routeId = getRouteReviewId();
    const routeEntry = routeId ? reviewCache.get(routeId) : null;
    for (const [key, item] of reviewCache) {
      if (reviewCache.size <= MAX_REVIEW_CACHE) break;
      if (key === entry.id || key === routeId || key === state.selectedReviewId) continue;
      if (routeEntry && isSameGameEntry(item, routeEntry)) continue;
      reviewCache.delete(key);
    }
  }

  function getValidSelectedEntry(routeId, routeEntry) {
    const selected = state.selectedReviewId ? reviewCache.get(state.selectedReviewId) || null : null;
    return selected && (selected.id === routeId || (routeEntry && isSameGameEntry(selected, routeEntry))) ? selected : null;
  }

  function getActiveEntry(routeId) {
    const rid = routeId !== undefined ? routeId : getRouteReviewId();
    if (!rid) return null;
    const routeEntry = reviewCache.get(rid) || null;
    return getValidSelectedEntry(rid, routeEntry) || routeEntry;
  }

  function resolveReviewFormat(review) {
    if (!review || typeof review !== 'object') return 4;
    if (
      review.format === 3 ||
      (Array.isArray(review.names) && review.names.length === 3) ||
      (Array.isArray(review.place_points) && review.place_points.length === 3) ||
      review.mode === 'avoid_third'
    ) {
      return 3;
    }
    return 4;
  }

  function resolveRecordFormatAndKey(rec) {
    let format = 4;
    if (rec && typeof rec === 'object') {
      if (rec.format === 3 || rec.mode === 'avoid_third') {
        format = 3;
      } else if (typeof rec.gameKey === 'string' && rec.gameKey) {
        const parts = rec.gameKey.split('|');
        if (parts.length >= 5 && parts.slice(2, -2).join('|').split(',').length === 3) format = 3;
      }
    }
    let gameKey = rec && typeof rec.gameKey === 'string' && rec.gameKey ? rec.gameKey : null;
    if (format === 3 && gameKey && gameKey.startsWith('4|')) gameKey = `3|${gameKey.slice(2)}`;
    return { format, gameKey };
  }

  const isDerivedReview = (review) => Boolean(review && (review.edited != null || review.branch != null));

  function computeGameKey(review) {
    if (!review || review.edited != null) return null;
    const first = (review.events || []).find((e) => e && e.type === 'start_kyoku');
    const handSig =
      first && Array.isArray(first.tehais) && Array.isArray(first.tehais[review.seat])
        ? first.tehais[review.seat].join('')
        : '';
    const doraSig = (first && first.dora_marker) || '';
    if (!handSig && !doraSig) return null;
    const baseKey = `${resolveReviewFormat(review)}|${review.seat}|${(review.names || []).join(',')}|${doraSig}|${handSig}`;
    if (review.branch != null) {
      const b = review.branch;
      const eventCount = Array.isArray(review.events) ? review.events.length : 0;
      return `branch|${b.review || ''}|${b.at ?? ''}|${eventCount}|${baseKey}`;
    }
    return baseKey;
  }

  function buildEventContext(review) {
    const events = (review && review.events) || [];
    const stepAt = buildStepAt(events);
    return {
      eventMeta: buildEventMeta(events, resolveReviewFormat(review)),
      stepAt,
      totalSteps: stepAt.length ? stepAt[stepAt.length - 1] + 1 : 0,
    };
  }

  function getEventContext(entry) {
    if (!entry) return null;
    if (!entry.eventCtx) entry.eventCtx = buildEventContext(entry.review);
    return entry.eventCtx;
  }

  function getMetrics(entry, scope) {
    if (!entry) return null;
    if (!entry.metricsCache) entry.metricsCache = Object.create(null);
    if (!entry.metricsCache[scope]) {
      entry.metricsCache[scope] = computeMetrics(entry.review, scope, getEventContext(entry));
    }
    return entry.metricsCache[scope];
  }

  function isDoneReviewPayload(data) {
    return Boolean(data && data.status === 'done' && data.review && Array.isArray(data.review.decisions));
  }

  function ingestReview(id, payload, opts = {}) {
    const gameKey = computeGameKey(payload.review);
    const entry = {
      id,
      review: payload.review,
      gameKey,
      metricsCache: Object.create(null),
      eventCtx: null,
    };
    cacheReviewEntry(entry);

    if (!opts.keepSelection) {
      const routeId = getRouteReviewId();
      if (routeId) {
        const routeEntry = reviewCache.get(routeId) || null;
        if (!getValidSelectedEntry(routeId, routeEntry) && routeEntry) state.selectedReviewId = routeId;
      }
    }

    if (!isDerivedReview(payload.review)) {
      saveHistoryEntry(id, payload.review, gameKey, getMetrics(entry, 'all'));
      pendingQuizEntries.set(entry.id, entry);
    }
    return entry;
  }

  function onReviewCaptured(id, payload) {
    ingestReview(id, payload);
    flushOrWatchQuizCaptures();
    renderUI({ keepScroll: state.panelOpen });
  }

  const getFiberModels = (wxFiber) => (wxFiber && wxFiber.memoizedProps && wxFiber.memoizedProps.models) || null;
  const getFiberChoices = (wxFiber) => {
    const models = getFiberModels(wxFiber);
    return models && Array.isArray(models.choices) ? models.choices : null;
  };

  function ingestReadyChoices(wxFiber) {
    const choices = getFiberChoices(wxFiber);
    if (!choices || !choices.length) return false;

    let added = false;
    for (const c of choices) {
      if (!c || c.state !== 'ready' || !c.id || !c.review || !Array.isArray(c.review.decisions)) continue;
      if (reviewCache.has(c.id)) continue;
      ingestReview(c.id, { review: c.review }, { keepSelection: true });
      added = true;
    }
    return added;
  }

  function syncPageModelsToCache() {
    const wxFiber = findReviewFiber();
    const models = getFiberModels(wxFiber);
    const choices = getFiberChoices(wxFiber);
    if (!choices || !choices.length) return false;

    const added = ingestReadyChoices(wxFiber);

    const routeId = getRouteReviewId();
    if (routeId) {
      const routeEntry = reviewCache.get(routeId) || null;
      if (!getValidSelectedEntry(routeId, routeEntry)) {
        const curId = models.current && models.current.id;
        if (curId && reviewCache.has(curId)) state.selectedReviewId = curId;
        else if (routeEntry) state.selectedReviewId = routeId;
      }
    }
    flushOrWatchQuizCaptures(wxFiber);
    return added;
  }

  function hookFetch() {
    const origFetch = pageWin.fetch;
    if (!origFetch) return;
    if (origFetch.__miaiEvHooked) {
      nativeFetch = origFetch.__miaiOrigFetch || origFetch;
      return;
    }
    nativeFetch = origFetch;

    const wrapped = function (input, init) {
      const url = typeof input === 'string' ? input : (input && (input.url || input.href)) || '';
      const method = (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';
      const m = String(method).toUpperCase() === 'GET' && getRouteReviewId() ? url.match(API_REVIEW_RE) : null;
      const rid = m ? m[1] : null;
      if (rid) adjustFetchPending(rid, 1);

      const promise = origFetch.apply(this, arguments);
      if (rid) {
        promise
          .then((res) => (res && res.ok ? res.clone().json().then((d) => isDoneReviewPayload(d) && onReviewCaptured(rid, d)) : null))
          .catch(() => {})
          .finally(() => {
            adjustFetchPending(rid, -1);
            if (!reviewCache.has(rid) && getRouteReviewId() === rid) renderUI();
          });
      }
      return promise;
    };
    wrapped.__miaiEvHooked = true;
    wrapped.__miaiOrigFetch = origFetch;
    pageWin.fetch = wrapped;
  }

  async function ensureReviewLoaded(id) {
    if (!id || reviewCache.has(id) || isFetchPending(id)) return;
    adjustFetchPending(id, 1);
    renderUI();
    try {
      const proto = document.querySelector('meta[name="miai-protocol"]');
      const headers = proto && proto.content ? { 'x-miai-protocol': proto.content } : {};
      const res = await (nativeFetch || pageWin.fetch).call(pageWin, `/api/reviews/${id}`, { headers });
      if (res && res.ok) {
        const data = await res.json();
        if (isDoneReviewPayload(data)) onReviewCaptured(id, data);
      }
    } catch (_) {} finally {
      adjustFetchPending(id, -1);
      if (!reviewCache.has(id) && getRouteReviewId() === id) {
        if (!isFetchPending(id)) state.panelOpen = false;
        renderUI();
      }
    }
  }

  // ========== 2. 麻将事件解析与指标计算 ==========
  const tileSortOrder = (pai) => {
    if (!pai || typeof pai !== 'string') return 999;
    const h = HONOR_ORDER.indexOf(pai);
    if (h >= 0) return 300 + h * 10;
    const s = SUIT_ORDER.indexOf(pai[1]);
    return s >= 0 && pai[0] >= '1' && pai[0] <= '9'
      ? s * 100 + Number(pai[0]) * 10 + (pai.endsWith('r') ? 5 : 0)
      : 999;
  };
  const sortTiles = (arr) => [...arr].sort((a, b) => tileSortOrder(a) - tileSortOrder(b));
  const baseTile = (pai) => (typeof pai === 'string' && pai.endsWith('r') ? pai.slice(0, -1) : pai);
  const seatWindIdx = (seat, oya, players) => (seat - oya + players) % players;
  const relSeatPlace = (seat, viewer, players) => {
    const rel = (seat - viewer + players) % players;
    return players === 3 && rel === 2 ? 3 : rel;
  };
  const horaKind = (ev) =>
    ev.callKey === 'tsumo' || ev.callKey === 'ron'
      ? ev.callKey
      : ev.actor != null && ev.target != null
        ? ev.actor === ev.target ? 'tsumo' : 'ron'
        : null;
  const callTypeOf = (ev) =>
    !ev || !ev.type ? null : ev.type === 'hora' ? horaKind(ev) || 'hora' : CALL_TYPE_MAP[ev.type] || null;
  const calcDecisionLossPt = (d) =>
    Math.max(0, (d.options[0].reward - d.options[d.played].reward) / REWARD_SCALE);

  const kanTileOf = (ev) => {
    const pai = ev.pai || (Array.isArray(ev.consumed) && ev.consumed[0]) || '';
    return ev.type === 'ankan' ? baseTile(pai) : pai;
  };
  const callActionKeyOf = (c) => (c && (c.actionKey || c.typeKey)) || '';

  function actionKeyOf(ev) {
    if (!ev || !ev.type) return '';
    if (ev.type === 'dahai') return `dahai:${ev.pai || ''}`;
    if (ev.type === 'chi' || ev.type === 'pon') {
      return `${ev.type}:${ev.pai || ''}:${sortTiles(Array.isArray(ev.consumed) ? ev.consumed : []).join(',')}`;
    }
    if (KAN_LABELS[ev.type]) return `${ev.type}:${baseTile(kanTileOf(ev))}`;
    return callTypeOf(ev) || ev.type;
  }

  function buildStepAt(events) {
    const stepAt = new Array(events.length);
    let stepCount = 0;
    let hasHand = false;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev) {
        if (ev.type === 'start_kyoku') {
          hasHand = true;
        } else if (STEP_EVENTS.has(ev.type)) {
          stepCount += 1;
          if (ev.reason === 'nagashi' && Array.isArray(ev.deltas) && ev.deltas.some((k) => k > 0)) stepCount += 1;
        } else if (ev.type === 'hora') {
          if (!events[i - 1] || events[i - 1].type !== 'hora') stepCount += 1;
          stepCount += 1;
        } else if (ev.type === 'end_game' && hasHand) {
          stepCount += ev.scores ? 2 : 1;
        }
      }
      stepAt[i] = Math.max(0, stepCount - 1);
    }
    return stepAt;
  }

  function buildEventMeta(events, numPlayers) {
    const players = normFormat(numPlayers);
    const meta = new Array(events.length);
    let wind = 'E', kyoku = 1, honba = 0, draws = 0;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev) continue;
      if (ev.type === 'start_kyoku') {
        wind = ev.bakaze || 'E';
        kyoku = ev.kyoku || 1;
        honba = ev.honba || 0;
        draws = 0;
      } else if (ev.type === 'tsumo') {
        draws += 1;
      }
      meta[i] = { wind, kyoku, honba, turn: Math.ceil(draws / players) || 1 };
    }
    return meta;
  }

  function isDahaiDecision(dec) {
    if (!Array.isArray(dec.options) || !dec.options.length) return false;
    if (!dec.options.some((o) => o && o.event && o.event.type === 'dahai')) return false;
    const best = dec.options[0];
    const played = dec.options[dec.played];
    return Boolean(best && best.event && best.event.type === 'dahai' && played && played.event && played.event.type === 'dahai');
  }

  function findReachDiscardIndex(events, at, viewer) {
    if (!Array.isArray(events) || viewer == null || !events[at] || events[at].type !== 'reach') return -1;
    for (let j = at + 1; j < events.length; j++) {
      const e = events[j];
      if (!e) continue;
      if (e.type === 'dahai' && e.actor === viewer && e.pai && e.pai !== '?') return j;
      if (STEP_EVENTS.has(e.type) || e.type === 'start_kyoku' || e.type === 'end_kyoku' || e.type === 'hora') break;
    }
    return -1;
  }

  function findPrecedingReachIndex(events, at, viewer) {
    if (!Array.isArray(events) || viewer == null) return -1;
    const cur = events[at];
    if (!cur || cur.type !== 'dahai' || cur.actor !== viewer) return -1;
    for (let j = at - 1; j >= 0; j--) {
      const e = events[j];
      if (!e) continue;
      if (e.type === 'reach' && e.actor === viewer) return j;
      if (STEP_EVENTS.has(e.type) || e.type === 'start_kyoku' || e.type === 'end_kyoku' || e.type === 'hora') break;
    }
    return -1;
  }

  function findReachDiscard(events, at, viewer) {
    const idx = findReachDiscardIndex(events, at, viewer);
    return idx >= 0 ? events[idx] : null;
  }

  function resolvePairedReachDiscard(events, at, decisionMap, viewer) {
    const discardIdx = findReachDiscardIndex(events, at, viewer);
    if (discardIdx < 0) return null;
    const nextDec = decisionMap && decisionMap.get(discardIdx);
    const nextBest = nextDec && nextDec.options[0] && nextDec.options[0].event;
    return nextBest && nextBest.type === 'dahai' ? nextBest : events[discardIdx];
  }

  function formatAction(ev, reachPai) {
    if (!ev || !ev.type) return '?';
    if (ev.type === 'dahai') return `切 ${formatTile(ev.pai)}${ev.tsumogiri ? '(摸)' : ''}`;
    if (ev.type === 'reach') {
      const pai = reachPai || ev.speculativePai;
      return pai ? `立直（切 ${formatTile(pai)}）` : '立直';
    }
    if (ev.type === 'chi') return `吃 ${formatTile(ev.pai)}(${sortTiles(ev.consumed || []).map(formatTile).join('')})`;
    if (ev.type === 'pon') {
      const consumed = Array.isArray(ev.consumed) ? ev.consumed : [];
      return consumed.some((p) => typeof p === 'string' && p.endsWith('r'))
        ? `碰 ${formatTile(ev.pai)}(${sortTiles(consumed).map(formatTile).join('')})`
        : `碰 ${formatTile(ev.pai)}`;
    }
    if (KAN_LABELS[ev.type]) return `${KAN_LABELS[ev.type]} ${formatTile(kanTileOf(ev))}`;
    const typeKey = callTypeOf(ev);
    return (typeKey && CALL_LABELS[typeKey]) || ev.type;
  }

  const formatHandLabel = (m) => (m ? `${TILE_ZH[m.wind] || m.wind}${m.kyoku}局${m.honba ? `${m.honba}本` : ''} ${m.turn}巡` : '-');
  const classifyTier = (lossPt) =>
    lossPt <= 0
      ? 'perfect'
      : lossPt < LOSS_THRESHOLDS.inaccuracy
        ? 'minor'
        : lossPt < LOSS_THRESHOLDS.mistake
          ? 'inaccuracy'
          : lossPt < LOSS_THRESHOLDS.blunder
            ? 'mistake'
            : lossPt < LOSS_THRESHOLDS.critical
              ? 'blunder'
              : 'critical';

  function computeMetrics(review, scope, precomputedEventCtx) {
    const allValid = (review.decisions || []).filter(isValidDecision);
    const items =
      scope === 'dahai' ? allValid.filter(isDahaiDecision) : scope === 'calls' ? allValid.filter((d) => !isDahaiDecision(d)) : allValid;
    const n = items.length;
    const ctx = precomputedEventCtx || buildEventContext(review);

    const tiers = {
      perfect: { count: 0, loss: 0 },
      minor: { count: 0, loss: 0 },
      inaccuracy: { count: 0, loss: 0 },
      mistake: { count: 0, loss: 0 },
      blunder: { count: 0, loss: 0 },
      critical: { count: 0, loss: 0 },
    };

    let miaiBadCount = 0, ge03Count = 0, ge06Count = 0;
    let sumQNorm = 0, sumSim4 = 0, sumNagaClassic = 0, sumNagaDiff = 0, sumLoss = 0, sumBadLoss = 0;
    const mistakes = [];

    for (const d of items) {
      const opts = d.options;
      const best = opts[0];
      const played = opts[d.played];
      if (d.bad) miaiBadCount += 1;

      const pBest = numOrNull(best.p) ?? 0;
      const pPlayed = numOrNull(played.p) ?? 0;
      const ratio = pBest > 0 ? Math.max(0, Math.min(1, pPlayed / pBest)) : 1;
      sumSim4 += Math.pow(ratio, 0.25);
      sumNagaClassic += d.matched ? 1 : Math.max(0, 1 - pBest);
      sumNagaDiff += Math.max(0, 1 - Math.max(0, pBest - pPlayed));

      let rMax = -Infinity, rMin = Infinity;
      for (const o of opts) {
        if (o.reward > rMax) rMax = o.reward;
        if (o.reward < rMin) rMin = o.reward;
      }
      sumQNorm += rMax === rMin ? 1 : (played.reward - rMin) / (rMax - rMin);
      const lossPt = calcDecisionLossPt(d);
      sumLoss += lossPt;
      if (d.bad) sumBadLoss += lossPt;
      if (lossPt >= LOSS_THRESHOLDS.mistake) ge03Count += 1;
      if (lossPt >= LOSS_THRESHOLDS.blunder) ge06Count += 1;
      const tier = classifyTier(lossPt);
      tiers[tier].count += 1;
      tiers[tier].loss += lossPt;

      if (!d.matched || d.bad || lossPt > 0) {
        mistakes.push({
          at: d.at,
          step: ctx.stepAt[d.at] ?? 0,
          handLabel: formatHandLabel(ctx.eventMeta[d.at]),
          playedText: formatAction(played.event),
          bestText: formatAction(best.event),
          playedP: pPlayed,
          bestP: pBest,
          lossPt,
          tier,
          bad: Boolean(d.bad),
        });
      }
    }

    mistakes.sort((a, b) => (b.lossPt !== a.lossPt ? b.lossPt - a.lossPt : b.bestP - b.playedP - (a.bestP - a.playedP)));

    return {
      n, totalSteps: ctx.totalSteps, tiers, ge03Count, ge06Count, miaiBadCount,
      mortalRating: n ? 100 * Math.pow(sumQNorm / n, 2) : null,
      simScore: n ? (sumSim4 / n) * 100 : null,
      nagaClassic: n ? (sumNagaClassic / n) * 100 : null,
      nagaDiff: n ? (sumNagaDiff / n) * 100 : null,
      totalLossPt: n ? sumLoss : null,
      meanLossPt: n ? sumLoss / n : null,
      badLossPt: n ? sumBadLoss : null,
      mistakes,
    };
  }

  // ========== 3. 多局历史记录与备份恢复 ==========
  function loadHistory() {
    const arr = readJSON(KEYS.history, []);
    return Array.isArray(arr) ? arr : [];
  }

  function saveHistory(list) {
    const trimmed = list.slice(0, MAX_HISTORY);
    const ok = writeJSON(KEYS.history, trimmed);
    return { ok, savedCount: ok ? trimmed.length : 0, truncated: ok && list.length > MAX_HISTORY };
  }

  function formatDateInput(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function ensureCustomDateDefaults() {
    if (!state.dateEnd) state.dateEnd = formatDateInput(Date.now());
    if (!state.dateStart) {
      const d = new Date();
      d.setDate(d.getDate() - 6);
      state.dateStart = formatDateInput(d.getTime());
    }
  }

  function buildTimeBounds(range, startStr, endStr) {
    const dayOffset = { today: 0, '7d': 6, '30d': 29 }[range];
    if (dayOffset !== undefined) {
      const now = new Date();
      return { minTs: new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayOffset).getTime(), maxTs: Infinity };
    }
    if (range !== 'custom') return null;
    const parseYmd = (s, endOfDay) => {
      if (!s) return null;
      const [y, m, d] = s.split('-').map(Number);
      if (!y || !m || !d) return null;
      return (endOfDay ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d)).getTime();
    };
    return { minTs: parseYmd(startStr, false) ?? -Infinity, maxTs: parseYmd(endStr, true) ?? Infinity };
  }

  const matchTimeBounds = (ts, bounds) => !bounds || (numOrNull(ts) !== null && ts >= bounds.minTs && ts <= bounds.maxTs);

  function sanitizeHistoryRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const player = typeof raw.player === 'string' ? raw.player.trim() : '';
    const n = numOrNull(raw.n, 1);
    if (!id || !SAFE_ID_RE.test(id) || !player || n === null) return null;
    const nInt = Math.round(n);
    const rawMean = numOrNull(raw.meanLossPt, 0);
    const rawTotal = numOrNull(raw.totalLossPt, 0);
    const meanLossPt = rawMean !== null ? rawMean : rawTotal !== null ? rawTotal / nInt : null;
    const totalLossPt = rawTotal !== null ? rawTotal : rawMean !== null ? rawMean * nInt : null;
    const { format, gameKey } = resolveRecordFormatAndKey(raw);
    return {
      id,
      gameKey,
      savedAt: numOrNull(raw.savedAt, 0) ?? Date.now(),
      format,
      mode: typeof raw.mode === 'string' && raw.mode ? raw.mode : 'unknown',
      bot: typeof raw.bot === 'string' && raw.bot ? raw.bot : 'Miai',
      player,
      n: nInt,
      meanLossPt,
      totalLossPt,
      ge03Count: numOrNull(raw.ge03Count, 0),
      ge06Count: numOrNull(raw.ge06Count, 0),
      ptSpan: posNum(raw.ptSpan),
    };
  }

  function computePtSpan(review) {
    const pp = review && Array.isArray(review.place_points) ? review.place_points.filter((v) => numOrNull(v) !== null) : null;
    const scale = posNum(review && review.points_per_pt) || 10000;
    if (!pp || pp.length < 2) return null;
    return posNum((Math.max(...pp) - Math.min(...pp)) / scale);
  }

  const classifyLongTermLevel = (v) =>
    v === null || v === undefined || Number.isNaN(v)
      ? '—'
      : v < 0.015 ? 'AI？' : v < 0.025 ? '天凤级' : v < 0.035 ? '优异' : v < 0.05 ? '优秀' : v < 0.07 ? '良好' : v < 0.095 ? '一般' : '偏弱';

  function saveHistoryEntry(id, review, gameKey, m) {
    if (!m || m.n === 0) return;

    const format = resolveReviewFormat(review);
    const bot = review.bot_name || 'Miai';
    const profileKey = buildProfileKey(format, bot);
    const existingList = loadHistory();

    let earliestSavedAt = null;
    for (const x of existingList) {
      if (!x || numOrNull(x.savedAt) === null) continue;
      if (x.id === id || (gameKey && x.gameKey === gameKey)) {
        if (earliestSavedAt === null || x.savedAt < earliestSavedAt) earliestSavedAt = x.savedAt;
      }
    }

    const record = {
      id,
      gameKey,
      savedAt: earliestSavedAt ?? Date.now(),
      format,
      mode: review.mode || 'unknown',
      bot,
      player: getPlayerName(review),
      n: m.n,
      meanLossPt: m.meanLossPt,
      totalLossPt: m.totalLossPt,
      ge03Count: m.ge03Count,
      ge06Count: m.ge06Count,
      ptSpan: computePtSpan(review),
    };

    const list = existingList.filter((x) => x && !isSameHistoryRecord(x, id, record.gameKey, profileKey));
    list.push(record);
    list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    saveHistory(list);
  }

  function deleteHistoryEntry(id) {
    if (!id || !window.confirm('确认删除该条复盘记录？')) return;
    const all = loadHistory();
    const target = all.find((x) => x && x.id === id);
    if (!target) return;
    const remaining = all.filter((x) => x && x.id !== id);
    if (!saveHistory(remaining).ok) return;
    if (reviewMarks.delete(id)) saveReviewMarks();
    pendingQuizEntries.delete(id);
    if (!pendingQuizEntries.size) stopQuizCaptureWatch();
    const hasRemainingGame = Boolean(target.gameKey && remaining.some((x) => x && x.gameKey === target.gameKey));
    enqueueQuizTask(() => quizDBDeleteForHistory(target, hasRemainingGame)).catch(() => {});
    renderUI({ keepScroll: true });
  }

  const sanitizeFilenamePart = (name) =>
    String(name || '')
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_')
      .replace(/\s+/g, ' ')
      .replace(/^[\s.]+|[\s.]+$/g, '')
      .slice(0, 48)
      .replace(/[\s.]+$/, '');

  async function exportHistoryBackup(player) {
    if (!player) return;
    const records = loadHistory().filter((x) => x && x.player === player);
    const loadedQuizzes = await enqueueQuizTask(() => quizDBGetByPlayer(player)).catch(() => null);
    const quizReadFailed = loadedQuizzes === null;
    const quizzes = Array.isArray(loadedQuizzes) ? loadedQuizzes : [];
    if (!records.length && !quizzes.length) {
      return window.alert(quizReadFailed ? '何切题库读取失败，且暂无可备份的复盘记录。' : '暂无可备份的复盘记录或何切题目。');
    }
    const payload = { app: 'miai-ev-tracker', version: 2, exportedAt: Date.now(), player, records };
    if (quizzes.length) payload.quizzes = quizzes;
    const jsonText = quizzes.length ? JSON.stringify(payload) : JSON.stringify(payload, null, 2);
    const partialNote = quizReadFailed ? '（注：何切题库读取失败，未包含在备份中）' : '';
    const safePlayer = sanitizeFilenamePart(player);
    const fileName = `miai-history-${safePlayer ? `${safePlayer}-` : ''}${formatDateInput(Date.now())}.json`;
    try {
      const url = URL.createObjectURL(new Blob([jsonText], { type: 'application/json;charset=utf-8' }));
      const a = Object.assign(document.createElement('a'), {
        href: url,
        download: fileName,
      });
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 10000);
      if (quizReadFailed) window.alert('复盘记录已导出，但何切题库读取失败，未包含在备份中。');
    } catch (_) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard
          .writeText(jsonText)
          .then(() => window.alert(`浏览器不支持直接下载，已将备份 JSON 复制到剪贴板。${partialNote}`))
          .catch(() => window.alert('备份失败，请检查浏览器权限。'));
      } else {
        window.alert('备份失败，请检查浏览器权限。');
      }
    }
  }

  function mergeHistoryRecords(existing, incoming) {
    const validIncoming = incoming.map(sanitizeHistoryRecord).filter(Boolean);
    const merged = existing.map(sanitizeHistoryRecord).filter(Boolean);
    let added = 0;

    for (const rec of validIncoming) {
      const pk = buildProfileKey(rec.format, rec.bot);
      const idx = merged.findIndex((x) => isSameHistoryRecord(x, rec.id, rec.gameKey, pk));
      if (idx === -1) {
        merged.push(rec);
        added += 1;
      } else {
        const cur = merged[idx];
        const combined = { ...rec };
        for (const [k, v] of Object.entries(cur)) {
          if (v != null) combined[k] = v;
        }
        combined.gameKey = cur.gameKey || rec.gameKey || null;
        combined.savedAt = Math.min(cur.savedAt, rec.savedAt);
        merged[idx] = combined;
      }
    }
    merged.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    return { merged, added, validCount: validIncoming.length };
  }

  function importHistoryFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => window.alert('文件读取失败，请重试。');
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const rawRecords = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.records) ? parsed.records : null;
        const rawQuizzes = parsed && Array.isArray(parsed.quizzes) ? parsed.quizzes.map(sanitizeQuizRecord).filter(Boolean) : [];
        if (!rawRecords && !rawQuizzes.length) return window.alert('文件格式无效，请选择本脚本生成的 JSON 备份文件。');

        let recordMsg = '';
        if (rawRecords && rawRecords.length) {
          const { merged, added, validCount } = mergeHistoryRecords(loadHistory(), rawRecords);
          if (validCount > 0) {
            const res = saveHistory(merged);
            if (!res.ok) return window.alert('恢复失败：浏览器本地存储空间不足或被禁用。');
            recordMsg = res.truncated
              ? `复盘记录新增 ${added} 条（已保留最近 ${res.savedCount} 条）`
              : `复盘记录新增 ${added} 条（共 ${res.savedCount} 条）`;
          }
        }

        let quizMsg = '';
        if (rawQuizzes.length) {
          const res = await enqueueQuizTask(() => quizDBPutMany(rawQuizzes)).catch(() => ({ ok: false }));
          if (!res || !res.ok) {
            if (recordMsg) {
              renderUI();
              return window.alert(`部分恢复完成：${recordMsg}；何切题库写入失败，请检查浏览器存储权限。`);
            }
            return window.alert('何切题库恢复失败：浏览器本地存储不可用或空间不足。');
          }
          quizMsg = res.truncated
            ? `何切题库新增 ${res.added} 题（已保留最近 ${res.savedCount} 题）`
            : `何切题库新增 ${res.added} 题（共 ${res.savedCount} 题）`;
        }

        if (!recordMsg && !quizMsg) return window.alert('备份文件中未找到有效数据。');
        renderUI();
        window.alert(`恢复完成：${[recordMsg, quizMsg].filter(Boolean).join('，')}。`);
      } catch (_) {
        window.alert('解析失败，请确认选择的是正确的 JSON 备份文件。');
      }
    };
    reader.readAsText(file);
  }

  function triggerImportPicker() {
    const oldInput = document.getElementById('miai-ev-import-input');
    if (oldInput) oldInput.remove();
    const input = Object.assign(document.createElement('input'), {
      id: 'miai-ev-import-input',
      type: 'file',
      accept: '.json,application/json',
    });
    input.style.display = 'none';
    const cleanup = () => input.parentNode && input.remove();
    input.addEventListener('change', () => {
      if (input.files && input.files[0]) importHistoryFile(input.files[0]);
      cleanup();
    });
    input.addEventListener('cancel', cleanup);
    document.body.appendChild(input);
    input.click();
  }

  // ========== 4. 何切题库持久化与同步 ==========
  let quizDbPromise = null;
  let tileFaceMap = null;
  let tileFaceLoading = null;
  let quizRoot = null;
  let quizOpenSeq = 0;
  let quizLoadingTimer = null;
  let prevDocOverflow = null;
  let quizOpChain = Promise.resolve();
  let quizStageObserver = null;
  let quizStageWrap = null;
  const pendingQuizEntries = new Map();
  let quizCaptureObserver = null;
  let quizCaptureRaf = null;
  let quizCaptureTimer = null;

  function enqueueQuizTask(task) {
    const run = quizOpChain.then(task);
    quizOpChain = run.catch(() => {});
    return run;
  }

  const quizState = {
    open: false,
    loading: false,
    format: 4,
    pool: null,
    current: null,
    picked: null,
    riichiPending: false,
    revealed: false,
    recentKeys: [],
  };

  const splitTiles = (s) => (typeof s === 'string' && s.trim() ? s.trim().split(/\s+/) : []);
  const encodeRiver = (r) =>
    r.filter((x) => x && x.pai).map((x) => `${x.pai}${x.tsumogiri ? '~' : ''}${x.riichi ? '^' : ''}${x.called ? '-' : ''}`).join(' ');
  const decodeRiver = (r) =>
    splitTiles(r)
      .map((tok) => ({
        pai: tok.replace(/[~^-]+$/, ''),
        tsumogiri: tok.includes('~'),
        riichi: tok.includes('^'),
        called: tok.includes('-'),
      }))
      .filter((x) => x.pai);
  const isQuizKeyOfGame = (key, gameKey) =>
    Boolean(gameKey && typeof key === 'string' && key.startsWith(`${gameKey}|`) && key.lastIndexOf('|') === gameKey.length);

  function normalizeQuizEvent(ev, reachDiscard) {
    if (!ev || typeof ev !== 'object' || typeof ev.type !== 'string' || !ev.type) return { type: 'unknown' };
    const out = { type: ev.type };
    if (typeof ev.pai === 'string' && ev.pai) out.pai = ev.pai;
    if (ev.tsumogiri) out.tsumogiri = true;
    if (Array.isArray(ev.consumed)) {
      const consumed = ev.consumed.filter((p) => typeof p === 'string' && p);
      if (consumed.length) out.consumed = consumed;
    }
    if (ev.type === 'hora') {
      const k = horaKind(ev);
      if (k) out.callKey = k;
    }
    if (ev.type === 'reach') {
      const reachPai =
        (reachDiscard && typeof reachDiscard.pai === 'string' && reachDiscard.pai) ||
        (typeof ev.speculativePai === 'string' && ev.speculativePai) ||
        '';
      if (reachPai) {
        out.speculativePai = reachPai;
        if (reachDiscard && reachDiscard.pai ? reachDiscard.tsumogiri : ev.speculativeTsumogiri) {
          out.speculativeTsumogiri = true;
        }
      }
    }
    return out;
  }

  function normalizeMelds(rawMelds, players) {
    return rawMelds.slice(0, players).map((ms) =>
      Array.isArray(ms)
        ? ms
            .filter((m) => m && Array.isArray(m.tiles) && m.tiles.length > 0)
            .map((m) => {
              const out = { tiles: m.tiles.filter((p) => typeof p === 'string' && p) };
              if (Number.isInteger(m.side)) out.side = m.side;
              if (typeof m.added === 'string' && m.added) out.added = m.added;
              return out;
            })
            .filter((m) => m.tiles.length > 0)
        : []
    );
  }

  function normalizeQuizSnap(raw, players, viewer, defaultScore = 0) {
    const scores = Array.isArray(raw.scores)
      ? raw.scores.slice(0, players).map((v) => numOrNull(v) ?? defaultScore)
      : new Array(players).fill(defaultScore);
    const riichi = Array.isArray(raw.riichi)
      ? raw.riichi.slice(0, players).map(Boolean)
      : new Array(players).fill(false);
    const out = {
      players,
      viewer,
      bakaze: typeof raw.bakaze === 'string' && raw.bakaze ? raw.bakaze : 'E',
      kyoku: intAtLeast(raw.kyoku, 1, 1),
      honba: intAtLeast(raw.honba, 0, 0),
      kyotaku: intAtLeast(raw.kyotaku, 0, 0),
      oya: intInRange(raw.oya, 0, players - 1, 0),
      left: intAtLeast(raw.left, 0, 0),
      doras: Array.isArray(raw.doras) ? raw.doras.filter((p) => typeof p === 'string' && p) : [],
      scores,
      riichi,
      turn: intInRange(raw.turn, 0, players - 1, 0),
      hand: Array.isArray(raw.hand) ? raw.hand.filter((p) => typeof p === 'string' && p) : [],
      oppCounts: raw.oppCounts.slice(0, players).map((v) => intAtLeast(v, 0, 0)),
      oppDrawn: raw.oppDrawn.slice(0, players).map(Boolean),
      rivers: raw.rivers.slice(0, players).map((r) => splitTiles(r).join(' ')),
      melds: normalizeMelds(raw.melds, players),
    };
    if (typeof raw.drawn === 'string' && raw.drawn) out.drawn = raw.drawn;
    const last = raw.lastDiscard;
    if (last && Number.isInteger(last.seat) && Number.isInteger(last.index)) {
      out.lastDiscard = { seat: last.seat, index: last.index };
    }
    if (Array.isArray(raw.kita) && raw.kita.some((v) => Number.isInteger(v) && v > 0)) {
      out.kita = raw.kita.slice(0, players).map((v) => intAtLeast(v, 0, 0));
    }
    return out;
  }

  function sanitizeQuizRecord(q) {
    if (!q || typeof q !== 'object' || typeof q.key !== 'string' || !q.key) return null;
    const player = typeof q.player === 'string' ? q.player.trim() : '';
    const snap = q.snap;
    if (!player || !snap || typeof snap !== 'object') return null;
    const players = snap.players === 3 ? 3 : snap.players === 4 ? 4 : null;
    if (!players || intInRange(snap.viewer, 0, players - 1) === null) return null;
    if (
      !Array.isArray(snap.hand) ||
      ['rivers', 'scores', 'melds', 'riichi', 'oppCounts', 'oppDrawn'].some(
        (k) => !Array.isArray(snap[k]) || snap[k].length < players
      )
    ) {
      return null;
    }
    if (!q.models || typeof q.models !== 'object' || typeof q.canDiscard !== 'boolean') return null;

    const models = Object.create(null);
    for (const [bot, m] of Object.entries(q.models)) {
      if (!bot || !m || typeof m !== 'object') continue;
      models[bot] = {
        event: normalizeQuizEvent(m.event),
        reviewId: typeof m.reviewId === 'string' && SAFE_ID_RE.test(m.reviewId) ? m.reviewId : null,
        step: intAtLeast(m.step, 0, 0),
      };
    }
    if (!Object.keys(models).length) return null;

    const cleanCalls = Array.isArray(q.calls)
      ? q.calls
          .filter((c) => c && typeof c.typeKey === 'string' && typeof c.label === 'string')
          .map((c) => {
            const out = { typeKey: c.typeKey, label: c.label };
            if (typeof c.actionKey === 'string' && c.actionKey && c.actionKey !== c.typeKey) out.actionKey = c.actionKey;
            return out;
          })
      : [];
    const cleanSnap = normalizeQuizSnap(snap, players, snap.viewer);

    const out = {
      key: q.key,
      savedAt: numOrNull(q.savedAt, 0) ?? Date.now(),
      player,
      format: players,
      at: intAtLeast(q.at, 0, 0),
      playedText: typeof q.playedText === 'string' ? q.playedText : '',
      canDiscard: q.canDiscard,
      models,
      snap: cleanSnap,
    };
    if (q.east) out.east = true;
    if (cleanCalls.length) out.calls = cleanCalls;
    return out;
  }

  function mergeQuizModel(curM, incM) {
    if (!curM) return incM;
    if (!incM) return curM;
    const curEv = curM.event;
    const incEv = incM.event;
    const reachDiscardChanged =
      curEv.type === 'reach' &&
      incEv.type === 'reach' &&
      ((curEv.speculativePai || '') !== (incEv.speculativePai || '') ||
        Boolean(curEv.speculativeTsumogiri) !== Boolean(incEv.speculativeTsumogiri));
    const nextEv = (curEv.type === 'unknown' && incEv.type !== 'unknown') || reachDiscardChanged ? incEv : curEv;
    const nextReviewId = curM.reviewId || incM.reviewId || null;
    const nextStep = curM.reviewId ? curM.step : incM.reviewId ? incM.step : curM.step;
    if (nextEv === curEv && nextReviewId === curM.reviewId && nextStep === curM.step) return curM;
    return { event: nextEv, reviewId: nextReviewId, step: nextStep };
  }

  function mergeQuizCalls(curCalls, incCalls) {
    if (!incCalls.length) return curCalls;
    if (!curCalls.length) return incCalls;
    const byKey = new Map(curCalls.map((c) => [callActionKeyOf(c), c]));
    let changed = false;
    for (const c of incCalls) {
      const k = callActionKeyOf(c);
      const prev = byKey.get(k);
      if (!prev || c.label.length > prev.label.length) {
        byKey.set(k, c);
        changed = true;
      }
    }
    return changed
      ? Array.from(byKey.values()).sort((a, b) => CALL_ORDER.indexOf(a.typeKey) - CALL_ORDER.indexOf(b.typeKey))
      : curCalls;
  }

  function mergeQuizRecord(existing, incoming) {
    if (!existing) return incoming;
    let changed = false;

    const curModels = existing.models || {};
    const incModels = incoming.models || {};
    let models = curModels;
    for (const [bot, incM] of Object.entries(incModels)) {
      const curM = curModels[bot];
      const nextM = mergeQuizModel(curM, incM);
      if (nextM !== curM) {
        if (models === curModels) models = Object.assign(Object.create(null), curModels);
        models[bot] = nextM;
        changed = true;
      }
    }

    const curCalls = Array.isArray(existing.calls) ? existing.calls : [];
    const incCalls = Array.isArray(incoming.calls) ? incoming.calls : [];
    const calls = mergeQuizCalls(curCalls, incCalls);
    if (calls !== curCalls) changed = true;

    const savedAt = Math.min(existing.savedAt, incoming.savedAt);
    if (savedAt !== existing.savedAt) changed = true;

    const canDiscard = Boolean(existing.canDiscard || incoming.canDiscard);
    if (canDiscard !== existing.canDiscard) changed = true;

    const hasPairedReach = Object.values(models).some((m) => m && m.event && m.event.type === 'reach' && m.event.speculativePai);
    const keepExistingReachText =
      hasPairedReach && incoming.playedText === '立直' && typeof existing.playedText === 'string' && existing.playedText.startsWith('立直（');
    const playedText = keepExistingReachText ? existing.playedText : incoming.playedText || existing.playedText;
    if (playedText !== existing.playedText) changed = true;

    const east = Boolean(existing.east || incoming.east);
    if (east !== Boolean(existing.east)) changed = true;

    if (!changed) return existing;
    const out = {
      key: existing.key,
      savedAt,
      player: existing.player,
      format: existing.format,
      at: existing.at,
      playedText,
      canDiscard,
      models,
      snap: existing.snap,
    };
    if (east) out.east = true;
    if (calls.length) out.calls = calls;
    return out;
  }

  function openQuizDB() {
    if (quizDbPromise) return quizDbPromise;
    quizDbPromise = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(QUIZ_DB_NAME, QUIZ_DB_VERSION);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore(QUIZ_STORE_NAME, { keyPath: 'key' });
          store.createIndex('by_savedAt', 'savedAt', { unique: false });
        };
        req.onsuccess = () => {
          const db = req.result;
          const reset = () => {
            quizDbPromise = null;
            try {
              db.close();
            } catch (_) {}
          };
          db.onclose = reset;
          db.onversionchange = reset;
          resolve(db);
        };
        req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      } catch (err) {
        reject(err);
      }
    }).catch(() => {
      quizDbPromise = null;
      return null;
    });
    return quizDbPromise;
  }

  async function withQuizStore(mode, runner, fallback) {
    const db = await openQuizDB();
    if (!db) return fallback;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(QUIZ_STORE_NAME, mode);
        runner(tx.objectStore(QUIZ_STORE_NAME), tx, resolve);
      } catch (_) {
        quizDbPromise = null;
        resolve(fallback);
      }
    });
  }

  const quizDBRead = (getReq, fallback = null) =>
    withQuizStore('readonly', (store, _tx, resolve) => {
      const req = getReq(store);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : fallback);
      req.onerror = () => resolve(fallback);
    }, fallback);

  const quizDBGetByPlayer = (player) =>
    quizDBRead((store) => store.getAll()).then((rows) =>
      Array.isArray(rows) ? rows.filter((q) => q && q.player === player) : null
    );
  const quizDBGetByGameKey = (gameKey) => {
    if (!gameKey) return Promise.resolve([]);
    const prefix = `${gameKey}|`;
    return quizDBRead((store) => store.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`))).then((rows) =>
      Array.isArray(rows) ? rows.filter((q) => q && isQuizKeyOfGame(q.key, gameKey)) : []
    );
  };

  function quizDBPutMany(items) {
    const makeRes = (ok, extra) => ({ ok, added: 0, savedCount: 0, truncated: false, ...extra });
    if (!items || !items.length) return Promise.resolve(makeRes(true));
    const dedup = new Map();
    for (const item of items) {
      if (item && item.key) dedup.set(item.key, mergeQuizRecord(dedup.get(item.key) || null, item));
    }
    const list = Array.from(dedup.values());
    if (!list.length) return Promise.resolve(makeRes(true));
    const failRes = makeRes(false);

    return withQuizStore('readwrite', (store, tx, resolve) => {
      let added = 0;
      let totalCount = 0;
      let deletedCount = 0;
      let truncated = false;
      let pending = list.length;
      const addedKeys = new Set();

      for (const item of list) {
        const getReq = store.get(item.key);
        getReq.onsuccess = () => {
          const prev = getReq.result || null;
          const merged = mergeQuizRecord(prev, item);
          if (merged !== prev) {
            if (!prev) {
              added += 1;
              addedKeys.add(item.key);
            }
            store.put(merged);
          }
          if (--pending > 0) return;

          const countReq = store.count();
          countReq.onsuccess = () => {
            totalCount = countReq.result;
            if (totalCount <= MAX_QUIZ_ITEMS) return;
            truncated = true;
            let toDelete = totalCount - MAX_QUIZ_ITEMS;
            const curReq = store.index('by_savedAt').openKeyCursor();
            curReq.onsuccess = () => {
              const cursor = curReq.result;
              if (!cursor || toDelete <= 0) return;
              deletedCount += 1;
              if (addedKeys.has(cursor.primaryKey)) added -= 1;
              store.delete(cursor.primaryKey);
              toDelete -= 1;
              if (toDelete > 0) cursor.continue();
            };
          };
        };
      }

      tx.oncomplete = () =>
        resolve(
          makeRes(true, {
            added: Math.max(0, added),
            savedCount: Math.max(0, totalCount - deletedCount),
            truncated,
          })
        );
      tx.onerror = tx.onabort = () => resolve(failRes);
    }, failRes);
  }

  function quizDBDeleteForHistory(record, hasRemainingGame) {
    const keyPrefix = record && (record.gameKey || record.id);
    if (!keyPrefix) return Promise.resolve(false);
    const prefix = `${keyPrefix}|`;
    const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);

    return withQuizStore('readwrite', (store, tx, resolve) => {
      const req = store.openCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const item = cursor.value;
        if (item && isQuizKeyOfGame(item.key, keyPrefix)) {
          if (!hasRemainingGame) {
            cursor.delete();
          } else if (item.models && typeof item.models === 'object') {
            const nextModels = Object.create(null);
            let changed = false;
            for (const [bot, m] of Object.entries(item.models)) {
              const isTarget = (m && m.reviewId === record.id) || (bot === record.bot && (!m || !m.reviewId));
              if (isTarget) changed = true;
              else nextModels[bot] = m;
            }
            if (changed) {
              if (Object.keys(nextModels).length) cursor.update({ ...item, models: nextModels });
              else cursor.delete();
            }
          }
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    }, false);
  }

  function quizDBDeleteKeys(keys) {
    const list = Array.isArray(keys) ? keys.filter((k) => typeof k === 'string' && k) : [];
    if (!list.length) return Promise.resolve(true);
    return withQuizStore('readwrite', (store, tx, resolve) => {
      for (const key of list) store.delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    }, false);
  }

  // ========== 5. 何切题面提取与采集调度 ==========
  function extractCallButtons(decisions) {
    const seenKeys = new Set();
    const raw = [];
    for (const d of decisions || []) {
      for (const o of (d && d.options) || []) {
        if (!o || !o.event || o.event.type === 'dahai') continue;
        const typeKey = callTypeOf(o.event);
        if (!typeKey) continue;
        const actionKey = actionKeyOf(o.event);
        if (seenKeys.has(actionKey)) continue;
        seenKeys.add(actionKey);
        raw.push({ typeKey, actionKey, ev: o.event });
      }
    }
    if (!raw.length) return [];
    raw.sort((a, b) => CALL_ORDER.indexOf(a.typeKey) - CALL_ORDER.indexOf(b.typeKey));

    const typeCounts = Object.create(null);
    for (const item of raw) typeCounts[item.typeKey] = (typeCounts[item.typeKey] || 0) + 1;

    const seenLabels = new Set();
    const calls = [];
    for (const { typeKey, actionKey, ev } of raw) {
      let label = CALL_LABELS[typeKey] || formatAction(ev);
      if ((typeKey === 'chi' || typeKey === 'pon') && typeCounts[typeKey] > 1 && Array.isArray(ev.consumed)) {
        label = `${CALL_LABELS[typeKey]} ${sortTiles(ev.consumed).map(formatTile).join('')}`;
      } else if (typeKey === 'kan' && typeCounts.kan > 1) {
        label = `${KAN_LABELS[ev.type] || '明杠'} ${formatTile(kanTileOf(ev))}`;
      }
      if (seenLabels.has(label)) continue;
      seenLabels.add(label);
      calls.push(actionKey && actionKey !== typeKey ? { typeKey, label, actionKey } : { typeKey, label });
    }
    return calls;
  }

  function buildQuizSnapFromTableState(st, viewer, fallbackPlayers) {
    if (!st || !Array.isArray(st.hands) || !Array.isArray(st.rivers) || !Array.isArray(st.melds)) return null;
    const players = st.players === 3 ? 3 : st.players === 4 ? 4 : fallbackPlayers;
    if (
      intInRange(viewer, 0, players - 1) === null ||
      st.hands.length < players ||
      st.rivers.length < players ||
      st.melds.length < players
    ) {
      return null;
    }

    const gapSeat = st.gap && Number.isInteger(st.gap.seat) ? st.gap.seat : null;
    const oppCounts = new Array(players).fill(0);
    const oppDrawn = new Array(players).fill(false);
    for (let s = 0; s < players; s++) {
      if (s === viewer) continue;
      const handLen = Array.isArray(st.hands[s]) ? st.hands[s].length : 0;
      const hasDrawn = Array.isArray(st.drawn) && st.drawn[s] != null;
      const inGap = gapSeat === s;
      oppCounts[s] = handLen + (inGap && hasDrawn ? 1 : 0);
      oppDrawn[s] = !inGap && hasDrawn;
    }

    return normalizeQuizSnap(
      {
        ...st,
        hand: sortTiles(st.hands[viewer] || []),
        drawn: Array.isArray(st.drawn) ? st.drawn[viewer] : null,
        oppCounts,
        oppDrawn,
        rivers: st.rivers.slice(0, players).map((r) => encodeRiver(Array.isArray(r) ? r : [])),
        kita: players === 3 ? st.kita : null,
      },
      players,
      viewer,
      players === 3 ? 35000 : 25000
    );
  }

  function extractQuizSnapshotsFromReviews(reviewEntries, gameKey, existingRecords, roomCtx) {
    const empty = { items: [], obsoleteKeys: [] };
    const roomView = roomCtx && roomCtx.view;
    if (!roomView || !Array.isArray(roomView.steps) || !Array.isArray(roomView.stepAt)) return empty;
    const valid = (reviewEntries || []).filter(
      (e) => e && e.id && e.review && Array.isArray(e.review.events) && Array.isArray(e.review.decisions)
    );
    if (!valid.length) return empty;

    const roomReview = (roomCtx.read && roomCtx.read.review) || null;
    const roomIdx = roomReview ? valid.findIndex((e) => e.review === roomReview) : -1;
    if (roomIdx > 0) {
      const [matched] = valid.splice(roomIdx, 1);
      valid.unshift(matched);
    }

    const targetAts = new Set();
    const decMaps = valid.map((entry) => {
      const { id, review } = entry;
      const map = new Map();
      const stepAt = getEventContext(entry).stepAt;
      const bot = review.bot_name || 'Miai';
      for (const d of review.decisions) {
        if (!isValidDecision(d)) continue;
        map.set(d.at, d);
      }
      for (const d of map.values()) {
        if (calcDecisionLossPt(d) < LOSS_THRESHOLDS.mistake) continue;
        const reachAt = findPrecedingReachIndex(review.events, d.at, review.seat);
        targetAts.add(reachAt >= 0 && map.has(reachAt) ? reachAt : d.at);
      }
      return { id, review, bot, stepAt, map };
    });

    const primary = decMaps[0];
    const review = primary.review;
    const events = review.events;
    const viewer = review.seat;
    const replacedByReach = new Map();
    for (const q of existingRecords || []) {
      if (!q || !Number.isInteger(q.at)) continue;
      const reachAt = findPrecedingReachIndex(events, q.at, viewer);
      if (reachAt >= 0 && decMaps.some((m) => m.map.has(reachAt))) {
        targetAts.add(reachAt);
        if (typeof q.key === 'string' && q.key) replacedByReach.set(q.key, reachAt);
      } else {
        targetAts.add(q.at);
      }
    }
    if (!targetAts.size) return empty;

    const roomEvents = roomReview && Array.isArray(roomReview.events) ? roomReview.events : null;
    const format = resolveReviewFormat(review);
    const keyPrefix = gameKey || primary.id;
    const now = Date.now();
    const results = [];
    const builtAts = new Set();

    for (const i of Array.from(targetAts).sort((a, b) => a - b)) {
      const ev = events[i];
      if (!ev) continue;
      if (roomEvents && roomEvents !== events) {
        const roomEv = roomEvents[i];
        if (!roomEv || roomEv.type !== ev.type) continue;
      }
      const step = roomView.stepAt[i];
      const st = Number.isInteger(step) ? roomView.steps[step] : null;
      const snap = buildQuizSnapFromTableState(st, viewer, format);
      if (!snap) continue;

      const models = Object.create(null);
      const matchedDecisions = [];
      let hasPairedReach = false;
      for (const m of decMaps) {
        const mEv = m.review.events && m.review.events[i];
        if (m !== primary && (!mEv || mEv.type !== ev.type)) continue;
        const d = m.map.get(i);
        if (!d) continue;
        matchedDecisions.push(d);
        const bestEv = d.options[0].event;
        const pairedReach = ev.type === 'reach' && bestEv && bestEv.type === 'reach';
        if (pairedReach) hasPairedReach = true;
        const reachDiscard = pairedReach ? resolvePairedReachDiscard(m.review.events, i, m.map, m.review.seat) : null;
        models[m.bot] = {
          event: normalizeQuizEvent(bestEv, reachDiscard),
          reviewId: m.id,
          step: (m.review === roomReview ? step : m.stepAt[i]) ?? step,
        };
      }
      if (!matchedDecisions.length) continue;

      const calls = extractCallButtons(matchedDecisions);
      const refDecision = matchedDecisions[0];
      const playedEv = refDecision.options[refDecision.played].event;
      const playedReachPai = hasPairedReach ? findReachDiscard(events, i, viewer)?.pai : null;
      const item = {
        key: `${keyPrefix}|${i}`,
        savedAt: now,
        player: getPlayerName(review),
        format: snap.players,
        at: i,
        playedText: formatAction(playedEv, playedReachPai),
        canDiscard: matchedDecisions.some((d) => (d.options || []).some((o) => o && o.event && o.event.type === 'dahai')),
        models,
        snap,
      };
      if (review.east) item.east = true;
      if (calls.length) item.calls = calls;
      results.push(item);
      builtAts.add(i);
    }

    const obsoleteKeys = [];
    for (const [oldKey, reachAt] of replacedByReach.entries()) {
      if (builtAts.has(reachAt)) obsoleteKeys.push(oldKey);
    }
    return { items: results, obsoleteKeys };
  }

  const isRoomContextForEntry = (roomCtx, entry) =>
    Boolean(
      roomCtx &&
      entry &&
      entry.review &&
      (roomCtx.read.review === entry.review ||
        (entry.id && roomCtx.ids.has(entry.id)) ||
        (entry.gameKey && roomCtx.gameKey && entry.gameKey === roomCtx.gameKey))
    );

  function stopQuizCaptureWatch() {
    if (quizCaptureObserver) {
      quizCaptureObserver.disconnect();
      quizCaptureObserver = null;
    }
    if (quizCaptureRaf !== null) {
      cancelAnimationFrame(quizCaptureRaf);
      quizCaptureRaf = null;
    }
    if (quizCaptureTimer !== null) {
      clearTimeout(quizCaptureTimer);
      quizCaptureTimer = null;
    }
  }

  function flushPendingQuizCaptures(wxFiber) {
    if (!pendingQuizEntries.size) return;
    const fiber = wxFiber || findReviewFiber();
    const roomCtx = getRoomReviewContext(fiber);
    if (!roomCtx) return;

    ingestReadyChoices(fiber);

    const routeId = getRouteReviewId();
    const roomMatchesRoute = Boolean(routeId && roomCtx.ids.has(routeId));
    const capturedGames = new Set();
    for (const [id, entry] of Array.from(pendingQuizEntries.entries())) {
      if (!isRoomContextForEntry(roomCtx, entry)) {
        if (roomMatchesRoute && id !== routeId) pendingQuizEntries.delete(id);
        continue;
      }
      pendingQuizEntries.delete(id);
      const gk = entry.gameKey || entry.id;
      if (capturedGames.has(gk)) continue;
      capturedGames.add(gk);
      const gameKey = entry.gameKey || null;
      enqueueQuizTask(async () => {
        const savedIds = new Set(loadHistory().map((x) => x && x.id).filter(Boolean));
        const entries = (
          gameKey ? [entry, ...getSameGameEntries(entry).filter((c) => c.id !== entry.id)] : [entry]
        ).filter((c) => savedIds.has(c.id));
        if (!entries.length) return;
        const existing = await quizDBGetByGameKey(gameKey || entry.id);
        const { items, obsoleteKeys } = extractQuizSnapshotsFromReviews(entries, gameKey, existing, roomCtx);
        if (items.length) {
          const putRes = await quizDBPutMany(items);
          if (putRes && putRes.ok && obsoleteKeys.length) await quizDBDeleteKeys(obsoleteKeys);
        }
      }).catch(() => {});
    }
    if (!pendingQuizEntries.size) stopQuizCaptureWatch();
  }

  function watchPendingQuizCaptures() {
    if (quizCaptureObserver || !pendingQuizEntries.size) return;
    const scheduleFlush = () => {
      if (quizCaptureRaf !== null) return;
      quizCaptureRaf = requestAnimationFrame(() => {
        quizCaptureRaf = null;
        flushPendingQuizCaptures();
      });
    };
    const target = document.body || document.documentElement;
    if (target && typeof MutationObserver !== 'undefined') {
      quizCaptureObserver = new MutationObserver(scheduleFlush);
      quizCaptureObserver.observe(target, { childList: true, subtree: true });
    }
    if (quizCaptureTimer === null) {
      quizCaptureTimer = setTimeout(() => {
        quizCaptureTimer = null;
        flushPendingQuizCaptures();
        pendingQuizEntries.clear();
        stopQuizCaptureWatch();
      }, 15000);
    }
    scheduleFlush();
  }

  function flushOrWatchQuizCaptures(wxFiber) {
    flushPendingQuizCaptures(wxFiber);
    if (pendingQuizEntries.size) watchPendingQuizCaptures();
  }

  // ========== 6. 何切牌桌渲染与练习弹窗 ==========

  const hasAllTileFaces = (map) => Boolean(map && TILE_FACE_CODES.every((code) => map[code]));

  async function ensureTileFaces() {
    if (hasAllTileFaces(tileFaceMap)) return tileFaceMap;
    if (tileFaceLoading) return tileFaceLoading;
    tileFaceLoading = (async () => {
      const map = tileFaceMap || Object.create(null);
      try {
        for (const img of document.querySelectorAll('img[src*=".svg"]')) {
          const src = img.getAttribute('src') || '';
          const m = src.match(TILE_SVG_RE);
          if (m && !map[m[1]]) map[m[1]] = src;
        }
        if (!hasAllTileFaces(map)) {
          const urls = new Set();
          for (const sel of [
            'script[type="module"][src*="/assets/index-"]',
            'script[type="module"][src*="/assets/"]',
            'link[rel="modulepreload"][href*="/assets/"]',
          ]) {
            for (const el of document.querySelectorAll(sel)) {
              const u = el.getAttribute('src') || el.getAttribute('href');
              if (u) urls.add(u);
            }
          }
          for (const src of urls) {
            if (hasAllTileFaces(map)) break;
            try {
              const res = await (nativeFetch || pageWin.fetch).call(pageWin, src, { cache: 'force-cache' });
              if (res && res.ok) {
                const text = await res.text();
                TILE_ASSET_RE.lastIndex = 0;
                let m;
                while ((m = TILE_ASSET_RE.exec(text)) !== null) {
                  if (!map[m[2]]) map[m[2]] = m[1];
                }
              }
            } catch (_) {}
          }
        }
        tileFaceMap = map;
        return map;
      } finally {
        tileFaceLoading = null;
      }
    })();
    return tileFaceLoading;
  }

  function renderQuizTileHtml(pai, size, opts = {}) {
    const cls = ['t', size, opts.side ? 'side' : '', !pai ? 'back' : '', opts.cls || ''].filter(Boolean).join(' ');
    if (!pai) return `<span class="${cls}" aria-hidden="true"></span>`;
    if (pai === 'P') return `<span class="${cls}" role="img" aria-label="${esc(formatTile(pai))}"></span>`;
    const src = tileFaceMap && tileFaceMap[pai];
    return src
      ? `<span class="${cls}" role="img" aria-label="${esc(formatTile(pai))}"><img src="${esc(src)}" alt="" draggable="false"></span>`
      : `<span class="${cls} mev-t-fallback" role="img" aria-label="${esc(formatTile(pai))}"><span>${esc(formatTile(pai))}</span></span>`;
  }

  function renderQuizMeldHtml(meld, size = 'tb') {
    const tiles = Array.isArray(meld.tiles) ? meld.tiles : [];
    const side = Number.isInteger(meld.side) ? meld.side : null;
    const added = meld.added || null;
    const last = tiles.length - 1;
    const closed = side === null;
    return `<span class="meld">${tiles
      .map((pai, idx) => {
        if (idx === side && added) {
          return `<span class="meld-stack">${renderQuizTileHtml(added, size, { side: true })}${renderQuizTileHtml(pai, size, { side: true })}</span>`;
        }
        return renderQuizTileHtml(closed && (idx === 0 || idx === last) ? null : pai, size, { side: idx === side });
      })
      .join('')}</span>`;
  }

  const fmtScoreUnits = (abs) => (abs < 100 ? String(abs) : `${Math.floor(abs / 100)}<small>00</small>`);

  const renderQuizScoreHtml = (score) =>
    `<span class="sc">${score < 0 ? '−' : ''}${fmtScoreUnits(Math.abs(score))}</span>`;

  const renderQuizGapHtml = (diff) =>
    diff === 0
      ? '<span class="sc gap">±0</span>'
      : `<span class="sc gap ${diff > 0 ? 'pos' : 'neg'}">${diff > 0 ? '+' : '−'}${fmtScoreUnits(Math.abs(diff))}</span>`;

  const getSortedQuizModels = (q) =>
    Object.entries((q && q.models) || {})
      .map(([bot, m]) => ({ bot, ...m }))
      .sort((a, b) => compareModels(a.bot, q.format, b.bot, q.format));

  function doesModelMatchCall(ev, btn, allCalls) {
    if (!ev || !btn) return false;
    const evAction = actionKeyOf(ev);
    if (btn.actionKey && evAction && evAction !== 'hora') return evAction === btn.actionKey;
    const evType = callTypeOf(ev);
    if (evType === 'hora') {
      const horaCalls = (allCalls || []).filter((c) => c.typeKey === 'ron' || c.typeKey === 'tsumo' || c.typeKey === 'hora');
      return horaCalls.length === 1 && horaCalls[0].typeKey === btn.typeKey;
    }
    return Boolean(evType && evType === btn.typeKey);
  }

  const getQuizHandTiles = (snap) => [
    ...(Array.isArray(snap.hand) ? snap.hand : []).map((pai) => ({ pai, drawn: false })),
    ...(snap.drawn ? [{ pai: snap.drawn, drawn: true }] : []),
  ];

  function computeQuizRevealState(q) {
    const handTiles = getQuizHandTiles(q.snap);
    const calls = Array.isArray(q.calls)
      ? q.calls.map((c) => ({ typeKey: c.typeKey, label: c.label, actionKey: callActionKeyOf(c) }))
      : [];

    const picked = quizState.picked;
    const pickedHandIdx =
      picked && (picked.kind === 'dahai' || picked.kind === 'reach') && intInRange(picked.idx, 0, handTiles.length - 1) !== null
        ? picked.idx
        : -1;
    const findTileIdx = (pai, drawn) => {
      if (pickedHandIdx >= 0 && handTiles[pickedHandIdx].pai === pai) return pickedHandIdx;
      const exact = handTiles.findIndex((t) => t.pai === pai && t.drawn === Boolean(drawn));
      return exact >= 0 ? exact : handTiles.findIndex((t) => t.pai === pai);
    };

    const modelList = getSortedQuizModels(q);
    const bestHandIndices = new Set();
    const specHandIndices = new Set();
    const aiDahaiPais = new Set();
    const matchedCallIndices = new Set();

    for (const m of modelList) {
      const ev = m && m.event;
      if (!ev) continue;
      if (ev.type === 'dahai' && ev.pai) {
        aiDahaiPais.add(ev.pai);
        const idx = findTileIdx(ev.pai, ev.tsumogiri);
        if (idx >= 0) bestHandIndices.add(idx);
      } else {
        calls.forEach((c, cIdx) => {
          if (doesModelMatchCall(ev, c, calls)) matchedCallIndices.add(cIdx);
        });
        if (ev.type === 'reach' && ev.speculativePai) {
          const idx = findTileIdx(ev.speculativePai, ev.speculativeTsumogiri);
          if (idx >= 0) specHandIndices.add(idx);
        }
      }
    }

    let missHandIdx = -1;
    let missCallIdx = -1;
    if (picked) {
      if (picked.kind === 'dahai') {
        if (pickedHandIdx >= 0 && !aiDahaiPais.has(picked.pai)) missHandIdx = pickedHandIdx;
      } else if (picked.kind === 'call') {
        const cIdx = calls.findIndex((c) =>
          picked.actionKey && c.actionKey ? c.actionKey === picked.actionKey : c.typeKey === picked.typeKey
        );
        if (cIdx >= 0 && !matchedCallIndices.has(cIdx)) missCallIdx = cIdx;
      } else if (picked.kind === 'reach') {
        const cIdx = calls.findIndex((c) => c.typeKey === 'riichi');
        const reachedCallOk = cIdx >= 0 && matchedCallIndices.has(cIdx);
        if (cIdx >= 0 && !reachedCallOk) missCallIdx = cIdx;
        const reached = modelList.filter((m) => m && m.event && m.event.type === 'reach');
        const reachHandOk =
          reachedCallOk && reached.some((m) => !m.event.speculativePai || m.event.speculativePai === picked.pai);
        if (pickedHandIdx >= 0) {
          if (reachHandOk) bestHandIndices.add(pickedHandIdx);
          else missHandIdx = pickedHandIdx;
        }
      }
    }

    return { bestHandIndices, specHandIndices, matchedCallIndices, missHandIdx, missCallIdx };
  }

  function resolveQuizReviewTarget(q) {
    const models = getSortedQuizModels(q);
    const activeId = getActiveEntry()?.id || getRouteReviewId();
    const matched =
      (activeId && models.find((m) => m.reviewId === activeId)) ||
      models.find((m) => m.reviewId && SAFE_ID_RE.test(m.reviewId)) ||
      null;
    if (!matched) return null;
    return {
      reviewId: matched.reviewId,
      step: intAtLeast(matched.step, 0, 0),
    };
  }

  function openQuizReview(reviewId, step) {
    if (!reviewId || !SAFE_ID_RE.test(reviewId)) return;
    closeQuizModal();
    syncPageModelsToCache();
    const safeStep = intAtLeast(step, 0, 0);
    const activeEntry = getActiveEntry();
    const targetEntry = reviewCache.get(reviewId) || null;
    if (targetEntry && activeEntry && isSameGameEntry(targetEntry, activeEntry)) {
      if (tryZeroRefreshJump(safeStep, targetEntry) === 'jumped') {
        state.selectedReviewId = reviewId;
        renderUI();
        return;
      }
    }
    pageWin.location.href = `/r/${reviewId}?at=${safeStep}`;
  }

  function getQuizFormatCounts() {
    let c4 = 0, c3 = 0;
    for (const q of quizState.pool || []) {
      if (q) q.format === 3 ? (c3 += 1) : (c4 += 1);
    }
    return { 4: c4, 3: c3 };
  }

  function normalizeQuizFormat(preferred) {
    const want = normFormat(preferred);
    const counts = getQuizFormatCounts();
    if (counts[want] > 0) return want;
    const other = want === 3 ? 4 : 3;
    return counts[other] > 0 ? other : want;
  }

  function resetQuizTurn() {
    quizState.picked = null;
    quizState.riichiPending = false;
    quizState.revealed = false;
  }

  function resetQuizSession() {
    quizState.loading = false;
    quizState.pool = null;
    quizState.current = null;
    resetQuizTurn();
  }

  function pickNextQuiz() {
    const pool = (quizState.pool || []).filter((q) => normFormat(q.format) === quizState.format);
    resetQuizTurn();
    if (!pool.length) {
      quizState.current = null;
      return null;
    }

    const curKey = quizState.current ? quizState.current.key : null;
    const recentSet = new Set(quizState.recentKeys);
    let candidates = pool.filter((q) => !recentSet.has(q.key));
    if (!candidates.length) {
      quizState.recentKeys = curKey ? [curKey] : [];
      candidates = pool.filter((q) => q.key !== curKey);
      if (!candidates.length) candidates = pool;
    }

    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    quizState.current = picked;
    quizState.recentKeys.push(picked.key);
    const maxRecent = Math.min(QUIZ_RECENT_MAX, Math.max(1, Math.floor(pool.length * 0.6)));
    if (quizState.recentKeys.length > maxRecent) quizState.recentKeys = quizState.recentKeys.slice(-maxRecent);
    return picked;
  }

  function advanceQuiz() {
    pickNextQuiz();
    renderQuizModal();
  }

  function stopQuizStageObserver() {
    if (quizStageObserver) {
      quizStageObserver.disconnect();
      quizStageObserver = null;
    }
    quizStageWrap = null;
  }

  function updateQuizStageScale() {
    if (!quizRoot || !quizState.open) return false;
    const wrap = quizRoot.querySelector('.mev-quiz-stage-wrap');
    const stage = quizRoot.querySelector('.mev-quiz-stage');
    if (!wrap || !stage) return false;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (!w || !h) return false;
    const scale = Math.min(1.08, (w - 12) / QUIZ_STAGE_W, (h - 14) / QUIZ_STAGE_H);
    stage.style.transform = `translate(-50%, -50%) scale(${Math.max(0.32, scale).toFixed(4)})`;
    return true;
  }

  function observeQuizStage(wrap) {
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    if (quizStageObserver && quizStageWrap === wrap) return;
    stopQuizStageObserver();
    quizStageWrap = wrap;
    quizStageObserver = new ResizeObserver(() => updateQuizStageScale());
    quizStageObserver.observe(wrap);
  }

  function lockPageScroll(lock) {
    const docEl = document.documentElement;
    if (!docEl) return;
    if (lock) {
      if (prevDocOverflow === null) {
        prevDocOverflow = docEl.style.overflow;
        docEl.style.overflow = 'hidden';
      }
    } else if (prevDocOverflow !== null) {
      docEl.style.overflow = prevDocOverflow;
      prevDocOverflow = null;
    }
  }

  function clearQuizLoadingTimer() {
    if (quizLoadingTimer !== null) {
      clearTimeout(quizLoadingTimer);
      quizLoadingTimer = null;
    }
  }

  function closeQuizModal() {
    quizOpenSeq += 1;
    clearQuizLoadingTimer();
    stopQuizStageObserver();
    quizState.open = false;
    resetQuizSession();
    lockPageScroll(false);
    if (quizRoot) quizRoot.innerHTML = '';
  }

  async function openQuizModal(player, format = 4) {
    if (!player) return;
    const seq = ++quizOpenSeq;
    clearQuizLoadingTimer();
    flushPendingQuizCaptures();
    if (state.panelOpen) closePanel();
    quizState.open = true;
    quizState.format = normFormat(format);
    quizState.recentKeys = [];
    resetQuizSession();
    lockPageScroll(true);

    if (!hasAllTileFaces(tileFaceMap)) {
      quizState.loading = true;
      renderQuizModal();
    } else {
      quizState.loading = false;
      quizLoadingTimer = setTimeout(() => {
        quizLoadingTimer = null;
        if (seq !== quizOpenSeq || !quizState.open || quizState.pool !== null) return;
        quizState.loading = true;
        renderQuizModal();
      }, 80);
    }

    let loaded = null;
    try {
      [, loaded] = await Promise.all([ensureTileFaces(), enqueueQuizTask(() => quizDBGetByPlayer(player))]);
    } catch (_) {
      loaded = null;
    }
    clearQuizLoadingTimer();
    if (seq !== quizOpenSeq || !quizState.open) return;

    quizState.pool = Array.isArray(loaded) ? loaded : [];
    quizState.loading = false;
    quizState.format = normalizeQuizFormat(quizState.format);
    advanceQuiz();
  }

  function renderQuizFootHtml(q) {
    if (!q) return '';
    if (!quizState.revealed) {
      return `
        <div class="mev-q-foot-info"></div>
        <div class="mev-q-foot-actions">
          <button type="button" class="mev-q-btn" data-quiz-action="next">下一题</button>
        </div>
      `;
    }
    const aiHtml = getSortedQuizModels(q)
      .map((m) => {
        const text = m.event && m.event.type !== 'unknown' ? formatAction(m.event) : '—';
        return `<span class="mev-q-ai"><span class="mev-q-ai-tag">${esc(m.bot)}</span><b>${esc(text)}</b></span>`;
      })
      .join('');
    const playedHtml = q.playedText ? `<span class="mev-q-played-note">实战 ${esc(q.playedText)}</span>` : '';
    const target = resolveQuizReviewTarget(q);
    const reviewBtnHtml = target
      ? `<button type="button" class="mev-q-btn" data-quiz-action="review" data-review-id="${esc(target.reviewId)}" data-review-step="${target.step}">查看复盘</button>`
      : '';
    return `
      <div class="mev-q-foot-info">${aiHtml}${playedHtml}</div>
      <div class="mev-q-foot-actions">
        ${reviewBtnHtml}
        <button type="button" class="mev-q-btn primary" data-quiz-action="next">下一题</button>
      </div>
    `;
  }

  function applyQuizRevealToDom(root, q) {
    if (!root || !q) return false;
    const stage = root.querySelector('.mev-quiz-stage');
    const footEl = root.querySelector('.mev-quiz-footbar');
    if (!stage || !footEl) return false;

    const rev = computeQuizRevealState(q);
    stage.querySelectorAll('.self .mev-q-choice').forEach((btn, tIdx) => {
      btn.classList.remove('is-clickable', 'mev-q-best', 'mev-q-spec', 'mev-q-picked-miss');
      btn.disabled = true;
      if (rev.bestHandIndices.has(tIdx)) btn.classList.add('mev-q-best');
      else if (tIdx === rev.missHandIdx) btn.classList.add('mev-q-picked-miss');
      else if (rev.specHandIndices.has(tIdx)) btn.classList.add('mev-q-spec');
    });

    stage.querySelectorAll('.mev-q-calls .mev-q-call-btn').forEach((btn, cIdx) => {
      btn.classList.remove('is-riichi-pending', 'mev-q-best', 'mev-q-picked-miss');
      btn.removeAttribute('aria-pressed');
      btn.disabled = true;
      if (rev.matchedCallIndices.has(cIdx)) btn.classList.add('mev-q-best');
      else if (cIdx === rev.missCallIdx) btn.classList.add('mev-q-picked-miss');
    });

    footEl.innerHTML = renderQuizFootHtml(q);
    return true;
  }

  function revealQuizAnswer(picked = null) {
    if (!quizState.current || quizState.revealed) return;
    quizState.riichiPending = false;
    quizState.picked = picked;
    quizState.revealed = true;
    if (!applyQuizRevealToDom(quizRoot, quizState.current)) renderQuizModal();
  }

  function renderQuizBoardHtml(q) {
    const snap = q.snap;
    const players = snap.players;
    const viewer = snap.viewer;
    const seatIndices = Array.from({ length: players }, (_, idx) => idx);

    const seatsHtml = seatIndices
      .map((s) => {
        const place = relSeatPlace(s, viewer, players);
        const river = decodeRiver(snap.rivers[s]);
        const rows = [river.slice(0, 6), river.slice(6, 12), river.slice(12)].filter((r) => r.length > 0);
        const lastIdx = snap.lastDiscard && snap.lastDiscard.seat === s ? snap.lastDiscard.index : -1;

        const riverHtml = rows
          .map(
            (row, rIdx) =>
              `<div class="river-row">${row
                .map((tile, cIdx) => {
                  const cls = [
                    tile.called ? 'dim' : '',
                    tile.tsumogiri ? 'tsumogiri' : '',
                    rIdx * 6 + cIdx === lastIdx ? 'latest' : '',
                  ].filter(Boolean).join(' ');
                  return renderQuizTileHtml(tile.pai, 'tb', { side: tile.riichi, cls });
                })
                .join('')}</div>`
          )
          .join('');

        let oppHtml = '';
        if (place !== 0) {
          const backs = Array.from({ length: snap.oppCounts[s] || 0 }, () => renderQuizTileHtml(null, 'tb')).join('');
          const drawnHtml = snap.oppDrawn[s] ? `<span class="opp-drawn">${renderQuizTileHtml(null, 'tb')}</span>` : '';
          const meldsHtml = (snap.melds[s] || []).map((m) => renderQuizMeldHtml(m, 'tb')).join('');
          oppHtml = `<div class="opp-line"><span class="conc">${backs}${drawnHtml}</span><span class="melds">${meldsHtml}</span></div>`;
        }

        const kitaCnt = (snap.kita && snap.kita[s]) || 0;
        const kitaHtml =
          players === 3
            ? `<div class="kita-cell">${Array.from({ length: kitaCnt }, () => renderQuizTileHtml('N', 'tb')).join('')}</div>`
            : '';

        return `<div class="seat-group place-${place}" style="transform:rotate(${SEAT_ROTATIONS[place]}deg)"><div class="river">${riverHtml}</div>${oppHtml}${kitaHtml}</div>`;
      })
      .join('');

    const doras = Array.isArray(snap.doras) ? snap.doras : [];
    const dorasHtml = [0, 1, 2, 3, 4].map((idx) => renderQuizTileHtml(doras[idx] || null, 'cm')).join('');
    const roundTitle = `${TILE_ZH[snap.bakaze] || snap.bakaze}${snap.kyoku}局`;

    const edgesHtml = seatIndices
      .map((s) => {
        const place = relSeatPlace(s, viewer, players);
        const wIdx = seatWindIdx(s, snap.oya, players);
        const score = snap.scores[s] ?? 0;
        const scoreHtml =
          s === viewer
            ? renderQuizScoreHtml(score)
            : `<span class="mev-q-sc-abs">${renderQuizScoreHtml(score)}</span><span class="mev-q-sc-gap">${renderQuizGapHtml(score - (snap.scores[viewer] ?? 0))}</span>`;
        const turnBar = snap.turn === s ? '<div class="edge-turn"></div>' : '';
        const stickHtml = snap.riichi[s] ? '<div class="edge-stick"><i></i></div>' : '';
        return `<div class="edge" style="transform:rotate(${SEAT_ROTATIONS[place]}deg)">${turnBar}<div class="edge-label"><span class="wind${wIdx === 0 ? ' dealer' : ''}">${TILE_ZH[HONOR_ORDER[wIdx]]}</span>${scoreHtml}</div>${stickHtml}</div>`;
      })
      .join('');

    const handTiles = getQuizHandTiles(snap);
    const canDiscardHand = Boolean(q.canDiscard);

    const selfHandHtml = handTiles
      .map((tile, tIdx) => {
        const cls = ['choice', 'mev-q-choice', tile.drawn ? 'drawn' : '', canDiscardHand ? 'is-clickable' : ''];
        const attr = canDiscardHand
          ? ` data-quiz-action="reveal" data-quiz-pick="dahai" data-quiz-idx="${tIdx}" data-quiz-pai="${esc(tile.pai)}" data-quiz-tsumogiri="${tile.drawn ? '1' : '0'}"`
          : '';
        return `<button type="button" class="${cls.filter(Boolean).join(' ')}"${attr}${canDiscardHand ? '' : ' disabled'}>${renderQuizTileHtml(tile.pai, 'hd')}</button>`;
      })
      .join('');

    const selfMeldsHtml = (snap.melds[viewer] || []).map((m) => renderQuizMeldHtml(m, 'tb')).join('');

    const calls = Array.isArray(q.calls) ? q.calls : [];
    let callsOverlayHtml = '';
    if (calls.length) {
      const pads = Array.from({ length: Math.max(0, 5 - calls.length) }, () => '<span></span>').join('');
      const btns = calls
        .map((c) => {
          const attr = ` data-quiz-action="reveal" data-quiz-pick="call" data-quiz-type="${esc(c.typeKey)}" data-quiz-key="${esc(callActionKeyOf(c))}"`;
          const ariaPressed = c.typeKey === 'riichi' ? ' aria-pressed="false"' : '';
          return `<div class="od-call"><button type="button" class="odds mev-q-call-btn"${attr}${ariaPressed}><span>${esc(c.label)}</span></button></div>`;
        })
        .join('');
      callsOverlayHtml = `<div class="board board-overlay"><div class="calls mev-q-calls">${pads}${btns}</div></div>`;
    }

    return `
      <div class="mev-quiz-stage">
        <div class="board">
          ${seatsHtml}
          <div class="center-box mev-q-center" data-quiz-center title="悬停或点击查看点差">
            <div class="center-core">
              <div class="round-name">${esc(roundTitle)}</div>
              <div class="dora-row">${dorasHtml}</div>
              <div class="center-meta">
                <div class="sticks">
                  <span class="stk"><i class="s100"></i>${snap.honba}</span>
                  <span class="stk"><i class="s1000"></i>${snap.kyotaku}</span>
                </div>
                <span class="left">余 ${snap.left}</span>
              </div>
            </div>
            ${edgesHtml}
          </div>
        </div>
        <div class="board board-overlay">
          <div class="self">${selfHandHtml}</div>
          <span class="self-melds melds">${selfMeldsHtml}</span>
        </div>
        ${callsOverlayHtml}
      </div>
    `;
  }

  function ensureQuizCard(root) {
    let card = root.querySelector('.mev-quiz-card');
    if (card) return card;
    root.innerHTML = `
      <div class="mev-quiz-overlay entering" role="dialog" aria-modal="true" aria-label="何切">
        <div class="mev-quiz-card entering" tabindex="-1">
          <div class="mev-quiz-topbar">
            <span class="mev-quiz-title"></span>
            <div class="mev-quiz-top-right">
              <span class="mev-quiz-seg-slot"></span>
              <button type="button" class="mev-close" data-quiz-action="close" title="关闭" aria-label="关闭">${CLOSE_SVG}</button>
            </div>
          </div>
          <div data-quiz-main></div>
          <div class="mev-quiz-footbar"></div>
        </div>
      </div>
    `;
    watchEnteringEnd(root.querySelectorAll('.entering'));
    card = root.querySelector('.mev-quiz-card');
    if (card) {
      try {
        card.focus({ preventScroll: true });
      } catch (_) {
        card.focus();
      }
    }
    return card;
  }

  function renderQuizModal() {
    if (!quizState.open) return;
    const root = ensureRoot('miai-ev-quiz-root', bindQuizDelegation);
    if (!root) return;
    quizRoot = root;

    const card = ensureQuizCard(root);
    const titleEl = card.querySelector('.mev-quiz-title');
    const segSlot = card.querySelector('.mev-quiz-seg-slot');
    const mainEl = card.querySelector('[data-quiz-main]');
    const footEl = card.querySelector('.mev-quiz-footbar');

    const q = quizState.current;
    const counts = getQuizFormatCounts();
    const formatSegHtml =
      !quizState.loading && (counts[4] > 0 || counts[3] > 0)
        ? renderSeg(
            '规则切换',
            [
              { value: '4', label: '四麻', active: quizState.format === 4, disabled: counts[4] === 0 },
              { value: '3', label: '三麻', active: quizState.format === 3, disabled: counts[3] === 0 },
            ],
            'data-quiz-format',
            'mev-quiz-seg'
          )
        : '';

    titleEl.textContent = q ? (q.east ? '东风' : '半庄') : '何切';
    segSlot.innerHTML = formatSegHtml;

    if (quizState.loading) {
      stopQuizStageObserver();
      mainEl.className = 'mev-q-loading';
      mainEl.innerHTML = '<div>正在加载题库…</div>';
      footEl.hidden = false;
      footEl.setAttribute('aria-hidden', 'true');
      footEl.innerHTML = '';
    } else if (q) {
      mainEl.className = 'mev-quiz-stage-wrap';
      mainEl.innerHTML = renderQuizBoardHtml(q);
      footEl.hidden = false;
      footEl.removeAttribute('aria-hidden');
      if (quizState.revealed) applyQuizRevealToDom(root, q);
      else footEl.innerHTML = renderQuizFootHtml(q);
      observeQuizStage(mainEl);
      if (!updateQuizStageScale()) requestAnimationFrame(updateQuizStageScale);
    } else {
      stopQuizStageObserver();
      mainEl.className = 'mev-q-empty';
      mainEl.innerHTML = '<div>暂无题目，打开复盘页后会自动收录。</div>';
      footEl.hidden = true;
      footEl.removeAttribute('aria-hidden');
      footEl.innerHTML = '';
    }
  }

  function bindQuizDelegation(root) {
    if (!root || root.__miaiQuizDelegated) return;
    root.__miaiQuizDelegated = true;

    root.addEventListener('keydown', (e) => {
      if (quizState.open && !e.ctrlKey && !e.metaKey && !e.altKey) e.stopPropagation();
    });

    root.addEventListener('click', (e) => {
      const target = eventTargetEl(e);
      if (!target) return;

      if (target.classList.contains('mev-quiz-overlay')) return closeQuizModal();

      const centerEl = target.closest('[data-quiz-center]');
      if (centerEl) return centerEl.classList.toggle('show-gap');

      const fmtEl = target.closest('[data-quiz-format]');
      if (fmtEl && !fmtEl.disabled) {
        const nextFmt = normFormat(fmtEl.getAttribute('data-quiz-format'));
        if (nextFmt !== quizState.format) {
          quizState.format = nextFmt;
          quizState.recentKeys = [];
          advanceQuiz();
        }
        return;
      }

      const actEl = target.closest('[data-quiz-action]');
      const act = actEl ? actEl.getAttribute('data-quiz-action') : null;
      if (act === 'close') return closeQuizModal();
      if (act === 'reveal') {
        if (actEl.disabled) return;
        const kind = actEl.getAttribute('data-quiz-pick');
        if (kind === 'dahai') {
          return revealQuizAnswer({
            kind: quizState.riichiPending ? 'reach' : 'dahai',
            idx: Number(actEl.getAttribute('data-quiz-idx')),
            pai: actEl.getAttribute('data-quiz-pai') || '',
            tsumogiri: actEl.getAttribute('data-quiz-tsumogiri') === '1',
          });
        }
        if (kind === 'call') {
          const typeKey = actEl.getAttribute('data-quiz-type') || '';
          if (typeKey === 'riichi' && quizState.current && quizState.current.canDiscard) {
            quizState.riichiPending = !quizState.riichiPending;
            actEl.classList.toggle('is-riichi-pending', quizState.riichiPending);
            actEl.setAttribute('aria-pressed', String(quizState.riichiPending));
            return;
          }
          quizState.riichiPending = false;
          return revealQuizAnswer({ kind: 'call', typeKey, actionKey: actEl.getAttribute('data-quiz-key') || '' });
        }
        return;
      }
      if (act === 'review') {
        return openQuizReview(actEl.getAttribute('data-review-id'), Number(actEl.getAttribute('data-review-step')));
      }
      if (act === 'next') {
        advanceQuiz();
      }
    });
  }

  // ========== 7. SPA 路由监听与零刷新跳转 ==========
  function handleRouteChange() {
    const routeKey = getRouteKey();
    if (routeKey === state.routeKey) return;
    flushPendingQuizCaptures();
    const nextRid = getRouteReviewId();
    for (const id of pendingQuizEntries.keys()) {
      if (id !== nextRid) pendingQuizEntries.delete(id);
    }
    if (!pendingQuizEntries.size) stopQuizCaptureWatch();
    if (quizState.open) closeQuizModal();
    const prevKey = state.routeKey;
    if (routeFallbackTimer !== null) {
      clearTimeout(routeFallbackTimer);
      routeFallbackTimer = null;
    }
    state.routeKey = routeKey;
    state.historyPlayer = null;
    state.historyFormat = null;
    state.historyProfile = null;
    state.historyLimit = HISTORY_PAGE_SIZE;

    const rid = getRouteReviewId();
    if (rid) {
      state.selectedReviewId = rid;
      if (prevKey === 'home') {
        state.panelOpen = false;
        state.activeTab = 'current';
      }
      if (!reviewCache.has(rid)) {
        routeFallbackTimer = setTimeout(() => {
          routeFallbackTimer = null;
          if (getRouteReviewId() !== rid) return;
          syncPageModelsToCache();
          if (getActiveEntry(rid)) renderUI();
          else ensureReviewLoaded(rid);
        }, 700);
      }
    } else {
      state.selectedReviewId = null;
      state.panelOpen = false;
    }
    renderUI();
  }

  function hookHistory() {
    for (const method of ['pushState', 'replaceState']) {
      const orig = pageWin.history[method];
      if (!orig || orig.__miaiEvHooked) continue;
      const wrapped = function () {
        const ret = orig.apply(this, arguments);
        handleRouteChange();
        return ret;
      };
      wrapped.__miaiEvHooked = true;
      pageWin.history[method] = wrapped;
    }
    pageWin.addEventListener('popstate', handleRouteChange);
  }

  function toCurrentFiber(fiber) {
    if (!fiber) return null;
    let top = fiber;
    while (top.return) top = top.return;
    const rootCurrent = top.stateNode && top.stateNode.current;
    if (rootCurrent && rootCurrent !== top && fiber.alternate) return fiber.alternate;
    return fiber;
  }

  function findReviewFiber() {
    try {
      const doc = pageWin.document || document;
      const roomEl = doc.querySelector('.rr-room.review') || doc.querySelector('.rr-room');
      const fiberKey = roomEl && Object.keys(roomEl).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (!fiberKey) return null;
      for (let f = roomEl[fiberKey], d = 0; d < 30 && f; d += 1, f = f.return) {
        const p = f.memoizedProps;
        if (p && typeof p.onStep === 'function' && 'initialStep' in p && 'models' in p) {
          return toCurrentFiber(f);
        }
      }
    } catch (_) {}
    return null;
  }

  function getRoomReviewContext(wxFiber) {
    const fiber = wxFiber || findReviewFiber();
    if (!fiber) return null;
    let read = null;
    for (let hook = fiber.memoizedState; hook; hook = hook.next) {
      const ms = hook.memoizedState;
      const val = Array.isArray(ms) ? ms[0] : ms;
      if (
        val &&
        typeof val === 'object' &&
        val.review &&
        val.view &&
        Array.isArray(val.view.steps) &&
        Array.isArray(val.view.stepAt) &&
        val.byStep &&
        typeof val.byStep.get === 'function'
      ) {
        read = val;
        break;
      }
    }
    if (!read) return null;
    const models = getFiberModels(fiber);
    const ids = new Set();
    if (models && models.current && models.current.id) ids.add(models.current.id);
    for (const c of getFiberChoices(fiber) || []) {
      if (c && c.id) ids.add(c.id);
    }
    return { read, view: read.view, gameKey: computeGameKey(read.review), ids };
  }

  function resolveModelSwitch(wxFiber, targetEntry) {
    const models = getFiberModels(wxFiber);
    if (!models || !targetEntry) return { status: 'noop' };

    const targetId = targetEntry.id || null;
    const targetName = (targetEntry.review && targetEntry.review.bot_name) || null;
    const choices = getFiberChoices(wxFiber) || [];
    const matched =
      (targetId && choices.find((c) => c && c.state === 'ready' && c.id === targetId)) ||
      (targetName && choices.find((c) => c && c.state === 'ready' && c.name === targetName)) ||
      null;

    if (!matched) {
      return targetId && targetId !== getRouteReviewId() ? { status: 'missing' } : { status: 'noop' };
    }
    if (typeof models.choose === 'function') {
      return { status: 'switch', choose: models.choose, number: matched.number };
    }
    return { status: 'noop' };
  }

  function tryZeroRefreshJump(targetStep, targetEntry) {
    try {
      const wxFiber = findReviewFiber();
      if (!wxFiber) return 'failed';

      const modelSwitch = resolveModelSwitch(wxFiber, targetEntry);
      if (modelSwitch.status === 'missing') return 'navigate';

      const ctx = targetEntry ? getEventContext(targetEntry) : null;
      const totalSteps =
        (ctx && ctx.totalSteps) ||
        (targetEntry && targetEntry.review && targetEntry.review.events ? targetEntry.review.events.length + 10 : 0);
      const clampedStep = totalSteps > 0 ? Math.min(Math.max(0, Math.round(targetStep)), totalSteps - 1) : Math.max(0, Math.round(targetStep));
      const urlAt = new URLSearchParams(getPageLocation().search).get('at');
      const rawCurAt = urlAt !== null && /^\d+$/.test(urlAt) ? Number(urlAt) : null;
      const curAt = rawCurAt !== null && totalSteps > 0 ? Math.min(rawCurAt, totalSteps - 1) : rawCurAt;
      const choices = getFiberChoices(wxFiber);
      const modelCount = choices ? choices.length : 5;

      const commit = (dispatch) => {
        if (modelSwitch.status === 'switch') {
          try {
            modelSwitch.choose(modelSwitch.number);
          } catch (_) {}
        }
        dispatch(clampedStep);
        try {
          wxFiber.memoizedProps.onStep(clampedStep);
        } catch (_) {}
        return 'jumped';
      };

      let fallbackDispatch = null;
      for (let hook = wxFiber.memoizedState; hook; hook = hook.next) {
        const dispatch = hook.queue && typeof hook.queue.dispatch === 'function' ? hook.queue.dispatch : null;
        if (!dispatch || !Number.isInteger(hook.memoizedState)) continue;
        if (curAt !== null && hook.memoizedState === curAt && (!fallbackDispatch || curAt > modelCount)) return commit(dispatch);
        if (!fallbackDispatch && hook.memoizedState >= 0 && (!totalSteps || hook.memoizedState <= totalSteps)) fallbackDispatch = dispatch;
      }
      if (fallbackDispatch) return commit(fallbackDispatch);
    } catch (_) {}
    return 'failed';
  }

  // ========== 8. 定位与拖拽 ==========
  function clampViewportPos(x, y, w, h, pad = 8) {
    const vw = pageWin.innerWidth || window.innerWidth;
    const vh = pageWin.innerHeight || window.innerHeight;
    return {
      x: Math.min(Math.max(pad, Math.round(x)), Math.max(pad, vw - w - pad)),
      y: Math.min(Math.max(pad, Math.round(y)), Math.max(pad, vh - h - pad)),
    };
  }

  function applyFixedPos(el, pos) {
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  }

  function applyFabPosition(fab) {
    if (!fab || !state.fabPos) return;
    const rect = fab.getBoundingClientRect();
    applyFixedPos(fab, clampViewportPos(state.fabPos.x, state.fabPos.y, fab.offsetWidth || rect.width || 48, fab.offsetHeight || rect.height || 38));
  }

  function startPointerDrag({ el, handleEl, event, threshold, defaultW, defaultH, onEnd }) {
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const rect = el.getBoundingClientRect();
    const originX = Number.isFinite(el.offsetLeft) ? el.offsetLeft : rect.left;
    const originY = Number.isFinite(el.offsetTop) ? el.offsetTop : rect.top;
    const w = el.offsetWidth || rect.width || defaultW;
    const h = el.offsetHeight || rect.height || defaultH;
    let dragged = false;
    let latestPos = null;

    try {
      handleEl.setPointerCapture(pointerId);
    } catch (_) {}

    const onMove = (ev) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragged && Math.hypot(dx, dy) >= threshold) {
        dragged = true;
        el.classList.add('dragging');
      }
      if (dragged) {
        latestPos = clampViewportPos(originX + dx, originY + dy, w, h);
        applyFixedPos(el, latestPos);
      }
    };

    const cleanup = () => {
      try {
        handleEl.releasePointerCapture(pointerId);
      } catch (_) {}
      pageWin.removeEventListener('pointermove', onMove);
      pageWin.removeEventListener('pointerup', finish);
      pageWin.removeEventListener('pointercancel', finish);
      pageWin.removeEventListener('blur', cleanup);
      el.classList.remove('dragging');
      if (dragged && latestPos) onEnd(latestPos);
    };

    const finish = (ev) => {
      if (ev.pointerId === pointerId) cleanup();
    };

    pageWin.addEventListener('pointermove', onMove);
    pageWin.addEventListener('pointerup', finish);
    pageWin.addEventListener('pointercancel', finish);
    pageWin.addEventListener('blur', cleanup);
  }

  function bindFabInteractions(fab, onClick) {
    if (!fab) return;
    applyFabPosition(fab);
    fab.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      startPointerDrag({
        el: fab,
        handleEl: fab,
        event: e,
        threshold: 6,
        defaultW: 48,
        defaultH: 38,
        onEnd: (pos) => {
          state.suppressFabClickUntil = Date.now() + 260;
          state.fabPos = pos;
          writeJSON(KEYS.fabPos, pos);
        },
      });
    });
    fab.addEventListener('click', (e) => {
      if (Date.now() < state.suppressFabClickUntil) {
        state.suppressFabClickUntil = 0;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      onClick();
    });
  }

  function positionPanel(panelEl, animateOpen) {
    if (!panelEl) return;
    const vw = pageWin.innerWidth || window.innerWidth;
    const vh = pageWin.innerHeight || window.innerHeight;
    if (vw > 520) {
      if (state.panelPos) {
        const pr = panelEl.getBoundingClientRect();
        const w = panelEl.offsetWidth || (pr && pr.width) || 420;
        const h = panelEl.offsetHeight || (pr && pr.height) || 480;
        applyFixedPos(panelEl, clampViewportPos(state.panelPos.x, state.panelPos.y, w, h));
      } else if (state.lastFabCenter) {
        const leftSide = state.lastFabCenter.cx < vw / 2;
        const topSide = state.lastFabCenter.cy < vh / 2;
        panelEl.style.left = leftSide ? '12px' : 'auto';
        panelEl.style.right = leftSide ? 'auto' : '12px';
        panelEl.style.top = topSide ? '12px' : 'auto';
        panelEl.style.bottom = topSide ? 'auto' : '12px';
      } else {
        panelEl.style.left = panelEl.style.right = panelEl.style.top = panelEl.style.bottom = '';
      }
    } else {
      panelEl.style.left = panelEl.style.right = panelEl.style.top = panelEl.style.bottom = '';
    }
    if (animateOpen && state.lastFabCenter) {
      const pr = panelEl.getBoundingClientRect();
      if (pr && (pr.width || pr.height)) {
        const ox = Math.min(Math.max(0, state.lastFabCenter.cx - pr.left), pr.width);
        const oy = Math.min(Math.max(0, state.lastFabCenter.cy - pr.top), pr.height);
        panelEl.style.transformOrigin = `${Math.round(ox)}px ${Math.round(oy)}px`;
      }
    }
  }

  // ========== 9. UI 样式 ==========
  function injectStyles() {
    if (document.getElementById('miai-ev-style')) return;
    const style = document.createElement('style');
    style.id = 'miai-ev-style';
    style.textContent = `
      #miai-ev-root, #miai-ev-root *, #miai-ev-quiz-root, #miai-ev-quiz-root * { box-sizing: border-box; }
      #miai-ev-root, #miai-ev-quiz-root {
        --mev-text: var(--text, #221c16);
        --mev-sub: var(--text-secondary, #656d76);
        --mev-border: var(--border, rgba(128,128,128,0.22));
        --mev-border-s: var(--border-strong, rgba(128,128,128,0.34));
        --mev-panel: var(--bg-panel, #ffffff);
        --mev-accent: var(--button, var(--link, #32415c));
        --mev-accent-text: var(--text-inverse, var(--mev-panel, #ffffff));
        --mev-link: var(--link, #2f6feb);
        --mev-good: var(--good, #1a7f37);
        --mev-bad: var(--bad, #cf222e);
        --mev-warn: var(--warn, #d97706);
        --mev-hover: var(--hover-wash, rgba(128,128,128,0.14));
        font-family: var(--font-body, system-ui, -apple-system, sans-serif);
        color: var(--mev-text);
      }
      #miai-ev-root { --mev-page: var(--bg-page, rgba(128,128,128,0.06)); position: fixed; inset: 0; pointer-events: none; z-index: 9999; font-size: 13px; line-height: 1.45; }
      #miai-ev-quiz-root { --mev-page: var(--bg-page, #f4f1ea); }
      .mev-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.32); pointer-events: auto; touch-action: none; z-index: 9998; }
      .mev-backdrop.entering, .mev-quiz-overlay.entering { animation: mev-fade-in 0.16s ease-out both; }
      .mev-fab {
        position: fixed; right: 14px; bottom: 14px; z-index: 10000; pointer-events: auto;
        width: 48px; height: 38px; padding: 0; border-radius: 999px;
        display: inline-flex; align-items: center; justify-content: center;
        border: 1px solid rgba(130,118,102,0.34);
        border-color: color-mix(in srgb, var(--border-strong, #bdb3a3) 82%, transparent);
        background: rgba(255,255,255,0.88);
        background: color-mix(in srgb, var(--mev-panel) 88%, transparent);
        backdrop-filter: blur(12px) saturate(1.2); -webkit-backdrop-filter: blur(12px) saturate(1.2);
        color: var(--mev-accent); cursor: grab; touch-action: none;
        user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
        box-shadow: inset 0 1px 0 rgba(255,255,255,0.78), 0 1px 2px rgba(28,22,16,0.10), 0 5px 14px rgba(28,22,16,0.14);
        transition: background-color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease, transform 0.12s ease;
      }
      :root[data-theme="night"] .mev-fab {
        box-shadow: inset 0 1px 0 rgba(255,255,255,0.10), 0 2px 4px rgba(0,0,0,0.32), 0 6px 16px rgba(0,0,0,0.42);
      }
      .mev-fab.idle { color: var(--mev-sub); }
      .mev-fab-icon { display: block; flex-shrink: 0; }
      .mev-fab.ready .mev-bar.b1 { opacity: 0.48; }
      .mev-fab.ready .mev-bar.b2 { opacity: 1; }
      .mev-fab.ready .mev-bar.b3 { opacity: 0.74; }
      .mev-fab.idle .mev-bar.b1 { opacity: 0.42; }
      .mev-fab.idle .mev-bar.b2 { opacity: 0.85; }
      .mev-fab.idle .mev-bar.b3 { opacity: 0.62; }
      .mev-fab:active:not(.dragging) { transform: scale(0.93); }
      .mev-fab.loading .mev-bar { animation: mev-bar-wave 1.05s ease-in-out infinite; }
      .mev-fab.loading .mev-bar.b2 { animation-delay: 0.16s; }
      .mev-fab.loading .mev-bar.b3 { animation-delay: 0.32s; }
      .mev-fab.dragging {
        cursor: grabbing; transform: scale(1.06);
        box-shadow: inset 0 1px 0 rgba(255,255,255,0.86), 0 4px 10px rgba(28,22,16,0.14), 0 12px 26px rgba(28,22,16,0.22);
      }
      :root[data-theme="night"] .mev-fab.dragging {
        box-shadow: inset 0 1px 0 rgba(255,255,255,0.14), 0 4px 10px rgba(0,0,0,0.40), 0 12px 28px rgba(0,0,0,0.56);
      }
      @keyframes mev-bar-wave { 0%, 100% { opacity: 0.28; } 50% { opacity: 1; } }
      @keyframes mev-fade-in { from { opacity: 0; } to { opacity: 1; } }
      @keyframes mev-panel-open { from { opacity: 0; transform: scale(0.88); } to { opacity: 1; transform: scale(1); } }
      @keyframes mev-dd-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }
      @keyframes mev-dd-in-up { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }

      .mev-panel, .mev-quiz-card {
        display: flex; flex-direction: column; border-radius: 14px; overflow: hidden;
        border: 1px solid var(--mev-border-s); background: var(--mev-panel);
        box-shadow: var(--shadow-hover, 0 12px 32px rgba(0,0,0,0.28));
      }
      .mev-panel {
        position: fixed; right: 12px; bottom: 12px; z-index: 10001; pointer-events: auto;
        width: 420px; max-width: calc(100vw - 24px); max-height: min(84vh, 720px);
      }
      .mev-panel.entering, .mev-quiz-card.entering { animation: mev-panel-open 0.17s cubic-bezier(0.2, 0.88, 0.3, 1) both; }
      .mev-panel.dragging { box-shadow: 0 18px 42px rgba(0,0,0,0.34); }
      .mev-head, .mev-quiz-topbar {
        display: flex; justify-content: space-between; align-items: center; flex-shrink: 0;
        min-height: 46px; padding: 9px 14px 8px;
        border-bottom: 1px solid var(--border, rgba(128,128,128,0.16));
      }
      .mev-head { gap: 8px; }
      .mev-title, .mev-model-tag, .mev-select-label, .mev-dd-text, .mev-item-act, .mev-seg-btn {
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .mev-title { font-weight: 700; font-size: 14px; min-width: 0; }
      .mev-head-right { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }

      .mev-select {
        display: inline-flex; align-items: center; gap: 4px; max-width: 150px; padding: 4px 6px;
        border: none; border-radius: 7px; background: transparent; color: var(--mev-sub);
        font-family: inherit; font-size: 12.5px; font-weight: 500; line-height: 1.3; cursor: pointer;
        transition: color 0.14s ease, background-color 0.14s ease; -webkit-tap-highlight-color: transparent;
      }
      .mev-select[aria-expanded="true"] { background: var(--mev-page); color: var(--mev-text); }
      .mev-select.mev-player-select { max-width: 190px; min-width: 0; margin-left: -6px; color: var(--mev-text); font-size: 14px; font-weight: 700; line-height: 1.45; }
      .mev-model-tag {
        display: inline-flex; align-items: center; max-width: 140px; padding: 3px 8px; border-radius: 6px;
        background: var(--mev-page); color: var(--mev-text); font-size: 11.5px; font-weight: 600; line-height: 1.3;
      }
      button.mev-model-tag {
        border: none; font-family: inherit; cursor: pointer; white-space: nowrap;
        transition: background-color 0.14s ease; -webkit-tap-highlight-color: transparent;
      }
      .mev-select.mev-model-select { padding: 3px 6px 3px 8px; border-radius: 6px; background: var(--mev-page); color: var(--mev-text); font-size: 11.5px; font-weight: 600; }
      .mev-select.mev-model-select[aria-expanded="true"] { background: var(--mev-hover); }
      .mev-select.mev-nav-select { margin-right: -6px; }
      .mev-select.mev-nav-select.is-filtered { color: var(--mev-text); font-weight: 600; }
      .mev-select-label { min-width: 0; }
      .mev-select-arrow { flex-shrink: 0; color: var(--mev-sub); opacity: 0.72; display: inline-flex; align-items: center; transition: transform 0.14s ease, opacity 0.14s ease; }
      .mev-select:hover .mev-select-arrow, .mev-select[aria-expanded="true"] .mev-select-arrow { opacity: 1; }
      .mev-select[aria-expanded="true"] .mev-select-arrow { transform: rotate(180deg); }

      .mev-dd-menu, .mev-body { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; -ms-overflow-style: none; }
      .mev-dd-menu::-webkit-scrollbar, .mev-body::-webkit-scrollbar { display: none; }
      .mev-dd-menu {
        position: fixed; z-index: 10003; pointer-events: auto;
        min-width: 112px; max-width: min(240px, calc(100vw - 24px)); max-height: min(260px, 46vh);
        padding: 4px; border-radius: 10px; border: 1px solid var(--mev-border-s); background: var(--mev-panel);
        box-shadow: 0 8px 24px rgba(24,19,14,0.16), 0 2px 6px rgba(24,19,14,0.08);
        animation: mev-dd-in 0.12s ease-out both;
      }
      .mev-dd-menu.upward { animation: mev-dd-in-up 0.12s ease-out both; }
      :root[data-theme="night"] .mev-dd-menu { box-shadow: 0 10px 28px rgba(0,0,0,0.48), 0 2px 8px rgba(0,0,0,0.32); }
      .mev-dd-opt {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%;
        border: none; border-radius: 6px; background: transparent; color: var(--mev-text);
        padding: 6px 8px 6px 10px; font-family: inherit; font-size: 12.5px; font-weight: 500;
        line-height: 1.35; text-align: left; cursor: pointer; transition: background-color 0.1s ease;
        -webkit-tap-highlight-color: transparent;
      }
      .mev-dd-opt.selected { background: rgba(50,65,92,0.09); background: color-mix(in srgb, var(--button, #32415c) 12%, transparent); font-weight: 600; }
      :root[data-theme="night"] .mev-dd-opt.selected { background: rgba(152,171,210,0.16); background: color-mix(in srgb, var(--button, #98abd2) 16%, transparent); }
      .mev-dd-text { min-width: 0; }
      .mev-dd-check { flex-shrink: 0; width: 14px; display: inline-flex; align-items: center; justify-content: center; color: var(--mev-accent); }

      .mev-select:focus, .mev-dd-opt:focus, .mev-seg-btn:focus, .mev-close:focus, button.mev-model-tag:focus, .mev-quiz-card:focus, .mev-q-btn:focus, .mev-q-call-btn:focus, .mev-q-choice:focus { outline: none; }
      .mev-select:focus-visible, .mev-close:focus-visible, button.mev-model-tag:focus-visible, .mev-q-btn:focus-visible, .mev-q-call-btn:focus-visible, .mev-q-choice:focus-visible .t { outline: 2px solid var(--mev-accent); outline-offset: 1px; }
      .mev-dd-opt:focus-visible, .mev-seg-btn:focus-visible { outline: 2px solid var(--mev-accent); outline-offset: -2px; }

      .mev-sub { font-size: 11px; color: var(--mev-sub); margin-top: 1px; }
      .mev-close {
        border: none; background: transparent; color: var(--mev-sub); cursor: pointer;
        font-size: 16px; line-height: 1; min-width: 28px; min-height: 28px; margin-right: -4px; padding: 4px;
        display: inline-flex; align-items: center; justify-content: center; border-radius: 6px;
        transition: background-color 0.14s ease, color 0.14s ease; -webkit-tap-highlight-color: transparent;
      }
      .mev-nav-bar { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 0 14px; border-bottom: 1px solid var(--mev-border); flex-shrink: 0; }
      .mev-primary-tabs { display: inline-flex; align-items: stretch; gap: 16px; min-width: 0; }
      .mev-primary-tab {
        position: relative; border: none; background: transparent; padding: 10px 2px 9px;
        color: var(--mev-sub); font-family: inherit; font-size: 13px; font-weight: 500; line-height: 1.25;
        cursor: pointer; white-space: nowrap; transition: color 0.14s ease; -webkit-tap-highlight-color: transparent;
      }
      .mev-primary-tab.active { color: var(--text, #1c1917); font-weight: 700; }
      .mev-primary-tab.static { cursor: default; }
      .mev-primary-tab.active::after {
        content: ''; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px;
        border-radius: 2px 2px 0 0; background: var(--mev-accent);
      }
      .mev-body { padding: 12px 14px 14px; -webkit-overflow-scrolling: touch; }

      .mev-seg {
        display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr);
        gap: 3px; padding: 3px; margin-bottom: 10px; border-radius: 9px;
        border: 1px solid var(--mev-border); background: var(--mev-page);
      }
      .mev-seg-btn {
        min-width: 0; border: none; border-radius: 6px; padding: 5px 4px; background: transparent;
        color: var(--mev-sub); font-family: inherit; font-size: 12px; font-weight: 500; line-height: 1.25;
        font-variant-numeric: tabular-nums; text-align: center; cursor: pointer;
        transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
        -webkit-tap-highlight-color: transparent;
      }
      .mev-seg-btn.active { background: var(--mev-panel); color: var(--text, #1c1917); font-weight: 700; box-shadow: 0 1px 3px rgba(24,19,14,0.10); }
      .mev-seg-btn:disabled { opacity: 0.42; cursor: default; }
      :root[data-theme="night"] .mev-seg-btn.active { box-shadow: 0 1px 4px rgba(0,0,0,0.36); }

      .mev-date-row { display: flex; align-items: center; gap: 6px; margin-bottom: 10px; }
      .mev-date-input {
        flex: 1; min-width: 0; padding: 4px 7px; border-radius: 7px;
        border: 1px solid var(--mev-border-s); background: var(--mev-page); color: var(--mev-text);
        font-family: inherit; font-size: 12px; font-variant-numeric: tabular-nums;
      }
      :root[data-theme="night"] .mev-date-input { color-scheme: dark; }
      .mev-date-sep { color: var(--mev-sub); font-size: 12px; flex-shrink: 0; }
      .mev-idx {
        display: inline-block; min-width: 18px; padding: 0 4px; border-radius: 4px;
        background: var(--mev-panel); border: 1px solid var(--mev-border); color: var(--mev-sub);
        font-size: 10.5px; font-weight: 600; text-align: center; font-variant-numeric: tabular-nums;
      }
      .mev-meta-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 11.5px; color: var(--mev-sub); }
      .mev-hero { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; margin-bottom: 10px; }
      .mev-card { padding: 8px 9px; border-radius: 9px; border: 1px solid var(--mev-border); background: var(--mev-page); }
      .mev-card-label { font-size: 11px; color: var(--mev-sub); }
      .mev-card-val { font-size: 16px; font-weight: 700; font-variant-numeric: tabular-nums; margin-top: 2px; }
      .mev-card-note { font-size: 10.5px; color: var(--mev-sub); margin-top: 2px; }
      .mev-tiers { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 5px; margin-bottom: 10px; }
      .mev-tier {
        padding: 6px 4px; border-radius: 8px; border: 1px solid var(--mev-border);
        background: var(--mev-page); text-align: center; font-variant-numeric: tabular-nums;
      }
      .mev-tier-name, .mev-tier-pt { font-size: 10px; color: var(--mev-sub); }
      .mev-tier-num { font-size: 14px; font-weight: 700; margin-top: 1px; }
      .mev-tier.t-critical, .mev-tier.t-blunder { border-color: rgba(207,34,46,0.38); border-color: color-mix(in srgb, var(--mev-bad) 42%, transparent); }
      .mev-tier.t-critical .mev-tier-num, .mev-tier.t-blunder .mev-tier-num, .mev-neg { color: var(--mev-bad); }
      .mev-tier.t-mistake .mev-tier-num, .mev-warn { color: var(--mev-warn); }

      .mev-section-row { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin: 10px 0 6px; }
      .mev-section-left { display: inline-flex; align-items: baseline; gap: 6px; min-width: 0; }
      .mev-section-title { font-size: 12px; font-weight: 700; color: var(--mev-sub); }
      .mev-actions { display: inline-flex; align-items: center; gap: 8px; }
      .mev-link-btn { border: none; background: transparent; color: var(--mev-link); font-size: 11.5px; cursor: pointer; padding: 2px 4px; }
      .mev-list { display: flex; flex-direction: column; gap: 6px; }
      .mev-item {
        display: flex; justify-content: space-between; align-items: center; gap: 8px;
        padding: 7px 9px; border-radius: 8px; border: 1px solid var(--mev-border); background: var(--mev-page);
        text-decoration: none; color: inherit; transition: border-color 0.12s ease, opacity 0.12s ease;
      }
      .mev-item:hover { border-color: var(--mev-link); }
      .mev-item.is-last {
        border-color: rgba(50,65,92,0.42);
        border-color: color-mix(in srgb, var(--mev-accent) 46%, var(--mev-border));
        background: rgba(50,65,92,0.06);
        background: color-mix(in srgb, var(--mev-accent) 9%, var(--mev-page));
        box-shadow: inset 3px 0 0 var(--mev-accent);
      }
      :root[data-theme="night"] .mev-item.is-last {
        background: rgba(152,171,210,0.12);
        background: color-mix(in srgb, var(--mev-accent) 13%, var(--mev-page));
      }
      .mev-item.is-last .mev-idx {
        background: var(--mev-accent);
        border-color: var(--mev-accent);
        color: var(--mev-accent-text);
      }
      .mev-item.is-visited { opacity: 0.72; }
      .mev-item.is-visited:hover { opacity: 1; }
      .mev-item-main { min-width: 0; flex: 1; }
      .mev-item-top { display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--mev-sub); }
      .mev-item-act { font-size: 12.5px; margin-top: 2px; }
      .mev-item-right { text-align: right; flex-shrink: 0; font-variant-numeric: tabular-nums; }
      .mev-loss-val { font-weight: 700; font-size: 13px; }
      .mev-loss-sub { font-size: 10.5px; color: var(--mev-sub); }
      .mev-tag { display: inline-block; padding: 0 5px; border-radius: 4px; font-size: 10px; font-weight: 600; }
      .mev-tag.critical { background: rgba(207,34,46,0.18); background: color-mix(in srgb, var(--mev-bad) 20%, transparent); color: var(--mev-bad); }
      .mev-tag.blunder { background: rgba(207,34,46,0.11); background: color-mix(in srgb, var(--mev-bad) 12%, transparent); color: var(--mev-bad); }
      .mev-tag.mistake { background: rgba(217,119,6,0.14); background: color-mix(in srgb, var(--mev-warn) 15%, transparent); color: var(--warn, #b45309); }
      .mev-tag.inaccuracy { background: rgba(128,128,128,0.14); color: var(--mev-sub); }
      .mev-tag.last { background: rgba(50,65,92,0.13); background: color-mix(in srgb, var(--mev-accent) 16%, transparent); color: var(--mev-accent); }
      .mev-tag.visited { background: transparent; border: 1px solid var(--mev-border); color: var(--mev-sub); font-weight: 500; }
      .mev-extra-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin-top: 6px; }
      .mev-foot { margin-top: 10px; font-size: 11px; color: var(--mev-sub); }
      .mev-more-btn {
        display: block; width: 100%; margin-top: 8px; padding: 7px 10px; border-radius: 8px;
        border: 1px solid var(--mev-border); background: var(--mev-page); color: var(--mev-sub);
        font-family: inherit; font-size: 12px; cursor: pointer;
      }
      .mev-del {
        border: none; background: transparent; color: var(--mev-sub); cursor: pointer; font-size: 12px;
        min-width: 26px; min-height: 26px; padding: 2px; border-radius: 6px;
        display: inline-flex; align-items: center; justify-content: center;
      }
      .mev-del:hover { color: var(--mev-bad); }

      .mev-quiz-overlay {
        position: fixed; inset: 0; z-index: 10010; padding: 16px;
        display: flex; align-items: center; justify-content: center;
        background: rgba(0,0,0,0.34); touch-action: manipulation;
      }
      .mev-quiz-card {
        width: min(780px, 100%); max-height: min(820px, 100%);
      }
      :root[data-theme="night"] .mev-quiz-card { box-shadow: 0 14px 36px rgba(0,0,0,0.50), 0 2px 8px rgba(0,0,0,0.30); }
      .mev-quiz-topbar, .mev-quiz-footbar { gap: 10px; background: var(--mev-panel); }
      .mev-quiz-footbar {
        flex-shrink: 0; display: flex; align-items: center; justify-content: space-between;
        min-height: 50px; padding: 9px 14px; border-top: 1px solid var(--border, rgba(128,128,128,0.16));
      }
      .mev-quiz-footbar[hidden] { display: none; }
      .mev-quiz-top-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
      .mev-quiz-seg-slot { display: contents; }
      .mev-seg.mev-quiz-seg { margin-bottom: 0; width: 104px; flex-shrink: 0; }
      .mev-quiz-title { font-size: 14px; font-weight: 700; line-height: 1.25; white-space: nowrap; }

      .mev-quiz-stage-wrap, .mev-q-loading {
        position: relative; width: 100%; aspect-ratio: 638 / 645;
        flex: 0 1 auto; min-height: 0; background: var(--mev-page);
      }
      .mev-quiz-stage-wrap { overflow: hidden; user-select: none; -webkit-user-select: none; }
      .mev-quiz-stage {
        position: absolute; left: 50%; top: 50%; width: 638px; height: 645px;
        transform-origin: center center; transform: translate(-50%, -50%);
        --u: 1px; --frame: 2px; --cx: 316px; --cy: 280px; --own: 579px;
        --call-top: 479px; --call-right: 50px; --call-width: 100px; --call-height: 40px; --call-gap: 8px; --call-row-gap: 8px;
        --type-body-size: 15px; --type-strong-size: 15px; --type-tag-size: 13px; --type-tag-weight: 600;
        --type-small-size: 12px; --type-small-strong-size: 12px; --type-small-strong-weight: 600;
        --type-heading-size: 18px; --type-heading-weight: 700;
        --glyph-score-hundreds-size: 11px; --glyph-score-hundreds-weight: 500;
      }
      .mev-quiz-stage .board {
        left: 3px; top: 0; width: 632px; height: 643px;
        --river-x: 78px; --river-y: 83px; --river-row: 35px;
        --meld-gap: 6px; --drawn-gap: 6px; --box: 157px; --box-y: 79px;
      }
      .mev-quiz-stage .t.tb { --w: 27px; --h: 35px; }
      .mev-quiz-stage .t.hd { --w: 42px; --h: 56px; }
      .mev-quiz-stage .t.cm { --w: 22px; --h: 29px; }
      .mev-quiz-stage .t.side { width: var(--h); height: var(--w); }
      .mev-quiz-stage .opp-line, .mev-quiz-stage .place-3 > .opp-line { left: 94px; }
      .mev-quiz-stage .opp-line { top: 558px; width: 498px; }
      .mev-quiz-stage .place-2 > .opp-line { top: 519px; }
      .mev-quiz-stage .self { left: 23px; }
      .mev-quiz-stage .self-melds { right: 23px; }
      .mev-quiz-stage .kita-cell {
        left: auto; top: var(--call-top); right: calc(var(--call-right) + var(--call-width) + var(--call-gap));
        width: 105px; height: var(--call-height); flex-wrap: nowrap;
      }
      .mev-quiz-stage .place-0 > .kita-cell {
        left: 414px; right: auto; top: 418px; width: 120px; height: 35px;
        flex-direction: row; justify-content: flex-start;
      }
      .mev-quiz-stage .mev-q-center { cursor: pointer; }
      .mev-quiz-stage .mev-q-sc-gap, .mev-quiz-stage .mev-q-center.show-gap .mev-q-sc-abs { display: none; }
      .mev-quiz-stage .mev-q-center.show-gap .mev-q-sc-gap { display: inline; }
      @media (hover: hover) {
        .mev-quiz-stage .mev-q-center:hover .mev-q-sc-abs { display: none; }
        .mev-quiz-stage .mev-q-center:hover .mev-q-sc-gap { display: inline; }
      }

      .mev-quiz-stage .mev-q-choice { padding: 0; border: 0; background: none; cursor: default; -webkit-tap-highlight-color: transparent; }
      .mev-quiz-stage .mev-q-choice .t { border-radius: 4px; transform: none; transition: transform 0.14s ease, box-shadow 0.14s ease; }
      .mev-quiz-stage .mev-q-choice.is-clickable { cursor: pointer; }
      .mev-quiz-stage .mev-q-choice.mev-q-best { position: relative; z-index: 3; }
      .mev-quiz-stage .mev-q-choice.mev-q-spec, .mev-quiz-stage .mev-q-choice.mev-q-picked-miss { position: relative; z-index: 2; }
      .mev-quiz-stage .mev-q-choice.mev-q-best .t {
        box-shadow: 0 0 0 2.5px var(--mev-good), 0 6px 14px rgba(24,19,14,0.16); transform: translateY(-7px);
      }
      .mev-quiz-stage .mev-q-choice.mev-q-spec .t {
        outline: 2px dashed var(--mev-good); outline-offset: -1px; box-shadow: 0 4px 10px rgba(24,19,14,0.12); transform: translateY(-5px);
      }
      .mev-quiz-stage .mev-q-choice.mev-q-picked-miss .t {
        box-shadow: 0 0 0 2.5px var(--mev-bad), 0 5px 12px rgba(24,19,14,0.14); transform: translateY(-5px);
      }

      .mev-quiz-stage .mev-q-calls { pointer-events: auto; }
      .mev-quiz-stage .mev-q-calls .mev-q-call-btn {
        width: 100%; cursor: pointer; padding: 0 8px; border-radius: 8px; font-weight: 600;
        border: 1px solid var(--mev-border-s); background: var(--mev-panel); color: var(--mev-text);
        box-shadow: 0 1px 2px rgba(24,19,14,0.06); -webkit-tap-highlight-color: transparent;
        transition: border-color 0.14s ease, background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
      }
      .mev-quiz-stage .mev-q-calls .mev-q-call-btn:disabled { cursor: default; }
      .mev-quiz-stage .mev-q-calls .mev-q-call-btn.is-riichi-pending {
        border-color: var(--mev-accent); background: var(--mev-accent); color: var(--mev-accent-text);
        box-shadow: 0 2px 6px rgba(24,19,14,0.18);
      }
      .mev-quiz-stage .mev-q-calls .mev-q-call-btn.mev-q-best {
        border-color: var(--mev-good); color: var(--mev-good);
        background: rgba(26,127,55,0.12); background: color-mix(in srgb, var(--mev-good) 12%, var(--mev-panel));
        box-shadow: 0 1px 3px rgba(26,127,55,0.18), inset 0 0 0 1px rgba(26,127,55,0.32);
        box-shadow: 0 1px 3px color-mix(in srgb, var(--mev-good) 18%, transparent), inset 0 0 0 1px color-mix(in srgb, var(--mev-good) 32%, transparent);
      }
      .mev-quiz-stage .mev-q-calls .mev-q-call-btn.mev-q-picked-miss {
        border-color: var(--mev-bad); color: var(--mev-bad);
        background: rgba(207,34,46,0.10); background: color-mix(in srgb, var(--mev-bad) 10%, var(--mev-panel));
        box-shadow: 0 1px 3px rgba(207,34,46,0.16), inset 0 0 0 1px rgba(207,34,46,0.30);
        box-shadow: 0 1px 3px color-mix(in srgb, var(--mev-bad) 16%, transparent), inset 0 0 0 1px color-mix(in srgb, var(--mev-bad) 30%, transparent);
      }
      :root[data-theme="night"] .mev-quiz-stage .mev-q-calls .mev-q-call-btn { box-shadow: 0 1px 3px rgba(0,0,0,0.28); }
      .mev-t-fallback { display: inline-flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 700; color: var(--mev-text); }

      .mev-q-foot-info { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; min-width: 0; flex: 1 1 140px; }
      .mev-q-ai { display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; white-space: nowrap; }
      .mev-q-ai-tag {
        display: inline-block; padding: 1px 6px; border-radius: 5px;
        background: rgba(26,127,55,0.14); background: color-mix(in srgb, var(--mev-good) 14%, transparent);
        color: var(--mev-good); font-size: 10.5px; font-weight: 700; line-height: 1.45;
      }
      .mev-q-ai b { font-weight: 700; }
      .mev-q-played-note { font-size: 12px; color: var(--mev-sub); line-height: 1.35; white-space: nowrap; }
      .mev-q-foot-actions { display: flex; align-items: center; gap: 7px; flex-shrink: 0; margin-left: auto; }
      .mev-q-btn {
        display: inline-flex; align-items: center; justify-content: center; padding: 6px 13px; border-radius: 8px;
        border: 1px solid var(--mev-border-s); background: var(--mev-page); color: var(--mev-text);
        font-family: inherit; font-size: 12.5px; font-weight: 600; line-height: 1.3; cursor: pointer; white-space: nowrap;
        transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease; -webkit-tap-highlight-color: transparent;
      }
      .mev-q-btn.primary { border-color: var(--mev-accent); background: var(--mev-accent); color: var(--mev-accent-text); }
      .mev-q-loading, .mev-q-empty {
        display: flex; align-items: center; justify-content: center; padding: 24px; text-align: center;
        background: var(--mev-page); color: var(--mev-sub); font-size: 13px;
      }
      .mev-q-empty { min-height: 220px; }

      @media (hover: hover) {
        .mev-fab:hover:not(.dragging) {
          background: rgba(255,255,255,0.96); background: color-mix(in srgb, var(--mev-panel) 96%, transparent);
          border-color: var(--mev-border-s);
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.86), 0 2px 4px rgba(28,22,16,0.12), 0 8px 20px rgba(28,22,16,0.18);
        }
        :root[data-theme="night"] .mev-fab:hover:not(.dragging) {
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.14), 0 3px 6px rgba(0,0,0,0.38), 0 8px 22px rgba(0,0,0,0.50);
        }
        .mev-select:hover, .mev-dd-opt:hover:not(.selected) { background: var(--mev-page); color: var(--mev-text); }
        .mev-select.mev-model-select:hover, button.mev-model-tag:hover { background: var(--mev-hover); }
        .mev-quiz-stage .mev-q-choice.is-clickable:hover .t { transform: translateY(-8px); }
        .mev-quiz-stage .mev-q-calls .mev-q-call-btn:not(:disabled):not(.is-riichi-pending):hover {
          border-color: var(--mev-accent);
          background: var(--mev-page); background: color-mix(in srgb, var(--mev-accent) 6%, var(--mev-panel));
          color: var(--mev-accent);
        }
        .mev-q-btn:not(.primary):hover { background: var(--mev-hover); color: var(--mev-text); }
        .mev-q-btn.primary:hover { filter: brightness(1.06); }
        .mev-close:hover { background: var(--mev-hover); color: var(--mev-text); }
        .mev-seg-btn:hover:not(.active):not(:disabled) { color: var(--mev-text); }
      }
      @media (min-width: 641px) {
        .mev-quiz-stage-wrap, .mev-q-loading { aspect-ratio: 780 / 672; }
      }
      @media (min-width: 521px) {
        .mev-head { cursor: grab; user-select: none; -webkit-user-select: none; touch-action: none; }
        .mev-panel.dragging .mev-head { cursor: grabbing; }
      }
      @media (max-width: 520px) {
        .mev-fab { right: auto; left: 12px; bottom: max(12px, env(safe-area-inset-bottom)); width: 46px; height: 36px; }
        .mev-panel { left: 8px; right: 8px; bottom: max(10px, env(safe-area-inset-bottom)); top: auto; width: auto; max-width: none; max-height: 82vh; }
        .mev-quiz-overlay {
          padding: max(12px, env(safe-area-inset-top)) 8px max(12px, env(safe-area-inset-bottom));
        }
        .mev-quiz-card { max-height: 100%; }
        .mev-quiz-topbar, .mev-quiz-footbar { padding: 8px 12px; gap: 8px; }
        .mev-quiz-footbar { flex-wrap: wrap; }
        .mev-q-btn { padding: 6px 12px; font-size: 12px; }
      }
      @media (max-width: 400px) {
        .mev-seg-btn { padding: 5px 2px; font-size: 11.5px; }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  // ========== 10. 下拉菜单与事件委托 ==========
  function closeDropdown() {
    if (!openDropdown) return;
    const { triggerEl, menuEl } = openDropdown;
    openDropdown = null;
    if (triggerEl && typeof triggerEl.setAttribute === 'function') triggerEl.setAttribute('aria-expanded', 'false');
    if (menuEl && typeof menuEl.remove === 'function') menuEl.remove();
  }

  function openDropdownMenu(key, triggerEl) {
    if (!uiRoot || !triggerEl) return;
    if (openDropdown && openDropdown.key === key) return closeDropdown();
    closeDropdown();

    const cfg = dropdownRegistry[key];
    if (!cfg || !cfg.options.length) return;

    const menuEl = document.createElement('div');
    menuEl.className = 'mev-dd-menu';
    menuEl.setAttribute('role', 'listbox');
    menuEl.setAttribute('data-dd-menu', key);
    menuEl.innerHTML = cfg.options
      .map((opt) => {
        const selected = opt.value === cfg.selectedValue;
        return `<button type="button" role="option" aria-selected="${selected}" class="mev-dd-opt${selected ? ' selected' : ''}" data-dd-key="${esc(key)}" data-dd-val="${esc(opt.value)}"><span class="mev-dd-text">${esc(opt.label)}</span><span class="mev-dd-check">${selected ? CHECK_SVG : ''}</span></button>`;
      })
      .join('');

    const tr = triggerEl.getBoundingClientRect();
    menuEl.style.minWidth = `${Math.max(Math.round(tr.width || 0), 112)}px`;
    menuEl.style.visibility = 'hidden';
    uiRoot.appendChild(menuEl);

    const mr = menuEl.getBoundingClientRect();
    const vw = pageWin.innerWidth || window.innerWidth;
    const vh = pageWin.innerHeight || window.innerHeight;
    const pad = 8, gap = 5;
    const menuW = mr.width || Math.max(tr.width || 112, 112);
    const menuH = mr.height || Math.min(cfg.options.length * 32 + 10, 260);
    const spaceBelow = vh - tr.bottom - gap - pad;
    const spaceAbove = tr.top - gap - pad;
    const openUp = spaceBelow < menuH && spaceAbove > spaceBelow;
    const availH = openUp ? spaceAbove : spaceBelow;
    const resolvedH = availH >= 84 && availH < menuH ? Math.floor(availH) : menuH;
    if (resolvedH < menuH) menuEl.style.maxHeight = `${resolvedH}px`;

    const top = openUp
      ? (menuEl.classList.add('upward'), Math.max(pad, Math.round(tr.top - resolvedH - gap)))
      : Math.min(Math.max(pad, Math.round(tr.bottom + gap)), Math.max(pad, Math.round(vh - resolvedH - pad)));
    const rawLeft = cfg.align === 'left' ? tr.left : tr.right - menuW;
    const left = Math.min(Math.max(pad, Math.round(rawLeft)), Math.max(pad, Math.round(vw - menuW - pad)));

    menuEl.style.left = `${left}px`;
    menuEl.style.top = `${top}px`;
    menuEl.style.visibility = '';
    triggerEl.setAttribute('aria-expanded', 'true');
    openDropdown = { key, triggerEl, menuEl };
  }

  function applyDropdownSelection(key, val) {
    const curCfg = dropdownRegistry[key];
    closeDropdown();
    if (curCfg && curCfg.selectedValue === val) return;
    if (key === 'scope') {
      state.scope = val;
    } else if (key === 'model') {
      state.selectedReviewId = val;
    } else if (key === 'hplayer') {
      state.historyPlayer = val;
      state.historyFormat = null;
      state.historyProfile = null;
      state.historyLimit = HISTORY_PAGE_SIZE;
    } else if (key === 'hprofile') {
      state.historyProfile = val;
      const sep = val.indexOf('|');
      if (sep > 0) {
        const fmtVal = Number(val.slice(0, sep));
        const bot = val.slice(sep + 1);
        if ((fmtVal === 3 || fmtVal === 4) && bot) saveHistoryBotPref(fmtVal, bot);
      }
      state.historyLimit = HISTORY_PAGE_SIZE;
    } else if (key === 'timerange') {
      state.timeRange = val;
      state.historyLimit = HISTORY_PAGE_SIZE;
      if (val === 'custom') ensureCustomDateDefaults();
    } else {
      return;
    }
    renderUI({ keepScroll: true });
  }

  function eventTargetEl(e) {
    const t = e.target;
    if (t && typeof t.closest === 'function') return t;
    return t && t.parentElement && typeof t.parentElement.closest === 'function' ? t.parentElement : null;
  }

  function bindRootDelegation(root) {
    if (!root || root.__miaiDelegated) return;
    root.__miaiDelegated = true;

    root.addEventListener('click', (e) => {
      const target = eventTargetEl(e);
      if (!target) return;

      const ddOpt = target.closest('[data-dd-key]');
      if (ddOpt) return applyDropdownSelection(ddOpt.getAttribute('data-dd-key'), ddOpt.getAttribute('data-dd-val'));

      const ddTrigger = target.closest('[data-dd-trigger]');
      if (ddTrigger) return openDropdownMenu(ddTrigger.getAttribute('data-dd-trigger'), ddTrigger);

      if (openDropdown && !target.closest('[data-dd-menu]')) {
        closeDropdown();
        if (target.closest('.mev-backdrop')) return;
      }

      const actionEl = target.closest('[data-action]');
      const action = actionEl ? actionEl.getAttribute('data-action') : null;
      if (action === 'close') {
        return closePanel();
      }
      if (action === 'open-quiz') {
        return openQuizModal(actionEl.getAttribute('data-player'), normFormat(actionEl.getAttribute('data-format')));
      }
      if (action === 'toggle-extra') {
        state.showExtra = !state.showExtra;
        return renderUI({ keepScroll: true, scrollToExtra: state.showExtra });
      }
      if (action === 'import-history') return triggerImportPicker();
      if (action === 'export-history') return exportHistoryBackup(actionEl.getAttribute('data-player'));
      if (action === 'show-more-history') {
        state.historyLimit += HISTORY_PAGE_SIZE;
        return renderUI({ keepScroll: true });
      }

      const tabEl = target.closest('[data-tab]');
      if (tabEl) {
        const nextTab = tabEl.getAttribute('data-tab');
        if (nextTab && nextTab !== state.activeTab) {
          state.activeTab = nextTab;
          renderUI();
        }
        return;
      }

      const formatEl = target.closest('[data-hformat]');
      if (formatEl) {
        const nextFormat = Number(formatEl.getAttribute('data-hformat'));
        if ((nextFormat === 3 || nextFormat === 4) && !formatEl.classList.contains('active')) {
          state.historyFormat = nextFormat;
          state.historyProfile = null;
          state.historyLimit = HISTORY_PAGE_SIZE;
          renderUI();
        }
        return;
      }

      const filterEl = target.closest('[data-filter]');
      if (filterEl) {
        if (!filterEl.classList.contains('active')) {
          state.tierFilter = filterEl.getAttribute('data-filter');
          renderUI({ keepScroll: true });
        }
        return;
      }

      const jumpEl = target.closest('[data-jump-step]');
      if (jumpEl) {
        const step = Number(jumpEl.getAttribute('data-jump-step'));
        const at = Number(jumpEl.getAttribute('data-jump-at'));
        const activeEntry = getActiveEntry();
        if (activeEntry && Number.isInteger(at)) markMistakeVisited(activeEntry.id, at);
        if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)) {
          if (!Number.isFinite(step)) return;
          if (tryZeroRefreshJump(step, activeEntry) === 'jumped') {
            e.preventDefault();
            closePanel();
          }
        } else {
          renderUI({ keepScroll: true });
        }
        return;
      }

      const delEl = target.closest('[data-del]');
      if (delEl) deleteHistoryEntry(delEl.getAttribute('data-del'));
    });

    root.addEventListener('change', (e) => {
      const t = e.target;
      if (!t || typeof t.matches !== 'function') return;
      if (t.matches('[data-date-start]')) state.dateStart = t.value;
      else if (t.matches('[data-date-end]')) state.dateEnd = t.value;
      else return;
      state.historyLimit = HISTORY_PAGE_SIZE;
      renderUI({ keepScroll: true });
    });

    root.addEventListener('pointerdown', (e) => {
      if ((pageWin.innerWidth || window.innerWidth) <= 520 || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const target = eventTargetEl(e);
      if (!target || target.closest('select, button, a, input, label, [data-dd-menu]')) return;
      const head = target.closest('.mev-head');
      const panel = head && head.closest('.mev-panel');
      if (!panel) return;
      closeDropdown();
      panel.classList.remove('entering');
      startPointerDrag({
        el: panel,
        handleEl: head,
        event: e,
        threshold: 4,
        defaultW: 420,
        defaultH: 480,
        onEnd: (pos) => {
          state.panelPos = pos;
          writeJSON(KEYS.panelPos, pos);
        },
      });
    });
  }

  function ensureRoot(id, binder) {
    if (!document.body) return null;
    injectStyles();
    let el = document.getElementById(id);
    if (!el || !document.body.contains(el)) {
      el = document.createElement('div');
      el.id = id;
      document.body.appendChild(el);
    }
    binder(el);
    return el;
  }

  function ensureUIRoot() {
    uiRoot = ensureRoot('miai-ev-root', bindRootDelegation);
    return uiRoot;
  }

  // ========== 11. UI 渲染组件 ==========
  function renderSelect({ key, cls = '', ariaLabel, options, selectedValue, align = 'right' }) {
    dropdownRegistry[key] = { options, selectedValue, align };
    const opt = options.find((o) => o.value === selectedValue) || options[0];
    return `<button type="button" class="mev-select${cls ? ` ${cls}` : ''}" data-dd-trigger="${esc(key)}" aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(ariaLabel)}"><span class="mev-select-label">${esc(opt ? opt.label : '')}</span><span class="mev-select-arrow">${CHEVRON_SVG}</span></button>`;
  }

  function renderModelSwitch(key, ariaLabel, options, selectedValue) {
    if (options.length > 1) return renderSelect({ key, cls: 'mev-model-select', ariaLabel, options, selectedValue });
    return options.length === 1 ? `<span class="mev-model-tag">${esc(options[0].label)}</span>` : '';
  }

  const renderCard = (label, val, note, valCls = '') =>
    `<div class="mev-card"><div class="mev-card-label">${label}</div><div class="mev-card-val${valCls}">${val}</div><div class="mev-card-note">${note}</div></div>`;

  const renderSeg = (ariaLabel, items, dataAttr, extraCls = '') =>
    `<div class="mev-seg${extraCls ? ` ${extraCls}` : ''}" role="tablist" aria-label="${esc(ariaLabel)}">${items
      .map(
        ({ value, label, active, disabled }) =>
          `<button type="button" role="tab" aria-selected="${active}" class="mev-seg-btn${active ? ' active' : ''}" ${dataAttr}="${esc(value)}"${disabled ? ' disabled' : ''}>${label}</button>`
      )
      .join('')}</div>`;

  const tierBadge = (item) => TIER_TAGS[item.tier] || '';

  function renderCurrentTab(entry, allM) {
    const m = state.scope === 'all' ? allM : getMetrics(entry, state.scope);
    const activeFilter = state.tierFilter;

    const heroCards = [
      ['手均损失', fmt(m.meanLossPt, 3, 'pt'), `${m.n} 手平均`],
      ['总损失', fmt(m.totalLossPt, 2, 'pt'), `恶手占 ${fmt(m.badLossPt, 2, 'pt')}`],
      ['严重失误', `${m.ge06Count} 手`, `致命占 ${m.tiers.critical.count} 手`, m.ge06Count > 0 ? ' mev-neg' : ''],
    ];

    const tiersHtml = `<div class="mev-tiers">${TIER_CARDS.map(
      ([k, label, cls]) =>
        `<div class="mev-tier${cls}"><div class="mev-tier-name">${label}</div><div class="mev-tier-num">${m.tiers[k].count}</div><div class="mev-tier-pt">${fmt(m.tiers[k].loss, 1)}pt</div></div>`
    ).join('')}</div>`;

    const filteredMistakes = m.mistakes.filter((item) => {
      if (activeFilter === 'ge06') return item.lossPt >= LOSS_THRESHOLDS.blunder;
      if (activeFilter === 'ge03') return item.lossPt >= LOSS_THRESHOLDS.mistake;
      if (activeFilter === 'bad') return item.bad;
      return true;
    });

    const mark = getReviewMark(entry.id);
    const targetPath = entry.id ? `/r/${encodeURIComponent(entry.id)}` : getPageLocation().pathname;
    const listHtml = filteredMistakes.length
      ? `<div class="mev-list">${filteredMistakes
          .map((item, idx) => {
            const isLast = mark !== null && mark.lastAt === item.at;
            const isVisited = !isLast && mark !== null && mark.visited.has(item.at);
            const itemCls = isLast ? ' is-last' : isVisited ? ' is-visited' : '';
            const markBadge = isLast
              ? '<span class="mev-tag last">上次</span>'
              : isVisited
                ? '<span class="mev-tag visited">已看</span>'
                : '';
            const lossTone =
              item.tier === 'critical' || item.tier === 'blunder'
                ? ' mev-neg'
                : item.tier === 'mistake'
                  ? ' mev-warn'
                  : '';
            const lossText = item.lossPt < 0.005 ? '0.00pt' : `-${item.lossPt.toFixed(2)}pt`;
            return `
              <a class="mev-item${itemCls}" href="${esc(`${targetPath}?at=${item.step}`)}" data-jump-step="${item.step}" data-jump-at="${item.at}" title="跳转至第 ${item.step} 步">
                <div class="mev-item-main">
                  <div class="mev-item-top"><span class="mev-idx">${idx + 1}</span><span>${esc(item.handLabel)}</span>${tierBadge(item)}${markBadge}</div>
                  <div class="mev-item-act">${esc(item.playedText)} → <b>${esc(item.bestText)}</b></div>
                </div>
                <div class="mev-item-right">
                  <div class="mev-loss-val${lossTone}">${lossText}</div>
                  <div class="mev-loss-sub">${(item.playedP * 100).toFixed(1)}% vs ${(item.bestP * 100).toFixed(0)}%</div>
                </div>
              </a>`;
          })
          .join('')}</div>`
      : `<div class="mev-foot" style="text-align:center;padding:12px 0;">当前筛选条件下无记录。</div>`;

    const filterItems = [
      { value: 'ge03', label: `≥0.3pt (${m.ge03Count})`, active: activeFilter === 'ge03' },
      { value: 'ge06', label: `≥0.6pt (${m.ge06Count})`, active: activeFilter === 'ge06' },
      { value: 'bad', label: `恶手 (${m.miaiBadCount})`, active: activeFilter === 'bad' },
      { value: 'all', label: '全部差异', active: activeFilter === 'all' },
    ];

    const extraHtml = state.showExtra
      ? `<div class="mev-extra-grid" id="mev-extra-grid">${[
          ['NAGA 差值相似度', fmt(m.nagaDiff, 2, '%'), '按与首选的概率差值扣分，相近选项间惩罚较轻，综合参考性最高'],
          ['概率相似度评分', fmt(m.simScore, 2), '按所选与首选的概率比值计分，不受最差选项干扰，分值分布更均衡'],
          ['传统 NAGA 相似度', fmt(m.nagaClassic, 2, '%'), '未命中首选时按首选概率扣分，对次优选择惩罚较严格，侧重思路一致性'],
          ['Mortal 风格 Rating', fmt(m.mortalRating, 2), '按期望收益相对位置换算，受最差项与二选一影响大，仅限同模型对比'],
        ]
          .map((args) => renderCard(...args))
          .join('')}</div>`
      : '';

    return `
      <div class="mev-hero">${heroCards.map((args) => renderCard(...args)).join('')}</div>
      ${tiersHtml}
      <div class="mev-section-row"><span class="mev-section-title">失分排序清单</span><span class="mev-sub">共 ${filteredMistakes.length} 手</span></div>
      ${renderSeg('失分筛选', filterItems, 'data-filter')}
      ${listHtml}
      <div class="mev-section-row" style="margin-top:12px;"><span class="mev-section-title">其他参考评分</span><button type="button" class="mev-link-btn" data-action="toggle-extra">${state.showExtra ? '收起' : '展开'}</button></div>
      ${extraHtml}
    `;
  }

  function renderHistoryTab(currentEntry, historyAll) {
    const all = Array.isArray(historyAll) ? historyAll : loadHistory();
    const curPlayer = currentEntry ? getPlayerName(currentEntry.review) : null;
    const playerList = [...new Set(all.map((x) => x && x.player).filter(Boolean))];
    const playerSet = new Set(playerList);

    const activePlayer =
      state.historyPlayer && playerSet.has(state.historyPlayer)
        ? state.historyPlayer
        : curPlayer && playerSet.has(curPlayer)
          ? curPlayer
          : playerList[0] || null;

    const playerItems = activePlayer ? all.filter((x) => x && x.player === activePlayer) : [];
    const playerGamesCount = countUniqueGames(playerItems);
    const fourItems = playerItems.filter((x) => x.format !== 3);
    const threeItems = playerItems.filter((x) => x.format === 3);
    const fourGamesCount = countUniqueGames(fourItems);
    const threeGamesCount = countUniqueGames(threeItems);
    const curFormat = currentEntry ? resolveReviewFormat(currentEntry.review) : null;
    const hasFormat = (f) => (f === 3 ? threeItems.length > 0 : fourItems.length > 0);

    const activeFormat =
      (state.historyFormat === 3 || state.historyFormat === 4) && hasFormat(state.historyFormat)
        ? state.historyFormat
        : curFormat !== null && hasFormat(curFormat)
          ? curFormat
          : playerItems.length > 0 && playerItems[0].format === 3
            ? 3
            : 4;

    const formatItems = activeFormat === 3 ? threeItems : fourItems;
    const groupsMap = new Map();
    for (const x of formatItems) {
      const bot = x.bot || 'Miai';
      const pk = buildProfileKey(x.format, bot);
      if (!groupsMap.has(pk)) groupsMap.set(pk, { key: pk, label: bot, items: [] });
      groupsMap.get(pk).items.push(x);
    }
    const groups = Array.from(groupsMap.values()).sort((a, b) =>
      compareModels(a.items[0].bot, a.items[0].format, b.items[0].bot, b.items[0].format)
    );

    const savedBot = historyBotPrefs[String(activeFormat)] || null;
    const candidateKeys = [
      state.historyProfile,
      savedBot ? buildProfileKey(activeFormat, savedBot) : null,
      currentEntry ? buildProfileKey(curFormat, currentEntry.review.bot_name) : null,
      state.lastHistoryBot ? buildProfileKey(activeFormat, state.lastHistoryBot) : null,
      formatItems.length ? buildProfileKey(activeFormat, formatItems[0].bot || 'Miai') : null,
    ];
    const matchedKey = candidateKeys.find((k) => k && groupsMap.has(k));
    const activeGroup = matchedKey ? groupsMap.get(matchedKey) : groups[0] || null;
    if (activeGroup && activeGroup.label) state.lastHistoryBot = activeGroup.label;

    if (activePlayer && state.timeRange === 'custom') ensureCustomDateDefaults();

    const groupItems = activeGroup ? activeGroup.items : [];
    const bounds = buildTimeBounds(state.timeRange, state.dateStart, state.dateEnd);
    const list = groupItems.filter((x) => matchTimeBounds(x.savedAt, bounds));

    let count = 0, totalDecisions = 0, totalLossPt = 0, totalNormLossPt = 0;
    let ge03Games = 0, ge03Decisions = 0, totalGe03 = 0;
    for (const x of list) {
      const gameLoss = numOrNull(x.totalLossPt);
      if (gameLoss === null) continue;
      count += 1;
      const nVal = numOrNull(x.n, 1) || 0;
      const span = posNum(x.ptSpan) || BASE_PT_SPAN;
      totalDecisions += nVal;
      totalLossPt += gameLoss;
      totalNormLossPt += gameLoss * (BASE_PT_SPAN / span);
      const g3 = numOrNull(x.ge03Count, 0);
      if (g3 !== null) {
        ge03Games += 1;
        ge03Decisions += nVal;
        totalGe03 += g3;
      }
    }

    const avgMeanLoss = totalDecisions > 0 ? totalLossPt / totalDecisions : null;
    const normMeanLoss = totalDecisions > 0 ? totalNormLossPt / totalDecisions : null;
    const avgGameLoss = count > 0 ? totalLossPt / count : null;
    const avgDecisions = count > 0 ? totalDecisions / count : null;
    const avgGe03 = ge03Games > 0 ? totalGe03 / ge03Games : null;
    const ge03Rate = ge03Decisions > 0 ? (totalGe03 / ge03Decisions) * 100 : null;

    const playerSelectHtml =
      playerList.length > 1
        ? renderSelect({
            key: 'hplayer',
            cls: 'mev-player-select',
            ariaLabel: '玩家筛选',
            options: playerList.map((p) => ({ value: p, label: p })),
            selectedValue: activePlayer,
            align: 'left',
          })
        : `<div class="mev-title">${esc(activePlayer || curPlayer || '复盘分析')}</div>`;

    const modelSelectHtml = renderModelSwitch(
      'hprofile',
      '模型筛选',
      groups.map((g) => ({ value: g.key, label: g.label })),
      activeGroup ? activeGroup.key : null
    );

    const timeSelectHtml = activePlayer
      ? renderSelect({
          key: 'timerange',
          cls: `mev-nav-select${state.timeRange !== 'all' ? ' is-filtered' : ''}`,
          ariaLabel: '时间段筛选',
          options: Object.entries(TIME_RANGE_LABELS).map(([value, label]) => ({ value, label })),
          selectedValue: state.timeRange,
        })
      : '';

    const formatSwitchHtml =
      fourGamesCount > 0 && threeGamesCount > 0
        ? renderSeg(
            '规则切换',
            [
              { value: '4', label: `四麻 (${fourGamesCount})`, active: activeFormat === 4 },
              { value: '3', label: `三麻 (${threeGamesCount})`, active: activeFormat === 3 },
            ],
            'data-hformat'
          )
        : '';

    const customDateHtml =
      activePlayer && state.timeRange === 'custom'
        ? `<div class="mev-date-row"><input type="date" class="mev-date-input" data-date-start value="${esc(state.dateStart)}" aria-label="开始日期" /><span class="mev-date-sep">—</span><input type="date" class="mev-date-input" data-date-end value="${esc(state.dateEnd)}" aria-label="结束日期" /></div>`
        : '';

    const summaryHtml = `<div class="mev-hero">${[
      ['长期手均损失', fmt(avgMeanLoss, 3, 'pt'), classifyLongTermLevel(normMeanLoss)],
      ['场均损失', fmt(avgGameLoss, 2, 'pt'), avgDecisions !== null ? `场均 ${Math.round(avgDecisions)} 手` : '—'],
      ['场均失误', fmt(avgGe03, 1, ' 手'), `占总决策 ${fmt(ge03Rate, 1, '%')}`],
    ]
      .map((args) => renderCard(...args))
      .join('')}</div>`;

    const curId = (currentEntry && currentEntry.id) || getRouteReviewId();
    const curGameKey = currentEntry ? currentEntry.gameKey : null;
    const visibleList = list.slice(0, state.historyLimit);
    const remainingCount = list.length - visibleList.length;
    const rowsHtml = list.length
      ? `<div class="mev-list">${visibleList
          .map((x) => {
            const isCurrent = Boolean((curId && x.id === curId) || (curGameKey && x.gameKey && x.gameKey === curGameKey));
            const dt = numOrNull(x.savedAt) !== null ? new Date(x.savedAt) : null;
            const dateStr =
              dt && !Number.isNaN(dt.getTime())
                ? `${dt.getMonth() + 1}/${dt.getDate()} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
                : '—';
            const nVal = numOrNull(x.n, 1);
            const rowMean = numOrNull(x.meanLossPt);
            const rowTotal = numOrNull(x.totalLossPt);
            const g3 = numOrNull(x.ge03Count);
            const g6 = numOrNull(x.ge06Count);
            return `
              <div class="mev-item${isCurrent ? ' is-last' : ''}" style="cursor:default;">
                <a href="/r/${esc(encodeURIComponent(String(x.id || '')))}" style="text-decoration:none;color:inherit;flex:1;min-width:0;">
                  <div class="mev-item-act" style="margin-top:0;display:flex;align-items:center;gap:6px;"><b>${esc(dateStr)}</b>${isCurrent ? '<span class="mev-tag last">当前</span>' : ''}</div>
                  <div class="mev-meta-row" style="margin-top:3px;"><span>${nVal !== null ? `${Math.round(nVal)}手` : '—'}</span><span>失误 ${g3 !== null ? Math.round(g3) : '—'}</span><span>严重 ${g6 !== null ? Math.round(g6) : '—'}</span></div>
                </a>
                <div class="mev-item-right" style="display:flex;align-items:center;gap:6px;">
                  <div><div class="mev-loss-val">${fmt(rowMean, 3, 'pt')}</div><div class="mev-loss-sub">${rowTotal !== null ? `总 ${fmt(rowTotal, 1, 'pt')}` : '—'}</div></div>
                  <button type="button" class="mev-del" data-del="${esc(x.id)}" title="删除记录">✕</button>
                </div>
              </div>`;
          })
          .join('')}</div>${remainingCount > 0 ? `<button type="button" class="mev-more-btn" data-action="show-more-history">显示更多（剩余 ${remainingCount} 局）</button>` : ''}`
      : `<div class="mev-foot" style="text-align:center;padding:16px 0;">${groupItems.length ? '当前时间段内暂无记录。' : '暂无记录，打开任意复盘页会自动录入。'}</div>`;

    return {
      playerSelectHtml,
      modelSelectHtml,
      timeSelectHtml,
      playerGamesCount,
      quizEntryHtml: activePlayer
        ? `<button type="button" class="mev-model-tag" data-action="open-quiz" data-player="${esc(activePlayer)}" data-format="${activeFormat}">何切</button>`
        : '',
      bodyHtml: `
        ${formatSwitchHtml}
        ${customDateHtml}
        ${summaryHtml}
        <div class="mev-section-row">
          <span class="mev-section-left"><span class="mev-section-title">复盘记录</span><span class="mev-sub">共 ${list.length} 局</span></span>
          <span class="mev-actions">${activePlayer ? `<button type="button" class="mev-link-btn" data-action="export-history" data-player="${esc(activePlayer)}" title="备份 ${esc(activePlayer)} 的记录与题库">备份</button>` : ''}<button type="button" class="mev-link-btn" data-action="import-history">恢复</button></span>
        </div>
        ${rowsHtml}
      `,
    };
  }

  function closePanel() {
    if (uiRoot && state.panelOpen) {
      const bodyEl = uiRoot.querySelector('.mev-body');
      if (bodyEl) {
        state.savedBodyScroll = {
          routeKey: state.routeKey,
          activeTab: state.activeTab,
          reviewId: state.selectedReviewId,
          top: bodyEl.scrollTop,
        };
      }
    }
    state.panelOpen = false;
    renderUI();
  }

  function renderUI(opts = {}) {
    closeDropdown();
    dropdownRegistry = Object.create(null);
    if (!document.body) return;

    const rid = getRouteReviewId();
    const homeMode = !rid && isHomeRoute();
    if (!rid && !homeMode) {
      if (uiRoot) uiRoot.style.display = 'none';
      return;
    }

    const root = ensureUIRoot();
    if (!root) return;
    root.style.display = 'block';

    const prevBody = opts.keepScroll ? root.querySelector('.mev-body') : null;
    const prevScrollTop = prevBody ? prevBody.scrollTop : 0;

    const renderFab = (stateCls, tip, action, onClick) => {
      state.lastRenderedPanelOpen = false;
      const ariaExp = action === 'toggle' ? ' aria-expanded="false"' : '';
      root.innerHTML = `<button type="button" class="mev-fab ${stateCls}" data-action="${action}"${ariaExp} aria-label="${esc(tip)}" title="${esc(tip)}">${FAB_CHART_ICON}</button>`;
      const btn = root.querySelector(`[data-action="${action}"]`);
      bindFabInteractions(btn, () => {
        const r = btn && btn.getBoundingClientRect();
        if (r && (r.width || r.height)) state.lastFabCenter = { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
        onClick();
      });
    };

    let headerLeftHtml = '', quizEntryHtml = '', headerSelectHtml = '', tabsHtml = '', navRightSelectHtml = '', bodyHtml = '';

    if (homeMode) {
      const historyAll = loadHistory();
      if (!state.panelOpen) {
        const total = countUniqueGames(historyAll);
        return renderFab(total > 0 ? 'ready' : 'idle', total > 0 ? `复盘统计 ${total} 局` : '复盘统计', 'toggle', () => {
          state.panelOpen = true;
          renderUI({ restoreScroll: true });
        });
      }
      const hv = renderHistoryTab(null, historyAll);
      headerLeftHtml = hv.playerSelectHtml;
      quizEntryHtml = hv.quizEntryHtml;
      headerSelectHtml = hv.modelSelectHtml;
      tabsHtml = `<span class="mev-primary-tab active static">多局统计 (${hv.playerGamesCount})</span>`;
      navRightSelectHtml = hv.timeSelectHtml;
      bodyHtml = hv.bodyHtml;
    } else {
      syncPageModelsToCache();
      const entry = getActiveEntry(rid);
      if (!entry) {
        const loading = isFetchPending(rid);
        return renderFab(loading ? 'loading' : 'idle', loading ? '正在加载复盘数据' : '加载复盘分析', 'load', () => {
          syncPageModelsToCache();
          state.panelOpen = true;
          if (getActiveEntry(rid)) renderUI({ restoreScroll: true });
          else ensureReviewLoaded(rid);
        });
      }

      const rev = entry.review;
      const allM = getMetrics(entry, 'all');
      if (!state.panelOpen) {
        const lossVal = numOrNull(allM.meanLossPt);
        const metric = lossVal === null ? '' : lossVal < 0.0005 ? '0.000pt' : `-${lossVal.toFixed(3)}pt`;
        return renderFab('ready', metric ? `复盘分析 ${metric}` : '复盘分析', 'toggle', () => {
          state.panelOpen = true;
          renderUI({ restoreScroll: true });
        });
      }

      const playerName = getPlayerName(rev);
      const sameGameModels = getSameGameEntries(entry).sort((a, b) =>
        compareModels(a.review.bot_name, resolveReviewFormat(a.review), b.review.bot_name, resolveReviewFormat(b.review))
      );
      const modelSelectHtml = renderModelSwitch(
        'model',
        '模型选择',
        sameGameModels.map((c) => ({ value: c.id, label: c.review.bot_name || c.id.slice(0, 6) })),
        entry.id
      );
      const scopeSelectHtml = renderSelect({
        key: 'scope',
        cls: `mev-nav-select${state.scope !== 'all' ? ' is-filtered' : ''}`,
        ariaLabel: '决策范围筛选',
        options: Object.entries(SCOPE_LABELS).map(([value, label]) => ({ value, label })),
        selectedValue: state.scope,
      });

      const historyAll = loadHistory();
      const hv = state.activeTab === 'history' ? renderHistoryTab(entry, historyAll) : null;
      const totalGames = hv ? hv.playerGamesCount : countUniqueGames(historyAll.filter((x) => x && x.player === playerName));

      headerLeftHtml = hv ? hv.playerSelectHtml : `<div class="mev-title">${esc(playerName)}</div>`;
      quizEntryHtml = hv ? hv.quizEntryHtml : '';
      headerSelectHtml = hv ? hv.modelSelectHtml : modelSelectHtml;
      tabsHtml = `
        <button type="button" role="tab" aria-selected="${state.activeTab === 'current'}" class="mev-primary-tab${state.activeTab === 'current' ? ' active' : ''}" data-tab="current">本局分析</button>
        <button type="button" role="tab" aria-selected="${state.activeTab === 'history'}" class="mev-primary-tab${state.activeTab === 'history' ? ' active' : ''}" data-tab="history">多局统计 (${totalGames})</button>
      `;
      navRightSelectHtml = hv ? hv.timeSelectHtml : scopeSelectHtml;
      bodyHtml = hv ? hv.bodyHtml : renderCurrentTab(entry, allM);
    }

    const animateOpen = !state.lastRenderedPanelOpen;
    state.lastRenderedPanelOpen = true;

    root.innerHTML = `
      <div class="mev-backdrop" data-action="close"></div>
      <div class="mev-panel" role="dialog" aria-label="Miai 复盘分析">
        <div class="mev-head">${headerLeftHtml}<div class="mev-head-right">${quizEntryHtml}${headerSelectHtml}<button type="button" class="mev-close" data-action="close" title="关闭" aria-label="关闭">${CLOSE_SVG}</button></div></div>
        <div class="mev-nav-bar"><div class="mev-primary-tabs"${homeMode ? '' : ' role="tablist"'}>${tabsHtml}</div>${navRightSelectHtml}</div>
        <div class="mev-body">${bodyHtml}</div>
      </div>
    `;

    const panelEl = root.querySelector('.mev-panel');
    positionPanel(panelEl, animateOpen);
    if (animateOpen) {
      const enteringEls = [panelEl, root.querySelector('.mev-backdrop')].filter(Boolean);
      for (const el of enteringEls) el.classList.add('entering');
      watchEnteringEnd(enteringEls);
    }

    const newBody = root.querySelector('.mev-body');
    if (newBody) {
      if (opts.keepScroll) {
        newBody.scrollTop = prevScrollTop;
        if (opts.scrollToExtra) {
          requestAnimationFrame(() => {
            const extraEl = root.querySelector('#mev-extra-grid');
            if (extraEl) extraEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          });
        }
      } else if (
        opts.restoreScroll &&
        state.savedBodyScroll &&
        state.savedBodyScroll.routeKey === state.routeKey &&
        state.savedBodyScroll.activeTab === state.activeTab &&
        state.savedBodyScroll.reviewId === state.selectedReviewId
      ) {
        newBody.scrollTop = state.savedBodyScroll.top;
      }
    }
  }

  // ========== 12. 初始化 ==========
  hookFetch();
  hookHistory();

  pageWin.addEventListener(
    'keydown',
    (e) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (quizState.open) {
        if (e.key === 'Tab' || /^F\d+$/.test(e.key)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeQuizModal();
          return;
        }
        if (e.key === ' ' || e.key === 'Enter') {
          const active = document.activeElement;
          const isQuizControl =
            active &&
            quizRoot &&
            quizRoot.contains(active) &&
            active.matches('button:not(:disabled), a');
          if (isQuizControl && !(quizState.revealed && active.getAttribute('data-quiz-action') === 'next')) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          if (quizState.revealed && !e.repeat) advanceQuiz();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key !== 'Escape') return;
      if (openDropdown) closeDropdown();
      else if (state.panelOpen) closePanel();
    },
    true
  );

  pageWin.addEventListener('resize', () => {
    closeDropdown();
    if (!uiRoot || uiRoot.style.display === 'none') return;
    applyFabPosition(uiRoot.querySelector('.mev-fab'));
    positionPanel(uiRoot.querySelector('.mev-panel'), false);
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', handleRouteChange, { once: true });
  else handleRouteChange();
})();
