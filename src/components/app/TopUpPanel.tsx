"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { cn } from "@/components/ui/cn";
import { topUpOptions } from "@/lib/credit-requests";
import { formatMoney } from "@/lib/plans";

/**
 * Asking for more credits, when the month's allowance is spent.
 *
 * Plain about what pressing it does. It is a request that reaches the founder,
 * not a checkout — Lumen has no one-off payment flow, and a button that looked
 * like one and charged nobody would be worse than no button at all.
 */
export function TopUpPanel({ pending }: { pending: boolean }) {
  const options = topUpOptions();
  const [chosen, setChosen] = useState(options[0].paise);
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">(
    pending ? "sent" : "idle",
  );
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setState("sending");
    setError(null);
    try {
      const response = await fetch("/api/credits/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paise: chosen, note: note.trim() || undefined }),
      });
      const payload = await response.json();
      if (!response.ok)
        throw new Error(payload.error ?? "Could not send that.");
      setState("sent");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send that.");
      setState("idle");
    }
  }

  if (state === "sent") {
    return (
      <div id="credits">
        <Card className="space-y-2">
          <h2 className="font-display text-xl text-ink-primary">
            More credits
          </h2>
          <p className="text-[15px] leading-relaxed text-ink-secondary">
            Asked for. They are added by hand, usually the same day — you will
            see the balance change in the sidebar. Nothing you have built is
            affected in the meantime: your sites stay live, published and
            exportable.
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div id="credits">
      <Card className="space-y-4">
        <div>
          <h2 className="font-display text-xl text-ink-primary">
            More credits
          </h2>
          <p className="mt-1 text-[15px] leading-relaxed text-ink-secondary">
            Your plan includes a set amount of model time each month. If a busy
            month runs it out, ask for more here and it is added to this account
            — or move up a plan, which raises the monthly amount for good.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {options.map((option) => (
            <button
              key={option.paise}
              type="button"
              onClick={() => setChosen(option.paise)}
              aria-pressed={chosen === option.paise}
              className={cn(
                "rounded-pill border px-4 py-2 text-[15px] transition",
                chosen === option.paise
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-hairline text-ink-secondary hover:text-ink-primary",
              )}
            >
              {formatMoney(option.paise, "INR")}
            </button>
          ))}
        </div>

        <label className="block">
          <span className="mb-1.5 block text-[14.5px] text-ink-secondary">
            Anything worth saying about it? (optional)
          </span>
          <textarea
            value={note}
            onChange={(event) => setNote(event.target.value.slice(0, 400))}
            rows={2}
            placeholder="Building sites for three clients this week."
            className="w-full rounded-[10px] border border-hairline bg-transparent px-3 py-2 text-[15px] text-ink-primary outline-none transition focus:border-accent"
          />
        </label>

        {error ? (
          <p className="rounded-[10px] border border-[#e5735a]/30 bg-[#e5735a]/10 px-4 py-3 text-[15px] text-[#e5735a]">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={send} disabled={state === "sending"}>
            {state === "sending" ? "Sending…" : "Ask for credits"}
          </Button>
          <p className="text-[14px] text-ink-muted">
            This sends a request — it does not charge your card.
          </p>
        </div>
      </Card>
    </div>
  );
}
