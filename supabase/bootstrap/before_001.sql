-- Access-only development baseline. Never apply to a shared project.
-- Product codes are a minimal stand-in for the sibling application.
-- user_roles and audit_logs predate Access 001 (Rhino Code created them).
-- Their shapes, foreign keys and indexes match production's schema export of
-- 2026-12-17, including the audit_logs foreign key that rhino-product-code-
-- description 016 changed to ON DELETE SET NULL.
CREATE TABLE public.user_roles(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users ON DELETE CASCADE, role text,
  assigned_by uuid REFERENCES auth.users, assigned_at timestamptz DEFAULT now(),
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE INDEX idx_user_roles_user_id ON public.user_roles (user_id);
CREATE TABLE public.product_codes(id uuid PRIMARY KEY, verified boolean);
CREATE TABLE public.audit_logs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users ON DELETE SET NULL,
  user_email varchar(255) NOT NULL, action varchar(50) NOT NULL,
  resource_type varchar(50) NOT NULL DEFAULT 'product', resource_id uuid,
  old_data jsonb, new_data jsonb, ip_address inet, user_agent text,
  created_at timestamptz DEFAULT now(),
  CONSTRAINT audit_logs_action_check CHECK (action IN ('create','update','delete','toggle_verified'))
);
CREATE INDEX idx_audit_logs_action ON public.audit_logs (action);
CREATE INDEX idx_audit_logs_created_at ON public.audit_logs (created_at DESC);
CREATE INDEX idx_audit_logs_resource_id ON public.audit_logs (resource_id);
CREATE INDEX idx_audit_logs_user_id ON public.audit_logs (user_id);
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_codes ENABLE ROW LEVEL SECURITY;
