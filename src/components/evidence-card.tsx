import { Trash2 } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { NativeSelect } from "@/components/native-select";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { date } from "@/lib/format";
import { OPPORTUNITY_FACTORS, QUALITY_FACTORS } from "@/lib/scoring/config";
import { MANUAL_QUALITY_FACTORS } from "@/lib/scoring/score";
import type { EvidenceRecord } from "@/lib/types";
import { cn } from "@/lib/utils";
import { addEvidence, deleteEvidence } from "@/app/(app)/actions";

const CATEGORY = {
  confirmed: ["Confirmed", "text-emerald-700 dark:text-emerald-400"],
  observed: ["Observed", "text-sky-700 dark:text-sky-400"],
  hypothesis: ["Hypothesis", "text-amber-700 dark:text-amber-400"],
} as const;

const LABEL = new Map<string, string>([
  ...OPPORTUNITY_FACTORS.map((f) => [f.key, `Opportunity · ${f.label}`] as [string, string]),
  ...QUALITY_FACTORS.map((f) => [f.key, `Quality · ${f.label}`] as [string, string]),
]);

type Row = Pick<EvidenceRecord, "id" | "category" | "factor" | "signal" | "excerpt" | "url" | "evidence_date" | "created_by" | "created_at">;

/** Evidence you record yourself (calls, DMs, things you saw). Confirmed and observed evidence feeds the scores. */
export function EvidenceCard({ creatorId, rows, unavailable }: { creatorId: string; rows: Row[]; unavailable?: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Your evidence</CardTitle>
        <CardDescription>
          Record what you saw or were told. <b>Confirmed</b> (they said it, or you verified it) earns 60% of the factor it supports, <b>observed</b>{" "}
          (you saw it, but they didn&apos;t say it) earns 30%, and a <b>hypothesis</b> is kept as a note and earns nothing.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {unavailable ? (
          <p className="text-sm text-muted-foreground">The evidence table isn&apos;t in the database yet: apply migration 0006 first.</p>
        ) : rows.length ? (
          <ul className="space-y-2">
            {rows.map((e) => (
              <li key={e.id} className="rounded-md border px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2 text-[11px] uppercase tracking-wide">
                  <span className={cn("font-medium", CATEGORY[e.category][1])}>{CATEGORY[e.category][0]}</span>
                  <span className="text-muted-foreground normal-case">{e.factor ? (LABEL.get(e.factor) ?? e.factor) : "No factor (note only)"}</span>
                  {e.signal && <span className="text-muted-foreground normal-case">· {e.signal}</span>}
                  <span className="text-muted-foreground">· {e.evidence_date ? date(e.evidence_date) : date(e.created_at)}</span>
                  {e.url && (
                    <a href={e.url} target="_blank" rel="noreferrer" className="text-muted-foreground normal-case underline">
                      source
                    </a>
                  )}
                  {e.created_by === "user" && (
                    <ActionForm action={deleteEvidence} className="ml-auto">
                      <input type="hidden" name="creatorId" value={creatorId} />
                      <input type="hidden" name="id" value={e.id} />
                      <SubmitButton size="icon" variant="ghost" className="size-6" aria-label="Delete evidence" pendingText="">
                        <Trash2 className="size-3.5" />
                      </SubmitButton>
                    </ActionForm>
                  )}
                </div>
                <p className="mt-0.5 break-words whitespace-pre-wrap">{e.excerpt}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>
        )}

        {!unavailable && (
          <ActionForm action={addEvidence} className="grid gap-2 sm:grid-cols-2" resetOnSuccess>
            <input type="hidden" name="creatorId" value={creatorId} />
            <NativeSelect name="category" defaultValue="confirmed" aria-label="Category">
              <option value="confirmed">Confirmed: they said it / I verified it</option>
              <option value="observed">Observed: I saw it</option>
              <option value="hypothesis">Hypothesis: my guess (no points)</option>
            </NativeSelect>
            <NativeSelect name="factor" defaultValue="" aria-label="Score factor">
              <option value="">Supports which factor? (optional for hypotheses)</option>
              <optgroup label="Software opportunity">
                {OPPORTUNITY_FACTORS.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Quality">
                {QUALITY_FACTORS.filter((f) => MANUAL_QUALITY_FACTORS.includes(f.key)).map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </optgroup>
            </NativeSelect>
            <Textarea name="excerpt" required maxLength={2000} rows={2} placeholder="What you saw or were told, e.g. “On our call she said she spends 5 hours a week answering booking DMs.”" className="sm:col-span-2" />
            <Input name="signal" maxLength={80} placeholder="Short label (optional), e.g. said on discovery call" />
            <Input name="url" type="url" placeholder="Link to the source (optional)" />
            <Input name="evidence_date" type="date" aria-label="Date seen" />
            <SubmitButton size="sm" variant="outline" className="justify-self-start">
              Add evidence
            </SubmitButton>
          </ActionForm>
        )}
      </CardContent>
    </Card>
  );
}
