import { useRpc } from '@satoriapp/ui'
import { computed, ref } from 'vue'
import type { IM } from './useIM.ts'

export function useLogins(im: IM) {
  const revision = ref(0)
  const { value: loginList, status: loginStatus, error: loginFailure } = useRpc(() => {
    revision.value
    return im.getLoginList()
  })
  const loginError = computed(() => {
    const cause = loginFailure.value
    if (cause !== undefined) return cause instanceof Error ? cause.message : String(cause)
    return loginStatus.value === 'cancelled' ? 'Host connection lost.' : ''
  })
  // A connecting Login can report status before it has a platform identity.
  const logins = computed(() => loginList.value?.data.filter(login => login.platform && login.user?.id))
  return { loginList, loginStatus, loginFailure, logins, loginError, retry: () => revision.value++ }
}
