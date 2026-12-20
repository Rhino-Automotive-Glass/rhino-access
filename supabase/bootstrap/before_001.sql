-- Access-only development baseline. Never apply to a shared project.
-- Product codes are a minimal stand-in for the sibling application.
CREATE TABLE public.user_roles(
  user_id uuid PRIMARY KEY REFERENCES auth.users, role text,
  assigned_by uuid REFERENCES auth.users, assigned_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.product_codes(id uuid PRIMARY KEY, verified boolean);
CREATE TABLE public.audit_logs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users,
  user_email text NOT NULL, resource_id uuid, resource_type text NOT NULL,
  action text NOT NULL CHECK(action IN ('create','update','delete','toggle_verified')),
  new_data jsonb, old_data jsonb, created_at timestamptz DEFAULT now()
);
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_codes ENABLE ROW LEVEL SECURITY;
