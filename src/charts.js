import { formatWan } from './engine.js';

/**
 * Compute nice rounded axis ticks from 0 to maxVal.
 */
function computeNiceScale(maxVal, targetTicks = 5, minTop = 100) {
  const safeMax = Math.max(minTop, maxVal);
  const roughStep = safeMax / targetTicks;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;
  let niceFactor = 1;
  if (normalized <= 1.2) niceFactor = 1;
  else if (normalized <= 2.2) niceFactor = 2;
  else if (normalized <= 2.7) niceFactor = 2.5;
  else if (normalized <= 5.5) niceFactor = 5;
  else niceFactor = 10;

  const step = niceFactor * magnitude;
  const top = Math.ceil(safeMax / step) * step;
  const ticks = [];
  for (let v = 0; v <= top + step * 0.001; v += step) {
    ticks.push(Math.round(v * 100) / 100);
  }
  return { top, step, ticks };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Render the interactive Monte Carlo Wealth Fan Chart inside `container`.
 * Supports smooth entrance draw animations, live comparison overlay, click-to-seek age,
 * and 60fps time-cursor scrubbing via `updateWealthCursor`.
 */
export function renderWealthChart(container, sim, options = {}) {
  const {
    mode = 'real',
    pinnedSim = null,
    pinnedLabel = '對照方案',
    showP90 = true,
    selectedAge = null,
    animate = false,
    onSelectAge = null,
  } = options;

  const isReal = mode === 'real';
  const det = sim.deterministic;
  const pct = sim.percentiles;
  const eff = sim.config;
  const n = det.length;
  if (n < 2) {
    container.innerHTML = '<div class="chart-empty">模擬年數不足，請調整年齡參數。</div>';
    return;
  }

  const width = 820;
  const height = 376;
  const pad = { top: 30, right: 24, bottom: 44, left: 74 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const getPct = (pt, key) => (isReal ? pt.real[key] : pt.nominal[key]);
  const getDet = (row) => Math.max(0, isReal ? row.endAssetsReal : row.endAssetsNominal);

  let rawMax = 0;
  for (let i = 0; i < n; i++) {
    rawMax = Math.max(
      rawMax,
      getDet(det[i]),
      showP90 ? getPct(pct[i], 'p90') : getPct(pct[i], 'p75'),
      getPct(pct[i], 'p50')
    );
  }
  const pinnedByAge = new Map();
  if (pinnedSim) {
    for (let i = 0; i < pinnedSim.percentiles.length; i++) {
      const pt = pinnedSim.percentiles[i];
      const val = isReal ? pt.real.p50 : pt.nominal.p50;
      pinnedByAge.set(pt.age, val);
      rawMax = Math.max(rawMax, val);
    }
  }

  const { top: yMax, ticks: yTicks } = computeNiceScale(rawMax * 1.07, 5);

  const xOf = (idx) => pad.left + (idx / (n - 1)) * plotW;
  const yOf = (val) => pad.top + plotH - (Math.max(0, Math.min(yMax, val)) / yMax) * plotH;

  const buildLinePath = (vals) =>
    vals.map((v, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ');

  const buildAreaPath = (upper, lower) => {
    const topPts = upper.map((v, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ');
    const botPts = lower
      .map((v, i) => ({ x: xOf(i), y: yOf(v) }))
      .reverse()
      .map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ');
    return `${topPts} ${botPts} Z`;
  };

  const p10Vals = pct.map((pt) => getPct(pt, 'p10'));
  const p25Vals = pct.map((pt) => getPct(pt, 'p25'));
  const p50Vals = pct.map((pt) => getPct(pt, 'p50'));
  const p75Vals = pct.map((pt) => getPct(pt, 'p75'));
  const p90Vals = pct.map((pt) => getPct(pt, 'p90'));
  const detVals = det.map((r) => getDet(r));

  const retireIdx = Math.max(0, Math.min(n - 1, eff.retireAge - eff.currentAge));
  const retireX = xOf(retireIdx);

  const ageSpan = eff.lifeExpectancy - eff.currentAge;
  const xStep = ageSpan <= 30 ? 5 : ageSpan <= 55 ? 5 : 10;
  const xTicks = [];
  for (let i = 0; i < n; i++) {
    const age = det[i].age;
    if (i === 0 || i === n - 1 || age % xStep === 0) {
      if (xTicks.length === 0 || i - xTicks[xTicks.length - 1].i >= 2) {
        xTicks.push({ i, age });
      }
    }
  }

  // Event markers along the timeline
  const eventPins = [];
  for (const evt of eff.events) {
    if (!evt.enabled) continue;
    const idx = Math.round(evt.startAge) - eff.currentAge;
    if (idx >= 0 && idx < n) {
      eventPins.push({
        idx,
        x: xOf(idx),
        y: yOf(p50Vals[idx]),
        age: Math.round(evt.startAge),
        type: evt.type,
        name: evt.name,
      });
    }
  }

  let pinnedPathHtml = '';
  if (pinnedSim) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const val = pinnedByAge.get(det[i].age);
      if (val !== undefined) {
        pts.push(`${pts.length === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(val).toFixed(1)}`);
      }
    }
    if (pts.length >= 2) {
      pinnedPathHtml = `<path class="chart-compare-path" d="${pts.join(' ')}" fill="none" stroke="var(--chart-compare)" stroke-width="2.2" stroke-dasharray="6 4" stroke-linecap="round" />`;
    }
  }

  let fiRefHtml = '';
  if (isReal && sim.summary.fiTargetGross > 0 && sim.summary.fiTargetGross <= yMax * 0.96) {
    const fy = yOf(sim.summary.fiTargetGross);
    fiRefHtml = `
      <line x1="${pad.left}" y1="${fy.toFixed(1)}" x2="${width - pad.right}" y2="${fy.toFixed(1)}"
            stroke="var(--chart-fi)" stroke-width="1.2" stroke-dasharray="3 4" opacity="0.75" />
      <text x="${width - pad.right - 4}" y="${(fy - 5).toFixed(1)}" text-anchor="end"
            fill="var(--chart-fi)" font-size="12" font-weight="600">
        4% 門檻 ${formatWan(sim.summary.fiTargetGross, { compact: true })}
      </text>
    `;
  }

  let depletionHtml = '';
  if (sim.summary.depletionAge !== null) {
    const depIdx = sim.summary.depletionAge - eff.currentAge;
    if (depIdx >= 0 && depIdx < n) {
      const dx = xOf(depIdx);
      const dy = yOf(0);
      depletionHtml = `
        <g class="chart-depletion">
          <circle cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="5" fill="var(--danger)" stroke="var(--surface-card)" stroke-width="2" />
          <text x="${Math.min(width - pad.right - 4, Math.max(pad.left + 40, dx)).toFixed(1)}" y="${(dy - 10).toFixed(1)}"
                text-anchor="${dx > width - 140 ? 'end' : 'middle'}"
                fill="var(--danger)" font-size="12" font-weight="600">
            基準線於 ${sim.summary.depletionAge} 歲耗盡
          </text>
        </g>
      `;
    }
  }

  const selIdx =
    selectedAge !== null
      ? Math.max(0, Math.min(n - 1, Math.round(selectedAge) - eff.currentAge))
      : null;

  const svgHtml = `
    <div class="chart-frame ${animate ? 'chart-animate' : ''}" data-chart="wealth">
      <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="資產成長與蒙地卡羅模擬走勢圖">
        <defs>
          <linearGradient id="mcBandOuter" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--chart-primary)" stop-opacity="0.18" />
            <stop offset="100%" stop-color="var(--chart-primary)" stop-opacity="0.02" />
          </linearGradient>
          <linearGradient id="mcBandInner" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--chart-primary)" stop-opacity="0.28" />
            <stop offset="100%" stop-color="var(--chart-primary)" stop-opacity="0.06" />
          </linearGradient>
        </defs>

        <!-- Post-retirement subtle shading -->
        <rect x="${retireX.toFixed(1)}" y="${pad.top}" width="${Math.max(0, width - pad.right - retireX).toFixed(1)}" height="${plotH}"
              fill="var(--chart-retire-bg)" />

        <!-- Y gridlines & labels -->
        ${yTicks
          .map((val) => {
            const y = yOf(val);
            return `
              <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}"
                    stroke="var(--chart-grid)" stroke-width="1" />
              <text x="${pad.left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end"
                    fill="var(--text-muted)" font-size="12" class="tabular-nums">
                ${val === 0 ? '0' : formatWan(val, { compact: true })}
              </text>
            `;
          })
          .join('')}

        <!-- X axis labels -->
        ${xTicks
          .map(
            ({ i, age }) => `
              <text x="${xOf(i).toFixed(1)}" y="${height - 14}" text-anchor="middle"
                    fill="var(--text-muted)" font-size="12" class="tabular-nums">
                ${age}歲
              </text>
            `
          )
          .join('')}

        <!-- Monte Carlo Bands -->
        <g class="chart-bands">
          ${showP90 ? `<path d="${buildAreaPath(p90Vals, p10Vals)}" fill="url(#mcBandOuter)" />` : ''}
          <path d="${buildAreaPath(p75Vals, p25Vals)}" fill="url(#mcBandInner)" />
        </g>

        <!-- Reference FI line -->
        ${fiRefHtml}

        <!-- Retirement age vertical marker -->
        <line x1="${retireX.toFixed(1)}" y1="${pad.top}" x2="${retireX.toFixed(1)}" y2="${pad.top + plotH}"
              stroke="var(--chart-retire-line)" stroke-width="1.5" stroke-dasharray="4 4" />
        <g transform="translate(${Math.min(width - pad.right - 46, Math.max(pad.left + 46, retireX)).toFixed(1)}, ${pad.top - 9})">
          <text x="0" y="0" text-anchor="middle" fill="var(--chart-retire-line)" font-size="12" font-weight="600">
            ${eff.retireAge}歲退休
          </text>
        </g>

        <!-- Curves -->
        <path d="${buildLinePath(p10Vals)}" fill="none" stroke="var(--danger)" stroke-width="1.6" stroke-dasharray="4 3" opacity="0.85" />
        <path d="${buildLinePath(detVals)}" fill="none" stroke="var(--chart-det)" stroke-width="1.5" stroke-dasharray="2 3" opacity="0.78" />
        ${pinnedPathHtml}
        <path class="chart-main-line" d="${buildLinePath(p50Vals)}" fill="none" stroke="var(--chart-primary)" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" />

        <!-- Life Event Markers -->
        <g class="chart-event-pins">
          ${eventPins
            .map(
              (p) => `
                <g class="event-pin" data-age="${p.age}" transform="translate(${p.x.toFixed(1)}, ${(pad.top + plotH - 6).toFixed(1)})">
                  <title>${escapeHtml(p.name)}（${p.age}歲）</title>
                  <polygon points="0,-5.5 5,3.5 -5,3.5" fill="${p.type === 'income' ? 'var(--chart-primary)' : 'var(--warning)'}" />
                </g>
              `
            )
            .join('')}
        </g>

        <!-- Depletion Marker -->
        ${depletionHtml}

        <!-- Persistent Scrubber / Playback Cursor -->
        <g class="scrub-layer" style="${selIdx !== null ? '' : 'display:none;'}">
          <line class="scrub-line" x1="${selIdx !== null ? xOf(selIdx).toFixed(1) : 0}" y1="${pad.top}"
                x2="${selIdx !== null ? xOf(selIdx).toFixed(1) : 0}" y2="${pad.top + plotH}"
                stroke="var(--chart-primary)" stroke-width="1.8" opacity="0.72" />
          <circle class="scrub-halo" cx="${selIdx !== null ? xOf(selIdx).toFixed(1) : 0}" cy="${selIdx !== null ? yOf(p50Vals[selIdx]).toFixed(1) : 0}"
                  r="11" fill="var(--chart-primary)" opacity="0.18" />
          <circle class="scrub-dot" cx="${selIdx !== null ? xOf(selIdx).toFixed(1) : 0}" cy="${selIdx !== null ? yOf(p50Vals[selIdx]).toFixed(1) : 0}"
                  r="5.5" fill="var(--chart-primary)" stroke="var(--surface-card)" stroke-width="2.2" />
        </g>

        <!-- Interactive Hover Crosshair -->
        <g class="hover-layer" style="display:none;">
          <line class="hover-line" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}"
                stroke="var(--text-secondary)" stroke-width="1" stroke-dasharray="3 3" />
          <circle class="hover-dot-p50" cx="0" cy="0" r="5" fill="var(--chart-primary)" stroke="var(--surface-card)" stroke-width="2" />
          <circle class="hover-dot-p10" cx="0" cy="0" r="3.5" fill="var(--danger)" stroke="var(--surface-card)" stroke-width="1.5" />
        </g>

        <!-- Invisible hover & click capture overlay -->
        <rect class="hover-overlay" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}"
              fill="transparent" style="cursor:crosshair;" />
      </svg>
      <div class="chart-tooltip" role="status" aria-live="polite"></div>
    </div>
  `;

  container.innerHTML = svgHtml;

  // Store lightweight geometry lookup for 60fps cursor scrubbing without full re-render
  container._wealthMeta = {
    currentAge: eff.currentAge,
    n,
    xOf,
    yOf,
    p50Vals,
  };

  // Trigger smooth line draw when `animate` is requested
  if (animate) {
    const mainLine = container.querySelector('.chart-main-line');
    if (mainLine && typeof mainLine.getTotalLength === 'function') {
      const len = mainLine.getTotalLength();
      mainLine.style.strokeDasharray = `${len}`;
      mainLine.style.strokeDashoffset = `${len}`;
      mainLine.getBoundingClientRect();
      mainLine.style.transition = 'stroke-dashoffset 680ms cubic-bezier(0.22, 1, 0.36, 1)';
      mainLine.style.strokeDashoffset = '0';
      setTimeout(() => {
        if (mainLine.isConnected) {
          mainLine.style.strokeDasharray = '';
          mainLine.style.strokeDashoffset = '';
          mainLine.style.transition = '';
        }
      }, 720);
    }
  }

  const frame = container.querySelector('.chart-frame');
  const svg = container.querySelector('.chart-svg');
  const overlay = container.querySelector('.hover-overlay');
  const hoverLayer = container.querySelector('.hover-layer');
  const hoverLine = container.querySelector('.hover-line');
  const dotP50 = container.querySelector('.hover-dot-p50');
  const dotP10 = container.querySelector('.hover-dot-p10');
  const tooltip = container.querySelector('.chart-tooltip');

  function getIdxFromClientX(clientX) {
    const rect = svg.getBoundingClientRect();
    const scaleX = width / rect.width;
    const svgX = (clientX - rect.left) * scaleX;
    const ratio = Math.max(0, Math.min(1, (svgX - pad.left) / plotW));
    return Math.round(ratio * (n - 1));
  }

  function updateHover(clientX) {
    const idx = getIdxFromClientX(clientX);
    const row = det[idx];
    const pt = pct[idx];
    const cx = xOf(idx);
    const cyP50 = yOf(p50Vals[idx]);
    const cyP10 = yOf(p10Vals[idx]);

    hoverLayer.style.display = 'block';
    hoverLine.setAttribute('x1', cx.toFixed(1));
    hoverLine.setAttribute('x2', cx.toFixed(1));
    dotP50.setAttribute('cx', cx.toFixed(1));
    dotP50.setAttribute('cy', cyP50.toFixed(1));
    dotP10.setAttribute('cx', cx.toFixed(1));
    dotP10.setAttribute('cy', cyP10.toFixed(1));

    const p90 = getPct(pt, 'p90');
    const p50 = getPct(pt, 'p50');
    const p10 = getPct(pt, 'p10');
    const detVal = isReal ? row.endAssetsReal : row.endAssetsNominal;
    const pinnedVal = pinnedByAge.get(row.age);

    const eventsHtml =
      row.activeEvents.length > 0
        ? `<div class="tt-events">${row.activeEvents
            .map(
              (e) =>
                `<span class="tt-event-chip ${e.type}">${escapeHtml(e.name)} ${
                  e.type === 'income' ? '+' : '-'
                }${formatWan(isReal ? e.realAmount : e.nominalAmount, { compact: true })}</span>`
            )
            .join('')}</div>`
        : '';

    const compareHtml =
      pinnedVal !== undefined
        ? `<div class="tt-row"><span>${escapeHtml(pinnedLabel)} (P50)</span><strong class="tabular-nums">${formatWan(pinnedVal)} (${formatWan(
            p50 - pinnedVal,
            { showSign: true, compact: true }
          )})</strong></div>`
        : '';

    tooltip.innerHTML = `
      <div class="tt-head">
        <strong>${row.age} 歲</strong>
        <span class="tt-stage ${row.isRetired ? 'retired' : 'working'}">${row.isRetired ? '退休提領期' : '工作累積期'}</span>
      </div>
      <div class="tt-row primary"><span>中位數資產 (P50)</span><strong class="tabular-nums">${formatWan(p50)}</strong></div>
      <div class="tt-row"><span>樂觀情境 (P90)</span><span class="tabular-nums">${formatWan(p90)}</span></div>
      <div class="tt-row danger"><span>悲觀情境 (P10)</span><span class="tabular-nums">${formatWan(p10)}</span></div>
      <div class="tt-row muted"><span>固定報酬基準</span><span class="tabular-nums">${formatWan(detVal)}</span></div>
      ${compareHtml}
      <div class="tt-divider"></div>
      <div class="tt-row muted"><span>該年淨現金流</span><span class="tabular-nums">${formatWan(
        isReal ? row.netCashflowReal : row.netCashflow,
        { showSign: true }
      )}</span></div>
      ${eventsHtml}
      <div class="tt-hint">點擊圖表可定位時光機至 ${row.age} 歲</div>
    `;

    tooltip.style.display = 'block';
    const frameRect = frame.getBoundingClientRect();
    const ttWidth = tooltip.offsetWidth || 228;
    const relX = clientX - frameRect.left;
    const leftPos = relX > frameRect.width * 0.56 ? relX - ttWidth - 14 : relX + 14;
    tooltip.style.left = `${Math.max(8, Math.min(frameRect.width - ttWidth - 8, leftPos))}px`;
    tooltip.style.top = '10px';
  }

  function hideHover() {
    hoverLayer.style.display = 'none';
    tooltip.style.display = 'none';
  }

  overlay.addEventListener('mousemove', (e) => updateHover(e.clientX));
  overlay.addEventListener('mouseleave', hideHover);
  overlay.addEventListener('click', (e) => {
    if (typeof onSelectAge === 'function') {
      const idx = getIdxFromClientX(e.clientX);
      onSelectAge(det[idx].age);
    }
  });
  overlay.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches[0]) {
        updateHover(e.touches[0].clientX);
        if (typeof onSelectAge === 'function') {
          onSelectAge(det[getIdxFromClientX(e.touches[0].clientX)].age);
        }
      }
    },
    { passive: true }
  );
  overlay.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches[0]) updateHover(e.touches[0].clientX);
    },
    { passive: true }
  );
}

/**
 * Move the persistent timeline cursor on the Wealth Chart at 60fps without rebuilding the SVG.
 */
export function updateWealthCursor(container, age) {
  if (!container || !container._wealthMeta) return;
  const { currentAge, n, xOf, yOf, p50Vals } = container._wealthMeta;
  const layer = container.querySelector('.scrub-layer');
  if (!layer) return;
  if (age === null || age === undefined) {
    layer.style.display = 'none';
    return;
  }
  const idx = Math.max(0, Math.min(n - 1, Math.round(age) - currentAge));
  const cx = xOf(idx).toFixed(1);
  const cy = yOf(p50Vals[idx]).toFixed(1);
  layer.style.display = 'block';
  const line = layer.querySelector('.scrub-line');
  const halo = layer.querySelector('.scrub-halo');
  const dot = layer.querySelector('.scrub-dot');
  if (line) {
    line.setAttribute('x1', cx);
    line.setAttribute('x2', cx);
  }
  if (halo) {
    halo.setAttribute('cx', cx);
    halo.setAttribute('cy', cy);
  }
  if (dot) {
    dot.setAttribute('cx', cx);
    dot.setAttribute('cy', cy);
  }
}

/**
 * Render the Annual Cashflow Breakdown Chart (Stacked Funding Bars + Total Spending Overlay Line).
 */
export function renderCashflowChart(container, sim, options = {}) {
  const { mode = 'real', animate = false } = options;
  const isReal = mode === 'real';
  const det = sim.deterministic;
  const eff = sim.config;
  const n = det.length;
  if (n < 2) {
    container.innerHTML = '<div class="chart-empty">模擬年數不足。</div>';
    return;
  }

  const width = 820;
  const height = 370;
  const pad = { top: 28, right: 24, bottom: 44, left: 74 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const series = det.map((r) => {
    const baseSalary = isReal ? r.baseSalaryReal : r.baseSalary;
    const bonus = isReal ? r.bonusReal : r.bonus;
    const salary = isReal ? r.salaryReal : r.salary;
    const pension = isReal ? r.laborInsuranceReal + r.laborPensionReal : r.laborInsurance + r.laborPension;
    const eventInc = isReal ? r.eventIncomeReal : r.eventIncome;
    const withdrawal = isReal ? r.portfolioWithdrawalReal : r.portfolioWithdrawalNominal;
    const shortfall = isReal ? r.fundingShortfallReal : r.fundingShortfallNominal;
    const spending = isReal ? r.totalOutflowReal : r.totalOutflow;
    const totalBar = salary + pension + eventInc + withdrawal + shortfall;
    return {
      age: r.age,
      isRetired: r.isRetired,
      baseSalary,
      bonus,
      salary,
      pension,
      eventInc,
      withdrawal,
      shortfall,
      spending,
      baseExp: isReal ? r.baseExpenseReal : r.baseExpense,
      healthExp: isReal ? r.healthcareExpenseReal : r.healthcareExpense,
      eventExp: isReal ? r.eventExpenseReal : r.eventExpense,
      totalBar,
    };
  });

  let rawMax = 0;
  for (const s of series) {
    rawMax = Math.max(rawMax, s.totalBar, s.spending);
  }
  const { top: yMax, ticks: yTicks } = computeNiceScale(rawMax * 1.08, 5);

  const slotW = plotW / n;
  const barW = Math.max(3, slotW * 0.72);
  const xCenter = (i) => pad.left + (i + 0.5) * slotW;
  const yOf = (val) => pad.top + plotH - (Math.max(0, Math.min(yMax, val)) / yMax) * plotH;

  const ageSpan = eff.lifeExpectancy - eff.currentAge;
  const xStep = ageSpan <= 30 ? 5 : ageSpan <= 55 ? 5 : 10;
  const xTicks = [];
  for (let i = 0; i < n; i++) {
    const age = series[i].age;
    if (i === 0 || i === n - 1 || age % xStep === 0) {
      if (xTicks.length === 0 || i - xTicks[xTicks.length - 1].i >= 2) {
        xTicks.push({ i, age });
      }
    }
  }

  const retireIdx = Math.max(0, Math.min(n - 1, eff.retireAge - eff.currentAge));
  const retireX = pad.left + retireIdx * slotW;

  const barsHtml = series
    .map((s, i) => {
      const x = xCenter(i) - barW / 2;
      let yCursor = 0;
      const segs = [
        { val: s.salary, color: 'var(--chart-salary)' },
        { val: s.pension, color: 'var(--chart-pension)' },
        { val: s.eventInc, color: 'var(--chart-event-inc)' },
        { val: s.withdrawal, color: 'var(--chart-withdraw)' },
        { val: s.shortfall, color: 'var(--danger)' },
      ];
      return segs
        .map((seg) => {
          if (seg.val <= 0.01) return '';
          const yTop = yOf(yCursor + seg.val);
          const yBot = yOf(yCursor);
          yCursor += seg.val;
          const h = Math.max(0, yBot - yTop);
          return `<rect x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(
            1
          )}" fill="${seg.color}" rx="1.2" />`;
        })
        .join('');
    })
    .join('');

  const spendLinePath = series
    .map((s, i) => `${i === 0 ? 'M' : 'L'}${xCenter(i).toFixed(1)},${yOf(s.spending).toFixed(1)}`)
    .join(' ');

  const svgHtml = `
    <div class="chart-frame ${animate ? 'chart-animate' : ''}" data-chart="cashflow">
      <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="年度收入來源與支出結構圖">
        ${yTicks
          .map((val) => {
            const y = yOf(val);
            return `
              <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}"
                    stroke="var(--chart-grid)" stroke-width="1" />
              <text x="${pad.left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end"
                    fill="var(--text-muted)" font-size="12" class="tabular-nums">
                ${val === 0 ? '0' : formatWan(val, { compact: true })}
              </text>
            `;
          })
          .join('')}

        ${xTicks
          .map(
            ({ i, age }) => `
              <text x="${xCenter(i).toFixed(1)}" y="${height - 14}" text-anchor="middle"
                    fill="var(--text-muted)" font-size="12" class="tabular-nums">
                ${age}歲
              </text>
            `
          )
          .join('')}

        <g class="cf-bars">${barsHtml}</g>

        <line x1="${retireX.toFixed(1)}" y1="${pad.top}" x2="${retireX.toFixed(1)}" y2="${pad.top + plotH}"
              stroke="var(--chart-retire-line)" stroke-width="1.4" stroke-dasharray="4 4" />
        <text x="${Math.min(width - pad.right - 42, Math.max(pad.left + 42, retireX)).toFixed(1)}" y="${pad.top - 8}"
              text-anchor="middle" fill="var(--chart-retire-line)" font-size="12" font-weight="600">
          ${eff.retireAge}歲退休
        </text>

        <path class="cf-spend-line" d="${spendLinePath}" fill="none" stroke="var(--chart-spend-line)" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />

        <rect class="cf-hover-band" x="0" y="${pad.top}" width="${slotW.toFixed(1)}" height="${plotH}"
              fill="var(--chart-hover-band)" style="display:none; pointer-events:none;" />

        <rect class="hover-overlay" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}"
              fill="transparent" style="cursor:crosshair;" />
      </svg>
      <div class="chart-tooltip" role="status" aria-live="polite"></div>
    </div>
  `;

  container.innerHTML = svgHtml;

  const frame = container.querySelector('.chart-frame');
  const svg = container.querySelector('.chart-svg');
  const overlay = container.querySelector('.hover-overlay');
  const hoverBand = container.querySelector('.cf-hover-band');
  const tooltip = container.querySelector('.chart-tooltip');

  function updateHover(clientX) {
    const rect = svg.getBoundingClientRect();
    const scaleX = width / rect.width;
    const svgX = (clientX - rect.left) * scaleX;
    const idx = Math.max(0, Math.min(n - 1, Math.floor((svgX - pad.left) / slotW)));
    const s = series[idx];

    hoverBand.style.display = 'block';
    hoverBand.setAttribute('x', (pad.left + idx * slotW).toFixed(1));

    const rows = [
      s.baseSalary > 0.05 ? `<div class="tt-row"><span>基本月薪（年計）</span><span class="tabular-nums">${formatWan(s.baseSalary)}</span></div>` : '',
      s.bonus > 0.05 ? `<div class="tt-row"><span>年終與分紅</span><span class="tabular-nums">${formatWan(s.bonus)}</span></div>` : '',
      s.pension > 0.05 ? `<div class="tt-row"><span>勞保與勞退年金</span><span class="tabular-nums">${formatWan(s.pension)}</span></div>` : '',
      s.eventInc > 0.05 ? `<div class="tt-row"><span>事件／升職／被動收入</span><span class="tabular-nums">${formatWan(s.eventInc)}</span></div>` : '',
      s.withdrawal > 0.05 ? `<div class="tt-row"><span>投資資產提領</span><span class="tabular-nums">${formatWan(s.withdrawal)}</span></div>` : '',
      s.shortfall > 0.05 ? `<div class="tt-row danger"><span>未補足資金缺口</span><strong class="tabular-nums">${formatWan(s.shortfall)}</strong></div>` : '',
    ].join('');

    tooltip.innerHTML = `
      <div class="tt-head">
        <strong>${s.age} 歲年現金流</strong>
        <span class="tt-stage ${s.isRetired ? 'retired' : 'working'}">${s.isRetired ? '退休期' : '累積期'}</span>
      </div>
      ${rows}
      <div class="tt-divider"></div>
      <div class="tt-row primary"><span>年度總支出</span><strong class="tabular-nums">${formatWan(s.spending)}</strong></div>
      <div class="tt-row muted"><span>基本生活費</span><span class="tabular-nums">${formatWan(s.baseExp)}</span></div>
      ${s.healthExp > 0.05 ? `<div class="tt-row muted"><span>醫療長照緩衝</span><span class="tabular-nums">${formatWan(s.healthExp)}</span></div>` : ''}
      ${s.eventExp > 0.05 ? `<div class="tt-row muted"><span>人生事件支出</span><span class="tabular-nums">${formatWan(s.eventExp)}</span></div>` : ''}
    `;

    tooltip.style.display = 'block';
    const frameRect = frame.getBoundingClientRect();
    const ttWidth = tooltip.offsetWidth || 228;
    const relX = clientX - frameRect.left;
    const leftPos = relX > frameRect.width * 0.56 ? relX - ttWidth - 14 : relX + 14;
    tooltip.style.left = `${Math.max(8, Math.min(frameRect.width - ttWidth - 8, leftPos))}px`;
    tooltip.style.top = '10px';
  }

  function hideHover() {
    hoverBand.style.display = 'none';
    tooltip.style.display = 'none';
  }

  overlay.addEventListener('mousemove', (e) => updateHover(e.clientX));
  overlay.addEventListener('mouseleave', hideHover);
  overlay.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches[0]) updateHover(e.touches[0].clientX);
    },
    { passive: true }
  );
  overlay.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches[0]) updateHover(e.touches[0].clientX);
    },
    { passive: true }
  );
}

/**
 * Render the dedicated Annual Projected Salary Chart (Base Salary + Bonus + Career/Promotion Events)
 * across every working year, supporting Annual (萬/年) and Monthly Equivalent (萬/月) toggles.
 */
export function renderSalaryChart(container, sim, options = {}) {
  const { mode = 'real', period = 'annual', animate = false } = options;
  const isReal = mode === 'real';
  const isMonthly = period === 'monthly';
  const div = isMonthly ? 12 : 1;
  const unitSuffix = isMonthly ? '/月' : '/年';
  const eff = sim.config;

  const working = sim.deterministic.filter((r) => !r.isRetired);
  if (working.length === 0) {
    container.innerHTML = `<div class="chart-empty">目前已達預計退休年齡（${eff.retireAge} 歲），無退休前工作薪資預估期間；可調高「預計退休年齡」檢視未來薪資走勢。</div>`;
    return;
  }

  const width = 820;
  const height = 310;
  const pad = { top: 28, right: 24, bottom: 42, left: 74 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const series = working.map((r, idx) => {
    const base = (isReal ? r.baseSalaryReal : r.baseSalary) / div;
    const bonus = (isReal ? r.bonusReal : r.bonus) / div;
    const eventInc = (isReal ? r.eventIncomeReal : r.eventIncome) / div;
    const total = base + bonus + eventInc;
    const altTotal = ((isReal ? r.salary + r.eventIncome : r.salaryReal + r.eventIncomeReal)) / div;
    const baseMonthly = (isReal ? r.baseSalaryReal : r.baseSalary) / 12;
    const incomeEvents = r.activeEvents.filter((e) => e.type === 'income');
    return {
      idx,
      age: r.age,
      yearNum: idx + 1,
      base,
      bonus,
      eventInc,
      total,
      altTotal,
      baseMonthly,
      incomeEvents,
    };
  });

  const baselineVal = series[0].total;
  let rawMax = 0;
  let peakIdx = 0;
  for (let i = 0; i < series.length; i++) {
    if (series[i].total >= rawMax) {
      rawMax = series[i].total;
      peakIdx = i;
    }
  }

  const { top: yMax, ticks: yTicks } = computeNiceScale(rawMax * 1.12, 4, isMonthly ? 5 : 40);
  const n = series.length;
  const slotW = plotW / n;
  const barW = Math.max(4, Math.min(34, slotW * 0.68));
  const xCenter = (i) => pad.left + (i + 0.5) * slotW;
  const yOf = (val) => pad.top + plotH - (Math.max(0, Math.min(yMax, val)) / yMax) * plotH;

  const xStep = n <= 12 ? 1 : n <= 24 ? 2 : 5;
  const xTicks = [];
  for (let i = 0; i < n; i++) {
    const age = series[i].age;
    if (i === 0 || i === n - 1 || age % xStep === 0) {
      if (xTicks.length === 0 || i - xTicks[xTicks.length - 1].i >= (n <= 12 ? 1 : 2)) {
        xTicks.push({ i, age });
      }
    }
  }

  const barsHtml = series
    .map((s, i) => {
      const x = xCenter(i) - barW / 2;
      let yCur = 0;
      const segs = [
        { val: s.base, color: 'var(--chart-salary)' },
        { val: s.bonus, color: 'var(--chart-withdraw)' },
        { val: s.eventInc, color: 'var(--chart-event-inc)' },
      ];
      return segs
        .map((seg) => {
          if (seg.val <= 0.005) return '';
          const yt = yOf(yCur + seg.val);
          const yb = yOf(yCur);
          yCur += seg.val;
          return `<rect x="${x.toFixed(1)}" y="${yt.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(
            0,
            yb - yt
          ).toFixed(1)}" fill="${seg.color}" rx="1.5" />`;
        })
        .join('');
    })
    .join('');

  const trendPath = series
    .map((s, i) => `${i === 0 ? 'M' : 'L'}${xCenter(i).toFixed(1)},${yOf(s.total).toFixed(1)}`)
    .join(' ');

  const baseY = yOf(baselineVal);
  const peak = series[peakIdx];
  const peakX = xCenter(peakIdx);
  const peakY = yOf(peak.total);

  container.innerHTML = `
    <div class="chart-frame ${animate ? 'chart-animate' : ''}" data-chart="salary">
      <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="每年預估薪資走勢圖">
        ${yTicks
          .map((val) => {
            const y = yOf(val);
            return `
              <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}"
                    stroke="var(--chart-grid)" stroke-width="1" />
              <text x="${pad.left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end"
                    fill="var(--text-muted)" font-size="12" class="tabular-nums">
                ${val === 0 ? '0' : formatWan(val, { compact: true })}
              </text>
            `;
          })
          .join('')}

        ${xTicks
          .map(
            ({ i, age }) => `
              <text x="${xCenter(i).toFixed(1)}" y="${height - 12}" text-anchor="middle"
                    fill="var(--text-muted)" font-size="12" class="tabular-nums">
                ${age}歲
              </text>
            `
          )
          .join('')}

        <g class="cf-bars">${barsHtml}</g>

        <!-- Current Salary Baseline Reference -->
        ${
          baselineVal > 0
            ? `
          <line x1="${pad.left}" y1="${baseY.toFixed(1)}" x2="${width - pad.right}" y2="${baseY.toFixed(1)}"
                stroke="var(--text-muted)" stroke-width="1.2" stroke-dasharray="4 4" opacity="0.7" />
          <text x="${pad.left + 6}" y="${Math.max(pad.top + 12, baseY - 6).toFixed(1)}"
                fill="var(--text-muted)" font-size="12" font-weight="600">
            今年基準 ${formatWan(baselineVal, { compact: true })}${unitSuffix}
          </text>`
            : ''
        }

        <!-- Total Salary Trendline -->
        ${n >= 2 ? `<path d="${trendPath}" fill="none" stroke="var(--chart-primary)" stroke-width="2" stroke-linejoin="round" opacity="0.85" />` : ''}

        <!-- Peak Salary Marker -->
        <circle cx="${peakX.toFixed(1)}" cy="${peakY.toFixed(1)}" r="4.5" fill="var(--chart-primary)" stroke="var(--surface-card)" stroke-width="2" />
        <text x="${Math.min(width - pad.right - 4, Math.max(pad.left + 48, peakX)).toFixed(1)}"
              y="${Math.max(pad.top - 6, peakY - 9).toFixed(1)}"
              text-anchor="${peakX > width - 140 ? 'end' : 'middle'}"
              fill="var(--chart-primary)" font-size="12" font-weight="700">
          ${peak.age}歲高峰 ${formatWan(peak.total, { compact: true })}${unitSuffix}
        </text>

        <!-- Hover Highlight -->
        <rect class="sal-hover-band" x="0" y="${pad.top}" width="${slotW.toFixed(1)}" height="${plotH}"
              fill="var(--chart-hover-band)" style="display:none; pointer-events:none;" />
        <rect class="hover-overlay" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}"
              fill="transparent" style="cursor:crosshair;" />
      </svg>
      <div class="chart-tooltip" role="status" aria-live="polite"></div>
    </div>
  `;

  const frame = container.querySelector('.chart-frame');
  const svg = container.querySelector('.chart-svg');
  const overlay = container.querySelector('.hover-overlay');
  const hoverBand = container.querySelector('.sal-hover-band');
  const tooltip = container.querySelector('.chart-tooltip');

  function updateHover(clientX) {
    const rect = svg.getBoundingClientRect();
    const svgX = ((clientX - rect.left) / rect.width) * width;
    const idx = Math.max(0, Math.min(n - 1, Math.floor((svgX - pad.left) / slotW)));
    const s = series[idx];
    const growthPct = baselineVal > 0 ? ((s.total - baselineVal) / baselineVal) * 100 : 0;

    hoverBand.style.display = 'block';
    hoverBand.setAttribute('x', (pad.left + idx * slotW).toFixed(1));

    const evtChips = s.incomeEvents.length
      ? `<div class="tt-events">${s.incomeEvents
          .map(
            (e) =>
              `<span class="tt-event-chip income">${escapeHtml(e.name)} +${formatWan(
                (isReal ? e.realAmount : e.nominalAmount) / div,
                { compact: true }
              )}</span>`
          )
          .join('')}</div>`
      : '';

    tooltip.innerHTML = `
      <div class="tt-head">
        <strong>${s.age} 歲（第 ${s.yearNum} 年）</strong>
        <span class="tt-stage working">${growthPct >= 0 ? '+' : ''}${growthPct.toFixed(0)}% vs 今年</span>
      </div>
      <div class="tt-row primary"><span>預估總薪資（${isMonthly ? '月均' : '年計'}）</span><strong class="tabular-nums">${formatWan(s.total)}${unitSuffix}</strong></div>
      <div class="tt-row"><span>預估基本月薪</span><span class="tabular-nums">${s.baseMonthly.toFixed(1)} 萬/月</span></div>
      <div class="tt-row"><span>基本薪資${isMonthly ? '（月）' : '（12個月）'}</span><span class="tabular-nums">${formatWan(s.base)}</span></div>
      ${s.bonus > 0.01 ? `<div class="tt-row"><span>年終與分紅${isMonthly ? '（月攤）' : ''}</span><span class="tabular-nums">${formatWan(s.bonus)}</span></div>` : ''}
      ${s.eventInc > 0.01 ? `<div class="tt-row"><span>升職／副業事件</span><span class="tabular-nums">+${formatWan(s.eventInc)}</span></div>` : ''}
      <div class="tt-divider"></div>
      <div class="tt-row muted"><span>${isReal ? '換算未來名目' : '等值今日購買力'}</span><span class="tabular-nums">${formatWan(s.altTotal)}${unitSuffix}</span></div>
      ${evtChips}
    `;

    tooltip.style.display = 'block';
    const frameRect = frame.getBoundingClientRect();
    const ttWidth = tooltip.offsetWidth || 232;
    const relX = clientX - frameRect.left;
    const leftPos = relX > frameRect.width * 0.56 ? relX - ttWidth - 14 : relX + 14;
    tooltip.style.left = `${Math.max(8, Math.min(frameRect.width - ttWidth - 8, leftPos))}px`;
    tooltip.style.top = '10px';
  }

  function hideHover() {
    hoverBand.style.display = 'none';
    tooltip.style.display = 'none';
  }

  overlay.addEventListener('mousemove', (e) => updateHover(e.clientX));
  overlay.addEventListener('mouseleave', hideHover);
  overlay.addEventListener('touchstart', (e) => { if (e.touches[0]) updateHover(e.touches[0].clientX); }, { passive: true });
  overlay.addEventListener('touchmove', (e) => { if (e.touches[0]) updateHover(e.touches[0].clientX); }, { passive: true });
}

/**
 * Render the dedicated Annual Projected Expense Chart (Daily Living + Healthcare + Life Event Expenses)
 * across the entire simulated lifespan, with optional Income Reference overlay line.
 */
export function renderExpenseChart(container, sim, options = {}) {
  const { mode = 'real', period = 'annual', showIncomeRef = true, animate = false } = options;
  const isReal = mode === 'real';
  const isMonthly = period === 'monthly';
  const div = isMonthly ? 12 : 1;
  const unitSuffix = isMonthly ? '/月' : '/年';
  const det = sim.deterministic;
  const eff = sim.config;
  const n = det.length;

  if (n < 2) {
    container.innerHTML = '<div class="chart-empty">模擬年數不足。</div>';
    return;
  }

  const width = 820;
  const height = 320;
  const pad = { top: 30, right: 24, bottom: 42, left: 74 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const series = det.map((r) => {
    const baseExp = (isReal ? r.baseExpenseReal : r.baseExpense) / div;
    const healthExp = (isReal ? r.healthcareExpenseReal : r.healthcareExpense) / div;
    const eventExp = (isReal ? r.eventExpenseReal : r.eventExpense) / div;
    const total = baseExp + healthExp + eventExp;
    const altTotal = (isReal ? r.totalOutflow : r.totalOutflowReal) / div;
    const incomeRef = (isReal ? r.totalInflowReal : r.totalInflow) / div;
    const expenseEvents = r.activeEvents.filter((e) => e.type === 'expense');
    return {
      age: r.age,
      isRetired: r.isRetired,
      inflFactor: r.inflFactor,
      baseExp,
      healthExp,
      eventExp,
      total,
      altTotal,
      incomeRef,
      expenseEvents,
    };
  });

  let rawMax = 0;
  let peakIdx = 0;
  let peakExpVal = 0;
  for (let i = 0; i < n; i++) {
    const s = series[i];
    if (s.total > peakExpVal) {
      peakExpVal = s.total;
      peakIdx = i;
    }
    rawMax = Math.max(rawMax, s.total, showIncomeRef ? s.incomeRef : 0);
  }

  const { top: yMax, ticks: yTicks } = computeNiceScale(rawMax * 1.1, 4, isMonthly ? 5 : 40);
  const slotW = plotW / n;
  const barW = Math.max(3, slotW * 0.72);
  const xCenter = (i) => pad.left + (i + 0.5) * slotW;
  const yOf = (val) => pad.top + plotH - (Math.max(0, Math.min(yMax, val)) / yMax) * plotH;

  const ageSpan = eff.lifeExpectancy - eff.currentAge;
  const xStep = ageSpan <= 30 ? 5 : ageSpan <= 55 ? 5 : 10;
  const xTicks = [];
  for (let i = 0; i < n; i++) {
    const age = series[i].age;
    if (i === 0 || i === n - 1 || age % xStep === 0) {
      if (xTicks.length === 0 || i - xTicks[xTicks.length - 1].i >= 2) {
        xTicks.push({ i, age });
      }
    }
  }

  const retireIdx = Math.max(0, Math.min(n - 1, eff.retireAge - eff.currentAge));
  const retireX = pad.left + retireIdx * slotW;

  const barsHtml = series
    .map((s, i) => {
      const x = xCenter(i) - barW / 2;
      let yCur = 0;
      const segs = [
        { val: s.baseExp, color: 'var(--chart-det)' },
        { val: s.healthExp, color: 'var(--chart-fi)' },
        { val: s.eventExp, color: 'var(--warning)' },
      ];
      return segs
        .map((seg) => {
          if (seg.val <= 0.005) return '';
          const yt = yOf(yCur + seg.val);
          const yb = yOf(yCur);
          yCur += seg.val;
          return `<rect x="${x.toFixed(1)}" y="${yt.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(
            0,
            yb - yt
          ).toFixed(1)}" fill="${seg.color}" rx="1.2" />`;
        })
        .join('');
    })
    .join('');

  const incomePath = showIncomeRef
    ? series.map((s, i) => `${i === 0 ? 'M' : 'L'}${xCenter(i).toFixed(1)},${yOf(s.incomeRef).toFixed(1)}`).join(' ')
    : '';

  const peak = series[peakIdx];
  const peakX = xCenter(peakIdx);
  const peakY = yOf(peak.total);

  container.innerHTML = `
    <div class="chart-frame ${animate ? 'chart-animate' : ''}" data-chart="expense">
      <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="每年預估支出走勢圖">
        <!-- Post-retirement shading -->
        <rect x="${retireX.toFixed(1)}" y="${pad.top}" width="${Math.max(0, width - pad.right - retireX).toFixed(1)}" height="${plotH}"
              fill="var(--chart-retire-bg)" />

        ${yTicks
          .map((val) => {
            const y = yOf(val);
            return `
              <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}"
                    stroke="var(--chart-grid)" stroke-width="1" />
              <text x="${pad.left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end"
                    fill="var(--text-muted)" font-size="12" class="tabular-nums">
                ${val === 0 ? '0' : formatWan(val, { compact: true })}
              </text>
            `;
          })
          .join('')}

        ${xTicks
          .map(
            ({ i, age }) => `
              <text x="${xCenter(i).toFixed(1)}" y="${height - 12}" text-anchor="middle"
                    fill="var(--text-muted)" font-size="12" class="tabular-nums">
                ${age}歲
              </text>
            `
          )
          .join('')}

        <g class="cf-bars">${barsHtml}</g>

        <!-- Retirement age vertical line -->
        <line x1="${retireX.toFixed(1)}" y1="${pad.top}" x2="${retireX.toFixed(1)}" y2="${pad.top + plotH}"
              stroke="var(--chart-retire-line)" stroke-width="1.4" stroke-dasharray="4 4" />
        <text x="${Math.min(width - pad.right - 42, Math.max(pad.left + 42, retireX)).toFixed(1)}" y="${pad.top - 9}"
              text-anchor="middle" fill="var(--chart-retire-line)" font-size="12" font-weight="600">
          ${eff.retireAge}歲退休
        </text>

        <!-- Optional Income Reference Line -->
        ${
          showIncomeRef
            ? `<path d="${incomePath}" fill="none" stroke="var(--chart-salary)" stroke-width="2" stroke-dasharray="5 3" stroke-linejoin="round" opacity="0.88" />`
            : ''
        }

        <!-- Peak Expense Marker -->
        <circle cx="${peakX.toFixed(1)}" cy="${peakY.toFixed(1)}" r="4.5" fill="var(--danger)" stroke="var(--surface-card)" stroke-width="2" />
        <text x="${Math.min(width - pad.right - 4, Math.max(pad.left + 52, peakX)).toFixed(1)}"
              y="${Math.max(pad.top + 12, peakY - 9).toFixed(1)}"
              text-anchor="${peakX > width - 140 ? 'end' : peakX < pad.left + 80 ? 'start' : 'middle'}"
              fill="var(--danger)" font-size="12" font-weight="700">
          ${peak.age}歲支出高峰 ${formatWan(peak.total, { compact: true })}${unitSuffix}
        </text>

        <!-- Hover Highlight -->
        <rect class="exp-hover-band" x="0" y="${pad.top}" width="${slotW.toFixed(1)}" height="${plotH}"
              fill="var(--chart-hover-band)" style="display:none; pointer-events:none;" />
        <rect class="hover-overlay" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}"
              fill="transparent" style="cursor:crosshair;" />
      </svg>
      <div class="chart-tooltip" role="status" aria-live="polite"></div>
    </div>
  `;

  const frame = container.querySelector('.chart-frame');
  const svg = container.querySelector('.chart-svg');
  const overlay = container.querySelector('.hover-overlay');
  const hoverBand = container.querySelector('.exp-hover-band');
  const tooltip = container.querySelector('.chart-tooltip');

  function updateHover(clientX) {
    const rect = svg.getBoundingClientRect();
    const svgX = ((clientX - rect.left) / rect.width) * width;
    const idx = Math.max(0, Math.min(n - 1, Math.floor((svgX - pad.left) / slotW)));
    const s = series[idx];
    const diff = s.incomeRef - s.total;

    hoverBand.style.display = 'block';
    hoverBand.setAttribute('x', (pad.left + idx * slotW).toFixed(1));

    const evtChips = s.expenseEvents.length
      ? `<div class="tt-events">${s.expenseEvents
          .map(
            (e) =>
              `<span class="tt-event-chip expense">${escapeHtml(e.name)} -${formatWan(
                (isReal ? e.realAmount : e.nominalAmount) / div,
                { compact: true }
              )}</span>`
          )
          .join('')}</div>`
      : '';

    tooltip.innerHTML = `
      <div class="tt-head">
        <strong>${s.age} 歲預估支出</strong>
        <span class="tt-stage ${s.isRetired ? 'retired' : 'working'}">${s.isRetired ? '退休期' : '累積期'}</span>
      </div>
      <div class="tt-row danger"><span>總支出（${isMonthly ? '月均' : '年計'}）</span><strong class="tabular-nums">${formatWan(s.total)}${unitSuffix}</strong></div>
      <div class="tt-row"><span>日常基本生活費</span><span class="tabular-nums">${formatWan(s.baseExp)}${unitSuffix}</span></div>
      ${s.healthExp > 0.01 ? `<div class="tt-row"><span>高齡醫療與長照</span><span class="tabular-nums">${formatWan(s.healthExp)}${unitSuffix}</span></div>` : ''}
      ${s.eventExp > 0.01 ? `<div class="tt-row"><span>人生重大事件支出</span><span class="tabular-nums">${formatWan(s.eventExp)}${unitSuffix}</span></div>` : ''}
      <div class="tt-divider"></div>
      <div class="tt-row ${diff >= 0 ? 'primary' : 'danger'}"><span>${diff >= 0 ? '當期收入結餘' : '超出收入（需動用資產）'}</span><strong class="tabular-nums">${formatWan(diff, { showSign: true })}${unitSuffix}</strong></div>
      <div class="tt-row muted"><span>${isReal ? '未來名目支出' : '等值今日購買力'}（物價×${s.inflFactor.toFixed(2)}）</span><span class="tabular-nums">${formatWan(s.altTotal)}</span></div>
      ${evtChips}
    `;

    tooltip.style.display = 'block';
    const frameRect = frame.getBoundingClientRect();
    const ttWidth = tooltip.offsetWidth || 236;
    const relX = clientX - frameRect.left;
    const leftPos = relX > frameRect.width * 0.56 ? relX - ttWidth - 14 : relX + 14;
    tooltip.style.left = `${Math.max(8, Math.min(frameRect.width - ttWidth - 8, leftPos))}px`;
    tooltip.style.top = '10px';
  }

  function hideHover() {
    hoverBand.style.display = 'none';
    tooltip.style.display = 'none';
  }

  overlay.addEventListener('mousemove', (e) => updateHover(e.clientX));
  overlay.addEventListener('mouseleave', hideHover);
  overlay.addEventListener('touchstart', (e) => { if (e.touches[0]) updateHover(e.touches[0].clientX); }, { passive: true });
  overlay.addEventListener('touchmove', (e) => { if (e.touches[0]) updateHover(e.touches[0].clientX); }, { passive: true });
}

