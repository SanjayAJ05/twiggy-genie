import { useCallback, useEffect, useState } from 'react';
import { AuthForm } from './components/AuthForm.tsx';
import { ChatPage } from './components/ChatPage.tsx';
import { ProfilePage } from './components/ProfilePage.tsx';
import { getProfile, logout, type AuthProfileResponse } from './lib/api.ts';

function normalizePath(pathname: string): string {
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
    <div className="min-h-screen bg-neutral-50 text-neutral-900">
      <header className="border-b border-neutral-200 bg-white">
        <div className={`mx-auto flex items-center justify-between px-4 py-3 ${route === '/chat' ? 'max-w-6xl' : 'max-w-3xl'}`}>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="text-base font-semibold tracking-tight text-neutral-900"
          >
            Twiggy Genie
          </button>
          <nav className="flex items-center gap-4 text-sm">
            {session ? (
              <>
                <button
                  type="button"
                  onClick={() => navigate('/chat')}
                  className={route === '/chat' ? 'font-medium text-neutral-900' : 'text-neutral-700 hover:text-neutral-900'}
                >
                  Chat
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/profile')}
                  className={route === '/profile' ? 'font-medium text-neutral-900' : 'text-neutral-700 hover:text-neutral-900'}
                >
                  Profile
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="text-neutral-700 hover:text-neutral-900"
                >
                  Log out
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => navigate('/login')}
                  className="text-neutral-700 hover:text-neutral-900"
                >
                  Log in
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/signup')}
                  className="rounded-md bg-neutral-900 px-3 py-1.5 text-white hover:bg-neutral-800"
                >
                  Sign up
                </button>
              </>
            )}
          </nav>
        </div>
      </header>

      <main
        className={`mx-auto flex min-h-[calc(100vh-57px)] px-4 ${
          route === '/chat' ? 'max-w-6xl items-start py-6' : 'max-w-3xl items-center justify-center py-10'
        }`}
      >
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
            <p className="text-sm text-neutral-600">Loading...</p>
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
            <p className="w-full text-center text-sm text-neutral-600">Loading...</p>
          ) : session ? (
            <ChatPage />
          ) : (
            <AuthForm
              mode="login"
              onNavigate={navigate}
              onSuccess={(data) => {
                setSession(data);
                navigate('/chat');
              }}
            />
          )
        )}

        {route === '/' && (
          <section className="text-center">
            <h1 className="text-4xl font-semibold tracking-tight text-neutral-900">
              Twiggy Genie
            </h1>
            <div className="mt-6 flex items-center justify-center gap-3">
              {session ? (
                <>
                  <button
                    type="button"
                    onClick={() => navigate('/chat')}
                    className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800"
                  >
                    Open chat
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/profile')}
                    className="rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-neutral-50"
                  >
                    Profile
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => navigate('/signup')}
                    className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800"
                  >
                    Sign up
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/login')}
                    className="rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-neutral-50"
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
