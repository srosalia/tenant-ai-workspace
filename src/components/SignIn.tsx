"use client";

import { useState, type FormEvent } from "react";
import { createClient } from "@supabase/supabase-js";
import { WorkspaceApp } from "./WorkspaceApp";

export function SignIn({ config }: { config: { url: string; key: string } }) {
  const [client] = useState(() => createClient(config.url, config.key, {
    auth: { persistSession: false, detectSessionInUrl: false, autoRefreshToken: false },
  }));
  const [session, setSession] = useState<{ token: string; tenant: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const { data } = await client.auth.signInWithPassword({
        email: String(form.get("email")), password: String(form.get("password")),
      });
      const token = data.session?.access_token;
      if (!token) throw new Error();
      const res = await fetch("/api/tenants", {
        headers: { authorization: "Bearer " + token }, cache: "no-store",
      });
      if (!res.ok) throw new Error();
      const tenant = (await res.json()).tenants[0]?.id;
      if (!tenant) throw new Error();
      setSession({ token, tenant });
    } catch {
      setError("Could not open a workspace. Check your sign-in and membership.");
    } finally {
      setBusy(false);
    }
  }

  if (session) return (
    <>
      <button className="px-6 py-2 text-sm font-semibold" onClick={() => {
        setSession(null);
        void client.auth.signOut({ scope: "local" });
      }}>Sign out</button>
      <WorkspaceApp token={session.token} initialTenant={session.tenant} />
    </>
  );
  return (
    <main className="mx-auto max-w-sm p-6">
      <h1 className="my-6 text-2xl font-bold">Sign in to your workspace</h1>
      <form className="grid gap-4" onSubmit={login}>
        <label>Email<input className="block w-full rounded border p-2" name="email"
          type="email" autoComplete="username" required /></label>
        <label>Password<input className="block w-full rounded border p-2" name="password"
          type="password" autoComplete="current-password" required /></label>
        <button className="rounded bg-cobalt p-3 text-white" disabled={busy}>Sign in</button>
        {error && <p role="alert">{error}</p>}
      </form>
    </main>
  );
}
