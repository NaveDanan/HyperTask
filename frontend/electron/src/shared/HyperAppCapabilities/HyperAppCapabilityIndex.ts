import type { HyperTheatreManifestEntry } from '../HyperTheatre/HyperTheatreManifest';
import type { HyperAppCapabilityId, HyperAppContract } from './HyperAppCapability';
import { hyperAppAi } from './HyperAppAiContract';
import { hyperAppData } from './HyperAppDataContract';
import { hyperAppDatabase } from './HyperAppDatabaseContract';
import { hyperAppDocuments } from './HyperAppDocumentsContract';
import { hyperAppFiles } from './HyperAppFilesContract';
import { hyperAppInternet } from './HyperAppInternetContract';
import { hyperAppReminders } from './HyperAppRemindersContract';
import { hyperAppVision } from './HyperAppVisionContract';

/** Every capability contract, in a fixed order (HYPER_APP_MODULES in main follows it). */
export const HYPER_APP_CONTRACTS: readonly HyperAppContract[] = [
  hyperAppFiles, hyperAppDatabase, hyperAppDocuments, hyperAppVision, hyperAppAi, hyperAppReminders, hyperAppData, hyperAppInternet,
] as HyperAppContract[];

/** SDK exports the capabilities add to the `hyper` module. */
export const hyperAppCapabilityManifest = (): HyperTheatreManifestEntry[] => HYPER_APP_CONTRACTS.flatMap(contract => contract.manifest);
export const hyperAppCapabilityAliases = (): Record<string, string> => Object.assign({}, ...HYPER_APP_CONTRACTS.map(contract => contract.aliases ?? {}));
export const hyperAppCapabilityPackageHints = (): [RegExp, string][] => HYPER_APP_CONTRACTS.flatMap(contract => contract.packageHints ?? []);
/** Saved-data hooks and their schema key prefixes, for example `useTable` -> `db:`. */
export const hyperAppCapabilityKeys = (): Record<string, string> => Object.assign({}, ...HYPER_APP_CONTRACTS.map(contract => contract.keys ?? {}));

/** Model rules of every capability that has some, one block each. */
export function hyperAppPromptRules(): string {
  return HYPER_APP_CONTRACTS.map(contract => contract.prompt.trim()).filter(Boolean).join('\n\n');
}

/**
 * Every capability method the host serves. The host requires a handler for each, and the app client builds
 * `hyper.<area>.<verb>` only for these, so declaring a method in a contract is what switches it on in apps.
 */
export const hyperAppServedMethods = (): string[] => HYPER_APP_CONTRACTS.flatMap(contract => Object.keys(contract.methods));

/** Which capability serves a bridge method, or undefined. */
export function hyperAppCapabilityOf(method: string): HyperAppCapabilityId | undefined {
  return HYPER_APP_CONTRACTS.find(contract => Object.hasOwn(contract.methods, method))?.id;
}

/**
 * Source text for the checkers' host page: `const hyperMock = (method, args) => ...`. It answers every capability
 * method from the contracts' mocks, keeps one state object per capability for the page's lifetime (so it survives
 * an app reload), and returns undefined for any other method. `seed` gives capabilities their starting state by id
 * (the rehearsal's parsed attachments and sample rows); `hyperMock.state(id)` reads one back.
 */
export function hyperAppMockScript(seed: Record<string, Record<string, unknown>> = {}): string {
  const entries = HYPER_APP_CONTRACTS.flatMap(contract => Object.entries(contract.mock).map(([method, mock]) =>
    `${JSON.stringify(method)}:[${JSON.stringify(contract.id)},(${String(mock)})]`));
  // Parsed from a string, so a key such as "__proto__" in the data stays a plain key. A value {"hyper:blob": base64,
  // type} becomes a Blob, so a seeded file has bytes the app can read (no field name can contain a colon).
  const start = JSON.stringify(JSON.stringify(seed)).replaceAll('<', '\\u003c');
  return `const hyperMock=(()=>{const states=Object.create(null),mocks={${entries.join(',')}};`
    + `const seed=JSON.parse(${start},(key,value)=>value&&typeof value==="object"&&typeof value["hyper:blob"]==="string"`
    + '?new Blob([Uint8Array.from(atob(value["hyper:blob"]),c=>c.charCodeAt(0))],{type:String(value.type??"")}):value);'
    + 'for(const id of Object.keys(seed))if(seed[id]&&typeof seed[id]==="object")states[id]=Object.assign(Object.create(null),seed[id]);'
    + 'const answer=(method,args)=>{if(!Object.hasOwn(mocks,method))return undefined;const [id,mock]=mocks[method];'
    + 'try{const value=mock(args,states[id]??=Object.create(null),method);return value===undefined?null:value;}catch{return null;}};'
    + 'answer.state=id=>states[id]??null;return answer;})();';
}
