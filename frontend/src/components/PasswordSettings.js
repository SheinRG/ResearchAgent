"use client";

import { useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import PasswordInput from "@/components/PasswordInput";
import useToast from "@/stores/toastStore";
import { PASSWORD_RULES } from "@/lib/password";

/** Settings section: change the password, or add one to a Google account. */
export default function PasswordSettings() {
  const { user, changePassword } = useAuth();
  const showToast = useToast((s) => s.show);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  // Unknown for a moment on sessions saved before this existed.
  if (typeof user?.has_password !== "boolean") return null;
  const hasPassword = user.has_password;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setSaving(true);
    const result = await changePassword(current, next);
    setSaving(false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setCurrent("");
    setNext("");
    showToast(hasPassword ? "Password changed" : "Password set");
  };

  return (
    <form className="settings-section" onSubmit={handleSubmit}>
      <span className="settings-label">
        {hasPassword ? "Change password" : "Set a password"}
      </span>
      {hasPassword && (
        <PasswordInput
          className="modal-input"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          placeholder="Current password"
          aria-label="Current password"
          autoComplete="current-password"
          required
        />
      )}
      <PasswordInput
        className="modal-input"
        value={next}
        onChange={(e) => setNext(e.target.value)}
        placeholder="New password"
        aria-label="New password"
        autoComplete="new-password"
        required
      />
      {error && <p className="settings-error" role="alert">{error}</p>}
      <p className="settings-hint">
        {PASSWORD_RULES}{" "}
        {hasPassword
          ? "Your other devices will be signed out."
          : "You can then log in with your email as well as Google."}
      </p>
      <button className="btn-accent" type="submit" disabled={saving}>
        {saving ? "Saving…" : hasPassword ? "Change password" : "Set password"}
      </button>
    </form>
  );
}
