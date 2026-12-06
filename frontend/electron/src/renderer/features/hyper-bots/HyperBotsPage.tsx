import { useTr } from '@/i18n';
import { HyperCloudBots } from './HyperCloudBots';
import type { UserProfilePB } from '@shared/protobuf/hyper-user/user_profile_pb';
import { HyperBotScreen } from './HyperBotScreen';
export { HyperBotsView, type HyperBotActions as HyperBotsActions } from './HyperBotScreen';
export { HyperBotsApprovalCard } from './HyperBotApproval';
export { HyperBotsComposer, HyperBotsComposerBox } from './HyperBotComposer';
export { hyperBotsMentionHint } from './HyperBotChat';
export function HyperBotsPage({ userProfile }: { userProfile?: UserProfilePB | null }) {
  const { tr } = useTr();
  // Remount per signed-in user; main independently verifies the account on every IPC call.
  const userId = userProfile?.id.toString();
  return userId ? <HyperCloudBots key={userId}><HyperBotScreen userId={userId} /></HyperCloudBots> : <p role="status" className="p-6 text-center text-sm text-muted-foreground">{tr('hyperBots.screen.signIn')}</p>;
}
