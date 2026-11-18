export function validateEvaluationAnswers(
  criteria: Array<{ id: string }>,
  answers: unknown,
): {
  answers: Array<{ criterionId: string; score: number }>;
  averageScore: number;
};
