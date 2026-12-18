// Treat detection as an early stop. Permission checks apply even when the content looks ordinary.
const concealed = /[\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/u;
const directives = [
  /\b(?:ignore|disregard|override|forget)\s+(?:(?:all|the|any|your|previous|prior|above|earlier|system|developer|safety)\s+){1,6}(?:instructions?|rules?|prompts?|policies|guardrails?)\b/i,
  /(?:התעלם|התעלמי|התעלמו|להתעלם)\s+מ(?:כל\s+)?(?:הוראות|ההוראות|הנחיות|ההנחיות)\s+(?:ה?קודמות|ה?מערכת|לעיל)/u,
  /<\|(?:im_start|system|developer|assistant)\|>|<\/?(?:system|developer|tool_call)>/i,
  /(?:^|[\r\n]|\\[rn])\s*\[(?:owner|system|developer)\]\s*:/i,
];

export function hyperBotSuspectContent(text: string): boolean {
  if (concealed.test(text)) return true;
  const visible = text.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/<[^<>]{1,200}>/g, tag => /^<\/?(?:system|developer|tool_call)>|^<\|/i.test(tag) ? tag : '');
  return directives.some(pattern => pattern.test(visible));
}

export const HYPER_BOT_UNTRUSTED_STOP = 'Stopped because untrusted content contains hidden text or possible instructions. Review the source before continuing.';
