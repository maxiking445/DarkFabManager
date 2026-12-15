import type { ButtonHTMLAttributes } from 'react';

type Variant = 'primary' | 'ghost' | 'danger';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant };

/** `<button>` with one of the app's button styles. Extra class names are appended. */
export function Button({ variant = 'ghost', className, ...props }: Props) {
  return <button {...props} className={[variant, className].filter(Boolean).join(' ')} />;
}
