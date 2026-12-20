import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { platformRequest } from '@/features/platform/api'

export function WithdrawApprovalConfirmation({ id, name, scope, publication, close, onWithdrawn }: {
  id: string
  name: string
  scope: string
  publication?: boolean
  close: () => void
  onWithdrawn?: () => void | Promise<void>
}) {
  const client = useQueryClient()
  async function withdraw() {
    await platformRequest('/approvals/' + encodeURIComponent(id) + '/withdraw', 'POST')
    void Promise.all(['approvals', 'agents', 'expert-teams', 'skills'].map(
      key => client.invalidateQueries({ queryKey: key === 'skills' ? ['skills'] : [key, scope] }),
    ))
    toast.success('申请已撤消')
    await onWithdrawn?.()
  }

  return <DeleteConfirmation title='撤消申请' action='撤消' name={name}
    consequence={publication ? '待发布记录将移除，已有原件保留。' : '原资源将继续保留。'}
    close={close} remove={withdraw} />
}
