import "server-only";

import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { validateEvaluationAnswers } from "../../../functions/domain.js";
import { InvitationApiError } from "./invitation-errors.js";
import {
  getOrganizationMemberAccess,
  isOperationalStore,
  ORGANIZATION_ID,
  type OrganizationMemberAccess,
} from "./organization-access-core.js";

const STORE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function deny(message = "Somente administradores ativos das lojas podem realizar avaliações organizacionais."): never {
  throw new InvitationApiError(message, 403);
}

function invalid(message: string): never {
  throw new InvitationApiError(message, 400);
}

function timestampMillis(value: unknown) {
  if (value && typeof value === "object" && "toMillis" in value
    && typeof value.toMillis === "function") {
    return value.toMillis();
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" || typeof value === "number") return new Date(value).getTime();
  return NaN;
}

function cycleIsAvailable(cycle: FirebaseFirestore.DocumentData | undefined, now: number) {
  if (!cycle || cycle.status !== "OPEN") return false;
  const startsAt = timestampMillis(cycle.startsAtAt);
  const endsAt = timestampMillis(cycle.endsAtAt);
  return (!Number.isFinite(startsAt) || startsAt <= now)
    && (!Number.isFinite(endsAt) || endsAt >= now);
}

async function getAuthorizedAdmin(db: Firestore, uid: string): Promise<OrganizationMemberAccess> {
  const access = await getOrganizationMemberAccess(db, uid);
  if (access.role !== "ADMIN") deny();
  return access;
}

export async function readOrganizationEvaluationTargets(db: Firestore, uid: string) {
  const access = await getAuthorizedAdmin(db, uid);
  const now = Date.now();
  const stores = await Promise.all(access.stores.map(async (store) => {
    const company = store.ref;
    const [memberSnapshot, teamSnapshot, cycleSnapshot, criterionSnapshot] = await Promise.all([
      company.collection("members").get(),
      company.collection("teams").get(),
      company.collection("cycles").get(),
      company.collection("criteria").get(),
    ]);
    const currentCycle = cycleSnapshot.docs.find((cycle) => cycleIsAvailable(cycle.data(), now));
    const criteria = criterionSnapshot.docs
      .filter((criterion) => criterion.get("active") === true
        && (criterion.get("evaluationType") === "EMPLOYEE" || criterion.get("evaluationType") === "LEADER"))
      .sort((first, second) => {
        const positionDifference = Number(first.get("position") ?? 0) - Number(second.get("position") ?? 0);
        return positionDifference || first.id.localeCompare(second.id);
      });
    const criteriaByType = {
      EMPLOYEE: criteria.filter((criterion) => criterion.get("evaluationType") === "EMPLOYEE")
        .map((criterion) => ({ id: criterion.id, name: String(criterion.get("name") ?? ""), position: Number(criterion.get("position") ?? 0) })),
      LEADER: criteria.filter((criterion) => criterion.get("evaluationType") === "LEADER")
        .map((criterion) => ({ id: criterion.id, name: String(criterion.get("name") ?? ""), position: Number(criterion.get("position") ?? 0) })),
    };
    const evaluationSnapshot = await company.collection("evaluations")
      .where("evaluatorId", "==", uid)
      .get();
    const evaluations = currentCycle
      ? evaluationSnapshot.docs.filter((evaluation) => evaluation.get("cycleId") === currentCycle.id)
      : [];
    const teamNames = new Map(teamSnapshot.docs.map((team) => [team.id, String(team.get("name") ?? "")]));

    return {
      storeId: store.storeId,
      name: store.name,
      cycle: currentCycle ? { id: currentCycle.id, name: String(currentCycle.get("name") ?? "") } : null,
      criteria: criteriaByType,
      members: memberSnapshot.docs
        .filter((member) => member.get("status") === "ACTIVE"
          && (member.get("role") === "EMPLOYEE" || member.get("role") === "LEADER"))
        .map((member) => {
          const role = member.get("role") as "EMPLOYEE" | "LEADER";
          const type = role === "LEADER" ? "LEADER" : "EMPLOYEE";
          const matching = evaluations.filter((evaluation) =>
            evaluation.get("evaluatedUserId") === member.id && evaluation.get("type") === type);
          const evaluation = matching.find((item) => item.get("status") === "SUBMITTED") ?? matching[0];
          const teamIds = Array.isArray(member.get("teamIds"))
            ? member.get("teamIds").filter((teamId: unknown): teamId is string => typeof teamId === "string")
            : [];
          return {
            uid: member.id,
            name: String(member.get("name") ?? ""),
            role,
            teamNames: teamIds.map((teamId: string) => teamNames.get(teamId)).filter(Boolean),
            evaluation: evaluation ? {
              id: evaluation.id,
              status: evaluation.get("status") === "SUBMITTED" ? "SUBMITTED" as const : "DRAFT" as const,
              averageScore: typeof evaluation.get("averageScore") === "number" ? evaluation.get("averageScore") as number : null,
              comment: String(evaluation.get("comment") ?? ""),
            } : null,
          };
        })
        .sort((first, second) => first.name.localeCompare(second.name, "pt-BR")),
    };
  }));
  return { stores };
}

function requireString(value: unknown, label: string, maxLength = 150) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || value.includes("/")) {
    invalid(`${label} inválido.`);
  }
  return value.trim();
}

function normalizeDraftAnswers(criteria: Array<{ id: string }>, value: unknown) {
  if (!Array.isArray(value) || value.length > criteria.length) invalid("As respostas do rascunho são inválidas.");
  const allowedIds = new Set(criteria.map((criterion) => criterion.id));
  const seenIds = new Set<string>();
  return (value as unknown[]).map((entry): { criterionId: string; score: number } => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) invalid("A avaliação contém uma resposta inválida.");
    const answer = entry as Record<string, unknown>;
    const criterionId = requireString(answer.criterionId, "Critério");
    if (!allowedIds.has(criterionId)) invalid("A avaliação contém um critério inválido ou inativo.");
    if (seenIds.has(criterionId)) invalid("Cada critério deve ser respondido uma única vez.");
    if (typeof answer.score !== "number" || !Number.isInteger(answer.score) || answer.score < 1 || answer.score > 5) {
      invalid("As notas devem ser números inteiros de 1 a 5.");
    }
    seenIds.add(criterionId);
    return { criterionId, score: answer.score as number };
  });
}

function expectedType(role: unknown) {
  return role === "LEADER" ? "LEADER" : role === "EMPLOYEE" ? "EMPLOYEE" : null;
}

function evaluationId(companyId: string, cycleId: string, evaluatorId: string, targetUid: string, type: string) {
  return `eval_${companyId}~${cycleId}~${evaluatorId}~${targetUid}~${type}`;
}

export async function loadOrganizationAdminDraftAnswers(
  db: Firestore,
  uid: string,
  payload: Record<string, unknown>,
) {
  const storeId = requireString(payload.storeId, "Loja", 64);
  const targetEvaluationId = requireString(payload.evaluationId, "Rascunho", 300);
  const access = await getAuthorizedAdmin(db, uid);
  const store = access.stores.find((item) => item.storeId === storeId);
  if (!store) deny();
  const evaluationRef = store.ref.collection("evaluations").doc(targetEvaluationId);
  const evaluationSnapshot = await evaluationRef.get();
  const evaluation = evaluationSnapshot.data();
  if (!evaluationSnapshot.exists || evaluation?.evaluatorId !== uid || evaluation.status !== "DRAFT") {
    throw new InvitationApiError("Este rascunho não está mais disponível.", 412);
  }
  const [targetSnapshot, cycleSnapshot, criteriaSnapshot] = await Promise.all([
    store.ref.collection("members").doc(String(evaluation.evaluatedUserId ?? "")).get(),
    store.ref.collection("cycles").doc(String(evaluation.cycleId ?? "")).get(),
    store.ref.collection("criteria").where("evaluationType", "==", evaluation.type).get(),
  ]);
  if (!targetSnapshot.exists || targetSnapshot.get("status") !== "ACTIVE"
    || expectedType(targetSnapshot.get("role")) !== evaluation.type
    || !cycleSnapshot.exists || !cycleIsAvailable(cycleSnapshot.data(), Date.now())) {
    throw new InvitationApiError("Este rascunho não está mais disponível para avaliação.", 412);
  }
  const activeCriterionIds = new Set(criteriaSnapshot.docs
    .filter((criterion) => criterion.get("active") === true)
    .map((criterion) => criterion.id));
  const answerSnapshot = await evaluationRef.collection("answers").get();
  return {
    answers: answerSnapshot.docs.flatMap((answer) => {
      const score = answer.get("score");
      if (!activeCriterionIds.has(answer.id) || !Number.isInteger(score) || score < 1 || score > 5) return [];
      return [{ criterionId: answer.id, score }];
    }),
  };
}

export async function saveOrganizationAdminEvaluation(
  db: Firestore,
  uid: string,
  payload: Record<string, unknown>,
) {
  const action = payload.action;
  if (action !== "saveDraft" && action !== "submit") invalid("Ação de avaliação inválida.");
  const storeId = requireString(payload.storeId, "Loja", 64);
  if (!STORE_ID_PATTERN.test(storeId)) invalid("Loja inválida.");
  const cycleId = requireString(payload.cycleId, "Ciclo");
  const targetUid = requireString(payload.targetUid, "Colaborador", 128);
  const type = payload.type;
  if (type !== "EMPLOYEE" && type !== "LEADER") invalid("Tipo de avaliação inválido.");
  const comment = typeof payload.comment === "string" ? payload.comment.trim() : "";
  if (comment.length > 2000) invalid("O comentário pode ter até 2.000 caracteres.");
  const requestedEvaluationId = payload.evaluationId == null
    ? null
    : requireString(payload.evaluationId, "Rascunho", 300);
  const inputAnswers = payload.answers;

  const access = await getAuthorizedAdmin(db, uid);
  const targetStore = access.stores.find((store) => store.storeId === storeId);
  if (!targetStore) deny();
  const orgRef = db.collection("organizations").doc(ORGANIZATION_ID);
  const profileRef = db.collection("userProfiles").doc(uid);
  const targetMemberRef = targetStore.ref.collection("members").doc(targetUid);
  const cycleRef = targetStore.ref.collection("cycles").doc(cycleId);
  const criteriaQuery = targetStore.ref.collection("criteria").where("evaluationType", "==", type);
  const duplicatesQuery = targetStore.ref.collection("evaluations")
    .where("cycleId", "==", cycleId)
    .where("evaluatorId", "==", uid)
    .where("evaluatedUserId", "==", targetUid)
    .where("type", "==", type);
  const canonicalId = evaluationId(targetStore.companyId, cycleId, uid, targetUid, type);
  const canonicalRef = targetStore.ref.collection("evaluations").doc(canonicalId);

  return db.runTransaction(async (transaction) => {
    const sourceMemberRef = access.sourceStore.ref.collection("members").doc(uid);
    const [organizationSnapshot, sourceStoreSnapshot, targetStoreSnapshot, profileSnapshot,
      sourceCompanySnapshot, targetCompanySnapshot, sourceMemberSnapshot, targetMemberSnapshot,
      cycleSnapshot, criteriaSnapshot, duplicateSnapshot] = await Promise.all([
      transaction.get(orgRef),
      transaction.get(orgRef.collection("stores").doc(access.sourceStore.storeId)),
      transaction.get(orgRef.collection("stores").doc(targetStore.storeId)),
      transaction.get(profileRef),
      transaction.get(access.sourceStore.ref),
      transaction.get(targetStore.ref),
      transaction.get(sourceMemberRef),
      transaction.get(targetMemberRef),
      transaction.get(cycleRef),
      transaction.get(criteriaQuery),
      transaction.get(duplicatesQuery),
    ]);

    if (!organizationSnapshot.exists || organizationSnapshot.get("status") !== "ACTIVE"
      || !isOperationalStore(sourceStoreSnapshot.data() ?? {}, access.sourceStore.storeId)
      || !isOperationalStore(targetStoreSnapshot.data() ?? {}, targetStore.storeId)
      || sourceStoreSnapshot.get("companyId") !== access.sourceStore.companyId
      || targetStoreSnapshot.get("companyId") !== targetStore.companyId
      || profileSnapshot.get("companyId") !== access.sourceStore.companyId
      || !sourceCompanySnapshot.exists
      || sourceCompanySnapshot.get("organizationId") !== ORGANIZATION_ID
      || sourceCompanySnapshot.get("storeId") !== access.sourceStore.storeId
      || !targetCompanySnapshot.exists
      || targetCompanySnapshot.get("organizationId") !== ORGANIZATION_ID
      || targetCompanySnapshot.get("storeId") !== targetStore.storeId
      || !sourceMemberSnapshot.exists
      || sourceMemberSnapshot.get("status") !== "ACTIVE"
      || sourceMemberSnapshot.get("role") !== "ADMIN") {
      deny();
    }

    if (!targetMemberSnapshot.exists || targetMemberSnapshot.get("status") !== "ACTIVE"
      || expectedType(targetMemberSnapshot.get("role")) !== type) {
      throw new InvitationApiError("A pessoa selecionada não é um líder ou colaborador ativo desta loja.", 412);
    }
    if (!cycleSnapshot.exists || !cycleIsAvailable(cycleSnapshot.data(), Date.now())) {
      throw new InvitationApiError("A loja selecionada não possui um ciclo aberto para avaliações neste momento.", 412);
    }
    const activeCriteria = criteriaSnapshot.docs
      .filter((criterion) => criterion.get("active") === true)
      .map((criterion) => ({ id: criterion.id }));
    if (!activeCriteria.length) throw new InvitationApiError("Não há critérios ativos para este tipo de avaliação.", 412);

    const matching = duplicateSnapshot.docs;
    const submitted = matching.find((snapshot) => snapshot.get("status") === "SUBMITTED");
    if (submitted) throw new InvitationApiError("Você já enviou esta avaliação neste ciclo.", 409);
    const drafts = matching.filter((snapshot) => snapshot.get("status") === "DRAFT");
    if (drafts.length > 1) throw new InvitationApiError("Há mais de um rascunho para esta avaliação. Peça à administração para revisar os dados.", 412);
    if (requestedEvaluationId && (drafts.length !== 1 || drafts[0].id !== requestedEvaluationId)) {
      throw new InvitationApiError("Este rascunho não corresponde à avaliação aberta.", 412);
    }

    const existing = drafts[0];
    const evaluationRef = existing?.ref ?? canonicalRef;
    const rawAnswers = normalizeDraftAnswers(activeCriteria, inputAnswers);
    let averageScore: number | undefined;
    let answers = rawAnswers;
    if (action === "submit") {
      try {
        const normalized = validateEvaluationAnswers(activeCriteria, inputAnswers);
        answers = normalized.answers;
        averageScore = normalized.averageScore;
      } catch (error) {
        throw new InvitationApiError(error instanceof Error ? error.message : "Responda todos os critérios antes de enviar.", 400);
      }
    }

    const answersRef = evaluationRef.collection("answers");
    const previousAnswers = existing ? await transaction.get(answersRef) : null;
    const activeIds = new Set(answers.map((answer) => answer.criterionId));
    transaction.set(evaluationRef, {
      cycleId,
      evaluatorId: uid,
      evaluatorName: access.name,
      evaluatorRole: "ADMIN",
      evaluatorStoreId: access.sourceStore.storeId,
      evaluatorStoreName: access.sourceStore.name,
      evaluatedUserId: targetUid,
      type,
      status: action === "submit" ? "SUBMITTED" : "DRAFT",
      comment,
      ...(action === "submit" ? {
        averageScore,
        submittedAt: FieldValue.serverTimestamp(),
      } : {}),
      createdAt: existing?.get("createdAt") ?? FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: false });
    answers.forEach((answer) => transaction.set(answersRef.doc(answer.criterionId), answer));
    previousAnswers?.docs.forEach((answer) => {
      if (!activeIds.has(answer.id)) transaction.delete(answer.ref);
    });
    return {
      evaluationId: evaluationRef.id,
      ...(averageScore === undefined ? {} : { averageScore }),
    };
  });
}
