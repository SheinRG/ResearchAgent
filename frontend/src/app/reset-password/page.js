"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/hooks/useAuth";
import GalaxyField from "@/components/GalaxyField";
import PasswordInput from "@/components/PasswordInput";
import { PASSWORD_RULES } from "@/lib/password";

export default function ResetPasswordPage() {
  // null until the link has been read in the browser; "" when it has no token.
  const [token, setToken] = useState(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { resetPassword } = useAuth();
  const router = useRouter();

  useEffect(() => {
    // The token sits after the #, which browsers never send to a server, so it
    // can only be read here, after mount.
    const read = () =>
      setToken(new URLSearchParams(window.location.hash.slice(1)).get("token") || "");
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setSaving(true);
    const result = await resetPassword(token, password);
    setSaving(false);
    // replace, so Back doesn't return to a spent link.
    if (result.success) router.replace("/");
    else setError(result.error);
  };

  return (
    <main className="login-page">
      <GalaxyField busy={saving} error={error} />
      <div className="login-card">
        <div className="login-brand">
          goon<span className="wordmark-accent">.ai</span>
        </div>
        <h1 className="login-title">
          <span className="login-glow-text" data-glow>Choose a new</span>{" "}
          <span className="login-glow-text login-title-em" data-glow>password.</span>
        </h1>

        {token === "" ? (
          <div className="login-error" role="alert">
            This reset link is incomplete. Please request a new one.
          </div>
        ) : (
          <form className="login-form" onSubmit={handleSubmit}>
            {error && <div className="login-error" role="alert">{error}</div>}
            <PasswordInput
              className="login-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="New password"
              aria-label="New password"
              autoComplete="new-password"
              required
            />
            <PasswordInput
              className="login-input"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Type it again"
              aria-label="Repeat new password"
              autoComplete="new-password"
              required
            />
            <p className="login-hint">{PASSWORD_RULES}</p>
            <button className="login-button" type="submit" disabled={saving || !token}>
              {saving ? "Please wait…" : "Save and log in"}
            </button>
          </form>
        )}

        <div className="login-toggle">
          <Link href="/login">Back to log in</Link>
        </div>
      </div>
    </main>
  );
}
