import Header from '@app/components/Common/Header';
import PageTitle from '@app/components/Common/PageTitle';
import globalMessages from '@app/i18n/globalMessages';
import { ChevronLeftIcon } from '@heroicons/react/24/solid';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';

/** A page of the stack flow: a way back, its title, and what it is about */
const Frame = ({
  title,
  lead,
  back,
  children,
}: {
  title: string;
  lead?: string;
  back: { href: string; label: string };
  children: ReactNode;
}) => {
  const intl = useIntl();

  return (
    <div className="mx-auto max-w-[1040px]">
      <PageTitle title={[title, intl.formatMessage(globalMessages.settings)]} />
      <Link
        href={back.href}
        className="-ml-1 inline-flex min-h-[44px] items-center gap-1 text-base font-semibold text-as-ink-muted transition hover:text-as-ink sm:text-[15px]"
      >
        <ChevronLeftIcon className="h-4 w-4" />
        {back.label}
      </Link>
      <Header>{title}</Header>
      {lead && (
        <p className="max-w-[720px] text-pretty text-base leading-relaxed text-as-ink-muted md:mt-3">
          {lead}
        </p>
      )}
      {children}
    </div>
  );
};

export default Frame;
