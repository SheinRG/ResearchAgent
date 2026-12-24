"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { motion } from "motion/react";
import { useAuth } from "@/hooks/useAuth";
import GalaxyField from "@/components/GalaxyField";
import PasswordInput from "@/components/PasswordInput";
import { PASSWORD_RULES } from "@/lib/password";

const GOOGLE_SCRIPT = "https://accounts.google.com/gsi/client";
// Google warns if it is initialised twice, and the page can mount many times.
let googleInitialized = false;

const TITLES = {
  login: ["Ask better", "questions."],
  register: ["Start asking", "better."],
  forgot: ["Reset your", "password."],
};

export default function LoginPage() {
  const [mode, setMode] = useState("login"); // login | register | forgot
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);

  const { login, register, loginWithGoogle, requestPasswordReset, isAuthenticated, isLoading } =
    useAuth();
  const router = useRouter();

  useEffect(() => {
    if (isAuthenticated) {
      router.push("/");
    }
  }, [isAuthenticated, router]);

  // The latest handler, so Google can be set up once and still call current code.
  const onGoogleRef = useRef(null);
  useEffect(() => {
    onGoogleRef.current = async (response) => {
      setError("");
      const result = await loginWithGoogle(response.credential);
      if (result.success) router.push("/");
      else setError(result.error);
    };
  });

  useEffect(() => {
    const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    if (!clientId) return;

    window.handleGoogleCredentialResponse = (response) => onGoogleRef.current?.(response);

    const showButton = () => {
      const target = document.getElementById("google-signin-btn");
      if (!window.google || !target) return;
      if (!googleInitialized) {
        googleInitialized = true;
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (response) => window.handleGoogleCredentialResponse?.(response),
          context: "signin",
          ux_mode: "popup",
        });
      }
      window.google.accounts.id.renderButton(target, {
        type: "standard",
        theme: "filled_black",
        size: "large",
      });
    };

    let script = document.querySelector(`script[src="${GOOGLE_SCRIPT}"]`);
    if (window.google?.accounts?.id) {
      showButton();
    } else {
      if (!script) {
        script = document.createElement("script");
        script.src = GOOGLE_SCRIPT;
        script.async = true;
        document.body.appendChild(script);
      }
      script.addEventListener("load", showButton);
    }

    return () => {
      script?.removeEventListener("load", showButton);
      delete window.handleGoogleCredentialResponse;
    };
  }, []);

  const switchMode = (next) => {
    setMode(next);
    setError("");
    setNotice("");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setNotice("");

    if (!email || (mode !== "forgot" && !password) || (mode === "register" && !name)) {
      setError("Please fill in all fields.");
      return;
    }

    if (mode === "forgot") {
      setSending(true);
      const result = await requestPasswordReset(email);
      setSending(false);
      if (result.success) setNotice(result.data.message);
      else setError(result.error);
      return;
    }

    const result =
      mode === "login"
        ? await login(email, password)
        : await register(email, password, name);

    if (result.success) {
      router.push("/");
    } else {
      setError(result.error);
    }
  };

  if (isLoading && isAuthenticated) return null; // Wait for redirect

  const busy = isLoading || sending;
  const [titleStart, titleEnd] = TITLES[mode];
  const hasGoogle = Boolean(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID);

  return (
    <main className="login-page">
      <GalaxyField busy={busy} error={error} />

      <motion.div
        className="login-card"
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.55 }}
      >
        <div className="login-brand">
          goon<span className="wordmark-accent">.ai</span>
        </div>

        <h1 className="login-title">
          <span className="login-glow-text" data-glow>
            {titleStart}
          </span>{" "}
          <span className="login-glow-text login-title-em" data-glow>
            {titleEnd}
          </span>
        </h1>
        <p className="login-glow-text login-subtitle" data-glow>
          {mode === "forgot"
            ? "Enter your email and we'll send you a link to choose a new one. This also works if you joined with Google."
            : "A research agent that plans, searches the web, reads the sources, and writes you a cited answer."}
        </p>

        <form className="login-form" onSubmit={handleSubmit}>
          {error && <div className="login-error" role="alert">{error}</div>}
          {notice && <div className="login-notice" role="status">{notice}</div>}

          {mode === "register" && (
            <input
              className="login-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
              aria-label="Name"
            />
          )}

          <input
            className="login-input"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@work.com"
            aria-label="Email"
            autoComplete="email"
          />
          {mode !== "forgot" && (
            <PasswordInput
              className="login-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
              aria-label="Password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
            />
          )}
          {mode === "register" && <p className="login-hint">{PASSWORD_RULES}</p>}
          {mode === "login" && (
            <button type="button" className="login-forgot" onClick={() => switchMode("forgot")}>
              Forgot password?
            </button>
          )}
          <button className="login-button" type="submit" disabled={busy}>
            {busy ? "Please wait…" : mode === "forgot" ? "Send reset link" : "Continue"}
          </button>
        </form>

        <div className="login-divider">
          <span>or</span>
        </div>

        {/* Real Google button mounts here when configured; the static fallback
            keeps the layout intact (and triggers email/password) otherwise. */}
        <div id="google-signin-btn" className="login-google-wrapper" />
        {!hasGoogle && (
          <button
            type="button"
            className="login-google-fallback"
            onClick={() => setError("Configure Google sign-in or use email above.")}
          >
            <span className="g-mark">G</span>
            Continue with Google
          </button>
        )}

        <div className="login-toggle">
          {mode === "login" && "New here? "}
          {mode === "register" && "Already have an account? "}
          <button
            type="button"
            onClick={() => switchMode(mode === "login" ? "register" : "login")}
          >
            {{ login: "Create an account", register: "Log in", forgot: "Back to log in" }[mode]}
          </button>
        </div>

        <p className="login-fineprint">
          By continuing you agree to the terms. This is a research prototype.
        </p>
      </motion.div>
    </main>
  );
}
