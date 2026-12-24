const safeFunctions = new Set(['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'COUNTA', 'ROUND', 'ABS', 'IF', 'AND', 'OR', 'NOT', 'TRUE', 'FALSE', 'SUMIF', 'COUNTIF']);

export function hyperBotSafeFormula(source: string) {
  const formula = source.slice(1);
  if (!formula || !/^[A-Za-z0-9$+\-*/%^=<>(),:. \t]+$/.test(formula) ||
      [...formula.matchAll(/[A-Za-z][A-Za-z0-9]*\$?[0-9]*/g)].some(([word]) => !safeFunctions.has(word.toUpperCase()) && !/^[A-Za-z]{1,3}\$?[1-9][0-9]{0,6}$/.test(word))) {
    throw new Error('Excel formulas may use cell references and common arithmetic functions. External references and active formulas are unavailable.');
  }
  return formula;
}

export function hyperBotSafeCsv(source: string) {
  if (!source) return '';
  // Unrolled (`[^"]*(?:""[^"]*)*`): a long quoted cell must not run the regex out of stack.
  const cells = /(?:"([^"]*(?:""[^"]*)*)"|([^",\r\n]*))([,\r\n]|$)/y;
  const output: string[] = [];
  let at = source.startsWith('\uFEFF') ? 1 : 0;
  while (at < source.length) {
    cells.lastIndex = at;
    const match = cells.exec(source);
    if (!match || !match[0].length) throw new Error('Provide valid comma-separated CSV with double-quoted fields.');
    let value = match[1]?.replaceAll('""', '"') ?? match[2]!;
    if (/^[\s\uFEFF]*[=+@-]|^[\t\r\n]|^sep\s*=/i.test(value) && !/^-(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) value = "'" + value;
    const delimiter = match[3]!;
    output.push(/[",;\r\n]|^\s|\s$/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value, delimiter);
    at = cells.lastIndex;
    if (delimiter === '\r' && source[at] === '\n') { output.push('\n'); at++; }
  }
  return (source.startsWith('\uFEFF') ? '\uFEFF' : '') + output.join('');
}
