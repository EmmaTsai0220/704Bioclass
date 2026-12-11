/* ============================================================
   704 生物課 — 前端主程式
   功能：作業佈達、各組計分（角色權重）、籤筒、拖曳座位、訂正狀況即時同步
   ============================================================ */
(function () {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const DEMO = !CFG.GAS_URL;
  const PRESETS = CFG.POINT_PRESETS || [5, 10, 20, 30];
  const PW_KEY = 'bio704_pw';
  const DRAWN_KEY = 'bio704_drawn';
  const CYCLE = ['OK', '未訂正', '缺交', ''];
  const ROLES = ['教授', '研究員', '文書', '總務'];

  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    data: null,
    admin: false,
    password: '',
    tab: 'home',
    // 座位
    seatGrid: [], seatHistory: [], seatDirty: false, sortables: [], lastDragEnd: 0,
    // 籤筒
    drawn: loadDrawn(), drawResult: null,
    // 訂正狀況：等待寫回的變更
    pendingSub: {}, subTimer: null, subSaving: false,
  };

  /* ================= API ================= */
  async function api(action, payload, write) {
    if (DEMO) return demoApi(action, payload);
    let res;
    if (write) {
      // 用 text/plain 送 JSON，避免 CORS 預檢（GAS 不支援）
      res = await fetch(CFG.GAS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: action, payload: payload || {}, password: state.password }),
      });
    } else {
      const q = new URLSearchParams({ action: action, _: Date.now() });
      if (payload) q.set('payload', JSON.stringify(payload));
      res = await fetch(CFG.GAS_URL + '?' + q.toString(), { cache: 'no-store' });
    }
    if (!res.ok) throw new Error('連線失敗（HTTP ' + res.status + '）');
    const j = await res.json();
    if (!j.ok) {
      if (j.error === 'UNAUTHORIZED') {
        if (state.admin) setAdmin(false);
        throw new Error('密碼錯誤或已變更，請重新登入');
      }
      throw new Error(j.error);
    }
    return j.data;
  }

  // 上次讀到的資料先存在瀏覽器裡：打開網頁時先秒開舊資料，再背景更新成最新的
  const CACHE_KEY = 'bio704_cache_v1';
  function readCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch (e) { return null; }
  }
  function writeCache(d) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch (e) { /* 空間不足或無痕模式 */ }
  }
  function setSyncing(on) {
    document.body.classList.toggle('syncing', on);
    $('#refreshBtn').textContent = on ? '更新中…' : '重新整理';
  }

  async function load(manual) {
    if (manual && state.seatDirty && !confirm('座位還沒儲存，重新整理會放棄這些變更。確定嗎？')) return;
    const btn = $('#refreshBtn');
    btn.disabled = true;
    if (!state.data && !DEMO) {
      const cached = readCache();
      if (cached) { state.data = cached; renderAll(); }
    }
    setSyncing(true);
    try {
      await flushSubmissions();
      const fresh = await api('getAll');
      if (state.seatDirty && !manual) fresh.seats = state.data.seats;
      state.data = fresh;
      if (manual) { state.seatDirty = false; state.seatHistory = []; }
      renderAll();
      if (!DEMO) writeCache(fresh);
      if (manual) toast('已讀取最新資料');
    } catch (e) {
      toast(e.message, true);
      if (!state.data) $('#termLabel').textContent = '讀取失敗：' + e.message;
    } finally {
      btn.disabled = false;
      setSyncing(false);
    }
  }

  /* ================= 共用 ================= */
  function groupColor(groupName) {
    const i = state.data.groups.findIndex((g) => g.name === groupName);
    return i < 0 ? 'var(--st-blank)' : 'var(--g' + (i % 5) + ')';
  }
  function student(name) { return state.data.students.find((s) => s.name === name); }
  function weightOf(role) {
    const w = state.data.weights[role];
    return w == null ? 1 : w;
  }
  function round1(n) { return Math.round(n * 10) / 10; }
  function fmt(n) { return Number.isInteger(n) ? String(n) : n.toFixed(1); }
  function signed(n) { return (n > 0 ? '+' : '') + fmt(n); }
  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  let toastTimer;
  function toast(msg, isError, action) {
    const t = $('#toast');
    $('#toastMsg').textContent = msg;
    const btn = $('#toastAction');
    if (action) {
      btn.textContent = action.label;
      btn.hidden = false;
      btn.onclick = () => { t.classList.remove('show'); action.run(); };
    } else {
      btn.hidden = true;
      btn.onclick = null;
    }
    t.classList.toggle('error', !!isError);
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), action ? 6000 : (isError ? 4500 : 2500));
  }

  function renderAll() {
    renderHeader();
    renderHome();
    if (!state.seatDirty) state.seatGrid = clone(state.data.seats);
    renderSeats();
    renderGroups();
    renderDrawPool();
    renderDrawResult();
    renderSubmit();
    renderShop();
    renderBoardBlock();
  }

  /* ================= 頂部 ================= */
  function renderHeader() {
    $('#className').textContent = CFG.CLASS_NAME || '704 生物課';
    document.title = CFG.CLASS_NAME || '704 生物課';
    const sc = state.data.scores;
    $('#termLabel').textContent = sc.term + '，' + sc.startedAt + ' 起計分' + (DEMO ? '（示範模式）' : '');
  }

  /* ================= 作業與分數 ================= */
  function renderHome() {
    const hw = state.data.homework || {};
    $('#hwCurrent').textContent = hw.current ? hw.current.text : '尚未佈達作業';
    $('#hwCurrentDate').textContent = hw.current ? hw.current.date + ' 佈達' : '';
    $('#hwPrevious').textContent = hw.previous ? hw.previous.text : '沒有紀錄';
    $('#hwPrevDate').textContent = hw.previous ? '（' + hw.previous.date + '）' : '';
    renderScores();
  }

  function rule() { return state.data.hwCheckRule || { full: 30, perMissing: 20, alert: 3 }; }
  function checkScore(n) { return rule().full - rule().perMissing * n; }
  function checks() { const c = state.data.hwChecks; return c && !c.error ? c : { records: [], counts: {} }; }
  function currentLabel() { return $('#checkLabel').value.trim() || defaultLabel(); }
  function defaultLabel() { const d = new Date(); return (d.getMonth() + 1) + '/' + d.getDate() + ' 作業'; }

  function renderScores() {
    const sc = state.data.scores;
    const totals = state.data.groups.map((g) => sc.totals[g.name] || 0);
    const max = Math.max(1, ...totals);
    const top = Math.max(...totals);
    const w = state.data.weights;
    const r = rule();
    $('#scoreSince').textContent = '加分會乘上角色權重：教授 ×' + w['教授'] + '、研究員 ×' + w['研究員'] +
      '、文書 ×' + w['文書'] + '、總務 ×' + w['總務'];
    $('#checkRule').textContent = '作業全數完成 +' + r.full + '；每一人未完成少 ' + r.perMissing +
      ' 分（1 人 = ' + signed(checkScore(1)) + '、2 人 = ' + signed(checkScore(2)) + '、3 人 = ' + signed(checkScore(3)) + '）';

    const label = currentLabel();
    const recs = checks().records;
    $('#groupCards').innerHTML = state.data.groups.map((g, i) => {
      const total = totals[i];
      const count = Object.values(g.members).filter(Boolean).length;
      const lead = top > 0 && total === top;
      const done = recs.filter((x) => !x.undone && x.group === g.name && x.label === label);
      const last = done[done.length - 1];
      const status = last
        ? '「' + esc(label) + '」<b>' + (last.missing.length ? last.missing.join('、') + ' 號未完成' : '全數完成') +
          ' ' + signed(last.delta) + '</b> <button type="button" class="linkish undo-check" data-id="' + esc(last.id) + '">撤銷</button>'
        : '';
      return '<div class="gcard' + '' + '" style="--g:' + groupColor(g.name) + '">' +
        '<div class="gcard-head"><h3>' + esc(g.name) + '<small>' + count + ' 人</small></h3>' +
        '<span class="gtotal">' + fmt(total) + '</span></div>' +
        '<div class="score-track"><div class="score-bar" style="width:' + Math.max(0, total / max * 100) + '%"></div></div>' +
        '<p class="gstatus admin-text">' + (state.admin ? status : '') + '</p>' +
        '<div class="gactions">' +
          '<button type="button" class="pt-btn act-full" data-group="' + esc(g.name) + '">作業全數完成 +' + r.full + '</button>' +
          '<button type="button" class="pt-btn act-miss" data-group="' + esc(g.name) + '">作業未完成</button>' +
          '<button type="button" class="pt-btn act-pts" data-group="' + esc(g.name) + '">其他加分</button>' +
        '</div></div>';
    }).join('');

    // 最近加分紀錄
    const hwIds = new Set(recs.map((x) => x.id));
    const allLog = sc.log || [];
    const log = state.showAllLog ? allLog : allLog.slice(0, 20);
    $('#scoreLog').innerHTML = log.length ? log.map((x) =>
      '<li class="' + (x.undone ? 'undone' : '') + '"><span>' + esc(x.time) + '</span>' +
      '<span><b>' + esc(x.group) + '</b> ' + esc(x.student || '') +
      (x.role && x.role !== '全組' ? '（' + esc(x.role) + ' ×' + x.weight + '）' : '') +
      ' <b>' + signed(x.delta) + '</b> ' + esc(state.admin || !hwIds.has(x.id) ? (x.reason || '') : (x.reason || '').split('：')[0]) + '</span>' +
      (state.admin && !x.undone ? '<button type="button" class="linkish undo" data-id="' + esc(x.id) + '"' +
        (hwIds.has(x.id) ? ' data-hw="1"' : '') + '>撤銷</button>' : '') +
      '</li>'
    ).join('') : '<li>這個段考還沒有加分紀錄</li>';
    const more = $('#scoreLogMore');
    more.hidden = allLog.length <= 20;
    more.textContent = state.showAllLog ? '只顯示最近 20 筆' : '顯示全部 ' + allLog.length + ' 筆';

    renderMissStats();
    if (state.data.shop) { renderShopBalances(); updateOrderSummary(); }
    renderCheckMatrix();
    renderBoostHint();

    // 計分設定
    if (!$('#newTermName').value) $('#newTermName').placeholder = suggestNextTerm(sc.term) || '例如：第三次段考';
    $('#totalsForm').innerHTML = state.data.groups.map((g) =>
      '<label style="--g:' + groupColor(g.name) + '">' + esc(g.name) +
      '<input type="number" step="0.1" data-group="' + esc(g.name) + '" value="' + (sc.totals[g.name] || 0) + '"></label>'
    ).join('');
    const hist = state.data.history || [];
    $('#historyList').innerHTML = hist.slice().reverse().map((h) =>
      '<li><b>' + esc(h.term) + '</b>（' + esc(h.from) + '～' + esc(h.to) + '）：' +
      Object.keys(h.totals).map((k) => esc(k) + ' ' + fmt(h.totals[k])).join('、') + '</li>'
    ).join('');
  }

  // 每位同學本段考累計幾次沒寫
  function renderMissStats() {
    const c = checks();
    const alert = rule().alert;
    $('#missStatsHint').textContent = (c.error ? '讀不到紀錄：' + c.error : '本段考累計，達 ' + alert + ' 次會標紅');
    const labelsOf = {};
    c.records.filter((x) => !x.undone).forEach((x) => x.missing.forEach((no) => {
      (labelsOf[no] = labelsOf[no] || []).push(x.label);
    }));
    const rows = Object.keys(c.counts).map(Number)
      .map((no) => ({ no: no, n: c.counts[no], s: state.data.students.find((x) => x.no === no) }))
      .sort((a, b) => b.n - a.n || a.no - b.no);
    $('#missStats').innerHTML = rows.length ? rows.map((r) =>
      '<li class="' + (r.n >= alert ? 'alert' : '') + '"><span class="no">' + r.no + '</span>' +
      '<span class="name">' + esc(r.s ? r.s.name : '') + '</span>' +
      '<span class="labels" title="' + esc((labelsOf[r.no] || []).join('、')) + '">' + esc((labelsOf[r.no] || []).join('、')) + '</span>' +
      '<span class="cnt">' + r.n + ' 次</span></li>'
    ).join('') : '<li class="empty"><span class="empty">目前大家都有完成作業</span></li>';
  }

  // 各組每次作業檢查的結果表
  function renderCheckMatrix() {
    const recs = checks().records.filter((x) => !x.undone);
    const labels = [];
    recs.forEach((x) => { if (labels.indexOf(x.label) < 0) labels.push(x.label); });
    const groups = state.data.groups;
    if (!labels.length) {
      $('#checkMatrix').innerHTML = '<tbody><tr><td class="none">還沒有作業檢查紀錄</td></tr></tbody>';
      return;
    }
    const head = '<thead><tr><th scope="col">作業</th>' + groups.map((g) =>
      '<th scope="col" style="--g:' + groupColor(g.name) + '">' + esc(g.name) + '</th>').join('') + '</tr></thead>';
    const body = '<tbody>' + labels.slice().reverse().map((lb) =>
      '<tr><th scope="row">' + esc(lb) + '</th>' + groups.map((g) => {
        const list = recs.filter((x) => x.label === lb && x.group === g.name);
        const x = list[list.length - 1];
        if (!x) return '<td class="none">—</td>';
        if (!x.missing.length) return '<td class="full">全數完成<small>' + signed(x.delta) + '</small></td>';
        const who = state.admin ? x.missing.join('、') + ' 號' : x.missing.length + ' 人未完成';
        return '<td class="part">' + esc(who) + '<small>' + signed(x.delta) + '</small></td>';
      }).join('') + '</tr>'
    ).join('') + '</tbody>';
    $('#checkMatrix').innerHTML = head + body;
  }

  /* ================= 調整分組 ================= */
  const GE_SLOTS = ['教授', '研究員', '文書1', '文書2', '總務'];
  function openGroupEditor() {
    state.groupEdit = clone(state.data.groups).map((g) => ({ name: g.name, from: g.name, members: Object.assign({ 教授: '', 研究員: '', 文書1: '', 文書2: '', 總務: '' }, g.members) }));
    $('#groupList').hidden = true;
    $('#groupEditor').hidden = false;
    $('#groupEditBtn').hidden = true;
    drawGroupEditor();
  }
  function closeGroupEditor() {
    (state.geSortables || []).forEach((x) => x.destroy());
    state.geSortables = [];
    state.groupEdit = null;
    $('#groupList').hidden = false;
    $('#groupEditor').hidden = true;
    $('#groupEditBtn').hidden = false;
  }
  function geCard(name) {
    const s = state.data.students.find((x) => x.name === name);
    return '<div class="ge-card" data-name="' + esc(name) + '"><span class="no">' + (s ? s.no : '') + '</span>' + esc(name) + '</div>';
  }
  function drawGroupEditor() {
    const ge = state.groupEdit;
    $('#groupEditBoard').innerHTML = ge.map((g, i) =>
      '<div class="ge-group" style="--g:var(--g' + (i % 5) + ')">' +
        '<div class="ge-group-head"><input type="text" class="ge-name" data-gi="' + i + '" maxlength="10" value="' + esc(g.name) + '" aria-label="組名">' +
        '<button type="button" class="linkish ge-del" data-gi="' + i + '">刪除</button></div>' +
        GE_SLOTS.map((slot) => '<div class="ge-row"><span class="ge-role">' + slot + '</span>' +
          '<div class="ge-slot" data-gi="' + i + '" data-slot="' + slot + '">' + (g.members[slot] ? geCard(g.members[slot]) : '') + '</div></div>').join('') +
      '</div>').join('');
    const used = new Set();
    ge.forEach((g) => GE_SLOTS.forEach((s) => { if (g.members[s]) used.add(g.members[s]); }));
    $('#groupEditTray').innerHTML = state.data.students.filter((s) => !used.has(s.name)).map((s) => geCard(s.name)).join('');
    setupGroupSortables();
    checkGroupEdit();
  }

  // 拖曳：每一格只放一張卡，拖進有人的格子就互換（跟座位表一樣）
  function setupGroupSortables() {
    (state.geSortables || []).forEach((x) => x.destroy());
    state.geSortables = [];
    if (!window.Sortable) return;
    const base = {
      group: 'ge', animation: 150, delay: 120, delayOnTouchOnly: true,
      ghostClass: 'sortable-ghost', chosenClass: 'sortable-chosen',
      emptyInsertThreshold: 24,
      onEnd: () => { readGroupEditFromDom(); drawGroupEditor(); },
    };
    $$('#groupEditBoard .ge-slot').forEach((slot) => {
      state.geSortables.push(Sortable.create(slot, Object.assign({}, base, {
        onAdd: (evt) => {
          Array.from(evt.to.children).filter((c) => c !== evt.item).forEach((c) => evt.from.appendChild(c));
        },
      })));
    });
    state.geSortables.push(Sortable.create($('#groupEditTray'), base));
  }
  function readGroupEditFromDom() {
    $$('#groupEditBoard .ge-slot').forEach((slot) => {
      const card = slot.querySelector('.ge-card');
      state.groupEdit[Number(slot.dataset.gi)].members[slot.dataset.slot] = card ? card.dataset.name : '';
    });
  }

  function checkGroupEdit() {
    const ge = state.groupEdit;
    const used = {};
    ge.forEach((g) => GE_SLOTS.forEach((s) => { if (g.members[s]) used[g.members[s]] = true; }));
    const missing = state.data.students.filter((s) => !used[s.name]).map((s) => s.no + ' ' + s.name);
    const names = ge.map((g) => g.name.trim());
    const errs = [];
    if (names.some((n) => !n)) errs.push('有組名是空的');
    if (names.some((n, i) => n && names.indexOf(n) !== i)) errs.push('組名重複了');
    const msg = $('#groupEditMsg');
    msg.innerHTML = errs.length ? '<span class="error">' + errs.join('、') + '</span>'
      : missing.length ? '還沒分到組：' + missing.map(esc).join('、') : '<span class="ok-text">全班都有分到組。</span>';
    $('#groupSaveBtn').disabled = errs.length > 0;
  }
  async function saveGroupEdit() {
    const ge = state.groupEdit;
    const oldNames = state.data.groups.map((g) => g.name);
    const removed = oldNames.filter((n) => !ge.some((g) => g.from === n));
    const withPts = removed.filter((n) => (state.data.scores.totals[n] || 0) !== 0);
    const renamed = ge.filter((g) => g.from && g.from !== g.name.trim()).map((g) => g.from + ' → ' + g.name.trim());
    let msg = '確定儲存新的分組嗎？';
    if (renamed.length) msg += '\n\n改組名（分數會保留）：' + renamed.join('、');
    if (withPts.length) msg += '\n\n⚠ 會刪除有分數的組：' + withPts.map((n) => n + '（' + state.data.scores.totals[n] + ' 分）').join('、') + '，這些分數會一起消失。';
    if (!confirm(msg)) return;
    const btn = $('#groupSaveBtn');
    btn.disabled = true;
    try {
      const res = await api('saveGroups', { groups: ge.map((g) => ({ name: g.name.trim(), from: g.from || '', members: g.members })) }, true);
      state.data = res;
      closeGroupEditor();
      state.drawn.fair = { count: 0, seen: [], last: '' };
      saveDrawn();
      if (!state.seatDirty) state.seatGrid = clone(state.data.seats);
      renderAll();
      if (!DEMO) writeCache(res);
      toast('分組已儲存');
    } catch (e) {
      toast('儲存失敗：' + e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  /* ================= 兌換商店 ================= */
  // 帳本：目前段考（目前分組＋目前總分），或已封存的段考（當時的分組＋當時的總分）
  function shopData() { return state.data.shop || { items: [], spent: {}, counts: {}, log: [], wallets: [] }; }
  function shopItems() { return shopData().items.filter((it) => !it.hidden); }
  function ledger() {
    const sh = shopData();
    const w = state.shopWallet ? (sh.wallets || []).find((x) => x.id === state.shopWallet) : null;
    if (state.shopWallet && !w) state.shopWallet = '';
    if (w) {
      return { wallet: w.id, term: w.term, groups: w.groups, totals: w.totals, spent: w.spent, counts: w.counts, log: w.log,
               color: (g) => { const i = w.groups.indexOf(g); return i < 0 ? 'var(--st-blank)' : 'var(--g' + (i % 5) + ')'; } };
    }
    return { wallet: '', term: state.data.scores.term, groups: state.data.groups.map((g) => g.name), totals: state.data.scores.totals,
             spent: sh.spent, counts: sh.counts, log: sh.log, color: groupColor };
  }
  function balanceOf(g) {
    const L = ledger();
    return round1((L.totals[g] || 0) - (L.spent[g] || 0));
  }
  function cartCost(g) {
    const c = (state.shopCart || {})[g] || {};
    return round1(shopItems().reduce((t, it) => t + it.price * (c[it.id] || 0), 0));
  }

  function renderWalletTabs() {
    const ws = shopData().wallets || [];
    const box = $('#walletTabs');
    box.hidden = !ws.length;
    if (!ws.length) return;
    const tabs = [{ id: '', label: state.data.scores.term + '（目前）' }].concat(ws.map((w) => ({ id: w.id, label: w.term })));
    box.innerHTML = '<span class="wallet-label">用哪一次段考的點數：</span>' + tabs.map((t) =>
      '<button type="button" class="wallet-tab" data-w="' + esc(t.id) + '" aria-pressed="' + (t.id === (state.shopWallet || '')) + '">' + esc(t.label) + '</button>').join('');
    const L = ledger();
    const w = L.wallet ? ws.find((x) => x.id === L.wallet) : null;
    $('#walletNote').textContent = w
      ? '正在用「' + w.term + '」的點數兌換：分組與總分是那次段考結束時（' + w.to + '）的樣子。'
      : '';
  }

  function renderShop() {
    if (!state.data || !state.data.shop) return;
    state.shopCart = state.shopCart || {};
    renderWalletTabs();
    renderShopBalances();
    const items = shopItems();
    $('#shopMenu').innerHTML = items.length
      ? items.map((it) => '<li><span>' + esc(it.name) + '</span><b>' + fmt(it.price) + ' 點</b></li>').join('')
      : '<li class="empty">還沒有商品</li>';
    renderOrderTable();
    renderShopStats();
    renderShopLog();
    if (!state.shopEditing) renderShopEditor();
  }

  function renderShopBalances() {
    const L = ledger();
    $('#shopBalTitle').textContent = (L.wallet ? L.term + ' ' : '') + '各組餘額';
    $('#shopBalances').innerHTML = L.groups.map((g) => {
      const total = L.totals[g] || 0;
      const spent = L.spent[g] || 0;
      return '<div class="bal" style="--g:' + L.color(g) + '"><h3>' + esc(g) + '</h3>' +
        '<div class="bal-num">' + fmt(balanceOf(g)) + '<small> 點</small></div>' +
        '<p>總分 ' + fmt(total) + '　已兌換 ' + fmt(spent) + '</p></div>';
    }).join('');
  }

  // 兌換登記表：列 = 組別，欄 = 品項；輸入數量時只更新數字，不重畫（才不會打斷輸入）
  function renderOrderTable() {
    const items = shopItems();
    const L = ledger();
    const t = $('#shopOrder');
    if (!items.length) {
      t.innerHTML = '<tbody><tr><td class="empty">先在下方「編輯品項與單價」新增商品。</td></tr></tbody>';
      $('#shopRedeemBtn').disabled = true;
      return;
    }
    const head = '<thead><tr><th scope="col">組別</th>' +
      items.map((it) => '<th scope="col">' + esc(it.name) + '<small>' + fmt(it.price) + ' 點</small></th>').join('') +
      '<th scope="col">花費</th><th scope="col">兌換後餘額</th></tr></thead>';
    const body = '<tbody>' + L.groups.map((g) => {
      const c = state.shopCart[g] || {};
      return '<tr style="--g:' + L.color(g) + '"><th scope="row">' + esc(g) +
        '<small class="bal-now" data-bal="' + esc(g) + '"></small></th>' +
        items.map((it) => '<td><input type="number" min="0" max="999" step="1" inputmode="numeric" class="qty" data-g="' + esc(g) +
          '" data-i="' + esc(it.id) + '" value="' + (c[it.id] || '') + '" aria-label="' + esc(g + ' ' + it.name + ' 數量') + '"></td>').join('') +
        '<td class="num cost" data-cost="' + esc(g) + '"></td><td class="num after" data-after="' + esc(g) + '"></td></tr>';
    }).join('') + '</tbody>';
    const foot = '<tfoot><tr><th scope="row">本次數量</th>' +
      items.map((it) => '<td class="num" data-sum="' + esc(it.id) + '"></td>').join('') +
      '<td class="num" id="shopCostSum"></td><td></td></tr></tfoot>';
    t.innerHTML = head + body + foot;
    updateOrderSummary();
  }

  function updateOrderSummary() {
    if (!$('#shopOrder').querySelector('input')) return;
    const items = shopItems();
    const L = ledger();
    let any = false, bad = [], sumCost = 0;
    L.groups.forEach((g) => {
      const cost = cartCost(g);
      const after = round1(balanceOf(g) - cost);
      sumCost += cost;
      if (cost > 0) any = true;
      if (after < 0) bad.push(g);
      const set = (sel, txt, cls) => { const el = $('#shopOrder [' + sel + '="' + g + '"]'); if (el) { el.textContent = txt; el.className = cls; } };
      set('data-bal', '餘額 ' + fmt(balanceOf(g)), 'bal-now');
      set('data-cost', cost ? fmt(cost) : '—', 'num cost');
      set('data-after', fmt(after), 'num after' + (after < 0 ? ' neg' : cost ? ' changed' : ''));
    });
    items.forEach((it) => {
      const n = L.groups.reduce((t, g) => t + (((state.shopCart[g] || {})[it.id]) || 0), 0);
      const el = $('#shopOrder [data-sum="' + it.id + '"]');
      if (el) el.textContent = n ? n : '—';
    });
    const cs = $('#shopCostSum'); if (cs) cs.textContent = sumCost ? fmt(round1(sumCost)) : '—';
    const msg = $('#shopOrderMsg');
    msg.textContent = bad.length ? bad.join('、') + '的餘額不夠，請減少數量' : '';
    msg.classList.toggle('error', bad.length > 0);
    $('#shopRedeemBtn').disabled = !any || bad.length > 0;
  }

  function renderShopStats() {
    const sh = shopData();
    const L = ledger();
    const items = sh.items.filter((it) => !it.hidden || Object.values(L.counts[it.id] || {}).some((n) => n > 0));
    const groups = L.groups;
    if (!items.length) { $('#shopStats').innerHTML = '<tbody><tr><td class="empty">還沒有商品</td></tr></tbody>'; return; }
    const head = '<thead><tr><th scope="col">品項</th>' +
      groups.map((g) => '<th scope="col" style="--g:' + L.color(g) + '" class="gh">' + esc(g) + '</th>').join('') +
      '<th scope="col">合計</th></tr></thead>';
    const body = '<tbody>' + items.map((it) => {
      const c = L.counts[it.id] || {};
      const total = groups.reduce((t, g) => t + (c[g] || 0), 0);
      return '<tr><th scope="row">' + esc(it.name) + (it.hidden ? '<small>已下架</small>' : '<small>' + fmt(it.price) + ' 點</small>') + '</th>' +
        groups.map((g) => '<td class="num">' + (c[g] || '—') + '</td>').join('') +
        '<td class="num total">' + total + '</td></tr>';
    }).join('') + '</tbody>';
    const foot = '<tfoot><tr><th scope="row">已兌換點數</th>' +
      groups.map((g) => '<td class="num">' + (L.spent[g] ? fmt(L.spent[g]) : '—') + '</td>').join('') +
      '<td class="num total">' + fmt(round1(groups.reduce((t, g) => t + (L.spent[g] || 0), 0))) + '</td></tr></tfoot>';
    $('#shopStats').innerHTML = head + body + foot;
    $('#shopStatsHint').textContent = '「' + L.term + '」各組已兌換的數量。';
  }

  function renderShopLog() {
    const log = ledger().log || [];
    $('#shopLog').innerHTML = log.length ? log.map((x) =>
      '<li class="' + (x.undone ? 'undone' : '') + '"><span>' + esc(x.time) + '</span><span><b>' + esc(x.group) + '</b> ' +
      x.lines.map((l) => esc(l[1]) + ' ×' + l[3]).join('、') + '　<b>−' + fmt(x.cost) + '</b></span>' +
      (state.admin && !x.undone ? '<button type="button" class="linkish undo-redeem" data-id="' + esc(x.id) + '">撤銷</button>' : '') + '</li>'
    ).join('') : '<li>這次段考還沒有兌換紀錄</li>';
  }

  // 品項編輯
  function renderShopEditor() {
    state.shopEdit = shopItems().map((it) => ({ id: it.id, name: it.name, price: it.price }));
    drawShopEditor();
  }
  function drawShopEditor() {
    $('#shopEditor').innerHTML = state.shopEdit.length ? state.shopEdit.map((it, i) =>
      '<div class="edit-row"><input type="text" maxlength="20" class="ed-name" data-k="' + i + '" value="' + esc(it.name) + '" placeholder="品項名稱" aria-label="品項名稱">' +
      '<label class="ed-price"><input type="number" min="1" step="1" class="ed-pr" data-k="' + i + '" value="' + (it.price === '' ? '' : it.price) + '" aria-label="單價"> 點</label>' +
      '<button type="button" class="linkish ed-del" data-k="' + i + '">刪除</button></div>'
    ).join('') : '<p class="empty">目前沒有品項，按「新增品項」開始。</p>';
  }
  async function saveShopItems() {
    const items = state.shopEdit.filter((it) => String(it.name).trim() || it.price !== '');
    const btn = $('#shopSaveItemsBtn');
    btn.disabled = true;
    try {
      const res = await api('saveShopItems', { items: items.map((it) => ({ id: it.id, name: it.name, price: Number(it.price) })) }, true);
      state.data.shop = res.shop;
      state.shopEditing = false;
      // 購物車裡已不存在的品項拿掉
      const ids = shopItems().map((it) => it.id);
      Object.keys(state.shopCart || {}).forEach((g) => Object.keys(state.shopCart[g]).forEach((id) => { if (ids.indexOf(id) < 0) delete state.shopCart[g][id]; }));
      renderShop();
      toast('品項已儲存');
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; }
  }

  async function redeem() {
    const L = ledger();
    const orders = L.groups.map((g) => ({
      group: g,
      lines: shopItems().map((it) => ({ id: it.id, qty: ((state.shopCart[g] || {})[it.id]) || 0 })).filter((l) => l.qty > 0),
    })).filter((o) => o.lines.length);
    if (!orders.length) return;
    const summary = orders.map((o) => o.group + ' ' + cartCost(o.group) + ' 點').join('、');
    if (!confirm('確定用「' + L.term + '」的點數兌換？\n' + summary)) return;
    const btn = $('#shopRedeemBtn');
    btn.disabled = true;
    btn.textContent = '兌換中…';
    try {
      const wallet = L.wallet;
      const res = await api('redeem', { orders: orders, wallet: wallet || undefined }, true);
      state.data.shop = res.shop;
      state.shopCart = {};
      renderShop();
      toast('兌換完成：' + summary, false, { label: '全部撤銷', run: () => undoRedeem(res.ids, wallet) });
    } catch (e) {
      toast('兌換失敗：' + e.message, true);
    } finally {
      btn.textContent = '確認兌換';
      updateOrderSummary();
    }
  }

  async function undoRedeem(ids, wallet) {
    try {
      let res;
      for (const id of ids) res = await api('undoRedeem', { id: id, wallet: wallet || undefined }, true);
      state.data.shop = res.shop;
      renderShop();
      toast('已撤銷兌換');
    } catch (e) { toast('撤銷失敗：' + e.message, true); }
  }

  /* ================= 段考結算排行榜 ================= */
  const AWARD_KEY = 'bio704_board_awarded';
  function bonusFor(rank) {
    const el = $('#bonus' + rank);
    const v = el ? Number(el.value) : 0;
    return v > 0 ? round1(v) : 0;
  }

  function boardHtml(b, big) {
    const v = (r) => (b.basis === 'avg' ? r.avg : r.sum);
    const label = b.basis === 'avg' ? '差距平均' : '差距加總';
    // 差距分數只有正數才顯示
    const valTxt = (r) => (v(r) > 0 ? label + ' <b>+' + fmt(v(r)) + '</b>' : '');
    const hitsHtml = (b.hits.length ? '<ul class="hit-list' + (big ? ' big' : ' small') + '">' + b.hits.map((s) =>
        '<li style="--g:' + groupColor(s.group) + '">' + esc(s.name) + '<small>' + esc(s.group) + '</small></li>').join('') + '</ul>'
        : '<span class="empty">這次還沒有人達標，下次加油！</span>');
    if (!big) {
      return '<div class="reveal-actions small">' +
          '<button type="button" class="linkish" data-reveal="all">全部揭曉</button>' +
          '<button type="button" class="linkish" data-reveal="reset">重新蓋牌</button>' +
          '<span class="reveal-hint">點卡片翻開名次</span></div>' +
        '<ol class="board-compact">' + b.rows.map((r) =>
        '<li><button type="button" class="bc rc-card r' + r.rank + '" style="--g:' + groupColor(r.group) + '" aria-pressed="false" aria-label="第 ' + r.rank + ' 名，點一下揭曉">' +
          '<span class="bc-rank">' + r.rank + '</span>' +
          '<span class="bc-cover">？</span>' +
          '<span class="bc-main"><span class="bc-group">' + esc(r.group) + '</span>' +
          '<span class="bc-meta">' + (valTxt(r) ? valTxt(r) + '　' : '') + '達標 ' + r.hitCount + '/' + r.count + '</span></span>' +
          (r.bonus ? '<span class="bc-bonus">+' + r.bonus + '</span>' : '') +
        '</button></li>').join('') + '</ol>' +
        '<div class="reveal-hits compact" data-hits-hidden="true">' +
          '<button type="button" class="reveal-hits-cover" data-reveal="hits">達標名單（' + b.hits.length + ' 人）　點一下揭曉</button>' +
          '<div class="reveal-hits-body board-hits"><span class="board-hits-label">達標名單（' + b.hits.length + ' 人）</span>' + hitsHtml + '</div>' +
        '</div>';
    }
    // 投影版：同一列的卡片，一開始全部蓋牌，點一下才翻開
    return '<div class="reveal-actions">' +
        '<button type="button" class="btn ghost" data-reveal="all">全部揭曉</button>' +
        '<button type="button" class="btn ghost" data-reveal="reset">重新蓋牌</button>' +
        '<span class="reveal-hint">點卡片翻開名次</span></div>' +
      '<ol class="reveal-row" style="--n:' + b.rows.length + '">' + b.rows.map((r, i) =>
        '<li><button type="button" class="rc rc-card r' + r.rank + '" data-i="' + i + '" style="--g:' + groupColor(r.group) + '" aria-pressed="false" aria-label="第 ' + r.rank + ' 名，點一下揭曉">' +
          '<span class="rc-rank">' + r.rank + '<small>名</small></span>' +
          '<span class="rc-cover">?</span>' +
          '<span class="rc-body">' +
            '<span class="rc-group">' + esc(r.group) + '</span>' +
            '<span class="rc-meta">達標 ' + r.hitCount + ' / ' + r.count + ' 人</span>' +
            (valTxt(r) ? '<span class="rc-meta">' + valTxt(r) + '</span>' : '') +
            (r.bonus ? '<span class="rc-bonus">+' + r.bonus + '</span>' : '') +
          '</span>' +
        '</button></li>').join('') + '</ol>' +
      '<div class="reveal-hits" data-hits-hidden="true">' +
        '<button type="button" class="reveal-hits-cover" data-reveal="hits">達標名單（' + b.hits.length + ' 人）　點一下揭曉</button>' +
        '<div class="reveal-hits-body"><h3 class="board-sub">達標名單（' + b.hits.length + ' 人）</h3>' + hitsHtml + '</div>' +
      '</div>';
  }

  function renderBoardBlock() {
    const b = state.data && state.data.board;
    $('#boardBlock').hidden = !b;
    if (!b) return;
    $('#boardBlockTitle').textContent = b.title;
    $('#boardBlockMeta').textContent = b.date + ' 公布　依' + (b.basis === 'avg' ? '差距平均' : '差距加總') + '排名' +
      (b.awarded ? '　排名獎勵已加進總分' : '');
    $('#boardBlockBody').innerHTML = boardHtml(b, false);
  }

  function openBoardBig(b) {
    if (!b) return;
    $('#boardBigBody').innerHTML = '<h2 class="board-big-title">' + esc(b.title) + '</h2>' + boardHtml(b, true);
    $('#boardBig').hidden = false;
    document.body.classList.add('big-open');
    $('#boardBigClose').focus();
  }
  function closeBoardBig() {
    $('#boardBig').hidden = true;
    document.body.classList.remove('big-open');
  }

  async function awardBoard() {
    const b = state.gapBoard;
    if (!b) return;
    const winners = b.rows.filter((r) => r.bonus > 0);
    if (!winners.length) { toast('請先設定排名獎勵的分數'); return; }
    let done = '';
    try { done = localStorage.getItem(AWARD_KEY) || ''; } catch (e) { /* ignore */ }
    const msg = (done === b.title ? '「' + b.title + '」好像已經發放過獎勵了，確定還要再發一次嗎？\n\n' : '') +
      '確定要發放排名獎勵？\n' + winners.map((r) => '第 ' + r.rank + ' 名 ' + r.group + ' +' + r.bonus).join('\n');
    if (!confirm(msg)) return;
    $('#boardAwardBtn').disabled = true;
    const res = await addPoints(winners.map((r) => ({ group: r.group, role: '全組', base: r.bonus, reason: b.title + '第' + r.rank + '名' })));
    $('#boardAwardBtn').disabled = false;
    if (!res) return;
    b.awarded = true;
    try { localStorage.setItem(AWARD_KEY, b.title); } catch (e) { /* ignore */ }
    $('#boardMsg').textContent = '已發放：' + winners.map((r) => r.group + ' +' + r.bonus).join('、') + '。要撤銷可以到「最近加分紀錄」。';
    // 已經公布的同一份排行榜，順便標記「已加進總分」
    if (state.data.board && state.data.board.title === b.title) publishBoard(true);
  }

  async function publishBoard(silent) {
    const b = state.gapBoard;
    if (!b) return;
    if (!silent && state.data.board && !confirm('網站上已經有排行榜「' + state.data.board.title + '」，要換成這一份嗎？')) return;
    try {
      const res = await api('saveBoard', { board: b }, true);
      state.data.board = res.board;
      renderBoardBlock();
      if (!silent) toast('排行榜已公布在「加分」頁');
    } catch (e) { toast('公布失敗：' + e.message, true); }
  }

  async function removeBoard() {
    if (!confirm('要把排行榜從網站上移除嗎？（已經發放的加分不會被收回）')) return;
    try {
      await api('saveBoard', { board: null }, true);
      state.data.board = null;
      renderBoardBlock();
      toast('已移除排行榜');
    } catch (e) { toast(e.message, true); }
  }

  /* ================= 目標差距計算 ================= */
  const GAP_KEY = 'bio704_gap_input';

  // 每一行找：座號（第一個整數）、姓名（中文字）、差距（最後一個數字，可為負數或小數）
  function parseGaps(text) {
    const byNo = {}, byName = {};
    state.data.students.forEach((s) => { byNo[s.no] = s; byName[s.name] = s; });
    const found = {};
    const unknown = [];
    text.split(/\r?\n/).forEach((line) => {
      const raw = line.trim();
      if (!raw) return;
      const cells = raw.split(/\t|,|，|\s+/).map((c) => c.trim()).filter(Boolean);
      const nums = cells.filter((c) => /^[+-]?\d+(\.\d+)?$/.test(c));
      const name = cells.find((c) => /[一-鿿]/.test(c) && byName[c]);
      if (!nums.length && !name) return;                        // 標題列
      let s = name ? byName[name] : null;
      if (!s && nums.length >= 2 && /^\d+$/.test(nums[0])) s = byNo[Number(nums[0])];
      const gapTxt = nums.length ? nums[nums.length - 1] : '';
      if (!s || gapTxt === '' || (nums.length < 2 && !name)) { if (cells.length) unknown.push(raw); return; }
      found[s.name] = Number(gapTxt);
    });
    return { found: found, unknown: unknown };
  }

  function gapCalc() {
    if (!state.data) return;
    const text = $('#gapInput').value;
    try { localStorage.setItem(GAP_KEY, text); } catch (e) { /* ignore */ }
    const { found, unknown } = parseGaps(text);
    const sortBy = $('input[name="gapSort"]:checked').value;
    const box = $('#gapResult');
    if (!Object.keys(found).length) {
      box.innerHTML = '<p class="empty">還沒有讀到資料。請貼上座號、姓名和差距。</p>';
      $('#gapNote').textContent = '';
      $('#gapCopyBtn').hidden = true;
      $('#boardTools').hidden = true;
      state.gapBoard = null;
      return;
    }

    const rows = state.data.groups.map((g) => {
      const members = state.data.students.filter((s) => s.group === g.name);
      const have = members.filter((s) => found[s.name] != null);
      const sum = round1(have.reduce((t, s) => t + found[s.name], 0));
      return {
        group: g.name, size: members.length, count: have.length, sum: sum,
        avg: have.length ? round1(sum / have.length) : 0,
        hit: have.filter((s) => found[s.name] >= 0),
        missing: members.filter((s) => found[s.name] == null),
      };
    });
    const key = sortBy === 'avg' ? 'avg' : 'sum';
    rows.sort((x, y) => y[key] - x[key]);
    rows.forEach((r, i) => { r.rank = i > 0 && r[key] === rows[i - 1][key] ? rows[i - 1].rank : i + 1; });

    const hits = state.data.students.filter((s) => found[s.name] != null && found[s.name] >= 0);
    const noData = state.data.students.filter((s) => s.group && found[s.name] == null);
    const notes = [];
    if (noData.length) notes.push('沒有資料、不列入計算：' + noData.map((s) => s.no + ' ' + s.name).join('、'));
    if (unknown.length) notes.push('看不懂的行（已略過）：' + unknown.slice(0, 5).join('／') + (unknown.length > 5 ? '…' : ''));
    $('#gapNote').textContent = notes.join('。');

    box.innerHTML =
      '<table class="gap-table"><thead><tr><th scope="col">名次</th><th scope="col">組別</th>' +
      '<th scope="col">差距加總</th><th scope="col">平均</th><th scope="col">達標</th><th scope="col">排名獎勵</th><th scope="col">達標的同學</th></tr></thead><tbody>' +
      rows.map((r) => '<tr style="--g:' + groupColor(r.group) + '">' +
        '<td class="rank">' + r.rank + '</td>' +
        '<th scope="row">' + esc(r.group) + '</th>' +
        '<td class="num' + (key === 'sum' ? ' key' : '') + '">' + signed(r.sum) + '</td>' +
        '<td class="num' + (key === 'avg' ? ' key' : '') + '">' + signed(r.avg) + '</td>' +
        '<td class="num">' + r.hit.length + ' / ' + r.count + '</td>' +
        '<td class="num bonus">' + (bonusFor(r.rank) ? '+' + bonusFor(r.rank) : '—') + '</td>' +
        '<td class="hit-names">' + (r.hit.length ? r.hit.map((s) => esc(s.name)).join('、') : '<span class="muted">—</span>') + '</td></tr>'
      ).join('') + '</tbody></table>' +
      '<h3 class="gap-sub">達標名單（' + hits.length + ' 人）</h3>' +
      (hits.length ? '<ul class="hit-list">' + hits.map((s) =>
        '<li style="--g:' + groupColor(s.group) + '"><span class="no">' + s.no + '</span>' + esc(s.name) +
        '<small>' + esc(s.group) + '</small><b>' + signed(found[s.name]) + '</b></li>').join('') + '</ul>'
        : '<p class="empty">這次還沒有人達標。</p>');

    state.gapText = '目標差距（依' + (key === 'avg' ? '平均' : '加總') + '排名）\n' +
      rows.map((r) => r.rank + '. ' + r.group + '　加總 ' + signed(r.sum) + '　平均 ' + signed(r.avg) + '　達標 ' + r.hit.length + '/' + r.count).join('\n') +
      '\n\n達標名單（' + hits.length + ' 人）：' + (hits.map((s) => s.no + ' ' + s.name).join('、') || '無');
    $('#gapCopyBtn').hidden = false;

    // 排行榜資料（給「發放獎勵」「公布到網站」「放大顯示」用）
    state.gapBoard = {
      title: $('#boardTitle').value.trim() || (state.data.scores.term + ' 結算'),
      basis: key,
      rows: rows.map((r) => ({ rank: r.rank, group: r.group, sum: r.sum, avg: r.avg, count: r.count, hitCount: r.hit.length, bonus: bonusFor(r.rank) })),
      hits: hits.map((s) => ({ no: s.no, name: s.name, group: s.group })),
      awarded: false,
    };
    $('#boardTools').hidden = false;
    const b = state.gapBoard.rows.filter((r) => r.bonus > 0);
    $('#boardAwardBtn').textContent = b.length
      ? '發放排名獎勵（' + b.map((r) => r.group + ' +' + r.bonus).join('、') + '）'
      : '發放排名獎勵';
    $('#boardAwardBtn').disabled = !b.length;
  }

  async function gapCopy() {
    try { await navigator.clipboard.writeText(state.gapText || ''); toast('已複製結果'); }
    catch (e) { toast('無法複製，請手動選取表格', true); }
  }

  /* ================= 作業檢查 ================= */
  async function recordCheck(groupName, missing) {
    const label = currentLabel();
    const dup = checks().records.some((x) => !x.undone && x.group === groupName && x.label === label);
    if (dup && !confirm(groupName + '的「' + label + '」已經登記過了，還要再登記一次嗎？\n（如果要改，建議先按「撤銷」再重新登記）')) return;
    $$('#groupCards .pt-btn').forEach((b) => { b.disabled = true; });
    try {
      const res = await api('recordHomeworkCheck', { group: groupName, label: label, missing: missing }, true);
      state.data.scores = res.scores;
      state.data.hwChecks = res.hwChecks;
      renderScores();
      const c = res.check;
      toast(c.group + '「' + c.label + '」' + (c.missing.length ? c.missing.join('、') + ' 號未完成' : '全數完成') + ' ' + signed(c.delta),
        false, { label: '撤銷', run: () => undoCheck(c.id) });
    } catch (e) {
      toast('登記失敗：' + e.message, true);
      renderScores();
    }
  }

  async function undoCheck(id) {
    try {
      const res = await api('undoHomeworkCheck', { id: id }, true);
      state.data.scores = res.scores;
      state.data.hwChecks = res.hwChecks;
      renderScores();
      toast('已撤銷這筆作業紀錄');
    } catch (e) { toast('撤銷失敗：' + e.message, true); }
  }

  let missGroup = null;
  function openMissDialog(groupName) {
    missGroup = groupName;
    const dlg = $('#missDialog');
    dlg.style.setProperty('--g', groupColor(groupName));
    $('#missTitle').textContent = groupName + '：作業未完成';
    $('#missSub').textContent = '登記的作業：「' + currentLabel() + '」';
    $('#missInput').value = '';
    $('#missError').hidden = true;
    const members = state.data.students.filter((s) => s.group === groupName);
    $('#missChips').innerHTML = members.map((s) =>
      '<button type="button" class="miss-chip" aria-pressed="false" data-no="' + s.no + '"><span class="no">' + s.no + '</span>' + esc(s.name) + '</button>'
    ).join('');
    updateMissPreview();
    dlg.showModal();
    $('#missInput').focus();
  }

  function parseMissing() {
    const nos = ($('#missInput').value.match(/\d+/g) || []).map(Number);
    return nos.filter((n, i) => nos.indexOf(n) === i);
  }

  function updateMissPreview() {
    const nos = parseMissing();
    const members = state.data.students.filter((s) => s.group === missGroup);
    const bad = nos.filter((n) => !members.some((s) => s.no === n));
    $$('#missChips .miss-chip').forEach((b) => b.setAttribute('aria-pressed', String(nos.indexOf(Number(b.dataset.no)) >= 0)));
    const err = $('#missError');
    if (bad.length) {
      err.textContent = bad.join('、') + ' 號不是' + missGroup + '的組員';
      err.hidden = false;
    } else err.hidden = true;
    const ok = nos.filter((n) => bad.indexOf(n) < 0);
    $('#missPreview').innerHTML = ok.length
      ? ok.length + ' 人未完成：' + rule().full + ' − ' + rule().perMissing + ' × ' + ok.length + ' = <b>' + signed(checkScore(ok.length)) + '</b> 分'
      : '還沒輸入座號（沒有人未完成的話，請改按「作業全數完成」）';
    $('#missSubmit').disabled = !ok.length || bad.length > 0;
  }

  /**
   * 加分：items = [{ group, student?, role?, base }]
   * 先在畫面上立即加上去，再寫回後端；失敗就還原
   */
  async function addPoints(items) {
    const prepared = items.map((it) => {
      const s = it.student ? student(it.student) : null;
      const role = it.role || (s && s.role) || '全組';
      const group = it.group || (s && s.group);
      return { group: group, student: it.student || '', role: role, base: it.base,
               delta: round1(it.base * weightOf(role)), reason: it.reason || '' };
    });
    const before = clone(state.data.scores.totals);
    prepared.forEach((x) => {
      state.data.scores.totals[x.group] = round1((state.data.scores.totals[x.group] || 0) + x.delta);
    });
    renderScores();

    const label = prepared.length === 1
      ? prepared[0].group + ' ' + signed(prepared[0].delta) +
        (prepared[0].student ? '（' + prepared[0].student + (prepared[0].role !== '全組' ? ' ' + prepared[0].role + ' ×' + weightOf(prepared[0].role) : '') + '）' : '')
      : prepared.length + ' 組已加分';
    try {
      const res = await api('addPoints', {
        items: prepared.map((x) => ({ group: x.group, student: x.student, role: x.role, base: x.base, reason: x.reason })),
      }, true);
      state.data.scores = res.scores;
      renderScores();
      const ids = res.results.map((r) => r.id);
      toast(label, false, { label: '復原', run: () => undoPoints(ids) });
      return prepared;
    } catch (e) {
      state.data.scores.totals = before;
      renderScores();
      toast('加分失敗：' + e.message, true);
      return null;
    }
  }

  async function undoPoints(ids) {
    try {
      let res;
      for (const id of ids) res = await api('undoPoints', { id: id }, true);
      state.data.scores = res.scores;
      renderScores();
      toast('已撤銷');
    } catch (e) {
      toast('撤銷失敗：' + e.message, true);
    }
  }

  async function publishHomework(e) {
    e.preventDefault();
    const text = $('#hwInput').value.trim();
    if (!text) { toast('請先輸入作業內容'); return; }
    const btn = $('#hwSubmit');
    btn.disabled = true;
    try {
      const res = await api('setHomework', { text: text, edit: $('#hwEdit').checked }, true);
      state.data.homework = res.homework;
      $('#hwInput').value = '';
      $('#hwEdit').checked = false;
      renderHome();
      toast('作業已佈達');
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function saveTotals() {
    const totals = {};
    $$('#totalsForm input').forEach((i) => { totals[i.dataset.group] = Number(i.value) || 0; });
    try {
      const res = await api('setTotals', { totals: totals }, true);
      state.data.scores = res.scores;
      renderScores();
      toast('總分已更新');
    } catch (e) { toast(e.message, true); }
  }

  /* ================= 換到下一次段考 ================= */
  const SLOTS = ['教授', '研究員', '文書1', '文書2', '總務'];
  const CN_NUM = '一二三四五六七八九十';
  function suggestNextTerm(term) {
    const m = String(term || '').match(/^第(.)次段考$/);
    const i = m ? CN_NUM.indexOf(m[1]) : -1;
    return i >= 0 && i < CN_NUM.length - 1 ? '第' + CN_NUM.charAt(i + 1) + '次段考' : '';
  }

  // 解析貼上的分組表：有標題列就照標題對欄位，沒有就照「組別、教授、研究員、文書1、文書2、總務」的順序
  function parseGroupPaste(text) {
    const valid = new Set(state.data.students.map((s) => s.name));
    const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());
    const split = (l) => (l.indexOf('\t') >= 0 ? l.split('\t') : l.trim().split(/\s*[,，]\s*|\s{2,}|\s/));
    let cols = { group: 0, 教授: 1, 研究員: 2, 文書1: 3, 文書2: 4, 總務: 5 };
    const groups = [], errors = [], seen = {};
    lines.forEach((line) => {
      const cells = split(line).map((c) => c.trim());
      if (cells.some((c) => c === '組別' || c === '教授' || c === '總務')) {
        cols = { group: cells.indexOf('組別') >= 0 ? cells.indexOf('組別') : 0 };
        let wenshu = 0;
        cells.forEach((c, i) => {
          if (c === '教授' || c === '研究員' || c === '總務' || c === '文書1' || c === '文書2') cols[c] = i;
          else if (c === '文書') cols[++wenshu === 1 ? '文書1' : '文書2'] = i;
        });
        return;
      }
      const name = cells[cols.group] || '';
      if (!name) return;
      const members = {};
      SLOTS.forEach((slot) => {
        const n = cols[slot] != null ? (cells[cols[slot]] || '') : '';
        if (n) {
          if (!valid.has(n)) errors.push('「' + n + '」不在學生名單裡（' + name + '）');
          else if (seen[n]) errors.push('「' + n + '」同時在' + seen[n] + '和' + name);
          else seen[n] = name;
        }
        members[slot] = n;
      });
      if (groups.some((g) => g.name === name)) errors.push('組名「' + name + '」重複了');
      groups.push({ name: name, members: members });
    });
    const missing = state.data.students.filter((s) => !seen[s.name]).map((s) => s.no + ' ' + s.name);
    return { groups: groups, errors: errors, missing: missing };
  }

  function renderTermPreview() {
    const box = $('#termGroupsPreview');
    const text = $('#termGroupsInput').value;
    if (!text.trim()) { box.innerHTML = ''; return null; }
    const r = parseGroupPaste(text);
    if (!r.groups.length) { box.innerHTML = '<p class="error">還沒讀到分組，請確認有貼上組別和組員。</p>'; return null; }
    box.innerHTML =
      '<table class="term-table"><thead><tr><th scope="col">組別</th>' + SLOTS.map((s) => '<th scope="col">' + s + '</th>').join('') +
      '</tr></thead><tbody>' + r.groups.map((g, i) => '<tr style="--g:var(--g' + (i % 5) + ')"><th scope="row">' + esc(g.name) + '</th>' +
        SLOTS.map((s) => '<td>' + (esc(g.members[s]) || '<span class="muted">—</span>') + '</td>').join('') + '</tr>').join('') +
      '</tbody></table>' +
      (r.errors.length ? '<p class="error">' + r.errors.map(esc).join('<br>') + '</p>' : '') +
      (r.missing.length ? '<p class="hint">還沒分到組的同學：' + r.missing.map(esc).join('、') + '（可以先不分，之後再補）</p>'
                        : '<p class="hint ok-text">全班 ' + state.data.students.length + ' 人都分好了。</p>');
    return r;
  }

  async function newTerm() {
    const name = $('#newTermName').value.trim();
    if (!name) { toast('請輸入新的段考名稱'); $('#newTermName').focus(); return; }
    const useNew = $('input[name="termGroups"]:checked').value === 'new';
    let groups = null;
    if (useNew) {
      const r = renderTermPreview();
      if (!r) { toast('請先貼上新的分組'); return; }
      if (r.errors.length) { toast('分組有問題，請看預覽下方的紅字', true); return; }
      groups = r.groups;
    }
    const cur = state.data.scores.term;
    const msg = '確定要從「' + cur + '」換到「' + name + '」嗎？\n\n' +
      '・「' + cur + '」的分組、總分和兌換紀錄會保留，之後在「兌換」頁還能用\n' +
      '・新段考' + (useNew ? '換成新的 ' + groups.length + ' 組' : '沿用目前分組') + '，總分從 0 開始';
    if (!confirm(msg)) return;
    if (state.seatDirty && !confirm('座位還沒儲存，繼續會放棄這些變更。確定嗎？')) return;
    const btn = $('#newTermBtn');
    btn.disabled = true;
    btn.textContent = '切換中…';
    try {
      const res = await api('startTerm', { term: name, groups: groups || undefined }, true);
      state.data = res;
      state.seatDirty = false;
      state.seatHistory = [];
      state.shopCart = {};
      state.shopWallet = '';
      state.gapBoard = null;
      // 新分組：籤筒的公平紀錄重新開始
      state.drawn = { people: [], group: [], fair: { count: 0, seen: [], last: '' } };
      saveDrawn();
      $('#newTermName').value = '';
      $('#termGroupsInput').value = '';
      $('#termGroupsPreview').innerHTML = '';
      renderAll();
      if (!DEMO) writeCache(res);
      toast('已換到「' + name + '」' + (useNew ? '，新分組已套用' : ''));
    } catch (e) {
      toast('切換失敗：' + e.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '換到新段考';
    }
  }

  /* ================= 加分視窗 ================= */
  let pointTarget = null;

  function openPointDialog(target) {
    if (!state.admin) return;
    pointTarget = target;
    const s = target.student ? student(target.student) : null;
    const group = target.group || (s && s.group);
    if (!group) { toast((target.student || '') + ' 還沒分組，無法加分'); return; }
    const role = (s && s.role) || '全組';
    const w = weightOf(role);
    const dlg = $('#pointDialog');
    dlg.style.setProperty('--g', groupColor(group));
    $('#pointTitle').textContent = s ? s.name : group;
    $('#pointSub').textContent = s
      ? group + '，' + role + '：分數 ×' + w + ' 加到全組'
      : '全組加分（×1）';
    const values = PRESETS.concat(PRESETS.map((v) => -v));
    $('#pointPresets').innerHTML = values.map((v) =>
      '<button type="button" class="pt-btn' + (v < 0 ? ' neg' : '') + '" data-base="' + v + '">' + signed(v) +
      (w !== 1 ? '<small>實得 ' + signed(round1(v * w)) + '</small>' : '') + '</button>'
    ).join('');
    $('#pointCustom').value = '';
    dlg.showModal();
  }

  async function pointFromDialog(base) {
    if (!pointTarget || !base) return;
    const t = pointTarget;
    $('#pointDialog').close();
    await addPoints([{ group: t.group, student: t.student, base: base }]);
  }

  /* ================= 籤筒 ================= */
  // 公平規則：每抽出一位／一組算一次，每 FAIR_BLOCK 次為一輪
  //   1. 同一組不會連續被抽到
  //   2. 一輪內每組至少被抽到一次（快到輪尾時，還沒抽到的組會優先）
  const FAIR_BLOCK = 10;

  function emptyFair() { return { count: 0, seen: [], last: '' }; }
  function loadDrawn() {
    try {
      const o = JSON.parse(localStorage.getItem(DRAWN_KEY) || '{}');
      return { people: o.people || [], group: o.group || [], fair: o.fair || emptyFair() };
    } catch (e) { return { people: [], group: [], fair: emptyFair() }; }
  }
  function saveDrawn() {
    try { localStorage.setItem(DRAWN_KEY, JSON.stringify(state.drawn)); } catch (e) { /* ignore */ }
  }
  function syncDrawFields() {
    const mode = $('input[name="drawMode"]:checked').value;
    $$('.draw-controls .field').forEach((f) => { f.hidden = f.dataset.for.split(' ').indexOf(mode) < 0; });
    renderDrawPool();
  }
  function drawablePeople() { return state.data.students.filter((s) => s.group); }
  function fairOn() { return $('#drawFair').checked; }

  // 低分組加權（只有老師看得到這個選項；設定記在這台電腦）
  const LOW_BOOST = Number(CFG.LOW_BOOST) > 1 ? Number(CFG.LOW_BOOST) : 1.5;
  const BOOST_KEY = 'bio704_lowboost';
  function boostOn() { const el = $('#drawBoost'); return !!(el && el.checked); }
  function lowestGroups() {
    const t = (state.data && state.data.scores && state.data.scores.totals) || {};
    const scored = state.data.groups.map((g) => ({ g: g.name, v: Number(t[g.name]) || 0 }));
    const vals = scored.map((x) => x.v).sort((p, q) => p - q);
    if (vals[0] === vals[vals.length - 1]) return [];          // 大家同分就不加權
    const cut = vals[Math.min(1, vals.length - 1)];            // 第二低的分數
    const low = scored.filter((x) => x.v <= cut).map((x) => x.g);
    return low.length >= scored.length ? [] : low;
  }
  function renderBoostHint() {
    const el = $('#drawBoostHint');
    if (!el || !state.data) return;
    const low = boostOn() ? lowestGroups() : [];
    el.textContent = !boostOn() ? '' : low.length
      ? '目前加權：' + low.join('、') + '（機會 ×' + LOW_BOOST + '）'
      : '目前各組同分，暫不加權';
  }

  function renderDrawPool() {
    if (!state.data) return;
    const mode = $('input[name="drawMode"]:checked').value;
    const noRepeat = $('#drawNoRepeat').checked;
    let text = '';
    if (!noRepeat) text = '每次都從全部抽';
    else if (mode === 'group') {
      const left = state.data.groups.length - state.drawn.group.length;
      text = '還有 ' + left + ' 組沒抽過';
    } else {
      const list = mode === 'role'
        ? drawablePeople().filter((s) => s.role === $('#drawRole').value)
        : drawablePeople();
      const left = list.filter((s) => state.drawn.people.indexOf(s.name) < 0).length;
      text = (mode === 'role' ? $('#drawRole').value + '：' : '') + '還有 ' + left + ' / ' + list.length + ' 人沒抽過';
    }
    $('#drawPool').textContent = text;
    renderBoostHint();

  }

  function resetDrawn() {
    state.drawn = { people: [], group: [], fair: emptyFair() };
    saveDrawn();
    renderDrawPool();
    toast('籤筒已重置');
  }

  /**
   * 依序抽出 n 個，每抽一個都套用公平規則與「不重複」：
   *   list：可抽的對象；keyFn：用來記錄抽過沒；groupOf：對象屬於哪一組
   */
  function pick(list, n, drawnList, keyFn, groupOf) {
    const noRepeat = $('#drawNoRepeat').checked;
    const fair = fairOn();
    const f = state.drawn.fair;
    const allGroups = state.data.groups.map((g) => g.name);
    const picked = [];
    
    for (let k = 0; k < n; k++) {
      const avail = list.filter((x) => picked.indexOf(x) < 0);
      if (!avail.length) break;
      let cands = avail;
      if (fair) {
        // 規則 1：不跟上一次同一組
        const notSame = cands.filter((x) => groupOf(x) !== f.last);
        if (notSame.length) cands = notSame;
        // 規則 2：剩下的次數 ≤ 還沒抽到的組數時，只能從還沒抽到的組裡抽
        const remaining = FAIR_BLOCK - f.count;
        const missing = allGroups.filter((g) => f.seen.indexOf(g) < 0 && avail.some((x) => groupOf(x) === g));
        if (missing.length && missing.length >= remaining) {
          const forced = cands.filter((x) => missing.indexOf(groupOf(x)) >= 0);
          if (forced.length) cands = forced;
        }
      }
      // 以「人」為單位輪流：抽過的人要等名單上每個人都抽過一次才會再被抽到
      //（抽組別時則是五組都抽過一次才會重複）
      // 公平規則（不連續同組、每 10 次每組至少一次）只決定「先抽誰」，不會讓任何人多抽
      let pool = cands;
      if (noRepeat) {
        const fresh = cands.filter((y) => drawnList.indexOf(keyFn(y)) < 0);
        if (fresh.length) pool = fresh;
      }
      // 低分組加權：總分最低的兩組的人，在這一輪裡會「比較早」輪到
      const lowSet = boostOn() ? lowestGroups() : [];
      const weights = pool.map((y) => (lowSet.indexOf(groupOf(y)) >= 0 ? LOW_BOOST : 1));
      let roll = Math.random() * weights.reduce((s, w) => s + w, 0);
      let x = pool[pool.length - 1];
      for (let i = 0; i < pool.length; i++) { roll -= weights[i]; if (roll < 0) { x = pool[i]; break; } }
      picked.push(x);
      if (noRepeat && drawnList.indexOf(keyFn(x)) < 0) drawnList.push(keyFn(x));

      const g = groupOf(x);
      f.last = g;
      if (f.seen.indexOf(g) < 0) f.seen.push(g);
      if (++f.count >= FAIR_BLOCK) { f.count = 0; f.seen = []; }
    }

    // 不重複模式：整份名單都抽過了 → 開新一輪
    let newRound = false;
    if (noRepeat) {
      if (list.every((x) => drawnList.indexOf(keyFn(x)) >= 0)) {
        newRound = true;
        const keys = list.map(keyFn);
        for (let i = drawnList.length - 1; i >= 0; i--) if (keys.indexOf(drawnList[i]) >= 0) drawnList.splice(i, 1);
      }
    }
    return { picked: picked, newRound: newRound };
  }

  function doDraw() {
    if (!state.data) return;
    const mode = $('input[name="drawMode"]:checked').value;
    let result;

    if (mode === 'people') {
      const n = Math.max(1, Math.min(drawablePeople().length, parseInt($('#drawCount').value, 10) || 1));
      const r = pick(drawablePeople(), n, state.drawn.people, (s) => s.name, (s) => s.group);
      if (r.newRound) toast('全班都抽過一輪了，接下來重新開始');
      result = { mode: 'people', items: r.picked.map((s) => ({ student: s.name, group: s.group, role: s.role, got: 0 })) };
    } else if (mode === 'group') {
      const r = pick(state.data.groups, 1, state.drawn.group, (g) => g.name, (g) => g.name);
      if (r.newRound) toast('每組都抽過了，接下來重新開始');
      result = { mode: 'group', items: r.picked.map((g) => ({ group: g.name, role: '全組', got: 0 })) };
    } else {
      const role = $('#drawRole').value;
      const cands = drawablePeople().filter((x) => x.role === role);
      const n = Math.max(1, Math.min(cands.length, parseInt($('#drawCount').value, 10) || 1));
      const r = pick(cands, n, state.drawn.people, (x) => x.name, (x) => x.group);
      if (r.newRound) toast('這個角色都抽過一輪了，接下來重新開始');
      result = { mode: 'role', role: role, items: r.picked.map((x) => ({ student: x.name, group: x.group, role: x.role, got: 0 })) };
    }
    saveDrawn();
    renderDrawPool();
    revealDraw(result);
  }

  // 抽籤的小動畫：名字快速跳動約 0.8 秒後停下
  function revealDraw(result) {
    state.drawResult = result;
    const btn = $('#drawBtn');
    if (reduceMotion) { renderDrawResult(); return; }
    btn.disabled = true;
    const names = result.mode === 'group'
      ? state.data.groups.map((g) => g.name)
      : drawablePeople().map((s) => s.name);
    renderDrawResult(true);
    const slots = $$('#drawResult .big-name');
    let ticks = 0;
    const timer = setInterval(() => {
      slots.forEach((el) => { el.textContent = names[Math.floor(Math.random() * names.length)]; });
      if (++ticks >= 14) {
        clearInterval(timer);
        renderDrawResult();
        btn.disabled = false;
      }
    }, 55);
  }

  function ptButtons(i) {
    return '<div class="pts">' +
      PRESETS.map((v) => '<button type="button" class="pt-btn" data-i="' + i + '" data-base="' + v + '">' + signed(v) + '</button>').join('') +
      '</div>';
  }

  function renderDrawResult(shuffling) {
    const box = $('#drawResult');
    const r = state.drawResult;
    if (!r || !state.data) {
      box.className = 'draw-result';
      box.innerHTML = '<p class="empty">選好方式後按「抽籤」。</p>';
      return;
    }
    if (!r.items.length) {
      box.className = 'draw-result';
      box.innerHTML = '<p class="empty">沒有符合的同學。</p>';
      return;
    }
    const cards = r.items.map((it, i) => {
      const color = groupColor(it.group);
      if (r.mode === 'group') {
        const g = state.data.groups.find((x) => x.name === it.group);
        const members = g ? Object.values(g.members).filter(Boolean).join('、') : '';
        return '<div class="draw-card' + (shuffling ? ' shuffling' : '') + '" style="--g:' + color + '">' +
          '<div class="big-name">' + esc(shuffling ? '' : it.group) + '</div>' +
          (shuffling ? '' : '<p class="members">' + esc(members) + '</p>' + ptButtons(i) +
            '<div class="got">' + (it.got ? '已加 ' + signed(it.got) : '') + '</div>') +
          '</div>';
      }
      const s = student(it.student);
      return '<div class="draw-card' + (shuffling ? ' shuffling' : '') + '" style="--g:' + color + '">' +
        '<div class="big-name">' + esc(shuffling ? '' : it.student) + (shuffling || !s ? '' : '<small>' + s.no + ' 號</small>') + '</div>' +
        (shuffling ? '' : '<div class="who-meta">' + esc(it.group) + '<span>' + esc(it.role) + ' ×' + weightOf(it.role) + '</span></div>' +
          ptButtons(i) + '<div class="got">' + (it.got ? '已加 ' + signed(it.got) : '') + '</div>') +
        '</div>';
    }).join('');

    if (r.items.length > 1) {
      box.className = 'draw-result batch';
      box.innerHTML = '<div class="draw-batch"><span>抽到的 ' + r.items.length + ' 位一起加分：</span>' +
        PRESETS.map((v) => '<button type="button" class="pt-btn" data-all="' + v + '">全部 ' + signed(v) + '</button>').join('') +
        '</div><div class="draw-cards">' + cards + '</div>';
    } else {
      box.className = 'draw-result';
      box.innerHTML = cards;
    }
  }

  async function drawPoints(btn) {
    const r = state.drawResult;
    if (!r) return;
    const targets = btn.dataset.all != null ? r.items.map((_, i) => i) : [Number(btn.dataset.i)];
    const base = Number(btn.dataset.all != null ? btn.dataset.all : btn.dataset.base);
    $$('#drawResult .pt-btn').forEach((b) => { b.disabled = true; });
    const done = await addPoints(targets.map((i) => {
      const it = r.items[i];
      return it.student ? { student: it.student, group: it.group, role: it.role, base: base }
                        : { group: it.group, role: '全組', base: base };
    }));
    if (done && state.drawResult === r) {
      targets.forEach((i, k) => { r.items[i].got = round1(r.items[i].got + done[k].delta); });
    }
    renderDrawResult();
  }

  /* ================= 座位表 ================= */
  function cardHtml(name) {
    const s = student(name);
    const g = s && s.group;
    return '<div class="card" data-name="' + esc(name) + '" style="--g:' + (g ? groupColor(g) : 'var(--st-blank)') + '">' +
      '<span class="name">' + esc(name) + (s ? '<small>' + s.no + '</small>' : '') + '</span>' +
      '<span class="meta"><span class="grp">' + esc(g || '未分組') + '</span>' +
      '<span class="role">' + esc(s && s.role ? s.role : '') + '</span></span></div>';
  }

  function renderSeats() {
    const grid = state.seatGrid;
    const cols = Math.max(1, ...grid.map((r) => r.length));
    const el = $('#seatGrid');
    el.style.setProperty('--cols', cols);

    let html = '';
    for (let c = 0; c < cols; c++) html += '<div class="col-label">第' + '一二三四五六七八九十'.charAt(c) + '排</div>';
    grid.forEach((row, r) => {
      for (let c = 0; c < cols; c++) {
        const n = row[c] || '';
        html += '<div class="seat-cell" data-r="' + r + '" data-c="' + c + '">' + (n ? cardHtml(n) : '') + '</div>';
      }
    });
    el.innerHTML = html;

    const seated = new Set(grid.flat().filter(Boolean));
    $('#seatTray').innerHTML = state.data.students
      .filter((s) => !seated.has(s.name))
      .map((s) => cardHtml(s.name)).join('');

    $('#saveSeatBtn').disabled = !state.seatDirty;
    $('#undoSeatBtn').disabled = !state.seatHistory.length;
    setupSortables();
  }

  function readGridFromDom() {
    const rows = state.seatGrid.length;
    const cols = Math.max(1, ...state.seatGrid.map((r) => r.length));
    const grid = Array.from({ length: rows }, () => Array(cols).fill(''));
    $$('#seatGrid .seat-cell').forEach((cell) => {
      const card = cell.querySelector('.card');
      if (card) grid[+cell.dataset.r][+cell.dataset.c] = card.dataset.name;
    });
    return grid;
  }

  function commitSeats(newGrid) {
    if (JSON.stringify(newGrid) === JSON.stringify(state.seatGrid)) { renderSeats(); return; }
    state.seatHistory.push(clone(state.seatGrid));
    if (state.seatHistory.length > 30) state.seatHistory.shift();
    state.seatGrid = newGrid;
    state.seatDirty = true;
    renderSeats();
  }

  function setupSortables() {
    state.sortables.forEach((s) => s.destroy());
    state.sortables = [];
    if (!state.admin || !window.Sortable) return;

    const base = {
      group: 'seats',
      animation: 150,
      delay: 120,
      delayOnTouchOnly: true,
      ghostClass: 'sortable-ghost',
      chosenClass: 'sortable-chosen',
      onEnd: () => { state.lastDragEnd = Date.now(); commitSeats(readGridFromDom()); },
    };
    // 每格只放一張卡：拖進有人的格子就互換
    $$('#seatGrid .seat-cell').forEach((cell) => {
      state.sortables.push(Sortable.create(cell, Object.assign({}, base, {
        onAdd: (evt) => {
          Array.from(evt.to.children)
            .filter((c) => c !== evt.item)
            .forEach((c) => evt.from.appendChild(c));
        },
      })));
    });
    state.sortables.push(Sortable.create($('#seatTray'), base));
  }

  function addSeatRow() {
    const cols = Math.max(1, ...state.seatGrid.map((r) => r.length));
    if (state.seatGrid.length >= 8) { toast('座位最多 8 列'); return; }
    commitSeats(state.seatGrid.concat([Array(cols).fill('')]));
  }
  function deleteSeatRow() {
    const last = state.seatGrid[state.seatGrid.length - 1] || [];
    if (state.seatGrid.length <= 1) return;
    if (last.some(Boolean)) { toast('最後一列還有人，請先把他們移到別的位置'); return; }
    commitSeats(state.seatGrid.slice(0, -1));
  }
  function undoSeats() {
    if (!state.seatHistory.length) return;
    state.seatGrid = state.seatHistory.pop();
    state.seatDirty = JSON.stringify(state.seatGrid) !== JSON.stringify(state.data.seats);
    renderSeats();
  }
  async function saveSeats() {
    const grid = clone(state.seatGrid);
    while (grid.length > 1 && grid[grid.length - 1].every((x) => !x)) grid.pop();
    const btn = $('#saveSeatBtn');
    btn.disabled = true;
    btn.textContent = '儲存中…';
    try {
      const res = await api('saveSeats', { grid: grid }, true);
      state.data.seats = res.seats;
      state.seatGrid = clone(res.seats);
      state.seatDirty = false;
      state.seatHistory = [];
      renderSeats();
      toast('座位已儲存');
    } catch (e) {
      toast(e.message, true);
      btn.disabled = false;
    } finally {
      btn.textContent = '儲存座位';
    }
  }

  function renderGroups() {
    const slotLabel = { 教授: '教授', 研究員: '研究員', 文書1: '文書', 文書2: '文書', 總務: '總務' };
    $('#groupList').innerHTML = state.data.groups.map((g) => {
      const rows = state.data.roleSlots
        .filter((slot) => g.members[slot])
        .map((slot) => {
          const role = slotLabel[slot];
          return '<dt>' + role + ' <small>×' + weightOf(role) + '</small></dt><dd>' + esc(g.members[slot]) + '</dd>';
        }).join('');
      return '<div class="group" style="--g:' + groupColor(g.name) + '"><h3>' + esc(g.name) + '</h3><dl>' + rows + '</dl></div>';
    }).join('');
  }

  /* ================= 訂正狀況（即時連動試算表） ================= */
  const ST = { 'OK': ['st-ok', 'OK'], '未訂正': ['st-fix', '未訂正'], '缺交': ['st-miss', '缺交'], '': ['st-blank', '—'] };

  function renderSubmit() {
    const sub = state.data.submissions;
    if (!sub || sub.error) {
      $('#submitMeta').textContent = '';
      $('#pendingList').innerHTML = '<p class="error">讀不到作業表：' + esc(sub && sub.error) + '</p>';
      $('#submitTable').innerHTML = '';
      return;
    }
    renderSubmitMeta();

    $('#hwTabSelect').innerHTML = (sub.tabs || [sub.tab]).map((t) =>
      '<option' + (t === sub.tab ? ' selected' : '') + '>' + esc(t) + '</option>').join('') +
      '<option value="__new">＋ 建立新分頁…</option>';

    $('#pendingList').innerHTML = sub.homeworks.slice().reverse().map((hw) => {
      const pend = sub.records.filter((r) => r.status[hw] && r.status[hw] !== 'OK');
      const blank = sub.records.filter((r) => !r.status[hw]).length;
      let body;
      if (blank === sub.records.length) body = '<span class="empty">尚未登記</span>';
      else if (!pend.length) body = '<span class="all-ok">全部完成</span>';
      else body = pend.map((r) =>
        '<span class="who ' + (r.status[hw] === '缺交' ? 'miss' : 'fix') + '"><span class="no">' + r.no + '</span>' +
        esc(r.name) + (r.status[hw] === '缺交' ? '（缺交）' : '') + '</span>').join('');
      return '<div class="pending-item"><h3>' + esc(hw) + '</h3><p>' + body + '</p></div>';
    }).join('');

    const head = '<thead><tr><th scope="col">座號 姓名</th>' +
      sub.homeworks.map((hw) => '<th scope="col">' + esc(hw) + '</th>').join('') + '</tr></thead>';
    const body = '<tbody>' + sub.records.map((r) =>
      '<tr><th scope="row"><span class="no">' + r.no + '</span>' + esc(r.name) + '</th>' +
      sub.homeworks.map((hw) => {
        const v = r.status[hw] || '';
        const st = ST[v] || ['st-blank', v];
        const saving = state.pendingSub[r.no + '|' + hw] != null;
        return '<td><button type="button" class="st ' + st[0] + (saving ? ' saving' : '') + '" data-no="' + r.no +
          '" data-hw="' + esc(hw) + '" aria-label="' + esc(r.name + ' ' + hw + '：' + (v || '未登記')) + '">' + esc(st[1]) + '</button></td>';
      }).join('') + '</tr>'
    ).join('') + '</tbody>';
    $('#submitTable').innerHTML = head + body;
    if (!$('#lookupPanel').hidden && $('#lookupInput').value.trim()) runLookup();
  }

  /* 查詢自己的作業：座號、全名、姓或名都可以 */
  function findStudents(q) {
    q = q.replace(/\s+/g, '').replace(/號$/, '');
    if (!q) return [];
    const recs = state.data.submissions.records;
    if (/^\d+$/.test(q)) return recs.filter((r) => r.no === Number(q));
    const exact = recs.filter((r) => r.name === q);
    if (exact.length) return exact;
    const given = recs.filter((r) => r.name.slice(1) === q);      // 名
    const family = recs.filter((r) => r.name.charAt(0) === q);    // 姓
    const part = recs.filter((r) => r.name.indexOf(q) >= 0);      // 部分符合
    const seen = new Set();
    return given.concat(family, part).filter((r) => !seen.has(r.no) && seen.add(r.no));
  }

  function runLookup() {
    const box = $('#lookupResult');
    const sub = state.data && state.data.submissions;
    if (!sub || sub.error) { box.innerHTML = '<p class="error">目前讀不到作業表，請稍後再試</p>'; return; }
    const q = $('#lookupInput').value.trim();
    if (!q) { box.innerHTML = ''; return; }
    const found = findStudents(q);
    if (!found.length) {
      box.innerHTML = '<p class="empty">找不到「' + esc(q) + '」，請確認座號或姓名有沒有打錯。</p>';
      return;
    }
    box.innerHTML = (found.length > 1 ? '<p class="date">找到 ' + found.length + ' 位同學</p>' : '') +
      found.map((r) => {
        const s = student(r.name);
        const bad = sub.homeworks.filter((hw) => r.status[hw] === '未訂正' || r.status[hw] === '缺交');
        const color = s && s.group ? groupColor(s.group) : 'var(--st-blank)';
        const list = bad.length
          ? '<ul class="lookup-list">' + bad.map((hw) => {
              const st = r.status[hw];
              return '<li><span class="hw">' + esc(hw) + '</span><span class="st ' + (st === '缺交' ? 'st-miss' : 'st-fix') + '">' + esc(st) + '</span></li>';
            }).join('') + '</ul>'
          : '<p class="all-ok">目前登記的作業都 OK</p>';
        return '<div class="lookup-card" style="--g:' + color + '">' +
          '<h3><span class="no">' + r.no + '</span>' + esc(r.name) +
          (s && s.group ? '<small>' + esc(s.group) + '</small>' : '') +
          (bad.length ? '<span class="count">' + bad.length + ' 項要處理</span>' : '') + '</h3>' + list + '</div>';
      }).join('');
  }

  function toggleLookup() {
    const p = $('#lookupPanel');
    p.hidden = !p.hidden;
    $('#lookupBtn').setAttribute('aria-expanded', String(!p.hidden));
    if (!p.hidden) { $('#lookupInput').focus(); runLookup(); }
  }

  function goSummary() {
    const t = $('#pendingTitle');
    t.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    t.focus({ preventScroll: true });
  }

  function renderSubmitMeta(text) {
    const sub = state.data.submissions;
    if (!sub || sub.error) return;
    if (text) { $('#submitMeta').textContent = text; return; }
    const t = sub.readAt ? new Date(sub.readAt) : null;
    $('#submitMeta').textContent = '試算表分頁「' + sub.tab + '」' +
      (t ? '，' + t.getHours() + ':' + String(t.getMinutes()).padStart(2, '0') + ' 同步' : '');
  }

  // 點格子：立即改畫面，0.7 秒內的連續點擊合併成一次寫回
  function cycleSubmission(btn) {
    const sub = state.data.submissions;
    const no = Number(btn.dataset.no);
    const hw = btn.dataset.hw;
    const rec = sub.records.find((r) => r.no === no);
    if (!rec) return;
    const cur = rec.status[hw] || '';
    const next = CYCLE[(CYCLE.indexOf(cur) + 1) % CYCLE.length];
    rec.status[hw] = next;
    state.pendingSub[no + '|' + hw] = next;
    renderSubmit();
    renderSubmitMeta('儲存中…');
    clearTimeout(state.subTimer);
    state.subTimer = setTimeout(flushSubmissions, 700);
  }

  async function flushSubmissions() {
    clearTimeout(state.subTimer);
    const keys = Object.keys(state.pendingSub);
    if (!keys.length || state.subSaving) return;
    const batch = state.pendingSub;
    state.pendingSub = {};
    state.subSaving = true;
    const items = keys.map((k) => {
      const i = k.indexOf('|');
      return { no: Number(k.slice(0, i)), homework: k.slice(i + 1), status: batch[k] };
    });
    try {
      await api('setSubmission', { items: items }, true);
      state.data.submissions.readAt = new Date().toISOString();
      renderSubmit();
    } catch (e) {
      toast('訂正狀態沒有存到：' + e.message + '，已重新讀取試算表', true);
      await refreshSubmissions(true);
    } finally {
      state.subSaving = false;
      if (Object.keys(state.pendingSub).length) flushSubmissions();
    }
  }

  async function refreshSubmissions(force) {
    if (!force && (Object.keys(state.pendingSub).length || state.subSaving)) return;
    try {
      state.data.submissions = await api('getSubmissions');
      renderSubmit();
    } catch (e) { /* 背景更新失敗就略過 */ }
  }

  async function addHomeworkColumn(e) {
    e.preventDefault();
    const name = $('#newHwName').value.trim();
    if (!name) return;
    await flushSubmissions();
    try {
      state.data.submissions = await api('addHomeworkColumn', { name: name }, true);
      $('#newHwName').value = '';
      renderSubmit();
      toast('已新增作業「' + name + '」');
    } catch (err) { toast(err.message, true); }
  }

  async function changeHwTab() {
    const sel = $('#hwTabSelect');
    let tab = sel.value;
    let create = false;
    if (tab === '__new') {
      tab = (prompt('新分頁名稱（例如：二段）') || '').trim();
      create = true;
      if (!tab) { renderSubmit(); return; }
    }
    await flushSubmissions();
    try {
      state.data.submissions = await api('setHwTab', { tab: tab, create: create }, true);
      renderSubmit();
      toast('已切換到分頁「' + tab + '」');
    } catch (err) {
      toast(err.message, true);
      renderSubmit();
    }
  }

  /* ================= 管理模式 ================= */
  function setAdmin(on) {
    state.admin = on;
    document.body.classList.toggle('admin', on);
    $('#modeBtn').textContent = on ? '管理模式：登出' : '老師登入';
    if (state.data) {
      renderScores();
      renderSeats();
      renderDrawResult();
    }
  }

  async function login(pw, silent) {
    state.password = pw;
    try {
      await api('verifyPassword', {}, true);
      try { sessionStorage.setItem(PW_KEY, pw); } catch (e) { /* 無痕模式 */ }
      setAdmin(true);
      return true;
    } catch (e) {
      state.password = '';
      try { sessionStorage.removeItem(PW_KEY); } catch (err) { /* ignore */ }
      if (!silent) throw e;
      return false;
    }
  }

  async function logout() {
    if (state.seatDirty && !confirm('座位還沒儲存，登出會放棄這些變更。確定嗎？')) return;
    await flushSubmissions();
    state.password = '';
    try { sessionStorage.removeItem(PW_KEY); } catch (e) { /* ignore */ }
    if (state.seatDirty) {
      state.seatGrid = clone(state.data.seats);
      state.seatDirty = false;
      state.seatHistory = [];
    }
    if (state.groupEdit) closeGroupEditor();
    setAdmin(false);
    toast('已登出');
  }

  /* ================= 分頁 ================= */
  function showTab(name) {
    state.tab = name;
    $$('.tabs [role="tab"]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    $$('.panel').forEach((p) => { p.hidden = p.id !== 'tab-' + name; });
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    if (name === 'submit' && state.data) refreshSubmissions();
  }

  /* ================= 事件 ================= */
  function bindEvents() {
    // 調整分組
    $('#groupEditBtn').addEventListener('click', openGroupEditor);
    $('#groupCancelBtn').addEventListener('click', closeGroupEditor);
    $('#groupSaveBtn').addEventListener('click', saveGroupEdit);
    $('#groupAddBtn').addEventListener('click', () => {
      const n = state.groupEdit.length + 1;
      state.groupEdit.push({ name: '第' + n + '組', from: '', members: { 教授: '', 研究員: '', 文書1: '', 文書2: '', 總務: '' } });
      drawGroupEditor();
    });
    $('#groupEditBoard').addEventListener('input', (e) => {
      if (!e.target.classList.contains('ge-name')) return;
      state.groupEdit[Number(e.target.dataset.gi)].name = e.target.value;
      checkGroupEdit();
    });
    $('#groupEditBoard').addEventListener('click', (e) => {
      const b = e.target.closest('.ge-del');
      if (!b) return;
      const g = state.groupEdit[Number(b.dataset.gi)];
      const pts = g.from ? (state.data.scores.totals[g.from] || 0) : 0;
      if (!confirm('刪除「' + g.name + '」？組員會變成未分組' + (pts ? '，這組的 ' + pts + ' 分在儲存後會消失' : '') + '。')) return;
      state.groupEdit.splice(Number(b.dataset.gi), 1);
      drawGroupEditor();
    });
    // 段考結算排行榜
    ['#bonus1', '#bonus2', '#bonus3'].forEach((id) => $(id).addEventListener('input', () => { if (state.gapBoard) gapCalc(); }));
    $('#boardTitle').addEventListener('input', () => { if (state.gapBoard) state.gapBoard.title = $('#boardTitle').value.trim() || state.gapBoard.title; });
    $('#boardAwardBtn').addEventListener('click', awardBoard);
    $('#boardPublishBtn').addEventListener('click', () => publishBoard(false));
    $('#boardBigBtn').addEventListener('click', () => openBoardBig(state.gapBoard));
    $('#boardBlockBig').addEventListener('click', () => openBoardBig(state.data.board));
    $('#boardRemoveBtn').addEventListener('click', removeBoard);
    $('#boardBigClose').addEventListener('click', closeBoardBig);
    const onReveal = (root) => (e) => {
      const card = e.target.closest('.rc-card');
      const act = e.target.closest('[data-reveal]');
      const hits = root.querySelector('.reveal-hits');
      const cards = Array.from(root.querySelectorAll('.rc-card'));
      const showHits = (on) => { if (hits) hits.dataset.hitsHidden = on ? 'false' : 'true'; };
      if (card) {
        card.setAttribute('aria-pressed', String(card.getAttribute('aria-pressed') !== 'true'));
        if (cards.every((c) => c.getAttribute('aria-pressed') === 'true')) showHits(true);
      } else if (act) {
        const k = act.dataset.reveal;
        if (k === 'all') { cards.forEach((c) => c.setAttribute('aria-pressed', 'true')); showHits(true); }
        if (k === 'reset') { cards.forEach((c) => c.setAttribute('aria-pressed', 'false')); showHits(false); }
        if (k === 'hits') showHits(true);
      }
    };
    $('#boardBigBody').addEventListener('click', onReveal($('#boardBigBody')));
    $('#boardBlockBody').addEventListener('click', onReveal($('#boardBlockBody')));
    $('#boardBig').addEventListener('click', (e) => { if (e.target.id === 'boardBig') closeBoardBig(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#boardBig').hidden) closeBoardBig(); });
    // 兌換商店
    $('#shopOrder').addEventListener('input', (e) => {
      const inp = e.target.closest('input.qty');
      if (!inp) return;
      const n = Math.max(0, Math.min(999, Math.floor(Number(inp.value) || 0)));
      state.shopCart[inp.dataset.g] = state.shopCart[inp.dataset.g] || {};
      if (n) state.shopCart[inp.dataset.g][inp.dataset.i] = n; else delete state.shopCart[inp.dataset.g][inp.dataset.i];
      updateOrderSummary();
    });
    $('#shopClearBtn').addEventListener('click', () => { state.shopCart = {}; renderOrderTable(); });
    $('#walletTabs').addEventListener('click', (e) => {
      const b = e.target.closest('.wallet-tab');
      if (!b || (state.shopWallet || '') === b.dataset.w) return;
      if (Object.keys(state.shopCart || {}).some((g) => Object.keys(state.shopCart[g]).length) &&
          !confirm('兌換登記表裡還有沒送出的數量，換段考會清空，確定嗎？')) return;
      state.shopWallet = b.dataset.w;
      state.shopCart = {};
      renderShop();
    });
    $('#shopRedeemBtn').addEventListener('click', redeem);
    $('#shopLog').addEventListener('click', (e) => {
      const b = e.target.closest('.undo-redeem');
      if (b && confirm('確定撤銷這筆兌換？點數會退回該組。')) undoRedeem([b.dataset.id], ledger().wallet);
    });
    $('#shopEditor').addEventListener('input', (e) => {
      const k = e.target.dataset.k;
      if (k == null) return;
      state.shopEditing = true;
      if (e.target.classList.contains('ed-name')) state.shopEdit[k].name = e.target.value;
      if (e.target.classList.contains('ed-pr')) state.shopEdit[k].price = e.target.value;
    });
    $('#shopEditor').addEventListener('click', (e) => {
      const b = e.target.closest('.ed-del');
      if (!b) return;
      state.shopEditing = true;
      state.shopEdit.splice(Number(b.dataset.k), 1);
      drawShopEditor();
    });
    $('#shopAddItemBtn').addEventListener('click', () => {
      state.shopEditing = true;
      state.shopEdit.push({ id: '', name: '', price: '' });
      drawShopEditor();
      const names = $$('#shopEditor .ed-name');
      if (names.length) names[names.length - 1].focus();
    });
    $('#shopSaveItemsBtn').addEventListener('click', saveShopItems);
    // 目標差距計算
    try { const g = localStorage.getItem(GAP_KEY); if (g) $('#gapInput').value = g; } catch (e) { /* ignore */ }
    $('#gapCalcBtn').addEventListener('click', () => { if (!$('#boardTitle').value.trim() && state.data) $('#boardTitle').value = state.data.scores.term + ' 結算'; }, true);
    $('#gapCalcBtn').addEventListener('click', gapCalc);
    $$('input[name="gapSort"]').forEach((r) => r.addEventListener('change', gapCalc));
    $('#gapCopyBtn').addEventListener('click', gapCopy);
    $$('.tabs [role="tab"]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
    $('#refreshBtn').addEventListener('click', () => load(true));

    // 登入
    const dlg = $('#loginDialog');
    $('#modeBtn').addEventListener('click', () => {
      if (state.admin) { logout(); return; }
      $('#loginError').hidden = true;
      $('#pwInput').value = '';
      dlg.showModal();
      $('#pwInput').focus();
    });
    $('#loginCancel').addEventListener('click', () => dlg.close());
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#loginSubmit');
      btn.disabled = true;
      btn.textContent = '確認中…';
      try {
        await login($('#pwInput').value);
        dlg.close();
        toast('已進入管理模式');
      } catch (err) {
        $('#loginError').textContent = err.message;
        $('#loginError').hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = '登入';
      }
    });

    // 作業與分數
    $('#hwForm').addEventListener('submit', publishHomework);
    $('#groupCards').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !state.admin) return;
      const g = b.dataset.group;
      if (b.classList.contains('act-full')) recordCheck(g, []);
      else if (b.classList.contains('act-miss')) openMissDialog(g);
      else if (b.classList.contains('act-pts')) openPointDialog({ group: g });
      else if (b.classList.contains('undo-check') && confirm('確定撤銷這筆作業紀錄嗎？分數也會一起扣回來。')) undoCheck(b.dataset.id);
    });
    $('#scoreLogMore').addEventListener('click', () => { state.showAllLog = !state.showAllLog; renderScores(); });
    $('#scoreLog').addEventListener('click', (e) => {
      const b = e.target.closest('.undo');
      if (!b || !confirm('確定撤銷這筆加分嗎？')) return;
      if (b.dataset.hw) undoCheck(b.dataset.id);
      else undoPoints([b.dataset.id]);
    });
    $('#checkLabel').value = defaultLabel();
    $('#checkLabel').addEventListener('input', () => { if (state.data) renderScores(); });

    // 作業未完成視窗
    $('#missInput').addEventListener('input', updateMissPreview);
    $('#missChips').addEventListener('click', (e) => {
      const b = e.target.closest('.miss-chip');
      if (!b) return;
      const nos = parseMissing();
      const no = Number(b.dataset.no);
      const next = nos.indexOf(no) >= 0 ? nos.filter((n) => n !== no) : nos.concat(no);
      $('#missInput').value = next.sort((a, c) => a - c).join(' ');
      updateMissPreview();
    });
    $('#missForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const nos = parseMissing();
      if (!nos.length || !$('#missError').hidden) return;
      $('#missDialog').close();
      recordCheck(missGroup, nos);
    });
    $('#missCancel').addEventListener('click', () => $('#missDialog').close());
    $('#saveTotalsBtn').addEventListener('click', saveTotals);
    $('#newTermBtn').addEventListener('click', newTerm);
    $$('input[name="termGroups"]').forEach((r) => r.addEventListener('change', () => {
      $('#termGroupsBox').hidden = $('input[name="termGroups"]:checked').value !== 'new';
    }));
    $('#termGroupsInput').addEventListener('input', renderTermPreview);

    // 加分視窗
    $('#pointPresets').addEventListener('click', (e) => {
      const b = e.target.closest('.pt-btn');
      if (b) pointFromDialog(Number(b.dataset.base));
    });
    $('#pointForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = Number($('#pointCustom').value);
      if (!v) { toast('請輸入分數'); return; }
      pointFromDialog(v);
    });
    $('#pointCancel').addEventListener('click', () => $('#pointDialog').close());

    // 籤筒
    $$('input[name="drawMode"]').forEach((r) => r.addEventListener('change', syncDrawFields));
    $('#drawNoRepeat').addEventListener('change', renderDrawPool);
    $('#drawRole').addEventListener('change', renderDrawPool);
    // 抽籤設定：收在「設定」按鈕裡，勾選狀態記在這台電腦
    const SET_KEY = 'bio704_drawset';
    try {
      const sv = JSON.parse(localStorage.getItem(SET_KEY) || '{}');
      if (sv.noRepeat != null) $('#drawNoRepeat').checked = sv.noRepeat;
      if (sv.fair != null) $('#drawFair').checked = sv.fair;
    } catch (e) { /* ignore */ }
    ['#drawNoRepeat', '#drawFair'].forEach((id) => $(id).addEventListener('change', () => {
      try { localStorage.setItem(SET_KEY, JSON.stringify({ noRepeat: $('#drawNoRepeat').checked, fair: $('#drawFair').checked })); } catch (e) { /* ignore */ }
    }));
    $('#drawSettingsBtn').addEventListener('click', () => {
      const p = $('#drawSettings');
      p.hidden = !p.hidden;
      $('#drawSettingsBtn').setAttribute('aria-expanded', String(!p.hidden));
      if (!p.hidden) renderDrawPool();
    });
    document.addEventListener('click', (e) => {
      const p = $('#drawSettings');
      if (!p.hidden && !e.target.closest('.draw-settings-wrap')) {
        p.hidden = true;
        $('#drawSettingsBtn').setAttribute('aria-expanded', 'false');
      }
    });
    try { $('#drawBoost').checked = localStorage.getItem(BOOST_KEY) !== '0'; } catch (e) { /* ignore */ }
    $('#drawBoost').addEventListener('change', (e) => {
      try { localStorage.setItem(BOOST_KEY, e.target.checked ? '1' : '0'); } catch (err) { /* ignore */ }
      renderBoostHint();
    });
    $('#drawBtn').addEventListener('click', doDraw);
    $('#drawResetBtn').addEventListener('click', resetDrawn);
    $('#drawResult').addEventListener('click', (e) => {
      const b = e.target.closest('.pt-btn');
      if (b && state.admin) drawPoints(b);
    });

    // 座位
    $('#addRowBtn').addEventListener('click', addSeatRow);
    $('#delRowBtn').addEventListener('click', deleteSeatRow);
    $('#undoSeatBtn').addEventListener('click', undoSeats);
    $('#saveSeatBtn').addEventListener('click', saveSeats);
    $('#seatGrid').addEventListener('click', (e) => {
      const card = e.target.closest('.card');
      if (card && state.admin && Date.now() - state.lastDragEnd > 300) {
        openPointDialog({ student: card.dataset.name });
      }
    });

    // 訂正狀況
    $('#submitTable').addEventListener('click', (e) => {
      const b = e.target.closest('button.st');
      if (b && state.admin) cycleSubmission(b);
    });
    $('#addHwForm').addEventListener('submit', addHomeworkColumn);
    $('#lookupBtn').addEventListener('click', toggleLookup);
    $('#summaryBtn').addEventListener('click', goSummary);
    $('#lookupForm').addEventListener('submit', (e) => { e.preventDefault(); runLookup(); });
    $('#lookupInput').addEventListener('input', runLookup);
    $('#hwTabSelect').addEventListener('change', changeHwTab);

    // 在「訂正狀況」頁時每分鐘自動同步一次試算表
    setInterval(() => {
      if (state.tab === 'submit' && state.data && document.visibilityState === 'visible') refreshSubmissions();
    }, 60000);

    window.addEventListener('beforeunload', (e) => {
      if (state.seatDirty || Object.keys(state.pendingSub).length) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  /* ================= 示範模式（GAS_URL 留空時） ================= */
  const DEMO_DB = (function () {
    const names = ['王玨琋', '王思甯', '王婷藝', '林杰宓', '林禹希', '林宸妃', '倪苡菲', '張安柔', '張芝婕', '許婕羚',
      '陳侑萱', '陳亮晴', '陳品璇', '陳秋彤', '陳語晴', '陳瑾妍', '曾楷扉', '黃羽璐', '黃煒筑', '劉羽瑄', '劉芸瑄', '劉宸均', '蔡誠萱'];
    const groups = [
      { name: '美秀組', members: { 教授: '蔡誠萱', 研究員: '張安柔', 文書1: '林宸妃', 文書2: '陳語晴', 總務: '黃煒筑' } },
      { name: '虎克組', members: { 教授: '倪苡菲', 研究員: '林杰宓', 文書1: '曾楷扉', 文書2: '劉羽瑄', 總務: '陳秋彤' } },
      { name: '林奈組', members: { 教授: '陳瑾妍', 研究員: '黃羽璐', 文書1: '劉芸瑄', 文書2: '', 總務: '許婕羚' } },
      { name: '達爾文組', members: { 教授: '陳品璇', 研究員: '林禹希', 文書1: '陳侑萱', 文書2: '', 總務: '劉宸均' } },
      { name: '孟德爾組', members: { 教授: '王思甯', 研究員: '王婷藝', 文書1: '王玨琋', 文書2: '陳亮晴', 總務: '張芝婕' } },
    ];
    const info = {};
    groups.forEach((g) => Object.keys(g.members).forEach((slot) => {
      const n = g.members[slot];
      if (n) info[n] = { group: g.name, slot: slot, role: slot.replace(/\d/, '') };
    }));
    const code = { O: 'OK', F: '未訂正', M: '缺交', _: '' };
    const raw = ['FO_', 'OO_', 'OOF', 'OOF', 'OO_', 'FF_', 'OO_', 'OOF', 'FOM', 'FO_', 'FF_', 'FF_', 'OF_', 'FF_', 'OO_', 'OO_',
      'FF_', 'FF_', 'FF_', 'FF_', 'FFF', 'FF_', 'FF_'];
    const hws = ['CH0-1', 'CH0-2', 'CH1-1'];
    return {
      weights: { 教授: 1, 研究員: 1.2, 文書: 1.5, 總務: 2, 全組: 1 },
      roleSlots: ['教授', '研究員', '文書1', '文書2', '總務'],
      hwStatuses: ['OK', '未訂正', '缺交', ''],
      groups: groups,
      students: names.map((n, i) => Object.assign({ no: i + 1, name: n }, info[n] || { group: null, role: null, slot: null })),
      seats: [
        ['王婷藝', '林杰宓', '林禹希', '林宸妃', '倪苡菲'],
        ['許婕羚', '曾楷扉', '陳侑萱', '劉宸均', '張安柔'],
        ['劉芸瑄', '陳品璇', '陳秋彤', '陳語晴', '黃煒筑'],
        ['陳瑾妍', '黃羽璐', '張芝婕', '陳亮晴', '蔡誠萱'],
        ['', '劉羽瑄', '王玨琋', '王思甯', ''],
      ],
      scores: { term: '第二次段考', startedAt: '10/19', totals: { 美秀組: 0, 虎克組: 0, 林奈組: 0, 達爾文組: 0, 孟德爾組: 0 }, log: [] },
      history: [],
      hwCheckRule: { full: 30, perMissing: 20, alert: 3 },
      shop: { items: [{ id: 'i1', name: '小熊軟糖', price: 40 }], spent: {}, counts: {}, log: [], wallets: [] },
      board: null,
      hwChecks: { term: '第二次段考', records: [], counts: {} },
      homework: {
        current: { date: '10/8', text: '1. 白講CH2-1\n2. 習作 CH2-1\n3. 小藍CH2-1\n4. 訂正CH2-1' },
        previous: { date: '10/5', text: '1. 白講CH1-4\n2. 習作 CH1-4\n3. 小藍CH1-4\n4. 訂正CH1-3' },
      },
      submissions: {
        tab: '一段', tabs: ['一段'], homeworks: hws, readAt: new Date().toISOString(),
        records: names.map((n, i) => {
          const status = {};
          hws.forEach((h, k) => { status[h] = code[raw[i][k]]; });
          return { no: i + 1, name: n, status: status };
        }),
      },
    };
  })();

  function demoApi(action, p) {
    const db = DEMO_DB;
    const now = () => { const d = new Date(); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); };
    return new Promise((resolve, reject) => setTimeout(() => {
      try {
        if (action !== 'getAll' && action !== 'getSubmissions' && state.password !== 'demo') {
          throw new Error(action === 'verifyPassword' ? '密碼錯誤（示範模式的密碼是 demo）' : 'UNAUTHORIZED');
        }
        switch (action) {
          case 'getAll': return resolve(clone(db));
          case 'getSubmissions': return resolve(clone(db.submissions));
          case 'verifyPassword': return resolve({ valid: true });
          case 'saveSeats': db.seats = clone(p.grid); return resolve({ seats: clone(p.grid) });
          case 'addPoints': {
            const results = p.items.map((it) => {
              const w = db.weights[it.role] == null ? 1 : db.weights[it.role];
              const x = { id: Math.random().toString(16).slice(2, 10), time: now(), group: it.group, student: it.student || '',
                          role: it.role || '全組', base: it.base, weight: w, delta: round1(it.base * w), reason: it.reason || '', undone: false };
              db.scores.totals[x.group] = round1((db.scores.totals[x.group] || 0) + x.delta);
              db.scores.log.unshift(x);
              return x;
            });
            return resolve({ results: results, scores: clone(db.scores) });
          }
          case 'undoPoints': {
            const x = db.scores.log.find((l) => l.id === p.id);
            if (!x || x.undone) throw new Error('找不到這筆紀錄或已撤銷');
            x.undone = true;
            db.scores.totals[x.group] = round1(db.scores.totals[x.group] - x.delta);
            return resolve({ undone: p.id, scores: clone(db.scores) });
          }
          case 'setTotals': Object.assign(db.scores.totals, p.totals); return resolve({ scores: clone(db.scores) });
          case 'saveGroups': {
            const totals = {};
            p.groups.forEach((g) => { totals[g.name] = g.from && db.scores.totals[g.from] != null ? db.scores.totals[g.from] : 0; });
            db.groups = p.groups.map((g) => ({ name: g.name, members: g.members }));
            db.scores.totals = totals;
            const info = {};
            db.groups.forEach((g) => Object.keys(g.members).forEach((slot) => { const n = g.members[slot]; if (n) info[n] = { group: g.name, slot: slot, role: slot.replace(/\d/, '') }; }));
            db.students = db.students.map((s) => Object.assign({ no: s.no, name: s.name }, info[s.name] || { group: null, role: null, slot: null }));
            return resolve(clone(db));
          }
          case 'startTerm': {
            if (p.term === db.scores.term) throw new Error('新段考的名稱跟目前一樣');
            db.shop.wallets = db.shop.wallets || [];
            db.shop.wallets.unshift({ id: 'w' + Math.random().toString(16).slice(2, 8), term: db.scores.term, from: db.scores.startedAt, to: now().split(' ')[0],
              groups: db.groups.map((g) => g.name), totals: clone(db.scores.totals), spent: clone(db.shop.spent), counts: clone(db.shop.counts), log: clone(db.shop.log) });
            db.history.push({ term: db.scores.term, from: db.scores.startedAt, to: now().split(' ')[0], totals: clone(db.scores.totals) });
            if (p.groups) {
              db.groups = clone(p.groups);
              const info = {};
              db.groups.forEach((g) => Object.keys(g.members).forEach((slot) => { const n = g.members[slot]; if (n) info[n] = { group: g.name, slot: slot, role: slot.replace(/\d/, '') }; }));
              db.students = db.students.map((s) => Object.assign({ no: s.no, name: s.name }, info[s.name] || { group: null, role: null, slot: null }));
            }
            db.scores = { term: p.term, startedAt: now().split(' ')[0], totals: Object.fromEntries(db.groups.map((g) => [g.name, 0])), log: [] };
            db.shop.spent = {}; db.shop.counts = {}; db.shop.log = [];
            db.hwChecks = { term: p.term, records: [], counts: {} };
            return resolve(clone(db));
          }
          case 'newTerm': {
            db.history.push({ term: db.scores.term, from: db.scores.startedAt, to: now().split(' ')[0], totals: clone(db.scores.totals) });
            Object.keys(db.scores.totals).forEach((k) => { db.scores.totals[k] = 0; });
            db.scores.term = p.term; db.scores.log = []; db.hwChecks = { term: p.term, records: [], counts: {} };
            return resolve({ scores: clone(db.scores), history: clone(db.history) });
          }
          case 'setHomework': {
            const entry = { date: now().split(' ')[0], text: p.text };
            if (p.edit) db.homework.current = entry;
            else { db.homework.previous = db.homework.current; db.homework.current = entry; }
            return resolve({ homework: clone(db.homework) });
          }
          case 'setSubmission':
            p.items.forEach((it) => { db.submissions.records.find((r) => r.no === it.no).status[it.homework] = it.status; });
            return resolve({ updated: p.items });
          case 'addHomeworkColumn':
            db.submissions.homeworks.push(p.name);
            db.submissions.records.forEach((r) => { r.status[p.name] = ''; });
            return resolve(clone(db.submissions));
          case 'setHwTab': throw new Error('示範模式不能切換分頁');
          case 'saveBoard': {
            if (p.board == null) { db.board = null; return resolve({ board: null }); }
            db.board = Object.assign({}, clone(p.board), { date: now().split(' ')[0] });
            return resolve({ board: clone(db.board) });
          }
          case 'saveShopItems': {
            const old = db.shop.items;
            const used = (id) => Object.values(db.shop.counts[id] || {}).some((n) => n > 0);
            const keep = p.items.map((it) => {
              if (!String(it.name || '').trim()) throw new Error('有品項沒有名稱');
              if (!(Number(it.price) > 0)) throw new Error('「' + it.name + '」的單價要大於 0');
              return { id: it.id || 'i' + Math.random().toString(16).slice(2, 8), name: String(it.name).trim(), price: Number(it.price) };
            });
            old.forEach((o) => { if (!keep.some((k) => k.id === o.id) && used(o.id)) keep.push(Object.assign({}, o, { hidden: true })); });
            db.shop.items = keep;
            return resolve({ shop: clone(db.shop) });
          }
          case 'redeem': {
            const ids = [];
            const W = p.wallet ? db.shop.wallets.find((w) => w.id === p.wallet) : null;
            const L = W || { totals: db.scores.totals, spent: db.shop.spent, counts: db.shop.counts, log: db.shop.log };
            p.orders.forEach((o) => {
              let cost = 0;
              const lines = o.lines.map((l) => { const it = db.shop.items.find((x) => x.id === l.id); cost += it.price * l.qty; return [it.id, it.name, it.price, l.qty]; });
              const bal = (L.totals[o.group] || 0) - (L.spent[o.group] || 0);
              if (cost > bal) throw new Error(o.group + '的餘額只有 ' + bal + '，不夠兌換 ' + cost + ' 點');
              L.spent[o.group] = (L.spent[o.group] || 0) + cost;
              lines.forEach((l) => { L.counts[l[0]] = L.counts[l[0]] || {}; L.counts[l[0]][o.group] = (L.counts[l[0]][o.group] || 0) + l[3]; });
              const id = Math.random().toString(16).slice(2, 10); ids.push(id);
              L.log.unshift({ id: id, time: now(), group: o.group, lines: lines, cost: cost, undone: false });
            });
            return resolve({ ids: ids, shop: clone(db.shop) });
          }
          case 'undoRedeem': {
            const L = p.wallet ? db.shop.wallets.find((w) => w.id === p.wallet) : db.shop;
            const x = L.log.find((l) => l.id === p.id);
            if (!x || x.undone) throw new Error('找不到這筆或已撤銷');
            x.undone = true;
            L.spent[x.group] -= x.cost;
            x.lines.forEach((l) => { L.counts[l[0]][x.group] -= l[3]; });
            return resolve({ undone: p.id, shop: clone(db.shop) });
          }

          case 'recordHomeworkCheck': {
            const delta = 30 - 20 * p.missing.length;
            const id = Math.random().toString(16).slice(2, 10);
            const rec = { id: id, date: now().split(' ')[0], label: p.label, group: p.group, missing: p.missing.slice().sort((a, b) => a - b), delta: delta, undone: false };
            db.hwChecks.records.push(rec);
            rec.missing.forEach((no) => { db.hwChecks.counts[no] = (db.hwChecks.counts[no] || 0) + 1; });
            db.scores.totals[p.group] = round1((db.scores.totals[p.group] || 0) + delta);
            db.scores.log.unshift({ id: id, time: now(), group: p.group, student: '', role: '全組', base: delta, weight: 1, delta: delta,
              reason: p.label + '：' + (rec.missing.length ? rec.missing.join('、') + ' 號未完成' : '全數完成'), undone: false });
            return resolve({ check: rec, scores: clone(db.scores), hwChecks: clone(db.hwChecks) });
          }
          case 'undoHomeworkCheck': {
            const rec = db.hwChecks.records.find((x) => x.id === p.id);
            if (!rec || rec.undone) throw new Error('找不到這筆紀錄或已撤銷');
            rec.undone = true;
            rec.missing.forEach((no) => { db.hwChecks.counts[no]--; if (!db.hwChecks.counts[no]) delete db.hwChecks.counts[no]; });
            db.scores.totals[rec.group] = round1(db.scores.totals[rec.group] - rec.delta);
            const l = db.scores.log.find((x) => x.id === p.id); if (l) l.undone = true;
            return resolve({ undone: p.id, scores: clone(db.scores), hwChecks: clone(db.hwChecks) });
          }
          default: throw new Error('示範模式不支援：' + action);
        }
      } catch (e) { reject(e); }
    }, 250));
  }

  /* ================= 啟動 ================= */
  async function init() {
    bindEvents();
    syncDrawFields();
    const fromHash = location.hash.replace('#', '');
    showTab(['home', 'points', 'shop', 'draw', 'submit'].indexOf(fromHash) >= 0 ? fromHash : 'home');
    await load(false);
    let saved = '';
    try { saved = sessionStorage.getItem(PW_KEY) || ''; } catch (e) { /* ignore */ }
    if (saved) login(saved, true);
  }

  init();
})();
