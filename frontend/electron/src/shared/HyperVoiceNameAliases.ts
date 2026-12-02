export interface HyperVoiceNameAlias {
  spokenName: string;
  name: string;
  email: string;
  source: 'ad' | 'outlook';
}

export const HYPER_VOICE_NAME_ALIAS_LIMIT = 100;
export const hyperVoiceNameAliasKey = (name: string) => name
  .normalize('NFKC').replace(/\p{M}/gu, '').trim().replace(/\s+/gu, ' ').toLowerCase();
