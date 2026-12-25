// Ported from t3code (packages/shared/src/markdownFrontmatter.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.

const LEADING_FRONTMATTER =
  /^\uFEFF?---[ \t]*(?:\r\n|\r|\n)(?:[\s\S]*?(?:\r\n|\r|\n))??(?:---|\.\.\.)[ \t]*(?=\r\n|\r|\n|$)/;

/**
 * Blanks a leading YAML frontmatter block so the rendered preview skips it instead of showing a rule and a setext
 * heading. Masked characters become spaces and line breaks stay, so line positions do not move.
 */
export function hyperMaskMarkdownFrontmatter(markdown: string): string {
  return markdown.replace(LEADING_FRONTMATTER, block => block.replace(/[^\r\n]/g, ' '));
}
