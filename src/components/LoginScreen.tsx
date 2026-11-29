import React, { useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { AlertCircle, Eye, EyeOff } from "lucide-react";
import { getSupabaseClient } from "../lib/supabase";

function AppLogo({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width="64"
      height="64"
      role="img"
      aria-label="Patient & Visitor Parking Voucher Generator logo"
      className={className}
    >
      <rect width="64" height="64" rx="14" fill="#005EB8" />
      <circle cx="32" cy="26" r="15" fill="none" stroke="#fff" strokeWidth="4" />
      <text x="32" y="33" fontSize="18" fill="white" fontFamily="Arial, sans-serif" fontWeight="700" textAnchor="middle">P</text>
      <rect x="18" y="44" width="28" height="8" rx="2" fill="#fff" />
    </svg>
  );
}

interface LoginScreenProps {
  onSignedIn?: (session: Session) => void;
}

const EMPTY_FIELDS_ERROR = "Enter your email and password.";
const WRONG_CREDENTIALS_ERROR = "Wrong email or password. Please try again.";
const CONNECTION_ERROR = "Can\u2019t reach the server. Check your internet connection and try again.";

function mapSignInErrorMessage(err: unknown): string {
  const errObj = err as { name?: string; message?: string; status?: number } | null | undefined;
  const name = String(errObj?.name || "");
  const message = String(errObj?.message || "").toLowerCase();
  const status = typeof errObj?.status === "number" ? errObj.status : undefined;

  const isOffline =
    typeof navigator !== "undefined" &&
    "onLine" in navigator &&
    navigator.onLine === false;

  if (
    isOffline ||
    name === "AuthRetryableFetchError" ||
    err instanceof TypeError ||
    status === 0 ||
    (status !== undefined && status >= 500) ||
    message.includes("failed to fetch") ||
    message.includes("network") ||
    message.includes("fetch") ||
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("offline") ||
    message.includes("load failed") ||
    message.includes("econn") ||
    message.includes("enotfound")
  ) {
    return CONNECTION_ERROR;
  }

  return WRONG_CREDENTIALS_ERROR;
}

export function LoginScreen({ onSignedIn }: LoginScreenProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError(EMPTY_FIELDS_ERROR);
      return;
    }

    const client = getSupabaseClient();
    if (!client) {
      setError(CONNECTION_ERROR);
      return;
    }

    setError(null);
    setIsSubmitting(true);

    try {
      const { data, error: authError } = await client.auth.signInWithPassword({
        email: trimmedEmail,
        password
      });

      if (authError) {
        setError(mapSignInErrorMessage(authError));
        return;
      }

      if (!data?.session) {
        setError(WRONG_CREDENTIALS_ERROR);
        return;
      }

      setPassword("");
      onSignedIn?.(data.session);
    } catch (err) {
      setError(mapSignInErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="park-app min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-[400px] rounded-2xl bg-white dark:bg-[#07152b] border border-slate-200 dark:border-[#163657] shadow-xl p-6 sm:p-8 text-slate-900 dark:text-slate-100">
        <div className="flex flex-col items-center text-center mb-6">
          <AppLogo className="mb-4" />
          <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white leading-snug">
            Patient &amp; Visitor Parking Voucher Generator
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Sign in to continue
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form noValidate onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="login-email"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Email
            </label>
            <input
              id="login-email"
              type="email"
              name="email"
              autoComplete="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Enter your email"
              disabled={isSubmitting}
              className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#040f20] border border-slate-300 dark:border-[#1c3b5e] text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20 disabled:opacity-60 transition"
            />
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Password
            </label>
            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? "text" : "password"}
                name="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                disabled={isSubmitting}
                className="w-full h-10 pl-3 pr-16 rounded-xl bg-slate-50 dark:bg-[#040f20] border border-slate-300 dark:border-[#1c3b5e] text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-[#1A73E8] focus:ring-2 focus:ring-[#1A73E8]/20 disabled:opacity-60 transition"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                disabled={isSubmitting}
                className="absolute inset-y-0 right-1.5 my-auto h-7 px-2 rounded-lg text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800/70 inline-flex items-center gap-1 cursor-pointer disabled:opacity-60 transition-colors"
              >
                {showPassword ? (
                  <EyeOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="text-xs font-medium">{showPassword ? "Hide" : "Show"}</span>
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full h-10 rounded-xl bg-[#1A73E8] hover:bg-blue-700 active:translate-y-[1px] disabled:opacity-60 disabled:cursor-not-allowed text-white shadow-sm transition cursor-pointer flex items-center justify-center"
          >
            <span className="text-sm font-semibold">
              {isSubmitting ? "Signing in\u2026" : "Sign in"}
            </span>
          </button>
        </form>

        <p className="mt-6 text-center text-[11px] text-slate-500 dark:text-slate-400">
          Authorised use only. Contains patient and visitor data.
        </p>
      </div>
    </div>
  );
}
