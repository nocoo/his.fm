export function revealArtwork(element: HTMLElement | null) {
  if (
    !element ||
    !window.IntersectionObserver ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return;
  let belowFold = false;
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) {
      belowFold = entry.boundingClientRect.top >= window.innerHeight;
      return;
    }
    observer.disconnect();
    if (
      belowFold &&
      entry.boundingClientRect.top > window.innerHeight - 80 &&
      !element.matches(':focus-within')
    ) {
      element.dataset.revealed = '';
    }
  });
  observer.observe(element);
  return () => observer.disconnect();
}
