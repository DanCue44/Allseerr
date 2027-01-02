import Alert from '@app/components/Common/Alert';
import defineMessages from '@app/utils/defineMessages';
import { useIntl } from 'react-intl';

const messages = defineMessages('components.Search.MusicUnavailable', {
  title: "Music search isn't working right now",
  description:
    'MusicBrainz is busy or not answering, so albums and artists may be missing. Try again in a few minutes.',
});

/**
 * Shown above search results when the music part got no answer, which would
 * otherwise look as if no albums or artists were found
 */
const MusicUnavailable = () => {
  const intl = useIntl();

  return (
    <Alert type="warning" title={intl.formatMessage(messages.title)}>
      {intl.formatMessage(messages.description)}
    </Alert>
  );
};

export default MusicUnavailable;
