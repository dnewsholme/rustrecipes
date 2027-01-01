import React, { useState, useEffect, useRef } from 'react';
import {
  Clock,
  Users,
  Flame,
  Star,
  Play,
  Edit,
  Trash2,
  ShoppingCart,
  Calendar,
  ExternalLink,
  Save,
  ChevronLeft,
  Image as ImageIcon,
  Video,
  Printer,
  Share2,
  AlertTriangle,
  Wifi,
  MoreVertical,
  FolderPlus,
  History,
  Thermometer,
} from 'lucide-react';
import type { Recipe, AuthState } from '../types';
import { api, resolveMediaUrl, resolveUploadUrl, sanitizeExternalUrl } from '../api';
import {
  cacheRecipeDetail,
  enqueueSyncAction,
  getCachedRecipeDetail,
  isNetworkError,
} from '../utils/offlineSync';
import { showToast } from './Toast';
import {
  canWriteNfcTag,
  printNativeOrBrowser,
  setNativeVolumeNavEnabled,
  shareNativeOrWeb,
  syncNativeDynamicShortcuts,
  writeNfcRecipeTag,
} from '../utils/nativeBle';
import { findRecipeAllergens } from '../utils/allergens';
import {
  COOK_OUTCOMES,
  COOK_SOURCE_GROUPS,
  formatCookTemp,
  formatDurationCompact,
  getCookSourceStyle,
  getOutcomeStyle,
  isLiveFireCookSource,
  parseCookTempToC,
  parseDurationMinutesToSec,
} from '../utils/cookSources';
const CombustionChart = React.lazy(() =>
  import('./CombustionChart').then((m) => ({ default: m.CombustionChart }))
);
import { CookModeModal } from './CookModeModal';
import { LiveProbePanel } from './LiveProbePanel';

export function extractYouTubeId(urlOrId?: string | null): string | null {
  if (!urlOrId || !urlOrId.trim()) return null;
  const str = urlOrId.trim();
  if (/^[0-9A-Za-z_-]{11}$/.test(str)) {
    return str;
  }
  const ytMatch = str.match(
    /(?:^|\/\/)(?:(?:www|m|music)\.)?(?:youtu\.be\/|(?:youtube(?:-nocookie)?\.com)\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/|v\/))([0-9A-Za-z_-]{11})(?:[?&#/]|$)/i
  );
  return ytMatch ? ytMatch[1] : null;
}

interface RecipeDetailProps {
  recipeId: string;
  auth: AuthState;
  defaultUnit?: 'original' | 'metric' | 'imperial';
  defaultTemp?: 'original' | 'c' | 'f';
  autoBakersMode?: boolean;
  allergens?: string;
  onBack: () => void;
  onEdit: (recipe: Recipe) => void;
  onDelete: (id: string) => void;
  onStartTimer: (label: string, minutes: number) => void;
  onAddToShoppingList: (recipe: Recipe) => void;
  onToggleMealPlan: (id: string) => void;
  onToggleFavorite?: (id: string) => void;
  isPlanned?: boolean;
}

export const RecipeDetail: React.FC<RecipeDetailProps> = ({
  recipeId,
  auth,
  defaultUnit = 'original',
  defaultTemp = 'original',
  autoBakersMode = false,
  allergens = '',
  onBack,
  onEdit,
  onDelete,
  onStartTimer,
  onAddToShoppingList,
  onToggleMealPlan,
  onToggleFavorite,
  isPlanned = false,
}) => {
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Conversion controls (sent directly to Rust API)
  const [scale, setScale] = useState<number>(1.0);
  const [unit, setUnit] = useState<'original' | 'metric' | 'imperial'>(defaultUnit);
  const [temp, setTemp] = useState<'original' | 'c' | 'f'>(
    defaultTemp !== 'original'
      ? defaultTemp
      : defaultUnit === 'metric'
        ? 'c'
        : defaultUnit === 'imperial'
          ? 'f'
          : 'original'
  );
  const [bakers, setBakers] = useState<boolean>(autoBakersMode);

  // Mobile image toggle
  const [showPhoto, setShowPhoto] = useState(false);
  const [nutritionBatchMode, setNutritionBatchMode] = useState(false);
  const [cookCsvFile, setCookCsvFile] = useState<File | null>(null);

  // Mobile tabs ('ingredients', 'directions', 'video', 'graph', 'fermentation', 'notes')
  const [mobileTab, setMobileTab] = useState<'ingredients' | 'directions' | 'video' | 'graph' | 'fermentation' | 'notes'>('ingredients');

  // Personal notes
  const [notes, setNotes] = useState<string>('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesSaved, setNotesSaved] = useState(false);
  const [showAllTags, setShowAllTags] = useState(false);

  // Overflow actions menu
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const actionsMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setActionsMenuOpen(false);
  }, [recipeId]);

  useEffect(() => {
    if (!actionsMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(event.target as Node)) {
        setActionsMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setActionsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [actionsMenuOpen]);

  // #6 Collections & #12 Version history
  const [showCollections, setShowCollections] = useState(false);
  const [collections, setCollections] = useState<import('../types').RecipeCollection[]>([]);
  const [newColName, setNewColName] = useState('');
  const [newColShareHH, setNewColShareHH] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [versions, setVersions] = useState<import('../types').RecipeVersionSummary[]>([]);
  const [diffVersionId, setDiffVersionId] = useState<number | null>(null);

  // Cook mode
  const [cookModeOpen, setCookModeOpen] = useState(false);

  // Enable hardware volume-button step navigation while Cook Mode is active inside the Android app
  useEffect(() => {
    setNativeVolumeNavEnabled(cookModeOpen);
    return () => setNativeVolumeNavEnabled(false);
  }, [cookModeOpen]);
  const [showLiveProbe, setShowLiveProbe] = useState(false);
  const [expandedCookChartId, setExpandedCookChartId] = useState<string | null>(null);
  const [checkedIngredients, setCheckedIngredients] = useState<Set<number>>(new Set());

  const toggleCheckedIngredient = (idx: number) => {
    setCheckedIngredients((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const extractStepTimers = (text: string): Array<{ label: string; minutes: number }> => {
    const re = /(\d+)\s*(min|minute|hr|hour|sec|second)s?/gi;
    const found: Array<{ label: string; minutes: number }> = [];
    const seen = new Set<string>();
    let match;
    while ((match = re.exec(text)) !== null) {
      const num = parseInt(match[1], 10);
      const unit = match[2].toLowerCase();
      let mins = num;
      if (unit.startsWith('hr') || unit.startsWith('hour')) mins = num * 60;
      if (unit.startsWith('sec')) mins = Math.max(1, Math.round(num / 60));
      const key = `${num}-${mins}`;
      if (!seen.has(key) && mins > 0 && mins <= 1440) {
        seen.add(key);
        found.push({ label: match[0], minutes: mins });
      }
    }
    return found;
  };

  // #3 Share link & #4 Cook Log
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [creatingShare, setCreatingShare] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shares, setShares] = useState<any[]>([]);
  const [userShares, setUserShares] = useState<any[]>([]);
  const [userDirectory, setUserDirectory] = useState<Array<{ id: string; email: string }>>([]);
  const [shareTargetUserId, setShareTargetUserId] = useState<string>('');
  const [myHousehold, setMyHousehold] = useState<any | null>(null);
  const [cookLog, setCookLog] = useState<any[]>([]);
  const [cookRating, setCookRating] = useState<number>(5);
  const [cookNote, setCookNote] = useState('');
  const [cookSource, setCookSource] = useState('');
  const [cookTemp, setCookTemp] = useState('');
  const [cookDurationMin, setCookDurationMin] = useState('');
  const [cookOutcome, setCookOutcome] = useState('');
  const [cookCutWeight, setCookCutWeight] = useState('');
  const [cookFuelSetup, setCookFuelSetup] = useState('');
  const [cookPhotoFile, setCookPhotoFile] = useState<File | null>(null);
  const [savingCookLog, setSavingCookLog] = useState(false);

  useEffect(() => {
    if (auth.user && recipeId) {
      api.getCookLog(recipeId).then((res) => setCookLog(res.entries || [])).catch(() => { });
      api.listRecipeShares(recipeId).then((res) => setShares(res.shares || [])).catch(() => { });
      api.listRecipeUserShares(recipeId).then((res) => setUserShares(res.shares || [])).catch(() => { });
      api.listUserDirectory().then((res) => setUserDirectory(res.users || [])).catch(() => { });
      api.getHousehold().then((res) => setMyHousehold(res.household)).catch(() => { });
    }
  }, [auth.user, recipeId]);

  // Sourdough calculator inputs
  const [fermentType, setFermentType] = useState<'starter' | 'yeast'>('starter');
  const [fermentAmount, setFermentAmount] = useState<number>(20);
  const [fermentTemp, setFermentTemp] = useState<number>(24);
  const [fermentResult, setFermentResult] = useState<{ estimated_hours?: number } | null>(null);

  // Fetch recipe with current conversion parameters
  const loadRecipe = async (overrideScale?: number, overrideUnit?: any, overrideTemp?: any, overrideBakers?: boolean) => {
    try {
      const data = await api.getRecipe(recipeId, {
        scale: overrideScale !== undefined ? overrideScale : scale,
        unit: overrideUnit !== undefined ? overrideUnit : unit,
        temp: overrideTemp !== undefined ? overrideTemp : temp,
        bakers: overrideBakers !== undefined ? overrideBakers : bakers,
      });
      setRecipe(data);
      cacheRecipeDetail(data);
      try {
        if (/^[A-Za-z0-9_-]+$/.test(String(data.id))) {
          const recent = { id: 'recent_recipe', title: data.title, path: `/recipe/${data.id}`, kind: 'recipe' };
          localStorage.setItem('rr_last_recipe_shortcut', JSON.stringify(recent));
          const items: Array<{ id: string; title: string; path: string; kind?: string }> = [recent];
          syncNativeDynamicShortcuts(items);
        }
      } catch {}

      if (data.leaven_type && data.leaven_amount !== null && data.leaven_amount !== undefined) {
        setFermentType(data.leaven_type === 'starter' ? 'starter' : 'yeast');
        setFermentAmount(Math.round(data.leaven_amount * 10) / 10);
      }
    } catch (err: any) {
      const cached = getCachedRecipeDetail(recipeId);
      if (cached && isNetworkError(err)) {
        setRecipe(cached.recipe);
        setError(null);
      } else {
        setError(err.message || 'Failed to load recipe');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRecipe();
  }, [recipeId]);

  useEffect(() => {
    if (auth.user) {
      api.getRecipeNotes(recipeId).then(setNotes).catch(() => { });
    }
  }, [recipeId, auth.user]);

  // Recalculate sourdough fermentation
  useEffect(() => {
    if (recipe?.leaven_type) {
      api.calculateFerment(fermentType, fermentAmount, fermentTemp)
        .then(setFermentResult)
        .catch(() => { });
    }
  }, [fermentType, fermentAmount, fermentTemp, recipe?.leaven_type]);

  const handleScaleChange = (newScale: number) => {
    setScale(newScale);
    loadRecipe(newScale, unit, temp, bakers);
  };

  const handleUnitChange = (newUnit: 'original' | 'metric' | 'imperial') => {
    setUnit(newUnit);
    // When switching to metric or imperial, automatically align temp
    let nextTemp = temp;
    if (newUnit === 'metric') nextTemp = 'c';
    if (newUnit === 'imperial') nextTemp = 'f';
    setTemp(nextTemp);
    loadRecipe(scale, newUnit, nextTemp, bakers);
  };

  const handleTempChange = (newTemp: 'original' | 'c' | 'f') => {
    setTemp(newTemp);
    loadRecipe(scale, unit, newTemp, bakers);
  };

  const handleBakersToggle = () => {
    const next = !bakers;
    setBakers(next);
    loadRecipe(scale, unit, temp, next);
  };

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    try {
      let noteToSave = notes;
      const textareas = document.querySelectorAll('textarea.recipe-notes-textarea');
      for (const ta of textareas) {
        const val = (ta as HTMLTextAreaElement).value;
        if (val) {
          noteToSave = val;
          break;
        }
      }
      try {
        await api.saveRecipeNotes(recipeId, noteToSave);
      } catch (saveErr) {
        if (isNetworkError(saveErr)) {
          enqueueSyncAction({ type: 'recipe_notes', recipeId, notes: noteToSave });
        } else {
          throw saveErr;
        }
      }
      setNotes(noteToSave);
      setNotesSaved(true);
      setTimeout(() => setNotesSaved(false), 2000);
    } catch (err) {
      console.error('Failed to save notes:', err);
    } finally {
      setSavingNotes(false);
    }
  };

  const handleToggleFavorite = async () => {
    if (!recipe) return;
    try {
      if (onToggleFavorite) {
        onToggleFavorite(recipe.id);
      } else {
        await api.toggleFavorite(recipe.id);
      }
      setRecipe({ ...recipe, favorite: !recipe.favorite });
    } catch (err) {
      console.error('Failed to toggle favorite', err);
    }
  };

  // Helper to highlight temperatures and amounts
  const highlightTokens = (rawText: string, keyPrefix: string): React.ReactNode[] => {
    if (!rawText) return [];

    const tokenRegex = /(\b\d+(?:\s*[-–—]\s*\d+)?\s*°\s*[CcFf]\b|\b\d+\s*(?:degrees?\s*)?(?:[Cc]elsius|[Ff]ahrenheit)\b)|(\b\d+(?:\.\d+)?%|\b\d+(?:\.\d+)?\s*(?:g|ml|kg|l|cups?|tbsp|tsp|oz|lb|pound|pounds|pinch|pinches|dash|dashes|clove|cloves|slice|slices)\b|\b\d+\s*[\/⁄]\s*\d+\s*(?:cups?|tbsp|tsp|oz|g|ml)?|\b\d*\s*[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]\s*(?:cups?|tbsp|tsp|oz|g|ml)?)/gi;

    const elements: React.ReactNode[] = [];
    let lastIndex = 0;
    let matchIdx = 0;
    for (const match of rawText.matchAll(tokenRegex)) {
      const matchIndex = match.index ?? 0;
      const matchStr = match[0];
      if (matchIndex > lastIndex) {
        elements.push(rawText.slice(lastIndex, matchIndex));
      }
      if (match[1]) {
        elements.push(
          <span key={`${keyPrefix}-t-${matchIdx}`} className="instruction-temp" style={{ fontWeight: 700, color: 'var(--accent)' }}>
            {matchStr}
          </span>
        );
      } else {
        elements.push(
          <span key={`${keyPrefix}-a-${matchIdx}`} className="instruction-amount" style={{ fontWeight: 700, color: 'var(--accent)' }}>
            {matchStr}
          </span>
        );
      }
      matchIdx++;
      lastIndex = matchIndex + matchStr.length;
    }
    if (lastIndex < rawText.length) {
      elements.push(rawText.slice(lastIndex));
    }
    return elements;
  };

  // Inline markdown parser (bold, italics, links)
  const parseInlineMarkdown = (text: string, prefix = 'md'): React.ReactNode[] => {
    if (!text) return [];

    const inlineRegex = /(\[([^\]]+)\]\((https?:\/\/[^\s\)]+|[^\s\)]+)\))|(\*\*([^*]+)\*\*|__([^_]+)__)|(?:\*([^*]+)\*|_([^_]+)_)/g;

    const nodes: React.ReactNode[] = [];
    let lastIndex = 0;
    let idx = 0;

    for (const match of text.matchAll(inlineRegex)) {
      const matchIndex = match.index ?? 0;
      const matchStr = match[0];

      if (matchIndex > lastIndex) {
        const plain = text.slice(lastIndex, matchIndex);
        nodes.push(...highlightTokens(plain, `${prefix}-${idx}-p`));
      }

      if (match[1]) {
        // Link: [label](url)
        const label = match[2];
        const safeHref = sanitizeExternalUrl(match[3]);
        if (safeHref) {
          nodes.push(
            <a
              key={`${prefix}-link-${idx}`}
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: 'var(--accent)', textDecoration: 'underline' }}
            >
              {label}
            </a>
          );
        } else {
          nodes.push(<span key={`${prefix}-link-txt-${idx}`}>{label}</span>);
        }
      } else if (match[4]) {
        // Bold: **bold** or __bold__
        const boldText = match[5] || match[6];
        nodes.push(
          <strong key={`${prefix}-bold-${idx}`} style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
            {highlightTokens(boldText, `${prefix}-b-${idx}`)}
          </strong>
        );
      } else if (match[7] || match[8]) {
        // Italic: *italic* or _italic_
        const italicText = match[7] || match[8];
        nodes.push(
          <em key={`${prefix}-em-${idx}`}>
            {highlightTokens(italicText, `${prefix}-i-${idx}`)}
          </em>
        );
      }

      idx++;
      lastIndex = matchIndex + matchStr.length;
    }

    if (lastIndex < text.length) {
      nodes.push(...highlightTokens(text.slice(lastIndex), `${prefix}-${idx}-end`));
    }

    return nodes;
  };

  const formatTextWithSpans = (text: string) => {
    if (!text) return null;

    if (text.includes('\n')) {
      const lines = text.split('\n');
      return (
        <>
          {lines.map((line, lIdx) => {
            const trimmed = line.trim();
            if (trimmed.startsWith('### ')) {
              return (
                <h3 key={`h3-${lIdx}`} style={{ fontSize: '1.2rem', fontWeight: 700, margin: '1rem 0 0.5rem', color: 'var(--text-primary)' }}>
                  {parseInlineMarkdown(trimmed.slice(4), `line-${lIdx}`)}
                </h3>
              );
            }
            if (trimmed.startsWith('## ')) {
              return (
                <h2 key={`h2-${lIdx}`} style={{ fontSize: '1.35rem', fontWeight: 700, margin: '1.25rem 0 0.5rem', color: 'var(--text-primary)' }}>
                  {parseInlineMarkdown(trimmed.slice(3), `line-${lIdx}`)}
                </h2>
              );
            }
            if (trimmed.startsWith('# ')) {
              return (
                <h1 key={`h1-${lIdx}`} style={{ fontSize: '1.5rem', fontWeight: 800, margin: '1.5rem 0 0.75rem', color: 'var(--text-primary)' }}>
                  {parseInlineMarkdown(trimmed.slice(2), `line-${lIdx}`)}
                </h1>
              );
            }
            if (!trimmed) {
              return <div key={`br-${lIdx}`} style={{ height: '0.5rem' }} />;
            }
            return (
              <p key={`p-${lIdx}`} style={{ margin: '0 0 0.5rem 0' }}>
                {parseInlineMarkdown(line, `line-${lIdx}`)}
              </p>
            );
          })}
        </>
      );
    }

    return parseInlineMarkdown(text, 'txt');
  };

  const isIngredientHeader = (line: string) => {
    let trimmed = line.trim();
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ') || trimmed.startsWith('+ ')) {
      trimmed = trimmed.slice(2).trim();
    } else if (trimmed.startsWith('-') && !trimmed.startsWith('--')) {
      trimmed = trimmed.slice(1).trim();
    }
    if (!trimmed) return false;
    return (
      trimmed.startsWith('#') ||
      (trimmed.startsWith('--') && trimmed.endsWith('--')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
      (trimmed.startsWith('--') && trimmed.length > 2) ||
      trimmed.endsWith(':')
    );
  };

  const formatIngredientHeader = (line: string) => {
    let trimmed = line.trim();
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ') || trimmed.startsWith('+ ')) {
      trimmed = trimmed.slice(2).trim();
    } else if (trimmed.startsWith('-') && !trimmed.startsWith('--')) {
      trimmed = trimmed.slice(1).trim();
    }
    while (trimmed.startsWith('#')) {
      trimmed = trimmed.slice(1).trim();
    }
    if (trimmed.startsWith('--')) {
      trimmed = trimmed.slice(2).trim();
    }
    if (trimmed.endsWith('--')) {
      trimmed = trimmed.slice(0, -2).trim();
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      trimmed = trimmed.slice(1, -1).trim();
    }
    if (trimmed.endsWith(':')) {
      trimmed = trimmed.slice(0, -1).trim();
    }
    return trimmed;
  };

  if (loading) {
    return <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading recipe...</div>;
  }

  if (error || !recipe) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center' }}>
        <p style={{ color: 'var(--danger)', marginBottom: '1rem' }}>{error || 'Recipe not found'}</p>
        <button onClick={onBack} className="btn btn-secondary">
          <ChevronLeft size={16} /> Back to recipes
        </button>
      </div>
    );
  }

  const canModify = auth.user && (auth.user.is_admin || auth.user.id === recipe.owner_id);
  const youtubeId =
    extractYouTubeId(recipe.video_url) ||
    (recipe.source_url && /youtu\.?be/i.test(recipe.source_url)
      ? extractYouTubeId(recipe.source_url)
      : null) ||
    (recipe.youtube_id && /^[0-9A-Za-z_-]{11}$/.test(recipe.youtube_id) && (recipe.video_url || (recipe.source_url && /youtu\.?be/i.test(recipe.source_url)))
      ? recipe.youtube_id
      : null);

  const allergenMatches = findRecipeAllergens(recipe, allergens);

  return (
    <div className="recipe-content" style={{ display: 'flex', flexDirection: 'column', gap: '2rem', animation: 'fadeIn 0.2s ease-out' }}>
      {allergenMatches.length > 0 && (
        <div
          id="recipe-allergen-warning"
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: '0.75rem',
            padding: '0.85rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            background: 'rgba(239, 68, 68, 0.12)',
            color: 'var(--text-primary)',
          }}
        >
          <AlertTriangle size={20} style={{ color: 'var(--danger, #ef4444)', flexShrink: 0, marginTop: '0.1rem' }} />
          <div style={{ display: 'grid', gap: '0.25rem', fontSize: '0.9rem' }}>
            <strong style={{ color: 'var(--danger, #ef4444)' }}>
              Allergen Warning: Contains {allergenMatches.map((m) => m.allergen).join(', ')}
            </strong>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              {allergenMatches
                .map((m) => {
                  const parts: string[] = [];
                  if (m.ingredients.length > 0) {
                    parts.push(
                      `${m.allergen}: ${m.ingredients.slice(0, 3).join('; ')}${m.ingredients.length > 3 ? ` (+${m.ingredients.length - 3} more)` : ''}`
                    );
                  } else if (m.inDirections) {
                    parts.push(
                      `${m.allergen} (in directions${m.matchedTerms.length ? `: ${m.matchedTerms.slice(0, 3).join(', ')}` : ''})`
                    );
                  } else {
                    parts.push(`${m.allergen} (in title, description, or tags)`);
                  }
                  return parts.join(', ');
                })
                .join(' • ')}
            </div>
          </div>
        </div>
      )}

      {/* Top back & actions bar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1rem' }}>
        <button onClick={onBack} className="btn btn-secondary btn-sm">
          <ChevronLeft size={18} />
          <span>All Recipes</span>
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          {/* Cook Mode CTA */}
          <button
            id="start-cook-mode-btn"
            onClick={() => setCookModeOpen(true)}
            className="btn btn-primary"
            style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}
          >
            <Play size={16} fill="#fff" />
            <span>Start Cook Mode</span>
          </button>

          {/* Favorite */}
          {auth.user && (
            <button
              id="recipe-favorite-btn"
              onClick={handleToggleFavorite}
              className="btn btn-secondary btn-sm"
              title={recipe.favorite ? 'Remove from favorites' : 'Add to favorites'}
              aria-label={recipe.favorite ? 'Remove from favorites' : 'Add to favorites'}
              style={{ color: recipe.favorite ? '#f59e0b' : 'var(--text-secondary)' }}
            >
              <Star size={18} fill={recipe.favorite ? '#f59e0b' : 'transparent'} />
            </button>
          )}

          {/* Edit Recipe for Owner/Admin */}
          {canModify && (
            <button
              onClick={() => onEdit(recipe)}
              className="btn btn-secondary btn-sm"
              title="Edit recipe"
              style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}
            >
              <Edit size={16} />
              <span>Edit Recipe</span>
            </button>
          )}

          {/* Overflow actions menu */}
          <div ref={actionsMenuRef} style={{ position: 'relative' }}>
            <button
              id="recipe-actions-menu-btn"
              type="button"
              onClick={() => setActionsMenuOpen((open) => !open)}
              className="btn btn-secondary btn-sm no-print"
              aria-label="More actions"
              title="More actions"
              aria-haspopup="menu"
              aria-expanded={actionsMenuOpen}
            >
              <MoreVertical size={18} />
            </button>

            {actionsMenuOpen && (
              <div
                id="recipe-actions-dropdown"
                role="menu"
                className="dropdown-content dropdown-menu glass"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 'calc(100% + 0.4rem)',
                  minWidth: '215px',
                  padding: '0.35rem',
                  zIndex: 1000,
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setActionsMenuOpen(false);
                    onAddToShoppingList(recipe);
                  }}
                  className="dropdown-item"
                  title="Add ingredients to shopping list"
                >
                  <ShoppingCart size={16} />
                  <span>Add to Shopping List</span>
                </button>

                <button
                  type="button"
                  id="recipe-detail-plan-btn"
                  aria-pressed={isPlanned}
                  onClick={() => {
                    setActionsMenuOpen(false);
                    onToggleMealPlan(recipe.id);
                  }}
                  className={`dropdown-item${isPlanned ? ' dropdown-item-active' : ''}`}
                  title="Toggle meal plan"
                >
                  <Calendar size={16} />
                  <span>{isPlanned ? 'Planned' : 'Add to Plan'}</span>
                </button>

                {auth.user && (
                  <button
                    type="button"
                    id="recipe-collections-btn"
                    onClick={async () => {
                      setActionsMenuOpen(false);
                      const next = !showCollections;
                      setShowCollections(next);
                      if (next) {
                        try {
                          const res = await api.listCollections();
                          setCollections(res.collections || []);
                        } catch {
                          // ignore
                        }
                      }
                    }}
                    className={`dropdown-item${showCollections ? ' dropdown-item-active' : ''}`}
                  >
                    <FolderPlus size={16} />
                    <span>Collections</span>
                  </button>
                )}

                {canModify && (
                  <button
                    type="button"
                    id="recipe-history-btn"
                    onClick={async () => {
                      setActionsMenuOpen(false);
                      const next = !showHistory;
                      setShowHistory(next);
                      if (next) {
                        try {
                          const res = await api.listRecipeVersions(recipe.id);
                          setVersions(res.versions || []);
                        } catch {
                          // ignore
                        }
                      }
                    }}
                    className={`dropdown-item${showHistory ? ' dropdown-item-active' : ''}`}
                    title="View edit history"
                  >
                    <History size={16} />
                    <span>History</span>
                  </button>
                )}

                <div className="dropdown-divider" />

                {canModify && (
                  <button
                    type="button"
                    id="share-recipe-btn"
                    disabled={creatingShare}
                    onClick={async () => {
                      setActionsMenuOpen(false);
                      setCreatingShare(true);
                      setShareError(null);
                      setShareCopied(false);
                      try {
                        const res = await api.createRecipeShare(recipe.id, 7);
                        const full = `${window.location.origin}${res.url}`;
                        setShareUrl(full);
                        setShares((prev) => [res.share, ...prev]);
                        const outcome = await shareNativeOrWeb({
                          title: recipe.title,
                          text: `Check out this recipe: ${recipe.title}`,
                          url: full,
                        });
                        if (outcome === 'shared' || outcome === 'copied') {
                          setShareCopied(true);
                        }
                      } catch (err: any) {
                        setShareError(err.message || 'Failed to create share link');
                      } finally {
                        setCreatingShare(false);
                      }
                    }}
                    className={`dropdown-item no-print${shareCopied ? ' dropdown-item-active' : ''}`}
                    title="Create 7-day private share link"
                  >
                    <Share2 size={16} />
                    <span>{creatingShare ? 'Creating...' : shareCopied ? 'Link Copied!' : 'Share'}</span>
                  </button>
                )}

                {canWriteNfcTag() && (
                  <button
                    type="button"
                    id="write-nfc-tag-btn"
                    onClick={() => {
                      setActionsMenuOpen(false);
                      writeNfcRecipeTag(recipe.id, recipe.title);
                    }}
                    className="dropdown-item no-print"
                    title="Write an NFC tag that opens this recipe"
                  >
                    <Wifi size={16} />
                    <span>NFC Tag</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setActionsMenuOpen(false);
                    printNativeOrBrowser(recipe.title || 'RustRecipes Recipe');
                  }}
                  className="dropdown-item no-print"
                  title="Print recipe"
                >
                  <Printer size={16} />
                  <span>Print</span>
                </button>

                {canModify && (
                  <>
                    <div className="dropdown-divider" />
                    <button
                      type="button"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        onDelete(recipe.id);
                      }}
                      className="dropdown-item dropdown-item-danger"
                      title="Delete recipe"
                    >
                      <Trash2 size={16} />
                      <span>Delete</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Share Link Feedback Banner (#3) - immediately visible below action bar */}
      {recipe.nutrition && (() => {
        const servingsCount = recipe.servings && recipe.servings > 1 ? recipe.servings : 1;
        const mult = nutritionBatchMode && servingsCount > 1 ? servingsCount : 1;
        const sourceLabel =
          recipe.nutrition.source === 'local'
            ? 'Local USDA'
            : recipe.nutrition.source === 'ai'
              ? 'AI est.'
              : recipe.nutrition.source === 'imported'
                ? 'Imported'
                : recipe.nutrition.source === 'manual'
                  ? 'Manual'
                  : 'est.';
        const pCal = (recipe.nutrition.protein_g ?? 0) * 4;
        const cCal = (recipe.nutrition.carbs_g ?? 0) * 4;
        const fCal = (recipe.nutrition.fat_g ?? 0) * 9;
        const totalMacroCal = pCal + cCal + fCal;
        return (
        <div
          id="recipe-nutrition-bar"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0.85rem',
            alignItems: 'center',
            padding: '0.55rem 0.9rem',
            borderRadius: '10px',
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border)',
            fontSize: '0.82rem',
            marginBottom: '0.75rem',
          }}
        >
          <strong style={{ color: 'var(--accent)' }}>
            {nutritionBatchMode && servingsCount > 1 ? `Full batch (${servingsCount} serv):` : 'Per serving:'}
          </strong>
          <span
            id="recipe-nutrition-source"
            className="badge"
            style={{ fontSize: '0.68rem', padding: '0.1rem 0.45rem' }}
          >
            {sourceLabel}
          </span>
          {recipe.nutrition.calories != null && <span>{Math.round(recipe.nutrition.calories * mult)} kcal</span>}
          {recipe.nutrition.protein_g != null && <span>Protein {Math.round(recipe.nutrition.protein_g * mult)}g</span>}
          {recipe.nutrition.carbs_g != null && <span>Carbs {Math.round(recipe.nutrition.carbs_g * mult)}g</span>}
          {recipe.nutrition.fat_g != null && <span>Fat {Math.round(recipe.nutrition.fat_g * mult)}g</span>}
          {recipe.nutrition.fiber_g != null && <span>Fiber {Math.round(recipe.nutrition.fiber_g * mult)}g</span>}
          {recipe.nutrition.sugar_g != null && <span>Sugar {Math.round(recipe.nutrition.sugar_g * mult)}g</span>}
          {recipe.nutrition.sodium_mg != null && <span>Sodium {Math.round(recipe.nutrition.sodium_mg * mult)}mg</span>}
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            {totalMacroCal > 0 && (
              <span
                id="recipe-macro-split"
                style={{
                  fontSize: '0.76rem',
                  color: 'var(--text-secondary)',
                }}
              >
                Macros: P {Math.round((pCal / totalMacroCal) * 100)}% · C {Math.round((cCal / totalMacroCal) * 100)}% · F {Math.round((fCal / totalMacroCal) * 100)}%
              </span>
            )}
            {servingsCount > 1 && (
              <button
                type="button"
                id="toggle-nutrition-batch-btn"
                className="btn btn-secondary btn-sm"
                style={{ padding: '0.12rem 0.45rem', fontSize: '0.72rem' }}
                onClick={() => setNutritionBatchMode((v) => !v)}
              >
                {nutritionBatchMode ? 'Show Per Serving' : 'Show Full Batch'}
              </button>
            )}
          </div>
        </div>
        );
      })()}
      {showCollections && auth.user && (
        <div
          id="recipe-collections-panel"
          className="card"
          style={{ padding: '0.85rem 1rem', marginBottom: '0.75rem', display: 'grid', gap: '0.6rem' }}
        >
          <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Collections / Cookbooks</div>
          {collections.length === 0 ? (
            <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>No collections yet. Create one below.</div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
              {collections.map((col) => {
                const included = col.recipe_ids.includes(recipe.id);
                return (
                  <label key={col.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.3rem 0.6rem', borderRadius: '999px', border: '1px solid var(--border)', background: included ? 'rgba(245, 158, 11, 0.12)' : 'var(--bg-primary)', fontSize: '0.82rem', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={included}
                      onChange={async () => {
                        try {
                          if (included) {
                            await api.removeRecipeFromCollection(col.id, recipe.id);
                          } else {
                            await api.addRecipeToCollection(col.id, recipe.id);
                          }
                          const res = await api.listCollections();
                          setCollections(res.collections || []);
                        } catch {
                          // ignore
                        }
                      }}
                    />
                    <span>{col.name}</span>
                  </label>
                );
              })}
            </div>
          )}
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              className="input"
              placeholder="New collection name..."
              value={newColName}
              onChange={(e) => setNewColName(e.target.value)}
              style={{ maxWidth: 220, padding: '0.35rem 0.6rem', fontSize: '0.85rem' }}
            />
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.8rem' }}>
              <input type="checkbox" checked={newColShareHH} onChange={(e) => setNewColShareHH(e.target.checked)} />
              Share w/ household
            </label>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!newColName.trim()}
              onClick={async () => {
                try {
                  const created = await api.createCollection({ name: newColName.trim(), share_with_household: newColShareHH });
                  await api.addRecipeToCollection(created.id, recipe.id);
                  setNewColName('');
                  setNewColShareHH(false);
                  const res = await api.listCollections();
                  setCollections(res.collections || []);
                } catch {
                  // ignore
                }
              }}
            >
              Create & Add
            </button>
          </div>
        </div>
      )}
      {showHistory && canModify && (
        <div
          id="recipe-history-panel"
          className="card"
          style={{ padding: '0.85rem 1rem', marginBottom: '0.75rem', display: 'grid', gap: '0.5rem' }}
        >
          <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Version History ({versions.length})</div>
          {versions.length === 0 ? (
            <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>No previous versions saved yet.</div>
          ) : (
            versions.map((v) => {
              const snapIngs: string[] = Array.isArray(v.snapshot?.ingredients) ? v.snapshot.ingredients : [];
              const curIngs = recipe.ingredients || [];
              const added = curIngs.filter((line) => !snapIngs.includes(line));
              const removed = snapIngs.filter((line) => !curIngs.includes(line));
              const snapMd = String(v.snapshot?.markdown || '');
              const mdChanged = snapMd !== (recipe.markdown || '');
              const isDiffOpen = diffVersionId === v.id;
              return (
              <div key={v.id} style={{ padding: '0.45rem 0.65rem', borderRadius: '6px', background: 'var(--bg-secondary)', fontSize: '0.82rem', display: 'grid', gap: '0.4rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div>
                    <strong>{v.title}</strong> · {new Date(v.created_at * 1000).toLocaleString()}
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem' }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setDiffVersionId(isDiffOpen ? null : v.id)}
                    >
                      {isDiffOpen ? 'Hide Diff' : 'Diff'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={async () => {
                        try {
                          const restored = await api.restoreRecipeVersion(recipe.id, v.id);
                          setRecipe(restored);
                          const res = await api.listRecipeVersions(recipe.id);
                          setVersions(res.versions || []);
                          showToast(`Restored "${v.title}"`, { kind: 'success' });
                        } catch (err: any) {
                          showToast(err.message || 'Failed to restore version', { kind: 'error' });
                        }
                      }}
                    >
                      Restore
                    </button>
                  </div>
                </div>
                {isDiffOpen && (
                  <div style={{ borderTop: '1px solid var(--border)', paddingTop: '0.4rem', display: 'grid', gap: '0.35rem', fontFamily: 'monospace', fontSize: '0.78rem' }}>
                    {v.title !== recipe.title && (
                      <div>
                        <div style={{ color: '#ef4444' }}>- Title: {v.title}</div>
                        <div style={{ color: '#22c55e' }}>+ Title: {recipe.title}</div>
                      </div>
                    )}
                    {removed.map((line, i) => (
                      <div key={`r-${i}`} style={{ color: '#ef4444' }}>- {line}</div>
                    ))}
                    {added.map((line, i) => (
                      <div key={`a-${i}`} style={{ color: '#22c55e' }}>+ {line}</div>
                    ))}
                    {mdChanged && (
                      <div style={{ color: 'var(--text-muted)' }}>~ Instructions modified ({snapMd.length} → {(recipe.markdown || '').length} chars)</div>
                    )}
                    {v.title === recipe.title && removed.length === 0 && added.length === 0 && !mdChanged && (
                      <div style={{ color: 'var(--text-muted)' }}>No differences in title, ingredients, or instructions.</div>
                    )}
                  </div>
                )}
              </div>
              );
            })
          )}
        </div>
      )}
      {auth.user && auth.user.id !== recipe.owner_id && recipe.owner_email && (
        <div
          id="shared-recipe-banner"
          style={{
            padding: '0.65rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(99, 102, 241, 0.3)',
            background: 'rgba(99, 102, 241, 0.08)',
            color: 'var(--text-primary)',
            fontSize: '0.86rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <span>
            Shared by <strong>{recipe.owner_email}</strong>
            {!canModify ? ' — read-only view' : ''}
          </span>
        </div>
      )}

      {shareError && (
        <div
          className="card no-print"
          role="alert"
          style={{
            padding: '0.75rem 1.15rem',
            borderColor: 'var(--danger)',
            color: 'var(--danger)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
          }}
        >
          <span style={{ fontSize: '0.88rem' }}>{shareError}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShareError(null)}>Dismiss</button>
        </div>
      )}

      {shareUrl && (
        <div
          id="share-link-banner"
          className="card no-print"
          style={{
            padding: '0.85rem 1.25rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap',
            borderColor: 'var(--success)',
          }}
        >
          <div style={{ fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', minWidth: 0 }}>
            <strong>{shareCopied ? '7-day share link copied:' : '7-day share link created:'}</strong>
            <code
              style={{
                padding: '0.2rem 0.45rem',
                background: 'var(--bg-input)',
                borderRadius: '6px',
                wordBreak: 'break-all',
              }}
            >
              {shareUrl}
            </code>
          </div>
          <div style={{ display: 'flex', gap: '0.4rem', flexShrink: 0 }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                navigator.clipboard?.writeText(shareUrl).then(() => setShareCopied(true)).catch(() => { });
              }}
            >
              {shareCopied ? 'Copied' : 'Copy'}
            </button>
            <a
              href={shareUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secondary btn-sm"
            >
              Open
            </a>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setShareUrl(null); setShareCopied(false); }}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Share Directly with Registered Users / Household */}
      {canModify && (shareUrl || userShares.length > 0) && (
        <div className="card no-print" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.75rem' }}>
          <div style={{ fontSize: '0.9rem', fontWeight: 600 }}>
            Share Directly with Registered Users ({userShares.length})
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
            <select
              className="input"
              aria-label="Select user to share recipe with"
              value={shareTargetUserId}
              onChange={(e) => setShareTargetUserId(e.target.value)}
              style={{ width: '240px' }}
            >
              <option value="">Select registered user...</option>
              {userDirectory.map((u) => (
                <option key={u.id} value={u.id}>{u.email}</option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!shareTargetUserId}
              onClick={async () => {
                setShareError(null);
                try {
                  const res = await api.shareRecipeWithUser(recipe.id, { user_id: shareTargetUserId });
                  setUserShares(res.shares || []);
                  setShareTargetUserId('');
                } catch (err: any) {
                  setShareError(err.message || 'Failed to share with user');
                }
              }}
            >
              Share with User
            </button>
            {myHousehold && (myHousehold.members || []).length > 1 && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  setShareError(null);
                  try {
                    const res = await api.shareRecipeWithUser(recipe.id, { share_with_household: true });
                    setUserShares(res.shares || []);
                  } catch (err: any) {
                    setShareError(err.message || 'Failed to share with household');
                  }
                }}
              >
                Share with {myHousehold.name}
              </button>
            )}
          </div>
          {userShares.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
              {userShares.map((s: any) => (
                <span
                  key={s.user_id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    padding: '0.2rem 0.55rem',
                    borderRadius: '999px',
                    background: 'var(--bg-input)',
                    border: '1px solid var(--border)',
                    fontSize: '0.8rem',
                  }}
                >
                  <span>{s.email}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ padding: '0 0.2rem', fontSize: '0.75rem', color: 'var(--danger)' }}
                    onClick={async () => {
                      await api.unshareRecipeWithUser(recipe.id, s.user_id);
                      setUserShares((prev) => prev.filter((x) => x.user_id !== s.user_id));
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Hero Header */}
      <div className="card" style={{ padding: '2rem' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <h1 style={{ fontSize: '2.25rem', fontWeight: 800, lineHeight: 1.2, color: 'var(--text-primary)' }}>
            {recipe.title}
          </h1>

          {/* Hero Image & Mobile Toggle */}
          {recipe.image && (
            <div style={{ marginBottom: '1rem' }}>
              {/* Mobile image toggle button */}
              <button
                id="mobile-image-toggle"
                onClick={() => setShowPhoto(!showPhoto)}
                className="btn btn-secondary btn-sm show-mobile-only"
                style={{ marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}
              >
                <ImageIcon size={16} />
                <span>{showPhoto ? 'Hide Photo' : 'Show Photo'}</span>
              </button>

              <div
                id="recipe-hero-image"
                className={`recipe-hero-img ${showPhoto ? 'force-show' : ''}`}
                style={{
                  maxHeight: 500,
                  width: '100%',
                  borderRadius: 'var(--radius-lg)',
                  overflow: 'hidden',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'var(--bg-secondary)',
                }}
              >
                <img
                  src={resolveMediaUrl(recipe.image)}
                  alt={recipe.title}
                  referrerPolicy="no-referrer"
                  style={{
                    maxWidth: '100%',
                    maxHeight: 500,
                    width: 'auto',
                    height: 'auto',
                    objectFit: 'contain',
                    borderRadius: 'var(--radius-lg)',
                  }}
                />
              </div>
            </div>
          )}

          {/* Converted Description with highlighted temperatures */}
          {recipe.description && (
            <div
              id="recipe-description"
              style={{ fontSize: '1.05rem', color: 'var(--text-secondary)', lineHeight: 1.6, fontStyle: 'italic' }}
            >
              {formatTextWithSpans(recipe.description)}
            </div>
          )}

          {/* Meta Badges */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem', flexWrap: 'wrap', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            {recipe.servings && (
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Users size={16} color="var(--accent)" />
                <span id="servings-count" style={{ fontWeight: 700 }}>{recipe.servings}</span> servings
              </span>
            )}
            {recipe.prep_time && (
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Clock size={16} color="var(--accent)" />
                Prep: {recipe.prep_time}
              </span>
            )}
            {recipe.cook_time && (
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Flame size={16} color="var(--accent)" />
                Cook: {recipe.cook_time}
              </span>
            )}
            {(() => {
              const displayUnit = temp === 'f' ? 'f' : 'c';
              const fmt = (c: number) => {
                const v = displayUnit === 'f' ? (c * 9) / 5 + 32 : c;
                const rounded = Math.round(v * 10) / 10;
                return `${rounded}°${displayUnit.toUpperCase()}`;
              };
              return (
                <>
                  {recipe.pull_temp_c != null && Number.isFinite(recipe.pull_temp_c) && (
                    <span
                      id="recipe-pull-temp-badge"
                      className="badge"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.3rem',
                        background: 'rgba(245, 158, 11, 0.14)',
                        color: '#f59e0b',
                        border: '1px solid rgba(245, 158, 11, 0.35)',
                      }}
                    >
                      <Thermometer size={13} />
                      Rest Start: {fmt(recipe.pull_temp_c)}
                    </span>
                  )}
                  {recipe.desired_cook_temp_c != null && Number.isFinite(recipe.desired_cook_temp_c) && (
                    <span
                      id="recipe-desired-cook-temp-badge"
                      className="badge"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.3rem',
                        background: 'rgba(16, 185, 129, 0.12)',
                        color: '#10b981',
                        border: '1px solid rgba(16, 185, 129, 0.32)',
                      }}
                    >
                      <Thermometer size={13} />
                      Cook Target: {fmt(recipe.desired_cook_temp_c)}
                    </span>
                  )}
                </>
              );
            })()}
            {recipe.overall_hydration !== null && recipe.overall_hydration !== undefined && (
              <span id="overall-hydration-val" className="badge badge-accent">
                {Math.round(recipe.overall_hydration * 100)}% Hydration
              </span>
            )}
            {(() => {
              const safeSourceUrl = sanitizeExternalUrl(recipe.source_url);
              if (!safeSourceUrl) return null;
              return (
                <a
                  href={safeSourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', color: 'var(--accent)', textDecoration: 'none' }}
                >
                  <span>Source</span>
                  <ExternalLink size={14} />
                </a>
              );
            })()}
            {youtubeId && (
              <button
                id="recipe-video-badge"
                onClick={() => {
                  setMobileTab('video');
                  const el = document.getElementById('video-tab');
                  if (el) el.scrollIntoView({ behavior: 'smooth' });
                }}
                className="badge"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  background: 'rgba(239, 68, 68, 0.15)',
                  color: '#ef4444',
                  borderColor: 'rgba(239, 68, 68, 0.3)',
                  cursor: 'pointer',
                  border: '1px solid rgba(239, 68, 68, 0.3)',
                }}
              >
                <Video size={14} />
                <span>Video</span>
              </button>
            )}
          </div>

          {/* Tags */}
          {recipe.tags && recipe.tags.length > 0 && (
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.5rem', alignItems: 'center' }}>
              {(showAllTags || recipe.tags.length <= 4 ? recipe.tags : recipe.tags.slice(0, 4)).map((tag) => (
                <span key={tag} className="badge">
                  #{tag}
                </span>
              ))}
              {recipe.tags.length > 4 && !showAllTags && (
                <button
                  type="button"
                  onClick={() => setShowAllTags(true)}
                  className="badge"
                  style={{ cursor: 'pointer', border: 'none' }}
                  title="Show all tags"
                >
                  +{recipe.tags.length - 4} more
                </button>
              )}
              {recipe.tags.length > 4 && showAllTags && (
                <button
                  type="button"
                  onClick={() => setShowAllTags(false)}
                  className="badge"
                  style={{ cursor: 'pointer', border: 'none', opacity: 0.7 }}
                  title="Collapse tags"
                >
                  less
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Backend API Conversion & Yield Controls Panel */}
      <div className="card glass" style={{ padding: '1.25rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1rem' }}>
          {/* Servings multiplier */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Yield:</span>
            {[0.5, 1, 2].map((s) => (
              <button
                key={s}
                onClick={() => handleScaleChange(s)}
                className={`scale-btn btn btn-sm ${scale === s ? 'btn-primary' : 'btn-secondary'}`}
              >
                {s}x
              </button>
            ))}
            {scale !== 1 && (
              <button
                type="button"
                className="badge"
                onClick={() => handleScaleChange(1)}
                style={{
                  border: 'none',
                  cursor: 'pointer',
                  background: 'rgba(99, 102, 241, 0.14)',
                  color: '#818cf8',
                  fontSize: '0.75rem',
                  padding: '0.25rem 0.55rem',
                }}
                title="Reset scaling to 1x"
              >
                Scaled to {recipe.servings ?? `${scale}×`} · Reset
              </button>
            )}
          </div>

          {/* Unit System */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Units:</span>
            <button
              id="unit-original"
              onClick={() => handleUnitChange('original')}
              className={`btn btn-sm ${unit === 'original' ? 'btn-primary' : 'btn-secondary'}`}
            >
              Original
            </button>
            <button
              id="unit-metric"
              onClick={() => handleUnitChange('metric')}
              className={`btn btn-sm ${unit === 'metric' ? 'btn-primary' : 'btn-secondary'}`}
            >
              Metric
            </button>
            <button
              id="unit-imperial"
              onClick={() => handleUnitChange('imperial')}
              className={`btn btn-sm ${unit === 'imperial' ? 'btn-primary' : 'btn-secondary'}`}
            >
              Imperial
            </button>
          </div>

          {/* Temperature */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Temp:</span>
            <button
              id="temp-original"
              onClick={() => handleTempChange('original')}
              className={`btn btn-sm ${temp === 'original' ? 'btn-primary' : 'btn-secondary'}`}
            >
              Original
            </button>
            <button
              id="temp-c"
              onClick={() => handleTempChange('c')}
              className={`btn btn-sm ${temp === 'c' ? 'btn-primary' : 'btn-secondary'}`}
            >
              °C
            </button>
            <button
              id="temp-f"
              onClick={() => handleTempChange('f')}
              className={`btn btn-sm ${temp === 'f' ? 'btn-primary' : 'btn-secondary'}`}
            >
              °F
            </button>
          </div>

          {/* Baker's Percentage */}
          <button
            id="unit-bakers"
            onClick={handleBakersToggle}
            className={`btn btn-sm ${bakers ? 'btn-primary' : 'btn-secondary'}`}
          >
            Baker's %
          </button>
        </div>
      </div>

      {/* Mobile Tab Navigation */}
      <div className="show-mobile-only" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', borderBottom: '1px solid var(--border)', paddingBottom: '0.5rem' }}>
        <button
          onClick={() => setMobileTab('ingredients')}
          className={`tab-btn btn btn-sm ${mobileTab === 'ingredients' ? 'btn-primary' : 'btn-ghost'}`}
        >
          Ingredients
        </button>
        <button
          onClick={() => setMobileTab('directions')}
          className={`tab-btn btn btn-sm ${mobileTab === 'directions' ? 'btn-primary' : 'btn-ghost'}`}
        >
          Directions
        </button>
        {recipe.combustion_csv && (
          <button
            onClick={() => setMobileTab('graph')}
            className={`tab-btn btn btn-sm ${mobileTab === 'graph' ? 'btn-primary' : 'btn-ghost'}`}
          >
            Graph
          </button>
        )}
        {youtubeId && (
          <button
            id="video-tab-btn"
            onClick={() => setMobileTab('video')}
            className={`tab-btn btn btn-sm ${mobileTab === 'video' ? 'btn-primary' : 'btn-ghost'}`}
          >
            Video
          </button>
        )}
        {recipe.leaven_type && (
          <button
            id="fermentation-tab-btn"
            onClick={() => setMobileTab('fermentation')}
            className={`tab-btn btn btn-sm ${mobileTab === 'fermentation' ? 'btn-primary' : 'btn-ghost'}`}
          >
            Fermentation
          </button>
        )}
        {auth.user && (
          <button
            id="notes-tab-btn"
            onClick={() => setMobileTab('notes')}
            className={`tab-btn btn btn-sm ${mobileTab === 'notes' ? 'btn-primary' : 'btn-ghost'}`}
          >
            Notes
          </button>
        )}
      </div>

      {/* Sourdough Fermentation Calculator */}
      {recipe.leaven_type && (
        <div
          id="fermentation-tab"
          className={`card tab-content ${mobileTab === 'fermentation' ? 'active' : ''}`}
          style={{ padding: '1.25rem', background: 'rgba(249, 115, 22, 0.05)', borderColor: 'rgba(249, 115, 22, 0.2)' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h3 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--accent)' }}>
              Sourdough Fermentation Estimator
            </h3>
            <span id="amount-auto-detected" className="badge" style={{ fontSize: '0.75rem', background: 'rgba(249, 115, 22, 0.2)', color: 'var(--accent)' }}>
              Auto-detected from recipe
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <span style={{ fontSize: '0.85rem' }}>Leaven:</span>
              <select
                value={fermentType}
                onChange={(e) => setFermentType(e.target.value as any)}
                className="select"
                style={{ width: 110, padding: '0.3rem 0.5rem', fontSize: '0.85rem' }}
              >
                <option value="starter">Starter</option>
                <option value="yeast">Yeast</option>
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <span style={{ fontSize: '0.85rem' }}>Amount (%):</span>
              <input
                id="leaven-amount"
                type="number"
                step="0.1"
                value={fermentAmount}
                onChange={(e) => setFermentAmount(parseFloat(e.target.value) || 0)}
                className="input"
                style={{ width: 80, padding: '0.3rem 0.5rem', fontSize: '0.85rem' }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <span style={{ fontSize: '0.85rem' }}>Dough Temp (°C):</span>
              <input
                type="number"
                value={fermentTemp}
                onChange={(e) => setFermentTemp(parseFloat(e.target.value) || 0)}
                className="input"
                style={{ width: 80, padding: '0.3rem 0.5rem', fontSize: '0.85rem' }}
              />
            </div>

            {fermentResult && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginLeft: 'auto', fontWeight: 600, color: 'var(--text-primary)' }}>
                <span>Est. Time: ~{(fermentResult.estimated_hours ?? 0).toFixed(1)} hrs</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Combustion Graph Container */}
      {recipe.combustion_csv && (
        <div id="graph-tab" className={`card tab-content ${mobileTab === 'graph' ? 'active' : ''}`} style={{ padding: '1.5rem' }}>
          <React.Suspense
            fallback={
              <div style={{ padding: '1rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                Loading temperature chart...
              </div>
            }
          >
            <CombustionChart
              csvUrl={recipe.combustion_csv}
              tempUnit={temp === 'f' ? 'f' : 'c'}
              recipeTitle={recipe.title}
              cookLogs={cookLog}
              pullTempC={cookLog.find((c: any) => c.combustion_csv === recipe.combustion_csv)?.pull_temp_c ?? null}
              previousCsvUrl={
                cookLog.find((c: any) => c.combustion_csv && c.combustion_csv !== recipe.combustion_csv)?.combustion_csv || null
              }
              onApplyCookTime={
                auth.user && (recipe.is_owner || auth.user.is_admin)
                  ? async (cookTimeText) => {
                      await api.updateRecipe(recipe.id, { ...recipe, cook_time: cookTimeText });
                      setRecipe((prev) => (prev ? { ...prev, cook_time: cookTimeText } : prev));
                      showToast(`Cook time updated to "${cookTimeText}".`, { kind: 'success' });
                    }
                  : undefined
              }
              onApplyRecipeTemps={
                canModify
                  ? async ({ pullTempC, finalTempC }) => {
                      const nextPull = pullTempC != null ? Math.round(pullTempC * 10) / 10 : recipe.pull_temp_c ?? null;
                      const nextFinal = finalTempC != null ? Math.round(finalTempC * 10) / 10 : recipe.desired_cook_temp_c ?? null;
                      const updated = await api.updateRecipe(recipe.id, {
                        ...recipe,
                        pull_temp_c: nextPull,
                        desired_cook_temp_c: nextFinal,
                      });
                      setRecipe(updated);
                      showToast('Recipe temperatures updated.', { kind: 'success' });
                    }
                  : undefined
              }
            />
          </React.Suspense>
        </div>
      )}

      {/* Main Recipe Content: Ingredients & Directions Grid */}
      <div className="recipe-grid">
        {/* Ingredients Column */}
        <div id="ingredients-tab" className={`card tab-content ${mobileTab === 'ingredients' ? 'active' : ''}`} style={{ padding: '1.75rem', height: 'fit-content' }}>
          <h2 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '1.25rem', borderBottom: '1px solid var(--border)', paddingBottom: '0.5rem' }}>
            Ingredients
          </h2>
          <ul id="ingredients-list" style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {recipe.ingredients.map((ing, idx) => {
              if (isIngredientHeader(ing)) {
                return (
                  <li
                    key={idx}
                    className="ingredient-section-header"
                    style={{
                      fontSize: '1.05rem',
                      fontWeight: 700,
                      color: 'var(--accent)',
                      marginTop: idx === 0 ? 0 : '1rem',
                      marginBottom: '0.25rem',
                      borderBottom: '1px solid var(--border)',
                      paddingBottom: '0.25rem',
                    }}
                  >
                    {formatIngredientHeader(ing)}
                  </li>
                );
              }
              const isChecked = checkedIngredients.has(idx);
              return (
                <li
                  key={idx}
                  className="ingredient-item"
                  onClick={() => toggleCheckedIngredient(idx)}
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: '0.5rem',
                    padding: '0.4rem 0',
                    borderBottom: '1px solid rgba(148, 163, 184, 0.08)',
                    fontSize: '0.95rem',
                    cursor: 'pointer',
                    opacity: isChecked ? 0.5 : 1,
                    textDecoration: isChecked ? 'line-through' : 'none',
                  }}
                >
                  <span style={{ color: isChecked ? 'var(--success)' : 'var(--accent)', fontWeight: 600 }}>
                    {isChecked ? '✓' : '•'}
                  </span>
                  <span>{formatTextWithSpans(ing)}</span>
                </li>
              );
            })}
          </ul>
        </div>

        {/* Directions / Instructions Column */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          <div id="directions-tab" className={`card tab-content ${mobileTab === 'directions' ? 'active' : ''}`} style={{ padding: '1.75rem' }}>
            <div id="recipe-instructions">
              <h2 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '1.25rem', borderBottom: '1px solid var(--border)', paddingBottom: '0.5rem' }}>
                Directions
              </h2>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                {recipe.steps && recipe.steps.length > 0 ? (
                  recipe.steps.map((step, idx) => {
                    const prevSection = idx > 0 ? recipe.steps[idx - 1].section : undefined;
                    const showSectionHeader = Boolean(step.section && step.section !== prevSection);
                    return (
                      <React.Fragment key={`${step.section || 'default'}-${step.step_number}-${idx}`}>
                        {showSectionHeader && (
                          <h3
                            className="direction-section-header"
                            style={{
                              fontSize: '1.1rem',
                              fontWeight: 700,
                              color: 'var(--accent)',
                              marginTop: idx === 0 ? 0 : '0.75rem',
                              marginBottom: '-0.25rem',
                              borderBottom: '1px solid var(--border)',
                              paddingBottom: '0.35rem',
                            }}
                          >
                            {step.section}
                          </h3>
                        )}
                        <div className="direction-step-item" style={{ display: 'flex', gap: '1rem', alignItems: 'flex-start' }}>
                          <div
                            className="direction-step-number"
                            style={{
                              width: 28,
                              height: 28,
                              borderRadius: '999px',
                              background: 'var(--bg-card-hover)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              fontWeight: 700,
                              fontSize: '0.85rem',
                              color: 'var(--accent)',
                              flexShrink: 0,
                            }}
                          >
                            {step.step_number}
                          </div>
                          <div style={{ flex: 1 }}>
                            <p style={{ fontSize: '1.05rem', lineHeight: 1.6, color: 'var(--text-primary)', margin: 0 }}>
                              {formatTextWithSpans(step.instruction)}
                            </p>
                            {(() => {
                              const timers = extractStepTimers(step.instruction);
                              if (timers.length === 0) return null;
                              return (
                                <div className="no-print" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.45rem' }}>
                                  {timers.map((t, ti) => (
                                    <button
                                      key={ti}
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      onClick={() => onStartTimer(`${recipe.title}: ${t.label}`, t.minutes)}
                                      style={{
                                        padding: '0.18rem 0.5rem',
                                        fontSize: '0.75rem',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '0.28rem',
                                      }}
                                    >
                                      <Clock size={12} />
                                      <span>Timer: {t.label}</span>
                                    </button>
                                  ))}
                                </div>
                              );
                            })()}
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })
                ) : (
                  <div style={{ lineHeight: 1.7, fontSize: '1.05rem' }}>
                    {formatTextWithSpans(recipe.markdown)}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Desktop Notes Card (Hidden on mobile via CSS) */}
          {auth.user && (
            <div id="desktop-notes-card" className="card hide-mobile" style={{ padding: '1.75rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem' }}>
                <h3 style={{ fontSize: '1.1rem', fontWeight: 700 }}>Personal Recipe Notes</h3>
                <button
                  onClick={handleSaveNotes}
                  disabled={savingNotes}
                  className="btn btn-secondary btn-sm save-notes-btn"
                  style={{
                    backgroundColor: notesSaved ? '#10b981' : undefined,
                    color: notesSaved ? '#fff' : undefined,
                  }}
                >
                  <Save size={14} />
                  <span>{notesSaved ? 'Saved!' : savingNotes ? 'Saving...' : 'Save Notes'}</span>
                </button>
              </div>
              <textarea
                className="textarea recipe-notes-textarea"
                rows={4}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Write your private baking notes, oven temperatures, adjustments..."
              />
            </div>
          )}
        </div>
      </div>

      {/* Mobile Notes Tab Panel (Shown on mobile when active) */}
      {auth.user && (
        <div id="notes-tab" className={`card show-mobile-only ${mobileTab === 'notes' ? 'active' : ''}`} style={{ padding: '1.5rem', display: mobileTab === 'notes' ? 'block' : 'none' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem' }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 700 }}>Personal Recipe Notes</h3>
            <button
              onClick={handleSaveNotes}
              disabled={savingNotes}
              className="btn btn-secondary btn-sm save-notes-btn"
              style={{
                backgroundColor: notesSaved ? '#10b981' : undefined,
                color: notesSaved ? '#fff' : undefined,
              }}
            >
              <Save size={14} />
              <span>{notesSaved ? 'Saved!' : savingNotes ? 'Saving...' : 'Save Notes'}</span>
            </button>
          </div>
          <textarea
            className="textarea recipe-notes-textarea"
            rows={4}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Write your private baking notes, oven temperatures, adjustments..."
          />
        </div>
      )}

      {/* Recipe Video Container (at the bottom of the page) */}
      {youtubeId && (
        <div
          id="video-tab"
          className={`card tab-content ${mobileTab === 'video' ? 'active' : ''}`}
          style={{ padding: '1.5rem' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
              <div
                style={{
                  background: 'rgba(239, 68, 68, 0.15)',
                  color: '#ef4444',
                  padding: '0.4rem',
                  borderRadius: 'var(--radius-md)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Video size={20} />
              </div>
              <h2 style={{ fontSize: '1.25rem', fontWeight: 700 }}>Recipe Video</h2>
            </div>
            {(() => {
              const candidateVideoUrl =
                recipe.video_url ||
                (recipe.source_url && (recipe.source_url.includes('youtube') || recipe.source_url.includes('youtu.be'))
                  ? recipe.source_url
                  : youtubeId
                    ? `https://www.youtube.com/watch?v=${youtubeId}`
                    : null);
              const safeVideoUrl = sanitizeExternalUrl(candidateVideoUrl);
              if (!safeVideoUrl) return null;
              return (
                <a
                  href={safeVideoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-secondary btn-sm"
                  style={{ fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                >
                  <ExternalLink size={14} />
                  <span>Open in YouTube</span>
                </a>
              );
            })()}
          </div>
          <div
            style={{
              position: 'relative',
              paddingBottom: '56.25%',
              height: 0,
              overflow: 'hidden',
              borderRadius: 'var(--radius-lg)',
              background: '#000',
              boxShadow: 'var(--shadow-md)',
            }}
          >
            <iframe
              id="recipe-video-iframe"
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: '100%',
                border: 0,
              }}
              src={`https://www.youtube-nocookie.com/embed/${youtubeId}`}
              title={recipe.title ? `${recipe.title} Video` : 'YouTube video player'}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
            />
          </div>
        </div>
      )}

      {/* Active Share Links Manager (#2) */}
      {canModify && shares.length > 0 && (
        <div className="card no-print" style={{ padding: '1rem 1.25rem', marginBottom: '1.25rem' }}>
          <div style={{ fontSize: '0.88rem', fontWeight: 600, marginBottom: '0.5rem' }}>
            Active Share Links ({shares.length})
          </div>
          <div style={{ display: 'grid', gap: '0.35rem' }}>
            {shares.map((s: any) => (
              <div
                key={s.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: '0.82rem',
                  padding: '0.35rem 0.6rem',
                  background: 'var(--bg-input)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <span style={{ color: 'var(--text-secondary)' }}>
                  Created {new Date(s.created_at * 1000).toLocaleDateString()}
                  {s.expires_at ? ` · Expires ${new Date(s.expires_at * 1000).toLocaleDateString()}` : ' · No expiry'}
                </span>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem' }}
                  onClick={async () => {
                    await api.deleteRecipeShare(recipe.id, s.id);
                    setShares((prev) => prev.filter((x) => x.id !== s.id));
                  }}
                >
                  Revoke
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Cooking History & Personal Ratings (#4) */}
      {auth.user && (
        <div className="card no-print" style={{ padding: '1.25rem 1.5rem', marginBottom: '1.5rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
            <h3 style={{ margin: 0, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <Star size={18} color="#f59e0b" />
              <span>Made It / Cook Log ({cookLog.length})</span>
            </h3>
            <button
              type="button"
              id="recipe-live-probe-btn"
              className={`btn btn-sm ${showLiveProbe ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setShowLiveProbe((v) => !v)}
            >
              <Flame size={14} /> {showLiveProbe ? 'Hide Live Probe' : 'Live Probe'}
            </button>
          </div>
          {showLiveProbe && (
            <LiveProbePanel
              recipeId={recipe.id}
              selectedRecipe={recipe}
              tempUnit={
                typeof localStorage !== 'undefined' && localStorage.getItem('temp_unit') === 'f'
                  ? 'f'
                  : 'c'
              }
              onSaved={() => {
                api
                  .getCookLog(recipe.id)
                  .then((res) => setCookLog(res.entries || []))
                  .catch(() => {});
              }}
            />
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const cookUnit: 'c' | 'f' =
                typeof localStorage !== 'undefined' && localStorage.getItem('temp_unit') === 'f' ? 'f' : 'c';
              const parsedCookTemp = parseCookTempToC(cookTemp, cookUnit);
              if (parsedCookTemp.error) {
                showToast(parsedCookTemp.error, { kind: 'error' });
                return;
              }
              const parsedDur = parseDurationMinutesToSec(cookDurationMin);
              if (parsedDur.error) {
                showToast(parsedDur.error, { kind: 'error' });
                return;
              }
              setSavingCookLog(true);
              try {
                let meta: {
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
                } = {
                  cook_source: cookSource.trim() || null,
                  cook_temp_c: parsedCookTemp.value,
                  cook_duration_sec: parsedDur.value,
                  outcome: cookOutcome.trim() || null,
                  cut_weight: cookCutWeight.trim() || null,
                  fuel_setup: cookFuelSetup.trim() || null,
                };
                if (cookPhotoFile) {
                  meta.cook_photo = await api.uploadFile(cookPhotoFile);
                }
                if (cookCsvFile) {
                  const csvText = await cookCsvFile.text();
                  const { extractCombustionMetricsFromCsv } = await import('./CombustionChart');
                  const metrics = extractCombustionMetricsFromCsv(csvText);
                  const uploadedUrl = await api.uploadFile(cookCsvFile);
                  meta = {
                    ...meta,
                    combustion_csv: uploadedUrl,
                    ...(metrics || {}),
                  };
                }
                const entry = await api.addCookLog(recipe.id, cookRating, cookNote, meta);
                setCookLog((prev) => [entry, ...prev]);
                setCookNote('');
                setCookSource('');
                setCookTemp('');
                setCookDurationMin('');
                setCookOutcome('');
                setCookCutWeight('');
                setCookFuelSetup('');
                setCookPhotoFile(null);
                setCookCsvFile(null);
              } finally {
                setSavingCookLog(false);
              }
            }}
            style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', marginBottom: cookLog.length > 0 ? '1rem' : 0 }}
          >
            <div
              role="radiogroup"
              aria-label="Rating"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.2rem',
                padding: '0.3rem 0.55rem',
                background: 'var(--bg-input)',
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius-md)',
                flexShrink: 0,
              }}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={cookRating === n}
                  aria-label={`${n} ${n === 1 ? 'star' : 'stars'}`}
                  title={`${n}/5`}
                  onClick={() => setCookRating(n)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    padding: '0.15rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    color: n <= cookRating ? '#f59e0b' : 'var(--text-muted)',
                  }}
                >
                  <Star
                    size={18}
                    fill={n <= cookRating ? '#f59e0b' : 'none'}
                  />
                </button>
              ))}
              <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginLeft: '0.25rem', minWidth: '1.8rem' }}>
                {cookRating}/5
              </span>
            </div>
            <input
              className="input"
              placeholder="Quick note (e.g. needed more garlic)..."
              value={cookNote}
              onChange={(e) => setCookNote(e.target.value)}
              style={{ flex: 1, minWidth: '180px' }}
            />
            <select
              className="input"
              aria-label="Cook source"
              value={cookSource}
              onChange={(e) => setCookSource(e.target.value)}
              style={{ minWidth: '145px', maxWidth: '190px' }}
            >
              <option value="">Method (optional)</option>
              {COOK_SOURCE_GROUPS.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.options.map((opt) => (
                    <option key={opt} value={opt}>{opt}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <input
              type="number"
              step="1"
              className="input"
              aria-label="Cook temperature"
              placeholder={
                typeof localStorage !== 'undefined' && localStorage.getItem('temp_unit') === 'f'
                  ? 'Set °F'
                  : 'Set °C'
              }
              value={cookTemp}
              onChange={(e) => setCookTemp(e.target.value)}
              style={{ width: '92px' }}
            />
            <input
              type="number"
              step="1"
              min="1"
              className="input"
              aria-label="Cook duration minutes"
              placeholder="Time (m)"
              value={cookDurationMin}
              onChange={(e) => setCookDurationMin(e.target.value)}
              style={{ width: '92px' }}
            />
            <select
              className="input"
              aria-label="Outcome"
              value={cookOutcome}
              onChange={(e) => setCookOutcome(e.target.value)}
              style={{ minWidth: '130px', maxWidth: '165px' }}
            >
              <option value="">Outcome…</option>
              {COOK_OUTCOMES.map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
            <input
              className="input"
              aria-label="Cut weight or thickness"
              placeholder="Weight / thickness"
              value={cookCutWeight}
              onChange={(e) => setCookCutWeight(e.target.value)}
              style={{ width: '145px' }}
            />
            <input
              className="input"
              aria-label="Fuel or smoke setup"
              placeholder={isLiveFireCookSource(cookSource) ? 'Wood / fuel (e.g. Oak)' : 'Fuel / smoke'}
              value={cookFuelSetup}
              onChange={(e) => setCookFuelSetup(e.target.value)}
              style={{ width: '150px' }}
            />
            <label
              className="btn btn-secondary btn-sm"
              style={{ cursor: 'pointer', fontSize: '0.78rem' }}
              title="Attach a cook photo"
            >
              <span>{cookPhotoFile ? cookPhotoFile.name : 'Add Photo'}</span>
              <input
                type="file"
                accept="image/*"
                aria-label="Cook photo"
                style={{ display: 'none' }}
                onChange={(e) => setCookPhotoFile(e.target.files?.[0] || null)}
              />
            </label>
            <label
              className="btn btn-secondary btn-sm"
              style={{ cursor: 'pointer', fontSize: '0.78rem' }}
              title="Attach a Combustion CSV to save curve and auto-extract cook metrics"
            >
              <span>{cookCsvFile ? cookCsvFile.name : 'Attach CSV'}</span>
              <input
                type="file"
                accept=".csv,text/csv"
                style={{ display: 'none' }}
                onChange={(e) => setCookCsvFile(e.target.files?.[0] || null)}
              />
            </label>
            <button type="submit" className="btn btn-primary btn-sm" disabled={savingCookLog}>
              {savingCookLog ? 'Saving...' : 'Log Cook'}
            </button>
          </form>
          {cookLog.length > 0 && (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.45rem' }}>
              {cookLog.map((entry: any) => (
                <li
                  key={entry.id}
                  style={{
                    display: 'grid',
                    gap: '0.5rem',
                    fontSize: '0.86rem',
                    padding: '0.5rem 0.65rem',
                    background: 'var(--bg-input)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                    <div>
                      <span style={{ color: '#f59e0b', fontWeight: 600 }}>
                        {entry.rating ? '★'.repeat(entry.rating) : 'Made'}
                      </span>{' '}
                      <span style={{ color: 'var(--text-muted)' }}>
                        {new Date(entry.made_at * 1000).toLocaleDateString()}
                      </span>
                      {entry.note && <span> — {entry.note}</span>}
                      {(entry.outcome || entry.cook_source || entry.cook_temp_c != null || entry.cut_weight || entry.fuel_setup || entry.cook_duration_sec != null || entry.pull_temp_c != null || entry.peak_temp_c != null || entry.combustion_csv) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem', marginTop: '0.25rem', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                          {entry.outcome && (() => {
                            const ost = getOutcomeStyle(entry.outcome);
                            return (
                              <span
                                className="badge"
                                style={{
                                  background: ost.bg,
                                  border: `1px solid ${ost.border}`,
                                  color: ost.color,
                                  fontWeight: 700,
                                }}
                              >
                                {entry.outcome}
                              </span>
                            );
                          })()}
                          {(entry.cook_source || entry.cook_temp_c != null) && (() => {
                            const cookUnit: 'c' | 'f' =
                              typeof localStorage !== 'undefined' && localStorage.getItem('temp_unit') === 'f' ? 'f' : 'c';
                            const style = getCookSourceStyle(entry.cook_source);
                            const tempStr = formatCookTemp(entry.cook_temp_c, cookUnit);
                            const label = [entry.cook_source, tempStr].filter(Boolean).join(' · ');
                            return (
                              <span
                                className="badge"
                                style={{
                                  background: style.bg,
                                  border: `1px solid ${style.border}`,
                                  color: style.color,
                                  fontWeight: 600,
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                {label}
                              </span>
                            );
                          })()}
                          {entry.cut_weight && <span className="badge">{entry.cut_weight}</span>}
                          {entry.fuel_setup && (
                            <span
                              className="badge"
                              style={{
                                background: 'rgba(217, 119, 6, 0.12)',
                                border: '1px solid rgba(217, 119, 6, 0.3)',
                                color: '#f59e0b',
                              }}
                            >
                              {entry.fuel_setup}
                            </span>
                          )}
                          {entry.cook_duration_sec != null && (
                            <span className="badge">Cook {formatDurationCompact(entry.cook_duration_sec)}</span>
                          )}
                          {entry.pull_temp_c != null && entry.peak_temp_c != null ? (
                            <span className="badge">
                              Rest Start {entry.pull_temp_c.toFixed(1)}°C → Peak {entry.peak_temp_c.toFixed(1)}°C
                              {entry.carryover_c != null ? ` (+${entry.carryover_c.toFixed(1)}°C)` : ''}
                            </span>
                          ) : entry.pull_temp_c != null ? (
                            <span className="badge">Rest Start {entry.pull_temp_c.toFixed(1)}°C</span>
                          ) : null}
                          {entry.combustion_csv && (
                            <>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{ padding: '0.1rem 0.45rem', fontSize: '0.72rem' }}
                                onClick={() =>
                                  setExpandedCookChartId((prev) => (prev === entry.id ? null : entry.id))
                                }
                              >
                                {expandedCookChartId === entry.id ? 'Hide Chart' : 'Show Chart'}
                              </button>
                              {(() => {
                                const safeCsvUrl = resolveUploadUrl(entry.combustion_csv);
                                if (!safeCsvUrl) return null;
                                return (
                                  <a
                                    href={safeCsvUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ color: 'var(--accent)', fontSize: '0.75rem' }}
                                  >
                                    CSV
                                  </a>
                                );
                              })()}
                            </>
                          )}
                        </div>
                      )}
                      {entry.cook_photo && (() => {
                        const photoSrc = resolveUploadUrl(entry.cook_photo);
                        if (!photoSrc) return null;
                        return (
                          <div style={{ marginTop: '0.35rem' }}>
                            <a href={photoSrc} target="_blank" rel="noopener noreferrer" aria-label="View cook photo">
                              <img
                                src={photoSrc}
                                alt="Cook photo"
                                loading="lazy"
                                style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', border: '1px solid var(--border)' }}
                              />
                            </a>
                          </div>
                        );
                      })()}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', flexShrink: 0 }}>
                      {canModify && (entry.pull_temp_c != null || entry.peak_temp_c != null) && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          title="Save this cook's rest start & peak/final temps to this recipe"
                          style={{ fontSize: '0.72rem', padding: '0.15rem 0.4rem', display: 'inline-flex', alignItems: 'center', gap: 3 }}
                          onClick={async () => {
                            try {
                              const nextPull =
                                entry.pull_temp_c != null && Number.isFinite(entry.pull_temp_c)
                                  ? Math.round(entry.pull_temp_c * 10) / 10
                                  : recipe.pull_temp_c ?? null;
                              const nextFinal =
                                entry.peak_temp_c != null && Number.isFinite(entry.peak_temp_c)
                                  ? Math.round(entry.peak_temp_c * 10) / 10
                                  : recipe.desired_cook_temp_c ?? null;
                              const updated = await api.updateRecipe(recipe.id, {
                                ...recipe,
                                pull_temp_c: nextPull,
                                desired_cook_temp_c: nextFinal,
                              });
                              setRecipe(updated);
                              showToast('Updated recipe rest start & final temps.', { kind: 'success' });
                            } catch (err: any) {
                              showToast(err?.message || 'Failed to update recipe temps', { kind: 'error' });
                            }
                          }}
                        >
                          <Thermometer size={12} /> Set Recipe Temps
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ padding: '0.2rem', color: 'var(--text-muted)' }}
                        onClick={async () => {
                          await api.deleteCookLog(recipe.id, entry.id);
                          setCookLog((prev) => prev.filter((x) => x.id !== entry.id));
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  {entry.combustion_csv && expandedCookChartId === entry.id && (
                    <div style={{ paddingTop: '0.35rem', borderTop: '1px solid var(--border)' }}>
                      <React.Suspense
                        fallback={
                          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '0.5rem 0' }}>
                            Loading chart…
                          </div>
                        }
                      >
                        <CombustionChart
                          csvUrl={entry.combustion_csv}
                          tempUnit={
                            typeof localStorage !== 'undefined' && localStorage.getItem('temp_unit') === 'f'
                              ? 'f'
                              : 'c'
                          }
                          recipeTitle={recipe.title}
                          pullTempC={entry.pull_temp_c ?? null}
                        />
                      </React.Suspense>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Fullscreen Cook Mode Modal */}
      {cookModeOpen && (
        <CookModeModal
          recipe={recipe}
          scale={scale}
          onClose={() => setCookModeOpen(false)}
          onStartTimer={onStartTimer}
        />
      )}
    </div>
  );
};
