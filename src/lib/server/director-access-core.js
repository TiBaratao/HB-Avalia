function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function hasActiveDirectorGrant(organization, director, uid, emailValue) {
  const email = normalizeEmail(emailValue);
  return Boolean(uid && email
    && organization?.status === "ACTIVE"
    && organization.directorRole === "DIRECTOR"
    && director?.uid === uid
    && director.role === "DIRECTOR"
    && director.status === "ACTIVE"
    && normalizeEmail(director.email) === email);
}

async function checkActiveOrganizationAdmin(read, db, uid, emailValue, organizationId) {
  const email = normalizeEmail(emailValue);
  if (!uid || !email || !organizationId) return false;
  const profileSnapshot = await read(db.collection("userProfiles").doc(uid));
  const companyId = profileSnapshot.get("companyId");
  if (!profileSnapshot.exists || typeof companyId !== "string" || !companyId) return false;

  const companyRef = db.collection("companies").doc(companyId);
  const [organizationSnapshot, companySnapshot, memberSnapshot] = await Promise.all([
    read(db.collection("organizations").doc(organizationId)),
    read(companyRef),
    read(companyRef.collection("members").doc(uid)),
  ]);
  const member = memberSnapshot.data();
  const storeId = companySnapshot.get("storeId");
  if (!organizationSnapshot.exists || organizationSnapshot.get("status") !== "ACTIVE"
    || !companySnapshot.exists || companySnapshot.get("organizationId") !== organizationId
    || typeof storeId !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storeId)
    || !memberSnapshot.exists || member?.uid !== uid || member.status !== "ACTIVE"
    || member.role !== "ADMIN" || normalizeEmail(member.email) !== email) {
    return false;
  }

  const storeSnapshot = await read(
    db.collection("organizations").doc(organizationId).collection("stores").doc(storeId),
  );
  return storeSnapshot.exists
    && storeSnapshot.get("organizationId") === organizationId
    && storeSnapshot.get("storeId") === storeId
    && storeSnapshot.get("companyId") === companyId
    && storeSnapshot.get("status") === "ACTIVE"
    && storeSnapshot.get("companyMappingStatus") === "CONFIRMED";
}

function hasActiveOrganizationAdmin(db, uid, emailValue, organizationId) {
  return checkActiveOrganizationAdmin((ref) => ref.get(), db, uid, emailValue, organizationId);
}

function hasActiveOrganizationAdminTransaction(transaction, db, uid, emailValue, organizationId) {
  return checkActiveOrganizationAdmin((ref) => transaction.get(ref), db, uid, emailValue, organizationId);
}

module.exports = {
  hasActiveDirectorGrant,
  hasActiveOrganizationAdmin,
  hasActiveOrganizationAdminTransaction,
};
