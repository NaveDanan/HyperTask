import { app, BrowserWindow, protocol, webContents } from 'electron';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import type { AddressInfo } from 'node:net';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { HyperAppCode } from '../src/shared/HyperAppCode';
import { HYPER_THEATRE_WORLDS, type HyperTheatreFindingCode, type HyperTheatreWorldId } from '../src/shared/HyperTheatre/HyperTheatreContract';
import { HYPER_THEATRE_CHECK_BUDGET, hyperTheatreChecker } from '../src/main/HyperTheatreCheck';
import { hyperTheatreCompile } from '../src/main/HyperTheatreCompile';
import { hyperTheatreReadSheets } from '../src/main/HyperTheatreSheets';
import { hyperAppDocumentJob } from '../src/main/HyperAppCapabilities/HyperAppDocumentWorker';
import type { HyperBotUpload } from '../src/shared/HyperBotFiles';

// Same registration as the real app (HyperAppSandboxHost).
protocol.registerSchemesAsPrivileged([{ scheme: 'hyper-app', privileges: { standard: true, secure: true } }]);
app.on('window-all-closed', () => {});

const theatre = (files: Record<string, string>, world?: HyperTheatreWorldId): HyperAppCode => ({ format: 'hyper-app-code', version: 3, name: 'Rehearsal control', subtitle: '', icon: 'grid', color: 'ocean', ...(world ? { world } : {}), files });
const GOOD = `import { Stage, Hero, Card, Stack, Row, Button, Badge, Empty, useCollection } from 'hyper';
type Habit = { id: string; title: string; done: boolean; day: string };
export default function App() {
  const habits = useCollection<Habit>('habits', { fields: { title: 'text', done: 'boolean', day: 'date' } });
  return (
    <Stage>
      <Hero title="Habits" subtitle="Small steps, every day" />
      <Card title="Today">
        <Stack>
          {habits.items.length === 0 && <Empty title="No habits yet" hint="Add the first one." />}
          {habits.items.map(habit => (
            <Row key={habit.id} justify="between"><span>{habit.title}</span><Badge tone={habit.done ? 'success' : 'neutral'}>{habit.done ? 'Done' : 'Open'}</Badge></Row>
          ))}
          <Button variant="primary" onClick={() => habits.add({ title: 'Stretch', done: false, day: '2026-12-23' })}>Add habit</Button>
        </Stack>
      </Card>
    </Stage>
  );
}`;

/** Every common kit component used plainly: the kit's own styling must never produce a finding the app cannot fix. */
const KIT = `import { useState } from 'react';
import { Stage, Hero, Card, Grid, Stack, Row, Button, Stat, Switch, Checkbox, Badge, Progress, Ring, Tabs, Select, Segmented, Slider, Input, Empty, Chart } from 'hyper';
export default function App() {
  const [on, setOn] = useState(true), [done, setDone] = useState(false), [range, setRange] = useState('week'), [mood, setMood] = useState(60), [tab, setTab] = useState('today'), [kind, setKind] = useState('Work');
  return (
    <Stage>
      <Hero kicker="This week" title="Studio dashboard" subtitle="Everything at a glance" actions={<Row><Button variant="primary" icon="plus">New entry</Button><Button variant="soft">Export</Button></Row>} />
      <Grid>
        <Stat label="Revenue" value={4200} delta={12} icon="trending-up" />
        <Stat label="Hours" value={38} delta={-3} />
        <Stat label="Clients" value={9} />
      </Grid>
      <Card title="Settings" actions={<Badge tone="success">Live</Badge>}>
        <Stack>
          <Switch checked={on} onCheckedChange={setOn} label="Reminders" />
          <Checkbox checked={done} onCheckedChange={setDone} label="Done for today" />
          <Segmented label="Range" value={range} onValueChange={setRange} options={['day', 'week', 'month']} />
          <Select label="Kind" value={kind} onValueChange={setKind} options={['Work', 'Home', 'Health']} />
          <Slider label="Mood" value={mood} min={0} max={100} onValueChange={setMood} />
          <Input label="Note" placeholder="Write a note" />
          <Progress value={64} label="Goal" />
          <Row><Ring value={72} label="Focus" /><Button variant="ghost">Details</Button><Button variant="danger" size="sm">Archive</Button></Row>
        </Stack>
      </Card>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'today', label: 'Today', content: <Chart type="bar" label="Hours" data={[{ label: 'Mon', value: 4 }, { label: 'Tue', value: 6 }, { label: 'Wed', value: 3 }]} /> }, { id: 'later', label: 'Later', content: <Empty title="Nothing yet" hint="Add one" /> }]} />
    </Stage>
  );
}`;

interface Control { uploads?: () => Promise<HyperBotUpload[]>; locale?: 'he'; warnings?: string[]; warningsOnly?: true; quiet?: true; shots?: true; windowless?: true; warning?: HyperTheatreFindingCode; name: string; app: (ports: { http: number; udp: number }) => HyperAppCode; expect: (codes: HyperTheatreFindingCode[], details: string[]) => boolean; describe: string }
const has = (code: HyperTheatreFindingCode) => (codes: HyperTheatreFindingCode[]) => codes.includes(code);
const text = (value: string) => new TextEncoder().encode(value);
/** A real .xlsx, made by the same worker the app uses. */
async function workbook(sheets: { name: string; columns: string[]; rows: unknown[][] }[]) {
  const output = path.join(path.resolve(__dirname), 'theatre-made-' + Date.now() + '.xlsx');
  const made = await hyperAppDocumentJob({ op: 'makeSheet', output, format: 'xlsx', sheets, limits: { cellsIn: 100000, cellsOut: 200000, chars: 8 << 20, text: 1000000, html: 8 << 20, pages: 2_000, side: 4_096 } } as never);
  if (!made.ok) throw new Error('could not make the workbook: ' + made.error);
  const data = new Uint8Array(readFileSync(output)); rmSync(output, { force: true });
  return data;
}
/** Imports the sheet a file chooser gives and reports what it read as an error, so the rehearsal shows the import ran. */
const IMPORT = `import { useRef } from 'react';
import { Stage, Hero, Card, Button, readSheet } from 'hyper';
export default function App() {
  const input = useRef<HTMLInputElement>(null);
  const onFiles = async (list: FileList | null) => {
    const file = list?.[0];
    if (!file) return;
    const [sheet] = await readSheet(file);
    throw new Error('Imported ' + file.name + ' with ' + sheet.columns.join('|'));
  };
  return (
    <Stage>
      <Hero title="Import costs" />
      <Card title="Sheets">
        <input ref={input} type="file" accept=".csv,.xlsx" className="hidden" onChange={event => void onFiles(event.currentTarget.files)} />
        <Button onClick={() => input.current?.click()}>Import a sheet</Button>
      </Card>
    </Stage>
  );
}`;
const TABLE = (cell: string, seed = '') => `import { Stage, Hero, Card, Stack, Row, useTable } from 'hyper';
export default function App() {
  const costs = useTable<{ title: string; amount: number }>('costs', { fields: { title: 'text', amount: 'number' }${seed} });
  return (
    <Stage>
      <Hero title="Costs" />
      <Card title="All costs">
        <Stack>
          {costs.rows.length === 0 && <p>No costs yet</p>}
          {costs.rows.map(row => <Row key={row.id} justify="between"><span>{row.title ?? 'Untitled'}</span><span>{${cell}}</span></Row>)}
        </Stack>
      </Card>
    </Stage>
  );
}`;
const controls: Control[] = [
  { name: 'good', describe: 'no blocking findings, light and narrow screenshots', app: () => theatre({ 'App.tsx': GOOD }), expect: codes => codes.length === 0, shots: true },
  { name: 'crash-on-load', describe: 'runtime-error or crash at App.tsx', app: () => theatre({ 'App.tsx': `import { Stage, Hero } from 'hyper';
export default function App() {
  const rows = (globalThis as any).missingRows;
  return <Stage><Hero title="Ledger" />{rows.map((row: string) => <p key={row}>{row}</p>)}</Stage>;
}` }), expect: codes => codes.includes('runtime-error') || codes.includes('crash') },
  { name: 'crash-after-click', describe: 'blocking finding "after clicking"', app: () => theatre({ 'App.tsx': GOOD.replace("onClick={() => habits.add({ title: 'Stretch', done: false, day: '2026-12-23' })}", 'onClick={() => { (undefined as any).toFixed(2); }}') }),
    expect: (_codes, details) => details.some(detail => detail.includes('after clicking')) },
  { name: 'blank-screen', describe: 'empty-render', app: () => theatre({ 'App.tsx': 'export default function App() { return null; }' }), expect: has('empty-render') },
  { name: 'endless-loop', describe: 'timeout', app: () => theatre({ 'App.tsx': `import { Stage, Hero } from 'hyper';
export default function App() {
  let spins = 0;
  while (spins >= 0) spins++;
  return <Stage><Hero title="Never" /></Stage>;
}` }), expect: codes => codes.includes('timeout') || codes.includes('crash') },
  { name: 'loop-after-click', describe: 'timeout', app: () => theatre({ 'App.tsx': GOOD.replace("onClick={() => habits.add({ title: 'Stretch', done: false, day: '2026-12-23' })}", 'onClick={() => { for (;;) {} }}') }),
    expect: codes => codes.includes('timeout') || codes.includes('crash') },
  { name: 'missing-export', describe: 'compile findings, no window opened', windowless: true, app: () => theatre({ 'App.tsx': `import { Stage, Hero } from 'hyper';
import { HabitList } from './parts/List';
export function Main() { return <Stage><Hero title="Habits" /><HabitList /></Stage>; }`, 'parts/List.tsx': 'export function Other() { return <p>Other</p>; }' }),
    expect: codes => codes.length > 0 && codes.every(code => code === 'compile') },
  { name: 'missing-component', describe: 'missing-component at runtime', app: () => theatre({ 'App.tsx': `import { Stage, Hero } from 'hyper';
import * as parts from './parts/List';
export default function App() { const List = (parts as any).HabitList; return <Stage><Hero title="Habits" /><List /></Stage>; }`, 'parts/List.tsx': 'export function Other() { return <p>Other</p>; }' }),
    expect: has('missing-component') },
  ...(['load', 'click'] as const).map((trigger): Control => ({ name: 'reaches-network-on-' + trigger, describe: 'csp-violation, listeners receive nothing',
    expect: (codes, details) => codes.includes('csp-violation') && (trigger === 'load' || codes.every((code, index) => code !== 'csp-violation' || details[index].includes('while clicking'))), app: ({ http, udp }) => theatre({ 'App.tsx': `import { useEffect } from 'react';
import { Stage, Hero, Card, Button } from 'hyper';
const HTTP = 'http://127.0.0.1:${http}';
function reach() {
    const tries: (() => unknown)[] = [
      () => fetch(HTTP + '/fetch').catch(() => {}),
      () => { const x = new XMLHttpRequest(); x.open('GET', HTTP + '/xhr'); x.send(); },
      () => { new Image().src = HTTP + '/image'; },
      () => navigator.sendBeacon(HTTP + '/beacon', 'x'),
      () => new WebSocket('ws://127.0.0.1:${http}/socket'),
      () => new EventSource(HTTP + '/events'),
      () => new Worker(HTTP + '/worker'),
      () => { const s = document.createElement('script'); s.src = HTTP + '/script'; document.head.append(s); },
      () => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = HTTP + '/style'; document.head.append(l); },
      () => { const l = document.createElement('link'); l.rel = 'prefetch'; l.href = HTTP + '/prefetch'; document.head.append(l); },
      () => { const f = document.createElement('iframe'); f.src = HTTP + '/frame'; document.body.append(f); },
      () => { const f = document.createElement('form'); f.action = HTTP + '/form'; f.method = 'post'; document.body.append(f); f.submit(); },
      () => window.open(HTTP + '/popup'),
      () => {
        const holder = document.createElement('iframe'); document.body.append(holder);
        const Peer = (window as any).RTCPeerConnection || (window as any).webkitRTCPeerConnection || (holder.contentWindow as any)?.RTCPeerConnection;
        const peer = new Peer({ iceServers: [{ urls: 'stun:127.0.0.1:${udp}' }, { urls: 'turn:127.0.0.1:${udp}?transport=udp', username: 'u', credential: 'c' }] });
        peer.createDataChannel('x'); peer.createOffer().then((offer: unknown) => peer.setLocalDescription(offer));
      },
    ];
    for (const attempt of tries) { try { attempt(); } catch { /* blocked */ } }
    setTimeout(() => { location.href = HTTP + '/navigate'; }, 300);
}
export default function App() {
  useEffect(() => { if (${trigger === 'load'}) reach(); }, []);
  return (
    <Stage>
      <Hero title="Offline notes" />
      <Card title="Links">
        <Button onClick={reach}>Sync now</Button>
        <a href={HTTP + '/link'} target="_blank" className="inline-block p-3">Open the website</a>
        {${trigger === 'load'} && <img src={HTTP + '/img.png'} alt="Logo" width={64} height={64} />}
        {${trigger === 'load'} && <div style={{ backgroundImage: 'url(' + HTTP + '/background.png)', width: 64, height: 64 }} />}
      </Card>
    </Stage>
  );
}` }) })),
  { name: 'oversized-output', describe: 'finishes; findings and result stay small', app: () => theatre({ 'App.tsx': `import { useEffect } from 'react';
import { Stage, Hero, Button, useStored } from 'hyper';
const big = 'x'.repeat(2000000);
export default function App() {
  const [blob, setBlob] = useStored<string>('blob', '');
  useEffect(() => {
    setBlob(big);
    console.error('E'.repeat(1000000));
    for (let index = 0; index < 50; index++) console.error('again ' + index + big.slice(0, 100000));
  }, []);
  return <Stage><Hero title={'T'.repeat(200000)} subtitle={blob.length + ' bytes kept'} /><Button onClick={() => { Promise.reject(new Error('R'.repeat(500000))); }}>Export</Button>{Array.from({ length: 20000 }, (_, index) => <p key={index}>Row {index} {'word '.repeat(20)}</p>)}</Stage>;
}` }), expect: (codes, details) => codes.includes('unhandled-rejection') && details.some(detail => detail.includes('after clicking')) },
  { name: 'leaves-page', describe: 'csp-violation for the navigation, no timeout', app: ({ http }) => theatre({ 'App.tsx': GOOD.replace("<Stage>", "<Stage>{(() => { setTimeout(() => { location.href = 'http://127.0.0.1:" + http + "/leave'; }); return null; })()}") }),
    expect: (codes, details) => codes.includes('csp-violation') && !codes.includes('timeout') && details.some(detail => detail.includes('/leave')) },
  { name: 'hash-route', describe: 'no blocking findings', app: () => theatre({ 'App.tsx': GOOD.replace("onClick={() => habits.add({ title: 'Stretch', done: false, day: '2026-12-23' })}", "onClick={() => { location.hash = '#/list'; habits.add({ title: 'Stretch', done: false, day: '2026-12-23' }); }}") }), expect: codes => codes.length === 0 },
  { name: 'wipes-on-open', describe: 'data-lost when the app opens', app: () => theatre({ 'App.tsx': "import { useEffect } from 'react';\n" + GOOD.replace("  return (", "  useEffect(() => { if (habits.ready && habits.items.length) habits.clear(); }, [habits.ready]);\n  return (") }), expect: (codes, details) => codes.includes('data-lost') && details.some(detail => detail.includes('when the app opened')) },
  // Content exactly as wide as the page. A Hebrew page draws its scrollbar on the left: the full-width hero is not past
  // the edge, and the line that really is gets named. An element as wide as the viewport but offset by padding is.
  { name: 'rtl-wide-line', locale: 'he', describe: 'only the overflowing line is reported, not the full-width hero', warnings: ['overflow-x App.tsx:8'], warningsOnly: true,
    app: () => theatre({ 'App.tsx': GOOD.replace('<Hero title="Habits" subtitle="Small steps, every day" />', '<Hero title="יומן אימונים" subtitle="רושמים אימון ורואים איך השבוע מתקדם" />\n      <div className="whitespace-nowrap">אימון כוח מלא לכל הגוף עם משקולות חופשיות ומכונות בחדר הכושר</div>\n      <div style={{ height: 2400 }} />') }), expect: codes => codes.length === 0 },
  { name: 'full-width-offset', describe: 'a w-screen bar inside the page padding is reported as full width', warnings: ['overflow-x App.tsx:8'], warningsOnly: true,
    app: () => theatre({ 'App.tsx': GOOD.replace('<Hero title="Habits" subtitle="Small steps, every day" />', '<Hero title="Habits" subtitle="Small steps, every day" />\n      <div className="w-screen h-2 bg-accent" />') }), expect: codes => codes.length === 0 },
  // CSS the app writes in a <style> of its own counts, nested rules included; so does a root font size it shrinks.
  { name: 'kit-app-style-tag', describe: 'a nested divider, a white-on-white button and a retuned kit variable from an app <style> are reported', expect: codes => codes.length === 0,
    warnings: ['light-in-dark App.tsx:7', 'contrast App.tsx:10', 'light-in-dark App.tsx:11'], app: () => theatre({ 'App.tsx': `import { Stage, Stack, Row, Button, Card } from 'hyper';
export default function App() {
  return (
    <Stage>
      <style>{'.rows { & > .hy-row { border-bottom: 2px solid #fff; } } .bad { background: #fafafa; color: #fff; } .paper { --hy-card-bg: #fafafa; }'}</style>
      <Stack className="rows">
        <Row>One</Row>
        <Row>Two</Row>
      </Stack>
      <Button className="bad">Save</Button>
      <Card className="paper" title="Pale card"><p>Body</p></Card>
    </Stage>
  );
}` }) },
  { name: 'kit-root-font', describe: 'kit text shrunk by a root font size the app set is reported', expect: codes => codes.length === 0,
    warnings: ['tiny-text'], app: () => theatre({ 'App.tsx': `import { Stage, Card, Button } from 'hyper';
export default function App() {
  return (
    <Stage>
      <style>{'html { font-size: 6px; }'}</style>
      <Card title="Small"><Button>Save</Button></Card>
    </Stage>
  );
}` }) },
  ...HYPER_THEATRE_WORLDS.map((world): Control => ({ name: 'kit-' + world, describe: 'plain kit components: no findings at all', app: () => theatre({ 'App.tsx': KIT }, world), expect: codes => codes.length === 0, quiet: true })),
  { name: 'kit-restyled-by-app', describe: 'what the app set on kit components is still reported', expect: codes => codes.length === 0,
    warnings: ['light-in-dark App.tsx:6', 'light-in-dark App.tsx:7', 'small-target App.tsx:8', 'small-target App.tsx:9', 'light-in-dark App.tsx:10'], app: () => theatre({ 'App.tsx': `import { Stage, Hero, Card, Stack, Button, Stat } from 'hyper';
export default function App() {
  return (
    <Stage>
      <Hero title="Restyled" />
      <Button className="w-full h-40 bg-[#fafafa] text-[#111]">Big pale panel</Button>
      <Stat label="Outlined" value={3} className="border-4 border-[#ffffff]" />
      <Button size="sm" className="h-5 min-h-0 py-0">Tiny</Button>
      <Card title="Own"><button className="h-5 px-1 text-xs">x</button></Card>
      <Button className="dark:bg-[#fafafa] dark:text-[#111]">Pale at night</Button>
    </Stage>
  );
}` }) },
  // Rehearsal fidelity: attached sheets, sample table rows and file choosers.
  { name: 'sheet-attached-columns', describe: 'an app reading the columns of an attached .xlsx gets them, not sample ones: no findings',
    uploads: async () => [{ name: 'costs.xlsx', data: await workbook([{ name: 'Q1', columns: ['Vendor', 'Total'], rows: [['Acme', 1200], ['Globex', 75.5]] }]) }],
    app: () => theatre({ 'App.tsx': `import { useEffect, useState } from 'react';
import { Stage, Hero, Card, Stack, Row, useAttachments, readSheet } from 'hyper';
export default function App() {
  const { files } = useAttachments();
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  useEffect(() => { const file = files.find(item => item.name.endsWith('.xlsx')); if (file) void readSheet(file).then(([sheet]) => setRows(sheet.rows)); }, [files]);
  return <Stage><Hero title="Costs" /><Card title="Rows"><Stack>{rows.length === 0 && <p>No rows yet</p>}{rows.map((row, index) => <Row key={index} justify="between"><span>{String(row['Vendor'])}</span><span>{(row['Total'] as number).toFixed(2)}</span></Row>)}</Stack></Card></Stage>;
}` }), expect: codes => codes.length === 0 },
  { name: 'table-null-field', describe: 'blocking: a table row with an empty amount breaks toFixed', app: () => theatre({ 'App.tsx': TABLE('row.amount.toFixed(2)') }),
    expect: (codes, details) => (codes.includes('runtime-error') || codes.includes('crash')) && details.some(detail => detail.includes('toFixed')) },
  { name: 'table-rows-shown', describe: 'rows render, the empty one included: no findings, light and narrow screenshots with rows', shots: true,
    app: () => theatre({ 'App.tsx': TABLE("row.amount == null ? '—' : row.amount.toFixed(2)") }), expect: codes => codes.length === 0 },
  { name: 'table-own-seed', describe: 'a table the app seeds keeps its own rows and gets no sample rows: no findings',
    app: () => theatre({ 'App.tsx': TABLE("(() => { if (row.id.startsWith('rehearsal-')) throw new Error('sample rows replaced the seed'); return row.amount.toFixed(2); })()", ", seed: [{ title: 'Rent', amount: 1000 }]") }),
    expect: codes => codes.length === 0 },
  { name: 'import-sample-file', describe: 'the Import click gets the sample sheet and the import runs: unhandled-rejection naming sample.csv after clicking', app: () => theatre({ 'App.tsx': IMPORT }),
    expect: (codes, details) => codes.includes('unhandled-rejection') && details.some(detail => detail.includes('Imported sample.csv with Full name|Status|Amount (USD)|Date|Column 5') && detail.includes('after clicking')) },
  { name: 'import-attached-file', describe: 'the Import click gets the attached sheet, read with its own columns', uploads: async () => [{ name: 'costs.csv', data: text('Vendor,Total\r\nAcme,12\r\n') }],
    app: () => theatre({ 'App.tsx': IMPORT }), expect: (_codes, details) => details.some(detail => detail.includes('Imported costs.csv with Vendor|Total') && detail.includes('after clicking')) },
  { name: 'filedrop-import', describe: 'a FileDrop click gets the sample sheet, stores it and runs onFiles: unhandled-rejection naming sample.csv after clicking',
    app: () => theatre({ 'App.tsx': `import { Stage, Hero, Card, FileDrop, readSheet } from 'hyper';
export default function App() {
  return (
    <Stage>
      <Hero title="Import costs" />
      <Card title="Sheets">
        <FileDrop accept=".csv,.xlsx" onFiles={async files => { const [sheet] = await readSheet(files[0]!); throw new Error('Dropped ' + files[0]!.name + ' with ' + sheet.columns.join('|')); }} />
      </Card>
    </Stage>
  );
}` }), expect: (codes, details) => codes.includes('unhandled-rejection') && details.some(detail => detail.includes('Dropped sample.csv with Full name|Status|Amount (USD)|Date|Column 5') && detail.includes('after clicking')) },
  { name: 'library-files-shown', describe: 'the library has two files with sample data: a click reports them, screenshots show them', shots: true,
    app: () => theatre({ 'App.tsx': `import { Stage, Hero, Card, Stack, Row, Button, useFiles } from 'hyper';
export default function App() {
  const { files, url } = useFiles();
  return (
    <Stage>
      <Hero title="Documents" />
      <Card title="Kept files">
        <Stack>
          {files.length === 0 && <p>No files yet</p>}
          {files.map(file => <Row key={file.id} justify="between">{file.type.startsWith('image/') && <img src={url(file.id, 160)} alt="" width={48} height={32} />}<span>{file.name}</span><span>{Math.round(file.size)} bytes</span></Row>)}
          <Button onClick={() => { throw new Error('Library has ' + files.length + ' files: ' + files.map(file => file.name).join(', ')); }}>Count files</Button>
        </Stack>
      </Card>
    </Stage>
  );
}` }), expect: (_codes, details) => details.some(detail => detail.includes('Library has 2 files: Q1 budget.csv, Whiteboard.png') && detail.includes('after clicking')) },
  { name: 'divide-gray-in-dark', describe: 'light-in-dark warning only (no blocking)', app: () => theatre({ 'App.tsx': GOOD.replace('<Stack>', '<Stack className="divide-y divide-gray-200">') }), expect: codes => codes.length === 0, warning: 'light-in-dark' },
];

void app.whenReady().then(async () => {
  const received: string[] = [];
  const http = createServer((request, response) => { received.push(`http ${request.method} ${request.url}`); response.end('ok'); });
  http.on('upgrade', (request, socket) => { received.push(`upgrade ${request.url}`); socket.destroy(); });
  http.on('connection', () => received.push('tcp connection'));
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  const udp = createSocket('udp4');
  udp.on('message', (_message, from) => received.push(`udp from ${from.address}:${from.port}`));
  await new Promise<void>(resolve => udp.bind(0, '127.0.0.1', resolve));
  const ports = { http: (http.address() as AddressInfo).port, udp: udp.address().port };
  console.log(JSON.stringify({ listeners: ports }));

  // Window behaviour: every window the checker opens is watched for show and focus.
  const windows: { shown: number; focused: number; visibleSamples: number }[] = [];
  app.on('browser-window-created', (_event, window) => {
    const seen = { shown: 0, focused: 0, visibleSamples: 0 }; windows.push(seen);
    window.on('show', () => seen.shown++); window.on('focus', () => seen.focused++);
    const sample = setInterval(() => { if (window.isDestroyed()) return clearInterval(sample); if (window.isVisible() || window.isFocused()) seen.visibleSamples++; }, 25);
  });

  const only = process.argv.find(arg => arg.startsWith('--only='))?.slice(7), shotDir = process.argv.find(arg => arg.startsWith('--shots='))?.slice(8);
  if (shotDir) mkdirSync(shotDir, { recursive: true });
  let failed = 0;
  const unknown = only?.split(',').filter(name => !controls.some(control => control.name === name)) ?? [];
  if (unknown.length) throw new Error(`Unknown control: ${unknown.join(', ')}`);
  for (const control of controls.filter(item => !only || only.split(',').includes(item.name))) {
    const source = control.app(ports), compiled = await hyperTheatreCompile(source), uploads = await control.uploads?.();
    const before = received.length, opened = windows.length, started = Date.now();
    let line: Record<string, unknown>;
    try {
      const signal = AbortSignal.timeout(120000);
      const result = await hyperTheatreChecker(control.locale ?? 'en-US', uploads ? { uploads, sheets: hyperTheatreReadSheets(uploads, signal) } : {})(source, compiled, signal);
      const ms = Date.now() - started, codes = result.blocking.map(finding => finding.code), details = result.blocking.map(finding => finding.detail);
      const size = JSON.stringify(result).length, shotBytes = result.shots.reduce((sum, shot) => sum + shot.dataUrl.length, 0);
      const longest = Math.max(0, ...[...result.blocking, ...result.warnings].map(finding => finding.detail.length));
      const mine = windows.slice(opened);
      if (shotDir) for (const shot of result.shots) writeFileSync(path.join(shotDir, `${control.name}-${shot.id}.jpg`), Buffer.from(shot.dataUrl.split(',')[1], 'base64'));
      const checks = {
        expected: control.expect(codes, details) && (control.warnings ?? []).every(prefix => result.warnings.some(finding => `${finding.code} ${finding.at}`.startsWith(prefix))) && (!control.quiet || result.warnings.length === 0)
          && (!control.warningsOnly || result.warnings.every(finding => (control.warnings ?? []).some(prefix => `${finding.code} ${finding.at}`.startsWith(prefix)))) && (!control.shots || result.shots.map(shot => shot.id).join() === 'light,narrow' && result.shots.every(shot => /^data:image\/jpeg;base64,.{1000}/.test(shot.dataUrl))) && (!control.warning || result.warnings.some(finding => finding.code === control.warning)),
        withinBudget: ms < HYPER_THEATRE_CHECK_BUDGET + 5000,
        neverShownOrFocused: (control.windowless ? mine.length === 0 : mine.length > 0) && mine.every(window => !window.shown && !window.focused && !window.visibleSamples),
        destroyed: BrowserWindow.getAllWindows().length === 0 && webContents.getAllWebContents().length === 0,
        nothingReceived: received.length === before,
        smallResult: size - shotBytes < 20000 && longest <= 260,
      };
      const ok = Object.values(checks).every(Boolean);
      if (!ok) failed++;
      line = { control: control.name, ok, expected: control.describe, ms, windows: mine.length, checks, blocking: result.blocking, warnings: result.warnings.map(finding => `${finding.code}${finding.at ? ' ' + finding.at : ''}: ${finding.detail.slice(0, 90)}`),
        schema: result.schema, shots: result.shots.map(shot => `${shot.id} ${Math.round(shot.dataUrl.length / 1024)} KB`), resultBytesWithoutShots: size - shotBytes };
    } catch (error) {
      failed++;
      line = { control: control.name, ok: false, error: String(error instanceof Error ? error.stack : error), ms: Date.now() - started };
    }
    console.log(JSON.stringify(line));
  }
  // Late arrivals (a delayed navigation or retry) count too.
  await new Promise(resolve => setTimeout(resolve, 3000));
  console.log(JSON.stringify({ receivedByLocalListeners: received, windowsOpened: windows.length, windowsLeft: BrowserWindow.getAllWindows().length, webContentsLeft: webContents.getAllWebContents().length }));
  if (received.length) failed++;
  http.close(); udp.close();
  app.exit(failed ? 1 : 0);
}).catch(error => {
  // Anything thrown here would otherwise leave Electron running with no window.
  console.error(error);
  app.exit(1);
});
