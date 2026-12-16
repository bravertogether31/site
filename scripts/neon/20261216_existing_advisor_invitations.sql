-- Private administrator-managed onboarding for already-listed advisors.
BEGIN;
CREATE TABLE IF NOT EXISTS private.existing_advisor_invitations (
  advisor_id uuid PRIMARY KEY REFERENCES public.public_advisors(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  status text NOT NULL CHECK (status IN ('pending','active','revoked')),
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  invited_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_sent_at timestamptz,
  delivery_error boolean NOT NULL DEFAULT false,
  activated_at timestamptz,
  activated_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS existing_advisor_invitation_email_unique
  ON private.existing_advisor_invitations(email) WHERE status IN ('pending','active');
CREATE TABLE IF NOT EXISTS private.existing_advisor_invitation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  advisor_id uuid NOT NULL REFERENCES public.public_advisors(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('invited','resent','activated','revoked')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.existing_advisor_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.existing_advisor_invitation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.existing_advisor_invitations, private.existing_advisor_invitation_events FROM PUBLIC, anon, authenticated;
COMMIT;
