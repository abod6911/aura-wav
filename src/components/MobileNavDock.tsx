import React, { useRef, useCallback } from 'react';
import { motion } from 'framer-motion';
import { usePlayerStore } from '../store/usePlayerStore';
import { useTranslation } from '../i18n/useTranslation';
import { Home, Search, Library, Heart } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics';
import { LIQUID_TAB_SPRING, LIQUID_PRESS_TAP } from '../utils/motion';

interface MobileNavDockProps {
  onOpenImport?: () => void;
}

export const MobileNavDock: React.FC<MobileNavDockProps> = () => {
  const { isRTL, dir } = useTranslation();
  const activeTab = usePlayerStore((state) => state.activeTab);
  const setActiveTab = usePlayerStore((state) => state.setActiveTab);
  const lastTapRef = useRef<{ tabId: string; time: number }>({ tabId: '', time: 0 });

  const handleTabClick = useCallback((tabId: 'home' | 'search' | 'library' | 'favorites') => {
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
    }
  }, [activeTab, setActiveTab]);

  const tabs = [
    { id: 'home' as const, label: isRTL ? 'الرئيسية' : 'Home', icon: Home },
    { id: 'search' as const, label: isRTL ? 'بحث' : 'Search', icon: Search },
    { id: 'library' as const, label: isRTL ? 'المكتبة' : 'Library', icon: Library },
    { id: 'favorites' as const, label: isRTL ? 'المفضلة' : 'Favorites', icon: Heart },
  ];

  return (
    <>
      {/* Subtle bottom optical scrim so scrolling content dissolves behind the floating Liquid Glass capsule */}
      <div
        aria-hidden="true"
        style={{
          height: 'calc(94px + env(safe-area-inset-bottom, 0px))',
        }}
        className="fixed bottom-0 inset-x-0 z-30 pointer-events-none ios-bottom-fade"
      />

      {/* iOS 26 Floating Liquid Glass Capsule Tab Bar */}
      <div
        style={{
          bottom: 'calc(env(safe-area-inset-bottom, 0px) + 10px)',
        }}
        className="fixed inset-x-3.5 z-40 flex justify-center pointer-events-none select-none"
      >
        <nav
          aria-label="Mobile Navigation"
          data-testid="mobile-nav-dock"
          dir={dir}
          className="ios-liquid-dock pointer-events-auto w-full max-w-[420px] h-[64px] rounded-[32px] p-1.5 flex items-center justify-between gap-1"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <motion.button
                key={tab.id}
                type="button"
                whileTap={LIQUID_PRESS_TAP}
                transition={LIQUID_TAB_SPRING}
                onClick={(e) => {
                  e.stopPropagation();
                  handleTabClick(tab.id);
                }}
                className="relative flex-1 h-full min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-[26px] cursor-pointer touch-manipulation select-none"
                aria-selected={isActive}
                role="tab"
              >
                {isActive && (
                  <motion.span
                    layoutId="ios-liquid-tab-pill"
                    transition={LIQUID_TAB_SPRING}
                    className="absolute inset-0 rounded-[26px] ios-liquid-tab-indicator pointer-events-none"
                  />
                )}
                <motion.span
                  animate={{
                    scale: isActive ? 1.06 : 1,
                    y: isActive ? -0.5 : 0,
                  }}
                  transition={LIQUID_TAB_SPRING}
                  className="relative z-10 flex items-center justify-center"
                >
                  <Icon
                    className={`w-[20px] h-[20px] transition-colors duration-200 ${
                      isActive ? 'text-white' : 'text-zinc-400'
                    }`}
                    strokeWidth={isActive ? 2.3 : 1.85}
                  />
                </motion.span>
                <span
                  className={`relative z-10 text-[10px] leading-none transition-colors duration-200 ${
                    isActive ? 'text-white font-bold' : 'text-zinc-400 font-medium'
                  }`}
                >
                  {tab.label}
                </span>
              </motion.button>
            );
          })}
        </nav>
      </div>
    </>
  );
};
