export interface AnnualPdiEvaluationInput {
  id: string;
  cycleId: string;
  evaluatedUserId: string;
  evaluatorId: string;
  type: string;
  status: string;
  averageScore: number;
  submittedAt: unknown;
}

export interface AnnualPdiCycleInput {
  id: string;
  name?: string;
  startsAt?: string;
  endsAt?: string;
}

export interface AnnualPdiMonth {
  month: number;
  average: number | null;
  evaluationCount: number;
  evaluations: Array<{
    evaluationId: string;
    cycleId: string;
    cycleName: string;
    evaluatorId: string;
    score: number;
    submittedAt: string;
  }>;
  monthlyPdi?: AnnualPdiMonthlyRecordInput | null;
}

export interface AnnualPdiSnapshot {
  year: number;
  employeeId: string;
  months: AnnualPdiMonth[];
  average: number | null;
  coverage: number;
  totalMonths: 12;
  scoreScale?: "FIVE" | "PDI_POINTS";
}

export interface AnnualPdiMonthlyRecordInput {
  employeeId: string;
  year: number;
  month: number;
  result: { finalScore: number };
  [key: string]: unknown;
}

export function buildAnnualPdiMonthlySnapshot(input: {
  year: number;
  employeeId: string;
  records: AnnualPdiMonthlyRecordInput[];
}): AnnualPdiSnapshot;

export function parseCivilDate(value: unknown): { year: number; month: number; day: number } | null;
export function isAnnualPdiYearClosed(year: number, now?: Date): boolean;
export function monthlyCycle(cycle: AnnualPdiCycleInput | undefined): { year: number; month: number } | null;
export function buildAnnualPdiSnapshot(input: {
  year: number;
  employeeId: string;
  evaluations: AnnualPdiEvaluationInput[];
  cycles: AnnualPdiCycleInput[];
}): AnnualPdiSnapshot;
