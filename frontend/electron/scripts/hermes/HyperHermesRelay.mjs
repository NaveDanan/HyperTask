// Copyright (c) HyperTask by NaveDanan. All rights reserved.
// Launched by the isolated gateway for one ACP session. No HTTP listener or Electron access.
import { connect } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { HYPER_RELAY_ID: id, HYPER_RELAY_TOKEN: token } = process.env;
if (!/^[a-f0-9]{32}$/.test(id ?? '') || !/^[a-f0-9]{64}$/.test(token ?? '')) process.exit(1);
const name = 'HyperTask-' + id;
const socket = connect(process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(), name));
socket.once('error', () => process.exit(1));
socket.once('close', () => process.stdin.destroy());
socket.once('connect', () => {
  socket.write(JSON.stringify(token) + '\n');
  process.stdin.pipe(socket).pipe(process.stdout);
});
