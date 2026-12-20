import { useEffect, useState, type JSX, type KeyboardEvent } from 'react';
import { Building2, Check, Link2, Mail, Phone, Plus, Search, Trash2, UserPlus, X } from 'lucide-react';
import {
  isSafeHyperContactLinkUrl,
  sanitizeHyperAvatar,
  type HyperContactInput,
  type HyperContactLink,
  type HyperContactSource,
  type HyperDirectoryEntry,
  type HyperProjectRole,
  type HyperProjectShareStatus,
} from '@shared/HyperProjectCollab';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/reui/alert';
import { Badge, type BadgeProps } from '@/components/reui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { tr as translate, useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { useHyperContactsStore } from './HyperContactsStore';

export const HYPER_PROJECT_ROLES: readonly HyperProjectRole[] = ['owner', 'lead', 'member', 'viewer'];

export function contactInitials(name: string): string {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  if (parts.length === 0) return '?';
  return parts
    .slice(0, 2)
    .map((part) => Array.from(part)[0] ?? '')
    .join('')
    .toLocaleUpperCase();
}

export function roleBadgeVariant(role: HyperProjectRole): BadgeProps['variant'] {
  switch (role) {
    case 'owner':
      return 'info-light';
    case 'lead':
      return 'warning-light';
    case 'member':
      return 'success-light';
    case 'viewer':
    default:
      return 'secondary';
  }
}

const TAG_BADGE_VARIANTS: ReadonlyArray<BadgeProps['variant']> = [
  'info-light',
  'success-light',
  'warning-light',
  'destructive-light',
  'secondary',
];

export function tagBadgeVariant(tag: string): BadgeProps['variant'] {
  let hash = 0;
  for (let i = 0; i < tag.length; i += 1) {
    hash = ((hash << 5) - hash + tag.charCodeAt(i)) | 0;
  }
  return TAG_BADGE_VARIANTS[Math.abs(hash) % TAG_BADGE_VARIANTS.length] ?? 'secondary';
}

export function sourceBadgeVariant(source: HyperContactSource): BadgeProps['variant'] {
  switch (source) {
    case 'outlook':
      return 'info-light';
    case 'ad':
      return 'warning-light';
    case 'workspace':
      return 'success-light';
    case 'manual':
    default:
      return 'secondary';
  }
}

export function normalizeSafeLinkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isSafeHyperContactLinkUrl(trimmed)) return trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    const withHttps = `https://${trimmed}`;
    if (isSafeHyperContactLinkUrl(withHttps)) return withHttps;
  }
  return null;
}

function isValidOptionalEmail(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function ChipInput({
  id,
  values,
  onChange,
  placeholder,
  removeLabel,
  badgeVariant = 'secondary',
}: {
  id?: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  removeLabel: (item: string) => string;
  badgeVariant?: BadgeProps['variant'];
}): JSX.Element {
  const [draft, setDraft] = useState('');

  const addDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (!values.some((item) => item.toLocaleLowerCase() === trimmed.toLocaleLowerCase())) {
      onChange([...values, trimmed]);
    }
    setDraft('');
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addDraft();
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {values.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {values.map((item) => (
            <Badge
              key={item}
              variant={badgeVariant}
              size="default"
              radius="full"
              className="gap-1 pe-1 ps-2.5"
            >
              <span dir="auto">{item}</span>
              <button
                type="button"
                aria-label={removeLabel(item)}
                onClick={() => onChange(values.filter((v) => v !== item))}
                className="inline-flex size-4 items-center justify-center rounded-full text-current opacity-70 transition-opacity hover:opacity-100"
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <Input
          id={id}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="h-8 flex-1"
        />
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          onClick={addDraft}
          disabled={!draft.trim()}
          aria-label={placeholder}
        >
          <Plus className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

export interface EditableLinkRow {
  id: string;
  label: string;
  url: string;
}

export function LinksEditor({
  links,
  onChange,
}: {
  links: EditableLinkRow[];
  onChange: (next: EditableLinkRow[]) => void;
}): JSX.Element {
  const { tr } = useTr();

  const addRow = () => {
    onChange([...links, { id: `link-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, label: '', url: '' }]);
  };

  const updateRow = (id: string, patch: Partial<Pick<EditableLinkRow, 'label' | 'url'>>) => {
    onChange(links.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const removeRow = (id: string) => {
    onChange(links.filter((row) => row.id !== id));
  };

  return (
    <div className="flex flex-col gap-2">
      {links.map((row) => (
        <div key={row.id} className="flex items-center gap-2">
          <Input
            value={row.label}
            onChange={(event) => updateRow(row.id, { label: event.target.value })}
            placeholder={tr('hyperContacts.add.linkLabelPlaceholder')}
            aria-label={tr('hyperContacts.add.linkLabel')}
            className="h-8 w-32 shrink-0"
          />
          <Input
            value={row.url}
            onChange={(event) => updateRow(row.id, { url: event.target.value })}
            placeholder={tr('hyperContacts.add.linkUrlPlaceholder')}
            aria-label={tr('hyperContacts.add.linkUrl')}
            dir="ltr"
            className="h-8 flex-1"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => removeRow(row.id)}
            aria-label={tr('hyperContacts.add.removeLink')}
          >
            <Trash2 className="size-3.5 text-muted-foreground" />
          </Button>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" className="w-fit gap-1.5" onClick={addRow}>
        <Link2 className="size-3.5" />
        {tr('hyperContacts.add.addLink')}
      </Button>
    </div>
  );
}

export interface HyperContactAddDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  projectId?: string;
  projectName?: string;
  canInviteToWorkspace?: boolean;
  workspaceEmails?: ReadonlySet<string>;
  initialTab?: 'directory' | 'manual';
  existingContactIds?: readonly string[];
  onAdded?: (contactId: string, shareStatus?: HyperProjectShareStatus, shareNote?: string) => void;
}

export function HyperContactAddDialog({
  open,
  onOpenChange,
  workspaceId,
  projectId,
  projectName,
  canInviteToWorkspace = false,
  workspaceEmails,
  initialTab = 'directory',
  existingContactIds = [],
  onAdded,
}: HyperContactAddDialogProps): JSX.Element {
  const { tr } = useTr();
  const searchDirectory = useHyperContactsStore((s) => s.searchDirectory);
  const createContact = useHyperContactsStore((s) => s.createContact);
  const updateContact = useHyperContactsStore((s) => s.updateContact);
  const addProjectContact = useHyperContactsStore((s) => s.addProjectContact);

  const [tab, setTab] = useState<'directory' | 'manual'>(initialTab);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<HyperDirectoryEntry[]>([]);
  const [selectedEntry, setSelectedEntry] = useState<HyperDirectoryEntry | null>(null);

  // Manual form state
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
  const [links, setLinks] = useState<EditableLinkRow[]>([]);

  // Shared assignment fields
  const [role, setRole] = useState<HyperProjectRole>('member');
  const [roleLabel, setRoleLabel] = useState('');
  const [inChargeOf, setInChargeOf] = useState('');
  const [responsibilities, setResponsibilities] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [sendWorkspaceInvite, setSendWorkspaceInvite] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Reset state whenever dialog opens
  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setQuery('');
    setSearching(false);
    setSearchError(null);
    setResults([]);
    setSelectedEntry(null);
    setDisplayName('');
    setEmail('');
    setPersonalEmail('');
    setWorkPhone('');
    setPersonalPhone('');
    setCompany('');
    setJobTitle('');
    setDepartment('');
    setOffice('');
    setBirthday('');
    setNotes('');
    setLinks([]);
    setRole('member');
    setRoleLabel('');
    setInChargeOf('');
    setResponsibilities([]);
    setTags([]);
    setSendWorkspaceInvite(false);
    setFormError(null);
  }, [open, initialTab]);

  // Debounced live directory search (250ms)
  useEffect(() => {
    if (!open || tab !== 'directory') return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      setSearchError(null);
      return;
    }

    let cancelled = false;
    setSearching(true);
    setSearchError(null);
    const timer = setTimeout(() => {
      void searchDirectory(workspaceId, trimmed)
        .then((entries) => {
          if (cancelled) return;
          setResults(entries);
          setSearching(false);
        })
        .catch((err) => {
          if (cancelled) return;
          setResults([]);
          setSearching(false);
          setSearchError(
            err instanceof Error && err.message
              ? err.message
              : translate('hyperContacts.errors.searchFailed'),
          );
        });
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, tab, query, workspaceId, searchDirectory]);

  const showInviteCheckbox =
    Boolean(projectId) &&
    canInviteToWorkspace &&
    !workspaceEmails?.has((tab === 'directory' ? selectedEntry?.email ?? '' : email).trim().toLowerCase()) &&
    ((tab === 'directory' && selectedEntry !== null && !selectedEntry.workspaceMember && Boolean(selectedEntry.email)) ||
      (tab === 'manual' && Boolean(email.trim())));

  const canSubmit =
    !submitting &&
    (tab === 'directory' ? selectedEntry !== null : displayName.trim().length > 0);

  const buildDirectoryContactInput = (entry: HyperDirectoryEntry): HyperContactInput => {
    const normalizedWebsite = entry.website ? normalizeSafeLinkUrl(entry.website) : null;
    const safeLinks: HyperContactLink[] = normalizedWebsite
      ? [{ label: 'Website', url: normalizedWebsite }]
      : [];
    const safeAvatar = sanitizeHyperAvatar(entry.photo);
    return {
      // Only import work details. Personal fields can be entered explicitly.
      displayName: (entry.name.trim() || entry.email.trim()).slice(0, 120),
      email: entry.email.trim() || undefined,
      workPhone: entry.workPhone?.trim().slice(0, 64) || undefined,
      company: entry.company?.trim().slice(0, 120) || undefined,
      jobTitle: entry.jobTitle?.trim().slice(0, 120) || undefined,
      department: entry.department?.trim().slice(0, 120) || undefined,
      office: entry.office?.trim().slice(0, 120) || undefined,
      links: safeLinks.length > 0 ? safeLinks : undefined,
      tags: tags.length > 0 ? tags : undefined,
      avatarUrl: safeAvatar || undefined,
      source: entry.source,
    };
  };

  const announceShareStatus = (status: HyperProjectShareStatus, shareNote?: string) => {
    const message = shareNote?.trim() || tr(`hyperContacts.shareStatus.${status}`);
    if (status === 'needs_workspace_invite' || status === 'pending' || status === 'error') {
      toast.warning(message);
    } else {
      toast.success(message);
    }
  };

  const handleSubmit = async () => {
    setFormError(null);
    let contactInput: HyperContactInput;

    if (tab === 'directory') {
      if (!selectedEntry) return;
      contactInput = buildDirectoryContactInput(selectedEntry);
    } else {
      const trimmedName = displayName.trim();
      if (!trimmedName) {
        setFormError(tr('hyperContacts.add.displayNameRequired'));
        return;
      }
      if (!isValidOptionalEmail(email) || !isValidOptionalEmail(personalEmail)) {
        setFormError(tr('hyperContacts.add.emailInvalid'));
        return;
      }
      const parsedLinks: HyperContactLink[] = [];
      for (const row of links) {
        const rawUrl = row.url.trim();
        const rawLabel = row.label.trim();
        if (!rawUrl && !rawLabel) continue;
        const normalized = normalizeSafeLinkUrl(rawUrl);
        if (!normalized) {
          setFormError(tr('hyperContacts.add.invalidLinkUrl'));
          return;
        }
        parsedLinks.push({ label: rawLabel || normalized, url: normalized });
      }
      contactInput = {
        displayName: trimmedName,
        email: email.trim() || undefined,
        personalEmail: personalEmail.trim() || undefined,
        workPhone: workPhone.trim() || undefined,
        personalPhone: personalPhone.trim() || undefined,
        company: company.trim() || undefined,
        jobTitle: jobTitle.trim() || undefined,
        department: department.trim() || undefined,
        office: office.trim() || undefined,
        birthday: birthday.trim() || undefined,
        notes: notes.trim() || undefined,
        links: parsedLinks.length > 0 ? parsedLinks : undefined,
        tags: tags.length > 0 ? tags : undefined,
        source: 'manual',
      };
    }

    setSubmitting(true);
    try {
      if (projectId) {
        const existingId = tab === 'directory' ? selectedEntry?.existingContactId ?? undefined : undefined;
        const payload = existingId
          ? {
              contactId: existingId,
              role,
              roleLabel: roleLabel.trim() || undefined,
              inChargeOf: inChargeOf.trim() || undefined,
              responsibilities: responsibilities.length > 0 ? responsibilities : undefined,
              sendWorkspaceInvite: showInviteCheckbox ? sendWorkspaceInvite : false,
            }
          : {
              contact: contactInput,
              role,
              roleLabel: roleLabel.trim() || undefined,
              inChargeOf: inChargeOf.trim() || undefined,
              responsibilities: responsibilities.length > 0 ? responsibilities : undefined,
              sendWorkspaceInvite: showInviteCheckbox ? sendWorkspaceInvite : false,
            };

        const res = await addProjectContact(workspaceId, projectId, payload, projectName);
        if (existingId && tags.length > 0) {
          const mergedTags = Array.from(new Set([...res.member.contact.tags, ...tags]));
          await updateContact(workspaceId, existingId, { tags: mergedTags }).catch(() => {});
        }
        announceShareStatus(res.shareStatus, res.shareNote);
        onAdded?.(res.member.contactId, res.shareStatus, res.shareNote);
      } else {
        const existingId = tab === 'directory' ? selectedEntry?.existingContactId ?? undefined : undefined;
        const created = existingId
          ? await updateContact(workspaceId, existingId, {
              ...contactInput,
              ...(tags.length > 0 ? { tags } : {}),
            })
          : await createContact(workspaceId, contactInput);
        toast.success(tr('hyperContacts.shareStatus.synced'));
        onAdded?.(created.id);
      }
      onOpenChange(false);
    } catch (err) {
      setFormError(err instanceof Error && err.message ? err.message : tr('hyperContacts.errors.actionFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle>
            {projectName
              ? tr('hyperContacts.add.titleProject', { namedArgs: { project: projectName } })
              : tr('hyperContacts.add.title')}
          </DialogTitle>
          <DialogDescription>{tr('hyperContacts.add.description')}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <Tabs
            value={tab}
            onValueChange={(value) => {
              if (value === 'directory' || value === 'manual') {
                setTab(value);
                setFormError(null);
              }
            }}
            className="flex flex-col gap-4"
          >
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="directory">{tr('hyperContacts.add.tabDirectory')}</TabsTrigger>
              <TabsTrigger value="manual">{tr('hyperContacts.add.tabManual')}</TabsTrigger>
            </TabsList>

            <TabsContent value="directory" className="flex flex-col gap-3">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 start-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={tr('hyperContacts.add.searchPlaceholder')}
                  className="h-9 rounded-full ps-9 pe-8"
                  autoFocus
                />
                {query && (
                  <button
                    type="button"
                    aria-label={tr('hyperContacts.list.clearSearch')}
                    onClick={() => setQuery('')}
                    className="absolute top-1/2 end-2.5 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              {selectedEntry ? (
                <div className="flex items-center gap-3 rounded-2xl border border-primary/40 bg-accent/50 p-3">
                  <Avatar className="size-11 shrink-0">
                    {sanitizeHyperAvatar(selectedEntry.photo) && (
                      <AvatarImage src={sanitizeHyperAvatar(selectedEntry.photo)} alt="" />
                    )}
                    <AvatarFallback className="text-xs font-medium">
                      {contactInitials(selectedEntry.name || selectedEntry.email)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span dir="auto" className="truncate text-sm font-medium text-foreground">
                        {selectedEntry.name || selectedEntry.email}
                      </span>
                      <Badge variant={sourceBadgeVariant(selectedEntry.source)} size="sm" radius="full">
                        {tr(`hyperContacts.sources.${selectedEntry.source}`)}
                      </Badge>
                    </div>
                    {(selectedEntry.company || selectedEntry.jobTitle) && (
                      <p dir="auto" className="truncate text-xs text-muted-foreground">
                        {[selectedEntry.company, selectedEntry.jobTitle].filter(Boolean).join(', ')}
                      </p>
                    )}
                    {selectedEntry.email && (
                      <p dir="ltr" className="truncate text-start text-xs text-muted-foreground">
                        {selectedEntry.email}
                      </p>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setSelectedEntry(null)}
                  >
                    {tr('hyperContacts.add.clearSelection')}
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {searchError && (
                    <Alert variant="warning">
                      <AlertDescription>{searchError}</AlertDescription>
                    </Alert>
                  )}

                  {query.trim().length < 2 ? (
                    <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                      {tr('hyperContacts.add.searchMinChars')}
                    </p>
                  ) : searching ? (
                    <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                      <Spinner className="size-4" />
                      <span>{tr('hyperContacts.add.searching')}</span>
                    </div>
                  ) : results.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-6 text-center">
                      <p className="text-sm font-medium text-foreground">
                        {tr('hyperContacts.add.noResults')}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {tr('hyperContacts.add.outlookFallbackHint')}
                      </p>
                    </div>
                  ) : (
                    <div className="flex max-h-60 flex-col gap-1.5 overflow-y-auto pe-1">
                      {results.map((entry, idx) => {
                        const key = `${entry.source}-${entry.existingContactId ?? ''}-${entry.email || entry.name}-${idx}`;
                        const alreadyPresent = Boolean(
                          entry.existingContactId && existingContactIds.includes(entry.existingContactId),
                        );
                        const avatar = sanitizeHyperAvatar(entry.photo);
                        return (
                          <button
                            key={key}
                            type="button"
                            disabled={alreadyPresent}
                            onClick={() => setSelectedEntry(entry)}
                            className={cn(
                              'flex w-full items-center gap-3 rounded-2xl border border-border bg-card p-2.5 text-start transition-colors hover:bg-accent',
                              alreadyPresent && 'cursor-default opacity-60 hover:bg-card',
                            )}
                          >
                            <Avatar className="size-10 shrink-0">
                              {avatar && <AvatarImage src={avatar} alt="" />}
                              <AvatarFallback className="text-xs font-medium">
                                {contactInitials(entry.name || entry.email)}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span dir="auto" className="truncate text-sm font-medium text-foreground">
                                  {entry.name || entry.email}
                                </span>
                                <Badge variant={sourceBadgeVariant(entry.source)} size="sm" radius="full">
                                  {tr(`hyperContacts.sources.${entry.source}`)}
                                </Badge>
                                {alreadyPresent && (
                                  <Badge variant="secondary" size="sm" radius="full" className="gap-1">
                                    <Check className="size-2.5" />
                                    {projectId
                                      ? tr('hyperContacts.add.alreadyAdded')
                                      : tr('hyperContacts.add.alreadySaved')}
                                  </Badge>
                                )}
                              </div>
                              {(entry.company || entry.jobTitle) && (
                                <p dir="auto" className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                                  <Building2 className="size-3 shrink-0" />
                                  <span className="truncate">
                                    {[entry.company, entry.jobTitle].filter(Boolean).join(', ')}
                                  </span>
                                </p>
                              )}
                              <div className="mt-0.5 flex flex-wrap items-center gap-3 text-2xs text-muted-foreground">
                                {entry.email && (
                                  <span dir="ltr" className="inline-flex items-center gap-1 truncate">
                                    <Mail className="size-3 shrink-0" />
                                    {entry.email}
                                  </span>
                                )}
                                {entry.workPhone && (
                                  <span dir="ltr" className="inline-flex items-center gap-1">
                                    <Phone className="size-3 shrink-0" />
                                    {entry.workPhone}
                                  </span>
                                )}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {query.trim().length >= 2 && !searching && results.length > 0 && (
                    <p className="text-2xs text-muted-foreground">
                      {tr('hyperContacts.add.outlookFallbackHint')}
                    </p>
                  )}
                </div>
              )}
            </TabsContent>

            <TabsContent value="manual" className="flex flex-col gap-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor="hc-add-name">{tr('hyperContacts.add.displayName')} *</Label>
                  <Input
                    id="hc-add-name"
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    placeholder={tr('hyperContacts.add.displayNamePlaceholder')}
                    dir="auto"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="hc-add-work-email">{tr('hyperContacts.add.workEmail')}</Label>
                  <Input
                    id="hc-add-work-email"
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    dir="ltr"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="hc-add-personal-email">{tr('hyperContacts.add.personalEmail')}</Label>
                  <Input
                    id="hc-add-personal-email"
                    type="email"
                    value={personalEmail}
                    onChange={(event) => setPersonalEmail(event.target.value)}
                    dir="ltr"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="hc-add-work-phone">{tr('hyperContacts.add.workPhone')}</Label>
                  <Input
                    id="hc-add-work-phone"
                    value={workPhone}
                    onChange={(event) => setWorkPhone(event.target.value)}
                    dir="ltr"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="hc-add-personal-phone">{tr('hyperContacts.add.personalPhone')}</Label>
                  <Input
                    id="hc-add-personal-phone"
                    value={personalPhone}
                    onChange={(event) => setPersonalPhone(event.target.value)}
                    dir="ltr"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="hc-add-company">{tr('hyperContacts.add.company')}</Label>
                  <Input
                    id="hc-add-company"
                    value={company}
                    onChange={(event) => setCompany(event.target.value)}
                    dir="auto"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="hc-add-job-title">{tr('hyperContacts.add.jobTitle')}</Label>
                  <Input
                    id="hc-add-job-title"
                    value={jobTitle}
                    onChange={(event) => setJobTitle(event.target.value)}
                    dir="auto"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="hc-add-department">{tr('hyperContacts.add.department')}</Label>
                  <Input
                    id="hc-add-department"
                    value={department}
                    onChange={(event) => setDepartment(event.target.value)}
                    dir="auto"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="hc-add-office">{tr('hyperContacts.add.office')}</Label>
                  <Input
                    id="hc-add-office"
                    value={office}
                    onChange={(event) => setOffice(event.target.value)}
                    dir="auto"
                  />
                </div>
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor="hc-add-birthday">{tr('hyperContacts.add.birthday')}</Label>
                  <Input
                    id="hc-add-birthday"
                    value={birthday}
                    onChange={(event) => setBirthday(event.target.value)}
                    placeholder={tr('hyperContacts.add.birthdayPlaceholder')}
                    dir="auto"
                  />
                </div>
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label>{tr('hyperContacts.add.links')}</Label>
                  <LinksEditor links={links} onChange={setLinks} />
                </div>
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor="hc-add-notes">{tr('hyperContacts.add.notes')}</Label>
                  <Textarea
                    id="hc-add-notes"
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    placeholder={tr('hyperContacts.add.notesPlaceholder')}
                    dir="auto"
                    rows={2}
                  />
                </div>
              </div>
            </TabsContent>
          </Tabs>

          {/* Shared Tags & Project Assignment Fields */}
          {(tab === 'manual' || selectedEntry !== null) && (
            <div className="mt-4 flex flex-col gap-3 rounded-2xl border border-border bg-muted/40 p-4">
              {projectId && (
                <>
                  <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    {tr('hyperContacts.add.projectAssignmentTitle')}
                  </p>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="hc-add-role">{tr('hyperContacts.detail.roleLabel')}</Label>
                      <Select
                        value={role}
                        onValueChange={(value) => {
                          if (value && HYPER_PROJECT_ROLES.includes(value as HyperProjectRole)) {
                            setRole(value as HyperProjectRole);
                          }
                        }}
                      >
                        <SelectTrigger id="hc-add-role" className="w-full bg-background">
                          <SelectValue>{tr(`hyperContacts.roles.${role}`)}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {HYPER_PROJECT_ROLES.map((item) => (
                            <SelectItem key={item} value={item}>
                              {tr(`hyperContacts.roles.${item}`)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="hc-add-role-label">{tr('hyperContacts.detail.customRoleLabel')}</Label>
                      <Input
                        id="hc-add-role-label"
                        value={roleLabel}
                        onChange={(event) => setRoleLabel(event.target.value)}
                        placeholder={tr('hyperContacts.detail.customRolePlaceholder')}
                        dir="auto"
                        className="bg-background"
                      />
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="hc-add-in-charge">{tr('hyperContacts.detail.inChargeOfLabel')}</Label>
                    <Textarea
                      id="hc-add-in-charge"
                      value={inChargeOf}
                      onChange={(event) => setInChargeOf(event.target.value)}
                      placeholder={tr('hyperContacts.detail.inChargeOfPlaceholder')}
                      dir="auto"
                      rows={2}
                      className="bg-background"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="hc-add-resp">{tr('hyperContacts.detail.responsibilitiesLabel')}</Label>
                    <ChipInput
                      id="hc-add-resp"
                      values={responsibilities}
                      onChange={setResponsibilities}
                      placeholder={tr('hyperContacts.detail.responsibilityPlaceholder')}
                      removeLabel={(item) => tr('hyperContacts.detail.removeResponsibility', { namedArgs: { item } })}
                    />
                  </div>
                </>
              )}

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="hc-add-tags">{tr('hyperContacts.add.tags')}</Label>
                <ChipInput
                  id="hc-add-tags"
                  values={tags}
                  onChange={setTags}
                  placeholder={tr('hyperContacts.add.tagsPlaceholder')}
                  removeLabel={(tag) => tr('hyperContacts.add.removeTag', { namedArgs: { tag } })}
                />
              </div>

              {showInviteCheckbox && (
                <label className="mt-1 flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-background p-3">
                  <Checkbox
                    checked={sendWorkspaceInvite}
                    onCheckedChange={(checked) => setSendWorkspaceInvite(checked === true)}
                    className="mt-0.5"
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium text-foreground">
                      {tr('hyperContacts.add.inviteLabel')}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {tr('hyperContacts.add.inviteDescription')}
                    </span>
                  </span>
                </label>
              )}
            </div>
          )}

          {formError && (
            <Alert variant="destructive" className="mt-3">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter className="mx-0 mb-0 gap-2 border-t border-border bg-muted/40 px-5 py-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {tr('hyperContacts.detail.cancel')}
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={!canSubmit} className="gap-1.5">
            {submitting ? <Spinner className="size-3.5" /> : <UserPlus className="size-3.5" />}
            {submitting
              ? tr('hyperContacts.add.submitting')
              : projectId
                ? tr('hyperContacts.add.submitAddProject')
                : tr('hyperContacts.add.submitAdd')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
