import { InvitationApiError } from "./invitation-errors.js";

const ORGANIZATION_ID = "hipermercado-baratao";
const STORE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COMPANY_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

function isOperationalStore(store, storeId) {
  return store.organizationId === ORGANIZATION_ID
    && store.storeId === storeId
    && store.status === "ACTIVE"
    && store.companyMappingStatus === "CONFIRMED"
    && typeof store.name === "string"
    && Boolean(store.name.trim())
    && typeof store.companyId === "string"
    && COMPANY_ID_PATTERN.test(store.companyId);
}

async function getOrganizationMemberAccess(db, uid) {
  if (!uid) throw new InvitationApiError("Acesso organizacional não autorizado.", 403);

  const organizationRef = db.collection("organizations").doc(ORGANIZATION_ID);
  const [organizationSnapshot, profileSnapshot, storeSnapshot] = await Promise.all([
    organizationRef.get(),
    db.collection("userProfiles").doc(uid).get(),
    organizationRef.collection("stores").get(),
  ]);
  if (!organizationSnapshot.exists || organizationSnapshot.get("status") !== "ACTIVE") {
    throw new InvitationApiError("A organização não está ativa.", 403);
  }

  const profileCompanyId = profileSnapshot.get("companyId");
  if (typeof profileCompanyId !== "string" || !COMPANY_ID_PATTERN.test(profileCompanyId)) {
    throw new InvitationApiError("Acesso organizacional não autorizado.", 403);
  }

  const stores = storeSnapshot.docs.flatMap((snapshot) => {
    const store = snapshot.data();
    if (store.status !== "ACTIVE" || store.companyMappingStatus !== "CONFIRMED") return [];
    if (!isOperationalStore(store, snapshot.id) || !STORE_ID_PATTERN.test(snapshot.id)) {
      throw new InvitationApiError(`O vínculo da loja ${snapshot.id} não está consistente.`, 409);
    }
    return [{
      storeId: snapshot.id,
      name: store.name.trim(),
      companyId: store.companyId,
      ref: db.collection("companies").doc(store.companyId),
    }];
  });
  if (!stores.length) throw new InvitationApiError("Não há lojas ativas disponíveis.", 403);

  const companySnapshots = await Promise.all(stores.map((store) => store.ref.get()));
  stores.forEach((store, index) => {
    const company = companySnapshots[index];
    if (!company.exists || company.get("organizationId") !== ORGANIZATION_ID
      || company.get("storeId") !== store.storeId) {
      throw new InvitationApiError(`A empresa da loja ${store.storeId} não confirma o vínculo organizacional.`, 409);
    }
  });

  const sourceStore = stores.find((store) => store.companyId === profileCompanyId);
  if (!sourceStore) throw new InvitationApiError("Acesso organizacional não autorizado.", 403);
  const memberSnapshot = await sourceStore.ref.collection("members").doc(uid).get();
  const memberRole = memberSnapshot.get("role");
  if (!memberSnapshot.exists || memberSnapshot.get("status") !== "ACTIVE"
    || (memberRole !== "ADMIN" && memberRole !== "LEADER" && memberRole !== "EMPLOYEE")) {
    throw new InvitationApiError("Acesso organizacional não autorizado.", 403);
  }

  return {
    sourceStore,
    stores: stores.sort((first, second) => first.name.localeCompare(second.name, "pt-BR")),
    name: typeof memberSnapshot.get("name") === "string" ? memberSnapshot.get("name") : "",
    role: memberRole,
    teamIds: Array.isArray(memberSnapshot.get("teamIds"))
      ? memberSnapshot.get("teamIds").filter((teamId) => typeof teamId === "string")
      : [],
  };
}

export {
  getOrganizationMemberAccess,
  isOperationalStore,
  ORGANIZATION_ID,
};
