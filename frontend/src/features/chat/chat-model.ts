import type { Options, Turn } from './api'

export function resolveChatModel(options: Options | undefined, draftModel: string | null, usageTurn?: Pick<Turn, 'model' | 'context_usage'>) {
  const models = options?.models ?? []
  const model = models.find((item) => item.name === draftModel)
    ?? models.find((item) => item.name === options?.default_model)
  const lastLimit = model && usageTurn?.model === model.name ? usageTurn.context_usage?.max_tokens : undefined

  return { model, maxTokens: model?.context_window ?? lastLimit ?? 0 }
}
