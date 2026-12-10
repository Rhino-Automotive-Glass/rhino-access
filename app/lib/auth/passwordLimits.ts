// Supabase hashes passwords with bcrypt, which accepts at most 72 bytes. This
// counts characters, so a password with multi-byte characters can still be
// refused by Supabase; the set-password route passes that error through.
// Kept free of imports so both client pages and server routes can use it
// (the auth-ui client and server entries must not cross).
export const MAX_PASSWORD_LENGTH = 72;
