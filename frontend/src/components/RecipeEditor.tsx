import React, { useState, useEffect } from 'react';
import { Upload, Save, ArrowLeft, Wand2, Bold, Italic, Heading, Link, ListOrdered } from 'lucide-react';
import type { NutritionInfo, Recipe, RecipeInput } from '../types';
import { api } from '../api';
import {
  buildOfflineRecipe,
  enqueueSyncAction,
  isNetworkError,
  upsertCachedRecipe,
} from '../utils/offlineSync';

interface RecipeEditorProps {
  initialRecipe?: Recipe | null;
  defaultIsPublic?: boolean;
  defaultTemp?: 'original' | 'c' | 'f';
  onSave: (recipe: Recipe) => void;
  onCancel: () => void;
  onOpenImport: () => void;
}

function formatEditorTempFromC(c: number | null | undefined, unit: 'c' | 'f'): string {
  if (c == null || !Number.isFinite(c)) return '';
  const val = unit === 'f' ? (c * 9) / 5 + 32 : c;
  const rounded = Math.round(val * 10) / 10;
  return String(rounded);
}

export const RecipeEditor: React.FC<RecipeEditorProps> = ({
  initialRecipe,
  defaultIsPublic = true,
  defaultTemp = 'original',
  onSave,
  onCancel,
  onOpenImport,
}) => {
  const isEditing = Boolean(initialRecipe?.id);
  const resolveInitialTempUnit = (): 'c' | 'f' => {
    if (defaultTemp === 'f') return 'f';
    if (defaultTemp === 'c') return 'c';
    return typeof localStorage !== 'undefined' && localStorage.getItem('temp_unit') === 'f'
      ? 'f'
      : 'c';
  };
  const [tempUnit, setTempUnit] = useState<'c' | 'f'>(resolveInitialTempUnit);
  const [title, setTitle] = useState(initialRecipe?.title || '');
  const [description, setDescription] = useState(initialRecipe?.description || '');
  const [servings, setServings] = useState<number | ''>(initialRecipe?.servings || '');
  const [prepTime, setPrepTime] = useState(initialRecipe?.prep_time || '');
  const [cookTime, setCookTime] = useState(initialRecipe?.cook_time || '');
  const [desiredCookTemp, setDesiredCookTemp] = useState(() =>
    formatEditorTempFromC(initialRecipe?.desired_cook_temp_c, resolveInitialTempUnit())
  );
  const [pullTemp, setPullTemp] = useState(() =>
    formatEditorTempFromC(initialRecipe?.pull_temp_c, resolveInitialTempUnit())
  );
  const [tags, setTags] = useState(initialRecipe?.tags?.join(', ') || '');
  const [sourceUrl, setSourceUrl] = useState(initialRecipe?.source_url || '');
  const [videoUrl, setVideoUrl] = useState(initialRecipe?.video_url || '');
  const [imageUrl, setImageUrl] = useState(initialRecipe?.image || '');
  const [combustionUrl, setCombustionUrl] = useState(initialRecipe?.combustion_csv || '');
  const [isPublic, setIsPublic] = useState(initialRecipe?.is_public ?? defaultIsPublic);
  const [nutrition, setNutrition] = useState<NutritionInfo | null>(initialRecipe?.nutrition ?? null);
  const [estimatingNutrition, setEstimatingNutrition] = useState(false);
  const [householdName, setHouseholdName] = useState<string | null>(null);
  const [shareWithHousehold, setShareWithHousehold] = useState(false);

  useEffect(() => {
    api.getHousehold().then((res) => setHouseholdName(res.household?.name || null)).catch(() => {});
  }, []);

  const [ingredientsText, setIngredientsText] = useState(
    initialRecipe?.ingredients?.join('\n') || ''
  );
  const [markdown, setMarkdown] = useState(initialRecipe?.markdown || '');

  useEffect(() => {
    setTitle(initialRecipe?.title || '');
    setDescription(initialRecipe?.description || '');
    setServings(initialRecipe?.servings || '');
    setPrepTime(initialRecipe?.prep_time || '');
    setCookTime(initialRecipe?.cook_time || '');
    setDesiredCookTemp(formatEditorTempFromC(initialRecipe?.desired_cook_temp_c, tempUnit));
    setPullTemp(formatEditorTempFromC(initialRecipe?.pull_temp_c, tempUnit));
    setTags(initialRecipe?.tags?.join(', ') || '');
    setSourceUrl(initialRecipe?.source_url || '');
    setVideoUrl(initialRecipe?.video_url || '');
    setImageUrl(initialRecipe?.image || '');
    setCombustionUrl(initialRecipe?.combustion_csv || '');
    setIsPublic(initialRecipe?.is_public ?? defaultIsPublic);
    setNutrition(initialRecipe?.nutrition ?? null);
    setIngredientsText(initialRecipe?.ingredients?.join('\n') || '');
    setMarkdown(initialRecipe?.markdown || '');
  }, [initialRecipe, defaultIsPublic]);

  const handleTempUnitSwitch = (nextUnit: 'c' | 'f') => {
    if (nextUnit === tempUnit) return;
    const convert = (raw: string): string => {
      const trimmed = raw.trim();
      if (!trimmed) return '';
      const num = parseFloat(trimmed);
      if (!Number.isFinite(num)) return raw;
      const converted = nextUnit === 'f' ? (num * 9) / 5 + 32 : ((num - 32) * 5) / 9;
      return String(Math.round(converted * 10) / 10);
    };
    setDesiredCookTemp((prev) => convert(prev));
    setPullTemp((prev) => convert(prev));
    setTempUnit(nextUnit);
  };

  const [saving, setSaving] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadingCsv, setUploadingCsv] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // #8 Unsaved changes guard
  const isDirty =
    title !== (initialRecipe?.title || '') ||
    description !== (initialRecipe?.description || '') ||
    ingredientsText !== (initialRecipe?.ingredients?.join('\n') || '') ||
    markdown !== (initialRecipe?.markdown || '') ||
    tags !== (initialRecipe?.tags?.join(', ') || '') ||
    desiredCookTemp !== formatEditorTempFromC(initialRecipe?.desired_cook_temp_c, tempUnit) ||
    pullTemp !== formatEditorTempFromC(initialRecipe?.pull_temp_c, tempUnit);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty && !saving) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty, saving]);

  const handleSafeCancel = () => {
    if (isDirty && !saving && !window.confirm('You have unsaved changes. Discard them?')) {
      return;
    }
    onCancel();
  };

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingImage(true);
    try {
      const path = await api.uploadFile(file);
      setImageUrl(path);
    } catch (err: any) {
      setError(err.message || 'Image upload failed');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleCsvFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingCsv(true);
    try {
      const path = await api.uploadFile(file);
      setCombustionUrl(path);
    } catch (err: any) {
      setError(err.message || 'Combustion CSV upload failed');
    } finally {
      setUploadingCsv(false);
    }
  };

  const handleInsertMarkdown = (prefix: string, suffix: string, defaultText: string) => {
    const ta = document.getElementById('markdown') as HTMLTextAreaElement | null;
    if (!ta) return;
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    const val = ta.value;
    const selected = val.substring(start, end) || defaultText;
    const replacement = prefix + selected + suffix;
    const newVal = val.substring(0, start) + replacement + val.substring(end);
    setMarkdown(newVal);
    ta.value = newVal;
    setTimeout(() => {
      ta.focus();
      ta.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
    }, 0);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Recipe title is required');
      return;
    }

    setSaving(true);
    setError(null);

    const titleEl = document.getElementById('title') as HTMLInputElement | null;
    const finalTitle = titleEl ? titleEl.value.trim() : title.trim();

    const tagsEl = document.getElementById('tags') as HTMLInputElement | null;
    const finalTags = tagsEl ? tagsEl.value : tags;

    const ingredientsEl = document.getElementById('ingredients') as HTMLTextAreaElement | null;
    const finalIngredientsText = ingredientsEl ? ingredientsEl.value : ingredientsText;

    const markdownEl = document.getElementById('markdown') as HTMLTextAreaElement | null;
    let finalMarkdown = markdownEl ? markdownEl.value.trim() : markdown.trim();
    // Normalize stage headings and step line breaks so CommonMark & parsers handle stages and numbered steps cleanly
    finalMarkdown = finalMarkdown.replace(/([^\n])\r?\n([ \t]*#{1,6}[ \t]+)/g, '$1\n\n$2');
    finalMarkdown = finalMarkdown.replace(/(^|\n)([ \t]*#{1,6}[ \t]+[^\r\n]+)\r?\n(?!\r?\n)/g, '$1$2\n\n');
    finalMarkdown = finalMarkdown.replace(/([^\n])\r?\n(\s*(?:Step\s+)?\d+[\.:\)])/g, '$1\n\n$2');

    const parsedTags = finalTags
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    const parsedIngredients = finalIngredientsText
      .split('\n')
      .map((i) => i.trim())
      .filter((i) => i.length > 0);

    let finalCombustionUrl = combustionUrl.trim();
    const csvFileInput = document.getElementById('combustion_csv_upload') as HTMLInputElement | null;
    if (csvFileInput?.files && csvFileInput.files.length > 0 && !finalCombustionUrl) {
      try {
        finalCombustionUrl = await api.uploadFile(csvFileInput.files[0]);
      } catch (err) {
        console.error('Failed to upload combustion CSV during save:', err);
      }
    }

    let finalImageUrl = imageUrl.trim();
    const imageFileInput = document.getElementById('cover_image') as HTMLInputElement | null;
    if (imageFileInput?.files && imageFileInput.files.length > 0 && !finalImageUrl) {
      try {
        finalImageUrl = await api.uploadFile(imageFileInput.files[0]);
      } catch (err) {
        console.error('Failed to upload image during save:', err);
      }
    }

    const parseOptionalTempC = (raw: string, label: string): { ok: true; value: number | null } | { ok: false; error: string } => {
      const trimmed = raw.trim();
      if (!trimmed) return { ok: true, value: null };
      const num = parseFloat(trimmed);
      if (!Number.isFinite(num)) {
        return { ok: false, error: `${label} must be a valid number.` };
      }
      const c = tempUnit === 'f' ? ((num - 32) * 5) / 9 : num;
      const roundedC = Math.round(c * 10) / 10;
      if (roundedC < 0 || roundedC > 300) {
        return { ok: false, error: `${label} must be between 0°C and 300°C.` };
      }
      return { ok: true, value: roundedC };
    };

    const parsedDesiredCookTemp = parseOptionalTempC(desiredCookTemp, 'Desired Cook Temp');
    if (!parsedDesiredCookTemp.ok) {
      setError(parsedDesiredCookTemp.error);
      setSaving(false);
      return;
    }
    const parsedPullTemp = parseOptionalTempC(pullTemp, 'Rest Start Temp');
    if (!parsedPullTemp.ok) {
      setError(parsedPullTemp.error);
      setSaving(false);
      return;
    }

    const input: RecipeInput = {
      title: finalTitle,
      description: description.trim() || null,
      servings: typeof servings === 'number' ? servings : null,
      prep_time: prepTime.trim() || null,
      cook_time: cookTime.trim() || null,
      desired_cook_temp_c: parsedDesiredCookTemp.value,
      pull_temp_c: parsedPullTemp.value,
      tags: parsedTags,
      source_url: sourceUrl.trim() || null,
      video_url: videoUrl.trim() || null,
      image: finalImageUrl || null,
      combustion_csv: finalCombustionUrl || null,
      ingredients: parsedIngredients,
      markdown: finalMarkdown,
      is_public: isPublic,
      nutrition,
    };

    try {
      let savedRecipe: Recipe;
      const editId = initialRecipe?.id?.trim();
      if (isEditing && editId) {
        try {
          savedRecipe = await api.updateRecipe(editId, input);
        } catch (updateErr: any) {
          if (updateErr?.message?.toLowerCase().includes('not found')) {
            savedRecipe = await api.createRecipe(input);
          } else {
            throw updateErr;
          }
        }
      } else {
        savedRecipe = await api.createRecipe(input);
      }
      if (shareWithHousehold && householdName) {
        try {
          await api.shareRecipeWithUser(savedRecipe.id, { share_with_household: true });
        } catch (shareErr) {
          console.error('Failed to share with household:', shareErr);
        }
      }
      upsertCachedRecipe(savedRecipe);
      onSave(savedRecipe);
    } catch (err: any) {
      if (isNetworkError(err)) {
        const editId = initialRecipe?.id?.trim();
        if (isEditing && editId) {
          const optimistic: Recipe = {
            ...(initialRecipe as Recipe),
            ...input,
            id: editId,
            description: input.description ?? null,
            image: input.image ?? null,
            source_url: input.source_url ?? null,
            servings: input.servings ?? null,
            prep_time: input.prep_time ?? null,
            cook_time: input.cook_time ?? null,
            desired_cook_temp_c: input.desired_cook_temp_c ?? null,
            pull_temp_c: input.pull_temp_c ?? null,
            combustion_csv: input.combustion_csv ?? null,
            video_url: input.video_url ?? null,
            is_public: Boolean(input.is_public),
          };
          enqueueSyncAction({ type: 'recipe_update', recipeId: editId, input });
          upsertCachedRecipe(optimistic);
          onSave(optimistic);
          return;
        }
        const tempId = `offline-${Date.now()}`;
        const optimistic = buildOfflineRecipe(tempId, input);
        enqueueSyncAction({ type: 'recipe_create', tempId, input });
        upsertCachedRecipe(optimistic);
        onSave(optimistic);
        return;
      }
      setError(err.message || 'Failed to save recipe');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ maxWidth: 900, margin: '0 auto', animation: 'fadeIn 0.2s ease-out' }}>
      {/* Header bar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.5rem' }}>
        <button type="button" onClick={handleSafeCancel} className="btn btn-secondary btn-sm">
          <ArrowLeft size={16} />
          <span>Cancel</span>
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          {!isEditing && (
            <button
              type="button"
              onClick={onOpenImport}
              className="btn btn-secondary btn-sm"
              style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', color: 'var(--accent)' }}
            >
              <Wand2 size={16} />
              <span>Import Recipe</span>
            </button>
          )}

          <button
            id="save-recipe-btn"
            onClick={handleSubmit}
            disabled={saving}
            className="btn btn-primary"
            style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}
          >
            <Save size={16} />
            <span>{saving ? 'Saving...' : 'Save Recipe'}</span>
          </button>
        </div>
      </div>

      <div className="card" style={{ padding: '2rem' }}>
        <h2 style={{ fontSize: '1.5rem', fontWeight: 800, marginBottom: '1.5rem', color: 'var(--text-primary)' }}>
          {isEditing ? 'Edit Recipe' : 'New Recipe'}
        </h2>

        {error && (
          <div style={{ padding: '0.75rem 1rem', background: 'rgba(239, 68, 68, 0.1)', color: 'var(--danger)', borderRadius: 'var(--radius-md)', marginBottom: '1.5rem' }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          {/* Title */}
          <div>
            <label style={{ display: 'block', fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.9rem' }}>
              Recipe Title *
            </label>
            <input
              id="title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Sourdough Country Loaf"
              className="input"
              style={{ fontSize: '1.1rem', fontWeight: 600 }}
            />
          </div>

          {/* Description */}
          <div>
            <label style={{ display: 'block', fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.9rem' }}>
              Description
            </label>
            <textarea
              id="description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="A brief overview or story of the dish..."
              rows={2}
              className="textarea"
            />
          </div>

          {/* Timings & Servings Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1rem' }}>
            <div>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                Servings
              </label>
              <input
                id="servings"
                type="number"
                min="1"
                value={servings}
                onChange={(e) => setServings(e.target.value ? parseInt(e.target.value, 10) : '')}
                placeholder="4"
                className="input"
              />
            </div>

            <div>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                Prep Time
              </label>
              <input
                id="prep_time"
                type="text"
                value={prepTime}
                onChange={(e) => setPrepTime(e.target.value)}
                placeholder="20 mins"
                className="input"
              />
            </div>

            <div>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                Cook Time
              </label>
              <input
                id="cook_time"
                type="text"
                value={cookTime}
                onChange={(e) => setCookTime(e.target.value)}
                placeholder="45 mins"
                className="input"
              />
            </div>
          </div>

          {/* Target Temperatures (optional) */}
          <div
            style={{
              padding: '0.85rem 1rem',
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border)',
              display: 'grid',
              gap: '0.65rem',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 600, fontSize: '0.85rem', color: 'var(--text-primary)' }}>
                Target Temperatures (optional)
              </span>
              <div style={{ display: 'inline-flex', borderRadius: 999, overflow: 'hidden', border: '1px solid var(--border)', background: 'var(--bg-input)', padding: 2 }}>
                {(['c', 'f'] as const).map((u) => (
                  <button
                    key={u}
                    id={`editor-temp-unit-${u}`}
                    type="button"
                    className={`btn btn-sm ${tempUnit === u ? 'btn-primary' : 'btn-ghost'}`}
                    style={{ borderRadius: 999, padding: '0.1rem 0.5rem', fontWeight: 700, fontSize: '0.72rem', minHeight: 24 }}
                    onClick={() => handleTempUnitSwitch(u)}
                  >
                    °{u.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
              <div>
                <label htmlFor="desired_cook_temp" style={{ display: 'block', fontWeight: 600, marginBottom: '0.3rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  Desired Cook Temp (°{tempUnit.toUpperCase()})
                </label>
                <input
                  id="desired_cook_temp"
                  type="number"
                  inputMode="decimal"
                  step="0.5"
                  value={desiredCookTemp}
                  onChange={(e) => setDesiredCookTemp(e.target.value)}
                  placeholder={tempUnit === 'f' ? '140' : '60'}
                  className="input"
                />
              </div>
              <div>
                <label htmlFor="pull_temp" style={{ display: 'block', fontWeight: 600, marginBottom: '0.3rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  Rest Start Temp (°{tempUnit.toUpperCase()})
                </label>
                <input
                  id="pull_temp"
                  type="number"
                  inputMode="decimal"
                  step="0.5"
                  value={pullTemp}
                  onChange={(e) => setPullTemp(e.target.value)}
                  placeholder={tempUnit === 'f' ? '124' : '51'}
                  className="input"
                />
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                  Auto-applied when selected on the Combustion Probe page
                </div>
              </div>
            </div>
          </div>

          {/* Tags */}
          <div>
            <label style={{ display: 'block', fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.85rem' }}>
              Tags (comma-separated)
            </label>
            <input
              id="tags"
              type="text"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="bread, baking, sourdough"
              className="input"
            />
          </div>

          {/* Media & Links */}
          <div className="form-grid-2">
            <div>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                Photo (URL or File Upload)
              </label>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  id="existing_image"
                  type="text"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  placeholder="https://... or upload"
                  className="input"
                />
                <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer', flexShrink: 0 }}>
                  <Upload size={16} />
                  <span>{uploadingImage ? '...' : 'Upload'}</span>
                  <input type="file" id="cover_image" accept="image/*" onChange={handleImageFileChange} style={{ display: 'none' }} />
                </label>
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                Combustion CSV (Thermometer Log)
              </label>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  id="combustion_csv"
                  type="text"
                  value={combustionUrl}
                  onChange={(e) => setCombustionUrl(e.target.value)}
                  placeholder="uploads/... or URL"
                  className="input"
                />
                <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer', flexShrink: 0 }}>
                  <Upload size={16} />
                  <span>{uploadingCsv ? '...' : 'Upload'}</span>
                  <input type="file" id="combustion_csv_upload" accept=".csv" onChange={handleCsvFileChange} style={{ display: 'none' }} />
                </label>
              </div>
            </div>
          </div>

          {/* Source and Video URLs */}
          <div className="form-grid-2">
            <div>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                Source URL
              </label>
              <input
                id="source_url"
                type="url"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://original-recipe.com"
                className="input"
              />
            </div>
            <div>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                Video / YouTube URL
              </label>
              <input
                id="video_url"
                type="url"
                value={videoUrl}
                onChange={(e) => setVideoUrl(e.target.value)}
                placeholder="https://youtube.com/watch?v=..."
                className="input"
              />
            </div>
          </div>

          {/* Ingredients Input */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <label style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                Ingredients (One per line; use ## for section headers)
              </label>
              <button
                type="button"
                id="estimate-nutrition-btn"
                className="btn btn-secondary btn-sm"
                disabled={estimatingNutrition}
                onClick={async () => {
                  const list = ingredientsText.split('\n').map((s) => s.trim()).filter(Boolean);
                  if (list.length === 0) {
                    setError('Add at least one ingredient before estimating nutrition.');
                    return;
                  }
                  setEstimatingNutrition(true);
                  setError(null);
                  try {
                    const est = await api.estimateNutrition({
                      title: title.trim() || 'Untitled Recipe',
                      servings: typeof servings === 'number' ? servings : null,
                      ingredients: list,
                    });
                    setNutrition(est);
                  } catch (err: any) {
                    setError(err.message || 'Failed to estimate nutrition');
                  } finally {
                    setEstimatingNutrition(false);
                  }
                }}
              >
                <Wand2 size={14} /> {estimatingNutrition ? 'Estimating...' : 'Estimate Nutrition'}
              </button>
            </div>
            {/* Nutritional Information Fields (per serving) */}
            <div
              id="recipe-nutrition-editor"
              style={{
                marginBottom: '0.65rem',
                padding: '0.65rem 0.75rem',
                borderRadius: '8px',
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border)',
                display: 'grid',
                gap: '0.5rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                  Nutrition (per serving, optional)
                </span>
                {nutrition && (
                  <button
                    type="button"
                    id="clear-nutrition-btn"
                    className="btn btn-ghost btn-sm"
                    style={{ padding: '0.1rem 0.4rem', fontSize: '0.75rem' }}
                    onClick={() => setNutrition(null)}
                  >
                    Clear
                  </button>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(105px, 1fr))', gap: '0.45rem' }}>
                {(
                  [
                    ['calories', 'Calories', 'kcal'],
                    ['protein_g', 'Protein', 'g'],
                    ['carbs_g', 'Carbs', 'g'],
                    ['fat_g', 'Fat', 'g'],
                    ['fiber_g', 'Fiber', 'g'],
                    ['sugar_g', 'Sugar', 'g'],
                    ['sodium_mg', 'Sodium', 'mg'],
                  ] as const
                ).map(([key, label, unit]) => (
                  <label key={key} style={{ display: 'grid', gap: '0.2rem', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    <span>
                      {label} ({unit})
                    </span>
                    <input
                      id={`nutrition-${key}`}
                      type="number"
                      min={0}
                      step="any"
                      className="input"
                      placeholder="—"
                      value={nutrition?.[key] ?? ''}
                      style={{ padding: '0.3rem 0.45rem', fontSize: '0.82rem' }}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        const parsed = raw === '' ? null : Number(raw);
                        if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) return;
                        setNutrition((prev) => {
                          const next: NutritionInfo = { ...(prev || {}), [key]: parsed, source: 'manual' };
                          const hasAny = ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sugar_g', 'sodium_mg'].some(
                            (k) => next[k as keyof NutritionInfo] != null
                          );
                          return hasAny ? next : null;
                        });
                      }}
                    />
                  </label>
                ))}
              </div>
            </div>
            <textarea
              id="ingredients"
              rows={8}
              value={ingredientsText}
              onChange={(e) => setIngredientsText(e.target.value)}
              placeholder="## Dough&#10;500g bread flour&#10;350g water&#10;10g salt&#10;&#10;## Topping&#10;2 tbsp sesame seeds"
              className="textarea"
              style={{ fontFamily: 'monospace', fontSize: '0.9rem' }}
            />
          </div>

          {/* Instructions Input */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.4rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <label style={{ display: 'block', fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>
                Instructions / Directions (Use ## Stage for stages with separate numbered steps)
              </label>
              {/* Markdown Formatting Toolbar */}
              <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => handleInsertMarkdown('**', '**', 'bold text')}
                  className="btn btn-secondary btn-sm"
                  style={{ padding: '0.2rem 0.5rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                  title="Bold (**text**)"
                >
                  <Bold size={13} />
                  <span>Bold</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleInsertMarkdown('_', '_', 'italic text')}
                  className="btn btn-secondary btn-sm"
                  style={{ padding: '0.2rem 0.5rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                  title="Italic (_text_)"
                >
                  <Italic size={13} />
                  <span>Italic</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleInsertMarkdown('## ', '\n1. ', 'Stage Name')}
                  className="btn btn-secondary btn-sm"
                  style={{ padding: '0.2rem 0.5rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                  title="Stage Heading (## Stage Name)"
                >
                  <Heading size={13} />
                  <span>Stage / Heading</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleInsertMarkdown('[', '](https://example.com)', 'link text')}
                  className="btn btn-secondary btn-sm"
                  style={{ padding: '0.2rem 0.5rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                  title="Link ([title](url))"
                >
                  <Link size={13} />
                  <span>Link</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleInsertMarkdown('1. ', '\n\n2. ', 'First step')}
                  className="btn btn-secondary btn-sm"
                  style={{ padding: '0.2rem 0.5rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                  title="Numbered Steps (1. Step)"
                >
                  <ListOrdered size={13} />
                  <span>Steps</span>
                </button>
              </div>
            </div>
            <textarea
              id="markdown"
              rows={8}
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              placeholder="1. Mix ingredients and rest for 30 minutes.&#10;&#10;2. Perform stretch and fold every 30 minutes.&#10;&#10;3. Bake at 450°F for 30 minutes."
              className="textarea"
              style={{ lineHeight: 1.6 }}
            />
          </div>

          {/* Public Toggle */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem', flexWrap: 'wrap', paddingTop: '0.5rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.95rem' }}>
              <input
                id="is_public"
                type="checkbox"
                checked={isPublic}
                onChange={(e) => setIsPublic(e.target.checked)}
                style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
              />
              <span>Public Recipe (visible to visitors without logging in)</span>
            </label>
            {householdName && (
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.95rem' }}>
                <input
                  id="share_with_household"
                  type="checkbox"
                  checked={shareWithHousehold}
                  onChange={(e) => setShareWithHousehold(e.target.checked)}
                  style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
                />
                <span>Share with household ({householdName})</span>
              </label>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
