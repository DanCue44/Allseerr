import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import ErrorPage from '@app/pages/_error';
import defineMessages from '@app/utils/defineMessages';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { useIntl } from 'react-intl';

const messages = defineMessages('components.Common.LoadError', {
  title: 'Could not load this page',
  tryagain: 'Try Again',
});

interface LoadErrorProps {
  error: unknown;
  onRetry?: () => void;
}

/**
 * The error of a page that loads from an outside catalog. A real "not found"
 * stays the 404 page; anything else (the catalog busy or unreachable) says
 * why, with the server's reason, and offers to try again instead of looking
 * like the page does not exist.
 */
const LoadError = ({ error, onRetry }: LoadErrorProps) => {
  const intl = useIntl();
  const response = (
    error as { response?: { status?: number; data?: { message?: string } } }
  )?.response;
  const status = response?.status;
  const reason = response?.data?.message;

  if (status === 404 || !reason) {
    return <ErrorPage statusCode={status === 404 || !status ? 404 : 500} />;
  }

  return (
    <div className="mx-auto mt-8 max-w-2xl px-4">
      <Alert title={intl.formatMessage(messages.title)} type="error">
        {reason}
      </Alert>
      {onRetry && (
        <div className="mt-4 flex justify-center">
          <Button buttonType="ghost" onClick={() => onRetry()}>
            <ArrowPathIcon />
            <span>{intl.formatMessage(messages.tryagain)}</span>
          </Button>
        </div>
      )}
    </div>
  );
};

export default LoadError;
