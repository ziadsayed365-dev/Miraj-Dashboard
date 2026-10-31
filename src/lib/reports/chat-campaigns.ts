import "server-only";
import { supabase } from "@/lib/supabase";

// Chat / Messages-campaign attribution by Shopify order tag.
//
// Click-to-chat ads (Meta "Messages" objective) close the sale in a chat, not
// on the website, so they leave no ad click in Shopify's customer journey and
// shopify-attribution.ts can't credit them. The owner tags those orders by hand
// (e.g. "Chat-Ihram"), and chat_campaign_tags maps each tag to the Meta
// campaign(s) whose spend belongs with them. In the Campaigns P&L both the
// tagged orders and that spend collapse into one group row (key `chat:<tag>`),
// and the tag WINS over any last-click attribution the order might also carry.

// A chat tag is any order tag beginning with "chat" (case-insensitive). Kept in
// step with the chat_order_tags view's filter in the migration.
export function isChatTag(tag: string): boolean {
  return /^\s*chat/i.test(tag);
}

// Case/space-insensitive key, so "Chat-Ihram" and "chat-ihram" are one group.
export function chatTagKey(tag: string): string {
  return tag.trim().toLowerCase();
}

// The P&L group key a chat tag collapses into.
export function chatGroupKey(tagKey: string): string {
  return `chat:${tagKey}`;
}

export function isChatGroupKey(key: string | null): key is string {
  return typeof key === "string" && key.startsWith("chat:");
}

// Human label for a chat group row, from an example of the tag as the owner
// typed it: "Chat-Ihram" -> "Ihram — Messages (chat)".
export function chatGroupLabel(displayTag: string): string {
  const rest = displayTag.trim().replace(/^chat[\s_:-]*/i, "").trim();
  return `${rest || displayTag.trim()} — Messages (chat)`;
}

export type ChatMapping = {
  // canonical tag key -> the Meta campaign ids whose spend rolls into the group
  tagToCampaigns: Map<string, Set<string>>;
  // Meta campaign id -> the tag key it belongs to (a campaign maps to one group)
  campaignToTag: Map<string, string>;
  // canonical tag key -> a representative tag string as the owner typed it
  displayTag: Map<string, string>;
  // the exact tag strings stored in the mapping, to match orders.tags on
  exactTags: string[];
};

export async function loadChatMapping(): Promise<ChatMapping> {
  const { data, error } = await supabase.from("chat_campaign_tags").select("tag, meta_campaign_id");
  if (error) throw new Error(`Failed to read chat campaign tags: ${error.message}`);

  const tagToCampaigns = new Map<string, Set<string>>();
  const campaignToTag = new Map<string, string>();
  const displayTag = new Map<string, string>();
  const exactTags = new Set<string>();

  for (const row of (data ?? []) as { tag: string; meta_campaign_id: string | number }[]) {
    const key = chatTagKey(row.tag);
    const campaignId = String(row.meta_campaign_id);
    if (!tagToCampaigns.has(key)) tagToCampaigns.set(key, new Set());
    tagToCampaigns.get(key)!.add(campaignId);
    campaignToTag.set(campaignId, key);
    if (!displayTag.has(key)) displayTag.set(key, row.tag);
    exactTags.add(row.tag);
  }

  return { tagToCampaigns, campaignToTag, displayTag, exactTags: [...exactTags] };
}

export type ChatTagUsage = { tag: string; orders: number; campaignIds: string[] };
export type ChatCampaignOption = { campaignId: string; campaignName: string | null };

// Everything the mapping UI needs: every chat tag (in use on orders OR already
// mapped) with its current campaigns, and the pickable Meta campaigns.
export async function getChatTagSettings(): Promise<{ tags: ChatTagUsage[]; options: ChatCampaignOption[] }> {
  const [usage, mapping, campaigns] = await Promise.all([
    supabase.from("chat_order_tags").select("tag, orders"),
    supabase.from("chat_campaign_tags").select("tag, meta_campaign_id"),
    supabase.from("meta_campaigns").select("campaign_id, campaign_name"),
  ]);
  if (usage.error) throw new Error(`Failed to read chat tags in use: ${usage.error.message}`);
  if (mapping.error) throw new Error(`Failed to read chat tag mapping: ${mapping.error.message}`);
  if (campaigns.error) throw new Error(`Failed to read campaigns: ${campaigns.error.message}`);

  const byTag = new Map<string, string[]>();
  for (const row of (mapping.data ?? []) as { tag: string; meta_campaign_id: string | number }[]) {
    const list = byTag.get(row.tag) ?? [];
    list.push(String(row.meta_campaign_id));
    byTag.set(row.tag, list);
  }

  // A mapped tag with no current orders must still be listed so it stays editable.
  const ordersByTag = new Map<string, number>();
  for (const row of (usage.data ?? []) as { tag: string; orders: number }[]) ordersByTag.set(row.tag, row.orders);
  const allTags = new Set<string>([...ordersByTag.keys(), ...byTag.keys()]);

  const tags: ChatTagUsage[] = [...allTags]
    .map((tag) => ({ tag, orders: ordersByTag.get(tag) ?? 0, campaignIds: byTag.get(tag) ?? [] }))
    .sort((a, b) => b.orders - a.orders || a.tag.localeCompare(b.tag));

  const options: ChatCampaignOption[] = (
    (campaigns.data ?? []) as { campaign_id: string | number; campaign_name: string | null }[]
  )
    .map((c) => ({ campaignId: String(c.campaign_id), campaignName: c.campaign_name }))
    .sort((a, b) => (a.campaignName ?? "").localeCompare(b.campaignName ?? ""));

  return { tags, options };
}
