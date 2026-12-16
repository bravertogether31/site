import type { PoolClient } from "pg";

async function admin(db: PoolClient, id: string) {
  const { rowCount } = await db.query("SELECT 1 FROM public.user_roles WHERE user_id=$1 AND role='admin' FOR SHARE", [id]);
  if (!rowCount) throw new Error("Administrator access required.");
}

async function event(db: PoolClient, advisorId: string, actorId: string, action: string) {
  await db.query("INSERT INTO private.existing_advisor_invitation_events(advisor_id,actor_id,action) VALUES ($1,$2,$3)", [advisorId,actorId,action]);
}


export async function createInvitation(db: PoolClient, actorId: string, advisorId: string, email: string) {
      await admin(db, actorId);
      const { rows: [card] } = await db.query("SELECT linked_user_id FROM public.public_advisors WHERE id=$1 FOR UPDATE", [advisorId]);
      if (!card) throw new Error("Advisor profile not found.");
      if (card.linked_user_id) throw new Error("This advisor already has a linked account.");
      const { rows: [old] } = await db.query("SELECT status,email,invited_at FROM private.existing_advisor_invitations WHERE advisor_id=$1", [advisorId]);
      if (old?.status === "active") throw new Error("Revoke the previous invitation first.");
      if (old?.status === "pending" && Date.now() - new Date(old.invited_at).getTime() < 60_000) throw new Error("Please wait one minute before resending.");
      const duplicate = await db.query("SELECT 1 FROM private.existing_advisor_invitations WHERE email=$1 AND advisor_id<>$2 AND status IN ('pending','active')", [email,advisorId]);
      if (duplicate.rowCount) throw new Error("This email is already assigned to another advisor invitation.");
      const { rows: [saved] } = await db.query(`
        INSERT INTO private.existing_advisor_invitations(advisor_id,email,status,invited_by,invited_at,expires_at,delivery_error)
        VALUES ($1,$2,'pending',$3,now(),now()+interval '7 days',true)
        ON CONFLICT (advisor_id) DO UPDATE SET email=EXCLUDED.email,status='pending',
        invited_by=EXCLUDED.invited_by,invited_at=now(),expires_at=now()+interval '7 days',
        last_sent_at=NULL,delivery_error=true,activated_at=NULL,activated_user_id=NULL,revoked_at=NULL
        RETURNING invited_at::text`, [advisorId,email,actorId]);
      await event(db,advisorId,actorId,old?.status === "pending" ? "resent" : "invited");
      return saved.invited_at as string;
}

export async function activateInvitation(db: PoolClient, userId: string, email: string, advisorId: string) {
      const uid = userId;
      const { rows: [identity] } = await db.query(`
        SELECT id FROM neon_auth."user" WHERE id=$1 AND lower(email)=$2
        AND "emailVerified" IS TRUE AND COALESCE(banned,false)=false`, [uid,email]);
      if (!identity) throw new Error("Sign in with your verified invitation email.");
      const { rows: [card] } = await db.query("SELECT id,display_name,headline,bio,linked_user_id FROM public.public_advisors WHERE id=$1 FOR UPDATE", [advisorId]);
      const { rows: [invite] } = await db.query("SELECT invited_by FROM private.existing_advisor_invitations WHERE advisor_id=$1 AND email=$2 AND status='pending' AND expires_at>now() FOR UPDATE", [advisorId,email]);
      if (!card || card.linked_user_id || !invite) throw new Error("This invitation is not available for your account.");
      if ((await db.query("SELECT 1 FROM public.public_advisors WHERE linked_user_id=$1", [uid])).rowCount) throw new Error("This account is already linked to another advisor.");
      const { rows: [profile] } = await db.query("SELECT is_advisor FROM public.profiles WHERE id=$1 FOR UPDATE", [uid]);
      const { rows: roles } = await db.query("SELECT role::text FROM public.user_roles WHERE user_id=$1 FOR UPDATE", [uid]);
      const names = roles.map(row => row.role);
      const { rows: [application] } = await db.query("SELECT id,status FROM public.advisor_applications WHERE user_id=$1 FOR UPDATE", [uid]);
      const approved = profile?.is_advisor === true && names.includes("advisor") && application?.status === "approved";
      if (!profile || !names.includes("teen") || names.includes("admin") || (!approved && (profile.is_advisor || names.includes("advisor") || application?.status === "approved"))) {
        throw new Error("This account requires administrator review before activation.");
      }
      if (!approved) {
        // Explicit administrator preapproval of an existing advisor, not a fabricated CV/application.
        const { rows: [record] } = await db.query(`
          INSERT INTO public.advisor_applications(user_id,email,full_name,experience,motivation,status,admin_note,reviewed_by,reviewed_at)
          VALUES ($1,$2,$3,'Existing listed Digital Legal Advisor.','Administrator-authorized directory invitation.','approved',
            'Preapproved existing advisor; no new application or CV required.',$4,now())
          ON CONFLICT (user_id) DO UPDATE SET status='approved',admin_note=EXCLUDED.admin_note,
            reviewed_by=EXCLUDED.reviewed_by,reviewed_at=now() RETURNING id`,
          [uid,email,card.display_name,invite.invited_by]);
        await db.query("INSERT INTO public.advisor_application_events(application_id,actor_id,action,note) VALUES ($1,$2,'approved','Existing advisor invitation accepted; no new CV required.')", [record.id,invite.invited_by]);
        await db.query("INSERT INTO public.user_roles(user_id,role) VALUES ($1,'advisor') ON CONFLICT (user_id,role) DO NOTHING", [uid]);
        await db.query("UPDATE public.profiles SET display_name=$2,headline=$3,bio=$4,focus_areas=ARRAY[]::text[],calendly_url=NULL WHERE id=$1", [uid,card.display_name,card.headline,card.bio]);
      }
      await db.query("UPDATE public.profiles SET is_advisor=true,is_public=true,accepting_messages=true,availability_status='offline' WHERE id=$1", [uid]);
      await db.query("INSERT INTO public.advisor_onboarding_intents(user_id,completed_at) VALUES ($1,now()) ON CONFLICT (user_id) DO UPDATE SET completed_at=now()", [uid]);
      await db.query("UPDATE public.public_advisors SET linked_user_id=$1 WHERE id=$2", [uid,advisorId]);
      await db.query("UPDATE private.existing_advisor_invitations SET status='active',activated_at=now(),activated_user_id=$1 WHERE advisor_id=$2", [uid,advisorId]);
      await event(db,advisorId,uid,"activated");
}

export async function revokeInvitation(db: PoolClient, actorId: string, advisorId: string) {
      await admin(db, actorId);
      const { rows: [card] } = await db.query("SELECT linked_user_id FROM public.public_advisors WHERE id=$1 FOR UPDATE", [advisorId]);
      if (!card) throw new Error("Advisor profile not found.");
      const uid = card.linked_user_id as string | null;
      const { rows: [invitation] } = await db.query("SELECT status FROM private.existing_advisor_invitations WHERE advisor_id=$1", [advisorId]);
      if (!uid && !["pending","active"].includes(invitation?.status)) throw new Error("No active account or invitation to revoke.");
      if (uid) {
        if ((await db.query("SELECT 1 FROM public.user_roles WHERE user_id=$1 AND role='admin'", [uid])).rowCount) throw new Error("Administrator accounts cannot be revoked here.");
        await db.query("UPDATE public.public_advisors SET linked_user_id=NULL WHERE id=$1", [advisorId]);
        await db.query("UPDATE public.profiles SET is_advisor=false,is_public=false,accepting_messages=false,availability_status='offline' WHERE id=$1", [uid]);
        await db.query("DELETE FROM public.user_roles WHERE user_id=$1 AND role='advisor'", [uid]);
        const { rows: [record] } = await db.query("UPDATE public.advisor_applications SET status='denied',admin_note='Advisor access revoked by administrator.',reviewed_by=$2,reviewed_at=now() WHERE user_id=$1 RETURNING id", [uid,actorId]);
        if (record) await db.query("INSERT INTO public.advisor_application_events(application_id,actor_id,action,note) VALUES ($1,$2,'denied','Existing advisor access revoked.')", [record.id,actorId]);
      }
      await db.query("UPDATE private.existing_advisor_invitations SET status='revoked',revoked_at=now() WHERE advisor_id=$1", [advisorId]);
      await event(db,advisorId,actorId,"revoked");
}
