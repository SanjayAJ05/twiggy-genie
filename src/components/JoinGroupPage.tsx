import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Clock,
  Plus,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  Users,
} from 'lucide-react';
import {
  ALLERGENS,
  DIETS,
  addShareCartItem,
  getShareCart,
  getShareLinkInfo,
  getShareMenu,
  joinShareLink,
  removeShareCartItem,
  type GuestCartView,
  type GuestMenuView,
  type GuestProfileView,
  type GuestShareInfoView,
} from '../lib/api.ts';

interface JoinGroupPageProps {
  token: string;
}

const EMPTY_GUEST_CART: GuestCartView = {
  restaurant_id: null,
  restaurant_name: null,
  items: [],
  item_count: 0,
  total: 0,
};

function formatCurrency(amount: number): string {
  return `₹${Number.isFinite(amount) ? amount.toFixed(0) : '0'}`;
}

function formatExpiry(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function JoinGroupPage({ token }: JoinGroupPageProps) {
  const [info, setInfo] = useState<GuestShareInfoView | null>(null);
  // Kept strictly in memory (never localStorage/sessionStorage); HttpOnly cookie backs refreshes.
  const [guestToken, setGuestToken] = useState<string | null>(null);
  const [guest, setGuest] = useState<GuestProfileView | null>(null);
  const [loading, setLoading] = useState(true);
  const [linkError, setLinkError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [diet, setDiet] = useState<string>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [menu, setMenu] = useState<GuestMenuView | null>(null);
  const [cart, setCart] = useState<GuestCartView>(EMPTY_GUEST_CART);
  const [query, setQuery] = useState('');
  const [loadingMenu, setLoadingMenu] = useState(false);
  const [busyDishId, setBusyDishId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const loadMenuAndCart = useCallback(
    async (activeGuestToken: string | null, dishQuery?: string) => {
      setLoadingMenu(true);
      setActionError(null);
      try {
        const [menuData, cartData] = await Promise.all([
          getShareMenu(
            token,
            activeGuestToken,
            dishQuery?.trim() ? { dish_query: dishQuery.trim() } : undefined,
          ),
          getShareCart(token, activeGuestToken),
        ]);
        setMenu(menuData);
        setCart(cartData);
      } catch (err) {
        const status = (err as Error & { status?: number }).status;
        if (status === 410 || status === 404) {
          setLinkError(err instanceof Error ? err.message : 'This group order link is no longer active.');
        } else {
          setActionError(err instanceof Error ? err.message : 'Unable to load safe menu.');
        }
      } finally {
        setLoadingMenu(false);
      }
    },
    [token],
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLinkError(null);
    getShareLinkInfo(token, null)
      .then((data) => {
        if (!active) return;
        setInfo(data);
        if (data.joined && data.guest) {
          setGuest(data.guest);
          void loadMenuAndCart(null);
        }
      })
      .catch((err) => {
        if (!active) return;
        setLinkError(err instanceof Error ? err.message : 'This group order link is invalid.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, loadMenuAndCart]);

  function toggleAllergen(item: string) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  }

  async function handleJoin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setJoinError('Please enter your name.');
      return;
    }
    setJoinError(null);
    setJoining(true);
    try {
      const joined = await joinShareLink(token, {
        name: trimmed,
        diet,
        allergens,
      });
      setGuestToken(joined.guest_token);
      setGuest(joined.guest);
      setInfo((prev) =>
        prev
          ? {
              ...prev,
              joined: true,
              guest: joined.guest,
              member_count: prev.member_count + 1,
            }
          : prev,
      );
      await loadMenuAndCart(joined.guest_token);
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      if (status === 410 || status === 404) {
        setLinkError(err instanceof Error ? err.message : 'This group order link is no longer active.');
      } else {
        setJoinError(err instanceof Error ? err.message : 'Unable to join this group order.');
      }
    } finally {
      setJoining(false);
    }
  }

  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadMenuAndCart(guestToken, query);
  }

  async function handleAddDish(dishId: string, dishName: string) {
    setActionError(null);
    setActionMessage(null);
    setBusyDishId(dishId);
    try {
      const updated = await addShareCartItem(token, guestToken, {
        dish_id: dishId,
        quantity: 1,
      });
      setCart(updated);
      setActionMessage(`Added ${dishName} to the shared cart.`);
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      if (status === 410 || status === 404) {
        setLinkError(err instanceof Error ? err.message : 'This group order link is no longer active.');
      } else {
        setActionError(err instanceof Error ? err.message : 'Could not add that item.');
      }
    } finally {
      setBusyDishId(null);
    }
  }

  async function handleRemoveOwnDish(dishId: string, dishName: string) {
    setActionError(null);
    setActionMessage(null);
    setBusyDishId(dishId);
    try {
      const updated = await removeShareCartItem(token, guestToken, dishId);
      setCart(updated);
      setActionMessage(`Removed your ${dishName} from the shared cart.`);
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      if (status === 410 || status === 404) {
        setLinkError(err instanceof Error ? err.message : 'This group order link is no longer active.');
      } else {
        setActionError(err instanceof Error ? err.message : 'Could not remove that item.');
      }
    } finally {
      setBusyDishId(null);
    }
  }

  if (loading) {
    return (
      <div className="w-full max-w-md rounded-2xl border border-[#e7dfd5] bg-white p-8 text-center shadow-sm">
        <p className="text-sm text-stone-600">Opening group order link…</p>
      </div>
    );
  }

  if (linkError || !info) {
    return (
      <section className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-7 text-center shadow-sm">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-red-50 text-red-700">
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-xl font-bold tracking-tight text-[#1f1a17]">
          Link unavailable
        </h1>
        <p className="mt-2 text-sm text-stone-600">
          {linkError || 'This group order link is invalid or has expired.'}
        </p>
      </section>
    );
  }

  if (!guest) {
    const isFull = info.member_count >= info.max_members;
    return (
      <section className="w-full max-w-md rounded-2xl border border-[#e7dfd5] bg-white p-6 shadow-sm sm:p-8">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-[#c2410c]">
            <Users className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-[#1f1a17]">
              Join group order
            </h1>
            <p className="mt-0.5 text-sm text-stone-600">
              Ordering in {info.city} · Link expires around {formatExpiry(info.expires_at)}
            </p>
          </div>
        </div>

        <p className="mt-4 rounded-xl border border-[#e7dfd5] bg-[#fcf9f5] px-3.5 py-2.5 text-xs text-stone-700">
          Enter your name, diet, and allergies. You will only see dishes safe for everyone in this group. Only the host can preview or place the order.
        </p>

        {isFull ? (
          <p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-3 text-sm text-amber-900" role="alert">
            This group order already has the maximum of {info.max_members} members.
          </p>
        ) : (
          <form onSubmit={handleJoin} className="mt-5 space-y-4">
            <div>
              <label htmlFor="guest-name" className="block text-sm font-medium text-stone-800">
                Your name
              </label>
              <input
                id="guest-name"
                type="text"
                maxLength={80}
                required
                placeholder="e.g. Asha"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={joining}
                className="mt-1.5 w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 disabled:opacity-60"
              />
            </div>

            <div>
              <label htmlFor="guest-diet" className="block text-sm font-medium text-stone-800">
                Diet
              </label>
              <select
                id="guest-diet"
                value={diet}
                onChange={(e) => setDiet(e.target.value)}
                disabled={joining}
                className="mt-1.5 w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 disabled:opacity-60"
              >
                {DIETS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>

            <fieldset disabled={joining}>
              <legend className="block text-sm font-medium text-stone-800">Allergens</legend>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {ALLERGENS.map((item) => {
                  const checked = allergens.includes(item);
                  return (
                    <label
                      key={item}
                      className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-xs transition-colors ${
                        checked
                          ? 'border-orange-300 bg-orange-50 text-orange-900'
                          : 'border-[#e7dfd5] bg-[#fcf9f5] text-stone-800 hover:bg-stone-100'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleAllergen(item)}
                        className="h-3.5 w-3.5 rounded border-[#d6cbc0] accent-[#c2410c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
                      />
                      <span>{item}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {joinError && (
              <p className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800" role="alert">
                {joinError}
              </p>
            )}

            <button
              type="submit"
              disabled={joining}
              className="min-h-[44px] w-full rounded-xl bg-[#c2410c] px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50"
            >
              {joining ? 'Joining…' : 'Join group order'}
            </button>
          </form>
        )}
      </section>
    );
  }

  return (
    <div className="grid w-full max-w-6xl grid-cols-1 gap-4 lg:grid-cols-3 lg:gap-5">
      <section className="space-y-4 lg:col-span-2">
        <div className="rounded-2xl border border-[#e7dfd5] bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold tracking-tight text-[#1f1a17]">
                Add dishes to the group cart
              </h1>
              <p className="mt-1 text-sm text-stone-600">
                Joined as <span className="font-semibold text-[#1f1a17]">{guest.name}</span> ({guest.diet}
                {guest.allergens.length > 0 ? `, avoiding ${guest.allergens.join(', ')}` : ''}) · {info.city}
              </p>
            </div>
            <span className="inline-flex items-center gap-1 rounded-xl border border-orange-200 bg-orange-50 px-3 py-1.5 text-xs font-medium text-orange-900">
              <Clock className="h-3.5 w-3.5 text-[#c2410c]" aria-hidden="true" />
              Expires {formatExpiry(info.expires_at)}
            </span>
          </div>

          <form onSubmit={handleSearch} className="mt-4 flex gap-2">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search safe dishes (e.g. dosa, biryani, tofu)…"
                aria-label="Search safe dishes"
                className="min-h-[42px] w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] py-2 pl-9 pr-3.5 text-sm text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
              />
            </div>
            <button
              type="submit"
              disabled={loadingMenu}
              className="min-h-[42px] shrink-0 rounded-xl bg-[#c2410c] px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50"
            >
              Search
            </button>
          </form>

          {actionError && (
            <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800" role="alert">
              {actionError}
            </p>
          )}
          {actionMessage && (
            <p className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800" role="status">
              {actionMessage}
            </p>
          )}
        </div>

        <div className="space-y-3">
          {loadingMenu && (
            <p className="rounded-2xl border border-[#e7dfd5] bg-white p-6 text-center text-sm text-stone-600">
              Loading dishes safe for everyone…
            </p>
          )}

          {!loadingMenu && menu && menu.restaurants.length === 0 && (
            <p className="rounded-2xl border border-[#e7dfd5] bg-white p-6 text-center text-sm text-stone-600">
              No dishes matching this search are safe for everyone in the group right now.
            </p>
          )}

          {!loadingMenu &&
            menu?.restaurants.map((rest) => (
              <article
                key={rest.id}
                className="rounded-2xl border border-[#e7dfd5] bg-white p-5 shadow-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#efe9e0] pb-3">
                  <div>
                    <h2 className="text-base font-bold text-[#1f1a17]">{rest.name}</h2>
                    <p className="text-xs text-stone-600">
                      {rest.cuisine} · {rest.eta_minutes} min · ★ {rest.rating}
                    </p>
                  </div>
                  {!rest.accepting_orders && (
                    <span className="rounded-lg border border-stone-200 bg-stone-100 px-2.5 py-1 text-xs font-medium text-stone-600">
                      Closed
                    </span>
                  )}
                </div>

                {rest.safe_dishes.length === 0 ? (
                  <p className="mt-3 text-xs text-stone-600">
                    No dishes here match everyone&apos;s restrictions.
                  </p>
                ) : (
                  <ul className="mt-3 divide-y divide-[#f2ece4]">
                    {rest.safe_dishes.map((dish) => (
                      <li
                        key={dish.id}
                        className="flex items-center justify-between gap-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-[#1f1a17]">
                            {dish.name}
                          </p>
                          <p className="text-xs text-stone-600 tabular-nums">
                            {formatCurrency(dish.price)} · {dish.veg_type}
                            {dish.jain_friendly ? ' · jain' : ''} · spice {dish.spice_level}/5
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={!rest.accepting_orders || busyDishId === dish.id}
                          onClick={() => void handleAddDish(dish.id, dish.name)}
                          className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-xl bg-[#c2410c] px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-1 disabled:opacity-50"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          {busyDishId === dish.id ? 'Adding…' : 'Add'}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ))}
        </div>
      </section>

      <aside className="lg:sticky lg:top-19 lg:self-start">
        <div className="rounded-2xl border border-[#e7dfd5] bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between border-b border-[#efe9e0] pb-3">
            <div className="flex items-center gap-2">
              <ShoppingBag className="h-4 w-4 text-[#c2410c]" aria-hidden="true" />
              <h2 className="text-sm font-bold text-[#1f1a17]">Shared cart</h2>
            </div>
            <button
              type="button"
              onClick={() => void loadMenuAndCart(guestToken, query)}
              disabled={loadingMenu}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-stone-700 transition-colors hover:bg-[#faf6f0] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingMenu ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh
            </button>
          </div>

          <p className="mt-2.5 text-xs text-stone-600">
            You can remove only items you added. The host previews and places the order.
          </p>

          {cart.items.length === 0 ? (
            <p className="mt-4 text-sm text-stone-600">The shared cart is empty.</p>
          ) : (
            <div className="mt-4 space-y-3">
              {cart.restaurant_name && (
                <p className="text-xs font-semibold text-stone-800">{cart.restaurant_name}</p>
              )}
              <ul className="divide-y divide-[#f2ece4] text-sm">
                {cart.items.map((item) => (
                  <li key={item.dish_id} className="space-y-1.5 py-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-stone-800">
                        <span className="font-semibold tabular-nums text-[#1f1a17]">
                          {item.quantity} ×
                        </span>{' '}
                        {item.name}
                      </span>
                      <span className="shrink-0 tabular-nums text-stone-800">
                        {formatCurrency(item.line_total)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-stone-600">
                        {item.contributors
                          .map((c) => `${c.is_you ? 'You' : c.name} (${c.quantity})`)
                          .join(', ')}
                      </p>
                      {item.can_remove && (
                        <button
                          type="button"
                          disabled={busyDishId === item.dish_id}
                          onClick={() => void handleRemoveOwnDish(item.dish_id, item.name)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#d6cbc0] bg-white px-2 py-1 text-[11px] font-medium text-stone-700 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          Remove mine ({item.own_quantity})
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              <div className="flex items-center justify-between border-t border-[#e7dfd5] pt-3 text-sm font-bold text-[#1f1a17]">
                <span>Cart total</span>
                <span className="tabular-nums">{formatCurrency(cart.total)}</span>
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
