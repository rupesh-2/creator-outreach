"use client";

import { Check, Loader2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/lib/action-result";
import { date } from "@/lib/format";
import type { QueueItem } from "@/lib/outreach/queue";

type Action = (prev: ActionResult | null, fd: FormData) => Promise<ActionResult>;

/** Runs the action and toasts from here, because the card unmounts as soon as the decision is saved. */
function useDecision(action: Action) {
  const [pending, start] = useTransition();
  const run = (fields: Record<string, string>) =>
    start(async () => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.set(k, v);
      try {
        const r = await action(null, fd);
        if (!r.ok) toast.error(r.message);
        else if (r.message) toast.success(r.message);
      } catch {
        toast.error("That didn't go through. Refresh the page to see where it stands.");
      }
    });
  return [run, pending] as const;
}

const VERDICT: Record<QueueItem["review"], [string, string]> = {
  ok: ["AI-checked", "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"],
  needs_changes: ["AI found problems", "bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"],
  edited: ["Edited since AI check", "bg-muted text-foreground"],
  pending: ["Not AI-checked yet", "bg-muted text-foreground"],
};

export function QueueCard({ item, decide }: { item: QueueItem; decide: Action }) {
  const [run, pending] = useDecision(decide);
  const [label, tone] = VERDICT[item.review];
  const choose = (choice: "send" | "skip") => run({ choice, messageId: item.id, body: item.body, subject: item.subject ?? "" });
  return (
    <li className="flex items-start gap-4 p-4">
      <div className="min-w-0 flex-1 space-y-1.5 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/creators/${item.creatorId}`} className="font-medium hover:underline">
            {item.lead}
          </Link>
          {item.kind === "follow_up" && <span className="rounded-md bg-sky-100 px-1.5 py-0.5 text-xs font-medium text-sky-800 dark:bg-sky-950/50 dark:text-sky-300">Follow-up</span>}
          <span className={`rounded-md px-1.5 py-0.5 text-xs font-medium ${tone}`}>{label}</span>
        </div>
        <div className="text-xs break-words text-muted-foreground">{[item.to, item.about, item.kind === "initial" && `score ${item.score ?? "—"}/100`, item.kind === "initial" && (item.country ?? "country unknown")].filter(Boolean).join(" · ")}</div>
        {item.why && <p>{item.why}</p>}
        {item.noticed && item.noticed !== item.why && (
          <p className="text-muted-foreground">
            <span className="font-medium">Noticed:</span> {item.noticed}
          </p>
        )}
        {item.idea && (
          <p className="text-muted-foreground">
            <span className="font-medium">Offering:</span> {item.idea}
          </p>
        )}
        {item.kind === "follow_up" && (
          <p className="text-amber-800 dark:text-amber-300">First email sent {date(item.firstSentAt)}. Replies aren&apos;t detected automatically, so check your inbox before sending.</p>
        )}
        {item.problems.length > 0 && (
          <ul className="list-disc pl-5 text-amber-800 dark:text-amber-300">
            {item.problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        )}
        <details className="rounded-lg bg-muted/50 px-3 py-2">
          <summary className="cursor-pointer font-medium">{item.subject ?? (item.kind === "follow_up" ? "Reply on your first email" : "(no subject)")}</summary>
          <p className="mt-2 break-words whitespace-pre-wrap">{item.body}</p>
          <p className="mt-2 text-xs text-muted-foreground">
            Your signature and an opt-out line are added when it sends.{" "}
            <Link href={`/messages?creator=${item.creatorId}`} className="underline">
              Edit first
            </Link>
          </p>
        </details>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button type="button" size="icon-lg" disabled={pending} onClick={() => choose("send")} aria-label={`Send email to ${item.lead}`} title="Send">
          {pending ? <Loader2 className="animate-spin" /> : <Check />}
        </Button>
        <Button type="button" size="icon-lg" variant="outline" disabled={pending} onClick={() => choose("skip")} aria-label={`Don't email ${item.lead}`} title="Don't send">
          <X />
        </Button>
      </div>
    </li>
  );
}

export function SendingRow({ id, lead, note, sending, undo }: { id: string; lead: string; note: string; sending: boolean; undo: Action }) {
  const [run, pending] = useDecision(undo);
  const router = useRouter();
  // Refresh once the send window has passed, so a sent email leaves the list by itself.
  useEffect(() => {
    if (!sending) return;
    const t = setTimeout(() => router.refresh(), 40_000);
    return () => clearTimeout(t);
  }, [sending, router]);
  return (
    <li className="flex items-center gap-3 px-4 py-2 text-sm">
      <div className="min-w-0 flex-1">
        <span className="font-medium">{lead}</span> <span className="text-muted-foreground">{note}</span>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run({ messageId: id })}>
        Undo
      </Button>
    </li>
  );
}
