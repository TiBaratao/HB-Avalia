import { NextResponse } from "next/server";
import {
  authenticateInvitationRequest,
  InvitationApiError,
  readInvitationPayload,
} from "@/lib/server/invitations";
import {
  loadOrganizationAdminDraftAnswers,
  readOrganizationEvaluationTargets,
  saveOrganizationAdminEvaluation,
} from "@/lib/server/organization-evaluations";
import { getAdminFirestore } from "@/lib/server/firebase-admin";

export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  try {
    const token = await authenticateInvitationRequest(request);
    const result = await readOrganizationEvaluationTargets(getAdminFirestore(), token.uid);
    return NextResponse.json(result, { headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof InvitationApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: noStoreHeaders });
    }
    console.error("Organization evaluation targets could not be loaded.", error);
    return NextResponse.json({ error: "Não foi possível carregar as pessoas para avaliação." }, { status: 500, headers: noStoreHeaders });
  }
}

export async function POST(request: Request) {
  try {
    const token = await authenticateInvitationRequest(request);
    const payload = await readInvitationPayload(request);
    const db = getAdminFirestore();
    const result = payload.action === "loadDraft"
      ? await loadOrganizationAdminDraftAnswers(db, token.uid, payload)
      : await saveOrganizationAdminEvaluation(db, token.uid, payload);
    return NextResponse.json(result, { headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof InvitationApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: noStoreHeaders });
    }
    console.error("Organization evaluation could not be saved.", error);
    return NextResponse.json({ error: "Não foi possível salvar a avaliação." }, { status: 500, headers: noStoreHeaders });
  }
}
