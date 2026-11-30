import { loginAction } from "../actions";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  return (
    <div className="auth">
      <div className="auth-head">
        <span className="brand-mark large" aria-hidden="true">R</span>
        <h1>Sign in to Rample</h1>
        <p className="muted">Short-form video ads built from your own photos.</p>
      </div>
      <Flash searchParams={await searchParams} />
      <form action={loginAction} className="card stack auth-card">
        <div><label htmlFor="email">Email</label><input id="email" name="email" type="email" required autoComplete="email" autoFocus /></div>
        <div><label htmlFor="password">Password</label><input id="password" name="password" type="password" required autoComplete="current-password" /></div>
        <Submit className="primary block">Sign in</Submit>
      </form>
    </div>
  );
}
