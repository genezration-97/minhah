(() => {
  const getViews = () => [...document.querySelectorAll('[id^="view-"]')];
  const modal = document.getElementById('auth-modal');

  function activateView(name) {
    if (!name) return false;
    const views = getViews();
    const target = document.getElementById(`view-${name}`);
    if (!target) return false;

    views.forEach((view) => {
      const isMatch = view === target;
      view.classList.toggle('hidden', !isMatch);
    });

    document.querySelectorAll('[data-nav]').forEach((btn) => {
      const active = btn.dataset.nav === name;
      btn.setAttribute('aria-current', active ? 'page' : 'false');
    });

    window.scrollTo({ top: 0, behavior: 'instant' });
    return true;
  }

  function setModalOpen(isOpen) {
    if (!modal) return;
    modal.classList.toggle('hidden', !isOpen);
    modal.setAttribute('aria-hidden', String(!isOpen));
  }

  document.addEventListener('click', (e) => {
    const authOpen = e.target.closest('#auth-open-btn, [data-auth-open]');
    if (authOpen) {
      setModalOpen(true);
      return;
    }

    const authClose = e.target.closest('#auth-close-btn, [data-auth-close]');
    if (authClose || e.target === modal) {
      setModalOpen(false);
      return;
    }

    const navEl = e.target.closest('[data-nav]');
    if (!navEl) return;

    const targetName = navEl.dataset.nav;
    if (!targetName) return;

    if (navEl.tagName === 'A') e.preventDefault();

    const targetView = document.getElementById(`view-${targetName}`);
    const wasHidden = targetView ? targetView.classList.contains('hidden') : true;

    if (typeof window.__mihnaNavigateImpl === 'function') {
      window.__mihnaNavigateImpl(targetName);
    }

    requestAnimationFrame(() => {
      const stillHidden = targetView ? targetView.classList.contains('hidden') : false;
      if (wasHidden && stillHidden) {
        activateView(targetName);
      }
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal && !modal.classList.contains('hidden')) {
      setModalOpen(false);
    }
  });

  const initial = (location.hash || '').replace(/^#/, '');
  if (initial && document.getElementById(`view-${initial}`)) {
    activateView(initial);
  }
})();
