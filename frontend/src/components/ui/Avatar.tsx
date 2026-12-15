import { avatarGlyph } from '../../lib/labels.ts';

export function Avatar({ name, image, animal, title }: { name: string; image?: string; animal?: string; title?: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toLocaleUpperCase();
  return <span className="person-avatar" title={title} aria-label={title} role={title ? 'img' : undefined} aria-hidden={!title || undefined}>
    {image ? <img src={image} alt="" draggable={false} /> : animal ? avatarGlyph(animal, '🤖') : initials || '–'}
  </span>;
}
