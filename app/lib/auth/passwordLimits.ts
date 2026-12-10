// Password length limits for every password form in this app (signup, reset,
// change, admin set-password) and the set-password API route. Kept free of
// imports so both client pages and server routes can use it (the auth-ui
// client and server entries must not cross).

// The app's own minimum, passed to the auth-ui forms as minLength. auth-ui
// defaults to 8; this app uses 6. Supabase also enforces the project's
// "Minimum password length" (Auth settings, shared by every Rhino app), so a
// project minimum above this one still refuses shorter passwords.
export const MIN_PASSWORD_LENGTH = 6;

// Supabase hashes passwords with bcrypt, which accepts at most 72 bytes. This
// counts characters, so a password with multi-byte characters can still be
// refused by Supabase; the set-password route passes that error through.
export const MAX_PASSWORD_LENGTH = 72;
