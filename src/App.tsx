import React, { useState } from 'react';
import { Clapperboard } from 'lucide-react';
import DirectorStudio from './components/DirectorStudio';

export default function App() {
  const [resetSignal, setResetSignal] = useState(0);

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#F3F4F6] flex flex-col" dir="rtl">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-40 border-b border-[#222630] bg-[#0B0D10]/95 backdrop-blur">
        <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="font-display text-lg font-extrabold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            سينما غيثان
          </a>

          {/* Zone 2: Concise single-line navigation */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-400">
            <a
              href="#scene-idea-input"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              فكرة المشهد
            </a>
            <a
              href="#lighting-mood-select"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              الإضاءة والكاميرا
            </a>
          </nav>

          {/* Zone 3: 1 Primary CTA */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setResetSignal((n) => n + 1)}
              className="inline-flex items-center gap-2 rounded-lg bg-[#C6FF00] hover:bg-[#d5ff38] px-4 py-2 text-xs font-extrabold text-[#0B0D10] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Clapperboard className="w-3.5 h-3.5 text-[#0B0D10]" />
              <span>مشروع جديد</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <main id="top" className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-8">
        <DirectorStudio resetSignal={resetSignal} />
      </main>

      <footer className="border-t border-[#222630] py-5 px-6">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-zinc-500">
          <span>سينما غيثان — مولد أوامر السينما والصوت الواقعي</span>
          <span dir="ltr" className="font-mono">
            ARRI Optics · Dialect Voiceover · Foley SFX
          </span>
        </div>
      </footer>
    </div>
  );
}
