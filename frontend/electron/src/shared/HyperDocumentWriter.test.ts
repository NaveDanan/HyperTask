// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import { HyperDocumentCoreFake } from './HyperDocumentCoreFake';
import {
  HYPER_DOCUMENT_MAX_CONTENT, buildHyperDocumentInitialData, hyperDocumentDefaultPayload, hyperDocumentFingerprint, readHyperDocument,
} from './HyperDocumentModel';
import { HyperDocumentLockedError, hyperDocumentWrite } from './HyperDocumentWriter';
import { ApplyActionPayloadPBSchema, DocumentDataPBSchema, type ApplyActionPayloadPB, type DocumentDataPB } from './protobuf/hyper-document/entities_pb';
import { ViewIdPBSchema, ViewPBSchema } from './protobuf/hyper-folder/view_pb';

const markdown = (text: string) => hyperDocumentDefaultPayload('markdown', { markdown: text });

/** A standard document: one paragraph with `text`. */
function standard(text: string): DocumentDataPB {
  return create(DocumentDataPBSchema, {
    pageId: 'page',
    blocks: {
      page: { id: 'page', ty: 'page', data: '{}', parentId: '', childrenId: 'c_page' },
      p1: { id: 'p1', ty: 'paragraph', data: '{}', parentId: 'page', childrenId: 'c_p1', oneOfExternalId: { case: 'externalId', value: 't_p1' }, oneOfExternalType: { case: 'externalType', value: 'text' } },
    },
    meta: { childrenMap: { c_page: { children: ['p1'] }, c_p1: { children: [] } }, textMap: { t_p1: JSON.stringify([{ insert: text }]) } },
  });
}

describe('hyperDocumentWrite against a core with revisions', () => {
  it('applies the plan with the revision it read, texts included, in one ApplyAction', async () => {
    const core = new HyperDocumentCoreFake();
    core.revisions = true;
    core.docs.set('doc', standard('Owner text'));
    const base = readHyperDocument(core.get('doc')).fingerprint;
    const applied: ApplyActionPayloadPB[] = [];
    const request = async (event: string, payload: Uint8Array) => {
      if (event === 'ApplyAction') applied.push(fromBinary(ApplyActionPayloadPBSchema, payload));
      return core.request(event, payload);
    };
    const result = await hyperDocumentWrite(request, { documentId: 'doc', payload: markdown('Owner text\n\nBot text'), base });
    expect(result).toMatchObject({ status: 'saved', changed: true });
    expect(core.events).not.toContain('CreateText');
    expect(applied).toHaveLength(1);
    expect(applied[0]!.oneOfExpectedRevision).toEqual({ case: 'expectedRevision', value: expect.any(String) });
    expect(readHyperDocument(core.get('doc')).payload.markdown).toBe('Owner text\n\nBot text');
    expect(core.text('doc')).toContain('Bot text');
  });

  it('keeps a native edit that lands between its read and its apply, and reports the conflict', async () => {
    const core = new HyperDocumentCoreFake();
    core.revisions = true;
    core.docs.set('doc', standard('Owner starting text'));
    const base = readHyperDocument(core.get('doc')).fingerprint;
    let raced = false;
    core.before = (event) => {
      // The open editor types (ApplyTextDeltaEvent goes to the core directly, past the writer's lock).
      if (event === 'ApplyAction' && !raced) { raced = true; core.docs.get('doc')!.meta!.textMap.t_p1 = JSON.stringify([{ insert: 'NATIVE CHANGE Owner starting text' }]); }
    };
    const result = await hyperDocumentWrite(core.request, { documentId: 'doc', payload: markdown('Owner starting text\n\nBot appended text'), base });
    expect(raced).toBe(true);
    expect(result).toMatchObject({ status: 'conflict', payload: { markdown: 'NATIVE CHANGE Owner starting text' } });
    expect(core.text('doc')).toBe('NATIVE CHANGE Owner starting text');
  });

  it('refuses a page that was locked right before the change, and writes nothing', async () => {
    const core = new HyperDocumentCoreFake();
    core.revisions = true;
    core.docs.set('doc', standard('Locked source'));
    const request = async (event: string, payload: Uint8Array) => event === 'GetView'
      ? { status: 0, payload: toBinary(ViewPBSchema, create(ViewPBSchema, { id: fromBinary(ViewIdPBSchema, payload).value, oneOfIsLocked: { case: 'isLocked', value: true } })) }
      : core.request(event, payload);
    await expect(hyperDocumentWrite(request, { documentId: 'doc', payload: markdown('Changed'), refuseLocked: true })).rejects.toBeInstanceOf(HyperDocumentLockedError);
    expect(core.events).not.toContain('ApplyAction');
    expect(core.text('doc')).toBe('Locked source');
    // Without refuseLocked (the page editor) the write is not checked against the view.
    expect(await hyperDocumentWrite(request, { documentId: 'doc', payload: markdown('Changed') })).toMatchObject({ status: 'saved' });
  });

  it('still writes through a core without revisions (CreateText, then ApplyAction)', async () => {
    const core = new HyperDocumentCoreFake();
    core.docs.set('doc', buildHyperDocumentInitialData(markdown('One')));
    const result = await hyperDocumentWrite(core.request, { documentId: 'doc', payload: markdown('Two') });
    expect(result).toMatchObject({ status: 'saved', changed: true });
    expect(core.events).toContain('CreateText');
    expect(readHyperDocument(core.get('doc')).payload.markdown).toBe('Two');
  });
});

describe('readHyperDocument of a standard page longer than one HyperDocument page', () => {
  it('keeps the complete conversion in full, and its fingerprint covers the part past the cut', () => {
    const text = 'Start ' + 'x'.repeat(HYPER_DOCUMENT_MAX_CONTENT) + ' TAIL';
    const read = readHyperDocument(standard(text));
    expect(read.clipped).toBe(true);
    expect(read.payload.markdown).toHaveLength(HYPER_DOCUMENT_MAX_CONTENT);
    expect(read.full.markdown).toBe(text);
    expect(read.fingerprint).toBe(hyperDocumentFingerprint(read.full));
    expect(readHyperDocument(standard(text.replace('TAIL', 'TALE'))).fingerprint).not.toBe(read.fingerprint);
    const short = readHyperDocument(standard('Short'));
    expect(short).toMatchObject({ clipped: false, full: short.payload });
  });
});
