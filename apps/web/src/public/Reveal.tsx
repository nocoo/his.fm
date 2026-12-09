import type { ReactNode } from 'react';

function observeReveal(el: HTMLDivElement | null) {
  if (!el) return;
  const pref = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (pref.matches) {
    el.dataset.revealed = '';
    return;
  }
  el.dataset.revealPending = '';
  const cleanup = () => {
    observer.disconnect();
    pref.removeEventListener('change', onPref);
    el.removeEventListener('focusin', reveal);
  };
  const reveal = () => {
    el.dataset.revealed = '';
    delete el.dataset.revealPending;
    cleanup();
  };
  const onPref = () => pref.matches && reveal();
  const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && reveal(), {
    rootMargin: '-40px',
  });
  observer.observe(el);
  pref.addEventListener('change', onPref);
  el.addEventListener('focusin', reveal);
  return cleanup;
}

export function Reveal({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div ref={observeReveal} className={`public-reveal ${className}`}>
      {children}
    </div>
  );
}
