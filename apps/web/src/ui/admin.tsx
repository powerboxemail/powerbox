import { useRouteContext } from '@tanstack/react-router'

/**
 * Whether the signed-in person can change the workspace's setup. The server
 * refuses those changes from anyone else, so the UI hides them.
 */
export function useAdmin() {
  return useRouteContext({ from: '/_app' }).session.admin
}
