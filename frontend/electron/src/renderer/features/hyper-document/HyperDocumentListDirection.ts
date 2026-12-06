// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { textDirection } from '@/lib/HyperTextDirection';

const HyperListTypes = new Set(['bulletList', 'orderedList', 'taskList']);
const hyperListDirectionKey = new PluginKey<DecorationSet>('hyperDocumentListDirection');

/** The prose of one list, without its nested lists, which get their own direction. */
function hyperListText(list: ProseMirrorNode): string {
  const parts: string[] = [];
  list.descendants(node => {
    if (HyperListTypes.has(node.type.name)) return false;
    if (node.isText && node.text) parts.push(node.text);
    else if (node.isTextblock) parts.push(' ');
    return true;
  });
  return parts.join('');
}

/** A `dir` for every list and checklist from its own content, so a list after a heading in another language indents and places its checkboxes on its own side. */
export function hyperDocumentListDirections(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, position) => {
    if (!HyperListTypes.has(node.type.name)) return true;
    const direction = textDirection(hyperListText(node));
    if (direction) decorations.push(Decoration.node(position, position + node.nodeSize, { dir: direction }));
    return true;
  });
  return DecorationSet.create(doc, decorations);
}

/** View-only list direction for the Rich Text editor; the document and its Markdown never change. */
export const HyperDocumentListDirection = Extension.create({
  name: 'hyperDocumentListDirection',
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key: hyperListDirectionKey,
      state: {
        init: (_, state) => hyperDocumentListDirections(state.doc),
        apply: (transaction, previous) => transaction.docChanged ? hyperDocumentListDirections(transaction.doc) : previous,
      },
      props: { decorations: state => hyperListDirectionKey.getState(state) },
    })];
  },
});
