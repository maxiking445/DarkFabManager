import type { IconDefinition } from '@fortawesome/fontawesome-svg-core';
import {
  faBook, faBug, faChartLine, faCircleQuestion, faClipboardCheck, faCode, faComments, faFlask, faGears,
  faLightbulb, faListCheck, faLock, faMagnifyingGlass, faPalette, faPen, faRocket, faShield, faSitemap,
  faUserTie, faVial, faWrench,
} from '@fortawesome/free-solid-svg-icons';
import { fallbackRoleIcon, isRoleIconName, roleIconNames, type RoleIconName } from '@darkfab/contract/role-icons';

const definitions: Record<RoleIconName, { icon: IconDefinition; label: string }> = {
  'code': { icon: faCode, label: 'Code' },
  'vial': { icon: faVial, label: 'Vial' },
  'magnifying-glass': { icon: faMagnifyingGlass, label: 'Magnifying glass' },
  'palette': { icon: faPalette, label: 'Palette' },
  'shield': { icon: faShield, label: 'Shield' },
  'bug': { icon: faBug, label: 'Bug' },
  'gears': { icon: faGears, label: 'Gears' },
  'book': { icon: faBook, label: 'Book' },
  'pen': { icon: faPen, label: 'Pen' },
  'rocket': { icon: faRocket, label: 'Rocket' },
  'list-check': { icon: faListCheck, label: 'Checklist' },
  'comments': { icon: faComments, label: 'Comments' },
  'lightbulb': { icon: faLightbulb, label: 'Lightbulb' },
  'wrench': { icon: faWrench, label: 'Wrench' },
  'chart-line': { icon: faChartLine, label: 'Line chart' },
  'lock': { icon: faLock, label: 'Lock' },
  'flask': { icon: faFlask, label: 'Flask' },
  'sitemap': { icon: faSitemap, label: 'Sitemap' },
  'clipboard-check': { icon: faClipboardCheck, label: 'Clipboard check' },
  'user-tie': { icon: faUserTie, label: 'Person in tie' },
};

export const roleIconChoices = roleIconNames.map(name => ({ name, ...definitions[name] }));
export const defaultRoleIcon: RoleIconName = 'gears';

/** Resolves a stored icon value; unknown values (legacy characters) get the fixed fallback icon. */
export function roleIconDefinition(stored: string | undefined): IconDefinition {
  return isRoleIconName(stored) ? definitions[stored].icon : faCircleQuestion;
}

export function roleIconLabel(stored: string | undefined) {
  return isRoleIconName(stored) ? definitions[stored].label : 'Icon not set';
}

export { fallbackRoleIcon, isRoleIconName };
