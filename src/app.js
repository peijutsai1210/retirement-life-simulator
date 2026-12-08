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
import { renderWealthChart, renderCashflowChart } from './charts.js';

const STORAGE_KEY_V2 = 'retirement_life_simulator_lives_v2';
const STORAGE_KEY_V1 = 'retirement_life_simulator_state_v1';
const THEME_KEY = 'retirement_life_simulator_theme_v1';

const state = {
  baseProfile: extractBaseProfile(DEFAULT_CONFIG),
  lives: createInitialLives(DEFAULT_CONFIG),
  activeLifeId: 'life-default-baseline',
  compareLifeId: '',
  mode: 'real', // 'real' | 'nominal'
  showP90: true,
  activeVTab: 'wealth',
  ledgerFilter: 'all',
  lastSim: null,
  lastSimMap: new Map(), // lifeId -> fast sim summary for cards & compare table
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

  // Graceful migration from v1 storage if present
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
        return;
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
   Sync Controls <-> Active Life Config (Bug-free Typing + Instant Save)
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

  const healthFields = document.getElementById('health-boost-fields');
  if (healthFields) {
    healthFields.style.display = cfg.healthBoostEnabled ? 'flex' : 'none';
  }

  document.getElementById('btn-mode-real')?.classList.toggle('active', state.mode === 'real');
  document.getElementById('btn-mode-nominal')?.classList.toggle('active', state.mode === 'nominal');

  const delBtn = document.getElementById('btn-delete-life');
  if (delBtn) delBtn.disabled = state.lives.length <= 1;

  updateLiveInputHints(cfg);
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

/**
 * Update a config field from an input control.
 * When `commit` is false (live typing in a number box), never prematurely snap/clamp
 * age relationships mid-keystroke so typing "30" or "85" never jumps or gets lost!
 */
function updateConfigField(key, rawValue, { isPercent = false, isBoolean = false, commit = false } = {}) {
  const life = getActiveLife();
  if (!life) return;
  const cfg = life.config;

  if (isBoolean) {
    cfg[key] = Boolean(rawValue);
  } else {
    if (rawValue === '' || rawValue === '-' || rawValue === null || rawValue === undefined) {
      return;
    }
    let val = Number(rawValue);
    if (!Number.isFinite(val)) return;
    if (isPercent) val = val / 100;

    // While user is mid-keystroke on age fields, skip impossible intermediate digits (like "3" on the way to "30")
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
      // Only push sibling forward when dragging slider or typing a valid larger currentAge
      if (key === 'currentAge' && cfg.retireAge < val) cfg.retireAge = val;
      if (key === 'retireAge' && cfg.lifeExpectancy <= val) cfg.lifeExpectancy = Math.min(110, val + 5);
    }
  }

  // Keep user's baseProfile synced with their latest core parameters
  if (BASE_PROFILE_KEYS.includes(key)) {
    state.baseProfile[key] = cfg[key];
  }
  life.updatedAt = new Date().toISOString();

  saveAllToStorage();
  syncInputsFromState(commit);
  scheduleRender();
}

/* ==========================================================================
   Parallel Life Profiles Bar & Comparison Dropdown
   ========================================================================== */

function computeAllLivesFastSummaries() {
  state.lastSimMap.clear();
  for (const life of state.lives) {
    const sim = runSimulation({ ...life.config, monteCarloRuns: 220 });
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
      <div class="life-card-meta mono">${life.config.currentAge}→${life.config.retireAge}歲退・壽命${life.config.lifeExpectancy}歲</div>
    `;
    btn.addEventListener('click', () => {
      if (state.activeLifeId === life.id) return;
      state.activeLifeId = life.id;
      if (state.compareLifeId === life.id) state.compareLifeId = '';
      saveAllToStorage(`已切換至「${life.name}」`);
      syncInputsFromState(true);
      scheduleRender();
    });
    row.appendChild(btn);
  }

  // Update compare dropdown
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
   Life Events Templates & List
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
            : tpl.category === 'career' && tpl.name.includes('升職')
              ? Math.min(cfg.retireAge - 1, cfg.currentAge + 3)
              : tpl.category === 'career' && tpl.name.includes('半退休')
                ? cfg.retireAge
                : Math.min(cfg.retireAge - 1, cfg.currentAge + 3);
      const safeStart = Math.max(cfg.currentAge, Math.min(cfg.lifeExpectancy, startAge));
      const safeEnd =
        tpl.category === 'career' && (tpl.name.includes('升職') || tpl.name.includes('跳槽'))
          ? Math.max(safeStart, cfg.retireAge - 1)
          : Math.min(cfg.lifeExpectancy, safeStart + tpl.duration - 1);

      cfg.events.push({
        id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: tpl.name,
        category: tpl.category,
        type: tpl.type,
        amount: tpl.amount,
        startAge: safeStart,
        endAge: safeEnd,
        inflationAdjusted: tpl.inflationAdjusted,
        enabled: true,
      });
      life.updatedAt = new Date().toISOString();
      saveAllToStorage(`已新增事件「${tpl.name}」`);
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
      return `
        <div class="event-item ${evt.enabled ? '' : 'disabled'}" data-eid="${escapeHtml(evt.id)}">
          <div class="event-left">
            <input type="checkbox" class="evt-toggle" ${evt.enabled ? 'checked' : ''} aria-label="啟用 ${escapeHtml(evt.name)}" />
            <div class="event-info">
              <div class="event-name" title="${escapeHtml(evt.name)}">${escapeHtml(evt.name)}</div>
              <div class="event-meta">${spanText}・${inflText}</div>
            </div>
          </div>
          <div class="event-right">
            <span class="event-amt mono ${evt.type}">${sign}${evt.amount}萬</span>
            <button type="button" class="icon-btn evt-delete" title="刪除此事件" aria-label="刪除 ${escapeHtml(evt.name)}">✕</button>
          </div>
        </div>
      `;
    })
    .join('');

  list.querySelectorAll('.event-item').forEach((row) => {
    const eid = row.dataset.eid;
    row.querySelector('.evt-toggle')?.addEventListener('change', (e) => {
      const target = life.config.events.find((x) => x.id === eid);
      if (target) {
        target.enabled = e.target.checked;
        life.updatedAt = new Date().toISOString();
        saveAllToStorage();
        renderEventList();
        scheduleRender();
      }
    });
    row.querySelector('.evt-delete')?.addEventListener('click', () => {
      life.config.events = life.config.events.filter((x) => x.id !== eid);
      life.updatedAt = new Date().toISOString();
      saveAllToStorage();
      renderEventList();
      scheduleRender();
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

  const compareLife = getCompareLife();
  const compareSim = compareLife ? runSimulation(compareLife.config) : null;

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

  // Salary Forecast Card inside Left Panel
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

  // KPI 1: Success Rate
  const kpiRate = document.getElementById('kpi-success-rate');
  const kpiGrade = document.getElementById('kpi-grade-badge');
  const kpiSuccessSub = document.getElementById('kpi-success-sub');
  if (kpiRate) {
    kpiRate.textContent = `${s.successRate.toFixed(1)}%`;
    kpiRate.className = `kpi-value mono ${s.healthLevel}`;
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
  document.getElementById('kpi-retire-assets').textContent = formatWan(retireVal);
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
    kpiFinalEl.textContent = `${s.depletionAge} 歲耗盡`;
    kpiFinalEl.className = 'kpi-value mono error';
  } else {
    kpiFinalEl.textContent = formatWan(finalVal);
    kpiFinalEl.className = 'kpi-value mono';
  }
  document.getElementById('kpi-final-sub').textContent = `悲觀 P10：${formatWan(finalP10)}・樂觀 P90：${formatWan(
    isReal ? s.finalP90Real : s.finalP90Nominal,
    { compact: true }
  )}`;

  // KPI 4: Lifetime Projected Salary
  document.getElementById('kpi-salary-label').textContent = isReal
    ? '退休前總薪資（今日購買力）'
    : '退休前總薪資（未來名目）';
  document.getElementById('kpi-annual-comp-tag').textContent = `今年 ${s.currentAnnualCompensation.toFixed(0)} 萬`;
  document.getElementById('kpi-lifetime-salary').textContent = formatWan(
    isReal ? s.lifetimeSalaryReal : s.lifetimeSalaryNominal
  );
  document.getElementById('kpi-salary-sub').textContent =
    s.yearsToRetire > 0
      ? `未來 ${s.yearsToRetire} 年月薪＋分紅＋升職累計`
      : '目前已達預計退休年齡';

  // Comparison deltas if comparing with another saved life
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

  // Compare legend item
  const compareLegend = document.getElementById('legend-compare-item');
  const compareLegendName = document.getElementById('legend-compare-name');
  if (compareLegend) compareLegend.hidden = !compareSim;
  if (compareLegendName && compareLife) compareLegendName.textContent = `${compareLife.name} (P50)`;

  renderActiveViz(sim, compareSim, compareLife?.name || '對照方案');
}

function renderActiveViz(sim, compareSim, compareLabel) {
  if (state.activeVTab === 'wealth') {
    renderWealthChart(document.getElementById('wealth-chart-container'), sim, {
      mode: state.mode,
      pinnedSim: compareSim,
      pinnedLabel: compareLabel,
      showP90: state.showP90,
    });
  } else if (state.activeVTab === 'cashflow') {
    renderCashflowChart(document.getElementById('cashflow-chart-container'), sim, {
      mode: state.mode,
    });
    renderSalaryMilestonesTable(sim);
  } else if (state.activeVTab === 'insights') {
    renderInsightsPane();
  } else if (state.activeVTab === 'ledger') {
    renderLedgerTable(sim);
  }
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

function renderInsightsPane() {
  const activeLife = getActiveLife();
  if (!activeLife) return;

  // 1. Parallel Lives Comparison Table
  const cmpBody = document.getElementById('lives-compare-body');
  if (cmpBody) {
    cmpBody.innerHTML = state.lives
      .map((lf) => {
        const lSim = state.lastSimMap.get(lf.id) || runSimulation({ ...lf.config, monteCarloRuns: 220 });
        const ls = lSim.summary;
        const isCurrent = lf.id === state.activeLifeId;
        const isCompared = lf.id === state.compareLifeId;
        const lvl = ls.successRate >= 85 ? 'success' : ls.successRate >= 65 ? 'warning' : 'error';

        return `
          <tr class="${isCurrent ? 'retire-row' : ''}">
            <td>
              <strong>${escapeHtml(lf.name)}</strong>
              ${isCurrent ? '<span class="status-badge success" style="margin-left:6px;">目前</span>' : ''}
            </td>
            <td class="num mono">${lf.config.currentAge}→${lf.config.retireAge}／${lf.config.lifeExpectancy}歲</td>
            <td class="num"><span class="status-badge ${lvl} mono">${ls.successRate.toFixed(1)}%</span></td>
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
        state.activeLifeId = btn.dataset.switchLife;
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

  // 2. Sensitivity Levers
  const analysis = runSensitivityAnalysis(activeLife.config);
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
        Object.assign(activeLife.config, lv.patch);
        activeLife.updatedAt = new Date().toISOString();
        saveAllToStorage(`已套用「${lv.title}」並儲存`);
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
  nameInput?.focus();
}

function closeNewLifeModal() {
  document.getElementById('new-life-modal')?.classList.remove('open');
}

function bindEvents() {
  // Parameter inputs (sliders commit immediately; number boxes stay smooth while typing and commit on change/blur)
  document.querySelectorAll('[data-key]').forEach((el) => {
    const key = el.dataset.key;
    const isPct = el.dataset.percent === 'true';
    const isBool = el.type === 'checkbox';
    const isRange = el.type === 'range';

    if (isBool) {
      el.addEventListener('change', (e) => {
        updateConfigField(key, e.target.checked, { isBoolean: true, commit: true });
      });
    } else if (isRange) {
      el.addEventListener('input', (e) => {
        updateConfigField(key, e.target.value, { isPercent: isPct, commit: true });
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

  // Bonus quick month chips
  document.querySelectorAll('[data-bonus-months]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const life = getActiveLife();
      if (!life) return;
      const months = Number(btn.dataset.bonusMonths) || 0;
      const bonus = Math.round((Number(life.config.monthlyIncome) || 0) * months * 10) / 10;
      updateConfigField('annualBonus', bonus, { commit: true });
    });
  });

  // Active life rename input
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

  // Explicit Save Now button
  document.getElementById('btn-save-now')?.addEventListener('click', () => {
    const life = getActiveLife();
    if (!life) return;
    state.baseProfile = extractBaseProfile(life.config);
    life.updatedAt = new Date().toISOString();
    saveAllToStorage(`已儲存「${life.name}」${formatTimeNow()}`);
    syncInputsFromState(true);
    scheduleRender();
  });

  // Sync Base Profile to ALL saved lives
  document.getElementById('btn-sync-base-all')?.addEventListener('click', () => {
    const active = getActiveLife();
    if (!active) return;
    state.baseProfile = extractBaseProfile(active.config);
    for (const lf of state.lives) {
      for (const k of BASE_PROFILE_KEYS) {
        lf.config[k] = state.baseProfile[k];
      }
      lf.updatedAt = new Date().toISOString();
    }
    saveAllToStorage(`已將基本資料同步至全部 ${state.lives.length} 個人生 ✓`);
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
    saveAllToStorage(`已複製建立「${copy.name}」`);
    syncInputsFromState(true);
    scheduleRender();
  });

  // Delete active life
  document.getElementById('btn-delete-life')?.addEventListener('click', () => {
    if (state.lives.length <= 1) return;
    const active = getActiveLife();
    if (!active) return;
    const deletedName = active.name;
    state.lives = state.lives.filter((l) => l.id !== active.id);
    if (state.compareLifeId === active.id) state.compareLifeId = '';
    state.activeLifeId = state.lives[0].id;
    saveAllToStorage(`已刪除「${deletedName}」`);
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
    closeNewLifeModal();
    saveAllToStorage(`已建立並儲存「${newLife.name}」`);
    syncInputsFromState(true);
    scheduleRender();
  });

  // Compare dropdown
  document.getElementById('compare-life-select')?.addEventListener('change', (e) => {
    state.compareLifeId = e.target.value || '';
    saveAllToStorage();
    scheduleRender();
  });

  // Left control tabs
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
    });
  });

  // Right visualization tabs
  document.querySelectorAll('.viz-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.vtab;
      state.activeVTab = target;
      document.querySelectorAll('.viz-tab').forEach((t) => {
        const active = t === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.viz-pane').forEach((pane) => {
        pane.classList.toggle('active', pane.id === `vpane-${target}`);
      });
      if (state.lastSim) {
        const cmpLife = getCompareLife();
        const cmpSim = cmpLife ? runSimulation(cmpLife.config) : null;
        renderActiveViz(state.lastSim, cmpSim, cmpLife?.name || '對照方案');
      }
    });
  });

  // Real vs Nominal mode toggle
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

  // Reroll Monte Carlo Seed
  document.getElementById('btn-reroll')?.addEventListener('click', () => {
    const active = getActiveLife();
    if (!active) return;
    active.config.seed = ((active.config.seed || 42) + 137) % 100000;
    scheduleRender();
  });

  // Reset all templates
  document.getElementById('btn-reset-default')?.addEventListener('click', () => {
    state.baseProfile = extractBaseProfile(DEFAULT_CONFIG);
    state.lives = createInitialLives(state.baseProfile);
    state.activeLifeId = state.lives[0].id;
    state.compareLifeId = '';
    saveAllToStorage('已重設為預設平行人生範本');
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
    active.config.events.push({
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      category: 'other',
      type,
      amount,
      startAge,
      endAge,
      inflationAdjusted,
      enabled: true,
    });
    active.updatedAt = new Date().toISOString();
    document.getElementById('evt-name').value = '';
    saveAllToStorage(`已新增事件「${name}」`);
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
  });

  // JSON Backup Export (saves ALL parallel lives + baseProfile)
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
  });

  // JSON Restore Import (supports both v2 multi-life and v1 single-config)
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
          saveAllToStorage(`已還原 ${state.lives.length} 個平行人生方案`);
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
          saveAllToStorage('已匯入舊版單一設定為新人生方案');
          syncInputsFromState(true);
          scheduleRender();
        } else {
          alert('無法辨識此 JSON 檔案格式。');
        }
      } catch {
        alert('無法解析此 JSON 備份檔，請確認檔案格式。');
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
