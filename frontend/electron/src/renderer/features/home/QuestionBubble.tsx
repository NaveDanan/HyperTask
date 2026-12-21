import { useRef } from 'react';
import { Bug, CircleHelp, FileText, Keyboard, MessageCircle, Star, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MenuFootnote, MenuRow, MenuSeparator } from '@/components/app/menu-row';
import { useTr } from '@/i18n';
import { useAppStore } from '@/startup/app-store';
import { HypertaskPopover, Tooltip, showToast, type PopoverController } from '@/ui';

interface BubbleAction {
  label: string;
  icon: LucideIcon;
  run: () => void;
}

const open = (url: string) => void window.hypertask.shell.openExternal(url).catch(() => {});

/**
 * QuestionBubble (workspace/presentation/widgets/float_bubble/question_bubble.dart). It sits in the
 * title bar beside the update pill rather than floating in the window corner, where it covered
 * composer footers and app previews.
 */
export function QuestionBubble() {
  const { tr } = useTr();
  const controller = useRef<PopoverController>(null);
  const info = useAppStore((s) => s.info);
  const dataDirectory = useAppStore((s) => s.dataDirectory);
  const deviceId = useAppStore((s) => s.deviceId);

  const actions: BubbleAction[] = [
    { label: tr('questionBubble.whatsNew'), icon: Star, run: () => open('https://github.com/NaveDanan/HyperTask') },
    { label: tr('hyperWorkspace.home.helpAndDocumentation'), icon: CircleHelp, run: () => open('https://github.com/NaveDanan/HyperTask#readme') },
    { label: tr('hyperWorkspace.home.getSupport'), icon: MessageCircle, run: () => open('https://github.com/NaveDanan/HyperTask/issues') },
    {
      label: tr('questionBubble.debug.name'),
      icon: Bug,
      run: () => {
        const lines = [
          `Version: ${info?.version ?? ''}`,
          `Platform: ${info?.platform ?? ''}`,
          `Device id: ${deviceId}`,
          `Document: ${dataDirectory}`,
        ];
        window.hypertask.clipboard.writeText(lines.join('\n'));
        showToast({ message: tr('questionBubble.debug.success') });
      },
    },
    { label: tr('questionBubble.shortcuts'), icon: Keyboard, run: () => open('https://github.com/NaveDanan/HyperTask#development') },
    { label: tr('questionBubble.markdown'), icon: FileText, run: () => open('https://github.com/NaveDanan/HyperTask#development') },
    { label: tr('questionBubble.feedback'), icon: MessageCircle, run: () => open('https://github.com/NaveDanan/HyperTask/issues') },
  ];

  return (
    <div data-hyper-help className="no-drag flex shrink-0 items-center pe-1">
      <HypertaskPopover
        controllerRef={controller}
        direction="bottomWithRightAligned"
        offset={{ x: 0, y: 6 }}
        constraints={{ minWidth: 224, maxWidth: 224, maxHeight: 400 }}
        popup={(close) => (
          <div className="flex flex-col">
            {actions.map((action, index) => (
              <MenuRow key={index} label={action.label} icon={<action.icon className="size-4" />}
                onClick={() => { action.run(); close(); }} />
            ))}
            <MenuSeparator />
            <MenuFootnote>{`HyperTask ${info?.version ?? ''}`}</MenuFootnote>
          </div>
        )}
      >
        <Tooltip message={tr('hyperWorkspace.home.getSupport')}>
          <Button variant="ghost" size="icon-sm" className="size-7 rounded-full text-muted-foreground hover:text-foreground" aria-label={tr('hyperWorkspace.home.getSupport')}>
            <CircleHelp className="size-4" />
          </Button>
        </Tooltip>
      </HypertaskPopover>
    </div>
  );
}
