export interface RecipeIngredient {
  id?: number | null;
  recipe_id?: string | null;
  raw_text: string;
  amount?: number | null;
  unit?: string | null;
  name: string;
  is_header: boolean;
  sort_order: number;
}

export interface NutritionInfo {
  calories?: number | null;
  protein_g?: number | null;
  carbs_g?: number | null;
  fat_g?: number | null;
  fiber_g?: number | null;
  sugar_g?: number | null;
  sodium_mg?: number | null;
  source?: string | null;
}

export interface RecipeCollection {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  share_with_household: boolean;
  created_at: number;
  recipe_ids: string[];
}

export interface RecipeVersionSummary {
  id: number;
  recipe_id: string;
  title: string;
  saved_by?: string | null;
  created_at: number;
  snapshot: Record<string, any>;
}

export interface UserAislePrefs {
  aisle_order: string[];
  ingredient_overrides: Record<string, string>;
}

export interface UserSessionInfo {
  session_id: string;
  provider: string;
  user_agent: string;
  ip_address: string;
  created_at: number;
  last_seen_at: number;
  is_current: boolean;
}

export interface RecipeStep {
  id?: number | null;
  recipe_id?: string | null;
  step_number: number;
  instruction: string;
  section?: string | null;
}

export interface Recipe {
  id: string;
  title: string;
  description?: string | null;
  image?: string | null;
  source_url?: string | null;
  tags: string[];
  servings?: number | null;
  prep_time?: string | null;
  cook_time?: string | null;
  ingredients: string[];
  structured_ingredients: RecipeIngredient[];
  steps: RecipeStep[];
  markdown: string;
  html?: string | null;
  combustion_csv?: string | null;
  video_url?: string | null;
  youtube_id?: string | null;
  favorite: boolean;
  has_video?: boolean;
  has_combustion?: boolean;
  is_public: boolean;
  shared_with_me?: boolean;
  owner_id: string;
  owner_email?: string | null;
  is_owner?: boolean;
  overall_hydration?: number | null;
  leaven_type?: string | null;
  leaven_amount?: number | null;
  total_flour?: number;
  total_water?: number;
  cook_count?: number;
  last_made_at?: number | null;
  avg_rating?: number | null;
  nutrition?: NutritionInfo | null;
  desired_cook_temp_c?: number | null;
  pull_temp_c?: number | null;
}

export interface RecipeInput {
  title: string;
  description?: string | null;
  image?: string | null;
  source_url?: string | null;
  tags: string[];
  servings?: number | null;
  prep_time?: string | null;
  cook_time?: string | null;
  ingredients: string[];
  markdown: string;
  combustion_csv?: string | null;
  video_url?: string | null;
  is_public?: boolean;
  nutrition?: NutritionInfo | null;
  desired_cook_temp_c?: number | null;
  pull_temp_c?: number | null;
}

export interface User {
  id: string;
  email: string;
  is_admin: boolean;
  avatar_url?: string | null;
}

export interface AdminUser {
  id: string;
  email: string;
  created_at: string;
  is_admin: boolean;
  has_password: boolean;
  passkey_count: number;
  recipe_count?: number;
  public_recipe_count?: number;
  private_recipe_count?: number;
  favorite_count?: number;
  cook_log_count?: number;
  notes_count?: number;
  meal_plan_count?: number;
  shopping_list_count?: number;
  api_token_count?: number;
  oauth_grant_count?: number;
  share_link_count?: number;
  household_name?: string | null;
}

export interface LogEntry {
  id: number;
  timestamp: string;
  level: string;
  target: string;
  message: string;
}

export interface AdminLogsResponse {
  entries: LogEntry[];
  total: number;
  targets: string[];
}

export interface AuditLogEntry {
  id: number;
  timestamp: string;
  actor_id?: string | null;
  actor_email?: string | null;
  action: string;
  details?: string | null;
}

export interface ScheduledJob {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  interval_hours: number;
  last_run_epoch?: number | null;
  next_run_epoch?: number | null;
  last_status?: string | null;
  last_error?: string | null;
  last_duration_ms?: number | null;
}

export interface ScheduledJobLogEntry {
  id: number;
  job_id: string;
  started_at: number;
  finished_at: number;
  duration_ms: number;
  status: string;
  trigger: string;
  summary: string;
  details?: string | null;
}

export interface AdminSettings {
  oidc_enabled: boolean;
  oidc_provider_name: string;
  oidc_issuer_url: string;
  oidc_client_id: string;
  oidc_client_secret_configured: boolean;
  oidc_client_secret_masked?: string | null;
  oidc_redirect_uri: string;
  oidc_scopes: string;
  oidc_admin_group: string;
  oidc_auth_url: string;
  oidc_token_url: string;
  oidc_userinfo_url: string;
  oidc_env_configured: boolean;
  google_auth_enabled: boolean;
  mcp_endpoint: string;
  gemini_api_key_configured?: boolean;
  gemini_api_key_masked?: string | null;
  gemini_env_configured?: boolean;
  smtp_enabled?: boolean;
  smtp_host?: string;
  smtp_port?: string;
  smtp_user?: string;
  smtp_password_configured?: boolean;
  smtp_password_masked?: string | null;
  smtp_from_email?: string;
  smtp_from_name?: string;
  smtp_tls?: string;
  smtp_env_configured?: boolean;
  gemini_model?: string;
  gemini_nutrition_model?: string;
  allow_registration?: boolean;
  allowed_signup_domains?: string;
  require_login?: boolean;
  share_default_expiry_days?: number;
  session_lifetime_days?: number;
  rate_limit_auth_per_min?: number;
  rate_limit_api_per_min?: number;
  rate_limit_mcp_per_min?: number;
  site_title?: string;
  site_logo_url?: string;
  site_accent_color?: string;
  job_sqlite_backup_retention?: number;
  runtime_log_level?: string;
  google_client_id?: string;
  google_client_secret_configured?: boolean;
  google_client_secret_masked?: string | null;
  google_redirect_uri?: string;
  google_env_configured?: boolean;
  sso_only_mode?: boolean;
  welcome_email_enabled?: boolean;
  max_upload_size_mb?: number;
  thumbnail_width_px?: number;
  thumbnail_quality?: number;
  maintenance_banner?: string;
  cors_allowed_origins?: string;
}

export interface AdminSystemInfo {
  app_version: string;
  app_base: string;
  os: string;
  arch: string;
  log_entries: number;
  oidc_enabled: boolean;
  oidc_provider_name?: string | null;
  google_auth_enabled: boolean;
  api_token_env_enabled: boolean;
  mcp_enabled: boolean;
  mcp_endpoint: string;
  stats: {
    recipe_count: number;
    public_recipe_count: number;
    user_count: number;
    admin_count: number;
    passkey_count: number;
    api_token_count: number;
    db_size_bytes: number;
    db_path: string;
    sqlite_version: string;
  };
}

export interface BackupFileInfo {
  filename: string;
  size_bytes: number;
  created_at: string;
}

export interface SystemComponentInfo {
  name: string;
  version: string;
  category: string;
  description: string;
}

export interface AboutInfo {
  app_name: string;
  app_version: string;
  os: string;
  arch: string;
  sqlite_version: string;
  oidc_enabled: boolean;
  oidc_provider_name?: string | null;
  google_auth_enabled: boolean;
  mcp_enabled: boolean;
  mcp_endpoint: string;
  components: SystemComponentInfo[];
}

export interface AuthConfig {
  app_base: string;
  google_auth_enabled: boolean;
  oidc_auth_enabled: boolean;
  oidc_provider_name: string;
  site_title?: string;
  site_logo_url?: string;
  site_accent_color?: string;
  sso_only_mode?: boolean;
  allow_registration?: boolean;
  require_login?: boolean;
  maintenance_banner?: string;
}

export interface AuthState {
  user: User | null;
  config: AuthConfig;
}

export interface ShoppingListItem {
  name: string;
  checked: boolean;
}

export interface MealPlanItem {
  recipe_id: string;
  title?: string;
  checked: boolean;
  image?: string | null;
  has_recipe?: boolean;
  day_of_week?: string | null;
}

export interface CookingTemp {
  category: string;
  item: string;
  target_c: number;
  target_f: number;
  notes: string;
}

export interface ActiveTimer {
  id: string;
  label: string;
  totalSeconds: number;
  remainingSeconds: number;
  isRunning: boolean;
  muted?: boolean;
  endAtMs?: number | null;
}

export interface UserApiToken {
  id: string;
  user_id: string;
  name: string;
  token_prefix: string;
  created_at: string;
  last_used_at?: string | null;
}

export interface CreatedApiToken {
  id: string;
  name: string;
  token: string;
  token_prefix: string;
  created_at: string;
}

export interface CookLogEntry {
  id: string;
  recipe_id: string;
  user_id: string;
  rating?: number | null;
  note: string;
  made_at: number;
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

export interface CookStatRecipe {
  recipe_id: string;
  recipe_title: string;
  cook_count: number;
  avg_rating?: number | null;
  last_made_at: number;
}

export interface UserCookStats {
  total_cooks: number;
  unique_recipes: number;
  avg_rating?: number | null;
  top_recipes: CookStatRecipe[];
  highest_rated: CookStatRecipe[];
  monthly_counts: { month: string; count: number }[];
  top_tags: { tag: string; count: number }[];
}

export interface RecentCookLogEntry {
  id: string;
  recipe_id: string;
  recipe_title: string;
  rating?: number | null;
  note: string;
  made_at: number;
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

export interface UserPreferences {
  default_unit: 'original' | 'metric' | 'imperial';
  default_temp: 'original' | 'c' | 'f';
  default_recipe_public: boolean;
  auto_wakelock_cook: boolean;
  auto_bakers_mode: boolean;
  timer_sound: boolean;
  shopping_group_by_aisle: boolean;
  excluded_pantry: string;
  allergens: string;
  week_starts_on: 'monday' | 'sunday';
  default_sort: 'default' | 'recent' | 'least-recent' | 'rating';
  default_filter_tab: 'all' | 'favorites' | 'shared';
  show_featured_hero: boolean;
  email_notifications: boolean;
  hidden_sections?: string;
  section_order?: string;
  mobile_nav_items?: string;
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  default_unit: 'original',
  default_temp: 'original',
  default_recipe_public: true,
  auto_wakelock_cook: true,
  auto_bakers_mode: false,
  timer_sound: true,
  shopping_group_by_aisle: true,
  excluded_pantry: '',
  allergens: '',
  week_starts_on: 'monday',
  default_sort: 'default',
  default_filter_tab: 'all',
  show_featured_hero: true,
  email_notifications: true,
};
