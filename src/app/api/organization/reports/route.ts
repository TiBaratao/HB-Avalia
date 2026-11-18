import { NextResponse } from "next/server";
import {
  authenticateInvitationRequest,
  InvitationApiError,
  readInvitationPayload,
} from "@/lib/server/invitations";
import {
  correctOrganizationReport,
  createOrganizationReport,
  readOrganizationReportDirectory,
  readOrganizationReportRevisions,
  readOrganizationReports,
} from "@/lib/server/organization-reports";
import { getAdminFirestore } from "@/lib/server/firebase-admin";

export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };

function optionalNumber(value: string | null) {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export async function GET(request: Request) {
  try {
    const token = await authenticateInvitationRequest(request);
    const search = new URL(request.url).searchParams;
    const db = getAdminFirestore();
    const view = search.get("view");
    const result = view === "directory"
      ? await readOrganizationReportDirectory(db, token.uid)
      : view === "history"
        ? await readOrganizationReportRevisions(
          db,
          token.uid,
          search.get("reportId") ?? "",
          optionalNumber(search.get("cursorRevision")),
        )
        : await readOrganizationReports(
          db,
          token.uid,
          search.get("targetUid") ?? "",
          optionalNumber(search.get("cursorCreatedAt")),
          search.get("cursorId") ?? undefined,
        );
    return NextResponse.json(result, { headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof InvitationApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: noStoreHeaders });
    }
    console.error("Organization reports could not be loaded.", error);
    return NextResponse.json({ error: "Não foi possível carregar os relatos administrativos." }, { status: 500, headers: noStoreHeaders });
  }
}

export async function POST(request: Request) {
  try {
    const token = await authenticateInvitationRequest(request);
    const payload = await readInvitationPayload(request);
    const db = getAdminFirestore();
    const result = payload.action === "create"
      ? await createOrganizationReport(db, token.uid, payload)
      : payload.action === "correct"
        ? await correctOrganizationReport(db, token.uid, payload)
        : (() => { throw new InvitationApiError("Ação de relato inválida.", 400); })();
    return NextResponse.json(result, { headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof InvitationApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: noStoreHeaders });
    }
    console.error("Organization report could not be saved.", error);
    return NextResponse.json({ error: "Não foi possível salvar o relato administrativo." }, { status: 500, headers: noStoreHeaders });
  }
}
