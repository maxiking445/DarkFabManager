import type { ChangeEvent, ReactNode } from 'react';

type TextFieldProps = {
  label: ReactNode;
  value: string | undefined;
  onChange: (value: string) => void;
  /** Renders a textarea instead of a single-line input. */
  multiline?: boolean;
  placeholder?: string;
  required?: boolean;
};

export function TextField({ label, value, onChange, multiline = false, placeholder = '', required = false }: TextFieldProps) {
  return <label className="field">
    <span>{label}{required && <span aria-hidden="true"> *</span>}</span>
    {multiline
      ? <textarea required={required} aria-required={required || undefined} value={value || ''} placeholder={placeholder} onChange={e => onChange(e.target.value)} />
      : <input required={required} aria-required={required || undefined} value={value || ''} placeholder={placeholder} onChange={e => onChange(e.target.value)} />}
  </label>;
}

type SelectFieldProps = {
  label: ReactNode;
  value: string | number;
  onChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  disabled?: boolean;
  children: ReactNode;
};

export function SelectField({ label, value, onChange, disabled, children }: SelectFieldProps) {
  return <label className="field">
    <span>{label}</span>
    <select value={value} disabled={disabled} onChange={onChange}>{children}</select>
  </label>;
}

type CheckboxOptionProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
};

export function CheckboxOption({ checked, onChange, children }: CheckboxOptionProps) {
  return <label className="checkbox-option">
    <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} /> {children}
  </label>;
}

export function FormActions({ children }: { children: ReactNode }) {
  return <div className="form-actions">{children}</div>;
}

export function FormGrid({ children }: { children: ReactNode }) {
  return <div className="form-grid">{children}</div>;
}
