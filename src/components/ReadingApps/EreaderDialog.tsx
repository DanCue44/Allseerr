import Modal from '@app/components/Common/Modal';
import {
  LoginValues,
  readingAppMessages,
} from '@app/components/ReadingApps/common';
import useToasts from '@app/hooks/useToasts';
import defineMessages from '@app/utils/defineMessages';
import { Transition } from '@headlessui/react';
import type { EreaderLogin } from '@server/interfaces/api/userAccessInterfaces';
import axios from 'axios';
import { useState } from 'react';
import { useIntl } from 'react-intl';

const messages = defineMessages('components.ReadingApps.EreaderDialog', {
  title: 'Connect an e-reader',
  intro:
    'Stop reading on your e-reader and the audiobook continues from there. Listen on, and your e-reader catches up.',
  replaces:
    'Connected one before? This makes a new password, and that e-reader has to sign in again.',
  show: 'Show my sign in',
  cancel: 'Not now',
  done: 'Done',
  server: 'Server',
  shownOnce: 'The password is shown only now. Enter it before you close this.',
  yourEreader: 'What does your e-reader run?',
  crossPoint1: 'Open Settings, then CrossPoint Sync.',
  crossPoint2: 'Enter the server, username and password from above.',
  crossPoint3: 'Set Server Type to KoSync and Document Matching to Binary.',
  crossPoint4: 'Choose Authenticate.',
  crossPoint5: 'Open a book and use Sync Progress.',
  koReader1: 'Open a book, then Tools, then Progress sync.',
  koReader2: 'Set the custom sync server to the server from above.',
  koReader3: 'Log in with the username and password. Do not register.',
  koReader4: 'Keep the document matching method on Binary.',
  sameFile:
    'Use the EPUB from Audiobookshelf on your e-reader. A converted copy will not match.',
  getBooks: 'Get books on your e-reader',
  getBooksDescription:
    'Download from your library, {count, plural, one {# new book} other {# new books}} a week. Getting the same book again does not count. Use the username and password from above.',
  library: 'Library',
  crossPointBooks1:
    'Open Settings, then Connectivity, then OPDS Servers, and choose Add Server.',
  crossPointBooks2: 'Enter the library address, username and password.',
  crossPointBooks3: 'Open OPDS Browser and pick a book.',
  koReaderBooks1: 'Open the search menu, then OPDS catalog.',
  koReaderBooks2:
    'Tap the plus sign and enter the library address, username and password.',
  koReaderBooks3: 'Open the catalog and pick a book.',
  error: 'Your e-reader could not be connected. Try again later.',
});

const STEPS = {
  CrossPoint: [
    messages.crossPoint1,
    messages.crossPoint2,
    messages.crossPoint3,
    messages.crossPoint4,
    messages.crossPoint5,
  ],
  KOReader: [
    messages.koReader1,
    messages.koReader2,
    messages.koReader3,
    messages.koReader4,
  ],
};

const BOOK_STEPS = {
  CrossPoint: [
    messages.crossPointBooks1,
    messages.crossPointBooks2,
    messages.crossPointBooks3,
  ],
  KOReader: [
    messages.koReaderBooks1,
    messages.koReaderBooks2,
    messages.koReaderBooks3,
  ],
};

type Firmware = keyof typeof STEPS;

interface EreaderDialogProps {
  show: boolean;
  // The person's Reading apps settings address
  url: string;
  onClose: () => void;
}

/**
 * Connects an e-reader: says what it does first, as connecting replaces the
 * sign in of one connected before, then shows what to type into it
 */
const EreaderDialog = ({ show, url, onClose }: EreaderDialogProps) => {
  const intl = useIntl();
  const { addToast } = useToasts();
  const [login, setLogin] = useState<EreaderLogin | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [firmware, setFirmware] = useState<Firmware>('CrossPoint');

  const connect = async () => {
    setIsConnecting(true);

    try {
      const response = await axios.post<EreaderLogin>(
        `${url}/audiobookshelf/ereader`
      );
      setLogin(response.data);
    } catch {
      addToast(intl.formatMessage(messages.error), {
        appearance: 'error',
        autoDismiss: true,
      });
    } finally {
      setIsConnecting(false);
    }
  };

  return (
    <Transition
      as="div"
      show={show}
      enter="transition-opacity duration-300"
      enterFrom="opacity-0"
      enterTo="opacity-100"
      leave="transition-opacity duration-300"
      leaveFrom="opacity-100"
      leaveTo="opacity-0"
      afterLeave={() => setLogin(null)}
    >
      {login ? (
        <Modal
          title={intl.formatMessage(messages.title)}
          onOk={onClose}
          okText={intl.formatMessage(messages.done)}
          backgroundClickable={false}
          dialogClass="sm:!max-w-lg"
        >
          <div data-testid="ereader-login">
            <LoginValues
              values={[
                {
                  label: intl.formatMessage(messages.server),
                  value: login.address,
                },
                {
                  label: intl.formatMessage(readingAppMessages.username),
                  value: login.username,
                },
                {
                  label: intl.formatMessage(readingAppMessages.password),
                  value: login.password,
                },
              ]}
            />
            <p className="mt-3">{intl.formatMessage(messages.shownOnce)}</p>
          </div>
          <p className="mt-6 font-semibold text-as-ink" id="ereader-firmware">
            {intl.formatMessage(messages.yourEreader)}
          </p>
          <div
            role="radiogroup"
            aria-labelledby="ereader-firmware"
            className="mt-2 flex rounded-full bg-as-tile p-1"
          >
            {(Object.keys(STEPS) as Firmware[]).map((name) => (
              <button
                key={name}
                type="button"
                role="radio"
                aria-checked={firmware === name}
                onClick={() => setFirmware(name)}
                className={`h-10 flex-1 rounded-full text-sm font-semibold transition ${
                  firmware === name
                    ? 'bg-as-raised text-as-ink'
                    : 'text-as-ink-muted hover:text-as-ink'
                }`}
              >
                {name}
              </button>
            ))}
          </div>
          <ol
            className="mt-4 list-decimal space-y-2 pl-5 text-[15px] leading-6 text-as-ink-soft marker:text-as-ink-faint"
            data-testid="ereader-steps"
          >
            {STEPS[firmware].map((step) => (
              <li key={step.id} className="pl-1">
                {intl.formatMessage(step)}
              </li>
            ))}
          </ol>
          {login.library && (
            <div data-testid="ereader-library">
              <p className="mt-6 font-semibold text-as-ink">
                {intl.formatMessage(messages.getBooks)}
              </p>
              <p className="mb-3 mt-1">
                {intl.formatMessage(messages.getBooksDescription, {
                  count: login.library.booksPerWeek,
                })}
              </p>
              <LoginValues
                values={[
                  {
                    label: intl.formatMessage(messages.library),
                    value: login.library.address,
                  },
                ]}
              />
              <ol className="mt-4 list-decimal space-y-2 pl-5 text-[15px] leading-6 text-as-ink-soft marker:text-as-ink-faint">
                {BOOK_STEPS[firmware].map((step) => (
                  <li key={step.id} className="pl-1">
                    {intl.formatMessage(step)}
                  </li>
                ))}
              </ol>
            </div>
          )}
          <p className="mt-4">{intl.formatMessage(messages.sameFile)}</p>
        </Modal>
      ) : (
        <Modal
          title={intl.formatMessage(messages.title)}
          onOk={connect}
          okText={intl.formatMessage(messages.show)}
          okDisabled={isConnecting}
          onCancel={onClose}
          cancelText={intl.formatMessage(messages.cancel)}
          loading={isConnecting}
          dialogClass="sm:!max-w-lg"
        >
          <p className="text-[15px] leading-6 text-as-ink-soft">
            {intl.formatMessage(messages.intro)}
          </p>
          <p className="mt-3">{intl.formatMessage(messages.replaces)}</p>
        </Modal>
      )}
    </Transition>
  );
};

export default EreaderDialog;
