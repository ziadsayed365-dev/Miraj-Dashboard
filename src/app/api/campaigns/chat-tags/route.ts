import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { supabase } from "@/lib/supabase";
import { dropReportCache } from "@/lib/reports/cache";

export const dynamic = "force-dynamic";

// Set the Meta campaigns a chat tag (e.g. "Chat-Ihram") maps to. Replaces the
// whole set for that tag: pass every campaign id the tag should cover; pass an
// empty list to unmap it. The Campaigns P&L then rolls those campaigns' spend
// and the tagged orders into one group row (see src/lib/reports/chat-campaigns).
export async function POST(request: NextRequest) {
  const role = verifySessionToken(request.cookies.get(SESSION_COOKIE_NAME)?.value, process.env.SESSION_SECRET);
  if (role !== "owner") {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 403 });
  }

  const body = await request.json();
  const tag = typeof body.tag === "string" ? body.tag.trim() : "";
  if (!tag) {
    return NextResponse.json({ ok: false, error: "A tag is required" }, { status: 400 });
  }
  if (!Array.isArray(body.campaignIds) || body.campaignIds.some((c: unknown) => typeof c !== "string")) {
    return NextResponse.json({ ok: false, error: "campaignIds must be an array of strings" }, { status: 400 });
  }
  const campaignIds = [...new Set((body.campaignIds as string[]).map((s) => s.trim()).filter(Boolean))];

  try {
    // Replace the mapping for this tag wholesale.
    const { error: delErr } = await supabase.from("chat_campaign_tags").delete().eq("tag", tag);
    if (delErr) throw new Error(`Failed to clear existing mapping: ${delErr.message}`);

    if (campaignIds.length > 0) {
      const { error: insErr } = await supabase
        .from("chat_campaign_tags")
        .insert(campaignIds.map((meta_campaign_id) => ({ tag, meta_campaign_id })));
      if (insErr) throw new Error(`Failed to save mapping: ${insErr.message}`);
    }

    // The Campaigns P&L is cached; drop it so the new grouping shows at once.
    dropReportCache();

    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "unknown error" }, { status: 500 });
  }
}
