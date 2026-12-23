// mihna-app.js — ملف موحّد للتهيئة، الثوابت، طبقة الاتصال بـ Supabase، والتنقل العام

export const MIHNA_CONFIG = Object.freeze({
  SUPABASE_URL: 'https://bcxwdrqsblqafytzopfu.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_N9v55kRYCyd36M1HjkvusA_E43rH2jB',
  STORAGE_BUCKET: 'worker-photos',
  REQUEST_TIMEOUT_MS: 12000,
});

// التحقق من صحة الرابط والمفتاح الفعليين لـ Supabase
export const IS_SUPABASE_CONFIGURED = Boolean(
  MIHNA_CONFIG.SUPABASE_URL &&
    MIHNA_CONFIG.SUPABASE_ANON_KEY &&
    !/YOUR-PROJECT-REF|YOUR_SUPABASE_ANON_KEY/i.test(
      `${MIHNA_CONFIG.SUPABASE_URL} ${MIHNA_CONFIG.SUPABASE_ANON_KEY}`
    ) &&
    /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(MIHNA_CONFIG.SUPABASE_URL.trim())
);

// ثوابت التصنيفات والمدن
export const CATEGORIES = Object.freeze([
  'سباكة',
  'كهرباء',
  'تكييف وتبريد',
  'نجارة',
  'صيانة عامة',
]);

export const CITIES = Object.freeze([
  'سيئون',
  'المكلا',
  'تريم',
  'الشحر',
]);

export const KSA_CITIES = Object.freeze([
  'الرياض',
  'جدة',
  'مكة المكرمة',
  'المدينة المنورة',
  'الدمام',
]);

let cachedClient = null;
let authMode = 'login'; // 'login' | 'signup'

export function getSupabaseClient() {
  if (!IS_SUPABASE_CONFIGURED) {
    throw new Error('إعدادات Supabase غير مكتملة أو غير صحيحة. راجع MIHNA_CONFIG.');
  }
  if (cachedClient) return cachedClient;

  const sdk = globalThis.supabase;
  if (!sdk || typeof sdk.createClient !== 'function') {
    throw new Error('لم يتم تحميل مكتبة supabase-js قبل mihna-app.js.');
  }

  cachedClient = sdk.createClient(
    MIHNA_CONFIG.SUPABASE_URL,
    MIHNA_CONFIG.SUPABASE_ANON_KEY
  );
  return cachedClient;
}

async function withTimeout(promise, ms = MIHNA_CONFIG.REQUEST_TIMEOUT_MS) {
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => reject(new Error('انتهت مهلة الاتصال بالخادم.')), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timerId);
  }
}

// --- دوال المصادقة ---
export async function signInWithEmail(email, password) {
  const supabase = getSupabaseClient();
  const { data, error } = await withTimeout(
    supabase.auth.signInWithPassword({ email, password })
  );
  if (error) throw error;
  return data;
}

export async function signUpWithEmail(email, password) {
  const supabase = getSupabaseClient();
  const { data, error } = await withTimeout(
    supabase.auth.signUp({ email, password })
  );
  if (error) throw error;
  return data;
}

export async function signOut() {
  const supabase = getSupabaseClient();
  const { error } = await withTimeout(supabase.auth.signOut());
  if (error) throw error;
}

export async function getCurrentSession() {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

// --- دوال البيانات ---
export async function fetchWorkersPublic({ city = '', category = '' } = {}) {
  const supabase = getSupabaseClient();
  let query = supabase.from('workers_public').select('*');

  if (city) query = query.eq('city', city);
  if (category) query = query.eq('category', category);

  const { data, error } = await withTimeout(query);
  if (error) throw error;
  return data ?? [];
}

export async function createOrder(payload) {
  const supabase = getSupabaseClient();
  const { data, error } = await withTimeout(
    supabase.from('orders').insert(payload).select().single()
  );
  if (error) throw error;
  return data;
}

// --- رفع صورة عامل ---
export async function uploadWorkerPhoto(file, userId) {
  const supabase = getSupabaseClient();
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
  const filePath = `${userId}/${crypto.randomUUID()}.${ext}`;

  const { error: uploadError } = await withTimeout(
    supabase.storage
      .from(MIHNA_CONFIG.STORAGE_BUCKET)
      .upload(filePath, file, { cacheControl: '3600', upsert: false })
  );
  if (uploadError) throw uploadError;

  const { data } = supabase.storage
    .from(MIHNA_CONFIG.STORAGE_BUCKET)
    .getPublicUrl(filePath);

  return { path: filePath, publicUrl: data.publicUrl };
}

// --- اختبار الاتصال ---
export async function testSupabaseConnection() {
  if (!IS_SUPABASE_CONFIGURED) {
    return { ok: false, reason: 'NOT_CONFIGURED' };
  }
  try {
    const supabase = getSupabaseClient();
    const { error } = await withTimeout(
      supabase.from('workers_public').select('id').limit(1)
    );
    if (error) return { ok: false, reason: error.message };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'UNKNOWN_ERROR' };
  }
}

// --- إدارة الأقسام والمودال ---
function normalizeViewId(routeOrSectionId) {
  const clean = String(routeOrSectionId || '').replace(/^#/, '').trim();
  if (!clean) return '';
  return clean.startsWith('view-') ? clean : `view-${clean}`;
}

function setActiveView(viewId) {
  const views = [...document.querySelectorAll('[id^="view-"]')];
  if (!views.length) return false;

  const target = document.getElementById(viewId);
  if (!target) return false;

  views.forEach((view) => {
    view.classList.toggle('hidden', view !== target);
  });

  const routeName = viewId.replace(/^view-/, '');
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    const isCurrent = btn.dataset.nav === routeName;
    if (isCurrent) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  });

  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return true;
}

export function openAuthModal(mode = 'login') {
  authMode = mode === 'signup' ? 'signup' : 'login';
  const modal = document.getElementById('auth-modal');
  if (!modal) return;

  const isSignup = authMode === 'signup';
  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');

  const titleEl = document.getElementById('auth-modal-title');
  const submitBtn = document.getElementById('auth-submit-btn');
  const toggleBtn = document.getElementById('auth-toggle-mode');
  const errorEl = document.getElementById('auth-error');

  if (errorEl) {
    errorEl.textContent = '';
    errorEl.classList.add('hidden');
  }
  if (titleEl) titleEl.textContent = isSignup ? 'إنشاء حساب جديد' : 'تسجيل الدخول';
  if (submitBtn) submitBtn.textContent = isSignup ? 'إنشاء الحساب' : 'دخول';
  if (toggleBtn) {
    toggleBtn.textContent =
      isSignup ? 'لديك حساب بالفعل؟ سجّل دخولك' : 'ليس لديك حساب؟ أنشئ حساباً';
  }

  const signupContainers = [
    ...modal.querySelectorAll(
      '#signup-extra-fields, #auth-signup-fields, #signup-fields, [data-auth-signup-fields]'
    ),
  ];
  signupContainers.forEach((container) => {
    container.classList.toggle('hidden', !isSignup);
    container.setAttribute('aria-hidden', String(!isSignup));
    container.querySelectorAll('input, select, textarea').forEach((field) => {
      field.disabled = !isSignup;
    });
  });
}

export function closeAuthModal() {
  const modal = document.getElementById('auth-modal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.setAttribute('aria-hidden', 'true');
}

function setAuthError(message) {
  const errorEl = document.getElementById('auth-error');
  if (!errorEl) return;
  errorEl.textContent = message;
  errorEl.classList.toggle('hidden', !message);
}

async function syncAuthUI() {
  const openBtn = document.getElementById('auth-open-btn');
  const logoutBtn = document.getElementById('auth-logout-btn');
  const statusEl = document.getElementById('auth-user-email') || document.getElementById('auth-status');

  if (!IS_SUPABASE_CONFIGURED) return;
  try {
    const session = await getCurrentSession();
    const user = session?.user ?? null;
    if (openBtn) openBtn.classList.toggle('hidden', Boolean(user));
    if (logoutBtn) logoutBtn.classList.toggle('hidden', !user);
    if (statusEl) statusEl.textContent = user?.email || '';
  } catch {
    // تجاهل بصمت إذا لم تكن الجلسة متاحة بعد
  }
}

// --- التنقل العام لـ inline onclick في index.html ---
export function navigateTo(routeOrSectionId, role = null) {
  if (role) {
    sessionStorage.setItem('mihna_selected_role', role);
  }

  const viewId = normalizeViewId(routeOrSectionId);
  const switchedView = viewId ? setActiveView(viewId) : false;

  if (!switchedView) {
    const targetEl = document.getElementById(routeOrSectionId);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      targetEl.classList.remove('hidden');
    } else if (routeOrSectionId) {
      const url = new URL(routeOrSectionId, window.location.href);
      if (role) url.searchParams.set('role', role);
      window.location.href = url.toString();
      return;
    }
  }

  window.dispatchEvent(
    new CustomEvent('mihna:navigate', {
      detail: { target: routeOrSectionId, viewId, role },
    })
  );
}

function bindGlobalUIEvents() {
  if (globalThis.__mihnaGlobalEventsBound) return;
  globalThis.__mihnaGlobalEventsBound = true;

  document.addEventListener('click', async (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    // 1. فتح / إغلاق / تبديل وضع نافذة المصادقة
    if (target.closest('#auth-open-btn, [data-auth-open]')) {
      event.preventDefault();
      openAuthModal('login');
      return;
    }

    if (
      target.closest('#auth-close-btn, [data-auth-close]') ||
      target.id === 'auth-modal'
    ) {
      event.preventDefault();
      closeAuthModal();
      return;
    }

    if (target.closest('#auth-toggle-mode')) {
      event.preventDefault();
      openAuthModal(authMode === 'login' ? 'signup' : 'login');
      return;
    }

    // 2. تسجيل الخروج
    if (target.closest('#auth-logout-btn, #admin-logout-btn')) {
      event.preventDefault();
      try {
        await signOut();
        await syncAuthUI();
        navigateTo('home');
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'تعذر تسجيل الخروج.');
      }
      return;
    }

    // 3. قائمة الجوال
    if (target.closest('#mobile-menu-btn')) {
      const menu = document.getElementById('mobile-menu');
      if (menu) menu.classList.toggle('hidden');
      return;
    }

    // 4. أزرار التنقل [data-nav]
    const navEl = target.closest('[data-nav]');
    if (navEl) {
      const route = navEl.getAttribute('data-nav');
      if (route) {
        if (navEl.tagName === 'A') event.preventDefault();
        const role = navEl.getAttribute('data-role') || null;
        const mobileMenu = document.getElementById('mobile-menu');
        if (mobileMenu) mobileMenu.classList.add('hidden');
        navigateTo(route, role);
      }
    }
  });

  // 5. إرسال نموذج الدخول / التسجيل
  document.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.id !== 'auth-form' && !form.closest('#auth-modal')) return;

    event.preventDefault();
    const emailInput = form.querySelector('#auth-email, input[type="email"]');
    const passwordInput = form.querySelector('#auth-password, input[type="password"]');
    const submitBtn = form.querySelector('#auth-submit-btn, button[type="submit"]');

    const email = emailInput?.value?.trim() || '';
    const password = passwordInput?.value || '';

    if (!email || !password) {
      setAuthError('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    setAuthError('');

    try {
      if (authMode === 'signup') {
        await signUpWithEmail(email, password);
      } else {
        await signInWithEmail(email, password);
      }
      closeAuthModal();
      await syncAuthUI();
      window.dispatchEvent(new CustomEvent('mihna:auth-changed', { detail: { mode: authMode } }));
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'فشلت عملية المصادقة.');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  // 6. إغلاق المودال بزر Escape
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeAuthModal();
    }
  });

  // 7. الاستماع لحدث التنقل المخصص لتشغيل دوال العرض إن وُجدت
  window.addEventListener('mihna:navigate', (event) => {
    const route = String(event.detail?.target || '').replace(/^view-/, '');
    if (route === 'browse' && typeof globalThis.renderBrowse === 'function') {
      globalThis.renderBrowse();
    } else if (route === 'orders' && typeof globalThis.renderOrders === 'function') {
      globalThis.renderOrders();
    } else if (route === 'jobs' && typeof globalThis.renderJobs === 'function') {
      globalThis.renderJobs();
    } else if (route === 'admin' && typeof globalThis.renderAdmin === 'function') {
      globalThis.renderAdmin();
    }
  });
}

window.__mihnaNavigateImpl = navigateTo;
window.navigateTo = navigateTo;
window.openAuthModal = openAuthModal;
window.closeAuthModal = closeAuthModal;

bindGlobalUIEvents();
syncAuthUI();

if (Array.isArray(window.__mihnaNavQueue) && window.__mihnaNavQueue.length) {
  const pending = window.__mihnaNavQueue.splice(0);
  const last = pending[pending.length - 1];
  navigateTo(last.routeOrSectionId, last.role);
}
window.mihnaSetAccountRole(selectedRole); // 'facility' أو 'worker'