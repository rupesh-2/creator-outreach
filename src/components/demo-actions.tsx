import { ExternalLink, MessageCircle, Phone } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { CopyButton } from "@/components/copy-button";
import { NativeSelect } from "@/components/native-select";
import { SubmitButton } from "@/components/submit-button";
import { callScript, demoMessage, whatsappHref, type DemoLead } from "@/lib/outreach/demo";
import { markDemoShared } from "@/app/(app)/actions";

const LINK = "inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[0.8rem] font-medium hover:bg-muted";

/** Everything needed to show a business its sample website: preview, message, WhatsApp, call script, and logging it. */
export function DemoActions({ lead, url, senderName }: { lead: DemoLead & { id: string }; url: string; senderName: string }) {
  const message = demoMessage(lead, senderName, url);
  const wa = whatsappHref(lead.phone, message);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <a href={url} target="_blank" rel="noreferrer" className={LINK}>
          <ExternalLink className="size-3.5" /> Preview
        </a>
        <CopyButton text={message} label="Copy message" />
        {wa && (
          <a href={wa} target="_blank" rel="noreferrer" className={LINK}>
            <MessageCircle className="size-3.5" /> WhatsApp
          </a>
        )}
        {lead.phone && (
          <a href={`tel:${lead.phone.replace(/[^\d+]/g, "")}`} className={LINK}>
            <Phone className="size-3.5" /> {lead.phone}
          </a>
        )}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">Message and call script</summary>
        <p className="mt-2 rounded-lg bg-muted/50 p-3 break-words whitespace-pre-wrap">{message}</p>
        <p className="mt-2 rounded-lg bg-muted/50 p-3 whitespace-pre-wrap">{callScript(lead, senderName)}</p>
      </details>
      <ActionForm action={markDemoShared} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="creatorId" value={lead.id} />
        <NativeSelect name="via" defaultValue={wa ? "WhatsApp" : "phone"} aria-label="How you contacted them">
          <option value="phone">Phone call</option>
          <option value="WhatsApp">WhatsApp</option>
          <option value="text message">Text message</option>
          <option value="email">Email</option>
        </NativeSelect>
        <SubmitButton size="sm" variant="outline" pendingText="Saving…">
          I contacted them
        </SubmitButton>
      </ActionForm>
    </div>
  );
}
