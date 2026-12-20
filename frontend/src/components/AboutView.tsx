import React, { useEffect, useState } from 'react';
import { ArrowLeft, Info, ChefHat, BookOpen, Plug, Shield, RefreshCw } from 'lucide-react';
import type { AboutInfo } from '../types';
import { api, getAppBase } from '../api';

interface AboutViewProps {
  onBack: () => void;
  embedded?: boolean;
}

export const AboutView: React.FC<AboutViewProps> = ({ onBack, embedded = false }) => {
  const [info, setInfo] = useState<AboutInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadInfo = async () => {
    setLoading(true);
    setError(null);
    try {
      setInfo(await api.getAboutInfo());
    } catch (e: any) {
      setError(e.message || 'Failed to load version information');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInfo();
  }, []);

  const categoryColor = (cat: string) => {
    switch (cat.toLowerCase()) {
      case 'backend':
        return { bg: 'rgba(245,158,11,0.14)', color: '#f59e0b' };
      case 'frontend':
        return { bg: 'rgba(59,130,246,0.14)', color: '#60a5fa' };
      case 'database':
        return { bg: 'rgba(16,185,129,0.14)', color: '#10b981' };
      case 'security':
        return { bg: 'rgba(239,68,68,0.14)', color: '#f87171' };
      case 'integration':
        return { bg: 'rgba(168,85,247,0.14)', color: '#c084fc' };
      default:
        return { bg: 'rgba(148,163,184,0.15)', color: 'var(--text-secondary)' };
    }
  };

  return (
    <div style={embedded ? {} : { maxWidth: '1040px', margin: '0 auto', paddingBottom: '3rem' }}>
      {!embedded && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '1.5rem',
            flexWrap: 'wrap',
            gap: '1rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <button
              onClick={onBack}
              className="btn btn-ghost btn-sm"
              title="Back to Recipes"
              style={{ padding: '0.5rem' }}
            >
              <ArrowLeft size={20} />
            </button>
            <div>
              <h1
                style={{
                  fontSize: '1.65rem',
                  fontWeight: 800,
                  color: 'var(--text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  margin: 0,
                }}
              >
                <Info size={24} style={{ color: 'var(--accent)' }} />
                About Recipe Manager
              </h1>
              <p style={{ color: 'var(--text-secondary)', margin: '0.2rem 0 0', fontSize: '0.9rem' }}>
                Runtime environment, capabilities, and software component versions
              </p>
            </div>
          </div>
          <button onClick={loadInfo} className="btn btn-secondary btn-sm" disabled={loading}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      )}

      {error && (
        <div className="card" style={{ padding: '1rem', color: 'var(--danger)', marginBottom: '1rem' }}>
          {error}
        </div>
      )}

      {info && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          {/* Hero summary card */}
          <div
            className="card"
            style={{
              padding: '1.5rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '1.25rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
              <div
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: '14px',
                  background: 'rgba(245, 158, 11, 0.14)',
                  border: '1px solid rgba(245, 158, 11, 0.3)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--accent)',
                }}
              >
                <ChefHat size={28} />
              </div>
              <div>
                <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                  {info.app_name}{' '}
                  <span className="badge badge-accent" style={{ marginLeft: '0.4rem' }}>
                    v{info.app_version}
                  </span>
                </div>
                <div style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                  Platform: <strong>{info.os}/{info.arch}</strong> · SQLite: <strong>{info.sqlite_version}</strong>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
              <a
                href={`${getAppBase()}/api/docs`}
                target="_blank"
                rel="noreferrer"
                className="btn btn-secondary btn-sm"
              >
                <BookOpen size={14} /> Swagger / OpenAPI
              </a>
              <span className="badge badge-success" style={{ padding: '0.4rem 0.75rem' }}>
                <Plug size={13} /> MCP: {info.mcp_endpoint}
              </span>
              {info.oidc_enabled && (
                <span className="badge badge-accent" style={{ padding: '0.4rem 0.75rem' }}>
                  <Shield size={13} /> SSO: {info.oidc_provider_name || 'OIDC'}
                </span>
              )}
            </div>
          </div>

          {/* Components grid */}
          <div className="card" style={{ padding: '1.25rem' }}>
            <h2 style={{ margin: '0 0 1rem', fontSize: '1.05rem', fontWeight: 700 }}>
              Components & Versions ({info.components.length})
            </h2>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
                gap: '0.75rem',
              }}
            >
              {info.components.map((comp) => {
                const c = categoryColor(comp.category);
                return (
                  <div
                    key={comp.name}
                    style={{
                      background: 'var(--bg-secondary)',
                      border: '1px solid var(--border)',
                      borderRadius: '10px',
                      padding: '0.85rem 1rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.35rem',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                      <strong style={{ color: 'var(--text-primary)', fontSize: '0.95rem' }}>{comp.name}</strong>
                      <code
                        style={{
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          color: 'var(--accent)',
                          background: 'rgba(245, 158, 11, 0.1)',
                          padding: '0.1rem 0.45rem',
                          borderRadius: '6px',
                        }}
                      >
                        {comp.version}
                      </code>
                    </div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                      {comp.description}
                    </div>
                    <div style={{ marginTop: '0.15rem' }}>
                      <span
                        style={{
                          fontSize: '0.7rem',
                          fontWeight: 600,
                          padding: '0.12rem 0.45rem',
                          borderRadius: '999px',
                          background: c.bg,
                          color: c.color,
                        }}
                      >
                        {comp.category}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
