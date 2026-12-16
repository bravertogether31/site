import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireAccountRole } from "@/lib/account-access.functions";

const advisorInput = z.object({ advisorId: z.string().uuid() });
const inviteInput = advisorInput.extend({ email: z.string().trim().toLowerCase().email().max(254) });

export type ExistingAdvisor = {
  id: string;
  display_name: string;
  linked_user_id: string | null;
  account_ready: boolean;
  email: string | null;
  status: "pending" | "active" | "revoked" | null;
  expires_at: string | null;
  last_sent_at: string | null;
  delivery_error: boolean | null;
};

async function pool() {
  if (process.env.BRAVER_AUTH_PROVIDER !== "neon") throw new Error("Existing advisor invitations require the Neon account provider.");
  const { getNeonServerDatabasePool } = await import("@/integrations/neon/legacy-login.server");
  return getNeonServerDatabasePool();
}

async function transaction<T>(fn: (db: import("pg").PoolClient) => Promise<T>): Promise<T> {
  const db = await (await pool()).connect();
  try {
    await db.query("BEGIN");
    // Serialize invitation mutations across all server instances.
    await db.query("SELECT pg_advisory_xact_lock(742810351)");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally { db.release(); }
}

async function sendInvitation(email: string) {
  const key = process.env.RESEND_API_KEY || process.env.BRAVER_RESEND_API_KEY;
  if (!key) throw new Error("Email delivery is not configured.");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "BraverTogether <no-reply@mail.bravertogether.site>",
      to: [email],
      subject: "Activate your BraverTogether Digital Legal Advisor account",
      text: "You have been invited to activate your existing Digital Legal Advisor profile on BraverTogether. Sign up or sign in with this exact email address at https://bravertogether.site/auth, verify your email and complete account setup. Then open My Profile and accept the invitation. No new advisor application or CV is required. This invitation expires after 7 days. If you did not expect this invitation, ignore this email.",
      html: '<h2>Your Digital Legal Advisor account</h2><p>You have been invited to activate your existing BraverTogether advisor profile. Sign up or sign in using this exact email address, verify your email and complete account setup. Open My Profile and accept the invitation. No new application or CV is required.</p><p><a href="https://bravertogether.site/auth">Activate your account</a></p><p>This invitation expires in 7 days. If you did not expect this invitation, ignore this email.</p>',
    }),
    redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("Email provider did not accept the invitation.");
}

export const listExistingAdvisors = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ExistingAdvisor[]> => {
    await requireAccountRole(context.userId, ["administrator"]);
    const { rows } = await (await pool()).query<ExistingAdvisor>(`
      SELECT d.id,d.display_name,d.linked_user_id,i.email,i.status,
             i.expires_at::text,i.last_sent_at::text,i.delivery_error,
             (COALESCE(p.is_advisor,false) AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id=p.id AND r.role='advisor')
               AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id=p.id AND r.role='teen')
               AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id=p.id AND r.role='admin')
               AND EXISTS (SELECT 1 FROM public.advisor_applications a WHERE a.user_id=p.id AND a.status='approved')) AS account_ready
      FROM public.public_advisors d
      LEFT JOIN private.existing_advisor_invitations i ON i.advisor_id=d.id
      LEFT JOIN public.profiles p ON p.id=d.linked_user_id
      ORDER BY d.sort_order,d.display_name`);
    return rows;
  });

export const inviteExistingAdvisor = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) => inviteInput.parse(value))
  .handler(async ({ data, context }) => {
    await requireAccountRole(context.userId, ["administrator"]);
    const email = data.email;
    const stamp = await transaction(async db => {
      const { createInvitation } = await import("@/lib/existing-advisor-invitations-db.server");
      return createInvitation(db, context.userId, data.advisorId, email);
    });
    // The invitation is durable before contacting the external email provider.
    // The exact timestamp prevents an old delivery attempt changing a newer invite.
    try {
      await sendInvitation(email);
      await (await pool()).query("UPDATE private.existing_advisor_invitations SET delivery_error=false,last_sent_at=now() WHERE advisor_id=$1 AND invited_at=$2::timestamptz", [data.advisorId,stamp]);
      return { delivered: true };
    } catch {
      return { delivered: false };
    }
  });

async function verifiedIdentity(userId: string) {
  const { requireNeonAccountSession } = await import("@/integrations/neon/auth.server");
  const session = await requireNeonAccountSession();
  if (session.id !== userId) throw new Error("Account session mismatch.");
  return session;
}

export const getExistingAdvisorInvitation = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    if (process.env.BRAVER_AUTH_PROVIDER !== "neon") return null;
    const session = await verifiedIdentity(context.userId);
    const { rows } = await (await pool()).query<{ id: string; display_name: string; expires_at: string }>(`
      SELECT d.id,d.display_name,i.expires_at::text
      FROM private.existing_advisor_invitations i JOIN public.public_advisors d ON d.id=i.advisor_id
      WHERE i.email=$1 AND i.status='pending' AND i.expires_at>now() AND d.linked_user_id IS NULL`, [session.email]);
    return rows[0] ?? null;
  });

export const acceptExistingAdvisorInvitation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) => advisorInput.extend({ consent: z.literal(true) }).parse(value))
  .handler(async ({ data, context }) => {
    await requireAccountRole(context.userId, ["member","advisor"]);
    const session = await verifiedIdentity(context.userId);
    await transaction(async db => {
      const { activateInvitation } = await import("@/lib/existing-advisor-invitations-db.server");
      await activateInvitation(db, session.id, session.email, data.advisorId);
    });
    return { ok: true };
  });

export const revokeExistingAdvisor = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) => advisorInput.parse(value))
  .handler(async ({ data, context }) => {
    await requireAccountRole(context.userId, ["administrator"]);
    await transaction(async db => {
      const { revokeInvitation } = await import("@/lib/existing-advisor-invitations-db.server");
      await revokeInvitation(db, context.userId, data.advisorId);
    });
    return { ok: true };
  });
