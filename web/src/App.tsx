import { useState } from 'react';
import { useI18n } from './i18n';
import { isForm, parseRoute, type Route, router, useIsHeld, usePath } from './router';
import { BoxFormScreen } from './screens/BoxFormScreen';
import { BoxScreen } from './screens/BoxScreen';
import { ConnectScreen } from './screens/ConnectScreen';
import { HomeScreen, type Search } from './screens/HomeScreen';
import { ItemFormScreen } from './screens/ItemFormScreen';
import { ItemScreen } from './screens/ItemScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { ConfirmDialog } from './ui/Dialog';
import { NotFoundScreen } from './ui/Screen';
import { StorageNotice } from './StorageNotice';
import { Toast } from './ui/toast';
import { UpdateBanner } from './UpdateBanner';

export function App() {
  const path = usePath();
  const route = parseRoute(path);
  // Kept here so the results are still there after a look at one of them.
  const [search, setSearch] = useState<Search>({ query: '', showAll: false });
  return (
    <>
      {route.name === 'home' ? <HomeScreen search={search} onSearch={setSearch} /> : <Page key={path} route={route} />}
      <LeaveDialog />
      <Toast />
      <UpdateBanner hidden={isForm(route)} />
      <StorageNotice />
    </>
  );
}

function Page({ route }: { route: Exclude<Route, { name: 'home' }> }) {
  switch (route.name) {
    case 'box':
      return <BoxScreen id={route.id} />;
    case 'boxNew':
      return <BoxFormScreen id={null} />;
    case 'boxEdit':
      return <BoxFormScreen id={route.id} />;
    case 'item':
      return <ItemScreen id={route.id} />;
    case 'itemNew':
      return <ItemFormScreen id={null} boxId={route.boxId} />;
    case 'itemEdit':
      return <ItemFormScreen id={route.id} boxId={null} />;
    case 'settings':
      return <SettingsScreen />;
    case 'connect':
      return <ConnectScreen />;
    case 'notFound':
      return <NotFoundScreen />;
  }
}

/** Asks before unsaved input is lost. */
function LeaveDialog() {
  const { t } = useI18n();
  if (!useIsHeld()) return null;
  return (
    <ConfirmDialog
      title={t('leave.title')}
      confirm={t('leave.discard')}
      cancel={t('leave.stay')}
      onConfirm={() => router.discard()}
      onCancel={() => router.stay()}
    >
      <p>{t('leave.text')}</p>
    </ConfirmDialog>
  );
}
