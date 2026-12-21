'use client';

import { useState } from 'react';
import Modal from '@/app/components/ui/Modal';
import { toast } from '@/app/components/ui/Toast';
import { MIN_PASSWORD_LENGTH } from '@/app/lib/auth/constants';
import { MAX_PASSWORD_LENGTH } from '@/app/lib/auth/passwordLimits';

// No look-alikes (0/O, 1/l/I), so a generated password can be read aloud.
const PASSWORD_ALPHABET =
  'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const GENERATED_PASSWORD_LENGTH = 16;

function generatePassword() {
  // Rejection sampling keeps every character equally likely.
  const limit = 256 - (256 % PASSWORD_ALPHABET.length);
  let result = '';
  while (result.length < GENERATED_PASSWORD_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
      if (byte < limit && result.length < GENERATED_PASSWORD_LENGTH) {
        result += PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length];
      }
    }
  }
  return result;
}

interface SetPasswordModalProps {
  open: boolean;
  onClose: () => void;
  userId: string;
  email: string;
  isBanned: boolean;
}

/**
 * Lets an admin set a password for a user who forgot theirs, to hand over
 * directly. The user can change it later at /account/password.
 */
export default function SetPasswordModal({
  open,
  onClose,
  userId,
  email,
  isBanned,
}: SetPasswordModalProps) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);

  const tooShort = password.length < MIN_PASSWORD_LENGTH;

  // The password must not linger in state once the dialog is gone.
  const close = () => {
    setPassword('');
    setShowPassword(false);
    onClose();
  };

  const handleGenerate = () => {
    setPassword(generatePassword());
    // Show it, so the admin sees what to pass on.
    setShowPassword(true);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      toast('success', 'Password copied');
    } catch {
      toast('error', 'Could not copy. Select the password and copy it manually.');
    }
  };

  const handleSubmit = async () => {
    if (tooShort || saving) return;

    setSaving(true);
    try {
      const res = await fetch(`/api/admin/users/${userId}/password`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });

      if (res.ok) {
        toast('success', `Password set. Share it with ${email} directly.`);
        const result = await res.json();
        if (result.auditRecorded === false) {
          toast('error', 'Password changed, but audit logging failed. Contact an administrator.');
        }
        close();
        return;
      }

      let message = 'Failed to set password';
      try {
        const data = await res.json();
        if (typeof data.error === 'string') message = data.error;
      } catch {
        // Keep the fallback message.
      }
      toast('error', message);
    } catch (err) {
      console.error('Error setting password:', err);
      toast('error', 'Failed to set password');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={close} title="Set Password">
      <div className="space-y-4">
        <p className="text-sm text-slate-300">
          Set a new password for{' '}
          <span className="font-semibold text-white">{email}</span>. It works in
          every connected app. Tell them directly; they can change it later under
          Account&nbsp;→&nbsp;Password.
        </p>

        {isBanned && (
          <p className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
            This user is deactivated. Setting a password does not reactivate them.
          </p>
        )}

        <div>
          <label
            htmlFor="admin-set-password"
            className="block text-sm font-medium text-slate-200 mb-1"
          >
            New password
          </label>
          <div className="flex gap-2">
            <input
              id="admin-set-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSubmit();
              }}
              minLength={MIN_PASSWORD_LENGTH}
              maxLength={MAX_PASSWORD_LENGTH}
              // This is someone else's password: keep password managers from
              // filling in or saving the admin's own credentials here.
              autoComplete="off"
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              spellCheck={false}
              className="input-base font-mono"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="btn btn-secondary btn-sm shrink-0"
            >
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
          <div className="flex items-center justify-between mt-2">
            <p className={`text-xs ${tooShort && password ? 'text-red-400' : 'text-slate-400'}`}>
              At least {MIN_PASSWORD_LENGTH} characters.
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={handleGenerate} className="btn btn-ghost btn-sm">
                Generate
              </button>
              <button
                type="button"
                onClick={handleCopy}
                disabled={!password}
                className="btn btn-ghost btn-sm"
              >
                Copy
              </button>
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-3 pt-2">
          <button type="button" onClick={close} className="btn btn-secondary btn-md">
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={saving || tooShort}
            className="btn btn-primary btn-md"
          >
            {saving ? 'Saving...' : 'Set Password'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
