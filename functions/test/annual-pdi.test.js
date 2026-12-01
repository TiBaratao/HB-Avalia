const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildAnnualPdiSnapshot,
  buildAnnualPdiMonthlySnapshot,
  isAnnualPdiYearClosed,
  monthlyCycle,
} = require("../../src/lib/server/annual-pdi-core.js");

function fullYearCycles(year) {
  return Array.from({ length: 12 }, (_, index) => {
    const month = String(index + 1).padStart(2, "0");
    const lastDay = new Date(Date.UTC(year, index + 1, 0)).getUTCDate();
    return {
      id: `cycle-${month}`,
      name: `Ciclo ${month}`,
      startsAt: `${year}-${month}-01`,
      endsAt: `${year}-${month}-${String(lastDay).padStart(2, "0")}`,
    };
  });
}

function evaluation(id, cycleId, score, overrides = {}) {
  return {
    id,
    cycleId,
    evaluatedUserId: "employee-1",
    evaluatorId: "leader-1",
    type: "EMPLOYEE",
    status: "SUBMITTED",
    averageScore: score,
    submittedAt: new Date("2026-01-15T12:00:00.000Z"),
    ...overrides,
  };
}

test("includes all twelve civil months and gives each available month equal weight", () => {
  const cycles = fullYearCycles(2026);
  const evaluations = cycles.map((cycle, index) => evaluation(`eval-${index}`, cycle.id, 3.5));
  const result = buildAnnualPdiSnapshot({ year: 2026, employeeId: "employee-1", cycles, evaluations });
  assert.equal(result.months.length, 12);
  assert.equal(result.coverage, 12);
  assert.equal(result.average, 3.5);
  assert.ok(result.months.every((month) => month.average !== null));
});

test("leaves missing months visible and averages multiple evaluations within a month first", () => {
  const cycles = fullYearCycles(2026);
  const result = buildAnnualPdiSnapshot({
    year: 2026,
    employeeId: "employee-1",
    cycles,
    evaluations: [
      evaluation("jan-a", "cycle-01", 2),
      evaluation("jan-b", "cycle-01", 4),
      evaluation("mar", "cycle-03", 5),
    ],
  });
  assert.equal(result.months[0].average, 3);
  assert.equal(result.months[1].average, null);
  assert.equal(result.months[0].evaluationCount, 2);
  assert.equal(result.coverage, 2);
  assert.equal(result.average, 4);
});

test("treats zero as a score and excludes drafts, cancelled, incomplete, other types, and other people", () => {
  const cycles = fullYearCycles(2026);
  const result = buildAnnualPdiSnapshot({
    year: 2026,
    employeeId: "employee-1",
    cycles,
    evaluations: [
      evaluation("zero", "cycle-01", 0),
      evaluation("draft", "cycle-02", 4, { status: "DRAFT" }),
      evaluation("cancelled", "cycle-03", 4, { status: "CANCELLED" }),
      evaluation("leader-feedback", "cycle-04", 4, { type: "LEADER" }),
      evaluation("missing-date", "cycle-05", 4, { submittedAt: null }),
      evaluation("invalid-score", "cycle-06", 6),
      evaluation("other-person", "cycle-07", 4, { evaluatedUserId: "employee-2" }),
    ],
  });
  assert.equal(result.months[0].average, 0);
  assert.equal(result.coverage, 1);
  assert.equal(result.average, 0);
});

test("assigns by the cycle civil month across timezone boundaries and enforces complete monthly cycles", () => {
  const cycles = fullYearCycles(2026);
  const result = buildAnnualPdiSnapshot({
    year: 2026,
    employeeId: "employee-1",
    cycles,
    evaluations: [evaluation("edge", "cycle-01", 4, {
      submittedAt: "2025-12-31T23:30:00-03:00",
    })],
  });
  assert.equal(result.months[0].average, 4);
  assert.equal(result.months[11].average, null);
  assert.deepEqual(monthlyCycle({ startsAt: "2024-02-01", endsAt: "2024-02-29" }), { year: 2024, month: 2 });
  assert.equal(monthlyCycle({ startsAt: "2025-02-01", endsAt: "2025-02-28" }).month, 2);
  assert.equal(monthlyCycle({ startsAt: "2026-01-01", endsAt: "2026-02-28" }), null);
  assert.equal(monthlyCycle({ startsAt: "2026-01-02", endsAt: "2026-01-31" }), null);
  assert.equal(monthlyCycle({ startsAt: "2026-01-01", endsAt: "2026-01-30" }), null);
  assert.equal(monthlyCycle({ startsAt: "2026-02-30", endsAt: "2026-02-28" }), null);
});

test("does not round monthly or annual aggregates before presentation", () => {
  const cycles = fullYearCycles(2026);
  const result = buildAnnualPdiSnapshot({
    year: 2026,
    employeeId: "employee-1",
    cycles,
    evaluations: [
      evaluation("one", "cycle-01", 1),
      evaluation("two", "cycle-01", 2),
      evaluation("three", "cycle-01", 2),
      evaluation("four", "cycle-02", 4),
    ],
  });
  assert.ok(Math.abs(result.months[0].average - (5 / 3)) < 1e-12);
  assert.ok(Math.abs(result.average - (17 / 6)) < 1e-12);
});

test("returns zero coverage and no annual score when no eligible monthly results exist", () => {
  const result = buildAnnualPdiSnapshot({
    year: 2026,
    employeeId: "employee-1",
    cycles: fullYearCycles(2026),
    evaluations: [],
  });
  assert.equal(result.coverage, 0);
  assert.equal(result.average, null);
  assert.equal(result.months.length, 12);
  assert.ok(result.months.every((month) => month.average === null));
});

test("opens annual submission only after the civil year ends in Sao Paulo", () => {
  const beforeYearEnd = new Date("2026-12-31T23:59:59-03:00");
  const newYearInSaoPaulo = new Date("2027-01-01T00:00:00-03:00");
  assert.equal(isAnnualPdiYearClosed(2026, beforeYearEnd), false);
  assert.equal(isAnnualPdiYearClosed(2026, newYearInSaoPaulo), true);
  assert.equal(isAnnualPdiYearClosed(2027, newYearInSaoPaulo), false);
});

test("calculates the annual PDI average from completed monthly PDI scores with equal month weight", () => {
  const result = buildAnnualPdiMonthlySnapshot({
    year: 2026,
    employeeId: "employee-1",
    records: [
      { id: "jan", employeeId: "employee-1", year: 2026, month: 1, result: { finalScore: 0 } },
      { id: "mar", employeeId: "employee-1", year: 2026, month: 3, result: { finalScore: 80 } },
      { id: "wrong-year", employeeId: "employee-1", year: 2025, month: 4, result: { finalScore: 100 } },
      { id: "wrong-person", employeeId: "employee-2", year: 2026, month: 5, result: { finalScore: 100 } },
    ],
  });
  assert.equal(result.months.length, 12);
  assert.equal(result.months[0].average, 0);
  assert.equal(result.months[1].average, null);
  assert.equal(result.average, 40);
  assert.equal(result.coverage, 2);
  assert.equal(result.scoreScale, "PDI_POINTS");
});
