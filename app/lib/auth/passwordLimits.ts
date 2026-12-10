// Password length limits for every password form in this app (signup, reset,
// change, admin set-password) and the set-password API route. Kept free of
// imports so both client pages and server routes can use it (the auth-ui
// client and server entries must not cross).

// Passed to the auth-ui forms as minLength. 6 is the minimum in every Rhino
// app and auth-ui's own default (MIN_PASSWORD_LENGTH, 0.7.4+); keep the two
// equal, and change the package first. Supabase also enforces the project's
// "Minimum password length" (Auth settings, shared by every Rhino app, 6).
export const MIN_PASSWORD_LENGTH = 6;

// Supabase hashes passwords with bcrypt, which accepts at most 72 bytes. This
// counts characters, so a password with multi-byte characters can still be
// refused by Supabase; the set-password route passes that error through.
export const MAX_PASSWORD_LENGTH = 72;
