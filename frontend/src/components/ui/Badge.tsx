import { faCircleCheck, faCircleInfo, faCircleNotch, faCircleXmark, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core';
import { Fa } from './Fa.tsx';

const icons: Record<string, IconDefinition> = {
  done: faCircleCheck, pass: faCircleCheck, available: faCircleCheck, configured: faCircleCheck, 'signed-in': faCircleCheck,
  progress: faCircleNotch, running: faCircleNotch, test: faCircleNotch,
  complete: faCircleCheck, failed: faCircleXmark, 'test-failed': faTriangleExclamation, 'review-rejected': faTriangleExclamation, 'repair-requested': faTriangleExclamation,
  conflict: faCircleXmark, fail: faCircleXmark, 'checks-failed': faCircleXmark, unavailable: faCircleXmark,
  question: faTriangleExclamation, blocked: faTriangleExclamation, environment: faTriangleExclamation,
  'needs-human': faTriangleExclamation, auth: faTriangleExclamation, quota: faTriangleExclamation, interrupted: faTriangleExclamation,
};

/** Status or flag label such as "checks failed". Underscores become spaces and dashes in the class. */
export function Badge({ status, label }: { status: string; label?: string }) {
  const cls = status.replaceAll('_', '-').replaceAll(' ', '-');
  const text = label ?? (status === 'needs_human' ? 'human clarification needed' : status.replaceAll('_', ' '));
  return <span className={'badge ' + status.replaceAll('_', '-')}><Fa icon={icons[cls] ?? faCircleInfo} /> {text}</span>;
}
