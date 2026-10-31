-- Chat / Messages-campaign attribution by Shopify order tag.
--
-- Click-to-chat (Messages objective) ads never leave an ad click in Shopify's
-- customer journey - the sale closes in Messenger/WhatsApp/DM, not on the site -
-- so shopify-attribution.ts can't credit them. The owner instead tags each such
-- order by hand in Shopify (e.g. "Chat-Ihram"), and that tag is mapped here to
-- the Meta campaign(s) whose spend belongs with those orders.

-- The order's Shopify tags, synced verbatim by shopify-orders.ts.
alter table orders add column if not exists tags text[];

-- One row per (tag, Meta campaign). A tag maps to SEVERAL campaigns on purpose:
-- a category's Messages campaigns are split in Meta by date and sub-type
-- (e.g. "Ihram - Messages - 24/10", "- 25/10", "Ihram Kids - Messages - 24/10"),
-- and their spend should roll up into one Campaigns P&L row alongside the
-- tagged orders. meta_campaign_id is text to match ad_spend.campaign_id.
create table if not exists chat_campaign_tags (
  id bigint generated always as identity primary key,
  tag text not null,
  meta_campaign_id text not null,
  created_at timestamptz not null default now(),
  unique (tag, meta_campaign_id)
);
create index if not exists chat_campaign_tags_tag_idx on chat_campaign_tags (tag);

-- The distinct chat tags actually in use on orders, with how many orders carry
-- each - drives the mapping UI (unmapped tags are shown so they can be bound).
-- A "chat tag" is any order tag beginning with "chat" (case-insensitive).
create or replace view chat_order_tags as
select tag, count(*)::int as orders
from (select unnest(tags) as tag from orders) s
where tag ~* '^\s*chat'
group by tag;

-- Distinct Meta campaigns (id + most recent name) that have recorded spend -
-- the pick list for the mapping UI.
create or replace view meta_campaigns as
select distinct on (campaign_id) campaign_id, campaign_name
from ad_spend
where source = 'meta' and campaign_id is not null
order by campaign_id, date desc;
