function parseCivilDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { year, month, day };
}

function monthlyCycle(cycle) {
  const start = parseCivilDate(cycle?.startsAt);
  const end = parseCivilDate(cycle?.endsAt);
  if (!start || !end || start.year !== end.year || start.month !== end.month) return null;
  const finalDay = new Date(Date.UTC(end.year, end.month, 0)).getUTCDate();
  if (start.day !== 1 || end.day !== finalDay) return null;
  return { year: start.year, month: start.month };
}

function timestampIso(value) {
  if (value && typeof value.toDate === "function") {
    const date = value.toDate();
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  return null;
}

function isAnnualPdiYearClosed(year, now = new Date()) {
  if (!Number.isInteger(year) || year < 1 || year > 9999
    || !(now instanceof Date) || !Number.isFinite(now.getTime())) return false;
  const currentYear = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
  }).format(now));
  return year < currentYear;
}

function buildAnnualPdiSnapshot({ year, employeeId, evaluations, cycles }) {
  if (!Number.isInteger(year) || year < 1 || year > 9999) throw new Error("Ano inválido.");
  const cyclesById = new Map(cycles.map((cycle) => [cycle.id, cycle]));
  const months = Array.from({ length: 12 }, (_, index) => ({
    month: index + 1,
    average: null,
    evaluationCount: 0,
    evaluations: [],
  }));

  for (const evaluation of evaluations) {
    if (evaluation?.evaluatedUserId !== employeeId
      || evaluation.type !== "EMPLOYEE"
      || evaluation.status !== "SUBMITTED"
      || typeof evaluation.averageScore !== "number"
      || !Number.isFinite(evaluation.averageScore)
      || evaluation.averageScore < 0 || evaluation.averageScore > 5) continue;
    const submittedAt = timestampIso(evaluation.submittedAt);
    if (!submittedAt) continue;
    const cycle = cyclesById.get(evaluation.cycleId);
    const period = monthlyCycle(cycle);
    if (!period || period.year !== year) continue;
    const month = months[period.month - 1];
    month.evaluations.push({
      evaluationId: evaluation.id,
      cycleId: evaluation.cycleId,
      cycleName: typeof cycle.name === "string" ? cycle.name : "Ciclo mensal",
      evaluatorId: evaluation.evaluatorId,
      score: evaluation.averageScore,
      submittedAt,
    });
  }

  for (const month of months) {
    month.evaluations.sort((first, second) => first.evaluationId.localeCompare(second.evaluationId));
    month.evaluationCount = month.evaluations.length;
    if (month.evaluationCount > 0) {
      month.average = month.evaluations.reduce((total, evaluation) => total + evaluation.score, 0)
        / month.evaluationCount;
    }
  }
  const availableMonths = months.filter((month) => month.average !== null);
  const average = availableMonths.length
    ? availableMonths.reduce((total, month) => total + month.average, 0) / availableMonths.length
    : null;
  return {
    year,
    employeeId,
    months,
    average,
    coverage: availableMonths.length,
    totalMonths: 12,
  };
}

function buildAnnualPdiMonthlySnapshot({ year, employeeId, records }) {
  if (!Number.isInteger(year) || year < 1 || year > 9999) throw new Error("Ano inválido.");
  const months = Array.from({ length: 12 }, (_, index) => ({
    month: index + 1,
    average: null,
    evaluationCount: 0,
    evaluations: [],
    monthlyPdi: null,
  }));
  for (const record of records) {
    if (record?.employeeId !== employeeId || record.year !== year
      || !Number.isInteger(record.month) || record.month < 1 || record.month > 12
      || typeof record.result?.finalScore !== "number" || !Number.isFinite(record.result.finalScore)) continue;
    const month = months[record.month - 1];
    month.average = record.result.finalScore;
    month.evaluationCount = 1;
    month.monthlyPdi = {
      id: record.id,
      employeeId: record.employeeId,
      employeeName: record.employeeName,
      leaderId: record.leaderId,
      leaderName: record.leaderName,
      companyId: record.companyId,
      year: record.year,
      month: record.month,
      indicators: record.indicators,
      competencies: record.competencies,
      result: record.result,
      revision: record.revision,
      submittedAt: timestampIso(record.submittedAt),
    };
  }
  const availableMonths = months.filter((month) => month.average !== null);
  return {
    year,
    employeeId,
    scoreScale: "PDI_POINTS",
    months,
    average: availableMonths.length
      ? availableMonths.reduce((total, month) => total + month.average, 0) / availableMonths.length
      : null,
    coverage: availableMonths.length,
    totalMonths: 12,
  };
}

module.exports = { buildAnnualPdiSnapshot, buildAnnualPdiMonthlySnapshot, isAnnualPdiYearClosed, monthlyCycle, parseCivilDate };
