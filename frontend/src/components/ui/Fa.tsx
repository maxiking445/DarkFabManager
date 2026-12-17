import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core';

/** Decorative Font Awesome icon; the surrounding control provides the accessible name. */
export function Fa({ icon, className }: { icon: IconDefinition; className?: string }) {
  return <FontAwesomeIcon icon={icon} className={className} fixedWidth aria-hidden="true" focusable="false" />;
}
