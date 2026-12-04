import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';

/**
 * Core domain "documents": the content of any document page in the workspace (project documents and every other
 * document page). Page names, icons, moves and the trash are in core-workspace. Main side:
 * src/main/HyperBotsCoreDocuments.ts. Rewriting or editing existing text needs the owner's explicit Allow, like
 * hypertask_update_document; adding a page or a section follows the permission level.
 */
export const HYPER_BOTS_CORE_DOCUMENTS = hyperBotsCoreDomain('core-documents', 'Documents',
  'content of any document page: read it in parts, create a document page (Markdown, Rich Text, HTML or interactive) under any page, append a section, edit with exact find/replace, or rewrite it',
  {
    hypertask_read_doc_page: { access: 'read', label: 'Read document pages' },
    hypertask_create_doc_page: { access: 'write', label: 'Create document pages' },
    hypertask_append_doc_page: { access: 'write', label: 'Add sections to document pages' },
    // Changes or replaces text already on the page: asks unless the owner allowed this tool explicitly.
    hypertask_edit_doc_page: { access: 'write', label: 'Edit and rewrite document pages', requiresExplicitAllow: true },
  });
