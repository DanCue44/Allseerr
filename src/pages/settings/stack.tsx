import ConnectStack from '@app/components/Settings/ConnectStack';
import useRouteGuard from '@app/hooks/useRouteGuard';
import { Permission } from '@app/hooks/useUser';
import type { NextPage } from 'next';

const ConnectStackPage: NextPage = () => {
  useRouteGuard(Permission.ADMIN);
  return <ConnectStack />;
};

export default ConnectStackPage;
