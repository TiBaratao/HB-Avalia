import type { Firestore } from "firebase-admin/firestore";

export declare const ORGANIZATION_ID: string;

export interface OrganizationStore {
  storeId: string;
  name: string;
  companyId: string;
  ref: FirebaseFirestore.DocumentReference;
}

export interface OrganizationMemberAccess {
  sourceStore: OrganizationStore;
  stores: OrganizationStore[];
  name: string;
  role: "ADMIN" | "LEADER" | "EMPLOYEE";
  teamIds: string[];
}

export declare function isOperationalStore(store: FirebaseFirestore.DocumentData, storeId: string): boolean;
export declare function getOrganizationMemberAccess(db: Firestore, uid: string): Promise<OrganizationMemberAccess>;
