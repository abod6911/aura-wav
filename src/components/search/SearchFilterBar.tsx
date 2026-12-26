import React, { useState, useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Search,
  X,
  Loader2,
  SlidersHorizontal,
  Heart,
  Download,
  Library,
  Clock,
  ArrowUpDown,
  Check,
} from 'lucide-react';
import { SPOTIFY_GENRES } from '../../utils/genreMeta';
import { triggerHaptic } from '../../utils/haptics';
import { APPLE_EASE_SHEET } from '../../utils/motion';
import {
  DEFAULT_SEARCH_FILTERS,
  countActiveRefinementFilters,
  hasAnyActiveFilter,
  type NarrowingSuggestions,
  type SearchCategoryFilter,
  type SearchDurationFilter,
  type SearchFilterState,
  type SearchScopeFilter,
  type SearchSortOption,
} from '../../utils/searchFilterEngine';

interface SearchFilterBarProps {
  query: string;
  onQueryChange: (value: string) => void;
  onClearQuery: () => void;
  filters: SearchFilterState;
  onFiltersChange: (next: SearchFilterState) => void;
  onResetFilters: () => void;
  suggestions: NarrowingSuggestions;
  categoryCounts: { songs: number; artists: number; albums: number };
  filteredCount: number;
  isEnriching: boolean;
  isRTL: boolean;
  dir: 'rtl' | 'ltr';
  clearSearchLabel: string;
  allLabel: string;
}

export const SearchFilterBar: React.FC<SearchFilterBarProps> = ({
  query,
  onQueryChange,
  onClearQuery,
  filters,
  onFiltersChange,
  onResetFilters,
  suggestions,
  categoryCounts,
  filteredCount,
  isEnriching,
  isRTL,
  dir,
  clearSearchLabel,
  allLabel,
}) => {
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const hasQuery = Boolean(query.trim());
  const refinementCount = countActiveRefinementFilters(filters);
  const anyActive = hasAnyActiveFilter(filters);

  // Close sheet on Escape
  useEffect(() => {
    if (!isSheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsSheetOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isSheetOpen]);

  // Close desktop popover on outside click
  useEffect(() => {
    if (!isSheetOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (window.innerWidth < 768) return;
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsSheetOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [isSheetOpen]);

  const updateFilter = <K extends keyof SearchFilterState>(key: K, value: SearchFilterState[K]) => {
    triggerHaptic('light');
    onFiltersChange({ ...filters, [key]: value });
  };

  const categories: { id: SearchCategoryFilter; label: string; count?: number }[] = [
    { id: 'all', label: allLabel },
    { id: 'songs', label: isRTL ? 'الأغاني' : 'Songs', count: categoryCounts.songs },
    { id: 'artists', label: isRTL ? 'الفنانون' : 'Artists', count: categoryCounts.artists },
    { id: 'albums', label: isRTL ? 'الألبومات' : 'Albums', count: categoryCounts.albums },
  ];

  const scopes: { id: SearchScopeFilter; label: string; icon: React.ReactNode }[] = [
    { id: 'library', label: isRTL ? 'في مكتبتك' : 'In Library', icon: <Library className="w-3.5 h-3.5 shrink-0" /> },
    { id: 'favorites', label: isRTL ? 'المفضلة' : 'Liked', icon: <Heart className="w-3.5 h-3.5 shrink-0" /> },
    { id: 'offline', label: isRTL ? 'أوفلاين' : 'Offline', icon: <Download className="w-3.5 h-3.5 shrink-0" /> },
  ];

  const durationOptions: { id: SearchDurationFilter; label: string }[] = [
    { id: 'any', label: isRTL ? 'أي مدة' : 'Any length' },
    { id: 'short', label: isRTL ? 'أقل من 3 د' : '< 3 min' },
    { id: 'medium', label: isRTL ? '3 – 5 د' : '3–5 min' },
    { id: 'long', label: isRTL ? 'أكثر من 5 د' : '5+ min' },
  ];

  const sortOptions: { id: SearchSortOption; label: string }[] = [
    { id: 'relevance', label: isRTL ? 'الأكثر صلة' : 'Best match' },
    { id: 'title', label: isRTL ? 'الاسم (أ – ي)' : 'Title A–Z' },
    { id: 'artist', label: isRTL ? 'الفنان (أ – ي)' : 'Artist A–Z' },
    { id: 'duration_asc', label: isRTL ? 'الأقصر أولاً' : 'Shortest first' },
    { id: 'duration_desc', label: isRTL ? 'الأطول أولاً' : 'Longest first' },
  ];

  const activeDurationLabel = durationOptions.find((d) => d.id === filters.duration)?.label;
  const activeSortLabel = sortOptions.find((s) => s.id === filters.sort)?.label;
  const activeGenreMeta = filters.genre ? SPOTIFY_GENRES.find((g) => g.query === filters.genre) : null;

  const chipBase =
    'inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full text-[13px] transition-[background-color,color,transform] duration-150 active:scale-95 cursor-pointer shrink-0 whitespace-nowrap';
  const chipInactive = 'bg-[#232323] text-white/90 hover:bg-[#2E2E2E] font-medium';
  const chipActive = 'bg-[#1DB954] text-black font-bold hover:bg-[#1ED760]';

  const renderSheetContent = () => (
    <div className="space-y-5" dir={dir}>
      {/* Source / Scope */}
      <div className="space-y-2.5">
        <h4 className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
          {isRTL ? 'المصدر' : 'Source'}
        </h4>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => updateFilter('scope', 'all')}
            className={`${chipBase} ${filters.scope === 'all' ? chipActive : chipInactive}`}
          >
            <span>{allLabel}</span>
          </button>
          {scopes.map((sc) => {
            const active = filters.scope === sc.id;
            return (
              <button
                key={sc.id}
                type="button"
                onClick={() => updateFilter('scope', active ? 'all' : sc.id)}
                className={`${chipBase} ${active ? chipActive : chipInactive}`}
              >
                {sc.icon}
                <span>{sc.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Duration */}
      <div className="space-y-2.5">
        <h4 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-400">
          <Clock className="w-3.5 h-3.5" />
          <span>{isRTL ? 'مدة الأغنية' : 'Duration'}</span>
        </h4>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {durationOptions.map((opt) => {
            const active = filters.duration === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateFilter('duration', opt.id)}
                className={`h-9 px-3 rounded-lg text-[12.5px] transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1DB954] text-black font-bold'
                    : 'bg-[#232323] text-white/90 hover:bg-[#2E2E2E] font-medium'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Sort By */}
      <div className="space-y-2.5">
        <h4 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-400">
          <ArrowUpDown className="w-3.5 h-3.5" />
          <span>{isRTL ? 'ترتيب النتائج' : 'Sort by'}</span>
        </h4>
        <div className="flex flex-wrap gap-2">
          {sortOptions.map((opt) => {
            const active = filters.sort === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateFilter('sort', opt.id)}
                className={`${chipBase} ${active ? chipActive : chipInactive}`}
              >
                {active && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Genre */}
      <div className="space-y-2.5">
        <h4 className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
          {isRTL ? 'التصنيف الموسيقي' : 'Genre'}
        </h4>
        <div className="flex flex-wrap gap-2 max-h-40 overflow-y-auto no-scrollbar">
          {SPOTIFY_GENRES.filter((g) => g.query !== 'Liked Songs').map((g) => {
            const active = filters.genre === g.query;
            return (
              <button
                key={g.query}
                type="button"
                onClick={() => updateFilter('genre', active ? null : g.query)}
                className={`${chipBase} ${active ? chipActive : chipInactive}`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-white/20"
                  style={{ backgroundColor: active ? '#000000' : g.color }}
                />
                <span>{isRTL ? g.arName : g.enName}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Footer Actions */}
      <div className="pt-3 border-t border-white/[0.08] flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => {
            triggerHaptic('light');
            onResetFilters();
          }}
          disabled={!anyActive}
          className="px-4 h-10 rounded-full text-[13px] font-bold text-zinc-300 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {isRTL ? 'إعادة تعيين' : 'Reset all'}
        </button>
        <button
          type="button"
          onClick={() => {
            triggerHaptic('medium');
            setIsSheetOpen(false);
          }}
          className="px-6 h-10 rounded-full bg-[#1DB954] hover:bg-[#1ED760] active:scale-[0.98] text-black text-[13px] font-extrabold transition-[background-color,transform] cursor-pointer"
        >
          {isRTL ? `عرض ${filteredCount} نتيجة` : `Show ${filteredCount} results`}
        </button>
      </div>
    </div>
  );

  const showDynamicDivider =
    hasQuery && (suggestions.artists.length > 0 || suggestions.genres.length > 0);

  return (
    <div ref={containerRef} className="relative space-y-3.5" dir={dir}>
      {/* Spotify Pill Search Bar + Integrated Filter Trigger */}
      <div className="relative w-full max-w-[560px]">
        <div className="relative flex items-center h-12 rounded-full bg-[#242424] hover:bg-[#2A2A2A] focus-within:bg-[#2A2A2A] ring-1 ring-white/[0.08] focus-within:ring-2 focus-within:ring-white transition-all ps-4 pe-2 gap-2.5 shadow-lg shadow-black/30">
          <Search className="w-5 h-5 text-zinc-300 shrink-0" />
          <input
            ref={inputRef}
            id="main-search-input"
            type="search"
            autoFocus
            inputMode="search"
            enterKeyHint="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder={isRTL ? 'ماذا تريد أن تستمع إليه؟' : 'What do you want to play?'}
            style={{ fontSize: '15px' }}
            className="w-full h-full bg-transparent font-medium text-white placeholder-zinc-400 focus:outline-none [-webkit-appearance:none] [appearance:none] [&::-webkit-search-cancel-button]:hidden"
          />
          {isEnriching && hasQuery && (
            <Loader2 className="w-4 h-4 text-zinc-400 animate-spin shrink-0" />
          )}
          {query && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onClearQuery();
                inputRef.current?.focus();
              }}
              className="p-1.5 text-zinc-400 hover:text-white transition-colors cursor-pointer rounded-full shrink-0"
              aria-label={clearSearchLabel}
            >
              <X className="w-4.5 h-4.5" />
            </button>
          )}
          <span className="w-px h-5 bg-white/[0.12] shrink-0" aria-hidden="true" />
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setIsSheetOpen((open) => !open);
            }}
            aria-label={isRTL ? 'الفلاتر والترتيب' : 'Filters & sort'}
            aria-expanded={isSheetOpen}
            className={`relative w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
              isSheetOpen || refinementCount > 0
                ? 'bg-[#1DB954]/20 text-[#1DB954]'
                : 'text-zinc-300 hover:text-white hover:bg-white/[0.08]'
            }`}
          >
            <SlidersHorizontal className="w-4.5 h-4.5" />
            {refinementCount > 0 && (
              <span className="absolute -top-0.5 -end-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#1DB954] text-black text-[10px] font-black flex items-center justify-center tabular-nums">
                {refinementCount}
              </span>
            )}
          </button>
        </div>

        {/* Desktop Anchored Filter Popover */}
        <AnimatePresence>
          {isSheetOpen && (
            <motion.div
              key="desktop-search-filter-popover"
              initial={{ opacity: 0, y: 6, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.985 }}
              transition={{ duration: 0.2, ease: APPLE_EASE_SHEET }}
              className="hidden md:block absolute top-[calc(100%+10px)] start-0 z-[115] w-[min(560px,92vw)] rounded-2xl bg-[#18181C] border border-white/[0.1] p-5 shadow-[0_24px_64px_rgba(0,0,0,0.75)]"
            >
              {renderSheetContent()}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Horizontal Spotify Filter & Narrowing Chip Rail */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
        {/* Circular Reset X when any filter is active */}
        {anyActive && (
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              onResetFilters();
            }}
            aria-label={isRTL ? 'مسح الفلاتر' : 'Clear filters'}
            className="w-8 h-8 rounded-full bg-[#232323] hover:bg-[#323232] border border-white/[0.12] text-white flex items-center justify-center shrink-0 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}

        {/* Category Pills (when searching) */}
        {hasQuery &&
          categories.map((cat) => {
            const isActive = filters.category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => updateFilter('category', cat.id)}
                className={`${chipBase} ${isActive ? chipActive : chipInactive}`}
              >
                <span>{cat.label}</span>
                {typeof cat.count === 'number' && cat.count > 0 && (
                  <span
                    className={`text-[11px] tabular-nums ${
                      isActive ? 'text-black/75 font-bold' : 'text-zinc-400'
                    }`}
                  >
                    {cat.count}
                  </span>
                )}
              </button>
            );
          })}

        {/* Quick Scope Pills (always accessible for instant library narrowing) */}
        {scopes.map((sc) => {
          const isActive = filters.scope === sc.id;
          return (
            <button
              key={sc.id}
              type="button"
              onClick={() => updateFilter('scope', isActive ? 'all' : sc.id)}
              className={`${chipBase} ${isActive ? chipActive : chipInactive}`}
            >
              {sc.icon}
              <span>{sc.label}</span>
            </button>
          );
        })}

        {/* Removable active duration/sort/genre chips when not already in suggestions */}
        {filters.duration !== 'any' && activeDurationLabel && (
          <button
            type="button"
            onClick={() => updateFilter('duration', 'any')}
            className={`${chipBase} ${chipActive}`}
          >
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span>{activeDurationLabel}</span>
            <X className="w-3.5 h-3.5 shrink-0" />
          </button>
        )}

        {filters.sort !== 'relevance' && activeSortLabel && (
          <button
            type="button"
            onClick={() => updateFilter('sort', 'relevance')}
            className={`${chipBase} ${chipActive}`}
          >
            <ArrowUpDown className="w-3.5 h-3.5 shrink-0" />
            <span>{activeSortLabel}</span>
            <X className="w-3.5 h-3.5 shrink-0" />
          </button>
        )}

        {!hasQuery && activeGenreMeta && (
          <button
            type="button"
            onClick={() => updateFilter('genre', null)}
            className={`${chipBase} ${chipActive}`}
          >
            <span>{isRTL ? activeGenreMeta.arName : activeGenreMeta.enName}</span>
            <X className="w-3.5 h-3.5 shrink-0" />
          </button>
        )}

        {/* Dynamic Contextual Narrowing Chips (Artists & Genres from current search results) */}
        {showDynamicDivider && (
          <span className="w-px h-5 bg-white/[0.12] shrink-0 mx-0.5" aria-hidden="true" />
        )}

        {hasQuery &&
          suggestions.artists.map((art) => {
            const isActive =
              Boolean(filters.artist) && filters.artist!.toLowerCase() === art.name.toLowerCase();
            return (
              <button
                key={`narrow-art-${art.name}`}
                type="button"
                onClick={() => updateFilter('artist', isActive ? null : art.name)}
                className={`${chipBase} ps-1.5 ${isActive ? chipActive : chipInactive}`}
              >
                <img
                  src={art.avatarUrl || './logo.svg'}
                  alt=""
                  className="w-5 h-5 rounded-full object-cover shrink-0 bg-[#181818]"
                />
                <span className="max-w-[130px] truncate">
                  <bdi dir="auto">{art.name}</bdi>
                </span>
                {isActive && <X className="w-3.5 h-3.5 shrink-0" />}
              </button>
            );
          })}

        {hasQuery &&
          suggestions.genres.map((gen) => {
            const isActive = filters.genre === gen.query;
            return (
              <button
                key={`narrow-gen-${gen.query}`}
                type="button"
                onClick={() => updateFilter('genre', isActive ? null : gen.query)}
                className={`${chipBase} ${isActive ? chipActive : chipInactive}`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: isActive ? '#000000' : gen.color }}
                />
                <span>{isRTL ? gen.arName : gen.enName}</span>
                <span
                  className={`text-[11px] tabular-nums ${
                    isActive ? 'text-black/75 font-bold' : 'text-zinc-400'
                  }`}
                >
                  {gen.count}
                </span>
              </button>
            );
          })}

        {/* Active custom artist chip if hidden from top 4 */}
        {hasQuery &&
          filters.artist &&
          !suggestions.artists.some((a) => a.name.toLowerCase() === filters.artist!.toLowerCase()) && (
            <button
              type="button"
              onClick={() => updateFilter('artist', DEFAULT_SEARCH_FILTERS.artist)}
              className={`${chipBase} ${chipActive}`}
            >
              <span className="max-w-[130px] truncate">
                <bdi dir="auto">{filters.artist}</bdi>
              </span>
              <X className="w-3.5 h-3.5 shrink-0" />
            </button>
          )}
      </div>

      {/* Mobile Native Bottom Sheet */}
      <AnimatePresence>
        {isSheetOpen && (
          <div className="md:hidden fixed inset-0 z-[115] flex items-end" dir={dir}>
            <motion.div
              key="mobile-filter-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setIsSheetOpen(false)}
              className="fixed inset-0 bg-black/70"
            />
            <motion.div
              key="mobile-filter-sheet"
              role="dialog"
              aria-modal="true"
              aria-label={isRTL ? 'الفلاتر والترتيب' : 'Filters & sort'}
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ duration: 0.32, ease: APPLE_EASE_SHEET }}
              className="relative z-10 w-full rounded-t-[24px] bg-[#141418] border-t border-white/[0.1] px-5 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+20px)] max-h-[82dvh] overflow-y-auto shadow-[0_-18px_48px_rgba(0,0,0,0.8)]"
            >
              <div className="w-10 h-1 rounded-full bg-white/20 mx-auto mb-4" aria-hidden="true" />
              <div className="flex items-center justify-between mb-5">
                <h3 className="text-[17px] font-extrabold text-white tracking-tight">
                  {isRTL ? 'الفلاتر والترتيب' : 'Filters & sort'}
                </h3>
                <button
                  type="button"
                  onClick={() => setIsSheetOpen(false)}
                  aria-label={isRTL ? 'إغلاق' : 'Close'}
                  className="w-8 h-8 rounded-full bg-white/[0.08] text-zinc-300 hover:text-white flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {renderSheetContent()}
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};
