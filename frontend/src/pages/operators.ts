/**
 * Operators directory page: auto-submits the GET filter form on radio changes.
 */
import { bindAutoSubmit } from '../shared/dom';

export function initOperatorsPage(): () => void {
  return bindAutoSubmit('#operatorsToolbarForm', '.filter-auto-submit');
}
