import React, { useState, useEffect } from 'react';
import { X, Globe, Camera, Wand2, Upload, Loader2 } from 'lucide-react';
import type { Recipe } from '../types';
import { api } from '../api';

interface ImportModalProps {
  initialUrl?: string;
  initialImageFile?: File | null;
  onClose: () => void;
  onImportSuccess: (recipe: Recipe) => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  initialUrl = '',
  initialImageFile = null,
  onClose,
  onImportSuccess,
}) => {
  const [tab, setTab] = useState<'url' | 'photo' | 'paprika'>(initialImageFile ? 'photo' : 'url');
  const [url, setUrl] = useState(initialUrl);
  const [loading, setLoading] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading) {
      setElapsedSec(0);
      return;
    }
    const timer = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [loading]);

  const photoStageMessage =
    elapsedSec < 3
      ? 'Uploading & optimizing photo…'
      : elapsedSec < 10
        ? 'Sending image to Gemini Vision…'
        : elapsedSec < 25
          ? 'Extracting title, ingredients & directions…'
          : 'Still working — detailed or handwritten pages take a bit longer…';

  const handleUrlImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const recipe = await api.importRecipeUrl(url.trim());
      onImportSuccess({ ...recipe, id: '' });
      onClose();
    } catch (err: any) {
      setError(err.message || 'Recipe scraping failed');
    } finally {
      setLoading(false);
    }
  };

  const handlePhotoFile = async (file: File) => {
    setLoading(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('photo', file);
      const data = await api.importPhoto(formData);
      if (data.id) {
        const fullRecipe = await api.getRecipe(data.id);
        onImportSuccess(fullRecipe);
        onClose();
      }
    } catch (err: any) {
      setError(err.message || 'AI photo extraction failed');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!initialImageFile) return;
    setTab('photo');
    void handlePhotoFile(initialImageFile);
    // Only auto-trigger once for the provided shared image file
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialImageFile]);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await handlePhotoFile(file);
  };

  const handlePaprikaUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoading(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const data = await api.importPaprika(formData);
      if (Array.isArray(data) && data.length > 0) {
        onImportSuccess(data[0]);
        onClose();
      }
    } catch (err: any) {
      setError(err.message || 'Paprika import failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={() => { if (!loading) onClose(); }}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Wand2 size={20} color="var(--accent)" />
            <h2 style={{ fontSize: '1.3rem', fontWeight: 800 }}>Import Recipe</h2>
          </div>
          <button onClick={onClose} className="btn btn-ghost btn-sm" style={{ padding: '0.35rem' }}>
            <X size={18} />
          </button>
        </div>

        {/* Tab selection */}
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.5rem' }}>
          <button
            onClick={() => { setTab('url'); setError(null); }}
            className={`btn btn-sm ${tab === 'url' ? 'btn-primary' : 'btn-secondary'}`}
          >
            <Globe size={15} />
            <span>Website URL</span>
          </button>
          <button
            onClick={() => { setTab('photo'); setError(null); }}
            className={`btn btn-sm ${tab === 'photo' ? 'btn-primary' : 'btn-secondary'}`}
          >
            <Camera size={15} />
            <span>AI Photo</span>
          </button>
          <button
            onClick={() => { setTab('paprika'); setError(null); }}
            className={`btn btn-sm ${tab === 'paprika' ? 'btn-primary' : 'btn-secondary'}`}
          >
            <span>Paprika Export</span>
          </button>
        </div>

        {error && (
          <div style={{ padding: '0.65rem 0.9rem', background: 'rgba(239, 68, 68, 0.15)', color: 'var(--danger)', borderRadius: 'var(--radius-md)', fontSize: '0.85rem', marginBottom: '1.25rem' }}>
            {error}
          </div>
        )}

        {tab === 'url' && (
          <form onSubmit={handleUrlImport} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                Paste Recipe Web URL
              </label>
              <input
                id="url-input"
                name="url"
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.seriouseats.com/..."
                className="input"
              />
              <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.4rem' }}>
                Supports standard recipe websites, food blogs, and JSON-LD structured schemas.
              </p>
            </div>
            <button
              id="import-btn"
              type="submit"
              disabled={loading}
              className="btn btn-primary"
              style={{ width: '100%', padding: '0.75rem' }}
            >
              {loading ? 'Scraping and converting...' : 'Import Recipe'}
            </button>
          </form>
        )}

        {tab === 'photo' && (
          <div style={{ textAlign: 'center', padding: '1.5rem 0' }}>
            {loading ? (
              <div
                id="photo-import-progress"
                role="status"
                aria-live="polite"
                style={{
                  width: '100%',
                  padding: '2rem 1.5rem',
                  border: '1px solid var(--accent)',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-secondary)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '0.85rem',
                }}
              >
                <Loader2 size={36} color="var(--accent)" className="rr-spinner" />
                <div style={{ fontWeight: 700, fontSize: '0.98rem' }}>
                  {photoStageMessage}
                </div>
                <div className="rr-progress-track">
                  <div className="rr-progress-bar" />
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Elapsed: {elapsedSec}s · Please keep this window open
                </div>
              </div>
            ) : (
              <div
                style={{
                  width: '100%',
                  padding: '1.75rem 1.25rem',
                  border: '2px dashed var(--border)',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-secondary)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '0.85rem',
                }}
              >
                <Camera size={36} color="var(--accent)" />
                <span style={{ fontWeight: 600 }}>
                  Import a recipe from a photo
                </span>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Powered by Gemini AI vision to extract ingredients and directions.
                </span>
                <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', justifyContent: 'center', width: '100%', marginTop: '0.25rem' }}>
                  <label
                    id="photo-import-camera-btn"
                    className="btn btn-primary btn-sm"
                    style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', padding: '0.55rem 0.9rem' }}
                  >
                    <Camera size={15} />
                    <span>Take Photo</span>
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={handlePhotoUpload}
                      disabled={loading}
                      style={{ display: 'none' }}
                    />
                  </label>
                  <label
                    id="photo-import-upload-btn"
                    className="btn btn-secondary btn-sm"
                    style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', padding: '0.55rem 0.9rem' }}
                  >
                    <Upload size={15} />
                    <span>Choose Image</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handlePhotoUpload}
                      disabled={loading}
                      style={{ display: 'none' }}
                    />
                  </label>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'paprika' && (
          <div style={{ textAlign: 'center', padding: '1.5rem 0' }}>
            <label
              className="btn btn-secondary"
              style={{
                width: '100%',
                padding: '2rem',
                border: '2px dashed var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.75rem',
                cursor: 'pointer',
              }}
            >
              <Upload size={36} color="var(--primary)" />
              <span style={{ fontWeight: 600 }}>
                {loading ? 'Importing Paprika recipes...' : 'Upload .paprikarecipes or .zip file'}
              </span>
              <input type="file" accept=".paprikarecipes,.zip" onChange={handlePaprikaUpload} disabled={loading} style={{ display: 'none' }} />
            </label>
          </div>
        )}
      </div>
    </div>
  );
};
