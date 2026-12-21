// Provider marks for HyperModelPicker. The OpenAI and Anthropic marks are copied from t3code
// (apps/web/src/components/Icons.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License.
// See features/settings/appearance/NOTICE.md. The logos themselves belong to their companies.
import { LayoutGrid, Server, Star } from 'lucide-react';
import { cn } from '@/lib/utils';
import { OPENAI_PATH } from '@/features/hyper-voice/settings/CloudSpeechLogo';
import type { HyperModelVendor } from './HyperModelCatalog';

const ANTHROPIC_PATH = 'M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z';

export function HyperModelLogo({ vendor, size = 16, className }: { vendor: HyperModelVendor | 'all' | 'favorites'; size?: number; className?: string }) {
  const props = { width: size, height: size, 'aria-hidden': true, focusable: false, className: cn('hyper-model-logo', className) } as const;
  if (vendor === 'openai') return <svg {...props} viewBox="100 100 411 411" fill="currentColor"><path fillRule="evenodd" clipRule="evenodd" d={OPENAI_PATH} /></svg>;
  if (vendor === 'anthropic') return <svg {...props} viewBox="0 0 24 24" fill="currentColor"><path d={ANTHROPIC_PATH} /></svg>;
  // Four squares in the Microsoft colours.
  if (vendor === 'microsoft') return <svg {...props} viewBox="0 0 24 24">
    <path fill="#F25022" d="M2 2h9.5v9.5H2z" /><path fill="#7FBA00" d="M12.5 2H22v9.5h-9.5z" />
    <path fill="#00A4EF" d="M2 12.5h9.5V22H2z" /><path fill="#FFB900" d="M12.5 12.5H22V22h-9.5z" />
  </svg>;
  if (vendor === 'google') return <svg {...props} viewBox="0 0 24 24">
    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" />
    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
  </svg>;
  const Icon = vendor === 'all' ? LayoutGrid : vendor === 'favorites' ? Star : Server;
  return <Icon {...props} size={size} />;
}
