import { useTr } from '@/i18n';
import { useEffect, useId, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { HyperPerson } from '@shared/api';
import type { HyperProjectContact, HyperProjectMember } from '@shared/HyperProjectCollab';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Badge } from '@/components/reui/badge';
import { floatingSurfaceClass } from '@/components/app/menu-row';
import { cn } from '@/lib/utils';
import { hyperMentionPeople, hyperSerializeMention } from './hyperMentions';
import { HyperPersonAvatar, HyperPersonCard } from './HyperPersonCard';
import { HyperPeopleResults } from './HyperPeopleResults';
import { useHyperPeople } from './useHyperPeople';

export function HyperPeopleDisplay({ value }: { value: string }) {
  const people = hyperMentionPeople(value);
  return <span className="flex min-w-0 items-center gap-1 overflow-hidden"><span className="flex shrink-0 gap-0.5">{people.slice(0, 3).map(person => <HyperPersonCard key={person.email} person={person}><HyperPersonAvatar person={person} className="size-5 text-2xs" /></HyperPersonCard>)}</span><span dir="auto" className="truncate text-start">{people.map(person => person.name).join(', ')}</span></span>;
}

function contactToHyperPerson(entry: HyperProjectContact): HyperPerson {
  return {
    name: entry.contact.displayName,
    email: entry.contact.email || entry.contact.personalEmail || `${entry.contactId}@local.invalid`,
    title: entry.contact.jobTitle || entry.roleLabel || entry.role,
    department: entry.inChargeOf || entry.contact.department,
    phone: entry.contact.workPhone || entry.contact.personalPhone,
    office: entry.contact.office,
    company: entry.contact.company,
    photo: entry.contact.avatarUrl || undefined,
    source: entry.contact.source === 'outlook' ? 'outlook' : 'ad',
  };
}

function memberToHyperPerson(member: HyperProjectMember): HyperPerson {
  return {
    name: member.name || member.email,
    email: member.email,
    title: '',
    department: '',
    phone: '',
    office: '',
    company: '',
    source: 'ad',
  };
}

export function HyperPeoplePicker({
  value,
  onChange,
  disabled,
  label,
  initiallyOpen = false,
  single = false,
  projectContacts,
  workspaceId,
  projectId,
  onOpenChange,
  onClose,
}: {
  value: string;
  onChange: (value: string) => void | Promise<void>;
  disabled?: boolean;
  label?: string;
  initiallyOpen?: boolean;
  single?: boolean;
  projectContacts?: HyperProjectContact[];
  workspaceId?: string;
  projectId?: string;
  onOpenChange?: (open: boolean) => void;
  onClose?: () => void;
}) {
  const { tr } = useTr();
  const [open, setOpen] = useState(initiallyOpen), [query, setQuery] = useState(''), [active, setActive] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [loadedContacts, setLoadedContacts] = useState<HyperProjectContact[]>([]);
  const [loadedMembers, setLoadedMembers] = useState<HyperProjectMember[]>([]);
  const id = useId();
  const trimmedQuery = query.replace(/^@/, '').trim();
  const results = useHyperPeople(trimmedQuery);
  const people = hyperMentionPeople(value);

  useEffect(() => { if (initiallyOpen) setOpen(true); }, [initiallyOpen]);

  useEffect(() => {
    if (!open || projectContacts || !workspaceId || !projectId) return;
    const api = typeof window !== 'undefined' ? window.hypertask?.hyperProjects : undefined;
    if (!api?.getProjectState) return;
    let alive = true;
    void api.getProjectState(workspaceId, projectId).then(state => {
      if (!alive) return;
      setLoadedContacts(state.contacts);
      setLoadedMembers(state.members);
    }).catch(() => {});
    return () => { alive = false; };
  }, [open, projectContacts, workspaceId, projectId]);

  const effectiveContacts = projectContacts ?? loadedContacts;

  const matchingContacts = useMemo(() => {
    const q = trimmedQuery.toLocaleLowerCase();
    return effectiveContacts
      .filter(entry => {
        const email = (entry.contact.email || entry.contact.personalEmail || '').toLocaleLowerCase();
        if (people.some(selected => selected.email.toLocaleLowerCase() === email && email !== '')) return false;
        if (!q) return true;
        return (
          entry.contact.displayName.toLocaleLowerCase().includes(q) ||
          email.includes(q) ||
          entry.inChargeOf.toLocaleLowerCase().includes(q) ||
          entry.roleLabel.toLocaleLowerCase().includes(q) ||
          entry.role.toLocaleLowerCase().includes(q)
        );
      })
      .map(entry => ({ entry, person: contactToHyperPerson(entry) }));
  }, [effectiveContacts, people, trimmedQuery]);

  const selectedAndContactEmails = useMemo(() => {
    const set = new Set(people.map(p => p.email.toLocaleLowerCase()));
    for (const c of matchingContacts) set.add(c.person.email.toLocaleLowerCase());
    return set;
  }, [people, matchingContacts]);

  const availableDirectory = useMemo(
    () => results.people.filter(person => !selectedAndContactEmails.has(person.email.toLocaleLowerCase())),
    [results.people, selectedAndContactEmails],
  );

  const fallbackMembers = useMemo(() => {
    if (availableDirectory.length > 0 || !loadedMembers.length) return [];
    const q = trimmedQuery.toLocaleLowerCase();
    return loadedMembers
      .filter(m => m.email && !selectedAndContactEmails.has(m.email.toLocaleLowerCase()))
      .filter(m => !q || m.name.toLocaleLowerCase().includes(q) || m.email.toLocaleLowerCase().includes(q))
      .map(memberToHyperPerson);
  }, [availableDirectory.length, loadedMembers, selectedAndContactEmails, trimmedQuery]);

  const combinedPeople = useMemo<HyperPerson[]>(
    () => [...matchingContacts.map(c => c.person), ...availableDirectory, ...fallbackMembers],
    [matchingContacts, availableDirectory, fallbackMembers],
  );

  const update = async (next: typeof people) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onChange(next.map(hyperSerializeMention).join(' '));
    } catch {
      setError(tr('hyperPeople.picker.couldNotSavePeopleTryAgain'));
    } finally {
      setBusy(false);
    }
  };

  const selectPerson = (person: HyperPerson) => {
    void update(single ? [person] : [...people, person]);
    setQuery('');
    setActive(0);
  };

  const contactCount = matchingContacts.length;
  const directoryStart = contactCount;

  return <Popover open={open} onOpenChange={next => { setOpen(next); onOpenChange?.(next); if (!next) onClose?.(); }}>
    <PopoverTrigger render={<Button variant="ghost" disabled={disabled} className="h-8 w-full min-w-0 justify-start px-2 font-normal" aria-label={tr('hyperPeople.picker.edit', { namedArgs: { name: label ?? tr('hyperPeople.picker.people') } })} />}>
      <HyperPeopleDisplay value={value} />
      {!people.length && <span className="text-muted-foreground">{tr('hyperPeople.picker.addPeople')}</span>}
    </PopoverTrigger>
    <PopoverContent align="start" className={cn(floatingSurfaceClass, 'w-80 max-w-[calc(100vw-2rem)] gap-2 p-2')} onKeyDown={event => event.stopPropagation()}>
      {people.length > 0 && <div className="flex flex-wrap gap-1">{people.map(person => <span key={person.email} className="flex max-w-full items-center gap-1 rounded bg-primary/10 ps-1 text-xs text-primary"><HyperPersonAvatar person={person} className="size-5 text-2xs" /><span dir="auto" className="truncate text-start">{person.name}</span><Button variant="ghost" size="icon-xs" aria-label={tr('hyperPeople.picker.remove', { namedArgs: { name: `\u2068${person.name}\u2069` } })} disabled={busy} onClick={() => void update(people.filter(item => item.email !== person.email))}><X className="size-3" /></Button></span>)}</div>}
      <Input dir="auto" aria-label={tr('hyperPeople.picker.searchEmployees')} role="combobox" aria-expanded aria-controls={id} aria-activedescendant={combinedPeople[active] ? id + '-' + active : undefined} placeholder={tr('hyperPeople.picker.searchEmployees2')} value={query} onChange={event => { setQuery(event.target.value); setActive(0); }} disabled={busy} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const len = Math.max(1, combinedPeople.length);
          setActive(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + len) % len);
        }
        if ((event.key === 'Enter' || event.key === 'Tab') && combinedPeople[active]) {
          event.preventDefault();
          selectPerson(combinedPeople[active]!);
        }
      }} />
      <div id={id} role="listbox" aria-label={tr('hyperPeople.results.employees')} className="max-h-72 overflow-y-auto">
        {matchingContacts.length > 0 && (
          <div className="p-1">
            <p className="px-2 py-1 text-2xs font-medium text-muted-foreground">{tr('hyperProjectChat.people.projectContacts')}</p>
            {matchingContacts.map(({ entry, person }, index) => (
              <div key={entry.contactId} id={id + '-' + index} role="option" aria-selected={index === active} onMouseMove={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => selectPerson(person)} className={cn('menu-row flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm', index === active && 'bg-accent text-accent-foreground')}>
                <HyperPersonAvatar person={person} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <p dir="auto" className="truncate text-start font-medium">{entry.contact.displayName}</p>
                    <Badge variant="secondary" size="xs" className="shrink-0">{entry.roleLabel || tr(`hyperProjectChat.roles.${entry.role}`)}</Badge>
                  </div>
                  {entry.inChargeOf && <p dir="auto" className="truncate text-start text-2xs text-muted-foreground">{tr('hyperProjectChat.drawer.inChargeOf', { namedArgs: { area: entry.inChargeOf } })}</p>}
                  {(entry.contact.email || entry.contact.personalEmail) && <p dir="auto" className="truncate text-start text-2xs text-muted-foreground">{entry.contact.email || entry.contact.personalEmail}</p>}
                </div>
              </div>
            ))}
          </div>
        )}
        {trimmedQuery.length >= 2 ? (
          <div>
            {matchingContacts.length > 0 && (
              <p className="px-3 pt-1 text-2xs font-medium text-muted-foreground">{tr('hyperProjectChat.people.directoryResults')}</p>
            )}
            <HyperPeopleResults
              {...results}
              people={availableDirectory}
              active={active - directoryStart}
              id={id + '-dir'}
              onActive={idx => setActive(directoryStart + idx)}
              onSelect={selectPerson}
            />
          </div>
        ) : matchingContacts.length === 0 ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">{tr('hyperPeople.picker.typeAtLeastTwoCharactersTo')}</p>
        ) : null}
        {fallbackMembers.length > 0 && (
          <div className="p-1">
            <p className="px-2 py-1 text-2xs font-medium text-muted-foreground">{tr('hyperProjectChat.people.workspaceMembers')}</p>
            {fallbackMembers.map((person, i) => {
              const globalIdx = directoryStart + availableDirectory.length + i;
              return (
                <div key={person.email} id={id + '-' + globalIdx} role="option" aria-selected={globalIdx === active} onMouseMove={() => setActive(globalIdx)} onMouseDown={event => event.preventDefault()} onClick={() => selectPerson(person)} className={cn('menu-row flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm', globalIdx === active && 'bg-accent text-accent-foreground')}>
                  <HyperPersonAvatar person={person} />
                  <div className="min-w-0 flex-1">
                    <p dir="auto" className="truncate text-start font-medium">{person.name}</p>
                    <p dir="auto" className="truncate text-start text-2xs text-muted-foreground">{person.email}</p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </PopoverContent>
  </Popover>;
}
