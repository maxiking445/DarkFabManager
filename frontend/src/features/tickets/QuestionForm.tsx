import { useState } from 'react';
import { Button } from '../../components/ui/index.ts';
import type { TicketDetail } from '../../services/types.ts';

export type QuestionSet = NonNullable<TicketDetail['question_set']>;
export type Answer = { id: string; values: string[]; text: string };
export type AnswerSubmit = (payload: { runId: number; answers: Answer[]; resubmit: boolean }) => Promise<unknown>;

type Props = { set: QuestionSet; ticketId: number; onSubmit: AnswerSubmit };

const answered = (a?: Answer) => !!a && (a.values.length > 0 || a.text.trim() !== '');

/** Radio buttons (single) or checkboxes (multiple) with optional free text for structured agent questions. */
export function QuestionForm({ set, ticketId, onSubmit }: Props) {
  const [answers, setAnswers] = useState<Record<string, Answer>>(() => Object.fromEntries(set.answers.map(a => [a.id, { id: a.id, values: a.values, text: a.text ?? '' }])));
  const [busy, setBusy] = useState(false);
  const current = (id: string): Answer => answers[id] ?? { id, values: [], text: '' };
  const change = (id: string, patch: Partial<Answer>) => setAnswers(all => ({ ...all, [id]: { ...current(id), ...all[id], ...patch } }));
  const missing = set.questions.filter(q => q.required && !answered(answers[q.id]));
  const touched = Object.values(answers).filter(answered);

  async function submit(resubmit: boolean) {
    setBusy(true);
    try { await onSubmit({ runId: set.run_id, resubmit, answers: set.questions.map(q => current(q.id)).filter(a => answered(a)).map(a => ({ ...a, text: a.text.trim() })) }); }
    finally { setBusy(false); }
  }

  return <form className="question-form" aria-label="Agent questions" onSubmit={e => { e.preventDefault(); void submit(false); }}>
    {set.questions.map(q => {
      const a = current(q.id), name = `q-${ticketId}-${q.id}`;
      return <fieldset key={q.id} data-question-id={q.id}>
        <legend>{q.prompt}{q.required ? <span aria-hidden="true"> *</span> : <small> (optional)</small>}</legend>
        {q.choices.length > 0 && <small>{q.mode === 'multiple' ? 'Select all that apply' : 'Select one'}</small>}
        {q.choices.map(choice => <label key={choice.value} className="question-choice">
          <input type={q.mode === 'multiple' ? 'checkbox' : 'radio'} name={name} value={choice.value} checked={a.values.includes(choice.value)}
            onChange={e => change(q.id, { values: q.mode === 'multiple'
              ? (e.target.checked ? [...a.values, choice.value] : a.values.filter(v => v !== choice.value))
              : [choice.value] })} /> {choice.label}
        </label>)}
        {q.allowFreeText && <textarea aria-label={q.choices.length ? `Additional answer for ${q.prompt}` : `Answer for ${q.prompt}`}
          placeholder={q.choices.length ? 'Other or additional answer…' : 'Your answer…'} value={a.text} onChange={e => change(q.id, { text: e.target.value })} />}
      </fieldset>;
    })}
    <div className="question-actions">
      <Button type="submit" variant="ghost" disabled={busy || !touched.length}>Save answers</Button>
      <Button type="button" variant="primary" disabled={busy || missing.length > 0}
        title={missing.length ? 'Answer all required questions first' : undefined} onClick={() => void submit(true)}>
        {set.role === 'clarify' ? 'Save and run Ready Check' : 'Save and resume'}
      </Button>
    </div>
  </form>;
}
