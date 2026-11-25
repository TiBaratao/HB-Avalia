export function hasActiveDirectorGrant(
  organization: Record<string, unknown> | undefined,
  director: Record<string, unknown> | undefined,
  uid: string,
  email: unknown,
): boolean;

export function hasActiveOrganizationAdmin(
  db: FirebaseFirestore.Firestore,
  uid: string,
  email: unknown,
  organizationId: string,
): Promise<boolean>;

export function hasActiveOrganizationAdminTransaction(
  transaction: FirebaseFirestore.Transaction,
  db: FirebaseFirestore.Firestore,
  uid: string,
  email: unknown,
  organizationId: string,
): Promise<boolean>;
