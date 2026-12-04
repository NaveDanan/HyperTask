// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import type { ToolSpec } from '@openuidev/lang-core';

/**
 * Live project data tools an interactive HyperDocument page can call with OpenUI Lang Query().
 * Shared so the renderer provider and Hyper-Bot's authoring guide describe the same tools.
 */
export const HYPER_DOCUMENT_PROJECT_TOOL_SPECS: ToolSpec[] = [
  {
    name: 'project_summary',
    description: 'Read project title, child view counts, task totals (total/open/completed/overdue), and upcoming event count.',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: {
      type: 'object',
      properties: {
        projectId: { type: ['string', 'null'] },
        title: { type: 'string' },
        childViewsCount: { type: 'number' },
        tasks: {
          type: 'object',
          properties: {
            total: { type: 'number' },
            open: { type: 'number' },
            completed: { type: 'number' },
            overdue: { type: 'number' },
            completionRate: { type: 'number' },
          },
        },
        upcomingEventsCount: { type: 'number' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'project_views',
    description: 'List child views in the project (id, name, layout) for navigation cards with @NavigateView(viewId).',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: {
      type: 'object',
      properties: {
        views: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              layout: { type: 'string' },
            },
          },
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'project_tasks',
    description: 'Read tasks from the project boards/grids (title, status, priority, dueDate, assignee, completed, overdue, viewId).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        priority: { type: 'string' },
        search: { type: 'string' },
        limit: { type: 'number' },
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        tasks: { type: 'array', items: { type: 'object' } },
        total: { type: 'number' },
        open: { type: 'number' },
        completed: { type: 'number' },
        overdue: { type: 'number' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'project_events',
    description: 'Read upcoming events from the project calendars (title, start, end, allDay, viewId).',
    inputSchema: {
      type: 'object',
      properties: {
        includePast: { type: 'boolean' },
        limit: { type: 'number' },
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        events: { type: 'array', items: { type: 'object' } },
        total: { type: 'number' },
      },
    },
    annotations: { readOnlyHint: true },
  },
];
