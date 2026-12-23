import { ipcMain } from 'electron';
import type { HyperAppContract } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_CONTRACTS } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import type { HyperTrustedWindowRegistry } from '../HyperTrustedWindows';
import { hyperAppAiMain } from './HyperAppAi';
import { hyperAppDataMain } from './HyperAppData';
import { hyperAppDatabaseMain } from './HyperAppDatabase';
import { hyperAppDocumentsMain } from './HyperAppDocuments';
import { hyperAppFilesMain } from './HyperAppFiles';
import { HyperAppCapabilityChannel, createHyperAppHost } from './HyperAppHost';
import { hyperAppInternetMain } from './HyperAppInternet';
import type { HyperAppModule, HyperAppServices } from './HyperAppMain';
import { hyperAppRemindersMain } from './HyperAppReminders';
import { hyperAppVisionMain } from './HyperAppVision';

/** Every capability's main-process side, in HYPER_APP_CONTRACTS order (a test keeps the two in step). */
export const HYPER_APP_MODULES: readonly HyperAppModule<any>[] = [
  hyperAppFilesMain, hyperAppDatabaseMain, hyperAppDocumentsMain, hyperAppVisionMain, hyperAppAiMain, hyperAppRemindersMain, hyperAppDataMain, hyperAppInternetMain,
];
export const hyperAppModuleContracts = (): readonly HyperAppContract[] => HYPER_APP_MODULES.map(module => module.contract as HyperAppContract);
export { HYPER_APP_CONTRACTS };

/** Registers the capability IPC once. Returns the host so main can start and stop it with the account. */
export function registerHyperAppCapabilities(services: HyperAppServices, trusted: HyperTrustedWindowRegistry, modules: readonly HyperAppModule<any>[] = HYPER_APP_MODULES) {
  const host = createHyperAppHost({ modules, services, trusted });
  ipcMain.handle(HyperAppCapabilityChannel.invoke, (event, raw) => host.handle(event, raw));
  return host;
}
