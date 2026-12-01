import { NextResponse } from "next/server";
import {
  authenticateInvitationRequest,
  InvitationApiError,
  readInvitationPayload,
} from "@/lib/server/invitations";
import { getAdminFirestore } from "@/lib/server/firebase-admin";
import { saveMonthlyPdi } from "@/lib/server/monthly-pdi";

export const runtime = "nodejs";
const noStoreHeaders = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  try {
    const token = await authenticateInvitationRequest(request);
    const payload = await readInvitationPayload(request);
    const result = await saveMonthlyPdi(getAdminFirestore(), token.uid, payload);
    return NextResponse.json(result, { status: 200, headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof InvitationApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: noStoreHeaders });
    }
    console.error("Monthly PDI could not be saved.", error);
    return NextResponse.json({ error: "Não foi possível salvar o PDI mensal." }, { status: 500, headers: noStoreHeaders });
  }
}
