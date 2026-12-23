import { useState, type FormEvent } from 'react';
import { login, signup, type AuthProfileResponse } from '../lib/api.ts';

interface AuthFormProps {
  mode: 'login' | 'signup';
  onSuccess: (data: AuthProfileResponse) => void;
  onNavigate: (path: string) => void;
}

export function AuthForm({ mode, onSuccess, onNavigate }: AuthFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isSignup = mode === 'signup';

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = isSignup
        ? await signup(email.trim(), password)
        : await login(email.trim(), password);
      onSuccess(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="w-full max-w-sm rounded-lg border border-neutral-200 bg-white p-6">
      <h1 className="text-2xl font-semibold tracking-tight text-neutral-900">
        {isSignup ? 'Sign up' : 'Log in'}
      </h1>
      <p className="mt-1 text-sm text-neutral-600">
        {isSignup
          ? 'Create a Twiggy Genie account.'
          : 'Sign in to manage your profile and MCP tokens.'}
      </p>

      <form className="mt-5 space-y-4" onSubmit={handleSubmit}>
        <div>
          <label htmlFor="auth-email" className="block text-sm font-medium text-neutral-800">
            Email
          </label>
          <input
            id="auth-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm text-neutral-900 focus:border-neutral-900 focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="auth-password" className="block text-sm font-medium text-neutral-800">
            Password
          </label>
          <input
            id="auth-password"
            type="password"
            required
            minLength={isSignup ? 8 : 1}
            autoComplete={isSignup ? 'new-password' : 'current-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm text-neutral-900 focus:border-neutral-900 focus:outline-none"
          />
          {isSignup && (
            <p className="mt-1 text-xs text-neutral-500">Minimum 8 characters.</p>
          )}
        </div>

        {error && (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
        >
          {submitting
            ? isSignup
              ? 'Creating account...'
              : 'Signing in...'
            : isSignup
              ? 'Create account'
              : 'Log in'}
        </button>
      </form>

      <p className="mt-4 text-center text-sm text-neutral-600">
        {isSignup ? 'Already have an account?' : 'Need an account?'}{' '}
        <button
          type="button"
          onClick={() => onNavigate(isSignup ? '/login' : '/signup')}
          className="font-medium text-neutral-900 underline underline-offset-2"
        >
          {isSignup ? 'Log in' : 'Sign up'}
        </button>
      </p>
    </section>
  );
}
