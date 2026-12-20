import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { OpportunityIdea } from "@/lib/opportunities/rules";
import { cn } from "@/lib/utils";

/** Rule-based software opportunities for a lead, each with the evidence behind it. Free, no AI. */
export function IdeasCard({ creatorId, ideas, blocked }: { creatorId: string; ideas: OpportunityIdea[]; blocked: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">What you could build</CardTitle>
        <CardDescription>
          Rule-based ideas from the confirmed and observed evidence above (no AI, no guesses). Scope is a rough first version, for your planning only.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {ideas.length ? (
          <ul className="space-y-3">
            {ideas.map((o, i) => (
              <li key={o.id} className="rounded-lg border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{o.title}</span>
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 text-[11px]",
                      o.strength === "confirmed" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
                    )}
                  >
                    {o.strength === "confirmed" ? "Confirmed evidence" : "Observed evidence"}
                  </span>
                  {i === 0 && <span className="text-[11px] text-muted-foreground">strongest</span>}
                </div>
                <p className="mt-1 text-muted-foreground">{o.problem}</p>
                <p className="mt-1">
                  <span className="text-muted-foreground">Idea:</span> {o.idea[0].toUpperCase() + o.idea.slice(1)}.
                </p>
                <p className="mt-1 text-xs text-muted-foreground">Scope: {o.scope}</p>
                <p className="mt-1 text-xs text-muted-foreground">Based on: {o.evidence.map((e) => e.signal).join(", ")}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            No opportunity in the evidence yet. Research their website, or record what you saw or were told under “Your evidence”.
          </p>
        )}
        {ideas.length > 0 && !blocked && (
          <Link href={`/messages?creator=${creatorId}`} className="mt-3 inline-block text-sm underline">
            Draft free template outreach from the strongest idea →
          </Link>
        )}
      </CardContent>
    </Card>
  );
}
