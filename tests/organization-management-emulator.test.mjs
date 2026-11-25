import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

const projectId = process.env.GCLOUD_PROJECT || "demo-hb-avalia";
let app;
let db;
let invitationsApi;
let directorAccessApi;
let organizationManagementApi;
let organizationEvaluationsApi;
let organizationReportsApi;

before(async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^(localhost|127\.0\.0\.1):\d+$/, "Tests require the local Firestore emulator.");
  assert.ok(projectId.startsWith("demo-"), "Tests refuse to run outside a demo Firebase project.");
  process.env.RESEND_API_KEY = "";
  process.env.INVITATION_FROM_EMAIL = "";
  const { initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  app = initializeApp({ projectId }, "hb-avalia-server");
  db = getFirestore(app);
  invitationsApi = await import("../src/lib/server/invitations.ts");
  directorAccessApi = await import("../src/lib/server/director-access.ts");
  organizationManagementApi = await import("../src/lib/server/organization-management.ts");
  organizationEvaluationsApi = await import("../src/lib/server/organization-evaluations.ts");
  organizationReportsApi = await import("../src/lib/server/organization-reports.ts");
});

after(async () => {
  const { deleteApp } = await import("firebase-admin/app");
  if (app) await deleteApp(app);
});

async function createOrganizationFixture() {
  const organizationId = "hipermercado-baratao";
  const directorUid = `director-${randomUUID()}`;
  const sourceCompanyId = `store-source-${randomUUID()}`;
  const targetCompanyId = `store-target-${randomUUID()}`;
  const organizationRef = db.collection("organizations").doc(organizationId);
  const stores = [
    { storeId: "matriz", companyId: sourceCompanyId, name: "Matriz" },
    { storeId: "loja-2", companyId: targetCompanyId, name: "Loja 2" },
  ];

  await organizationRef.set({ name: "Hipermercado Baratão", status: "ACTIVE", directorRole: "DIRECTOR" });
  await organizationRef.collection("directors").doc(directorUid).set({
    uid: directorUid,
    email: "diretor@example.test",
    role: "DIRECTOR",
    status: "ACTIVE",
  });
  for (const store of stores) {
    await organizationRef.collection("stores").doc(store.storeId).set({
      ...store,
      organizationId,
      status: "ACTIVE",
      companyMappingStatus: "CONFIRMED",
    });
    await db.collection("companies").doc(store.companyId).set({
      name: store.name,
      organizationId,
      storeId: store.storeId,
      teamRosterVersion: 2,
    });
  }
  await db.collection("companies").doc(sourceCompanyId).collection("teams").doc("source-team").set({
    name: "Equipe origem",
    active: true,
  });
  await db.collection("companies").doc(targetCompanyId).collection("teams").doc("target-team").set({
    name: "Equipe destino",
    active: true,
  });
  return { organizationId, directorUid, sourceCompanyId, targetCompanyId, stores };
}

function tokenFrom(result) {
  return new URL(result.inviteUrl).hash.slice(1);
}

test("the Director can issue, list, resend and cancel store administrator invitations", async () => {
  const fixture = await createOrganizationFixture();
  const matrixCompany = db.collection("companies").doc(fixture.sourceCompanyId);
  await Promise.all([
    matrixCompany.collection("members").doc("active-admin").set({
      uid: "active-admin", name: "Admin", email: "admin@example.test",
      role: "ADMIN", status: "ACTIVE", teamIds: [],
    }),
    matrixCompany.collection("members").doc("inactive-user").set({
      uid: "inactive-user", name: "Inactive", email: "inactive@example.test",
      role: "EMPLOYEE", status: "INACTIVE", teamIds: [],
    }),
    matrixCompany.collection("teams").doc("source-team").set({ name: "Equipe origem", active: true }),
    matrixCompany.collection("cycles").doc("cycle-open").set({ status: "OPEN" }),
    matrixCompany.collection("cycles").doc("cycle-closed").set({ status: "CLOSED" }),
    matrixCompany.collection("evaluations").doc("evaluation-1").set({
      status: "SUBMITTED",
      cycleId: "cycle-open",
      evaluatorId: "active-admin",
      evaluatedUserId: "active-admin",
      type: "EMPLOYEE",
      averageScore: 4,
      submittedAt: new Date("2026-10-12T12:00:00.000Z"),
    }),
    matrixCompany.collection("criteria").doc("criterion-quality").set({
      name: "Qualidade",
      evaluationType: "EMPLOYEE",
      active: true,
    }),
    matrixCompany.collection("evaluations").doc("evaluation-1").collection("answers")
      .doc("criterion-quality").set({ criterionId: "criterion-quality", score: 5 }),
    matrixCompany.collection("developmentPlans").doc("pdi-1").set({}),
    matrixCompany.collection("promotionRequests").doc("promotion-1").set({}),
    matrixCompany.collection("customerFeedbackResponses").doc("feedback-1").set({}),
  ]);
  const management = await organizationManagementApi.readOrganizationManagement(
    fixture.directorUid,
    "diretor@example.test",
  );
  assert.ok(management.stores.some((store) => store.storeId === "matriz"));
  assert.ok(management.stores.some((store) => store.storeId === "loja-2"));
  assert.equal(management.consolidated.operationalStores, 2);
  const matrix = management.stores.find((store) => store.storeId === "matriz");
  assert.deepEqual(matrix.indicators, {
    activeMembers: 1,
    activeTeams: 1,
    openCycles: 1,
    evaluations: 1,
    developmentPlans: 1,
    promotionRequests: 1,
    customerFeedbackResponses: 1,
  });
  assert.equal(management.consolidated.evaluations, 1);
  assert.equal(management.stores.find((store) => store.storeId === "loja-2").indicators.evaluations, 0);
  assert.deepEqual(matrix.analytics.competencyRecords.map((record) => ({
    criterionName: record.criterionName,
    score: record.score,
  })), [{ criterionName: "Qualidade", score: 5 }]);
  assert.equal(management.stores.find((store) => store.storeId === "loja-2").analytics.competencyRecords.length, 0);
  await assert.rejects(
    organizationManagementApi.readOrganizationManagement("not-director", "not-director@example.test"),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403,
  );
  await assert.rejects(
    invitationsApi.createInvitation(fixture.directorUid, {
      companyId: fixture.sourceCompanyId,
      email: "local-admin@example.test",
      role: "ADMIN",
      teamIds: [],
    }, "https://hbavalia.vercel.app"),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403,
  );

  const created = await invitationsApi.createStoreAdminInvitation(
    fixture.directorUid,
    "diretor@example.test",
    { storeId: "matriz", email: "new-admin@example.test" },
    "https://hbavalia.vercel.app",
  );
  const invitationRef = db.collection("invitations").doc(created.invitation.id);
  assert.equal((await invitationRef.get()).get("invitationScope"), "STORE_ADMIN");
  assert.equal((await invitationRef.get()).get("companyId"), fixture.sourceCompanyId);
  assert.equal(created.invitation.role, "ADMIN");
  assert.equal((await invitationsApi.listInvitations(
    fixture.directorUid,
    "diretor@example.test",
    fixture.sourceCompanyId,
    "matriz",
  )).length, 1);
  await assert.rejects(
    invitationsApi.listInvitations("not-director", "not-director@example.test", fixture.sourceCompanyId, "matriz"),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403,
  );

  const resent = await invitationsApi.resendInvitation(
    fixture.directorUid,
    "diretor@example.test",
    { invitationId: created.invitation.id },
    "https://hbavalia.vercel.app",
  );
  assert.notEqual(tokenFrom(created), tokenFrom(resent));
  await assert.rejects(
    invitationsApi.cancelInvitation("not-director", "not-director@example.test", { invitationId: created.invitation.id }),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403,
  );
  await invitationsApi.cancelInvitation(fixture.directorUid, "diretor@example.test", { invitationId: created.invitation.id });
  assert.equal((await invitationRef.get()).get("status"), "CANCELED");

  const acceptedInvite = await invitationsApi.createStoreAdminInvitation(
    fixture.directorUid,
    "diretor@example.test",
    { storeId: "matriz", email: "accepted-admin@example.test" },
    "https://hbavalia.vercel.app",
  );
  const accepted = await invitationsApi.acceptInvitation(
    `new-admin-${randomUUID()}`,
    "accepted-admin@example.test",
    true,
    {
      invitationId: acceptedInvite.invitation.id,
      token: tokenFrom(acceptedInvite),
      name: "Nova administradora",
    },
  );
  assert.equal(accepted.companyId, fixture.sourceCompanyId);
  assert.equal(accepted.alreadyAccepted, false);
});

test("Director transfer changes the active tenant, synchronizes rosters and preserves source history", async () => {
  const fixture = await createOrganizationFixture();
  const memberUid = `employee-${randomUUID()}`;
  const sourceCompany = db.collection("companies").doc(fixture.sourceCompanyId);
  const targetCompany = db.collection("companies").doc(fixture.targetCompanyId);
  await Promise.all([
    db.collection("userProfiles").doc(memberUid).set({ companyId: fixture.sourceCompanyId }),
    sourceCompany.collection("members").doc(memberUid).set({
      uid: memberUid,
      name: "Pessoa Transferida",
      email: "pessoa@example.test",
      role: "EMPLOYEE",
      status: "ACTIVE",
      teamIds: ["source-team"],
      positionTitle: "Atendente",
    }),
    sourceCompany.collection("teams").doc("source-team").collection("members").doc(memberUid).set({
      uid: memberUid,
      status: "ACTIVE",
    }),
    sourceCompany.collection("evaluations").doc("historical-evaluation").set({ evaluatorId: "leader", evaluatedUserId: memberUid }),
  ]);

  const result = await organizationManagementApi.transferOrganizationMember(
    fixture.directorUid,
    "diretor@example.test",
    {
      memberUid,
      sourceStoreId: "matriz",
      targetStoreId: "loja-2",
      targetTeamIds: ["target-team"],
    },
  );

  assert.equal(result.memberUid, memberUid);
  assert.equal((await db.collection("userProfiles").doc(memberUid).get()).get("companyId"), fixture.targetCompanyId);
  assert.equal((await sourceCompany.collection("members").doc(memberUid).get()).get("status"), "INACTIVE");
  assert.deepEqual((await sourceCompany.collection("members").doc(memberUid).get()).get("teamIds"), []);
  assert.equal((await targetCompany.collection("members").doc(memberUid).get()).get("status"), "ACTIVE");
  assert.deepEqual((await targetCompany.collection("members").doc(memberUid).get()).get("teamIds"), ["target-team"]);
  assert.equal((await sourceCompany.collection("teams").doc("source-team").collection("members").doc(memberUid).get()).exists, false);
  assert.equal((await targetCompany.collection("teams").doc("target-team").collection("members").doc(memberUid).get()).get("status"), "ACTIVE");
  assert.equal((await sourceCompany.collection("evaluations").doc("historical-evaluation").get()).exists, true);
  assert.equal((await targetCompany.collection("evaluations").doc("historical-evaluation").get()).exists, false);
  assert.equal((await db.collection("organizations").doc(fixture.organizationId)
    .collection("transfers").doc(result.transferId).get()).exists, true);
});

test("transfers reject non-managers, invalid target mappings and unconfirmed users", async () => {
  const fixture = await createOrganizationFixture();
  const memberUid = `employee-${randomUUID()}`;
  const sourceCompany = db.collection("companies").doc(fixture.sourceCompanyId);
  await Promise.all([
    db.collection("userProfiles").doc(memberUid).set({ companyId: fixture.sourceCompanyId }),
    sourceCompany.collection("members").doc(memberUid).set({
      uid: memberUid,
      name: "Pessoa",
      email: "pessoa@example.test",
      role: "EMPLOYEE",
      status: "ACTIVE",
      teamIds: [],
    }),
  ]);
  const payload = { memberUid, sourceStoreId: "matriz", targetStoreId: "loja-2", targetTeamIds: [] };
  await assert.rejects(
    organizationManagementApi.transferOrganizationMember("local-admin", "admin@example.test", payload),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403,
  );

  await db.collection("organizations").doc(fixture.organizationId).collection("stores").doc("loja-2")
    .update({ companyMappingStatus: "PENDING_CONFIRMATION" });
  await assert.rejects(
    organizationManagementApi.transferOrganizationMember(fixture.directorUid, "diretor@example.test", payload),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 409,
  );
  assert.equal((await db.collection("userProfiles").doc(memberUid).get()).get("companyId"), fixture.sourceCompanyId);
  assert.equal((await db.collection("companies").doc(fixture.targetCompanyId).collection("members").doc(memberUid).get()).exists, false);
});

test("active organization store admins can use the Director dashboard and organization management", async () => {
  const fixture = await createOrganizationFixture();
  const adminUid = `store-admin-${randomUUID()}`;
  const employeeUid = `employee-${randomUUID()}`;
  const inactiveAdminUid = `inactive-admin-${randomUUID()}`;
  const externalAdminUid = `external-admin-${randomUUID()}`;
  const sourceCompany = db.collection("companies").doc(fixture.sourceCompanyId);
  const targetCompany = db.collection("companies").doc(fixture.targetCompanyId);
  const externalCompany = db.collection("companies").doc(`external-${randomUUID()}`);
  await Promise.all([
    db.collection("userProfiles").doc(adminUid).set({ companyId: fixture.sourceCompanyId }),
    sourceCompany.collection("members").doc(adminUid).set({
      uid: adminUid,
      name: "Administradora da Matriz",
      email: "admin@example.test",
      role: "ADMIN",
      status: "ACTIVE",
      teamIds: [],
    }),
    db.collection("userProfiles").doc(employeeUid).set({ companyId: fixture.sourceCompanyId }),
    sourceCompany.collection("members").doc(employeeUid).set({
      uid: employeeUid,
      name: "Colaborador",
      email: "employee@example.test",
      role: "EMPLOYEE",
      status: "ACTIVE",
      teamIds: ["source-team"],
    }),
    db.collection("userProfiles").doc(inactiveAdminUid).set({ companyId: fixture.sourceCompanyId }),
    sourceCompany.collection("members").doc(inactiveAdminUid).set({
      uid: inactiveAdminUid,
      email: "inactive-admin@example.test",
      role: "ADMIN",
      status: "INACTIVE",
    }),
    externalCompany.set({ name: "Outra empresa" }),
    db.collection("userProfiles").doc(externalAdminUid).set({ companyId: externalCompany.id }),
    externalCompany.collection("members").doc(externalAdminUid).set({
      uid: externalAdminUid,
      email: "external-admin@example.test",
      role: "ADMIN",
      status: "ACTIVE",
    }),
  ]);

  const dashboardAccess = await directorAccessApi.readOrganizationAdminAccess(adminUid, "ADMIN@example.test");
  assert.equal(dashboardAccess.accessType, "ORGANIZATION_ADMIN");
  assert.equal(dashboardAccess.stores.find((store) => store.storeId === "matriz").companyId, fixture.sourceCompanyId);
  assert.equal(dashboardAccess.stores.find((store) => store.storeId === "loja-2").companyId, fixture.targetCompanyId);
  assert.equal(await directorAccessApi.readOrganizationAdminAccess(inactiveAdminUid, "inactive-admin@example.test"), null);
  assert.equal(await directorAccessApi.readOrganizationAdminAccess(externalAdminUid, "external-admin@example.test"), null);
  await assert.rejects(
    organizationManagementApi.readOrganizationManagement(externalAdminUid, "external-admin@example.test"),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403,
  );
  const management = await organizationManagementApi.readOrganizationManagement(adminUid, "admin@example.test");
  assert.ok(management.consolidated.operationalStores >= 2);

  const invited = await invitationsApi.createStoreAdminInvitation(
    adminUid,
    "admin@example.test",
    { storeId: "loja-2", email: "new-admin@example.test" },
    "https://hbavalia.vercel.app",
  );
  assert.equal((await db.collection("invitations").doc(invited.invitation.id).get()).get("companyId"), fixture.targetCompanyId);
  assert.equal((await invitationsApi.listInvitations(
    adminUid,
    "admin@example.test",
    fixture.targetCompanyId,
    "loja-2",
  )).length, 1);
  const resent = await invitationsApi.resendInvitation(
    adminUid,
    "admin@example.test",
    { invitationId: invited.invitation.id },
    "https://hbavalia.vercel.app",
  );
  assert.notEqual(tokenFrom(invited), tokenFrom(resent));
  await invitationsApi.cancelInvitation(adminUid, "admin@example.test", { invitationId: invited.invitation.id });
  assert.equal((await db.collection("invitations").doc(invited.invitation.id).get()).get("status"), "CANCELED");

  const transfer = await organizationManagementApi.transferOrganizationMember(adminUid, "admin@example.test", {
    memberUid: employeeUid,
    sourceStoreId: "matriz",
    targetStoreId: "loja-2",
    targetTeamIds: ["target-team"],
  });
  assert.equal(transfer.memberUid, employeeUid);
  assert.equal((await db.collection("userProfiles").doc(employeeUid).get()).get("companyId"), fixture.targetCompanyId);
  assert.equal((await targetCompany.collection("members").doc(employeeUid).get()).get("status"), "ACTIVE");
});

test("active store admins can evaluate active leaders and employees across confirmed stores", async () => {
  const fixture = await createOrganizationFixture();
  const adminUid = `admin-${randomUUID()}`;
  const employeeUid = `employee-${randomUUID()}`;
  const leaderUid = `leader-${randomUUID()}`;
  const inactiveUid = `inactive-${randomUUID()}`;
  const sourceCompany = db.collection("companies").doc(fixture.sourceCompanyId);
  const targetCompany = db.collection("companies").doc(fixture.targetCompanyId);
  const now = Date.now();
  await Promise.all([
    db.collection("userProfiles").doc(adminUid).set({ companyId: fixture.sourceCompanyId }),
    sourceCompany.collection("members").doc(adminUid).set({
      uid: adminUid, name: "Administradora Matriz", role: "ADMIN", status: "ACTIVE", teamIds: [],
    }),
    targetCompany.collection("members").doc(employeeUid).set({
      uid: employeeUid, name: "Colaborador Loja 2", role: "EMPLOYEE", status: "ACTIVE", teamIds: ["target-team"],
    }),
    targetCompany.collection("members").doc(leaderUid).set({
      uid: leaderUid, name: "Líder Loja 2", role: "LEADER", status: "ACTIVE", teamIds: ["target-team"],
    }),
    targetCompany.collection("members").doc(inactiveUid).set({
      uid: inactiveUid, name: "Pessoa Inativa", role: "EMPLOYEE", status: "INACTIVE", teamIds: ["target-team"],
    }),
    targetCompany.collection("cycles").doc("open-cycle").set({
      name: "Ciclo atual",
      status: "OPEN",
      startsAtAt: new Date(now - 60_000),
      endsAtAt: new Date(now + 60_000),
    }),
    targetCompany.collection("criteria").doc("quality").set({
      name: "Qualidade",
      evaluationType: "EMPLOYEE",
      active: true,
      position: 0,
    }),
    targetCompany.collection("criteria").doc("leadership").set({
      name: "Liderança",
      evaluationType: "LEADER",
      active: true,
      position: 0,
    }),
    targetCompany.collection("criteria").doc("inactive-criterion").set({
      name: "Critério inativo",
      evaluationType: "EMPLOYEE",
      active: false,
      position: 1,
    }),
  ]);

  const targets = await organizationEvaluationsApi.readOrganizationEvaluationTargets(db, adminUid);
  const targetStore = targets.stores.find((store) => store.storeId === "loja-2");
  assert.equal(targetStore.cycle.id, "open-cycle");
  assert.deepEqual(targetStore.members.map((member) => member.uid).sort(), [employeeUid, leaderUid].sort());
  assert.deepEqual(targetStore.criteria.EMPLOYEE.map((criterion) => criterion.id), ["quality"]);
  assert.deepEqual(targetStore.criteria.LEADER.map((criterion) => criterion.id), ["leadership"]);

  const draft = await organizationEvaluationsApi.saveOrganizationAdminEvaluation(db, adminUid, {
    action: "saveDraft",
    storeId: "loja-2",
    cycleId: "open-cycle",
    targetUid: employeeUid,
    type: "EMPLOYEE",
    comment: "Rascunho administrativo.",
    answers: [{ criterionId: "quality", score: 3 }],
  });
  const draftRef = targetCompany.collection("evaluations").doc(draft.evaluationId);
  assert.equal((await draftRef.get()).get("status"), "DRAFT");
  assert.equal((await draftRef.get()).get("evaluatorName"), "Administradora Matriz");

  const restored = await organizationEvaluationsApi.loadOrganizationAdminDraftAnswers(db, adminUid, {
    storeId: "loja-2",
    evaluationId: draft.evaluationId,
  });
  assert.deepEqual(restored.answers, [{ criterionId: "quality", score: 3 }]);

  const submitted = await organizationEvaluationsApi.saveOrganizationAdminEvaluation(db, adminUid, {
    action: "submit",
    storeId: "loja-2",
    cycleId: "open-cycle",
    targetUid: employeeUid,
    type: "EMPLOYEE",
    evaluationId: draft.evaluationId,
    comment: "Avaliação administrativa.",
    answers: [{ criterionId: "quality", score: 5 }],
  });
  assert.equal(submitted.averageScore, 5);
  assert.equal((await draftRef.get()).get("status"), "SUBMITTED");
  assert.equal((await draftRef.collection("answers").doc("quality").get()).get("score"), 5);
  await assert.rejects(organizationEvaluationsApi.saveOrganizationAdminEvaluation(db, adminUid, {
    action: "submit",
    storeId: "loja-2",
    cycleId: "open-cycle",
    targetUid: employeeUid,
    type: "EMPLOYEE",
    answers: [{ criterionId: "quality", score: 4 }],
  }), (error) => error instanceof invitationsApi.InvitationApiError && error.status === 409);

  const leaderEvaluation = await organizationEvaluationsApi.saveOrganizationAdminEvaluation(db, adminUid, {
    action: "submit",
    storeId: "loja-2",
    cycleId: "open-cycle",
    targetUid: leaderUid,
    type: "LEADER",
    answers: [{ criterionId: "leadership", score: 4 }],
  });
  assert.equal(leaderEvaluation.averageScore, 4);
  assert.equal((await targetCompany.collection("evaluations").doc(leaderEvaluation.evaluationId).get()).get("type"), "LEADER");

  const outsiderUid = `outsider-admin-${randomUUID()}`;
  const outsiderCompanyId = `outside-org-${randomUUID()}`;
  await Promise.all([
    db.collection("userProfiles").doc(outsiderUid).set({ companyId: outsiderCompanyId }),
    db.collection("companies").doc(outsiderCompanyId).set({ organizationId: "another-organization", storeId: "another-store" }),
    db.collection("companies").doc(outsiderCompanyId).collection("members").doc(outsiderUid).set({
      uid: outsiderUid, name: "Administradora externa", role: "ADMIN", status: "ACTIVE", teamIds: [],
    }),
  ]);
  await assert.rejects(organizationEvaluationsApi.readOrganizationEvaluationTargets(db, outsiderUid),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403);
  await assert.rejects(organizationEvaluationsApi.readOrganizationEvaluationTargets(db, `not-admin-${randomUUID()}`),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403);
  await assert.rejects(organizationEvaluationsApi.saveOrganizationAdminEvaluation(db, adminUid, {
    action: "submit",
    storeId: "not-a-store",
    cycleId: "open-cycle",
    targetUid: employeeUid,
    type: "EMPLOYEE",
    answers: [{ criterionId: "quality", score: 4 }],
  }), (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403);

  await targetCompany.collection("cycles").doc("open-cycle").update({ status: "CLOSED" });
  await assert.rejects(organizationEvaluationsApi.saveOrganizationAdminEvaluation(db, adminUid, {
    action: "submit",
    storeId: "loja-2",
    cycleId: "open-cycle",
    targetUid: employeeUid,
    type: "EMPLOYEE",
    answers: [{ criterionId: "quality", score: 4 }],
  }), (error) => error instanceof invitationsApi.InvitationApiError && error.status === 412);
});

test("administrative reports are unlimited, audited and visible only to current team leaders", async () => {
  const fixture = await createOrganizationFixture();
  const adminUid = `report-admin-${randomUUID()}`;
  const secondAdminUid = `report-admin-${randomUUID()}`;
  const leaderUid = `report-leader-${randomUUID()}`;
  const nextLeaderUid = `report-leader-${randomUUID()}`;
  const employeeUid = `report-employee-${randomUUID()}`;
  const targetLeaderUid = `report-target-leader-${randomUUID()}`;
  const inactiveEmployeeUid = `report-inactive-employee-${randomUUID()}`;
  const sourceCompany = db.collection("companies").doc(fixture.sourceCompanyId);
  const targetCompany = db.collection("companies").doc(fixture.targetCompanyId);

  await Promise.all([
    db.collection("userProfiles").doc(adminUid).set({ companyId: fixture.sourceCompanyId }),
    db.collection("userProfiles").doc(secondAdminUid).set({ companyId: fixture.sourceCompanyId }),
    db.collection("userProfiles").doc(leaderUid).set({ companyId: fixture.targetCompanyId }),
    db.collection("userProfiles").doc(nextLeaderUid).set({ companyId: fixture.targetCompanyId }),
    db.collection("userProfiles").doc(employeeUid).set({ companyId: fixture.targetCompanyId }),
    db.collection("userProfiles").doc(targetLeaderUid).set({ companyId: fixture.targetCompanyId }),
    db.collection("userProfiles").doc(inactiveEmployeeUid).set({ companyId: fixture.sourceCompanyId }),
    sourceCompany.collection("members").doc(adminUid).set({
      uid: adminUid, name: "Administradora responsável", role: "ADMIN", status: "ACTIVE", teamIds: [],
    }),
    sourceCompany.collection("members").doc(secondAdminUid).set({
      uid: secondAdminUid, name: "Outra administradora", role: "ADMIN", status: "ACTIVE", teamIds: [],
    }),
    sourceCompany.collection("members").doc(inactiveEmployeeUid).set({
      uid: inactiveEmployeeUid, name: "Colaborador inativo", role: "EMPLOYEE", status: "INACTIVE", teamIds: [],
    }),
    targetCompany.collection("members").doc(leaderUid).set({
      uid: leaderUid, name: "Líder anterior", role: "LEADER", status: "ACTIVE", teamIds: ["target-team"],
    }),
    targetCompany.collection("members").doc(nextLeaderUid).set({
      uid: nextLeaderUid, name: "Líder atual", role: "LEADER", status: "ACTIVE", teamIds: ["new-team"],
    }),
    targetCompany.collection("members").doc(employeeUid).set({
      uid: employeeUid, name: "Colaborador avaliado", role: "EMPLOYEE", status: "ACTIVE", teamIds: ["target-team"],
    }),
    targetCompany.collection("members").doc(targetLeaderUid).set({
      uid: targetLeaderUid, name: "Líder avaliado", role: "LEADER", status: "ACTIVE", teamIds: ["target-team"],
    }),
  ]);

  const directory = await organizationReportsApi.readOrganizationReportDirectory(db, adminUid);
  assert.ok(directory.stores.some((store) => store.members.some((member) =>
    member.uid === employeeUid && member.status === "ACTIVE")));
  assert.ok(directory.stores.some((store) => store.members.some((member) =>
    member.uid === inactiveEmployeeUid && member.status === "INACTIVE")));
  assert.ok(directory.stores.every((store) => store.members.every((member) =>
    member.role === "EMPLOYEE" || member.role === "LEADER")));

  const report = await organizationReportsApi.createOrganizationReport(db, adminUid, {
    targetUid: employeeUid,
    category: "NEGATIVE",
    description: "Relato inicial sobre o atendimento.",
    incidentStoreId: "matriz",
    occurredAt: "2026-10-10",
  });
  await organizationReportsApi.createOrganizationReport(db, adminUid, {
    targetUid: employeeUid,
    category: "POSITIVE",
    description: "Outro relato, sem limite por pessoa.",
    incidentStoreId: "loja-2",
    occurredAt: null,
  });
  const leaderReport = await organizationReportsApi.createOrganizationReport(db, adminUid, {
    targetUid: targetLeaderUid,
    category: "INFORMATIVE",
    description: "Relato sobre uma liderança.",
    incidentStoreId: "loja-2",
    occurredAt: null,
  });

  assert.equal(report.report.reporterUid, adminUid);
  assert.equal(report.report.reporterName, "Administradora responsável");
  assert.equal(report.report.targetStoreId, "loja-2");
  assert.equal(report.report.incidentStoreId, "matriz");
  assert.equal(report.report.category, "NEGATIVE");
  assert.equal(report.report.revisionCount, 1);
  assert.ok(report.report.createdAt);
  assert.equal(report.report.occurredAt.slice(0, 10), "2026-10-10");
  assert.equal(leaderReport.report.targetRole, "LEADER");

  const oldLeaderReports = await organizationReportsApi.readOrganizationReports(db, leaderUid, employeeUid);
  assert.equal(oldLeaderReports.reports.length, 2);
  assert.equal(oldLeaderReports.reports[0].targetUid, employeeUid);
  await assert.rejects(organizationReportsApi.createOrganizationReport(db, leaderUid, {
    targetUid: employeeUid,
    category: "POSITIVE",
    description: "Líder não pode criar relatos.",
    incidentStoreId: "loja-2",
  }), (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403);
  await assert.rejects(organizationReportsApi.readOrganizationReports(db, employeeUid, employeeUid),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403);
  await assert.rejects(organizationReportsApi.createOrganizationReport(db, adminUid, {
    targetUid: adminUid,
    category: "INFORMATIVE",
    description: "Administradores não podem ser alvo de relatos.",
    incidentStoreId: "matriz",
  }), (error) => error instanceof invitationsApi.InvitationApiError && error.status === 404);

  const corrected = await organizationReportsApi.correctOrganizationReport(db, secondAdminUid, {
    reportId: report.report.id,
    category: "INFORMATIVE",
    description: "Descrição retificada com mais contexto.",
    incidentStoreId: "loja-2",
    occurredAt: "2026-10-11",
    reason: "Complemento confirmado.",
  });
  assert.equal(corrected.report.revisionCount, 2);
  assert.equal(corrected.report.description, "Descrição retificada com mais contexto.");
  const revisionPage = await organizationReportsApi.readOrganizationReportRevisions(db, adminUid, report.report.id);
  assert.deepEqual(revisionPage.revisions.map((revision) => revision.revision), [2, 1]);
  assert.equal(revisionPage.revisions[0].changedByName, "Outra administradora");
  assert.equal(revisionPage.revisions[0].reason, "Complemento confirmado.");
  assert.ok(revisionPage.revisions[0].changedAt);
  assert.equal(revisionPage.revisions[1].description, "Relato inicial sobre o atendimento.");

  await targetCompany.collection("members").doc(employeeUid).update({ teamIds: ["new-team"] });
  await assert.rejects(organizationReportsApi.readOrganizationReports(db, leaderUid, employeeUid),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403);
  const newLeaderReports = await organizationReportsApi.readOrganizationReports(db, nextLeaderUid, employeeUid);
  assert.equal(newLeaderReports.reports.length, 2);
  await assert.rejects(organizationReportsApi.readOrganizationReports(db, nextLeaderUid, targetLeaderUid),
    (error) => error instanceof invitationsApi.InvitationApiError && error.status === 403);
});
