import { z } from 'zod';
import { HyperAppBytes, hyperAppBytes, hyperAppContract } from './HyperAppCapability';

/**
 * Limits of the ai capability. Budgets count every request that reached the model, per app, over a rolling window.
 * `input` counts the JSON text of `input`; `dayChars` counts prompt plus input.
 */
export const HYPER_APP_AI_LIMITS = {
  prompt: 20_000, input: 200_000, images: 4, imageBytes: 8 * 1024 * 1024, imageSide: 1024,
  shapeDepth: 4, shapeFields: 40, choices: 20, outputTokens: 4000, timeoutMs: 180_000, concurrency: 2,
  burst: 30, burstMs: 10 * 60_000, day: 300, dayMs: 24 * 60 * 60_000, dayChars: 2_000_000,
} as const;
/** How recent the person's last click in the app must be for each AI request. */
export const HYPER_APP_AI_GESTURE_MS = 600_000;

/**
 * What `extract` asks for, as an example of types: `'text'`, `'number'`, `'boolean'`, `'date'` (YYYY-MM-DD), a choice
 * such as `'low|medium|high'`, `[shape]` for a list and `{field: shape}` for an object.
 */
export type HyperAppAiShape = string | [HyperAppAiShape] | { [field: string]: HyperAppAiShape };
const FIELD = /^(?!__proto__$|constructor$|prototype$)[\p{L}\p{N}_ -]{1,60}$/u;
const CHOICE = /^[^|]{1,60}(?:\|[^|]{1,60}){1,19}$/;
export const HYPER_APP_AI_TYPES = ['text', 'number', 'boolean', 'date'] as const;

/** Depth (objects and lists) and field count of a shape, or null when it is not a shape at all. */
export function hyperAppAiShapeSize(shape: unknown, depth = 0): { depth: number; fields: number } | null {
  if (typeof shape === 'string') return (HYPER_APP_AI_TYPES as readonly string[]).includes(shape) || CHOICE.test(shape) ? { depth, fields: 0 } : null;
  if (depth > HYPER_APP_AI_LIMITS.shapeDepth) return null;
  if (Array.isArray(shape)) {
    if (shape.length !== 1) return null;
    const inner = hyperAppAiShapeSize(shape[0], depth + 1);
    return inner && { depth: Math.max(depth + 1, inner.depth), fields: inner.fields };
  }
  if (!shape || typeof shape !== 'object' || Object.getPrototypeOf(shape) !== Object.prototype) return null;
  const entries = Object.entries(shape);
  if (!entries.length) return null;
  let deepest = depth + 1, fields = entries.length;
  for (const [field, value] of entries) {
    if (!FIELD.test(field)) return null;
    const inner = hyperAppAiShapeSize(value, depth + 1);
    if (!inner) return null;
    deepest = Math.max(deepest, inner.depth); fields += inner.fields;
  }
  return { depth: deepest, fields };
}
export const hyperAppAiShape = z.custom<HyperAppAiShape>(value => {
  const size = hyperAppAiShapeSize(value);
  return !!size && size.depth <= HYPER_APP_AI_LIMITS.shapeDepth && size.fields <= HYPER_APP_AI_LIMITS.shapeFields;
});

/** JSON text length of an `input` value, or Infinity when it cannot be written as JSON or holds a file (files go in `images`). */
export function hyperAppAiInputChars(input: unknown): number {
  const plain = (_key: string, value: unknown) => { if (value instanceof HyperAppBytes) throw new TypeError('file in input'); return value; };
  try { return input === undefined ? 0 : JSON.stringify(input, plain)?.length ?? Infinity; } catch { return Infinity; }
}

/** The ai capability (docs/HYPER_CAPABILITIES.md): requests to the AI model the person set up in HyperTask. */
export const hyperAppAi = hyperAppContract({
  id: 'ai',
  methods: {
    /** `{prompt, input?, shape?, images?}` -> the answer text, or a value in `shape`. Streams text as progress data. */
    'ai.run': {
      args: z.strictObject({
        prompt: z.string().trim().min(1).max(HYPER_APP_AI_LIMITS.prompt),
        input: z.unknown().refine(value => hyperAppAiInputChars(value) <= HYPER_APP_AI_LIMITS.input).optional(),
        shape: hyperAppAiShape.optional(),
        images: z.array(hyperAppBytes(HYPER_APP_AI_LIMITS.imageBytes)).max(HYPER_APP_AI_LIMITS.images).optional(),
      }),
      timeoutMs: HYPER_APP_AI_LIMITS.timeoutMs,
      // The limits count characters; in UTF-8 one may take 3 bytes, so the largest request allowed (about 800 KB) fits.
      jsonBytes: 1024 * 1024,
    },
  },
  concurrency: HYPER_APP_AI_LIMITS.concurrency,
  manifest: [
    { name: 'useAI', signature: 'useAI(): {available, busy, partial, ask(prompt, {input?, images?}): Promise<string|null>, extract<T>(prompt, shape, {input?, images?}): Promise<T|null>, stop()} (the AI model set up in HyperTask)' },
  ],
  prompt: [
    "AI (import { useAI } from 'hyper'): requests to the AI model the person set up in HyperTask. HyperTask asks the person once per app before the first request, and when a request is refused or fails it shows the reason itself. So never build a permission screen, an API key or model field, or your own message for a failed request.",
    '- `const ai = useAI()` at the top of a component. `await ai.ask(prompt, {input})` resolves the answer text. `await ai.extract<T>(prompt, shape, {input})` resolves data in `shape`; T is only a TypeScript type for that data.',
    '- Both resolve null when the person stops, refuses or the request fails. They never reject: check for null and leave the app as it was.',
    `- A shape is an example of types: 'text', 'number', 'boolean', 'date' (YYYY-MM-DD), a choice of words such as 'low|medium|high', [shape] for a list, {field: shape} for an object. The whole shape may be any of these, for example [{task: 'text', due: 'date'}]. Up to ${HYPER_APP_AI_LIMITS.shapeDepth} levels and ${HYPER_APP_AI_LIMITS.shapeFields} fields. A value the model could not find comes back as null for a number or a choice, '' for text or a date, false for a boolean, [] for a list.`,
    '- Put the instruction in `prompt` and the material in `input` (text, a record, a list of records; for a document, its text; never a file or Blob): never paste the material into the prompt. Write the prompt in the language the app shows. The model does not know today\'s date: pass `today()` in input when dates matter.',
    `- \`images\`: up to ${HYPER_APP_AI_LIMITS.images} images: Blobs, canvases, data: URLs, or file objects ({id, name, ...}) the app got from a 'hyper' hook. HyperTask shrinks them to ${HYPER_APP_AI_LIMITS.imageSide} px. Images only: for a PDF or text file, pass its text in \`input\`.`,
    '- Call ask and extract only from a click handler, never on load, in an effect or on a timer. Each request needs a click in the app within the last 10 minutes, so awaiting other steps first (such as confirmAction) is fine.',
    '- `ai.busy` is true while any request of this useAI() runs, ask or extract. `ai.stop()` stops all of them; each then resolves null. `ai.partial` is the answer text of the latest ask so far: it starts empty with each ask, stays after the ask ends or is stopped, and extract does not change it. An ask with images fills it only when the answer is complete.',
    '- While `ai.busy`, disable the buttons that start requests, show `ai.partial` where the answer goes, and show a Stop button that calls `ai.stop()`. A stopped ask resolves null; keep `ai.partial` if the text so far is useful.',
    `- One request for many items: pass them all in \`input\` and extract a list. Each app may make ${HYPER_APP_AI_LIMITS.burst} requests per 10 minutes and ${HYPER_APP_AI_LIMITS.day} per day.`,
    `- Limits: prompt ${HYPER_APP_AI_LIMITS.prompt.toLocaleString('en-US')} characters, input ${HYPER_APP_AI_LIMITS.input.toLocaleString('en-US')} characters as JSON, an answer of about ${HYPER_APP_AI_LIMITS.outputTokens.toLocaleString('en-US')} tokens.`,
    '- Show answers as text ({answer}), never as HTML. `ai.available` is known from the first render and does not change: when it is false this HyperTask cannot run AI, so hide the AI buttons (a short note saying AI is not available here is fine).',
    '- To keep an answer with useTable, name shape fields the way a table field is named (a letter, then letters, digits or _), and keep each list of records for a table of its own: a table field takes no records.',
    'Example, with bills and billLines from useTable: `const bill = await ai.extract(\'Read this invoice.\', { vendor: \'text\', total: \'number\', due: \'date\', lines: [{ item: \'text\', amount: \'number\' }] }, { images: [file] }); if (bill) { const { lines, ...head } = bill; const id = await bills.add(head); if (id) await billLines.addMany(lines.map(line => ({ ...line, bill: id }))); }`',
  ].join('\n'),
  aliases: {
    useAi: 'useAI', useLLM: 'useAI', useLlm: 'useAI', useOpenAI: 'useAI', useOpenAi: 'useAI', useChat: 'useAI', useCompletion: 'useAI',
    useChatCompletion: 'useAI', useGPT: 'useAI', useAssistant: 'useAI', useModel: 'useAI', useGenerate: 'useAI',
  },
  packageHints: [[
    /^(?:openai|ai|@ai-sdk\/.+|@anthropic-ai\/.+|@google\/generative-ai|@google\/genai|langchain|@langchain\/.+|ollama|groq-sdk|cohere-ai|@mistralai\/.+|replicate|together-ai)$/,
    "Use useAI() from 'hyper': apps reach the AI model only through it.",
  ]],
  mock: {
    // A made-up answer in the asked shape, so the checkers can rehearse an app without a model.
    'ai.run': args => {
      const fake = (shape: any): unknown => typeof shape === 'string'
        ? (shape === 'number' ? 42 : shape === 'boolean' ? true : shape === 'date' ? '2025-01-15' : shape === 'text' ? 'Sample text' : shape.split('|')[0])
        : Array.isArray(shape) ? [fake(shape[0]), fake(shape[0])]
          : shape && typeof shape === 'object' ? Object.fromEntries(Object.entries(shape).map(([key, value]) => [key, fake(value)])) : null;
      return args && args.shape !== undefined ? fake(args.shape) : 'A sample answer from the AI model.';
    },
  },
});
