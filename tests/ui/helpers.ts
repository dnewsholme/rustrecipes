import { Page, Cookie, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const AUTH_FILE = path.resolve(__dirname, '../../playwright/.auth/admin.json');
let cachedAdminCookies: Cookie[] | null = null;

export interface LoginOptions {
  /** Force a fresh server session (use for tests that log out and revoke their session). */
  fresh?: boolean;
  /** Navigate to '/' after authenticating (defaults to true). */
  navigate?: boolean;
}

async function performFormLogin(page: Page): Promise<Cookie[]> {
  await page.goto('/login');
  await page.fill('input[name="email"]', 'admin');
  await page.fill('input[name="password"]', process.env.ADMIN_PASSWORD || 'admin');
  await page.click('button[type="submit"]');

  try {
    await expect(page).toHaveURL('/', { timeout: 5000 });
    await page.waitForLoadState('load');
    return await page.context().cookies();
  } catch {
    const error = await page
      .locator('div[style*="color: #ef4444"]')
      .innerText()
      .catch(() => 'Unknown login error');
    throw new Error(`Login failed: ${error}. Current URL: ${page.url()}`);
  }
}

export async function login(page: Page, opts: LoginOptions = {}) {
  const { fresh = false, navigate = true } = opts;

  if (fresh) {
    await performFormLogin(page);
    return;
  }

  // 1. Reuse in-memory cookies for this worker process
  if (cachedAdminCookies && cachedAdminCookies.length > 0) {
    await page.context().addCookies(cachedAdminCookies);
    if (navigate) {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
    }
    return;
  }

  // 2. Reuse persisted shard auth file if still valid on the server
  if (fs.existsSync(AUTH_FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
      const cookies: Cookie[] = Array.isArray(saved?.cookies) ? saved.cookies : [];
      if (cookies.length > 0) {
        await page.context().addCookies(cookies);
        const meRes = await page.request.get('/api/v1/auth/me');
        if (meRes.ok()) {
          const meJson = await meRes.json().catch(() => null);
          if (meJson?.user) {
            cachedAdminCookies = cookies;
            if (navigate) {
              await page.goto('/', { waitUntil: 'domcontentloaded' });
            }
            return;
          }
        }
        await page.context().clearCookies();
      }
    } catch {
      await page.context().clearCookies().catch(() => {});
    }
  }

  // 3. First login on this runner/shard: authenticate once and persist cookies
  const cookies = await performFormLogin(page);
  cachedAdminCookies = cookies;
  try {
    fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
    fs.writeFileSync(AUTH_FILE, JSON.stringify({ cookies }, null, 2));
  } catch {
    // Non-fatal: in-memory cache still speeds up this worker
  }
}

export async function createRecipeFromFixture(
  page: Page,
  fixturePath: string,
  opts: { navigate?: boolean } = {}
): Promise<string> {
  const { navigate = false } = opts;
  const content = fs.readFileSync(path.resolve(__dirname, '../../', fixturePath), 'utf8');

  // Extract frontmatter block
  const fmMatch = content.match(/^---[\s\S]*?---/);
  const frontmatter = fmMatch ? fmMatch[0] : '';

  const getFm = (key: string) => {
    const m = frontmatter.match(new RegExp(`^${key}:\\s*(.*)$`, 'm'));
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
  };

  const title = 'TEST-' + (getFm('title') || 'Unnamed');
  const description = getFm('description') || undefined;
  const tagsRaw = frontmatter.match(/tags:\s*([\s\S]*?)(?=\n\w+:|---|$)/)?.[1] || '';
  const tags = tagsRaw
    .split('\n')
    .map((s) => s.replace(/^\s*-\s*/, '').trim())
    .filter(Boolean);
  const prep_time = getFm('prep_time') || undefined;
  const cook_time = getFm('cook_time') || undefined;
  const image = getFm('image') || undefined;
  const video_url = getFm('video_url') || undefined;

  const body = content.replace(/^\s*---[\s\S]*?---\s*/, '').trim();
  const bodyWithoutTitle = body.replace(/^#\s+.*\n?/, '').trim();
  const parts = bodyWithoutTitle.split(/#\s*Directions|#\s*Instructions/i);
  const ingredientsText = parts[0].replace(/#\s*Ingredients/i, '').trim();
  const ingredients = ingredientsText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const markdown = parts.length > 1 ? parts[1].trim() : bodyWithoutTitle;

  const res = await page.request.post('/api/v1/recipes', {
    data: {
      title,
      description,
      tags,
      prep_time,
      cook_time,
      image,
      video_url,
      ingredients,
      markdown,
      is_public: true,
    },
  });
  if (!res.ok()) {
    const errText = await res.text().catch(() => '');
    throw new Error(`createRecipeFromFixture failed (${res.status()}): ${errText}`);
  }
  const created = await res.json();
  const id: string = created.id;

  if (navigate) {
    await page.goto(`/recipe/${encodeURIComponent(id)}`, { waitUntil: 'domcontentloaded' });
  }
  return id;
}
