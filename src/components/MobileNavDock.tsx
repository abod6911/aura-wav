import React, { useRef, useCallback } from 'react';
import { motion } from 'framer-motion';
import { usePlayerStore } from '../store/usePlayerStore';
import { useTranslation } from '../i18n/useTranslation';
import { Home, Search, Library, Heart } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics';

interface MobileNavDockProps {
  onOpenImport?: () => void;
}

export const MobileNavDock: React.FC<MobileNavDockProps> = () => {
  const { isRTL, dir } = useTranslation();
  const activeTab = usePlayerStore((state) => state.activeTab);
  const setActiveTab = usePlayerStore((state) => state.setActiveTab);
  const lastTapRef = useRef<{ tabId: string; time: number }>({ tabId: '', time: 0 });

  const handleTabClick = useCallback(
    (tabId: 'home' | 'search' | 'library' | 'favorites') => {
      triggerHaptic(8);
      const now = Date.now();
      const isDoubleTap = lastTapRef.current.tabId === tabId && now - lastTapRef.current.time < 500;
      lastTapRef.current = { tabId, time: now };

      if (activeTab === tabId && isDoubleTap) {
        if (window.scrollY > 0) {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          const scrollEl = document.querySelector('main');
          scrollEl?.scrollTo({ top: 0, behavior: 'smooth' });
        }
        return;
      }

      if (activeTab !== tabId) {
        setActiveTab(tabId);
        if (typeof window !== 'undefined') {
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        }
      }
    },
    [activeTab, setActiveTab]
  );

  const tabs = [
    { id: 'home' as const, label: isRTL ? 'الرئيسية' : 'Home', icon: Home },
    { id: 'search' as const, label: isRTL ? 'بحث' : 'Search', icon: Search },
    { id: 'library' as const, label: isRTL ? 'المكتبة' : 'Library', icon: Library },
    { id: 'favorites' as const, label: isRTL ? 'المفضلة' : 'Favorites', icon: Heart },
  ];

  return (
    <nav
      aria-label="Mobile Navigation"
      data-testid="mobile-nav-dock"
      dir={dir}
      style={{
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}
      className="ios-liquid-dock fixed bottom-0 inset-x-0 z-40 w-full select-none"
    >
      <div className="w-full max-w-[520px] mx-auto h-[58px] px-2 flex items-center justify-around">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive =
            activeTab === tab.id ||
            (tab.id === 'library' && activeTab === 'playlists') ||
            (tab.id === 'search' && activeTab === 'genre');

          return (
            <motion.button
              key={tab.id}
              type="button"
              whileTap={{ scale: 0.92 }}
              transition={{ duration: 0.12 }}
              onClick={(e) => {
                e.stopPropagation();
                handleTabClick(tab.id);
              }}
              className="relative flex-1 h-full flex flex-col items-center justify-center gap-1 cursor-pointer touch-manipulation select-none"
              aria-selected={isActive}
              role="tab"
            >
              <Icon
                className={`w-[21px] h-[21px] transition-colors duration-150 ${
                  isActive ? 'text-white' : 'text-zinc-500'
                }`}
                strokeWidth={isActive ? 2.3 : 1.8}
              />
              <span
                className={`text-[10px] leading-none transition-colors duration-150 ${
                  isActive ? 'text-white font-bold' : 'text-zinc-500 font-medium'
                }`}
              >
                {tab.label}
              </span>
              {isActive && (
                <span className="absolute top-0 w-7 h-[2px] rounded-full bg-[#1DB954]" />
              )}
            </motion.button>
          );
        })}
      </div>
    </nav>
  );
};
