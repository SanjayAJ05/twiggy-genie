import { useCallback, useEffect, useState } from 'react';
import { AuthForm } from './components/AuthForm.tsx';
import { ChatPage } from './components/ChatPage.tsx';
import { JoinGroupPage } from './components/JoinGroupPage.tsx';
import { ProfilePage } from './components/ProfilePage.tsx';
import { getProfile, logout, type AuthProfileResponse } from './lib/api.ts';

function extractJoinToken(pathname: string): string | null {
  if (!pathname.startsWith('/join/')) {
    return null;
  }
  const rest = pathname.slice('/join/'.length).replace(/\/+$/, '');
  if (!rest || rest.includes('/')) {
    return null;
  }
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

function normalizePath(pathname: string): string {
  if (extractJoinToken(pathname) !== null) {
    return pathname;
  }
  if (
    pathname === '/signup' ||
    pathname === '/login' ||
    pathname === '/profile' ||
    pathname === '/chat'
  ) {
    return pathname;
  }
  return '/';
}

export default function App() {
  const [route, setRoute] = useState<string>(() => normalizePath(window.location.pathname));
  const [session, setSession] = useState<AuthProfileResponse | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const joinToken = extractJoinToken(route);

  const navigate = useCallback((nextPath: string) => {
    const normalized = normalizePath(nextPath);
    if (window.location.pathname !== normalized) {
      window.history.pushState({}, '', normalized);
    }
    setRoute(normalized);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRoute(normalizePath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let active = true;
    getProfile()
      .then((data) => {
        if (active) {
          setSession(data);
        }
      })
      .catch(() => {
        if (active) {
          setSession(null);
        }
      })
      .finally(() => {
        if (active) {
          setCheckingAuth(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleLogout() {
    window.dispatchEvent(new Event('tg-logout'));
    await logout().catch(() => {});
    setSession(null);
    navigate('/');
  }

  return (
    <div className="min-h-dvh bg-[#faf6f0] text-[#1f1a17]">
      <header className="sticky top-0 z-20 border-b border-[#e7dfd5] bg-white/95 backdrop-blur-sm">
        <div
          className={`mx-auto flex h-15 items-center justify-between gap-4 px-4 sm:px-6 ${
            route === '/chat' ? 'max-w-7xl' : joinToken ? 'max-w-6xl' : 'max-w-4xl'
          }`}
        >
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg px-1.5 py-1 text-lg font-bold tracking-tight text-[#1f1a17] transition-colors hover:text-[#c2410c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2"
          >
            <img src="/favicon.svg" alt="" className="h-7 w-7 rounded-lg" />
            <span>
              Twiggy <span className="text-[#c2410c]">Genie</span>
            </span>
          </button>
          <nav className="flex items-center gap-1.5 text-sm sm:gap-2" aria-label="Primary">
            {session ? (
              <>
                <button
                  type="button"
                  onClick={() => navigate('/chat')}
                  className={`whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 ${
                    route === '/chat'
                      ? 'bg-orange-50 text-orange-800'
                      : 'text-stone-700 hover:bg-stone-100 hover:text-stone-900'
                  }`}
                >
                  Chat
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/profile')}
                  className={`whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 ${
                    route === '/profile'
                      ? 'bg-orange-50 text-orange-800'
                      : 'text-stone-700 hover:bg-stone-100 hover:text-stone-900'
                  }`}
                >
                  Profile
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 font-medium text-stone-700 transition-colors hover:bg-stone-100 hover:text-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2"
                >
                  Log out
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => navigate('/login')}
                  className="whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 font-medium text-stone-700 transition-colors hover:bg-stone-100 hover:text-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2"
                >
                  Log in
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/signup')}
                  className="whitespace-nowrap shrink-0 rounded-xl bg-[#c2410c] px-4 py-1.5 font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2"
                >
                  Sign up
                </button>
              </>
            )}
          </nav>
        </div>
      </header>

      <main
        className={`mx-auto flex min-h-[calc(100dvh-61px)] px-3 sm:px-6 ${
          route === '/chat'
            ? 'max-w-7xl items-start py-3 sm:py-4'
            : joinToken
              ? 'max-w-6xl items-start justify-center py-6 sm:py-8'
              : 'max-w-4xl items-center justify-center py-10 sm:py-14'
        }`}
      >
        {joinToken && <JoinGroupPage token={joinToken} />}

        {route === '/signup' && (
          <AuthForm
            mode="signup"
            onNavigate={navigate}
            onSuccess={(data) => {
              setSession(data);
              navigate('/profile');
            }}
          />
        )}

        {route === '/login' && (
          <AuthForm
            mode="login"
            onNavigate={navigate}
            onSuccess={(data) => {
              setSession(data);
              navigate('/profile');
            }}
          />
        )}

        {route === '/profile' && (
          checkingAuth ? (
            <p className="text-sm text-stone-600">Loading...</p>
          ) : session ? (
            <ProfilePage
              data={session}
              onUpdated={(updated) => setSession(updated)}
              onLogout={handleLogout}
            />
          ) : (
            <AuthForm
              mode="login"
              onNavigate={navigate}
              onSuccess={(data) => {
                setSession(data);
                navigate('/profile');
              }}
            />
          )
        )}

        {route === '/chat' && (
          checkingAuth ? (
            <p className="w-full py-12 text-center text-sm text-stone-600">Loading...</p>
          ) : session ? (
            <ChatPage />
          ) : (
            <div className="flex w-full justify-center py-8">
              <AuthForm
                mode="login"
                onNavigate={navigate}
                onSuccess={(data) => {
                  setSession(data);
                  navigate('/chat');
                }}
              />
            </div>
          )
        )}

        {route === '/' && (
          <section className="w-full max-w-md rounded-2xl border border-[#e7dfd5] bg-white p-8 text-center shadow-sm sm:p-10">
            <h1 className="inline-flex items-center justify-center gap-3 text-3xl font-bold tracking-tight text-[#1f1a17] sm:text-4xl">
              <img src="/favicon.svg" alt="" className="h-10 w-10 rounded-xl shadow-xs sm:h-11 sm:w-11" />
              <span>
                Twiggy <span className="text-[#c2410c]">Genie</span>
              </span>
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-stone-600 sm:text-base">
              Order food safely through chat, with your diet and allergy rules enforced automatically.
            </p>
            <div className="mt-7 flex flex-col justify-center gap-3 sm:flex-row">
              {session ? (
                <>
                  <button
                    type="button"
                    onClick={() => navigate('/chat')}
                    className="min-h-[44px] rounded-xl bg-[#c2410c] px-6 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2"
                  >
                    Open chat
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/profile')}
                    className="min-h-[44px] rounded-xl border border-[#d6cbc0] bg-white px-6 py-2.5 text-sm font-semibold text-stone-800 transition-colors hover:bg-[#fcf9f5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2"
                  >
                    Profile
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => navigate('/signup')}
                    className="min-h-[44px] rounded-xl bg-[#c2410c] px-6 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2"
                  >
                    Sign up
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/login')}
                    className="min-h-[44px] rounded-xl border border-[#d6cbc0] bg-white px-6 py-2.5 text-sm font-semibold text-stone-800 transition-colors hover:bg-[#fcf9f5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2"
                  >
                    Log in
                  </button>
                </>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
