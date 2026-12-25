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
    <section className="w-full max-w-md rounded-2xl border border-[#e7dfd5] bg-white p-7 shadow-sm sm:p-8">
      <div className="text-center">
        <p className="text-2xl font-bold tracking-tight text-[#1f1a17]">
          Twiggy <span className="text-[#c2410c]">Genie</span>
        </p>
        <p className="mt-1.5 text-sm text-stone-600">
          Order food safely through chat, with your diet and allergy rules enforced automatically.
        </p>
      </div>

      <div className="my-6 border-t border-[#efe9e0]" />

      <h1 className="text-lg font-semibold tracking-tight text-[#1f1a17]">
        {isSignup ? 'Create your account' : 'Log in'}
      </h1>

      <form className="mt-4 space-y-4" onSubmit={handleSubmit}>
        <div>
          <label htmlFor="auth-email" className="block text-sm font-medium text-stone-800">
            Email
          </label>
          <input
            id="auth-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm text-[#1f1a17] transition-colors placeholder:text-stone-400 focus:border-[#c2410c] focus:bg-white focus:outline-none focus:ring-2 focus:ring-orange-600/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
          />
        </div>

        <div>
          <label htmlFor="auth-password" className="block text-sm font-medium text-stone-800">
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
            className="mt-1.5 w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm text-[#1f1a17] transition-colors placeholder:text-stone-400 focus:border-[#c2410c] focus:bg-white focus:outline-none focus:ring-2 focus:ring-orange-600/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
          />
          {isSignup && (
            <p className="mt-1.5 text-xs text-stone-600">Minimum 8 characters.</p>
          )}
        </div>

        {error && (
          <p className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800" role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="min-h-[44px] w-full rounded-xl bg-[#c2410c] px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50"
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

      <p className="mt-5 text-center text-sm text-stone-600">
        {isSignup ? 'Already have an account?' : 'Need an account?'}{' '}
        <button
          type="button"
          onClick={() => onNavigate(isSignup ? '/login' : '/signup')}
          className="rounded font-semibold text-[#c2410c] underline underline-offset-2 transition-colors hover:text-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2"
        >
          {isSignup ? 'Log in' : 'Sign up'}
        </button>
      </p>
    </section>
  );
}
