import SettingsLayout from '@app/components/Settings/SettingsLayout';
import StackHealth from '@app/components/Settings/StackHealth';
import useRouteGuard from '@app/hooks/useRouteGuard';
import { Permission } from '@app/hooks/useUser';
import type { NextPage } from 'next';
import { useRouter } from 'next/router';
import { useEffect } from 'react';

const StackPage: NextPage = () => {
  useRouteGuard(Permission.ADMIN);
  const router = useRouter();
  const { view } = router.query;

  // "Connect your stack" was at this address before, with its views
  useEffect(() => {
    if (view) {
      router.replace({ pathname: '/settings/stack/connect', query: { view } });
    }
  }, [router, view]);

  return (
    <SettingsLayout>
      <StackHealth />
    </SettingsLayout>
  );
};

export default StackPage;
