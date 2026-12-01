import { NextResponse } from "next/server";
import {
  authenticateInvitationRequest,
  InvitationApiError,
  readInvitationPayload,
} from "@/lib/server/invitations";
import { getAdminFirestore } from "@/lib/server/firebase-admin";
import { readAnnualPdiClosures, sendAnnualPdiClosure } from "@/lib/server/annual-pdi";

export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  try {
    const token = await authenticateInvitationRequest(request);
    const year = new URL(request.url).searchParams.get("year");
    const result = await readAnnualPdiClosures(getAdminFirestore(), token.uid, year);
    return NextResponse.json(result, { headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof InvitationApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: noStoreHeaders });
    }
    console.error("Annual PDI closures could not be loaded.", error);
    return NextResponse.json({ error: "Não foi possível carregar os fechamentos anuais do PDI." }, { status: 500, headers: noStoreHeaders });
  }
}

export async function POST(request: Request) {
  try {
    const token = await authenticateInvitationRequest(request);
    const payload = await readInvitationPayload(request);
    const result = await sendAnnualPdiClosure(getAdminFirestore(), token.uid, payload);
    return NextResponse.json(result, { headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof InvitationApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: noStoreHeaders });
    }
    console.error("Annual PDI closure could not be saved.", error);
    return NextResponse.json({ error: "Não foi possível encaminhar o fechamento anual do PDI." }, { status: 500, headers: noStoreHeaders });
  }
}
