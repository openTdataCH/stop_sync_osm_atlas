/**
 * Centralized configuration for Mermaid diagrams on the Documentation portal.
 * Reads the active CSS design tokens so diagrams match both light and dark themes.
 */
export function initMermaidConfig(): void {
  const mermaid = window.mermaid;
  if (!mermaid) return;

  const style = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string): string =>
    style.getPropertyValue(name).trim() || fallback;

  const primary = token('--color-primary', '#174092');
  const primarySubtle = token('--color-primary-subtle', '#eef3fb');
  const fg = token('--color-fg', '#111111');
  const fgMuted = token('--color-fg-muted', '#6c757d');
  const success = token('--color-success', '#4caf50');
  const successSubtle = token('--color-success-subtle', '#eaf4ec');
  const warning = token('--color-warning', '#ffc107');
  const warningSubtle = token('--color-warning-subtle', '#fff3cd');

  mermaid.initialize({
    startOnLoad: false,
    theme: 'base',
    themeVariables: {
      darkMode: document.documentElement.getAttribute('data-bs-theme') === 'dark',
      primaryColor: primarySubtle,
      primaryTextColor: primary,
      primaryBorderColor: primary,
      lineColor: fgMuted,
      secondaryColor: warningSubtle,
      secondaryTextColor: fg,
      secondaryBorderColor: warning,
      tertiaryColor: successSubtle,
      tertiaryTextColor: fg,
      tertiaryBorderColor: success,
      background: primarySubtle,
      mainBkg: primarySubtle,
      secondBkg: warningSubtle,
      textColor: fg,
      fontFamily: token('--font-sans', 'system-ui, -apple-system, sans-serif'),
      fontSize: '14px',
      nodeBorder: primary,
      clusterBkg: primarySubtle,
      clusterBorder: primary,
      edgeLabelBackground: primarySubtle,
      labelColor: fg,
      labelTextColor: fg,
      actorBorder: primary,
      actorBkg: primarySubtle,
      actorTextColor: fg,
      actorLineColor: fgMuted,
      signalColor: fg,
      signalTextColor: fg,
    },
    flowchart: {
      useMaxWidth: true,
      htmlLabels: true,
      curve: 'basis',
      padding: 15,
    },
    sequence: {
      diagramMarginX: 15,
      diagramMarginY: 15,
      boxMargin: 10,
      boxTextMargin: 5,
      noteMargin: 10,
      messageMargin: 35,
      mirrorActors: true,
      useMaxWidth: true,
    },
    gantt: {
      useMaxWidth: true,
      fontSize: 14,
    },
  });
}
