import { useEffect, useState, type FormEvent } from 'react';
import { Copy, Link2, Trash2, Users } from 'lucide-react';
import {
  ALLERGENS,
  CITIES,
  DIETS,
  addGroupMember,
  createMcpToken,
  createShareLink,
  getGroup,
  getShareLink,
  removeGroupMember,
  revokeShareLink,
  setGroupOrderEnabled,
  updateProfile,
  type AuthProfileResponse,
  type CreatedShareLinkView,
  type CreatedTokenResponse,
  type GroupOrderState,
  type OwnerShareLinkView,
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

  const [group, setGroup] = useState<GroupOrderState | null>(null);
  const [groupLoading, setGroupLoading] = useState(true);
  const [groupBusy, setGroupBusy] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);
  const [groupMessage, setGroupMessage] = useState<string | null>(null);
  const [memberName, setMemberName] = useState('');
  const [memberDiet, setMemberDiet] = useState<string>('veg');
  const [memberAllergens, setMemberAllergens] = useState<string[]>([]);

  const [shareInfo, setShareInfo] = useState<OwnerShareLinkView | null>(null);
  const [createdShare, setCreatedShare] = useState<CreatedShareLinkView | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareMessage, setShareMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getGroup()
      .then((state) => {
        if (active) {
          setGroup(state);
        }
      })
      .catch((err) => {
        if (active) {
          setGroupError(err instanceof Error ? err.message : 'Failed to load group order settings.');
        }
      })
      .finally(() => {
        if (active) {
          setGroupLoading(false);
        }
      });
    getShareLink()
      .then((state) => {
        if (active) {
          setShareInfo(state);
        }
      })
      .catch(() => {
        // Keep group settings usable if share status fails to load.
      });
    return () => {
      active = false;
    };
  }, [data.profile.diet, data.profile.allergens]);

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

  function toggleMemberAllergen(allergen: string) {
    setMemberAllergens((prev) =>
      prev.includes(allergen) ? prev.filter((item) => item !== allergen) : [...prev, allergen],
    );
  }

  async function handleToggleGroupOrder() {
    if (!group || groupBusy) return;
    setGroupError(null);
    setGroupMessage(null);
    setGroupBusy(true);
    try {
      const next = await setGroupOrderEnabled(!group.enabled);
      setGroup(next);
      setGroupMessage(
        next.enabled
          ? `Group order turned on for ${next.people_count} people.`
          : 'Group order turned off. Only your profile rules apply.',
      );
    } catch (err) {
      setGroupError(err instanceof Error ? err.message : 'Failed to update group order setting.');
    } finally {
      setGroupBusy(false);
    }
  }

  async function handleAddMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!group || groupBusy) return;
    const trimmedName = memberName.trim();
    if (!trimmedName) {
      setGroupError('Enter a name for the group member.');
      return;
    }
    setGroupError(null);
    setGroupMessage(null);
    setGroupBusy(true);
    try {
      const next = await addGroupMember({
        name: trimmedName,
        diet: memberDiet,
        allergens: memberAllergens,
      });
      setGroup(next);
      setMemberName('');
      setMemberDiet('veg');
      setMemberAllergens([]);
      setGroupMessage(`Added ${trimmedName} to your group.`);
    } catch (err) {
      setGroupError(err instanceof Error ? err.message : 'Failed to add group member.');
    } finally {
      setGroupBusy(false);
    }
  }

  async function handleRemoveMember(memberId: string, name: string) {
    if (groupBusy) return;
    setGroupError(null);
    setGroupMessage(null);
    setGroupBusy(true);
    try {
      const next = await removeGroupMember(memberId);
      setGroup(next);
      setGroupMessage(`Removed ${name} from your group.`);
    } catch (err) {
      setGroupError(err instanceof Error ? err.message : 'Failed to remove group member.');
    } finally {
      setGroupBusy(false);
    }
  }

  async function handleCreateShareLink() {
    if (shareBusy) return;
    setShareError(null);
    setShareMessage(null);
    setShareCopied(false);
    setShareBusy(true);
    try {
      const created = await createShareLink();
      setCreatedShare(created);
      setShareInfo({
        active: true,
        link: {
          id: created.id,
          expires_at: created.expires_at,
          created_at: created.created_at,
          guest_count: created.guest_count,
        },
      });
      setShareMessage('Share link created. It expires in 2 hours and is shown only once.');
    } catch (err) {
      setShareError(err instanceof Error ? err.message : 'Failed to create share link.');
    } finally {
      setShareBusy(false);
    }
  }

  async function handleCopyShareLink() {
    if (!createdShare) return;
    const url = `${window.location.origin}${createdShare.path}`;
    try {
      await navigator.clipboard.writeText(url);
      setShareCopied(true);
    } catch {
      setShareCopied(false);
    }
  }

  async function handleRevokeShareLink() {
    if (shareBusy) return;
    setShareError(null);
    setShareMessage(null);
    setShareBusy(true);
    try {
      await revokeShareLink();
      setCreatedShare(null);
      setShareCopied(false);
      setShareInfo({ active: false, link: null });
      setShareMessage('Share link revoked. Guests can no longer use it.');
    } catch (err) {
      setShareError(err instanceof Error ? err.message : 'Failed to revoke share link.');
    } finally {
      setShareBusy(false);
    }
  }

  return (
    <div className="w-full max-w-xl space-y-6">
      <section className="rounded-2xl border border-[#e7dfd5] bg-white p-6 shadow-sm sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#1f1a17]">Profile</h1>
            <p className="mt-1 text-sm text-stone-600">{data.user.email}</p>
          </div>
          <button
            type="button"
            onClick={() => void onLogout()}
            className="rounded-xl border border-[#d6cbc0] bg-white px-3.5 py-2 text-sm font-medium text-stone-800 transition-colors hover:bg-[#fcf9f5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2"
          >
            Log out
          </button>
        </div>

        <form className="mt-6 space-y-4" onSubmit={handleSave}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-city" className="block text-sm font-medium text-stone-800">
                City
              </label>
              <select
                id="profile-city"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
              >
                {CITIES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="profile-diet" className="block text-sm font-medium text-stone-800">
                Diet
              </label>
              <select
                id="profile-diet"
                value={diet}
                onChange={(e) => setDiet(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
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
            <label htmlFor="profile-address" className="block text-sm font-medium text-stone-800">
              Address
            </label>
            <input
              id="profile-address"
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="profile-budget" className="block text-sm font-medium text-stone-800">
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
                className="mt-1.5 w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm tabular-nums text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
              />
            </div>

            <div>
              <label htmlFor="profile-lat" className="block text-sm font-medium text-stone-800">
                Latitude (optional)
              </label>
              <input
                id="profile-lat"
                type="text"
                inputMode="decimal"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm tabular-nums text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
              />
            </div>

            <div>
              <label htmlFor="profile-lng" className="block text-sm font-medium text-stone-800">
                Longitude (optional)
              </label>
              <input
                id="profile-lng"
                type="text"
                inputMode="decimal"
                value={lng}
                onChange={(e) => setLng(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm tabular-nums text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
              />
            </div>
          </div>

          <fieldset>
            <legend className="block text-sm font-medium text-stone-800">Allergens</legend>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {ALLERGENS.map((item) => {
                const checked = allergens.includes(item);
                return (
                  <label
                    key={item}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-sm transition-colors ${
                      checked
                        ? 'border-orange-300 bg-orange-50 text-orange-900'
                        : 'border-[#e7dfd5] bg-[#fcf9f5] text-stone-800 hover:bg-stone-100'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAllergen(item)}
                      className="h-4 w-4 rounded border-[#d6cbc0] accent-[#c2410c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-1"
                    />
                    <span>{item}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {saveError && (
            <p className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800" role="alert">
              {saveError}
            </p>
          )}
          {saveMessage && (
            <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800" role="status">
              {saveMessage}
            </p>
          )}

          <button
            type="submit"
            disabled={saving}
            className="min-h-[44px] w-full rounded-xl bg-[#c2410c] px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save profile'}
          </button>
        </form>
      </section>

      <section className="rounded-2xl border border-[#e7dfd5] bg-white p-6 shadow-sm sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-[#c2410c]">
              <Users className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-[#1f1a17]">Group order</h2>
              <p className="mt-0.5 text-sm text-stone-600">
                Add up to 5 people. When turned on, orders follow the strictest diet and all allergies combined.
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={group?.enabled ?? false}
            aria-label="Toggle group order"
            disabled={groupLoading || groupBusy || !group}
            onClick={() => void handleToggleGroupOrder()}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50 ${
              group?.enabled
                ? 'border-[#c2410c] bg-[#c2410c]'
                : 'border-[#d6cbc0] bg-[#efe9e0]'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                group?.enabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {groupLoading && (
          <p className="mt-4 text-sm text-stone-600">Loading group order settings…</p>
        )}

        {!groupLoading && group && (
          <div className="mt-5 space-y-5">
            <div
              className={`rounded-xl border px-4 py-3 text-sm ${
                group.enabled
                  ? 'border-orange-300 bg-orange-50 text-orange-950'
                  : 'border-[#e7dfd5] bg-[#fcf9f5] text-stone-700'
              }`}
            >
              {group.enabled ? (
                <>
                  <p className="font-semibold">
                    Group order on: safe for {group.people_count} people
                  </p>
                  <p className="mt-0.5 text-xs text-orange-900">
                    Diet: {group.effective_diet} · Avoid:{' '}
                    {group.effective_allergens.length > 0
                      ? group.effective_allergens.join(', ')
                      : 'none'}
                  </p>
                </>
              ) : (
                <p>
                  Group order is off. Orders only use your own diet ({data.profile.diet}) and allergies.
                </p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-stone-800">Members</h3>
                <span className="text-xs font-medium text-stone-600 tabular-nums">
                  {group.members.length} / {group.max_members}
                </span>
              </div>

              {group.members.length === 0 ? (
                <p className="mt-2 rounded-xl border border-dashed border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-3 text-sm text-stone-600">
                  No group members added yet.
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {group.members.map((member) => (
                    <li
                      key={member.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e7dfd5] bg-[#fcf9f5] px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[#1f1a17]">
                          {member.name}
                        </p>
                        <p className="text-xs text-stone-600">
                          Diet: {member.diet} · Allergens:{' '}
                          {member.allergens.length > 0 ? member.allergens.join(', ') : 'none'}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={groupBusy}
                        onClick={() => void handleRemoveMember(member.id, member.name)}
                        aria-label={`Remove ${member.name}`}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#d6cbc0] bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Remove</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <form
              onSubmit={handleAddMember}
              className="space-y-3 rounded-xl border border-[#e7dfd5] bg-[#fcf9f5] p-4"
            >
              <h3 className="text-sm font-semibold text-stone-800">Add a member</h3>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="group-member-name" className="block text-xs font-medium text-stone-800">
                    Name
                  </label>
                  <input
                    id="group-member-name"
                    type="text"
                    maxLength={80}
                    placeholder="e.g. Asha"
                    value={memberName}
                    onChange={(e) => setMemberName(e.target.value)}
                    disabled={groupBusy || group.members.length >= group.max_members}
                    className="mt-1 w-full rounded-xl border border-[#d6cbc0] bg-white px-3 py-2 text-sm text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 disabled:opacity-60"
                  />
                </div>

                <div>
                  <label htmlFor="group-member-diet" className="block text-xs font-medium text-stone-800">
                    Diet
                  </label>
                  <select
                    id="group-member-diet"
                    value={memberDiet}
                    onChange={(e) => setMemberDiet(e.target.value)}
                    disabled={groupBusy || group.members.length >= group.max_members}
                    className="mt-1 w-full rounded-xl border border-[#d6cbc0] bg-white px-3 py-2 text-sm text-[#1f1a17] transition-colors focus:border-[#c2410c] focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 disabled:opacity-60"
                  >
                    {DIETS.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <fieldset disabled={groupBusy || group.members.length >= group.max_members}>
                <legend className="block text-xs font-medium text-stone-800">Allergens</legend>
                <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {ALLERGENS.map((item) => {
                    const checked = memberAllergens.includes(item);
                    return (
                      <label
                        key={item}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                          checked
                            ? 'border-orange-300 bg-orange-50 text-orange-900'
                            : 'border-[#e7dfd5] bg-white text-stone-800 hover:bg-stone-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleMemberAllergen(item)}
                          className="h-3.5 w-3.5 rounded border-[#d6cbc0] accent-[#c2410c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
                        />
                        <span>{item}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <button
                type="submit"
                disabled={groupBusy || group.members.length >= group.max_members}
                className="min-h-[40px] rounded-xl bg-[#c2410c] px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50"
              >
                {group.members.length >= group.max_members
                  ? 'Group limit reached (5)'
                  : groupBusy
                    ? 'Updating...'
                    : 'Add member'}
              </button>
            </form>

            <div className="space-y-3 rounded-xl border border-[#e7dfd5] bg-[#fcf9f5] p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-[#c2410c]" aria-hidden="true" />
                  <div>
                    <h3 className="text-sm font-semibold text-stone-800">Share link</h3>
                    <p className="text-xs text-stone-600">
                      Let friends join and add safe items without an account. Links expire in 2 hours. Only you can preview or place the order.
                    </p>
                  </div>
                </div>
              </div>

              {shareInfo?.active && shareInfo.link && (
                <p className="text-xs font-medium text-stone-700">
                  Active link ({shareInfo.link.guest_count} guest
                  {shareInfo.link.guest_count === 1 ? '' : 's'} joined) · expires{' '}
                  {new Date(shareInfo.link.expires_at).toLocaleTimeString('en-IN', {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </p>
              )}

              {createdShare && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3">
                  <p className="text-xs font-semibold text-amber-900">
                    Copy this link now. For safety, only its hash is stored and it won&apos;t be shown again.
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 sm:flex-nowrap">
                    <input
                      type="text"
                      readOnly
                      value={`${window.location.origin}${createdShare.path}`}
                      aria-label="Group share link"
                      className="min-w-0 flex-1 rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-mono text-xs text-[#1f1a17] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCopyShareLink()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      {shareCopied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={shareBusy}
                  onClick={() => void handleCreateShareLink()}
                  className="min-h-[38px] rounded-xl bg-[#c2410c] px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-1 disabled:opacity-50"
                >
                  {shareBusy
                    ? 'Updating...'
                    : shareInfo?.active
                      ? 'Replace share link'
                      : 'Create share link'}
                </button>
                {shareInfo?.active && (
                  <button
                    type="button"
                    disabled={shareBusy}
                    onClick={() => void handleRevokeShareLink()}
                    className="min-h-[38px] rounded-xl border border-red-300 bg-white px-4 py-1.5 text-xs font-semibold text-red-800 transition-colors hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-1 disabled:opacity-50"
                  >
                    Revoke link
                  </button>
                )}
              </div>

              {shareError && (
                <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800" role="alert">
                  {shareError}
                </p>
              )}
              {shareMessage && (
                <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800" role="status">
                  {shareMessage}
                </p>
              )}
            </div>
          </div>
        )}

        {groupError && (
          <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800" role="alert">
            {groupError}
          </p>
        )}
        {groupMessage && (
          <p className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800" role="status">
            {groupMessage}
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-[#e7dfd5] bg-white p-6 shadow-sm sm:p-7">
        <h2 className="text-lg font-semibold text-[#1f1a17]">MCP Token</h2>
        <p className="mt-1 text-sm text-stone-600">
          Create a personal bearer token for <code className="rounded bg-[#faf6f0] px-1.5 py-0.5 font-mono text-xs text-stone-800">/mcp</code>. It is shown only once.
        </p>

        <button
          type="button"
          onClick={() => void handleCreateToken()}
          disabled={creatingToken}
          className="mt-4 min-h-[42px] rounded-xl bg-[#c2410c] px-5 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50"
        >
          {creatingToken ? 'Creating token...' : 'Create MCP token'}
        </button>

        {tokenError && (
          <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800" role="alert">
            {tokenError}
          </p>
        )}

        {createdToken && (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
            <p className="text-xs font-semibold text-amber-900">
              Copy this token now. You will not be able to see it again.
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <input
                type="text"
                readOnly
                value={createdToken.token}
                aria-label="New MCP token"
                className="min-w-0 flex-1 rounded-lg border border-amber-300 bg-white px-3 py-2 font-mono text-xs text-[#1f1a17] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600"
              />
              <button
                type="button"
                onClick={() => void handleCopyToken()}
                className="shrink-0 rounded-lg border border-amber-400 bg-white px-3 py-2 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-1"
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatedToken(null);
                  setCopied(false);
                }}
                className="shrink-0 rounded-lg px-2.5 py-2 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-1"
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
