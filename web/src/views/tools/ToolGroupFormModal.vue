<!-- ToolGroupFormModal.vue -->
<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { type FormInst, NCheckbox, NCheckboxGroup, NForm, NFormItem, NInput, NTransfer } from 'naive-ui'

const props = defineProps({
  show: {
    type: Boolean,
    default: false,
  },
  editMode: {
    type: Boolean,
    default: false,
  },
  initialData: {
    type: Object,
    required: true,
  },
  availableTools: {
    type: Array,
    default: () => [],
  },
})

const emit = defineEmits(['update:show', 'submit'])

const formRef: Ref<FormInst | null> = ref(null)
const formData = ref({} as Shareable.ToolsGroupModel)

// Transfer options
const transferOptions = computed(() => {
  const available = [...props.availableTools, { id: 'builtin:ReadForward', name: 'ReadForward [内置 · 读取合并转发]' }]
  return available.map((tool: any) => ({
    label: tool.isPluginTool ? `${tool.name} [插件: ${tool.pluginName || 'Plugin'}]` : tool.name,
    value: tool.id,
    disabled: false,
    description: tool.description,
  }))
})

watch(
  () => props.initialData,
  (val) => {
    formData.value = JSON.parse(JSON.stringify(val))
  },
  { immediate: true, deep: true },
)

watch(
  () => props.show,
  (val) => {
    if (!val) {
      formData.value = JSON.parse(JSON.stringify(props.initialData))
    }
  },
)

const selectedTools = computed(() => {
  const labels = new Map(transferOptions.value.map(tool => [tool.value, tool.label]))
  return (formData.value.toolIds || []).map(id => ({ id, label: labels.get(id) || id }))
})

watch(() => formData.value.toolIds, (ids = []) => {
  formData.value.onDemandToolIds = (formData.value.onDemandToolIds || []).filter(id => ids.includes(id))
}, { deep: true, immediate: true })

function handleSubmit() {
  formRef.value?.validate((errors: any) => {
    if (!errors) {
      emit('submit', formData.value)
    }
  })
}
const showModal = computed({
  get: () => props.show,
  set: value => emit('update:show', value),
})
function handleClose() {
  emit('update:show', false)
}
</script>

<template>
  <n-modal
    v-if="showModal"
    v-model:show="showModal"
    :title="editMode ? '编辑工具组' : '新建工具组'"
    preset="card"
    :style="{ width: 'min(920px, 96vw)' }"
    :content-style="{ maxHeight: '75vh', overflowY: 'auto' }"
    :mask-closable="false"
  >
    <NForm
      ref="formRef"
      :model="formData"
      label-placement="left"
      label-width="80"
      require-mark-placement="right-hanging"
    >
      <NFormItem label="组名称" path="name" :rule="{ required: true, message: '请输入工具组名称' }">
        <NInput v-model:value="formData.name" placeholder="请输入工具组名称" />
      </NFormItem>

      <NFormItem label="描述" path="description">
        <NInput
          v-model:value="formData.description"
          type="textarea"
          placeholder="请输入工具组描述"
          :autosize="{ minRows: 3, maxRows: 5 }"
        />
      </NFormItem>

      <NFormItem label="关联工具" path="toolIds">
        <NTransfer
          v-model:value="formData.toolIds"
          :options="transferOptions"
          filterable
          source-title="可选工具"
          target-title="已选工具"
          size="large"
        />
      </NFormItem>

      <NFormItem v-if="selectedTools.length" label="按需加载" path="onDemandToolIds">
        <div class="w-full">
          <div class="flex flex-wrap items-center gap-2 mb-2">
            <span>已选 {{ formData.onDemandToolIds?.length || 0 }} / {{ selectedTools.length }}</span>
            <n-button size="tiny" @click="formData.onDemandToolIds = [...formData.toolIds]">
              全部按需
            </n-button>
            <n-button size="tiny" @click="formData.onDemandToolIds = []">
              全部常驻
            </n-button>
          </div>
          <NCheckboxGroup v-model:value="formData.onDemandToolIds" class="deferred-list">
            <NCheckbox v-for="item in selectedTools" :key="item.id" :value="item.id" :label="item.label" />
          </NCheckboxGroup>
          <div class="mt-2 text-xs opacity-75">
            勾选后，模型先看到工具简介，激活后才能调用。共享此组的预设都会生效。同名工具在其他组常驻时优先常驻。
          </div>
        </div>
      </NFormItem>

      <div class="flex justify-end mt-4 gap-2">
        <n-button @click="handleClose">
          取消
        </n-button>
        <n-button type="primary" @click="handleSubmit">
          {{ editMode ? '保存修改' : '创建工具组' }}
        </n-button>
      </div>
    </NForm>
  </n-modal>
</template>

<style scoped>
.deferred-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr));
  gap: 8px 12px;
  max-height: 180px;
  overflow: auto;
  overflow-wrap: anywhere;
}
</style>
