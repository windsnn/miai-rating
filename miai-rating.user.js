// ==UserScript==
// @name         Miai Riichi 复盘分析增强
// @namespace    https://github.com/windsnn/miai-rating
// @version      1.0.2
// @description  为 riichi.miai.moe 提供基于期望 pt 损失（EV Loss）的复盘分析：单局失分分级、失分排序与局面跳转、打牌/副露分项统计、多局长期统计，附 NAGA 与 Mortal 风格参考评分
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

  const WIND_ZH = { E: '东', S: '南', W: '西', N: '北' };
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
  const ACTION_STATIC = { none: '跳过', reach: '立直', hora: '和了', ryukyoku: '流局', kita: '拔北' };
  const ACTION_PREFIX = { pon: '碰', daiminkan: '明杠', kakan: '加杠' };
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
  const FAB_CHART_ICON = `<svg class="mev-fab-icon" width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect class="mev-bar b1" x="3" y="9.5" width="3.4" height="7.5" rx="1.7"/><rect class="mev-bar b2" x="8.3" y="3.5" width="3.4" height="13.5" rx="1.7"/><rect class="mev-bar b3" x="13.6" y="6.5" width="3.4" height="10.5" rx="1.7"/></svg>`;

  // ========== 工具与持久化 ==========
  const numOrNull = (v, min = -Infinity) => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : null);
  const posNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  const fmt = (v, digits = 2, suffix = '') => (v === null || v === undefined || Number.isNaN(v) ? '—' : `${v.toFixed(digits)}${suffix}`);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const formatTile = (pai) => (pai ? TILE_ZH[pai] || pai : '?');
  const getPlayerName = (rev) => (rev && rev.names && rev.names[rev.seat]) || `Seat ${rev.seat}`;
  const countUniqueGames = (arr) => new Set(arr.filter(Boolean).map((x) => x.gameKey || x.id)).size;
  const buildProfileKey = (format, bot) => `${format === 3 ? 3 : 4}|${bot || 'Miai'}`;
  const isSameHistoryRecord = (x, id, gameKey, pk) =>
    x.id === id || Boolean(gameKey && x.gameKey === gameKey && buildProfileKey(x.format, x.bot) === pk);
  const modelSortKey = (bot, format) =>
    `${format === 3 ? '1' : '0'}_${String(MODEL_RANK[String(bot || '')] || 99).padStart(2, '0')}_${bot || ''}`;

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
    historyBotPrefs[String(format === 3 ? 3 : 4)] = bot;
    writeJSON(KEYS.prefs, { ...historyBotPrefs });
  }

  function loadReviewMarks() {
    const raw = readJSON(KEYS.reviewMarks, []);
    const map = new Map();
    if (!Array.isArray(raw)) return map;
    for (const item of raw) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !SAFE_ID_RE.test(item.id)) continue;
      const lastAt = Number.isInteger(item.lastAt) && item.lastAt >= 0 ? item.lastAt : null;
      const visited = new Set();
      if (Array.isArray(item.visited)) {
        for (const v of item.visited) {
          if (Number.isInteger(v) && v >= 0) visited.add(v);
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
    if (!reviewId || !Number.isInteger(at) || at < 0) return;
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

  function getActiveEntry(routeId) {
    const rid = routeId !== undefined ? routeId : getRouteReviewId();
    if (!rid) return null;
    const routeEntry = reviewCache.get(rid) || null;
    const selected = state.selectedReviewId ? reviewCache.get(state.selectedReviewId) || null : null;
    if (selected && (selected.id === rid || (routeEntry && isSameGameEntry(selected, routeEntry)))) return selected;
    return routeEntry;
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

  function computeGameKey(review) {
    const first = (review.events || []).find((e) => e && e.type === 'start_kyoku');
    const handSig =
      first && Array.isArray(first.tehais) && Array.isArray(first.tehais[review.seat])
        ? first.tehais[review.seat].join('')
        : '';
    const doraSig = (first && first.dora_marker) || '';
    if (!handSig && !doraSig) return null;
    return `${resolveReviewFormat(review)}|${review.seat}|${(review.names || []).join(',')}|${doraSig}|${handSig}`;
  }

  function getEventContext(entry) {
    if (!entry) return null;
    if (!entry.eventCtx) {
      const events = entry.review.events || [];
      const eventMeta = buildEventMeta(events, resolveReviewFormat(entry.review));
      const stepAt = buildStepAt(events);
      entry.eventCtx = { eventMeta, stepAt, totalSteps: stepAt.length ? stepAt[stepAt.length - 1] + 1 : 0 };
    }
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
      reviewer: payload.reviewer || 'miai',
      review: payload.review,
      gameKey,
      metricsCache: Object.create(null),
      eventCtx: null,
    };
    cacheReviewEntry(entry);

    if (!opts.keepSelection) {
      const routeId = getRouteReviewId();
      if (routeId) {
        const routeEntry = reviewCache.get(routeId);
        const selected = reviewCache.get(state.selectedReviewId);
        if (id === routeId && (!selected || !isSameGameEntry(selected, entry))) state.selectedReviewId = id;
        else if (routeEntry && (!selected || !isSameGameEntry(selected, routeEntry))) state.selectedReviewId = routeId;
      }
    }

    saveHistoryEntry(id, payload.review, gameKey, getMetrics(entry, 'all'));
    return entry;
  }

  function onReviewCaptured(id, payload) {
    ingestReview(id, payload);
    renderUI({ keepScroll: state.panelOpen });
  }

  function syncPageModelsToCache() {
    const wxFiber = findReviewFiber();
    const models = wxFiber && wxFiber.memoizedProps && wxFiber.memoizedProps.models;
    const choices = models && Array.isArray(models.choices) ? models.choices : null;
    if (!choices || !choices.length) return false;

    let added = false;
    for (const c of choices) {
      if (!c || c.state !== 'ready' || !c.id || !c.review || !Array.isArray(c.review.decisions)) continue;
      if (reviewCache.has(c.id)) continue;
      ingestReview(c.id, { reviewer: c.external ? 'external' : 'miai', review: c.review }, { keepSelection: true });
      added = true;
    }

    const routeId = getRouteReviewId();
    if (routeId) {
      const routeEntry = reviewCache.get(routeId);
      const selected = state.selectedReviewId ? reviewCache.get(state.selectedReviewId) : null;
      const validSelection = Boolean(selected && (selected.id === routeId || (routeEntry && isSameGameEntry(selected, routeEntry))));
      if (!validSelection) {
        const curId = models.current && models.current.id;
        if (curId && reviewCache.has(curId)) state.selectedReviewId = curId;
        else if (routeEntry) state.selectedReviewId = routeId;
      }
    }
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
      const m = String(method).toUpperCase() === 'GET' ? url.match(API_REVIEW_RE) : null;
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

  // ========== 2. 事件解析与指标计算 ==========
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
    const players = numPlayers === 3 ? 3 : 4;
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

  function formatAction(ev) {
    if (!ev || !ev.type) return '?';
    if (ACTION_STATIC[ev.type]) return ACTION_STATIC[ev.type];
    if (ACTION_PREFIX[ev.type]) return `${ACTION_PREFIX[ev.type]} ${formatTile(ev.pai)}`;
    if (ev.type === 'dahai') return `切 ${formatTile(ev.pai)}${ev.tsumogiri ? '(摸)' : ''}`;
    if (ev.type === 'chi') return `吃 ${formatTile(ev.pai)}(${(ev.consumed || []).map(formatTile).join('')})`;
    if (ev.type === 'ankan') return `暗杠 ${formatTile((ev.consumed && ev.consumed[0]) || ev.pai)}`;
    return ev.type;
  }

  const formatHandLabel = (m) => (m ? `${WIND_ZH[m.wind] || m.wind}${m.kyoku}局${m.honba ? `${m.honba}本` : ''} ${m.turn}巡` : '-');
  const classifyTier = (lossPt) =>
    lossPt <= 0 ? 'perfect' : lossPt < 0.1 ? 'minor' : lossPt < 0.3 ? 'inaccuracy' : lossPt < 0.6 ? 'mistake' : lossPt < 1.0 ? 'blunder' : 'critical';

  function computeMetrics(review, scope, precomputedEventCtx) {
    const allValid = (review.decisions || []).filter(
      (d) => d && d.played != null && d.matched != null && Array.isArray(d.options) && d.options[0] && d.options[d.played]
    );
    const items =
      scope === 'dahai' ? allValid.filter(isDahaiDecision) : scope === 'calls' ? allValid.filter((d) => !isDahaiDecision(d)) : allValid;
    const n = items.length;
    const hasReward = allValid.length > 0 && allValid.every((d) => d.options.every((o) => numOrNull(o.reward) !== null));

    const ctx = precomputedEventCtx || (() => {
      const events = review.events || [];
      const stepAt = buildStepAt(events);
      return {
        eventMeta: buildEventMeta(events, resolveReviewFormat(review)),
        stepAt,
        totalSteps: stepAt.length ? stepAt[stepAt.length - 1] + 1 : 0,
      };
    })();

    const tiers = {
      perfect: { count: 0, loss: 0 },
      minor: { count: 0, loss: 0 },
      inaccuracy: { count: 0, loss: 0 },
      mistake: { count: 0, loss: 0 },
      blunder: { count: 0, loss: 0 },
      critical: { count: 0, loss: 0 },
    };

    let top1Count = 0, miaiBadCount = 0, ge03Count = 0, ge06Count = 0;
    let sumQNorm = 0, sumSim4 = 0, sumNagaClassic = 0, sumNagaDiff = 0, sumLoss = 0, sumBadLoss = 0;
    const mistakes = [];

    for (const d of items) {
      const opts = d.options;
      const best = opts[0];
      const played = opts[d.played];
      if (d.matched) top1Count += 1;
      if (d.bad) miaiBadCount += 1;

      const pBest = numOrNull(best.p) ?? 0;
      const pPlayed = numOrNull(played.p) ?? 0;
      const ratio = pBest > 0 ? Math.max(0, Math.min(1, pPlayed / pBest)) : 1;
      sumSim4 += Math.pow(ratio, 0.25);
      sumNagaClassic += d.matched ? 1 : Math.max(0, 1 - pBest);
      sumNagaDiff += Math.max(0, 1 - Math.max(0, pBest - pPlayed));

      let lossPt = null;
      let tier = 'minor';
      if (hasReward) {
        let rMax = -Infinity, rMin = Infinity;
        for (const o of opts) {
          if (o.reward > rMax) rMax = o.reward;
          if (o.reward < rMin) rMin = o.reward;
        }
        sumQNorm += rMax === rMin ? 1 : (played.reward - rMin) / (rMax - rMin);
        lossPt = Math.max(0, (best.reward - played.reward) / REWARD_SCALE);
        sumLoss += lossPt;
        if (d.bad) sumBadLoss += lossPt;
        if (lossPt >= 0.3) ge03Count += 1;
        if (lossPt >= 0.6) ge06Count += 1;
        tier = classifyTier(lossPt);
        tiers[tier].count += 1;
        tiers[tier].loss += lossPt;
      }

      if (!d.matched || d.bad || (lossPt !== null && lossPt > 0)) {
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

    mistakes.sort((a, b) => (hasReward && b.lossPt !== a.lossPt ? b.lossPt - a.lossPt : b.bestP - b.playedP - (a.bestP - a.playedP)));

    return {
      n, hasReward, totalSteps: ctx.totalSteps, tiers, ge03Count, ge06Count,
      mortalRating: hasReward && n ? 100 * Math.pow(sumQNorm / n, 2) : null,
      simScore: n ? (sumSim4 / n) * 100 : null,
      nagaClassic: n ? (sumNagaClassic / n) * 100 : null,
      nagaDiff: n ? (sumNagaDiff / n) * 100 : null,
      top1Rate: n ? (top1Count / n) * 100 : null,
      top1Count,
      miaiBadCount,
      miaiBadRate: n ? (miaiBadCount / n) * 100 : null,
      totalLossPt: hasReward && n ? sumLoss : null,
      meanLossPt: hasReward && n ? sumLoss / n : null,
      badLossPt: hasReward && n ? sumBadLoss : null,
      mistakes,
    };
  }

  // ========== 3. 多局历史记录与备份恢复 ==========
  function loadHistory() {
    const arr = readJSON(KEYS.history, []);
    if (!Array.isArray(arr)) return [];
    let migrated = false;
    const list = arr.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const { format, gameKey } = resolveRecordFormatAndKey(item);
      if (item.format === format && item.gameKey === gameKey) return item;
      migrated = true;
      return { ...item, format, gameKey };
    });
    if (migrated) saveHistory(list);
    return list;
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
    const { format, gameKey } = resolveRecordFormatAndKey(raw);
    return {
      id,
      gameKey,
      savedAt: numOrNull(raw.savedAt, 0) ?? Date.now(),
      format,
      mode: typeof raw.mode === 'string' && raw.mode ? raw.mode : 'unknown',
      bot: typeof raw.bot === 'string' && raw.bot ? raw.bot : 'Miai',
      player,
      n: Math.round(n),
      meanLossPt: numOrNull(raw.meanLossPt, 0),
      totalLossPt: numOrNull(raw.totalLossPt, 0),
      ge03Count: numOrNull(raw.ge03Count, 0),
      ge06Count: numOrNull(raw.ge06Count, 0),
      ptSpan: posNum(raw.ptSpan),
      simScore: numOrNull(raw.simScore, 0),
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

  function saveHistoryEntry(id, review, gameKey, precomputedMetrics) {
    const m = precomputedMetrics || computeMetrics(review, 'all');
    if (!m || m.n === 0) return;

    const format = resolveReviewFormat(review);
    const bot = review.bot_name || 'Miai';
    const profileKey = buildProfileKey(format, bot);
    const resolvedGameKey = gameKey !== undefined ? gameKey : computeGameKey(review);
    const existingList = loadHistory();

    let earliestSavedAt = null;
    for (const x of existingList) {
      if (!x || numOrNull(x.savedAt) === null) continue;
      if (x.id === id || (resolvedGameKey && x.gameKey === resolvedGameKey)) {
        if (earliestSavedAt === null || x.savedAt < earliestSavedAt) earliestSavedAt = x.savedAt;
      }
    }

    const record = {
      id,
      gameKey: resolvedGameKey,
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
      simScore: m.simScore,
    };

    const list = existingList.filter((x) => x && !isSameHistoryRecord(x, id, record.gameKey, profileKey));
    list.push(record);
    list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    saveHistory(list);
  }

  function deleteHistoryEntry(id) {
    if (!id || !window.confirm('确认删除该条复盘记录？')) return;
    saveHistory(loadHistory().filter((x) => x && x.id !== id));
    renderUI({ keepScroll: true });
  }

  function exportHistoryBackup() {
    const records = loadHistory();
    if (!records.length) return window.alert('暂无可备份的复盘记录。');
    const jsonText = JSON.stringify({ app: 'miai-ev-tracker', version: 1, exportedAt: Date.now(), records }, null, 2);
    try {
      const url = URL.createObjectURL(new Blob([jsonText], { type: 'application/json;charset=utf-8' }));
      const a = Object.assign(document.createElement('a'), {
        href: url,
        download: `miai-history-${formatDateInput(Date.now())}.json`,
      });
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 10000);
    } catch (_) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard
          .writeText(jsonText)
          .then(() => window.alert('浏览器不支持直接下载，已将备份 JSON 复制到剪贴板。'))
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
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const rawRecords = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.records) ? parsed.records : null;
        if (!rawRecords) return window.alert('文件格式无效，请选择本脚本生成的 JSON 备份文件。');
        const { merged, added, validCount } = mergeHistoryRecords(loadHistory(), rawRecords);
        if (validCount === 0) return window.alert('备份文件中未找到有效的复盘记录。');
        const res = saveHistory(merged);
        if (!res.ok) return window.alert('恢复失败：浏览器本地存储空间不足或被禁用。');
        renderUI();
        window.alert(
          res.truncated
            ? `恢复完成：新增 ${added} 条，受上限限制已保留最近 ${res.savedCount} 条记录。`
            : `恢复完成：新增 ${added} 条，当前共 ${res.savedCount} 条记录。`
        );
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

  // ========== 4. SPA 路由监听与零刷新跳转 ==========
  function handleRouteChange() {
    const routeKey = getRouteKey();
    if (routeKey === state.routeKey) return;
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

  function resolveModelSwitch(wxFiber, targetEntry) {
    const models = wxFiber && wxFiber.memoizedProps && wxFiber.memoizedProps.models;
    if (!models || !targetEntry) return { status: 'noop' };

    const targetId = targetEntry.id || null;
    const targetName = (targetEntry.review && targetEntry.review.bot_name) || null;
    const choices = Array.isArray(models.choices) ? models.choices : [];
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

  function tryZeroRefreshJump(targetStep, totalSteps, targetEntry) {
    try {
      const wxFiber = findReviewFiber();
      if (!wxFiber) return 'failed';

      const modelSwitch = resolveModelSwitch(wxFiber, targetEntry);
      if (modelSwitch.status === 'missing') return 'navigate';

      const clampedStep = totalSteps > 0 ? Math.min(Math.max(0, Math.round(targetStep)), totalSteps - 1) : Math.max(0, Math.round(targetStep));
      const urlAt = new URLSearchParams(getPageLocation().search).get('at');
      const rawCurAt = urlAt !== null && /^\d+$/.test(urlAt) ? Number(urlAt) : null;
      const curAt = rawCurAt !== null && totalSteps > 0 ? Math.min(rawCurAt, totalSteps - 1) : rawCurAt;
      const choices = wxFiber.memoizedProps.models && Array.isArray(wxFiber.memoizedProps.models.choices)
        ? wxFiber.memoizedProps.models.choices
        : null;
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

  // ========== 5. 定位与拖拽 ==========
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

  // ========== 6. UI 样式 ==========
  function injectStyles() {
    if (document.getElementById('miai-ev-style')) return;
    const style = document.createElement('style');
    style.id = 'miai-ev-style';
    style.textContent = `
      #miai-ev-root, #miai-ev-root * { box-sizing: border-box; }
      #miai-ev-root {
        --mev-text: var(--text, #221c16);
        --mev-sub: var(--text-secondary, #656d76);
        --mev-border: var(--border, rgba(128,128,128,0.22));
        --mev-border-s: var(--border-strong, rgba(128,128,128,0.34));
        --mev-panel: var(--bg-panel, #ffffff);
        --mev-page: var(--bg-page, rgba(128,128,128,0.06));
        --mev-accent: var(--button, var(--link, #32415c));
        --mev-accent-text: var(--text-inverse, var(--mev-panel, #ffffff));
        --mev-link: var(--link, #2f6feb);
        --mev-bad: var(--bad, #cf222e);
        --mev-warn: var(--warn, #d97706);
        --mev-hover: var(--hover-wash, rgba(128,128,128,0.14));
        position: fixed; inset: 0; pointer-events: none; z-index: 9999;
        font-family: var(--font-body, system-ui, -apple-system, sans-serif);
        color: var(--mev-text); font-size: 13px; line-height: 1.45;
      }
      .mev-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.32); pointer-events: auto; touch-action: none; z-index: 9998; }
      .mev-backdrop.entering { animation: mev-fade-in 0.16s ease-out both; }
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

      .mev-panel {
        position: fixed; right: 12px; bottom: 12px; z-index: 10001; pointer-events: auto;
        width: 420px; max-width: calc(100vw - 24px); max-height: min(84vh, 720px);
        display: flex; flex-direction: column; border-radius: 14px; overflow: hidden;
        border: 1px solid var(--mev-border-s); background: var(--mev-panel);
        box-shadow: var(--shadow-hover, 0 12px 32px rgba(0,0,0,0.28));
      }
      .mev-panel.entering { animation: mev-panel-open 0.17s cubic-bezier(0.2, 0.88, 0.3, 1) both; }
      .mev-panel.dragging { box-shadow: 0 18px 42px rgba(0,0,0,0.34); }
      .mev-head {
        display: flex; justify-content: space-between; align-items: center; gap: 8px;
        min-height: 46px; padding: 9px 14px 8px; flex-shrink: 0;
        border-bottom: 1px solid var(--border, rgba(128,128,128,0.16));
      }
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
        background: var(--mev-page); color: var(--mev-sub); font-size: 11.5px; font-weight: 600; line-height: 1.3;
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

      .mev-select:focus, .mev-dd-opt:focus, .mev-seg-btn:focus { outline: none; }
      .mev-select:focus-visible { outline: 2px solid var(--mev-accent); outline-offset: 1px; }
      .mev-dd-opt:focus-visible, .mev-seg-btn:focus-visible { outline: 2px solid var(--mev-accent); outline-offset: -2px; }

      .mev-sub { font-size: 11px; color: var(--mev-sub); margin-top: 1px; }
      .mev-close {
        border: none; background: transparent; color: var(--mev-sub); cursor: pointer;
        font-size: 16px; line-height: 1; min-width: 28px; min-height: 28px; margin-right: -4px; padding: 4px;
        display: inline-flex; align-items: center; justify-content: center; border-radius: 6px;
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
        .mev-select.mev-model-select:hover { background: var(--mev-hover); }
        .mev-close:hover { background: var(--mev-hover); color: var(--mev-text); }
        .mev-seg-btn:hover:not(.active) { color: var(--mev-text); }
      }
      @media (min-width: 521px) {
        .mev-head { cursor: grab; user-select: none; -webkit-user-select: none; touch-action: none; }
        .mev-panel.dragging .mev-head { cursor: grabbing; }
      }
      @media (max-width: 520px) {
        .mev-fab { right: auto; left: 12px; bottom: max(12px, env(safe-area-inset-bottom)); width: 46px; height: 36px; }
        .mev-panel { left: 8px; right: 8px; bottom: max(10px, env(safe-area-inset-bottom)); top: auto; width: auto; max-width: none; max-height: 82vh; }
      }
      @media (max-width: 400px) {
        .mev-seg-btn { padding: 5px 2px; font-size: 11.5px; }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  // ========== 7. 下拉菜单与事件委托 ==========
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
      if (action === 'toggle-extra') {
        state.showExtra = !state.showExtra;
        return renderUI({ keepScroll: true, scrollToExtra: state.showExtra });
      }
      if (action === 'import-history') return triggerImportPicker();
      if (action === 'export-history') return exportHistoryBackup();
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
          const allM = activeEntry ? getMetrics(activeEntry, 'all') : null;
          const totalSteps =
            (allM && allM.totalSteps) ||
            (activeEntry && activeEntry.review && activeEntry.review.events ? activeEntry.review.events.length + 10 : 0);
          if (tryZeroRefreshJump(step, totalSteps, activeEntry) === 'jumped') {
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

  function ensureUIRoot() {
    if (!document.body) return null;
    if (!uiRoot || !document.body.contains(uiRoot)) {
      injectStyles();
      uiRoot = document.createElement('div');
      uiRoot.id = 'miai-ev-root';
      bindRootDelegation(uiRoot);
      document.body.appendChild(uiRoot);
    }
    return uiRoot;
  }

  // ========== 8. UI 渲染组件 ==========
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

  const renderSeg = (ariaLabel, items, dataAttr) =>
    `<div class="mev-seg" role="tablist" aria-label="${esc(ariaLabel)}">${items
      .map(
        ({ value, label, active }) =>
          `<button type="button" role="tab" aria-selected="${active}" class="mev-seg-btn${active ? ' active' : ''}" ${dataAttr}="${esc(value)}">${label}</button>`
      )
      .join('')}</div>`;

  const tierBadge = (item) =>
    item.lossPt === null ? (item.bad ? TIER_TAGS.blunder.replace('严重', '恶手') : '') : TIER_TAGS[item.tier] || '';

  function renderCurrentTab(entry, allM) {
    const m = state.scope === 'all' ? allM : getMetrics(entry, state.scope);
    const activeFilter = m.hasReward ? state.tierFilter : state.tierFilter === 'bad' ? 'bad' : 'all';

    const heroCards = m.hasReward
      ? [
          ['手均损失', fmt(m.meanLossPt, 3, 'pt'), `${m.n} 手平均`],
          ['总损失', fmt(m.totalLossPt, 2, 'pt'), `恶手占 ${fmt(m.badLossPt, 2, 'pt')}`],
          ['严重失误', `${m.ge06Count} 手`, `致命占 ${m.tiers.critical.count} 手`, m.ge06Count > 0 ? ' mev-neg' : ''],
        ]
      : [
          ['概率相似度评分', fmt(m.simScore, 1), '仅策略模型'],
          ['首选一致率', fmt(m.top1Rate, 1, '%'), `${m.top1Count}/${m.n}`],
          ['恶手率', fmt(m.miaiBadRate, 1, '%'), `${m.miaiBadCount} 手`, m.miaiBadCount > 0 ? ' mev-neg' : ''],
        ];

    const tiersHtml = m.hasReward
      ? `<div class="mev-tiers">${TIER_CARDS.map(
          ([k, label, cls]) =>
            `<div class="mev-tier${cls}"><div class="mev-tier-name">${label}</div><div class="mev-tier-num">${m.tiers[k].count}</div><div class="mev-tier-pt">${fmt(m.tiers[k].loss, 1)}pt</div></div>`
        ).join('')}</div>`
      : '';

    const filteredMistakes = m.mistakes.filter((item) => {
      if (!m.hasReward) return activeFilter === 'bad' ? item.bad : true;
      if (activeFilter === 'ge06') return item.lossPt >= 0.6;
      if (activeFilter === 'ge03') return item.lossPt >= 0.3;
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
            const lossTone = m.hasReward
              ? item.tier === 'critical' || item.tier === 'blunder'
                ? ' mev-neg'
                : item.tier === 'mistake'
                  ? ' mev-warn'
                  : ''
              : item.bad
                ? ' mev-neg'
                : '';
            const lossText = m.hasReward
              ? item.lossPt < 0.005 ? '0.00pt' : `-${item.lossPt.toFixed(2)}pt`
              : (() => {
                  const diff = Math.max(0, (item.bestP - item.playedP) * 100);
                  return diff < 0.5 ? '0%' : `-${diff.toFixed(0)}%`;
                })();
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
      ...(m.hasReward
        ? [
            { value: 'ge03', label: `≥0.3pt (${m.ge03Count})`, active: activeFilter === 'ge03' },
            { value: 'ge06', label: `≥0.6pt (${m.ge06Count})`, active: activeFilter === 'ge06' },
          ]
        : []),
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
      modelSortKey(a.items[0].bot, a.items[0].format).localeCompare(modelSortKey(b.items[0].bot, b.items[0].format))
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

    if (state.timeRange === 'custom') ensureCustomDateDefaults();

    const groupItems = activeGroup ? activeGroup.items : [];
    const bounds = buildTimeBounds(state.timeRange, state.dateStart, state.dateEnd);
    const list = groupItems.filter((x) => matchTimeBounds(x.savedAt, bounds));

    let count = 0, totalDecisions = 0, totalLossPt = 0, totalNormLossPt = 0;
    let ge03Games = 0, ge03Decisions = 0, totalGe03 = 0;
    for (const x of list) {
      const rawMean = numOrNull(x.meanLossPt);
      const rawTotal = numOrNull(x.totalLossPt);
      if (rawMean === null && rawTotal === null) continue;
      count += 1;
      const nVal = numOrNull(x.n, 1) || 0;
      const gameLoss = rawTotal !== null ? rawTotal : (rawMean || 0) * nVal;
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

    const timeSelectHtml = renderSelect({
      key: 'timerange',
      cls: `mev-nav-select${state.timeRange !== 'all' ? ' is-filtered' : ''}`,
      ariaLabel: '时间段筛选',
      options: Object.entries(TIME_RANGE_LABELS).map(([value, label]) => ({ value, label })),
      selectedValue: state.timeRange,
    });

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
      state.timeRange === 'custom'
        ? `<div class="mev-date-row"><input type="date" class="mev-date-input" data-date-start value="${esc(state.dateStart)}" aria-label="开始日期" /><span class="mev-date-sep">—</span><input type="date" class="mev-date-input" data-date-end value="${esc(state.dateEnd)}" aria-label="结束日期" /></div>`
        : '';

    const summaryHtml = `<div class="mev-hero">${[
      ['长期手均损失', fmt(avgMeanLoss, 3, 'pt'), classifyLongTermLevel(normMeanLoss)],
      ['场均损失', fmt(avgGameLoss, 2, 'pt'), avgDecisions !== null ? `场均 ${Math.round(avgDecisions)} 手` : '—'],
      ['场均失误', fmt(avgGe03, 1, ' 手'), `占总决策 ${fmt(ge03Rate, 1, '%')}`],
    ]
      .map((args) => renderCard(...args))
      .join('')}</div>`;

    const visibleList = list.slice(0, state.historyLimit);
    const remainingCount = list.length - visibleList.length;
    const rowsHtml = list.length
      ? `<div class="mev-list">${visibleList
          .map((x) => {
            const dt = numOrNull(x.savedAt) !== null ? new Date(x.savedAt) : null;
            const dateStr =
              dt && !Number.isNaN(dt.getTime())
                ? `${dt.getMonth() + 1}/${dt.getDate()} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
                : '—';
            const nVal = numOrNull(x.n, 1);
            const rawMean = numOrNull(x.meanLossPt);
            const rawTotal = numOrNull(x.totalLossPt);
            const rowMean = rawMean !== null ? rawMean : rawTotal !== null && nVal ? rawTotal / nVal : null;
            const rowTotal = rawTotal !== null ? rawTotal : rawMean !== null && nVal ? rawMean * nVal : null;
            const hasSim = numOrNull(x.simScore) !== null;
            const rightMain = rowMean !== null ? fmt(rowMean, 3, 'pt') : hasSim ? fmt(x.simScore, 1) : '—';
            const rightSub = rowMean !== null ? `总 ${fmt(rowTotal, 1, 'pt')}` : hasSim ? '仅策略' : '—';
            const g3 = numOrNull(x.ge03Count);
            const g6 = numOrNull(x.ge06Count);
            return `
              <div class="mev-item" style="cursor:default;">
                <a href="/r/${esc(encodeURIComponent(String(x.id || '')))}" style="text-decoration:none;color:inherit;flex:1;min-width:0;">
                  <div class="mev-item-act" style="margin-top:0;"><b>${esc(dateStr)}</b></div>
                  <div class="mev-meta-row" style="margin-top:3px;"><span>${nVal !== null ? `${Math.round(nVal)}手` : '—'}</span><span>失误 ${g3 !== null ? Math.round(g3) : '—'}</span><span>严重 ${g6 !== null ? Math.round(g6) : '—'}</span></div>
                </a>
                <div class="mev-item-right" style="display:flex;align-items:center;gap:6px;">
                  <div><div class="mev-loss-val">${rightMain}</div><div class="mev-loss-sub">${rightSub}</div></div>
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
      bodyHtml: `
        ${formatSwitchHtml}
        ${customDateHtml}
        ${summaryHtml}
        <div class="mev-section-row">
          <span class="mev-section-left"><span class="mev-section-title">复盘记录</span><span class="mev-sub">共 ${list.length} 局</span></span>
          <span class="mev-actions">${all.length ? `<button type="button" class="mev-link-btn" data-action="export-history">备份</button>` : ''}<button type="button" class="mev-link-btn" data-action="import-history">恢复</button></span>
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

    let headerLeftHtml = '', headerSelectHtml = '', tabsHtml = '', navRightSelectHtml = '', bodyHtml = '';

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
        const metric = allM.hasReward
          ? lossVal === null ? '' : lossVal < 0.0005 ? '0.000pt' : `-${lossVal.toFixed(3)}pt`
          : fmt(allM.simScore, 1);
        return renderFab('ready', metric ? `复盘分析 ${metric}` : '复盘分析', 'toggle', () => {
          state.panelOpen = true;
          renderUI({ restoreScroll: true });
        });
      }

      const playerName = getPlayerName(rev);
      const sameGameModels = Array.from(reviewCache.values())
        .filter((c) => isSameGameEntry(c, entry))
        .sort((a, b) =>
          modelSortKey(a.review.bot_name, resolveReviewFormat(a.review)).localeCompare(
            modelSortKey(b.review.bot_name, resolveReviewFormat(b.review))
          )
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
        <div class="mev-head">${headerLeftHtml}<div class="mev-head-right">${headerSelectHtml}<button type="button" class="mev-close" data-action="close" title="关闭">✕</button></div></div>
        <div class="mev-nav-bar"><div class="mev-primary-tabs"${homeMode ? '' : ' role="tablist"'}>${tabsHtml}</div>${navRightSelectHtml}</div>
        <div class="mev-body">${bodyHtml}</div>
      </div>
    `;

    const panelEl = root.querySelector('.mev-panel');
    positionPanel(panelEl, animateOpen);
    if (animateOpen) {
      for (const el of [panelEl, root.querySelector('.mev-backdrop')]) {
        if (!el) continue;
        el.classList.add('entering');
        el.addEventListener('animationend', () => el.classList.remove('entering'), { once: true });
      }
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

  // ========== 9. 初始化 ==========
  hookFetch();
  hookHistory();

  pageWin.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (openDropdown) closeDropdown();
    else if (state.panelOpen) {
      closePanel();
    }
  });

  pageWin.addEventListener('resize', () => {
    closeDropdown();
    if (!uiRoot || uiRoot.style.display === 'none') return;
    applyFabPosition(uiRoot.querySelector('.mev-fab'));
    positionPanel(uiRoot.querySelector('.mev-panel'), false);
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', handleRouteChange, { once: true });
  else handleRouteChange();
})();
