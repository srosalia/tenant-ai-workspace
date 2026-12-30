import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/context";
import { sessionDatabase, demoMode } from "@/lib/supabase";
import { SupabaseWorkspaceStore } from "@/lib/store";

export async function GET(request: Request) {
  try {
    if (demoMode()) return new NextResponse(null, { status: 404 });
    const { client } = await sessionDatabase(request);
    const tenants = await new SupabaseWorkspaceStore(client).listVisibleTenants();
    return NextResponse.json({ tenants }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
