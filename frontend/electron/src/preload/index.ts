/// <reference lib="dom" />
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IpcChannel as C, type HypertaskApi } from '@shared/api';
import { HyperCloudChannel as Cloud } from '@shared/HyperCloud';
import { HyperProjectsChannel as Projects } from '@shared/HyperProjectCollab';
import { HyperRemindersChannel as Reminders } from '@shared/HyperReminders';
import { HyperBotsChannel as B } from '@shared/HyperBots';
import { HyperAppsChannel as Apps } from '@shared/HyperApps';
import { HyperTaskHubChannel as H } from '@shared/HyperTaskHub';
import { HyperDesktopChannel as D } from '@shared/HyperDesktop';
import { HyperWindowChannel } from '@shared/HyperWindowBridge';
import { HyperUpdateChannel as U } from '@shared/HyperUpdates';
import { HyperAssistantChannel as A } from '@shared/HyperAssistant';
import { HyperVoiceChannel as V } from '@shared/hyper-voice/api';

/** Quit flush handshake: every window answers, right away when nothing is registered. */
const flushHandlers = new Set<() => Promise<void> | void>();
ipcRenderer.on(C.CoreFlushRequest, (_: IpcRendererEvent, requestId: string) => {
  void Promise.allSettled([...flushHandlers].map((handler) => Promise.resolve().then(handler)))
    .then(() => ipcRenderer.send(C.CoreFlushDone, requestId));
});

function on<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

/**
 * Buffers events that arrive before the first renderer listener subscribes (e.g. cold-launch
 * overlay triggers while React.lazy mounts) and flushes them in a microtask so React StrictMode's
 * mount/unmount/remount cycle never drops or double-delivers a queued event.
 */
export function createHyperBufferedListener<T>(
  channel: string,
  bus: Pick<typeof ipcRenderer, 'on'> = ipcRenderer,
): (listener: (value: T) => void) => () => void {
  const listeners = new Set<(value: T) => void>();
  const pending: T[] = [];
  let flushScheduled = false;

  const scheduleFlush = () => {
    if (flushScheduled || pending.length === 0 || listeners.size === 0) return;
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      if (listeners.size === 0 || pending.length === 0) return;
      const queued = pending.splice(0, pending.length);
      for (const item of queued) {
        for (const listener of [...listeners]) listener(item);
      }
    });
  };

  bus.on(channel, (_: IpcRendererEvent, value: T) => {
    if (listeners.size === 0) {
      if (pending.length >= 8) pending.shift();
      pending.push(value);
      return;
    }
    for (const listener of [...listeners]) listener(value);
  });

  return (listener) => {
    listeners.add(listener);
    scheduleFlush();
    return () => {
      listeners.delete(listener);
    };
  };
}

const onOverlayEvent = createHyperBufferedListener<import('@shared/HyperDesktop').HyperDesktopOverlayEvent>(D.OverlayEvent);
const onMainEvent = createHyperBufferedListener<import('@shared/HyperDesktop').HyperDesktopMainEvent>(D.MainEvent);

async function hubRead<T>(channel: string, request?: unknown): Promise<T> {
  const reply = await ipcRenderer.invoke(channel, request);
  if (reply?.ok === false) throw Object.assign(new Error(reply.message ?? reply.code), { code: reply.code });
  return reply;
}

const api: HypertaskApi = {
  reminders: {
    snapshot: (workspaceId, locale) => ipcRenderer.invoke(Reminders.Snapshot, workspaceId, locale),
    act: (workspaceId, command) => ipcRenderer.invoke(Reminders.Act, workspaceId, command),
    acknowledge: receipt => ipcRenderer.send(Reminders.Acknowledge, receipt),
    onChanged: listener => on(Reminders.Changed, listener),
  },
  hyperCloud: {
    act: action => hubRead(Cloud.Act, action),
    approvals: () => hubRead(Cloud.Approvals),
    onEvent: listener => on(Cloud.Event, listener),
  },
  hyperProjects: {
    listContacts: (workspaceId, query) => hubRead(Projects.Act, { type: 'listContacts', workspaceId, ...(query !== undefined ? { query } : {}) }),
    createContact: (workspaceId, input) => hubRead(Projects.Act, { type: 'createContact', workspaceId, input }),
    updateContact: (workspaceId, contactId, patch) => hubRead(Projects.Act, { type: 'updateContact', workspaceId, contactId, patch }),
    deleteContact: (workspaceId, contactId) => hubRead(Projects.Act, { type: 'deleteContact', workspaceId, contactId }),
    searchDirectory: (workspaceId, query) => hubRead(Projects.Act, { type: 'searchDirectory', workspaceId, query }),
    getProjectState: (workspaceId, projectId, projectName) => hubRead(Projects.Act, { type: 'getProjectState', workspaceId, projectId, ...(projectName !== undefined ? { projectName } : {}) }),
    updateProjectSettings: (workspaceId, projectId, patch) => hubRead(Projects.Act, { type: 'updateProjectSettings', workspaceId, projectId, patch }),
    addProjectContact: (workspaceId, projectId, input, projectName) => hubRead(Projects.Act, { type: 'addProjectContact', workspaceId, projectId, input, ...(projectName !== undefined ? { projectName } : {}) }),
    updateProjectContact: (workspaceId, projectId, contactId, patch) => hubRead(Projects.Act, { type: 'updateProjectContact', workspaceId, projectId, contactId, patch }),
    removeProjectContact: (workspaceId, projectId, contactId) => hubRead(Projects.Act, { type: 'removeProjectContact', workspaceId, projectId, contactId }),
    assignProjectBot: (workspaceId, projectId, botId, displayName, capabilities) => hubRead(Projects.Act, { type: 'assignProjectBot', workspaceId, projectId, botId, ...(displayName !== undefined ? { displayName } : {}), ...(capabilities !== undefined ? { capabilities } : {}) }),
    revokeProjectBot: (workspaceId, projectId, botIdOrContributionId) => hubRead(Projects.Act, { type: 'revokeProjectBot', workspaceId, projectId, botIdOrContributionId }),
    loadEarlierMessages: (workspaceId, projectId, beforeSeq) => hubRead(Projects.Act, { type: 'loadEarlierMessages', workspaceId, projectId, beforeSeq }),
    sendMessage: (workspaceId, projectId, input) => hubRead(Projects.Act, { type: 'sendMessage', workspaceId, projectId, input }),
    toggleReaction: (workspaceId, projectId, seq, emoji) => hubRead(Projects.Act, { type: 'toggleReaction', workspaceId, projectId, seq, emoji }),
    sendTyping: (workspaceId, projectId, typing) => hubRead(Projects.Act, { type: 'sendTyping', workspaceId, projectId, typing }),
    broadcastKanbanUpdate: (workspaceId, projectId, input, projectName) => hubRead(Projects.Act, { type: 'broadcastKanbanUpdate', workspaceId, projectId, input, ...(projectName !== undefined ? { projectName } : {}) }),
    subscribeProject: (workspaceId, projectId) => hubRead(Projects.Act, { type: 'subscribeProject', workspaceId, projectId }),
    unsubscribeProject: (workspaceId, projectId) => hubRead(Projects.Act, { type: 'unsubscribeProject', workspaceId, projectId }),
    onEvent: listener => on(Projects.Event, listener),
  },
  taskHub: {
    previewStatus: request => ipcRenderer.invoke(H.PreviewStatus, request),
    approveStatus: request => ipcRenderer.invoke(H.ApproveStatus, request),
    discardStatus: request => ipcRenderer.invoke(H.DiscardStatus, request),
    releaseHold: request => ipcRenderer.invoke(H.ReleaseHold, request),
    previewWeights: request => ipcRenderer.invoke(H.PreviewWeights, request),
    saveWeights: request => ipcRenderer.invoke(H.SaveWeights, request),
    previewMirror: request => ipcRenderer.invoke(H.PreviewMirror, request),
    applyMirror: request => ipcRenderer.invoke(H.ApplyMirror, request),
    getBrief: request => ipcRenderer.invoke(H.GetBrief, request),
    summarizeBrief: request => ipcRenderer.invoke(H.SummarizeBrief, request),
    openBriefEvidence: request => ipcRenderer.invoke(H.OpenBriefEvidence, request),
    getSnapshot: () => hubRead(H.GetSnapshot),
    refresh: request => hubRead(H.Refresh, request),
    sendFeedback: event => ipcRenderer.invoke(H.SendFeedback, event),
    openSource: handle => ipcRenderer.invoke(H.OpenSource, handle),
    onSnapshot: listener => on(H.Snapshot, listener),
    getSetupOptions: () => hubRead(H.GetSetupOptions),
    setFocusVisible: visible => hubRead(H.SetFocusVisible, visible),
    getSetupScope: () => hubRead(H.GetSetupScope),
    setSetupScope: request => hubRead(H.SetSetupScope, request),
  },
  auth: {
    devJwtSession: () => ipcRenderer.invoke(C.AuthDevJwtSession),
    entraIdToken: config => ipcRenderer.invoke(C.AuthEntraIdToken, config),
    entraCancel: () => ipcRenderer.invoke(C.AuthEntraCancel),
    keycloakSettings: () => ipcRenderer.invoke(C.AuthKeycloakSettings),
    keycloakStart: () => ipcRenderer.invoke(C.AuthKeycloakStart),
    keycloakCancel: () => ipcRenderer.invoke(C.AuthKeycloakCancel),
  },
  outlook: {
    people: { search: args => ipcRenderer.invoke(C.OutlookPeopleSearch, args), lookup: args => ipcRenderer.invoke(C.OutlookPeopleLookup, args) },
    status: () => ipcRenderer.invoke(C.OutlookStatus),
    signatures: change => ipcRenderer.invoke(C.OutlookSignatures, change),
    presence: () => ipcRenderer.invoke(C.OutlookPresenceRead),
    launch: () => ipcRenderer.invoke(C.OutlookLaunch),
    onPresence: listener => on(C.OutlookPresence, listener),
    subscribeRange: (id, range, refresh) => ipcRenderer.invoke(C.OutlookSubscribeRange, { id, range, refresh }),
    unsubscribeRange: id => ipcRenderer.invoke(C.OutlookUnsubscribeRange, id),
    onRange: listener => on(C.OutlookRangeChanged, listener),
    resolveOccurrence: handle => ipcRenderer.invoke(C.OutlookResolveOccurrence, handle),
    list: args => ipcRenderer.invoke(C.OutlookList, args),
    create: args => ipcRenderer.invoke(C.OutlookCreate, args),
    update: args => ipcRenderer.invoke(C.OutlookUpdate, args),
    delete: args => ipcRenderer.invoke(C.OutlookDelete, args),
    respond: args => ipcRenderer.invoke(C.OutlookRespond, args),
    open: args => ipcRenderer.invoke(C.OutlookOpen, args),
  },
  hyperNod: {
    status: () => ipcRenderer.invoke(C.NodStatus),
    state: () => ipcRenderer.invoke(C.NodState),
    history: cursor => ipcRenderer.invoke(C.NodHistory, cursor),
    send: input => ipcRenderer.invoke(C.NodSend, input),
    stop: () => ipcRenderer.invoke(C.NodStop),
    subscribe: () => ipcRenderer.invoke(C.NodSubscribe),
    unsubscribe: () => ipcRenderer.send(C.NodUnsubscribe),
    onEvent: listener => on(C.NodEvent, listener),
  },
  hyperApps: {
    buildRun: input => ipcRenderer.invoke(Apps.buildRun, input),
    openSandbox: (input) => ipcRenderer.invoke(Apps.openSandbox, input),
    openHtmlPreview: input => ipcRenderer.invoke(Apps.openHtmlPreview, input),
    closeHtmlPreview: input => ipcRenderer.invoke(Apps.closeHtmlPreview, input),
    build: input => ipcRenderer.invoke(Apps.build, input),
    cancel: id => ipcRenderer.invoke(Apps.cancel, id),
    onProgress: listener => on(Apps.progress, listener),
    capability: op => ipcRenderer.invoke(Apps.capability, op),
    onCapability: listener => on(Apps.capabilityEvent, listener),
  },
  hyperBots: {
    stopRun: args => ipcRenderer.invoke(B.StopRun, args),
    // Only the room travels: main reads who is signed in from the core.
    open: args => ipcRenderer.invoke(B.Open, args?.roomId === undefined ? {} : { roomId: args.roomId }),
    snapshot: args => ipcRenderer.invoke(B.Snapshot, args),
    post: input => ipcRenderer.invoke(B.Post, input),
    act: input => ipcRenderer.invoke(B.Act, input),
    edit: input => ipcRenderer.invoke(B.Edit, input),
    decide: args => ipcRenderer.invoke(B.Decide, args),
    saveSettings: settings => ipcRenderer.invoke(B.SaveSettings, settings),
    permissions: level => ipcRenderer.invoke(B.Permissions, level),
    skills: () => ipcRenderer.invoke(B.Skills),
    saveSkill: input => ipcRenderer.invoke(B.SaveSkill, input),
    personalization: input => ipcRenderer.invoke(B.Personalization, input),
    savePersonalization: input => ipcRenderer.invoke(B.SavePersonalization, input),
    listVault: () => ipcRenderer.invoke(B.ListVault),
    addVault: input => ipcRenderer.invoke(B.AddVault, input),
    removeVault: input => ipcRenderer.invoke(B.RemoveVault, input),
    copyVault: input => ipcRenderer.invoke(B.CopyVault, input),
    setVaultBotAccess: input => ipcRenderer.invoke(B.SetVaultBotAccess, input),
    answerSecretRequest: input => ipcRenderer.invoke(B.AnswerSecretRequest, input),
    openSecretSite: input => ipcRenderer.invoke(B.OpenSecretSite, input),
    listFiles: input => ipcRenderer.invoke(B.ListFiles, input),
    listTemplates: input => ipcRenderer.invoke(B.ListTemplates, input),
    openTemplate: input => ipcRenderer.invoke(B.OpenTemplate, input),
    exportTemplate: input => ipcRenderer.invoke(B.ExportTemplate, input),
    answerTemplate: input => ipcRenderer.invoke(B.AnswerTemplate, input),
    chooseTemplate: input => ipcRenderer.invoke(B.ChooseTemplate, input),
    openFolder: input => ipcRenderer.invoke(B.OpenFolder, input),
    listProjectFolders: () => ipcRenderer.invoke(B.ListProjectFolders),
    deleteFile: input => ipcRenderer.invoke(B.DeleteFile, input),
    saveFile: input => ipcRenderer.invoke(B.SaveFile, input),
    openFile: input => ipcRenderer.invoke(B.OpenFile, input),
    readFile: input => ipcRenderer.invoke(B.ReadFile, input),
    launchFile: input => ipcRenderer.invoke(B.LaunchFile, input),
    revealFile: input => ipcRenderer.invoke(B.RevealFile, input),
    listProjectFiles: input => ipcRenderer.invoke(B.ListProjectFiles, input),
    openProjectFolder: input => ipcRenderer.invoke(B.OpenProjectFolder, input),
    openProjectFile: input => ipcRenderer.invoke(B.OpenProjectFile, input),
    saveProjectFile: input => ipcRenderer.invoke(B.SaveProjectFile, input),
    deleteProjectFile: input => ipcRenderer.invoke(B.DeleteProjectFile, input),
    notes: input => ipcRenderer.invoke(B.Notes, input),
    saveNotes: input => ipcRenderer.invoke(B.SaveNotes, input),
    removeNote: input => ipcRenderer.invoke(B.RemoveNote, input),
    undoNotes: input => ipcRenderer.invoke(B.UndoNotes, input),
    resetRoom: input => ipcRenderer.invoke(B.ResetRoom, input),
    models: () => ipcRenderer.invoke(B.Models),
    newsletterConnection: () => ipcRenderer.invoke(B.NewsletterConnection),
    saveNewsletterConnection: input => ipcRenderer.invoke(B.SaveNewsletterConnection, input),
    onEvent: listener => on(B.Event, listener),
  },
  desktop: {
    getSettings: () => ipcRenderer.invoke(D.GetSettings),
    setSettings: patch => ipcRenderer.invoke(D.SetSettings, patch),
    setLocale: locale => ipcRenderer.invoke(D.SetLocale, locale),
    savedLocale: () => {
      try {
        const locale: unknown = ipcRenderer.sendSync(D.GetSavedLocale);
        return typeof locale === 'string' ? locale : null;
      } catch {
        return null;
      }
    },
    resizeOverlay: bounds => ipcRenderer.invoke(D.OverlayResize, bounds),
    dockOverlay: request => ipcRenderer.invoke(D.OverlayDock, request),
    hideOverlay: () => ipcRenderer.invoke(D.OverlayHide),
    openMain: target => ipcRenderer.invoke(D.OverlayOpenMain, target),
    onOverlayEvent: listener => onOverlayEvent(listener),
    onMainEvent: listener => onMainEvent(listener),
    onSettingsChanged: listener => on(D.SettingsChanged, listener),
    onWindowRequest: listener => on(HyperWindowChannel.Request, listener),
    replyWindowRequest: envelope => ipcRenderer.invoke(HyperWindowChannel.Reply, envelope),
  },
  updates: {
    getState: () => ipcRenderer.invoke(U.GetState),
    check: () => ipcRenderer.invoke(U.Check),
    download: () => ipcRenderer.invoke(U.Download),
    cancelDownload: () => ipcRenderer.invoke(U.CancelDownload),
    install: () => ipcRenderer.invoke(U.Install),
    openRelease: () => ipcRenderer.invoke(U.OpenRelease),
    onState: listener => on(U.StateChanged, listener),
  },
  assistant: {
    parseCommand: input => ipcRenderer.invoke(A.ParseCommand, input),
    searchPeople: input => ipcRenderer.invoke(A.SearchPeople, input),
    learnVoiceName: input => ipcRenderer.invoke(A.LearnVoiceName, input),
    listVoiceNames: () => ipcRenderer.invoke(A.ListVoiceNames),
    removeVoiceName: spokenName => ipcRenderer.invoke(A.RemoveVoiceName, spokenName),
    dispatch: input => ipcRenderer.invoke(A.Dispatch, input),
    execution: input => ipcRenderer.invoke(A.Execution, input),
    decideApproval: input => ipcRenderer.invoke(A.DecideApproval, input),
    listBots: () => ipcRenderer.invoke(A.ListBots),
    openGroup: input => ipcRenderer.invoke(A.OpenGroup, input),
  },
  hyperVoice: {
    status: () => ipcRenderer.invoke(V.Status),
    models: includeBenchmarks => ipcRenderer.invoke(V.Models, includeBenchmarks),
    downloadModel: modelId => ipcRenderer.invoke(V.DownloadModel, modelId),
    selectModel: modelId => ipcRenderer.invoke(V.SelectModel, modelId),
    cancelModelDownload: modelId => ipcRenderer.invoke(V.CancelModelDownload, modelId),
    onModelsChanged: listener => on(V.ModelsChanged, () => listener()),
    removeModel: modelId => ipcRenderer.invoke(V.RemoveModel, modelId),
    linkModels: path => ipcRenderer.invoke(V.LinkModels, path),
    pickModelPath: kind => ipcRenderer.invoke(V.PickModelPath, kind),
    prepareModel: () => ipcRenderer.invoke(V.PrepareModel),
    updateAcceleration: acceleration => ipcRenderer.invoke(V.UpdateAcceleration, acceleration),
    updateModelUnloadTimeout: timeout => ipcRenderer.invoke(V.UpdateModelUnloadTimeout, timeout),
    transcribe: (pcm, options) => ipcRenderer.invoke(V.Transcribe, pcm, options),
    streamStart: options => ipcRenderer.invoke(V.StreamStart, options),
    streamFeed: (streamId, pcm) => ipcRenderer.invoke(V.StreamFeed, streamId, pcm),
    streamFinish: streamId => ipcRenderer.invoke(V.StreamFinish, streamId),
    streamCancel: streamId => ipcRenderer.send(V.StreamCancel, streamId),
    cloudKeys: () => ipcRenderer.invoke(V.CloudKeys),
    setCloudKey: (provider, key) => ipcRenderer.invoke(V.SetCloudKey, provider, key),
    cloudModels: () => ipcRenderer.invoke(V.CloudModels),
    transcribeCloud: (provider, pcm, options, model) => ipcRenderer.invoke(V.TranscribeCloud, provider, pcm, options, model),
    postProcess: request => ipcRenderer.invoke(V.PostProcess, request),
    cleanupModels: () => ipcRenderer.invoke(V.CleanupModels),
    setCleanupModel: model => ipcRenderer.invoke(V.SetCleanupModel, model),
  },
  hyperOpenBot: {
    callbackKey: input => ipcRenderer.invoke('hyper-openbot:callback-key', input),
    onNativeDestination: listener => on('hyper-openbot:native-destination', listener),
    service: {
      state: () => ipcRenderer.invoke('hyper-openbot:service-state'),
      run: action => ipcRenderer.invoke('hyper-openbot:service-action', action),
      configure: autoStart => ipcRenderer.invoke('hyper-openbot:service-configure', autoStart),
      onState: listener => on('hyper-openbot:service-changed', listener),
    },
    start: (request) => ipcRenderer.invoke('hyper-openbot:start', request),
    cancel: (id) => ipcRenderer.send('hyper-openbot:cancel', id),
    onChunk: (listener) => on('hyper-openbot:chunk', listener),
    socketOpen: (id, path, protocols) => ipcRenderer.invoke('hyper-openbot:socket-open', id, path, protocols),
    socketSend: (id, data) => ipcRenderer.send('hyper-openbot:socket-send', id, data),
    socketClose: (id, code, reason) => ipcRenderer.send('hyper-openbot:socket-close', id, code, reason),
    onSocket: (listener) => on('hyper-openbot:socket', listener),
  },
  core: {
    init: (config) => ipcRenderer.invoke(C.CoreInit, config),
    request: (event, payload) => ipcRenderer.invoke(C.CoreRequest, event, payload),
    log: (level, message) => ipcRenderer.send(C.CoreLog, level, message),
    onNotification: (listener) => on(C.CoreNotification, listener),
    onPortMessage: (listener) => {
      const handler = (_: IpcRendererEvent, port: bigint, value: unknown) => listener(port, value);
      ipcRenderer.on(C.CorePortMessage, handler);
      return () => ipcRenderer.off(C.CorePortMessage, handler);
    },
    onExit: (listener) => on(C.CoreExit, listener),
    onFlushRequest: (handler) => {
      flushHandlers.add(handler);
      return () => flushHandlers.delete(handler);
    },
  },
  app: {
    info: () => ipcRenderer.invoke(C.AppInfo),
    deviceId: () => ipcRenderer.invoke(C.AppDeviceId),
    relaunch: () => ipcRenderer.send(C.AppRelaunch),
    setZoomFactor: (factor) => ipcRenderer.send(C.AppSetZoomFactor, factor),
    registerDeepLinkScheme: () => ipcRenderer.send(C.AppRegisterDeepLinkScheme),
    onDeepLink: (listener) => on(C.AppDeepLink, listener),
    takeLaunchDeepLink: () => ipcRenderer.invoke(C.AppTakeLaunchDeepLink),
    exportLogs: () => ipcRenderer.invoke(C.AppExportLogs),
    clearCache: () => ipcRenderer.invoke(C.AppClearCache),
  },
  net: {
    request: (options) => ipcRenderer.invoke(C.NetRequest, options),
  },
  clipboard: {
    writeText: (text) => ipcRenderer.send(C.ClipboardWriteText, text),
    readText: () => ipcRenderer.invoke(C.ClipboardReadText),
  },
  prefs: {
    getAll: () => ipcRenderer.invoke(C.PrefsGetAll),
    set: (key, value) => ipcRenderer.invoke(C.PrefsSet, key, value),
    setDouble: (key, value) => ipcRenderer.invoke(C.PrefsSetDouble, key, value),
    remove: (key) => ipcRenderer.invoke(C.PrefsRemove, key),
    update: (changes) => ipcRenderer.invoke(C.PrefsUpdate, changes),
  },
  fs: {
    exists: (path) => ipcRenderer.invoke(C.FsExists, path),
    ensureDir: (path) => ipcRenderer.invoke(C.FsEnsureDir, path),
    readText: (path) => ipcRenderer.invoke(C.FsReadText, path),
    writeText: (path, content) => ipcRenderer.invoke(C.FsWriteText, path, content),
    writeBytes: (path, data) => ipcRenderer.invoke(C.FsWriteBytes, path, data),
  },
  window: {
    minimize: () => ipcRenderer.send(C.WindowMinimize),
    toggleMaximize: () => ipcRenderer.send(C.WindowToggleMaximize),
    close: () => ipcRenderer.send(C.WindowClose),
    isMaximized: () => ipcRenderer.invoke(C.WindowIsMaximized),
    onMaximizedChange: (listener) => on(C.WindowMaximizedChanged, listener),
    setFullScreen: (fullScreen) => ipcRenderer.send(C.WindowSetFullScreen, fullScreen),
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke(C.ShellOpenExternal, url),
    openPath: (path) => ipcRenderer.invoke(C.ShellOpenPath, path),
    showItemInFolder: (path) => ipcRenderer.send(C.ShellShowItemInFolder, path),
  },
  dialog: {
    pickDirectory: (title) => ipcRenderer.invoke(C.DialogPickDirectory, title),
    pickFiles: (options) => ipcRenderer.invoke(C.DialogPickFiles, options),
    saveFile: (options) => ipcRenderer.invoke(C.DialogSaveFile, options),
  },
  jira: {
    readCredentials: (accountId) => ipcRenderer.invoke(C.JiraReadCredentials, accountId),
    writeCredentials: (accountId, credentials) => ipcRenderer.invoke(C.JiraWriteCredentials, accountId, credentials),
    deleteCredentials: (accountId) => ipcRenderer.invoke(C.JiraDeleteCredentials, accountId),
    isPersistent: () => ipcRenderer.invoke(C.JiraCredentialsPersistent),
  },
  dpapi: {
    protect: (value) => ipcRenderer.invoke(C.DpapiProtect, value),
  },
  aiEndpoint: {
    registry: () => ipcRenderer.invoke(C.HyperRegistry),
    saveRegistry: value => ipcRenderer.invoke(C.HyperSaveRegistry, value),
    catalog: refresh => ipcRenderer.invoke(C.HyperCatalog, refresh),
    writeSettings: (json) => ipcRenderer.invoke(C.AiEndpointWriteSettings, json),
    test: (request) => ipcRenderer.invoke(C.AiEndpointTest, request),
    listModels: (request) => ipcRenderer.invoke(C.HyperAiEndpointModels, request),
    discoverModels: (request) => ipcRenderer.invoke(C.HyperAiEndpointModels, request, true),
  },
  certificates: {
    list: () => ipcRenderer.invoke(C.CertificatesList),
    inspectFile: (path) => ipcRenderer.invoke(C.CertificatesInspectFile, path),
    importCertificate: (certificate) => ipcRenderer.invoke(C.CertificatesImport, certificate),
    removeCertificate: (certificate) => ipcRenderer.invoke(C.CertificatesRemove, certificate),
  },
  themes: {
    list: () => ipcRenderer.invoke(C.ThemesList),
    readPluginDirectory: (path) => ipcRenderer.invoke(C.ThemesReadPluginDirectory, path),
    install: (theme) => ipcRenderer.invoke(C.ThemesInstall, theme),
    remove: (name) => ipcRenderer.invoke(C.ThemesRemove, name),
  },
  fonts: {
    loadGoogleFont: (family, text) => ipcRenderer.invoke(C.FontsLoadGoogleFont, family, text),
  },
};

if (process.isMainFrame) {
  // Runs in the isolated preload world, before the page can read a native paste event.
  window.addEventListener('paste', event => {
    if (!event.isTrusted) return;
    let owned = true;
    try { owned = ipcRenderer.sendSync(C.ClipboardVaultOwned) !== false; } catch { /* fail closed */ }
    if (owned) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  contextBridge.exposeInMainWorld('hypertask', api);
}
