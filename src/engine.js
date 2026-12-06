/**
 * Retirement Life Simulator — Core Financial & Monte Carlo Simulation Engine
 *
 * Units:
 * - Monetary amounts are in 萬元 (10,000 TWD). E.g. 300 = NT$3,000,000; 5.0 = NT$50,000.
 * - Rates are decimals. E.g. 0.065 = 6.5%.
 */

export const DEFAULT_EVENTS = [
  {
    id: 'evt-travel',
    name: '退休圓夢環遊世界',
    category: 'travel',
    type: 'expense',
    amount: 80,
    startAge: 61,
    endAge: 61,
    inflationAdjusted: true,
    enabled: true,
  },
  {
    id: 'evt-parttime',
    name: '半退休顧問／興趣收入',
    category: 'career',
    type: 'income',
    amount: 24,
    startAge: 60,
    endAge: 65,
    inflationAdjusted: true,
    enabled: false,
  },
  {
    id: 'evt-house',
    name: '購屋頭期款／裝潢',
    category: 'housing',
    type: 'expense',
    amount: 250,
    startAge: 38,
    endAge: 38,
    inflationAdjusted: true,
    enabled: false,
  },
  {
    id: 'evt-education',
    name: '子女教育基金',
    category: 'family',
    type: 'expense',
    amount: 24,
    startAge: 42,
    endAge: 56,
    inflationAdjusted: true,
    enabled: false,
  },
];

export const DEFAULT_CONFIG = {
  currentAge: 35,
  retireAge: 60,
  lifeExpectancy: 90,
  currentAssets: 200,          // 萬元
  monthlyIncome: 7.0,          // 萬元/月 (退休前稅後)
  monthlyExpensePre: 4.6,      // 萬元/月 (退休前生活支出)
  incomeGrowthRate: 0.025,     // 名目年薪成長率
  monthlyExpenseRetire: 5.2,   // 萬元/月 (退休後基本生活費，今日購買力)
  healthBoostEnabled: true,    // 高齡醫療與長照緩衝
  healthBoostAge: 75,          // 開始年齡
  healthBoostMonthly: 1.5,     // 萬元/月 (今日購買力)
  preRetireReturn: 0.06,       // 退休前年化預期報酬
  postRetireReturn: 0.042,     // 退休後年化預期報酬
  volatility: 0.13,            // 退休前年化波動率 (退休後自動降波 30%)
  inflationRate: 0.02,         // 年化通膨率
  laborInsuranceAge: 65,       // 勞保年金請領年齡
  laborInsuranceMonthly: 2.0,  // 萬元/月 (今日購買力)
  pensionHaircut: 1.0,         // 勞保給付折減係數 (1.0 = 全額, 0.7 = 打七折)
  laborPensionAge: 60,         // 勞退新制請領年齡
  laborPensionMonthly: 1.1,    // 萬元/月 (今日購買力)
  // Stress test flags
  stressCrash: false,          // 退休首年遭遇 -30% 股災
  stressHighInflation: false,  // 通膨額外 +1.5%
  stressLongevity: false,      // 長壽風險：壽命拉長至 100 歲
  stressPensionCut: false,     // 勞保改革打七折 (上限 0.7)
  // Simulation settings
  monteCarloRuns: 500,
  seed: 42,
  events: DEFAULT_EVENTS,
};

export const PRESET_SCENARIOS = {
  balanced: {
    id: 'balanced',
    label: '穩健上班族',
    subtitle: '35 歲起步・60 歲退休',
    config: {
      ...DEFAULT_CONFIG,
      events: DEFAULT_EVENTS.map((e) => ({ ...e })),
    },
  },
  fire: {
    id: 'fire',
    label: 'FIRE 提早退休',
    subtitle: '32 歲高儲蓄・45 歲自由',
    config: {
      ...DEFAULT_CONFIG,
      currentAge: 32,
      retireAge: 45,
      lifeExpectancy: 92,
      currentAssets: 550,
      monthlyIncome: 11.5,
      monthlyExpensePre: 4.5,
      incomeGrowthRate: 0.025,
      monthlyExpenseRetire: 5.5,
      preRetireReturn: 0.068,
      postRetireReturn: 0.048,
      volatility: 0.15,
      laborInsuranceAge: 65,
      laborInsuranceMonthly: 1.5,
      laborPensionAge: 60,
      laborPensionMonthly: 0.9,
      events: [
        {
          id: 'evt-fire-gap',
          name: '自媒體／接案彈性收入',
          category: 'career',
          type: 'income',
          amount: 24,
          startAge: 45,
          endAge: 52,
          inflationAdjusted: true,
          enabled: true,
        },
        {
          id: 'evt-fire-travel',
          name: '提早退休長旅基金',
          category: 'travel',
          type: 'expense',
          amount: 100,
          startAge: 46,
          endAge: 46,
          inflationAdjusted: true,
          enabled: true,
        },
      ],
    },
  },
  midcareer: {
    id: 'midcareer',
    label: '中壯年衝刺',
    subtitle: '48 歲盤點・65 歲退休',
    config: {
      ...DEFAULT_CONFIG,
      currentAge: 48,
      retireAge: 65,
      lifeExpectancy: 90,
      currentAssets: 650,
      monthlyIncome: 9.5,
      monthlyExpensePre: 5.8,
      incomeGrowthRate: 0.02,
      monthlyExpenseRetire: 6.0,
      preRetireReturn: 0.058,
      postRetireReturn: 0.04,
      volatility: 0.12,
      laborInsuranceAge: 65,
      laborInsuranceMonthly: 2.2,
      laborPensionAge: 65,
      laborPensionMonthly: 1.4,
      events: [
        {
          id: 'evt-mid-edu',
          name: '子女大學教育支出',
          category: 'family',
          type: 'expense',
          amount: 32,
          startAge: 48,
          endAge: 53,
          inflationAdjusted: true,
          enabled: true,
        },
        {
          id: 'evt-mid-renovate',
          name: '老屋無障礙整修',
          category: 'housing',
          type: 'expense',
          amount: 120,
          startAge: 66,
          endAge: 66,
          inflationAdjusted: true,
          enabled: true,
        },
      ],
    },
  },
  barista: {
    id: 'barista',
    label: '樂活半退休',
    subtitle: '40 歲起步・52 歲轉輕鬆工作',
    config: {
      ...DEFAULT_CONFIG,
      currentAge: 40,
      retireAge: 52,
      lifeExpectancy: 90,
      currentAssets: 520,
      monthlyIncome: 8.5,
      monthlyExpensePre: 4.8,
      incomeGrowthRate: 0.02,
      monthlyExpenseRetire: 5.0,
      preRetireReturn: 0.062,
      postRetireReturn: 0.045,
      volatility: 0.13,
      laborInsuranceAge: 65,
      laborInsuranceMonthly: 1.8,
      laborPensionAge: 60,
      laborPensionMonthly: 1.0,
      events: [
        {
          id: 'evt-barista-work',
          name: '半退休咖啡館／教學兼職',
          category: 'career',
          type: 'income',
          amount: 36,
          startAge: 52,
          endAge: 62,
          inflationAdjusted: true,
          enabled: true,
        },
        {
          id: 'evt-barista-trip',
          name: '歐洲慢旅兩個月',
          category: 'travel',
          type: 'expense',
          amount: 60,
          startAge: 55,
          endAge: 55,
          inflationAdjusted: true,
          enabled: true,
        },
      ],
    },
  },
};

export const EVENT_TEMPLATES = [
  { name: '購屋頭期款', category: 'housing', type: 'expense', amount: 250, duration: 1, inflationAdjusted: true },
  { name: '房貸固定月繳 (年計)', category: 'housing', type: 'expense', amount: 36, duration: 20, inflationAdjusted: false },
  { name: '子女教育基金', category: 'family', type: 'expense', amount: 24, duration: 15, inflationAdjusted: true },
  { name: '退休環遊世界', category: 'travel', type: 'expense', amount: 80, duration: 1, inflationAdjusted: true },
  { name: '半退休兼職／顧問收入', category: 'career', type: 'income', amount: 30, duration: 6, inflationAdjusted: true },
  { name: '租金／股息額外被動收入', category: 'windfall', type: 'income', amount: 18, duration: 20, inflationAdjusted: true },
  { name: '保單滿期金／賣房變現', category: 'windfall', type: 'income', amount: 300, duration: 1, inflationAdjusted: false },
  { name: '長照／重大醫療預備', category: 'health', type: 'expense', amount: 36, duration: 8, inflationAdjusted: true },
];

/**
 * Deterministic PRNG (Mulberry32) so slider adjustments produce smooth, jitter-free curves
 * and tests are 100% reproducible.
 */
export function createSeededRng(seed) {
  let a = (seed >>> 0) || 1;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Box-Muller standard normal sample N(0, 1).
 */
export function sampleNormal(rng) {
  let u1 = rng();
  let u2 = rng();
  while (u1 <= 1e-12) u1 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

/**
 * Convert arithmetic mean return `mu` and standard deviation `sigma` into a
 * log-normal return draw so (1 + R) > 0 always holds and E[1 + R] = 1 + mu.
 */
export function sampleLogNormalReturn(mu, sigma, rng) {
  if (sigma <= 0) return mu;
  const grossMean = Math.max(0.05, 1 + mu);
  const varianceTerm = (sigma * sigma) / (grossMean * grossMean);
  const s2 = Math.log(1 + varianceTerm);
  const s = Math.sqrt(s2);
  const m = Math.log(grossMean) - 0.5 * s2;
  return Math.exp(m + s * sampleNormal(rng)) - 1;
}

/**
 * Compute percentile p in [0, 1] from an already-sorted ascending array.
 */
export function percentileSorted(sorted, p) {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

/**
 * Normalize and clamp user configuration with active stress tests applied.
 */
export function resolveEffectiveConfig(rawConfig) {
  const cfg = { ...DEFAULT_CONFIG, ...rawConfig };
  const currentAge = Math.max(18, Math.min(90, Math.round(Number(cfg.currentAge) || 35)));
  const baseLife = Math.max(currentAge + 1, Math.min(110, Math.round(Number(cfg.lifeExpectancy) || 90)));
  const lifeExpectancy = cfg.stressLongevity ? Math.max(baseLife, 100) : baseLife;
  const retireAge = Math.max(currentAge, Math.min(lifeExpectancy, Math.round(Number(cfg.retireAge) || 60)));

  const baseInflation = Math.max(-0.02, Math.min(0.15, Number(cfg.inflationRate) || 0));
  const effectiveInflation = cfg.stressHighInflation ? baseInflation + 0.015 : baseInflation;

  const baseHaircut = Math.max(0, Math.min(1.5, Number(cfg.pensionHaircut ?? 1.0)));
  const effectiveHaircut = cfg.stressPensionCut ? Math.min(baseHaircut, 0.7) : baseHaircut;

  return {
    ...cfg,
    currentAge,
    retireAge,
    lifeExpectancy,
    currentAssets: Math.max(0, Number(cfg.currentAssets) || 0),
    monthlyIncome: Math.max(0, Number(cfg.monthlyIncome) || 0),
    monthlyExpensePre: Math.max(0, Number(cfg.monthlyExpensePre) || 0),
    incomeGrowthRate: Math.max(-0.05, Math.min(0.2, Number(cfg.incomeGrowthRate) || 0)),
    monthlyExpenseRetire: Math.max(0, Number(cfg.monthlyExpenseRetire) || 0),
    healthBoostEnabled: Boolean(cfg.healthBoostEnabled),
    healthBoostAge: Math.max(50, Math.min(105, Math.round(Number(cfg.healthBoostAge) || 75))),
    healthBoostMonthly: Math.max(0, Number(cfg.healthBoostMonthly) || 0),
    preRetireReturn: Math.max(-0.1, Math.min(0.25, Number(cfg.preRetireReturn) || 0)),
    postRetireReturn: Math.max(-0.1, Math.min(0.25, Number(cfg.postRetireReturn) || 0)),
    volatility: Math.max(0, Math.min(0.4, Number(cfg.volatility) || 0)),
    inflationRate: baseInflation,
    effectiveInflation,
    laborInsuranceAge: Math.max(50, Math.min(85, Math.round(Number(cfg.laborInsuranceAge) || 65))),
    laborInsuranceMonthly: Math.max(0, Number(cfg.laborInsuranceMonthly) || 0),
    pensionHaircut: baseHaircut,
    effectiveHaircut,
    laborPensionAge: Math.max(50, Math.min(85, Math.round(Number(cfg.laborPensionAge) || 60))),
    laborPensionMonthly: Math.max(0, Number(cfg.laborPensionMonthly) || 0),
    monteCarloRuns: Math.max(50, Math.min(2000, Math.round(Number(cfg.monteCarloRuns) || 500))),
    seed: Number(cfg.seed) || 42,
    events: Array.isArray(cfg.events) ? cfg.events : [],
  };
}

/**
 * Compute deterministic annual cashflow components (independent of asset balance)
 * for each year index t = 0 .. (lifeExpectancy - currentAge).
 */
export function buildAnnualSchedule(eff) {
  const totalYears = eff.lifeExpectancy - eff.currentAge + 1;
  const schedule = new Array(totalYears);

  for (let t = 0; t < totalYears; t++) {
    const age = eff.currentAge + t;
    const isRetired = age >= eff.retireAge;
    const inflFactor = Math.pow(1 + eff.effectiveInflation, t);
    const inflFactorEnd = Math.pow(1 + eff.effectiveInflation, t + 1);

    const salary = isRetired
      ? 0
      : eff.monthlyIncome * 12 * Math.pow(1 + eff.incomeGrowthRate, t);

    const baseExpense = isRetired
      ? eff.monthlyExpenseRetire * 12 * inflFactor
      : eff.monthlyExpensePre * 12 * inflFactor;

    const healthcareExpense =
      isRetired && eff.healthBoostEnabled && age >= eff.healthBoostAge
        ? eff.healthBoostMonthly * 12 * inflFactor
        : 0;

    const laborInsurance =
      age >= eff.laborInsuranceAge
        ? eff.laborInsuranceMonthly * 12 * eff.effectiveHaircut * inflFactor
        : 0;

    const laborPension =
      age >= eff.laborPensionAge
        ? eff.laborPensionMonthly * 12 * inflFactor
        : 0;

    let eventIncome = 0;
    let eventExpense = 0;
    const activeEvents = [];

    for (const evt of eff.events) {
      if (!evt.enabled) continue;
      const start = Math.round(Number(evt.startAge));
      const end = Math.round(Number(evt.endAge ?? start));
      if (age >= start && age <= end) {
        const rawAmt = Math.max(0, Number(evt.amount) || 0);
        const nominalAmt = evt.inflationAdjusted !== false ? rawAmt * inflFactor : rawAmt;
        if (evt.type === 'income') {
          eventIncome += nominalAmt;
        } else {
          eventExpense += nominalAmt;
        }
        activeEvents.push({
          id: evt.id,
          name: evt.name,
          category: evt.category,
          type: evt.type,
          nominalAmount: nominalAmt,
          realAmount: nominalAmt / inflFactor,
        });
      }
    }

    const totalInflow = salary + laborInsurance + laborPension + eventIncome;
    const totalOutflow = baseExpense + healthcareExpense + eventExpense;
    const netCashflow = totalInflow - totalOutflow;

    schedule[t] = {
      t,
      age,
      isRetired,
      inflFactor,
      inflFactorEnd,
      salary,
      laborInsurance,
      laborPension,
      eventIncome,
      baseExpense,
      healthcareExpense,
      eventExpense,
      totalInflow,
      totalOutflow,
      netCashflow,
      activeEvents,
    };
  }

  return schedule;
}

/**
 * Step a single year of asset evolution using the mid-year cashflow convention.
 */
function stepAssetBalance(startAssets, netCashflow, annualReturn) {
  if (startAssets > 0) {
    const avgBalance = Math.max(0, startAssets + netCashflow * 0.5);
    const investGain = avgBalance * annualReturn;
    const endAssets = startAssets + netCashflow + investGain;
    return { investGain, endAssets };
  }
  // When assets are depleted (<= 0), no investment profit is earned on negative balance.
  return { investGain: 0, endAssets: startAssets + netCashflow };
}

/**
 * Run the full deterministic trajectory + Monte Carlo simulation + KPI summary.
 */
export function runSimulation(rawConfig) {
  const eff = resolveEffectiveConfig(rawConfig);
  const schedule = buildAnnualSchedule(eff);
  const totalYears = schedule.length;

  // 1. Deterministic Baseline Trajectory
  const deterministic = new Array(totalYears);
  let assets = eff.currentAssets;
  let depletionAge = null;
  let peakRealAssets = eff.currentAssets;
  let peakRealAge = eff.currentAge;
  let retirementAssetsNominal = eff.currentAssets;
  let retirementAssetsReal = eff.currentAssets;

  // FI target (4% rule reference in today's TWD)
  const annualRetireSpendToday = eff.monthlyExpenseRetire * 12;
  const annualLaborInsToday = eff.laborInsuranceMonthly * 12 * eff.effectiveHaircut;
  const annualLaborPenToday = eff.laborPensionMonthly * 12;
  const annualPensionToday = annualLaborInsToday + annualLaborPenToday;
  const fiTargetGross = annualRetireSpendToday * 25;

  // Net target at retireAge accounts for pension bridge years before claim ages + healthcare reserve
  const bridgeLaborIns = Math.max(0, eff.laborInsuranceAge - eff.retireAge) * annualLaborInsToday;
  const bridgeLaborPen = Math.max(0, eff.laborPensionAge - eff.retireAge) * annualLaborPenToday;
  const healthcareYears = eff.healthBoostEnabled
    ? Math.max(0, eff.lifeExpectancy - Math.max(eff.retireAge, eff.healthBoostAge) + 1)
    : 0;
  const healthcareReserve = healthcareYears * eff.healthBoostMonthly * 12 * 0.75; // discounted present buffer
  const fiTargetNet = Math.min(
    fiTargetGross + healthcareReserve,
    Math.max(0, annualRetireSpendToday - annualPensionToday) * 25 +
      bridgeLaborIns +
      bridgeLaborPen +
      healthcareReserve
  );
  let fiReachedAge = eff.currentAssets >= fiTargetNet ? eff.currentAge : null;
  let fiGrossReachedAge = eff.currentAssets >= fiTargetGross ? eff.currentAge : null;

  for (let t = 0; t < totalYears; t++) {
    const row = schedule[t];
    const startAssets = assets;
    if (row.age === eff.retireAge) {
      retirementAssetsNominal = startAssets;
      retirementAssetsReal = startAssets / row.inflFactor;
    }

    let expectedReturn = row.isRetired ? eff.postRetireReturn : eff.preRetireReturn;
    if (eff.stressCrash && row.age === eff.retireAge) {
      expectedReturn = -0.3;
    }

    const { investGain, endAssets } = stepAssetBalance(startAssets, row.netCashflow, expectedReturn);

    if (depletionAge === null && endAssets <= 0) {
      depletionAge = row.age;
    }

    const endAssetsReal = endAssets / row.inflFactorEnd;
    if (endAssetsReal > peakRealAssets) {
      peakRealAssets = endAssetsReal;
      peakRealAge = row.age;
    }
    if (fiReachedAge === null && endAssetsReal >= fiTargetNet) {
      fiReachedAge = row.age;
    }
    if (fiGrossReachedAge === null && endAssetsReal >= fiTargetGross) {
      fiGrossReachedAge = row.age;
    }

    // Portfolio withdrawal needed to cover deficit (in nominal & real terms)
    const portfolioWithdrawal = row.netCashflow < 0 ? Math.min(Math.max(0, startAssets), -row.netCashflow) : 0;
    const fundingShortfall = row.netCashflow < 0 && endAssets < 0 ? Math.abs(Math.min(0, startAssets + row.netCashflow)) : 0;

    deterministic[t] = {
      ...row,
      returnRate: expectedReturn,
      startAssetsNominal: startAssets,
      startAssetsReal: startAssets / row.inflFactor,
      investGainNominal: investGain,
      investGainReal: investGain / row.inflFactorEnd,
      endAssetsNominal: endAssets,
      endAssetsReal,
      // Real cashflows (in year-t today's TWD)
      salaryReal: row.salary / row.inflFactor,
      laborInsuranceReal: row.laborInsurance / row.inflFactor,
      laborPensionReal: row.laborPension / row.inflFactor,
      eventIncomeReal: row.eventIncome / row.inflFactor,
      baseExpenseReal: row.baseExpense / row.inflFactor,
      healthcareExpenseReal: row.healthcareExpense / row.inflFactor,
      eventExpenseReal: row.eventExpense / row.inflFactor,
      totalInflowReal: row.totalInflow / row.inflFactor,
      totalOutflowReal: row.totalOutflow / row.inflFactor,
      netCashflowReal: row.netCashflow / row.inflFactor,
      portfolioWithdrawalNominal: portfolioWithdrawal,
      portfolioWithdrawalReal: portfolioWithdrawal / row.inflFactor,
      fundingShortfallNominal: fundingShortfall,
      fundingShortfallReal: fundingShortfall / row.inflFactor,
    };

    assets = endAssets;
  }

  // 2. Monte Carlo Simulation
  const runs = eff.monteCarloRuns;
  const rng = createSeededRng(eff.seed);
  const preVol = eff.volatility;
  const postVol = eff.volatility * 0.7; // Conservative glide path post-retirement

  // Store nominal end-of-year wealth per year across runs: columns[t][runIdx]
  const columnsNominal = Array.from({ length: totalYears }, () => new Float64Array(runs));
  let successCount = 0;
  let depletedRunsCount = 0;
  let sumDepletionAges = 0;

  for (let rIdx = 0; rIdx < runs; rIdx++) {
    let bal = eff.currentAssets;
    let survived = true;
    let runDepletionAge = null;

    for (let t = 0; t < totalYears; t++) {
      const row = schedule[t];
      const mu = row.isRetired ? eff.postRetireReturn : eff.preRetireReturn;
      const sigma = row.isRetired ? postVol : preVol;
      const ret =
        eff.stressCrash && row.age === eff.retireAge
          ? -0.3
          : sampleLogNormalReturn(mu, sigma, rng);

      const { endAssets } = stepAssetBalance(bal, row.netCashflow, ret);
      bal = endAssets;

      if (bal <= 0 && survived) {
        survived = false;
        runDepletionAge = row.age;
      }
      columnsNominal[t][rIdx] = Math.max(0, bal);
    }

    if (survived) {
      successCount++;
    } else if (runDepletionAge !== null) {
      depletedRunsCount++;
      sumDepletionAges += runDepletionAge;
    }
  }

  const percentiles = new Array(totalYears);
  for (let t = 0; t < totalYears; t++) {
    const col = columnsNominal[t];
    col.sort();
    const inflEnd = schedule[t].inflFactorEnd;
    const p10N = percentileSorted(col, 0.1);
    const p25N = percentileSorted(col, 0.25);
    const p50N = percentileSorted(col, 0.5);
    const p75N = percentileSorted(col, 0.75);
    const p90N = percentileSorted(col, 0.9);
    percentiles[t] = {
      age: schedule[t].age,
      nominal: { p10: p10N, p25: p25N, p50: p50N, p75: p75N, p90: p90N },
      real: {
        p10: p10N / inflEnd,
        p25: p25N / inflEnd,
        p50: p50N / inflEnd,
        p75: p75N / inflEnd,
        p90: p90N / inflEnd,
      },
    };
  }

  const lastDet = deterministic[totalYears - 1];
  const lastPct = percentiles[totalYears - 1];
  const retireIdx = Math.max(0, Math.min(totalYears - 1, eff.retireAge - eff.currentAge));
  const retirePct = percentiles[retireIdx];

  const preRetireMonthlySavings = eff.monthlyIncome - eff.monthlyExpensePre;
  const savingsRate = eff.monthlyIncome > 0 ? preRetireMonthlySavings / eff.monthlyIncome : 0;
  const postRetireMonthlyPensionToday =
    eff.laborInsuranceMonthly * eff.effectiveHaircut + eff.laborPensionMonthly;
  const postRetireMonthlyGapToday = Math.max(0, eff.monthlyExpenseRetire - postRetireMonthlyPensionToday);
  const pensionReplacementRatio =
    eff.monthlyExpenseRetire > 0 ? postRetireMonthlyPensionToday / eff.monthlyExpenseRetire : 0;

  const successRate = (successCount / runs) * 100;
  let healthGrade = '穩健充裕';
  let healthLevel = 'success';
  if (successRate < 65) {
    healthGrade = '高風險缺口';
    healthLevel = 'error';
  } else if (successRate < 85) {
    healthGrade = '尚可・建議強化';
    healthLevel = 'warning';
  }

  return {
    config: eff,
    deterministic,
    percentiles,
    summary: {
      successRate,
      healthGrade,
      healthLevel,
      avgDepletionAgeInFailedRuns:
        depletedRunsCount > 0 ? Math.round(sumDepletionAges / depletedRunsCount) : null,
      depletionAge,
      retirementAssetsNominal,
      retirementAssetsReal,
      retirementP50Nominal: retirePct.nominal.p50,
      retirementP50Real: retirePct.real.p50,
      finalAssetsNominal: lastDet.endAssetsNominal,
      finalAssetsReal: lastDet.endAssetsReal,
      finalP10Nominal: lastPct.nominal.p10,
      finalP10Real: lastPct.real.p10,
      finalP50Nominal: lastPct.nominal.p50,
      finalP50Real: lastPct.real.p50,
      finalP90Nominal: lastPct.nominal.p90,
      finalP90Real: lastPct.real.p90,
      peakRealAssets,
      peakRealAge,
      preRetireMonthlySavings,
      savingsRate,
      postRetireMonthlyPensionToday,
      postRetireMonthlyGapToday,
      pensionReplacementRatio,
      fiTargetGross,
      fiTargetNet,
      fiReachedAge,
      fiGrossReachedAge,
      yearsToRetire: Math.max(0, eff.retireAge - eff.currentAge),
      yearsInRetirement: Math.max(0, eff.lifeExpectancy - eff.retireAge + 1),
    },
  };
}

/**
 * Run actionable "what-if" sensitivity levers to show which adjustment has the largest impact.
 */
export function runSensitivityAnalysis(rawConfig) {
  const fastCfg = { ...rawConfig, monteCarloRuns: 240 };
  const base = runSimulation(fastCfg);
  const eff = base.config;

  const scenarios = [
    {
      id: 'delay-retire-3',
      title: '延後退休 3 年',
      detail: `退休年齡 ${eff.retireAge} → ${Math.min(eff.lifeExpectancy, eff.retireAge + 3)} 歲`,
      applicable: eff.retireAge + 3 <= eff.lifeExpectancy,
      patch: { retireAge: Math.min(eff.lifeExpectancy, eff.retireAge + 3) },
    },
    {
      id: 'save-more-10k',
      title: '退休前每月多存 1 萬元',
      detail: eff.monthlyExpensePre >= 1
        ? `退休前月支出 ${eff.monthlyExpensePre.toFixed(1)} → ${(eff.monthlyExpensePre - 1).toFixed(1)} 萬`
        : `退休前月收入 ${eff.monthlyIncome.toFixed(1)} → ${(eff.monthlyIncome + 1).toFixed(1)} 萬`,
      applicable: eff.retireAge > eff.currentAge,
      patch:
        eff.monthlyExpensePre >= 1
          ? { monthlyExpensePre: Math.max(0, eff.monthlyExpensePre - 1) }
          : { monthlyIncome: eff.monthlyIncome + 1 },
    },
    {
      id: 'cut-retire-spend-5k',
      title: '退休後每月生活費減少 5 千元',
      detail: `退休月花費 ${eff.monthlyExpenseRetire.toFixed(1)} → ${Math.max(1, eff.monthlyExpenseRetire - 0.5).toFixed(1)} 萬`,
      applicable: eff.monthlyExpenseRetire > 1.5,
      patch: { monthlyExpenseRetire: Math.max(1, eff.monthlyExpenseRetire - 0.5) },
    },
    {
      id: 'boost-return-1pct',
      title: '資產配置優化（報酬率 +1%）',
      detail: `退休前後報酬率 ${(eff.preRetireReturn * 100).toFixed(1)}%/${(eff.postRetireReturn * 100).toFixed(1)}% → ${((eff.preRetireReturn + 0.01) * 100).toFixed(1)}%/${((eff.postRetireReturn + 0.01) * 100).toFixed(1)}%`,
      applicable: true,
      patch: {
        preRetireReturn: eff.preRetireReturn + 0.01,
        postRetireReturn: eff.postRetireReturn + 0.01,
      },
    },
  ];

  const levers = scenarios
    .filter((s) => s.applicable)
    .map((s) => {
      const alt = runSimulation({ ...fastCfg, ...s.patch });
      return {
        id: s.id,
        title: s.title,
        detail: s.detail,
        patch: s.patch,
        newSuccessRate: alt.summary.successRate,
        deltaSuccessRate: alt.summary.successRate - base.summary.successRate,
        newFinalP50Real: alt.summary.finalP50Real,
        deltaFinalP50Real: alt.summary.finalP50Real - base.summary.finalP50Real,
        newDepletionAge: alt.summary.depletionAge,
      };
    });

  // Stress test matrix (always computed cleanly against baseline without stress flags)
  const cleanCfg = {
    ...fastCfg,
    stressCrash: false,
    stressHighInflation: false,
    stressLongevity: false,
    stressPensionCut: false,
  };
  const cleanBase = runSimulation(cleanCfg);

  const stressDefs = [
    { key: 'stressCrash', label: '退休首年遇 -30% 股災', desc: '測試報酬順序風險（Sequence Risk）' },
    { key: 'stressHighInflation', label: '高通膨時代（+1.5%）', desc: `年通膨 ${(cleanBase.config.inflationRate * 100).toFixed(1)}% → ${((cleanBase.config.inflationRate + 0.015) * 100).toFixed(1)}%` },
    { key: 'stressLongevity', label: '百歲長壽風險', desc: '模擬壽命延長至 100 歲' },
    { key: 'stressPensionCut', label: '勞保年金改革打七折', desc: '勞保老年給付調降至 70%' },
  ];

  const stressMatrix = stressDefs.map((st) => {
    const res = runSimulation({ ...cleanCfg, [st.key]: true });
    return {
      key: st.key,
      label: st.label,
      desc: st.desc,
      successRate: res.summary.successRate,
      deltaSuccessRate: res.summary.successRate - cleanBase.summary.successRate,
      finalP50Real: res.summary.finalP50Real,
      depletionAge: res.summary.depletionAge,
    };
  });

  return {
    baseSuccessRate: base.summary.successRate,
    levers,
    stressMatrix,
  };
}

/**
 * Format 萬元 amounts cleanly in Traditional Chinese.
 */
export function formatWan(val, { compact = false, showSign = false } = {}) {
  if (!Number.isFinite(val)) return '—';
  const sign = val < 0 ? '-' : showSign && val > 0 ? '+' : '';
  const abs = Math.abs(val);

  if (abs >= 10000) {
    const yi = abs / 10000;
    const digits = yi >= 100 ? 0 : yi >= 10 ? 1 : 2;
    return `${sign}${yi.toFixed(digits)} 億`;
  }
  if (compact) {
    if (abs >= 1000) return `${sign}${Math.round(abs).toLocaleString('zh-TW')} 萬`;
    if (abs >= 10) return `${sign}${Math.round(abs)} 萬`;
    return `${sign}${abs.toFixed(1)} 萬`;
  }
  if (abs >= 100) {
    return `${sign}${Math.round(abs).toLocaleString('zh-TW')} 萬`;
  }
  return `${sign}${abs.toFixed(1)} 萬`;
}

/**
 * Convert annual deterministic ledger to CSV string (UTF-8 with BOM for Excel compatibility).
 */
export function exportLedgerCsv(simResult, mode = 'real') {
  const isReal = mode === 'real';
  const unit = isReal ? '萬元(今日購買力)' : '萬元(名目金額)';
  const headers = [
    '年齡',
    '階段',
    `期初資產_${unit}`,
    `工作薪資_${unit}`,
    `勞保年金_${unit}`,
    `勞退月領_${unit}`,
    `事件收入_${unit}`,
    `日常支出_${unit}`,
    `醫療長照_${unit}`,
    `事件支出_${unit}`,
    `年度淨現金流_${unit}`,
    `投資損益_${unit}`,
    `期末資產_${unit}`,
    '當年度人生事件',
  ];

  const rows = simResult.deterministic.map((r) => {
    const pick = (nom, real) => (isReal ? real : nom).toFixed(2);
    const evts = r.activeEvents
      .map((e) => `${e.name}(${e.type === 'income' ? '+' : '-'}${(isReal ? e.realAmount : e.nominalAmount).toFixed(1)}萬)`)
      .join('；');
    return [
      r.age,
      r.isRetired ? '退休期' : '累積期',
      pick(r.startAssetsNominal, r.startAssetsReal),
      pick(r.salary, r.salaryReal),
      pick(r.laborInsurance, r.laborInsuranceReal),
      pick(r.laborPension, r.laborPensionReal),
      pick(r.eventIncome, r.eventIncomeReal),
      pick(r.baseExpense, r.baseExpenseReal),
      pick(r.healthcareExpense, r.healthcareExpenseReal),
      pick(r.eventExpense, r.eventExpenseReal),
      pick(r.netCashflow, r.netCashflowReal),
      pick(r.investGainNominal, r.investGainReal),
      pick(r.endAssetsNominal, r.endAssetsReal),
      `"${evts.replace(/"/g, '""')}"`,
    ].join(',');
  });

  return '\uFEFF' + [headers.join(','), ...rows].join('\n');
}
