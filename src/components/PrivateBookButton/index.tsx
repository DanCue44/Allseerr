import { pillIcon } from '@app/components/Allseerr/Title/styles';
import Button from '@app/components/Common/Button';
import Tooltip from '@app/components/Common/Tooltip';
import useToasts from '@app/hooks/useToasts';
import { Permission, useUser } from '@app/hooks/useUser';
import defineMessages from '@app/utils/defineMessages';
import { LockClosedIcon, LockOpenIcon } from '@heroicons/react/24/outline';
import type Media from '@server/entity/Media';
import axios from 'axios';
import { useState } from 'react';
import { useIntl } from 'react-intl';

const messages = defineMessages('components.PrivateBookButton', {
  makePrivate: 'Make Private',
  makePublic: 'Make Public',
  madePrivate:
    '<strong>{title}</strong> is private now. Only the people who requested it can see it.',
  madePublic: '<strong>{title}</strong> is visible to everyone again.',
  failed: 'Something went wrong while changing the book.',
});

interface PrivateBookButtonProps {
  olId: string;
  title: string;
  media?: Media;
  onUpdate?: () => void;
  ambient?: boolean;
}

/**
 * The admin action that keeps a book to the people who requested it, or
 * shows it to everyone again
 */
const PrivateBookButton = ({
  olId,
  title,
  media,
  onUpdate,
  ambient,
}: PrivateBookButtonProps) => {
  const intl = useIntl();
  const { hasPermission } = useUser();
  const { addToast } = useToasts();
  const [isUpdating, setIsUpdating] = useState(false);

  if (!hasPermission(Permission.MANAGE_REQUESTS)) {
    return null;
  }

  const isPrivate = !!media?.isPrivate;
  const label = intl.formatMessage(
    isPrivate ? messages.makePublic : messages.makePrivate
  );

  const toggle = async () => {
    setIsUpdating(true);

    try {
      await axios.post(`/api/v1/private-books/book/${olId}`, {
        private: !isPrivate,
      });
      addToast(
        <span>
          {intl.formatMessage(
            isPrivate ? messages.madePublic : messages.madePrivate,
            { title, strong: (msg: React.ReactNode) => <strong>{msg}</strong> }
          )}
        </span>,
        { appearance: 'success', autoDismiss: true }
      );
      onUpdate?.();
    } catch {
      addToast(intl.formatMessage(messages.failed), {
        appearance: 'error',
        autoDismiss: true,
      });
    }

    setIsUpdating(false);
  };

  const Icon = isPrivate ? LockClosedIcon : LockOpenIcon;

  return (
    <Tooltip content={label}>
      <Button
        buttonType={ambient ? undefined : isPrivate ? 'warning' : 'ghost'}
        className={ambient ? pillIcon : 'ml-2 first:ml-0'}
        onClick={() => toggle()}
        disabled={isUpdating}
        aria-label={label}
        data-testid="private-book-button"
        data-private={isPrivate ? 'true' : 'false'}
      >
        <Icon className={ambient ? undefined : '!mr-0'} />
      </Button>
    </Tooltip>
  );
};

export default PrivateBookButton;
