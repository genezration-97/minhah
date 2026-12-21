export const MIHNA_CONFIG = Object.freeze({
  supabaseUrl: 'https://bcxwdrqsblqafytzopfu.supabase.co',
  supabaseAnonKey: 'sb_publishable_N9v55kRYCyd36M1HjkvusA_E43rH2jB',
  workerPhotosBucket: 'worker-photos',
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

export async function fetchPublicWorkers({ limit = 5, city, category } = {}) {
  if (!navigator.onLine) {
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
        .select('id, name, title, category, city, experience, salary_sar, rating, photo_url, available, created_at')
        .order('created_at', { ascending: false })
        .limit(limit)
        .abortSignal(signal);

      if (city) query = query.eq('city', city);
      if (category) query = query.eq('category', category);

      return await query;
    });

    if (error) {
      return { data: null, error: error.message || 'فشل جلب بيانات العمال.' };
    }

    return { data, error: null };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : 'خطأ شبكي غير متوقع أثناء الاتصال بـ Supabase.',
    };
  }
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