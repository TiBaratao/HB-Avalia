import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

const projectId = process.env.GCLOUD_PROJECT || "demo-hb-avalia";
const currentYear = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", year: "numeric" }).format(new Date()));
const currentMonth = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", month: "numeric" }).format(new Date()));
const closedYear = currentYear - 1;
let app;
let db;
let annualPdiApi;
let monthlyPdiApi;
let scoring;

before(async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^(localhost|127\.0\.0\.1):\d+$/, "Tests require the local Firestore emulator.");
  assert.ok(projectId.startsWith("demo-"), "Tests refuse to run outside a demo Firebase project.");
  const { initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  app = initializeApp({ projectId }, "annual-pdi-test");
  db = getFirestore(app);
  annualPdiApi = await import("../src/lib/server/annual-pdi.ts");
  monthlyPdiApi = await import("../src/lib/server/monthly-pdi.ts");
  scoring = await import("../functions/promotion-scoring.js");
});

after(async () => {
  const { deleteApp } = await import("firebase-admin/app");
  if (app) await deleteApp(app);
});

async function createFixture() {
  const companyId = `annual-store-${randomUUID()}`;
  const leaderId = `leader-${randomUUID()}`;
  const employeeId = `employee-${randomUUID()}`;
  const outsideLeaderId = `outside-leader-${randomUUID()}`;
  const adminId = `admin-${randomUUID()}`;
  const otherCompanyId = `annual-other-store-${randomUUID()}`;
  const otherAdminId = `admin-${randomUUID()}`;
  const company = db.collection("companies").doc(companyId);
  const otherCompany = db.collection("companies").doc(otherCompanyId);
  const organization = db.collection("organizations").doc("annual-pdi-test-org");
  await Promise.all([
    organization.set({ name: "Organização de teste", status: "ACTIVE" }),
    company.set({ name: "Tenant técnico", organizationId: "annual-pdi-test-org", storeId: "loja-teste" }),
    otherCompany.set({ name: "Tenant outra", organizationId: "annual-pdi-test-org", storeId: "outra-loja" }),
    organization.collection("stores").doc("loja-teste").set({
      organizationId: "annual-pdi-test-org", storeId: "loja-teste", companyId,
      name: "Loja teste", status: "ACTIVE", companyMappingStatus: "CONFIRMED",
    }),
    organization.collection("stores").doc("outra-loja").set({
      organizationId: "annual-pdi-test-org", storeId: "outra-loja", companyId: otherCompanyId,
      name: "Outra loja", status: "ACTIVE", companyMappingStatus: "CONFIRMED",
    }),
    db.collection("userProfiles").doc(leaderId).set({ companyId }),
    db.collection("userProfiles").doc(employeeId).set({ companyId }),
    db.collection("userProfiles").doc(outsideLeaderId).set({ companyId }),
    db.collection("userProfiles").doc(adminId).set({ companyId }),
    db.collection("userProfiles").doc(otherAdminId).set({ companyId: otherCompanyId }),
    company.collection("members").doc(leaderId).set({
      uid: leaderId, name: "Liderança atual", role: "LEADER", status: "ACTIVE", teamIds: ["equipe-1"],
    }),
    company.collection("members").doc(employeeId).set({
      uid: employeeId, name: "Colaborador teste", role: "EMPLOYEE", status: "ACTIVE", teamIds: ["equipe-1"],
    }),
    company.collection("members").doc(outsideLeaderId).set({
      uid: outsideLeaderId, name: "Outra liderança", role: "LEADER", status: "ACTIVE", teamIds: ["equipe-2"],
    }),
    company.collection("members").doc(adminId).set({
      uid: adminId, name: "Admin loja", role: "ADMIN", status: "ACTIVE", teamIds: [],
    }),
    otherCompany.collection("members").doc(otherAdminId).set({
      uid: otherAdminId, name: "Admin outra loja", role: "ADMIN", status: "ACTIVE", teamIds: [],
    }),
  ]);
  return { company, companyId, leaderId, employeeId, outsideLeaderId, adminId, otherCompany, otherAdminId };
}

function monthlyPayload(employeeId, percentage) {
  return {
    employeeId, year: 1999, month: 12,
    indicators: scoring.PROMOTION_INDICATORS.map(({ id }) => ({ id, percentage })),
    competencies: scoring.PROMOTION_COMPETENCIES.map(({ id }) => ({ id, score: 3 })),
  };
}

function scoreForPercentage(percentage) {
  return scoring.calculatePromotionEvaluationResult(
    scoring.PROMOTION_INDICATORS.map(({ id }) => ({ id, percentage })),
    scoring.PROMOTION_COMPETENCIES.map(({ id }) => ({ id, score: 3 })),
  );
}

test("sends an immutable annual snapshot and explicit resends append a revision", async () => {
  const fixture = await createFixture();
  await assert.rejects(
    annualPdiApi.sendAnnualPdiClosure(db, fixture.leaderId, { employeeId: fixture.employeeId, year: currentYear }),
    (error) => error.status === 412,
    "the current year cannot be sent before it closes",
  );
  await Promise.all([
    fixture.company.collection("developmentPlans").doc(fixture.employeeId).set({ status: "ACTIVE", targetPosition: "Cargo seguinte" }),
    fixture.company.collection("promotionRequests").doc("existing-promotion").set({ status: "PENDING", employeeId: fixture.employeeId }),
  ]);
  const firstResult = scoreForPercentage(50);
  const monthlyRef = fixture.company.collection("monthlyPdi").doc(`${fixture.employeeId}_${closedYear}_01`);
  await monthlyRef.set({
    employeeId: fixture.employeeId,
    employeeName: "Colaborador teste",
    leaderId: fixture.leaderId,
    leaderName: "Liderança atual",
    companyId: fixture.companyId,
    year: closedYear,
    month: 1,
    indicators: firstResult.indicators,
    competencies: firstResult.competencies,
    result: firstResult,
    revision: 1,
    revisionCount: 1,
    submittedAt: new Date(`${closedYear}-01-31T23:59:59.000Z`),
    createdAt: new Date(`${closedYear}-01-31T23:59:59.000Z`),
  });
  const first = await annualPdiApi.sendAnnualPdiClosure(db, fixture.leaderId, {
    employeeId: fixture.employeeId, year: closedYear,
  });
  assert.equal(first.average, firstResult.finalScore);
  assert.equal(first.coverage, 1);
  assert.equal(first.revision, 1);
  assert.equal(first.storeName, "Loja teste");

  const secondResult = scoreForPercentage(20);
  await monthlyRef.update({ indicators: secondResult.indicators, competencies: secondResult.competencies, result: secondResult });
  await assert.rejects(
    annualPdiApi.sendAnnualPdiClosure(db, fixture.leaderId, { employeeId: fixture.employeeId, year: closedYear }),
    (error) => error.status === 409,
  );

  const stored = await fixture.company.collection("annualPdiClosures").doc(`${fixture.employeeId}_${closedYear}`).get();
  assert.equal(stored.get("months")[0].average, firstResult.finalScore, "the sent snapshot does not change when a monthly PDI is edited");
  const second = await annualPdiApi.sendAnnualPdiClosure(db, fixture.leaderId, {
    employeeId: fixture.employeeId, year: closedYear, resend: true,
  });
  assert.equal(second.average, secondResult.finalScore);
  assert.equal(second.revision, 2);
  const revisions = await fixture.company.collection("annualPdiClosures")
    .doc(`${fixture.employeeId}_${closedYear}`).collection("revisions").get();
  assert.equal(revisions.size, 2);
  assert.equal(revisions.docs.find((revision) => revision.id === "000001").get("months")[0].average, firstResult.finalScore);
  assert.equal(revisions.docs.find((revision) => revision.id === "000002").get("months")[0].average, secondResult.finalScore);
  assert.equal((await fixture.company.collection("developmentPlans").doc(fixture.employeeId).get()).get("status"), "ACTIVE");
  assert.equal((await fixture.company.collection("promotionRequests").doc("existing-promotion").get()).get("status"), "PENDING");

  const adminView = await annualPdiApi.readAnnualPdiClosures(db, fixture.adminId, String(closedYear));
  assert.equal(adminView.closures.length, 1);
  assert.equal(adminView.closures[0].average, secondResult.finalScore);
  const otherStoreView = await annualPdiApi.readAnnualPdiClosures(db, fixture.otherAdminId, String(closedYear));
  assert.equal(otherStoreView.closures.length, 0);
});

test("enforces current leader team scope and denies other roles from sending or reading", async () => {
  const fixture = await createFixture();
  const deniedEmployee = `employee-${randomUUID()}`;
  await Promise.all([
    fixture.company.collection("members").doc(deniedEmployee).set({
      uid: deniedEmployee, name: "Outra equipe", role: "EMPLOYEE", status: "ACTIVE", teamIds: ["equipe-3"],
    }),
    db.collection("userProfiles").doc(deniedEmployee).set({ companyId: fixture.companyId }),
  ]);

  await assert.rejects(
    monthlyPdiApi.saveMonthlyPdi(db, fixture.leaderId, monthlyPayload(deniedEmployee, 50)),
    (error) => error.status === 403,
  );
  await assert.rejects(
    annualPdiApi.sendAnnualPdiClosure(db, fixture.leaderId, { employeeId: deniedEmployee, year: closedYear }),
    (error) => error.status === 403,
  );
  await assert.rejects(
    annualPdiApi.sendAnnualPdiClosure(db, fixture.leaderId, { employeeId: fixture.adminId, year: closedYear }),
    (error) => error.status === 403,
  );
  await assert.rejects(
    monthlyPdiApi.saveMonthlyPdi(db, fixture.adminId, monthlyPayload(fixture.employeeId, 50)),
    (error) => error.status === 403,
  );
  await assert.rejects(
    monthlyPdiApi.saveMonthlyPdi(db, fixture.employeeId, monthlyPayload(fixture.employeeId, 50)),
    (error) => error.status === 403,
  );
  await assert.rejects(
    annualPdiApi.sendAnnualPdiClosure(db, fixture.adminId, { employeeId: fixture.employeeId, year: closedYear }),
    (error) => error.status === 403,
  );
  await assert.rejects(
    annualPdiApi.readAnnualPdiClosures(db, fixture.employeeId, String(closedYear)),
    (error) => error.status === 403,
  );

  await fixture.company.collection("members").doc(fixture.employeeId).update({ teamIds: ["equipe-2"] });
  const afterTeamChange = await annualPdiApi.readAnnualPdiClosures(db, fixture.leaderId, String(closedYear));
  assert.equal(afterTeamChange.summaries.some((item) => item.employee.uid === fixture.employeeId), false);
  await assert.rejects(
    annualPdiApi.sendAnnualPdiClosure(db, fixture.leaderId, { employeeId: fixture.employeeId, year: closedYear }),
    (error) => error.status === 403,
  );
  await assert.rejects(
    monthlyPdiApi.saveMonthlyPdi(db, fixture.leaderId, monthlyPayload(fixture.employeeId, 50)),
    (error) => error.status === 403,
  );
});

test("assigns monthly PDI to the current Sao Paulo month and preserves corrections", async () => {
  const fixture = await createFixture();
  const first = await monthlyPdiApi.saveMonthlyPdi(db, fixture.leaderId, monthlyPayload(fixture.employeeId, 50));
  assert.equal(first.revision, 1);
  assert.equal(first.score, scoreForPercentage(50).finalScore);
  const recordRef = fixture.company.collection("monthlyPdi").doc(`${fixture.employeeId}_${currentYear}_${String(currentMonth).padStart(2, "0")}`);
  const saved = await recordRef.get();
  assert.equal(saved.get("year"), currentYear, "client-supplied year is ignored");
  assert.equal(saved.get("month"), currentMonth, "client-supplied month is ignored");

  const correction = await monthlyPdiApi.saveMonthlyPdi(db, fixture.leaderId, monthlyPayload(fixture.employeeId, 20));
  assert.equal(correction.revision, 2);
  const revisions = await recordRef.collection("revisions").get();
  assert.equal(revisions.size, 1);
  assert.equal(revisions.docs[0].get("result").finalScore, first.score);
});
