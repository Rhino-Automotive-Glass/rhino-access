# Auth email templates

The Supabase Auth email templates of every Access installation. `scripts/db/access-hosted.sh auth-apply` sends them to a hosted project; `scripts/db/access-db.sh` loads them into the local stacks. `__PRODUCT_NAME__` is replaced by the installation's product name (HTML-escaped in the bodies).

Every link is `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=<type>`:

- `{{ .RedirectTo }}` is the `redirectTo` the calling app passed (its `/auth/callback`), so one set of templates serves every app of an installation. Never `{{ .SiteURL }}`.
- Never `{{ .ConfirmationURL }}`: it returns the session in the URL fragment, which a route handler cannot read.
- The `type` values are the ones auth-ui's callback handler verifies.

The shared Rhino project's templates are managed by hand in its dashboard (Path B): never apply these to it.
