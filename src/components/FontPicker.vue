<script setup lang="ts">
import { ref, useTemplateRef } from 'vue';
import {
  fontFamilies,
  defaultFontId,
  ensureFont,
  familyDefinition,
  fontGroups,
  matchOriginalFont,
  type TextStyle,
} from '../composables/fonts';
import {
  importedFontLabels,
  importFontFiles,
  localFontCount,
  requestSystemFonts,
  supportsSystemFontAccess,
  systemFontAuthorized,
} from '../composables/localFonts';
import { showError, showInfo, showSuccess } from '../composables/toast';
const props = defineProps<{
  modelValue?: string;
  allowAuto?: boolean;
  originalFont?: string;
  fallbackFontId?: string;
  textStyle?: TextStyle;
  disabled?: boolean;
  id: string;
}>();
const emit = defineEmits<{
  'update:modelValue': [id: string];
}>();
const loading = ref(false);
const localBusy = ref(false);
const localFontInput = useTemplateRef<HTMLInputElement>('localFontInput');

async function authorizeSystemFonts() {
  localBusy.value = true;
  try {
    const ok = await requestSystemFonts();
    if (ok) {
      showSuccess(`已启用本机系统字体匹配（共识别 ${localFontCount.value} 款字重）。`);
    } else {
      showInfo('未获取到本机字体权限，您也可以手动导入 .ttf / .ttc 字体文件。');
    }
  } finally {
    localBusy.value = false;
  }
}

async function handleImportFonts(event: Event) {
  const input = event.target as HTMLInputElement;
  if (!input.files?.length) return;
  localBusy.value = true;
  try {
    const count = await importFontFiles(input.files);
    if (count > 0) {
      showSuccess(`已导入 ${count} 款本地字体并缓存，将自动匹配同名字体。`);
    }
  } catch {
    showError('读取本地字体文件失败，请确认文件为 .ttf、.otf 或 .ttc 格式。');
  } finally {
    input.value = '';
    localBusy.value = false;
  }
}

async function change(event: Event) {
  const select = event.target as HTMLSelectElement;
  const id = select.value;
  loading.value = true;
  try {
    if (id !== 'auto') await ensureFont(id, props.textStyle);
    emit('update:modelValue', id);
  } catch {
    select.value = props.modelValue ?? (props.allowAuto ? 'auto' : defaultFontId);
    showError('字体加载失败，请检查网络后重试。');
  } finally {
    loading.value = false;
  }
}
</script>
<template>
  <div class="font-picker">
    <select
      :id="id"
      :value="
        modelValue === 'auto' || (!modelValue && allowAuto)
          ? 'auto'
          : familyDefinition(modelValue).id
      "
      :disabled="disabled || loading"
      @change="change"
    >
      <option v-if="allowAuto" value="auto">自动 · 优先保留原字体</option>
      <optgroup v-for="group in fontGroups" :key="group" :label="group">
        <option
          v-for="font in fontFamilies.filter((item) => item.group === group)"
          :key="font.id"
          :value="font.id"
        >
          {{ font.label }}
        </option>
      </optgroup>
    </select>
    <small v-if="loading" role="status">正在加载字体，首次使用可能稍慢…</small>
    <template v-else-if="allowAuto && modelValue === 'auto'">
      <small>
        优先原 PDF 字库与本地同名字体；缺字兜底：{{
          familyDefinition(fallbackFontId ?? matchOriginalFont(originalFont)).label
        }}
      </small>
      <div class="local-font-actions">
        <button
          v-if="supportsSystemFontAccess && !systemFontAuthorized"
          type="button"
          class="local-font-link"
          :disabled="disabled || localBusy"
          @click="authorizeSystemFonts"
        >
          匹配本机系统字体
        </button>
        <span v-else-if="systemFontAuthorized" class="local-font-badge">已启用本机字体匹配</span>
        <button
          type="button"
          class="local-font-link"
          :disabled="disabled || localBusy"
          @click="localFontInput?.click()"
        >
          导入字体文件
        </button>
        <span v-if="importedFontLabels.length" class="local-font-badge">
          已导入 {{ importedFontLabels.length }} 款
        </span>
        <input
          ref="localFontInput"
          type="file"
          accept=".ttf,.otf,.ttc"
          multiple
          hidden
          @change="handleImportFonts"
        />
      </div>
    </template>
  </div>
</template>
