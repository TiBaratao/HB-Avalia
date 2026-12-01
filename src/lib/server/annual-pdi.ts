import "server-only";

import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { InvitationApiError } from "./invitation-errors.js";
import {
  buildAnnualPdiMonthlySnapshot,
  isAnnualPdiYearClosed,
  type AnnualPdiMonthlyRecordInput,
} from "./annual-pdi-core.js";

const COMPANY_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

function invalid(message: string): never {
  throw new InvitationApiError(message, 400);
}

function deny(message = "Acesso não autorizado."): never {
  throw new InvitationApiError(message, 403);
}

function parseYear(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}$/.test(value)) invalid("Informe um ano válido.");
  const year = Number(value);
  if (year < 1 || year > 9999) invalid("Informe um ano válido.");
  return year;
}

function validUid(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && !value.includes("/");
}

function currentTeamIds(member: FirebaseFirestore.DocumentData | undefined): string[] {
  return Array.isArray(member?.teamIds)
    ? member.teamIds.filter((teamId: unknown): teamId is string => typeof teamId === "string")
    : [];
}

async function readActorAccess(db: Firestore, uid: string) {
  const profile = await db.collection("userProfiles").doc(uid).get();
  const companyId = profile.get("companyId");
  if (!profile.exists || typeof companyId !== "string" || !COMPANY_ID_PATTERN.test(companyId)) deny();
  const companyRef = db.collection("companies").doc(companyId);
  const [company, member] = await Promise.all([
    companyRef.get(),
    companyRef.collection("members").doc(uid).get(),
  ]);
  const role = member.get("role");
  if (!company.exists || !member.exists || member.get("status") !== "ACTIVE"
    || (role !== "ADMIN" && role !== "LEADER")) deny();
  const store = await readCompanyStore(db, companyId, company);
  return { companyId, company, companyRef, member, role, store };
}

async function readCompanyStore(db: Firestore, companyId: string, company: FirebaseFirestore.DocumentSnapshot) {
  const organizationId = company.get("organizationId");
  const storeId = company.get("storeId");
  if (organizationId == null && storeId == null) {
    return { storeId: null, storeName: String(company.get("name") ?? "Loja") };
  }
  if (typeof organizationId !== "string" || !COMPANY_ID_PATTERN.test(organizationId)
    || typeof storeId !== "string" || !COMPANY_ID_PATTERN.test(storeId)) {
    deny("O vínculo organizacional desta loja está inconsistente.");
  }
  const store = await db.collection("organizations").doc(organizationId).collection("stores").doc(storeId).get();
  if (!store.exists || store.get("organizationId") !== organizationId || store.get("storeId") !== storeId
    || store.get("companyId") !== companyId || store.get("status") !== "ACTIVE"
    || store.get("companyMappingStatus") !== "CONFIRMED") {
    deny("O vínculo operacional desta loja não está confirmado.");
  }
  return { storeId, storeName: String(store.get("name") ?? company.get("name") ?? "Loja") };
}

function closureData(snapshot: FirebaseFirestore.DocumentSnapshot) {
  if (!snapshot.exists) return null;
  const data = snapshot.data() ?? {};
  const toIso = (value: unknown) => {
    if (value && typeof value === "object" && "toDate" in value
      && typeof value.toDate === "function") {
      const date = value.toDate() as Date;
      return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    }
    return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null;
  };
  return {
    id: snapshot.id,
    ...data,
    submittedAt: toIso(data.submittedAt),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
  };
}

export async function readAnnualPdiClosures(db: Firestore, uid: string, yearValue: unknown) {
  const year = parseYear(yearValue);
  const access = await readActorAccess(db, uid);
  const closures = access.companyRef.collection("annualPdiClosures");

  if (access.role === "ADMIN") {
    const result = await closures.where("year", "==", year).get();
    return { role: "ADMIN" as const, year, closures: result.docs.map(closureData) };
  }

  const leaderTeams = currentTeamIds(access.member.data());
  const [employeesSnapshot, monthlyPdiSnapshot] = await Promise.all([
    access.companyRef.collection("members").where("role", "==", "EMPLOYEE").get(),
    access.companyRef.collection("monthlyPdi").where("year", "==", year).get(),
  ]);
  const employees = employeesSnapshot.docs.filter((employee) => employee.get("status") === "ACTIVE"
    && currentTeamIds(employee.data()).some((teamId) => leaderTeams.includes(teamId)));
  const summaries = await Promise.all(employees.map(async (employee) => {
    const closureSnapshot = await closures.doc(`${employee.id}_${year}`).get();
    const records = monthlyPdiSnapshot.docs
      .filter((record) => record.get("employeeId") === employee.id && record.get("leaderId") === uid)
      .map((record) => ({ id: record.id, ...record.data() }) as unknown as AnnualPdiMonthlyRecordInput);
    const summary = buildAnnualPdiMonthlySnapshot({
      year,
      employeeId: employee.id,
      records,
    });
    return {
      employee: {
        uid: employee.id,
        name: String(employee.get("name") ?? "Colaborador"),
        positionTitle: typeof employee.get("positionTitle") === "string" ? employee.get("positionTitle") : "",
      },
      summary,
      closure: closureData(closureSnapshot),
    };
  }));
  return {
    role: "LEADER" as const,
    year,
    summaries: summaries.sort((first, second) => first.employee.name.localeCompare(second.employee.name, "pt-BR")),
  };
}

export async function sendAnnualPdiClosure(
  db: Firestore,
  uid: string,
  payload: Record<string, unknown>,
) {
  const year = parseYear(typeof payload.year === "number" ? String(payload.year).padStart(4, "0") : payload.year);
  if (!validUid(payload.employeeId)) invalid("Colaborador inválido.");
  if (payload.resend !== undefined && typeof payload.resend !== "boolean") invalid("A opção de reenvio é inválida.");

  const access = await readActorAccess(db, uid);
  if (access.role !== "LEADER") deny("Somente a liderança pode encaminhar o fechamento anual.");
  if (!isAnnualPdiYearClosed(year)) {
    throw new InvitationApiError(`O resumo de ${year} só poderá ser encaminhado após o encerramento do ano civil.`, 412);
  }
  const { companyId, companyRef } = access;
  const employeeId = payload.employeeId;
  const closureId = `${employeeId}_${year}`;
  const closureRef = companyRef.collection("annualPdiClosures").doc(closureId);

  return db.runTransaction(async (transaction) => {
    const profileRef = db.collection("userProfiles").doc(uid);
    const leaderRef = companyRef.collection("members").doc(uid);
    const employeeRef = companyRef.collection("members").doc(employeeId);
    const monthlyPdiQuery = companyRef.collection("monthlyPdi").where("year", "==", year);
    const [profile, company, leader, employee, monthlyPdi, existing] = await Promise.all([
      transaction.get(profileRef),
      transaction.get(companyRef),
      transaction.get(leaderRef),
      transaction.get(employeeRef),
      transaction.get(monthlyPdiQuery),
      transaction.get(closureRef),
    ]);

    const leaderTeams = currentTeamIds(leader.data());
    if (!profile.exists || profile.get("companyId") !== companyId
      || !company.exists || !leader.exists || leader.get("role") !== "LEADER" || leader.get("status") !== "ACTIVE"
      || !employee.exists || employee.get("role") !== "EMPLOYEE" || employee.get("status") !== "ACTIVE"
      || !currentTeamIds(employee.data()).some((teamId) => leaderTeams.includes(teamId))) {
      deny("Você só pode fechar o PDI de colaboradores ativos das suas equipes atuais.");
    }

    let storeId: string | null = null;
    let storeName = String(company.get("name") ?? "Loja");
    const organizationId = company.get("organizationId");
    const linkedStoreId = company.get("storeId");
    if (organizationId != null || linkedStoreId != null) {
      if (typeof organizationId !== "string" || !COMPANY_ID_PATTERN.test(organizationId)
        || typeof linkedStoreId !== "string" || !COMPANY_ID_PATTERN.test(linkedStoreId)) {
        throw new InvitationApiError("O vínculo organizacional desta loja está inconsistente.", 409);
      }
      const organizationStore = await transaction.get(
        db.collection("organizations").doc(organizationId).collection("stores").doc(linkedStoreId),
      );
      if (!organizationStore.exists || organizationStore.get("organizationId") !== organizationId
        || organizationStore.get("storeId") !== linkedStoreId || organizationStore.get("companyId") !== companyId
        || organizationStore.get("status") !== "ACTIVE" || organizationStore.get("companyMappingStatus") !== "CONFIRMED") {
        throw new InvitationApiError("O vínculo operacional desta loja não está confirmado.", 409);
      }
      storeId = linkedStoreId;
      storeName = String(organizationStore.get("name") ?? storeName);
    }

    const isResend = payload.resend === true;
    if (existing.exists && !isResend) {
      throw new InvitationApiError("Este fechamento já foi enviado. Use a opção de atualizar para criar uma nova revisão.", 409);
    }
    if (!existing.exists && isResend) {
      throw new InvitationApiError("Ainda não existe um fechamento para atualizar.", 409);
    }
    if (existing.exists && (existing.get("employeeId") !== employeeId || existing.get("year") !== year
      || existing.get("companyId") !== companyId || !Number.isInteger(existing.get("revisionCount")))) {
      throw new InvitationApiError("O histórico deste fechamento precisa ser revisado pela administração.", 409);
    }

    const records = monthlyPdi.docs
      .filter((record) => record.get("employeeId") === employeeId && record.get("leaderId") === uid)
      .map((record) => ({ id: record.id, ...record.data() }) as unknown as AnnualPdiMonthlyRecordInput);
    const summary = buildAnnualPdiMonthlySnapshot({
      year,
      employeeId,
      records,
    });
    if (summary.coverage === 0) {
      throw new InvitationApiError("Preencha pelo menos um PDI mensal antes de enviar o resumo anual.", 409);
    }
    const revision = existing.exists ? Number(existing.get("revisionCount")) + 1 : 1;
    const revisionId = String(revision).padStart(6, "0");
    const submittedAt = FieldValue.serverTimestamp();
    const actorName = String(leader.get("name") ?? "Liderança");
    const employeeName = String(employee.get("name") ?? "Colaborador");
    const snapshot = {
      year,
      employeeId,
      employeeName,
      leaderId: uid,
      leaderName: actorName,
      companyId,
      storeId,
      storeName,
      months: summary.months,
      average: summary.average,
      coverage: summary.coverage,
      totalMonths: summary.totalMonths,
      scoreScale: summary.scoreScale,
      revision,
      submittedAt,
    };

    transaction.create(closureRef.collection("revisions").doc(revisionId), {
      ...snapshot,
      action: isResend ? "RESENT" : "SENT",
      createdAt: submittedAt,
    });
    transaction.set(closureRef, {
      ...snapshot,
      revisionCount: revision,
      createdAt: existing.exists ? existing.get("createdAt") : submittedAt,
      updatedAt: submittedAt,
    });
    return { closureId, revision, ...summary, employeeName, leaderName: actorName, storeName };
  });
}
