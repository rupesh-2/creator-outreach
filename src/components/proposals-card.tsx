import { ActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { date } from "@/lib/format";
import { PROPOSAL_STATUS_LABELS, type Proposal, type ProposalStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { addProposal, proposalAction } from "@/app/(app)/actions";

const TONE: Record<ProposalStatus, string> = {
  draft: "bg-muted text-muted-foreground",
  sent: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  accepted: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  declined: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  withdrawn: "bg-muted text-muted-foreground line-through",
};

const usd = (v: number | string) => `$${Number(v).toLocaleString("en", { maximumFractionDigits: 2 })}`;

function Op({ id, op, label, variant = "outline" }: { id: string; op: string; label: string; variant?: "outline" | "default" | "ghost" }) {
  return (
    <ActionForm action={proposalAction}>
      <input type="hidden" name="proposalId" value={id} />
      <input type="hidden" name="op" value={op} />
      <SubmitButton size="xs" variant={variant}>
        {label}
      </SubmitButton>
    </ActionForm>
  );
}

/** Proposals for one lead: record what you offered, then mark it accepted (lead → won) or declined. */
export function ProposalsCard({
  creatorId,
  proposals,
  unavailable,
  suggestedTitle,
  blocked,
}: {
  creatorId: string;
  proposals: Proposal[];
  unavailable: boolean;
  suggestedTitle?: string;
  blocked: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Proposals</CardTitle>
        <CardDescription>Record what you offered and for how much. Accepting one marks the lead won at that amount.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {unavailable ? (
          <p className="text-sm text-muted-foreground">Proposals need migration 0009 applied to the database first.</p>
        ) : (
          <>
            {proposals.length > 0 && (
              <ul className="space-y-2">
                {proposals.map((p) => {
                  const open = p.status === "draft" || p.status === "sent";
                  return (
                    <li key={p.id} className="rounded-lg border p-3 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{p.title}</span>
                        <span className="tabular-nums">{usd(p.amount_usd)}</span>
                        <span className={cn("rounded px-1.5 py-0.5 text-[11px]", TONE[p.status])}>{PROPOSAL_STATUS_LABELS[p.status]}</span>
                        <span className="text-xs text-muted-foreground">
                          {p.sent_at ? `sent ${date(p.sent_at)}` : `created ${date(p.created_at)}`}
                          {p.decided_at && ` · ${p.status} ${date(p.decided_at)}`}
                        </span>
                      </div>
                      {p.scope && <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{p.scope}</p>}
                      {p.decline_reason && <p className="mt-1 text-xs text-muted-foreground">Reason: {p.decline_reason}</p>}
                      {open && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {p.status === "draft" && <Op id={p.id} op="sent" label="Mark sent" />}
                          <Op id={p.id} op="accept" label="Accepted (won)" variant="default" />
                          <Op id={p.id} op="withdraw" label="Withdraw" variant="ghost" />
                          <details className="w-full">
                            <summary className="cursor-pointer text-xs text-muted-foreground">Declined…</summary>
                            <ActionForm action={proposalAction} className="mt-2 flex flex-wrap items-center gap-2">
                              <input type="hidden" name="proposalId" value={p.id} />
                              <input type="hidden" name="op" value="decline" />
                              <Input name="reason" placeholder="Why, e.g. no budget right now" className="h-7 min-w-48 flex-1 text-xs" />
                              <label className="flex items-center gap-1 text-xs">
                                <input type="checkbox" name="markLost" defaultChecked /> mark lead lost
                              </label>
                              <SubmitButton size="xs" variant="outline">
                                Record decline
                              </SubmitButton>
                            </ActionForm>
                          </details>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {!blocked && (
              <details open={!proposals.length} className="text-sm">
                <summary className="cursor-pointer font-medium">New proposal</summary>
                <ActionForm action={addProposal} className="mt-2 grid gap-2 sm:grid-cols-[1fr_8rem]" resetOnSuccess>
                  <input type="hidden" name="creatorId" value={creatorId} />
                  <Input name="title" required maxLength={120} defaultValue={suggestedTitle} placeholder="e.g. Online booking site" />
                  <Input name="amount" required inputMode="decimal" placeholder="USD, e.g. 800" aria-label="Amount in USD" />
                  <Textarea name="scope" rows={3} maxLength={4000} placeholder="Scope: what's included, timeline, what's not included" className="sm:col-span-2" />
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="send" defaultChecked /> Already sent to them
                  </label>
                  <SubmitButton size="sm" className="justify-self-end">
                    Save proposal
                  </SubmitButton>
                </ActionForm>
              </details>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
