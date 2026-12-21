import { useEffect, useRef, useState } from 'react';
import { Mark, Node, type JSONContent } from '@tiptap/core';
import { EditorContent, ReactNodeViewRenderer, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { NodeSelection } from '@tiptap/pm/state';
import type { Node as DocumentNode } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { ImagePlus, Move, RefreshCw, Trash2 } from 'lucide-react';
import { HYPER_SIGNATURE_IMAGES, HYPER_SIGNATURE_LENGTH, hyperSignatureStyled, type HyperSignatureImage,
  type HyperSignatureLogo, type HyperSignaturePart, type HyperSignatureStyle } from '@shared/HyperOutlookSignatures';
import { useTr } from '@/i18n';
import { Button } from '@/components/ui/button';
import { HyperSignatureObject, hyperSignaturePicture } from './HyperSignatureImages';

const HyperSignatureMark = Mark.create({
  name: 'hyperSignatureStyle',
  inclusive: false,
  addAttributes: () => ({ original: { default: null } }),
  renderHTML: () => ['span', {}, 0],
});
const HyperSignaturePicture = Node.create({
  name: 'hyperSignaturePicture',
  inline: true, group: 'inline', atom: true, selectable: true,
  addAttributes: () => ({ logo: { default: null }, original: { default: null } }),
  // The clipboard and HTML paste path never serialize or parse inline image data.
  renderHTML: () => ['span', {}],
  addNodeView() { return ReactNodeViewRenderer(HyperSignatureObject, { as: 'span', stopEvent: () => true }); },
});
const extensions = [StarterKit.configure({
  blockquote: false, bold: false, bulletList: false, code: false, codeBlock: false, heading: false, horizontalRule: false,
  italic: false, link: false, listItem: false, listKeymap: false, orderedList: false, strike: false, underline: false, trailingNode: false,
}), HyperSignatureMark, HyperSignaturePicture];

function signatureDoc(parts: HyperSignaturePart[]): JSONContent {
  const lines: JSONContent[][] = [[]];
  parts.forEach((part, original) => {
    if (part.logo) lines.at(-1)!.push({ type: HyperSignaturePicture.name, attrs: { original, logo: part.logo } });
    const marks = hyperSignatureStyled(part) ? [{ type: HyperSignatureMark.name, attrs: { original } }] : [];
    part.text.split('\n').forEach((text, line) => {
      if (line) lines.push([]);
      if (text) lines.at(-1)!.push({ type: 'text', text, marks });
    });
  });
  return { type: 'doc', content: lines.map(content => ({ type: 'paragraph', content })) };
}

type Contents = { text: string; images: HyperSignatureImage[]; styles: HyperSignatureStyle[] };
export function hyperSignatureContents(doc: DocumentNode): Contents {
  const contents: Contents = { text: '', images: [], styles: [] };
  doc.forEach((line, _, index) => {
    if (index) contents.text += '\n';
    line.forEach(node => {
      const offset = contents.text.length;
      if (node.type.name === HyperSignaturePicture.name) {
        const { original, logo } = node.attrs;
        contents.images.push({ offset, logo, ...(Number.isInteger(original) && { original }) });
      } else if (node.type.name === 'hardBreak') contents.text += '\n';
      else if (node.isText) {
        contents.text += node.text;
        const original = node.marks.find(m => m.type.name === HyperSignatureMark.name)?.attrs.original;
        if (!Number.isInteger(original)) return;
        const previous = contents.styles.at(-1);
        if (previous && previous.original === original && previous.to === offset) previous.to = contents.text.length;
        else contents.styles.push({ original, from: offset, to: contents.text.length });
      }
    });
  });
  return contents;
}

function importedStyles(doc: DocumentNode, parts: HyperSignaturePart[]) {
  const styles: Decoration[] = [];
  doc.descendants((node, position) => {
    if (!node.isText) return;
    const original = node.marks.find(mark => mark.type.name === HyperSignatureMark.name)?.attrs.original;
    const part = parts[original];
    if (!part) return;
    const link = part.text === node.text ? part.href : undefined;
    const color = part.color ?? (link ? '#185abd' : '');
    const style = [part.bold && 'font-weight:bold', part.italic && 'font-style:italic', (part.underline || link) && 'text-decoration:underline',
      color && 'color:' + color].filter(Boolean).join(';');
    styles.push(Decoration.inline(position, position + node.nodeSize, { style, ...(link && { title: link }) }));
  });
  return DecorationSet.create(doc, styles);
}

type Props = {
  id: string; disabled: boolean; plain: boolean; parts: HyperSignaturePart[];
  onProcessing(value: boolean): void; onChange(value: Contents): void;
};
type Selection = { position: number; node: DocumentNode };

export function HyperSignatureEditor(props: Props) {
  const { tr } = useTr();
  const latest = useRef(props);
  latest.current = props;
  const input = useRef<HTMLInputElement>(null);
  const target = useRef<{ position: number; replace?: DocumentNode }>({ position: 1 });
  const [invalid, setInvalid] = useState(false);
  const [moving, setMoving] = useState<Selection>();
  const [selected, setSelected] = useState<Selection>();
  const [count, setCount] = useState(() => props.parts.filter(p => p.logo).length);
  const label = tr('hyperSettings.signatures.text');
  function reportSelection(selection: { from: number }) {
    setSelected(selection instanceof NodeSelection && selection.node.type.name === HyperSignaturePicture.name
      ? { position: selection.from, node: selection.node } : undefined);
  }
  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions, content: signatureDoc(props.parts), editable: !props.disabled,
    editorProps: {
      attributes: { id: props.id, role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, dir: 'auto',
        class: 'min-h-28 px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap outline-none [&_p]:m-0 [&_p]:[unicode-bidi:plaintext] [&_p]:[overflow-wrap:anywhere]' },
      decorations: state => latest.current.plain ? DecorationSet.empty : importedStyles(state.doc, latest.current.parts),
      handlePaste(view, event) {
        const file = event.clipboardData?.files[0];
        if (file) { void load(file, { position: view.state.selection.from }); return true; }
        const text = event.clipboardData?.getData('text/plain')?.replace(/\r\n?/g, '\n');
        if (text) view.dispatch(view.state.tr.insertText(text).scrollIntoView());
        return true;
      },
      handleDrop: () => true,
    },
    onSelectionUpdate: ({ editor }) => reportSelection(editor.state.selection),
    onUpdate: ({ editor }) => {
      const contents = hyperSignatureContents(editor.state.doc);
      setCount(contents.images.length);
      setMoving(undefined);
      reportSelection(editor.state.selection);
      latest.current.onChange(contents);
    },
  });
  useEffect(() => { editor?.setEditable(!props.disabled, false); }, [editor, props.disabled]);
  useEffect(() => { if (editor) editor.view.dispatch(editor.state.tr); }, [editor, props.plain]);

  async function load(file: File, request: typeof target.current) {
    if (!editor || !editor.isEditable || (!request.replace && count >= HYPER_SIGNATURE_IMAGES)) return;
    latest.current.onProcessing(true);
    setInvalid(false);
    try {
      const picture = await hyperSignaturePicture(file);
      if (editor.isDestroyed) return;
      const { position, replace } = request;
      if (replace && editor.state.doc.nodeAt(position) !== replace) return;
      const previous = replace?.attrs.logo as HyperSignatureLogo | undefined;
      const logo = { ...picture, width: previous?.width ?? picture.width };
      const image = editor.schema.nodes[HyperSignaturePicture.name]!.create({ logo });
      const transaction = editor.state.tr.replaceWith(position, position + (replace ? 1 : 0), image);
      editor.view.dispatch(transaction.setSelection(NodeSelection.create(transaction.doc, position)).scrollIntoView());
    } catch { setInvalid(true); }
    finally { latest.current.onProcessing(false); }
  }
  function choose(replace?: Selection) {
    if (!editor) return;
    target.current = replace ? { position: replace.position, replace: replace.node } : { position: editor.state.selection.to };
    input.current?.click();
  }
  function move() {
    if (!editor || !moving || editor.state.doc.nodeAt(moving.position) !== moving.node) return;
    const transaction = editor.state.tr.delete(moving.position, moving.position + 1);
    const destination = transaction.mapping.map(editor.state.selection.from);
    transaction.insert(destination, moving.node);
    editor.view.dispatch(transaction.setSelection(NodeSelection.create(transaction.doc, destination)).scrollIntoView());
    setMoving(undefined);
  }

  return <div className="min-w-0 space-y-2">
    <input ref={input} type="file" accept="image/jpeg,image/png" hidden disabled={props.disabled} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void load(file, target.current);
    }} />
    <div className="@container overflow-hidden rounded-lg border border-input focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30">
      <div className="flex flex-wrap items-center gap-1 border-b bg-muted/40 p-1.5">
        {moving ? <>
          <Button type="button" size="xs" disabled={props.disabled || !!selected} onClick={move}>{tr('hyperSettings.signatures.placeImage')}</Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => setMoving(undefined)}>{tr('hyperSettings.signatures.cancel')}</Button>
        </> : <>
          <Button type="button" size="xs" variant="ghost" disabled={!editor || props.disabled || count >= HYPER_SIGNATURE_IMAGES}
            title={tr('hyperSettings.signatures.addImage')} onClick={() => choose()}><ImagePlus />
            <span className={selected ? 'sr-only @min-[350px]:not-sr-only' : ''}>{tr('hyperSettings.signatures.addImage')}</span>
          </Button>
          {selected && <><span aria-hidden="true" className="mx-0.5 h-4 border-s" />
            <Button type="button" size="xs" variant="ghost" disabled={props.disabled} onClick={() => {
              setMoving(selected);
              editor?.chain().setTextSelection(selected.position + 1).focus().run();
            }}><Move />{tr('hyperSettings.signatures.moveImage')}</Button>
            <Button type="button" size="xs" variant="ghost" disabled={props.disabled} onClick={() => choose(selected)}>
              <RefreshCw />{tr('hyperSettings.signatures.replaceImage')}</Button>
            <Button type="button" size="icon-sm" variant="ghost" disabled={props.disabled} title={tr('hyperSettings.signatures.removeImage')}
              aria-label={tr('hyperSettings.signatures.removeImage')} onClick={() => editor?.chain().deleteRange({ from: selected.position, to: selected.position + 1 }).focus().run()}><Trash2 /></Button>
          </>}
        </>}
      </div>
      <EditorContent editor={editor} className="max-h-80 overflow-auto bg-white text-black" />
    </div>
    <p className="text-xs text-muted-foreground" role="status">{tr('hyperSettings.signatures.' + (moving ? 'moveHelp' : selected ? 'resizeHelp' : 'imageHelp'))}</p>
    {invalid && <p role="alert" className="text-xs text-destructive">{tr('hyperSettings.signatures.invalidImage')}</p>}
    {editor && editor.state.doc.content.size > HYPER_SIGNATURE_LENGTH && hyperSignatureContents(editor.state.doc).text.length > HYPER_SIGNATURE_LENGTH &&
      <p role="alert" className="text-xs text-destructive">{tr('hyperSettings.signatures.tooLong')}</p>}
  </div>;
}
