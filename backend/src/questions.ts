/** Agent clarification questions: legacy plain strings and structured questions with optional choices. */
export type QuestionChoice = { value: string; label: string };
export type StructuredQuestion = { id: string; prompt: string; choices: QuestionChoice[]; mode: 'single' | 'multiple'; allowFreeText: boolean; required: boolean };
export type AgentQuestion = string | StructuredQuestion;
export type AnswerInput = { id: string; values: string[]; text: string };

const isObject = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** Normalizes one question; returns undefined when it is neither a string nor a valid structured question. */
export function normalizeQuestion(value: unknown): AgentQuestion | undefined {
  if (typeof value === 'string') return value;
  if (!isObject(value) || !nonEmpty(value.id) || !nonEmpty(value.prompt)) return undefined;
  const rawChoices = value.choices === undefined ? [] : value.choices;
  if (!Array.isArray(rawChoices)) return undefined;
  const choices: QuestionChoice[] = [];
  for (const choice of rawChoices) {
    const item = typeof choice === 'string' ? { value: choice, label: choice } : choice;
    if (!isObject(item) || !nonEmpty(item.value)) return undefined;
    const label = nonEmpty(item.label) ? item.label : item.value;
    if (choices.some(c => c.value === item.value)) return undefined;
    choices.push({ value: item.value, label });
  }
  if (value.mode !== undefined && value.mode !== 'single' && value.mode !== 'multiple') return undefined;
  const allowFreeText = value.allowFreeText === undefined ? choices.length === 0 : value.allowFreeText === true;
  if (!choices.length && !allowFreeText) return undefined;
  return { id: value.id.trim(), prompt: value.prompt, choices, mode: value.mode ?? 'single', allowFreeText, required: value.required !== false };
}

export const isStructured = (question: AgentQuestion): question is StructuredQuestion => typeof question !== 'string';

/** Normalizes a list of questions; undefined if any entry or id is invalid or duplicated. */
export function normalizeQuestions(value: unknown): AgentQuestion[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: AgentQuestion[] = [], ids = new Set<string>();
  for (const item of value) {
    const question = normalizeQuestion(item);
    if (question === undefined) return undefined;
    if (isStructured(question)) { if (ids.has(question.id)) return undefined; ids.add(question.id); }
    result.push(question);
  }
  return result;
}

/** Markdown-free line for the agent's own comment. */
export function describeQuestion(question: AgentQuestion) {
  if (!isStructured(question)) return `- ${question}`;
  const options = question.choices.map(c => c.label).join(' / ');
  const kind = question.choices.length ? (question.mode === 'multiple' ? 'choose any' : 'choose one') : 'free text';
  return `- [${question.id}] ${question.prompt} (${kind}${options ? `: ${options}` : ''}${question.choices.length && question.allowFreeText ? ', or free text' : ''})`;
}

/** Validates answers against the questions; returns an error message or the cleaned answers. */
export function checkAnswers(questions: StructuredQuestion[], input: unknown): { error: string } | { answers: AnswerInput[] } {
  if (!Array.isArray(input)) return { error: 'answers must be an array' };
  const answers: AnswerInput[] = [], seen = new Set<string>();
  for (const item of input) {
    if (!isObject(item) || typeof item.id !== 'string') return { error: 'Each answer needs an id' };
    const question = questions.find(q => q.id === item.id);
    if (!question) return { error: `Unknown question ${item.id}` };
    if (seen.has(item.id)) return { error: `Duplicate answer for ${item.id}` };
    seen.add(item.id);
    const values = item.values === undefined ? [] : item.values;
    if (!Array.isArray(values) || values.some(v => typeof v !== 'string')) return { error: `Invalid values for ${item.id}` };
    if (new Set(values).size !== values.length) return { error: `Duplicate choices for ${item.id}` };
    if (values.some(v => !question.choices.some(c => c.value === v))) return { error: `Invalid choice for ${item.id}` };
    if (question.mode === 'single' && values.length > 1) return { error: `Question ${item.id} accepts only one choice` };
    if (item.text !== undefined && typeof item.text !== 'string') return { error: `Invalid text for ${item.id}` };
    const text = (item.text ?? '').trim();
    if (text && !question.allowFreeText) return { error: `Question ${item.id} does not allow free text` };
    answers.push({ id: item.id, values, text });
  }
  return { answers };
}

export const isAnswered = (answer?: AnswerInput) => !!answer && (answer.values.length > 0 || answer.text !== '');

/** One readable, parseable line per answered question: `id | prompt | labels | text`. */
export function formatAnswers(questions: StructuredQuestion[], answers: AnswerInput[]) {
  const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ');
  return answers.filter(isAnswered).map(answer => {
    const question = questions.find(q => q.id === answer.id)!;
    const labels = answer.values.map(v => question.choices.find(c => c.value === v)!.label).join(', ');
    return oneLine(`${answer.id} | ${question.prompt} | ${labels || '-'}${answer.text ? ` | ${answer.text}` : ''}`);
  }).join('\n');
}
