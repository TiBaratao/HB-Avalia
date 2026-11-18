import "server-only";

import { FieldPath, FieldValue, Timestamp, type Firestore, type Query } from "firebase-admin/firestore";
import { InvitationApiError } from "./invitation-errors.js";
import {
  getOrganizationMemberAccess,
  isOperationalStore,
  ORGANIZATION_ID,
  type OrganizationMemberAccess,
  type OrganizationStore,
} from "./organization-access-core.js";

const REPORT_CATEGORIES = ["POSITIVE", "NEGATIVE", "INFORMATIVE"] as const;
const REPORT_PAGE_SIZE = 30;
const REVISION_PAGE_SIZE = 30;
const DESCRIPTION_LIMIT = 4000;

type ReportCategory = typeof REPORT_CATEGORIES[number];

interface ReportTarget {
  uid: string;
  name: string;
  role: "LEADER" | "EMPLOYEE";
  status: string;
  store: OrganizationStore;
  teamIds: string[];
}

function deny(message = "Somente administradores ativos podem registrar ou corrigir relatos."): never {
  throw new InvitationApiError(message, 403);
}

function invalid(message: string): never {
  throw new InvitationApiError(message, 400);
}

function requireString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || value.includes("/")) {
    invalid(`${label} inválido.`);
  }
  return value.trim();
}

function reportCategory(value: unknown): ReportCategory {
  if (typeof value !== "string" || !REPORT_CATEGORIES.includes(value as ReportCategory)) {
    invalid("Escolha uma classificação válida para o relato.");
  }
  return value as ReportCategory;
}

function reportDescription(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > DESCRIPTION_LIMIT) {
    invalid(`A descrição é obrigatória e deve ter até ${DESCRIPTION_LIMIT} caracteres.`);
  }
  return value.trim();
}

function parseOccurredAt(value: unknown): Timestamp | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid("Data do acontecimento inválida.");
  const date = new Date(`${value}T12:00:00.000Z`);
  const todayParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const todayInStoreTimezone = `${todayParts.find((part) => part.type === "year")?.value}-${todayParts.find((part) => part.type === "month")?.value}-${todayParts.find((part) => part.type === "day")?.value}`;
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value
    || value > todayInStoreTimezone) {
    invalid("A data do acontecimento deve ser válida e não pode estar no futuro.");
  }
  return Timestamp.fromDate(date);
}

function profileStoreId(profile: FirebaseFirestore.DocumentData | undefined) {
  return typeof profile?.companyId === "string" ? profile.companyId : "";
}

async function findReportTarget(db: Firestore, stores: OrganizationStore[], uid: string): Promise<ReportTarget> {
  const profileSnapshot = await db.collection("userProfiles").doc(uid).get();
  const companyId = profileStoreId(profileSnapshot.data());
  const store = stores.find((item) => item.companyId === companyId);
  if (!profileSnapshot.exists || !store) {
    throw new InvitationApiError("A pessoa não pertence a uma loja ativa desta organização.", 404);
  }

  const memberSnapshot = await store.ref.collection("members").doc(uid).get();
  const role = memberSnapshot.get("role");
  if (!memberSnapshot.exists || (role !== "LEADER" && role !== "EMPLOYEE")
    || typeof memberSnapshot.get("status") !== "string") {
    throw new InvitationApiError("A pessoa selecionada não é um líder ou colaborador desta organização.", 404);
  }
  const teamIds = memberSnapshot.get("teamIds");
  return {
    uid,
    name: typeof memberSnapshot.get("name") === "string" ? memberSnapshot.get("name") : "",
    role,
    status: memberSnapshot.get("status"),
    store,
    teamIds: Array.isArray(teamIds) ? teamIds.filter((teamId): teamId is string => typeof teamId === "string") : [],
  };
}

function ensureReportReadAccess(access: OrganizationMemberAccess, target: ReportTarget) {
  if (access.role === "ADMIN") return;
  if (access.role !== "LEADER" || target.role !== "EMPLOYEE" || target.status !== "ACTIVE"
    || target.store.companyId !== access.sourceStore.companyId
    || !target.teamIds.some((teamId) => access.teamIds.includes(teamId))) {
    deny("Líderes podem consultar apenas os relatos dos colaboradores atuais de suas equipes.");
  }
}

function toIso(value: unknown): string | null {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return null;
}

function reportSummary(id: string, data: FirebaseFirestore.DocumentData) {
  return {
    id,
    targetUid: String(data.targetUid ?? ""),
    targetName: String(data.targetName ?? ""),
    targetRole: data.targetRole === "LEADER" ? "LEADER" as const : "EMPLOYEE" as const,
    targetStoreId: String(data.targetStoreId ?? ""),
    targetStoreName: String(data.targetStoreName ?? ""),
    category: data.category,
    description: String(data.description ?? ""),
    reporterUid: String(data.reporterUid ?? ""),
    reporterName: String(data.reporterName ?? ""),
    reporterStoreName: String(data.reporterStoreName ?? ""),
    incidentStoreId: String(data.incidentStoreId ?? ""),
    incidentStoreName: String(data.incidentStoreName ?? ""),
    occurredAt: toIso(data.occurredAt),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
    revisionCount: Number.isInteger(data.revisionCount) ? data.revisionCount as number : 1,
  };
}

function validateCursor(createdAt: unknown, documentId: unknown) {
  if (createdAt === undefined && documentId === undefined) return null;
  if (typeof createdAt !== "number" || !Number.isSafeInteger(createdAt)
    || typeof documentId !== "string" || !documentId || documentId.includes("/")) {
    invalid("O marcador de paginação dos relatos é inválido.");
  }
  return { createdAt, documentId };
}

export async function readOrganizationReportDirectory(db: Firestore, uid: string) {
  const access = await getOrganizationMemberAccess(db, uid);
  if (access.role !== "ADMIN") deny();

  const stores = await Promise.all(access.stores.map(async (store) => {
    const [memberSnapshot, profileSnapshot] = await Promise.all([
      store.ref.collection("members").get(),
      db.collection("userProfiles").where("companyId", "==", store.companyId).get(),
    ]);
    const currentProfileIds = new Set(profileSnapshot.docs.map((profile) => profile.id));
    const members = memberSnapshot.docs.flatMap((member) => {
      const role = member.get("role");
      if (!currentProfileIds.has(member.id)
        || (role !== "LEADER" && role !== "EMPLOYEE")
        || typeof member.get("status") !== "string") return [];
      const teamIds = member.get("teamIds");
      return [{
        uid: member.id,
        name: typeof member.get("name") === "string" ? member.get("name") : "",
        role,
        status: member.get("status") === "ACTIVE" ? "ACTIVE" as const : "INACTIVE" as const,
        storeId: store.storeId,
        storeName: store.name,
        teamIds: Array.isArray(teamIds) ? teamIds.filter((teamId): teamId is string => typeof teamId === "string") : [],
      }];
    });
    return { storeId: store.storeId, name: store.name, members };
  }));
  return { stores };
}

export async function readOrganizationReports(
  db: Firestore,
  uid: string,
  targetUid: string,
  cursorCreatedAt?: number,
  cursorId?: string,
) {
  const targetId = requireString(targetUid, "Pessoa", 128);
  const cursor = validateCursor(cursorCreatedAt, cursorId);
  const access = await getOrganizationMemberAccess(db, uid);
  const target = await findReportTarget(db, access.stores, targetId);
  ensureReportReadAccess(access, target);

  let reportsQuery: Query = db.collection("organizations").doc(ORGANIZATION_ID)
    .collection("administrativeReports")
    .where("targetUid", "==", targetId)
    .orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  if (cursor) reportsQuery = reportsQuery.startAfter(Timestamp.fromMillis(cursor.createdAt), cursor.documentId);
  const snapshot = await reportsQuery.limit(REPORT_PAGE_SIZE + 1).get();
  const hasMore = snapshot.docs.length > REPORT_PAGE_SIZE;
  const page = snapshot.docs.slice(0, REPORT_PAGE_SIZE);
  const last = page.at(-1);
  const lastCreatedAt = last?.get("createdAt");
  return {
    reports: page.map((report) => reportSummary(report.id, report.data())),
    nextCursor: hasMore && last && lastCreatedAt instanceof Timestamp
      ? { createdAt: lastCreatedAt.toMillis(), id: last.id }
      : null,
  };
}

async function ensureAdminAccess(db: Firestore, uid: string) {
  const access = await getOrganizationMemberAccess(db, uid);
  if (access.role !== "ADMIN") deny();
  return access;
}

export async function createOrganizationReport(db: Firestore, uid: string, payload: Record<string, unknown>) {
  const access = await ensureAdminAccess(db, uid);
  const targetUid = requireString(payload.targetUid, "Pessoa", 128);
  const category = reportCategory(payload.category);
  const description = reportDescription(payload.description);
  const incidentStoreId = requireString(payload.incidentStoreId, "Loja do acontecimento", 64);
  const incidentStore = access.stores.find((store) => store.storeId === incidentStoreId);
  if (!incidentStore) deny("A loja do acontecimento não está disponível nesta organização.");
  const occurredAt = parseOccurredAt(payload.occurredAt);
  const target = await findReportTarget(db, access.stores, targetUid);

  const organizationRef = db.collection("organizations").doc(ORGANIZATION_ID);
  const reportRef = organizationRef.collection("administrativeReports").doc();
  const revisionRef = reportRef.collection("revisions").doc("00000001");
  const actorProfileRef = db.collection("userProfiles").doc(uid);
  const targetProfileRef = db.collection("userProfiles").doc(targetUid);
  const sourceMemberRef = access.sourceStore.ref.collection("members").doc(uid);
  const targetMemberRef = target.store.ref.collection("members").doc(targetUid);
  const incidentStoreRef = organizationRef.collection("stores").doc(incidentStore.storeId);
  const targetStoreRef = organizationRef.collection("stores").doc(target.store.storeId);

  await db.runTransaction(async (transaction) => {
    const [organizationSnapshot, actorProfile, targetProfile, sourceStoreSnapshot, targetStoreSnapshot,
      incidentStoreSnapshot, sourceCompany, targetCompany, incidentCompany, sourceMember, targetMember] = await Promise.all([
      transaction.get(organizationRef),
      transaction.get(actorProfileRef),
      transaction.get(targetProfileRef),
      transaction.get(organizationRef.collection("stores").doc(access.sourceStore.storeId)),
      transaction.get(targetStoreRef),
      transaction.get(incidentStoreRef),
      transaction.get(access.sourceStore.ref),
      transaction.get(target.store.ref),
      transaction.get(incidentStore.ref),
      transaction.get(sourceMemberRef),
      transaction.get(targetMemberRef),
    ]);
    if (!organizationSnapshot.exists || organizationSnapshot.get("status") !== "ACTIVE"
      || actorProfile.get("companyId") !== access.sourceStore.companyId
      || targetProfile.get("companyId") !== target.store.companyId
      || !isOperationalStore(sourceStoreSnapshot.data() ?? {}, access.sourceStore.storeId)
      || !isOperationalStore(targetStoreSnapshot.data() ?? {}, target.store.storeId)
      || !isOperationalStore(incidentStoreSnapshot.data() ?? {}, incidentStore.storeId)
      || sourceStoreSnapshot.get("companyId") !== access.sourceStore.companyId
      || targetStoreSnapshot.get("companyId") !== target.store.companyId
      || incidentStoreSnapshot.get("companyId") !== incidentStore.companyId
      || sourceCompany.get("organizationId") !== ORGANIZATION_ID
      || sourceCompany.get("storeId") !== access.sourceStore.storeId
      || targetCompany.get("organizationId") !== ORGANIZATION_ID
      || targetCompany.get("storeId") !== target.store.storeId
      || incidentCompany.get("organizationId") !== ORGANIZATION_ID
      || incidentCompany.get("storeId") !== incidentStore.storeId
      || !sourceMember.exists
      || sourceMember.get("status") !== "ACTIVE" || sourceMember.get("role") !== "ADMIN"
      || !targetMember.exists
      || (targetMember.get("role") !== "LEADER" && targetMember.get("role") !== "EMPLOYEE")
      || typeof targetMember.get("status") !== "string") {
      deny("Os vínculos da organização ou da pessoa foram alterados. Atualize a tela e tente novamente.");
    }

    const reportFields = {
      targetUid,
      targetName: typeof targetMember.get("name") === "string" ? targetMember.get("name") : "",
      targetRole: targetMember.get("role"),
      targetStoreId: target.store.storeId,
      targetStoreName: target.store.name,
      category,
      description,
      reporterUid: uid,
      reporterName: access.name,
      reporterStoreId: access.sourceStore.storeId,
      reporterStoreName: access.sourceStore.name,
      incidentStoreId: incidentStore.storeId,
      incidentStoreName: incidentStore.name,
      occurredAt,
    };
    const timestamp = FieldValue.serverTimestamp();
    transaction.create(reportRef, {
      ...reportFields,
      createdAt: timestamp,
      updatedAt: timestamp,
      revisionCount: 1,
    });
    transaction.create(revisionRef, {
      ...reportFields,
      revision: 1,
      action: "CREATED",
      reason: null,
      changedByUid: uid,
      changedByName: access.name,
      changedAt: timestamp,
    });
  });

  const created = await reportRef.get();
  return { report: reportSummary(created.id, created.data() ?? {}) };
}

export async function correctOrganizationReport(db: Firestore, uid: string, payload: Record<string, unknown>) {
  const access = await ensureAdminAccess(db, uid);
  const reportId = requireString(payload.reportId, "Relato", 128);
  const category = reportCategory(payload.category);
  const description = reportDescription(payload.description);
  const incidentStoreId = requireString(payload.incidentStoreId, "Loja do acontecimento", 64);
  const incidentStore = access.stores.find((store) => store.storeId === incidentStoreId);
  if (!incidentStore) deny("A loja do acontecimento não está disponível nesta organização.");
  const occurredAt = parseOccurredAt(payload.occurredAt);
  const reason = requireString(payload.reason, "Justificativa da retificação", 1000);
  if (reason.length < 8) invalid("A justificativa da retificação deve ter pelo menos 8 caracteres.");

  const organizationRef = db.collection("organizations").doc(ORGANIZATION_ID);
  const reportRef = organizationRef.collection("administrativeReports").doc(reportId);
  const actorProfileRef = db.collection("userProfiles").doc(uid);
  const sourceMemberRef = access.sourceStore.ref.collection("members").doc(uid);
  const sourceOrgStoreRef = organizationRef.collection("stores").doc(access.sourceStore.storeId);
  const sourceCompanyRef = access.sourceStore.ref;
  const incidentOrgStoreRef = organizationRef.collection("stores").doc(incidentStore.storeId);

  await db.runTransaction(async (transaction) => {
    const [organizationSnapshot, actorProfile, sourceOrgStore, incidentOrgStore,
      sourceCompany, incidentCompany, sourceMember, reportSnapshot] = await Promise.all([
      transaction.get(organizationRef),
      transaction.get(actorProfileRef),
      transaction.get(sourceOrgStoreRef),
      transaction.get(incidentOrgStoreRef),
      transaction.get(sourceCompanyRef),
      transaction.get(incidentStore.ref),
      transaction.get(sourceMemberRef),
      transaction.get(reportRef),
    ]);
    if (!organizationSnapshot.exists || organizationSnapshot.get("status") !== "ACTIVE"
      || actorProfile.get("companyId") !== access.sourceStore.companyId
      || !isOperationalStore(sourceOrgStore.data() ?? {}, access.sourceStore.storeId)
      || !isOperationalStore(incidentOrgStore.data() ?? {}, incidentStore.storeId)
      || sourceOrgStore.get("companyId") !== access.sourceStore.companyId
      || incidentOrgStore.get("companyId") !== incidentStore.companyId
      || sourceCompany.get("organizationId") !== ORGANIZATION_ID
      || sourceCompany.get("storeId") !== access.sourceStore.storeId
      || incidentCompany.get("organizationId") !== ORGANIZATION_ID
      || incidentCompany.get("storeId") !== incidentStore.storeId
      || !sourceMember.exists
      || sourceMember.get("status") !== "ACTIVE" || sourceMember.get("role") !== "ADMIN") {
      deny();
    }
    if (!reportSnapshot.exists || reportSnapshot.get("targetUid") == null) {
      throw new InvitationApiError("Relato não encontrado.", 404);
    }
    const previous = reportSnapshot.data() ?? {};
    if (previous.category === category && previous.description === description
      && previous.incidentStoreId === incidentStore.storeId
      && ((previous.occurredAt instanceof Timestamp ? previous.occurredAt.toMillis() : null)
        === (occurredAt?.toMillis() ?? null))) {
      invalid("Nenhuma alteração foi informada.");
    }
    const revision = Number.isInteger(previous.revisionCount) ? Number(previous.revisionCount) + 1 : 2;
    const revisionRef = reportRef.collection("revisions").doc(String(revision).padStart(8, "0"));
    const revisionFields = {
      targetUid: String(previous.targetUid),
      targetName: String(previous.targetName ?? ""),
      targetRole: previous.targetRole,
      targetStoreId: String(previous.targetStoreId ?? ""),
      targetStoreName: String(previous.targetStoreName ?? ""),
      category,
      description,
      reporterUid: String(previous.reporterUid ?? ""),
      reporterName: String(previous.reporterName ?? ""),
      reporterStoreId: String(previous.reporterStoreId ?? ""),
      reporterStoreName: String(previous.reporterStoreName ?? ""),
      incidentStoreId: incidentStore.storeId,
      incidentStoreName: incidentStore.name,
      occurredAt,
      revision,
      action: "CORRECTED",
      reason,
      changedByUid: uid,
      changedByName: access.name,
      changedAt: FieldValue.serverTimestamp(),
    };
    transaction.create(revisionRef, revisionFields);
    transaction.update(reportRef, {
      category,
      description,
      incidentStoreId: incidentStore.storeId,
      incidentStoreName: incidentStore.name,
      occurredAt,
      updatedAt: FieldValue.serverTimestamp(),
      revisionCount: revision,
    });
  });
  const updated = await reportRef.get();
  return { report: reportSummary(reportId, updated.data() ?? {}) };
}

export async function readOrganizationReportRevisions(
  db: Firestore,
  uid: string,
  reportId: string,
  cursorRevision?: number,
) {
  const safeReportId = requireString(reportId, "Relato", 128);
  await ensureAdminAccess(db, uid);
  if (cursorRevision !== undefined && (!Number.isInteger(cursorRevision) || cursorRevision < 1)) {
    invalid("O marcador do histórico do relato é inválido.");
  }
  const reportRef = db.collection("organizations").doc(ORGANIZATION_ID)
    .collection("administrativeReports").doc(safeReportId);
  const reportSnapshot = await reportRef.get();
  if (!reportSnapshot.exists) throw new InvitationApiError("Relato não encontrado.", 404);

  let revisionsQuery: Query = reportRef.collection("revisions").orderBy("revision", "desc");
  if (cursorRevision !== undefined) revisionsQuery = revisionsQuery.startAfter(cursorRevision);
  const snapshot = await revisionsQuery.limit(REVISION_PAGE_SIZE + 1).get();
  const hasMore = snapshot.docs.length > REVISION_PAGE_SIZE;
  const page = snapshot.docs.slice(0, REVISION_PAGE_SIZE);
  return {
    revisions: page.map((revision) => {
      const data = revision.data();
      return {
        id: revision.id,
        revision: Number(data.revision),
        action: data.action === "CREATED" ? "CREATED" as const : "CORRECTED" as const,
        category: data.category,
        description: String(data.description ?? ""),
        incidentStoreName: String(data.incidentStoreName ?? ""),
        occurredAt: toIso(data.occurredAt),
        reason: typeof data.reason === "string" ? data.reason : null,
        changedByName: String(data.changedByName ?? ""),
        changedAt: toIso(data.changedAt),
      };
    }),
    nextCursor: hasMore ? page.at(-1)?.get("revision") ?? null : null,
  };
}
