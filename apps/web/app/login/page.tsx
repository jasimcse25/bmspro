"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitted, setSubmitted] = useState(false);

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6 py-12">
      <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-center text-sm font-semibold text-amber-200">
        Demo UI — authentication not implemented yet
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Sign in</CardTitle>
          <CardDescription>
            This form is a UI preview only. It does not authenticate anyone, does not send
            credentials anywhere, and does not create a session.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              setSubmitted(true);
            }}
          >
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="email">Work email</label>
              <Input
                autoComplete="off"
                id="email"
                onChange={(e) => setEmail(e.target.value)}
                placeholder="engineer@example.com"
                type="email"
                value={email}
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="password">Password</label>
              <Input
                autoComplete="off"
                id="password"
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                type="password"
                value={password}
              />
            </div>
            <Button className="w-full" type="submit">Sign in (demo — does nothing)</Button>
            {submitted && (
              <p className="rounded-md bg-slate-800 px-3 py-2 text-sm text-slate-300" role="status">
                Nothing was sent. Authentication is not implemented yet — this is a UI preview.
              </p>
            )}
          </form>
          <div className="mt-4 flex gap-2">
            <Badge variant="outline">No real auth</Badge>
            <Badge variant="outline">No session created</Badge>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
