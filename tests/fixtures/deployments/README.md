# Example deployment settings

Synthetic, non-secret build settings of one Access deployment each, from the
same source. They contain no key: `NEXT_PUBLIC_SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` come from the customer's project (or, locally, from
`npm run db:env` / the local test entry point). Every value is validated at
build time by `app/lib/installation.ts`; a missing or conflicting one fails
the build. See `docs/platform/access-deployment.md`.

| File | Profile |
| --- | --- |
| `customer-a.env` | A: Access + Stock, brand `tests/fixtures/brands/acme.env` |
| `customer-b.env` | B: Access + standalone Stock, brand `tests/fixtures/brands/borealis.env` |
| `customer-c.env` | C: Access only, neutral brand |
| `customer-hosted.env` | A hosted customer (https, its own project) |
| `rhino.env` | Rhino's production compatibility settings |
