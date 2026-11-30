<script setup lang="ts">
import { ref, shallowRef } from 'vue'
import { FileViewer } from '@file-viewer/vue3'
import '@file-viewer/vue3/dist/file-viewer3.css'
import { textRenderer } from '@file-viewer/renderer-text'
import { imageRenderer } from '@file-viewer/renderer-image'
import { Button } from '@/components/ui/button'

const file = shallowRef<File>()
const error = ref('')
const picker = ref<HTMLInputElement>()
type ViewerOptions = NonNullable<InstanceType<typeof FileViewer>['$props']['options']>
// The Vue adapter mounts into a div; its public renderer type accepts a wider HTMLElement.
const renderers = [textRenderer, imageRenderer] as unknown as ViewerOptions['renderers']
const options = { builtinRenderers: 'none' as const, renderers,
  theme:'light' as const, locale:'zh-CN', text:{markdownHighlight:false} }
function pick(event: Event) {
  const input = event.target as HTMLInputElement
  const selected = input.files?.[0]
  if (!selected) return
  input.value = ''
  error.value = ''
  file.value = undefined
  if (!/\.(txt|json|png|jpe?g|gif|webp)$/i.test(selected.name)) { error.value = '请选择 TXT、JSON 或常用图片文件'; return }
  file.value = selected
}
</script>
<template>
  <section aria-label="文件预览" class="min-w-0 p-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="break-all text-xs text-muted-foreground">{{ file?.name || '在浏览器本地预览文本或图片' }}</span>
      <input ref="picker" type="file" class="hidden" aria-label="选择预览文件" accept=".txt,.json,.png,.jpg,.jpeg,.gif,.webp" @change="pick" />
      <Button size="sm" variant="outline" @click="picker?.click()">选择文件</Button>
    </div>
    <p v-if="error" role="alert" class="mt-3 text-destructive">{{ error }}</p>
    <div v-if="file" class="mt-3 h-80 min-w-0 overflow-hidden rounded-lg border bg-card">
      <FileViewer :key="file.name+file.lastModified" :file="file" :filename="file.name" :options="options" @error="error=String($event)" />
    </div>
  </section>
</template>
