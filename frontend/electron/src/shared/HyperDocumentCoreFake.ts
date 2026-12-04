// Copyright (c) HyperTask by NaveDanan. All rights reserved.
// Test support: an in-memory stand-in for the Rust document core with its write semantics.
import { clone, create, fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  ApplyActionPayloadPBSchema,
  BlockActionTypePB,
  BlockPBSchema,
  CloseDocumentPayloadPBSchema,
  DocumentDataPBSchema,
  DocumentTextPBSchema,
  OpenDocumentPayloadPBSchema,
  TextDeltaPayloadPBSchema,
  type BlockActionPayloadPB,
  type DocumentDataPB,
} from './protobuf/hyper-document/entities_pb';
import { ErrorCode } from './protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from './protobuf/hyper-error/errors_pb';
import { hyperDocumentHash } from './HyperDocumentModel';
import type { HyperDocumentCoreReply } from './HyperDocumentWriter';

/**
 * Like collab-document: ApplyAction runs the actions in order and keeps the ones before a failing action
 * (BlockAlreadyExists, BlockIsNotFound); deleting a block deletes its children and its text.
 *
 * With `revisions` on it is also like the current core: documents are read with a content revision, and an
 * ApplyAction that carries an expected revision is applied only to exactly that content (else ErrorCode.Conflict).
 * Off, it is a core from before revisions (empty revision, expected revision ignored).
 */
export class HyperDocumentCoreFake {
  readonly docs = new Map<string, DocumentDataPB>();
  readonly opened = new Set<string>();
  readonly events: string[] = [];
  revisions = false;
  /** Called after every change, like DidReceiveUpdate. */
  onChange?: (documentId: string) => void;
  /** Called before each event runs; may throw or delay to simulate failures and races. */
  before?: (event: string, documentId: string) => Promise<void> | void;

  get(documentId: string): DocumentDataPB {
    return clone(DocumentDataPBSchema, this.docs.get(documentId)!);
  }

  readonly request = async (event: string, payload: Uint8Array): Promise<HyperDocumentCoreReply> => {
    this.events.push(event);
    try {
      switch (event) {
        case 'OpenDocument':
        case 'GetDocumentData': {
          const { documentId } = fromBinary(OpenDocumentPayloadPBSchema, payload);
          await this.before?.(event, documentId);
          const doc = this.docs.get(documentId);
          if (!doc) return this.error(ErrorCode.RecordNotFound, 'Document not found');
          if (event === 'OpenDocument') this.opened.add(documentId);
          return this.ok(toBinary(DocumentDataPBSchema, this.revisions ? { ...clone(DocumentDataPBSchema, doc), revision: this.revision(doc) } : doc));
        }
        case 'CloseDocument': {
          const { documentId } = fromBinary(CloseDocumentPayloadPBSchema, payload);
          this.opened.delete(documentId);
          return this.ok();
        }
        case 'GetDocumentText': {
          const { documentId } = fromBinary(OpenDocumentPayloadPBSchema, payload);
          return this.ok(toBinary(DocumentTextPBSchema, create(DocumentTextPBSchema, { text: this.text(documentId) })));
        }
        case 'CreateText':
        case 'ApplyTextDeltaEvent': {
          const args = fromBinary(TextDeltaPayloadPBSchema, payload);
          await this.before?.(event, args.documentId);
          const doc = this.docs.get(args.documentId);
          if (!doc || !this.opened.has(args.documentId)) return this.error(ErrorCode.InvalidRequest, 'Document is not open');
          if (args.oneOfDelta.case === 'delta') doc.meta!.textMap[args.textId] = args.oneOfDelta.value;
          this.onChange?.(args.documentId);
          return this.ok();
        }
        case 'ApplyAction': {
          const args = fromBinary(ApplyActionPayloadPBSchema, payload);
          await this.before?.(event, args.documentId);
          const doc = this.docs.get(args.documentId);
          if (!doc || !this.opened.has(args.documentId)) return this.error(ErrorCode.InvalidRequest, 'Document is not open');
          if (this.revisions && args.oneOfExpectedRevision.case === 'expectedRevision' && args.oneOfExpectedRevision.value !== this.revision(doc)) {
            return this.error(ErrorCode.Conflict, 'The document changed since it was read; nothing was applied.');
          }
          try {
            for (const action of args.actions) {
              if (!action.payload) throw new Error('The block is not found');
              this.apply(doc, action.action, action.payload);
            }
          } finally {
            this.onChange?.(args.documentId);
          }
          return this.ok();
        }
        default:
          return this.error(ErrorCode.InvalidRequest, `Unexpected event ${event}`);
      }
    } catch (error) {
      return this.error(ErrorCode.Internal, error instanceof Error ? error.message : String(error));
    }
  };

  /** The content revision of a document (the real core hashes the same content canonically). */
  revision(doc: DocumentDataPB): string {
    return hyperDocumentHash(JSON.stringify(toBinary(DocumentDataPBSchema, { ...clone(DocumentDataPBSchema, doc), revision: '' })));
  }

  private apply(doc: DocumentDataPB, type: BlockActionTypePB, payload: BlockActionPayloadPB) {
    const meta = doc.meta!;
    if (type === BlockActionTypePB.InsertText) {
      if (payload.oneOfTextId.case !== 'textId' || payload.oneOfDelta.case !== 'delta') throw new Error('Text action params error');
      meta.textMap[payload.oneOfTextId.value] = payload.oneOfDelta.value;
      return;
    }
    const block = payload.oneOfBlock.case === 'block' ? payload.oneOfBlock.value : undefined;
    if (!block) throw new Error('The block is not found');
    switch (type) {
      case BlockActionTypePB.Insert: {
        if (doc.blocks[block.id]) throw new Error('The block already exists');
        const parentId = block.parentId || (payload.oneOfParentId.case === 'parentId' ? payload.oneOfParentId.value : '');
        const parent = doc.blocks[parentId];
        if (!parent) throw new Error('The parent is not found');
        doc.blocks[block.id] = create(BlockPBSchema, { ...block, parentId });
        meta.childrenMap[block.childrenId] = { $typeName: 'ChildrenPB', children: [] } as never;
        const siblings = meta.childrenMap[parent.childrenId]!.children;
        const prev = payload.oneOfPrevId.case === 'prevId' ? siblings.indexOf(payload.oneOfPrevId.value) : -1;
        siblings.splice(prev >= 0 ? prev + 1 : 0, 0, block.id);
        return;
      }
      case BlockActionTypePB.Update: {
        const current = doc.blocks[block.id];
        if (!current) throw new Error('The block is not found');
        current.data = block.data;
        if (block.oneOfExternalId.case === 'externalId') current.oneOfExternalId = block.oneOfExternalId;
        return;
      }
      case BlockActionTypePB.Delete:
        this.delete(doc, block.id);
        return;
      default:
        throw new Error('Unsupported action');
    }
  }

  private delete(doc: DocumentDataPB, blockId: string) {
    const block = doc.blocks[blockId];
    if (!block) throw new Error('The block is not found');
    const meta = doc.meta!;
    for (const child of [...(meta.childrenMap[block.childrenId]?.children ?? [])]) {
      try { this.delete(doc, child); } catch { /* like unwrap_or_default */ }
    }
    const parent = doc.blocks[block.parentId];
    if (parent) {
      const siblings = meta.childrenMap[parent.childrenId]!;
      siblings.children = siblings.children.filter((id) => id !== blockId);
    }
    if (block.oneOfExternalId.case === 'externalId') delete meta.textMap[block.oneOfExternalId.value];
    delete meta.childrenMap[block.childrenId];
    delete doc.blocks[blockId];
  }

  /** GetDocumentText: the text of every block, depth first. */
  text(documentId: string): string {
    const doc = this.docs.get(documentId)!;
    const out: string[] = [];
    const walk = (id: string) => {
      const block = doc.blocks[id];
      if (!block) return;
      if (block.oneOfExternalId.case === 'externalId') {
        try {
          const ops = JSON.parse(doc.meta!.textMap[block.oneOfExternalId.value] ?? '[]') as Array<{ insert?: unknown }>;
          const text = ops.map((op) => (typeof op.insert === 'string' ? op.insert : '')).join('');
          if (text) out.push(text);
        } catch { /* skip */ }
      }
      for (const child of doc.meta!.childrenMap[block.childrenId]?.children ?? []) walk(child);
    };
    walk(doc.pageId);
    return out.join('\n');
  }

  private ok(payload = new Uint8Array()): HyperDocumentCoreReply {
    return { status: 0, payload };
  }

  private error(code: ErrorCode, msg: string): HyperDocumentCoreReply {
    return { status: 1, payload: toBinary(HyperErrorSchema, create(HyperErrorSchema, { code, msg })) };
  }
}
