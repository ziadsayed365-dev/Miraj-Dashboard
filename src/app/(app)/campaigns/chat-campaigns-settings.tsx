"use client";

import { useMemo, useState } from "react";

export type ChatTagRow = {
  tag: string;
  orders: number; // orders currently carrying this tag (all time)
  campaignIds: string[]; // Meta campaigns it's mapped to
};

export type CampaignOption = { campaignId: string; campaignName: string | null };

// Binds each "Chat-…" order tag to the Meta campaigns whose spend belongs with
// it. The P&L then shows one row per tag: the campaigns' spend and the tagged
// orders together. Unmapped tags are flagged until they're bound.
export function ChatCampaignsSettings({ tags, options }: { tags: ChatTagRow[]; options: CampaignOption[] }) {
  const nameOf = useMemo(() => new Map(options.map((o) => [o.campaignId, o.campaignName])), [options]);
  const [rows, setRows] = useState(tags);

  if (tags.length === 0) {
    return (
      <section className="rounded-lg border border-gray-200 bg-white p-4">
        <Header />
        <p className="mt-2 text-xs text-gray-400">
          No orders carry a <code className="rounded bg-gray-100 px-1">Chat-…</code> tag yet. Tag a Messages-campaign order in
          Shopify (e.g. <code className="rounded bg-gray-100 px-1">Chat-Ihram</code>) and it will appear here to map.
        </p>
      </section>
    );
  }

  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <Header />
      <div className="mt-3 divide-y divide-gray-100">
        {rows.map((row) => (
          <TagRow
            key={row.tag}
            row={row}
            options={options}
            nameOf={nameOf}
            onSaved={(campaignIds) => setRows((r) => r.map((x) => (x.tag === row.tag ? { ...x, campaignIds } : x)))}
          />
        ))}
      </div>
    </section>
  );
}

function Header() {
  return (
    <div>
      <h2 className="text-sm font-semibold text-gray-900">Chat / Messages campaigns</h2>
      <p className="text-xs text-gray-400">
        Click-to-chat orders carry no ad click, so you tag them in Shopify. Map each tag to the Meta Messages campaign(s) it
        belongs to — their spend and the tagged orders then show as one row in the P&amp;L above. A tag wins over any automatic
        attribution on the same order.
      </p>
    </div>
  );
}

function TagRow({
  row,
  options,
  nameOf,
  onSaved,
}: {
  row: ChatTagRow;
  options: CampaignOption[];
  nameOf: Map<string, string | null>;
  onSaved: (campaignIds: string[]) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>(row.campaignIds);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mapped = row.campaignIds;
  const label = (id: string) => nameOf.get(id) ?? `Campaign ${id}`;

  const q = query.trim().toLowerCase();
  const visible = options.filter(
    (o) => !q || (o.campaignName ?? "").toLowerCase().includes(q) || o.campaignId.includes(q)
  );

  function toggle(id: string) {
    setDraft((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]));
  }

  async function save(next: string[]) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/campaigns/chat-tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tag: row.tag, campaignIds: next }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error ?? "Failed");
      onSaved(next);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs text-gray-800" dir="auto">
            {row.tag}
          </span>
          <span className="text-[11px] text-gray-400">
            {row.orders} {row.orders === 1 ? "order" : "orders"}
          </span>
          {mapped.length === 0 && (
            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium uppercase text-amber-700">Not mapped</span>
          )}
        </div>
        {!editing && (
          <button
            type="button"
            onClick={() => {
              setDraft(row.campaignIds);
              setQuery("");
              setEditing(true);
            }}
            className="rounded border border-gray-300 px-2 py-0.5 text-[11px] text-gray-600 hover:bg-gray-50"
          >
            {mapped.length === 0 ? "Map campaigns" : "Edit"}
          </button>
        )}
      </div>

      {!editing && mapped.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {mapped.map((id) => (
            <li key={id} className="rounded border border-gray-200 bg-gray-50 px-2 py-0.5 text-[11px] text-gray-700">
              {label(id)}
            </li>
          ))}
        </ul>
      )}

      {editing && (
        <div className="mt-2 space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-2">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter campaigns by name or id…"
            className="w-full max-w-sm rounded border border-gray-300 px-2 py-1 text-xs"
          />
          <div className="max-h-56 space-y-0.5 overflow-y-auto rounded border border-gray-200 bg-white p-1">
            {visible.map((o) => (
              <label key={o.campaignId} className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 text-xs hover:bg-gray-50">
                <input type="checkbox" checked={draft.includes(o.campaignId)} onChange={() => toggle(o.campaignId)} className="mt-0.5" />
                <span>
                  <span className="text-gray-800">{o.campaignName ?? "(unnamed campaign)"}</span>
                  <span className="ml-1 text-[10px] text-gray-400">{o.campaignId}</span>
                </span>
              </label>
            ))}
            {visible.length === 0 && <div className="px-1.5 py-1 text-xs text-gray-400">No campaigns match.</div>}
          </div>
          {/* Mapped ids that aren't in the pick list (no recorded spend yet). */}
          {draft.filter((id) => !options.some((o) => o.campaignId === id)).length > 0 && (
            <p className="text-[11px] text-gray-400">
              Also mapped (no spend recorded yet): {draft.filter((id) => !options.some((o) => o.campaignId === id)).join(", ")}
            </p>
          )}
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => save(draft)}
              className="rounded bg-gray-900 px-2 py-0.5 text-[11px] text-white disabled:opacity-40"
            >
              Save
            </button>
            {mapped.length > 0 && (
              <button type="button" disabled={busy} onClick={() => save([])} className="text-[11px] text-red-600">
                Unmap
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft(row.campaignIds);
                setEditing(false);
                setError(null);
              }}
              className="text-[11px] text-gray-400"
            >
              Cancel
            </button>
            <span className="text-[11px] text-gray-400">
              {draft.length} selected{busy ? " · saving…" : ""}
            </span>
            {error && <span className="text-[11px] text-red-600">{error}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
