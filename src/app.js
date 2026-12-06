import {
  DEFAULT_CONFIG,
  PRESET_SCENARIOS,
  EVENT_TEMPLATES,
  runSimulation,
  runSensitivityAnalysis,
  formatWan,
  exportLedgerCsv,
} from './engine.js';
import { renderWealthChart, renderCashflowChart } from './charts.js';

const STORAGE_KEY = 'retirement_life_simulator_state_v1';
const THEME_KEY = 'retirement_life_simulator_theme_v1';

const state = {
  config: structuredClone(DEFAULT_CONFIG),
  activePreset: 'balanced',
  mode: 'real', // 'real' | 'nominal'
  showP90: true,
  activeVTab: 'wealth',
  ledgerFilter: 'all',
  pinnedSim: null,
  lastSim: null,
  lastSensitivity: null,
};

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
  } catch {
    // Ignore storage errors in private or sandboxed browsing
  }
}

function saveConfigToStorage() {
  safeSetStorage(
    STORAGE_KEY,
    JSON.stringify({
      config: state.config,
      activePreset: state.activePreset,
      mode: state.mode,
    })
  );
}

function loadConfigFromStorage() {
  const raw = safeGetStorage(STORAGE_KEY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && parsed.config) {
      state.config = {
        ...structuredClone(DEFAULT_CONFIG),
        ...parsed.config,
        events: Array.isArray(parsed.config.events)
          ? parsed.config.events
          : structuredClone(DEFAULT_CONFIG.events),
      };
      state.activePreset = parsed.activePreset ?? null;
      state.mode = parsed.mode === 'nominal' ? 'nominal' : 'real';
    }
  } catch {
    // Fallback to default config
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ==========================================================================
   Theme Management
   ========================================================================== */

function initTheme() {
  const saved = safeGetStorage(THEME_KEY);
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = saved || (prefersDark ? 'dark' : 'light');
  applyTheme(theme);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const label = document.getElementById('theme-toggle-text');
  if (label) label.textContent = theme === 'dark' ? '淺色' : '深色';
  safeSetStorage(THEME_KEY, theme);
}

/* ==========================================================================
   Sync Controls <-> State
   ========================================================================== */

function syncInputsFromState() {
  const cfg = state.config;
  document.querySelectorAll('[data-key]').forEach((el) => {
    const key = el.dataset.key;
    if (!(key in cfg)) return;
    if (el.type === 'checkbox') {
      el.checked = Boolean(cfg[key]);
    } else {
      const isPct = el.dataset.percent === 'true';
      const val = isPct ? Math.round(Number(cfg[key]) * 1000) / 10 : Number(cfg[key]);
      if (document.activeElement !== el) {
        el.value = String(val);
      }
    }
  });

  // Toggle visibility of healthcare sub-fields
  const healthFields = document.getElementById('health-boost-fields');
  if (healthFields) {
    healthFields.style.display = cfg.healthBoostEnabled ? 'flex' : 'none';
  }

  // Mode toggle buttons
  document.getElementById('btn-mode-real')?.classList.toggle('active', state.mode === 'real');
  document.getElementById('btn-mode-nominal')?.classList.toggle('active', state.mode === 'nominal');

  // Preset active chip highlight
  document.querySelectorAll('.preset-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === state.activePreset);
  });

  renderEventList();
}

function updateConfigField(key, rawValue, isPercent = false, isBoolean = false) {
  let val = isBoolean ? Boolean(rawValue) : Number(rawValue);
  if (!isBoolean) {
    if (!Number.isFinite(val)) return;
    if (isPercent) val = val / 100;
  }

  state.config[key] = val;

  // Keep age order coherent
  if (key === 'currentAge' && state.config.retireAge < val) {
    state.config.retireAge = val;
  }
  if (key === 'retireAge' && state.config.lifeExpectancy <= val) {
    state.config.lifeExpectancy = Math.min(110, val + 5);
  }
  if (key === 'lifeExpectancy' && val <= state.config.currentAge) {
    state.config.lifeExpectancy = state.config.currentAge + 1;
  }

  state.activePreset = null;
  saveConfigToStorage();
  syncInputsFromState();
  scheduleRender();
}

/* ==========================================================================
   Presets & Life Events Rendering
   ========================================================================== */

function renderPresets() {
  const container = document.getElementById('preset-list');
  if (!container) return;
  container.innerHTML = '<span class="preset-label">人生範本</span>';
  for (const preset of Object.values(PRESET_SCENARIOS)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-chip';
    btn.dataset.preset = preset.id;
    btn.innerHTML = `
      <span class="preset-chip-title">${escapeHtml(preset.label)}</span>
      <span class="preset-chip-sub">${escapeHtml(preset.subtitle)}</span>
    `;
    btn.addEventListener('click', () => {
      state.config = structuredClone(preset.config);
      state.activePreset = preset.id;
      saveConfigToStorage();
      syncInputsFromState();
      scheduleRender();
    });
    container.appendChild(btn);
  }
}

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
      const startAge =
        tpl.category === 'travel' || tpl.category === 'career'
          ? state.config.retireAge
          : tpl.category === 'health'
            ? Math.max(state.config.retireAge, 78)
            : Math.min(state.config.retireAge - 1, state.config.currentAge + 5);
      const safeStart = Math.max(state.config.currentAge, Math.min(state.config.lifeExpectancy, startAge));
      const safeEnd = Math.min(state.config.lifeExpectancy, safeStart + tpl.duration - 1);

      state.config.events.push({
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
      state.activePreset = null;
      saveConfigToStorage();
      renderEventList();
      scheduleRender();
    });
    wrap.appendChild(btn);
  });
}

function renderEventList() {
  const list = document.getElementById('event-list');
  if (!list) return;
  const events = state.config.events || [];
  if (events.length === 0) {
    list.innerHTML = '<div class="field-hint">尚未新增人生事件，可點選下方範本或自訂新增。</div>';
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
      const target = state.config.events.find((x) => x.id === eid);
      if (target) {
        target.enabled = e.target.checked;
        saveConfigToStorage();
        renderEventList();
        scheduleRender();
      }
    });
    row.querySelector('.evt-delete')?.addEventListener('click', () => {
      state.config.events = state.config.events.filter((x) => x.id !== eid);
      saveConfigToStorage();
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
  const sim = runSimulation(state.config);
  state.lastSim = sim;
  const s = sim.summary;
  const eff = sim.config;
  const isReal = state.mode === 'real';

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

  // Inline control summaries
  const savBox = document.getElementById('summary-monthly-savings');
  if (savBox) {
    const pct = Math.round(s.savingsRate * 100);
    savBox.textContent = `${s.preRetireMonthlySavings >= 0 ? '+' : ''}${s.preRetireMonthlySavings.toFixed(1)} 萬/月（儲蓄率 ${pct}%）`;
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
        : `${eff.monteCarloRuns} 次模擬全數安全渡過 ${eff.lifeExpectancy} 歲`;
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

  // KPI 3: Final Assets / Depletion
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

  // KPI 4: Monthly Gap
  document.getElementById('kpi-monthly-gap').textContent = `${s.postRetireMonthlyGapToday.toFixed(1)} 萬/月`;
  const ratioPct = Math.min(100, Math.round(s.pensionReplacementRatio * 100));
  document.getElementById('kpi-pension-ratio').textContent = `年金覆蓋 ${ratioPct}%`;
  document.getElementById('kpi-gap-sub').textContent = `退休月花 ${eff.monthlyExpenseRetire.toFixed(
    1
  )} 萬 − 年金 ${s.postRetireMonthlyPensionToday.toFixed(1)} 萬`;

  // Comparison deltas if pinned
  const pin = state.pinnedSim;
  if (pin) {
    setDeltaBadge(
      document.getElementById('kpi-success-delta'),
      s.successRate - pin.summary.successRate,
      (d) => `${d > 0 ? '+' : ''}${d.toFixed(1)}%`
    );
    const pinRetire = isReal ? pin.summary.retirementP50Real : pin.summary.retirementP50Nominal;
    setDeltaBadge(
      document.getElementById('kpi-retire-delta'),
      retireVal - pinRetire,
      (d) => formatWan(d, { showSign: true, compact: true })
    );
    const pinFinal = isReal ? pin.summary.finalP50Real : pin.summary.finalP50Nominal;
    setDeltaBadge(
      document.getElementById('kpi-final-delta'),
      finalVal - pinFinal,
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
      ? `預計 ${s.fiGrossReachedAge} 歲達無年金 4% 門檻（含年金門檻 ${formatWan(s.fiTargetNet, { compact: true })}）`
      : `含年金門檻 ${formatWan(s.fiTargetNet, { compact: true })}${
          s.fiReachedAge !== null ? `（預計 ${s.fiReachedAge} 歲達成）` : '（尚未達成）'
        }`;

  document.getElementById('ms-peak-val').textContent = formatWan(s.peakRealAssets);
  document.getElementById('ms-peak-sub').textContent = `出現在 ${s.peakRealAge} 歲（基準報酬軌跡）`;

  document.getElementById('ms-horizon-val').textContent = `準備 ${s.yearsToRetire} 年 ／ 退休 ${s.yearsInRetirement} 年`;
  document.getElementById('ms-horizon-sub').textContent = `勞退 ${eff.laborPensionAge} 歲起領・勞保 ${eff.laborInsuranceAge} 歲起領`;

  // Compare legend item
  const compareLegend = document.getElementById('legend-compare-item');
  if (compareLegend) compareLegend.hidden = !state.pinnedSim;

  // Render active view
  renderActiveViz(sim);
}

function renderActiveViz(sim) {
  if (state.activeVTab === 'wealth') {
    renderWealthChart(document.getElementById('wealth-chart-container'), sim, {
      mode: state.mode,
      pinnedSim: state.pinnedSim,
      showP90: state.showP90,
    });
  } else if (state.activeVTab === 'cashflow') {
    renderCashflowChart(document.getElementById('cashflow-chart-container'), sim, {
      mode: state.mode,
    });
  } else if (state.activeVTab === 'insights') {
    renderInsightsPane();
  } else if (state.activeVTab === 'ledger') {
    renderLedgerTable(sim);
  }
}

function renderInsightsPane() {
  const analysis = runSensitivityAnalysis(state.config);
  state.lastSensitivity = analysis;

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
              <button type="button" class="btn btn-sm" data-apply-lever="${escapeHtml(lv.id)}">套用此調整</button>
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
        Object.assign(state.config, lv.patch);
        state.activePreset = null;
        saveConfigToStorage();
        syncInputsFromState();
        scheduleRender();
      });
    });
  }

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
      const income = isReal
        ? r.salaryReal + r.laborInsuranceReal + r.laborPensionReal
        : r.salary + r.laborInsurance + r.laborPension;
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

      return `
        <tr class="${trClass}">
          <td class="mono">${r.age} 歲</td>
          <td>${isRetireYear ? '退休首年' : r.isRetired ? '退休期' : '累積期'}</td>
          <td class="num mono">${formatWan(start)}</td>
          <td class="num mono">${formatWan(income)}</td>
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

function bindEvents() {
  // Parameter inputs (sliders + numbers + checkboxes)
  document.querySelectorAll('[data-key]').forEach((el) => {
    const key = el.dataset.key;
    const isPct = el.dataset.percent === 'true';
    const isBool = el.type === 'checkbox';
    const evtName = isBool ? 'change' : 'input';

    el.addEventListener(evtName, (e) => {
      updateConfigField(key, isBool ? e.target.checked : e.target.value, isPct, isBool);
    });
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
      if (state.lastSim) renderActiveViz(state.lastSim);
    });
  });

  // Real vs Nominal mode toggle
  document.getElementById('btn-mode-real')?.addEventListener('click', () => {
    state.mode = 'real';
    saveConfigToStorage();
    syncInputsFromState();
    scheduleRender();
  });
  document.getElementById('btn-mode-nominal')?.addEventListener('click', () => {
    state.mode = 'nominal';
    saveConfigToStorage();
    syncInputsFromState();
    scheduleRender();
  });

  // Show P90 toggle
  document.getElementById('chk-show-p90')?.addEventListener('change', (e) => {
    state.showP90 = e.target.checked;
    if (state.lastSim && state.activeVTab === 'wealth') renderActiveViz(state.lastSim);
  });

  // Pin Comparison Scenario
  document.getElementById('btn-pin-compare')?.addEventListener('click', () => {
    const btn = document.getElementById('btn-pin-compare');
    const lbl = document.getElementById('pin-compare-label');
    if (state.pinnedSim) {
      state.pinnedSim = null;
      btn?.classList.remove('btn-pinned');
      if (lbl) lbl.textContent = '鎖定對照方案';
    } else if (state.lastSim) {
      state.pinnedSim = state.lastSim;
      btn?.classList.add('btn-pinned');
      if (lbl) lbl.textContent = '取消對照方案';
    }
    scheduleRender();
  });

  // Reroll Monte Carlo Seed
  document.getElementById('btn-reroll')?.addEventListener('click', () => {
    state.config.seed = ((state.config.seed || 42) + 137) % 100000;
    scheduleRender();
  });

  // Reset to defaults
  document.getElementById('btn-reset-default')?.addEventListener('click', () => {
    state.config = structuredClone(DEFAULT_CONFIG);
    state.activePreset = 'balanced';
    state.pinnedSim = null;
    document.getElementById('btn-pin-compare')?.classList.remove('btn-pinned');
    const lbl = document.getElementById('pin-compare-label');
    if (lbl) lbl.textContent = '鎖定對照方案';
    saveConfigToStorage();
    syncInputsFromState();
    scheduleRender();
  });

  // Clear all stress tests
  document.getElementById('btn-clear-stress')?.addEventListener('click', () => {
    state.config.stressCrash = false;
    state.config.stressHighInflation = false;
    state.config.stressLongevity = false;
    state.config.stressPensionCut = false;
    saveConfigToStorage();
    syncInputsFromState();
    scheduleRender();
  });

  // Custom Life Event Form
  document.getElementById('event-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('evt-name').value.trim();
    const type = document.getElementById('evt-type').value;
    const amount = Math.max(1, Number(document.getElementById('evt-amount').value) || 0);
    const startAge = Math.round(Number(document.getElementById('evt-start').value) || state.config.currentAge);
    const endAge = Math.max(startAge, Math.round(Number(document.getElementById('evt-end').value) || startAge));
    const inflationAdjusted = document.getElementById('evt-infl').checked;

    if (!name) return;
    state.config.events.push({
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
    document.getElementById('evt-name').value = '';
    state.activePreset = null;
    saveConfigToStorage();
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
    const csv = exportLedgerCsv(state.lastSim, state.mode);
    downloadFile(csv, `retirement-plan-${state.mode}.csv`, 'text/csv;charset=utf-8;');
  });

  // JSON Export
  document.getElementById('btn-export-json')?.addEventListener('click', () => {
    const json = JSON.stringify(state.config, null, 2);
    downloadFile(json, 'retirement-simulator-config.json', 'application/json');
  });

  // JSON Import
  document.getElementById('input-import-json')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (parsed && typeof parsed === 'object') {
          state.config = {
            ...structuredClone(DEFAULT_CONFIG),
            ...parsed,
            events: Array.isArray(parsed.events) ? parsed.events : [],
          };
          state.activePreset = null;
          saveConfigToStorage();
          syncInputsFromState();
          scheduleRender();
        }
      } catch {
        alert('無法解析此 JSON 設定檔，請確認檔案格式。');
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
loadConfigFromStorage();
renderPresets();
renderEventTemplates();
bindEvents();
syncInputsFromState();
renderAll();
