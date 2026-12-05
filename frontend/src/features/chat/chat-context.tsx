import {
  Context, ContextCacheUsage, ContextContent, ContextContentBody, ContextContentHeader, ContextInputUsage,
  ContextOutputUsage, ContextReasoningUsage, ContextTrigger,
} from '@/components/ai-elements/context'
import type { ChatContextUsage, ChatModel } from './api'

export function ChatContext({ usage, model }: {
  usage?: ChatContextUsage | null
  model?: ChatModel
}) {
  const limit = usage?.max_tokens ?? model?.context_window ?? 0
  const tokenUsage = {
    inputTokens: usage?.input_tokens ?? 0,
    inputTokenDetails: { noCacheTokens: undefined, cacheReadTokens: usage?.cached_tokens, cacheWriteTokens: undefined },
    outputTokens: usage?.output_tokens ?? 0,
    outputTokenDetails: { textTokens: undefined, reasoningTokens: usage?.reasoning_tokens },
    totalTokens: usage?.total_tokens ?? 0,
    reasoningTokens: usage?.reasoning_tokens,
    cachedInputTokens: usage?.cached_tokens,
  }

  return (
    <Context usedTokens={tokenUsage.totalTokens} maxTokens={limit} usage={tokenUsage}>
      <ContextTrigger aria-label={usage?.source === 'estimated' ? '会话上下文（估算）' : '会话上下文'} />
      <ContextContent>
        <ContextContentHeader />
        <ContextContentBody className='space-y-2'>
          <ContextInputUsage />
          <ContextOutputUsage />
          <ContextReasoningUsage />
          <ContextCacheUsage />
        </ContextContentBody>
      </ContextContent>
    </Context>
  )
}
