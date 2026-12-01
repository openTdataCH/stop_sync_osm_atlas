/**
 * Operators directory page: auto-submits the GET filter form on select changes.
 */
import { bindAutoSubmit } from '../shared/dom';

export function initOperatorsPage(): () => void {
  return bindAutoSubmit('#operatorsFilterForm', '#operatorsCoverageSelect, #operatorsPerPageSelect');
}
