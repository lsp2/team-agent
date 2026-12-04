import { useState } from 'react'
import {
  Context, ContextCacheUsage, ContextContent, ContextContentBody, ContextContentHeader, ContextInputUsage,
  ContextOutputUsage, ContextReasoningUsage, ContextTrigger,
} from '@/components/ai-elements/context'
import { Button } from '@/components/ui/button'
import type { ChatContextUsage, ChatModel } from './api'

const tokenFormat = new Intl.NumberFormat('zh-CN')

export function ChatContext({ usage, model, modelName }: {
  usage?: ChatContextUsage | null
  model?: ChatModel
  modelName?: string
}) {
  const [open, setOpen] = useState(false)
  const limit = usage?.max_tokens ?? model?.context_window ?? 0
  const showPercentage = Boolean(usage && limit)
  const label = model?.display_name ?? modelName
  const tokenUsage = usage ? {
    inputTokens: usage.input_tokens,
    inputTokenDetails: { noCacheTokens: undefined, cacheReadTokens: usage.cached_tokens, cacheWriteTokens: undefined },
    outputTokens: usage.output_tokens,
    outputTokenDetails: { textTokens: undefined, reasoningTokens: usage.reasoning_tokens },
    totalTokens: usage.total_tokens,
    reasoningTokens: usage.reasoning_tokens,
    cachedInputTokens: usage.cached_tokens,
  } : undefined

  return (
    <Context usedTokens={usage?.total_tokens ?? 0} maxTokens={limit} usage={tokenUsage}
      open={open} onOpenChange={setOpen}>
      {showPercentage
        ? <ContextTrigger size='sm' className='shrink-0' aria-label='会话上下文' title='会话上下文' onClick={() => setOpen(true)} />
        : <ContextTrigger>
            <Button type='button' size='sm' variant='ghost' className='shrink-0' aria-label='会话上下文' onClick={() => setOpen(true)}>
              上下文
            </Button>
          </ContextTrigger>}
      <ContextContent align='start' side='bottom'>
        {showPercentage ? <ContextContentHeader /> : (
          <ContextContentHeader>
            <p className='text-xs font-medium'>会话上下文</p>
            <p className='text-xs text-muted-foreground'>
              {usage ? `${tokenFormat.format(usage.total_tokens)} Token · 窗口未配置`
                : limit ? `模型窗口 ${tokenFormat.format(limit)} Token` : '模型窗口未配置'}
            </p>
          </ContextContentHeader>
        )}
        <ContextContentBody className='space-y-2'>
          {label && <p className='truncate text-xs font-medium' title={label}>{label}</p>}
          {usage ? (
            <>
              <ContextInputUsage />
              <ContextOutputUsage />
              <ContextReasoningUsage />
              <ContextCacheUsage />
              <p className='text-xs text-muted-foreground'>
                {usage.source === 'provider' ? '最近一次模型请求 · 供应商计数' : '最近一次模型请求 · 文本估算，图片用量未计入'}
              </p>
            </>
          ) : <p className='text-xs text-muted-foreground'>发送消息后显示本会话的 Token 用量。</p>}
        </ContextContentBody>
      </ContextContent>
    </Context>
  )
}
