import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import {
  ArrowDownAZ,
  CalendarPlus,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  Filter,
  Mail,
  MessageCircle,
  MoreHorizontal,
  PencilLine,
  Phone,
  Plus,
  RefreshCw,
  Search,
  SearchX,
  Star,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  isSafeHyperContactLinkUrl,
  sanitizeHyperAvatar,
  type HyperContact,
  type HyperContactLink,
  type HyperContactPatch,
  type HyperProjectContact,
  type HyperProjectRole,
  type HyperProjectShareStatus,
} from '@shared/HyperProjectCollab';
import { hyperAggregateProjects } from '@shared/HyperGeneralAggregation';
import { toast } from 'sonner';
import { Alert, AlertAction, AlertDescription } from '@/components/reui/alert';
import { Badge } from '@/components/reui/badge';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Avatar, AvatarBadge, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useHyperGeneralProjectViews } from '@/features/hyper-home/useHyperGeneralProjectViews';
import { useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import {
  ChipInput,
  HYPER_PROJECT_ROLES,
  HyperContactAddDialog,
  LinksEditor,
  contactInitials,
  normalizeSafeLinkUrl,
  roleBadgeVariant,
  tagBadgeVariant,
  type EditableLinkRow,
} from './HyperContactAddDialog';
import { hyperProjectContactsKey, useHyperContactsStore } from './HyperContactsStore';

export interface HyperContactsViewProps {
  workspaceId: string;
  projectId?: string;
  projectName?: string;
  onMessageContact?: (contact: { name: string; email: string; userId?: string | null }) => void;
  onScheduleCall?: (contact: { name: string; email: string }) => void;
  onOpenTask?: (viewId: string, rowId: string) => void;
  assignedTasksByEmail?: Record<
    string,
    Array<{ viewId: string; rowId: string; title: string; status?: string }>
  >;
  onCountChange?: (count: number) => void;
}

type SortMode = 'az' | 'za' | 'favorites' | 'role';

interface ContactRowItem {
  id: string;
  contact: HyperContact;
  projectContact: HyperProjectContact | null;
  favorite: boolean;
  role: HyperProjectRole | null;
  userId: string | null;
  online: boolean;
  workspaceMember: boolean;
}

const ROLE_ORDER: Record<HyperProjectRole, number> = {
  owner: 0,
  lead: 1,
  member: 2,
  viewer: 3,
};

function stripProtocolForDisplay(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/^mailto:/i, '').replace(/\/$/, '');
}

function safeOpenExternalUrl(url: string): boolean {
  if (!isSafeHyperContactLinkUrl(url)) return false;
  const openExternal = typeof window !== 'undefined' ? window.hypertask?.shell?.openExternal : undefined;
  if (!openExternal) return false;
  void openExternal(url).catch(() => {});
  return true;
}

function safeOpenTelUrl(phone: string): boolean {
  const cleaned = phone.trim().replace(/[^0-9+\-() ]/g, '');
  if (!cleaned) return false;
  const openExternal = typeof window !== 'undefined' ? window.hypertask?.shell?.openExternal : undefined;
  if (!openExternal) return false;
  void openExternal(`tel:${cleaned.replace(/\s+/g, '')}`).catch(() => {});
  return true;
}

function buildTeamsChatUrl(email: string): string {
  return `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(email.trim())}`;
}

function groupHeaderForName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '#';
  const first = Array.from(trimmed)[0]?.toLocaleUpperCase() ?? '#';
  return /\p{L}/u.test(first) ? first : '#';
}

function contactSubtitle(item: ContactRowItem): string {
  const org = [item.contact.company, item.contact.jobTitle].filter(Boolean).join(', ');
  if (org) return org;
  if (item.projectContact?.inChargeOf) return item.projectContact.inChargeOf;
  if (item.projectContact?.roleLabel) return item.projectContact.roleLabel;
  return item.contact.email || item.contact.personalEmail || '';
}

function isValidOptionalEmail(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

function isLinkedToProjectsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if ('code' in err && (err as { code?: unknown }).code === 'contact_linked_to_projects') {
    return true;
  }
  const message = err instanceof Error ? err.message : '';
  const lower = message.toLowerCase();
  return (
    lower.includes('contact_linked_to_projects') ||
    lower.includes('remove this contact from all projects')
  );
}

interface EditContactDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: ContactRowItem | null;
  onSave: (contactId: string, patch: HyperContactPatch) => Promise<void>;
}

function EditContactDialog({ open, onOpenChange, item, onSave }: EditContactDialogProps): JSX.Element {
  const { tr } = useTr();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [personalEmail, setPersonalEmail] = useState('');
  const [workPhone, setWorkPhone] = useState('');
  const [personalPhone, setPersonalPhone] = useState('');
  const [company, setCompany] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [department, setDepartment] = useState('');
  const [office, setOffice] = useState('');
  const [birthday, setBirthday] = useState('');
  const [notes, setNotes] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [links, setLinks] = useState<EditableLinkRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !item) return;
    const c = item.contact;
    setDisplayName(c.displayName);
    setEmail(c.email);
    setPersonalEmail(c.personalEmail);
    setWorkPhone(c.workPhone);
    setPersonalPhone(c.personalPhone);
    setCompany(c.company);
    setJobTitle(c.jobTitle);
    setDepartment(c.department);
    setOffice(c.office);
    setBirthday(c.birthday);
    setNotes(c.notes);
    setTags([...c.tags]);
    setLinks(c.links.map((l, idx) => ({ id: `edit-link-${idx}`, label: l.label, url: l.url })));
    setError(null);
  }, [open, item]);

  const handleSave = async () => {
    if (!item) return;
    setError(null);
    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setError(tr('hyperContacts.add.displayNameRequired'));
      return;
    }
    if (!isValidOptionalEmail(email) || !isValidOptionalEmail(personalEmail)) {
      setError(tr('hyperContacts.add.emailInvalid'));
      return;
    }
    const parsedLinks: HyperContactLink[] = [];
    for (const row of links) {
      const rawUrl = row.url.trim();
      const rawLabel = row.label.trim();
      if (!rawUrl && !rawLabel) continue;
      const normalized = normalizeSafeLinkUrl(rawUrl);
      if (!normalized) {
        setError(tr('hyperContacts.add.invalidLinkUrl'));
        return;
      }
      parsedLinks.push({ label: rawLabel || normalized, url: normalized });
    }
    setSaving(true);
    try {
      await onSave(item.id, {
        displayName: trimmedName,
        email: email.trim(),
        personalEmail: personalEmail.trim(),
        workPhone: workPhone.trim(),
        personalPhone: personalPhone.trim(),
        company: company.trim(),
        jobTitle: jobTitle.trim(),
        department: department.trim(),
        office: office.trim(),
        birthday: birthday.trim(),
        notes: notes.trim(),
        tags,
        links: parsedLinks,
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : tr('hyperContacts.detail.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle>{tr('hyperContacts.edit.title')}</DialogTitle>
          <DialogDescription>{tr('hyperContacts.edit.description')}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label htmlFor="hc-edit-name">{tr('hyperContacts.add.displayName')} *</Label>
              <Input
                id="hc-edit-name"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                dir="auto"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hc-edit-work-email">{tr('hyperContacts.add.workEmail')}</Label>
              <Input
                id="hc-edit-work-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                dir="ltr"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hc-edit-personal-email">{tr('hyperContacts.add.personalEmail')}</Label>
              <Input
                id="hc-edit-personal-email"
                type="email"
                value={personalEmail}
                onChange={(event) => setPersonalEmail(event.target.value)}
                dir="ltr"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hc-edit-work-phone">{tr('hyperContacts.add.workPhone')}</Label>
              <Input
                id="hc-edit-work-phone"
                value={workPhone}
                onChange={(event) => setWorkPhone(event.target.value)}
                dir="ltr"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hc-edit-personal-phone">{tr('hyperContacts.add.personalPhone')}</Label>
              <Input
                id="hc-edit-personal-phone"
                value={personalPhone}
                onChange={(event) => setPersonalPhone(event.target.value)}
                dir="ltr"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hc-edit-company">{tr('hyperContacts.add.company')}</Label>
              <Input id="hc-edit-company" value={company} onChange={(event) => setCompany(event.target.value)} dir="auto" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hc-edit-title">{tr('hyperContacts.add.jobTitle')}</Label>
              <Input id="hc-edit-title" value={jobTitle} onChange={(event) => setJobTitle(event.target.value)} dir="auto" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hc-edit-dept">{tr('hyperContacts.add.department')}</Label>
              <Input
                id="hc-edit-dept"
                value={department}
                onChange={(event) => setDepartment(event.target.value)}
                dir="auto"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hc-edit-office">{tr('hyperContacts.add.office')}</Label>
              <Input id="hc-edit-office" value={office} onChange={(event) => setOffice(event.target.value)} dir="auto" />
            </div>
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label htmlFor="hc-edit-birthday">{tr('hyperContacts.add.birthday')}</Label>
              <Input
                id="hc-edit-birthday"
                value={birthday}
                onChange={(event) => setBirthday(event.target.value)}
                dir="auto"
              />
            </div>
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label htmlFor="hc-edit-tags">{tr('hyperContacts.add.tags')}</Label>
              <ChipInput
                id="hc-edit-tags"
                values={tags}
                onChange={setTags}
                placeholder={tr('hyperContacts.add.tagsPlaceholder')}
                removeLabel={(tag) => tr('hyperContacts.add.removeTag', { namedArgs: { tag } })}
              />
            </div>
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label>{tr('hyperContacts.add.links')}</Label>
              <LinksEditor links={links} onChange={setLinks} />
            </div>
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label htmlFor="hc-edit-notes">{tr('hyperContacts.add.notes')}</Label>
              <Textarea id="hc-edit-notes" value={notes} onChange={(event) => setNotes(event.target.value)} dir="auto" rows={3} />
            </div>
          </div>
          {error && (
            <Alert variant="destructive" className="mt-3">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>
        <DialogFooter className="mx-0 mb-0 gap-2 border-t border-border bg-muted/40 px-5 py-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {tr('hyperContacts.detail.cancel')}
          </Button>
          <Button type="button" onClick={() => void handleSave()} disabled={saving}>
            {saving ? tr('hyperContacts.edit.saving') : tr('hyperContacts.edit.submitSave')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function HyperContactsView({
  workspaceId,
  projectId,
  projectName,
  onMessageContact,
  onScheduleCall,
  onOpenTask,
  assignedTasksByEmail,
  onCountChange,
}: HyperContactsViewProps): JSX.Element {
  const { tr } = useTr();
  const bridgeAvailable = typeof window !== 'undefined' && Boolean(window.hypertask?.hyperProjects);
  const projectKey = projectId ? hyperProjectContactsKey(workspaceId, projectId) : '';

  const workspaceContacts = useHyperContactsStore((s) => s.workspaceContactsById[workspaceId]);
  const workspaceLoading = useHyperContactsStore((s) => s.workspaceLoading[workspaceId] ?? false);
  const workspaceLoaded = useHyperContactsStore((s) => s.workspaceLoaded[workspaceId] ?? false);
  const workspaceError = useHyperContactsStore((s) => s.workspaceError[workspaceId] ?? null);
  const projectSlice = useHyperContactsStore((s) => (projectKey ? s.projects[projectKey] : undefined));

  const retain = useHyperContactsStore((s) => s.retain);
  const loadContacts = useHyperContactsStore((s) => s.loadContacts);
  const loadProjectContacts = useHyperContactsStore((s) => s.loadProjectContacts);
  const updateContact = useHyperContactsStore((s) => s.updateContact);
  const deleteContact = useHyperContactsStore((s) => s.deleteContact);
  const addProjectContact = useHyperContactsStore((s) => s.addProjectContact);
  const updateProjectContact = useHyperContactsStore((s) => s.updateProjectContact);
  const removeProjectContact = useHyperContactsStore((s) => s.removeProjectContact);

  // Project list for global view "Projects" card & "Add to project" quick action.
  const generalViews = useHyperGeneralProjectViews(!projectId && Boolean(workspaceId), workspaceId);
  const accessibleProjects = useMemo(() => hyperAggregateProjects(generalViews), [generalViews]);
  const projectNameById = useMemo(
    () => new Map(accessibleProjects.map((p) => [p.id, p.name || p.id])),
    [accessibleProjects],
  );

  // Subscribe to realtime events and load initial data.
  useEffect(() => {
    if (!workspaceId || !bridgeAvailable) return;
    const release = retain(workspaceId, projectId, projectName);
    if (projectId) {
      void loadProjectContacts(workspaceId, projectId, projectName).catch(() => {});
    } else {
      void loadContacts(workspaceId).catch(() => {});
    }
    return release;
  }, [workspaceId, projectId, projectName, bridgeAvailable, retain, loadContacts, loadProjectContacts]);

  const rawItems: ContactRowItem[] = useMemo(() => {
    if (projectId) {
      return (projectSlice?.contacts ?? []).map((pc) => ({
        id: pc.contactId,
        contact: pc.contact,
        projectContact: pc,
        favorite: pc.favorite,
        role: pc.role,
        userId: pc.userId,
        online: pc.online,
        // The project contact reflects room participation. An existing workspace
        // member can still be waiting for access to this particular project.
        workspaceMember: pc.workspaceMember || Boolean(projectSlice?.workspaceEmails?.has(pc.contact.email.trim().toLowerCase())),
      }));
    }
    return (workspaceContacts ?? []).map((c) => ({
      id: c.id,
      contact: c,
      projectContact: null,
      favorite: c.favorite,
      role: null,
      userId: c.userId,
      online: false,
      workspaceMember: Boolean(c.userId),
    }));
  }, [projectId, projectSlice?.contacts, projectSlice?.workspaceEmails, workspaceContacts]);

  const isLoading = projectId ? (projectSlice?.loading ?? false) : workspaceLoading;
  const isLoaded = projectId ? (projectSlice?.loaded ?? false) : workspaceLoaded;
  const loadError = projectId ? (projectSlice?.error ?? null) : workspaceError;
  const mode: 'cloud' | 'local' = projectId ? (projectSlice?.mode ?? 'local') : 'cloud';

  // Report live count changes to parent (e.g. Project Hub tab badge).
  useEffect(() => {
    if (!onCountChange) return;
    if (isLoaded) onCountChange(rawItems.length);
  }, [onCountChange, isLoaded, rawItems.length]);

  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('az');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [selectedRoles, setSelectedRoles] = useState<HyperProjectRole[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [addDialogTab, setAddDialogTab] = useState<'directory' | 'manual'>('directory');
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'remove' | 'delete' | null>(null);
  const [noticeBanner, setNoticeBanner] = useState<{
    contactId: string; text: string; shareStatus?: HyperProjectShareStatus;
  } | null>(null);

  // Inline ownership editing drafts for the selected project contact.
  const [roleLabelDraft, setRoleLabelDraft] = useState('');
  const [inChargeDraft, setInChargeDraft] = useState('');
  const [savingOwnership, setSavingOwnership] = useState(false);
  const roleSelectRef = useRef<HTMLButtonElement | null>(null);

  // Reset sort/role filter when leaving project context.
  useEffect(() => {
    if (!projectId) {
      setSelectedRoles([]);
      if (sortMode === 'role') setSortMode('az');
    }
  }, [projectId, sortMode]);

  const availableTags = useMemo(() => {
    const tagSet = new Set<string>();
    for (const item of rawItems) {
      for (const tag of item.contact.tags) tagSet.add(tag);
    }
    return [...tagSet].sort((a, b) => a.localeCompare(b));
  }, [rawItems]);

  const activeFilterCount = (favoritesOnly ? 1 : 0) + selectedRoles.length + selectedTags.length;

  const displayedItems = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase();
    const filtered = rawItems.filter((item) => {
      if (favoritesOnly && !item.favorite) return false;
      if (selectedRoles.length > 0 && (!item.role || !selectedRoles.includes(item.role))) return false;
      if (selectedTags.length > 0 && !selectedTags.some((tag) => item.contact.tags.includes(tag))) return false;
      if (!q) return true;
      const haystack = [
        item.contact.displayName,
        item.contact.email,
        item.contact.personalEmail,
        item.contact.company,
        item.contact.jobTitle,
        item.contact.department,
        item.projectContact?.inChargeOf ?? '',
        item.projectContact?.roleLabel ?? '',
        ...(item.projectContact?.responsibilities ?? []),
        ...item.contact.tags,
      ]
        .join(' ')
        .toLocaleLowerCase();
      return haystack.includes(q);
    });

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      if (sortMode === 'favorites') {
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      }
      if (sortMode === 'role' && projectId) {
        const ra = a.role ? ROLE_ORDER[a.role] : 99;
        const rb = b.role ? ROLE_ORDER[b.role] : 99;
        if (ra !== rb) return ra - rb;
      }
      const cmp = a.contact.displayName.localeCompare(b.contact.displayName, undefined, {
        sensitivity: 'base',
      });
      return sortMode === 'za' ? -cmp : cmp;
    });
    return sorted;
  }, [rawItems, searchQuery, favoritesOnly, selectedRoles, selectedTags, sortMode, projectId]);

  const groupedItems = useMemo(() => {
    const groups: Array<{ label: string; items: ContactRowItem[] }> = [];
    const byLabel = new Map<string, ContactRowItem[]>();
    for (const item of displayedItems) {
      let label: string;
      if (sortMode === 'favorites') {
        label = item.favorite ? tr('hyperContacts.list.favoritesGroup') : tr('hyperContacts.list.othersGroup');
      } else if (sortMode === 'role' && projectId && item.role) {
        label = tr(`hyperContacts.roles.${item.role}`);
      } else {
        label = groupHeaderForName(item.contact.displayName);
      }
      const existing = byLabel.get(label);
      if (existing) existing.push(item);
      else {
        const list = [item];
        byLabel.set(label, list);
        groups.push({ label, items: list });
      }
    }
    return groups;
  }, [displayedItems, sortMode, projectId, tr]);

  // Keep a valid selected contact when the list changes.
  useEffect(() => {
    if (displayedItems.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !displayedItems.some((item) => item.id === selectedId)) {
      setSelectedId(displayedItems[0]!.id);
    }
  }, [displayedItems, selectedId]);

  const selectedItem = useMemo(
    () => displayedItems.find((item) => item.id === selectedId) ?? null,
    [displayedItems, selectedId],
  );
  const visibleNotice = noticeBanner && noticeBanner.contactId === selectedItem?.id &&
    !(noticeBanner.shareStatus === 'needs_workspace_invite' && selectedItem.workspaceMember) &&
    !(noticeBanner.shareStatus === 'pending' && selectedItem.projectContact?.workspaceMember)
    ? noticeBanner : null;

  // An invitation accepted outside this project does not send a project event.
  // Check only the roster while the selected contact needs an invitation.
  const awaitingEmail = !selectedItem?.workspaceMember &&
    (projectSlice?.canInviteToWorkspace || visibleNotice?.shareStatus === 'needs_workspace_invite')
    ? selectedItem?.contact.email.trim().toLowerCase() : undefined;
  useEffect(() => {
    if (!projectId || mode !== 'cloud' || !awaitingEmail) return;
    let stopped = false;
    const checkRoster = async () => {
      try {
        const members = await window.hypertask.hyperCloud.act({ type: 'members', workspaceId });
        if (!stopped && members.some(member => member.email.trim().toLowerCase() === awaitingEmail)) {
          await loadProjectContacts(workspaceId, projectId, projectName);
        }
      } catch {
        // Keep the current status during a temporary connection failure.
      }
      if (!stopped) timer = window.setTimeout(checkRoster, 5_000);
    };
    let timer = window.setTimeout(checkRoster, 5_000);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [workspaceId, projectId, projectName, mode, awaitingEmail, loadProjectContacts]);

  // Sync ownership drafts when selection or server value updates.
  useEffect(() => {
    setRoleLabelDraft(selectedItem?.projectContact?.roleLabel ?? '');
    setInChargeDraft(selectedItem?.projectContact?.inChargeOf ?? '');
  }, [selectedItem?.id, selectedItem?.projectContact?.roleLabel, selectedItem?.projectContact?.inChargeOf]);

  const handleRefresh = useCallback(async () => {
    if (!workspaceId || !bridgeAvailable) return;
    try {
      if (projectId) {
        await loadProjectContacts(workspaceId, projectId, projectName);
      } else {
        await loadContacts(workspaceId);
      }
    } catch {
      toast.error(tr('hyperContacts.errors.loadFailed'));
    }
  }, [workspaceId, projectId, projectName, bridgeAvailable, loadProjectContacts, loadContacts, tr]);

  const handleToggleFavorite = useCallback(
    async (item: ContactRowItem) => {
      const nextFav = !item.favorite;
      try {
        if (projectId) {
          await updateProjectContact(workspaceId, projectId, item.id, { favorite: nextFav });
        } else {
          await updateContact(workspaceId, item.id, { favorite: nextFav });
        }
      } catch {
        toast.error(tr('hyperContacts.errors.actionFailed'));
      }
    },
    [workspaceId, projectId, updateProjectContact, updateContact, tr],
  );

  const shareWithSavedContact = async ({ id: contactId, workspaceMember }: ContactRowItem) => {
    if (!projectId || !(workspaceMember ? projectSlice?.canShareProject : projectSlice?.canInviteToWorkspace)) return;
    setSavingOwnership(true);
    try {
      const { shareStatus, shareNote } = await addProjectContact(
        workspaceId, projectId, { contactId, sendWorkspaceInvite: !workspaceMember }, projectName,
      );
      const message = shareNote?.trim() || tr(`hyperContacts.shareStatus.${shareStatus}`);
      if (shareStatus === 'needs_workspace_invite' || shareStatus === 'pending' || shareStatus === 'error') {
        setNoticeBanner({ contactId, shareStatus, text: message });
      } else {
        setNoticeBanner(null);
        toast.success(message);
      }
    } catch (err) {
      setNoticeBanner({ contactId, text: err instanceof Error && err.message ? err.message : tr('hyperContacts.errors.actionFailed') });
    } finally {
      setSavingOwnership(false);
    }
  };

  const handleRoleChange = useCallback(
    async (item: ContactRowItem, nextRole: HyperProjectRole) => {
      if (!projectId || item.role === nextRole) return;
      setSavingOwnership(true);
      try {
        const result = await updateProjectContact(workspaceId, projectId, item.id, { role: nextRole });
        if (result.shareStatus === 'pending') toast.warning(tr('hyperContacts.shareStatus.pending'));
        else toast.success(tr('hyperContacts.detail.saved'));
      } catch {
        toast.error(tr('hyperContacts.detail.saveFailed'));
      } finally {
        setSavingOwnership(false);
      }
    },
    [workspaceId, projectId, updateProjectContact, tr],
  );

  const handleSaveOwnershipText = useCallback(
    async (item: ContactRowItem) => {
      if (!projectId || !item.projectContact) return;
      const nextLabel = roleLabelDraft.trim();
      const nextInCharge = inChargeDraft.trim();
      if (
        nextLabel === item.projectContact.roleLabel &&
        nextInCharge === item.projectContact.inChargeOf
      ) {
        return;
      }
      setSavingOwnership(true);
      try {
        await updateProjectContact(workspaceId, projectId, item.id, {
          roleLabel: nextLabel,
          inChargeOf: nextInCharge,
        });
        toast.success(tr('hyperContacts.detail.saved'));
      } catch {
        toast.error(tr('hyperContacts.detail.saveFailed'));
      } finally {
        setSavingOwnership(false);
      }
    },
    [workspaceId, projectId, roleLabelDraft, inChargeDraft, updateProjectContact, tr],
  );

  const handleResponsibilitiesChange = useCallback(
    async (item: ContactRowItem, nextResponsibilities: string[]) => {
      if (!projectId) return;
      try {
        await updateProjectContact(workspaceId, projectId, item.id, {
          responsibilities: nextResponsibilities,
        });
      } catch {
        toast.error(tr('hyperContacts.detail.saveFailed'));
      }
    },
    [workspaceId, projectId, updateProjectContact, tr],
  );

  const handleCopy = useCallback(
    async (value: string) => {
      try {
        await navigator.clipboard.writeText(value);
        toast.success(tr('hyperContacts.detail.copied', { namedArgs: { value } }));
      } catch {
        toast.error(tr('hyperContacts.detail.copyFailed'));
      }
    },
    [tr],
  );

  const handleSaveEdit = useCallback(
    async (contactId: string, patch: HyperContactPatch) => {
      if (projectId) {
        await updateProjectContact(workspaceId, projectId, contactId, { contact: patch });
      } else {
        await updateContact(workspaceId, contactId, patch);
      }
      toast.success(tr('hyperContacts.detail.saved'));
    },
    [workspaceId, projectId, updateProjectContact, updateContact, tr],
  );

  const handleConfirmDestructive = useCallback(async () => {
    if (!selectedItem || !confirmAction) return;
    const target = selectedItem;
    const action = confirmAction;
    setConfirmAction(null);
    try {
      if (action === 'remove' && projectId) {
        await removeProjectContact(workspaceId, projectId, target.id);
        toast.success(tr('hyperContacts.detail.removedFromProject', { namedArgs: { name: target.contact.displayName } }));
      } else {
        await deleteContact(workspaceId, target.id);
        toast.success(tr('hyperContacts.detail.deletedContact', { namedArgs: { name: target.contact.displayName } }));
      }
    } catch (err) {
      if (action === 'delete' && isLinkedToProjectsError(err)) {
        const message = tr('hyperContacts.errors.linkedToProjects');
        setNoticeBanner({ contactId: target.id, text: message });
        toast.error(message);
      } else {
        toast.error(tr('hyperContacts.errors.actionFailed'));
      }
    }
  }, [selectedItem, confirmAction, workspaceId, projectId, removeProjectContact, deleteContact, tr]);

  const handleAddToProjectFromGlobal = useCallback(
    async (contact: HyperContact, targetProjectId: string, targetProjectName: string) => {
      try {
        await addProjectContact(workspaceId, targetProjectId, { contactId: contact.id }, targetProjectName);
        await loadContacts(workspaceId).catch(() => {});
        toast.success(
          tr('hyperContacts.detail.addedToProject', {
            namedArgs: {
              name: contact.displayName,
              project: targetProjectName,
            },
          }),
        );
      } catch {
        toast.error(tr('hyperContacts.errors.actionFailed'));
      }
    },
    [workspaceId, addProjectContact, loadContacts, tr],
  );

  const resetFilters = () => {
    setSearchQuery('');
    setFavoritesOnly(false);
    setSelectedRoles([]);
    setSelectedTags([]);
  };

  const toggleRoleFilter = (role: HyperProjectRole) => {
    setSelectedRoles((prev) => (prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]));
  };

  const toggleTagFilter = (tag: string) => {
    setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const openAddDialog = (initialTab: 'directory' | 'manual') => {
    setAddDialogTab(initialTab);
    setAddDialogOpen(true);
  };

  const syncStatusBadge = (item: ContactRowItem) => {
    if (item.online) {
      return { variant: 'success-light' as const, label: tr('hyperContacts.sync.online') };
    }
    if (item.projectContact?.workspaceMember && mode === 'cloud') {
      return { variant: 'info-light' as const, label: tr('hyperContacts.sync.realtime') };
    }
    if (item.workspaceMember) {
      return { variant: 'info-light' as const, label: tr('hyperContacts.sync.workspaceMember') };
    }
    if (mode === 'local') {
      return { variant: 'secondary' as const, label: tr('hyperContacts.sync.local') };
    }
    return { variant: 'warning-light' as const, label: tr('hyperContacts.sync.external') };
  };

  const assignedTasksForSelected = useMemo(() => {
    if (!selectedItem || !assignedTasksByEmail) return [];
    const seen = new Set<string>();
    const results: Array<{ viewId: string; rowId: string; title: string; status?: string }> = [];
    for (const rawEmail of [selectedItem.contact.email, selectedItem.contact.personalEmail]) {
      const key = rawEmail.trim().toLowerCase();
      if (!key) continue;
      for (const task of assignedTasksByEmail[key] ?? []) {
        const taskKey = `${task.viewId}:${task.rowId}`;
        if (seen.has(taskKey)) continue;
        seen.add(taskKey);
        results.push(task);
      }
    }
    return results;
  }, [selectedItem, assignedTasksByEmail]);

  const existingContactIds = useMemo(() => rawItems.map((item) => item.id), [rawItems]);

  if (!bridgeAvailable) {
    return (
      <div className="flex h-full items-center justify-center bg-background p-6">
        <Empty className="max-w-md border border-border bg-card">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Users className="size-5" />
            </EmptyMedia>
            <EmptyTitle>{tr('hyperContacts.list.unavailableTitle')}</EmptyTitle>
            <EmptyDescription>{tr('hyperContacts.list.unavailableDescription')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const primaryPhone = selectedItem?.contact.workPhone || selectedItem?.contact.personalPhone || '';
  const primaryEmail = selectedItem?.contact.email || selectedItem?.contact.personalEmail || '';
  const ownershipDirty =
    Boolean(selectedItem?.projectContact) &&
    (roleLabelDraft.trim() !== selectedItem!.projectContact!.roleLabel ||
      inChargeDraft.trim() !== selectedItem!.projectContact!.inChargeOf);

  const selectedAvatar = selectedItem ? sanitizeHyperAvatar(selectedItem.contact.avatarUrl) : '';
  const selectedSubtitle = selectedItem
    ? [selectedItem.contact.company, selectedItem.contact.jobTitle].filter(Boolean).join(', ')
    : '';
  const hasOrgFields =
    selectedItem &&
    Boolean(
      selectedItem.contact.company ||
        selectedItem.contact.jobTitle ||
        selectedItem.contact.department ||
        selectedItem.contact.office,
    );
  const availableProjectsToAdd = selectedItem
    ? accessibleProjects.filter((p) => !selectedItem.contact.projectIds.includes(p.id))
    : [];

  return (
    <TooltipProvider>
      <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden bg-background p-3 md:flex-row">
        {/* Left Master Pane */}
        <section
          aria-label={tr('hyperContacts.page.title')}
          className="flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-border bg-card md:w-80 lg:w-96"
        >
          <div className="flex items-center justify-between gap-2 px-4 pt-3.5 pb-2">
            <span className="text-2xs font-medium tracking-wider text-muted-foreground uppercase tabular-nums">
              {tr('hyperContacts.list.displayedContacts', { namedArgs: { count: displayedItems.length } })}
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    className="size-6 rounded-full bg-primary text-primary-foreground hover:bg-primary/90"
                    aria-label={tr('hyperContacts.list.addContact')}
                    onClick={() => openAddDialog('directory')}
                  />
                }
              >
                <Plus className="size-3.5" />
              </TooltipTrigger>
              <TooltipContent>{tr('hyperContacts.list.addContact')}</TooltipContent>
            </Tooltip>
          </div>

          {/* Search + 3 circular action buttons matching reference layout */}
          <div className="flex items-center gap-2 px-3 pb-3">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 start-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={tr('hyperContacts.list.searchPlaceholder')}
                aria-label={tr('hyperContacts.list.searchPlaceholder')}
                className="h-9 rounded-full border-border bg-secondary/70 ps-9 pe-8 text-sm placeholder:text-muted-foreground"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label={tr('hyperContacts.list.clearSearch')}
                  onClick={() => setSearchQuery('')}
                  className="absolute top-1/2 end-2.5 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>

            {/* Sort Menu */}
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="size-9 shrink-0 rounded-full border-border bg-transparent hover:bg-accent"
                          aria-label={tr('hyperContacts.list.sort')}
                        />
                      }
                    >
                      <ArrowDownAZ className="size-4" />
                    </DropdownMenuTrigger>
                  }
                />
                <TooltipContent>{tr('hyperContacts.list.sort')}</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuRadioGroup
                  value={sortMode}
                  onValueChange={(value) => setSortMode(value as SortMode)}
                >
                  <DropdownMenuRadioItem value="az">{tr('hyperContacts.list.sortAZ')}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="za">{tr('hyperContacts.list.sortZA')}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="favorites">
                    {tr('hyperContacts.list.sortFavorites')}
                  </DropdownMenuRadioItem>
                  {projectId && (
                    <DropdownMenuRadioItem value="role">{tr('hyperContacts.list.sortRole')}</DropdownMenuRadioItem>
                  )}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Filter Popover */}
            <Popover>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <PopoverTrigger
                      render={
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className={cn(
                            'relative size-9 shrink-0 rounded-full border-border bg-transparent hover:bg-accent',
                            activeFilterCount > 0 && 'border-primary/50 text-primary',
                          )}
                          aria-label={tr('hyperContacts.list.filter')}
                        />
                      }
                    >
                      <Filter className="size-4" />
                      {activeFilterCount > 0 && (
                        <span className="absolute top-1.5 end-1.5 size-2 rounded-full bg-primary" />
                      )}
                    </PopoverTrigger>
                  }
                />
                <TooltipContent>{tr('hyperContacts.list.filter')}</TooltipContent>
              </Tooltip>
              <PopoverContent align="end" className="w-64 gap-3 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-foreground">
                    {tr('hyperContacts.list.filter')}
                  </span>
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setFavoritesOnly(false);
                        setSelectedRoles([]);
                        setSelectedTags([]);
                      }}
                      className="text-2xs font-medium text-primary hover:underline"
                    >
                      {tr('hyperContacts.list.resetFilters')}
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setFavoritesOnly(false);
                      setSelectedRoles([]);
                      setSelectedTags([]);
                    }}
                    className={cn(
                      'rounded-full border px-2.5 py-1 text-xs transition-colors',
                      activeFilterCount === 0
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-secondary text-foreground hover:bg-accent',
                    )}
                  >
                    {tr('hyperContacts.list.filterAll')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFavoritesOnly((v) => !v)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors',
                      favoritesOnly
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-secondary text-foreground hover:bg-accent',
                    )}
                  >
                    <Star className={cn('size-3', favoritesOnly && 'fill-amber-400 text-amber-400')} />
                    {tr('hyperContacts.list.filterFavorites')}
                  </button>
                </div>

                {projectId && (
                  <div className="flex flex-col gap-1.5">
                    <span className="text-2xs font-medium text-muted-foreground uppercase">
                      {tr('hyperContacts.list.filterRoles')}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {HYPER_PROJECT_ROLES.map((role) => {
                        const active = selectedRoles.includes(role);
                        return (
                          <button
                            key={role}
                            type="button"
                            onClick={() => toggleRoleFilter(role)}
                            className={cn(
                              'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                              active
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-border bg-secondary text-foreground hover:bg-accent',
                            )}
                          >
                            {tr(`hyperContacts.roles.${role}`)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {availableTags.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <span className="text-2xs font-medium text-muted-foreground uppercase">
                      {tr('hyperContacts.list.filterTags')}
                    </span>
                    <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                      {availableTags.map((tag) => {
                        const active = selectedTags.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => toggleTagFilter(tag)}
                            className={cn(
                              'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                              active
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-border bg-secondary text-foreground hover:bg-accent',
                            )}
                          >
                            <span dir="auto">{tag}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </PopoverContent>
            </Popover>

            {/* More Menu */}
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="size-9 shrink-0 rounded-full border-border bg-transparent hover:bg-accent"
                          aria-label={tr('hyperContacts.list.more')}
                        />
                      }
                    >
                      <MoreHorizontal className="size-4" />
                    </DropdownMenuTrigger>
                  }
                />
                <TooltipContent>{tr('hyperContacts.list.more')}</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onClick={() => openAddDialog('directory')}>
                  <Search className="size-4" />
                  {tr('hyperContacts.list.addFromOutlook')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => openAddDialog('manual')}>
                  <UserPlus className="size-4" />
                  {tr('hyperContacts.list.createManually')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void handleRefresh()}>
                  <RefreshCw className="size-4" />
                  {tr('hyperContacts.list.refresh')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {/* Contact List Body */}
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" role="listbox" aria-label={tr('hyperContacts.page.title')}>
            {isLoading && rawItems.length === 0 ? (
              <div className="flex h-40 items-center justify-center">
                <Spinner className="size-5 text-muted-foreground" />
              </div>
            ) : loadError && rawItems.length === 0 ? (
              <Empty className="py-10">
                <EmptyHeader>
                  <EmptyTitle>{tr('hyperContacts.errors.loadFailed')}</EmptyTitle>
                  <EmptyDescription>{loadError.startsWith('hyperContacts.') ? tr(loadError) : loadError}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button type="button" variant="outline" size="sm" onClick={() => void handleRefresh()}>
                    <RefreshCw className="size-3.5" />
                    {tr('hyperContacts.list.refresh')}
                  </Button>
                </EmptyContent>
              </Empty>
            ) : rawItems.length === 0 ? (
              <Empty className="py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Users className="size-5" />
                  </EmptyMedia>
                  <EmptyTitle>{tr('hyperContacts.list.emptyTitle')}</EmptyTitle>
                  <EmptyDescription>{tr('hyperContacts.list.emptyDescription')}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button type="button" className="rounded-full gap-1.5" onClick={() => openAddDialog('directory')}>
                    <UserPlus className="size-4" />
                    {tr('hyperContacts.list.addContact')}
                  </Button>
                </EmptyContent>
              </Empty>
            ) : displayedItems.length === 0 ? (
              <Empty className="py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SearchX className="size-5" />
                  </EmptyMedia>
                  <EmptyTitle>{tr('hyperContacts.list.emptyFilteredTitle')}</EmptyTitle>
                  <EmptyDescription>{tr('hyperContacts.list.emptyFilteredDescription')}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
                    {tr('hyperContacts.list.resetFilters')}
                  </Button>
                </EmptyContent>
              </Empty>
            ) : (
              groupedItems.map((group) => (
                <div key={group.label} className="mb-1">
                  <div className="sticky top-0 z-10 bg-card/95 px-3 py-1 text-2xs font-medium text-muted-foreground backdrop-blur-xs">
                    {group.label}
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {group.items.map((item) => {
                      const selected = item.id === selectedId;
                      const avatar = sanitizeHyperAvatar(item.contact.avatarUrl);
                      const subtitle = contactSubtitle(item);
                      const visibleTags = item.contact.tags.slice(0, 2);

                      return (
                        <div
                          key={item.id}
                          role="option"
                          aria-selected={selected}
                          data-selected={selected || undefined}
                          className={cn(
                            'group/row flex items-center gap-2 rounded-2xl px-2.5 py-2 transition-colors',
                            selected
                              ? 'bg-primary text-primary-foreground'
                              : 'text-foreground hover:bg-accent/70',
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedId(item.id)}
                            className="flex min-w-0 flex-1 items-center gap-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xl"
                          >
                            <Avatar className="size-10 shrink-0">
                              {avatar && <AvatarImage src={avatar} alt="" />}
                              <AvatarFallback
                                className={cn(
                                  'text-xs font-medium',
                                  selected && 'bg-primary-foreground/20 text-primary-foreground',
                                )}
                              >
                                {contactInitials(item.contact.displayName)}
                              </AvatarFallback>
                              {projectId && item.online && (
                                <AvatarBadge className="bg-success ring-card" />
                              )}
                            </Avatar>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span dir="auto" className="truncate text-sm font-medium">
                                  {item.contact.displayName}
                                </span>
                                {item.role && (
                                  <Badge
                                    variant={selected ? 'default' : roleBadgeVariant(item.role)}
                                    size="sm"
                                    radius="full"
                                    className={cn(
                                      selected && 'bg-primary-foreground/20 text-primary-foreground border-transparent',
                                    )}
                                  >
                                    {tr(`hyperContacts.roles.${item.role}`)}
                                  </Badge>
                                )}
                                {visibleTags.map((tag) => (
                                  <Badge
                                    key={tag}
                                    variant={selected ? 'default' : tagBadgeVariant(tag)}
                                    size="sm"
                                    radius="full"
                                    className={cn(
                                      selected && 'bg-primary-foreground/20 text-primary-foreground border-transparent',
                                    )}
                                  >
                                    <span dir="auto">{tag}</span>
                                  </Badge>
                                ))}
                              </div>
                              {subtitle && (
                                <p
                                  dir="auto"
                                  className={cn(
                                    'truncate text-xs',
                                    selected ? 'text-primary-foreground/80' : 'text-muted-foreground',
                                  )}
                                >
                                  {subtitle}
                                </p>
                              )}
                            </div>
                          </button>

                          <button
                            type="button"
                            aria-label={
                              item.favorite
                                ? tr('hyperContacts.list.unfavorite')
                                : tr('hyperContacts.list.favorite')
                            }
                            aria-pressed={item.favorite}
                            onClick={() => void handleToggleFavorite(item)}
                            className={cn(
                              'flex size-8 shrink-0 items-center justify-center rounded-full transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              item.favorite
                                ? selected
                                  ? 'bg-primary-foreground text-foreground opacity-100'
                                  : 'bg-secondary text-foreground opacity-100 ring-1 ring-border/70 hover:bg-accent'
                                : selected
                                  ? 'bg-primary-foreground/15 text-primary-foreground/80 opacity-100 hover:bg-primary-foreground/25'
                                  : 'text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover/row:opacity-100 focus-visible:opacity-100',
                            )}
                          >
                            <Star
                              className={cn(
                                'size-4',
                                item.favorite && 'fill-amber-400 text-amber-400',
                              )}
                            />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Right Detail Stack */}
        <section className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          {!selectedItem ? (
            <div className="flex h-full items-center justify-center rounded-2xl border border-border bg-card p-6">
              <Empty className="max-w-sm">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Users className="size-5" />
                  </EmptyMedia>
                  <EmptyTitle>{tr('hyperContacts.list.selectTitle')}</EmptyTitle>
                  <EmptyDescription>{tr('hyperContacts.list.selectDescription')}</EmptyDescription>
                </EmptyHeader>
                {rawItems.length === 0 && (
                  <EmptyContent>
                    <Button type="button" className="rounded-full gap-1.5" onClick={() => openAddDialog('directory')}>
                      <UserPlus className="size-4" />
                      {tr('hyperContacts.list.addContact')}
                    </Button>
                  </EmptyContent>
                )}
              </Empty>
            </div>
          ) : (
            <div className="flex flex-col gap-3 pb-4">
              {visibleNotice && (
                <Alert variant="warning">
                  <AlertDescription>{visibleNotice.text}</AlertDescription>
                  <AlertAction>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setNoticeBanner(null)}
                    >
                      {tr('hyperContacts.detail.dismiss')}
                    </Button>
                  </AlertAction>
                </Alert>
              )}

              {/* Hero Card */}
              <div className="rounded-2xl border border-border bg-card p-5">
                <div className="flex items-start gap-4">
                  <Avatar className="size-16 shrink-0">
                    {selectedAvatar && <AvatarImage src={selectedAvatar} alt="" />}
                    <AvatarFallback className="text-lg font-medium">
                      {contactInitials(selectedItem.contact.displayName)}
                    </AvatarFallback>
                    {projectId && selectedItem.online && (
                      <AvatarBadge className="size-3.5 bg-success ring-card" />
                    )}
                  </Avatar>

                  <div className="min-w-0 flex-1">
                    <h2 dir="auto" className="truncate text-xl font-semibold tracking-tight text-foreground">
                      {selectedItem.contact.displayName}
                    </h2>
                    {selectedSubtitle && (
                      <p dir="auto" className="mt-0.5 truncate text-sm text-muted-foreground">
                        {selectedSubtitle}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {selectedItem.role && (
                        <Badge variant={roleBadgeVariant(selectedItem.role)} size="default" radius="full">
                          {selectedItem.projectContact?.roleLabel || tr(`hyperContacts.roles.${selectedItem.role}`)}
                        </Badge>
                      )}
                      {selectedItem.contact.tags.map((tag) => (
                        <Badge key={tag} variant={tagBadgeVariant(tag)} size="default" radius="full">
                          <span dir="auto">{tag}</span>
                        </Badge>
                      ))}
                    </div>
                  </div>

                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="shrink-0 rounded-full"
                          aria-label={tr('hyperContacts.detail.moreOptions')}
                        />
                      }
                    >
                      <MoreHorizontal className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      <DropdownMenuItem onClick={() => setEditDialogOpen(true)}>
                        <PencilLine className="size-4" />
                        {tr('hyperContacts.detail.editDetails')}
                      </DropdownMenuItem>
                      {projectId && (
                        <DropdownMenuItem
                          onClick={() => {
                            roleSelectRef.current?.focus();
                            roleSelectRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                          }}
                        >
                          <Users className="size-4" />
                          {tr('hyperContacts.detail.manageRole')}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      {projectId && (
                        <DropdownMenuItem variant="destructive" onClick={() => setConfirmAction('remove')}>
                          <UserMinus className="size-4" />
                          {tr('hyperContacts.detail.removeFromProject')}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem variant="destructive" onClick={() => setConfirmAction('delete')}>
                        <Trash2 className="size-4" />
                        {tr('hyperContacts.detail.deleteContact')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                {/* 4 Action Pill Buttons */}
                <div className="mt-5 grid grid-cols-4 gap-2.5">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-10 rounded-full bg-secondary text-foreground hover:bg-accent"
                          aria-label={tr('hyperContacts.detail.call')}
                          onClick={() => {
                            if (!primaryPhone) {
                              toast.info(tr('hyperContacts.detail.callUnavailable'));
                              return;
                            }
                            if (!safeOpenTelUrl(primaryPhone)) {
                              void handleCopy(primaryPhone);
                            }
                          }}
                        />
                      }
                    >
                      <Phone className="size-4" />
                    </TooltipTrigger>
                    <TooltipContent>{tr('hyperContacts.detail.call')}</TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-10 rounded-full bg-secondary text-foreground hover:bg-accent"
                          aria-label={tr('hyperContacts.detail.video')}
                          onClick={() => {
                            if (!primaryEmail) {
                              toast.info(tr('hyperContacts.detail.videoUnavailable'));
                              return;
                            }
                            safeOpenExternalUrl(buildTeamsChatUrl(primaryEmail));
                          }}
                        />
                      }
                    >
                      <Video className="size-4" />
                    </TooltipTrigger>
                    <TooltipContent>{tr('hyperContacts.detail.video')}</TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-10 rounded-full bg-secondary text-foreground hover:bg-accent"
                          aria-label={tr('hyperContacts.detail.message')}
                          onClick={() => {
                            if (onMessageContact) {
                              onMessageContact({
                                name: selectedItem.contact.displayName,
                                email: primaryEmail,
                                userId: selectedItem.userId,
                              });
                              return;
                            }
                            if (!primaryEmail) {
                              toast.info(tr('hyperContacts.detail.emailUnavailable'));
                              return;
                            }
                            safeOpenExternalUrl(buildTeamsChatUrl(primaryEmail));
                            toast.info(
                              tr('hyperContacts.detail.messageFallback', {
                                namedArgs: { name: selectedItem.contact.displayName },
                              }),
                            );
                          }}
                        />
                      }
                    >
                      <MessageCircle className="size-4" />
                    </TooltipTrigger>
                    <TooltipContent>{tr('hyperContacts.detail.message')}</TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-10 rounded-full bg-secondary text-foreground hover:bg-accent"
                          aria-label={tr('hyperContacts.detail.email')}
                          onClick={() => {
                            if (!primaryEmail) {
                              toast.info(tr('hyperContacts.detail.emailUnavailable'));
                              return;
                            }
                            safeOpenExternalUrl(`mailto:${encodeURIComponent(primaryEmail)}`);
                          }}
                        />
                      }
                    >
                      <Mail className="size-4" />
                    </TooltipTrigger>
                    <TooltipContent>{tr('hyperContacts.detail.email')}</TooltipContent>
                  </Tooltip>
                </div>

                {/* Full-width Primary Pill CTA */}
                <Button
                  type="button"
                  className="mt-3 h-11 w-full gap-2 rounded-full bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90"
                  onClick={() => {
                    if (onScheduleCall) {
                      onScheduleCall({
                        name: selectedItem.contact.displayName,
                        email: primaryEmail,
                      });
                      return;
                    }
                    if (primaryEmail) {
                      safeOpenExternalUrl(buildTeamsChatUrl(primaryEmail));
                      toast.success(
                        tr('hyperContacts.detail.scheduleFallback', {
                          namedArgs: { name: selectedItem.contact.displayName },
                        }),
                      );
                    } else {
                      toast.info(tr('hyperContacts.detail.emailUnavailable'));
                    }
                  }}
                >
                  <CalendarPlus className="size-4" />
                  {tr('hyperContacts.detail.scheduleCall')}
                </Button>
              </div>

              {/* Project Role & What They're In Charge Of Card */}
              {projectId && selectedItem.projectContact && (
                <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {tr('hyperContacts.detail.projectRoleTitle')}
                    </span>
                    {(() => {
                      const status = syncStatusBadge(selectedItem);
                      return (
                        <Badge variant={status.variant} size="sm" radius="full">
                          {status.label}
                        </Badge>
                      );
                    })()}
                  </div>

                  {!selectedItem.projectContact.workspaceMember && selectedItem.contact.email &&
                    (selectedItem.workspaceMember ? projectSlice?.canShareProject : projectSlice?.canInviteToWorkspace) && (
                    <Button
                      variant="outline"
                      disabled={savingOwnership}
                      onClick={() => void shareWithSavedContact(selectedItem)}
                    >
                      {tr(selectedItem.workspaceMember ? 'hyperContacts.detail.shareProject' : 'hyperContacts.add.inviteLabel')}
                    </Button>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="hc-detail-role" className="text-xs text-muted-foreground">
                        {tr('hyperContacts.detail.roleLabel')}
                      </Label>
                      <Select
                        value={selectedItem.projectContact.role}
                        onValueChange={(value) => {
                          if (value && HYPER_PROJECT_ROLES.includes(value as HyperProjectRole)) {
                            void handleRoleChange(selectedItem, value as HyperProjectRole);
                          }
                        }}
                      >
                        <SelectTrigger
                          id="hc-detail-role"
                          ref={roleSelectRef}
                          className="w-full"
                          disabled={savingOwnership}
                        >
                          <SelectValue>
                            {tr(`hyperContacts.roles.${selectedItem.projectContact.role}`)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {HYPER_PROJECT_ROLES.map((role) => (
                            <SelectItem key={role} value={role}>
                              {tr(`hyperContacts.roles.${role}`)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="hc-detail-role-label" className="text-xs text-muted-foreground">
                        {tr('hyperContacts.detail.customRoleLabel')}
                      </Label>
                      <Input
                        id="hc-detail-role-label"
                        value={roleLabelDraft}
                        onChange={(event) => setRoleLabelDraft(event.target.value)}
                        onBlur={() => void handleSaveOwnershipText(selectedItem)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            void handleSaveOwnershipText(selectedItem);
                          }
                        }}
                        placeholder={tr('hyperContacts.detail.customRolePlaceholder')}
                        dir="auto"
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="hc-detail-in-charge" className="text-xs text-muted-foreground">
                        {tr('hyperContacts.detail.inChargeOfLabel')}
                      </Label>
                      {ownershipDirty && (
                        <Button
                          type="button"
                          size="xs"
                          disabled={savingOwnership}
                          onClick={() => void handleSaveOwnershipText(selectedItem)}
                          className="gap-1"
                        >
                          {savingOwnership ? <Spinner className="size-3" /> : <Check className="size-3" />}
                          {savingOwnership
                            ? tr('hyperContacts.detail.saving')
                            : tr('hyperContacts.detail.saveOwnership')}
                        </Button>
                      )}
                    </div>
                    <Textarea
                      id="hc-detail-in-charge"
                      value={inChargeDraft}
                      onChange={(event) => setInChargeDraft(event.target.value)}
                      onBlur={() => void handleSaveOwnershipText(selectedItem)}
                      placeholder={tr('hyperContacts.detail.inChargeOfPlaceholder')}
                      dir="auto"
                      rows={2}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="hc-detail-resp" className="text-xs text-muted-foreground">
                      {tr('hyperContacts.detail.responsibilitiesLabel')}
                    </Label>
                    <ChipInput
                      id="hc-detail-resp"
                      values={selectedItem.projectContact.responsibilities}
                      onChange={(next) => void handleResponsibilitiesChange(selectedItem, next)}
                      placeholder={tr('hyperContacts.detail.responsibilityPlaceholder')}
                      removeLabel={(item) => tr('hyperContacts.detail.removeResponsibility', { namedArgs: { item } })}
                    />
                  </div>

                  {/* Assigned Kanban Tasks */}
                  <div className="flex flex-col gap-2 border-t border-border pt-3">
                    <span className="text-xs font-medium text-muted-foreground">
                      {tr('hyperContacts.detail.assignedTasksTitle')}
                    </span>
                    {assignedTasksForSelected.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {tr('hyperContacts.detail.noAssignedTasks')}
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {assignedTasksForSelected.map((task) => (
                          <button
                            key={`${task.viewId}:${task.rowId}`}
                            type="button"
                            aria-label={tr('hyperContacts.detail.openTask', { namedArgs: { title: task.title } })}
                            onClick={() => onOpenTask?.(task.viewId, task.rowId)}
                            className="flex items-center justify-between gap-2 rounded-xl border border-border bg-secondary/50 px-3 py-2 text-start transition-colors hover:bg-accent"
                          >
                            <span dir="auto" className="min-w-0 flex-1 truncate text-sm text-foreground">
                              {task.title}
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {task.status && (
                                <Badge variant="secondary" size="sm" radius="full">
                                  <span dir="auto">{task.status}</span>
                                </Badge>
                              )}
                              <ChevronRight className="size-3.5 text-muted-foreground hyper-mirror-icon" />
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Global Workspace View: Projects Card */}
              {!projectId && (
                <div className="flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {tr('hyperContacts.detail.projectsTitle')}
                    </span>
                    {availableProjectsToAdd.length > 0 && (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button type="button" variant="outline" size="xs" className="gap-1 rounded-full" />
                          }
                        >
                          <Plus className="size-3" />
                          {tr('hyperContacts.detail.addToProject')}
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          {availableProjectsToAdd.map((project) => (
                            <DropdownMenuItem
                              key={project.id}
                              onClick={() =>
                                void handleAddToProjectFromGlobal(
                                  selectedItem.contact,
                                  project.id,
                                  project.name || project.id,
                                )
                              }
                            >
                              <span dir="auto" className="truncate">
                                {project.name || project.id}
                              </span>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                  {selectedItem.contact.projectIds.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{tr('hyperContacts.detail.noProjects')}</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedItem.contact.projectIds.map((pid) => (
                        <Badge key={pid} variant="info-light" size="default" radius="full">
                          <span dir="auto">{projectNameById.get(pid) ?? pid}</span>
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Phone Cards (stacked pair matching screenshot) */}
              {(selectedItem.contact.personalPhone || selectedItem.contact.workPhone) && (
                <div className="flex flex-col gap-1">
                  {selectedItem.contact.personalPhone && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(selectedItem.contact.personalPhone)}
                      className="group/field flex w-full items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-3 text-start transition-colors hover:bg-accent/50"
                      title={tr('hyperContacts.detail.clickToCopy')}
                    >
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-xs text-muted-foreground">
                          {tr('hyperContacts.detail.personalPhone')}
                        </span>
                        <span dir="ltr" className="truncate text-start text-sm text-foreground">
                          {selectedItem.contact.personalPhone}
                        </span>
                      </span>
                      <Copy className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/field:opacity-100" />
                    </button>
                  )}
                  {selectedItem.contact.workPhone && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(selectedItem.contact.workPhone)}
                      className="group/field flex w-full items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-3 text-start transition-colors hover:bg-accent/50"
                      title={tr('hyperContacts.detail.clickToCopy')}
                    >
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-xs text-muted-foreground">
                          {tr('hyperContacts.detail.workPhone')}
                        </span>
                        <span dir="ltr" className="truncate text-start text-sm text-foreground">
                          {selectedItem.contact.workPhone}
                        </span>
                      </span>
                      <Copy className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/field:opacity-100" />
                    </button>
                  )}
                </div>
              )}

              {/* Email Cards (stacked pair matching screenshot) */}
              {(selectedItem.contact.personalEmail || selectedItem.contact.email) && (
                <div className="flex flex-col gap-1">
                  {selectedItem.contact.personalEmail && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(selectedItem.contact.personalEmail)}
                      className="group/field flex w-full items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-3 text-start transition-colors hover:bg-accent/50"
                      title={tr('hyperContacts.detail.clickToCopy')}
                    >
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-xs text-muted-foreground">
                          {tr('hyperContacts.detail.personalEmail')}
                        </span>
                        <span dir="ltr" className="truncate text-start text-sm text-foreground">
                          {selectedItem.contact.personalEmail}
                        </span>
                      </span>
                      <Copy className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/field:opacity-100" />
                    </button>
                  )}
                  {selectedItem.contact.email && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(selectedItem.contact.email)}
                      className="group/field flex w-full items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-3 text-start transition-colors hover:bg-accent/50"
                      title={tr('hyperContacts.detail.clickToCopy')}
                    >
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-xs text-muted-foreground">
                          {tr('hyperContacts.detail.workEmail')}
                        </span>
                        <span dir="ltr" className="truncate text-start text-sm text-foreground">
                          {selectedItem.contact.email}
                        </span>
                      </span>
                      <Copy className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/field:opacity-100" />
                    </button>
                  )}
                </div>
              )}

              {/* Organization Card */}
              {hasOrgFields && (
                <div className="rounded-2xl border border-border bg-card p-4">
                  <span className="text-xs font-medium text-muted-foreground">
                    {tr('hyperContacts.detail.organizationTitle')}
                  </span>
                  <dl className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {selectedItem.contact.company && (
                      <div>
                        <dt className="text-2xs text-muted-foreground">
                          {tr('hyperContacts.detail.company')}
                        </dt>
                        <dd dir="auto" className="text-sm text-foreground">
                          {selectedItem.contact.company}
                        </dd>
                      </div>
                    )}
                    {selectedItem.contact.jobTitle && (
                      <div>
                        <dt className="text-2xs text-muted-foreground">
                          {tr('hyperContacts.detail.jobTitle')}
                        </dt>
                        <dd dir="auto" className="text-sm text-foreground">
                          {selectedItem.contact.jobTitle}
                        </dd>
                      </div>
                    )}
                    {selectedItem.contact.department && (
                      <div>
                        <dt className="text-2xs text-muted-foreground">
                          {tr('hyperContacts.detail.department')}
                        </dt>
                        <dd dir="auto" className="text-sm text-foreground">
                          {selectedItem.contact.department}
                        </dd>
                      </div>
                    )}
                    {selectedItem.contact.office && (
                      <div>
                        <dt className="text-2xs text-muted-foreground">
                          {tr('hyperContacts.detail.office')}
                        </dt>
                        <dd dir="auto" className="text-sm text-foreground">
                          {selectedItem.contact.office}
                        </dd>
                      </div>
                    )}
                  </dl>
                </div>
              )}

              {/* Birthday Card */}
              {selectedItem.contact.birthday && (
                <div className="rounded-2xl border border-border bg-card px-4 py-3">
                  <span className="block text-xs text-muted-foreground">
                    {tr('hyperContacts.detail.birthday')}
                  </span>
                  <span dir="auto" className="mt-0.5 block text-sm text-foreground">
                    {selectedItem.contact.birthday}
                  </span>
                </div>
              )}

              {/* Links Cards (one card per link matching screenshot) */}
              {selectedItem.contact.links.length > 0 && (
                <div className="flex flex-col gap-1">
                  {selectedItem.contact.links.map((link, idx) => (
                    <button
                      key={`${link.label}-${link.url}-${idx}`}
                      type="button"
                      onClick={() => {
                        if (!isSafeHyperContactLinkUrl(link.url)) {
                          toast.error(tr('hyperContacts.detail.invalidLink'));
                          return;
                        }
                        safeOpenExternalUrl(link.url);
                      }}
                      className="group/link flex w-full items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-3 text-start transition-colors hover:bg-accent/50"
                    >
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span dir="auto" className="text-xs text-muted-foreground">
                          {link.label}
                        </span>
                        <span dir="ltr" className="truncate text-start text-sm text-foreground">
                          {stripProtocolForDisplay(link.url)}
                        </span>
                      </span>
                      <ExternalLink className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/link:opacity-100" />
                    </button>
                  ))}
                </div>
              )}

              {/* Notes Card */}
              {selectedItem.contact.notes && (
                <div className="rounded-2xl border border-border bg-card p-4">
                  <span className="block text-xs text-muted-foreground">
                    {tr('hyperContacts.detail.notesTitle')}
                  </span>
                  <p dir="auto" className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                    {selectedItem.contact.notes}
                  </p>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Add Contact Dialog */}
        <HyperContactAddDialog
          open={addDialogOpen}
          onOpenChange={setAddDialogOpen}
          workspaceId={workspaceId}
          projectId={projectId}
          projectName={projectName}
          canInviteToWorkspace={projectSlice?.canInviteToWorkspace}
          workspaceEmails={projectSlice?.workspaceEmails}
          initialTab={addDialogTab}
          existingContactIds={existingContactIds}
          onAdded={(contactId, shareStatus, shareNote) => {
            setSelectedId(contactId);
            if (shareStatus === 'needs_workspace_invite') {
              setNoticeBanner({
                contactId,
                shareStatus,
                text: shareNote?.trim() || tr('hyperContacts.detail.externalBanner'),
              });
            } else {
              setNoticeBanner(null);
            }
          }}
        />

        {/* Edit Contact Dialog */}
        <EditContactDialog
          open={editDialogOpen}
          onOpenChange={setEditDialogOpen}
          item={selectedItem}
          onSave={handleSaveEdit}
        />

        {/* Confirm Remove / Delete Dialog */}
        {(() => {
          const deleteBlockedByProjects =
            confirmAction === 'delete' &&
            selectedItem !== null &&
            (Boolean(projectId) || selectedItem.contact.projectIds.length > 0);
          return (
            <AlertDialog open={confirmAction !== null} onOpenChange={(open) => { if (!open) setConfirmAction(null); }}>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {confirmAction === 'remove'
                      ? tr('hyperContacts.detail.removeConfirmTitle')
                      : tr('hyperContacts.detail.deleteConfirmTitle')}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {confirmAction === 'remove'
                      ? tr('hyperContacts.detail.removeConfirmDescription', {
                          namedArgs: { name: selectedItem?.contact.displayName ?? '' },
                        })
                      : tr('hyperContacts.detail.deleteConfirmDescription', {
                          namedArgs: { name: selectedItem?.contact.displayName ?? '' },
                        })}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                {deleteBlockedByProjects && (
                  <Alert variant="warning">
                    <AlertDescription>{tr('hyperContacts.errors.linkedToProjects')}</AlertDescription>
                  </Alert>
                )}
                <AlertDialogFooter>
                  <AlertDialogCancel>{tr('hyperContacts.detail.cancel')}</AlertDialogCancel>
                  <AlertDialogAction
                    disabled={deleteBlockedByProjects}
                    onClick={() => void handleConfirmDestructive()}
                    className="bg-destructive text-white hover:bg-destructive/90"
                  >
                    {confirmAction === 'remove'
                      ? tr('hyperContacts.detail.confirmRemove')
                      : tr('hyperContacts.detail.confirmDelete')}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          );
        })()}
      </div>
    </TooltipProvider>
  );
}
