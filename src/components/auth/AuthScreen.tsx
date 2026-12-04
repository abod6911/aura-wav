import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { authService, AuthUser, SavedAccount } from '../../services/authService';
import { triggerHaptic } from '../../utils/haptics';
import { useTranslation } from '../../i18n/useTranslation';
import { APPLE_EASE_SHEET } from '../../utils/motion';
import { Lock, Mail, User, Loader2, Trash2, Plus, ChevronRight } from 'lucide-react';

interface AuthScreenProps {
  onSuccess: (user: AuthUser) => void;
  onContinueAsGuest?: () => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onSuccess, onContinueAsGuest }) => {
  const { isRTL, dir } = useTranslation();
  const [savedAccounts, setSavedAccounts] = useState<SavedAccount[]>(() => authService.getSavedAccounts());
  const [showForm, setShowForm] = useState<boolean>(() => savedAccounts.length === 0);
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [name, setName] = useState('');
  const [emailOrUsername, setEmailOrUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const unsub = authService.onSavedAccountsChange((accounts) => {
      setSavedAccounts(accounts);
      if (accounts.length > 0) {
        setShowForm((prev) => (prev ? prev : false));
      }
    });
    return unsub;
  }, []);

  const markLaunchSeen = () => {
    try {
      localStorage.setItem('aura_welcome_seen', 'true');
      sessionStorage.setItem('aura_welcome_seen', 'true');
      sessionStorage.setItem('aura_launch_played', 'true');
    } catch {}
  };

  const handleSelectSaved = (acc: SavedAccount) => {
    triggerHaptic('success');
    markLaunchSeen();
    const user: AuthUser = {
      id: acc.id,
      email: acc.email,
      name: acc.name,
      avatarUrl: acc.avatarUrl,
      isGuest: acc.isGuest,
      createdAt: acc.lastLoginAt,
    };
    authService.setCurrentUser(user);
    onSuccess(user);
  };

  const handleRemoveSaved = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    triggerHaptic('light');
    authService.removeSavedAccount(id);
    const updated = authService.getSavedAccounts();
    setSavedAccounts(updated);
    if (updated.length === 0) {
      setShowForm(true);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    triggerHaptic('light');

    if (!emailOrUsername.trim() || !password) {
      setErrorMessage(isRTL ? 'يرجى ملء جميع الحقول المطلوبة' : 'Please fill all required fields');
      triggerHaptic('warning');
      return;
    }

    if (mode === 'signup' && !name.trim()) {
      setErrorMessage(isRTL ? 'يرجى إدخال اسمك الشخصي' : 'Please enter your name');
      triggerHaptic('warning');
      return;
    }

    setIsLoading(true);

    try {
      if (mode === 'signin') {
        const { user, error } = await authService.signIn(emailOrUsername, password);
        if (error || !user) {
          setErrorMessage(error || (isRTL ? 'بيانات الدخول غير صحيحة' : 'Invalid login credentials'));
          triggerHaptic('warning');
        } else {
          markLaunchSeen();
          triggerHaptic('success');
          onSuccess(user);
        }
      } else {
        const { user, error } = await authService.signUp({
          name: name.trim(),
          email: emailOrUsername.trim(),
          password,
        });
        if (error || !user) {
          setErrorMessage(error || (isRTL ? 'فشل إنشاء الحساب' : 'Account creation failed'));
          triggerHaptic('warning');
        } else {
          markLaunchSeen();
          triggerHaptic('success');
          onSuccess(user);
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : null;
      setErrorMessage(msg || (isRTL ? 'حدث خطأ غير متوقع' : 'An unexpected error occurred'));
      triggerHaptic('warning');
    } finally {
      setIsLoading(false);
    }
  };

  const handleGuest = () => {
    triggerHaptic('medium');
    markLaunchSeen();
    if (onContinueAsGuest) {
      onContinueAsGuest();
    } else {
      const guest = authService.continueAsGuest();
      onSuccess(guest);
    }
  };

  const activePanelKey = savedAccounts.length > 0 && !showForm ? 'saved' : mode;

  return (
    <motion.div
      key="auth-screen-root"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 1.03 }}
      transition={{ duration: 0.36, ease: APPLE_EASE_SHEET }}
      className="fixed inset-0 z-[120] w-full h-[100dvh] bg-[#09090B] text-white flex flex-col justify-between overflow-y-auto px-6 pt-[calc(env(safe-area-inset-top,0px)+32px)] pb-[calc(env(safe-area-inset-bottom,0px)+28px)] select-none"
      dir={dir}
    >
      {/* Top Minimal Brand Identity — Authentic Native Craftsmanship */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, ease: APPLE_EASE_SHEET }}
        className="pt-4 sm:pt-8 flex flex-col items-center text-center"
      >
        <svg
          width="42"
          height="42"
          viewBox="0 0 44 44"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
          className="mb-3"
        >
          <rect x="6" y="17" width="4" height="10" rx="2" fill="rgba(255,255,255,0.45)" />
          <rect x="13" y="11" width="4" height="22" rx="2" fill="rgba(255,255,255,0.8)" />
          <rect x="20" y="6" width="4" height="32" rx="2" fill="#FFFFFF" />
          <rect x="27" y="12" width="4" height="20" rx="2" fill="#1DB954" />
          <rect x="34" y="18" width="4" height="8" rx="2" fill="rgba(29,185,84,0.7)" />
        </svg>

        <h1 className="text-[24px] font-extrabold text-white tracking-tight">
          <bdi dir="ltr">
            AURA<span className="text-[#1DB954]">.</span>WAV
          </bdi>
        </h1>
        <p className="text-[13px] text-[#A7A7A7] mt-1 font-normal">
          {savedAccounts.length > 0 && !showForm
            ? (isRTL ? 'اختر حسابك للمتابعة' : 'Choose an account to continue')
            : mode === 'signin'
            ? (isRTL ? 'سجّل الدخول إلى مكتبتك' : 'Log in to your library')
            : (isRTL ? 'أنشئ حساباً جديداً' : 'Create your account')}
        </p>
      </motion.div>

      {/* Center Content with Silky GPU Slide/Fade Transitions */}
      <div className="w-full max-w-[360px] mx-auto my-auto py-6">
        <AnimatePresence mode="wait" initial={false}>
          {activePanelKey === 'saved' ? (
            <motion.div
              key="saved-accounts"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.22, ease: APPLE_EASE_SHEET }}
              className="space-y-3"
            >
              <div className="space-y-2 max-h-64 overflow-y-auto no-scrollbar">
                {savedAccounts.map((acc) => (
                  <motion.div
                    key={acc.id}
                    whileTap={{ scale: 0.985 }}
                    onClick={() => handleSelectSaved(acc)}
                    className="w-full p-3.5 rounded-2xl bg-[#151519] hover:bg-[#1C1C22] border border-white/[0.07] flex items-center justify-between gap-3 cursor-pointer transition-colors group"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="w-11 h-11 rounded-full bg-[#24242B] flex items-center justify-center text-white text-sm font-bold shrink-0 overflow-hidden">
                        {acc.avatarUrl ? (
                          <img src={acc.avatarUrl} alt={acc.name} className="w-full h-full object-cover" />
                        ) : (
                          acc.name?.[0]?.toUpperCase() || 'A'
                        )}
                      </div>
                      <div className="text-start min-w-0 flex-1">
                        <span className="text-[14.5px] font-semibold text-white block truncate">
                          {acc.name}
                        </span>
                        <span className="text-[12px] text-[#A7A7A7] block truncate">
                          {acc.email || (acc.isGuest ? (isRTL ? 'ضيف' : 'Guest') : 'Local')}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => handleRemoveSaved(e, acc.id)}
                        className="w-8 h-8 rounded-full text-zinc-500 hover:text-red-400 hover:bg-white/[0.06] flex items-center justify-center transition-colors cursor-pointer"
                        title={isRTL ? 'إزالة من الجهاز' : 'Remove from device'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      <ChevronRight className={`w-4 h-4 text-zinc-400 group-hover:text-white transition-colors ${isRTL ? 'rotate-180' : ''}`} />
                    </div>
                  </motion.div>
                ))}
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.98 }}
                onClick={() => {
                  triggerHaptic('light');
                  setShowForm(true);
                }}
                className="w-full h-12 rounded-full bg-[#18181D] hover:bg-[#222229] border border-white/[0.08] text-white text-[14px] font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <Plus className="w-4 h-4 text-[#1DB954]" />
                <span>{isRTL ? 'استخدام حساب آخر' : 'Use another account'}</span>
              </motion.button>
            </motion.div>
          ) : (
            <motion.div
              key={mode}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.22, ease: APPLE_EASE_SHEET }}
              className="space-y-4"
            >
              {/* Clean Native Segmented Switch (Zero layoutId jank on RTL/LTR) */}
              <div className="w-full p-1 rounded-full bg-[#151519] border border-white/[0.07] grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setMode('signin');
                    setErrorMessage(null);
                  }}
                  className={`py-2 rounded-full text-[13px] font-semibold transition-colors cursor-pointer ${
                    mode === 'signin'
                      ? 'bg-[#282830] text-white'
                      : 'text-[#A7A7A7] hover:text-white'
                  }`}
                >
                  {isRTL ? 'تسجيل الدخول' : 'Log In'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setMode('signup');
                    setErrorMessage(null);
                  }}
                  className={`py-2 rounded-full text-[13px] font-semibold transition-colors cursor-pointer ${
                    mode === 'signup'
                      ? 'bg-[#282830] text-white'
                      : 'text-[#A7A7A7] hover:text-white'
                  }`}
                >
                  {isRTL ? 'حساب جديد' : 'Sign Up'}
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3.5">
                {errorMessage && (
                  <div className="p-3 rounded-xl bg-red-500/12 border border-red-500/25 text-red-200 text-xs font-medium text-center">
                    {errorMessage}
                  </div>
                )}

                {mode === 'signup' && (
                  <div className="space-y-1.5 text-start">
                    <label className="text-[12px] font-semibold text-zinc-300 px-1">
                      {isRTL ? 'الاسم' : 'Name'}
                    </label>
                    <div className="relative flex items-center">
                      <User className="w-4 h-4 text-zinc-500 absolute start-3.5 pointer-events-none" />
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={isRTL ? 'الاسم' : 'Your name'}
                        style={{ fontSize: '16px' }}
                        className="w-full h-12 bg-[#16161B] focus:bg-[#1C1C22] border border-white/[0.08] focus:border-white/30 rounded-xl ps-10 pe-4 text-white placeholder-zinc-500 focus:outline-none transition-colors"
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-1.5 text-start">
                  <label className="text-[12px] font-semibold text-zinc-300 px-1">
                    {mode === 'signup'
                      ? (isRTL ? 'البريد الإلكتروني' : 'Email')
                      : (isRTL ? 'البريد أو اسم المستخدم' : 'Email or username')}
                  </label>
                  <div className="relative flex items-center">
                    <Mail className="w-4 h-4 text-zinc-500 absolute start-3.5 pointer-events-none" />
                    <input
                      type={mode === 'signup' ? 'email' : 'text'}
                      required
                      value={emailOrUsername}
                      onChange={(e) => setEmailOrUsername(e.target.value)}
                      placeholder="name@example.com"
                      style={{ fontSize: '16px' }}
                      className="w-full h-12 bg-[#16161B] focus:bg-[#1C1C22] border border-white/[0.08] focus:border-white/30 rounded-xl ps-10 pe-4 text-white placeholder-zinc-500 focus:outline-none transition-colors"
                    />
                  </div>
                </div>

                <div className="space-y-1.5 text-start">
                  <label className="text-[12px] font-semibold text-zinc-300 px-1">
                    {isRTL ? 'كلمة المرور' : 'Password'}
                  </label>
                  <div className="relative flex items-center">
                    <Lock className="w-4 h-4 text-zinc-500 absolute start-3.5 pointer-events-none" />
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      style={{ fontSize: '16px' }}
                      className="w-full h-12 bg-[#16161B] focus:bg-[#1C1C22] border border-white/[0.08] focus:border-white/30 rounded-xl ps-10 pe-4 text-white placeholder-zinc-500 focus:outline-none transition-colors"
                    />
                  </div>
                </div>

                <motion.button
                  type="submit"
                  disabled={isLoading}
                  whileTap={{ scale: 0.98 }}
                  className="w-full h-12 mt-2 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black font-bold text-[15px] flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-50"
                >
                  {isLoading ? (
                    <Loader2 className="w-4.5 h-4.5 animate-spin" />
                  ) : (
                    <span>
                      {mode === 'signin'
                        ? (isRTL ? 'تسجيل الدخول' : 'Log In')
                        : (isRTL ? 'إنشاء الحساب' : 'Create Account')}
                    </span>
                  )}
                </motion.button>

                {savedAccounts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      setShowForm(false);
                    }}
                    className="w-full py-2 text-xs text-[#A7A7A7] hover:text-white transition-colors cursor-pointer"
                  >
                    {isRTL ? 'العودة إلى الحسابات المحفوظة' : 'Back to saved accounts'}
                  </button>
                )}
              </form>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Bottom Guest Option */}
      <div className="pb-2 flex flex-col items-center text-center">
        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          onClick={handleGuest}
          className="text-[13.5px] font-semibold text-zinc-300 hover:text-white px-6 h-11 rounded-full bg-white/[0.06] hover:bg-white/[0.1] transition-colors cursor-pointer"
        >
          {isRTL ? 'المتابعة كضيف' : 'Continue as Guest'}
        </motion.button>
      </div>
    </motion.div>
  );
};
