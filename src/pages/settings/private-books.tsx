import SettingsLayout from '@app/components/Settings/SettingsLayout';
import SettingsPrivateBooks from '@app/components/Settings/SettingsPrivateBooks';
import useRouteGuard from '@app/hooks/useRouteGuard';
import { Permission } from '@app/hooks/useUser';
import type { NextPage } from 'next';

const PrivateBooksSettingsPage: NextPage = () => {
  useRouteGuard(Permission.ADMIN);
  return (
    <SettingsLayout>
      <SettingsPrivateBooks />
    </SettingsLayout>
  );
};

export default PrivateBooksSettingsPage;
