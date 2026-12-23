import { useState, type FormEvent } from 'react';
import {
  ALLERGENS,
  CITIES,
  DIETS,
  createMcpToken,
  updateProfile,
  type AuthProfileResponse,
  type CreatedTokenResponse,
} from '../lib/api.ts';

interface ProfilePageProps {
  data: AuthProfileResponse;
  onUpdated: (data: AuthProfileResponse) => void;
  onLogout: () => Promise<void>;
}

export function ProfilePage({ data, onUpdated, onLogout }: ProfilePageProps) {
  const [city, setCity] = useState(data.profile.city);
  const [address, setAddress] = useState(data.profile.address);
  const [lat, setLat] = useState(data.profile.lat === null ? '' : String(data.profile.lat));
  const [lng, setLng] = useState(data.profile.lng === null ? '' : String(data.profile.lng));
  const [diet, setDiet] = useState(data.profile.diet);
  const [allergens, setAllergens] = useState<string[]>(data.profile.allergens);
  const [budget, setBudget] = useState(String(data.profile.budget));

  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [creatingToken, setCreatingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<CreatedTokenResponse | null>(null);
  const [copied, setCopied] = useState(false);

  function toggleAllergen(allergen: string) {
    setAllergens((prev) =>
      prev.includes(allergen) ? prev.filter((item) => item !== allergen) : [...prev, allergen],
    );
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaveError(null);
    setSaveMessage(null);

    const parsedBudget = Number(budget.trim());
    if (!Number.isInteger(parsedBudget) || parsedBudget < 0) {
      setSaveError('Budget must be a non-negative whole number.');
      return;
    }

    const latTrimmed = lat.trim();
    const lngTrimmed = lng.trim();
    if ((latTrimmed === '') !== (lngTrimmed === '')) {
      setSaveError('Provide both latitude and longitude, or leave both blank.');
      return;
    }

    const parsedLat = latTrimmed === '' ? null : Number(latTrimmed);
    const parsedLng = lngTrimmed === '' ? null : Number(lngTrimmed);
    if (
      (parsedLat !== null && !Number.isFinite(parsedLat)) ||
      (parsedLng !== null && !Number.isFinite(parsedLng))
    ) {
      setSaveError('Latitude and longitude must be valid numbers.');
      return;
    }

    setSaving(true);
    try {
      const updated = await updateProfile({
        city,
        address: address.trim(),
        lat: parsedLat,
        lng: parsedLng,
        diet,
        allergens,
        budget: parsedBudget,
      });
      onUpdated(updated);
      setSaveMessage('Profile saved.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save profile.');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateToken() {
    setTokenError(null);
    setCopied(false);
    setCreatingToken(true);
    try {
      const result = await createMcpToken('MCP Token');
      setCreatedToken(result);
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Failed to create token.');
    } finally {
      setCreatingToken(false);
    }
  }

  async function handleCopyToken() {
    if (!createdToken) return;
    try {
      await navigator.clipboard.writeText(createdToken.token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="w-full max-w-lg space-y-6">
      <section className="rounded-lg border border-neutral-200 bg-white p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-neutral-900">Profile</h1>
            <p className="mt-1 text-sm text-neutral-600">{data.user.email}</p>
          </div>
          <button
            type="button"
            onClick={() => void onLogout()}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-800 hover:bg-neutral-50"
          >
            Log out
          </button>
        </div>

        <form className="mt-6 space-y-4" onSubmit={handleSave}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-city" className="block text-sm font-medium text-neutral-800">
                City
              </label>
              <select
                id="profile-city"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="mt-1 w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 focus:border-neutral-900 focus:outline-none"
              >
                {CITIES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="profile-diet" className="block text-sm font-medium text-neutral-800">
                Diet
              </label>
              <select
                id="profile-diet"
                value={diet}
                onChange={(e) => setDiet(e.target.value)}
                className="mt-1 w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 focus:border-neutral-900 focus:outline-none"
              >
                {DIETS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="profile-address" className="block text-sm font-medium text-neutral-800">
              Address
            </label>
            <input
              id="profile-address"
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="mt-1 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm text-neutral-900 focus:border-neutral-900 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="profile-budget" className="block text-sm font-medium text-neutral-800">
                Budget
              </label>
              <input
                id="profile-budget"
                type="number"
                min={0}
                step={1}
                required
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                className="mt-1 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm text-neutral-900 focus:border-neutral-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="profile-lat" className="block text-sm font-medium text-neutral-800">
                Latitude (optional)
              </label>
              <input
                id="profile-lat"
                type="text"
                inputMode="decimal"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
                className="mt-1 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm text-neutral-900 focus:border-neutral-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="profile-lng" className="block text-sm font-medium text-neutral-800">
                Longitude (optional)
              </label>
              <input
                id="profile-lng"
                type="text"
                inputMode="decimal"
                value={lng}
                onChange={(e) => setLng(e.target.value)}
                className="mt-1 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm text-neutral-900 focus:border-neutral-900 focus:outline-none"
              />
            </div>
          </div>

          <fieldset>
            <legend className="block text-sm font-medium text-neutral-800">Allergens</legend>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {ALLERGENS.map((item) => (
                <label
                  key={item}
                  className="flex items-center gap-2 rounded-md border border-neutral-200 px-3 py-1.5 text-sm text-neutral-800"
                >
                  <input
                    type="checkbox"
                    checked={allergens.includes(item)}
                    onChange={() => toggleAllergen(item)}
                    className="h-4 w-4 rounded border-neutral-300 text-neutral-900"
                  />
                  <span>{item}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {saveError && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {saveError}
            </p>
          )}
          {saveMessage && (
            <p className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status">
              {saveMessage}
            </p>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save profile'}
          </button>
        </form>
      </section>

      <section className="rounded-lg border border-neutral-200 bg-white p-6">
        <h2 className="text-lg font-semibold text-neutral-900">MCP Token</h2>
        <p className="mt-1 text-sm text-neutral-600">
          Create a personal bearer token for <code className="font-mono text-xs">/mcp</code>. It is shown only once.
        </p>

        <button
          type="button"
          onClick={() => void handleCreateToken()}
          disabled={creatingToken}
          className="mt-4 rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
        >
          {creatingToken ? 'Creating token...' : 'Create MCP token'}
        </button>

        {tokenError && (
          <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            {tokenError}
          </p>
        )}

        {createdToken && (
          <div className="mt-4 rounded-md border border-amber-300 bg-amber-50 p-3">
            <p className="text-xs font-medium text-amber-900">
              Copy this token now. You will not be able to see it again.
            </p>
            <div className="mt-2 flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={createdToken.token}
                aria-label="New MCP token"
                className="w-full rounded border border-amber-300 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-900"
              />
              <button
                type="button"
                onClick={() => void handleCopyToken()}
                className="shrink-0 rounded border border-amber-400 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatedToken(null);
                  setCopied(false);
                }}
                className="shrink-0 rounded px-2 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
              >
                Hide
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
