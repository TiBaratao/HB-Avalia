import "server-only";

import { FieldValue, type Firestore } from "firebase-admin/firestore";
import {
  calculatePromotionEvaluationResult,
  type PromotionCompetencyInput,
  type PromotionIndicatorInput,
} from "../../../functions/promotion-scoring.js";
import { InvitationApiError } from "./invitation-errors.js";

const COMPANY_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

function invalid(message: string): never { throw new InvitationApiError(message, 400); }
function deny(message = "Acesso não autorizado."): never { throw new InvitationApiError(message, 403); }
function validUid(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && !value.includes("/");
}
function currentYearMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "numeric",
  }).formatToParts(now);
  return {
    year: Number(parts.find((part) => part.type === "year")?.value),
    month: Number(parts.find((part) => part.type === "month")?.value),
  };
}
function teamIds(member: FirebaseFirestore.DocumentData | undefined): string[] {
  return Array.isArray(member?.teamIds)
    ? member.teamIds.filter((teamId: unknown): teamId is string => typeof teamId === "string")
    : [];
}
function readScoringInputs(payload: Record<string, unknown>) {
  if (!Array.isArray(payload.indicators) || !Array.isArray(payload.competencies)) {
    invalid("Preencha todos os indicadores e competências do PDI mensal.");
  }
  return {
    indicators: payload.indicators.map((item): PromotionIndicatorInput => {
      if (!item || typeof item !== "object" || typeof (item as Record<string, unknown>).id !== "string"
        || typeof (item as Record<string, unknown>).percentage !== "number") invalid("Os indicadores informados são inválidos.");
      return { id: (item as PromotionIndicatorInput).id, percentage: (item as PromotionIndicatorInput).percentage };
    }),
    competencies: payload.competencies.map((item): PromotionCompetencyInput => {
      if (!item || typeof item !== "object" || typeof (item as Record<string, unknown>).id !== "string"
        || typeof (item as Record<string, unknown>).score !== "number") invalid("As competências informadas são inválidas.");
      return { id: (item as PromotionCompetencyInput).id, score: (item as PromotionCompetencyInput).score };
    }),
  };
}

export async function saveMonthlyPdi(db: Firestore, uid: string, payload: Record<string, unknown>) {
  const { employeeId } = payload;
  if (!validUid(employeeId)) invalid("Colaborador inválido.");
  const { year, month } = currentYearMonth();

  const profileRef = db.collection("userProfiles").doc(uid);
  const profile = await profileRef.get();
  const companyId = profile.get("companyId");
  if (!profile.exists || typeof companyId !== "string" || !COMPANY_ID_PATTERN.test(companyId)) deny();
  const companyRef = db.collection("companies").doc(companyId);
  const leaderRef = companyRef.collection("members").doc(uid);
  const employeeRef = companyRef.collection("members").doc(employeeId);
  const [company, leader] = await Promise.all([companyRef.get(), leaderRef.get()]);
  if (!company.exists || !leader.exists || leader.get("role") !== "LEADER" || leader.get("status") !== "ACTIVE") deny();

  const { indicators, competencies } = readScoringInputs(payload);
  let result;
  try {
    result = calculatePromotionEvaluationResult(indicators, competencies);
  } catch (error) {
    invalid(error instanceof Error ? error.message : "As notas do PDI mensal são inválidas.");
  }

  const monthKey = String(month).padStart(2, "0");
  const recordId = `${employeeId}_${year}_${monthKey}`;
  const recordRef = companyRef.collection("monthlyPdi").doc(recordId);
  return db.runTransaction(async (transaction) => {
    const [currentProfile, currentCompany, currentLeader, employee, current] = await Promise.all([
      transaction.get(profileRef), transaction.get(companyRef), transaction.get(leaderRef),
      transaction.get(employeeRef), transaction.get(recordRef),
    ]);
    const leaderTeams = teamIds(currentLeader.data());
    if (!currentProfile.exists || currentProfile.get("companyId") !== companyId
      || !currentCompany.exists || !currentLeader.exists || currentLeader.get("role") !== "LEADER"
      || currentLeader.get("status") !== "ACTIVE" || !employee.exists
      || employee.get("role") !== "EMPLOYEE" || employee.get("status") !== "ACTIVE"
      || !teamIds(employee.data()).some((teamId) => leaderTeams.includes(teamId))) {
      deny("Você só pode preencher o PDI mensal de colaboradores ativos das suas equipes atuais.");
    }
    const revision = current.exists ? Number(current.get("revisionCount") ?? current.get("revision") ?? 1) + 1 : 1;
    if (current.exists) {
      if (current.get("employeeId") !== employeeId || current.get("year") !== year || current.get("month") !== month
        || current.get("companyId") !== companyId) {
        throw new InvitationApiError("Este registro mensal não pode ser atualizado por esta liderança.", 409);
      }
      const oldSnapshot = current.data() ?? {};
      const revisionId = String(revision - 1).padStart(6, "0");
      transaction.create(recordRef.collection("revisions").doc(revisionId), {
        ...oldSnapshot,
        revision: revision - 1,
        preservedAt: FieldValue.serverTimestamp(),
      });
    }
    const timestamp = FieldValue.serverTimestamp();
    transaction.set(recordRef, {
      employeeId,
      employeeName: String(employee.get("name") ?? "Colaborador"),
      leaderId: uid,
      leaderName: String(currentLeader.get("name") ?? "Liderança"),
      companyId,
      year,
      month,
      indicators: result.indicators,
      competencies: result.competencies,
      result,
      revision,
      revisionCount: revision,
      submittedAt: timestamp,
      createdAt: current.exists ? current.get("createdAt") : timestamp,
      updatedAt: timestamp,
    });
    return { recordId, revision, score: result.finalScore };
  });
}
