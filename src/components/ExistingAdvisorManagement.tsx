import { useCallback, useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Mail, ShieldCheck, UserRoundCheck } from "lucide-react";
import { toast } from "sonner";
import { inviteExistingAdvisor, listExistingAdvisors, revokeExistingAdvisor, type ExistingAdvisor } from "@/lib/existing-advisor-invitations.functions";

function statusOf(advisor: ExistingAdvisor) {
  if (advisor.linked_user_id) return advisor.account_ready ? "Active" : "Linked · needs review";
  if (advisor.status === "active") return "Needs review";
  if (advisor.status === "pending") {
    if (advisor.expires_at && new Date(advisor.expires_at).getTime() <= Date.now()) return "Expired";
    return advisor.delivery_error ? "Delivery failed" : "Invitation pending";
  }
  return advisor.status === "revoked" ? "Revoked" : "Not invited";
}

export function ExistingAdvisorManagement() {
  const list = useServerFn(listExistingAdvisors);
  const invite = useServerFn(inviteExistingAdvisor);
  const revoke = useServerFn(revokeExistingAdvisor);
  const [advisors, setAdvisors] = useState<ExistingAdvisor[]>([]);
  const [emails, setEmails] = useState<Record<string,string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const items = await list();
      setAdvisors(items);
      setEmails(Object.fromEntries(items.map(item => [item.id,item.email || ""])));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load existing advisors.");
    } finally { setLoading(false); }
  }, [list]);
  useEffect(() => { void load(); }, [load]);

  async function send(advisor: ExistingAdvisor) {
    if (!window.confirm(`Invite ${advisor.display_name} at ${(emails[advisor.id] || "").trim()}? Only an account verified with this email will be able to activate the profile.`)) return;
    setBusy(advisor.id);
    try {
      const result = await invite({ data: { advisorId: advisor.id, email: (emails[advisor.id] || "").trim() } });
      if (result.delivered) toast.success("Invitation sent.");
      else toast.error("Invitation saved, but email delivery failed. Resend in one minute or share the sign-in page directly.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not invite this advisor.");
    } finally { setBusy(null); }
  }

  async function remove(advisor: ExistingAdvisor) {
    if (!window.confirm(advisor.linked_user_id
      ? "Revoke advisor permissions and unlink this account? The public directory card, ordinary account, and past conversations will remain. Arrange a handover of any open support requests separately."
      : "Cancel this pending invitation? The advisor will no longer be able to accept it.")) return;
    setBusy(advisor.id);
    try {
      await revoke({ data: { advisorId: advisor.id } });
      toast.success(advisor.linked_user_id ? "Advisor access revoked." : "Invitation cancelled.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke access.");
    } finally { setBusy(null); }
  }

  if (loading) return <div className="p-12 text-center"><Loader2 className="mx-auto h-6 w-6 animate-spin text-teal" /></div>;
  if (error) return <div className="rounded-2xl border border-danger/30 bg-card p-6"><p>{error}</p><button className="mt-3 text-sm font-semibold text-teal" onClick={() => { setLoading(true); void load(); }}>Try again</button></div>;
  return <div className="mt-6 space-y-5">
    <div className="rounded-2xl border border-teal/25 bg-teal/5 p-5">
      <h2 className="flex items-center gap-2 text-lg font-bold"><ShieldCheck className="h-5 w-5 text-teal" /> Invite your existing advisors</h2>
      <p className="mt-2 text-sm text-muted-foreground">Use the advisor’s own email address. They sign in or create a verified account, then accept their invitation from My Profile. Their current directory card is linked without requiring a new application or CV. Invitations expire after seven days.</p>
    </div>
    {advisors.length === 0 && <p className="rounded-2xl border border-border p-6 text-sm">No existing directory advisors found.</p>}
    {advisors.map(advisor => {
      const status = statusOf(advisor);
      return <div key={advisor.id} className="rounded-2xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2"><UserRoundCheck className="h-5 w-5 text-teal" /><h3 className="font-bold">{advisor.display_name}</h3></div>
          <span className="rounded-full bg-secondary px-3 py-1 text-xs font-semibold">{status}</span>
        </div>
        {advisor.linked_user_id ? <div className="mt-3 text-sm text-muted-foreground">{advisor.email || "Existing linked account"}</div> : <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void send(advisor); }}>
          <label className="min-w-[210px] flex-1 text-sm font-semibold">Account email
            <input type="email" required maxLength={254} value={emails[advisor.id] || ""} onChange={event => setEmails(current => ({...current,[advisor.id]:event.target.value}))} className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 font-normal" placeholder="advisor@example.com" disabled={busy !== null} />
          </label>
          <button type="submit" disabled={busy !== null} className="inline-flex items-center gap-2 rounded-full bg-navy px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{busy === advisor.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}{advisor.status === "pending" ? "Resend invitation" : "Send invitation"}</button>
        </form>}
        {advisor.status === "pending" && advisor.expires_at && <p className="mt-2 text-xs text-muted-foreground">Expires {new Date(advisor.expires_at).toLocaleString()}{advisor.last_sent_at ? " · Last sent " + new Date(advisor.last_sent_at).toLocaleString() : ""}</p>}
        {(advisor.linked_user_id || advisor.status === "pending" || advisor.status === "active") && <button type="button" disabled={busy !== null} onClick={() => void remove(advisor)} className="mt-3 rounded-full border border-danger/40 px-4 py-2 text-sm font-semibold text-danger disabled:opacity-50">{advisor.linked_user_id ? "Revoke advisor access" : "Cancel invitation"}</button>}
      </div>;
    })}
  </div>;
}
