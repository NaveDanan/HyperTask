import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import { HYPER_SIGNATURE_PICTURE_BYTES, type HyperSignatureLogo } from '@shared/HyperOutlookSignatures';
import { useTr } from '@/i18n';

/** Decode locally and re-encode the pixels only. The file path and EXIF data never leave the editor. */
export async function hyperSignaturePicture(file: File): Promise<HyperSignatureLogo> {
  if (!file.size || file.size > 8 * 1024 * 1024) throw Error('Invalid picture size');
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const mime = bytes.join(',') === '137,80,78,71,13,10,26,10' ? 'image/png'
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg' : undefined;
  if (!mime || (file.type && file.type !== mime)) throw Error('Invalid picture format');
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = bitmap;
    if (!width || !height || width * height > 16_000_000 || Math.max(width, height) > 8192) throw Error('Invalid picture dimensions');
    const canvas = document.createElement('canvas');
    for (let scale = Math.min(1, 1200 / width, 800 / height); scale > 0.01; scale *= 0.75) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      if (!context) break;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL(mime, 0.88).split(',')[1];
      if (data && data.length * 0.75 <= HYPER_SIGNATURE_PICTURE_BYTES) {
        return { mime, data, width: Math.min(320, canvas.width) };
      }
    }
    throw Error('Picture could not be resized');
  } finally { bitmap.close(); }
}

type Drag = { id: number; x: number; y: number; width: number; aspect: number; horizontal: number; vertical: number };
const clamp = (width: number) => Math.min(600, Math.max(1, Math.round(width)));
const corners = [
  [-1, -1, 'top-0 left-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize'],
  [1, -1, 'top-0 right-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize'],
  [-1, 1, 'bottom-0 left-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize'],
  [1, 1, 'bottom-0 right-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize'],
] as const;

export function hyperSignatureResize(drag: Drag, x: number, y: number) {
  const dx = (x - drag.x) * drag.horizontal;
  const dy = (y - drag.y) * drag.vertical;
  // Project the pointer onto the aspect-locked diagonal, independent of paragraph direction.
  return clamp(drag.width + (dx + dy / drag.aspect) / (1 + 1 / drag.aspect ** 2));
}

export function HyperSignatureObject({ node, editor, getPos, selected }: NodeViewProps) {
  const { tr } = useTr();
  const picture = useRef<HTMLImageElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<number>();
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const logo = node.attrs.logo as HyperSignatureLogo;
  const width = preview ?? logo.width ?? natural.width;
  const dimensions = width ? width + (natural.width ? ' × ' + Math.round(width * natural.height / natural.width) : '') + ' px' : '';
  function select() {
    const pos = getPos();
    if (editor.isEditable && typeof pos === 'number' && !selected) editor.commands.setNodeSelection(pos);
  }
  function resize(value: number) {
    const pos = getPos();
    if (!editor.isEditable || typeof pos !== 'number') return;
    const transaction = editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, logo: { ...logo, width: clamp(value) } });
    editor.view.dispatch(transaction.setSelection(NodeSelection.create(transaction.doc, pos)));
  }
  function start(event: PointerEvent<HTMLSpanElement>, horizontal: number, vertical: number) {
    if (!editor.isEditable || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = picture.current!.getBoundingClientRect();
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, horizontal, vertical,
      width: rect.width || width || 320, aspect: rect.width && rect.height ? rect.width / rect.height : 1 };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    handle.current?.focus({ preventScroll: true });
  }
  function finish() { drag.current = null; setPreview(undefined); }
  function keyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!editor.isEditable) return;
    const pos = getPos();
    if (typeof pos !== 'number') return;
    if (event.key === 'Escape') {
      if (drag.current) finish();
      else editor.chain().setTextSelection(pos + 1).focus().run();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      editor.chain().deleteRange({ from: pos, to: pos + 1 }).focus().run();
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      const sign = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : -1;
      resize((width || picture.current?.clientWidth || 320) + sign * (event.shiftKey ? 10 : 1));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  return <NodeViewWrapper as="span" contentEditable={false} className="inline">
    <span className="relative inline-block max-w-full align-middle" style={{ width: width || undefined }}>
      <button type="button" ref={handle} aria-label={tr('hyperSettings.signatures.logo') + ' ' + dimensions}
        aria-description={tr('hyperSettings.signatures.resizeHelp')} aria-pressed={selected} onKeyDown={keyDown}
        onFocus={select} onClick={select} className={'block w-full cursor-pointer rounded-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-blue-700 ' +
          (selected ? 'ring-2 ring-blue-600' : 'hover:ring-1 hover:ring-blue-400')}>
        <img ref={picture} className="block h-auto w-full" draggable={false} alt="" src={'data:' + logo.mime + ';base64,' + logo.data}
          onLoad={event => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
      </button>
      {selected && <>
        {corners.map(([horizontal, vertical, position]) => <span key={position} aria-hidden="true" data-signature-corner={horizontal + ',' + vertical}
          className={'absolute z-10 grid size-5 touch-none place-items-center select-none ' + position}
          onPointerDown={event => start(event, horizontal, vertical)}
          onPointerMove={event => {
            const active = drag.current;
            if (active?.id === event.pointerId) setPreview(hyperSignatureResize(active, event.clientX, event.clientY));
          }}
          onPointerUp={event => {
            const active = drag.current;
            if (active?.id !== event.pointerId) return;
            if (active.x !== event.clientX || active.y !== event.clientY) resize(hyperSignatureResize(active, event.clientX, event.clientY));
            finish();
          }} onPointerCancel={finish} onLostPointerCapture={finish}>
          <span className="pointer-events-none size-2.5 rounded-full border-2 border-blue-600 bg-white shadow-xs" />
        </span>)}
        <span className={'pointer-events-none absolute left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded bg-blue-700 px-1.5 py-0.5 text-[11px] leading-4 text-white shadow-sm ' +
          (preview ? 'bottom-2' : 'sr-only')} role="status" dir="ltr">{dimensions}</span>
      </>}
    </span>
  </NodeViewWrapper>;
}
