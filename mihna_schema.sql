-- =========================================================================
-- 1. دالة التحقق من صلاحيات الأدمن (تعتمد على app_metadata الآمنة في JWT)
-- =========================================================================
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false);
$$;

-- =========================================================================
-- 2. الجداول الأساسية مع القيود (Constraints) وحقول الملكية
-- =========================================================================

-- جدول العمال / مقدمي الخدمة
CREATE TABLE IF NOT EXISTS public.workers (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  owner_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  city TEXT NOT NULL,
  experience INT NOT NULL CHECK (experience >= 0),
  salary_sar INT NOT NULL CHECK (salary_sar > 0),
  rating NUMERIC(2,1) NOT NULL DEFAULT 5.0 CHECK (rating >= 0.0 AND rating <= 5.0),
  phone_private TEXT NOT NULL,
  photo_url TEXT,
  photo_path TEXT,
  education TEXT,
  skills TEXT[] DEFAULT '{}',
  bio TEXT,
  available BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.workers
  ADD COLUMN IF NOT EXISTS photo_path TEXT;

-- View عامة للعمال المعتمدين فقط (بدون رقم الهاتف الخاص أو owner_id أو photo_path)
CREATE OR REPLACE VIEW public.workers_public AS
SELECT
  id, name, title, category, city, experience, salary_sar,
  rating, photo_url, education, skills, bio, available, status, created_at
FROM public.workers
WHERE status = 'approved';

GRANT SELECT ON public.workers_public TO anon, authenticated;

-- جدول الوظائف
CREATE TABLE IF NOT EXISTS public.jobs (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  owner_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  business_type TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  city TEXT NOT NULL,
  vacancies INT NOT NULL DEFAULT 1 CHECK (vacancies > 0),
  salary_sar INT NOT NULL CHECK (salary_sar > 0),
  phone_private TEXT NOT NULL,
  benefits TEXT[] DEFAULT '{}',
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- جدول طلبات التوظيف (التقديم على الوظائف)
CREATE TABLE IF NOT EXISTS public.applications (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  job_id UUID REFERENCES public.jobs(id) ON DELETE CASCADE,
  job_title TEXT NOT NULL,
  company_name TEXT NOT NULL,
  applicant_name TEXT NOT NULL,
  applicant_city TEXT NOT NULL,
  applicant_phone TEXT NOT NULL,
  experience INT NOT NULL DEFAULT 0 CHECK (experience >= 0),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- جدول الطلبات والمدفوعات (توظيف عامل عبر باقة)
CREATE TABLE IF NOT EXISTS public.orders (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  worker_id UUID REFERENCES public.workers(id) ON DELETE SET NULL,
  worker_name TEXT NOT NULL,
  employer_name TEXT NOT NULL,
  employer_city TEXT NOT NULL,
  employer_phone TEXT NOT NULL,
  package_name TEXT NOT NULL,
  amount_sar INT NOT NULL CHECK (amount_sar > 0),
  payment_method TEXT NOT NULL,
  receipt_ref TEXT,
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review', 'paid', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =========================================================================
-- 3. الفهارس (Indexes)
-- =========================================================================
CREATE INDEX IF NOT EXISTS idx_workers_status_city_cat ON public.workers(status, city, category);
CREATE INDEX IF NOT EXISTS idx_workers_owner_id ON public.workers(owner_id);

CREATE INDEX IF NOT EXISTS idx_jobs_status_city_cat ON public.jobs(status, city, category);
CREATE INDEX IF NOT EXISTS idx_jobs_owner_id ON public.jobs(owner_id);

CREATE INDEX IF NOT EXISTS idx_applications_job_id ON public.applications(job_id);
CREATE INDEX IF NOT EXISTS idx_orders_worker_id ON public.orders(worker_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders(status);

-- =========================================================================
-- 4. دوال وTriggers حماية الحقول الحساسة عند التعديل
-- =========================================================================
CREATE OR REPLACE FUNCTION public.protect_worker_sensitive_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.rating IS DISTINCT FROM OLD.rating THEN
    RAISE EXCEPTION 'غير مسموح بتعديل الحقول المحمية (id, owner_id, created_at, rating).';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'pending' THEN
    RAISE EXCEPTION 'لا يمكنك اعتماد إعلانك بنفسك.';
  END IF;

  IF OLD.status = 'approved' THEN
    NEW.status := 'pending';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_worker_sensitive_fields ON public.workers;
CREATE TRIGGER trg_protect_worker_sensitive_fields
  BEFORE UPDATE ON public.workers
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_worker_sensitive_fields();

CREATE OR REPLACE FUNCTION public.protect_job_owner_field()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'غير مسموح بتعديل ملكية الوظيفة.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_job_owner_field ON public.jobs;
CREATE TRIGGER trg_protect_job_owner_field
  BEFORE UPDATE ON public.jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_job_owner_field();

-- =========================================================================
-- 5. تفعيل RLS وسياسات الأمان
-- =========================================================================
ALTER TABLE public.workers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

-- --- سياسات workers ---
DROP POLICY IF EXISTS "Anyone can register a worker" ON public.workers;
CREATE POLICY "Anyone can register a worker"
  ON public.workers FOR INSERT TO anon, authenticated
  WITH CHECK (
    status = 'pending'
    AND rating = 5.0
    AND (owner_id IS NULL OR owner_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owner can read own worker profile" ON public.workers;
CREATE POLICY "Owner can read own worker profile"
  ON public.workers FOR SELECT TO authenticated
  USING (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Owner can update own worker profile" ON public.workers;
CREATE POLICY "Owner can update own worker profile"
  ON public.workers FOR UPDATE TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Owner can delete own worker profile" ON public.workers;
CREATE POLICY "Owner can delete own worker profile"
  ON public.workers FOR DELETE TO authenticated
  USING (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Admin full access on workers" ON public.workers;
CREATE POLICY "Admin full access on workers"
  ON public.workers FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- --- سياسات jobs ---
DROP POLICY IF EXISTS "Public can read active jobs" ON public.jobs;
CREATE POLICY "Public can read active jobs"
  ON public.jobs FOR SELECT TO anon, authenticated
  USING (status = 'active');

DROP POLICY IF EXISTS "Owner can read own jobs" ON public.jobs;
CREATE POLICY "Owner can read own jobs"
  ON public.jobs FOR SELECT TO authenticated
  USING (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Anyone can post a job" ON public.jobs;
CREATE POLICY "Anyone can post a job"
  ON public.jobs FOR INSERT TO anon, authenticated
  WITH CHECK (
    status = 'active'
    AND (owner_id IS NULL OR owner_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owner can update own job" ON public.jobs;
CREATE POLICY "Owner can update own job"
  ON public.jobs FOR UPDATE TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Owner can delete own job" ON public.jobs;
CREATE POLICY "Owner can delete own job"
  ON public.jobs FOR DELETE TO authenticated
  USING (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Admin full access on jobs" ON public.jobs;
CREATE POLICY "Admin full access on jobs"
  ON public.jobs FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- --- سياسات applications ---
DROP POLICY IF EXISTS "Anyone can apply to a job" ON public.applications;
CREATE POLICY "Anyone can apply to a job"
  ON public.applications FOR INSERT TO anon, authenticated
  WITH CHECK (experience >= 0);

DROP POLICY IF EXISTS "Admin can read applications" ON public.applications;
DROP POLICY IF EXISTS "Admin full access on applications" ON public.applications;
CREATE POLICY "Admin full access on applications"
  ON public.applications FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- --- سياسات orders ---
DROP POLICY IF EXISTS "Anyone can submit an order" ON public.orders;
CREATE POLICY "Anyone can submit an order"
  ON public.orders FOR INSERT TO anon, authenticated
  WITH CHECK (
    status = 'pending_review'
    AND amount_sar > 0
  );

DROP POLICY IF EXISTS "Admin full access on orders" ON public.orders;
CREATE POLICY "Admin full access on orders"
  ON public.orders FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- =========================================================================
-- 6. إعداد تخزين الصور (Storage: worker-photos)
-- =========================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'worker-photos',
  'worker-photos',
  true,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Public read worker photos" ON storage.objects;
CREATE POLICY "Public read worker photos"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'worker-photos');

DROP POLICY IF EXISTS "Anyone can upload worker photos" ON storage.objects;
CREATE POLICY "Anyone can upload worker photos"
  ON storage.objects FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id = 'worker-photos');

DROP POLICY IF EXISTS "Owner can delete own worker photos" ON storage.objects;
CREATE POLICY "Owner can delete own worker photos"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'worker-photos'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Admin can manage worker photos" ON storage.objects;
CREATE POLICY "Admin can manage worker photos"
  ON storage.objects FOR ALL TO authenticated
  USING (bucket_id = 'worker-photos' AND public.is_admin())
  WITH CHECK (bucket_id = 'worker-photos' AND public.is_admin());
