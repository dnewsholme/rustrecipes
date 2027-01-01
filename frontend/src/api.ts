import type {
  AboutInfo,
  AdminLogsResponse,
  AdminSettings,
  AdminSystemInfo,
  AdminUser,
  AuditLogEntry,
  AuthState,
  BackupFileInfo,
  CookingTemp,
  MealPlanItem,
  Recipe,
  RecipeInput,
  ScheduledJob,
  ShoppingListItem,
} from './types';

export function getAppBase(): string {
  const metaEl = document.querySelector('meta[name="app-base"]');
  if (metaEl) {
    const content = metaEl.getAttribute('content');
    if (typeof content === 'string') {
      return content.replace(/\/+$/, '');
    }
  }
  if (typeof (window as any).__APP_BASE__ === 'string') {
    return (window as any).__APP_BASE__.replace(/\/+$/, '');
  }
  const baseEl = document.querySelector('base');
  if (baseEl && baseEl.getAttribute('href')) {
    const href = baseEl.getAttribute('href')!;
    if (href !== '/' && href !== './') {
      return href.replace(/\/+$/, '');
    }
  }
  if (window.location.pathname.startsWith('/recipes')) {
    return '/recipes';
  }
  return '';
}

export const getApiBase = (): string => `${getAppBase()}/api/v1`;

/**
 * Validates an external or relative navigation URL, allowing only `http:`, `https:`,
 * or safe same-origin relative paths starting with `/` (and not `//`).
 * Rejects `data:`, `javascript:`, `blob:`, `file:`, `intent:`, and control characters.
 */
export function sanitizeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return null;
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves a Combustion CSV or other local upload URL, strictly allowing only
 * same-origin `/uploads/...` paths (rejecting external origins, traversal, and other schemes).
 */
export function resolveUploadUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim().replace(/&amp;/g, '&');
  if (!trimmed || /[\u0000-\u001F\u007F\\]/.test(trimmed)) return null;
  if (trimmed.startsWith('data:') || trimmed.startsWith('javascript:') || trimmed.startsWith('blob:') || trimmed.startsWith('file:')) {
    return null;
  }

  const appBase = getAppBase();
  let path = trimmed;

  // If an absolute URL is provided, require it to be same-origin
  if (/^https?:\/\//i.test(path)) {
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const parsed = new URL(path);
      if (!origin || parsed.origin !== origin) return null;
      path = parsed.pathname;
    } catch {
      return null;
    }
  }

  // Strip query/hash for validation
  path = path.split(/[?#]/)[0];
  if (!path.startsWith('/')) path = '/' + path;
  if (path.includes('..')) return null;

  if (appBase && path.startsWith(appBase + '/')) {
    path = path.slice(appBase.length);
  } else if (path.startsWith('/recipes/')) {
    path = path.slice('/recipes'.length);
  }
  if (path.startsWith('/data/uploads/')) {
    path = path.replace('/data/uploads/', '/uploads/');
  }

  if (!path.startsWith('/uploads/')) {
    if (
      /\.csv$/i.test(path) ||
      /^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(path)
    ) {
      path = '/uploads' + path;
    } else {
      return null;
    }
  }

  // Ensure no double slashes or traversal after normalization
  if (path.startsWith('//') || path.includes('..')) return null;

  return appBase ? `${appBase}${path}` : path;
}

const SAFE_IMAGE_DATA_URI_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;

export function resolveMediaUrl(url: string | null | undefined): string {
  if (!url) return '';
  const trimmed = url.trim().replace(/&amp;/g, '&');
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return '';

  // Data URLs strictly limited to safe raster image base64 types
  if (trimmed.toLowerCase().startsWith('data:')) {
    return SAFE_IMAGE_DATA_URI_RE.test(trimmed) ? trimmed : '';
  }

  // Reject dangerous schemes explicitly
  if (/^(javascript|vbscript|blob|file|intent):/i.test(trimmed)) {
    return '';
  }

  const appBase = getAppBase();

  // If URL contains localhost or domain pointing to uploads, extract relative upload path
  // so it loads correctly across protocols, ports, and domains
  let path = trimmed;
  const domainUploadMatch = path.match(/^(?:https?:\/\/[^\/]+)?(?:\/recipes)?(?:\/data)?\/(uploads\/[^\s\?#]+)/i);
  if (domainUploadMatch) {
    path = '/' + domainUploadMatch[1];
  } else if (path.startsWith('http://') || path.startsWith('https://')) {
    // External images (e.g., Unsplash, King Arthur, Serious Eats, YouTube thumbnails)
    // Upgrade external http:// URLs to https:// when served over HTTPS to avoid Mixed Content blocking
    if (
      path.startsWith('http://') &&
      !path.startsWith('http://localhost') &&
      !path.startsWith('http://127.0.0.1') &&
      typeof window !== 'undefined' &&
      window.location?.protocol === 'https:'
    ) {
      return path.replace(/^http:\/\//i, 'https://');
    }
    return path;
  }

  // Ensure leading slash
  if (!path.startsWith('/')) {
    path = '/' + path;
  }

  // Strip leading /recipes if already present in path to prevent duplicate prefixing
  if (path.startsWith('/recipes/')) {
    path = path.slice('/recipes'.length);
  }

  // Normalize /data/uploads/ -> /uploads/
  if (path.startsWith('/data/uploads/')) {
    path = path.replace('/data/uploads/', '/uploads/');
  }

  // If path is a bare filename (with image/csv extension or uuid), route to /uploads/
  if (!path.startsWith('/uploads/') && !path.startsWith('/static/') && !path.startsWith('/assets/')) {
    if (path.match(/\.(webp|jpg|jpeg|png|gif|svg|csv)$/i) || path.match(/^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)) {
      path = '/uploads' + path;
    }
  }

  // Prepend current app base if applicable
  if (appBase && !path.startsWith(appBase)) {
    return `${appBase}${path}`;
  }

  return path;
}

/**
 * Returns a 480px WebP thumbnail URL for local uploads (keeping full-res for detail/hero views),
 * or falls back to resolveMediaUrl for external/data URLs.
 */
export function resolveThumbUrl(url: string | null | undefined): string {
  const full = resolveMediaUrl(url);
  if (!full || full.startsWith('data:')) return full;
  const uploadMatch = full.match(/\/uploads\/([^/?#]+)$/);
  if (uploadMatch && uploadMatch[1]) {
    return `${getApiBase()}/images/thumb/${encodeURIComponent(uploadMatch[1])}`;
  }
  return full;
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const res = await fetch(`${getApiBase()}${cleanEndpoint}`, {
    credentials: 'include',
    ...options,
    headers,
  });

  if (!res.ok) {
    let errorMsg = `Request failed: ${res.status} ${res.statusText}`;
    try {
      const text = await res.text();
      try {
        const data = JSON.parse(text);
        if (typeof data === 'string') {
          errorMsg = data;
        } else if (data?.error?.message) {
          errorMsg = data.error.message;
        } else if (data?.error) {
          errorMsg = typeof data.error === 'string' ? data.error : JSON.stringify(data.error);
        } else if (data?.message) {
          errorMsg = data.message;
        }
      } catch {
        if (text && text.trim().length > 0) {
          errorMsg = text.trim();
        }
      }
    } catch {
      // fallback
    }
    throw new Error(errorMsg);
  }

  if (res.status === 204) {
    return {} as T;
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return res.json();
  }
  return (await res.text()) as unknown as T;
}

export const api = {
  // Auth
  async getAuth(): Promise<AuthState> {
    return request<AuthState>('/auth/me');
  },

  async login(
    email: string,
    password: string,
    totp_code?: string
  ): Promise<{ success: boolean; mfa_required?: boolean; user?: { id: string; email: string; is_admin: boolean } }> {
    return request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, totp_code: totp_code || undefined }),
    });
  },

  async tokenLogin(
    token: string
  ): Promise<{ success: boolean; user?: { id: string; email: string; is_admin: boolean } }> {
    return request('/auth/token-login', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  async verifyMfa(
    totp_code: string
  ): Promise<{ success: boolean; redirect_to?: string | null; user?: { id: string; email: string; is_admin: boolean } }> {
    return request('/auth/mfa/verify', {
      method: 'POST',
      body: JSON.stringify({ totp_code }),
    });
  },

  async logout(): Promise<{ success: boolean }> {
    return request('/auth/logout', { method: 'POST' });
  },

  // Recipes
  async getRecipes(params?: {
    q?: string;
    tag?: string;
    favorite?: boolean;
    page?: number;
    limit?: number;
  }): Promise<{ recipes: Recipe[]; total: number }> {
    const q = new URLSearchParams();
    if (params?.q) q.set('q', params.q);
    if (params?.tag) q.set('tag', params.tag);
    if (params?.favorite) q.set('favorite', 'true');
    if (params?.page) q.set('page', params.page.toString());
    if (params?.limit) q.set('limit', params.limit.toString());
    const query = q.toString() ? `?${q.toString()}` : '';
    return request<{ recipes: Recipe[]; total: number }>(`/recipes${query}`);
  },

  async getRecipe(
    id: string,
    options?: {
      scale?: number;
      unit?: 'original' | 'metric' | 'imperial';
      temp?: 'original' | 'c' | 'f';
      bakers?: boolean;
    }
  ): Promise<Recipe> {
    const q = new URLSearchParams();
    if (options?.scale !== undefined) q.set('scale', options.scale.toString());
    if (options?.unit) q.set('unit', options.unit);
    if (options?.temp) q.set('temp', options.temp);
    if (options?.bakers) q.set('bakers', 'true');
    const query = q.toString() ? `?${q.toString()}` : '';
    return request<Recipe>(`/recipes/${encodeURIComponent(id)}${query}`);
  },

  async createRecipe(input: RecipeInput): Promise<Recipe> {
    return request<Recipe>('/recipes', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async updateRecipe(id: string, input: RecipeInput): Promise<Recipe> {
    if (!id || !id.trim()) {
      return this.createRecipe(input);
    }
    return request<Recipe>(`/recipes/${encodeURIComponent(id.trim())}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },

  async deleteRecipe(id: string): Promise<void> {
    await request<void>(`/recipes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  async getRecipeNotes(id: string): Promise<string> {
    const res = await request<{ notes: string }>(`/recipes/${encodeURIComponent(id)}/notes`);
    return res.notes || '';
  },

  async saveRecipeNotes(id: string, notes: string): Promise<void> {
    await request(`/recipes/${encodeURIComponent(id)}/notes`, {
      method: 'POST',
      body: JSON.stringify({ notes }),
    });
  },

  async toggleFavorite(id: string): Promise<void> {
    await request(`/recipes/${encodeURIComponent(id)}/favorite`, {
      method: 'POST',
    });
  },

  // Sourdough Fermentation
  async calculateFerment(type: 'starter' | 'yeast', amount: number, temp: number): Promise<{ estimated_hours: number }> {
    return request(`/ferment?type=${type}&amount=${amount}&temp=${temp}`);
  },

  // Culinary Temperatures & Spices
  async getTemps(): Promise<CookingTemp[]> {
    return request<CookingTemp[]>('/temps');
  },

  async getSpices(): Promise<string[]> {
    return request<string[]>('/spices');
  },

  // Shopping List
  async getShoppingList(): Promise<ShoppingListItem[]> {
    return request<ShoppingListItem[]>('/shopping-list');
  },

  async generateShoppingList(
    recipeIds: string[],
    portions?: number,
    unitSystem: string = 'metric',
    append: boolean = false
  ): Promise<ShoppingListItem[]> {
    const res = await request<{ ingredients: string[]; items?: ShoppingListItem[] }>('/shopping-list', {
      method: 'POST',
      body: JSON.stringify({
        recipe_ids: recipeIds,
        portions: portions && portions > 0 ? portions : undefined,
        unit_system: unitSystem === 'imperial' ? 'imperial' : 'metric',
        append,
      }),
    });
    if (res && Array.isArray(res.items)) {
      return res.items;
    }
    if (res && Array.isArray(res.ingredients)) {
      return res.ingredients.map((name) => ({ name, checked: false }));
    }
    return [];
  },

  async updateShoppingList(items: ShoppingListItem[]): Promise<void> {
    await request('/shopping-list', {
      method: 'PUT',
      body: JSON.stringify(items),
    });
  },

  async clearShoppingList(): Promise<void> {
    await request('/shopping-list', { method: 'DELETE' });
  },

  // Meal Plan
  async getMealPlan(): Promise<MealPlanItem[]> {
    const res = await request<any>('/meal-plan');
    return res?.meals || (Array.isArray(res) ? res : []);
  },

  async addToMealPlan(recipeIds: string | string[]): Promise<void> {
    const list = Array.isArray(recipeIds) ? recipeIds : [recipeIds];
    await request('/meal-plan', {
      method: 'POST',
      body: JSON.stringify({ recipe_ids: list }),
    });
  },

  async toggleMealPlan(recipeId: string): Promise<void> {
    await request('/meal-plan/toggle', {
      method: 'POST',
      body: JSON.stringify({ recipe_id: recipeId }),
    });
  },

  async assignMealPlanDay(recipeId: string, dayOfWeek: string | null): Promise<void> {
    await request('/meal-plan/assign', {
      method: 'POST',
      body: JSON.stringify({ recipe_id: recipeId, day_of_week: dayOfWeek }),
    });
  },

  async removeFromMealPlan(recipeId: string): Promise<void> {
    await request(`/meal-plan/${encodeURIComponent(recipeId)}`, {
      method: 'DELETE',
    });
  },

  async clearMealPlan(): Promise<void> {
    await request('/meal-plan', { method: 'DELETE' });
  },

  // Passkeys
  async getPasskeys(): Promise<Array<{ id: string; name: string; created_at: string }>> {
    return request('/auth/passkeys');
  },

  async deletePasskey(id: string): Promise<void> {
    await request(`/auth/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async registerPasskeyStart(key_name: string): Promise<{ reg_id: string; challenge: any; publicKey?: any }> {
    return request('/auth/passkeys/register/start', {
      method: 'POST',
      body: JSON.stringify({ key_name }),
    });
  },

  async registerPasskeyFinish(payload: { reg_id: string; key_name: string; credential: any }): Promise<{ status: string }> {
    return request('/auth/passkeys/register/finish', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async loginPasskeyStart(email: string): Promise<{ auth_id: string; challenge: any; publicKey?: any }> {
    return request('/auth/passkeys/login/start', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  async loginPasskeyFinish(payload: { auth_id: string; email?: string; credential: any }): Promise<{ status: string }> {
    return request('/auth/passkeys/login/finish', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // User API Tokens
  async getApiTokens(): Promise<Array<{ id: string; user_id: string; name: string; token_prefix: string; created_at: string; last_used_at?: string | null }>> {
    return request('/auth/tokens');
  },

  async createApiToken(name: string): Promise<{ id: string; name: string; token: string; token_prefix: string; created_at: string }> {
    return request('/auth/tokens', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  },

  async deleteApiToken(id: string): Promise<void> {
    await request(`/auth/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // Import
  async importRecipeUrl(url: string): Promise<Recipe> {
    const recipe = await request<Recipe>('/import', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
    return { ...recipe, id: '' };
  },

  async uploadFile(file: File): Promise<string> {
    const formData = new FormData();
    formData.append('file', file);
    const endpoint = file.name.endsWith('.csv') ? '/uploads/csv' : '/uploads/image';
    const data = await request<any>(endpoint, {
      method: 'POST',
      body: formData,
    });
    if (data?.error) {
      throw new Error(typeof data.error === 'string' ? data.error : 'Upload failed');
    }
    const url =
      data.data?.filePath ||
      data.data?.file_path ||
      data.filePath ||
      data.file_path ||
      data.url ||
      data.path ||
      '';
    if (!url) {
      throw new Error('Upload failed: no file path returned');
    }
    return url;
  },

  async importPhoto(formData: FormData): Promise<any> {
    return request<any>('/import/photo', {
      method: 'POST',
      body: formData,
    });
  },

  async importPaprika(formData: FormData): Promise<any> {
    return request<any>('/import/paprika', {
      method: 'POST',
      body: formData,
    });
  },

  // Admin User Management & Settings
  async listAdminUsers(): Promise<AdminUser[]> {
    return request<AdminUser[]>('/admin/users');
  },

  async createAdminUser(payload: { email: string; password: string; is_admin: boolean }): Promise<any> {
    return request('/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async updateAdminUserRole(id: string, is_admin: boolean): Promise<void> {
    await request(`/admin/users/${encodeURIComponent(id)}/role`, {
      method: 'PUT',
      body: JSON.stringify({ is_admin }),
    });
  },

  async deleteAdminUser(id: string): Promise<void> {
    await request(`/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async resetAdminUserPassword(id: string, password: string): Promise<void> {
    await request(`/admin/users/${encodeURIComponent(id)}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  async getAdminSystemInfo(): Promise<AdminSystemInfo> {
    return request<AdminSystemInfo>('/admin/system-info');
  },

  async getAdminLogs(params: {
    limit?: number;
    level?: string;
    target?: string;
    search?: string;
  } = {}): Promise<AdminLogsResponse> {
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.level) qs.set('level', params.level);
    if (params.target) qs.set('target', params.target);
    if (params.search) qs.set('search', params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<AdminLogsResponse>(`/admin/logs${suffix}`);
  },

  async clearAdminLogs(): Promise<void> {
    await request('/admin/logs', { method: 'DELETE' });
  },

  async getAdminAuditLogs(limit: number = 100): Promise<AuditLogEntry[]> {
    const qs = limit ? `?limit=${encodeURIComponent(String(limit))}` : '';
    const res = await request<AuditLogEntry[] | { entries?: AuditLogEntry[]; logs?: AuditLogEntry[] }>(
      `/admin/audit-logs${qs}`
    );
    if (Array.isArray(res)) return res;
    return res.entries || res.logs || [];
  },

  async getAdminSettings(): Promise<AdminSettings> {
    return request<AdminSettings>('/admin/settings');
  },

  async updateAdminSettings(payload: Partial<AdminSettings> & { oidc_client_secret?: string }): Promise<AdminSettings> {
    return request<AdminSettings>('/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async testOidcDiscovery(issuer_url: string): Promise<{
    success: boolean;
    authorization_endpoint: string;
    token_endpoint: string;
    userinfo_endpoint?: string;
  }> {
    return request('/admin/settings/oidc/test', {
      method: 'POST',
      body: JSON.stringify({ issuer_url }),
    });
  },

  async testAdminSmtp(to_email?: string): Promise<{ ok: boolean; message?: string; error?: string }> {
    return request('/admin/settings/smtp/test', {
      method: 'POST',
      body: JSON.stringify({ to_email: to_email || undefined }),
    });
  },

  async testAdminGemini(model?: string): Promise<{ ok: boolean; message?: string; error?: string }> {
    return request('/admin/settings/gemini/test', {
      method: 'POST',
      body: JSON.stringify({ model: model || undefined }),
    });
  },

  async listAdminGeminiModels(): Promise<{
    ok: boolean;
    models: Array<{ id: string; display_name: string }>;
    error?: string;
  }> {
    return request('/admin/settings/gemini/models');
  },

  async listAdminBackups(): Promise<BackupFileInfo[]> {
    const res = await request<{ backups: BackupFileInfo[] }>('/admin/backups');
    return res.backups || [];
  },

  async createAdminBackup(): Promise<BackupFileInfo> {
    return request<BackupFileInfo>('/admin/backups', { method: 'POST' });
  },

  async deleteAdminBackup(filename: string): Promise<void> {
    await request(`/admin/backups/${encodeURIComponent(filename)}`, { method: 'DELETE' });
  },

  async restoreAdminBackup(
    filename: string
  ): Promise<{ success: boolean; restored_from: string; safety_snapshot: string }> {
    return request(`/admin/backups/${encodeURIComponent(filename)}/restore`, {
      method: 'POST',
    });
  },

  async importAllRecipesZip(
    file: File
  ): Promise<{ success: boolean; imported: number; updated: number; failed: number; errors: string[] }> {
    const formData = new FormData();
    formData.append('file', file);
    return request('/admin/import/recipes', {
      method: 'POST',
      body: formData,
    });
  },

  getAdminBackupDownloadUrl(filename: string): string {
    return `${getApiBase()}/admin/backups/${encodeURIComponent(filename)}`;
  },

  getAdminExportAllRecipesUrl(): string {
    return `${getApiBase()}/admin/export/recipes`;
  },

  getUserExportUrl(): string {
    return `${getApiBase()}/user/export`;
  },

  async getAboutInfo(): Promise<AboutInfo> {
    return request<AboutInfo>('/about');
  },

  async listAdminJobs(): Promise<ScheduledJob[]> {
    const res = await request<{ jobs: ScheduledJob[] }>('/admin/jobs');
    return res.jobs || [];
  },

  async updateAdminJob(
    id: string,
    payload: { enabled?: boolean; interval_hours?: number }
  ): Promise<ScheduledJob> {
    return request<ScheduledJob>(`/admin/jobs/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async runAdminJob(id: string, options?: { force?: boolean }): Promise<ScheduledJob> {
    const qs = options?.force ? '?force=true' : '';
    return request<ScheduledJob>(`/admin/jobs/${encodeURIComponent(id)}/run${qs}`, {
      method: 'POST',
    });
  },

  async getAdminJobLogs(id: string, limit = 50): Promise<import('./types').ScheduledJobLogEntry[]> {
    const res = await request<{ job_id: string; logs: import('./types').ScheduledJobLogEntry[] }>(
      `/admin/jobs/${encodeURIComponent(id)}/logs?limit=${encodeURIComponent(String(limit))}`
    );
    return res.logs || [];
  },

  async clearAdminJobLogs(id: string): Promise<{ job_id: string; removed: number }> {
    return request<{ job_id: string; removed: number }>(
      `/admin/jobs/${encodeURIComponent(id)}/logs`,
      { method: 'DELETE' }
    );
  },

  async resetAdminJobProcessed(id: string): Promise<{ job_id: string; cleared: number }> {
    return request<{ job_id: string; cleared: number }>(
      `/admin/jobs/${encodeURIComponent(id)}/reset`,
      { method: 'POST' }
    );
  },

  // #1 Connected OAuth Apps
  async getAdminOAuthClients(): Promise<{ clients: any[] }> {
    return request<{ clients: any[] }>('/admin/oauth/clients');
  },

  async revokeAdminOAuthClient(id: string): Promise<void> {
    await request<void>(`/admin/oauth/clients/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // #9 MCP Activity Feed
  async getAdminMcpActivity(params: {
    limit?: number;
    event_type?: string;
    q?: string;
  } = {}): Promise<{ entries: any[]; count: number }> {
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.event_type) qs.set('event_type', params.event_type);
    if (params.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ entries: any[]; count: number }>(`/admin/mcp/activity${suffix}`);
  },

  // #3 Recipe Share Links
  async createRecipeShare(id: string, ttl_days = 7): Promise<{ share: any; token: string; url: string }> {
    return request<{ share: any; token: string; url: string }>(
      `/recipes/${encodeURIComponent(id)}/shares`,
      { method: 'POST', body: JSON.stringify({ ttl_days }) }
    );
  },

  async listRecipeShares(id: string): Promise<{ shares: any[] }> {
    return request<{ shares: any[] }>(`/recipes/${encodeURIComponent(id)}/shares`);
  },

  async deleteRecipeShare(id: string, shareId: string): Promise<void> {
    await request<void>(
      `/recipes/${encodeURIComponent(id)}/shares/${encodeURIComponent(shareId)}`,
      { method: 'DELETE' }
    );
  },

  // Direct recipe sharing between registered users
  async listUserDirectory(): Promise<{ users: Array<{ id: string; email: string }> }> {
    return request<{ users: Array<{ id: string; email: string }> }>('/users/directory');
  },

  async listRecipeUserShares(id: string): Promise<{ shares: Array<{ recipe_id: string; user_id: string; email: string; shared_by_user_id: string; created_at: number }> }> {
    return request(`/recipes/${encodeURIComponent(id)}/user-shares`);
  },

  async shareRecipeWithUser(
    id: string,
    payload: { user_id?: string; email?: string; share_with_household?: boolean }
  ): Promise<{ shares: Array<{ recipe_id: string; user_id: string; email: string; shared_by_user_id: string; created_at: number }> }> {
    return request(`/recipes/${encodeURIComponent(id)}/user-shares`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async unshareRecipeWithUser(id: string, userId: string): Promise<void> {
    await request<void>(
      `/recipes/${encodeURIComponent(id)}/user-shares/${encodeURIComponent(userId)}`,
      { method: 'DELETE' }
    );
  },

  // #4 Cook Log & Ratings
  async getCookLog(id: string): Promise<{ entries: any[] }> {
    return request<{ entries: any[] }>(`/recipes/${encodeURIComponent(id)}/cook-log`);
  },

  async getRecentCookLogs(limit = 30): Promise<{ entries: import('./types').RecentCookLogEntry[] }> {
    return request<{ entries: import('./types').RecentCookLogEntry[] }>(`/cook-log?limit=${limit}`);
  },

  async getCookStats(): Promise<import('./types').UserCookStats> {
    return request<import('./types').UserCookStats>('/cook-log/stats');
  },

  async addCookLog(
    id: string,
    rating: number | null,
    note: string,
    meta?: {
      combustion_csv?: string | null;
      cook_duration_sec?: number | null;
      rest_duration_sec?: number | null;
      pull_temp_c?: number | null;
      peak_temp_c?: number | null;
      carryover_c?: number | null;
      cook_source?: string | null;
      cook_temp_c?: number | null;
      outcome?: string | null;
      cut_weight?: string | null;
      fuel_setup?: string | null;
      cook_photo?: string | null;
    }
  ): Promise<import('./types').CookLogEntry> {
    return request<import('./types').CookLogEntry>(`/recipes/${encodeURIComponent(id)}/cook-log`, {
      method: 'POST',
      body: JSON.stringify({ rating, note, ...(meta || {}) }),
    });
  },

  async updateCookLog(
    id: string,
    logId: string,
    rating: number | null,
    note: string,
    madeAt?: number,
    pullTempC?: number | null,
    extra?: {
      cookSource?: string | null;
      cookTempC?: number | null;
      cookDurationSec?: number | null;
      outcome?: string | null;
      cutWeight?: string | null;
      fuelSetup?: string | null;
      cookPhoto?: string | null;
    }
  ): Promise<void> {
    const body: {
      rating: number | null;
      note: string;
      made_at?: number;
      cook_duration_sec?: number | null;
      pull_temp_c?: number | null;
      cook_source?: string | null;
      cook_temp_c?: number | null;
      outcome?: string | null;
      cut_weight?: string | null;
      fuel_setup?: string | null;
      cook_photo?: string | null;
    } = { rating, note };
    if (madeAt != null && Number.isFinite(madeAt) && madeAt > 0) {
      body.made_at = Math.floor(madeAt);
    }
    if (pullTempC !== undefined) {
      body.pull_temp_c = pullTempC;
    }
    if (extra?.cookSource !== undefined) {
      body.cook_source = extra.cookSource;
    }
    if (extra?.cookTempC !== undefined) {
      body.cook_temp_c = extra.cookTempC;
    }
    if (extra?.cookDurationSec !== undefined) {
      body.cook_duration_sec = extra.cookDurationSec;
    }
    if (extra?.outcome !== undefined) {
      body.outcome = extra.outcome;
    }
    if (extra?.cutWeight !== undefined) {
      body.cut_weight = extra.cutWeight;
    }
    if (extra?.fuelSetup !== undefined) {
      body.fuel_setup = extra.fuelSetup;
    }
    if (extra?.cookPhoto !== undefined) {
      body.cook_photo = extra.cookPhoto;
    }
    await request<void>(
      `/recipes/${encodeURIComponent(id)}/cook-log/${encodeURIComponent(logId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      }
    );
  },

  async deleteCookLog(id: string, logId: string): Promise<void> {
    await request<void>(
      `/recipes/${encodeURIComponent(id)}/cook-log/${encodeURIComponent(logId)}`,
      { method: 'DELETE' }
    );
  },

  async getCombustionLive(params?: {
    since?: number;
    wait?: number;
    probe_id?: string;
    after_ts?: number;
  }): Promise<{
    seq: number;
    probes: Array<{
      probe_id: string;
      recipe_id?: string;
      latest: {
        probe_id: string;
        recipe_id?: string;
        core_c: number;
        surface_c?: number | null;
        ambient_c?: number | null;
        target_c?: number | null;
        battery_ok?: boolean | null;
        prediction_seconds?: number | null;
        prediction_state?: string | null;
        prediction_setpoint_c?: number | null;
        timestamp_sec: number;
      };
      readings: Array<{
        probe_id: string;
        core_c: number;
        surface_c?: number | null;
        ambient_c?: number | null;
        target_c?: number | null;
        battery_ok?: boolean | null;
        prediction_seconds?: number | null;
        prediction_state?: string | null;
        prediction_setpoint_c?: number | null;
        timestamp_sec: number;
      }>;
      updated_at_sec: number;
      last_updated_at?: string;
      started_at_sec?: number;
    }>;
  }> {
    const qs = new URLSearchParams();
    if (params?.since != null) qs.set('since', String(params.since));
    if (params?.wait != null) qs.set('wait', String(params.wait));
    if (params?.probe_id) qs.set('probe_id', params.probe_id);
    if (params?.after_ts != null && params.after_ts > 0) qs.set('after_ts', String(params.after_ts));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/combustion/live${suffix}`);
  },

  async ingestCombustionLive(payload: {
    probe_id?: string;
    recipe_id?: string;
    core_c?: number;
    surface_c?: number | null;
    ambient_c?: number | null;
    target_c?: number | null;
    battery_ok?: boolean;
    prediction_seconds?: number | null;
    prediction_state?: string | null;
    prediction_setpoint_c?: number | null;
    timestamp_sec?: number;
    action?: 'clear' | 'archive';
    readings?: Array<{
      probe_id: string;
      recipe_id?: string;
      core_c: number;
      surface_c?: number | null;
      ambient_c?: number | null;
      target_c?: number | null;
      battery_ok?: boolean | null;
      prediction_seconds?: number | null;
      prediction_state?: string | null;
      prediction_setpoint_c?: number | null;
      timestamp_sec: number;
    }>;
  }): Promise<any> {
    return request('/combustion/live', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // #6 Shared Household
  async getHousehold(): Promise<{ household: any | null; pending_invites?: any[] }> {
    return request<{ household: any | null; pending_invites?: any[] }>('/household');
  },

  async createHousehold(name: string): Promise<{ household: any }> {
    return request<{ household: any }>('/household', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  },

  async joinHousehold(invite_code: string): Promise<{ household: any }> {
    return request<{ household: any }>('/household/join', {
      method: 'POST',
      body: JSON.stringify({ invite_code }),
    });
  },

  async leaveHousehold(): Promise<void> {
    await request<void>('/household/leave', { method: 'POST' });
  },

  async addHouseholdMember(
    email: string
  ): Promise<{ household: any; invited?: boolean; pending_invite_id?: string }> {
    return request<{ household: any; invited?: boolean; pending_invite_id?: string }>(
      '/household/members',
      {
        method: 'POST',
        body: JSON.stringify({ email }),
      }
    );
  },

  async acceptHouseholdInvite(id: string): Promise<{ household: any }> {
    return request<{ household: any }>(`/household/invites/${encodeURIComponent(id)}/accept`, {
      method: 'POST',
    });
  },

  async declineHouseholdInvite(id: string): Promise<void> {
    await request<void>(`/household/invites/${encodeURIComponent(id)}/decline`, {
      method: 'POST',
    });
  },

  async removeHouseholdMember(userId: string): Promise<{ household: any | null }> {
    return request<{ household: any | null }>(
      `/household/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' }
    );
  },

  async getUserPreferences(): Promise<import('./types').UserPreferences> {
    return request<import('./types').UserPreferences>('/user/preferences');
  },

  async saveUserPreferences(
    prefs: Partial<import('./types').UserPreferences>
  ): Promise<import('./types').UserPreferences> {
    return request<import('./types').UserPreferences>('/user/preferences', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    });
  },

  async listLinkedAccounts(): Promise<{
    accounts: Array<{
      id: string;
      user_id: string;
      provider: string;
      provider_user_id: string;
      provider_email: string;
      linked_at: number;
    }>;
    has_password?: boolean;
    oidc_enabled: boolean;
    oidc_provider_name: string;
    google_enabled: boolean;
  }> {
    return request('/user/linked-accounts');
  },

  async changeUserPassword(
    current_password: string | undefined,
    new_password: string
  ): Promise<{ success: boolean; has_password: boolean }> {
    return request('/user/password', {
      method: 'POST',
      body: JSON.stringify({ current_password, new_password }),
    });
  },

  async unlinkAccount(id: string): Promise<void> {
    await request<void>(`/user/linked-accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  async getMfaStatus(): Promise<{ enabled: boolean; recovery_codes_remaining: number }> {
    return request('/user/mfa/status');
  },

  async setupMfa(): Promise<{ secret: string; otpauth_url: string; qr_data_url: string }> {
    return request('/user/mfa/setup', { method: 'POST' });
  },

  async enableMfa(code: string): Promise<{ enabled: boolean; recovery_codes: string[] }> {
    return request('/user/mfa/enable', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },

  async disableMfa(code: string): Promise<{ enabled: boolean }> {
    return request('/user/mfa/disable', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },

  // #3 Public read-only shared recipe fetch
  async getSharedRecipe(token: string): Promise<Recipe> {
    return request<Recipe>(`/share/${encodeURIComponent(token)}`);
  },

  // #5 Tag Management
  async listTags(): Promise<{ tags: Array<{ name: string; count: number }>; count: number }> {
    return request<{ tags: Array<{ name: string; count: number }>; count: number }>('/tags');
  },

  async renameTag(from_tag: string, to_tag: string): Promise<{ from_tag: string; to_tag: string; updated_recipes: number }> {
    return request<{ from_tag: string; to_tag: string; updated_recipes: number }>('/tags/rename', {
      method: 'POST',
      body: JSON.stringify({ from_tag, to_tag }),
    });
  },

  async deleteTag(tag: string): Promise<{ tag: string; updated_recipes: number }> {
    return request<{ tag: string; updated_recipes: number }>('/tags/delete', {
      method: 'POST',
      body: JSON.stringify({ tag }),
    });
  },

  // #4 Nutrition estimation
  async estimateNutrition(payload: { title: string; servings?: number | null; ingredients: string[] }) {
    return request<import('./types').NutritionInfo>('/recipes/estimate-nutrition', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // #12 Recipe versions
  async listRecipeVersions(recipeId: string) {
    return request<{ versions: import('./types').RecipeVersionSummary[] }>(`/recipes/${encodeURIComponent(recipeId)}/versions`);
  },
  async restoreRecipeVersion(recipeId: string, versionId: number) {
    return request<Recipe>(`/recipes/${encodeURIComponent(recipeId)}/versions/${versionId}/restore`, {
      method: 'POST',
    });
  },

  // #6 Collections
  async listCollections() {
    return request<{ collections: import('./types').RecipeCollection[] }>('/collections');
  },
  async createCollection(payload: { name: string; description?: string; share_with_household?: boolean }) {
    return request<import('./types').RecipeCollection>('/collections', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async deleteCollection(id: string) {
    return request<{ success: boolean }>(`/collections/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async addRecipeToCollection(collectionId: string, recipeId: string) {
    return request<{ success: boolean }>(`/collections/${encodeURIComponent(collectionId)}/recipes`, {
      method: 'POST',
      body: JSON.stringify({ recipe_id: recipeId }),
    });
  },
  async removeRecipeFromCollection(collectionId: string, recipeId: string) {
    return request<{ success: boolean }>(`/collections/${encodeURIComponent(collectionId)}/recipes/${encodeURIComponent(recipeId)}`, {
      method: 'DELETE',
    });
  },

  // #7 Aisle customization
  async getAislePrefs() {
    return request<import('./types').UserAislePrefs>('/shopping-list/aisles');
  },
  async saveAislePrefs(prefs: import('./types').UserAislePrefs) {
    return request<import('./types').UserAislePrefs>('/shopping-list/aisles', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    });
  },

  // #8 Active sessions
  async listSessions() {
    return request<{ sessions: import('./types').UserSessionInfo[] }>('/user/sessions');
  },
  async revokeSession(sessionId: string) {
    return request<{ success: boolean }>(`/user/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  },
  async revokeOtherSessions() {
    return request<{ success: boolean; removed: number }>('/user/sessions/revoke-others', {
      method: 'POST',
    });
  },
};
