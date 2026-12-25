import { registerHyperAppScheme, registerHyperAppSandboxHost } from './HyperAppSandboxHost';
import { HyperCloudClient } from './HyperCloudClient';
import { HyperCloudJournal } from './HyperCloudJournal';
import { HyperCloudWorker } from './HyperCloudWorker';
import { hyperCloudOrigin, readHyperCloudSession, readHyperCloudWorkspaces } from './HyperCloudSession';
import { registerHyperCloudIpc } from './HyperCloudIpc';
import { HyperProjectCollabService } from './HyperProjectCollabService';
import { registerHyperProjectCollabIpc } from './HyperProjectCollabIpc';
import { registerHyperRemindersIpc } from './HyperRemindersIpc';
import type { HyperRemindersBots } from './HyperReminders';
import type { HyperBotsCoreHost } from './HyperBotsCoreHost';
import { HyperWindowBridge } from './HyperWindowBridge';
import { HyperKeycloak } from './HyperKeycloak';
import { registerHyperEntraIpc } from './HyperEntraIpc';
import { HyperDevJwtBootstrap } from './HyperDevJwtBootstrap';
import { HyperOutlookCalendarCache } from './HyperOutlookCalendarCache';
import { HyperOutlookBridge } from './HyperOutlookBridge';
import { HyperOutlookActivity } from './HyperOutlookBackground';
import { HyperOutlookPresence } from './HyperOutlookPresence';
import { HyperOutlookWindows } from './HyperOutlookPresenceWindows';
import { registerHyperOutlookPresenceIpc } from './HyperOutlookPresenceIpc';
import { registerHyperOutlookIpc } from './HyperOutlookIpc';
import { HyperOutlookSignatures } from './HyperOutlookSignatures';
import { hyperHubSummaryTransport } from './hyper-task-hub/HyperHubSummaryTransport';
import { HyperHubJiraCredentials, HyperHubNewsletterConnection, registerHyperTaskHubIpc } from './hyper-task-hub/HyperTaskHubIpc';
import { hyperClassifyBrowserReturn } from './HyperBrowserReturn';
import { HyperBrowserReturnQueue } from './HyperBrowserReturnQueue';
import type { HyperOpenBotService } from './HyperOpenBotService';
import { createHyperOpenBotService } from './HyperOpenBotBackend';
import { registerHyperOpenBotServiceIpc } from './HyperOpenBotServiceIpc';
import { createHyperOpenBotSession, hyperReadCoreIdentity, hyperNativeCoreRequest } from './HyperOpenBotSession';
import { registerHyperOpenBotFileIpc, registerHyperOpenBotIpc } from './hyper-openbot';
import { hyperNodReadAccess } from './HyperNodAccess';
import { HyperNodClient } from './HyperNodClient';
import { registerHyperNodIpc } from './HyperNodIpc';
import { createHyperNodSession, hyperNodNativeCoreRequest } from './HyperNodSession';
import { HyperNodTunnel } from './HyperNodTunnel';
import { HyperBotWorkspace } from './HyperBotWorkspace';
import { HyperBotVault, hyperBotClipboardOwned } from './HyperBotVault';
import { hyperBotVaultTools } from './HyperBotVaultTools';
import { hyperBotWindowsClipboardSequence } from './HyperBotWindowsFiles';
import { hyperBotFileTools } from './HyperBotFileTools';
import { hyperBotArtifactTools, hyperBotOfficeLines } from './HyperBotArtifactTools';
import { HyperBotArtifactTemplates } from './HyperBotArtifactTemplates';
import { hyperBotArtifactTemplateTools } from './HyperBotArtifactTemplateTools';
import { hyperBotExcelLiveAvailability, hyperBotExcelLivePrepare, hyperBotExcelLiveTools, onHyperBotExcelLiveChange } from './HyperBotExcelLiveTools';
import { HyperArtifactBridge } from './HyperArtifactBridge';
import { HYPER_BOT_ARTIFACT_SKILLS, HYPER_BOT_ARTIFACT_SKILLS_ADDED, HYPER_LIVE_EXCEL_SKILL } from '@shared/HyperBotArtifactSkills';
import type { HyperBotProjectResolver } from '@shared/HyperBotFiles';
import { HyperBotsStore } from './HyperBotsStore';
import { HYPER_BOTS_KEY_UNREADABLE, HyperBotsOpenAIEngine, hyperBotsReadEndpoint } from './HyperBotsEngine';
import { HyperBotsRuntime, HyperBotsRuntimeError } from './HyperBotsRuntime';
import { createHyperHermesDesktop, HYPER_HERMES_LOOPBACK_MODEL } from './HyperHermesDesktop';
import { HyperBotsTools, hyperBotsConnections, hyperBotsOutlookTools, hyperBotsReadJira } from './HyperBotsConnectors';
import { hyperBotsJiraTools } from './HyperBotsJiraTools';
import { hyperBotsNewsletterTools } from './HyperBotsNewsletterTools';
import type { HyperNewsletterConnection } from './HyperNewsletterConnection';
import { HyperBotsProjectTasks } from './HyperBotsProjectTasks';
import { hyperCoreWithGeneralKanban } from './HyperGeneralKanbanCore';
import { hyperBotsProjectTools } from './HyperBotsProjectTools';
import { hyperBotsCoreTools } from './HyperBotsCoreTools';
import { HYPER_BOTS_PROJECT_DOCUMENT_OPENUI, HyperBotsProjectDocuments, hyperBotsProjectDocumentTools } from './HyperBotsProjectDocuments';
import { hyperFlushRendererDocuments } from './HyperDocumentFlush';
import { hyperCoreWithDocumentWrites } from './HyperDocumentWriter';
import { registerHyperBotsIpc, registerHyperBotsUnavailable } from './HyperBotsIpc';
import { registerHyperAppsIpc } from './HyperAppsIpc';
import { registerHyperAssistantIpc } from './HyperAssistantIpc';
import { registerHyperDesktopIpc } from './HyperDesktopIpc';
import { HyperDesktopSettings, isHyperAutoStartLaunch } from './HyperDesktopSettings';
import { HyperGlobalShortcuts } from './HyperGlobalShortcuts';
import { HYPER_TRAY_LOCALE_CACHE, HyperTray, hyperReadCoreAppearanceLocale, resolveHyperTrayLocale } from './HyperTray';
import { HyperTrustedWindows } from './HyperTrustedWindows';
import {
  HYPER_UPDATE_CHECK_INTERVAL,
  createHyperUpdateChecker,
  type HyperUpdateChecker,
} from './HyperUpdates';
import {
  cleanupHyperUpdateCache,
  launchHyperUpdateInstaller,
  takeHyperInstallError,
} from './HyperUpdateInstaller';
import { registerHyperUpdatesIpc } from './HyperUpdatesIpc';
import { HyperVoiceOverlayWindow } from './HyperVoiceOverlayWindow';
import { registerHyperVoiceIpc, type HyperVoiceMain } from './hyper-voice/HyperVoiceIpc';
import { HYPER_BOTS_SIGN_IN, HyperBotsHub, hyperBotsReadIdentity, type HyperBotsUser } from './HyperBotsHub';
import { unprotect } from './dpapi';
import { hyperCatalog, hyperPrimarySettings, hyperRouteModel, readHyperRegistry } from './HyperModelRegistry';
import { registerHyperAppCapabilities } from './HyperAppCapabilities/HyperAppMainIndex';
import os from 'node:os';
import { existsSync } from 'node:fs';
import { supportPath } from './support-path';
import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, net, safeStorage, session, shell } from 'electron';
import { IpcChannel as C, type AppInfo, type CoreInitConfig, type FileFilter } from '@shared/api';
import { HyperDesktopChannel, type HyperDesktopOpenMainTarget } from '@shared/HyperDesktop';
import { HYPER_UPDATE_ERRORS, HyperUpdateChannel } from '@shared/HyperUpdates';
import { isVendorUrl } from '@shared/self-hosted-policy';
import { scheduleCapture } from './capture';
import { coreBinaryPath } from './core/binary';
import { CoreProcess } from './core/process';
import { createCoreOutputWriter } from './core/output';
import { readDeviceId } from './device-id';
import { exportLogs } from './logs';
import { SharedPreferences, hyperPrefsChanges } from './prefs';
import { restoreWindowBounds, trackWindowBounds } from './window-state';
import { registerSettingsIpc } from './settings-ipc';
import { registerHyperWebPermissions } from './HyperWebPermissions';
import { hyperBlockedFrameRequest, hyperRendererOrigin, registerHyperDownloadGuard } from './HyperFrameGuards';

const DEEP_LINK_SCHEME = 'hypertask-flutter';

// Match electron-builder's appId so Windows associates the taskbar window with HyperTask.exe.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'io.hypertask.hypertask' : process.execPath);

// Allow WebAudio/AudioWorklet capture to resume immediately when triggered via global hotkey IPC.
app.commandLine?.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// A frame from another origin may take keyboard focus only after a click in it, so an HTML preview cannot pull the
// keyboard away from the app's text boxes (HyperHtmlPreview.ts). This holds for every such frame, so Hyper App frames,
// including the checker's, allow `focus-without-user-activation *` to focus their own first field or canvas on open.
app.commandLine?.appendSwitch('enable-blink-features', 'BlockingFocusWithoutUserActivation');

/**
 * Flutter's getApplicationSupportDirectory(): `%APPDATA%\<CompanyName>\<ProductName>` on
 * Windows (windows/runner/Runner.rc), the bundle id directory elsewhere. The core's data,
 * hypertask.yaml and shared_preferences.json live here, shared with the Flutter build.
 */
function supportDirectory(): string {
  // Development/testing: point the app at a scratch directory instead of the real data.
  if (process.env.HYPERTASK_SUPPORT_DIR && !app.isPackaged) return process.env.HYPERTASK_SUPPORT_DIR;
  return supportPath(process.platform, app.getPath('appData'), os.homedir(), existsSync);
}

const appRoot = path.resolve(__dirname, '../..');
const prefs = new SharedPreferences(path.join(supportDirectory(), 'shared_preferences.json'));
/** Main's copy of the saved app language (the core's appearance locale), read at startup before any window opens. */
let hyperSavedLocale: string | null = null;
const jiraCredentials = new HyperHubJiraCredentials(supportDirectory);
const core = new CoreProcess(coreBinaryPath(appRoot, app.isPackaged));
// Document pages and Hyper-Bot save HyperDocuments through one serialized, version-checked writer in this process.
const requestCore = hyperCoreWithDocumentWrites(hyperCoreWithGeneralKanban(core.request.bind(core), () => prefs.get('lastOpenedSpaceId')));
const hyperOutlook = new HyperOutlookBridge();
const hyperSignatures = new HyperOutlookSignatures(path.join(supportDirectory(), 'outlook-signatures'),
  path.join(app.getPath('appData'), 'Microsoft', 'Signatures'), hyperOutlook);
const hyperNodTunnel = new HyperNodTunnel();
const hyperDevJwt = new HyperDevJwtBootstrap({ packaged: app.isPackaged, rendererUrl: process.env.ELECTRON_RENDERER_URL, enabled: process.env.HYPER_DEV_JWT_ENABLED, sessionFile: process.env.HYPER_DEV_JWT_SESSION_FILE });
const hyperKeycloak = new HyperKeycloak(url => shell.openExternal(url), (url, init) => net.fetch(url, init));
let coreStarted: Promise<void> | null = null;
/** Only the latest CoreInit may publish its server to Keycloak sign-in. */
let coreInitGeneration = 0;
/** Settles on the first successful CoreInit; the core answers settings only after it. */
let hyperCoreInitDone: () => void = () => {};
const hyperCoreInitialized = new Promise<void>((resolve) => { hyperCoreInitDone = resolve; });
let hyperBots: HyperBotsHub | null = null;
/** Reminders for Hyper-Bot core tools; set once the Reminders IPC is registered (after the bots hub). */
let hyperReminderBots: HyperRemindersBots | undefined;
/** App services for Hyper-Bot core tools (Task Hub, window tabs and theme, Outlook, Hyper Voice); filled in by registerIpc. */
const hyperCoreHost: HyperBotsCoreHost = {};
/** Voice input (local speech models, cloud transcription, transcript cleanup), ported from t3code. */
let hyperVoice: HyperVoiceMain | null = null;
let hyperUpdates: HyperUpdateChecker | null = null;
let hyperUpdateTimer: ReturnType<typeof setInterval> | null = null;
let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
const trustedWindows = new HyperTrustedWindows();
const voiceOverlay = new HyperVoiceOverlayWindow({
  preloadPath: path.join(__dirname, '../preload/index.js'),
  rendererHtmlPath: path.join(__dirname, '../renderer/index.html'),
  rendererUrl: process.env.ELECTRON_RENDERER_URL,
  isPackaged: app.isPackaged,
  trustedWindows,
});
const globalShortcuts = new HyperGlobalShortcuts({
  onTrigger: () => {
    void voiceOverlay.trigger('hotkey');
  },
});
const desktopSettings = new HyperDesktopSettings({
  prefs,
  isPackaged: app.isPackaged,
  hotkeyStatus: () => globalShortcuts.status(),
});
const wasOpenedAtLogin =
  process.platform === 'darwin' && typeof app.getLoginItemSettings === 'function'
    ? Boolean(app.getLoginItemSettings().wasOpenedAtLogin)
    : false;
const startedHidden = isHyperAutoStartLaunch(process.argv, process.platform, wasOpenedAtLogin);
const hyperTray = new HyperTray({
  appRoot,
  isMainVisible: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
  onAskVoice: () => {
    void voiceOverlay.trigger('tray');
  },
  onShowMain: () => {
    void openMainTarget();
  },
  onHideMain: () => {
    mainWindow?.hide();
    hyperTray.refreshMenu();
  },
  onOpenSettings: () => {
    void openMainTarget({ route: 'settings' });
  },
  onCheckForUpdates: () => {
    void openMainTarget();
    void hyperUpdates?.check();
  },
  onQuit: () => {
    isQuitting = true;
    app.quit();
  },
});
const hyperOutlookWindows = new HyperOutlookWindows();
const hyperOutlookPresence = new HyperOutlookPresence(hyperOutlook, { detect: () => hyperOutlookWindows.detect(), launch: () => hyperOutlookWindows.launch(), hidden: () => !mainWindow || mainWindow.isMinimized() || !mainWindow.isVisible() });
// Background Outlook reads (refreshes nobody asked for) wait while the owner is working in Outlook.
const hyperOutlookActivity = new HyperOutlookActivity(hyperOutlookPresence.processIds);
hyperOutlook.setBackgroundGate(() => hyperOutlookActivity.busy());
let launchDeepLink: string | null = findDeepLink(process.argv);
if (launchDeepLink && hyperKeycloak.handleCallback(launchDeepLink)) launchDeepLink = null;
const initialBrowserReturn = launchDeepLink !== null && hyperClassifyBrowserReturn(launchDeepLink) === 'return';
if (launchDeepLink && hyperClassifyBrowserReturn(launchDeepLink) !== 'ordinary') launchDeepLink = null;
let handleBrowserReturn: (() => Promise<void>) | undefined;
let browserReturnReady = () => false;
const browserReturns = new HyperBrowserReturnQueue(() => browserReturnReady(), async () => { await handleBrowserReturn?.(); });
if (initialBrowserReturn) browserReturns.request();
function deliverDeepLink(url: string) {
  if (hyperKeycloak.handleCallback(url)) return;
  const kind = hyperClassifyBrowserReturn(url);
  if (kind === 'reject') return;
  if (kind === 'return') {
    browserReturns.request();
    return;
  }
  if (mainWindow) mainWindow.webContents.send(C.AppDeepLink, url);
  else launchDeepLink = url;
}

function findDeepLink(argv: string[]): string | null {
  return argv.find((arg) => (arg.startsWith(`${DEEP_LINK_SCHEME}:`) || /^openbot:/i.test(arg))) ?? null;
}

const writeCoreOutput = app.isPackaged ? () => {} : createCoreOutputWriter(process.stdout);

function startCore(): Promise<void> {
  coreStarted ??= core.start(writeCoreOutput);
  return coreStarted;
}

core.on('notification', (payload) => mainWindow?.webContents.send(C.CoreNotification, payload));
core.on('portMessage', (port, value) => mainWindow?.webContents.send(C.CorePortMessage, port, value));
core.on('exit', (code) => {
  hyperKeycloak.setServer(null);
  console.error(`[core] exited unexpectedly with code ${code}`);
  coreStarted = null;
  mainWindow?.webContents.send(C.CoreExit, code);
});

/** afLaunchUri: refuses vendor hosts and adds https:// when no scheme is given. */
async function openExternal(url: string): Promise<void> {
  const target = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
  if (isVendorUrl(target)) throw new Error('Hypertask hosted services are disabled in this self-hosted app.');
  await shell.openExternal(target);
}

async function createWindow({ showOnReady = !startedHidden }: { showOnReady?: boolean } = {}) {
  const bounds = await restoreWindowBounds(prefs);
  mainWindow = new BrowserWindow({
    ...bounds.rect,
    minWidth: 640,
    minHeight: 640,
    maxWidth: 8192,
    maxHeight: 8192,
    show: false,
    frame: process.platform === 'darwin',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : undefined,
    backgroundColor: '#FFFFFF',
    title: hyperDevJwt.enabled ? 'HyperTask — DEV JWT' : 'HyperTask',
    icon: path.join(appRoot, 'resources/hypertask.ico'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false,
    },
  });
  trustedWindows.add(mainWindow);
  if (bounds.maximized && showOnReady) mainWindow.maximize();
  trackWindowBounds(mainWindow, prefs);
  scheduleCapture(mainWindow);

  const zoom = Number(await prefs.get('scaleFactor'));
  if (Number.isFinite(zoom) && zoom > 0) mainWindow.webContents.setZoomFactor(Math.min(2, Math.max(0.5, zoom)));

  mainWindow.on('ready-to-show', () => {
    if (showOnReady) mainWindow?.show();
    hyperTray.refreshMenu();
  });
  mainWindow.on('show', () => hyperTray.refreshMenu());
  mainWindow.on('hide', () => hyperTray.refreshMenu());
  mainWindow.on('maximize', () => mainWindow?.webContents.send(C.WindowMaximizedChanged, true));
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send(C.WindowMaximizedChanged, false));
  mainWindow.on('close', (event) => {
    if (!isQuitting && desktopSettings.shouldCloseToTray) {
      event.preventDefault();
      mainWindow?.hide();
      hyperTray.refreshMenu();
    }
  });
  mainWindow.on('closed', () => {
    if (mainWindow) trustedWindows.remove(mainWindow);
    mainWindow = null;
    hyperTray.refreshMenu();
    if (!isQuitting && !desktopSettings.shouldCloseToTray) {
      isQuitting = true;
      app.quit();
    }
  });

  // Links open in the system browser, as url_launcher does in the Flutter app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow?.webContents.getURL()) event.preventDefault();
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

function focusWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  hyperTray.refreshMenu();
}

async function openMainTarget(target?: HyperDesktopOpenMainTarget): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) {
    await createWindow({ showOnReady: true });
  }
  focusWindow();
  if (target?.route && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(HyperDesktopChannel.MainEvent, {
      type: 'navigate',
      route: target.route,
      ...(target.roomId ? { roomId: target.roomId } : {}),
      ...(target.settingsPage ? { settingsPage: target.settingsPage } : {}),
      ...(target.viewId ? { viewId: target.viewId } : {}),
      ...(target.appId ? { appId: target.appId } : {}),
      ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
    });
  }
}

let artifactBridge: HyperArtifactBridge | undefined;
/** Windows ships an isolated interpreter. Other platforms keep the writable environment in userData. */
function hyperArtifactBridge() {
  artifactBridge ??= new HyperArtifactBridge({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    environmentDir: path.join(app.getPath('userData'), 'artifact-runtime', '.venv'),
  });
  return artifactBridge;
}

async function botIdentity() {
  await startCore();
  return hyperBotsReadIdentity((event, payload) => core.request(event, payload));
}

/**
 * HyperBots runs in main: one runtime for the HyperTask account the core says is signed in, with its own state file
 * under <support>/hyper_bots/users and that account's configured connections.
 */
function createHyperBots(newsletter: HyperNewsletterConnection, hermes: ReturnType<typeof createHyperHermesDesktop>) {
  const endpoint = () => hyperBotsReadEndpoint(supportDirectory(), unprotect);
  const jira = (user: HyperBotsUser) => hyperBotsReadJira(prefs, jiraCredentials, user.userId);
  const netFetch = ((input, init) => net.fetch(input as string, init)) as typeof fetch;
  const engine = new HyperBotsOpenAIEngine({ endpoint: value => hyperRouteModel(supportDirectory(), unprotect, value), fetch: netFetch });
  const defaultModel = async () => {
    try { return (await endpoint()).defaultModel || null; } catch (error) {
      // A key Windows cannot unlock is not a missing model, so report it as it is.
      if (error instanceof Error && error.message === HYPER_BOTS_KEY_UNREADABLE) throw new HyperBotsRuntimeError('invalid', error.message);
      return null;
    }
  };
  hyperBots = new HyperBotsHub({
    directory: path.join(supportDirectory(), 'hyper_bots', 'users'),
    identity: botIdentity,
    // Jira and native task tools are bound to the account that owns the bot runtime.
    create: (user, stateFile) => {
      const store = new HyperBotsStore(stateFile); store.seedHyperDistributionSkill();
      // Live Excel is opt-in per bot: its guidance goes only into the prompt of a bot with the switch on, so the shared
      // skill library never shows it to other bots.
      store.seedHyperArtifactSkills(HYPER_BOT_ARTIFACT_SKILLS.filter(skill => skill.id !== HYPER_LIVE_EXCEL_SKILL.id), HYPER_BOT_ARTIFACT_SKILLS_ADDED);
      const directory = path.dirname(stateFile);
      const workspace = new HyperBotWorkspace(directory);
      const vault = new HyperBotVault(directory, safeStorage, clipboard, hyperBotWindowsClipboardSequence);
      const projectTasks = new HyperBotsProjectTasks(requestCore, user.key, { currentSpace: () => prefs.get('lastOpenedSpaceId'), deliveries: store });
      // Project files go to <account>/projects/<projectId>/files, and only for a dedicated project of this account.
      const resolveProject: HyperBotProjectResolver = projectId => projectTasks.projectRef(projectId, AbortSignal.timeout(20_000));
      // Saved artifact templates live in <account>/artifact-templates (new folder; existing data paths are unchanged).
      const artifactTemplates = new HyperBotArtifactTemplates(directory);
      const projectDocuments = new HyperBotsProjectDocuments(requestCore, user.key, HYPER_BOTS_PROJECT_DOCUMENT_OPENUI);
      return new HyperBotsRuntime({ store, engine, defaultModel, workspace, vault, resolveProject, artifactTemplates,
        officeLines: hyperBotOfficeLines(workspace, hyperArtifactBridge()),
        ...hermes?.forOwner(user.key),
        liveExcel: signal => hyperBotExcelLivePrepare(hyperArtifactBridge(), { signal }),
        // Task Hub's working week (days, hours, breaks, days off, zone) for every bot's planning and scheduling.
        workWeek: () => hyperCoreHost.taskHub?.workWeek?.(user.key) ?? null,
        tools: new HyperBotsTools([
          ...hyperBotFileTools(workspace, resolveProject),
          ...hyperBotArtifactTools(workspace, hyperArtifactBridge(), resolveProject, artifactTemplates),
          ...hyperBotArtifactTemplateTools(workspace, hyperArtifactBridge(), artifactTemplates, resolveProject),
          ...hyperBotExcelLiveTools(hyperArtifactBridge()),
          ...hyperBotVaultTools(vault, netFetch),
          ...hyperBotsOutlookTools(hyperOutlook, address => hyperSignatures.selected(user.key, address)),
          ...hyperBotsJiraTools({ access: () => jira(user), fetch: netFetch }),
          ...hyperBotsNewsletterTools({ access: () => newsletter.access(user.key), fetch: netFetch }),
          ...hyperBotsProjectTools(projectTasks, { documents: projectDocuments, workspace }),
          ...hyperBotsProjectDocumentTools(projectDocuments),
          // Core tools: every bot has them; Bot settings lists them only in Developer mode (HyperBotsCoreTools).
          ...hyperBotsCoreTools({ request: requestCore, userKey: user.key, openMain: openMainTarget, reminders: () => hyperReminderBots, files: { workspace, resolveProject }, host: hyperCoreHost, deliveries: store,
            settingsChanged: scope => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(HyperDesktopChannel.MainEvent, { type: 'reload-settings', scope }); } }),
        ]),
      });
    },
  });
  if (hermes) hyperBots.onSwitch(runtime => { if (!runtime) hermes.invalidate(); });
  return {
    hub: hyperBots,
    newsletter,
    onOutlookPresenceChange: hyperOutlookPresence.onChange,
    connections: (user: HyperBotsUser) => hyperBotsConnections({ endpoint, outlook: hyperOutlook, jira: () => jira(user), newsletter: () => newsletter.status(user.key),
      excel: () => hyperBotExcelLiveAvailability(hyperArtifactBridge(), { install: false }) }),
    prepareLiveExcel: () => hyperBotExcelLivePrepare(hyperArtifactBridge(), { retry: true }),
    onLiveExcelChange: onHyperBotExcelLiveChange,
    models: async () => {
      try {
        // Legacy string consumers only understand primary model IDs. The grouped picker
        // uses aiEndpoint.catalog for live discovery across all enabled endpoints.
        const groups = await hyperCatalog(supportDirectory());
        return groups.find(g => g.id === 'primary')?.models.filter(m => !m.hidden).map(m => m.id) ?? [];
      } catch { return []; }
    },
  };
}

function registerIpc() {
  const newsletter = new HyperHubNewsletterConnection(path.join(supportDirectory(), 'hyper_bots', 'newsletter'), (input, init) => net.fetch(String(input), init));
  const calendar = new HyperOutlookCalendarCache(hyperOutlook);
  const taskHub = registerHyperTaskHubIpc({ calendar, window: () => mainWindow, directory: supportDirectory(), prefs, credentials: jiraCredentials,
    summaryConfigured: () => hyperBotsReadEndpoint(supportDirectory(), unprotect).then(() => true, () => false),
    summary: hyperHubSummaryTransport(() => hyperBotsReadEndpoint(supportDirectory(), unprotect), (url, init) => net.fetch(String(url), init)),
    newsletter, outlook: hyperOutlook, outlookAvailable: () => hyperOutlookPresence.current().connected,
    active: () => !!mainWindow?.isVisible() && !mainWindow.isMinimized(),
    request: async (event, payload) => { await startCore(); return requestCore(event, payload); } });
  app.on('browser-window-focus', () => taskHub.wakeOutlook());
  hyperOutlookPresence.onChange(state => { if (state.connected) taskHub.outlookRecovered(); else calendar.reset(); });
  core.on('notification', taskHub.notify);
  jiraCredentials.changed = taskHub.connectionChanged;
  newsletter.changed = taskHub.newsletterChanged;
  core.on('exit', taskHub.invalidate);
  calendar.meetings = taskHub.meetingIds;
  registerHyperOutlookIpc(hyperOutlook, trustedWindows, calendar, {
    store: hyperSignatures, owner: async () => (await botIdentity())?.key,
  });
  registerHyperOutlookPresenceIpc(hyperOutlookPresence, trustedWindows);
  registerHyperEntraIpc(() => mainWindow);
  app.once('before-quit', registerHyperAppsIpc(() => mainWindow, new HyperBotsOpenAIEngine({
    endpoint: value => hyperRouteModel(supportDirectory(), unprotect, value),
    fetch: (input, init) => net.fetch(String(input), init), timeoutMs: 180_000,
  })));
  const openBotSessions = createHyperOpenBotSession(app.getPath('userData'), async () => { await startCore(); return hyperReadCoreIdentity((event, payload) => core.request(event, payload)); });
  const nodSessions = createHyperNodSession(app.getPath('userData'), async () => { await startCore(); return hyperReadCoreIdentity((event, payload) => core.request(event, payload)); });
  nodSessions.onInvalidate(() => hyperNodTunnel.close());
  registerHyperNodIpc(() => mainWindow, nodSessions, new HyperNodClient({ socketPath: () => hyperNodTunnel.socketPath(), readAccess: signal => hyperNodReadAccess(signal) }));
  hyperVoice = registerHyperVoiceIpc({ window: () => mainWindow, trustedWindows, userData: app.getPath('userData'), supportDirectory });
  hyperCoreHost.taskHub = taskHub.bots;
  hyperCoreHost.window = new HyperWindowBridge(() => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null), ipcMain);
  hyperCoreHost.outlook = { request: (op, args) => hyperOutlook.request(op, args), presence: () => hyperOutlookPresence.current() };
  hyperCoreHost.voice = {
    status: () => hyperVoice ? hyperVoice.speechStatus() : Promise.reject(new Error('Hyper Voice is not available.')),
    models: () => hyperVoice ? hyperVoice.speechModels() : Promise.reject(new Error('Hyper Voice is not available.')),
  };
  let openBotService: HyperOpenBotService | undefined;
  const openBotBridge = registerHyperOpenBotIpc(() => mainWindow, openBotSessions, () => openBotService?.snapshot().ready === true);
  openBotService = createHyperOpenBotService(app.getPath('userData'), openBotSessions, openBotBridge.disconnect);
  registerHyperOpenBotServiceIpc(() => mainWindow, openBotService);
  const hermes = createHyperHermesDesktop(botIdentity, async (signal, model) => {
    const owner = mainWindow;
    if (isQuitting || !owner || owner.isDestroyed() || !owner.isFocused()) return false;
    const loopback = model === HYPER_HERMES_LOOPBACK_MODEL;
    const { response } = await dialog.showMessageBox(owner, {
      type: 'warning', title: 'HyperTask · Hermes trial',
      message: loopback ? 'Send the text after /hermes to the local proxy?' : 'Send the text after /hermes to OpenCode?',
      detail: (loopback
        ? 'The proxy at 127.0.0.1:8317 may forward the request to a provider for gpt-4.1-2025-04-14.'
        : 'Nemotron 3.5 Super VL Free is for trial use only. NVIDIA logs use for security and product improvement.')
        + ' Send only synthetic examples. Never send personal data, secrets or confidential work.',
      buttons: ['Cancel', 'Send synthetic text'], defaultId: 0, cancelId: 0, signal,
    });
    return response === 1 && !signal.aborted && !isQuitting && mainWindow === owner && !owner.isDestroyed();
  });
  if (hermes) {
    app.once('before-quit', hermes.stop);
    core.on('exit', hermes.invalidate);
  }
  // HyperBots state that cannot be opened must not stop the app from starting: the hub reports it per account from current().
  try { registerHyperBotsIpc(trustedWindows, createHyperBots(newsletter, hermes)); } catch (error) {
    hyperBots = null;
    console.error('[hyper-bots] unavailable', error);
    registerHyperBotsUnavailable(error instanceof Error ? error.message : String(error));
  }
  let hyperCloud: HyperCloudClient | undefined;
  if (hyperBots) {
    try {
      const journal = new HyperCloudJournal(path.join(supportDirectory(), 'hyper_cloud'));
      const nativeRequest = (event: string, payload: Uint8Array) => core.request(event, payload);
      const client = new HyperCloudClient({
        workerId: journal.workerId,
        readSession: () => readHyperCloudSession(nativeRequest),
        readWorkspaces: () => readHyperCloudWorkspaces(nativeRequest),
        fetch: (input, init) => net.fetch(String(input), init),
      });
      const worker = new HyperCloudWorker(client, hyperBots, journal);
      const unsubscribe = registerHyperCloudIpc(() => mainWindow, client, worker, hyperBots);
      hyperCloud = client;
      app.once('before-quit', () => { unsubscribe(); worker.stop(); client.stop(); });
    } catch { console.error('[hypercloud] Could not initialize the desktop worker.'); }
    registerHyperAssistantIpc({ trustedWindows, botsHub: hyperBots, outlookBridge: hyperOutlook, voiceSettings: hyperVoice });
  }
  const reminders = registerHyperRemindersIpc({
    directory: path.join(supportDirectory(), 'hyper_reminders', 'users'),
    window: () => mainWindow,
    focus: () => { void openMainTarget(); },
    cloud: hyperCloud,
    request: (event, payload) => core.request(event, payload),
  });
  app.once('before-quit', reminders.stop);
  hyperReminderBots = reminders.bots;
  const projectCollab = new HyperProjectCollabService({
    directory: path.join(supportDirectory(), 'hyper_projects', 'users'),
    cloud: hyperCloud,
    requestCore: async (event, payload) => { await startCore(); return core.request(event, payload); },
    botsHub: hyperBots ?? undefined,
    outlook: hyperOutlook,
  });
  const unregisterProjectCollab = registerHyperProjectCollabIpc(() => mainWindow, projectCollab);
  app.once('before-quit', () => { unregisterProjectCollab(); projectCollab.dispose(); });
  // App capabilities (docs/HYPER_CAPABILITIES.md): files, database, documents and the abilities that need consent.
  let hyperAppCloudBase: string | null = null;
  const hyperApps = registerHyperAppCapabilities({
    supportDirectory: supportDirectory(),
    request: async (event, payload) => { await startCore(); return requestCore(event, payload); },
    botIdentity,
    currentSpace: () => prefs.get('lastOpenedSpaceId'),
    contacts: (workspaceId, query) => projectCollab.listContacts(workspaceId, query),
    unprotect,
    fetch: ((input, init) => net.fetch(input instanceof Request ? input : String(input), init)) as typeof fetch,
    reservedHosts: async () => {
      const hosts = new Set<string>();
      const add = (url: string | null | undefined) => { try { if (url) hosts.add(new URL(url).hostname.toLowerCase()); } catch { /* not a URL */ } };
      add((await hyperPrimarySettings(supportDirectory()).catch(() => null))?.baseUrl);
      for (const endpoint of (await readHyperRegistry(supportDirectory()).catch(() => undefined))?.endpoints ?? []) add(endpoint.baseUrl);
      add(hyperAppCloudBase);
      return [...hosts];
    },
    window: () => mainWindow,
    openApp: (workspaceId, appId) => { void openMainTarget({ route: 'hyper-apps', workspaceId, appId }); },
  }, trustedWindows);
  app.once('before-quit', () => { void hyperApps.stop(); });
  registerHyperDesktopIpc({
    trustedWindows,
    getSettings: () => desktopSettings.getSnapshot(),
    setSettings: (patch) => desktopSettings.update(patch),
    setLocale: async (locale) => {
      hyperSavedLocale = locale;
      hyperTray.setLocale(locale);
      await prefs.set(HYPER_TRAY_LOCALE_CACHE, locale);
    },
    getSavedLocale: () => hyperSavedLocale,
    resizeOverlay: (bounds) => voiceOverlay.resize(bounds),
    dockOverlay: (request) => voiceOverlay.dock(request),
    hideOverlay: () => voiceOverlay.hide(),
    openMain: (target) => openMainTarget(target),
  });
  // Re-reads who is signed in: switches or stops the bots runtime so one account's work never runs as another's.
  const reconcileBots = () => { void hyperBots?.current().catch((error: unknown) => { if (!(error instanceof Error && error.message === HYPER_BOTS_SIGN_IN)) console.error('[hyper-bots] unavailable for this account', error); }); };
  let returnBusy = false;
  handleBrowserReturn = async () => {
    if (returnBusy) return;
    const owner = mainWindow;
    if (!owner || owner.isDestroyed() || !openBotService?.snapshot().ready) return;
    returnBusy = true;
    const controller = new AbortController();
    const stop = () => controller.abort();
    const unsubscribe = openBotSessions.onInvalidate(stop);
    owner.webContents.once('destroyed', stop);
    owner.webContents.once('did-start-navigation', stop);
    try {
      const lease = await openBotSessions.acquire();
      const answer = await dialog.showMessageBox(owner, { title: 'HyperTask connections', message: 'Return to Connections?', detail: 'The browser returned from OpenBot. This does not confirm a successful connection. Check the account status in Connections.', buttons: ['Cancel', 'Open Connections'], defaultId: 0, cancelId: 0, signal: controller.signal });
      await openBotSessions.acquire(); lease.assertCurrent();
      if (answer.response === 1 && !controller.signal.aborted && mainWindow === owner && !owner.isDestroyed() && openBotService?.snapshot().ready) owner.webContents.send('hyper-openbot:native-destination', { kind: 'connections', confirmation: 'native-confirmed' });
    } catch { /* Sensitive callback and native failures never enter renderer error strings. */ }
    finally { returnBusy = false; unsubscribe(); owner.webContents.removeListener('destroyed', stop); owner.webContents.removeListener('did-start-navigation', stop); }
  };
  browserReturnReady = () => !!mainWindow && !mainWindow.isDestroyed() && !!openBotService?.snapshot().ready && !!handleBrowserReturn;
  openBotService.subscribe(() => { void browserReturns.flush(); });
  core.on('exit', () => { void hyperApps.stop(); reminders.invalidate(); projectCollab.invalidate(); hyperCloud?.invalidate(); void openBotSessions.beginNativeTransition().cleared.catch(() => {}); nodSessions.beginNativeTransition(); });
  ipcMain.handle(C.CoreInit, async (_, config: CoreInitConfig) => {
    const generation = ++coreInitGeneration;
    void hyperApps.stop();
    reminders.invalidate();
    projectCollab.invalidate();
    hyperKeycloak.setServer(null);
    hyperCloud?.setServer(null);
    const transition = openBotSessions.beginNativeTransition(false);
    const nodTransition = nodSessions.beginNativeTransition();
    const finishHermesTransition = hermes?.beginTransition();
    let result: number;
    try {
      await startCore();
      await transition.cleared;
      const finishHubTransition = taskHub.begin('CoreInit');
      result = await core.init(config).finally(finishHubTransition);
    } finally {
      finishHermesTransition?.();
      // Started after every init, failed ones too, so a wrong password never leaves app capabilities stopped.
      if (generation === coreInitGeneration) void hyperApps.start();
    }
    if (generation === coreInitGeneration) hyperAppCloudBase = result === 0 && config.authenticator_type === 2 ? config.hypertask_cloud_config?.base_url ?? null : null;
    openBotSessions.completeNativeTransition(transition.version, result === 0);
    if (result === 0) hyperCoreInitDone();
    nodSessions.completeNativeTransition(nodTransition, result === 0);
    if (generation === coreInitGeneration && result === 0 && config.authenticator_type === 2) {
      const base = config.hypertask_cloud_config?.base_url ?? null;
      hyperKeycloak.setServer(base);
      hyperCloud?.setServer(hyperCloudOrigin(base, !app.isPackaged));
    }
    if (hyperDevJwt.enabled) hyperDevJwt.coreReady(result === 0 && config.authenticator_type === 2 ? config.hypertask_cloud_config.base_url : null);
    reconcileBots();
    return result;
  });
  ipcMain.handle(C.CoreRequest, async (_, event: string, payload: Uint8Array) => {
    const accountChanging = ['SignOut', 'DeleteAccount', 'SignUp', 'OauthSignIn', 'SignInWithEmailPassword', 'PasscodeSignIn', 'MagicLinkSignIn', 'OpenAnonUser'].includes(event);
    const finishCloudTransition = accountChanging ? hyperCloud?.beginSessionTransition() : undefined;
    const finishReminderTransition = accountChanging ? reminders.beginTransition() : undefined;
    if (accountChanging) void hyperApps.stop();
    const finishHubTransition = taskHub.begin(event);
    const finishHermesTransition = accountChanging || event === 'InitUser' ? hermes?.beginTransition() : undefined;
    const reply = await hyperNodNativeCoreRequest(nodSessions, event, () => hyperNativeCoreRequest(openBotSessions, event, async () => {
      await startCore();
      return requestCore(event, payload);
    })).finally(() => {
      finishHubTransition(); finishCloudTransition?.(); finishReminderTransition?.(); finishHermesTransition?.();
      if (accountChanging || event === 'InitUser') void hyperApps.start();
    });
    if (accountChanging || event === 'InitUser') {
      projectCollab.invalidate();
      reconcileBots();
      void hyperCloud?.refresh();
    }
    return reply;
  });
  ipcMain.on(C.CoreLog, (_, level: number, message: string) => core.log(level, message));

  ipcMain.handle(C.AppInfo, (): AppInfo => ({
    version: app.getVersion(),
    platform: process.platform,
    isPackaged: app.isPackaged,
    developmentJwt: hyperDevJwt.enabled,
    paths: {
      appData: app.getPath('appData'),
      documents: app.getPath('documents'),
      home: app.getPath('home'),
      temp: app.getPath('temp'),
      userData: app.getPath('userData'),
      support: supportDirectory(),
    },
  }));
  ipcMain.handle(C.AppDeviceId, () => readDeviceId());
  ipcMain.on(C.AppRelaunch, async () => {
    isQuitting = true;
    hermes?.stop(); // app.exit() bypasses before-quit.
    globalShortcuts.dispose();
    hyperTray.dispose();
    voiceOverlay.dispose();
    await core.stop();
    app.relaunch();
    app.exit(0);
  });
  ipcMain.on(C.AppSetZoomFactor, (_, factor: number) => mainWindow?.webContents.setZoomFactor(factor));
  ipcMain.on(C.AppRegisterDeepLinkScheme, () => {
    if (app.isPackaged) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
    else app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [path.resolve(appRoot)]);
  });
  ipcMain.handle(C.AppTakeLaunchDeepLink, (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return null;
    void browserReturns.flush();
    const link = launchDeepLink;
    launchDeepLink = null;
    return link;
  });
  ipcMain.handle(C.AuthKeycloakSettings, event => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return null;
    return hyperKeycloak.settings();
  });
  ipcMain.handle(C.AuthKeycloakStart, event => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return null;
    return hyperKeycloak.start();
  });
  ipcMain.handle(C.AuthKeycloakCancel, event => {
    if (event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame) hyperKeycloak.cancel();
  });
  ipcMain.handle(C.AuthDevJwtSession, async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return null;
    try { return await hyperDevJwt.take(); }
    catch { throw new Error('Development JWT session did not match the initialized server. Restart with npm run dev:jwt.'); }
  });

  ipcMain.handle(C.AppExportLogs, () => exportLogs(supportDirectory()));
  ipcMain.handle(C.AppClearCache, async () => {
    await session.defaultSession.clearCache();
    await session.defaultSession.clearStorageData({ storages: ['cachestorage', 'shadercache'] });
  });

  ipcMain.handle(
    C.NetRequest,
    async (_, options: { url: string; method: string; headers?: Record<string, string>; body?: string }) => {
      if (!/^https?:/i.test(options.url) || isVendorUrl(options.url)) {
        throw new Error('Hypertask hosted services are disabled in this self-hosted app.');
      }
      const response = await net.fetch(options.url, {
        method: options.method,
        headers: options.headers,
        body: options.body,
        redirect: 'error',
      });
      return { status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() };
    },
  );
  ipcMain.on(C.ClipboardWriteText, (_, text: string) => clipboard.writeText(text));
  ipcMain.handle(C.ClipboardReadText, () => hyperBotClipboardOwned(clipboard) ? '' : clipboard.readText());
  ipcMain.on(C.ClipboardVaultOwned, event => { event.returnValue = hyperBotClipboardOwned(clipboard); });

  ipcMain.handle(C.PrefsGetAll, () => prefs.getAll());
  ipcMain.handle(C.PrefsSet, async (_, key: string, value: unknown) => { await prefs.set(key, value); taskHub.preferenceChanged(key); });
  ipcMain.handle(C.PrefsSetDouble, (_, key: string, value: number) => prefs.setDouble(key, value));
  ipcMain.handle(C.PrefsRemove, async (_, key: string) => { await prefs.remove(key); taskHub.preferenceChanged(key); });
  ipcMain.handle(C.PrefsUpdate, async (_, raw: unknown) => {
    const changes = hyperPrefsChanges(raw);
    if (!changes) return;
    await prefs.update(changes);
    for (const key of Object.keys(changes)) taskHub.preferenceChanged(key);
  });

  registerHyperOpenBotFileIpc(app.getPath('userData'));

  ipcMain.on(C.WindowMinimize, () => mainWindow?.minimize());
  ipcMain.on(C.WindowToggleMaximize, () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on(C.WindowClose, () => mainWindow?.close());
  ipcMain.handle(C.WindowIsMaximized, () => mainWindow?.isMaximized() ?? false);
  ipcMain.on(C.WindowSetFullScreen, (_, fullScreen: boolean) => mainWindow?.setFullScreen(fullScreen));

  ipcMain.handle(C.ShellOpenExternal, (_, url: string) => openExternal(url));
  ipcMain.handle(C.ShellOpenPath, (_, target: string) => shell.openPath(target));
  ipcMain.on(C.ShellShowItemInFolder, (_, target: string) => shell.showItemInFolder(target));

  ipcMain.handle(C.DialogPickDirectory, async (_, title?: string) => {
    const result = await dialog.showOpenDialog(mainWindow!, { title, properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle(
    C.DialogPickFiles,
    async (_, options: { title?: string; filters?: FileFilter[]; multiple?: boolean }) => {
      const result = await dialog.showOpenDialog(mainWindow!, {
        title: options.title,
        filters: options.filters,
        properties: options.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      });
      return result.canceled ? [] : result.filePaths;
    },
  );
  ipcMain.handle(
    C.DialogSaveFile,
    async (_, options: { title?: string; defaultPath?: string; filters?: FileFilter[] }) => {
      const result = await dialog.showSaveDialog(mainWindow!, options);
      return result.canceled ? null : (result.filePath ?? null);
    },
  );

  registerSettingsIpc({
    jiraCredentials,
    supportDirectory,
    documentsDirectory: () => app.getPath('documents'),
    getWindow: () => mainWindow,
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // A second launch forwards its deep link to this instance and brings the window forward.
  app.on('second-instance', (_, argv) => {
    const link = findDeepLink(argv);
    if (link) deliverDeepLink(link);
    focusWindow();
  });
  app.on('open-url', (event, url) => {
    event.preventDefault();
    deliverDeepLink(url);
  });

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) void createWindow({ showOnReady: true });
    else focusWindow();
  });

  registerHyperAppScheme();
  app.whenReady().then(async () => {
    registerHyperAppSandboxHost(trustedWindows);
    // SelfHostedPolicy.installNetworkPolicy: no request may reach Hypertask hosted services. A session takes one
    // listener, so it also refuses web requests from hyper-app: frames, which a real Alt+click on a link still sends.
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: isVendorUrl(details.url) || hyperBlockedFrameRequest(details) });
    });
    registerHyperDownloadGuard(session.defaultSession, hyperRendererOrigin(process.env.ELECTRON_RENDERER_URL, app.isPackaged));
    registerHyperWebPermissions(session.defaultSession, {
      isTrusted: contents => trustedWindows.hasWebContents(contents),
      clipboardOwned: () => hyperBotClipboardOwned(clipboard),
    });
    await desktopSettings.init();
    const updateCacheDir = path.join(app.getPath('userData'), 'updates');
    const canInstallUpdates = app.isPackaged && process.platform === 'win32';
    let updateInstallError: string | null = null;
    if (canInstallUpdates) {
      try {
        await cleanupHyperUpdateCache(updateCacheDir);
        updateInstallError = await takeHyperInstallError(updateCacheDir);
      } catch {
        updateInstallError = HYPER_UPDATE_ERRORS.prepare;
      }
    }
    const updateNetFetch = ((input: string, init?: RequestInit) => net.fetch(input, init)) as typeof fetch;
    hyperUpdates = createHyperUpdateChecker({
      currentVersion: app.getVersion(),
      releaseUri: desktopSettings.updateReleaseUri,
      fetchRelease: updateNetFetch,
      fetchInstaller: updateNetFetch,
      installationError: updateInstallError,
      ...(canInstallUpdates
        ? {
            cacheDir: updateCacheDir,
            installUpdate: async (update) => {
              if (isQuitting) throw new Error('The app is shutting down.');
              try {
                await launchHyperUpdateInstaller({
                  ...update,
                  cacheDir: updateCacheDir,
                  appPath: process.execPath,
                });
              } catch (error) {
                console.error('[hyper-updates] update helper failed', error);
                throw error;
              }
              // Let the checker finish handing off the installer before shutdown cleans its cache.
              setImmediate(() => {
                isQuitting = true;
                app.quit();
              });
            },
          }
        : {}),
      onChange: (state) => {
        trustedWindows.broadcast(HyperUpdateChannel.StateChanged, state);
      },
    });
    desktopSettings.onChange((snapshot) => {
      void hyperUpdates?.setReleaseUri(snapshot.updateReleaseUri);
      // Open windows update at once (e.g. Developer mode shows or hides Hyper-Bot core tools in Bot settings).
      trustedWindows.broadcast(HyperDesktopChannel.SettingsChanged, snapshot);
    });
    registerHyperUpdatesIpc({
      trustedWindows,
      updates: hyperUpdates,
      openExternal,
      isExiting: () => isQuitting,
    });
    hyperUpdateTimer = setInterval(() => void hyperUpdates?.check(), HYPER_UPDATE_CHECK_INTERVAL);
    hyperUpdateTimer.unref();
    globalShortcuts.register();
    registerIpc();
    // Without main's saved copy (first start after an upgrade) the tray waits briefly for the core's appearance
    // setting, so its first menu is already in the saved language. The window's later report still updates it.
    void (async () => {
      const trayLocale = await resolveHyperTrayLocale({
        cached: await prefs.get(HYPER_TRAY_LOCALE_CACHE),
        readCore: async () => { await hyperCoreInitialized; return hyperReadCoreAppearanceLocale(core.request.bind(core)); },
      });
      if (trayLocale) {
        hyperSavedLocale ??= trayLocale;
        hyperTray.setLocale(hyperSavedLocale);
      }
      if (!isQuitting) hyperTray.init();
    })().catch((error: unknown) => console.warn('[hyper-desktop] system tray unavailable', error));
    hyperOutlookPresence.start();
    // The renderer-reported 'last Bots user' is retired: the account now always comes from the core.
    void Promise.resolve().then(() => prefs.remove('hyperBots.userId')).catch(() => {});
    // Once the core is up, approved work resumes for the signed-in account only (none when signed out).
    void startCore().then(() => hyperBots?.current()).catch((error: unknown) => { if (!(error instanceof Error && error.message === HYPER_BOTS_SIGN_IN)) console.error('[hyper-bots] could not resume runs', error); });
    await createWindow({ showOnReady: !startedHidden });
    void hyperUpdates.check();
    void voiceOverlay.prewarm();
  });

  let quitting = false;
  app.on('before-quit', (event) => {
    isQuitting = true;
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    globalShortcuts.dispose();
    hyperTray.dispose();
    voiceOverlay.dispose();
    if (hyperUpdateTimer) {
      clearInterval(hyperUpdateTimer);
      hyperUpdateTimer = null;
    }
    hyperOutlookPresence.stop();
    hyperNodTunnel.close();
    // Bots stop first, so no connector call starts against a stopped Outlook bridge. Bounded: an Outlook read can
    // take up to a minute; a call still running at quit is recovered as 'unknown' and never re-run.
    const botsStopped = Promise.race([Promise.resolve().then(() => hyperBots?.stop()), new Promise(resolve => setTimeout(resolve, 5000))]);
    // The speech runtime kills its native worker; bounded so a stuck worker cannot hold the app open.
    const voiceStopped = Promise.race([Promise.resolve().then(() => hyperVoice?.dispose()), new Promise(resolve => setTimeout(resolve, 3000))]);
    const updatesStopped = Promise.race([Promise.resolve().then(() => hyperUpdates?.stop()), new Promise(resolve => setTimeout(resolve, 3000))]);
    // Open document pages save their last edit before the core stops (bounded handshake with every window).
    const documentsFlushed = hyperFlushRendererDocuments(BrowserWindow.getAllWindows().map(window => window.webContents), ipcMain);
    void Promise.all([documentsFlushed, botsStopped.catch(() => {}), voiceStopped.catch(() => {}), updatesStopped.catch(() => {})]).then(() => { hyperOutlook.stop(); return core.stop(); }).finally(() => app.quit());
  });
  app.on('window-all-closed', () => {
    if (isQuitting || !desktopSettings.shouldCloseToTray) app.quit();
  });
}
