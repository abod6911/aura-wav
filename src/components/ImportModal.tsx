import React, { useState, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { usePlayerStore } from '../store/usePlayerStore';
import { pickLocalDirectory, processAudioFiles, ScanProgress } from '../services/fileScanner';
import { FolderOpen, UploadCloud, CheckCircle2, AlertCircle, X, FileAudio } from 'lucide-react';
import confetti from 'canvas-confetti';
import { APPLE_SPRING_SHEET, BACKDROP_VARIANTS, LUXURY_SPRING } from '../utils/motion';

interface ImportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({ isOpen, onClose }) => {
  const importTracks = usePlayerStore((state) => state.importTracks);
  const tracks = usePlayerStore((state) => state.tracks);
  const downloadedTrackIds = usePlayerStore((state) => state.downloadedTrackIds);
  const downloadAllProgress = usePlayerStore((state) => state.downloadAllProgress);
  const cacheAllAvailableTracksOffline = usePlayerStore((state) => state.cacheAllAvailableTracksOffline);

  const [isScanning, setIsScanning] = useState(false);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [importedCount, setImportedCount] = useState<number | null>(null);
  const [importedFolderName, setImportedFolderName] = useState<string>('Liked_Songs');

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);

  const isMobileDevice = typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

  const handleDirectoryPicker = async () => {
    setIsScanning(true);
    setErrorMsg(null);
    setProgress(null);
    setImportedCount(null);

    try {
      const tracks = await pickLocalDirectory((p) => setProgress(p));
      if (tracks.length > 0) {
        const folderName = usePlayerStore.getState().savedFolderName || 'Liked_Songs';
        await importTracks(tracks, folderName);
        setImportedFolderName(folderName);
        setImportedCount(tracks.length);
        confetti({
          particleCount: 80,
          spread: 70,
          origin: { y: 0.6 },
        });
      }
    } catch (err: any) {
      if (err.message === 'DIRECTORY_PICKER_NOT_SUPPORTED') {
        // Trigger fallback based on device
        if (isMobileDevice) {
          filesInputRef.current?.click();
        } else {
          folderInputRef.current?.click();
        }
      } else {
        setErrorMsg('حدث خطأ أثناء قراءة المجلد، يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setIsScanning(false);
    }
  };

  const handlePrimaryClick = () => {
    if (isMobileDevice) {
      filesInputRef.current?.click();
    } else if ('showDirectoryPicker' in window) {
      handleDirectoryPicker();
    } else {
      folderInputRef.current?.click();
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setIsScanning(true);
    setErrorMsg(null);
    setProgress(null);
    setImportedCount(null);

    try {
      const fileList = Array.from(files);
      let detectedFolder = 'Liked_Songs';
      if (fileList[0] && (fileList[0] as any).webkitRelativePath) {
        const rel = (fileList[0] as any).webkitRelativePath;
        if (rel.includes('/')) {
          detectedFolder = rel.split('/')[0];
        }
      }

      const audioFiles = fileList.filter((f) => !f.name.toLowerCase().endsWith('.lrc'));
      const lrcFiles = fileList.filter((f) => f.name.toLowerCase().endsWith('.lrc'));

      const tracks = await processAudioFiles(audioFiles, lrcFiles, (p) => setProgress(p), detectedFolder);
      if (tracks.length > 0) {
        await importTracks(tracks, detectedFolder);
        setImportedFolderName(detectedFolder);
        setImportedCount(tracks.length);
        confetti({
          particleCount: 80,
          spread: 70,
          origin: { y: 0.6 },
        });
      } else {
        setErrorMsg('لم يتم العثور على ملفات صوتية متوافقة.');
      }
    } catch (err) {
      console.warn('Import error:', err);
      setErrorMsg('تعذر استيراد بعض الملفات، تأكد من الصيغ المدعومة.');
    } finally {
      setIsScanning(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="import-modal-root"
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 1 }}
          className="fixed inset-0 z-70 select-none"
        >
      {/* Backdrop (zero stacked backdrop-blur for 120fps Android sheet transitions) */}
      <motion.div
        variants={BACKDROP_VARIANTS}
        initial="hidden"
        animate="visible"
        exit="exit"
        onClick={onClose}
        className="fixed inset-0 bg-black/72 cursor-pointer"
      />

      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={APPLE_SPRING_SHEET}
        className="ios-liquid-sheet fixed bottom-0 inset-x-0 z-70 max-h-[85dvh] sm:max-w-lg sm:mx-auto border-t sm:border border-white/[0.14] rounded-t-[32px] sm:rounded-3xl p-5 sm:p-8 pb-[calc(2.5rem+env(safe-area-inset-bottom,0px))] sm:pb-8 space-y-5 sm:space-y-6 overflow-y-auto"
      >
        {/* iOS Top Drag Pill */}
        <div
          onClick={onClose}
          className="w-10 h-1.5 rounded-full bg-white/25 hover:bg-white/40 mx-auto -mt-1 mb-2 sm:hidden flex-shrink-0 cursor-pointer transition-colors"
        />
        {/* Hidden Folder Input (Desktop) */}
        <input
          ref={folderInputRef}
          type="file"
          // @ts-ignore
          webkitdirectory=""
          directory=""
          multiple
          accept="audio/*,.lrc"
          className="hidden"
          onChange={handleFileInputChange}
        />

        {/* Hidden Multi-File Input (Mobile / iPhone friendly without directory restriction) */}
        <input
          ref={filesInputRef}
          type="file"
          multiple
          accept="audio/*,.mp3,.m4a,.wav,.flac,.aac,.ogg,.lrc"
          className="hidden"
          onChange={handleFileInputChange}
        />

        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
          <h3 className="text-lg font-black text-white">استيراد الأغاني</h3>
          {!isScanning && (
            <motion.button
              type="button"
              whileHover={{ scale: 1.08 }}
              whileTap={{ scale: 0.9 }}
              onClick={onClose}
              className="p-2 rounded-full bg-white/[0.06] hover:bg-white/[0.14] text-zinc-300 hover:text-white transition-colors cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </motion.button>
          )}
        </div>

        {/* Body Content */}
        {!isScanning && importedCount === null && (
          <div className="space-y-3">
            {/* Primary Action Card */}
            <motion.button
              type="button"
              whileHover={{ scale: 1.01 }}
              whileTap={{ scale: 0.98 }}
              transition={LUXURY_SPRING}
              onClick={handlePrimaryClick}
              className="w-full p-7 rounded-2xl border border-dashed border-[#1DB954]/40 hover:border-[#1DB954]/75 bg-[#1DB954]/[0.05] hover:bg-[#1DB954]/[0.09] flex flex-col items-center justify-center text-center cursor-pointer transition-colors group"
            >
              <div className="w-12 h-12 rounded-full bg-[#1DB954]/15 text-[#1DB954] flex items-center justify-center group-hover:scale-110 transition-transform mb-3">
                <UploadCloud className="w-6 h-6" />
              </div>
              <span className="text-sm font-bold text-white">
                {isMobileDevice ? 'اختيار ملفات الأغاني' : 'اختيار مجلد أو ملفات الأغاني'}
              </span>
            </motion.button>

            {/* Clean 2-Button Picker Row */}
            <div className="grid grid-cols-2 gap-2.5">
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => filesInputRef.current?.click()}
                className="py-3 px-4 rounded-xl bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.08] text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <FileAudio className="w-4 h-4 text-[#1DB954]" />
                <span>اختيار ملفات</span>
              </motion.button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => {
                  if ('showDirectoryPicker' in window) {
                    handleDirectoryPicker();
                  } else {
                    folderInputRef.current?.click();
                  }
                }}
                className="py-3 px-4 rounded-xl bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.08] text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <FolderOpen className="w-4 h-4 text-[#1DB954]" />
                <span>اختيار مجلد</span>
              </motion.button>
            </div>

            {tracks.length > 0 && downloadedTrackIds.length < tracks.length && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={async () => {
                  await cacheAllAvailableTracksOffline();
                }}
                disabled={!!downloadAllProgress}
                className="w-full py-3 rounded-xl bg-[#1DB954] hover:bg-[#1ED760] disabled:opacity-50 text-black text-xs font-extrabold transition-colors cursor-pointer shadow-md"
              >
                {downloadAllProgress
                  ? `جاري الحفظ (${downloadAllProgress.current}/${downloadAllProgress.total})`
                  : 'حفظ الأغاني أوفلاين'}
              </motion.button>
            )}

            {errorMsg && (
              <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>
        )}

        {/* Scanning / Ingestion Progress */}
        {isScanning && (
          <div className="py-8 space-y-4 text-center">
            <div className="relative w-14 h-14 mx-auto">
              <div className="absolute inset-0 rounded-full border-4 border-[#1DB954]/20 border-t-[#1DB954] animate-spin" />
              <FolderOpen className="w-6 h-6 text-[#1DB954] absolute inset-0 m-auto" />
            </div>

            <div className="space-y-1">
              <h4 className="font-bold text-white text-sm">جاري الاستيراد...</h4>
              <p className="text-xs text-zinc-400 truncate max-w-xs mx-auto">
                {progress?.currentFileName || '...'}
              </p>
            </div>

            {progress && progress.total > 0 && (
              <div className="space-y-1.5 max-w-xs mx-auto">
                <div className="w-full bg-white/10 rounded-full h-1.5 overflow-hidden">
                  <div
                    className="bg-[#1DB954] h-full rounded-full transition-[width] duration-150"
                    style={{ width: `${Math.round((progress.current / progress.total) * 100)}%` }}
                  />
                </div>
                <div className="text-[11px] text-zinc-400 font-mono tabular-nums">
                  {progress.current} / {progress.total}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Success State */}
        {importedCount !== null && (
          <div className="py-5 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-[#1DB954]/20 text-[#1DB954] flex items-center justify-center mx-auto border border-[#1DB954]/30">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <h4 className="text-base font-bold text-white">تم استيراد {importedCount} أغنية</h4>
              <p className="text-xs text-zinc-400 mt-1">{importedFolderName}</p>
            </div>

            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={onClose}
              className="w-full py-3 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black font-extrabold text-sm transition-colors cursor-pointer"
            >
              تم
            </motion.button>
          </div>
        )}
      </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
