/**
 * Keep sticky page tabs positioned flush beneath the navbar when viewport or navbar height changes.
 */
export function initPageTabs(): () => void {
  const tabs = document.querySelector<HTMLElement>('.c-page-tabs--sticky');
  const navbar = document.querySelector<HTMLElement>('.navbar');
  if (!tabs || !navbar) return () => {};

  const updateOffsets = (): void => {
    document.documentElement.style.setProperty('--page-tabs-top', `${navbar.getBoundingClientRect().height}px`);
    document.documentElement.style.setProperty('--page-tabs-height', `${tabs.getBoundingClientRect().height}px`);
  };

  updateOffsets();

  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(updateOffsets);
    observer.observe(navbar);
    observer.observe(tabs);
    return () => observer.disconnect();
  }

  window.addEventListener('resize', updateOffsets);
  return () => window.removeEventListener('resize', updateOffsets);
}
