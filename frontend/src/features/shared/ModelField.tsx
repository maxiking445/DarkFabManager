import { useId, type ReactNode } from 'react';
import { SelectField } from '../../components/ui/index.ts';
import { acceptsModelId } from '../../lib/models.ts';

type Props = { label: string; provider: string; value: string; options: string[]; placeholder: string; onChange: (model: string) => void };

/** Model choice. Gemini CLI and OpenCode also take a typed model ID, because their lists cannot always be discovered. */
export function ModelField({ label, provider, value, options, placeholder, onChange }: Props): ReactNode {
  const id = useId();
  if (!acceptsModelId(provider)) return <SelectField label={label} value={value} onChange={e => onChange(e.target.value)}>
    <option value="">{placeholder}</option>
    {options.map(m => <option key={m}>{m}</option>)}
  </SelectField>;
  return <label className="field">
    <span>{label}</span>
    <input value={value} list={id} maxLength={100} onChange={e => onChange(e.target.value.trim())}
      placeholder={provider === 'opencode' ? 'Choose or type provider/model' : 'Choose or type a model ID'} />
    <datalist id={id}>{options.map(m => <option key={m} value={m} />)}</datalist>
  </label>;
}
