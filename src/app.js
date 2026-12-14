import {
  DEFAULT_CONFIG,
  BASE_PROFILE_KEYS,
  EVENT_TEMPLATES,
  createInitialLives,
  createLifeFromArchetype,
  extractBaseProfile,
  runSimulation,
  runSensitivityAnalysis,
  formatWan,
  exportLedgerCsv,
} from './engine.js';
import {
  renderWealthChart,
  updateWealthCursor,
  renderCashflowChart,
  renderSalaryChart,
  renderExpenseChart,
} from './charts.js';

const STORAGE_KEY_V2 = 'retirement_life_simulator_lives_v2';
const STORAGE_KEY_V1 = 'retirement_life_simulator_state_v1';
const THEME_KEY = 'retirement_life_simulator_theme_v1';
const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 26; // 163.36

const state = {
  baseProfile: extractBaseProfile(DEFAULT_CONFIG),
  lives: createInitialLives(DEFAULT_CONFIG),
  activeLifeId: 'life-default-baseline',
  compareLifeId: '',
  mode: 'real', // 'real' | 'nominal'
  showP90: true,
  salaryPeriod: 'annual', // 'annual' | 'monthly'
  expensePeriod: 'annual', // 'annual' | 'monthly'
  showExpIncomeRef: true,
  activeVTab: 'wealth',
  ledgerFilter: 'all',
  expandedEventId: null,
  // Life Time-Machine state
  scrubAge: null,
  tmPlaying: false,
  tmSpeed: 1, // 1x or 2x
  tmTimer: null,
  // Cached simulation & animation state
  lastSim: null,
  lastSimMap: new Map(),
  prevKpiValues: {},
  isSliderDragging: false,
  shouldAnimateChart: true,
};

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getActiveLife() {
  let life = state.lives.find((l) => l.id === state.activeLifeId);
  if (!life) {
    life = state.lives[0];
    if (life) state.activeLifeId = life.id;
  }
  return life;
}

function getCompareLife() {
  if (!state.compareLifeId || state.compareLifeId === state.activeLifeId) return null;
  return state.lives.find((l) => l.id === state.compareLifeId) || null;
}

/* ==========================================================================
   Toast Feedback with Undo Support
   ========================================================================== */

function showToast(message, { undoAction = null, duration = 4200 } = {}) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.innerHTML = `<span>${escapeHtml(message)}</span>`;

  if (typeof undoAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-undo';
    btn.textContent = '復原';
    btn.addEventListener('click', () => {
      undoAction();
      toast.remove();
    });
    toast.appendChild(btn);
  }

  container.appendChild(toast);
  while (container.children.length > 3) {
    container.firstElementChild?.remove();
  }

  setTimeout(() => {
    if (!toast.isConnected) return;
    toast.style.transition = 'opacity 0.22s ease, transform 0.22s ease';
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(8px)';
    setTimeout(() => toast.remove(), 230);
  }, duration);
}

/* ==========================================================================
   Rolling KPI Counter Animation & Slider Fill Tracks
   ========================================================================== */

const activeRollRafs = new Map();

function animateKpiValue(el, key, targetVal, formatter, { instant = false } = {}) {
  if (!el) return;
  if (activeRollRafs.has(key)) {
    cancelAnimationFrame(activeRollRafs.get(key));
    activeRollRafs.delete(key);
  }

  const prev = state.prevKpiValues[key];
  state.prevKpiValues[key] = targetVal;

  if (instant || prev === undefined || !Number.isFinite(prev) || !Number.isFinite(targetVal) || Math.abs(targetVal - prev) < 0.05) {
    el.textContent = formatter(targetVal);
    return;
  }

  const start = performance.now();
  const dur = 340;
  function tick(now) {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    const cur = prev + (targetVal - prev) * eased;
    el.textContent = formatter(cur);
    if (t < 1) {
      activeRollRafs.set(key, requestAnimationFrame(tick));
    } else {
      activeRollRafs.delete(key);
      el.textContent = formatter(targetVal);
    }
  }
  activeRollRafs.set(key, requestAnimationFrame(tick));
}

function updateRangeFill(rangeEl) {
  if (!rangeEl || rangeEl.type !== 'range') return;
  const min = Number(rangeEl.min) || 0;
  const max = Number(rangeEl.max) || 100;
  const val = Number(rangeEl.value);
  const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
  rangeEl.style.setProperty('--fill', `${pct.toFixed(1)}%`);
}

function updateAllRangeFills() {
  document.querySelectorAll('input[type="range"]').forEach(updateRangeFill);
}

function positionTabIndicators() {
  const cTabs = document.getElementById('control-tabs');
  const cBar = document.getElementById('control-ink-bar');
  const activeCTab = cTabs?.querySelector('.control-tab.active');
  if (cBar && activeCTab) {
    cBar.style.width = `${activeCTab.offsetWidth}px`;
    cBar.style.transform = `translateX(${activeCTab.offsetLeft}px)`;
  }

  const vTabs = document.getElementById('viz-tabs');
  const vPill = document.getElementById('viz-pill-indicator');
  const activeVTab = vTabs?.querySelector('.viz-tab.active');
  if (vPill && activeVTab) {
    vPill.style.width = `${activeVTab.offsetWidth}px`;
    vPill.style.transform = `translateX(${activeVTab.offsetLeft}px)`;
  }
}

/* ==========================================================================
   Persistent Storage (v2 Multi-Life + v1 Migration)
   ========================================================================== */

function safeGetStorage(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetStorage(key, val) {
  try {
    window.localStorage.setItem(key, val);
    return true;
  } catch {
    return false;
  }
}

function formatTimeNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function showSaveStatus(message) {
  const pill = document.getElementById('save-status-pill');
  if (!pill) return;
  pill.textContent = message || `已儲存 ${formatTimeNow()}`;
  pill.classList.remove('flash');
  void pill.offsetWidth;
  pill.classList.add('flash');
  setTimeout(() => pill.classList.remove('flash'), 260);
}

function saveAllToStorage(customMsg = '') {
  const payload = {
    version: 2,
    baseProfile: state.baseProfile,
    lives: state.lives,
    activeLifeId: state.activeLifeId,
    compareLifeId: state.compareLifeId,
    mode: state.mode,
  };
  const ok = safeSetStorage(STORAGE_KEY_V2, JSON.stringify(payload));
  if (ok) {
    showSaveStatus(customMsg || `已自動儲存 ${formatTimeNow()}`);
  } else {
    showSaveStatus('本機儲存受限（請用右上「備份全部」存檔）');
  }
}

function normalizeLifeConfig(rawCfg) {
  return {
    ...clone(DEFAULT_CONFIG),
    ...rawCfg,
    events: Array.isArray(rawCfg?.events) ? rawCfg.events : [],
  };
}

function loadAllFromStorage() {
  const rawV2 = safeGetStorage(STORAGE_KEY_V2);
  if (rawV2) {
    try {
      const parsed = JSON.parse(rawV2);
      if (parsed && Array.isArray(parsed.lives) && parsed.lives.length > 0) {
        state.lives = parsed.lives.map((l) => ({
          id: l.id || `life-${Math.random().toString(36).slice(2, 8)}`,
          name: l.name || '未命名人生',
          tag: l.tag || '自訂',
          note: l.note || '',
          updatedAt: l.updatedAt || new Date().toISOString(),
          config: normalizeLifeConfig(l.config),
        }));
        state.baseProfile = extractBaseProfile(parsed.baseProfile || state.lives[0].config);
        state.activeLifeId = state.lives.some((l) => l.id === parsed.activeLifeId)
          ? parsed.activeLifeId
          : state.lives[0].id;
        state.compareLifeId = state.lives.some((l) => l.id === parsed.compareLifeId)
          ? parsed.compareLifeId
          : '';
        state.mode = parsed.mode === 'nominal' ? 'nominal' : 'real';
        return;
      }
    } catch {
      // Fallback below
    }
  }

  const rawV1 = safeGetStorage(STORAGE_KEY_V1);
  if (rawV1) {
    try {
      const parsed = JSON.parse(rawV1);
      if (parsed && parsed.config) {
        const cfg = normalizeLifeConfig(parsed.config);
        state.baseProfile = extractBaseProfile(cfg);
        state.lives = createInitialLives(state.baseProfile);
        state.lives[0].config = cfg;
        state.activeLifeId = state.lives[0].id;
        state.mode = parsed.mode === 'nominal' ? 'nominal' : 'real';
        saveAllToStorage('已還原先前設定');
      }
    } catch {
      // Fallback to defaults
    }
  }
}

/* ==========================================================================
   Theme Management
   ========================================================================== */

function initTheme() {
  const saved = safeGetStorage(THEME_KEY);
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const label = document.getElementById('theme-toggle-text');
  if (label) label.textContent = theme === 'dark' ? '淺色' : '深色';
  safeSetStorage(THEME_KEY, theme);
}

/* ==========================================================================
   Sync Controls <-> Active Life Config
   ========================================================================== */

function syncInputsFromState(forceAll = false) {
  const life = getActiveLife();
  if (!life) return;
  const cfg = life.config;

  const nameInput = document.getElementById('active-life-name-input');
  if (nameInput && (forceAll || document.activeElement !== nameInput)) {
    nameInput.value = life.name;
  }

  document.querySelectorAll('[data-key]').forEach((el) => {
    const key = el.dataset.key;
    if (!(key in cfg)) return;
    if (el.type === 'checkbox') {
      el.checked = Boolean(cfg[key]);
    } else {
      const isPct = el.dataset.percent === 'true';
      const val = isPct ? Math.round(Number(cfg[key]) * 1000) / 10 : Number(cfg[key]);
      if (forceAll || document.activeElement !== el) {
        el.value = String(val);
      }
    }
  });

  // Highlight active stress toggle cards
  document.getElementById('stress-card-crash')?.classList.toggle('is-active', Boolean(cfg.stressCrash));
  document.getElementById('stress-card-inflation')?.classList.toggle('is-active', Boolean(cfg.stressHighInflation));
  document.getElementById('stress-card-longevity')?.classList.toggle('is-active', Boolean(cfg.stressLongevity));
  document.getElementById('stress-card-pension')?.classList.toggle('is-active', Boolean(cfg.stressPensionCut));

  const healthFields = document.getElementById('health-boost-fields');
  if (healthFields) {
    healthFields.style.display = cfg.healthBoostEnabled ? 'flex' : 'none';
  }

  document.getElementById('btn-mode-real')?.classList.toggle('active', state.mode === 'real');
  document.getElementById('btn-mode-nominal')?.classList.toggle('active', state.mode === 'nominal');

  const delBtn = document.getElementById('btn-delete-life');
  if (delBtn) delBtn.disabled = state.lives.length <= 1;

  updateLiveInputHints(cfg);
  updateAllRangeFills();
  renderEventList();
}

function updateLiveInputHints(cfg) {
  const incHint = document.getElementById('hint-monthlyIncome');
  if (incHint) {
    const ntd = Math.round((Number(cfg.monthlyIncome) || 0) * 10000).toLocaleString('zh-TW');
    const baseAnnual = ((Number(cfg.monthlyIncome) || 0) * 12).toFixed(1);
    incHint.textContent = `約 NT$ ${ntd} / 月（12 個月本薪 ${baseAnnual} 萬）`;
  }

  const bonusHint = document.getElementById('hint-annualBonus');
  if (bonusHint) {
    const m = Number(cfg.monthlyIncome) || 0;
    const b = Number(cfg.annualBonus) || 0;
    const months = m > 0 ? (b / m).toFixed(1) : '0.0';
    bonusHint.textContent = `約 ${months} 個月月薪`;
  }

  const expHint = document.getElementById('hint-monthlyExpensePre');
  if (expHint) {
    const ntd = Math.round((Number(cfg.monthlyExpensePre) || 0) * 10000).toLocaleString('zh-TW');
    const annualExp = ((Number(cfg.monthlyExpensePre) || 0) * 12).toFixed(1);
    expHint.textContent = `約 NT$ ${ntd} / 月（年支出 ${annualExp} 萬）`;
  }
}

function updateConfigField(key, rawValue, { isPercent = false, isBoolean = false, commit = false, fromSlider = false } = {}) {
  const life = getActiveLife();
  if (!life) return;
  const cfg = life.config;

  state.isSliderDragging = fromSlider;

  if (isBoolean) {
    cfg[key] = Boolean(rawValue);
  } else {
    if (rawValue === '' || rawValue === '-' || rawValue === null || rawValue === undefined) {
      return;
    }
    let val = Number(rawValue);
    if (!Number.isFinite(val)) return;
    if (isPercent) val = val / 100;

    if (!commit) {
      if (key === 'currentAge' && (val < 18 || val > 90)) return;
      if (key === 'retireAge' && (val < 18 || val > 105)) return;
      if (key === 'lifeExpectancy' && (val <= cfg.currentAge || val > 110)) return;
      if (key === 'healthBoostAge' && (val < 50 || val > 105)) return;
      if ((key === 'laborInsuranceAge' || key === 'laborPensionAge') && (val < 50 || val > 85)) return;
    }

    cfg[key] = val;

    if (commit) {
      cfg.currentAge = Math.max(18, Math.min(90, Math.round(Number(cfg.currentAge) || 30)));
      cfg.lifeExpectancy = Math.max(cfg.currentAge + 1, Math.min(110, Math.round(Number(cfg.lifeExpectancy) || 90)));
      cfg.retireAge = Math.max(cfg.currentAge, Math.min(cfg.lifeExpectancy, Math.round(Number(cfg.retireAge) || 60)));
    } else {
      if (key === 'currentAge' && cfg.retireAge < val) cfg.retireAge = val;
      if (key === 'retireAge' && cfg.lifeExpectancy <= val) cfg.lifeExpectancy = Math.min(110, val + 5);
    }
  }

  if (BASE_PROFILE_KEYS.includes(key)) {
    state.baseProfile[key] = cfg[key];
  }
  life.updatedAt = new Date().toISOString();

  saveAllToStorage();
  syncInputsFromState(commit && !fromSlider);
  scheduleRender();
}

/* ==========================================================================
   Parallel Life Profiles Bar (with Animated Mini Success Bars)
   ========================================================================== */

function computeAllLivesFastSummaries() {
  state.lastSimMap.clear();
  for (const life of state.lives) {
    const sim = runSimulation({ ...life.config, monteCarloRuns: 200 });
    state.lastSimMap.set(life.id, sim);
  }
}

function renderLivesHub() {
  const row = document.getElementById('lives-cards-row');
  if (!row) return;
  row.innerHTML = '';

  for (const life of state.lives) {
    const sim = state.lastSimMap.get(life.id);
    const sr = sim ? sim.summary.successRate : 0;
    const level = sr >= 85 ? 'success' : sr >= 65 ? 'warning' : 'error';
    const isActive = life.id === state.activeLifeId;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `life-card-btn ${isActive ? 'active' : ''}`;
    btn.setAttribute('role', 'listitem');
    btn.innerHTML = `
      <div class="life-card-head">
        <span class="life-card-name" title="${escapeHtml(life.name)}">${escapeHtml(life.name)}</span>
        <span class="status-badge ${level} mono">${sr.toFixed(0)}%</span>
      </div>
      <div class="life-mini-bar"><div class="life-mini-bar-fill ${level}" style="width:${Math.max(4, sr).toFixed(1)}%;"></div></div>
      <div class="life-card-meta mono">${life.config.currentAge}→${life.config.retireAge}歲退・壽命${life.config.lifeExpectancy}歲</div>
    `;
    btn.addEventListener('click', () => {
      if (state.activeLifeId === life.id) return;
      stopTimeMachine();
      state.activeLifeId = life.id;
      state.expandedEventId = null;
      state.scrubAge = life.config.currentAge;
      state.shouldAnimateChart = true;
      state.isSliderDragging = false;
      if (state.compareLifeId === life.id) state.compareLifeId = '';
      saveAllToStorage(`已切換至「${life.name}」`);
      syncInputsFromState(true);
      scheduleRender();
    });
    row.appendChild(btn);
  }

  const select = document.getElementById('compare-life-select');
  if (select) {
    const others = state.lives.filter((l) => l.id !== state.activeLifeId);
    const currentCompare = state.compareLifeId;
    select.innerHTML = `<option value="">不疊加對照</option>${others
      .map(
        (l) =>
          `<option value="${escapeHtml(l.id)}" ${l.id === currentCompare ? 'selected' : ''}>對照：${escapeHtml(
            l.name
          )}</option>`
      )
      .join('')}`;
  }
}

/* ==========================================================================
   Interactive Expandable Life Events (Live Inline Slider & Age Editing!)
   ========================================================================== */

function renderEventTemplates() {
  const wrap = document.getElementById('event-templates');
  if (!wrap) return;
  wrap.innerHTML = '';
  EVENT_TEMPLATES.forEach((tpl) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'template-chip';
    btn.textContent = `+ ${tpl.name}`;
    btn.addEventListener('click', () => {
      const life = getActiveLife();
      if (!life) return;
      const cfg = life.config;
      const startAge =
        tpl.category === 'travel'
          ? cfg.retireAge
          : tpl.category === 'health'
            ? Math.max(cfg.retireAge, 78)
            : tpl.name.includes('半退休')
              ? cfg.retireAge
              : Math.min(cfg.retireAge - 1, cfg.currentAge + 3);
      const safeStart = Math.max(cfg.currentAge, Math.min(cfg.lifeExpectancy, startAge));
      const safeEnd =
        tpl.name.includes('升職') || tpl.name.includes('跳槽')
          ? Math.max(safeStart, cfg.retireAge - 1)
          : Math.min(cfg.lifeExpectancy, safeStart + tpl.duration - 1);

      const newEvt = {
        id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: tpl.name,
        category: tpl.category,
        type: tpl.type,
        amount: tpl.amount,
        startAge: safeStart,
        endAge: safeEnd,
        inflationAdjusted: tpl.inflationAdjusted,
        enabled: true,
      };
      cfg.events.push(newEvt);
      state.expandedEventId = newEvt.id;
      life.updatedAt = new Date().toISOString();
      saveAllToStorage(`已新增「${tpl.name}」`);
      showToast(`已加入「${tpl.name}」`, {
        undoAction: () => {
          cfg.events = cfg.events.filter((x) => x.id !== newEvt.id);
          saveAllToStorage('已復原新增事件');
          renderEventList();
          scheduleRender();
        },
      });
      renderEventList();
      scheduleRender();
    });
    wrap.appendChild(btn);
  });
}

function renderEventList() {
  const list = document.getElementById('event-list');
  const life = getActiveLife();
  if (!list || !life) return;
  const events = life.config.events || [];
  if (events.length === 0) {
    list.innerHTML = '<div class="field-hint">此人生尚未排程事件，可點選下方範本（買房／育兒／升職）或自行新增。</div>';
    return;
  }

  list.innerHTML = events
    .map((evt) => {
      const isOneTime = evt.startAge === evt.endAge;
      const spanText = isOneTime ? `${evt.startAge} 歲（單次）` : `${evt.startAge}–${evt.endAge} 歲（每年）`;
      const inflText = evt.inflationAdjusted !== false ? '隨通膨' : '固定名目';
      const sign = evt.type === 'income' ? '+' : '-';
      const isExpanded = state.expandedEventId === evt.id;
      const sliderMax = Math.max(500, Math.ceil((Number(evt.amount) || 50) * 2 / 50) * 50);

      return `
        <div class="event-item ${evt.enabled ? '' : 'disabled'} ${isExpanded ? 'expanded' : ''}" data-eid="${escapeHtml(evt.id)}">
          <div class="event-summary-row">
            <div class="event-left">
              <input type="checkbox" class="evt-toggle" ${evt.enabled ? 'checked' : ''} aria-label="啟用 ${escapeHtml(evt.name)}" />
              <div class="event-info evt-expand-trigger" title="點擊展開即時調整金額與年齡">
                <div class="event-name">${escapeHtml(evt.name)}</div>
                <div class="event-meta">${spanText}・${inflText}</div>
              </div>
            </div>
            <div class="event-right">
              <span class="event-amt mono ${evt.type}">${sign}${evt.amount}萬</span>
              <button type="button" class="icon-btn evt-expand-trigger" title="${isExpanded ? '收合編輯' : '展開即時編輯'}" aria-label="編輯事件">${isExpanded ? '▴' : '✎'}</button>
              <button type="button" class="icon-btn danger evt-delete" title="刪除此事件" aria-label="刪除 ${escapeHtml(evt.name)}">✕</button>
            </div>
          </div>
          <div class="event-inline-editor">
            <div class="field">
              <div class="field-row">
                <label style="font-size:0.75rem;">金額即時微調（${isOneTime ? '單次' : '每年'}）</label>
                <strong class="mono evt-inline-amt-label" style="font-size:0.78rem;color:${evt.type === 'income' ? 'var(--brand)' : 'var(--danger)'};">${sign}${evt.amount} 萬</strong>
              </div>
              <input type="range" class="evt-inline-slider" min="5" max="${sliderMax}" step="5" value="${evt.amount}" />
            </div>
            <div class="event-inline-grid">
              <label>
                金額（萬）
                <input type="number" class="text-input mono evt-edit-amt" min="1" step="1" value="${evt.amount}" />
              </label>
              <label>
                起始年齡
                <input type="number" class="text-input mono evt-edit-start" min="18" max="105" value="${evt.startAge}" />
              </label>
              <label>
                結束年齡
                <input type="number" class="text-input mono evt-edit-end" min="18" max="105" value="${evt.endAge}" />
              </label>
            </div>
            <label style="display:flex;align-items:center;gap:6px;font-size:0.74rem;color:var(--text-secondary);cursor:pointer;">
              <input type="checkbox" class="evt-edit-infl" ${evt.inflationAdjusted !== false ? 'checked' : ''} style="accent-color:var(--brand);" />
              隨通膨自動調整
            </label>
          </div>
        </div>
      `;
    })
    .join('');

  list.querySelectorAll('.event-item').forEach((row) => {
    const eid = row.dataset.eid;
    const target = life.config.events.find((x) => x.id === eid);
    if (!target) return;

    const slider = row.querySelector('.evt-inline-slider');
    if (slider) updateRangeFill(slider);

    row.querySelector('.evt-toggle')?.addEventListener('change', (e) => {
      target.enabled = e.target.checked;
      life.updatedAt = new Date().toISOString();
      state.isSliderDragging = false;
      saveAllToStorage();
      renderEventList();
      scheduleRender();
    });

    row.querySelectorAll('.evt-expand-trigger').forEach((el) => {
      el.addEventListener('click', () => {
        state.expandedEventId = state.expandedEventId === eid ? null : eid;
        renderEventList();
      });
    });

    slider?.addEventListener('input', (e) => {
      const v = Math.max(1, Number(e.target.value) || 1);
      target.amount = v;
      updateRangeFill(slider);
      const amtInput = row.querySelector('.evt-edit-amt');
      if (amtInput) amtInput.value = String(v);
      const sign = target.type === 'income' ? '+' : '-';
      const headerAmt = row.querySelector('.event-amt');
      if (headerAmt) headerAmt.textContent = `${sign}${v}萬`;
      const inlineLbl = row.querySelector('.evt-inline-amt-label');
      if (inlineLbl) inlineLbl.textContent = `${sign}${v} 萬`;
      state.isSliderDragging = true;
      life.updatedAt = new Date().toISOString();
      saveAllToStorage();
      scheduleRender();
    });

    row.querySelector('.evt-edit-amt')?.addEventListener('change', (e) => {
      const v = Math.max(1, Number(e.target.value) || 1);
      target.amount = v;
      life.updatedAt = new Date().toISOString();
      state.isSliderDragging = false;
      saveAllToStorage();
      renderEventList();
      scheduleRender();
    });

    row.querySelector('.evt-edit-start')?.addEventListener('change', (e) => {
      const s = Math.max(18, Math.min(105, Math.round(Number(e.target.value) || target.startAge)));
      target.startAge = s;
      if (target.endAge < s) target.endAge = s;
      life.updatedAt = new Date().toISOString();
      state.isSliderDragging = false;
      saveAllToStorage();
      renderEventList();
      scheduleRender();
    });

    row.querySelector('.evt-edit-end')?.addEventListener('change', (e) => {
      const en = Math.max(target.startAge, Math.min(105, Math.round(Number(e.target.value) || target.startAge)));
      target.endAge = en;
      life.updatedAt = new Date().toISOString();
      state.isSliderDragging = false;
      saveAllToStorage();
      renderEventList();
      scheduleRender();
    });

    row.querySelector('.evt-edit-infl')?.addEventListener('change', (e) => {
      target.inflationAdjusted = e.target.checked;
      life.updatedAt = new Date().toISOString();
      state.isSliderDragging = false;
      saveAllToStorage();
      renderEventList();
      scheduleRender();
    });

    row.querySelector('.evt-delete')?.addEventListener('click', () => {
      const backup = clone(life.config.events);
      const deletedName = target.name;
      life.config.events = life.config.events.filter((x) => x.id !== eid);
      if (state.expandedEventId === eid) state.expandedEventId = null;
      life.updatedAt = new Date().toISOString();
      state.isSliderDragging = false;
      saveAllToStorage(`已刪除「${deletedName}」`);
      showToast(`已刪除事件「${deletedName}」`, {
        undoAction: () => {
          life.config.events = backup;
          saveAllToStorage(`已復原「${deletedName}」`);
          renderEventList();
          scheduleRender();
        },
      });
      renderEventList();
      scheduleRender();
    });
  });
}

/* ==========================================================================
   Interactive Life Time-Machine Scrubber & Auto-Player
   ========================================================================== */

function stopTimeMachine() {
  if (state.tmTimer !== null) {
    clearInterval(state.tmTimer);
    state.tmTimer = null;
  }
  state.tmPlaying = false;
  const icon = document.getElementById('tm-play-icon');
  const label = document.getElementById('tm-play-label');
  if (icon) icon.textContent = '▶';
  if (label) label.textContent = '播放我的人生';
}

function startTimeMachine() {
  const sim = state.lastSim;
  if (!sim) return;
  const eff = sim.config;
  if (state.scrubAge === null || state.scrubAge >= eff.lifeExpectancy) {
    state.scrubAge = eff.currentAge;
  }
  state.tmPlaying = true;
  const icon = document.getElementById('tm-play-icon');
  const label = document.getElementById('tm-play-label');
  if (icon) icon.textContent = '⏸';
  if (label) label.textContent = '暫停推演';

  const intervalMs = state.tmSpeed === 2 ? 120 : 240;
  if (state.tmTimer !== null) clearInterval(state.tmTimer);
  state.tmTimer = setInterval(() => {
    const curSim = state.lastSim;
    if (!curSim) {
      stopTimeMachine();
      return;
    }
    const nextAge = (state.scrubAge ?? curSim.config.currentAge) + 1;
    if (nextAge > curSim.config.lifeExpectancy) {
      stopTimeMachine();
      return;
    }
    setScrubAge(nextAge);
  }, intervalMs);
}

function toggleTimeMachine() {
  if (state.tmPlaying) stopTimeMachine();
  else startTimeMachine();
}

function setScrubAge(age) {
  const sim = state.lastSim;
  if (!sim) return;
  const eff = sim.config;
  const clamped = Math.max(eff.currentAge, Math.min(eff.lifeExpectancy, Math.round(age)));
  state.scrubAge = clamped;

  const slider = document.getElementById('rng-tm-age');
  if (slider) {
    slider.min = String(eff.currentAge);
    slider.max = String(eff.lifeExpectancy);
    slider.value = String(clamped);
    updateRangeFill(slider);
  }

  updateTimeMachineReadout(sim, clamped);
  updateWealthCursor(document.getElementById('wealth-chart-container'), clamped);
}

function updateTimeMachineReadout(sim, age) {
  const eff = sim.config;
  const idx = Math.max(0, Math.min(sim.deterministic.length - 1, age - eff.currentAge));
  const row = sim.deterministic[idx];
  const pt = sim.percentiles[idx];
  const isReal = state.mode === 'real';

  const ageReadout = document.getElementById('tm-age-readout');
  if (ageReadout) ageReadout.textContent = `${row.age} 歲`;

  const stageBadge = document.getElementById('tm-stage-badge');
  if (stageBadge) {
    if (row.age === eff.retireAge) {
      stageBadge.textContent = '退休起點';
      stageBadge.className = 'status-badge warning';
    } else if (row.endAssetsNominal <= 0) {
      stageBadge.textContent = '資金已耗盡';
      stageBadge.className = 'status-badge error';
    } else if (row.isRetired) {
      stageBadge.textContent = '退休提領期';
      stageBadge.className = 'status-badge warning';
    } else {
      stageBadge.textContent = '工作累積期';
      stageBadge.className = 'status-badge success';
    }
  }

  const p50 = isReal ? pt.real.p50 : pt.nominal.p50;
  const inflow = isReal ? row.totalInflowReal : row.totalInflow;
  const outflow = isReal ? row.totalOutflowReal : row.totalOutflow;
  const net = isReal ? row.netCashflowReal : row.netCashflow;

  const elWealth = document.getElementById('tm-stat-wealth');
  const elIn = document.getElementById('tm-stat-inflow');
  const elOut = document.getElementById('tm-stat-outflow');
  const elNet = document.getElementById('tm-stat-net');

  if (elWealth) elWealth.textContent = formatWan(p50);
  if (elIn) elIn.textContent = formatWan(inflow);
  if (elOut) elOut.textContent = formatWan(outflow);
  if (elNet) {
    elNet.textContent = formatWan(net, { showSign: true });
    elNet.style.color = net >= 0 ? 'var(--brand)' : 'var(--danger)';
  }

  // Highlight matching milestone chip
  document.querySelectorAll('#tm-milestones-strip .tm-chip').forEach((chip) => {
    const cAge = Number(chip.dataset.jumpAge);
    chip.classList.toggle('current', Math.abs(cAge - row.age) <= 0);
  });
}

function renderTimeMachineMilestones(sim) {
  const strip = document.getElementById('tm-milestones-strip');
  if (!strip) return;
  const eff = sim.config;
  const chips = [];

  chips.push({ age: eff.currentAge, label: `${eff.currentAge}歲 起點` });
  for (const evt of eff.events) {
    if (!evt.enabled) continue;
    const a = Math.round(evt.startAge);
    if (a >= eff.currentAge && a <= eff.lifeExpectancy) {
      const shortName = evt.name.length > 9 ? `${evt.name.slice(0, 9)}…` : evt.name;
      chips.push({ age: a, label: `${a}歲 ${shortName}` });
    }
  }
  chips.push({ age: eff.retireAge, label: `${eff.retireAge}歲 退休` });
  if (eff.laborInsuranceMonthly > 0 && eff.laborInsuranceAge >= eff.currentAge && eff.laborInsuranceAge <= eff.lifeExpectancy) {
    chips.push({ age: eff.laborInsuranceAge, label: `${eff.laborInsuranceAge}歲 勞保` });
  }
  if (sim.summary.depletionAge !== null) {
    chips.push({ age: sim.summary.depletionAge, label: `${sim.summary.depletionAge}歲 耗盡` });
  } else {
    chips.push({ age: eff.lifeExpectancy, label: `${eff.lifeExpectancy}歲 終老` });
  }

  // Sort by age and deduplicate same age+label
  chips.sort((a, b) => a.age - b.age);
  const seen = new Set();
  const uniqueChips = chips.filter((c) => {
    const key = `${c.age}-${c.label}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  strip.innerHTML =
    '<span class="field-hint" style="margin:0 4px 0 0;">快速跳轉：</span>' +
    uniqueChips
      .map(
        (c) =>
          `<button type="button" class="tm-chip ${state.scrubAge === c.age ? 'current' : ''}" data-jump-age="${
            c.age
          }">${escapeHtml(c.label)}</button>`
      )
      .join('');

  strip.querySelectorAll('.tm-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      stopTimeMachine();
      setScrubAge(Number(btn.dataset.jumpAge));
    });
  });
}

/* ==========================================================================
   Simulation Render Pipeline
   ========================================================================== */

let rafId = null;
function scheduleRender() {
  if (rafId !== null) cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(() => {
    rafId = null;
    renderAll();
  });
}

function setDeltaBadge(el, diff, formatter, higherIsBetter = true) {
  if (!el) return;
  if (diff === null || Math.abs(diff) < 0.05) {
    el.hidden = true;
    return;
  }
  const good = higherIsBetter ? diff > 0 : diff < 0;
  el.hidden = false;
  el.className = `kpi-delta mono ${good ? 'pos' : 'neg'}`;
  el.textContent = `對照 ${formatter(diff)}`;
}

function updateRadialGauge(successRate, healthLevel) {
  const arc = document.getElementById('kpi-gauge-arc');
  const pct = document.getElementById('kpi-gauge-pct');
  const clamped = Math.max(0, Math.min(100, successRate));
  if (arc) {
    const offset = GAUGE_CIRCUMFERENCE * (1 - clamped / 100);
    arc.style.strokeDasharray = `${GAUGE_CIRCUMFERENCE.toFixed(2)}`;
    arc.style.strokeDashoffset = `${offset.toFixed(2)}`;
    arc.setAttribute('class', `kpi-gauge-arc ${healthLevel}`);
  }
  if (pct) {
    pct.textContent = `${Math.round(clamped)}%`;
  }
}

function updateStressImpactBadges(activeConfig) {
  const analysis = runSensitivityAnalysis(activeConfig);
  const map = {
    stressCrash: 'stress-impact-crash',
    stressHighInflation: 'stress-impact-inflation',
    stressLongevity: 'stress-impact-longevity',
    stressPensionCut: 'stress-impact-pension',
  };
  for (const st of analysis.stressMatrix) {
    const el = document.getElementById(map[st.key]);
    if (!el) continue;
    const diff = st.deltaSuccessRate;
    el.textContent = `${diff >= 0 ? '+' : ''}${diff.toFixed(1)}%`;
    el.className = `status-badge mono ${diff <= -10 ? 'error' : diff < -1 ? 'warning' : 'success'}`;
  }
  return analysis;
}

function renderAll() {
  const life = getActiveLife();
  if (!life) return;

  computeAllLivesFastSummaries();
  renderLivesHub();

  const sim = runSimulation(life.config);
  state.lastSim = sim;
  const s = sim.summary;
  const eff = sim.config;
  const isReal = state.mode === 'real';
  const instant = state.isSliderDragging;

  const compareLife = getCompareLife();
  const compareSim = compareLife ? runSimulation(compareLife.config) : null;

  // Keep scrubAge inside valid bounds
  if (state.scrubAge === null || state.scrubAge < eff.currentAge || state.scrubAge > eff.lifeExpectancy) {
    state.scrubAge = eff.retireAge;
  }

  // Active stress banner
  const activeStress = [];
  if (eff.stressCrash) activeStress.push('退休首年 -30% 股災');
  if (eff.stressHighInflation) activeStress.push('高通膨 +1.5%');
  if (eff.stressLongevity) activeStress.push('百歲長壽 (100歲)');
  if (eff.stressPensionCut) activeStress.push('勞保打七折');
  const banner = document.getElementById('stress-banner');
  const bannerText = document.getElementById('stress-banner-text');
  if (banner && bannerText) {
    banner.classList.toggle('visible', activeStress.length > 0);
    if (activeStress.length > 0) {
      bannerText.textContent = `目前正處於壓力測試模式：${activeStress.join(' ＋ ')}`;
    }
  }

  // Salary Forecast Card
  const sfCurrent = document.getElementById('sf-current-annual');
  const sfLastLbl = document.getElementById('sf-last-age-label');
  const sfLastVal = document.getElementById('sf-last-annual');
  const sfTotal = document.getElementById('sf-lifetime-total');
  if (sfCurrent) {
    sfCurrent.textContent = `${s.currentAnnualCompensation.toFixed(1)} 萬/年（均 ${s.currentMonthlyAvgIncome.toFixed(1)} 萬/月）`;
  }
  if (sfLastLbl && sfLastVal) {
    sfLastLbl.textContent =
      s.finalWorkingAge !== null ? `${s.finalWorkingAge} 歲（退休前一年）預估年薪` : '退休前最後一年年薪';
    sfLastVal.textContent =
      s.finalWorkingAge !== null
        ? `${formatWan(isReal ? s.finalWorkingYearSalaryReal : s.finalWorkingYearSalaryNominal)}/年`
        : '已退休';
  }
  if (sfTotal) {
    sfTotal.textContent = `${formatWan(isReal ? s.lifetimeSalaryReal : s.lifetimeSalaryNominal)}${
      isReal ? '（實質）' : '（名目）'
    }`;
  }

  // Inline summaries
  const savBox = document.getElementById('summary-monthly-savings');
  if (savBox) {
    const pct = Math.round(s.savingsRate * 100);
    savBox.textContent = `${s.preRetireAnnualSavings >= 0 ? '+' : ''}${s.preRetireAnnualSavings.toFixed(
      1
    )} 萬/年（儲蓄率 ${pct}%）`;
  }
  const realRetBox = document.getElementById('summary-real-return');
  if (realRetBox) {
    const preReal = ((1 + eff.preRetireReturn) / (1 + eff.effectiveInflation) - 1) * 100;
    const postReal = ((1 + eff.postRetireReturn) / (1 + eff.effectiveInflation) - 1) * 100;
    realRetBox.textContent = `退休前 ${preReal.toFixed(1)}% ／ 退休後 ${postReal.toFixed(1)}%`;
  }
  const penBox = document.getElementById('summary-total-pension');
  if (penBox) {
    penBox.textContent = `${s.postRetireMonthlyPensionToday.toFixed(2)} 萬/月`;
  }

  // KPI 1: Success Rate + Animated Radial Gauge
  updateRadialGauge(s.successRate, s.healthLevel);
  const kpiRate = document.getElementById('kpi-success-rate');
  const kpiGrade = document.getElementById('kpi-grade-badge');
  const kpiSuccessSub = document.getElementById('kpi-success-sub');
  if (kpiRate) {
    kpiRate.className = `kpi-value mono ${s.healthLevel}`;
    animateKpiValue(kpiRate, 'successRate', s.successRate, (v) => `${v.toFixed(1)}%`, { instant });
  }
  if (kpiGrade) {
    kpiGrade.textContent = s.healthGrade;
    kpiGrade.className = `status-badge ${s.healthLevel}`;
  }
  if (kpiSuccessSub) {
    kpiSuccessSub.textContent =
      s.avgDepletionAgeInFailedRuns !== null
        ? `失敗情境平均於 ${s.avgDepletionAgeInFailedRuns} 歲耗盡`
        : `${eff.monteCarloRuns} 次模擬全數安渡 ${eff.lifeExpectancy} 歲`;
  }

  // KPI 2: Retirement Assets
  const retireVal = isReal ? s.retirementP50Real : s.retirementP50Nominal;
  document.getElementById('kpi-retire-label').textContent = isReal
    ? '退休時資產（今日購買力）'
    : '退休時資產（未來名目）';
  document.getElementById('kpi-retire-age-tag').textContent = `${eff.retireAge} 歲`;
  animateKpiValue(document.getElementById('kpi-retire-assets'), 'retireVal', retireVal, (v) => formatWan(v), {
    instant,
  });
  document.getElementById('kpi-retire-sub').textContent = `固定報酬試算：${formatWan(
    isReal ? s.retirementAssetsReal : s.retirementAssetsNominal
  )}`;

  // KPI 3: Final Assets
  const finalVal = isReal ? s.finalP50Real : s.finalP50Nominal;
  const finalP10 = isReal ? s.finalP10Real : s.finalP10Nominal;
  document.getElementById('kpi-final-label').textContent = isReal
    ? '終老餘額 P50（今日購買力）'
    : '終老餘額 P50（未來名目）';
  document.getElementById('kpi-life-age-tag').textContent = `${eff.lifeExpectancy} 歲`;
  const kpiFinalEl = document.getElementById('kpi-final-assets');
  if (finalVal <= 0 && s.depletionAge !== null) {
    state.prevKpiValues.finalVal = 0;
    kpiFinalEl.textContent = `${s.depletionAge} 歲耗盡`;
    kpiFinalEl.className = 'kpi-value mono error';
  } else {
    kpiFinalEl.className = 'kpi-value mono';
    animateKpiValue(kpiFinalEl, 'finalVal', finalVal, (v) => formatWan(v), { instant });
  }
  document.getElementById('kpi-final-sub').textContent = `悲觀 P10：${formatWan(finalP10)}・樂觀 P90：${formatWan(
    isReal ? s.finalP90Real : s.finalP90Nominal,
    { compact: true }
  )}`;

  // KPI 4: Lifetime Projected Salary
  const lifetimeSal = isReal ? s.lifetimeSalaryReal : s.lifetimeSalaryNominal;
  document.getElementById('kpi-salary-label').textContent = isReal
    ? '退休前總薪資（今日購買力）'
    : '退休前總薪資（未來名目）';
  document.getElementById('kpi-annual-comp-tag').textContent = `今年 ${s.currentAnnualCompensation.toFixed(0)} 萬`;
  animateKpiValue(document.getElementById('kpi-lifetime-salary'), 'lifetimeSal', lifetimeSal, (v) => formatWan(v), {
    instant,
  });
  document.getElementById('kpi-salary-sub').textContent =
    s.yearsToRetire > 0 ? `未來 ${s.yearsToRetire} 年月薪＋分紅＋升職累計` : '目前已達預計退休年齡';

  // Comparison deltas
  if (compareSim) {
    setDeltaBadge(
      document.getElementById('kpi-success-delta'),
      s.successRate - compareSim.summary.successRate,
      (d) => `${d > 0 ? '+' : ''}${d.toFixed(1)}%`
    );
    const cmpRetire = isReal ? compareSim.summary.retirementP50Real : compareSim.summary.retirementP50Nominal;
    setDeltaBadge(
      document.getElementById('kpi-retire-delta'),
      retireVal - cmpRetire,
      (d) => formatWan(d, { showSign: true, compact: true })
    );
    const cmpFinal = isReal ? compareSim.summary.finalP50Real : compareSim.summary.finalP50Nominal;
    setDeltaBadge(
      document.getElementById('kpi-final-delta'),
      finalVal - cmpFinal,
      (d) => formatWan(d, { showSign: true, compact: true })
    );
  } else {
    ['kpi-success-delta', 'kpi-retire-delta', 'kpi-final-delta'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    });
  }

  // Milestones below Wealth chart
  document.getElementById('ms-fi-target').textContent = formatWan(s.fiTargetGross);
  document.getElementById('ms-fi-sub').textContent =
    s.fiGrossReachedAge !== null
      ? `預計 ${s.fiGrossReachedAge} 歲達無年金 4% 門檻（含年金 ${formatWan(s.fiTargetNet, { compact: true })}）`
      : `含年金門檻 ${formatWan(s.fiTargetNet, { compact: true })}${
          s.fiReachedAge !== null ? `（預計 ${s.fiReachedAge} 歲達成）` : '（尚未達成）'
        }`;

  document.getElementById('ms-peak-val').textContent = formatWan(s.peakRealAssets);
  document.getElementById('ms-peak-sub').textContent = `出現在 ${s.peakRealAge} 歲（基準報酬軌跡）`;

  const ratioPct = Math.min(100, Math.round(s.pensionReplacementRatio * 100));
  document.getElementById('ms-gap-val').textContent = `${s.postRetireMonthlyGapToday.toFixed(1)} 萬/月`;
  document.getElementById('ms-gap-sub').textContent = `年金覆蓋 ${ratioPct}%（退休月花 ${eff.monthlyExpenseRetire.toFixed(
    1
  )} 萬 − 年金 ${s.postRetireMonthlyPensionToday.toFixed(1)} 萬）`;

  const compareLegend = document.getElementById('legend-compare-item');
  const compareLegendName = document.getElementById('legend-compare-name');
  if (compareLegend) compareLegend.hidden = !compareSim;
  if (compareLegendName && compareLife) compareLegendName.textContent = `${compareLife.name} (P50)`;

  // Update stress badges when not actively mid-drag for peak responsiveness
  let cachedAnalysis = null;
  if (!state.isSliderDragging) {
    cachedAnalysis = updateStressImpactBadges(life.config);
  }

  renderActiveViz(sim, compareSim, compareLife?.name || '對照方案', cachedAnalysis);
  state.shouldAnimateChart = false;
  state.isSliderDragging = false;
}

function renderActiveViz(sim, compareSim, compareLabel, cachedAnalysis = null) {
  if (state.activeVTab === 'wealth') {
    renderWealthChart(document.getElementById('wealth-chart-container'), sim, {
      mode: state.mode,
      pinnedSim: compareSim,
      pinnedLabel: compareLabel,
      showP90: state.showP90,
      selectedAge: state.scrubAge,
      animate: state.shouldAnimateChart,
      onSelectAge: (age) => {
        stopTimeMachine();
        setScrubAge(age);
      },
    });
    renderTimeMachineMilestones(sim);
    setScrubAge(state.scrubAge);
  } else if (state.activeVTab === 'salexp') {
    renderSalaryAndExpensePane(sim);
  } else if (state.activeVTab === 'cashflow') {
    renderCashflowChart(document.getElementById('cashflow-chart-container'), sim, {
      mode: state.mode,
      animate: state.shouldAnimateChart,
    });
    renderSalaryMilestonesTable(sim);
  } else if (state.activeVTab === 'insights') {
    renderInsightsPane(cachedAnalysis);
  } else if (state.activeVTab === 'ledger') {
    renderLedgerTable(sim);
  }
}

function renderSalaryAndExpensePane(sim) {
  const s = sim.summary;
  const eff = sim.config;
  const isReal = state.mode === 'real';
  const modeLabel = isReal ? '今日購買力' : '未來名目金額';
  const salMonthly = state.salaryPeriod === 'monthly';
  const expMonthly = state.expensePeriod === 'monthly';
  const salDiv = salMonthly ? 12 : 1;
  const expDiv = expMonthly ? 12 : 1;
  const salUnit = salMonthly ? '/月' : '/年';
  const expUnit = expMonthly ? '/月' : '/年';

  // Salary KPI strip
  const salSub = document.getElementById('sal-chart-subtitle');
  if (salSub) {
    salSub.textContent = `目前月薪 ${eff.monthlyIncome.toFixed(1)} 萬＋年終分紅 ${eff.annualBonus.toFixed(
      0
    )} 萬・年成長 ${(eff.incomeGrowthRate * 100).toFixed(1)}%（${modeLabel}）`;
  }

  const nowSal = s.currentAnnualCompensation / salDiv;
  const peakSal = (isReal ? s.peakSalaryReal : s.peakSalaryNominal) / salDiv;
  const peakBaseMo = isReal ? s.peakBaseMonthlyReal : s.peakBaseMonthlyNominal;
  const lifeSal = isReal ? s.lifetimeSalaryReal : s.lifetimeSalaryNominal;
  const growthMultiple = nowSal > 0 && peakSal > 0 ? (peakSal / nowSal).toFixed(2) : '—';

  document.getElementById('sal-kpi-now').textContent = `${formatWan(nowSal)}${salUnit}`;
  document.getElementById('sal-kpi-now-sub').textContent = `月薪 ${eff.monthlyIncome.toFixed(1)} 萬＋分紅 ${eff.annualBonus.toFixed(0)} 萬`;

  document.getElementById('sal-kpi-peak').textContent =
    s.peakSalaryAge !== null ? `${formatWan(peakSal)}${salUnit}` : '已退休';
  document.getElementById('sal-kpi-peak-sub').textContent =
    s.peakSalaryAge !== null ? `${s.peakSalaryAge} 歲・約為今年 ${growthMultiple} 倍` : '目前無工作期';

  document.getElementById('sal-kpi-monthly').textContent =
    s.peakSalaryAge !== null ? `${peakBaseMo.toFixed(1)} 萬/月` : '—';
  document.getElementById('sal-kpi-monthly-sub').textContent =
    s.finalWorkingAge !== null
      ? `${s.finalWorkingAge} 歲預估基本月薪（不含分紅）`
      : '調高退休年齡可檢視';

  document.getElementById('sal-kpi-total').textContent = formatWan(lifeSal);
  document.getElementById('sal-kpi-total-sub').textContent =
    s.yearsToRetire > 0 ? `未來 ${s.yearsToRetire} 年累計（${modeLabel}）` : '已達退休年齡';

  // Expense KPI strip
  const expSub = document.getElementById('exp-chart-subtitle');
  if (expSub) {
    expSub.textContent = `工作期月支出 ${eff.monthlyExpensePre.toFixed(1)} 萬 → 退休月生活費 ${eff.monthlyExpenseRetire.toFixed(
      1
    )} 萬・年通膨 ${(eff.effectiveInflation * 100).toFixed(1)}%（${modeLabel}）`;
  }

  const nowExp = (isReal ? s.currentYearExpenseReal : s.currentYearExpenseNominal) / expDiv;
  const retExp = (isReal ? s.firstRetireYearExpenseReal : s.firstRetireYearExpenseNominal) / expDiv;
  const peakExp = (isReal ? s.peakExpenseReal : s.peakExpenseNominal) / expDiv;
  const peakExpAge = isReal ? s.peakExpenseRealAge : s.peakExpenseNominalAge;
  const lifeExp = isReal ? s.lifetimeExpenseReal : s.lifetimeExpenseNominal;

  document.getElementById('exp-kpi-now').textContent = `${formatWan(nowExp)}${expUnit}`;
  document.getElementById('exp-kpi-now-sub').textContent = `目前月生活費 ${eff.monthlyExpensePre.toFixed(1)} 萬/月`;

  document.getElementById('exp-kpi-retire').textContent = `${formatWan(retExp)}${expUnit}`;
  document.getElementById('exp-kpi-retire-sub').textContent = `${eff.retireAge} 歲退休首年預估支出`;

  document.getElementById('exp-kpi-peak').textContent = `${formatWan(peakExp)}${expUnit}`;
  document.getElementById('exp-kpi-peak-sub').textContent = `出現在 ${peakExpAge} 歲（含事件與醫療）`;

  document.getElementById('exp-kpi-total').textContent = formatWan(lifeExp);
  document.getElementById('exp-kpi-total-sub').textContent = `從 ${eff.currentAge} 至 ${eff.lifeExpectancy} 歲共 ${sim.deterministic.length} 年`;

  const refLegend = document.getElementById('legend-exp-income-ref');
  if (refLegend) refLegend.hidden = !state.showExpIncomeRef;

  renderSalaryChart(document.getElementById('salary-chart-container'), sim, {
    mode: state.mode,
    period: state.salaryPeriod,
    animate: state.shouldAnimateChart,
  });

  renderExpenseChart(document.getElementById('expense-chart-container'), sim, {
    mode: state.mode,
    period: state.expensePeriod,
    showIncomeRef: state.showExpIncomeRef,
    animate: state.shouldAnimateChart,
  });
}

function renderSalaryMilestonesTable(sim) {
  const tbody = document.getElementById('salary-milestones-body');
  if (!tbody) return;
  const rows = sim.summary.salaryMilestones;
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="color:var(--text-muted);text-align:center;">目前已達退休年齡，無工作期薪資預估。</td></tr>';
    return;
  }

  tbody.innerHTML =
    rows
      .map(
        (m) => `
      <tr>
        <td class="mono"><strong>${m.age} 歲</strong></td>
        <td class="num mono">${formatWan(m.baseNominal)}</td>
        <td class="num mono">${formatWan(m.bonusNominal)}</td>
        <td class="num mono">${m.eventIncomeNominal > 0.05 ? formatWan(m.eventIncomeNominal, { showSign: true }) : '—'}</td>
        <td class="num mono"><strong>${formatWan(m.annualNominal)}</strong></td>
        <td class="num mono" style="color:var(--brand);">${formatWan(m.annualReal)}</td>
      </tr>
    `
      )
      .join('') +
    `
      <tr class="retire-row">
        <td><strong>工作期累計總計</strong></td>
        <td colspan="3" style="color:var(--text-muted);">從 ${sim.config.currentAge} 歲至 ${Math.max(
          sim.config.currentAge,
          sim.config.retireAge - 1
        )} 歲合計</td>
        <td class="num mono"><strong>${formatWan(sim.summary.lifetimeSalaryNominal)}</strong></td>
        <td class="num mono"><strong>${formatWan(sim.summary.lifetimeSalaryReal)}</strong></td>
      </tr>
    `;
}

function renderInsightsPane(cachedAnalysis = null) {
  const activeLife = getActiveLife();
  if (!activeLife) return;

  // 1. Parallel Lives Comparison Table with Animated Visual Progress Bars
  const cmpBody = document.getElementById('lives-compare-body');
  if (cmpBody) {
    cmpBody.innerHTML = state.lives
      .map((lf) => {
        const lSim = state.lastSimMap.get(lf.id) || runSimulation({ ...lf.config, monteCarloRuns: 200 });
        const ls = lSim.summary;
        const isCurrent = lf.id === state.activeLifeId;
        const isCompared = lf.id === state.compareLifeId;
        const lvl = ls.successRate >= 85 ? 'success' : ls.successRate >= 65 ? 'warning' : 'error';
        const barColor = lvl === 'success' ? 'var(--brand)' : lvl === 'warning' ? 'var(--warning)' : 'var(--danger)';

        return `
          <tr class="${isCurrent ? 'retire-row' : ''}">
            <td>
              <strong>${escapeHtml(lf.name)}</strong>
              ${isCurrent ? '<span class="status-badge success" style="margin-left:6px;">目前</span>' : ''}
            </td>
            <td class="num mono">${lf.config.currentAge}→${lf.config.retireAge}／${lf.config.lifeExpectancy}歲</td>
            <td class="num">
              <div class="inline-bar-cell">
                <div class="inline-bar-track"><div class="inline-bar-fill" style="width:${Math.max(3, ls.successRate).toFixed(1)}%;background:${barColor};"></div></div>
                <span class="status-badge ${lvl} mono">${ls.successRate.toFixed(1)}%</span>
              </div>
            </td>
            <td class="num mono">${formatWan(ls.retirementP50Real)}</td>
            <td class="num mono">${ls.finalP50Real <= 0 && ls.depletionAge ? `${ls.depletionAge}歲耗盡` : formatWan(ls.finalP50Real)}</td>
            <td class="num mono">${formatWan(ls.lifetimeSalaryReal)}</td>
            <td class="num">
              ${
                isCurrent
                  ? '<span style="color:var(--text-muted);">檢視中</span>'
                  : `<button type="button" class="btn btn-sm" data-switch-life="${escapeHtml(lf.id)}">切換</button>
                     <button type="button" class="btn btn-sm ${isCompared ? 'btn-pinned' : ''}" data-cmp-life="${escapeHtml(lf.id)}">${
                       isCompared ? '取消對照' : '疊加對照'
                     }</button>`
              }
            </td>
          </tr>
        `;
      })
      .join('');

    cmpBody.querySelectorAll('[data-switch-life]').forEach((btn) => {
      btn.addEventListener('click', () => {
        stopTimeMachine();
        state.activeLifeId = btn.dataset.switchLife;
        state.shouldAnimateChart = true;
        if (state.compareLifeId === state.activeLifeId) state.compareLifeId = '';
        saveAllToStorage();
        syncInputsFromState(true);
        scheduleRender();
      });
    });

    cmpBody.querySelectorAll('[data-cmp-life]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.cmpLife;
        state.compareLifeId = state.compareLifeId === id ? '' : id;
        saveAllToStorage();
        scheduleRender();
      });
    });
  }

  // 2. Sensitivity Levers with Visual Progress Bars & Undo Toast
  const analysis = cachedAnalysis || runSensitivityAnalysis(activeLife.config);
  const grid = document.getElementById('levers-grid');
  if (grid) {
    grid.innerHTML = analysis.levers
      .map((lv) => {
        const srSign = lv.deltaSuccessRate >= 0 ? '+' : '';
        const srBadgeClass = lv.deltaSuccessRate > 0.2 ? 'pos' : lv.deltaSuccessRate < -0.2 ? 'neg' : '';
        return `
          <div class="lever-card">
            <div class="lever-top">
              <div>
                <div class="lever-title">${escapeHtml(lv.title)}</div>
                <div class="lever-detail">${escapeHtml(lv.detail)}</div>
              </div>
              <button type="button" class="btn btn-sm" data-apply-lever="${escapeHtml(lv.id)}">套用並儲存</button>
            </div>
            <div class="lever-bar-track">
              <div class="lever-bar-fill" style="width:${Math.max(4, lv.newSuccessRate).toFixed(1)}%;"></div>
            </div>
            <div class="lever-metrics">
              <span>成功率： <strong class="mono">${lv.newSuccessRate.toFixed(1)}%</strong>
                <span class="kpi-delta mono ${srBadgeClass}">${srSign}${lv.deltaSuccessRate.toFixed(1)}%</span>
              </span>
              <span>終老實質：<strong class="mono">${formatWan(lv.deltaFinalP50Real, { showSign: true, compact: true })}</strong></span>
            </div>
          </div>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-apply-lever]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lv = analysis.levers.find((x) => x.id === btn.dataset.applyLever);
        if (!lv) return;
        const prevCfg = clone(activeLife.config);
        Object.assign(activeLife.config, lv.patch);
        activeLife.updatedAt = new Date().toISOString();
        state.shouldAnimateChart = true;
        saveAllToStorage(`已套用「${lv.title}」`);
        showToast(`已套用「${lv.title}」`, {
          undoAction: () => {
            activeLife.config = prevCfg;
            state.shouldAnimateChart = true;
            saveAllToStorage('已復原改善調整');
            syncInputsFromState(true);
            scheduleRender();
          },
        });
        syncInputsFromState(true);
        scheduleRender();
      });
    });
  }

  // 3. Stress Test Matrix
  const tbody = document.getElementById('stress-matrix-body');
  if (tbody) {
    tbody.innerHTML = analysis.stressMatrix
      .map((st) => {
        const level = st.successRate >= 85 ? 'success' : st.successRate >= 65 ? 'warning' : 'error';
        const diffSign = st.deltaSuccessRate >= 0 ? '+' : '';
        return `
          <tr>
            <td><strong>${escapeHtml(st.label)}</strong></td>
            <td style="color:var(--text-muted);">${escapeHtml(st.desc)}</td>
            <td class="num"><span class="status-badge ${level} mono">${st.successRate.toFixed(1)}%</span></td>
            <td class="num mono" style="color:${st.deltaSuccessRate < 0 ? 'var(--danger)' : 'var(--brand)'};">${diffSign}${st.deltaSuccessRate.toFixed(1)}%</td>
            <td class="num mono">${formatWan(st.finalP50Real)}</td>
            <td class="num mono">${st.depletionAge !== null ? `${st.depletionAge} 歲` : '未耗盡'}</td>
          </tr>
        `;
      })
      .join('');
  }
}

function renderLedgerTable(sim) {
  const tbody = document.getElementById('ledger-body');
  if (!tbody) return;
  const isReal = state.mode === 'real';
  const rows = sim.deterministic.filter((r) => {
    if (state.ledgerFilter === 'working') return !r.isRetired;
    if (state.ledgerFilter === 'retired') return r.isRetired;
    return true;
  });

  tbody.innerHTML = rows
    .map((r) => {
      const start = isReal ? r.startAssetsReal : r.startAssetsNominal;
      const salary = isReal ? r.salaryReal : r.salary;
      const baseSal = isReal ? r.baseSalaryReal : r.baseSalary;
      const bonus = isReal ? r.bonusReal : r.bonus;
      const pension = isReal
        ? r.laborInsuranceReal + r.laborPensionReal
        : r.laborInsurance + r.laborPension;
      const expense = isReal
        ? r.baseExpenseReal + r.healthcareExpenseReal
        : r.baseExpense + r.healthcareExpense;
      const evtNet = isReal ? r.eventIncomeReal - r.eventExpenseReal : r.eventIncome - r.eventExpense;
      const gain = isReal ? r.investGainReal : r.investGainNominal;
      const end = isReal ? r.endAssetsReal : r.endAssetsNominal;

      const isRetireYear = r.age === sim.config.retireAge;
      const isDepleted = end <= 0;
      const trClass = [isRetireYear ? 'retire-row' : '', isDepleted ? 'depleted-row' : ''].filter(Boolean).join(' ');
      const evtTitle = r.activeEvents.map((e) => e.name).join('、');
      const salTitle = salary > 0 ? `本薪 ${formatWan(baseSal)} ＋ 分紅 ${formatWan(bonus)}` : '';

      return `
        <tr class="${trClass}">
          <td class="mono">${r.age} 歲</td>
          <td>${isRetireYear ? '退休首年' : r.isRetired ? '退休期' : '累積期'}</td>
          <td class="num mono">${formatWan(start)}</td>
          <td class="num mono" title="${escapeHtml(salTitle)}">${salary > 0.05 ? formatWan(salary) : '—'}</td>
          <td class="num mono">${pension > 0.05 ? formatWan(pension) : '—'}</td>
          <td class="num mono">${formatWan(expense)}</td>
          <td class="num mono" title="${escapeHtml(evtTitle)}">${Math.abs(evtNet) > 0.05 ? formatWan(evtNet, { showSign: true }) : '—'}</td>
          <td class="num mono" style="color:${gain >= 0 ? 'var(--brand)' : 'var(--danger)'};">${formatWan(gain, { showSign: true })}</td>
          <td class="num mono"><strong>${formatWan(end)}</strong></td>
        </tr>
      `;
    })
    .join('');
}

/* ==========================================================================
   Event Binding & Bootstrapping
   ========================================================================== */

function openNewLifeModal() {
  const modal = document.getElementById('new-life-modal');
  const nameInput = document.getElementById('new-life-name');
  if (nameInput) nameInput.value = '';
  modal?.classList.add('open');
  setTimeout(() => nameInput?.focus(), 60);
}

function closeNewLifeModal() {
  document.getElementById('new-life-modal')?.classList.remove('open');
}

function bindEvents() {
  // Parameter inputs
  document.querySelectorAll('[data-key]').forEach((el) => {
    const key = el.dataset.key;
    const isPct = el.dataset.percent === 'true';
    const isBool = el.type === 'checkbox';
    const isRange = el.type === 'range';

    if (isBool) {
      el.addEventListener('change', (e) => {
        state.shouldAnimateChart = false;
        updateConfigField(key, e.target.checked, { isBoolean: true, commit: true });
      });
    } else if (isRange) {
      el.addEventListener('input', (e) => {
        updateRangeFill(el);
        updateConfigField(key, e.target.value, { isPercent: isPct, commit: true, fromSlider: true });
      });
      el.addEventListener('change', () => {
        state.isSliderDragging = false;
        scheduleRender();
      });
    } else {
      el.addEventListener('input', (e) => {
        updateConfigField(key, e.target.value, { isPercent: isPct, commit: false });
      });
      el.addEventListener('change', (e) => {
        updateConfigField(key, e.target.value, { isPercent: isPct, commit: true });
      });
      el.addEventListener('blur', () => {
        syncInputsFromState(true);
      });
    }
  });

  // Time-Machine Play / Pause, Speed & Scrubber
  document.getElementById('btn-tm-play')?.addEventListener('click', toggleTimeMachine);
  document.getElementById('btn-tm-speed')?.addEventListener('click', (e) => {
    state.tmSpeed = state.tmSpeed === 1 ? 2 : 1;
    e.currentTarget.textContent = `${state.tmSpeed}x`;
    if (state.tmPlaying) {
      startTimeMachine();
    }
  });
  document.getElementById('rng-tm-age')?.addEventListener('input', (e) => {
    stopTimeMachine();
    setScrubAge(Number(e.target.value));
  });

  // Keyboard shortcuts: Space to Play/Pause Time-Machine, Esc to close modal
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeNewLifeModal();
      return;
    }
    if (
      e.code === 'Space' &&
      state.activeVTab === 'wealth' &&
      !['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(document.activeElement?.tagName || '')
    ) {
      e.preventDefault();
      toggleTimeMachine();
    }
  });

  // Bonus quick month chips
  document.querySelectorAll('[data-bonus-months]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const life = getActiveLife();
      if (!life) return;
      const months = Number(btn.dataset.bonusMonths) || 0;
      const bonus = Math.round((Number(life.config.monthlyIncome) || 0) * months * 10) / 10;
      updateConfigField('annualBonus', bonus, { commit: true });
      showToast(`已設定年終分紅為 ${months} 個月（${bonus} 萬/年）`);
    });
  });

  // Active life rename
  document.getElementById('active-life-name-input')?.addEventListener('input', (e) => {
    const life = getActiveLife();
    if (!life) return;
    const val = e.target.value.trim();
    if (val) {
      life.name = val;
      life.updatedAt = new Date().toISOString();
      saveAllToStorage();
      renderLivesHub();
    }
  });

  // Explicit Save Now
  document.getElementById('btn-save-now')?.addEventListener('click', () => {
    const life = getActiveLife();
    if (!life) return;
    state.baseProfile = extractBaseProfile(life.config);
    life.updatedAt = new Date().toISOString();
    saveAllToStorage(`已儲存「${life.name}」${formatTimeNow()}`);
    showToast(`已儲存「${life.name}」目前所有設定`);
    syncInputsFromState(true);
    scheduleRender();
  });

  // Sync Base Profile to ALL lives (with Undo!)
  document.getElementById('btn-sync-base-all')?.addEventListener('click', () => {
    const active = getActiveLife();
    if (!active) return;
    const prevLives = clone(state.lives);
    const prevBase = clone(state.baseProfile);
    state.baseProfile = extractBaseProfile(active.config);
    for (const lf of state.lives) {
      for (const k of BASE_PROFILE_KEYS) {
        lf.config[k] = state.baseProfile[k];
      }
      lf.updatedAt = new Date().toISOString();
    }
    saveAllToStorage(`已同步基本資料至全部 ${state.lives.length} 個人生 ✓`);
    showToast(`已將基本資料同步至全部 ${state.lives.length} 個人生`, {
      undoAction: () => {
        state.lives = prevLives;
        state.baseProfile = prevBase;
        saveAllToStorage('已復原基本資料同步');
        syncInputsFromState(true);
        scheduleRender();
      },
    });
    syncInputsFromState(true);
    scheduleRender();
  });

  // Duplicate active life
  document.getElementById('btn-duplicate-life')?.addEventListener('click', () => {
    const active = getActiveLife();
    if (!active) return;
    const copy = {
      id: `life-copy-${Date.now().toString(36)}`,
      name: `${active.name}（副本）`,
      tag: '自訂',
      note: active.note,
      updatedAt: new Date().toISOString(),
      config: clone(active.config),
    };
    state.lives.push(copy);
    state.activeLifeId = copy.id;
    state.shouldAnimateChart = true;
    saveAllToStorage(`已複製建立「${copy.name}」`);
    showToast(`已複製另存「${copy.name}」`);
    syncInputsFromState(true);
    scheduleRender();
  });

  // Delete active life (with Undo!)
  document.getElementById('btn-delete-life')?.addEventListener('click', () => {
    if (state.lives.length <= 1) return;
    const active = getActiveLife();
    if (!active) return;
    const prevLives = clone(state.lives);
    const prevActive = state.activeLifeId;
    const deletedName = active.name;
    state.lives = state.lives.filter((l) => l.id !== active.id);
    if (state.compareLifeId === active.id) state.compareLifeId = '';
    state.activeLifeId = state.lives[0].id;
    state.shouldAnimateChart = true;
    saveAllToStorage(`已刪除「${deletedName}」`);
    showToast(`已刪除人生「${deletedName}」`, {
      undoAction: () => {
        state.lives = prevLives;
        state.activeLifeId = prevActive;
        state.shouldAnimateChart = true;
        saveAllToStorage(`已復原「${deletedName}」`);
        syncInputsFromState(true);
        scheduleRender();
      },
    });
    syncInputsFromState(true);
    scheduleRender();
  });

  // Create New Custom Life Modal
  document.getElementById('btn-new-life')?.addEventListener('click', openNewLifeModal);
  document.getElementById('btn-close-modal')?.addEventListener('click', closeNewLifeModal);
  document.getElementById('btn-cancel-modal')?.addEventListener('click', closeNewLifeModal);
  document.getElementById('new-life-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'new-life-modal') closeNewLifeModal();
  });
  document.getElementById('new-life-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const customName = document.getElementById('new-life-name').value.trim();
    const archChoice = document.querySelector('input[name="new-life-arch"]:checked')?.value || 'clone';
    const active = getActiveLife();
    const base = extractBaseProfile(active ? active.config : state.baseProfile);
    state.baseProfile = base;

    let newLife;
    if (archChoice === 'clone' && active) {
      newLife = {
        id: `life-custom-${Date.now().toString(36)}`,
        name: customName || `${active.name}（新方案）`,
        tag: '自訂',
        note: '',
        updatedAt: new Date().toISOString(),
        config: clone(active.config),
      };
    } else {
      newLife = createLifeFromArchetype(base, archChoice, customName);
    }

    state.lives.push(newLife);
    state.activeLifeId = newLife.id;
    state.shouldAnimateChart = true;
    closeNewLifeModal();
    saveAllToStorage(`已建立並儲存「${newLife.name}」`);
    showToast(`已建立平行人生「${newLife.name}」`);
    syncInputsFromState(true);
    scheduleRender();
  });

  // Compare dropdown
  document.getElementById('compare-life-select')?.addEventListener('change', (e) => {
    state.compareLifeId = e.target.value || '';
    saveAllToStorage();
    scheduleRender();
  });

  // Left control tabs with sliding ink bar
  document.querySelectorAll('.control-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.ctab;
      document.querySelectorAll('.control-tab').forEach((t) => {
        const active = t === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.control-pane').forEach((pane) => {
        pane.classList.toggle('active', pane.id === `cpane-${target}`);
      });
      positionTabIndicators();
    });
  });

  // Right visualization tabs with sliding pill indicator
  document.querySelectorAll('.viz-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.vtab;
      if (state.activeVTab !== target) stopTimeMachine();
      state.activeVTab = target;
      state.shouldAnimateChart = true;
      document.querySelectorAll('.viz-tab').forEach((t) => {
        const active = t === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.viz-pane').forEach((pane) => {
        pane.classList.toggle('active', pane.id === `vpane-${target}`);
      });
      positionTabIndicators();
      if (state.lastSim) {
        const cmpLife = getCompareLife();
        const cmpSim = cmpLife ? runSimulation(cmpLife.config) : null;
        renderActiveViz(state.lastSim, cmpSim, cmpLife?.name || '對照方案');
        state.shouldAnimateChart = false;
      }
    });
  });

  // Mode toggle
  document.getElementById('btn-mode-real')?.addEventListener('click', () => {
    state.mode = 'real';
    saveAllToStorage();
    syncInputsFromState();
    scheduleRender();
  });
  document.getElementById('btn-mode-nominal')?.addEventListener('click', () => {
    state.mode = 'nominal';
    saveAllToStorage();
    syncInputsFromState();
    scheduleRender();
  });

  // Show P90 toggle
  document.getElementById('chk-show-p90')?.addEventListener('change', (e) => {
    state.showP90 = e.target.checked;
    if (state.lastSim && state.activeVTab === 'wealth') {
      const cmpLife = getCompareLife();
      const cmpSim = cmpLife ? runSimulation(cmpLife.config) : null;
      renderActiveViz(state.lastSim, cmpSim, cmpLife?.name || '對照方案');
    }
  });

  // Dedicated Salary & Expense chart period / overlay toggles
  document.getElementById('btn-sal-annual')?.addEventListener('click', () => {
    state.salaryPeriod = 'annual';
    document.getElementById('btn-sal-annual')?.classList.add('active');
    document.getElementById('btn-sal-monthly')?.classList.remove('active');
    if (state.lastSim && state.activeVTab === 'salexp') renderSalaryAndExpensePane(state.lastSim);
  });
  document.getElementById('btn-sal-monthly')?.addEventListener('click', () => {
    state.salaryPeriod = 'monthly';
    document.getElementById('btn-sal-monthly')?.classList.add('active');
    document.getElementById('btn-sal-annual')?.classList.remove('active');
    if (state.lastSim && state.activeVTab === 'salexp') renderSalaryAndExpensePane(state.lastSim);
  });
  document.getElementById('btn-exp-annual')?.addEventListener('click', () => {
    state.expensePeriod = 'annual';
    document.getElementById('btn-exp-annual')?.classList.add('active');
    document.getElementById('btn-exp-monthly')?.classList.remove('active');
    if (state.lastSim && state.activeVTab === 'salexp') renderSalaryAndExpensePane(state.lastSim);
  });
  document.getElementById('btn-exp-monthly')?.addEventListener('click', () => {
    state.expensePeriod = 'monthly';
    document.getElementById('btn-exp-monthly')?.classList.add('active');
    document.getElementById('btn-exp-annual')?.classList.remove('active');
    if (state.lastSim && state.activeVTab === 'salexp') renderSalaryAndExpensePane(state.lastSim);
  });
  document.getElementById('chk-exp-income-ref')?.addEventListener('change', (e) => {
    state.showExpIncomeRef = e.target.checked;
    if (state.lastSim && state.activeVTab === 'salexp') renderSalaryAndExpensePane(state.lastSim);
  });

  // Reroll Monte Carlo Seed
  document.getElementById('btn-reroll')?.addEventListener('click', () => {
    const active = getActiveLife();
    if (!active) return;
    active.config.seed = ((active.config.seed || 42) + 137) % 100000;
    state.shouldAnimateChart = true;
    showToast('已重新抽樣 500 組市場隨機路徑');
    scheduleRender();
  });

  // Reset all templates (with Undo!)
  document.getElementById('btn-reset-default')?.addEventListener('click', () => {
    const prevLives = clone(state.lives);
    const prevBase = clone(state.baseProfile);
    const prevActive = state.activeLifeId;
    state.baseProfile = extractBaseProfile(DEFAULT_CONFIG);
    state.lives = createInitialLives(state.baseProfile);
    state.activeLifeId = state.lives[0].id;
    state.compareLifeId = '';
    state.shouldAnimateChart = true;
    saveAllToStorage('已重設為預設平行人生範本');
    showToast('已重設為預設範本', {
      undoAction: () => {
        state.lives = prevLives;
        state.baseProfile = prevBase;
        state.activeLifeId = prevActive;
        state.shouldAnimateChart = true;
        saveAllToStorage('已復原重設前的全部人生');
        syncInputsFromState(true);
        scheduleRender();
      },
    });
    syncInputsFromState(true);
    scheduleRender();
  });

  // Clear all stress tests
  document.getElementById('btn-clear-stress')?.addEventListener('click', () => {
    const active = getActiveLife();
    if (!active) return;
    active.config.stressCrash = false;
    active.config.stressHighInflation = false;
    active.config.stressLongevity = false;
    active.config.stressPensionCut = false;
    saveAllToStorage();
    showToast('已關閉所有壓力測試情境');
    syncInputsFromState(true);
    scheduleRender();
  });

  // Custom Life Event Form
  document.getElementById('event-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const active = getActiveLife();
    if (!active) return;
    const name = document.getElementById('evt-name').value.trim();
    const type = document.getElementById('evt-type').value;
    const amount = Math.max(1, Number(document.getElementById('evt-amount').value) || 0);
    const startAge = Math.round(Number(document.getElementById('evt-start').value) || active.config.currentAge);
    const endAge = Math.max(startAge, Math.round(Number(document.getElementById('evt-end').value) || startAge));
    const inflationAdjusted = document.getElementById('evt-infl').checked;

    if (!name) return;
    const evt = {
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      category: 'other',
      type,
      amount,
      startAge,
      endAge,
      inflationAdjusted,
      enabled: true,
    };
    active.config.events.push(evt);
    active.updatedAt = new Date().toISOString();
    document.getElementById('evt-name').value = '';
    saveAllToStorage(`已新增事件「${name}」`);
    showToast(`已新增人生事件「${name}」`);
    renderEventList();
    scheduleRender();
  });

  // Ledger filter buttons
  document.querySelectorAll('[data-lfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.ledgerFilter = btn.dataset.lfilter;
      document.querySelectorAll('[data-lfilter]').forEach((b) => b.classList.toggle('active', b === btn));
      if (state.lastSim) renderLedgerTable(state.lastSim);
    });
  });

  // CSV Export
  document.getElementById('btn-export-csv')?.addEventListener('click', () => {
    if (!state.lastSim) return;
    const active = getActiveLife();
    const csv = exportLedgerCsv(state.lastSim, state.mode);
    const safeName = (active?.name || 'retirement-plan').replace(/[\\/:*?"<>|]/g, '_');
    downloadFile(csv, `${safeName}-${state.mode}.csv`, 'text/csv;charset=utf-8;');
    showToast('已下載逐年明細 CSV 檔案');
  });

  // JSON Backup Export
  document.getElementById('btn-export-json')?.addEventListener('click', () => {
    const payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      baseProfile: state.baseProfile,
      lives: state.lives,
      activeLifeId: state.activeLifeId,
      compareLifeId: state.compareLifeId,
      mode: state.mode,
    };
    downloadFile(JSON.stringify(payload, null, 2), 'retirement-lives-backup.json', 'application/json');
    showToast('已匯出全部平行人生備份檔');
  });

  // JSON Restore Import
  document.getElementById('input-import-json')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (parsed && Array.isArray(parsed.lives) && parsed.lives.length > 0) {
          state.lives = parsed.lives.map((l) => ({
            id: l.id || `life-${Math.random().toString(36).slice(2, 8)}`,
            name: l.name || '匯入人生',
            tag: l.tag || '匯入',
            note: l.note || '',
            updatedAt: l.updatedAt || new Date().toISOString(),
            config: normalizeLifeConfig(l.config),
          }));
          state.baseProfile = extractBaseProfile(parsed.baseProfile || state.lives[0].config);
          state.activeLifeId = state.lives.some((l) => l.id === parsed.activeLifeId)
            ? parsed.activeLifeId
            : state.lives[0].id;
          state.compareLifeId = state.lives.some((l) => l.id === parsed.compareLifeId)
            ? parsed.compareLifeId
            : '';
          state.shouldAnimateChart = true;
          saveAllToStorage(`已還原 ${state.lives.length} 個平行人生`);
          showToast(`已成功還原 ${state.lives.length} 個平行人生方案`);
          syncInputsFromState(true);
          scheduleRender();
        } else if (parsed && typeof parsed === 'object' && ('currentAge' in parsed || 'retireAge' in parsed)) {
          const imported = {
            id: `life-import-${Date.now().toString(36)}`,
            name: '匯入的人生方案',
            tag: '匯入',
            note: '',
            updatedAt: new Date().toISOString(),
            config: normalizeLifeConfig(parsed),
          };
          state.lives.push(imported);
          state.activeLifeId = imported.id;
          state.shouldAnimateChart = true;
          saveAllToStorage('已匯入舊版單一設定');
          showToast('已匯入設定為新人生方案');
          syncInputsFromState(true);
          scheduleRender();
        } else {
          showToast('無法辨識此 JSON 檔案格式');
        }
      } catch {
        showToast('無法解析此 JSON 備份檔');
      }
      e.target.value = '';
    };
    reader.readAsText(file);
  });

  // Theme Toggle
  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  // Reposition sliding tab indicators on viewport resize
  window.addEventListener('resize', () => {
    requestAnimationFrame(positionTabIndicators);
  });
}

function downloadFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// Boot
initTheme();
loadAllFromStorage();
renderEventTemplates();
bindEvents();
syncInputsFromState(true);
renderAll();
requestAnimationFrame(positionTabIndicators);
