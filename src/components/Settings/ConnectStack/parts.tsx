import type { StackAppKind } from '@server/lib/stack/apps';
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
} from 'react';
import { useId } from 'react';

/**
 * The small pieces the stack page is built from. On a phone text is 16px,
 * everything that can be tapped is at least 44px high and a status is plain
 * colored text; from the `sm` width on it tightens up.
 */

/** Text under a heading */
export const bodyText =
  'text-pretty text-base leading-relaxed text-as-ink-muted sm:text-[14.5px] sm:leading-6';

/** Notes and explanations */
export const noteText =
  'text-pretty text-base leading-relaxed text-as-ink-muted sm:text-[13.5px] sm:leading-[1.45rem] sm:text-as-ink-faint';

/** A button or field in a row: full width on a phone */
export const rowControl = 'h-12 text-base sm:h-[42px] sm:text-sm';

export const Card = ({
  title,
  children,
  className = '',
}: {
  title?: ReactNode;
  children: ReactNode;
  className?: string;
}) => (
  <section
    className={`rounded-[22px] bg-as-surface px-4 py-[22px] text-as-ink sm:px-6 ${className}`}
  >
    {title && (
      <h3 className="heading text-[19px] leading-snug sm:text-[18px]">
        {title}
      </h3>
    )}
    {children}
  </section>
);

const TILE_COLORS: Record<StackAppKind | 'nobookends', string> = {
  sonarr: '#8fd3f4',
  radarr: '#ffd479',
  lidarr: '#9fe3b0',
  prowlarr: '#f7b091',
  talearr: '#d7b8ff',
  chaptarr: '#d7b8ff',
  readarr: '#d7b8ff',
  nzbget: '#b7e58b',
  sabnzbd: '#ffd479',
  cleanuparr: '#f2b0aa',
  nobookends: '#f7b091',
};

/** An app's first letter on a rounded tile, in the app's own color */
export const AppTile = ({
  kind,
  label,
  className = '',
}: {
  kind: keyof typeof TILE_COLORS;
  label: string;
  className?: string;
}) => (
  <span
    aria-hidden="true"
    className={`flex h-11 w-11 flex-none items-center justify-center rounded-[14px] bg-as-raised font-display text-[17px] font-bold ${className}`}
    style={{ color: TILE_COLORS[kind] }}
  >
    {label.charAt(0).toUpperCase()}
  </span>
);

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'muted';

const TONES: Record<Tone, string> = {
  ok: 'text-as-ok sm:bg-as-ok-bg',
  warn: 'text-as-warn sm:bg-as-warn-bg',
  bad: 'text-as-bad sm:bg-as-bad-bg',
  info: 'text-as-info sm:bg-as-info-bg',
  muted: 'text-as-ink-muted sm:bg-as-raised',
};

/** Colored text with a dot on a phone, a pill on wider screens */
export const Status = ({
  tone,
  children,
}: {
  tone: Tone;
  children: ReactNode;
}) => (
  <span
    className={`inline-flex items-center gap-[7px] text-[15px] font-semibold leading-snug before:h-2 before:w-2 before:flex-none before:rounded-full before:bg-current before:content-[''] sm:h-6 sm:whitespace-nowrap sm:rounded-full sm:px-2.5 sm:text-[12.5px] sm:font-bold sm:before:hidden ${TONES[tone]}`}
  >
    {children}
  </span>
);

const linkText =
  'font-bold text-as-accent-soft transition hover:text-as-accent focus:outline-none focus-visible:underline disabled:opacity-50';

/**
 * Something to press that reads as a link. It has a line of its own on a
 * phone, where a word in the middle of a sentence is too small to hit.
 */
export const linkStyle = `flex min-h-[44px] w-fit items-center text-left text-base sm:inline sm:min-h-0 sm:text-[length:inherit] ${linkText}`;

export const LinkButton = ({
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" className={`${linkStyle} ${className}`} {...props}>
    {children}
  </button>
);

/** The heading of a part of a card */
export const partTitle = 'heading text-[17px] leading-snug sm:text-[15.5px]';

/** Addresses, folders and images: they break anywhere instead of running out */
export const monoText =
  'font-mono text-[14px] leading-relaxed text-as-ink-muted [overflow-wrap:anywhere] sm:text-[12.5px]';

/** On or off, with room for a finger around it */
export const Switch = ({
  on,
  label,
  onChange,
}: {
  on: boolean;
  label: string;
  onChange: (on: boolean) => void;
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    onClick={() => onChange(!on)}
    className="group -mr-1 flex h-11 w-[52px] flex-none items-center justify-center focus:outline-none"
  >
    <span
      className={`flex h-[26px] w-11 items-center rounded-full p-[3px] transition-colors group-focus-visible:ring-2 group-focus-visible:ring-as-accent-soft ${
        on ? 'bg-as-accent' : 'bg-as-line-strong'
      }`}
    >
      <span
        className={`h-5 w-5 rounded-full transition-transform ${
          on ? 'translate-x-[18px] bg-as-ground' : 'bg-as-ink-muted'
        }`}
      />
    </span>
  </button>
);

/** A field with its name above it and what is wrong with it below */
export const TextField = ({
  label,
  problem,
  note,
  className = '',
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  problem?: string;
  note?: ReactNode;
}) => {
  const id = useId();
  return (
    <div className={className}>
      <label
        htmlFor={id}
        className="block text-base font-semibold text-as-ink-muted sm:text-sm"
      >
        {label}
      </label>
      <input
        type="text"
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        data-1pignore="true"
        data-lpignore="true"
        id={id}
        aria-invalid={!!problem}
        aria-describedby={problem ? `${id}-problem` : undefined}
        className={`mt-1.5 w-full ${rowControl}`}
        {...props}
      />
      {problem && (
        <p
          id={`${id}-problem`}
          className="mt-2 text-base text-as-bad sm:text-sm"
        >
          {problem}
        </p>
      )}
      {note && <p className={`mt-2 ${noteText}`}>{note}</p>}
    </div>
  );
};
