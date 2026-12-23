import { AnimatePresence, motion } from 'motion/react';
import { cn, format, locale, today } from './HyperTheatreFormat';
import { useAttachments, useCollection, useNow, useProjectTasks, useStored } from './HyperTheatreData';
import { hyperCan, hyperRemoveBackground } from './HyperTheatreFiles';
import { hyperCapabilitySdk } from './capabilities/HyperAppSdkIndex';
import { hyperConfirm, hyperToast } from './HyperTheatreOverlayStore';
import { hyperPlay } from './HyperTheatreSound';
import { Canvas } from './ui/HyperTheatreCanvas';
import { Chart } from './ui/HyperTheatreChart';
import { Button, Checkbox, Dialog, Input, Segmented, Select, Slider, Switch, Textarea } from './ui/HyperTheatreControls';
import { Badge, CountUp, Empty, Progress, Reveal, Ring, Stat } from './ui/HyperTheatreDisplay';
import { Card, Grid, Hero, Opening, Row, Stack, Stage, Tabs } from './ui/HyperTheatreLayout';
import { celebrate } from './ui/HyperTheatreOverlay';
import { Icon } from './ui/HyperTheatreSlots';

/** The `hyper` module: the core exports, then each capability's. Its keys are exactly HYPER_THEATRE_MANIFEST (a test checks this). */
export const hyperSdk: Record<string, unknown> = {
  Stage, Hero, Tabs, Card, Stack, Row, Grid, Opening,
  Button, Input, Textarea, Select, Segmented, Switch, Checkbox, Slider, Dialog,
  Stat, Badge, Progress, Ring, CountUp, Empty, Icon, Reveal, Chart, Canvas,
  useCollection, useStored, useAttachments, useProjectTasks, useNow,
  toast: (text: unknown, options?: { undo?: () => void }) => { hyperToast(text, options?.undo ? { undo: options.undo } : undefined); },
  confirmAction: (text: unknown) => hyperConfirm(text),
  celebrate,
  play: hyperPlay,
  removeBackground: (source: Blob | HTMLCanvasElement | string) => hyperRemoveBackground(source),
  can: hyperCan,
  format, today, locale, cn, motion, AnimatePresence,
  ...hyperCapabilitySdk,
};
