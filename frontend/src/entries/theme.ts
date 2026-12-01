/**
 * Synchronous <head> entrypoint bundled as an IIFE (`static/js/theme.js`)
 * so the page paints in the saved or system colour theme with zero flash.
 */
import { initTheme } from '../shared/theme';

initTheme();
