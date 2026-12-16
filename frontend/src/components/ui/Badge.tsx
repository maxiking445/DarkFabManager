/** Status or flag label such as "checks failed". Underscores become spaces and dashes in the class. `label` overrides the text. */
export function Badge({ status, label }: { status: string; label?: string }) {
  return <span className={'badge ' + status.replaceAll('_', '-')}>{label ?? (status === 'needs_human' ? 'human clarification needed' : status.replaceAll('_', ' '))}</span>;
}
