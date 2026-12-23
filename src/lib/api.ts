export const CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
] as const;

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;

export const ALLERGENS = [
  'dairy',
  'gluten',
  'soy',
  'peanut',
  'tree_nut',
  'egg',
  'shellfish',
] as const;

export interface UserInfo {
  id: string;
  email: string;
}

export interface ProfileData {
  city: string;
  address: string;
  lat: number | null;
  lng: number | null;
  diet: string;
  allergens: string[];
  budget: number;
  updated_at?: string;
}

export interface AuthProfileResponse {
  user: UserInfo;
  profile: ProfileData;
}

export interface CreatedTokenResponse {
  id: string;
  name: string;
  token: string;
  created_at: string;
}

interface ApiErrorBody {
  error?: string;
  details?: Array<{ path?: string; message?: string }>;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  });

  const data = (await response.json().catch(() => ({}))) as T & ApiErrorBody;
  if (!response.ok) {
    const detailMsg = data.details?.map((d) => d.message).filter(Boolean).join('; ');
    const message = detailMsg || data.error || `Request failed (${response.status})`;
    const error = new Error(message) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return data;
}

export function signup(email: string, password: string): Promise<AuthProfileResponse> {
  return requestJson<AuthProfileResponse>('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export function login(email: string, password: string): Promise<AuthProfileResponse> {
  return requestJson<AuthProfileResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export function logout(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/auth/logout', {
    method: 'POST',
  });
}

export function getProfile(): Promise<AuthProfileResponse> {
  return requestJson<AuthProfileResponse>('/api/profile');
}

export function updateProfile(payload: {
  city: string;
  address: string;
  lat: number | null;
  lng: number | null;
  diet: string;
  allergens: string[];
  budget: number;
}): Promise<AuthProfileResponse> {
  return requestJson<AuthProfileResponse>('/api/profile', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function createMcpToken(name = 'MCP Token'): Promise<CreatedTokenResponse> {
  return requestJson<CreatedTokenResponse>('/api/tokens', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}
