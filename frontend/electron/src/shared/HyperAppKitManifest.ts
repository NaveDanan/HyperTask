/** Host-owned vocabulary. Runtime, prompts, checks and launcher consume this table. */
export const HYPER_APP_ICON_COMPONENTS = {
  sun: 'Sun', moon: 'Moon', pulse: 'Activity', book: 'BookOpen', leaf: 'Leaf', bolt: 'Zap',
  chart: 'ChartNoAxesCombined', wallet: 'Wallet', check: 'CircleCheckBig', clock: 'Clock3', coffee: 'Coffee',
  target: 'Target', plane: 'Plane', music: 'Music', heart: 'Heart', box: 'Box', doc: 'FileCheck2', users: 'Users',
  grid: 'Grid2X2', flag: 'Flag', pen: 'PenLine', meeting: 'Presentation', images: 'Images', receipt: 'Receipt',
  kanban: 'Kanban', calendar: 'CalendarDays', list: 'List', home: 'House', 'map-pin': 'MapPin', star: 'Star', tag: 'Tag', briefcase: 'Briefcase',
} as const;
export const HYPER_APP_ICONS_APP = Object.keys(HYPER_APP_ICON_COMPONENTS) as [keyof typeof HYPER_APP_ICON_COMPONENTS, ...(keyof typeof HYPER_APP_ICON_COMPONENTS)[]];
export const HYPER_APP_COLORS = ['ocean', 'mint', 'berry', 'iris', 'amber', 'slate'] as const;
export const HYPER_APP_LOOKS = ['calm', 'vivid', 'photo', 'paper'] as const;
export const HYPER_APP_TONES = ['neutral', 'accent', 'success', 'warning', 'danger', 'info'] as const;
export const HYPER_APP_RTL_TIME_AXIS = 'ltr' as const;
