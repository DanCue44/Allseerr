import Button from '@app/components/Common/Button';
import defineMessages from '@app/utils/defineMessages';
import Link from 'next/link';
import { useIntl } from 'react-intl';
import { bodyText } from './parts';

const messages = defineMessages('components.Settings.ConnectStack', {
  cardTitle: 'Connect your stack',
  cardText:
    'Let Allseerr find Sonarr, Radarr, Lidarr, Talearr and Prowlarr, connect them and check that they are set up well. About two minutes.',
  findMyApps: 'Find my apps',
});

/** The way in to the stack page, on top of Settings > Services */
const ServicesCard = () => {
  const intl = useIntl();

  return (
    <section
      className="mb-8 rounded-[22px] bg-as-surface px-4 py-[22px] sm:flex sm:items-center sm:gap-6 sm:px-6"
      data-testid="connect-stack-card"
    >
      <div className="min-w-0 flex-1">
        <h3 className="heading text-[19px] leading-snug sm:text-[18px]">
          {intl.formatMessage(messages.cardTitle)}
        </h3>
        <p className={`mt-1.5 max-w-[640px] ${bodyText}`}>
          {intl.formatMessage(messages.cardText)}
        </p>
      </div>
      <Link href="/settings/stack/connect" passHref legacyBehavior>
        <Button
          as="a"
          buttonType="primary"
          className="mt-4 h-12 w-full text-base sm:mt-0 sm:w-auto sm:px-6"
        >
          {intl.formatMessage(messages.findMyApps)}
        </Button>
      </Link>
    </section>
  );
};

export default ServicesCard;
