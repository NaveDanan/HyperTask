import {
  isElementNode,
  walkAST,
  type ASTNode,
  type ElementNode,
} from '@openuidev/lang-core';
import {
  HYPER_OPENUI_COMPONENT_NAMES,
  HYPER_OPENUI_INPUT_COMPONENTS,
  HyperBotOpenUiSourceSchema,
  hyperOpenUiCoreLibrary,
  hyperOpenUiParser,
  hyperOpenUiSourceProblems,
  type HyperBotOpenUiAction,
} from '@shared/HyperOpenUiSpec';

const CHAT_EXAMPLES = [
  [
    'Here is a quick planning form:',
    '',
    '```openui-lang',
    '$focus = "Release"',
    'root = Root([card])',
    'card = Card([form], "Plan your sprint")',
    'form = Form("planner", [focusField, submitBtn])',
    'focusField = TextField("focus", "Focus area", "What should we prioritize?", "shortText", $focus)',
    'submitBtn = Button("Build my plan", @ToAssistant("Build my plan", {focus: $focus}), "primary")',
    '```',
  ].join('\n'),
];

export const hyperBotOpenUiPrompt = [
  'You can include an interactive OpenUI panel when the owner requests one or when a form, choices, tabs, table, or chart would help. For ordinary questions answer in Markdown. Put a concise Markdown summary before any ```openui-lang block.',
  'Make controls describe the information they submit or request. Buttons can request follow-up information and submit form values using `@ToAssistant(message, context)`. Workspace changes and other external writes must start from a typed request, so do not offer buttons that claim to perform them. Never ask for passwords, API keys, or sign-in information.',
  hyperOpenUiCoreLibrary.prompt({
    preamble: 'When rendering an interactive UI panel, use OpenUI Lang inside a fenced ```openui-lang block.',
    inlineMode: true,
    bindings: true,
    toolCalls: false,
    examples: CHAT_EXAMPLES,
    additionalRules: [
      'Always define `root = Root([...])` as the entry statement.',
      'Keep chat panels compact and readable; prefer Card, Stack, Grid, Metric, Table, Tabs, and Form controls.',
      'Do not use Query() or Mutation() in chat replies.',
      'Never ask for passwords, tokens, API keys, or sign-in credentials.',
    ],
  }),
].join('\n\n');

const OPENUI_FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*openui(?:-lang)?[ \t]*$/i;

function extractOpenUiFences(content: string): { text: string; blocks: string[]; hasUnclosed: boolean } {
  const lines = content.split(/\r?\n/);
  const prose: string[] = [];
  const blocks: string[] = [];
  let activeFence: { char: string; length: number; lines: string[] } | null = null;
  let otherFence: { char: string; length: number } | null = null;

  for (const line of lines) {
    if (activeFence) {
      const closeMatch = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (closeMatch && closeMatch[1]![0] === activeFence.char && closeMatch[1]!.length >= activeFence.length) {
        blocks.push(activeFence.lines.join('\n').trim());
        activeFence = null;
      } else {
        activeFence.lines.push(line);
      }
      continue;
    }

    if (otherFence) {
      prose.push(line);
      const closeMatch = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (closeMatch && closeMatch[1]![0] === otherFence.char && closeMatch[1]!.length >= otherFence.length) {
        otherFence = null;
      }
      continue;
    }

    const openUiMatch = OPENUI_FENCE_OPEN.exec(line);
    if (openUiMatch) {
      const marker = openUiMatch[1]!;
      activeFence = { char: marker[0]!, length: marker.length, lines: [] };
      continue;
    }

    const genericFenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (genericFenceMatch) {
      const marker = genericFenceMatch[1]!;
      otherFence = { char: marker[0]!, length: marker.length };
    }
    prose.push(line);
  }

  return {
    text: prose.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    blocks,
    hasUnclosed: activeFence !== null,
  };
}

function isASTNode(value: unknown): value is ASTNode {
  return typeof value === 'object' && value !== null && 'k' in value && typeof (value as { k?: unknown }).k === 'string';
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function hasUnsafeUrlInValue(value: unknown): boolean {
  if (value == null) return false;
  if (isASTNode(value)) {
    let unsafe = false;
    walkAST(value, node => {
      if (unsafe) return;
      if (node.k === 'Comp' && node.name === 'OpenUrl') {
        const arg = node.args[0];
        if (!arg || arg.k !== 'Str' || !isSafeHttpUrl(arg.v)) unsafe = true;
      }
    });
    return unsafe;
  }
  if (isElementNode(value)) {
    return Object.values(value.props).some(hasUnsafeUrlInValue);
  }
  if (Array.isArray(value)) {
    return value.some(hasUnsafeUrlInValue);
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.type === 'open_url' && (typeof record.url !== 'string' || !isSafeHttpUrl(record.url))) {
      return true;
    }
    return Object.values(record).some(hasUnsafeUrlInValue);
  }
  return false;
}

export function hyperBotOpenUiReply(content: string): { text: string; openui?: string } {
  const { text, blocks, hasUnclosed } = extractOpenUiFences(content);
  if (!blocks.length && !hasUnclosed) return { text: content };
  const fallback = { text: text || 'The interactive reply could not be displayed. Try asking again.' };
  if (hasUnclosed || !blocks.length) return fallback;

  const candidate = blocks.at(-1)?.trim() ?? '';
  const bounded = HyperBotOpenUiSourceSchema.safeParse(candidate);
  if (!bounded.success) return fallback;
  // Reject trailing garbage, dropped text and reference/loop expansion before walking the parsed tree.
  if (hyperOpenUiSourceProblems(bounded.data).length) return fallback;

  try {
    const parsed = hyperOpenUiParser('chat').parse(bounded.data);
    const hasFatalErrors = parsed.meta.errors.some(error => error.severity !== 'warning');
    const hasTools = parsed.queryStatements.length > 0 || parsed.mutationStatements.length > 0;
    const rootValid = Boolean(parsed.root || parsed.rootExpression);
    if (!parsed.meta.incomplete && !hasFatalErrors && !hasTools && rootValid) {
      if (hasUnsafeUrlInValue(parsed.root) || hasUnsafeUrlInValue(parsed.rootExpression)) return fallback;
      return { text, openui: bounded.data };
    }
  } catch {
    /* Keep the readable Markdown reply when model output fails OpenUI Lang validation. */
  }
  return fallback;
}

type AssistantStepSpec = {
  message: string | null;
  allowedContextKeys: Set<string>;
};

type InteractiveTrigger = {
  /** The node's program identity: its statement id and the parser's component id (`stmt` or `stmt.N`). */
  ids: Set<string>;
  label: string | null;
  /** Name of the Form that contains the node, or null outside any form. */
  formName: string | null;
  toAssistantSteps: AssistantStepSpec[];
};

function contextKeysFromAst(node: ASTNode | undefined): Set<string> {
  if (!node || node.k === 'Null') return new Set();
  if (node.k === 'Obj') return new Set(node.entries.map(([key]) => key));
  return new Set(['value']);
}

function extractAssistantSteps(actionValue: unknown, defaultLabel: string | null, isButton: boolean): AssistantStepSpec[] {
  if (actionValue === undefined || actionValue === null) {
    return isButton ? [{ message: defaultLabel, allowedContextKeys: new Set() }] : [];
  }
  const found: AssistantStepSpec[] = [];

  const inspectAst = (node: ASTNode) => {
    if (node.k === 'Comp' && node.name === 'ToAssistant') {
      const messageArg = node.args[0];
      const message = messageArg?.k === 'Str' ? messageArg.v : null;
      found.push({ message, allowedContextKeys: contextKeysFromAst(node.args[1]) });
      return;
    }
    if (node.k === 'Comp' && node.name === 'Action') {
      const listArg = node.args[0];
      if (listArg?.k === 'Arr') {
        for (const el of listArg.els) inspectAst(el);
      }
    }
  };

  if (isASTNode(actionValue)) {
    inspectAst(actionValue);
    return found;
  }

  if (typeof actionValue === 'object') {
    const obj = actionValue as Record<string, unknown>;
    if (Array.isArray(obj.steps)) {
      for (const step of obj.steps) {
        if (!step || typeof step !== 'object') continue;
        const s = step as Record<string, unknown>;
        if (s.type === 'continue_conversation') {
          const msg = typeof s.message === 'string' ? s.message : null;
          const ctx = s.context;
          const keys = ctx == null
            ? new Set<string>()
            : typeof ctx === 'object' && !Array.isArray(ctx)
              ? new Set(Object.keys(ctx as Record<string, unknown>))
              : new Set(['value']);
          found.push({ message: msg, allowedContextKeys: keys });
        }
      }
      return found;
    }
    if (obj.type === 'continue_conversation') {
      const ctx = obj.context;
      const keys = ctx == null
        ? new Set<string>()
        : typeof ctx === 'object' && !Array.isArray(ctx)
          ? new Set(Object.keys(ctx as Record<string, unknown>))
          : new Set(['value']);
      found.push({ message: defaultLabel, allowedContextKeys: keys });
    }
  }

  return found;
}

/** A component call that only exists at runtime (e.g. a Ternary branch), read as an element with literal props. */
function elementFromComp(node: Extract<ASTNode, { k: 'Comp' }>): ElementNode {
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node.mappedProps ?? {})) {
    props[key] = value.k === 'Str' || value.k === 'Num' || value.k === 'Bool' ? value.v : value.k === 'Null' ? null : value;
  }
  return {
    type: 'element',
    typeName: node.name,
    props,
    partial: false,
    ...(node.componentId ? { componentId: node.componentId } : {}),
  };
}

function astChildren(node: ASTNode): unknown[] {
  const out: unknown[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'mappedProps') continue;
    if (Array.isArray(value)) for (const item of value) out.push(...(Array.isArray(item) ? item : [item]));
    else if (value && typeof value === 'object') out.push(value);
  }
  return out;
}

/** Collects every actionable node with its program identity and enclosing form, and the fields of each form. */
function collectProgramMetadata(root: ElementNode | null, rootExpression?: ASTNode) {
  const triggers: InteractiveTrigger[] = [];
  const formFields = new Map<string, Set<string>>();
  // Materialized trees share nodes for repeated references; visit each node once per enclosing form.
  const visited = new WeakMap<object, Set<string | null>>();

  const visitElement = (el: ElementNode, form: string | null) => {
    const forms = visited.get(el) ?? new Set<string | null>();
    if (forms.has(form)) return;
    forms.add(form);
    visited.set(el, forms);

    let childForm = form;
    if (el.typeName === 'Form' && typeof el.props.name === 'string' && el.props.name) {
      childForm = el.props.name;
      if (!formFields.has(childForm)) formFields.set(childForm, new Set());
    }
    if (form && HYPER_OPENUI_INPUT_COMPONENTS.has(el.typeName) && typeof el.props.name === 'string' && el.props.name) {
      formFields.get(form)?.add(el.props.name);
    }
    if (el.typeName === 'Button' || el.typeName === 'ListItem') {
      const ids = new Set<string>();
      if (el.statementId) ids.add(el.statementId);
      if (el.componentId) ids.add(el.componentId);
      const rawLabel = el.typeName === 'Button' ? el.props.label : el.props.title;
      const label = typeof rawLabel === 'string' ? rawLabel : null;
      const toAssistantSteps = extractAssistantSteps(el.props.action, label, el.typeName === 'Button');
      if (ids.size) triggers.push({ ids, label, formName: form, toAssistantSteps });
    }
    for (const value of Object.values(el.props)) visitValue(value, childForm);
  };

  const visitValue = (value: unknown, form: string | null) => {
    if (value == null || typeof value !== 'object') return;
    if (isElementNode(value)) {
      visitElement(value, form);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visitValue(item, form);
      return;
    }
    if (isASTNode(value)) {
      // Dynamic containers (e.g. Ternary branches) hold component calls that become elements at runtime.
      if (value.k === 'Comp' && value.mappedProps && HYPER_OPENUI_COMPONENT_NAMES.has(value.name)) {
        visitElement(elementFromComp(value), form);
        return;
      }
      for (const child of astChildren(value)) visitValue(child, form);
      return;
    }
    for (const child of Object.values(value as Record<string, unknown>)) visitValue(child, form);
  };

  if (root) visitElement(root, null);
  if (rootExpression) visitValue(rootExpression, null);

  return { triggers, formFields };
}

function sanitizeLabel(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 150) || 'Interactive reply';
}

/**
 * Verifies an interactive chat action against the bot's stored OpenUI Lang program.
 * The click is attributed only by the clicked node's program identity; form values must belong to the form
 * that contains that node, and context keys must be declared by the step it sent. Returns a sanitized label
 * derived from the stored program.
 */
export function hyperBotOpenUiActionLabel(openui: string, action: HyperBotOpenUiAction): string | null {
  if (!HyperBotOpenUiSourceSchema.safeParse(openui).success) return null;
  const sourceId = action.sourceStatementId;
  if (!sourceId) return null;
  try {
    if (hyperOpenUiSourceProblems(openui).length) return null;
    const parsed = hyperOpenUiParser('chat').parse(openui);
    if (parsed.meta.incomplete || parsed.meta.errors.some(error => error.severity !== 'warning')) return null;
    if (!parsed.root && !parsed.rootExpression) return null;

    const { triggers, formFields } = collectProgramMetadata(parsed.root, parsed.rootExpression);
    const contextKeys = action.context ? Object.keys(action.context) : [];
    const formKeys = action.formState ? Object.keys(action.formState) : [];
    const sentLabel = action.label.trim();

    for (const trigger of triggers) {
      if (!trigger.ids.has(sourceId)) continue;
      if (action.formName !== undefined && action.formName !== trigger.formName) continue;
      if (formKeys.length) {
        const fields = trigger.formName && action.formName === trigger.formName ? formFields.get(trigger.formName) : undefined;
        if (!fields || formKeys.some(key => !fields.has(key))) continue;
      }
      const steps = trigger.toAssistantSteps.filter(step => contextKeys.every(key => step.allowedContextKeys.has(key)));
      // A multi-step action sends one message per @ToAssistant step: match the step by its message.
      const exact = steps.find(step => step.message !== null && step.message.trim() === sentLabel);
      if (exact) return sanitizeLabel(exact.message);
      // Prefer the static label stored in the bot's program; the sent label is used only for dynamic messages.
      if (steps.some(step => step.message === null)) return sanitizeLabel(trigger.label ?? action.label);
      if (steps.length === 1) return sanitizeLabel(steps[0]!.message);
    }
    return null;
  } catch {
    return null;
  }
}
