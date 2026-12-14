import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  PRESET_SCENARIOS,
  LIFE_ARCHETYPES,
  createLifeFromArchetype,
  createInitialLives,
  extractBaseProfile,
  runSimulation,
  runSensitivityAnalysis,
  exportLedgerCsv,
  formatWan,
} from '../src/engine.js';

test('zero real return preserves real purchasing power with zero cashflows', () => {
  const res = runSimulation({
    ...DEFAULT_CONFIG,
    currentAge: 40,
    retireAge: 60,
    lifeExpectancy: 70,
    currentAssets: 500,
    monthlyIncome: 0,
    annualBonus: 0,
    monthlyExpensePre: 0,
    monthlyExpenseRetire: 0,
    healthBoostEnabled: false,
    laborInsuranceMonthly: 0,
    laborPensionMonthly: 0,
    preRetireReturn: 0.03,
    postRetireReturn: 0.03,
    inflationRate: 0.03,
    volatility: 0,
    events: [],
    monteCarloRuns: 50,
  });

  for (const row of res.deterministic) {
    assert.ok(
      Math.abs(row.endAssetsReal - 500) < 1e-6,
      `Expected 500 real assets at age ${row.age}, got ${row.endAssetsReal}`
    );
  }
  assert.equal(res.summary.successRate, 100);
  assert.equal(res.summary.depletionAge, null);
});

test('monthly salary and annual bonus grow with incomeGrowthRate and sum into lifetime salary', () => {
  const res = runSimulation({
    ...DEFAULT_CONFIG,
    currentAge: 30,
    retireAge: 33,
    lifeExpectancy: 35,
    currentAssets: 0,
    monthlyIncome: 5.0, // 60 萬/年
    annualBonus: 20,    // 20 萬/年 -> 第 0 年合計 80 萬
    incomeGrowthRate: 0.1, // 10%
    monthlyExpensePre: 0,
    monthlyExpenseRetire: 0,
    healthBoostEnabled: false,
    laborInsuranceMonthly: 0,
    laborPensionMonthly: 0,
    preRetireReturn: 0,
    postRetireReturn: 0,
    inflationRate: 0,
    volatility: 0,
    events: [],
    monteCarloRuns: 50,
  });

  // Year 0 (30): 60 + 20 = 80
  // Year 1 (31): 66 + 22 = 88
  // Year 2 (32): 72.6 + 24.2 = 96.8
  // Total = 264.8
  assert.ok(Math.abs(res.deterministic[0].baseSalary - 60) < 1e-9);
  assert.ok(Math.abs(res.deterministic[0].bonus - 20) < 1e-9);
  assert.ok(Math.abs(res.deterministic[1].salary - 88) < 1e-9);
  assert.ok(Math.abs(res.deterministic[2].salary - 96.8) < 1e-9);
  assert.equal(res.deterministic[3].salary, 0);
  assert.ok(Math.abs(res.summary.currentAnnualCompensation - 80) < 1e-9);
  assert.ok(Math.abs(res.summary.lifetimeSalaryNominal - 264.8) < 1e-9);
  assert.ok(res.summary.salaryMilestones.length >= 2);
});

test('createLifeFromArchetype preserves user saved base profile (age, retireAge, lifespan, salary, bonus, expenses)', () => {
  const myBase = extractBaseProfile({
    ...DEFAULT_CONFIG,
    currentAge: 30,
    retireAge: 55,
    lifeExpectancy: 95,
    currentAssets: 220,
    monthlyIncome: 8.0,
    annualBonus: 32,
    monthlyExpensePre: 4.2,
    monthlyExpenseRetire: 5.5,
  });

  for (const archId of Object.keys(LIFE_ARCHETYPES)) {
    const life = createLifeFromArchetype(myBase, archId, `自訂-${archId}`);
    assert.equal(life.name, `自訂-${archId}`);
    assert.equal(life.config.currentAge, 30);
    assert.equal(life.config.retireAge, 55);
    assert.equal(life.config.lifeExpectancy, 95);
    assert.equal(life.config.currentAssets, 220);
    assert.equal(life.config.monthlyIncome, 8.0);
    assert.equal(life.config.annualBonus, 32);
    assert.equal(life.config.monthlyExpensePre, 4.2);
    assert.equal(life.config.monthlyExpenseRetire, 5.5);
    assert.ok(life.config.events.length >= 1);
  }

  const initialLives = createInitialLives(myBase);
  assert.equal(initialLives.length, 4);
  for (const lf of initialLives) {
    assert.equal(lf.config.currentAge, 30);
    assert.equal(lf.config.retireAge, 55);
    assert.equal(lf.config.lifeExpectancy, 95);
  }
});

test('asset depletion is accurately detected and no phantom returns accrue after zero', () => {
  const res = runSimulation({
    ...DEFAULT_CONFIG,
    currentAge: 60,
    retireAge: 60,
    lifeExpectancy: 70,
    currentAssets: 100,
    monthlyIncome: 0,
    annualBonus: 0,
    monthlyExpensePre: 0,
    monthlyExpenseRetire: 5, // 60 萬/年
    healthBoostEnabled: false,
    laborInsuranceMonthly: 0,
    laborPensionMonthly: 0,
    preRetireReturn: 0,
    postRetireReturn: 0,
    inflationRate: 0,
    volatility: 0,
    events: [],
    monteCarloRuns: 50,
  });

  assert.equal(res.deterministic[0].endAssetsNominal, 40);
  assert.equal(res.deterministic[1].endAssetsNominal, -20);
  assert.equal(res.deterministic[2].investGainNominal, 0);
  assert.equal(res.deterministic[2].endAssetsNominal, -80);
  assert.equal(res.summary.depletionAge, 61);
  assert.equal(res.summary.successRate, 0);
});

test('pensions activate at exact claim ages and respect haircut factor', () => {
  const res = runSimulation({
    ...DEFAULT_CONFIG,
    currentAge: 59,
    retireAge: 60,
    lifeExpectancy: 66,
    currentAssets: 1000,
    monthlyIncome: 0,
    annualBonus: 0,
    monthlyExpensePre: 0,
    monthlyExpenseRetire: 0,
    healthBoostEnabled: false,
    laborInsuranceAge: 65,
    laborInsuranceMonthly: 2.0,
    pensionHaircut: 0.7,
    laborPensionAge: 60,
    laborPensionMonthly: 1.0,
    preRetireReturn: 0,
    postRetireReturn: 0,
    inflationRate: 0,
    volatility: 0,
    events: [],
    monteCarloRuns: 50,
  });

  const byAge = Object.fromEntries(res.deterministic.map((r) => [r.age, r]));
  assert.equal(byAge[59].laborPension, 0);
  assert.equal(byAge[60].laborPension, 12);
  assert.equal(byAge[64].laborInsurance, 0);
  assert.ok(Math.abs(byAge[65].laborInsurance - 16.8) < 1e-9);
});

test('life events apply across startAge..endAge and respect enabled + inflationAdjusted flags', () => {
  const res = runSimulation({
    ...DEFAULT_CONFIG,
    currentAge: 40,
    retireAge: 60,
    lifeExpectancy: 45,
    currentAssets: 1000,
    monthlyIncome: 0,
    annualBonus: 0,
    monthlyExpensePre: 0,
    monthlyExpenseRetire: 0,
    healthBoostEnabled: false,
    laborInsuranceMonthly: 0,
    laborPensionMonthly: 0,
    preRetireReturn: 0,
    postRetireReturn: 0,
    inflationRate: 0.1,
    volatility: 0,
    events: [
      {
        id: 'fixed-mortgage',
        name: '固定房貸',
        category: 'housing',
        type: 'expense',
        amount: 30,
        startAge: 41,
        endAge: 42,
        inflationAdjusted: false,
        enabled: true,
      },
      {
        id: 'indexed-income',
        name: '通膨連動收入',
        category: 'career',
        type: 'income',
        amount: 50,
        startAge: 41,
        endAge: 41,
        inflationAdjusted: true,
        enabled: true,
      },
      {
        id: 'disabled-evt',
        name: '停用事件',
        category: 'other',
        type: 'expense',
        amount: 999,
        startAge: 40,
        endAge: 45,
        inflationAdjusted: false,
        enabled: false,
      },
    ],
    monteCarloRuns: 50,
  });

  const byAge = Object.fromEntries(res.deterministic.map((r) => [r.age, r]));
  assert.equal(byAge[40].eventExpense, 0);
  assert.equal(byAge[41].eventExpense, 30);
  assert.ok(Math.abs(byAge[41].eventIncome - 55) < 1e-9);
  assert.equal(byAge[42].eventExpense, 30);
  assert.equal(byAge[43].eventExpense, 0);
});

test('Monte Carlo percentiles are monotonically ordered and reproducible with seed', () => {
  const res1 = runSimulation({ ...DEFAULT_CONFIG, seed: 123, monteCarloRuns: 300 });
  const res2 = runSimulation({ ...DEFAULT_CONFIG, seed: 123, monteCarloRuns: 300 });

  assert.equal(res1.summary.successRate, res2.summary.successRate);
  assert.equal(res1.summary.finalP50Real, res2.summary.finalP50Real);
  assert.ok(res1.summary.successRate >= 0 && res1.summary.successRate <= 100);

  for (const pt of res1.percentiles) {
    assert.ok(pt.real.p10 <= pt.real.p25 + 1e-9);
    assert.ok(pt.real.p25 <= pt.real.p50 + 1e-9);
    assert.ok(pt.real.p50 <= pt.real.p75 + 1e-9);
    assert.ok(pt.real.p75 <= pt.real.p90 + 1e-9);
  }
});

test('stress tests degrade projected wealth as expected', () => {
  const base = runSimulation({ ...DEFAULT_CONFIG, monteCarloRuns: 300 });
  const crash = runSimulation({ ...DEFAULT_CONFIG, stressCrash: true, monteCarloRuns: 300 });
  const highInf = runSimulation({ ...DEFAULT_CONFIG, stressHighInflation: true, monteCarloRuns: 300 });
  const longevity = runSimulation({ ...DEFAULT_CONFIG, stressLongevity: true, monteCarloRuns: 300 });

  assert.ok(crash.summary.finalAssetsReal < base.summary.finalAssetsReal);
  assert.ok(highInf.summary.finalAssetsReal < base.summary.finalAssetsReal);
  assert.equal(longevity.config.lifeExpectancy, 100);
});

test('all preset scenarios and sensitivity analysis execute cleanly', () => {
  for (const preset of Object.values(PRESET_SCENARIOS)) {
    const sim = runSimulation(preset.config);
    assert.ok(sim.deterministic.length > 10);
    assert.ok(Number.isFinite(sim.summary.successRate));
  }
  const sens = runSensitivityAnalysis(DEFAULT_CONFIG);
  assert.ok(sens.levers.length >= 3);
  assert.equal(sens.stressMatrix.length, 4);
});

test('CSV export includes base salary and bonus columns and formats currency', () => {
  const sim = runSimulation({ ...DEFAULT_CONFIG, monteCarloRuns: 60 });
  const csv = exportLedgerCsv(sim, 'real');
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, sim.deterministic.length + 1);
  assert.ok(lines[0].includes('基本年薪'));
  assert.ok(lines[0].includes('年終分紅'));
  assert.equal(formatWan(12500), '1.25 億');
  assert.equal(formatWan(3420), '3,420 萬');
  assert.equal(formatWan(-42.5), '-42.5 萬');
});

test('salary peak and annual/lifetime expense summaries accurately track spikes and retirement spending', () => {
  const res = runSimulation({
    ...DEFAULT_CONFIG,
    currentAge: 30,
    retireAge: 40,
    lifeExpectancy: 45,
    monthlyIncome: 6.0,
    annualBonus: 12,
    incomeGrowthRate: 0.05,
    monthlyExpensePre: 4.0,     // 48 萬/年
    monthlyExpenseRetire: 5.0,  // 60 萬/年
    healthBoostEnabled: false,
    inflationRate: 0,
    volatility: 0,
    events: [
      {
        id: 'buy-house',
        name: '購屋頭期款',
        category: 'housing',
        type: 'expense',
        amount: 250,
        startAge: 34,
        endAge: 34,
        inflationAdjusted: false,
        enabled: true,
      },
    ],
    monteCarloRuns: 50,
  });

  assert.equal(res.summary.peakSalaryAge, 39);
  assert.ok(res.summary.peakBaseMonthlyNominal > 6.0);
  assert.equal(res.summary.currentYearExpenseNominal, 48);
  assert.equal(res.summary.firstRetireYearExpenseNominal, 60);
  assert.equal(res.summary.peakExpenseRealAge, 34);
  assert.equal(res.summary.peakExpenseReal, 298); // 48 + 250
  // 10 working years * 48 + 6 retired years * 60 + 250 = 480 + 360 + 250 = 1090
  assert.equal(res.summary.lifetimeExpenseReal, 1090);
});

