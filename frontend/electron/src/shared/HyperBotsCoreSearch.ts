import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';

/**
 * Core domain "search": one read-only search across the current workspace's page titles, document text and database
 * rows. Main side: src/main/HyperBotsCoreSearch.ts.
 */
export const HYPER_BOTS_CORE_SEARCH = hyperBotsCoreDomain('core-search', 'Search',
  'search the whole workspace: page titles, document text and database rows, with IDs, paths and snippets',
  {
    hypertask_search_workspace: { access: 'read', label: 'Search the workspace' },
  });
