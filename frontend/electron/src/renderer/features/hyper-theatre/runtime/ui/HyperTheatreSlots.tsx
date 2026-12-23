import * as React from 'react';
import type { HyperTheatreIconNode } from '@shared/HyperTheatre/HyperTheatreContract';
import { HYPER_THEATRE_CORE_ICONS } from '../HyperTheatreCoreIcons';
import { hyperAt, hyperMessage, hyperText, theatre } from '../HyperTheatreState';

/* ------------------------------------------------------------------ Icons */

const kebab = (name: string) => name.replace(/Icon$/, '').replace(/^Lucide(?=[A-Z])/, '')
  .replace(/([a-z\d])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').replace(/([a-zA-Z])(\d)/g, '$1-$2').replace(/[\s_]+/g, '-').toLowerCase();

export function hyperIconNode(name: unknown): HyperTheatreIconNode | undefined {
  if (typeof name !== 'string' || !name) return;
  const icons = theatre.boot.icons;
  const plain = name.replace(/Icon$/, '').replace(/^Lucide(?=[A-Z])/, '');
  return icons[name] ?? icons[plain] ?? icons[kebab(name)] ?? HYPER_THEATRE_CORE_ICONS[kebab(name)];
}

export interface HyperIconProps extends Omit<React.SVGProps<SVGSVGElement>, 'name' | 'ref'> {
  name?: string; size?: number | string; strokeWidth?: number | string; absoluteStrokeWidth?: boolean; color?: string;
}

/** Lucide icon by name (any of "heart", "Heart", "HeartIcon"); unknown names draw a dashed circle. */
export function Icon({ name, size = 20, strokeWidth, absoluteStrokeWidth, color = 'currentColor', className, ...rest }: HyperIconProps) {
  const node = hyperIconNode(name) ?? HYPER_THEATRE_CORE_ICONS['circle-dashed'];
  const numeric = typeof size === 'number' ? size : Number.parseFloat(String(size)) || 20;
  const stroke = strokeWidth ?? (numeric >= 28 ? 1.6 : numeric <= 16 ? 2.1 : 1.85);
  return React.createElement('svg', {
    xmlns: 'http://www.w3.org/2000/svg', width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: color,
    strokeWidth: absoluteStrokeWidth ? (Number(stroke) * 24) / numeric : stroke, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': rest['aria-label'] ? undefined : true, focusable: 'false', className: ['hy-icon', className].filter(Boolean).join(' '), ...rest,
  }, node.map(([tag, attrs], index) => React.createElement(tag, { key: index, ...attrs })));
}

const iconComponents = new Map<string, React.FC<HyperIconProps>>();
/** The `lucide-react` module: every named export is an icon component drawn from the boot icon data. */
export const hyperLucideModule: Record<string, unknown> = new Proxy({} as Record<string, unknown>, {
  get: (_target, property) => {
    if (property === '__esModule') return true;
    if (typeof property === 'symbol' || property === 'then' || property === 'toJSON') return undefined;
    if (property === 'default') return hyperLucideModule;
    let component = iconComponents.get(property);
    if (!component) {
      component = props => React.createElement(Icon, { size: 24, ...props, name: property });
      component.displayName = property;
      iconComponents.set(property, component);
    }
    return component;
  },
  has: () => true,
});

/* ------------------------------------------------------------------ Slots */

/** Shimmering placeholder for a file that is not written yet (assembly on stage) or failed to load. */
export function HyperMissingSlot({ label, at }: { label?: string; at?: string }) {
  return (
    <div className="hy-slot" data-hyper-missing="" data-hyper-at={at} aria-busy="true" role="status" aria-label={label}>
      <span className="hy-slot__shine" />
      <span className="hy-slot__lines"><i /><i /><i /></span>
      {label ? <span className="hy-slot__label" dir="ltr">{label}</span> : null}
    </div>
  );
}

/** Inline chip drawn where a component is undefined. */
export function HyperMissingChip(props: Record<string, unknown>) {
  return (
    <span className="hy-missing" data-hyper-at={props?.['data-hyper-at'] as string | undefined} role="note">
      <Icon name="puzzle" size={14} />{hyperText('missing')}
    </span>
  );
}

/* ------------------------------------------------------------------ Error boundary */

interface BoundaryProps { scope: 'root' | 'card' | 'tab' | 'dialog'; children?: React.ReactNode }
interface BoundaryState { error: unknown; key: number }

/**
 * Error boundaries live only at the root, Card, each Tabs panel and Dialog; user components are not
 * wrapped. Crashes are recorded through the React root's onCaughtError.
 */
export class HyperBoundary extends React.Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: undefined, key: 0 };
  static getDerivedStateFromError(error: unknown) { return { error: error ?? new Error('Unknown error') }; }
  render() {
    if (this.state.error === undefined) return <React.Fragment key={this.state.key}>{this.props.children}</React.Fragment>;
    const at = hyperAt(this.state.error);
    return (
      <div className="hy-crash" role="alert" data-scope={this.props.scope}>
        <span className="hy-crash__icon"><Icon name="triangle-alert" size={18} /></span>
        <div className="hy-crash__body">
          <strong>{hyperText('stopped')}</strong>
          <code dir="ltr">{hyperMessage(this.state.error)}{at ? ` · ${at}` : ''}</code>
        </div>
        <button type="button" className="hy-btn" data-variant="soft" data-size="sm" onClick={() => this.setState(state => ({ error: undefined, key: state.key + 1 }))}>
          <Icon name="rotate-ccw" size={15} />{hyperText('retry')}
        </button>
      </div>
    );
  }
}
