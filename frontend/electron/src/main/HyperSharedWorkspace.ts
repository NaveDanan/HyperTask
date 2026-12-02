import type { UserProfilePB } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';

/** Matches the sidebar's isCollabWorkspaceOn for the same core user profile. */
export function hyperIsSharedWorkspace(profile: Pick<UserProfilePB, 'userAuthType'>): boolean {
  return profile.userAuthType === AuthTypePB.Server;
}
