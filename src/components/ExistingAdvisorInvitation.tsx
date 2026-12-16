import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Mail, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { acceptExistingAdvisorInvitation, getExistingAdvisorInvitation } from "@/lib/existing-advisor-invitations.functions";

export function ExistingAdvisorInvitation() {
  const getInvitation = useServerFn(getExistingAdvisorInvitation);
  const accept = useServerFn(acceptExistingAdvisorInvitation);
  const [invitation, setInvitation] = useState<{id: string; display_name: string; expires_at: string} | null>(null);
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  useEffect(() => {
    if (import.meta.env.VITE_BRAVER_AUTH_PROVIDER !== "neon") return;
    let alive = true;
    void getInvitation().then(value => { if (alive) setInvitation(value); }).catch(() => { /* Normal profile access must remain available. */ });
    return () => { alive = false; };
  }, [getInvitation]);
  if (!invitation) return null;
  async function activate() {
    if (!invitation || !consent) return;
    setBusy(true);
    try {
      await accept({data:{advisorId:invitation.id,consent:true}});
      toast.success("Your Digital Legal Advisor account is active.");
      window.location.assign("/messages");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not activate your invitation.");
    } finally { setBusy(false); }
  }
  return <div className="mb-6 max-w-2xl rounded-2xl border border-teal/30 bg-teal/5 p-5">
    <h2 className="flex items-center gap-2 font-display text-xl font-bold"><Mail className="h-5 w-5 text-teal" /> Your existing advisor invitation</h2>
    <p className="mt-2 text-sm">Your verified account was invited to activate the directory profile for <strong>{invitation.display_name}</strong>. You do not need to submit another application or CV.</p>
    <label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} disabled={busy} className="mt-1" /><span>I agree to link my account to this public Digital Legal Advisor profile and receive support requests. I can change my availability and public profile settings afterwards.</span></label>
    <button type="button" disabled={busy || !consent} onClick={() => void activate()} className="mt-4 inline-flex items-center gap-2 rounded-full bg-teal px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{busy && <Loader2 className="h-4 w-4 animate-spin" />}Activate advisor account</button>
  </div>;
}
