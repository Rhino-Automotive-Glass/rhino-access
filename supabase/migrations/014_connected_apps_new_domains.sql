-- Already applied to production by hand on 2026-12-10 (Supabase SQL editor).
-- Recorded here so the repo matches production. Safe to re-run: it sets the
-- same values.
--
-- The internal apps moved from their *.vercel.app addresses to the shared
-- zone app.rhinoautoglass.mx, where one session cookie covers all of them
-- (docs/superpowers/specs/2026-12-10-shared-session-design.md). The launcher
-- cards on / link to connected_apps.url, so they move too. landing_catalog
-- (the public site, https://rhinoautoglass.mx) is unchanged.

BEGIN;

UPDATE public.connected_apps AS c
SET url = v.url
FROM (VALUES
  ('access',  'https://app.rhinoautoglass.mx'),
  ('origin',  'https://origin.app.rhinoautoglass.mx'),
  ('code',    'https://code.app.rhinoautoglass.mx'),
  ('plan',    'https://plan.app.rhinoautoglass.mx'),
  ('catalog', 'https://catalog.app.rhinoautoglass.mx'),
  ('stock',   'https://stock.app.rhinoautoglass.mx')
) AS v(key, url)
WHERE c.key = v.key;

COMMIT;
