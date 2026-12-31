export type Route =
  | { name: 'home' }
  | { name: 'boxNew' }
  | { name: 'box'; id: number }
  | { name: 'boxEdit'; id: number }
  | { name: 'itemNew'; boxId: number | null }
  | { name: 'item'; id: number }
  | { name: 'itemEdit'; id: number }
  | { name: 'settings' }
  | { name: 'connect' }
  | { name: 'notFound' };

export const paths = {
  home: '/',
  settings: '/settings',
  connect: '/connect',
  newBox: '/box/new',
  box: (id: number) => `/box/${id}`,
  editBox: (id: number) => `/box/${id}/edit`,
  newItem: (boxId?: number) => (boxId === undefined ? '/item/new' : `/item/new?box=${boxId}`),
  item: (id: number) => `/item/${id}`,
  editItem: (id: number) => `/item/${id}/edit`,
};

export function parseRoute(path: string): Route {
  const [pathname = '', query = ''] = path.split('?');
  const [first, second, third, ...rest] = pathname.split('/').filter(Boolean);
  if (rest.length > 0) return { name: 'notFound' };
  if (first === undefined) return { name: 'home' };
  if (first === 'settings' && second === undefined) return { name: 'settings' };
  if (first === 'connect' && second === undefined) return { name: 'connect' };
  if ((first === 'box' || first === 'item') && second === 'new' && third === undefined) {
    return first === 'box' ? { name: 'boxNew' } : { name: 'itemNew', boxId: parseId(new URLSearchParams(query).get('box')) };
  }
  const id = parseId(second);
  if (id === null || (third !== undefined && third !== 'edit')) return { name: 'notFound' };
  if (first === 'box') return { name: third ? 'boxEdit' : 'box', id };
  if (first === 'item') return { name: third ? 'itemEdit' : 'item', id };
  return { name: 'notFound' };
}

function parseId(text: string | null | undefined): number | null {
  return text && /^[1-9]\d{0,14}$/.test(text) ? Number(text) : null;
}

/** Where "back" leads when the page was opened directly. */
export function parentPath(route: Route): string {
  if (route.name === 'connect') return paths.settings;
  if (route.name === 'boxEdit') return paths.box(route.id);
  if (route.name === 'itemEdit') return paths.item(route.id);
  if (route.name === 'itemNew' && route.boxId !== null) return paths.box(route.boxId);
  return paths.home;
}

/** Pages that a reload would interrupt: forms can hold unsaved input, connecting can be under way. */
export function isForm(route: Route): boolean {
  return ['boxNew', 'boxEdit', 'itemNew', 'itemEdit', 'connect'].includes(route.name);
}

/** Whether a page shows the deleted box or one of its deleted items. */
export function showsDeleted(path: string, deleted: { boxId?: number; itemIds: readonly number[] }): boolean {
  const route = parseRoute(path);
  if (route.name === 'box' || route.name === 'boxEdit') return route.id === deleted.boxId;
  if (route.name === 'itemNew') return route.boxId !== null && route.boxId === deleted.boxId;
  if (route.name === 'item' || route.name === 'itemEdit') return deleted.itemIds.includes(route.id);
  return false;
}
