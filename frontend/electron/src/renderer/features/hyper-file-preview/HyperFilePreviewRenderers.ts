import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { HyperFilePreviewKind } from './HyperFilePreviewKind';

/** What a renderer for a binary file type receives. */
export interface HyperFilePreviewRendererProps {
  readonly data: Uint8Array;
  readonly name: string;
  readonly size: number;
  /** Identifies the file across visits, so a renderer can keep its place (a PDF's page and zoom). */
  readonly positionKey: string;
}

/**
 * Renderers for binary file types, loaded on first use. Text, Markdown and CSV/TSV are rendered by the view itself.
 * A kind without an entry shows the fallback with Open and Save; to add docx, xlsx or pptx, add its lazy component here.
 */
export const HYPER_FILE_PREVIEW_RENDERERS: Partial<Record<HyperFilePreviewKind, LazyExoticComponent<ComponentType<HyperFilePreviewRendererProps>>>> = {
  image: lazy(() => import('./HyperFilePreviewImage')),
  pdf: lazy(() => import('./HyperFilePreviewPdf')),
};
