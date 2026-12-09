"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";

/**
 * Real sign-in / registration (Phase 2).
 * Calls POST /api/v1/auth/login and POST /api/v1/auth/register through the
 * Next.js proxy, which stores the tokens as httpOnly cookies — the browser
 * never sees them. Login errors are shown exactly as the backend reports
 * them; the backend deliberately returns the same message for "unknown
 * email" and "wrong password" so this page cannot be used to enumerate
 * accounts. A 429 (too many attempts) gets the friendly rate-limit message
 * from ApiError.friendlyMessage().
 */
export default function LoginPage() {
  const auth = useAuth();
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [organisationName, setOrganisationName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === "login") {
        await auth.login(email.trim(), password);
      } else {
        await auth.register(email.trim(), fullName.trim(), password, organisationName.trim() || undefined);
      }
      router.replace("/dashboard");
    } catch (cause) {
      if (cause instanceof ApiError) {
        setError(
          cause.status === 429
            ? cause.friendlyMessage()
            : (cause.detail() ??
              (cause.status === null
                ? "Could not reach the API. Is the backend running at NEXT_PUBLIC_API_URL?"
                : `Sign-in failed (${cause.status}).`)),
        );
      } else {
        setError(cause instanceof Error ? cause.message : "Sign-in failed.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6 py-12">
      <Card>
        <CardHeader>
          <CardTitle>{mode === "login" ? "Sign in" : "Create your account"}</CardTitle>
          <CardDescription>
            {mode === "login"
              ? "Sign in with the account you registered. Passwords are at least 10 characters."
              : "Registering creates your account. Add an organisation name to create your first organisation (you become its owner); leave it blank to join one you were invited to."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={onSubmit}>
            {mode === "register" && (
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="full-name">Full name</label>
                <Input
                  autoComplete="name"
                  id="full-name"
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ada Engineer"
                  required
                  value={fullName}
                />
              </div>
            )}
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="email">Work email</label>
              <Input
                autoComplete="email"
                id="email"
                onChange={(e) => setEmail(e.target.value)}
                placeholder="engineer@example.com"
                required
                type="email"
                value={email}
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="password">Password</label>
              <Input
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                id="password"
                minLength={10}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••"
                required
                type="password"
                value={password}
              />
              {mode === "register" && (
                <p className="text-xs text-slate-500">At least 10 characters.</p>
              )}
            </div>
            {mode === "register" && (
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="organisation-name">
                  Organisation name (optional)
                </label>
                <Input
                  autoComplete="organization"
                  id="organisation-name"
                  onChange={(e) => setOrganisationName(e.target.value)}
                  placeholder="Acme BMS Ltd"
                  value={organisationName}
                />
              </div>
            )}
            {error && (
              <p className="rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">
                {error}
              </p>
            )}
            <Button className="w-full" disabled={busy} type="submit">
              {busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
            </Button>
          </form>
          <p className="mt-4 text-center text-sm text-slate-400">
            {mode === "login" ? (
              <>
                No account yet?{" "}
                <button
                  className="font-medium text-sky-400 hover:underline"
                  onClick={() => {
                    setError(null);
                    setMode("register");
                  }}
                  type="button"
                >
                  Register
                </button>
              </>
            ) : (
              <>
                Already have an account?{" "}
                <button
                  className="font-medium text-sky-400 hover:underline"
                  onClick={() => {
                    setError(null);
                    setMode("login");
                  }}
                  type="button"
                >
                  Sign in
                </button>
              </>
            )}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
