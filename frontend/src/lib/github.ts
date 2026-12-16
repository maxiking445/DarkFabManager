const REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)$/;

/** Repository home URL for an `owner/repo` value, or null when absent or malformed. */
export function githubRepoUrl(repo: string | null | undefined): string | null {
  const match = REPO.exec((repo || '').trim());
  if (!match || match[2] === '.' || match[2] === '..') return null;
  return `https://github.com/${match[1]}/${match[2]}`;
}
