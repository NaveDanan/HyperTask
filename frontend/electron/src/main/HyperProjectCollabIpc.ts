import { ipcMain, type BrowserWindow } from 'electron';
import { HyperProjectAction, HyperProjectsChannel } from '@shared/HyperProjectCollab';
import { HyperProjectCollabService, mapHyperCloudError } from './HyperProjectCollabService';

export function registerHyperProjectCollabIpc(
  window: () => BrowserWindow | null,
  service: HyperProjectCollabService,
): () => void {
  ipcMain.handle(HyperProjectsChannel.Act, async (event, raw: unknown) => {
    if (event.sender !== window()?.webContents || event.senderFrame !== event.sender.mainFrame) {
      return { ok: false, code: 'forbidden', message: 'Untrusted caller.' };
    }
    const parsed = HyperProjectAction.safeParse(raw);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'invalid_request',
        message: parsed.error.issues[0]?.message ?? 'Invalid project request.',
      };
    }
    const action = parsed.data;
    try {
      switch (action.type) {
        case 'listContacts':
          return await service.listContacts(action.workspaceId, action.query);
        case 'createContact':
          return await service.createContact(action.workspaceId, action.input);
        case 'updateContact':
          return await service.updateContact(action.workspaceId, action.contactId, action.patch);
        case 'deleteContact':
          return await service.deleteContact(action.workspaceId, action.contactId);
        case 'searchDirectory':
          return await service.searchDirectory(action.workspaceId, action.query);
        case 'getProjectState':
          return await service.getProjectState(action.workspaceId, action.projectId, action.projectName);
        case 'updateProjectSettings':
          return await service.updateProjectSettings(action.workspaceId, action.projectId, action.patch);
        case 'addProjectContact':
          return await service.addProjectContact(
            action.workspaceId,
            action.projectId,
            action.input,
            action.projectName,
          );
        case 'updateProjectContact':
          return await service.updateProjectContact(
            action.workspaceId,
            action.projectId,
            action.contactId,
            action.patch,
          );
        case 'removeProjectContact':
          return await service.removeProjectContact(action.workspaceId, action.projectId, action.contactId);
        case 'assignProjectBot':
          return await service.assignProjectBot(
            action.workspaceId,
            action.projectId,
            action.botId,
            action.displayName,
            action.capabilities,
          );
        case 'revokeProjectBot':
          return await service.revokeProjectBot(action.workspaceId, action.projectId, action.botIdOrContributionId);
        case 'loadEarlierMessages':
          return await service.loadEarlierMessages(action.workspaceId, action.projectId, action.beforeSeq);
        case 'sendMessage':
          return await service.sendMessage(action.workspaceId, action.projectId, action.input);
        case 'toggleReaction':
          return await service.toggleReaction(action.workspaceId, action.projectId, action.seq, action.emoji);
        case 'sendTyping':
          return await service.sendTyping(action.workspaceId, action.projectId, action.typing);
        case 'broadcastKanbanUpdate':
          return await service.broadcastKanbanUpdate(
            action.workspaceId,
            action.projectId,
            action.input,
            action.projectName,
          );
        case 'subscribeProject':
          return await service.subscribeProject(action.workspaceId, action.projectId);
        case 'unsubscribeProject':
          return await service.unsubscribeProject(action.workspaceId, action.projectId);
      }
    } catch (error) {
      return mapHyperCloudError(error);
    }
  });

  const unsubscribe = service.onEvent((event) => {
    const target = window();
    if (target && !target.isDestroyed() && !target.webContents.isDestroyed()) {
      target.webContents.send(HyperProjectsChannel.Event, event);
    }
  });

  return () => {
    unsubscribe();
    ipcMain.removeHandler(HyperProjectsChannel.Act);
  };
}
