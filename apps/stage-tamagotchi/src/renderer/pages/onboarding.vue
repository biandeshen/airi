<script setup lang="ts">
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { OnboardingScreen, OnboardingStepAnalyticsNotice } from '@proj-airi/stage-ui/components'
import { isAnalyticsAvailableInBuild } from '@proj-airi/stage-ui/stores/analytics'
import { useAuthStore } from '@proj-airi/stage-ui/stores/auth'
import { useConsciousnessStore } from '@proj-airi/stage-ui/stores/modules/consciousness'
import { useOnboardingStore } from '@proj-airi/stage-ui/stores/onboarding'
import { useProviderConfigStore } from '@proj-airi/stage-ui/stores/providers/config'
import { useTheme } from '@proj-airi/ui'
import { storeToRefs } from 'pinia'
import { computed, onUnmounted, ref, watch } from 'vue'

import { electronAuthStartLogin, electronLlmConfigUpdate, electronOnboardingClose } from '../../shared/eventa'

const authStore = useAuthStore()
const { needsLogin, isAuthenticated } = storeToRefs(authStore)
const onboardingStore = useOnboardingStore()
const { isDark } = useTheme()
const startLogin = useElectronEventaInvoke(electronAuthStartLogin)
const closeWindow = useElectronEventaInvoke(electronOnboardingClose)
const updateLlmConfig = useElectronEventaInvoke(electronLlmConfigUpdate)

const consciousnessStore = useConsciousnessStore()
const providerConfigStore = useProviderConfigStore()

// 标记是否已完成配置（走完流程或主动跳过），用于区分"正常关闭"和"直接关窗口"
const setupFinalized = ref(false)

// The onboarding window is a separate Electron process with its own Pinia instance.
// When step-welcome sets needsLogin=true, we must invoke the IPC login from here
// since the controls-island watcher only exists in the main window.
watch(needsLogin, async (val) => {
  if (val && !isAuthenticated.value) {
    setupFinalized.value = true
    onboardingStore.markSetupSkipped()
    await startLogin()
    needsLogin.value = false
    await closeWindow()
  }
})

const bgClass = computed(() => isDark.value ? 'bg-[#0f0f0f]' : 'bg-white')
const extraSteps = computed(() => {
  return isAnalyticsAvailableInBuild()
    ? [{ id: 'analytics-notice', component: OnboardingStepAnalyticsNotice }]
    : []
})

async function handleSkipped() {
  setupFinalized.value = true
  onboardingStore.markSetupSkipped()
  await closeWindow()
}

async function handleConfigured() {
  setupFinalized.value = true
  onboardingStore.markSetupCompleted()

  // 从 store 读出 onboarding 配的 provider 配置，传到主进程供 AI 模块使用
  try {
    const providerId = consciousnessStore.activeProvider
    const model = consciousnessStore.activeModel || consciousnessStore.customModelName || ''
    const providerConfig = providerConfigStore.configs[providerId] || {}
    const apiKey = String(providerConfig?.apiKey ?? '')
    const baseUrl = String(providerConfig?.baseUrl ?? '')
    if (apiKey && model) {
      // eventa invoke 在 onboarding 窗口可能 hang（renderer context 与主进程 ipcMain.handle 机制不匹配），
      // 加 5s 超时保护，超时后 fallback 到直接 ipcRenderer.invoke
      try {
        await Promise.race([
          updateLlmConfig({ baseURL: baseUrl, apiKey, model }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('eventa invoke timeout')), 5000)),
        ])
      }
      catch {
        const ipcRenderer = (window as { electron?: { ipcRenderer?: { invoke: (channel: string, payload: unknown) => Promise<unknown> } } }).electron?.ipcRenderer
        await ipcRenderer?.invoke('eventa:invoke:electron:llm-config:update', { baseURL: baseUrl, apiKey, model })
      }
    }
  }
  catch (e) {
    console.error('[onboarding] Failed to sync LLM config:', e)
  }

  // closeWindow 同样可能 hang，加 3s 超时保护，fallback 到 window.close()
  try {
    await Promise.race([
      closeWindow(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('close timeout')), 3000)),
    ])
  }
  catch {
    window.close()
  }
}

// 兜底：用户直接关窗口（点 X / ALT+F4）时，标记为 skipped，防止下次启动反复弹 onboarding
onUnmounted(() => {
  if (!setupFinalized.value) {
    onboardingStore.markSetupSkipped()
  }
})
</script>

<template>
  <!-- Same flex/min-h-0 chain as OnboardingDialog so model step grid scrolls inside the viewport (not the whole page). -->
  <div
    class="onboarding-root h-full min-h-0 w-full flex flex-col overflow-hidden overscroll-none"
    :class="bgClass"
  >
    <div class="min-h-8 w-full flex-shrink-0 select-none drag-region" :class="bgClass" />
    <div class="mx-8 mb-8 mt-2 min-h-0 flex flex-1 flex-col">
      <OnboardingScreen :extra-steps="extraSteps" @skipped="handleSkipped" @configured="handleConfigured" />
    </div>
  </div>
</template>

<style scoped>
.onboarding-root {
  scrollbar-width: none;
}

.onboarding-root::-webkit-scrollbar {
  display: none;
}
</style>

<route lang="yaml">
meta:
  layout: plain
</route>
