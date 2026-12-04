-- ==============================================================================
-- AuraWave — Supabase Cloud Sync Schema & Security Policies (RLS)
-- مخطط قاعدة البيانات وسياسات الأمان الصارمة لمزامنة AuraWave عبر الأجهزة
-- ==============================================================================
--
-- [تعليمات التشغيل في Supabase / Instructions]:
-- 1. افتح لوحة تحكم مشروعك في Supabase: https://supabase.com/dashboard/project/_/sql
-- 2. الصق كامل هذا الملف في محرر SQL (SQL Editor).
-- 3. اضغط على زر "Run" (تشغيل).
--
-- هذا الملف مصمم ليكون قابلاً للتنفيذ عدة مرات دون أخطاء أو فقدان بيانات (Idempotent).
-- يفعّل Row Level Security (RLS) بشكل صارم على جميع الجداول، لضمان عزل
-- بيانات كل مستخدم عن الآخر بصورة تامة بواسطة (auth.uid() = user_id).
-- ==============================================================================

-- ==============================================================================
-- 0. جدول ملفات المستخدمين (User Profiles) + إنشاء تلقائي عند التسجيل
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.user_profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    name TEXT NOT NULL DEFAULT '',
    avatar_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own profile" ON public.user_profiles;
CREATE POLICY "Users can view own profile"
    ON public.user_profiles FOR SELECT
    USING ((select auth.uid()) = id);

DROP POLICY IF EXISTS "Users can insert own profile" ON public.user_profiles;
CREATE POLICY "Users can insert own profile"
    ON public.user_profiles FOR INSERT
    WITH CHECK ((select auth.uid()) = id);

DROP POLICY IF EXISTS "Users can update own profile" ON public.user_profiles;
CREATE POLICY "Users can update own profile"
    ON public.user_profiles FOR UPDATE
    USING ((select auth.uid()) = id)
    WITH CHECK ((select auth.uid()) = id);

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO public.user_profiles (id, email, name, avatar_url)
    VALUES (
        NEW.id,
        NEW.email,
        COALESCE(NEW.raw_user_meta_data->>'name', split_part(COALESCE(NEW.email, 'user'), '@', 1)),
        NEW.raw_user_meta_data->>'avatar_url'
    )
    ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        name = COALESCE(NULLIF(EXCLUDED.name, ''), public.user_profiles.name),
        updated_at = timezone('utc'::text, now());
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 1. جدول المفضلة السحابية (User Favorites)
CREATE TABLE IF NOT EXISTS public.user_favorites (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    PRIMARY KEY (user_id, track_id)
);

-- فهارس تسريع الاستعلام للمفضلة
CREATE INDEX IF NOT EXISTS idx_user_favorites_user_id 
    ON public.user_favorites(user_id);

CREATE INDEX IF NOT EXISTS idx_user_favorites_created_at 
    ON public.user_favorites(user_id, created_at DESC);

-- تفعيل سياسات الأمان (RLS)
ALTER TABLE public.user_favorites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own favorites" ON public.user_favorites;
CREATE POLICY "Users can view their own favorites"
    ON public.user_favorites FOR SELECT
    USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can insert their own favorites" ON public.user_favorites;
CREATE POLICY "Users can insert their own favorites"
    ON public.user_favorites FOR INSERT
    WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can delete their own favorites" ON public.user_favorites;
CREATE POLICY "Users can delete their own favorites"
    ON public.user_favorites FOR DELETE
    USING ((select auth.uid()) = user_id);


-- 2. جدول قوائم التشغيل السحابية (User Playlists)
CREATE TABLE IF NOT EXISTS public.user_playlists (
    id TEXT NOT NULL,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    track_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    PRIMARY KEY (user_id, id)
);

-- فهارس تسريع الاستعلام لقوائم التشغيل
CREATE INDEX IF NOT EXISTS idx_user_playlists_user_id 
    ON public.user_playlists(user_id);

CREATE INDEX IF NOT EXISTS idx_user_playlists_updated_at 
    ON public.user_playlists(user_id, updated_at DESC);

-- تفعيل سياسات الأمان (RLS)
ALTER TABLE public.user_playlists ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own playlists" ON public.user_playlists;
CREATE POLICY "Users can view their own playlists"
    ON public.user_playlists FOR SELECT
    USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can insert their own playlists" ON public.user_playlists;
CREATE POLICY "Users can insert their own playlists"
    ON public.user_playlists FOR INSERT
    WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can update their own playlists" ON public.user_playlists;
CREATE POLICY "Users can update their own playlists"
    ON public.user_playlists FOR UPDATE
    USING ((select auth.uid()) = user_id)
    WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can delete their own playlists" ON public.user_playlists;
CREATE POLICY "Users can delete their own playlists"
    ON public.user_playlists FOR DELETE
    USING ((select auth.uid()) = user_id);


-- 3. جدول سجل الاستماع السحابي (User History)
CREATE TABLE IF NOT EXISTS public.user_history (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL,
    played_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    PRIMARY KEY (user_id, track_id)
);

-- فهارس تسريع الاستعلام للسجل
CREATE INDEX IF NOT EXISTS idx_user_history_user_played 
    ON public.user_history(user_id, played_at DESC);

-- تفعيل سياسات الأمان (RLS)
ALTER TABLE public.user_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own history" ON public.user_history;
CREATE POLICY "Users can view their own history"
    ON public.user_history FOR SELECT
    USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can insert/update their own history" ON public.user_history;
CREATE POLICY "Users can insert/update their own history"
    ON public.user_history FOR INSERT
    WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can update their own history" ON public.user_history;
CREATE POLICY "Users can update their own history"
    ON public.user_history FOR UPDATE
    USING ((select auth.uid()) = user_id)
    WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can delete their own history" ON public.user_history;
CREATE POLICY "Users can delete their own history"
    ON public.user_history FOR DELETE
    USING ((select auth.uid()) = user_id);


-- 4. جدول إعدادات الصوت والتطبيق السحابية (User Settings)
CREATE TABLE IF NOT EXISTS public.user_settings (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    eq_gains JSONB DEFAULT '[0,0,0,0,0]'::jsonb,
    eq_preset TEXT DEFAULT 'flat',
    automix_duration NUMERIC DEFAULT 6,
    automix_style TEXT DEFAULT 'fade',
    shuffle BOOLEAN DEFAULT false,
    repeat_mode TEXT DEFAULT 'off',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- ترقية آمنة للقيمة الافتراضية لعدد نطاقات المعادل (5 نطاقات) في الجداول المنشأة مسبقاً
ALTER TABLE public.user_settings
    ALTER COLUMN eq_gains SET DEFAULT '[0,0,0,0,0]'::jsonb;

-- تفعيل سياسات الأمان (RLS)
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own settings" ON public.user_settings;
CREATE POLICY "Users can view their own settings"
    ON public.user_settings FOR SELECT
    USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can insert their own settings" ON public.user_settings;
CREATE POLICY "Users can insert their own settings"
    ON public.user_settings FOR INSERT
    WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can update their own settings" ON public.user_settings;
CREATE POLICY "Users can update their own settings"
    ON public.user_settings FOR UPDATE
    USING ((select auth.uid()) = user_id)
    WITH CHECK ((select auth.uid()) = user_id);


-- ==============================================================================
-- 5. جدول مكتبة المسارات السحابية (Cloud Tracks)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.tracks (
    id TEXT PRIMARY KEY,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
    title TEXT NOT NULL,
    artist TEXT NOT NULL DEFAULT 'Unknown Artist',
    album TEXT NOT NULL DEFAULT 'Single',
    duration NUMERIC NOT NULL DEFAULT 0,
    audio_url TEXT NOT NULL,
    cover_url TEXT,
    lyrics TEXT,
    synced_lyrics JSONB,
    bpm NUMERIC,
    key TEXT,
    genre TEXT,
    year TEXT,
    track_number INTEGER,
    file_name TEXT,
    file_size BIGINT,
    dominant_color TEXT,
    accent_color TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_tracks_created_at
    ON public.tracks(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tracks_user_id
    ON public.tracks(user_id);

ALTER TABLE public.tracks ENABLE ROW LEVEL SECURITY;

-- القراءة متاحة لتشغيل المكتبة السحابية، بينما الإضافة والتعديل والحذف محصورة بالمالك/الرافع المصرح له
DROP POLICY IF EXISTS "Anyone can read cloud tracks for playback" ON public.tracks;
CREATE POLICY "Anyone can read cloud tracks for playback"
    ON public.tracks FOR SELECT
    USING (true);

DROP POLICY IF EXISTS "Authenticated uploaders can insert own cloud tracks" ON public.tracks;
CREATE POLICY "Authenticated uploaders can insert own cloud tracks"
    ON public.tracks FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() IS NOT NULL AND (select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Authenticated uploaders can update own cloud tracks" ON public.tracks;
CREATE POLICY "Authenticated uploaders can update own cloud tracks"
    ON public.tracks FOR UPDATE
    TO authenticated
    USING (auth.uid() IS NOT NULL AND (select auth.uid()) = user_id)
    WITH CHECK (auth.uid() IS NOT NULL AND (select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Authenticated uploaders can delete own cloud tracks" ON public.tracks;
CREATE POLICY "Authenticated uploaders can delete own cloud tracks"
    ON public.tracks FOR DELETE
    TO authenticated
    USING (auth.uid() IS NOT NULL AND (select auth.uid()) = user_id);


-- ==============================================================================
-- 6. حاويات التخزين السحابي وسياسات الأمان (Storage Buckets & storage.objects RLS)
-- ==============================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES
    ('songs', 'songs', true),
    ('covers', 'covers', true)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Public read access for songs and covers" ON storage.objects;
CREATE POLICY "Public read access for songs and covers"
    ON storage.objects FOR SELECT
    USING (bucket_id IN ('songs', 'covers'));

DROP POLICY IF EXISTS "Authenticated users can upload to own songs/covers path" ON storage.objects;
CREATE POLICY "Authenticated users can upload to own songs/covers path"
    ON storage.objects FOR INSERT
    TO authenticated
    WITH CHECK (
        bucket_id IN ('songs', 'covers')
        AND (storage.foldername(name))[1] = (select auth.uid()::text)
    );

DROP POLICY IF EXISTS "Authenticated users can update own songs/covers objects" ON storage.objects;
CREATE POLICY "Authenticated users can update own songs/covers objects"
    ON storage.objects FOR UPDATE
    TO authenticated
    USING (
        bucket_id IN ('songs', 'covers')
        AND (storage.foldername(name))[1] = (select auth.uid()::text)
    )
    WITH CHECK (
        bucket_id IN ('songs', 'covers')
        AND (storage.foldername(name))[1] = (select auth.uid()::text)
    );

DROP POLICY IF EXISTS "Authenticated users can delete own songs/covers objects" ON storage.objects;
CREATE POLICY "Authenticated users can delete own songs/covers objects"
    ON storage.objects FOR DELETE
    TO authenticated
    USING (
        bucket_id IN ('songs', 'covers')
        AND (storage.foldername(name))[1] = (select auth.uid()::text)
    );


-- ==============================================================================
-- 7. قوائم التشغيل التعاونية والمشاركة الفورية (Realtime Collaborative Playlists)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.shared_playlists (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    share_code TEXT UNIQUE NOT NULL,
    is_public BOOLEAN NOT NULL DEFAULT false,
    allow_collaborators BOOLEAN NOT NULL DEFAULT true,
    track_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.playlist_collaborators (
    playlist_id UUID NOT NULL REFERENCES public.shared_playlists(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
    display_name TEXT,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    PRIMARY KEY (playlist_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_shared_playlists_owner_id
    ON public.shared_playlists(owner_id);

CREATE INDEX IF NOT EXISTS idx_playlist_collaborators_user_id
    ON public.playlist_collaborators(user_id);

-- دوال مساعدة آمنة لمنع التكرار الحلقي في سياسات RLS (Recursion-safe RLS helpers)
CREATE OR REPLACE FUNCTION public.is_shared_playlist_owner(p_playlist_id UUID, p_user_id UUID)
RETURNS BOOLEAN AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.shared_playlists sp
        WHERE sp.id = p_playlist_id AND sp.owner_id = p_user_id
    );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, auth;

CREATE OR REPLACE FUNCTION public.is_shared_playlist_member(p_playlist_id UUID, p_user_id UUID)
RETURNS BOOLEAN AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.playlist_collaborators pc
        WHERE pc.playlist_id = p_playlist_id AND pc.user_id = p_user_id
    );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, auth;

CREATE OR REPLACE FUNCTION public.is_shared_playlist_editor(p_playlist_id UUID, p_user_id UUID)
RETURNS BOOLEAN AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.playlist_collaborators pc
        WHERE pc.playlist_id = p_playlist_id
          AND pc.user_id = p_user_id
          AND pc.role IN ('owner', 'editor')
    );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, auth;

ALTER TABLE public.shared_playlists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.playlist_collaborators ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view accessible shared playlists" ON public.shared_playlists;
CREATE POLICY "Users can view accessible shared playlists"
    ON public.shared_playlists FOR SELECT
    USING (
        is_public = true
        OR owner_id = (select auth.uid())
        OR public.is_shared_playlist_member(id, (select auth.uid()))
    );

DROP POLICY IF EXISTS "Owners can create shared playlists" ON public.shared_playlists;
CREATE POLICY "Owners can create shared playlists"
    ON public.shared_playlists FOR INSERT
    TO authenticated
    WITH CHECK (owner_id = (select auth.uid()));

DROP POLICY IF EXISTS "Owners or editors can update shared playlists" ON public.shared_playlists;
CREATE POLICY "Owners or editors can update shared playlists"
    ON public.shared_playlists FOR UPDATE
    TO authenticated
    USING (
        owner_id = (select auth.uid())
        OR (
            allow_collaborators = true
            AND public.is_shared_playlist_editor(id, (select auth.uid()))
        )
    )
    WITH CHECK (
        owner_id = (select auth.uid())
        OR (
            allow_collaborators = true
            AND public.is_shared_playlist_editor(id, (select auth.uid()))
        )
    );

DROP POLICY IF EXISTS "Owners can delete shared playlists" ON public.shared_playlists;
CREATE POLICY "Owners can delete shared playlists"
    ON public.shared_playlists FOR DELETE
    TO authenticated
    USING (owner_id = (select auth.uid()));

DROP POLICY IF EXISTS "Members or owners can view playlist collaborators" ON public.playlist_collaborators;
CREATE POLICY "Members or owners can view playlist collaborators"
    ON public.playlist_collaborators FOR SELECT
    TO authenticated
    USING (
        user_id = (select auth.uid())
        OR public.is_shared_playlist_owner(playlist_id, (select auth.uid()))
        OR public.is_shared_playlist_member(playlist_id, (select auth.uid()))
    );

DROP POLICY IF EXISTS "Owners can remove playlist collaborators" ON public.playlist_collaborators;
CREATE POLICY "Owners can remove playlist collaborators"
    ON public.playlist_collaborators FOR DELETE
    TO authenticated
    USING (
        user_id = (select auth.uid())
        OR public.is_shared_playlist_owner(playlist_id, (select auth.uid()))
    );

CREATE OR REPLACE FUNCTION public.join_shared_playlist(
    p_share_code TEXT,
    p_display_name TEXT DEFAULT NULL
)
RETURNS public.shared_playlists AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_code TEXT := UPPER(TRIM(COALESCE(p_share_code, '')));
    v_playlist public.shared_playlists;
    v_role TEXT;
    v_safe_name TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required to join a collaborative playlist';
    END IF;

    IF v_code = '' THEN
        RAISE EXCEPTION 'Share code is required';
    END IF;

    SELECT * INTO v_playlist
    FROM public.shared_playlists
    WHERE share_code = v_code
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Shared playlist not found';
    END IF;

    v_role := CASE
        WHEN v_playlist.owner_id = v_uid THEN 'owner'
        WHEN v_playlist.allow_collaborators THEN 'editor'
        ELSE 'viewer'
    END;

    v_safe_name := LEFT(
        COALESCE(
            NULLIF(TRIM(split_part(COALESCE(p_display_name, ''), '@', 1)), ''),
            'Collaborator'
        ),
        28
    );

    INSERT INTO public.playlist_collaborators (playlist_id, user_id, role, display_name)
    VALUES (v_playlist.id, v_uid, v_role, v_safe_name)
    ON CONFLICT (playlist_id, user_id) DO UPDATE SET
        role = CASE
            WHEN public.playlist_collaborators.role = 'owner' THEN 'owner'
            ELSE EXCLUDED.role
        END,
        display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), public.playlist_collaborators.display_name);

    RETURN v_playlist;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth;

GRANT EXECUTE ON FUNCTION public.join_shared_playlist(TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.enforce_shared_playlist_editor_scope()
RETURNS TRIGGER AS $$
BEGIN
    IF auth.uid() IS DISTINCT FROM OLD.owner_id THEN
        IF NEW.owner_id IS DISTINCT FROM OLD.owner_id
           OR NEW.share_code IS DISTINCT FROM OLD.share_code
           OR NEW.is_public IS DISTINCT FROM OLD.is_public
           OR NEW.allow_collaborators IS DISTINCT FROM OLD.allow_collaborators
           OR NEW.name IS DISTINCT FROM OLD.name
           OR NEW.description IS DISTINCT FROM OLD.description THEN
            RAISE EXCEPTION 'Collaborators may only modify track_ids';
        END IF;
    END IF;
    NEW.updated_at := timezone('utc'::text, now());
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public, auth;

DROP TRIGGER IF EXISTS trg_enforce_shared_playlist_editor_scope ON public.shared_playlists;
CREATE TRIGGER trg_enforce_shared_playlist_editor_scope
    BEFORE UPDATE ON public.shared_playlists
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_shared_playlist_editor_scope();

-- ==============================================================================
-- انتهى المخطط بنجاح / Schema setup completed successfully.
-- ==============================================================================
