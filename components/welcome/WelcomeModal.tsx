'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { X, Upload } from 'lucide-react';
import { useWelcome } from './WelcomeContext';
import { WelcomeHeroVideo } from './WelcomeHeroVideo';
import { version } from '@/package.json';

interface WelcomeModalProps {
  /** Optional video source URL (e.g. MP4 hosted link, YouTube embed, etc.) */
  videoUrl?: string;
}

interface Short {
  key: string;
  base: string;
  offsetRatio: number;
}

const SHORTS: Short[] = [
  { key: 'search', base: '/search-promo', offsetRatio: 0.0 },
  { key: 'pattern', base: '/pattern-promo', offsetRatio: 0.25 },
  { key: 'replay', base: '/replay-promo', offsetRatio: 0.5 },
  { key: 'autoscan', base: '/auto-scan-promo', offsetRatio: 0.75 },
];

export default function WelcomeModal({ videoUrl }: WelcomeModalProps) {
  const { isOpen, closeWelcomeModal } = useWelcome();
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const [isDarkMode, setIsDarkMode] = useState(true);

  // System & DOM Theme Detection
  useEffect(() => {
    const updateTheme = () => {
      const isDark =
        document.documentElement.classList.contains('dark') ||
        window.matchMedia('(prefers-color-scheme: dark)').matches;
      setIsDarkMode(isDark);
    };

    updateTheme();

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    mediaQuery.addEventListener('change', updateTheme);

    const observer = new MutationObserver(updateTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    return () => {
      mediaQuery.removeEventListener('change', updateTheme);
      observer.disconnect();
    };
  }, []);

  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeWelcomeModal(dontShowAgain);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeWelcomeModal, dontShowAgain]);

  if (!isOpen) return null;

  const handleClose = () => {
    closeWelcomeModal(dontShowAgain);
  };

  const themeSuffix = isDarkMode ? '' : '-light';
  const isMp4 = videoUrl?.endsWith('.mp4') || videoUrl?.endsWith('.webm');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4 md:p-6 bg-focus-backdrop backdrop-blur-[2px] animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to Trading Diary"
    >
      <div
        className="relative w-full h-full sm:h-auto sm:w-[95vw] max-w-6xl bg-paper border-0 sm:border-[2.5px] sm:border-line rounded-none sm:rounded-[12px] overflow-hidden max-h-full sm:max-h-[92vh] flex flex-col"
        style={{
          boxShadow: 'var(--paper-shadow)',
          backgroundImage: 'radial-gradient(var(--dot) 1.4px, transparent 1.4px)',
          backgroundSize: '22px 22px',
        }}
      >
        {/* Floating close button */}
        <button
          type="button"
          onClick={handleClose}
          className="absolute top-3 right-3 sm:top-4 sm:right-4 z-30 p-2 text-ink bg-paper-card/95 hover:bg-paper-2 rounded-[10px] border-2 border-line transition-colors"
          style={{ boxShadow: 'var(--paper-shadow)' }}
          aria-label="Close welcome screen"
        >
          <X size={18} />
        </button>

        {/* Scrollable body */}
        <div className="overflow-y-auto flex-1 min-h-0">
          {/* Hero demo video (16:9), full-bleed aspect-ratio fit */}
          <div className="w-full flex items-center justify-center bg-paper border-b-[2.5px] border-line overflow-hidden">
            {!videoUrl ? (
              <WelcomeHeroVideo />
            ) : isMp4 ? (
              <video
                key={`main-video-${isDarkMode}`}
                src={videoUrl}
                autoPlay
                loop
                muted
                playsInline
                controls
                className="w-full aspect-video max-h-[52vh] object-contain"
              />
            ) : videoUrl.endsWith('.gif') ? (
              <img
                key={`main-gif-${isDarkMode}`}
                src={videoUrl}
                alt="Trading Diary Welcome Demo"
                className="w-full aspect-video max-h-[52vh] object-contain"
              />
            ) : (
              <iframe
                src={videoUrl.includes('youtube') ? `${videoUrl}?autoplay=1` : videoUrl}
                title="Trading Diary Overview Video"
                className="w-full aspect-video border-0"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            )}
          </div>

          {/* Staggered portrait shorts grid (1 col mobile, 2 cols tablet/iPad, 4 cols desktop) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 p-3 sm:p-5">
            {SHORTS.map((short, idx) => (
              <div
                key={short.key}
                className="relative aspect-[9/16] overflow-hidden rounded-[12px] border-2 border-line bg-paper-card transition-opacity duration-300"
                style={{
                  animationDelay: `${idx * 150}ms`,
                  boxShadow: 'var(--paper-shadow)',
                }}
              >
                <video
                  key={`${short.key}-${isDarkMode}`}
                  src={`${short.base}${themeSuffix}.mp4`}
                  autoPlay
                  loop
                  muted
                  playsInline
                  onLoadedMetadata={(e) => {
                    const video = e.currentTarget;
                    if (video.duration && !isNaN(video.duration)) {
                      video.currentTime = video.duration * short.offsetRatio;
                    }
                  }}
                  className="absolute inset-0 w-full h-full object-cover"
                />
              </div>
            ))}
          </div>
        </div>

        {/* Footer actions */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-5 sm:px-6 py-3.5 border-t-2 border-dashed border-line-soft bg-paper-card flex-shrink-0">
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 cursor-pointer select-none text-xs text-ink-soft hover:text-ink transition-colors">
              <input
                type="checkbox"
                checked={dontShowAgain}
                onChange={(e) => setDontShowAgain(e.target.checked)}
                className="border-line bg-paper-card accent-paper-profit focus:ring-line"
              />
              <span>Don&apos;t show this welcome screen again</span>
            </label>

            <span className="hidden md:inline font-hand text-[13px] text-ink-soft">
              Trading Diary v{version} • Updated Dec 2026
            </span>
          </div>

          <div className="flex items-center gap-3 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleClose}
              className="flex-1 sm:flex-initial px-4 py-2 text-xs font-semibold rounded-[10px] border-2 border-line bg-paper-card text-ink hover:bg-paper-2 transition-colors"
            >
              Explore App
            </button>
            <Link
              href="/import"
              onClick={handleClose}
              className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-5 py-2 text-xs font-semibold rounded-[10px] border-2 border-ink bg-ink text-paper-card hover:opacity-90 transition-opacity"
            >
              <Upload size={14} />
              Import First Trades
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
