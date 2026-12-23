export const MIHNA_CONFIG = Object.freeze({
  supabaseUrl: 'https://bcxwdrqsblqafytzopfu.supabase.co',
  supabaseAnonKey: 'sb_publishable_N9v55kRYCyd36M1HjkvusA_E43rH2jB',
  workerPhotosBucket: 'worker-photos',
  maxPhotoBytes: 5 * 1024 * 1024, // 5 MB
  allowedPhotoTypes: Object.freeze(['image/jpeg', 'image/png', 'image/webp']),
  storageKey: 'mihna_session_v1',
  requestTimeoutMs: 10000,
});

function createSupabaseClient() {
  const sdk = globalThis.supabase;
  if (!sdk || typeof sdk.createClient !== 'function') {
    return {
      client: null,
      error: new Error('مكتبة Supabase JS غير محمّلة في الصفحة (window.supabase غير متاح).'),
    };
  }

  try {
    const client = sdk.createClient(
      MIHNA_CONFIG.supabaseUrl,
      MIHNA_CONFIG.supabaseAnonKey,
      {
        auth: {
          persistSession: true,
          storageKey: MIHNA_CONFIG.storageKey,
        },
      }
    );
    return { client, error: null };
  } catch (err) {
    return {
      client: null,
      error: err instanceof Error ? err : new Error('تعذر تهيئة عميل Supabase.'),
    };
  }
}

export const { client: supabaseClient, error: supabaseInitError } = createSupabaseClient();

function ensureOnlineAndClient() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('لا يوجد اتصال بالإنترنت حالياً.');
  }
  if (!supabaseClient) {
    throw supabaseInitError || new Error('عميل Supabase غير مهيأ.');
  }
  return supabaseClient;
}

function getAuthClient() {
  const client = ensureOnlineAndClient();
  if (!client.auth) {
    throw new Error('تعذر الوصول إلى خدمة المصادقة (Supabase Auth).');
  }
  return client.auth;
}

async function withTimeout(promiseFactory, timeoutMs = MIHNA_CONFIG.requestTimeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await promiseFactory(controller.signal);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('انتهت مهلة الاتصال بالخادم. تحقق من جودة الشبكة وأعد المحاولة.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// =========================================================================
// 1. دوال المصادقة (Auth)
// =========================================================================
export async function signUpWithEmail(email, password, metadata = {}) {
  const auth = getAuthClient();
  const { data, error } = await auth.signUp({
    email: email.trim(),
    password,
    options: {
      data: metadata,
    },
  });
  if (error) throw error;
  return data;
}

export async function signInWithEmail(email, password) {
  const auth = getAuthClient();
  const { data, error } = await auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw error;
  return data;
}

export async function signOut() {
  const auth = getAuthClient();
  const { error } = await auth.signOut();
  if (error) throw error;
}

export async function getSession() {
  const auth = getAuthClient();
  const { data, error } = await auth.getSession();
  if (error) throw error;
  return data.session ?? null;
}

export async function getCurrentUser() {
  const auth = getAuthClient();
  const { data, error } = await auth.getUser();
  if (error) throw error;
  return data.user ?? null;
}

export function onAuthStateChange(callback) {
  const auth = getAuthClient();
  const { data } = auth.onAuthStateChange((event, session) => {
    callback(event, session);
  });
  return data.subscription;
}

export async function sendPasswordReset(email, redirectTo) {
  const auth = getAuthClient();
  const options = redirectTo ? { redirectTo } : undefined;
  const { data, error } = await auth.resetPasswordForEmail(email.trim(), options);
  if (error) throw error;
  return data;
}

export async function updatePassword(newPassword) {
  const auth = getAuthClient();
  const { data, error } = await auth.updateUser({ password: newPassword });
  if (error) throw error;
  return data;
}

export async function updateUserMetadata(metadata = {}) {
  const auth = getAuthClient();
  const { data, error } = await auth.updateUser({ data: metadata });
  if (error) throw error;
  return data;
}

export async function isCurrentUserAdmin() {
  const user = await getCurrentUser();
  return user?.app_metadata?.role === 'admin';
}

// =========================================================================
// 2. تخزين الصور (Storage: worker-photos)
// =========================================================================
export async function uploadWorkerPhoto(file, folder = null) {
  const client = ensureOnlineAndClient();

  if (!MIHNA_CONFIG.allowedPhotoTypes.includes(file.type)) {
    throw new Error('نوع الصورة غير مدعوم. المسموح: JPEG, PNG, WebP.');
  }
  if (file.size > MIHNA_CONFIG.maxPhotoBytes) {
    throw new Error('حجم الصورة يتجاوز الحد المسموح (5 ميجابايت).');
  }

  const user = await getCurrentUser().catch(() => null);
  const resolvedFolder = folder ?? (user ? user.id : 'submissions');

  const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
  const uniqueName = `${Date.now()}-${crypto.randomUUID()}.${ext}`;
  const path = `${resolvedFolder}/${uniqueName}`;

  const { error } = await client.storage
    .from(MIHNA_CONFIG.workerPhotosBucket)
    .upload(path, file, { contentType: file.type, upsert: false });

  if (error) throw error;

  const { data } = client.storage
    .from(MIHNA_CONFIG.workerPhotosBucket)
    .getPublicUrl(path);

  return { path, publicUrl: data.publicUrl };
}

export async function deleteWorkerPhoto(paths) {
  const client = ensureOnlineAndClient();
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
  if (!list.length) return [];

  const { data, error } = await client.storage
    .from(MIHNA_CONFIG.workerPhotosBucket)
    .remove(list);
  if (error) throw error;
  return data;
}

// =========================================================================
// 3. العمال (workers_public / workers + صلاحيات المالك)
// =========================================================================
export async function fetchPublicWorkers({ limit = 5, city, category } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { data: null, error: 'لا يوجد اتصال بالإنترنت حالياً.' };
  }
  if (!supabaseClient) {
    return {
      data: null,
      error: supabaseInitError ? supabaseInitError.message : 'عميل Supabase غير مهيأ.',
    };
  }

  try {
    const { data, error } = await withTimeout(async (signal) => {
      let query = supabaseClient
        .from('workers_public')
        .select('id, name, title, category, city, experience, salary_sar, rating, photo_url, education, skills, bio, available, status, created_at')
        .order('created_at', { ascending: false })
        .limit(limit)
        .abortSignal(signal);

      if (city) query = query.eq('city', city);
      if (category) query = query.eq('category', category);
      return await query;
    });

    if (error) return { data: null, error: error.message || 'فشل جلب بيانات العمال.' };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'خطأ شبكي غير متوقع.' };
  }
}

export async function registerWorker(payload) {
  const client = ensureOnlineAndClient();
  const user = await getCurrentUser().catch(() => null);

  const row = {
    owner_id: user?.id ?? null,
    name: payload.name.trim(),
    title: payload.title.trim(),
    category: payload.category.trim(),
    city: payload.city.trim(),
    experience: Number(payload.experience),
    salary_sar: Number(payload.salary_sar),
    rating: 5.0,
    phone_private: payload.phone_private.trim(),
    photo_url: payload.photo_url ?? null,
    photo_path: payload.photo_path ?? null,
    education: payload.education ?? null,
    skills: Array.isArray(payload.skills) ? payload.skills : [],
    bio: payload.bio ?? null,
    available: payload.available ?? true,
    status: 'pending',
  };

  const { error } = await withTimeout((signal) =>
    client.from('workers').insert(row).abortSignal(signal)
  );
  if (error) throw error;
  return { submitted: true, status: 'pending' };
}

export async function fetchMyWorkers() {
  const client = ensureOnlineAndClient();
  const user = await getCurrentUser();
  if (!user) throw new Error('يجب تسجيل الدخول لعرض إعلاناتك.');

  const { data, error } = await withTimeout((signal) =>
    client
      .from('workers')
      .select('*')
      .eq('owner_id', user.id)
      .order('created_at', { ascending: false })
      .abortSignal(signal)
  );
  if (error) throw error;
  return data;
}

export async function updateMyWorker(workerId, patch) {
  const client = ensureOnlineAndClient();
  const user = await getCurrentUser();
  if (!user) throw new Error('يجب تسجيل الدخول لتعديل الإعلان.');

  const safePatch = {
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
    ...(patch.category !== undefined ? { category: patch.category.trim() } : {}),
    ...(patch.city !== undefined ? { city: patch.city.trim() } : {}),
    ...(patch.experience !== undefined ? { experience: Number(patch.experience) } : {}),
    ...(patch.salary_sar !== undefined ? { salary_sar: Number(patch.salary_sar) } : {}),
    ...(patch.phone_private !== undefined ? { phone_private: patch.phone_private.trim() } : {}),
    ...(patch.photo_url !== undefined ? { photo_url: patch.photo_url } : {}),
    ...(patch.photo_path !== undefined ? { photo_path: patch.photo_path } : {}),
    ...(patch.education !== undefined ? { education: patch.education } : {}),
    ...(patch.skills !== undefined ? { skills: patch.skills } : {}),
    ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
    ...(patch.available !== undefined ? { available: Boolean(patch.available) } : {}),
  };

  const { data, error } = await withTimeout((signal) =>
    client
      .from('workers')
      .update(safePatch)
      .eq('id', workerId)
      .eq('owner_id', user.id)
      .select()
      .single()
      .abortSignal(signal)
  );
  if (error) throw error;
  return data;
}

export async function deleteMyWorker(workerId, photoPath = null) {
  const client = ensureOnlineAndClient();
  const user = await getCurrentUser();
  if (!user) throw new Error('يجب تسجيل الدخول لحذف الإعلان.');

  let resolvedPhotoPath = photoPath;
  if (!resolvedPhotoPath) {
    const { data: existing } = await client
      .from('workers')
      .select('photo_path')
      .eq('id', workerId)
      .eq('owner_id', user.id)
      .maybeSingle();
    resolvedPhotoPath = existing?.photo_path ?? null;
  }

  const { error } = await withTimeout((signal) =>
    client
      .from('workers')
      .delete()
      .eq('id', workerId)
      .eq('owner_id', user.id)
      .abortSignal(signal)
  );
  if (error) throw error;

  if (resolvedPhotoPath && resolvedPhotoPath.startsWith(`${user.id}/`)) {
    await deleteWorkerPhoto(resolvedPhotoPath).catch(() => null);
  }
  return { deleted: true, id: workerId };
}

// =========================================================================
// 4. الوظائف (jobs + صلاحيات المالك)
// =========================================================================
export async function fetchActiveJobs({ limit = 20, city, category } = {}) {
  const client = ensureOnlineAndClient();
  const { data, error } = await withTimeout(async (signal) => {
    let query = client
      .from('jobs')
      .select('id, company_name, business_type, title, category, city, vacancies, salary_sar, benefits, description, status, created_at')
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(limit)
      .abortSignal(signal);

    if (city) query = query.eq('city', city);
    if (category) query = query.eq('category', category);
    return await query;
  });
  if (error) throw error;
  return data;
}

export async function postJob(payload) {
  const client = ensureOnlineAndClient();
  const user = await getCurrentUser().catch(() => null);

  const row = {
    owner_id: user?.id ?? null,
    company_name: payload.company_name.trim(),
    business_type: payload.business_type.trim(),
    title: payload.title.trim(),
    category: payload.category.trim(),
    city: payload.city.trim(),
    vacancies: Number(payload.vacancies ?? 1),
    salary_sar: Number(payload.salary_sar),
    phone_private: payload.phone_private.trim(),
    benefits: Array.isArray(payload.benefits) ? payload.benefits : [],
    description: payload.description ?? null,
    status: 'active',
  };

  const { data, error } = await withTimeout((signal) =>
    client.from('jobs').insert(row).select().single().abortSignal(signal)
  );
  if (error) throw error;
  return data;
}

export async function fetchMyJobs() {
  const client = ensureOnlineAndClient();
  const user = await getCurrentUser();
  if (!user) throw new Error('يجب تسجيل الدخول لعرض وظائفك.');

  const { data, error } = await withTimeout((signal) =>
    client
      .from('jobs')
      .select('*')
      .eq('owner_id', user.id)
      .order('created_at', { ascending: false })
      .abortSignal(signal)
  );
  if (error) throw error;
  return data;
}

export async function updateMyJob(jobId, patch) {
  const client = ensureOnlineAndClient();
  const user = await getCurrentUser();
  if (!user) throw new Error('يجب تسجيل الدخول لتعديل الوظيفة.');

  const safePatch = {
    ...(patch.company_name !== undefined ? { company_name: patch.company_name.trim() } : {}),
    ...(patch.business_type !== undefined ? { business_type: patch.business_type.trim() } : {}),
    ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
    ...(patch.category !== undefined ? { category: patch.category.trim() } : {}),
    ...(patch.city !== undefined ? { city: patch.city.trim() } : {}),
    ...(patch.vacancies !== undefined ? { vacancies: Number(patch.vacancies) } : {}),
    ...(patch.salary_sar !== undefined ? { salary_sar: Number(patch.salary_sar) } : {}),
    ...(patch.phone_private !== undefined ? { phone_private: patch.phone_private.trim() } : {}),
    ...(patch.benefits !== undefined ? { benefits: patch.benefits } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.status !== undefined && ['active', 'paused'].includes(patch.status)
      ? { status: patch.status }
      : {}),
  };

  const { data, error } = await withTimeout((signal) =>
    client
      .from('jobs')
      .update(safePatch)
      .eq('id', jobId)
      .eq('owner_id', user.id)
      .select()
      .single()
      .abortSignal(signal)
  );
  if (error) throw error;
  return data;
}

export async function deleteMyJob(jobId) {
  const client = ensureOnlineAndClient();
  const user = await getCurrentUser();
  if (!user) throw new Error('يجب تسجيل الدخول لحذف الوظيفة.');

  const { error } = await withTimeout((signal) =>
    client
      .from('jobs')
      .delete()
      .eq('id', jobId)
      .eq('owner_id', user.id)
      .abortSignal(signal)
  );
  if (error) throw error;
  return { deleted: true, id: jobId };
}

// =========================================================================
// 5. طلبات التوظيف والطلبات المالية (applications & orders)
// =========================================================================
export async function applyToJob(payload) {
  const client = ensureOnlineAndClient();
  const row = {
    job_id: payload.job_id,
    job_title: payload.job_title.trim(),
    company_name: payload.company_name.trim(),
    applicant_name: payload.applicant_name.trim(),
    applicant_city: payload.applicant_city.trim(),
    applicant_phone: payload.applicant_phone.trim(),
    experience: Number(payload.experience ?? 0),
    note: payload.note ?? null,
  };

  const { error } = await withTimeout((signal) =>
    client.from('applications').insert(row).abortSignal(signal)
  );
  if (error) throw error;
  return { submitted: true };
}

export async function createWorkerOrder(payload) {
  const client = ensureOnlineAndClient();
  const row = {
    worker_id: payload.worker_id ?? null,
    worker_name: payload.worker_name.trim(),
    employer_name: payload.employer_name.trim(),
    employer_city: payload.employer_city.trim(),
    employer_phone: payload.employer_phone.trim(),
    package_name: payload.package_name.trim(),
    amount_sar: Number(payload.amount_sar),
    payment_method: payload.payment_method.trim(),
    receipt_ref: payload.receipt_ref ?? null,
    status: 'pending_review',
  };

  const { error } = await withTimeout((signal) =>
    client.from('orders').insert(row).abortSignal(signal)
  );
  if (error) throw error;
  return { submitted: true, status: 'pending_review' };
}

// =========================================================================
// 6. دوال الأدمن
// =========================================================================
export async function adminFetchWorkers(status) {
  const client = ensureOnlineAndClient();
  const { data, error } = await withTimeout(async (signal) => {
    let q = client.from('workers').select('*').order('created_at', { ascending: false }).abortSignal(signal);
    if (status) q = q.eq('status', status);
    return await q;
  });
  if (error) throw error;
  return data;
}

export async function adminUpdateWorkerStatus(workerId, status) {
  const client = ensureOnlineAndClient();
  const { data, error } = await withTimeout((signal) =>
    client.from('workers').update({ status }).eq('id', workerId).select().single().abortSignal(signal)
  );
  if (error) throw error;
  return data;
}

export async function adminFetchApplications() {
  const client = ensureOnlineAndClient();
  const { data, error } = await withTimeout((signal) =>
    client.from('applications').select('*').order('created_at', { ascending: false }).abortSignal(signal)
  );
  if (error) throw error;
  return data;
}

export async function adminFetchOrders(status) {
  const client = ensureOnlineAndClient();
  const { data, error } = await withTimeout(async (signal) => {
    let q = client.from('orders').select('*').order('created_at', { ascending: false }).abortSignal(signal);
    if (status) q = q.eq('status', status);
    return await q;
  });
  if (error) throw error;
  return data;
}

export async function adminUpdateOrderStatus(orderId, status) {
  const client = ensureOnlineAndClient();
  const { data, error } = await withTimeout((signal) =>
    client.from('orders').update({ status }).eq('id', orderId).select().single().abortSignal(signal)
  );
  if (error) throw error;
  return data;
}

export async function testSupabaseConnection() {
  const result = await fetchPublicWorkers({ limit: 5 });
  if (result.error) {
    console.error('❌ خطأ في الاتصال بـ Supabase:', result.error);
    return result;
  }
  console.log('✅ تم الاتصال بنجاح! العمال المتاحون:', result.data);
  return result;
}
