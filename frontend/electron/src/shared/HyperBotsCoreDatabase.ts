import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';

/**
 * Core domains for databases: the data inside grid, board (Kanban), calendar and Gantt views. Two catalog domains, so
 * loading one stays small (HyperBotsCoreLoader): "databases" (structure, rows, cells and CSV export) and "database
 * fields & views" (fields, select options, filters, sorts, grouping, field settings, calculations, board/calendar
 * layout settings). Both are implemented by one factory. Never: AI fill, translate or summarize-row events, custom
 * prompts, or media uploads.
 * Main side: src/main/HyperBotsCoreDatabase.ts.
 */
export const HYPER_BOTS_CORE_DATABASE = hyperBotsCoreDomain('core-database', 'Databases',
  'data in grid, board (Kanban), calendar and Gantt views: read a database’s fields (IDs, types, options) and rows; create, edit, move, duplicate and delete rows and cells of any type; export CSV to files',
  {
    hypertask_db_get_schema: { access: 'read', label: 'Read database structure' },
    hypertask_db_list_rows: { access: 'read', label: 'List database rows' },
    hypertask_db_get_row: { access: 'read', label: 'Read a database row' },
    hypertask_db_create_rows: { access: 'write', label: 'Create database rows' },
    hypertask_db_update_cells: { access: 'write', label: 'Edit database cells' },
    hypertask_db_duplicate_row: { access: 'write', label: 'Duplicate database rows' },
    hypertask_db_move_row: { access: 'write', label: 'Move database rows' },
    hypertask_db_delete_rows: { access: 'write', label: 'Delete database rows', destructive: true },
    hypertask_db_export_csv: { access: 'write', label: 'Export a database view to CSV' },
  });

export const HYPER_BOTS_CORE_DATABASE_VIEWS = hyperBotsCoreDomain('core-database-views', 'Database fields & views',
  'a database’s fields and views: create, rename, retype, duplicate, reorder and delete fields; select options; filters, sorts, board grouping, field visibility and width, calculations, board/calendar settings (field IDs come from hypertask_db_get_schema in core-database)',
  {
    hypertask_db_create_field: { access: 'write', label: 'Create database fields' },
    hypertask_db_update_field: { access: 'write', label: 'Rename fields and change their format' },
    hypertask_db_change_field_type: { access: 'write', label: 'Change a field’s type', destructive: true },
    hypertask_db_duplicate_field: { access: 'write', label: 'Duplicate database fields' },
    hypertask_db_move_field: { access: 'write', label: 'Reorder database fields' },
    hypertask_db_delete_field: { access: 'write', label: 'Delete database fields', destructive: true },
    hypertask_db_set_field_settings: { access: 'write', label: 'Show, hide and resize fields' },
    hypertask_db_update_select_options: { access: 'write', label: 'Add, rename and recolor select options' },
    hypertask_db_delete_select_options: { access: 'write', label: 'Delete select options', destructive: true },
    hypertask_db_update_filters: { access: 'write', label: 'Change view filters' },
    hypertask_db_update_sorts: { access: 'write', label: 'Change view sorts' },
    hypertask_db_set_group_by: { access: 'write', label: 'Change board grouping' },
    hypertask_db_set_calculation: { access: 'write', label: 'Change field calculations' },
    hypertask_db_set_layout: { access: 'write', label: 'Change board and calendar settings' },
  });
