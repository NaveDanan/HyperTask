import { describe, expect, test } from 'vitest';
import {
  hyperOpenUiDocumentPrompt,
  hyperOpenUiMerge,
  hyperOpenUiValidate,
} from '@shared/HyperOpenUiSpec';
import {
  hyperBotOpenUiActionLabel,
  hyperBotOpenUiPrompt,
  hyperBotOpenUiReply,
} from './HyperBotOpenUi';

describe('HyperBotOpenUi', () => {
  test('generates chat and document prompts with OpenUI Lang signatures', () => {
    expect(hyperBotOpenUiPrompt).toContain('```openui-lang');
    expect(hyperBotOpenUiPrompt).toContain('Root(children:');
    expect(hyperBotOpenUiPrompt).toContain('@ToAssistant');
    expect(hyperBotOpenUiPrompt).not.toContain('NavigateView');

    const docPrompt = hyperOpenUiDocumentPrompt({ editMode: true });
    expect(docPrompt).toContain('NavigateView');
    expect(docPrompt).toContain('BarChart');
    expect(docPrompt).toContain('Metric');
  });

  test('extracts valid fenced openui-lang and openui blocks while preserving Markdown prose', () => {
    const content = [
      'Here is your **summary**.',
      '',
      '```openui-lang',
      '$focus = "Release"',
      'root = Root([card])',
      'card = Card([form], "Sprint Plan")',
      'form = Form("plan", [focusField, submit])',
      'focusField = TextField("focus", "Focus", "Goal", "shortText", $focus)',
      'submit = Button("Run plan", @ToAssistant("Run plan", {focus: $focus}), "primary")',
      '```',
      '',
      'Let me know if you want changes.',
    ].join('\n');

    const parsed = hyperBotOpenUiReply(content);
    expect(parsed.text).toBe('Here is your **summary**.\n\nLet me know if you want changes.');
    expect(parsed.openui).toContain('root = Root([card])');

    const shortFence = hyperBotOpenUiReply('Quick status:\n```openui\nroot = Root([m])\nm = Metric("Tasks", 12)\n```');
    expect(shortFence.text).toBe('Quick status:');
    expect(shortFence.openui).toContain('Metric("Tasks", 12)');
  });

  test('leaves plain Markdown and non-OpenUI fenced code blocks untouched', () => {
    const markdown = 'Use this code:\n```ts\nconst x = 1;\n```';
    expect(hyperBotOpenUiReply(markdown)).toEqual({ text: markdown });
  });

  test('falls back cleanly to Markdown when OpenUI Lang is unclosed, invalid, uses Query/Mutation, or has unsafe URLs', () => {
    const unclosed = 'Summary text.\n```openui-lang\nroot = Root([t])\nt = Text("hi")';
    expect(hyperBotOpenUiReply(unclosed)).toEqual({ text: 'Summary text.' });

    const unknownComp = 'Keep **this**.\n```openui-lang\nroot = MysteryWidget("x")\n```';
    expect(hyperBotOpenUiReply(unknownComp)).toEqual({ text: 'Keep **this**.' });

    const withQuery = 'Live data.\n```openui-lang\nq = Query("list_tasks", {}, [])\nroot = Root([t])\nt = Text("hi")\n```';
    expect(hyperBotOpenUiReply(withQuery)).toEqual({ text: 'Live data.' });

    const unsafeUrl = ['Click below.\n```openui-lang\nroot = Root([b])\nb = Button("Open", @OpenUrl("', 'javascript', ':', 'alert(1)"))\n```'].join('');
    expect(hyperBotOpenUiReply(unsafeUrl)).toEqual({ text: 'Click below.' });

    const safeUrl = 'Docs.\n```openui-lang\nroot = Root([b])\nb = Button("Docs", @OpenUrl("https://example.com/docs"))\n```';
    expect(hyperBotOpenUiReply(safeUrl).openui).toContain('@OpenUrl("https://example.com/docs")');
  });

  test('verifies interactive actions strictly against the stored OpenUI Lang program', () => {
    const code = [
      '$focus = "Release"',
      'root = Root([card])',
      'card = Card([form, docsBtn, defaultBtn], "Planner")',
      'form = Form("plan", [focusField, submitBtn])',
      'focusField = TextField("focus", "Focus area", null, "shortText", $focus)',
      'submitBtn = Button("Build my plan", @ToAssistant("Build plan now", {focus: $focus}), "primary")',
      'docsBtn = Button("Open Docs", @OpenUrl("https://example.com"))',
      'defaultBtn = Button("Continue")',
    ].join('\n');

    // Uses stored label/message rather than forged renderer label
    expect(hyperBotOpenUiActionLabel(code, {
      type: 'continue_conversation',
      label: 'Forged label',
      sourceStatementId: 'submitBtn',
      formName: 'plan',
      context: { focus: 'QA' },
      formState: { focus: 'QA' },
    })).toBe('Build plan now');

    // Button without explicit action defaults to continue_conversation with its label
    expect(hyperBotOpenUiActionLabel(code, {
      type: 'continue_conversation',
      label: 'Continue',
      sourceStatementId: 'defaultBtn',
    })).toBe('Continue');

    // Rejects non-button source statement
    expect(hyperBotOpenUiActionLabel(code, {
      type: 'continue_conversation',
      label: 'Focus area',
      sourceStatementId: 'focusField',
    })).toBeNull();

    // Rejects OpenUrl-only button claiming to send continue_conversation
    expect(hyperBotOpenUiActionLabel(code, {
      type: 'continue_conversation',
      label: 'Open Docs',
      sourceStatementId: 'docsBtn',
    })).toBeNull();

    // Rejects undeclared context keys, form names, and form fields
    expect(hyperBotOpenUiActionLabel(code, {
      type: 'continue_conversation',
      label: 'Build plan now',
      sourceStatementId: 'submitBtn',
      context: { injected: 'bad' },
    })).toBeNull();

    expect(hyperBotOpenUiActionLabel(code, {
      type: 'continue_conversation',
      label: 'Build plan now',
      sourceStatementId: 'submitBtn',
      formName: 'other_form',
    })).toBeNull();

    expect(hyperBotOpenUiActionLabel(code, {
      type: 'continue_conversation',
      label: 'Build plan now',
      sourceStatementId: 'submitBtn',
      formState: { secretField: 'nope' },
    })).toBeNull();
  });

  test('rejects programs whose references expand past the node budget', () => {
    // 447 characters that expand to 4^7 = 16,384 Text occurrences when references are inlined.
    const bomb = [
      'root = Root([a])',
      'a = Stack([b, b, b, b])',
      'b = Stack([c, c, c, c])',
      'c = Stack([d, d, d, d])',
      'd = Stack([e, e, e, e])',
      'e = Stack([f, f, f, f])',
      'f = Stack([g, g, g, g])',
      'g = Text("x")',
    ].join('\n');
    expect(hyperBotOpenUiReply(`Summary.\n\`\`\`openui-lang\n${bomb}\n\`\`\``)).toEqual({ text: 'Summary.' });
    expect(hyperOpenUiValidate(bomb, 'chat').valid).toBe(false);
    expect(hyperBotOpenUiActionLabel(`${bomb}\nbtn = Button("Go")`, { type: 'continue_conversation', label: 'Go', sourceStatementId: 'btn' })).toBeNull();

    // @Each multiplies its template by the longest array in the program.
    const each = [
      'items = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p"]',
      'root = Root([outer])',
      'outer = Stack(@Each(items, "x", Stack(@Each(items, "y", Stack(@Each(items, "z", Text(z))))))))',
    ].join('\n');
    expect(hyperOpenUiValidate(each, 'chat').valid).toBe(false);

    const ordinary = ['root = Root([a])', 'a = Stack([b, b, b])', 'b = Text("ok")'].join('\n');
    expect(hyperOpenUiValidate(ordinary, 'chat').valid).toBe(true);
  });

  test('rejects programs with trailing garbage or skipped lines instead of rendering an empty panel', () => {
    expect(hyperBotOpenUiReply('Summary.\n```openui-lang\nroot = Root([t])\nt = Text("hi")\n???\n```')).toEqual({ text: 'Summary.' });
    expect(hyperBotOpenUiReply('Summary.\n```openui-lang\nroot = Root([t])\nt = Text("hi") Text("again")\n```')).toEqual({ text: 'Summary.' });
    expect(hyperBotOpenUiReply('Summary.\n```openui-lang\nroot = Root([t])\nnot a statement\nt = Text("hi")\n```')).toEqual({ text: 'Summary.' });
    expect(hyperBotOpenUiReply('Summary.\n```openui-lang\nroot = Root([t])\nt = Text("hi" ^ 2)\n```')).toEqual({ text: 'Summary.' });
    expect(hyperOpenUiValidate('root = Root([t])\nt = Text("hi")\n???', 'chat')).toMatchObject({ valid: false });

    const fine = [
      '# comment line',
      '$show = true',
      'root = Root([card])',
      'card = Card([t, cond, Stack([Text("a"), Text(\'b\'),], "horizontal")], "Title") // trailing comment',
      't = Text("Total: " + 3 * (2 - 1), "muted")',
      'cond = $show && !false ? Button("Yes", @ToAssistant("Yes", {n: -1.5e2})) : null',
    ].join('\n');
    expect(hyperOpenUiValidate(fine, 'chat')).toEqual({ valid: true, errors: [], incomplete: false });
    expect(hyperBotOpenUiReply(`Ok.\n\`\`\`openui-lang\n${fine}\n\`\`\``).openui).toBe(fine);
  });

  test('identifies each actionable node by its program identity, including inline and conditional buttons', () => {
    const code = [
      '$more = true',
      'root = Root([card])',
      'card = Card([Button("Show budget", @ToAssistant("Explain")), Button("Explain", @ToAssistant("Explain more")), cond])',
      'cond = $more ? Button("Yes", @ToAssistant("Yes please")) : Text("Nothing else")',
    ].join('\n');
    const act = (sourceStatementId: string | undefined, label: string) => hyperBotOpenUiActionLabel(code, {
      type: 'continue_conversation', label, ...(sourceStatementId ? { sourceStatementId } : {}),
    });

    expect(act('card.0', 'Explain')).toBe('Explain');
    expect(act('card.1', 'Explain more')).toBe('Explain more');
    // The label always comes from the identified button, never from another button that sends the sent label.
    expect(act('card.0', 'Explain more')).toBe('Explain');
    expect(act('card.1', 'Explain')).toBe('Explain more');
    // Without an identity the click cannot be attributed.
    expect(act(undefined, 'Explain')).toBeNull();
    // A button that only renders when a condition holds is still a valid source.
    expect(act('cond.0', 'Yes please')).toBe('Yes please');
    expect(act('cond.1', 'Nothing else')).toBeNull();
  });

  test('accepts the payloads the chat renderer sends for bound inputs and form-scoped buttons', () => {
    // The prompt advertises bindable input values, which only works when the prop schema itself is reactive.
    expect(hyperBotOpenUiPrompt).toContain('$binding<string>');
    const bound = [
      '$focus = "Release"',
      '$urgent = false',
      'root = Root([form])',
      'form = Form("plan", [field, urgent, btn])',
      'field = TextField("focus", "Focus", null, "shortText", $focus)',
      'urgent = Switch("urgent", "Urgent", $urgent)',
      'btn = Button("Go", @ToAssistant("Go", {focus: $focus, urgent: $urgent}), "primary")',
    ].join('\n');
    expect(hyperBotOpenUiActionLabel(bound, {
      type: 'continue_conversation', label: 'Go', sourceStatementId: 'btn', formName: 'plan',
      context: { focus: 'QA', urgent: true }, formState: { focus: 'QA', urgent: true },
    })).toBe('Go');

    const search = [
      'root = Root([form])',
      'form = Form("search", [query, go])',
      'query = TextField("query", "Search")',
      'go = Button("Search", @ToAssistant("Search"), "primary")',
    ].join('\n');
    expect(hyperBotOpenUiActionLabel(search, {
      type: 'continue_conversation', label: 'Search', sourceStatementId: 'go', formName: 'search', formState: { query: 'budget' },
    })).toBe('Search');
  });

  test('validates form fields against the form that contains the clicked button', () => {
    const code = [
      'root = Root([a, b, outside])',
      'a = Form("alpha", [alphaName, alphaBtn])',
      'alphaName = TextField("name", "Name")',
      'alphaBtn = Button("Send alpha", @ToAssistant("Send alpha"))',
      'b = Form("beta", [betaSecret, betaBtn])',
      'betaSecret = TextField("draft", "Draft")',
      'betaBtn = Button("Send beta", @ToAssistant("Send beta"))',
      'outside = Button("Outside", @ToAssistant("Outside"))',
    ].join('\n');
    const base = { type: 'continue_conversation' as const };

    expect(hyperBotOpenUiActionLabel(code, { ...base, label: 'Send alpha', sourceStatementId: 'alphaBtn', formName: 'alpha', formState: { name: 'Ada' } })).toBe('Send alpha');
    // A field from another form is rejected even though it is declared somewhere in the program.
    expect(hyperBotOpenUiActionLabel(code, { ...base, label: 'Send alpha', sourceStatementId: 'alphaBtn', formName: 'alpha', formState: { draft: 'x' } })).toBeNull();
    // The form name must be the clicked button's own form.
    expect(hyperBotOpenUiActionLabel(code, { ...base, label: 'Send alpha', sourceStatementId: 'alphaBtn', formName: 'beta', formState: { draft: 'x' } })).toBeNull();
    // A button outside any form carries no form state.
    expect(hyperBotOpenUiActionLabel(code, { ...base, label: 'Outside', sourceStatementId: 'outside' })).toBe('Outside');
    expect(hyperBotOpenUiActionLabel(code, { ...base, label: 'Outside', sourceStatementId: 'outside', formState: { draft: 'x' } })).toBeNull();
    expect(hyperBotOpenUiActionLabel(code, { ...base, label: 'Outside', sourceStatementId: 'outside', formName: 'beta' })).toBeNull();
  });

  test('validates each @ToAssistant step of a multi-step action by its own message', () => {
    const code = [
      'root = Root([btn])',
      'btn = Button("Go", Action([@ToAssistant("First step"), @ToAssistant("Second step")]))',
    ].join('\n');
    const act = (label: string) => hyperBotOpenUiActionLabel(code, { type: 'continue_conversation', label, sourceStatementId: 'btn' });
    expect(act('First step')).toBe('First step');
    expect(act('Second step')).toBe('Second step');
    expect(act('Third step')).toBeNull();
  });

  test('validates document pages (including NavigateView) and merges incremental patches', () => {
    const initial = [
      'root = Root([header, nav])',
      'header = Heading("Project Home", "h1")',
      'nav = Button("Open Board", @NavigateView("view-123", "Kanban"), "primary")',
    ].join('\n');

    expect(hyperOpenUiValidate(initial, 'document')).toEqual({ valid: true, errors: [], incomplete: false });
    expect(hyperOpenUiValidate(initial, 'chat').valid).toBe(false);

    const merged = hyperOpenUiMerge(initial, 'header = Heading("Updated Home", "h1")');
    expect(merged).toContain('Updated Home');
    expect(merged).toContain('NavigateView("view-123"');
    expect(hyperOpenUiValidate(merged, 'document').valid).toBe(true);
  });
});
