import {
  Activity, BookOpen, Box, Briefcase, CalendarDays, ChartNoAxesCombined, CircleCheckBig, Clock3, Coffee,
  FileCheck2, Flag, Grid2X2, Heart, House, Images, Kanban, Leaf, List, MapPin, Moon, Music, PenLine, Plane,
  Presentation, Receipt, Star, Sun, Tag, Target, Users, Wallet, Zap,
} from 'lucide-react';
import { HYPER_APP_ICON_COMPONENTS, HYPER_APP_ICONS_APP } from '@shared/HyperAppKitManifest';
import type { HyperAppInfo } from '@shared/HyperAppProgram';
const components = { Activity, BookOpen, Box, Briefcase, CalendarDays, ChartNoAxesCombined, CircleCheckBig, Clock3, Coffee,
  FileCheck2, Flag, Grid2X2, Heart, House, Images, Kanban, Leaf, List, MapPin, Moon, Music, PenLine, Plane,
  Presentation, Receipt, Star, Sun, Tag, Target, Users, Wallet, Zap };
export const hyperAppIcons = Object.fromEntries(HYPER_APP_ICONS_APP.map(name => [name, components[HYPER_APP_ICON_COMPONENTS[name]]]));
export function HyperAppIcon({ icon, color }: Pick<HyperAppInfo, 'icon' | 'color'>) {
  const Icon = hyperAppIcons[icon] ?? Grid2X2;
  return <span className="ha-icon" data-color={color}><Icon strokeWidth={1.8} /></span>;
}
