import { DateLib, type Labels } from 'react-day-picker';

type Translate = (key: string, options?: { namedArgs?: Record<string, string | number> }) => string;

/**
 * DayPicker's accessible labels from the app catalog (hyperChrome.calendar). The English entries repeat DayPicker's
 * own wording, so English reads as before; a caller's `labels` still win over these.
 */
export function hyperCalendarLabels(translate: Translate): Partial<Labels> {
  const day = (date: Date, options: ConstructorParameters<typeof DateLib>[0], dateLib?: DateLib) =>
    (dateLib ?? new DateLib(options)).format(date, 'PPPP');
  const today = (label: string, isToday: boolean | undefined) =>
    isToday ? translate('hyperChrome.calendar.today', { namedArgs: { date: label } }) : label;
  return {
    labelDayButton: (date, modifiers, options, dateLib) => {
      const label = today(day(date, options, dateLib), modifiers.today);
      return modifiers.selected ? translate('hyperChrome.calendar.selected', { namedArgs: { date: label } }) : label;
    },
    labelGridcell: (date, modifiers, options, dateLib) => today(day(date, options, dateLib), modifiers?.today),
    labelNext: () => translate('hyperChrome.calendar.nextMonth'),
    labelPrevious: () => translate('hyperChrome.calendar.previousMonth'),
    labelMonthDropdown: () => translate('hyperChrome.calendar.monthDropdown'),
    labelYearDropdown: () => translate('hyperChrome.calendar.yearDropdown'),
    labelNav: () => translate('hyperChrome.calendar.navigation'),
    labelWeekNumber: (weekNumber) => translate('hyperChrome.calendar.weekNumber', { namedArgs: { week: weekNumber } }),
    labelWeekNumberHeader: () => translate('hyperChrome.calendar.weekNumberHeader'),
  };
}
