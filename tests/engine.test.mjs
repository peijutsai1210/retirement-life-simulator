import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  PRESET_SCENARIOS,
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

test('asset depletion is accurately detected and no phantom returns accrue after zero', () => {
  const res = runSimulation({
    ...DEFAULT_CONFIG,
    currentAge: 60,
    retireAge: 60,
    lifeExpectancy: 70,
    currentAssets: 100,
    monthlyIncome: 0,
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

  // Year 0 (age 60): 100 - 60 = 40
  // Year 1 (age 61): 40 - 60 = -20 -> depleted at age 61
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
    monthlyExpensePre: 0,
    monthlyExpenseRetire: 0,
    healthBoostEnabled: false,
    laborInsuranceMonthly: 0,
    laborPensionMonthly: 0,
    preRetireReturn: 0,
    postRetireReturn: 0,
    inflationRate: 0.1, // 10% for easy verification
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
  assert.ok(Math.abs(byAge[41].eventIncome - 55) < 1e-9); // 50 * 1.1^1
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

test('CSV export and currency formatting work properly', () => {
  const sim = runSimulation({ ...DEFAULT_CONFIG, monteCarloRuns: 60 });
  const csv = exportLedgerCsv(sim, 'real');
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, sim.deterministic.length + 1);
  assert.equal(formatWan(12500), '1.25 億');
  assert.equal(formatWan(3420), '3,420 萬');
  assert.equal(formatWan(-42.5), '-42.5 萬');
});
