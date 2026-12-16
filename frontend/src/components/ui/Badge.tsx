/** Status or flag label such as "checks failed". Underscores become spaces and dashes in the class. */
export function Badge({ status }: { status: string }) {
  return <span className={'badge ' + status.replaceAll('_', '-')}>{status === 'needs_human' ? 'human clarification needed' : status.replaceAll('_', ' ')}</span>;
}
