import { ipcMain, type BrowserWindow } from 'electron';
import { HyperCloudAction, HyperCloudChannel } from '@shared/HyperCloud';
import type { HyperBotsHub } from './HyperBotsHub';
import { HyperCloudClient, HyperCloudError } from './HyperCloudClient';
import type { HyperCloudWorker } from './HyperCloudWorker';

export function registerHyperCloudIpc(window: () => BrowserWindow | null, client: HyperCloudClient, worker: HyperCloudWorker, hub: HyperBotsHub) {
  ipcMain.handle(HyperCloudChannel.Act, async (event, raw: unknown) => {
    if (event.sender !== window()?.webContents || event.senderFrame !== event.sender.mainFrame) return { ok: false, code: 'forbidden' };
    const result = HyperCloudAction.safeParse(raw);
    if (!result.success) return { ok: false, code: 'invalid_request' };
    const action = result.data;
    try {
      if (action.type === 'context') {
        await client.refresh();
        if (!client.context().workspaces.length) await client.loadWorkspaces().catch(() => []);
        return client.context();
      }
      const { workspaceId } = action;
      const room = 'roomId' in action ? '/rooms/' + action.roomId : '';
      const schedule = 'scheduleId' in action ? '/schedules/' + action.scheduleId : '';
      switch (action.type) {
        case 'rooms': return await client.rest(workspaceId, '/rooms', 'listRooms');
        case 'members': return await client.rest(workspaceId, '/members', 'members');
        case 'createRoom': return await client.rest(workspaceId, '/rooms', 'createRoom', 'POST', action.input);
        case 'room': return await client.rest(workspaceId, room, 'room');
        case 'addParticipant': return await client.rest(workspaceId, room + '/participants', 'participant', 'POST', action.input);
        case 'removeParticipant': return await client.rest(workspaceId, room + '/participants/' + action.userId, null, 'DELETE');
        case 'contribute': {
          const identity = client.identity();
          const { runtime, user } = await hub.current();
          if (!identity || identity.accountId !== user.userId || identity.userId !== client.identity()?.userId) throw new HyperCloudError('sign_in_required');
          const bots = runtime.settings().bots;
          const bot = bots.find(row => row.id === action.input.botId);
          if (!bot || action.input.capabilities.some(tool => !bot.tools.some(name => name === tool))) {
            throw new HyperCloudError('invalid_capabilities');
          }
          return await client.rest(workspaceId, room + '/bots', 'contribution', 'POST', {
            ...action.input, isMainBot: bot.id === bots[0]?.id,
          });
        }
        case 'revoke': return await client.rest(workspaceId, room + '/bots/' + action.contributionId, null, 'DELETE');
        case 'history': return await client.rest(workspaceId, room + '/messages?beforeSeq=' + action.beforeSeq, 'history');
        case 'post': return await client.rest(workspaceId, room + '/messages', 'postMessage', 'POST', action.input);
        case 'runs': return await client.rest(workspaceId, room + '/runs', 'roomRuns');
        case 'subscribe': return await client.subscribe({ workspaceId, roomId: action.roomId, afterSeq: action.afterSeq });
        case 'unsubscribe': return await client.unsubscribe({ workspaceId, roomId: action.roomId });
        case 'schedules': return await client.rest(workspaceId, '/schedules', 'listSchedules');
        case 'createSchedule': return await client.rest(workspaceId, '/schedules', 'schedule', 'POST', action.input);
        case 'updateSchedule': return await client.rest(workspaceId, schedule, 'schedule', 'PATCH', action.input);
        case 'deleteSchedule': return await client.rest(workspaceId, schedule, null, 'DELETE');
        case 'runNow': return await client.rest(workspaceId, schedule + '/run-now', 'runNow', 'POST', action.input);
      }
    } catch (error) {
      return { ok: false, code: error instanceof HyperCloudError ? error.code : 'service_unavailable' };
    }
  });
  ipcMain.handle(HyperCloudChannel.Approvals, async event => {
    if (event.sender !== window()?.webContents || event.senderFrame !== event.sender.mainFrame) return [];
    return worker.approvals().catch(() => []);
  });
  return client.onEvent(event => {
    const target = window();
    if (target && !target.isDestroyed() && !target.webContents.isDestroyed()) target.webContents.send(HyperCloudChannel.Event, event);
  });
}
